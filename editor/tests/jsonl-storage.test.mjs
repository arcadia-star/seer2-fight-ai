import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  loadWorkspaceData,
  saveWorkspaceData,
  loadStaticConfigData,
  saveStaticConfigData,
  getCachedDataPayload,
} from '../shared/data-loader.mjs';
import { produce } from '../client/src/produce.js';
import { createStatsCache, normalizeWorkspace, workspaceStats } from '../client/src/model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'client', 'data');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seer2-jsonl-test-'));
try {
  // 1. Workspace JSONL lossless round-trip
  const ws = loadWorkspaceData(DATA_DIR);
  assert.ok(Array.isArray(ws.skills) && ws.skills.length > 5000, 'workspace skills loaded from JSONL');
  assert.ok(Array.isArray(ws.buffs) && ws.buffs.length > 1000, 'workspace buffs loaded from JSONL');
  saveWorkspaceData(tmpDir, ws);
  const wsReloaded = loadWorkspaceData(tmpDir);
  assert.deepEqual(wsReloaded, ws, 'workspace JSONL round-trip is lossless');

  // 2. Static config JSONL lossless round-trip
  const sc = loadStaticConfigData(DATA_DIR);
  assert.ok(Array.isArray(sc.monsters) && sc.monsters.length > 500, 'static monsters loaded from JSONL');
  assert.ok(Array.isArray(sc.skills) && sc.skills.length > 5000, 'static skills loaded from JSONL');
  saveStaticConfigData(tmpDir, sc);
  const scReloaded = loadStaticConfigData(tmpDir);
  assert.deepEqual(scReloaded, sc, 'static-config JSONL round-trip is lossless');

  // 3. Cached gzip HTTP payload
  const payload = getCachedDataPayload(DATA_DIR, 'workspace');
  assert.ok(payload.gzipBuf.length > 1000 && payload.gzipBuf.length < payload.jsonBuf.length / 4, 'workspace gzip payload compresses >4x');

  // 4. CoW produce structural sharing + return value ignored
  const normalized = normalizeWorkspace(wsReloaded);
  const untouched = normalized.objects[10];
  const next = produce(normalized, (draft) => {
    draft.objects[0].reviewed = !draft.objects[0].reviewed;
    return 12345;
  });
  assert.equal(typeof next, 'object', 'produce ignores primitive mutator return value');
  assert.notEqual(next, normalized, 'produce creates a new root reference');
  assert.notEqual(next.objects[0], normalized.objects[0], 'mutated object gets new reference');
  assert.equal(next.objects[10], untouched, 'untouched objects keep exact reference');
  assert.equal(next.hooks, normalized.hooks, 'untouched collections keep exact reference');

  // 5. Incremental workspaceStats matches full uncached workspaceStats
  const cache = createStatsCache();
  const s1 = workspaceStats(normalized, cache);
  const s1Uncached = workspaceStats(normalized);
  assert.deepEqual(s1, s1Uncached, 'initial cached workspaceStats matches uncached');

  const s2 = workspaceStats(next, cache);
  assert.deepEqual(s2, workspaceStats(next), 'incremental workspaceStats after review toggle matches uncached');

  const withInvalid = produce(next, (draft) => {
    draft.objects[0].effects.push({ effect: 'non_existent_effect_xyz', args: {} });
  });
  const s3 = workspaceStats(withInvalid, cache);
  const s3Uncached = workspaceStats(withInvalid);
  assert.deepEqual(s3, s3Uncached, 'incremental workspaceStats after effect edit matches uncached');
  assert.equal(s3.errors, s2.errors + 1, 'incremental stats detects newly introduced error');

  console.log('✓ JSONL round-trip, gzip payload, CoW produce, and incremental workspaceStats');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const FIGHT_CORE_ROOT = path.resolve(ENGINE_ROOT, '../fight-core');
const SRC_WASM = path.join(FIGHT_CORE_ROOT, 'target/wasm32-unknown-unknown/release/seer2_fight_wasm.wasm');
const DST_DIR = path.join(ENGINE_ROOT, 'wasm');
const DST_WASM = path.join(DST_DIR, 'seer2_fight_wasm.wasm');

execFileSync(
  'cargo',
  ['build', '-p', 'seer2-fight-wasm', '--target', 'wasm32-unknown-unknown', '--release'],
  { cwd: FIGHT_CORE_ROOT, stdio: 'inherit' },
);

fs.mkdirSync(DST_DIR, { recursive: true });
fs.copyFileSync(SRC_WASM, DST_WASM);
fs.chmodSync(DST_WASM, 0o644);
const kb = (fs.statSync(DST_WASM).size / 1024).toFixed(1);
console.log(`Copied ${DST_WASM} (${kb} KB)`);

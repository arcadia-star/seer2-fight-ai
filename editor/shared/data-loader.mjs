/**
 * data-loader.mjs —— 统一的 JSONL 分片目录加载、保存与 HTTP gzip 缓存模块
 *
 * 目录布局：
 *   <dataDir>/workspace/
 *     meta.json          基础元信息、hooks、functions、extendedFunctions、weathers、systemEffects
 *     effects.jsonl      所有可复用词条（每行一条，带 collection 字段标识归属集合）
 *     skills.jsonl       技能对象（每行一条，按 key 排序）
 *     buffs.jsonl        印记对象（每行一条，按 key 排序）
 *     emblems.jsonl      纹章对象（每行一条，按 key 排序）
 *     features.jsonl     特性对象（每行一条，按 key 排序）
 *     items.jsonl        道具对象（每行一条，按 key 排序）
 *     monsters.jsonl     精灵索引（每行一条，按 id 升序）
 *
 *   <dataDir>/static-config/
 *     meta.json          基础元信息、characters、items、typeRates
 *     monsters.jsonl     静态精灵数值（每行一条，按 id 升序）
 *     skills.jsonl       静态技能数值（每行一条，按 id 升序）
 *     buffs.jsonl        静态印记配置（每行一条，按 id 升序）
 *
 * 兼容：若目录尚不存在，自动回退读取同目录的 demo.json / static-config.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const WORKSPACE_EFFECT_COLLECTIONS = [
  'skillEffects',
  'buffEffects',
  'emblemEffects',
  'featureEffects',
  'transformEffects',
  'itemEffects',
  'weatherEffects',
];

export const WORKSPACE_JSONL_FILES = [
  'meta.json',
  'effects.jsonl',
  'skills.jsonl',
  'buffs.jsonl',
  'emblems.jsonl',
  'features.jsonl',
  'transforms.jsonl',
  'items.jsonl',
  'monsters.jsonl',
];

export const STATIC_JSONL_FILES = [
  'meta.json',
  'monsters.jsonl',
  'skills.jsonl',
  'buffs.jsonl',
];

export function parseJsonl(text) {
  const out = [];
  if (!text) return out;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    out.push(JSON.parse(line));
  }
  return out;
}

export function stringifyJsonl(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  return items.map((item) => JSON.stringify(item)).join('\n') + '\n';
}

function readOptionalJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return parseJsonl(fs.readFileSync(filePath, 'utf8'));
}

export function hasWorkspaceDir(dataDir) {
  return fs.existsSync(path.join(dataDir, 'workspace', 'meta.json'));
}

export function hasStaticConfigDir(dataDir) {
  return fs.existsSync(path.join(dataDir, 'static-config', 'meta.json'));
}

export function loadWorkspaceData(dataDir) {
  const wsDir = path.join(dataDir, 'workspace');
  const metaPath = path.join(wsDir, 'meta.json');
  if (!fs.existsSync(metaPath)) {
    const legacyPath = path.join(dataDir, 'demo.json');
    return JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const effectsByCollection = Object.fromEntries(
    WORKSPACE_EFFECT_COLLECTIONS.map((c) => [c, []]),
  );
  for (const row of readOptionalJsonl(path.join(wsDir, 'effects.jsonl'))) {
    const { collection, ...effect } = row;
    if (collection && effectsByCollection[collection]) {
      effectsByCollection[collection].push(effect);
    }
  }
  const result = {
    fileType: meta.fileType || 'effect-workspace',
    version: meta.version ?? 1,
    name: meta.name ?? 'demo.json',
    hooks: meta.hooks || [],
    functions: meta.functions || [],
    extendedFunctions: meta.extendedFunctions || [],
    skillEffects: effectsByCollection.skillEffects,
    buffEffects: effectsByCollection.buffEffects,
    emblemEffects: effectsByCollection.emblemEffects,
    featureEffects: effectsByCollection.featureEffects,
    transformEffects: effectsByCollection.transformEffects,
    itemEffects: effectsByCollection.itemEffects,
    weatherEffects: effectsByCollection.weatherEffects,
    skills: readOptionalJsonl(path.join(wsDir, 'skills.jsonl')),
    buffs: readOptionalJsonl(path.join(wsDir, 'buffs.jsonl')),
    emblems: readOptionalJsonl(path.join(wsDir, 'emblems.jsonl')),
    features: readOptionalJsonl(path.join(wsDir, 'features.jsonl')),
    transforms: readOptionalJsonl(path.join(wsDir, 'transforms.jsonl')),
    items: readOptionalJsonl(path.join(wsDir, 'items.jsonl')),
    weathers: meta.weathers || [],
    monsters: readOptionalJsonl(path.join(wsDir, 'monsters.jsonl')),
    systemEffects: meta.systemEffects || [],
  };
  return result;
}

export function saveWorkspaceData(dataDir, demo) {
  const wsDir = path.join(dataDir, 'workspace');
  fs.mkdirSync(wsDir, { recursive: true });
  const meta = {
    fileType: demo.fileType || 'effect-workspace',
    version: demo.version ?? 1,
    name: demo.name ?? 'demo.json',
    hooks: demo.hooks || [],
    functions: demo.functions || [],
    extendedFunctions: demo.extendedFunctions || [],
    weathers: demo.weathers || [],
    systemEffects: demo.systemEffects || [],
  };
  fs.writeFileSync(path.join(wsDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');

  const effectRows = [];
  for (const col of WORKSPACE_EFFECT_COLLECTIONS) {
    const list = Array.isArray(demo[col]) ? demo[col] : [];
    for (const eff of list) {
      effectRows.push({ collection: col, ...eff });
    }
  }
  fs.writeFileSync(path.join(wsDir, 'effects.jsonl'), stringifyJsonl(effectRows), 'utf8');

  const sortByKey = (arr) => [...(arr || [])].sort((a, b) => String(a.key || '').localeCompare(String(b.key || '')));
  const sortById = (arr) => [...(arr || [])].sort((a, b) => Number(a.id) - Number(b.id));

  fs.writeFileSync(path.join(wsDir, 'skills.jsonl'), stringifyJsonl(sortByKey(demo.skills)), 'utf8');
  fs.writeFileSync(path.join(wsDir, 'buffs.jsonl'), stringifyJsonl(sortByKey(demo.buffs)), 'utf8');
  fs.writeFileSync(path.join(wsDir, 'emblems.jsonl'), stringifyJsonl(sortByKey(demo.emblems)), 'utf8');
  fs.writeFileSync(path.join(wsDir, 'features.jsonl'), stringifyJsonl(sortByKey(demo.features)), 'utf8');
  fs.writeFileSync(path.join(wsDir, 'transforms.jsonl'), stringifyJsonl(sortByKey(demo.transforms)), 'utf8');
  fs.writeFileSync(path.join(wsDir, 'items.jsonl'), stringifyJsonl(sortByKey(demo.items)), 'utf8');
  fs.writeFileSync(path.join(wsDir, 'monsters.jsonl'), stringifyJsonl(sortById(demo.monsters)), 'utf8');
}

export function loadStaticConfigData(dataDir) {
  const scDir = path.join(dataDir, 'static-config');
  const metaPath = path.join(scDir, 'meta.json');
  if (!fs.existsSync(metaPath)) {
    const legacyPath = path.join(dataDir, 'static-config.json');
    return JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  return {
    fileType: meta.fileType || 'static-config',
    version: meta.version ?? 1,
    monsters: readOptionalJsonl(path.join(scDir, 'monsters.jsonl')),
    skills: readOptionalJsonl(path.join(scDir, 'skills.jsonl')),
    buffs: readOptionalJsonl(path.join(scDir, 'buffs.jsonl')),
    characters: meta.characters || [],
    items: meta.items || [],
    typeRates: meta.typeRates || [],
  };
}

export function saveStaticConfigData(dataDir, sc) {
  const scDir = path.join(dataDir, 'static-config');
  fs.mkdirSync(scDir, { recursive: true });
  const meta = {
    fileType: sc.fileType || 'static-config',
    version: sc.version ?? 1,
    characters: sc.characters || [],
    items: sc.items || [],
    typeRates: sc.typeRates || [],
  };
  fs.writeFileSync(path.join(scDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
  const sortById = (arr) => [...(arr || [])].sort((a, b) => Number(a.id) - Number(b.id));
  fs.writeFileSync(path.join(scDir, 'monsters.jsonl'), stringifyJsonl(sortById(sc.monsters)), 'utf8');
  fs.writeFileSync(path.join(scDir, 'skills.jsonl'), stringifyJsonl(sortById(sc.skills)), 'utf8');
  fs.writeFileSync(path.join(scDir, 'buffs.jsonl'), stringifyJsonl(sortById(sc.buffs)), 'utf8');
}

/**
 * Resolve either a file path (`.../demo.json`) or a data directory (`.../data`).
 * Useful for tests that accept `process.argv[2]`.
 */
export function loadWorkspaceFromArg(fileOrDir) {
  const p = fileOrDir instanceof URL ? fileOrDir : String(fileOrDir);
  const resolved = p instanceof URL ? p.pathname.replace(/^\/([A-Za-z]:)/, '$1') : p;
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  }
  const dir = resolved.endsWith('.json') ? path.dirname(resolved) : resolved;
  return loadWorkspaceData(dir);
}

export function loadStaticConfigFromArg(fileOrDir) {
  const p = fileOrDir instanceof URL ? fileOrDir : String(fileOrDir);
  const resolved = p instanceof URL ? p.pathname.replace(/^\/([A-Za-z]:)/, '$1') : p;
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  }
  const dir = resolved.endsWith('.json') ? path.dirname(resolved) : resolved;
  return loadStaticConfigData(dir);
}

// In-memory mtime-keyed cache for HTTP servers (returns compact JSON + gzipped Buffer)
const payloadCache = new Map();

function dirStamp(baseDir, files, fallbackFile) {
  const sub = path.join(baseDir, files.dir);
  if (fs.existsSync(path.join(sub, 'meta.json'))) {
    const parts = [];
    for (const f of files.names) {
      const fp = path.join(sub, f);
      try {
        const st = fs.statSync(fp);
        parts.push(`${f}:${st.size}:${st.mtimeMs}`);
      } catch {
        parts.push(`${f}:0`);
      }
    }
    return `dir:${parts.join('|')}`;
  }
  const fp = path.join(baseDir, fallbackFile);
  const st = fs.statSync(fp);
  return `file:${st.size}:${st.mtimeMs}`;
}

export function getCachedDataPayload(dataDir, kind) {
  const isWs = kind === 'workspace';
  const cacheKey = `${path.resolve(dataDir)}::${kind}`;
  const stamp = dirStamp(
    dataDir,
    isWs ? { dir: 'workspace', names: WORKSPACE_JSONL_FILES } : { dir: 'static-config', names: STATIC_JSONL_FILES },
    isWs ? 'demo.json' : 'static-config.json',
  );
  const hit = payloadCache.get(cacheKey);
  if (hit && hit.stamp === stamp) return hit;

  const data = isWs ? loadWorkspaceData(dataDir) : loadStaticConfigData(dataDir);
  const jsonBuf = Buffer.from(JSON.stringify(data), 'utf8');
  const gzipBuf = zlib.gzipSync(jsonBuf, { level: 6 });
  const entry = { stamp, jsonBuf, gzipBuf };
  payloadCache.set(cacheKey, entry);
  return entry;
}

export function sendCompressedBuffer(req, res, contentType, rawBuf, cacheControl = 'no-store', precomputedGzip = null) {
  const accept = String(req.headers['accept-encoding'] || '');
  if (accept.includes('gzip') && rawBuf.length >= 1024) {
    const gz = precomputedGzip || zlib.gzipSync(rawBuf, { level: 6 });
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Encoding': 'gzip',
      'Vary': 'Accept-Encoding',
      'Cache-Control': cacheControl,
      'Content-Length': gz.length,
    });
    res.end(gz);
    return;
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    'Content-Length': rawBuf.length,
  });
  res.end(rawBuf);
}

const define = (key, params, returns, description) => ({
  key, params: params.map(key => ({ key, type: 'default', options: [] })),
  returns, description,
});

export const BUILTIN_FUNCTIONS = [
  define('abs', ['value'], 'number', '返回数值的绝对值。'),
  define('max', ['a', 'b'], 'number', '返回两个数值中的较大值。'),
  define('min', ['a', 'b'], 'number', '返回两个数值中的较小值。'),
  define('rand100', ['rate'], 'boolean', '写操作。按 rate% 概率返回 true，否则返回 false。'),
  define('randRange', ['min', 'max'], 'number', '写操作。返回 min 到 max 范围内的随机整数，包含两端。'),
];

export const isBuiltinFunction = name => BUILTIN_FUNCTIONS.some(fn => fn.key === name);
export const isRandomFunction = name => /^rand/.test(name);

export const BUILTIN_FUNCTIONS_TS = BUILTIN_FUNCTIONS.map(fn =>
  `// ${fn.description}\n` +
  `declare function ${fn.key}(${fn.params.map(param => `${param.key}: i32`).join(', ')}): ${fn.returns === 'number' ? 'i32' : fn.returns};`
).join('\n\n');

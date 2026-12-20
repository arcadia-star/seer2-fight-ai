/**
 * Lightweight WebAssembly ABI adapter derived from `abi-rs` (`examples/wasm32/abi.js`).
 * Zero `wasm-bindgen` overhead: passes opaque typed pointers (`AbiPointer`) and UTF-8 JSON strings.
 */

export class AbiPointer {
  constructor(value) {
    this.value = value >>> 0;
  }

  get isNull() {
    return this.value === 0;
  }

  valueOf() {
    return this.value;
  }

  toString() {
    return String(this.value);
  }
}

export function wasmInstance(instance, { onError = null, getLastError = null, clearLastError = null } = {}) {
  const memory = instance.exports.memory;
  const __alloc = instance.exports.__alloc;
  const __dealloc = instance.exports.__dealloc;
  const __free_AbiString = instance.exports.__free_AbiString;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  function pointerValue(pointer) {
    if (!(pointer instanceof AbiPointer)) {
      throw new TypeError('expected an AbiPointer');
    }
    if (pointer.value === 0) {
      throw new Error('AbiPointer is null or already freed');
    }
    return pointer.value;
  }

  function readStringFromWasm(ptr) {
    if (ptr === 0) {
      const err = getLastError?.() || 'string pointer is null';
      clearLastError?.();
      throw new Error(err);
    }
    const view = new DataView(memory.buffer);
    const strPtr = view.getUint32(ptr, true);
    const strLen = view.getUint32(ptr + 4, true);
    const bytes = new Uint8Array(memory.buffer).slice(strPtr, strPtr + strLen);
    const string = decoder.decode(bytes);
    __free_AbiString(ptr);
    return string;
  }

  function writeStringFromJs(string) {
    const bytes = encoder.encode(string);
    const allocLen = bytes.length + 8;
    const ptr = __alloc(allocLen);
    if (ptr === 0) {
      throw new Error('failed to allocate Wasm memory');
    }
    const view = new DataView(memory.buffer);
    view.setUint32(ptr, ptr + 8, true);
    view.setUint32(ptr + 4, bytes.length, true);
    new Uint8Array(memory.buffer).set(bytes, ptr + 8);
    return [ptr, () => __dealloc(ptr, allocLen)];
  }

  function callAbiFunction({ resultType }, func, ...args) {
    const fn = instance.exports[func];
    if (typeof fn !== 'function') {
      throw new Error(`Wasm export not found: ${func}`);
    }
    const abiArgs = [];
    const freeStrings = [];
    clearLastError?.();
    try {
      for (const arg of args) {
        if (arg instanceof AbiPointer) {
          abiArgs.push(pointerValue(arg));
        } else {
          const [abiArg, freeString] = writeStringFromJs(JSON.stringify(arg));
          freeStrings.push(freeString);
          abiArgs.push(abiArg);
        }
      }
      const result = fn(...abiArgs);
      if (resultType === 'json') {
        return JSON.parse(readStringFromWasm(result));
      }
      if (resultType === 'ptr') {
        if (result === 0) {
          const err = getLastError?.() || `Wasm function '${func}' returned null pointer`;
          clearLastError?.();
          throw new Error(err);
        }
        return new AbiPointer(result);
      }
      return result;
    } finally {
      for (const free of freeStrings) free();
    }
  }

  if (typeof instance.exports.__init === 'function') {
    instance.exports.__init();
  }

  return {
    instance,
    readAbiString: readStringFromWasm,
    onError,
    callWithJson(func, ...args) {
      return callAbiFunction({ resultType: 'json' }, func, ...args);
    },
    callWithPtr(func, ...args) {
      return callAbiFunction({ resultType: 'ptr' }, func, ...args);
    },
    callRaw(func, ...args) {
      return callAbiFunction({ resultType: 'raw' }, func, ...args);
    },
    freePtr(func, pointer) {
      if (!(pointer instanceof AbiPointer) || pointer.value === 0) return false;
      const val = pointer.value;
      pointer.value = 0;
      return Boolean(instance.exports[func](val));
    },
  };
}

/**
 * Instantiate a compiled `abi-rs` `.wasm` module from bytes, a `Response`, or a URL string.
 */
export async function instantiateAbiWasm(source, { onError = null } = {}) {
  let adapter = null;
  let lastError = '';
  const imports = {
    env: {
      console_error(ptr) {
        const msg = adapter ? adapter.readAbiString(ptr) : `Wasm error before init (ptr=${ptr})`;
        lastError = msg;
        if (onError) onError(msg);
        else console.error('[seer2-fight-wasm]', msg);
      },
    },
  };

  let instantiated;
  if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
    instantiated = await WebAssembly.instantiate(source, imports);
  } else if (typeof Response !== 'undefined' && source instanceof Response) {
    if (typeof WebAssembly.instantiateStreaming === 'function') {
      try {
        instantiated = await WebAssembly.instantiateStreaming(source, imports);
      } catch {
        const buf = await source.arrayBuffer();
        instantiated = await WebAssembly.instantiate(buf, imports);
      }
    } else {
      const buf = await source.arrayBuffer();
      instantiated = await WebAssembly.instantiate(buf, imports);
    }
  } else {
    const url = source instanceof URL ? source.href : String(source);
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`无法加载 WASM 模块 (${resp.status}): ${url}`);
    }
    const buf = await resp.arrayBuffer();
    instantiated = await WebAssembly.instantiate(buf, imports);
  }

  const instance = instantiated.instance || instantiated;
  adapter = wasmInstance(instance, {
    onError,
    getLastError: () => lastError,
    clearLastError: () => { lastError = ''; },
  });
  return adapter;
}

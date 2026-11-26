import { readFileSync } from 'node:fs';

const asset = name => readFileSync(new URL('../vendor/' + name, import.meta.url));
export const modelIds = JSON.parse(asset('models.json'));
const tiers = ['none', 'match', 'family', 'uncertain', 'unknown'];

// The browser ABI uses little-endian lengths and a Float64 result vector.
// Calling buffer() can grow WASM memory, invalidating previously created views.
export async function score(text, expectedCount) {
  const { instance } = await WebAssembly.instantiate(asset('trace.wasm'), {});
  const wasm = instance.exports;
  wasm._initialize();
  function put(bytes) {
    const address = wasm.buffer(bytes.length);
    new Uint8Array(wasm.memory.buffer, address, bytes.length).set(bytes);
    return bytes.length;
  }
  if (wasm.load_bank(put(asset('bank.fb'))) !== modelIds.length) {
    throw new Error('Fingerprint bank and model index differ');
  }
  const reply = Buffer.from(text, 'utf8');
  const input = Buffer.alloc(12 + reply.length);
  input.writeUInt32LE(1, 0);
  input.writeUInt32LE(expectedCount, 4);
  input.writeUInt32LE(reply.length, 8);
  reply.copy(input, 12);
  const length = wasm.categorize(put(input));
  const out = new Float64Array(wasm.memory.buffer, wasm.result(), length);
  const diag = 8 + out[6] + out[7] + 1;
  if (out[0] !== 1 || out[diag + 2] !== 1) {
    throw new Error(`Unusable number reply (${out[diag]} parsed, ${out[diag + 1]} required)`);
  }
  return {
    top: modelIds[out[2]], tier: tiers[out[1]], parsed: out[diag],
    probabilities: Object.fromEntries(modelIds.map((id, i) => [id, out[8 + i]])),
  };
}

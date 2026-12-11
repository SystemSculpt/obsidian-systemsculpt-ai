
const INT8_LIMIT = 127;

export function quantizeInt8Into(vector: Float32Array, codes: Int8Array, offset: number): number {
  let max = 0;
  for (let index = 0; index < vector.length; index += 1) {
    const magnitude = Math.abs(vector[index]);
    if (magnitude > max) max = magnitude;
  }
  const scale = Math.fround(max / INT8_LIMIT);
  if (!(scale > 0) || !Number.isFinite(scale)) {
    codes.fill(0, offset, offset + vector.length);
    return 0;
  }
  const inverse = 1 / scale;
  for (let index = 0; index < vector.length; index += 1) {
    const code = Math.round(vector[index] * inverse);
    codes[offset + index] = code > INT8_LIMIT ? INT8_LIMIT : code < -INT8_LIMIT ? -INT8_LIMIT : code;
  }
  return scale;
}

export function dequantizeInt8(codes: Int8Array, offset: number, dimensions: number, scale: number): Float32Array | null {
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const vector = new Float32Array(dimensions);
  let sumSquares = 0;
  for (let index = 0; index < dimensions; index += 1) {
    const value = codes[offset + index] * scale;
    vector[index] = value;
    sumSquares += value * value;
  }
  if (!(sumSquares > 0) || !Number.isFinite(sumSquares)) return null;
  const inverseNorm = 1 / Math.sqrt(sumSquares);
  for (let index = 0; index < dimensions; index += 1) vector[index] *= inverseNorm;
  return vector;
}

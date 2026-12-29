// Validation guard for a single safetensors tensor-meta entry.
// Used by safetensors-loader.ts.

export interface RawTensorMeta {
  dtype: "I64" | "F64" | "F32";
  shape: number[];
  data_offsets: [number, number];
}

/** Return the validated meta of one tensor, or throw naming what is wrong with it. */
export function parseTensorMeta(key: string, value: unknown): RawTensorMeta {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `safetensors: tensor meta for "${key}" must be a non-null object`,
    );
  }

  const v = value as Record<string, unknown>;
  const dtype = v["dtype"];
  if (typeof dtype !== "string") {
    throw new Error(
      `safetensors: tensor "${key}" meta.dtype must be a string`,
    );
  }

  if (dtype !== "F32" && dtype !== "I64" && dtype !== "F64")
    throw new Error(`safetensors: unsupported dtype "${dtype}" for tensor "${key}"`);

  const shape = v["shape"];
  const rank = dtype === "F32" ? 2 : 1;
  if (!Array.isArray(shape) || shape.length !== rank || shape.some((n) => typeof n !== "number")) {
    throw new Error(
      `safetensors: tensor "${key}" meta.shape must be a ${rank}-element array of numbers`,
    );
  }

  if (shape.some((n) => !Number.isSafeInteger(n) || n < 0)) {
    throw new Error(
      `safetensors: tensor "${key}" meta.shape must be integers >= 0`,
    );
  }

  const offsets = v["data_offsets"];
  if (
    !Array.isArray(offsets) ||
    offsets.length !== 2 ||
    typeof offsets[0] !== "number" ||
    typeof offsets[1] !== "number"
  ) {
    throw new Error(
      `safetensors: tensor "${key}" meta.data_offsets must be a 2-element array of numbers`,
    );
  }

  // CRITICAL-2 / FINDING-3: reject NaN, Infinity, non-integer floats, and
  // unsafe integers (> Number.MAX_SAFE_INTEGER) in data_offsets.
  // isSafeInteger subsumes isInteger: it rejects NaN, Infinity, floats, AND
  // values outside ±2^53-1 where integer arithmetic loses precision.
  if (
    !(Number.isSafeInteger(offsets[0]) && (offsets[0] as number) >= 0) ||
    !(Number.isSafeInteger(offsets[1]) && (offsets[1] as number) >= 0)
  ) {
    throw new Error(
      `safetensors: tensor "${key}" meta.data_offsets must be integers >= 0`,
    );
  }

  const [offsetStart, offsetEnd] = offsets as [number, number];

  if (offsetStart < 0) {
    throw new Error(
      `safetensors: tensor "${key}" data_offsets[${offsetStart}, ${offsetEnd}]: offsetStart must be >= 0`,
    );
  }

  if (offsetEnd < offsetStart) {
    throw new Error(
      `safetensors: tensor "${key}" data_offsets[${offsetStart}, ${offsetEnd}]: offsetEnd must be >= offsetStart`,
    );
  }

  return {
    dtype,
    shape: shape as number[],
    data_offsets: [offsetStart, offsetEnd],
  };
}

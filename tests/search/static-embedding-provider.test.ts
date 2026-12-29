import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseTokenizer, tokenize } from "../../src/search/model2vec-tokenize.js";

// ---------------------------------------------------------------------------
// Mock the HF hub downloader BEFORE importing the provider so vi.mock hoists.
// Every test points the mock at real on-disk fixture files in a tmpdir, so
// the provider exercises its real parse/tokenize/pool path with ZERO network.
// ---------------------------------------------------------------------------
vi.mock("../../src/utils/hf-hub-download.js", () => ({
  ensureModelFile: vi.fn(),
}));

import {
  StaticEmbeddingProvider,
  _resetStaticProviderForTesting,
  STATIC_FAILURE_COOLDOWN_MS,
} from "../../src/search/static-embedding-provider.js";
import { ensureModelFile } from "../../src/utils/hf-hub-download.js";

const mockEnsureModelFile = vi.mocked(ensureModelFile);

const MODEL = "minishlab/potion-code-16M";

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

// 3 rows × 4 cols. Row0 = hello, Row1 = world, Row2 = padding/[UNK].
// row0 = [1,0,0,0]  row1 = [0,2,0,0]  row2 = [0,0,0,0]
const FIXTURE_FLOATS = new Float32Array([
  1, 0, 0, 0, // row 0 — hello
  0, 2, 0, 0, // row 1 — world
  0, 0, 0, 0, // row 2 — [UNK]
]);

function fixtureSafetensorsBytes(aux: Record<string, BigInt64Array | Float64Array> = {}): Uint8Array {
  const header: Record<string, unknown> = {};
  const payload: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(aux)) {
    header[name] = {
      dtype: data instanceof BigInt64Array ? "I64" : "F64",
      shape: [data.length], data_offsets: [offset, offset + data.byteLength],
    };
    payload.push(new Uint8Array(data.buffer));
    offset += data.byteLength;
  }
  header.embeddings = { dtype: "F32", shape: [3, 4], data_offsets: [offset, offset + FIXTURE_FLOATS.byteLength] };
  const json = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(json.length));
  return Buffer.concat([length, json, ...payload, new Uint8Array(FIXTURE_FLOATS.buffer)]);
}

const TOKENIZER = {
  normalizer: {
    type: "BertNormalizer", clean_text: true, handle_chinese_chars: true, strip_accents: null, lowercase: true,
  },
  pre_tokenizer: { type: "BertPreTokenizer" },
  model: {
    type: "WordPiece", unk_token: "[UNK]", continuing_subword_prefix: "##", max_input_chars_per_word: 100,
    vocab: { "[UNK]": 2, hello: 0, world: 1 },
  },
  truncation: null,
};

function fixtureTokenizerJson(vocab: Record<string, number> = TOKENIZER.model.vocab): string {
  return JSON.stringify({ ...TOKENIZER, model: { ...TOKENIZER.model, vocab } });
}

// ---------------------------------------------------------------------------
// Test harness — write fixtures to a tmpdir, point the mock at them.
// ---------------------------------------------------------------------------

let dir: string;
let safetensorsPath: string;
let tokenizerPath: string;

async function writeFixtures(tokenizerJson = fixtureTokenizerJson()): Promise<void> {
  safetensorsPath = join(dir, "model.safetensors");
  tokenizerPath = join(dir, "tokenizer.json");
  await writeFile(safetensorsPath, fixtureSafetensorsBytes());
  await writeFile(tokenizerPath, tokenizerJson);
  await writeFile(join(dir, "config.json"), JSON.stringify({ normalize: true }));
}

// Default mock: resolve each filename to the matching fixture on disk.
function wireMockToFixtures(): void {
  mockEnsureModelFile.mockImplementation(async (_model, filename) => {
    if (filename === "model.safetensors") return safetensorsPath;
    if (filename === "tokenizer.json") return tokenizerPath;
    if (filename === "config.json") return join(dir, filename);
    throw new Error(`unexpected filename ${filename}`);
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "model2vec-mini-"));
  await writeFixtures();
  mockEnsureModelFile.mockReset();
  wireMockToFixtures();
  _resetStaticProviderForTesting();
});

afterEach(async () => {
  _resetStaticProviderForTesting();
  await rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. Constructor + dimensions reconciliation
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — constructor & dimensions", () => {
  it("reports KNOWN_STATIC_DIMS (256) before load, real matrix cols (4) after first embed", async () => {
    const provider = new StaticEmbeddingProvider(MODEL);
    // Before any load: dimensions come from KNOWN_STATIC_DIMS lookup.
    expect(provider.dimensions).toBe(256);

    const out = await provider.embed(["hello"]);
    // After load: dimensions reflect the real loaded matrix (fixture cols = 4),
    // and the embed result length follows the matrix cols too.
    expect(out[0]).toHaveLength(4);
    expect(provider.dimensions).toBe(4);
  });

  it("throws on empty / blank model id", () => {
    expect(() => new StaticEmbeddingProvider("")).toThrow(/model/i);
    expect(() => new StaticEmbeddingProvider("   ")).toThrow(/model/i);
  });
});

// ---------------------------------------------------------------------------
// 2. embed — mean-pool + L2 normalize against HAND-COMPUTED values
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — embed math", () => {
  it("embed(['hello world']) = L2-normalized mean of rows 0 and 1", async () => {
    const provider = new StaticEmbeddingProvider(MODEL);
    const [vec] = await provider.embed(["hello world"]);

    // HAND COMPUTED:
    //   row0(hello) = [1,0,0,0]   row1(world) = [0,2,0,0]
    //   mean        = [0.5, 1.0, 0, 0]
    //   ||mean||    = sqrt(0.25 + 1.0) = sqrt(1.25) = 1.1180339887...
    //   normalized  = [0.5/1.118034, 1.0/1.118034, 0, 0]
    //               = [0.4472135955, 0.8944271910, 0, 0]
    expect(vec).toHaveLength(4);
    expect(vec![0]).toBeCloseTo(0.4472135955, 6);
    expect(vec![1]).toBeCloseTo(0.8944271910, 6);
    expect(vec![2]).toBeCloseTo(0, 6);
    expect(vec![3]).toBeCloseTo(0, 6);

    // Sanity: unit length.
    const norm = Math.sqrt(vec!.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 6);
  });
});

// ---------------------------------------------------------------------------
// 3 & 4. Edge cases: empty string, unicode, OOV-only — zero vector, no NaN
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — edge cases", () => {
  it("embed(['']) → zero vector of matrix-col length, no NaN", async () => {
    const provider = new StaticEmbeddingProvider(MODEL);
    const [vec] = await provider.embed([""]);
    expect(vec).toHaveLength(4);
    expect(vec!.every((x) => x === 0)).toBe(true);
    expect(vec!.some((x) => Number.isNaN(x))).toBe(false);
  });

  it("OOV-only input ('zzz') → zero vector, no NaN, no throw", async () => {
    const provider = new StaticEmbeddingProvider(MODEL);
    const [vec] = await provider.embed(["zzz"]);
    expect(vec).toHaveLength(4);
    expect(vec!.every((x) => x === 0)).toBe(true);
    expect(vec!.some((x) => Number.isNaN(x))).toBe(false);
  });

  it("unicode input does not throw and yields no NaN", async () => {
    const provider = new StaticEmbeddingProvider(MODEL);
    const [vec] = await provider.embed(["héllo 世界 🌍 hello"]);
    expect(vec).toHaveLength(4);
    expect(vec!.some((x) => Number.isNaN(x))).toBe(false);
    // "hello" still matches row0 → vector is non-zero & unit length.
    const norm = Math.sqrt(vec!.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 6);
  });

  it("empty texts array returns []", async () => {
    const provider = new StaticEmbeddingProvider(MODEL);
    expect(await provider.embed([])).toEqual([]);
  });
});

describe("StaticEmbeddingProvider — Model2Vec inference", () => {
  it("maps embedding rows but weights by original token id, including repeated tokens", async () => {
    await writeFile(safetensorsPath, fixtureSafetensorsBytes({
      mapping: new BigInt64Array([1n, 0n, 2n]),
      weights: new Float64Array([0.75, 4, 1]),
    }));
    // 2 * 0.75 * [0,2] + 4 * [1,0] = [4,3], then scale to unit length.
    const [vec] = await new StaticEmbeddingProvider(MODEL).embed(["hello world hello"]);
    expect(vec).toEqual([expect.closeTo(0.8, 6), expect.closeTo(0.6, 6), 0, 0]);
  });

  it("keeps the mean unscaled for normalize=false and excludes unknowns from its divisor", async () => {
    await writeFile(join(dir, "config.json"), JSON.stringify({ normalize: false }));
    const provider = new StaticEmbeddingProvider("minishlab/potion-base-8M");
    expect(await provider.embed(["hello xyz world"])).toEqual([[0.5, 1, 0, 0]]);
  });

  it("counts an unknown word toward the token limit, as Model2Vec does", async () => {
    await writeFixtures(JSON.stringify({ ...TOKENIZER, truncation: { max_length: 2 } }));
    const [vec] = await new StaticEmbeddingProvider(MODEL).embed(["hello xyz world world"]);
    expect(vec).toEqual([1, 0, 0, 0]);
  });

  it("caps base-8M at 512 tokens even when tokenizer truncation is null", async () => {
    // The longer words keep the character limit (512 × the median token length) out of the way.
    await writeFixtures(fixtureTokenizerJson({ "+": 0, "-": 1, "[UNK]": 2, longer: 3, longest: 4 }));
    const [vec] = await new StaticEmbeddingProvider("minishlab/potion-base-8M")
      .embed(["+".repeat(512) + "-"]);
    expect(vec).toEqual([1, 0, 0, 0]);
  });

  it("lets pending I/O run during a warm batch without reordering the vectors", async () => {
    const provider = new StaticEmbeddingProvider(MODEL);
    await provider.embed(["hello"]);
    let ticked = false;
    setImmediate(() => { ticked = true; });
    // Even a short batch can exhaust a turn when each input is expensive.
    let elapsed = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (elapsed += 50));
    try {
      const vectors = await provider.embed(["world", "hello", "xyz"]);
      expect(ticked).toBe(true);
      expect(vectors).toEqual([[0, 1, 0, 0], [1, 0, 0, 0], [0, 0, 0, 0]]);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("StaticEmbeddingProvider — incompatible model files", () => {
  it.each([
    { name: "mapping", data: new Float64Array(3), error: /mapping.*I64/i },
    { name: "weights", data: new BigInt64Array(3), error: /weights.*F64/i },
    { name: "mapping", data: new BigInt64Array(2), error: /mapping.*3/i },
    { name: "weights", data: new Float64Array(4), error: /weights.*3/i },
    { name: "mapping", data: new BigInt64Array([0n, 1n, -1n]), error: /mapping.*range/i },
    { name: "mapping", data: new BigInt64Array([0n, 1n, 3n]), error: /mapping.*range/i },
    { name: "mapping", data: new BigInt64Array([0n, 1n, 2n ** 53n + 1n]), error: /mapping.*safe/i },
  ])("rejects invalid $name ($data) before using even a valid row", async ({ name, data, error }) => {
    await writeFile(safetensorsPath, fixtureSafetensorsBytes({ [name]: data }));
    await expect(new StaticEmbeddingProvider(MODEL).embed(["hello"])).rejects.toThrow(error);
  });

  it.each([
    { override: { model: { type: "Unigram", vocab: [["hello", 0]] }, pre_tokenizer: { type: "Metaspace" } }, error: /Unigram/ },
    { override: { model: { ...TOKENIZER.model, type: "BPE" } }, error: /BPE/ },
    { override: { normalizer: { type: "NFC" } }, error: /NFC/ },
    { override: { pre_tokenizer: { type: "Metaspace" } }, error: /Metaspace/ },
    { override: { normalizer: { ...TOKENIZER.normalizer, lowercase: false } }, error: /BertNormalizer/ },
    { override: { pre_tokenizer: null }, error: /BertPreTokenizer/ },
  ])("refuses unsupported tokenizer components ($override) instead of guessing", async ({ override, error }) => {
    await writeFixtures(JSON.stringify({ ...TOKENIZER, ...override }));
    await expect(new StaticEmbeddingProvider(MODEL).embed(["hello"])).rejects.toThrow(error);
  });

  it("rejects a bare vocab with no tokenizer pipeline", async () => {
    await writeFixtures(JSON.stringify({ vocab: TOKENIZER.model.vocab }));
    await expect(new StaticEmbeddingProvider(MODEL).embed(["hello"])).rejects.toThrow(/WordPiece/);
  });

  it("rejects an empty WordPiece vocabulary", async () => {
    await writeFixtures(fixtureTokenizerJson({}));
    await expect(new StaticEmbeddingProvider(MODEL).embed(["hello"])).rejects.toThrow(/vocab/i);
  });
});

// ---------------------------------------------------------------------------
// 4b. Row-index OOB skip: id >= rows is silently dropped
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — OOB row-index skip", () => {
  it("token with id === rows (out-of-bounds) is silently dropped; pooling uses only in-bounds rows", async () => {
    // Tokenizer maps "hello"→0 (in-bounds) and "oob"→3 (rows=3, so id 3 is OOB).
    const oobTokenizer = fixtureTokenizerJson({ hello: 0, oob: 3, "[UNK]": 2 });
    await writeFixtures(oobTokenizer);
    wireMockToFixtures();

    const provider = new StaticEmbeddingProvider(MODEL);
    // "hello oob": "oob" is dropped; only row0 [1,0,0,0] contributes.
    // mean = [1,0,0,0], norm = 1 → normalized = [1,0,0,0]
    const [vec] = await provider.embed(["hello oob"]);
    expect(vec).toHaveLength(4);
    expect(vec![0]).toBeCloseTo(1, 6);
    expect(vec![1]).toBeCloseTo(0, 6);
    expect(vec![2]).toBeCloseTo(0, 6);
    expect(vec![3]).toBeCloseTo(0, 6);
  });
});

// ---------------------------------------------------------------------------
// 5. Missing tokenizer file → descriptive error
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — load failures", () => {
  it("descriptive error when tokenizer.json download fails", async () => {
    mockEnsureModelFile.mockImplementation(async (_model, filename) => {
      if (filename === "model.safetensors") return safetensorsPath;
      throw new Error("404 tokenizer.json not found");
    });
    const provider = new StaticEmbeddingProvider(MODEL);
    await expect(provider.embed(["hello"])).rejects.toThrow(/tokenizer|static-embedding/i);
  });

  it("descriptive error when tokenizer.json is malformed JSON", async () => {
    await writeFile(tokenizerPath, "{not valid json");
    const provider = new StaticEmbeddingProvider(MODEL);
    await expect(provider.embed(["hello"])).rejects.toThrow(/tokenizer|static-embedding/i);
  });
});

// ---------------------------------------------------------------------------
// 6. mode parameter accepted and ignored
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — mode is ignored", () => {
  it("query mode === document mode (Model2Vec needs no prefixes)", async () => {
    const provider = new StaticEmbeddingProvider(MODEL);
    const asQuery = await provider.embed(["hello world"], "query");
    const asDoc = await provider.embed(["hello world"], "document");
    expect(asQuery).toEqual(asDoc);
  });
});

// ---------------------------------------------------------------------------
// 7. Module cache: same model does not re-call ensureModelFile; reset re-calls
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — module cache", () => {
  it("second provider for same model reuses cache (no extra ensureModelFile calls)", async () => {
    const p1 = new StaticEmbeddingProvider(MODEL);
    await p1.embed(["hello"]);
    const callsAfterFirst = mockEnsureModelFile.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0); // loaded the model files

    // Verify the mock was called with the correct model + filenames on first load.
    expect(mockEnsureModelFile).toHaveBeenCalledWith(MODEL, "model.safetensors", expect.any(String));
    expect(mockEnsureModelFile).toHaveBeenCalledWith(MODEL, "tokenizer.json", expect.any(String));

    const p2 = new StaticEmbeddingProvider(MODEL);
    await p2.embed(["world"]);
    // Cache hit → no additional downloads.
    expect(mockEnsureModelFile.mock.calls.length).toBe(callsAfterFirst);
  });

  it("_resetStaticProviderForTesting clears cache → re-calls ensureModelFile", async () => {
    const p1 = new StaticEmbeddingProvider(MODEL);
    await p1.embed(["hello"]);
    const callsAfterFirst = mockEnsureModelFile.mock.calls.length;

    _resetStaticProviderForTesting();

    const p2 = new StaticEmbeddingProvider(MODEL);
    await p2.embed(["world"]);
    expect(mockEnsureModelFile.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });
});

// ---------------------------------------------------------------------------
// 8. failedModels guard: retry after failure throws fast without re-downloading
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — failed-model fast-fail guard", () => {
  it("immediate retry after a load failure throws without calling ensureModelFile again", async () => {
    mockEnsureModelFile.mockImplementation(async (_model, filename) => {
      if (filename === "model.safetensors") return safetensorsPath;
      throw new Error("boom: tokenizer fetch failed");
    });

    const provider = new StaticEmbeddingProvider(MODEL);
    await expect(provider.embed(["hello"])).rejects.toThrow(/static-embedding/i);
    const callsAfterFailure = mockEnsureModelFile.mock.calls.length;

    // Retry: should fast-fail via failedStaticModels guard, NOT re-download.
    await expect(provider.embed(["hello"])).rejects.toThrow(/previously failed to load/i);
    expect(mockEnsureModelFile.mock.calls.length).toBe(callsAfterFailure);
  });

  it("reset clears the failed-model guard so a fixed model can load", async () => {
    // First: make it fail.
    mockEnsureModelFile.mockImplementationOnce(async () => {
      throw new Error("transient failure");
    });
    const p1 = new StaticEmbeddingProvider(MODEL);
    await expect(p1.embed(["hello"])).rejects.toThrow();

    // Reset clears failedStaticModels; rewire mock to succeed.
    _resetStaticProviderForTesting();
    wireMockToFixtures();

    const p2 = new StaticEmbeddingProvider(MODEL);
    const [vec] = await p2.embed(["hello"]);
    expect(vec).toHaveLength(4);
  });
});

describe("Model2Vec — BERT WordPiece token ids after removing [UNK]", () => {
  const vocab = {
    "[UNK]": 0, cafe: 1, foo: 2, bar: 3, foobar: 4, "##s": 5, "##bar": 6,
    日: 7, 本: 8, 語: 9, _: 10, "-": 11, "—": 12, "$": 13, "+": 14, "<": 15,
    "=": 16, ">": 17, "^": 18, "`": 19, "|": 20, "~": 21, a: 22, "##a": 23,
    "[": 24, "]": 25, unk: 26, "[CLS]": 27, "οδοσ": 28,
  };
  const tokenizer = parseTokenizer({
    ...TOKENIZER,
    model: { ...TOKENIZER.model, vocab },
    added_tokens: [{ id: 0, content: "[UNK]" }, { id: 27, content: "[CLS]" }],
  });

  it.each([
    ["strips composed and decomposed accents", "CAFÉ cafe\u0301", [1, 1]],
    ["isolates CJK characters even beside Latin text", "foo日本語bar", [2, 7, 8, 9, 3]],
    ["removes controls without splitting a word", "fo\u0000o\u200bba\ufffdr\tbar", [4, 3]],
    ["keeps ASCII and Unicode punctuation", "foo_-—$+<=>^`|~bar", [2, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 3]],
    ["uses the longest match across camelCase", "fooBar", [4]],
    ["requires ## for continuation", "fooBars", [4, 5]],
    ["discards the whole unknown word", "fooxbar foo", [2]],
    ["does not treat emoji as punctuation", "foo🙂bar", []],
    ["drops a splittable word over 100 characters", "a".repeat(150), []],
    ["reads a literal added token as one token", "foo[UNK]bar [CLS] [unk]", [2, 3, 27, 24, 26, 25]],
    ["lowercases a sigma at the end of a word like any other", "ΟΔΟΣ", [28]],
    ["keeps an unassigned character, which makes its word unknown", "\u0378foo bar", [3]],
    ["stops after 512 characters per median token length", " ".repeat(512) + "foo", []],
  ] as const)("%s", (_bug, text, expected) => {
    expect(tokenize(text, tokenizer, 29)).toEqual(expected);
  });
});

// ---------------------------------------------------------------------------
// CRITICAL-1: Cache stampede — concurrent first embeds must share ONE load
// promise, not trigger parallel duplicate downloads.
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — concurrent load (no stampede)", () => {
  it("two concurrent embed() calls on a fresh provider share the model, tokenizer and config downloads", async () => {
    // Both providers race simultaneously — neither has a cached model yet.
    const p1 = new StaticEmbeddingProvider(MODEL);
    const p2 = new StaticEmbeddingProvider(MODEL);

    // Launch both embeds concurrently without awaiting either.
    const [res1, res2] = await Promise.all([p1.embed(["hello"]), p2.embed(["world"])]);

    expect(mockEnsureModelFile.mock.calls.length).toBe(3);
    expect(mockEnsureModelFile).toHaveBeenCalledWith(MODEL, "config.json", expect.any(String));
    expect(mockEnsureModelFile).toHaveBeenCalledWith(MODEL, "model.safetensors", expect.any(String));
    expect(mockEnsureModelFile).toHaveBeenCalledWith(MODEL, "tokenizer.json", expect.any(String));

    // Both embeds return correct identical vectors for their respective inputs.
    expect(res1[0]).toHaveLength(4);
    expect(res2[0]).toHaveLength(4);
    // hello → row 0 [1,0,0,0] → normalized [1,0,0,0]
    expect(res1[0]![0]).toBeCloseTo(1, 6);
    expect(res1[0]![1]).toBeCloseTo(0, 6);
    // world → row 1 [0,2,0,0] → normalized [0,1,0,0]
    expect(res2[0]![0]).toBeCloseTo(0, 6);
    expect(res2[0]![1]).toBeCloseTo(1, 6);
  });
});

// ---------------------------------------------------------------------------
// CRITICAL-2: Cooldown-based retry — transient failure must not permanently
// brick the model. After STATIC_FAILURE_COOLDOWN_MS, a retry is allowed.
// ---------------------------------------------------------------------------

describe("StaticEmbeddingProvider — failure cooldown (no permanent brick)", () => {
  it("failure within cooldown fast-fails WITHOUT new ensureModelFile calls", async () => {
    mockEnsureModelFile.mockImplementation(async (_model, filename) => {
      if (filename === "model.safetensors") return safetensorsPath;
      throw new Error("boom: tokenizer fetch failed");
    });

    const provider = new StaticEmbeddingProvider(MODEL);
    await expect(provider.embed(["hello"])).rejects.toThrow(/static-embedding/i);
    const callsAfterFailure = mockEnsureModelFile.mock.calls.length;

    // Immediate retry: should fast-fail via cooldown guard, NOT re-download.
    await expect(provider.embed(["hello"])).rejects.toThrow(/previously failed to load/i);
    expect(mockEnsureModelFile.mock.calls.length).toBe(callsAfterFailure);
  });

  it("after cooldown expires, retry is allowed and can succeed", async () => {
    vi.useFakeTimers();
    try {
      // Trigger a failure.
      mockEnsureModelFile.mockImplementation(async (_model, filename) => {
        if (filename === "model.safetensors") return safetensorsPath;
        throw new Error("transient network failure");
      });

      const p1 = new StaticEmbeddingProvider(MODEL);
      await expect(p1.embed(["hello"])).rejects.toThrow(/static-embedding/i);
      const callsAfterFailure = mockEnsureModelFile.mock.calls.length;

      // Advance time past the cooldown.
      vi.setSystemTime(Date.now() + STATIC_FAILURE_COOLDOWN_MS + 1000);

      // Re-wire mock to succeed.
      wireMockToFixtures();

      // Now a new provider can load successfully.
      const p2 = new StaticEmbeddingProvider(MODEL);
      const [vec] = await p2.embed(["hello"]);
      expect(vec).toHaveLength(4);

      // ensureModelFile was called again after cooldown (retry happened).
      expect(mockEnsureModelFile.mock.calls.length).toBeGreaterThan(callsAfterFailure);
    } finally {
      vi.useRealTimers();
    }
  });
});

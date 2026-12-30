import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";

// A two-dimensional vocabulary lookup (ONNX Gather, opset 13). Rows 5
// and 6 are [1,0] and [0,1]. Special tokens map to zero. No model download.
const weights = Buffer.from(
  "CAg62wEKLwoHd2VpZ2h0cwoJaW5wdXRfaWRzEhFsYXN0X2hpZGRlbl9zdGF0ZSIGR2F0aGVyEgdtaW5pbWFs" +
  "KkkIBwgCEAFCB3dlaWdodHNKOAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIA/AAAA" +
  "AAAAAAAAAIA/WiMKCWlucHV0X2lkcxIWChQIBxIQCgcSBWJhdGNoCgUSA3NlcWIvChFsYXN0X2hpZGRlbl9zdGF0" +
  "ZRIaChgIARIUCgcSBWJhdGNoCgUSA3NlcQoCCAJCAhAN",
  "base64",
);

function createFixture(dir) {
  mkdirSync(join(dir, "onnx"), { recursive: true });
  writeFileSync(join(dir, "onnx/model_quantized.onnx"), weights);
  const json = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  json("config.json", {
    architectures: ["BertModel"], model_type: "bert", hidden_size: 2, max_position_embeddings: 64,
    num_attention_heads: 1, num_hidden_layers: 1, vocab_size: 7,
  });
  json("tokenizer_config.json", {
    tokenizer_class: "BertTokenizer", model_max_length: 64, unk_token: "[UNK]", cls_token: "[CLS]",
    sep_token: "[SEP]", pad_token: "[PAD]", mask_token: "[MASK]", do_lower_case: true,
  });
  json("tokenizer.json", {
    version: "1.0", truncation: null, padding: null, added_tokens: [],
    normalizer: { type: "BertNormalizer", clean_text: true, handle_chinese_chars: true, strip_accents: null, lowercase: true },
    pre_tokenizer: { type: "BertPreTokenizer" },
    post_processor: { type: "BertProcessing", sep: ["[SEP]", 3], cls: ["[CLS]", 2] },
    decoder: { type: "WordPiece", prefix: "##", cleanup: true },
    model: {
      type: "WordPiece", unk_token: "[UNK]", continuing_subword_prefix: "##", max_input_chars_per_word: 100,
      vocab: { "[PAD]": 0, "[UNK]": 1, "[CLS]": 2, "[SEP]": 3, "[MASK]": 4, cat: 5, dog: 6 },
    },
  });
}

export async function checkLocalModel(dist, mode) {
  const { importTransformers } = await import(pathToFileURL(join(dist, "search/optional-transformers.js")));
  if (mode === "minimal") {
    await assert.rejects(importTransformers, { code: "ERR_MODULE_NOT_FOUND" });
    return;
  }
  if (mode === "cpu") {
    const require = createRequire(join(dist, "search/optional-transformers.js"));
    const locked = JSON.parse(readFileSync(join(dist, "package-lock.json"), "utf8")).packages;
    for (const name of ["@huggingface/transformers", "onnxruntime-node", "adm-zip"]) {
      const dir = join(dist, "node_modules", name);
      assert.ok(require.resolve(name).startsWith(dir + sep));
      const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      assert.equal(version, locked[`node_modules/${name}`].version);
    }
  }
  const { env } = await importTransformers();
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useFSCache = false;
  const { LocalProvider, disposeLocalPipelines } = await import(pathToFileURL(join(dist, "search/semantic.js")));
  const model = join(process.cwd(), "mini-bert");
  createFixture(model);
  try {
    assert.deepEqual(await new LocalProvider(model, 2).embed(["cat", "dog"]), [[1, 0], [0, 1]]);
  } finally {
    await disposeLocalPipelines();
  }
  console.log(`Local model passed offline (${mode})`);
}

// The BERT WordPiece pipeline used by potion-code-16M and potion-base-8M.
const DEFAULT_MAX_LENGTH = 512;
const MAX_WORD_CHARS = 100;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export interface Tokenizer {
  vocab: Map<string, number>;
  /** Literals such as `[UNK]` that become one token before any normalization. */
  added: Map<string, number>;
  maxLength: number;
  /** Characters read from a text. Model2Vec allows the median token length for each of `maxLength` tokens. */
  maxChars: number;
}

export function parseTokenizer(raw: unknown): Tokenizer {
  if (!isObject(raw)) throw new Error("static-embedding: tokenizer.json must be a JSON object");
  const { model, normalizer, pre_tokenizer: pre, truncation } = raw;
  if (!isObject(model) || model.type !== "WordPiece")
    throw new Error(`static-embedding: unsupported tokenizer ${isObject(model) ? model.type : "missing"}, expected WordPiece`);
  if (!isObject(normalizer) || normalizer.type !== "BertNormalizer" ||
      normalizer.clean_text !== true || normalizer.handle_chinese_chars !== true ||
      normalizer.lowercase !== true || (normalizer.strip_accents ?? true) !== true)
    throw new Error(`static-embedding: unsupported normalizer ${isObject(normalizer) ? normalizer.type : "missing"}, expected lowercase BertNormalizer with cleaning, CJK handling and accent stripping`);
  if (!isObject(pre) || pre.type !== "BertPreTokenizer")
    throw new Error(`static-embedding: unsupported pre-tokenizer ${isObject(pre) ? pre.type : "missing"}, expected BertPreTokenizer`);
  if (model.unk_token !== "[UNK]" || model.continuing_subword_prefix !== "##" ||
      model.max_input_chars_per_word !== MAX_WORD_CHARS)
    throw new Error("static-embedding: unsupported WordPiece settings, expected [UNK], ## and a 100-character limit");

  const maxLength = truncation === null || truncation === undefined
    ? DEFAULT_MAX_LENGTH
    : isObject(truncation) && truncation.max_length;
  if (typeof maxLength !== "number" || !Number.isSafeInteger(maxLength) || maxLength <= 0)
    throw new Error("static-embedding: invalid tokenizer.json truncation.max_length");

  if (!isObject(model.vocab)) throw new Error("static-embedding: tokenizer.json missing a usable vocab map");
  const vocab = new Map<string, number>();
  for (const [token, id] of Object.entries(model.vocab)) {
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0)
      throw new Error("static-embedding: invalid token id in tokenizer.json vocab");
    vocab.set(token, id);
  }
  if (!vocab.has("[UNK]")) throw new Error("static-embedding: tokenizer.json vocab is missing [UNK]");

  const added = new Map<string, number>();
  for (const token of Array.isArray(raw.added_tokens) ? raw.added_tokens : []) {
    if (!isObject(token) || typeof token.content !== "string" || !token.content ||
        typeof token.id !== "number" || !Number.isSafeInteger(token.id) || token.id < 0)
      throw new Error("static-embedding: invalid added_tokens in tokenizer.json");
    added.set(token.content, token.id);
  }
  const lengths = [...vocab.keys()].map((token) => token.length).sort((a, b) => a - b);
  return { vocab, added, maxLength, maxChars: maxLength * Math.max(1, lengths[lengths.length >> 1]!) };
}

// BERT isolates these ideograph blocks, leaving kana and Hangul together.
const CJK = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2A6DF}\u{2A700}-\u{2B73F}\u{2B740}-\u{2B81F}\u{2B820}-\u{2CEAF}\u{2F800}-\u{2FA1F}]/gu;
// BertPreTokenizer includes ASCII punctuation outside Unicode category P.
const WORDS = /[\p{P}$+<=>^`|~]|[^\s\p{P}$+<=>^`|~]+/gu;

function normalize(text: string): string {
  return text
    .replace(/[\t\n\r]/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\uFFFD]/gu, "")
    .replace(CJK, " $& ")
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    // toLowerCase() alone gives a final sigma at the end of a word. BERT lowercases each character by itself.
    .replaceAll("Σ", "σ")
    .toLowerCase();
}

/** Greedy WordPiece. Empty when a failed suffix makes the entire word one [UNK]. */
function wordPiece(word: string, vocab: Map<string, number>, rows: number): number[] {
  // The limit counts Unicode scalar values, including astral characters once.
  if (word.length > 2 * MAX_WORD_CHARS) return [];
  if (word.length > MAX_WORD_CHARS && [...word].length > MAX_WORD_CHARS) return [];
  const ids: number[] = [];
  let start = 0;
  while (start < word.length) {
    const prefix = start === 0 ? "" : "##";
    let end = word.length;
    for (; end > start; end--) {
      const id = vocab.get(prefix + word.slice(start, end));
      if (id !== undefined && id < rows) {
        ids.push(id);
        break;
      }
    }
    if (end === start) return [];
    start = end;
  }
  return ids;
}

/** Splits off the added tokens, which match the raw text only. */
function* segments(text: string, added: Map<string, number>): Generator<string | number> {
  let start = 0;
  while (start < text.length) {
    let next = text.length;
    let found = "";
    for (const token of added.keys()) {
      const at = text.indexOf(token, start);
      if (at !== -1 && at < next) {
        next = at;
        found = token;
      }
    }
    if (next > start) yield text.slice(start, next);
    if (found) yield added.get(found)!;
    start = next + found.length;
  }
}

/** Unknown words count toward the token limit, then leave the result. */
export function tokenize(text: string, tokenizer: Tokenizer, rows: number): number[] {
  const { vocab, added, maxLength, maxChars } = tokenizer;
  const unk = vocab.get("[UNK]")!;
  const input = text.length > maxChars ? Array.from(text.slice(0, 2 * maxChars)).slice(0, maxChars).join("") : text;
  const ids: number[] = [];
  collect: for (const segment of segments(input, added)) {
    if (typeof segment === "number") {
      ids.push(segment < rows ? segment : unk);
      if (ids.length >= maxLength) break;
      continue;
    }
    for (const [word] of normalize(segment).matchAll(WORDS)) {
      const pieces = wordPiece(word, vocab, rows);
      if (pieces.length === 0) ids.push(unk);
      else ids.push(...pieces);
      if (ids.length >= maxLength) break collect;
    }
  }
  return ids.slice(0, maxLength).filter((id) => id !== unk);
}

export interface StaticEmbeddings {
  matrix: Float32Array;
  cols: number;
  mapping: BigInt64Array | undefined;
  weights: Float64Array | undefined;
  normalize: boolean;
}

/** Mapping selects the row. Weights are per original token, including duplicates. */
export function embedOne(ids: number[], model: StaticEmbeddings): number[] {
  const { matrix, cols, mapping, weights } = model;
  const acc = new Array<number>(cols).fill(0);
  if (ids.length === 0) return acc;
  for (const id of ids) {
    const base = (mapping ? Number(mapping[id]) : id) * cols;
    const weight = weights?.[id] ?? 1;
    for (let c = 0; c < cols; c++) acc[c]! += matrix[base + c]! * weight;
  }
  for (let c = 0; c < cols; c++) acc[c]! /= ids.length;
  if (!model.normalize) return acc;

  let normSq = 0;
  for (const v of acc) normSq += v * v;
  const norm = Math.sqrt(normSq);
  if (norm > 0) {
    for (let c = 0; c < cols; c++) acc[c]! /= norm;
  }
  return acc;
}

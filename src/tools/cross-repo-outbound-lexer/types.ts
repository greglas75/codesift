export type OutboundCallee = "fetch" | "axios" | "got" | "ky";

export interface UrlLiteral {
  kind: "string" | "template";
  /** Raw content between quotes/backticks, escape sequences intact. */
  raw: string;
}

export interface LexerOutboundCall {
  callee: OutboundCallee;
  /** HTTP method from callee name (axios.get → "GET"). A bare fetch()/ky() leaves it undefined. */
  method?: string;
  urlLiteral: UrlLiteral;
  /** Source offset immediately after the closing URL quote/backtick. */
  urlEnd: number;
  /** Source offset of the call's closing parenthesis; null when the source never closes it. */
  argumentsEnd: number | null;
  /** The first non-whitespace token after the closing quote/backtick. */
  nextCodeToken: string;
  /** 1-based line number of the call keyword. */
  line: number;
}

export type LexerState =
  | "code"
  | "lineComment"
  | "blockComment"
  | "singleString"
  | "doubleString"
  | "template"
  | "regex";

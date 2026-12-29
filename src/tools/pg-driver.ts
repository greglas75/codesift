/**
 * Driver discovery and loading for PostgreSQL introspection.
 * `pg` is an optional dependency — the import is dynamic so this module loads
 * cleanly even when `pg` is not installed.
 */

/** Minimal subset of the pg Client API we actually use. */
export interface PgClientLike {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}

/** Success shape: the Client constructor wrapped in a plain object. */
export interface PgClientCtor {
  ClientCtor: new (cfg: { connectionString: string; connectionTimeoutMillis: number }) => PgClientLike;
}

/** Error shape returned when pg is absent or the import fails. */
export interface PgLoadError {
  error: string;
}

// Dynamic import keeps pg entirely optional at the type level. The specifier is a variable so tsc does
// not resolve "pg" as a static module (TS2307 when @types/pg is absent).
const PG_SPECIFIER: string = "pg";

/**
 * Dynamically loads the `pg` package and returns its `Client` constructor.
 *
 * Returns a structured `{ error }` object — never throws — so callers can
 * check for the error case without a try/catch at the call site.
 */
type PgModuleShape = {
  default?: { Client?: new (cfg: { connectionString: string; connectionTimeoutMillis: number }) => PgClientLike };
  Client?: new (cfg: { connectionString: string; connectionTimeoutMillis: number }) => PgClientLike;
};

const PG_NOT_INSTALLED = "pg not installed. Run: npm install pg";

/** True only when `pg` itself is absent; a missing dependency OF pg names another package. */
function isPgMissing(err: unknown): boolean {
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown };
  return (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND")
    && /Cannot find (?:package|module) ['"]pg['"]/.test(String(message));
}

export async function loadPgClient(
  importPg: () => Promise<unknown> = () => import(/* @vite-ignore */ PG_SPECIFIER),
): Promise<PgClientCtor | PgLoadError> {
  try {
    const mod = (await importPg()) as PgModuleShape;
    // Handle both ESM default-export and CJS named-export shapes.
    const ClientCtor = mod.default?.Client ?? mod.Client;
    if (!ClientCtor) return { error: "pg failed to load: the package has no Client export" };
    return { ClientCtor };
  } catch (err: unknown) {
    if (isPgMissing(err)) return { error: PG_NOT_INSTALLED };
    const reason = (err instanceof Error ? err.message : String(err)).split("\n")[0];
    return { error: `pg failed to load: ${reason}` };
  }
}

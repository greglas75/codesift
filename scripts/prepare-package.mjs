import { chmodSync } from "node:fs";
import "./bundle-prisma.mjs";
import "./prepare-cpu-runtime.mjs";
import { copyVerifiedGrammars } from "./download-wasm.ts";

copyVerifiedGrammars("src/parser/languages", "dist/parser/languages");
if (process.platform !== "win32") {
  for (const bin of ["dist/cli.js", "dist/server.js"]) chmodSync(bin, 0o755);
}

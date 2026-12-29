import { inspectCwdValue } from "../server-helpers/client-directory.js";
import type { Flags } from "./args.js";
import { output } from "./args.js";
import { readClientEntries } from "./client-entries.js";
import { isClientPlaceholder } from "./setup/mcp.js";

interface CwdFinding {
  file: string;
  project?: string;
  cwd: string;
  problem: string;
}

/**
 * `codesift doctor` — list client entries whose `?cwd=` names a directory that is not there.
 *
 * Such an entry fails every call that does not pass `repo=`, and the client shows a healthy
 * connection. It only reads: which directory an entry should name is the owner's decision.
 */
export async function handleDoctor(_args: string[], flags: Flags): Promise<void> {
  const { entries, unreadable } = readClientEntries();
  const broken: CwdFinding[] = [];
  const unused: CwdFinding[] = [];
  for (const { file, project, url } of entries) {
    const query = /^[^?#]*\?([^#]*)/.exec(url)?.[1] ?? "";
    const cwd = new URLSearchParams(query).get("cwd");
    // `${workspaceFolder}` is correct in a config: the client expands it per window. Clients match the
    // literal text, so a percent-encoded one is never expanded and is reported.
    if (!cwd) continue;
    if (isClientPlaceholder(cwd)) {
      // Match the first cwd, just as URLSearchParams.get does, even for an encoded key.
      const field = query.split("&").find((part) => new URLSearchParams(part).has("cwd"));
      if (field?.slice(field.indexOf("=") + 1) === cwd) continue;
    }
    const { problem } = inspectCwdValue(cwd);
    if (problem === undefined) continue;
    // An entry for a project directory that is gone as well reaches no session: litter, not a fault.
    const reachable = project === undefined || inspectCwdValue(project).problem === undefined;
    (reachable ? broken : unused).push({ file, ...(project === undefined ? {} : { project }), cwd, problem });
  }

  output({
    status: broken.length > 0 ? "problems" : unreadable.length > 0 ? "incomplete" : "ok",
    http_entries_checked: entries.length,
    broken_cwd: broken,
    unused_entries: unused,
    ...(unreadable.length > 0 ? { unreadable_configs: unreadable } : {}),
    ...(broken.length > 0
      ? { fix: "In the project's main checkout run `codesift setup <client> --http --project`, or edit the cwd in the listed file." }
      : {}),
  }, flags);
  if (broken.length > 0 || unreadable.length > 0) process.exitCode = 1;
}

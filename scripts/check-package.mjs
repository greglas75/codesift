import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkGrammarPaths } from "./check-grammars.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const severities = new Set(["info", "low", "moderate", "high", "critical"]);

// npm counts affected parents too. Compare the actual advisories, including
// several on a single dependency, even when the total number has gone down.
function advisories(report) {
  const entries = report?.vulnerabilities;
  if (report?.auditReportVersion !== 2 || report.error || !entries ||
      typeof entries !== "object" || Array.isArray(entries) ||
      Object.keys(entries).length !== report.metadata?.vulnerabilities?.total) {
    throw new Error("Incomplete npm audit report");
  }
  const result = new Map();
  const affectedParents = new Map();
  const explained = new Set();
  for (const [name, entry] of Object.entries(entries)) {
    if (!severities.has(entry?.severity) || !Array.isArray(entry.via) || !entry.via.length) {
      throw new Error("Invalid npm audit entry");
    }
    for (const issue of entry.via) {
      if (typeof issue === "string" && Object.hasOwn(entries, issue)) {
        if (!affectedParents.has(issue)) affectedParents.set(issue, []);
        affectedParents.get(issue).push(name);
        continue;
      }
      if (!Number.isSafeInteger(issue?.source) || !severities.has(issue.severity)) {
        throw new Error("Invalid npm audit advisory");
      }
      result.set(`${name}#${issue.source}`, issue.severity);
      explained.add(name);
    }
  }
  // A valid issue in one subtree cannot account for a disconnected cycle
  // elsewhere. A Set iterator visits newly added parents just once.
  for (const name of explained) {
    for (const parent of affectedParents.get(name) ?? []) explained.add(parent);
  }
  if (explained.size !== Object.keys(entries).length) throw new Error("Unresolved npm audit references");
  return result;
}

export function compareProductionAudits(repository, consumer) {
  const current = advisories(repository);
  const installed = advisories(consumer);
  const blocked = [];
  for (const [id, severity] of installed) {
    if (!current.has(id) || severity === "high" || severity === "critical") blocked.push(id);
  }
  return { repository: current.size, consumer: installed.size, blocked: blocked.sort() };
}

// npm audit of a consumer cannot see packages compiled into a JS file.
export function checkBundledDependencies(report, inventory, packages) {
  if (!Array.isArray(inventory) || !inventory.length) throw new Error("Invalid bundle inventory");
  const versions = new Set(Object.entries(packages).map(([path, pkg]) =>
    `${path.split("node_modules/").at(-1)}@${pkg.version}`));
  const names = new Set();
  for (const item of inventory) {
    const { name, version } = item ?? {};
    if (typeof name !== "string" || !name || typeof version !== "string" || !version) {
      throw new Error("Invalid bundle inventory");
    }
    if (!versions.has(`${name}@${version}`)) throw new Error(`Stale bundle: ${name}@${version}. Run npm run build.`);
    names.add(name);
  }
  for (const id of advisories(report).keys()) {
    if (names.has(id.split("#")[0])) throw new Error(`Advisory in bundled dependency: ${id}`);
  }
}

export function checkRepairAudit(report) {
  const issues = [...advisories(report).keys()];
  if (issues.length) throw new Error(`Advisories in CPU repair lock: ${issues.join(", ")}`);
}

function npm(cwd, command, ...args) {
  const cli = process.env.npm_execpath;
  if (!cli) throw new Error("Run via npm run check:package");
  const result = spawnSync(process.execPath, [cli, command, ...args, "--json", "--ignore-scripts"], {
    cwd, encoding: "utf8", timeout: 180_000, maxBuffer: 8 * 1024 * 1024,
  });
  // npm audit exits 1 for findings as well as some registry failures.
  if (result.error || (result.status !== 0 && !(command === "audit" && result.status === 1))) {
    throw new Error(`npm ${command} failed (${result.error?.code ?? result.signal ?? result.status})`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`npm ${command} did not return JSON`);
  }
}

function audit(cwd) {
  return npm(cwd, "audit", "--package-lock-only", "--omit=dev", "--include=optional");
}

export function packedCli(report) {
  // npm 11 returns an array. npm 12 keys the same records by package name.
  const artifacts = Object.values(report ?? {});
  const [artifact] = artifacts;
  if (artifacts.length !== 1 || artifact?.name !== "codesift-mcp" ||
      !/^codesift-mcp-[\w.+-]+\.tgz$/.test(artifact.filename) || !Array.isArray(artifact.files)) {
    throw new Error("Expected one codesift-mcp tarball from npm pack");
  }
  return artifact;
}

function runIsolated(cwd, mode) {
  const repair = mode === "repair";
  const installed = join(cwd, "node_modules/codesift-mcp");
  const entry = repair ? join(installed, "postinstall.mjs") : join(root, "scripts/check-installed.mjs");
  const result = spawnSync(process.execPath, [entry, mode], {
    cwd: repair ? installed : cwd, timeout: repair ? 420_000 : 90_000, stdio: "inherit",
    env: {
      // The actual postinstall also configures editors and Git. Keep every write
      // in the disposable consumer, even for a global npm lifecycle.
      PATH: process.env.PATH, HOME: cwd, USERPROFILE: cwd, SystemRoot: process.env.SystemRoot,
      TEMP: cwd, TMP: cwd, TMPDIR: cwd,
      GIT_CONFIG_GLOBAL: join(cwd, ".gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
      ...(repair && { npm_config_global: "true", npm_config_omit: "dev\n\noptional", npm_config_include: "optional" }),
      npm_config_cache: process.env.npm_config_cache,
      DO_NOT_TRACK: "1", CODESIFT_DATA_DIR: join(cwd, ".data"), CODESIFT_NATIVE: "0",
      CODESIFT_DISABLE_LOCAL_EMBEDDINGS: "1", CODESIFT_INDEX_EMBEDDINGS: "0",
    },
  });
  if (result.status !== 0) {
    const reason = result.error?.code ?? result.signal ?? result.status;
    throw new Error(`Packed CLI failed the ${mode} installation check (${reason})`);
  }
}

function checkPackage() {
  const dir = mkdtempSync(join(tmpdir(), "codesift-consumer-"));
  try {
    const artifact = packedCli(npm(root, "pack", "--pack-destination", dir));
    checkGrammarPaths(artifact.files);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true }));
    npm(dir, "install", "--no-audit", "--no-fund", "--include=optional", join(dir, artifact.filename));
    const dist = join(dir, "node_modules/codesift-mcp/dist");
    const inventory = join(dist, "tools/prisma-dependencies.json");
    checkBundledDependencies(
      npm(root, "audit", "--package-lock-only", "--include=dev", "--include=optional"),
      JSON.parse(readFileSync(inventory, "utf8")),
      JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages,
    );
    const result = compareProductionAudits(audit(root), audit(dir));
    console.log(`Production advisories: checkout=${result.repository} consumer=${result.consumer}`);
    if (result.blocked.length) throw new Error(`New or serious consumer advisories: ${result.blocked.join(", ")}`);
    checkRepairAudit(audit(dist));
    // Intel Macs need the postinstall repair even with all optional packages present.
    if (process.platform === "darwin" && process.arch === "x64") {
      runIsolated(dir, "repair");
    }
    runIsolated(dir, "full");
    npm(dir, "ci", "--no-audit", "--no-fund", "--omit=optional");
    runIsolated(dir, "minimal");
    // Exercise the real postinstall repair on its supported targets. The other
    // platforms still verify that the lock is complete and the model works.
    if (process.arch === "x64" && ["linux", "darwin"].includes(process.platform)) {
      runIsolated(dir, "repair");
    } else {
      npm(dist, "ci", "--no-fund", "--no-audit", "--include=optional");
    }
    runIsolated(dir, "cpu");
    console.log("Packed server passed with and without optional dependencies");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Node 20 lacks import.meta.main. argv may name a link to this script.
if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  try {
    checkPackage();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

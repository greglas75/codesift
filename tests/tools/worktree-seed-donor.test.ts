// Which index the seed copies FROM.
//
// It used to be the parent checkout, unconditionally, and that is wrong for how these worktrees get
// made. Measured 2026-09-02 on tgm-survey-platform: the main checkout sat on
// `chore/stryker-native-mutation-setup`, 5,324 files away from develop. Every worktree cut from
// develop had to rewrite 5,044 files, blew the catch-up ceiling and fell back to a full index —
// 216 s median, 9,490 s at the tail.
//
// The workload is what makes it more than one bad choice: ten worktrees are created at once from
// the SAME develop commit. The first pays a full index; the other nine are byte-identical to it and
// each paid their own, because the only donor ever considered was on an unrelated branch.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EXTRACTOR_VERSIONS } from "../../src/tools/index-shared.js";
import { headHistory, pickSeedDonor, withDivergedDistances } from "../../src/tools/index-tools/worktree-seed.js";
import { registerRepo } from "../../src/storage/registry.js";
import { DatabaseSync } from "node:sqlite";
import { sqlitePathFor } from "../../src/storage/index-store.js";

const HEAD = "a".repeat(40);
const PARENT_COMMIT = "b".repeat(40);

let dir: string;
let registryPath: string;

function indexPathFor(name: string): string {
  return join(dir, `${name}.index.json`);
}

function stamp(indexPath: string, versions: Record<string, string> | string | null): void {
  const db = new DatabaseSync(sqlitePathFor(indexPath));
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); DELETE FROM meta");
  if (versions !== null) {
    db.prepare("INSERT INTO meta (key, value) VALUES ('extractor_version', ?)")
      .run(typeof versions === "string" ? versions : JSON.stringify(versions));
  }
  db.close();
}

/** A donor is only usable if its database actually exists, so the fixture creates one. */
async function register(
  name: string, commit: string | undefined, withDb = true, fileCount?: number, rootExists = true,
): Promise<string> {
  const index_path = indexPathFor(name);
  if (withDb) stamp(index_path, { ...EXTRACTOR_VERSIONS });
  if (rootExists) mkdirSync(join(dir, name), { recursive: true });
  await registerRepo(registryPath, {
    name,
    root: join(dir, name),
    index_path,
    ...(commit !== undefined ? { last_git_commit: commit } : {}),
    ...(fileCount !== undefined ? { file_count: fileCount } : {}),
  } as never);
  return index_path;
}

const parentEntry = () => ({
  root: join(dir, "parent"),
  index_path: indexPathFor("parent"),
  last_git_commit: PARENT_COMMIT,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cs-donor-"));
  registryPath = join(dir, "registry.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("pickSeedDonor", () => {
  it("prefers a sibling already indexed at the same commit", async () => {
    // The ten-at-once case: the first worktree indexed becomes a perfect donor for the rest.
    await register("parent", PARENT_COMMIT);
    await register("sibling", HEAD);

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD);

    expect(donor.name).toBe("sibling");
    expect(donor.sameCommit).toBe(true);
    // The catch-up diffs from whatever commit is recorded here, so it must be the DONOR's — the
    // parent's would make the seed describe a state the copied content is not in.
    expect(donor.commit).toBe(HEAD);
  });

  it("uses the parent when the parent is itself at that commit", async () => {
    await register("parent", HEAD);
    const donor = await pickSeedDonor(
      registryPath, "parent", { ...parentEntry(), last_git_commit: HEAD }, HEAD,
    );
    expect(donor.name).toBe("parent");
    expect(donor.sameCommit).toBe(true);
  });

  it("falls back to the parent when no sibling matches", async () => {
    await register("parent", PARENT_COMMIT);
    await register("sibling", "c".repeat(40));

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD);

    expect(donor.name).toBe("parent");
    expect(donor.sameCommit).toBe(false);
    expect(donor.commit).toBe(PARENT_COMMIT);
  });

  it("ignores a matching sibling whose database is missing", async () => {
    // A registry row is not an index. Copying from a path that is not there would fail after the
    // decision, where the parent was available all along.
    await register("parent", PARENT_COMMIT);
    await register("ghost", HEAD, false);

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD);

    expect(donor.name).toBe("parent");
  });

  it("falls back to the parent when this tree's HEAD is unknown", async () => {
    await register("parent", PARENT_COMMIT);
    await register("sibling", HEAD);

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), null);

    expect(donor.name).toBe("parent");
    expect(donor.sameCommit).toBe(false);
  });

  it("ignores a matching sibling whose worktree was removed", async () => {
    // Registered until prune, but its base snapshot runs git in a root that is gone (spawn ENOENT).
    await register("parent", PARENT_COMMIT);
    await register("removed", HEAD, true, undefined, false);

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD);

    expect(donor.name).toBe("parent");
  });
});

// Same commit was not enough. Measured 2026-10-09: the parent sat 943 commits behind develop, 16,916
// files away, and 216 seeds were declined ("13173 files differ (> 2172)") while siblings sat a few
// commits from HEAD — each decline a full index and a full re-embed of ~450k symbols.
describe("pickSeedDonor — nearest commit in HEAD's history", () => {
  const near = "d".repeat(40);
  const far = "e".repeat(40);
  const history = new Map([[HEAD, 0], [near, 3], [far, 40], [PARENT_COMMIT, 943]]);

  it("takes the sibling nearest in history over a parent far behind", async () => {
    await register("parent", PARENT_COMMIT);
    await register("far", far);
    await register("near", near);

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD, history);

    expect(donor.name).toBe("near");
    expect(donor.distance).toBe(3);
    expect(donor.sameCommit).toBe(false);
    // The catch-up diffs from here, so it is the donor's commit.
    expect(donor.commit).toBe(near);
  });

  it("ignores an index whose commit is not in this tree's history", async () => {
    // Not in history means not provably this repository's content — e.g. a sibling on a branch that
    // diverged, or an unrelated repo. The parent is the better-understood fallback.
    await register("parent", PARENT_COMMIT);
    await register("diverged", "f".repeat(40));

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD, history);

    expect(donor.name).toBe("parent");
    expect(donor.distance).toBe(943);
  });

  it("breaks a tie toward the donor that already has vectors", async () => {
    await register("parent", PARENT_COMMIT);
    await register("bare", near);
    const withVectors = await register("vectors", near);
    writeFileSync(withVectors.replace(/\.index\.json$/, ".embeddings.ndjson"), "{}\n");
    writeFileSync(
      withVectors.replace(/\.index\.json$/, ".embeddings.meta.json"),
      JSON.stringify({ model: "m", provider: "ollama", dimensions: 2, symbol_count: 1, updated_at: 1 }),
    );

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD, history);

    expect(donor.name).toBe("vectors");
  });

  // Measured 2026-10-23: a worktree indexed only through include_paths (0–4 files) sat nearest in
  // history, every new caretaker worktree picked it, the seed came out empty and each paid a full index.
  it("passes over a near-empty index at a closer commit", async () => {
    await register("parent", PARENT_COMMIT, true, 30_000);
    await register("scoped", near, true, 4);
    await register("full", far, true, 30_100);

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD, history);

    expect(donor.name).toBe("full");
  });

  // Bug it catches: after an upgrade the nearest index is one nobody re-extracted, and a copy of it is stale.
  it("passes over a nearer index of an older extractor", async () => {
    await register("parent", PARENT_COMMIT);
    // Three times the files: seeds of the old version kept files the tree does not have.
    stamp(await register("old", near, true, 90_000), { ...EXTRACTOR_VERSIONS, typescript: "0.0.1" });
    await register("current", far, true, 30_000);

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD, history, 31_000);

    expect(donor.name).toBe("current");
  });

  // Bug it catches: a version stamp that cannot be read taken as "current".
  it.each([["no stamp", null], ["a malformed stamp", "{"]])("passes over an index with %s", async (_case, raw) => {
    await register("parent", PARENT_COMMIT);
    stamp(await register("unknown", near), raw);

    expect((await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD, history)).name).toBe("parent");
  });

  // Bug it catches: the size limit taken from the whole registry, so a big unrelated repo ruled out every
  // sibling of a smaller one.
  it("judges a partial index against its own repository only", async () => {
    await register("parent", PARENT_COMMIT, true, 1_000);
    await register("near", near, true, 1_000);
    await register("unrelated", "f".repeat(40), true, 200_000);

    expect((await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD, history)).name).toBe("near");
  });

  it("falls back to the parent when the only close sibling is near-empty", async () => {
    await register("parent", PARENT_COMMIT, true, 30_000);
    await register("empty", HEAD, true, 0);

    const donor = await pickSeedDonor(registryPath, "parent", parentEntry(), HEAD, history);

    expect(donor.name).toBe("parent");
  });
});

// Measured 2026-10-18: two rdesigner worktrees a commit or two apart, each on its own feature branch,
// both seeded from an ANCESTOR 30 merges back (full index) and took chunk vectors from one 226 back —
// the history above never holds a sibling's commit, so each re-paid what the other had just embedded.
describe("withDivergedDistances — siblings off this tree's history", () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
  const commit = (cwd: string, file: string) => {
    writeFileSync(join(cwd, file), file);
    git(cwd, "add", file);
    git(cwd, "commit", "-qm", file);
    return git(cwd, "rev-parse", "HEAD");
  };

  it("ranks a sibling branch one commit off the shared base above an ancestor far back", async () => {
    const repo = join(dir, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "develop");
    const old = commit(repo, "old.txt");
    for (let i = 0; i < 5; i++) commit(repo, `develop-${i}.txt`);
    git(repo, "checkout", "-qb", "sibling");
    const sibling = commit(repo, "sibling.txt");
    git(repo, "checkout", "-q", "develop");
    git(repo, "checkout", "-qb", "mine");
    commit(repo, "mine.txt");

    const distances = await withDivergedDistances(repo, await headHistory(repo), [sibling, old, "f".repeat(40)]);

    expect(distances.get(sibling)).toBe(2);
    expect(distances.get(old)).toBe(6);
    // A sha git does not know is not this repository's content and gets no distance.
    expect(distances.has("f".repeat(40))).toBe(false);
  });
});

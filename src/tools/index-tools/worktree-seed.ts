/**
 * Build a linked worktree's index by copying its parent checkout's index, instead of walking and
 * parsing the tree from scratch.
 *
 * A linked worktree is nearly the same content as the checkout it came from. Measured on
 * tgm-survey-platform: the parent index holds 14,891 files, one worktree holds 14,405, and they
 * differ by **eleven** — 0.08%. That repo has 16 worktrees. Parsing 14,405 files to discover 11
 * differences is the whole cost of indexing paid to learn almost nothing.
 *
 * The copy itself is cheap and the numbers are not close: `VACUUM INTO` moved 50,000 rows in 10 ms
 * and the id rewrite took 30 ms, against minutes for a full parse of a repo that size.
 *
 * ---------------------------------------------------------------------------
 * Two steps, and the second is why the first is safe
 * ---------------------------------------------------------------------------
 *
 * `seedWorktreeIndexFromParent` copies, and records the PARENT's commit — deliberately, because
 * that is the commit the copied content actually describes. Claiming the worktree's HEAD would make
 * every later diff start from a state the index does not match.
 *
 * `catchUpSeededWorktree` then walks that gap: committed divergence, uncommitted work, untracked
 * files and deletions, applied file by file.
 *
 * The first draft delegated the second step to `ensureIndexFresh`, which already diffs from
 * `last_git_commit` — appealingly, since it avoids a second differ. It was wrong, and measurably:
 * that function falls back to a FULL index above `MAX_DIFF_FILES` (50), a threshold weighed against
 * a cheap incremental pass, not against parsing 14,226 files. A worktree that differed by 65 files
 * therefore took ten minutes instead of milliseconds — the whole feature undone by a constant
 * borrowed from a different question. It also excludes deletions by design (`--diff-filter=ACMR`)
 * and never looks at untracked files, both of which matter far more here than in its own use.
 */
import { getLanguageForPath } from "../../parser/parser-manager.js";
import { runGit } from "../git-exec.js";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { rename, unlink } from "node:fs/promises";
import { getRepo, registerRepo, getRepoName } from "../../storage/registry.js";
import { sqlitePathFor } from "../../storage/index-store.js";
import { findWorkingTree, canonicalPath } from "../../utils/worktree.js";
import { loadConfig } from "../../config.js";

export interface SeedResult {
  seeded: boolean;
  /** Why the seed was declined. Present exactly when `seeded` is false. */
  reason?: string;
  parent_repo?: string;
  files?: number;
  symbols?: number;
  /** The commit the seeded content actually describes — the parent's, not the worktree's. */
  seeded_at_commit?: string | null;
  /** The donor's working tree. Its uncommitted files were copied too, so the catch-up revisits them. */
  donor_root?: string;
  /** Commits between the donor's and this tree's HEAD, when the donor was found in its history. */
  donor_distance?: number;
  /** Paths the catch-up must re-read: the base's donor had them uncommitted when it was taken. */
  revisit?: string[];
  /** This tree's mtimes where the donor's rows differ, observed before the catch-up; it writes the
   *  ones it did not re-read (worktree-overlay.ts `observeWorktreeFiles`). */
  worktree_mtimes?: Map<string, number>;
  /** Donor files dropped because this tree neither has nor tracks them. */
  pruned?: number;
  /** The donor's index path, when its saved text index can serve this copy (worktree-seed-bm25.ts). */
  bm25_donor?: string;
  /** Symbol vectors cloned from the donor, or why none were. */
  embeddings?: { vectors: number } | { skipped: string };
  elapsed_ms?: number;
}

/** How far back `HEAD`'s history is searched for a donor's commit. */
const DONOR_HISTORY_DEPTH = 5_000;
/** Off-history candidates measured per seed (one `git rev-list` each), and how many at once. */
const DIVERGED_CANDIDATE_LIMIT = 200;
const DIVERGED_CONCURRENCY = 8;

/**
 * Seed `worktreeRoot`'s index from its parent checkout's, if that is possible and safe.
 *
 * Every refusal returns `{seeded: false, reason}` rather than throwing: the caller's fallback is a
 * full index, which is slower but always correct. A seed that is wrong is far worse than a seed
 * that did not happen — the failure mode would be an index that looks complete and describes
 * another tree, which is exactly the confusion this feature exists to end.
 */
/**
 * The best index to copy from — not necessarily the parent checkout's.
 *
 * The seed used to take the parent unconditionally, and that is wrong for how these worktrees are
 * actually made. Measured 2026-09-02 on tgm-survey-platform: the main checkout was sitting on
 * `chore/stryker-native-mutation-setup`, **5,324 files** away from `develop`. Every worktree cut
 * from develop therefore had to rewrite 5,044 files, blew the catch-up ceiling, and fell back to a
 * full index — 216 s median, and 9,490 s at the tail.
 *
 * The workload makes it worse than a single bad choice. Ten worktrees get created at once, all from
 * the same develop commit. The first pays a full index; the other nine are byte-identical to it and
 * still each paid their own, because the only donor ever considered was a checkout on an unrelated
 * branch.
 *
 * So: prefer a sibling already indexed AT THE SAME COMMIT — distance zero, nothing to catch up, and
 * free to detect since the registry already records `last_git_commit`. Falling back to the parent
 * keeps the previous behaviour when no sibling exists.
 *
 * ---------------------------------------------------------------------------
 * Same commit was not enough (2026-10-10)
 * ---------------------------------------------------------------------------
 *
 * A worktree cut from a develop commit nobody has indexed yet has no exact match, so it still fell
 * back to the parent — which by then sat on `codex/designer-prototype-specs`, 943 commits behind
 * develop and 16,916 files away. Measured in the daemon log: 216 seeds declined with "13173 files
 * differ (> 2172)" and the like, each followed by a full index and a full re-embed, while dozens of
 * siblings sat a handful of commits from that HEAD.
 *
 * So the donor is now the indexed commit NEAREST in this tree's history. One `git rev-list` (the
 * caller's `history`: sha → commits back from HEAD) ranks every registered index at once — still no
 * git call per candidate. A sha found there is by construction in this repository's history, so its
 * committed content is this repository's content at that commit; the catch-up then covers the gap and
 * the ceiling still guards a donor that is near in commits but far in files. Ties go to a donor that
 * already has vectors, since those are cloned along with the index.
 *
 * The caller's map also holds siblings OFF that history (`withDivergedDistances`, 2026-10-18): the
 * catch-up diffs `donor..HEAD` by content, which needs no ancestry, only a commit git knows.
 */
export async function pickSeedDonor(
  registryPath: string,
  parentName: string,
  parent: { root: string; index_path: string; last_git_commit?: string | undefined },
  worktreeHead: string | null,
  history?: ReadonlyMap<string, number>,
  trackedSourceFiles?: number,
): Promise<{
  name: string; root: string; index_path: string; commit: string | null; sameCommit: boolean; distance?: number;
  /** The parent, returned for want of a better donor, holds only part of the tree: not to be copied. */
  partial?: boolean;
}> {
  const fallback = {
    name: parentName,
    root: parent.root,
    index_path: parent.index_path,
    commit: parent.last_git_commit ?? null,
    sameCommit: false,
  };
  if (!worktreeHead) return fallback;

  const distanceOf = (commit: string | undefined): number | undefined =>
    commit === undefined ? undefined : commit === worktreeHead ? 0 : history?.get(commit);

  type Candidate = {
    name: string; root: string; index_path: string; last_git_commit?: string | undefined; file_count?: number | undefined;
  };
  const { listRepos } = await import("../../storage/registry.js");
  const registered = (await listRepos(registryPath).catch(() => [])) as Candidate[];
  // The parent first, so it wins a tie it is part of — the behaviour before siblings were considered.
  const parentRow = registered.find((c) => c.name === parentName);
  const pool: Candidate[] = [
    { name: parentName, ...parent, file_count: parentRow?.file_count },
    ...registered.filter((c) => c.name !== parentName),
  ];
  // A worktree indexed only through `include_paths` holds a few files of the tree, and one whose walk
  // found nothing holds none — at the nearest commit they still won. Measured 2026-10-23 on the
  // sessions host: from 08:36 every new caretaker worktree of rdesigner picked a 0-file index, the seed
  // declined ("parent index is empty") and each paid a full index of 31k files, 35–70 min at ~7 cores.
  //
  // The size to compare with is what git tracks here. Measured 2026-12-28 on 89 checkouts: a full index
  // holds about as many files, and those under half were all partial. The largest index of the repository,
  // used when git cannot list the files, is weaker: it may itself be partial, or hold several times the
  // tree's files (195k against 48k on rdesigner).
  const present = pool.filter((c) =>
    (c.name === parentName || distanceOf(c.last_git_commit) !== undefined)
    // A registry row is not an index: copying from a database that is not there fails after the
    // decision, when another donor was available all along.
    && existsSync(sqlitePathFor(c.index_path))
    // A removed worktree stays registered until prune, and its base snapshot runs `git status` in its
    // root: measured 2026-10-23, a caretaker worktree picked a deleted sibling, the seed failed with
    // "spawn git ENOENT" and the tree paid a full index of 31k files.
    && existsSync(c.root));
  const fullSize = trackedSourceFiles ?? Math.max(0, ...present.map((c) => c.file_count ?? 0));
  const isPartial = (c: Candidate): boolean => c.file_count !== undefined && c.file_count < fullSize / 2;

  const { hasCurrentExtractors } = await import("./worktree-overlay.js");
  let best: { candidate: Candidate; distance: number } | undefined;
  for (const candidate of present) {
    const distance = distanceOf(candidate.last_git_commit);
    if (distance === undefined) continue;
    if (best && distance > best.distance) continue;
    if (isPartial(candidate)) continue;
    // After an upgrade the nearest index is often one nobody has refreshed yet; a farther current one wins.
    if (!(await hasCurrentExtractors(sqlitePathFor(candidate.index_path)))) continue;
    if (best && distance === best.distance) {
      const { hasSymbolEmbeddings } = await import("./worktree-seed-embeddings.js");
      if (await hasSymbolEmbeddings(best.candidate.index_path)) continue;
      if (!(await hasSymbolEmbeddings(candidate.index_path))) continue;
    }
    best = { candidate, distance };
  }
  if (!best) return isPartial(pool[0]!) ? { ...fallback, partial: true } : fallback;
  return {
    name: best.candidate.name,
    root: best.candidate.root,
    index_path: best.candidate.index_path,
    commit: best.candidate.last_git_commit ?? null,
    sameCommit: best.distance === 0,
    distance: best.distance,
  };
}

/**
 * `history` plus the indexed commits OFF this tree's history, each at its distance from HEAD through
 * their merge base (commits on HEAD's side + commits on the other side).
 *
 * History alone could not see a sibling: worktrees cut from one develop commit each sit on their own
 * feature commit, so none is an ancestor of another, and each seeded from the newest ANCESTOR that had
 * an index. Measured 2026-10-18 on rdesigner: `ux-e2e-fix-1018` and `tgm-wt-labfix-gaps-cj`, a commit
 * or two apart, both seeded from a worktree 30 merges back (3,691 files differ > 2,881 — full index)
 * and took chunk vectors from one 226 commits back; each re-embedded ~0.75 USD of what the other had
 * just embedded. `git rev-list` succeeding on the sha is the proof it is this repository's commit.
 */
export async function withDivergedDistances(
  worktreeRoot: string,
  history: ReadonlyMap<string, number>,
  commits: Iterable<string | undefined>,
): Promise<Map<string, number>> {
  const result = new Map(history);
  const pending = [...new Set([...commits].filter((c): c is string => !!c && !history.has(c)))]
    .slice(0, DIVERGED_CANDIDATE_LIMIT);
  for (let i = 0; i < pending.length; i += DIVERGED_CONCURRENCY) {
    await Promise.all(pending.slice(i, i + DIVERGED_CONCURRENCY).map(async (sha) => {
      const out = await runGit(["rev-list", "--count", "--left-right", `HEAD...${sha}`], {
        cwd: worktreeRoot,
        timeout: 5_000,
      }).catch(() => null);
      const [ours, theirs] = (out ?? "").trim().split(/\s+/).map(Number);
      if (Number.isInteger(ours) && Number.isInteger(theirs)) result.set(sha, ours! + theirs!);
    }));
  }
  return result;
}

/** Indexed commits of `repoName`'s checkouts (its name before a worktree's `@`), newest index first. */
export async function familyCommits(registryPath: string, repoName: string): Promise<string[]> {
  const { listRepos } = await import("../../storage/registry.js");
  const family = (name: string) => name.split("@")[0];
  return (await listRepos(registryPath).catch(() => []))
    .filter((c) => family(c.name) === family(repoName) && c.last_git_commit)
    .sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0))
    .map((c) => c.last_git_commit!);
}

/** sha → commits back from HEAD, for `pickSeedDonor`. Empty when git cannot answer. */
export async function headHistory(worktreeRoot: string): Promise<Map<string, number>> {
  const out = await runGit(["rev-list", `--max-count=${DONOR_HISTORY_DEPTH}`, "HEAD"], {
    cwd: worktreeRoot,
    timeout: 10_000,
  }).catch(() => "");
  const history = new Map<string, number>();
  out.split("\n").forEach((sha, i) => {
    const trimmed = sha.trim();
    if (trimmed && !history.has(trimmed)) history.set(trimmed, i);
  });
  return history;
}

/** Files HEAD tracks that an index could hold, for `pickSeedDonor`. Undefined when git cannot list them. */
async function countTrackedSourceFiles(worktreeRoot: string): Promise<number | undefined> {
  const out = await runGit(["ls-tree", "-r", "-z", "--name-only", "HEAD"], {
    cwd: worktreeRoot, timeout: 15_000, maxBuffer: 256 * 1024 * 1024,
  }).catch(() => undefined);
  return out?.split("\0").filter((path) => getLanguageForPath(path) !== null).length;
}

export async function seedWorktreeIndexFromParent(
  worktreeRoot: string,
  worktreeName: string,
  worktreeIndexPath: string,
): Promise<SeedResult> {
  const started = Date.now();

  // FIRST, and cheapest. A tree that is gone is reported as gone rather than as "not a linked
  // worktree": measured 2026-08-30, three worktrees of tgm-survey-platform were each copied for
  // **42 seconds** (15,422 files, 243,870 symbols) and the result thrown away, because the check
  // that would have refused them ran AFTER the copy. All three had been created by an agent and
  // deleted while indexing ran, and the message that came back sent a reader looking for a git
  // fault that did not exist. A vanished tree and a broken checkout need different answers.
  if (!existsSync(worktreeRoot)) {
    return { seeded: false, reason: `worktree is gone (${worktreeRoot})` };
  }

  const tree = findWorkingTree(worktreeRoot);
  if (!tree?.linked || !tree.mainRoot) {
    return { seeded: false, reason: "not a linked worktree" };
  }
  if (!existsSync(tree.mainRoot)) {
    return { seeded: false, reason: `parent checkout is gone (${tree.mainRoot})` };
  }

  const config = loadConfig();
  const parentName = getRepoName(tree.mainRoot);
  const parent = await getRepo(config.registryPath, parentName);
  if (!parent) {
    return { seeded: false, reason: `parent ${parentName} is not indexed` };
  }
  // Compare CANONICAL paths. `findWorkingTree` resolves symlinks and the registry stores whatever
  // the caller passed, so on macOS a repo under /var (a symlink to /private/var) compares unequal to
  // itself and every such worktree would silently fall back to a full parse. Caught by a test whose
  // temp dirs live exactly there.
  if (canonicalPath(parent.root) !== canonicalPath(tree.mainRoot)) {
    // The registry entry under that name describes a different directory. Seeding from it would
    // copy an index of some other tree — the precise error this whole feature is meant to prevent.
    return {
      seeded: false,
      reason: `parent entry ${parentName} points at ${parent.root}, not ${tree.mainRoot}`,
    };
  }

  // The last check before the expensive part. A seed is only worth copying if
  // `catchUpSeededWorktree` can then bring it to this tree's HEAD, and that needs a working
  // `git rev-parse` here. Asking afterwards is what made those 42-second copies pure waste.
  // It is also what picks the donor, so it has to happen before anything is copied.
  const worktreeHead = (await runGit(["rev-parse", "HEAD"], { cwd: worktreeRoot, timeout: 5_000 })
    .then((out) => out.trim())
    .catch(() => null));
  if (worktreeHead === null) {
    return { seeded: false, reason: "not a git checkout — nothing to catch the seed up to" };
  }

  const donor = await pickSeedDonor(
    config.registryPath, parentName, parent, worktreeHead,
    await withDivergedDistances(
      worktreeRoot, await headHistory(worktreeRoot), await familyCommits(config.registryPath, parentName),
    ),
    await countTrackedSourceFiles(worktreeRoot),
  );

  if (donor.partial) {
    return { seeded: false, reason: `${donor.name} is indexed only in part and no other index is usable` };
  }

  const parentDb = sqlitePathFor(donor.index_path);
  const targetDb = sqlitePathFor(worktreeIndexPath);
  if (!existsSync(parentDb)) {
    return { seeded: false, reason: "parent index is not in the SQLite backend" };
  }

  // `loadSqliteCtor`, never `node:sqlite` directly: with the native store on, the Rust copy of SQLite
  // owns every index database in the process — the daemon has the parent open through it — and a
  // second copy on the same file is how one gets corrupted (ADR-006 stage 1).
  const { loadSqliteCtor } = await import("../../storage/sqlite/runtime.js");
  const DatabaseSync = await loadSqliteCtor();
  if (!DatabaseSync) {
    return { seeded: false, reason: "node:sqlite unavailable (Node < 22.5)" };
  }

  // `pickSeedDonor` falls back to the parent when nothing current is indexed.
  const { hasCurrentExtractors } = await import("./worktree-overlay.js");
  if (!(await hasCurrentExtractors(parentDb))) {
    return { seeded: false, reason: `${donor.name} was indexed by another extractor version — run index_folder on ${donor.root}` };
  }

  // Write to a temp sibling and rename, so an interrupted seed never leaves a half-copied database
  // sitting at the path the registry is about to point at. The copy is an OVERLAY on a shared base
  // (worktree-overlay.ts).
  const tempDb = `${targetDb}.seeding.${process.pid}`;
  let files = 0;
  let symbols = 0;
  let pruned = 0;
  let revisit: string[] = [];
  let worktreeMtimes = new Map<string, number>();
  let vectorPrefixName = worktreeName;
  try {
    const { overlayWritesSupported } = await import("../../storage/sqlite/overlay.js");
    if (!overlayWritesSupported(DatabaseSync)) {
      return { seeded: false, reason: "this SQLite cannot write through an overlay (Node 24 or the native store can)" };
    }
    const { baseForDonor, writeOverlayIndex, removeIndexDatabase } = await import("./worktree-overlay.js");
    const picked = await baseForDonor(parentDb, donor, parentName, config.dataDir);
    ({ files, symbols, mtimes: worktreeMtimes, pruned } = await writeOverlayIndex(tempDb, {
      donorDb: parentDb,
      donorName: donor.name,
      donorIsOverlay: picked.donorIsOverlay,
      base: picked.base,
      worktreeName,
      worktreeRoot,
    }));
    // A donor that is an overlay already revisited its base's dirty files in its own catch-up, and
    // its delta holds the result; a fresh overlay on a base has to do it here.
    if (!picked.donorIsOverlay) revisit = picked.base.dirty;
    // Base rows keep the base's id prefix, so cloned vectors must be rebased to it (see
    // seedEmbeddingsFromDonor): a vector under the worktree's name would match none of them.
    vectorPrefixName = picked.base.prefix.slice(0, -1);

    if (files === 0) {
      // An empty parent index is not worth seeding from, and would look like a successful index of
      // a repo with no files — indistinguishable from a walk that found nothing.
      await removeIndexDatabase(tempDb);
      return { seeded: false, reason: "parent index is empty" };
    }

    // A WAL left by an earlier database at this path would be replayed into the new one.
    await removeIndexDatabase(targetDb);
    await rename(tempDb, targetDb);

    // `last_git_commit` is the parent's, deliberately: it is the commit the copied content
    // describes. ensureIndexFresh diffs from here to the worktree's HEAD.
    await registerRepo(config.registryPath, {
      name: worktreeName,
      root: worktreeRoot,
      index_path: worktreeIndexPath,
      file_count: files,
      symbol_count: symbols,
      last_git_commit: donor.commit,
      indexed_at: Date.now(),
    } as never);

    // Vectors are not part of the database, and leaving them out is what made every worktree either
    // vector-less or a full re-embed. A clone costs nothing; see worktree-seed-embeddings.ts.
    //
    // The index donor and the vector donor need not be the same checkout. The nearest index is the
    // best one to copy, and the nearest index is usually a sibling nobody has embedded — measured
    // 2026-10-12: a fresh develop worktree seeded from a sibling 0 commits back with no vectors,
    // while one 60 commits back held all 462,980. So: the index donor's vectors when it has them,
    // otherwise those of the nearest checkout in this history that does, or failing that of the
    // most recently indexed checkout of this repository.
    let embeddings: SeedResult["embeddings"];
    if (config.embeddingProvider) {
      const { seedEmbeddingsFromDonor, hasSymbolEmbeddings, cloneVectorsFromNearestDonor } =
        await import("./worktree-seed-embeddings.js");
      const vectors = (await hasSymbolEmbeddings(donor.index_path))
        ? await seedEmbeddingsFromDonor(donor.index_path, donor.name, worktreeIndexPath, vectorPrefixName)
        : await cloneVectorsFromNearestDonor(
          worktreeRoot, worktreeName, worktreeIndexPath,
          (await import("../../search/semantic.js")).expectedEmbeddingModel(
            config.embeddingProvider, config.localModel, config.ollamaModel, config.openaiModel,
          ),
        );
      embeddings = vectors.seeded ? { vectors: vectors.vectors ?? 0 } : { skipped: vectors.reason ?? "unknown" };
    }

    // Only while the donor's ids are the copy's: a base taken from a sibling has them renamed.
    const sharesIds = picked.donorIsOverlay || picked.base.prefix === `${donor.name}:`;
    return {
      seeded: true,
      ...(sharesIds ? { bm25_donor: donor.index_path } : {}),
      parent_repo: donor.name,
      files,
      symbols,
      seeded_at_commit: donor.commit,
      donor_root: donor.root,
      ...(pruned > 0 ? { pruned } : {}),
      ...(revisit.length > 0 ? { revisit } : {}),
      ...(worktreeMtimes.size > 0 ? { worktree_mtimes: worktreeMtimes } : {}),
      ...(donor.distance !== undefined ? { donor_distance: donor.distance } : {}),
      ...(embeddings ? { embeddings } : {}),
      elapsed_ms: Date.now() - started,
    };
  } catch (err: unknown) {
    await unlink(tempDb).catch(() => undefined);
    await unlink(`${tempDb}-wal`).catch(() => undefined);
    await unlink(`${tempDb}-shm`).catch(() => undefined);
    const message = err instanceof Error ? err.message : String(err);
    return { seeded: false, reason: `copy failed: ${message}` };
  }
}

/** Size of the parent index, for deciding whether a seed is even worth reporting. */
export function parentIndexBytes(parentDbPath: string): number {
  try {
    return statSync(parentDbPath).size;
  } catch {
    return 0;
  }
}

/**
 * Above this many differing files, re-parsing the whole tree is genuinely the better trade and the
 * caller should fall back.
 *
 * Deliberately far above `ensureIndexFresh`'s `MAX_DIFF_FILES` of 50, because the alternative is
 * different. There, 50 is weighed against a cheap incremental pass over an index that is already
 * correct. Here it is weighed against parsing 14,226 files from scratch — measured: delegating a
 * 65-file catch-up to that 50-file threshold turned a seed that took milliseconds into a ten-minute
 * full index, which is the entire feature undone by a constant borrowed from a different question.
 *
 * ---------------------------------------------------------------------------
 * And then the same mistake was made here, one level up (2026-08-30)
 * ---------------------------------------------------------------------------
 *
 * A flat 3000 was chosen against the measurement above: parent 14,891 files, worktree 14,405,
 * eleven different. That holds only while the PARENT index is fresh. In practice it trails the
 * branch by a couple of days, so a worktree cut from `develop` differs from it by ~4,100 files —
 * and the seed was declined every single time. Measured over the live logs: `seeded from` 0,
 * `seed not usable` 28. The feature had never once run.
 *
 * ---------------------------------------------------------------------------
 * Third correction, and this one was a REGRESSION I shipped (2026-09-01)
 * ---------------------------------------------------------------------------
 *
 * The fix above raised the ceiling to 60% of the tree on the strength of this comparison:
 *
 *   full index, one tgm-survey-platform worktree   6,412 s / 15,422 files = 416 ms per file
 *   catch-up, per changed file (index_file p90)                             283 ms per file
 *
 * The second number was wrong, and wrong in the way telemetry medians usually are: `index_file`'s
 * distribution is dominated by calls that SHORT-CIRCUIT on an unchanged file (14 ms median). For a
 * file that actually has to be read, parsed and saved, the real cost is far higher. Measured from
 * the catch-ups the raised ceiling then allowed to run:
 *
 *   3,778 changed files   9,489 s (158 min)   2.5 s per file
 *     778 changed files   5,483 s ( 91 min)   7.0 s per file
 *     772 changed files   4,496 s ( 75 min)   5.8 s per file
 *     356 changed files     575 s ( 10 min)   1.6 s per file
 *
 * So the catch-up is 4-17x MORE expensive per file than the walk it replaces, not cheaper. It is
 * sequential — one stat, read, hash, parse and DB write per file — against a walk that parses eight
 * at a time and writes once. On the 3,778-file case the "optimisation" took 158 minutes where the
 * full index it replaced takes 107.
 *
 * Crossover, from those two per-file costs: catching up N files beats re-walking a tree of T when
 * N * ~4s < T * 0.416s, i.e. below roughly a TENTH of the tree. The ceiling is that tenth.
 *
 * The floor goes with it. 3000 was never a floor in any real sense — on a 1,055-file repository it
 * admitted the entire tree, which is how rs_admin came to spend 91 minutes catching up 778 of its
 * 1,055 files. A floor exists so a tiny repository is not forced into a walk for a handful of
 * changes; 100 does that and nothing more.
 *
 * The asymmetry is the reason to err low: refusing costs a predictable full index, while accepting
 * costs a catch-up with no ceiling on how long it runs.
 */
const MAX_CATCHUP_FILES_FLOOR = 100;
const MAX_CATCHUP_TREE_FRACTION = 0.1;

export function catchUpCeiling(seededFileCount: number | undefined): number {
  if (seededFileCount === undefined || seededFileCount <= 0) return MAX_CATCHUP_FILES_FLOOR;
  return Math.max(MAX_CATCHUP_FILES_FLOOR, Math.round(seededFileCount * MAX_CATCHUP_TREE_FRACTION));
}

export interface CatchUpResult {
  caught_up: boolean;
  reason?: string;
  updated?: number;
  /** Files the catch-up could not index — a crashing parser worker looks exactly like a binary
   *  file here, and only the caller can tell that a just-edited source file going missing matters. */
  failed?: string[];
  removed?: number;
  changed_total?: number;
  head?: string;
}

/**
 * git, without stopping the shared daemon.
 *
 * `execFileSync` froze the whole process for as long as the child ran — up to 15 s per call, three
 * calls per catch-up — and one process answers every client on this machine. See git-exec.ts.
 */
async function git(args: string[], cwd: string): Promise<string | null> {
  return runGit(args, { cwd, timeout: 15_000 }).catch(() => null);
}

const STATUS_Z = ["status", "--porcelain", "-z", "--untracked-files=all"];

interface PorcelainEntry {
  code: string;
  path: string;
  /** The source of a rename or copy. */
  from?: string;
}

/**
 * `git status --porcelain -z`. Without `-z` git quotes any path holding a space, a quote or a
 * non-ASCII byte (`"src/caf\303\251.ts"`) and joins a rename as `old -> new`, so those paths matched
 * no file and the seed kept symbols for files that were not there. Directory entries (a nested
 * checkout git will not descend into) name no indexed file and are dropped.
 */
export function parsePorcelainZ(output: string | null): PorcelainEntry[] {
  if (!output) return [];
  const fields = output.split("\0");
  const entries: PorcelainEntry[] = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (field.length < 4) continue;
    const code = field.slice(0, 2);
    const path = field.slice(3);
    // In -z output a rename or copy is followed by its source, as a field of its own.
    const from = code.includes("R") || code.includes("C") ? fields[++i] : undefined;
    if (path.endsWith("/")) continue;
    entries.push(from ? { code, path, from } : { code, path });
  }
  return entries;
}

/**
 * Bring a freshly seeded worktree index from the parent's commit to this tree's actual state.
 *
 * Covers three things a plain `git diff <a>..<b>` does not, each of which would otherwise leave the
 * index quietly describing the parent:
 *
 *  - **Deletions.** `--diff-filter=ACMR` excludes them by design, so a file removed on this branch
 *    would keep its parent's symbols forever — searchable, and gone from disk.
 *  - **Uncommitted work.** A worktree is usually mid-change; its HEAD is not what is on disk.
 *  - **Untracked files.** New files are the single most likely thing an agent wants to find in the
 *    tree it is working in, and they appear in no commit diff at all.
 */
export async function catchUpSeededWorktree(
  worktreeRoot: string,
  repoName: string,
  fromCommit: string | null,
  /** Files the seed copied in. The ceiling is a fraction of this; omitting it falls back to the
   *  flat floor, which is what a caller that cannot know the size should get. */
  seededFileCount?: number,
  /** The donor's working tree, when it was not this one. Its index holds its uncommitted edits and
   *  untracked files too — content no commit diff mentions — so those paths are revisited here. */
  donorRoot?: string,
  /** More paths the seed's content may hold in a version no diff explains: the files the base's
   *  donor had uncommitted when the base was taken (SeedResult.revisit). */
  revisit?: readonly string[],
  /** SeedResult.worktree_mtimes: written once the files that differ have been re-read. */
  worktreeMtimes?: ReadonlyMap<string, number>,
): Promise<CatchUpResult> {
  const head = (await git(["rev-parse", "HEAD"], worktreeRoot))?.trim();
  if (!head) return { caught_up: false, reason: "not a git checkout" };
  if (!fromCommit) return { caught_up: false, reason: "parent index records no commit" };

  const changed = new Set<string>();
  const removed = new Set<string>();

  if (fromCommit !== head) {
    const diff = await git(["diff", "--name-status", `${fromCommit}..${head}`], worktreeRoot);
    if (diff === null) {
      // The parent's commit is unreachable from here — a rebase, a squash, or a worktree on an
      // unrelated branch. Nothing can be diffed against it, so the seed cannot be trusted to be a
      // near-match and the caller must do the real work.
      return { caught_up: false, reason: `commit ${fromCommit.slice(0, 12)} unreachable from HEAD` };
    }
    for (const line of diff.split("\n")) {
      if (!line.trim()) continue;
      const [status, ...paths] = line.split("\t");
      const target = paths[paths.length - 1];
      if (!target || !status) continue;
      if (status.startsWith("D")) removed.add(target);
      else changed.add(target);
      // A rename is a delete plus an add; the old path must leave the index.
      if (status.startsWith("R") && paths.length > 1 && paths[0]) removed.add(paths[0]);
    }
  }

  // Working tree on top of HEAD: modified, staged, and untracked alike.
  for (const entry of parsePorcelainZ(await git(STATUS_Z, worktreeRoot))) {
    if (entry.code.includes("D")) removed.add(entry.path);
    else changed.add(entry.path);
    // A rename takes the old path away; a copy leaves it where it was.
    if (entry.from && entry.code.includes("R")) removed.add(entry.from);
  }

  // The donor's own dirty files. A sibling chosen as donor is usually mid-change, and its index holds
  // that work; left alone, a file it added would stay searchable here without existing on disk.
  // Re-read from THIS tree when the path exists here, dropped when it does not.
  if (donorRoot && existsSync(donorRoot) && canonicalPath(donorRoot) !== canonicalPath(worktreeRoot)) {
    for (const entry of parsePorcelainZ(await git(STATUS_Z, donorRoot))) {
      // A rename lists both sides; the donor's index may hold either.
      for (const path of entry.from ? [entry.path, entry.from] : [entry.path]) {
        if (changed.has(path) || removed.has(path)) continue;
        if (existsSync(join(worktreeRoot, path))) changed.add(path);
        else removed.add(path);
      }
    }
  }

  for (const path of revisit ?? []) {
    if (changed.has(path) || removed.has(path)) continue;
    if (existsSync(join(worktreeRoot, path))) changed.add(path);
    else removed.add(path);
  }

  for (const path of removed) changed.delete(path);

  const { indexFile } = await import("./file-indexer.js");
  const { loadIndexSummary, removeFileFromIndex } = await import("../../storage/index-store.js");
  const { getRepo: readRepo } = await import("../../storage/registry.js");
  const config = loadConfig();
  const meta = await readRepo(config.registryPath, repoName);

  // The ceiling weighs work, and dropping a path the seed does not hold is none: the copy already left
  // out what this tree lacks (pruneFilesNotInWorktree). Counted, 7,224 untracked files of the rdesigner
  // main checkout refused a finished copy at the SAME commit ("7357 files differ (> 3215)"), and the
  // worktree paid a full index (2026-12-29).
  if (meta && removed.size > 0) {
    const summary = await loadIndexSummary(meta.index_path).catch((err: unknown) => {
      console.error(`[codesift] ${repoName}: counting every removed path, the seeded file list could not be read (${err instanceof Error ? err.message : String(err)})`);
      return null;
    });
    if (summary) {
      const held = new Set(summary.files.map((f) => f.path));
      for (const path of removed) if (!held.has(path)) removed.delete(path);
    }
  }

  const total = changed.size + removed.size;
  const ceiling = catchUpCeiling(seededFileCount);
  if (total > ceiling) {
    return { caught_up: false, reason: `${total} files differ (> ${ceiling})`, changed_total: total };
  }

  let updated = 0;
  const failed: string[] = [];
  for (const rel of changed) {
    try {
      await indexFile(join(worktreeRoot, rel));
      updated++;
    } catch {
      // Usually benign — binary, filtered by the walker's rules, or deleted between the diff and
      // now. But a crashing parser worker lands here too, and THAT means a file the caller just
      // edited is missing from the index while the result still reports success. Swallowing both
      // identically is what made that indistinguishable, so the count travels back and the caller
      // decides what it means.
      failed.push(rel);
    }
  }

  let removedCount = 0;
  if (meta) {
    for (const rel of removed) {
      try {
        await removeFileFromIndex(meta.index_path, rel);
        removedCount++;
      } catch {
        // Not in the index to begin with.
      }
    }
  }

  // After the re-reads, never before: a recorded mtime matching the file makes `index_file` keep the
  // stored (donor's) symbols. Failed files are skipped too — their stored rows are the donor's.
  if (meta && worktreeMtimes && worktreeMtimes.size > 0) {
    const reread = new Set([...changed, ...removed, ...failed]);
    try {
      const { setFileMtimes } = await import("../../storage/index-store.js");
      await setFileMtimes(meta.index_path, [...worktreeMtimes].filter(([path]) => !reread.has(path)));
    } catch {
      // Only a cost: the next walk re-reads files whose mtime it cannot match.
    }
  }

  const { updateRepoMeta } = await import("../../storage/registry.js");
  await updateRepoMeta(config.registryPath, repoName, {
    last_git_commit: head,
    updated_at: Date.now(),
  });

  return {
    caught_up: true, updated, removed: removedCount, changed_total: total, head,
    ...(failed.length > 0 ? { failed } : {}),
  };
}

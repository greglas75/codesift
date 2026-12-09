import { randomUUID } from "node:crypto";
import { trackToolCall } from "../../storage/usage-tracker.js";
import { notifyIndexProgress } from "../../tools/index-tools/out-of-process.js";
import type { IndexFolderResult } from "../../tools/index-tools/types.js";
import type { ToolProgress } from "../shared.js";

const INLINE_WAIT_MS = 5_000;
const RETAIN_COMPLETED_MS = 60 * 60_000;
const MAX_JOBS = 128;

type JobStatus = { job_id: string } & (
  | { status: "running"; stage: string; hint: string }
  | { status: "completed"; result: IndexFolderResult }
  | { status: "failed"; error: string }
);

interface Job {
  state: JobStatus;
  expiresAt: number;
  exposed: boolean;
  inlineWaiters: number;
  finished: Promise<IndexFolderResult>;
  listeners: Set<ToolProgress>;
}

// The stateless daemon builds a new MCP server per request. Jobs belong to the process.
const jobs = new Map<string, Job>();
const running = new Map<string, Job>();

export function getIndexJob(id: string): JobStatus {
  const job = jobs.get(id);
  if (!job || job.expiresAt <= Date.now()) {
    jobs.delete(id);
    throw new Error("Unknown or expired index job. Jobs are local to the daemon that started them.");
  }
  return job.state;
}

function makeRoom(): void {
  const now = Date.now();
  let oldest: Job | undefined;
  for (const [id, job] of jobs) {
    if (job.expiresAt <= now) jobs.delete(id);
    else if (job.expiresAt < (oldest?.expiresAt ?? Infinity)) oldest = job;
  }
  if (jobs.size < MAX_JOBS) return;
  if (!oldest) throw new Error("Too many active index jobs. Poll an existing job or retry after one finishes.");
  jobs.delete(oldest.state.job_id);
}

function startJob(key: string, run: (progress: ToolProgress) => Promise<IndexFolderResult>): Job {
  makeRoom();
  const id = randomUUID();
  const started = performance.now();
  const listeners = new Set<ToolProgress>();
  const complete = (state: JobStatus) => {
    job.state = state;
    job.expiresAt = Date.now() + RETAIN_COMPLETED_MS;
    running.delete(key);
    if (!job.exposed) jobs.delete(id);
  };
  const finished = Promise.resolve().then(() => run((stage) => {
    if (job.state.status !== "running" || job.state.stage === stage) return;
    job.state = { ...job.state, stage };
    for (const listener of listeners) notifyIndexProgress(listener, stage);
  })).then(
    (result) => {
      complete({ job_id: id, status: "completed", result });
      return result;
    },
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      complete({ job_id: id, status: "failed", error: message });
      // Track background failures here when no caller is still waiting in wrapTool.
      if (job.exposed && job.inlineWaiters === 0) {
        trackToolCall("index_folder_job_failed", {}, message, undefined, performance.now() - started, { error: true });
      }
      throw err;
    },
  );
  // A background job may have no inline client to catch the rejection.
  void finished.catch(() => undefined);
  const job: Job = {
    state: {
      job_id: id, status: "running", stage: "Waiting for an index worker",
      hint: "Poll index_folder with this job_id and no path.",
    },
    expiresAt: Infinity, exposed: false, inlineWaiters: 0, finished, listeners,
  };
  jobs.set(id, job);
  running.set(key, job);
  return job;
}

function exposeJob(job: Job): JobStatus {
  job.exposed = true;
  return job.state;
}

export async function runIndexJob(
  key: string,
  run: (progress: ToolProgress) => Promise<IndexFolderResult>,
  background: boolean,
  progress: ToolProgress | undefined,
): Promise<IndexFolderResult | JobStatus> {
  const job = running.get(key) ?? startJob(key, run);
  if (background) return exposeJob(job);

  let timer: ReturnType<typeof setTimeout> | undefined;
  job.inlineWaiters += 1;
  try {
    if (progress && job.state.status === "running") {
      job.listeners.add(progress);
      notifyIndexProgress(progress, job.state.stage);
    }
    return await Promise.race([
      job.finished,
      new Promise<JobStatus>((resolve) => {
        timer = setTimeout(() => resolve(exposeJob(job)), INLINE_WAIT_MS).unref();
      }),
    ]);
  } finally {
    job.inlineWaiters -= 1;
    if (progress) job.listeners.delete(progress);
    clearTimeout(timer);
  }
}

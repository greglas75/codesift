import { randomUUID } from "node:crypto";
import type { IndexFolderResult } from "../../tools/index-tools/types.js";
import type { ToolProgress } from "../shared.js";

export const INDEX_INLINE_WAIT_MS = 5_000;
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
}

// The daemon builds a new MCP server per HTTP request. Polls must reach the same process-level
// registry, not the server instance (or the transport) that received the original call.
const jobs = new Map<string, Job>();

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
  for (const [id, job] of jobs) {
    if (job.expiresAt <= now) jobs.delete(id);
  }
  if (jobs.size < MAX_JOBS) return;
  for (const [id, job] of jobs) {
    if (job.state.status === "running") continue;
    jobs.delete(id);
    return;
  }
  throw new Error("Too many active index jobs. Poll an existing job or retry after one finishes.");
}

export async function runIndexJob(
  run: (progress: ToolProgress) => Promise<IndexFolderResult>,
  background: boolean,
  progress: ToolProgress | undefined,
): Promise<IndexFolderResult | JobStatus> {
  makeRoom();
  const job_id = randomUUID();
  const job: Job = {
    state: {
      job_id,
      status: "running",
      stage: "Waiting for an index worker",
      hint: "Poll index_folder with this job_id and no path.",
    },
    expiresAt: Infinity,
  };
  jobs.set(job_id, job);

  let inlineProgress = progress;
  const finished = Promise.resolve().then(() => run((stage) => {
    if (job.state.status === "running") job.state.stage = stage;
    inlineProgress?.(stage);
  })).then(
    (result) => {
      job.state = { job_id, status: "completed", result };
      job.expiresAt = Date.now() + RETAIN_COMPLETED_MS;
      return result;
    },
    (err: unknown) => {
      job.state = { job_id, status: "failed", error: err instanceof Error ? err.message : String(err) };
      job.expiresAt = Date.now() + RETAIN_COMPLETED_MS;
      throw err;
    },
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (background) {
      // There is no longer a waiting request to catch errors. The job still records failure.
      void finished.catch(() => undefined);
      return job.state;
    }
    const detached = Symbol("detached");
    const result = await Promise.race([
      finished,
      new Promise<typeof detached>((resolve) => {
        timer = setTimeout(resolve, INDEX_INLINE_WAIT_MS, detached).unref();
      }),
    ]);
    if (result === detached) return job.state;
    jobs.delete(job_id);
    return result;
  } catch (err) {
    jobs.delete(job_id);
    throw err;
  } finally {
    inlineProgress = undefined;
    clearTimeout(timer);
  }
}

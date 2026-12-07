import { availableParallelism } from 'node:os';

const MAX_JOBS = 10;

export function resolveJobs(
  value: string,
  processorCount: number = availableParallelism(),
): number {
  if (value === 'auto') {
    return Math.max(1, Math.min(MAX_JOBS, processorCount));
  }

  if (!/^(?:[1-9]|10)$/.test(value)) {
    throw new Error('Jobs must be an integer from 1 to 10, or "auto".');
  }

  return Number(value);
}

export async function runConcurrent<T>(
  jobs: readonly T[],
  concurrency: number,
  convert: (job: T) => Promise<void>,
): Promise<void> {
  const pending = jobs.values();

  async function worker(): Promise<void> {
    // Each worker claims its next job before yielding to another worker.
    for (const job of pending) {
      await convert(job);
    }
  }

  const workerCount = Math.min(concurrency, jobs.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

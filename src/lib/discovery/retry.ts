import { discoveryConfig } from '../../config.js';

export interface RetryOptions {
  retries?: number;
  baseMs?: number;
  maxMs?: number;
  label?: string;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const retries = opts.retries ?? discoveryConfig.retryCount;
  const baseMs = opts.baseMs ?? discoveryConfig.retryBaseMs;
  const maxMs = opts.maxMs ?? discoveryConfig.retryMaxMs;
  const label = opts.label ?? 'operation';

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if (attempt >= retries) break;
      const delay = Math.min(baseMs * 2 ** attempt, maxMs);
      console.warn(`${label} failed (attempt ${attempt + 1}/${retries + 1}), retrying in ${delay}ms`);
      await sleep(delay);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function mapInBatches<T, R>(
  items: T[],
  batchSize: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const results = await Promise.all(batch.map((item, j) => fn(item, i + j)));
    out.push(...results);
  }
  return out;
}

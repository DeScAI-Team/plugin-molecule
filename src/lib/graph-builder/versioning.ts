import { createHash } from 'node:crypto';
import type pg from 'pg';
import { insertEvent } from '../discovery/db.js';
import { EventType } from '../events/types.js';
import type { DkgQuad } from './quads.js';

export type KaAction = 'created' | 'updated' | 'unchanged' | 'error';

export interface KaVersionResult {
  ual: string | null;
  status?: string;
  action: KaAction;
  error?: string;
  recovered?: boolean;
}

export interface WaitForUalOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export interface DkgVersionClient {
  getStatus(
    contextGraphId: string,
    name: string
  ): Promise<{
    exists: boolean;
    status?: string;
    lifecycleStatus?: string;
    memoryLayer?: string;
    ual?: string;
  }>;
  publish(
    contextGraphId: string,
    name: string,
    quads: DkgQuad[],
    alsoPublishVm?: boolean
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }>;
  update(
    contextGraphId: string,
    name: string,
    quads: DkgQuad[],
    alsoPublishVm?: boolean
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }>;
  waitForUal(
    contextGraphId: string,
    name: string,
    options?: WaitForUalOptions
  ): Promise<string | null>;
}

export interface KaEventRecord {
  contextGraphId: string;
  kaName: string;
  action: 'created' | 'updated';
  ual: string | null;
  quadsHash: string;
  status?: string;
  error?: string;
}

/** Columns that are metadata-only and change every run; exclude from the stable hash. */
export const DEFAULT_VOLATILE_COLUMNS = ['id', 'timestamp', 'jsonld'];

/** Deterministic SHA-256 of canonicalized quads, optionally ignoring volatile predicates. */
export function hashQuads(
  quads: DkgQuad[],
  predicateBase?: string,
  ignoreColumns?: string[]
): string {
  const base = predicateBase?.replace(/\/$/, '') ?? '';
  const ignore = new Set(ignoreColumns ?? DEFAULT_VOLATILE_COLUMNS);

  const lines = quads
    .filter((q) => {
      if (!base || ignore.size === 0) return true;
      const column = q.predicate.startsWith(`${base}/`)
        ? q.predicate.slice(base.length + 1)
        : '';
      return !ignore.has(column);
    })
    .map((q) => `${q.subject}\t${q.predicate}\t${q.object}\t${q.graph ?? ''}`)
    .sort();

  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** Latest quads hash recorded for this KA in the events table, or null. */
export async function getLatestPublishedHash(
  client: pg.PoolClient,
  contextGraphId: string,
  kaName: string
): Promise<string | null> {
  const { rows } = await client.query<{ quads_hash: string | null }>(
    `SELECT metadata->>'quadsHash' AS quads_hash
     FROM events
     WHERE type IN ('ka_published', 'ka_updated')
       AND root = $1
       AND subject = $2
     ORDER BY created_at DESC
     LIMIT 1`,
    [contextGraphId, kaName]
  );
  const hash = rows[0]?.quads_hash;
  return hash && hash.trim() ? hash.trim() : null;
}

export async function kaExists(
  apiClient: DkgVersionClient,
  contextGraphId: string,
  kaName: string
): Promise<boolean> {
  const status = await apiClient.getStatus(contextGraphId, kaName);
  return status.exists;
}

async function resolveUal(
  apiClient: DkgVersionClient,
  contextGraphId: string,
  kaName: string,
  ual: string | null
): Promise<string | null> {
  if (ual && ual.trim()) return ual.trim();
  return apiClient.waitForUal(contextGraphId, kaName);
}

/**
 * Hash-first create/update/skip.
 * If lastPublishedHash matches quadsHash, returns unchanged with no DKG calls.
 * When publish/update succeeds without a UAL (common for WM-only), polls until a UAL appears.
 */
export async function publishOrUpdateRow(
  apiClient: DkgVersionClient,
  contextGraphId: string,
  kaName: string,
  quads: DkgQuad[],
  quadsHash: string,
  lastPublishedHash: string | null,
  alsoPublishVm = true
): Promise<KaVersionResult> {
  if (lastPublishedHash && lastPublishedHash === quadsHash) {
    return { ual: null, action: 'unchanged' };
  }

  try {
    const exists = await kaExists(apiClient, contextGraphId, kaName);
    if (!exists) {
      const published = await apiClient.publish(contextGraphId, kaName, quads, alsoPublishVm);
      const ual = await resolveUal(apiClient, contextGraphId, kaName, published.ual);
      if (!ual) {
        return {
          ual: null,
          status: published.status,
          action: 'error',
          error: `DKG publish succeeded but UAL was not available for ${kaName}`,
        };
      }
      return { ual, status: published.status, action: 'created', recovered: published.recovered };
    }

    const updated = await apiClient.update(contextGraphId, kaName, quads, alsoPublishVm);
    const ual = await resolveUal(apiClient, contextGraphId, kaName, updated.ual);
    if (!ual) {
      return {
        ual: null,
        status: updated.status,
        action: 'error',
        error: `DKG update succeeded but UAL was not available for ${kaName}`,
      };
    }
    return { ual, status: updated.status, action: 'updated', recovered: updated.recovered };
  } catch (e) {
    return {
      ual: null,
      action: 'error',
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Record a successful create/update in the events audit log. */
export async function recordKaEvent(
  client: pg.PoolClient,
  record: KaEventRecord
): Promise<number> {
  const type =
    record.action === 'created' ? EventType.KA_PUBLISHED : EventType.KA_UPDATED;
  return insertEvent(client, {
    type,
    root: record.contextGraphId,
    subject: record.kaName,
    metadata: {
      ual: record.ual,
      quadsHash: record.quadsHash,
      status: record.status ?? null,
      error: record.error ?? null,
    },
  });
}

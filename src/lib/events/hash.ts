import { createHash } from 'node:crypto';
import { EVENT_HASH_METADATA_KEY } from './types.js';

function sortKeys(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  return value;
}

function stripEventHash(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === EVENT_HASH_METADATA_KEY) continue;
      copy[key] = stripEventHash(val);
    }
    return copy;
  }
  if (Array.isArray(value)) {
    return value.map(stripEventHash);
  }
  return value;
}

export interface HashableEvent {
  type: string;
  root?: string | null;
  subject?: string | null;
  metadata?: unknown;
}

/**
 * Canonical JSON representation of an event payload.
 *
 * The hash excludes the DB-assigned `id` and `created_at` because those are not
 * known before insert. It also strips any pre-existing `eventHash` field from
 * metadata to avoid self-reference. This gives a stable content-address for the
 * event's semantic content.
 */
export function canonicalEventString(event: HashableEvent): string {
  const payload = {
    type: event.type,
    root: event.root ?? null,
    subject: event.subject ?? null,
    metadata: stripEventHash(event.metadata ?? {}),
  };
  return JSON.stringify(sortKeys(payload));
}

/** SHA-256 hex digest of the canonical event payload. */
export function hashEvent(event: HashableEvent): string {
  return createHash('sha256').update(canonicalEventString(event)).digest('hex');
}

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalEventString, hashEvent } from './hash.js';
import { EVENT_HASH_METADATA_KEY } from './types.js';

describe('canonicalEventString', () => {
  it('returns the same string for events with the same content', () => {
    const a = canonicalEventString({
      type: 'discovery',
      root: 'abc123',
      subject: 'discoveries',
      metadata: { rows: 5, sync: { total: 5 } },
    });
    const b = canonicalEventString({
      type: 'discovery',
      root: 'abc123',
      subject: 'discoveries',
      metadata: { sync: { total: 5 }, rows: 5 },
    });
    assert.equal(a, b);
  });

  it('ignores pre-existing eventHash in metadata', () => {
    const a = canonicalEventString({
      type: 'discovery',
      metadata: { rows: 5 },
    });
    const b = canonicalEventString({
      type: 'discovery',
      metadata: { rows: 5, [EVENT_HASH_METADATA_KEY]: 'old-hash' },
    });
    assert.equal(a, b);
  });

  it('treats missing root/subject as null', () => {
    const a = canonicalEventString({
      type: 'ka_published',
      metadata: { quadsHash: 'deadbeef' },
    });
    const b = canonicalEventString({
      type: 'ka_published',
      root: null,
      subject: null,
      metadata: { quadsHash: 'deadbeef' },
    });
    assert.equal(a, b);
  });

  it('sorts nested keys deterministically', () => {
    const a = canonicalEventString({
      type: 'discovery',
      metadata: { z: { b: 1, a: 2 }, y: 3 },
    });
    const b = canonicalEventString({
      type: 'discovery',
      metadata: { y: 3, z: { a: 2, b: 1 } },
    });
    assert.equal(a, b);
  });
});

describe('hashEvent', () => {
  it('returns a 64-character hex sha256 hash', () => {
    const hash = hashEvent({
      type: 'discovery',
      root: 'abc',
      subject: 'discoveries',
      metadata: { rows: 1 },
    });
    assert.match(hash, /^[a-f0-9]{64}$/);
  });

  it('produces different hashes for different content', () => {
    const a = hashEvent({ type: 'discovery', metadata: { rows: 1 } });
    const b = hashEvent({ type: 'discovery', metadata: { rows: 2 } });
    assert.notEqual(a, b);
  });

  it('is stable for identical content', () => {
    const event = {
      type: 'ka_published' as const,
      root: 'ctx',
      subject: 'org-vitadao',
      metadata: { quadsHash: 'hash1', ual: 'ual1' },
    };
    assert.equal(hashEvent(event), hashEvent(event));
  });
});

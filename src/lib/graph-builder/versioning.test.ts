import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildRowQuads } from './quads.js';
import {
  decideKaAction,
  hashQuads,
  DEFAULT_VOLATILE_COLUMNS,
  VOLATILE_COLUMNS_BY_KA_TYPE,
} from './versioning.js';
import {
  hashEntityTriples,
} from '../graph-snapshot/build-snapshot.js';
import type { SnapshotEntity } from '../graph-snapshot/types.js';

const PREDICATE_BASE = 'https://descai.org/ontology/';
const ORG_NS = 'https://descai.org/ontology/org';

describe('decideKaAction', () => {
  it('creates when the KA is not on the graph', () => {
    assert.equal(decideKaAction('abc', null), 'create');
    assert.equal(decideKaAction('abc', undefined), 'create');
  });

  it('skips when VM already has the same content', () => {
    assert.equal(decideKaAction('abc', { hash: 'abc', layer: 'vm' }), 'skip');
  });

  it('promotes when SWM has the same content and VM does not', () => {
    assert.equal(decideKaAction('abc', { hash: 'abc', layer: 'swm' }), 'promote');
  });

  it('updates when the graph hash differs', () => {
    assert.equal(decideKaAction('new', { hash: 'old', layer: 'vm' }), 'update');
    assert.equal(decideKaAction('new', { hash: 'old', layer: 'swm' }), 'update');
  });
});

describe('snapshot vs builder hash alignment', () => {
  it('hashes builder quads the same as reconstructed snapshot triples', () => {
    const row = {
      org_id: 'vitadao',
      name: 'VitaDAO',
      type: 'DAO',
      timestamp: new Date('2026-01-01T00:00:00.000Z'),
    };
    const quads = buildRowQuads(row, 'org_id', ORG_NS, PREDICATE_BASE);
    const builderHash = hashQuads(quads, PREDICATE_BASE, VOLATILE_COLUMNS_BY_KA_TYPE.Organization);

    const entity: SnapshotEntity = {
      kaType: 'Organization',
      kaName: 'org-vitadao',
      subject: `${ORG_NS}/vitadao`,
      ual: null,
      name: 'VitaDAO',
      publishedAt: '2026-01-01T00:00:00.000Z',
      lifecycleStatus: null,
      properties: {},
    };
    const triples = quads.map((q) => ({
      subject: q.subject,
      predicate: q.predicate,
      object: q.object,
    }));
    const snapshotHash = hashEntityTriples(
      entity,
      triples,
      PREDICATE_BASE,
      VOLATILE_COLUMNS_BY_KA_TYPE.Organization
    );

    assert.equal(snapshotHash, builderHash);
  });

  it('ignores timestamp-only changes', () => {
    const base = {
      org_id: 'vitadao',
      name: 'VitaDAO',
      type: 'DAO',
    };
    const a = buildRowQuads(
      { ...base, timestamp: new Date('2026-01-01T00:00:00.000Z') },
      'org_id',
      ORG_NS,
      PREDICATE_BASE
    );
    const b = buildRowQuads(
      { ...base, timestamp: new Date('2026-08-17T00:00:00.000Z') },
      'org_id',
      ORG_NS,
      PREDICATE_BASE
    );
    assert.equal(
      hashQuads(a, PREDICATE_BASE, DEFAULT_VOLATILE_COLUMNS),
      hashQuads(b, PREDICATE_BASE, DEFAULT_VOLATILE_COLUMNS)
    );
  });

  it('changes hash when a non-volatile field changes', () => {
    const a = buildRowQuads(
      { org_id: 'vitadao', name: 'VitaDAO', timestamp: new Date('2026-01-01T00:00:00.000Z') },
      'org_id',
      ORG_NS,
      PREDICATE_BASE
    );
    const b = buildRowQuads(
      { org_id: 'vitadao', name: 'VitaDAO Labs', timestamp: new Date('2026-01-01T00:00:00.000Z') },
      'org_id',
      ORG_NS,
      PREDICATE_BASE
    );
    assert.notEqual(
      hashQuads(a, PREDICATE_BASE, DEFAULT_VOLATILE_COLUMNS),
      hashQuads(b, PREDICATE_BASE, DEFAULT_VOLATILE_COLUMNS)
    );
  });
});

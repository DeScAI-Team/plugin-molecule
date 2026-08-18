/**
 * Types for the context-graph snapshot API.
 *
 * Snapshot is a read-only, neatly-folded JSON view of the DKG context graph
 * at a point in time. It is intended to be the building block for the curation
 * loop: the loop can concatenate entities, sort by publishedAt, and build a
 * newest-first queue.
 */

export type SnapshotView =
  | 'working-memory'
  | 'shared-working-memory'
  | 'verifiable-memory';

export type SnapshotViewAlias = 'wm' | 'swm' | 'vm';

export type EntityKaType = 'Organization' | 'Lab' | 'IPNFT' | 'File' | 'Unknown';

export type SnapshotEntityType = 'org' | 'lab' | 'ipnft' | 'file' | 'all';

export interface SnapshotOptions {
  contextGraphId: string;
  view: SnapshotView;
  agentAddress?: string;
  types: SnapshotEntityType[];
  includeUals: boolean;
  includeFiles: boolean;
  includeTriples: boolean;
}

export interface RawTriple {
  subject: string;
  predicate: string;
  object: string;
}

export interface SnapshotEdge {
  from: string;
  predicate: string;
  predicateName: string;
  to: string;
}

export interface SnapshotEntity {
  kaType: EntityKaType;
  kaName: string;
  subject: string;
  ual: string | null;
  name: string | null;
  publishedAt: string | null;
  lifecycleStatus: string | null;
  properties: Record<string, unknown>;
}

export interface SnapshotCounts {
  organizations: number;
  labs: number;
  ipnfts: number;
  files: number;
  edges: number;
  unknown: number;
}

export interface ContextGraphSnapshot {
  snapshotId: string;
  capturedAt: string;
  contextGraphId: string;
  view: SnapshotView;
  counts: SnapshotCounts;
  organizations: SnapshotEntity[];
  labs: SnapshotEntity[];
  ipnfts: SnapshotEntity[];
  files: SnapshotEntity[];
  edges: SnapshotEdge[];
  triples?: RawTriple[];
}

export interface RawBinding {
  s: string;
  p: string;
  o: string;
}

export interface KaStatus {
  exists: boolean;
  status?: string;
  lifecycleStatus?: string;
  memoryLayer?: string;
  ual?: string;
}

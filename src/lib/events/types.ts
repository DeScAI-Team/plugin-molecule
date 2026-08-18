/**
 * Governed event vocabulary for the plugin-molecule audit log.
 *
 * These constants are the canonical values stored in the `events.type` column.
 * New event types should be added here rather than invented ad-hoc so that
 * downstream consumers (Arweave archival, auditors, UIs) can rely on a stable
 * vocabulary.
 */

export const EventType = {
  /** Discovery pipeline completed and a snapshot was uploaded to D1. */
  DISCOVERY: 'discovery',

  /** Labs table was rebuilt from the Molecule Labs API. */
  LABS_DISCOVERY: 'labs-discovery',

  /** Files table was rebuilt from Molecule datarooms. */
  FILES_DISCOVERY: 'files-discovery',

  /** A DKG Knowledge Asset was created. */
  KA_PUBLISHED: 'ka_published',

  /** A DKG Knowledge Asset was updated. */
  KA_UPDATED: 'ka_updated',

  /** A DKG Knowledge Asset working-memory draft was discarded as a duplicate. */
  KA_DISCARDED: 'ka_discarded',

  /** Agent review of an IP-NFT, org, lab, or file. */
  AGENT_REVIEW: 'agent_review',

  /** Agent curation decision applied to the graph. */
  GRAPH_CURATION: 'graph_curation',

  /** Generic agent action not covered by a specific type. */
  AGENT_ACTION: 'agent_action',
} as const;

export type EventTypeValue = (typeof EventType)[keyof typeof EventType];

/** Hash algorithm used for content-addressing events. */
export const EVENT_HASH_ALGORITHM = 'sha256';

/** Field name used inside `metadata` to store the event content hash. */
export const EVENT_HASH_METADATA_KEY = 'eventHash';

/** Common fields that can appear in any event's metadata. */
export interface BaseEventMetadata {
  /** Stable content hash of the event payload (see hash.ts). */
  [EVENT_HASH_METADATA_KEY]?: string | null;

  /** Identifier of the agent/process that produced the event. */
  agentId?: string | null;

  /** Identifier for the run/session that produced the event. */
  runId?: string | null;

  /** Parent event id for causal chaining. */
  parentId?: number | null;

  /** Arweave transaction id once this event has been archived externally. */
  arweaveTxid?: string | null;
}

export interface DiscoveryEventMetadata extends BaseEventMetadata {
  /** Name of the Cloudflare D1 snapshot table created for this run. */
  d1_table: string;

  /** Number of rows uploaded to D1. */
  rows: number;

  /** Discovery sync statistics. */
  sync: {
    total: number;
    new: number;
    changed: number;
    unchanged: number;
    merged: number;
  };
}

export interface LabsDiscoveryEventMetadata extends BaseEventMetadata {
  /** Labs that were written to the `labs` table. */
  count: number;

  /** Labs dropped because they were on the ignore list. */
  ignoredCount: number;

  /** Total labs fetched from the API. */
  fetched: number;

  /** Labs that resolved an `ipnft_name` link. */
  withIpnftName: number;

  /** Source table name. */
  tableName: string;
}

export interface FilesDiscoveryEventMetadata extends BaseEventMetadata {
  /** Unique files written to the `files` table. */
  count: number;

  /** Public files among the written rows. */
  publicCount: number;

  /** Datarooms fetched. */
  fetchedRooms: number;

  /** Files downloaded and hashed. */
  downloaded: number;

  /** Files that failed to download. */
  failed: number;

  /** Source table name. */
  tableName: string;
}

export interface KaEventMetadata extends BaseEventMetadata {
  /** UAL returned by the DKG daemon. */
  ual: string | null;

  /** Stable hash of the quads that were published. */
  quadsHash: string;

  /** Lifecycle status returned by the daemon. */
  status?: string | null;

  /** Error message if the publish/update failed. */
  error?: string | null;
}

export interface AgentReviewEventMetadata extends BaseEventMetadata {
  /** Target entity id (e.g. ipnft name, org id, file path). */
  entityId: string;

  /** Type of entity being reviewed. */
  entityType: 'ipnft' | 'org' | 'lab' | 'file' | 'graph_edge';

  /** Verdict or score produced by the agent. */
  verdict: string;

  /** Reasoning / justification for the verdict. */
  rationale?: string | null;

  /** Optional numeric score if the review is quantitative. */
  score?: number | null;
}

export interface GraphCurationEventMetadata extends BaseEventMetadata {
  /** Action taken by the curator. */
  action: 'add' | 'remove' | 'modify' | 'reject' | 'approve';

  /** Description of what was curated. */
  target: string;

  /** Optional stable hash of the resulting graph state. */
  graphHash?: string | null;
}

export type EventMetadata =
  | DiscoveryEventMetadata
  | LabsDiscoveryEventMetadata
  | FilesDiscoveryEventMetadata
  | KaEventMetadata
  | AgentReviewEventMetadata
  | GraphCurationEventMetadata
  | BaseEventMetadata;

/** Lightweight runtime guard for event-type values. */
export function isKnownEventType(value: string): value is EventTypeValue {
  return Object.values(EventType).includes(value as EventTypeValue);
}

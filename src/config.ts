import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(__dirname, '..');

function loadDotEnv() {
  const envPath = resolve(PACKAGE_ROOT, '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv();

export function envStr(key: string, fallback: string): string {
  const v = process.env[key];
  return v && v.trim() ? v.trim() : fallback;
}

export function envInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function envBool(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (!raw) return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes') return true;
  if (trimmed === 'false' || trimmed === '0' || trimmed === 'no') return false;
  return fallback;
}

export function envList(key: string, fallback: string): string[] {
  return envStr(key, fallback)
    .split(',')
    .map((g) => g.trim())
    .filter(Boolean);
}

export const MAIN_TABLE = 'discoveries';
export const STAGING_TABLE = 'discoveries_staging';

export type DiscoveryConfig = {
  moleculeApiKey: string;
  postgresUrl: string;
  eventsPostgresUrl: string;
  rpcUrl: string;
  rpcFallbackUrl: string;
  cloudflareAccountId: string;
  cloudflareApiToken: string;
  d1DatabaseId: string;
  ipfsGateways: string[];
  batchSize: number;
  rpcTimeoutMs: number;
  ipfsTimeoutMs: number;
  ipfsRetryTimeoutMs: number;
  retryCount: number;
  retryBaseMs: number;
  retryMaxMs: number;
};

export const discoveryConfig: DiscoveryConfig = {
  moleculeApiKey: envStr('MOLECULE_API_KEY', ''),
  postgresUrl: envStr(
    'DISCOVERY_POSTGRES_URL',
    'postgresql://postgres:postgres@localhost:5432/molecule'
  ),
  eventsPostgresUrl: envStr(
    'EVENTS_DB',
    'postgresql://postgres:postgres@localhost:5432/molecule'
  ),
  rpcUrl: envStr('IPNFT_RPC_URL', 'https://ethereum-rpc.publicnode.com'),
  rpcFallbackUrl: envStr('IPNFT_RPC_FALLBACK_URL', 'https://1rpc.io/eth'),
  cloudflareAccountId: envStr('CLOUDFLARE_ACCOUNT_ID', ''),
  cloudflareApiToken: envStr('CLOUDFLARE_API_TOKEN', ''),
  d1DatabaseId: envStr('D1_DATABASE_ID', '5a4bdc97-30b5-41ee-9f50-040aef72d5aa'),
  ipfsGateways: envList(
    'IPFS_GATEWAYS',
    'https://ipfs.io/ipfs/,https://gateway.pinata.cloud/ipfs/'
  ),
  batchSize: envInt('DISCOVERY_BATCH_SIZE', 10),
  rpcTimeoutMs: envInt('DISCOVERY_RPC_TIMEOUT_MS', 10000),
  ipfsTimeoutMs: envInt('DISCOVERY_IPFS_TIMEOUT_MS', 2000),
  ipfsRetryTimeoutMs: envInt('DISCOVERY_IPFS_RETRY_TIMEOUT_MS', 5000),
  retryCount: envInt('DISCOVERY_RETRY_COUNT', 1),
  retryBaseMs: envInt('DISCOVERY_RETRY_BASE_MS', 1000),
  retryMaxMs: envInt('DISCOVERY_RETRY_MAX_MS', 30000),
};

export function requireApiKey(): string {
  const key = discoveryConfig.moleculeApiKey;
  if (!key) throw new Error('MOLECULE_API_KEY is required');
  return key;
}

export function apiConfig() {
  return { apiKey: requireApiKey() };
}

export type GraphBuilderConfig = {
  postgresUrl: string;
  stagingTable: string;
  dkgApiUrl: string;
  dkgAuthTokenPath: string;
  dkgContextGraphId: string;
  /** Max time to poll for a UAL after a WM-only create/update (ms). */
  ualWaitMs: number;
  /** Initial poll interval for UAL recovery (ms); doubles each attempt up to 5s. */
  ualPollIntervalMs: number;
  /** Concurrency for the WM -> VM promotion/dedup step. */
  curationPromoteConcurrency: number;
  orgsTable: string;
  orgsAnchorColumn: string;
  orgsNamespace: string;
  orgsPredicateBase: string;
  orgsPlatformAnchor: string;
  orgsPlatformPredicate: string;
  ipnftsTable: string;
  ipnftsAnchorColumn: string;
  ipnftsNamespace: string;
  ipnftsPredicateBase: string;
  ipnftsOrgLinkColumn: string;
  ipnftsOrgLinkPredicate: string;
  ipnftsOrgLinkNamespace: string;
  snapshotApiPort: number;
  snapshotApiHost: string;
  snapshotAgentAddress: string;
};

export const graphBuilderConfig: GraphBuilderConfig = {
  postgresUrl: envStr(
    'GRAPH_BUILDER_POSTGRES_URL',
    'postgresql://postgres:postgres@localhost:5432/graph-builder'
  ),
  stagingTable: envStr('GRAPH_BUILDER_STAGING_TABLE', 'graph_builder_staging'),
  dkgApiUrl: envStr('GRAPH_BUILDER_DKG_API_URL', 'http://127.0.0.1:9200'),
  dkgAuthTokenPath: envStr('GRAPH_BUILDER_DKG_AUTH_TOKEN_PATH', '~/.dkg/auth.token'),
  dkgContextGraphId: envStr(
    'GRAPH_BUILDER_DKG_CONTEXT_GRAPH_ID',
    'did:dkg:agent:0x138f4c7f2b5f8afd15d9c16aa24aee859cd88a03'
  ),
  ualWaitMs: envInt('GRAPH_BUILDER_DKG_UAL_WAIT_MS', 30000),
  ualPollIntervalMs: envInt('GRAPH_BUILDER_DKG_UAL_POLL_INTERVAL_MS', 500),
  curationPromoteConcurrency: envInt('CURATION_PROMOTE_CONCURRENCY', 4),
  orgsTable: envStr('GRAPH_BUILDER_ORGS_TABLE', 'orgs'),
  orgsAnchorColumn: envStr('GRAPH_BUILDER_ORGS_ANCHOR_COLUMN', 'org_id'),
  orgsNamespace: envStr('GRAPH_BUILDER_ORGS_NAMESPACE', 'https://descai.org/ontology/org'),
  orgsPredicateBase: envStr('GRAPH_BUILDER_ORGS_PREDICATE_BASE', 'https://descai.org/ontology/'),
  orgsPlatformAnchor: envStr('GRAPH_BUILDER_ORGS_PLATFORM_ANCHOR', 'molecule'),
  orgsPlatformPredicate: envStr(
    'GRAPH_BUILDER_ORGS_PLATFORM_PREDICATE',
    'https://descai.org/ontology/platform'
  ),
  ipnftsTable: envStr('GRAPH_BUILDER_IPNFTS_TABLE', 'ipnfts'),
  ipnftsAnchorColumn: envStr('GRAPH_BUILDER_IPNFTS_ANCHOR_COLUMN', 'ipnft_name'),
  ipnftsNamespace: envStr(
    'GRAPH_BUILDER_IPNFTS_NAMESPACE',
    'https://descai.org/ontology/ipnft'
  ),
  ipnftsPredicateBase: envStr(
    'GRAPH_BUILDER_IPNFTS_PREDICATE_BASE',
    'https://descai.org/ontology/'
  ),
  ipnftsOrgLinkColumn: envStr('GRAPH_BUILDER_IPNFTS_ORG_LINK_COLUMN', 'org_id'),
  ipnftsOrgLinkPredicate: envStr(
    'GRAPH_BUILDER_IPNFTS_ORG_LINK_PREDICATE',
    'https://descai.org/ontology/organization'
  ),
  ipnftsOrgLinkNamespace: envStr(
    'GRAPH_BUILDER_IPNFTS_ORG_LINK_NAMESPACE',
    'https://descai.org/ontology/org'
  ),
  snapshotApiPort: envInt('SNAPSHOT_API_PORT', 9210),
  snapshotApiHost: envStr('SNAPSHOT_API_HOST', '127.0.0.1'),
  snapshotAgentAddress: envStr('SNAPSHOT_AGENT_ADDRESS', ''),
};

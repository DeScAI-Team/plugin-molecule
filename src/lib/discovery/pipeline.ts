import { loadIPNFTs, getIpnftById } from './api.js';
import { apiConfig, discoveryConfig } from '../../config.js';
import {
  bulkMergeFromStaging,
  countMainRows,
  ensureMainTable,
  ensureStagingTable,
  ensureEventsTable,
  getAllRows,
  getAllTokenIds,
  getEventsPool,
  getPool,
  getRowsForEnrichment,
  getRowsForIpfsExtraction,
  insertEvent,
  insertStagingRows,
  truncateStaging,
  withTransaction,
  type EventInsert,
} from './db.js';
import { hashContent, hashOnChainData } from './crypto.js';
import { enrichIpfs } from './ipfs.js';
import { EventType } from '../events/types.js';
import { fetchOnChainForId } from './rpc.js';
import { mapInBatches } from './retry.js';
import type { D1UploadResult } from './d1.js';
import type { EnrichedMetadata, StagingRow } from './types.js';

function extractIpfsFromRpc(rpcData: unknown): string | null {
  if (!rpcData || typeof rpcData !== 'object') return null;
  const tokenURI = (rpcData as { tokenURI?: { value?: string } }).tokenURI;
  const uri = tokenURI?.value;
  if (typeof uri === 'string' && uri.startsWith('ipfs://')) return uri;
  return null;
}

const API_METADATA_FIELDS = new Set([
  'id',
  'name',
  'symbol',
  'description',
  'image',
  'externalUrl',
  'topic',
  'trlValue',
  'trlRationale',
  'fundingAmountValue',
  'fundingAmountCurrency',
  'createdAt',
  'mintedAt',
  'chainId',
  'tokenUri',
  'organization',
  'originalOwner',
  'owner',
  'researchLead',
  'agreements',
]);

function isMissingOrNull(value: unknown): boolean {
  return value === undefined || value === null;
}

function mergeWithApiMetadata(ipfsMetadata: unknown, apiData: unknown): unknown {
  if (!ipfsMetadata || typeof ipfsMetadata !== 'object') return apiData;
  if (!apiData || typeof apiData !== 'object') return ipfsMetadata;

  const merged = { ...(ipfsMetadata as Record<string, unknown>) };
  const api = apiData as Record<string, unknown>;

  for (const field of API_METADATA_FIELDS) {
    if (field in api && isMissingOrNull(merged[field])) {
      merged[field] = api[field];
    }
  }

  return merged;
}

async function enrichToken(
  tokenId: string,
  ipfsUri: string | null
): Promise<{ enriched: EnrichedMetadata; content_hash: string }> {
  let enriched: EnrichedMetadata;

  if (ipfsUri) {
    const ipfsResult = await enrichIpfs(ipfsUri);
    if (ipfsResult.metadata) {
      const apiData = await getIpnftById(tokenId, apiConfig());
      const mergedMetadata = apiData
        ? mergeWithApiMetadata(ipfsResult.metadata, apiData)
        : ipfsResult.metadata;
      enriched = {
        source: apiData ? 'ipfs+api' : 'ipfs',
        gateway: ipfsResult.gateway,
        metadata: mergedMetadata,
      };
    } else {
      const apiData = await getIpnftById(tokenId, apiConfig());
      if (apiData) {
        enriched = { source: 'api-fallback', metadata: apiData };
      } else {
        enriched = { ...ipfsResult, source: 'api-fallback', error: ipfsResult.error ?? 'API fallback returned null' };
      }
    }
  } else {
    const apiData = await getIpnftById(tokenId, apiConfig());
    if (apiData) {
      enriched = { source: 'api', metadata: apiData };
    } else {
      enriched = { source: 'api', error: 'No IPFS URI and API returned null' };
    }
  }

  return { enriched, content_hash: hashContent(enriched) ?? '' };
}

export interface SyncResult {
  total: number;
  new: number;
  changed: number;
  unchanged: number;
  merged: number;
}

export async function sync(): Promise<SyncResult> {
  console.log('=== Discovery sync (hash-based) ===');
  const ipnfts = await loadIPNFTs(apiConfig());
  console.log(`Fetched ${ipnfts.length} IPNFTs from API`);

  const pool = getPool();
  const client = await pool.connect();
  try {
    await ensureMainTable(client);
    await ensureStagingTable(client);

    const existingRows = await getAllRows(client);
    const existingByToken = new Map(existingRows.map((r) => [r.token_id, r]));

    const tokenIds = ipnfts.map((ip) => ip.id);
    console.log(`Checking ${tokenIds.length} tokens in batches of ${discoveryConfig.batchSize}`);

    const results = await mapInBatches(tokenIds, discoveryConfig.batchSize, async (tokenId, idx) => {
      if (idx % discoveryConfig.batchSize === 0) {
        console.log(`  Sync batch starting at ${idx + 1}/${tokenIds.length}`);
      }

      const existing = existingByToken.get(tokenId);
      const rpc_data = await fetchOnChainForId(tokenId);
      const symbol = rpc_data.symbol?.value ?? null;
      const on_chain_hash = hashOnChainData(rpc_data);

      const isNew = !existing;
      const onChainChanged = isNew || existing.on_chain_hash !== on_chain_hash;

      if (!onChainChanged) {
        return { outcome: 'unchanged' as const };
      }

      const ipfs_uri = extractIpfsFromRpc(rpc_data);
      const { enriched, content_hash } = await enrichToken(tokenId, ipfs_uri);

      return {
        outcome: isNew ? ('new' as const) : ('changed' as const),
        row: {
          token_id: tokenId,
          symbol,
          rpc_data,
          on_chain_hash,
          ipfs_uri,
          enriched_metadata: enriched,
          content_hash,
        } satisfies StagingRow,
      };
    });

    const stagingRows = results.flatMap((r) => (r.row ? [r.row] : []));
    const newCount = results.filter((r) => r.outcome === 'new').length;
    const changedCount = results.filter((r) => r.outcome === 'changed').length;
    const unchangedCount = results.filter((r) => r.outcome === 'unchanged').length;

    await truncateStaging(client);
    await insertStagingRows(client, stagingRows);

    const merged =
      stagingRows.length > 0
        ? await withTransaction(client, () => bulkMergeFromStaging(client))
        : 0;

    const total = await countMainRows(client);
    console.log(
      `Sync complete: ${newCount} new, ${changedCount} changed, ${unchangedCount} unchanged, ${merged} merged, ${total} total`
    );

    return {
      total,
      new: newCount,
      changed: changedCount,
      unchanged: unchangedCount,
      merged,
    };
  } finally {
    client.release();
  }
}

export async function discoverTokenIds(): Promise<{ count: number }> {
  console.log('=== Discover token IDs from Molecule API ===');
  const ipnfts = await loadIPNFTs(apiConfig());
  console.log(`Fetched ${ipnfts.length} IPNFTs from API`);

  const pool = getPool();
  const client = await pool.connect();
  try {
    await ensureMainTable(client);
    await ensureStagingTable(client);
    await truncateStaging(client);

    const rows: StagingRow[] = ipnfts.map((ip) => ({ token_id: ip.id }));
    await insertStagingRows(client, rows);

    const merged = await withTransaction(client, () => bulkMergeFromStaging(client));
    console.log(`Merged ${merged} token IDs into discoveries`);

    const total = await countMainRows(client);
    console.log(`Total rows: ${total}`);
    return { count: total };
  } finally {
    client.release();
  }
}

export async function fetchOnChainData(): Promise<{ count: number }> {
  console.log('=== Fetch on-chain data via RPC ===');
  const pool = getPool();
  const client = await pool.connect();
  try {
    await ensureMainTable(client);
    await ensureStagingTable(client);

    const tokenIds = await getAllTokenIds(client);
    console.log(`Processing ${tokenIds.length} tokens in batches of ${discoveryConfig.batchSize}`);

    const stagingRows: StagingRow[] = [];

    await mapInBatches(tokenIds, discoveryConfig.batchSize, async (tokenId, idx) => {
      if (idx % discoveryConfig.batchSize === 0) {
        console.log(`  RPC batch starting at ${idx + 1}/${tokenIds.length}`);
      }
      const rpc_data = await fetchOnChainForId(tokenId);
      const symbol = rpc_data.symbol?.value ?? null;
      const on_chain_hash = hashOnChainData(rpc_data);
      stagingRows.push({ token_id: tokenId, symbol, rpc_data, on_chain_hash });
    });

    await truncateStaging(client);
    await insertStagingRows(client, stagingRows);

    const merged = await withTransaction(client, () => bulkMergeFromStaging(client));
    console.log(`Merged on-chain data for ${merged} rows`);

    const total = await countMainRows(client);
    return { count: total };
  } finally {
    client.release();
  }
}

export async function extractIpfsUris(): Promise<{ count: number; withUri: number }> {
  console.log('=== Extract IPFS URIs from rpc_data ===');
  const pool = getPool();
  const client = await pool.connect();
  try {
    await ensureMainTable(client);
    await ensureStagingTable(client);

    const rows = await getRowsForIpfsExtraction(client);
    console.log(`Processing ${rows.length} rows`);

    const stagingRows: StagingRow[] = rows.map(({ token_id, rpc_data }) => ({
      token_id,
      ipfs_uri: extractIpfsFromRpc(rpc_data),
    }));

    const withUri = stagingRows.filter((r) => r.ipfs_uri).length;

    await truncateStaging(client);
    await insertStagingRows(client, stagingRows);

    const merged = await withTransaction(client, () => bulkMergeFromStaging(client));
    console.log(`Merged IPFS URIs for ${merged} rows (${withUri} with ipfs:// URI)`);

    return { count: merged, withUri };
  } finally {
    client.release();
  }
}

export async function enrich(): Promise<{
  count: number;
  ipfs: number;
  api: number;
  errors: number;
}> {
  console.log('=== Enrich metadata (IPFS + API fallback) ===');
  const pool = getPool();
  const client = await pool.connect();
  try {
    await ensureMainTable(client);
    await ensureStagingTable(client);

    const rows = await getRowsForEnrichment(client);
    console.log(`Enriching ${rows.length} rows in batches of ${discoveryConfig.batchSize}`);

    const stagingRows: StagingRow[] = [];
    let ipfsCount = 0;
    let apiCount = 0;
    let errorCount = 0;

    await mapInBatches(rows, discoveryConfig.batchSize, async (row, idx) => {
      if (idx % discoveryConfig.batchSize === 0) {
        console.log(`  Enrich batch starting at ${idx + 1}/${rows.length}`);
      }

      const { enriched, content_hash } = await enrichToken(row.token_id, row.ipfs_uri ?? null);
      stagingRows.push({ token_id: row.token_id, enriched_metadata: enriched, content_hash });

      if (enriched.error) {
        errorCount++;
      } else if (enriched.source === 'ipfs' || enriched.source === 'ipfs+api') {
        ipfsCount++;
      } else {
        apiCount++;
      }
    });

    await truncateStaging(client);
    await insertStagingRows(client, stagingRows);

    const merged = await withTransaction(client, () => bulkMergeFromStaging(client));
    console.log(`Merged enrichment for ${merged} rows`);
    console.log(`  IPFS: ${ipfsCount}, API/API-fallback: ${apiCount}, errors: ${errorCount}`);

    return { count: merged, ipfs: ipfsCount, api: apiCount, errors: errorCount };
  } finally {
    client.release();
  }
}

export async function runAll(): Promise<void> {
  await discoverTokenIds();
  await fetchOnChainData();
  await extractIpfsUris();
  await enrich();
}

export async function recordDiscoveryEvent(
  root: string,
  d1Result: D1UploadResult,
  syncStats: SyncResult
): Promise<number> {
  const pool = getEventsPool();
  const client = await pool.connect();
  try {
    await ensureEventsTable(client);
    return await insertEvent(client, {
      type: EventType.DISCOVERY,
      root,
      subject: 'discoveries',
      metadata: {
        d1_table: d1Result.tableName,
        rows: d1Result.rowsUploaded,
        sync: syncStats,
      },
    });
  } finally {
    client.release();
  }
}

export async function recordGenericEvent(event: EventInsert): Promise<number> {
  const pool = getEventsPool();
  const client = await pool.connect();
  try {
    await ensureEventsTable(client);
    return await insertEvent(client, event);
  } finally {
    client.release();
  }
}

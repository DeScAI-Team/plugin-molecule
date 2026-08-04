import { getByPath, findFirst, orgId, chainNameFromId } from './orgs.js';
import { processRpcData } from './rpc-process.js';
import { toIPNFTRecord } from './transform.js';
import type { IPNFTRecord, RawIPNFT, RawAgreement } from '../../types/molecule.js';
import type { ConciseRpcData } from './rpc-process.js';
import type { GraphBuilderIpnftData } from '../../lib/graph-builder/db.js';

export type { GraphBuilderIpnftData };

export type IPNFTWithRpcData = IPNFTRecord & {
  rpcData?: ConciseRpcData | null;
};

const IPNFT_ROOT_PATHS = ['metadata', 'IPNFT'];

function asString(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value;
  return String(value);
}

function asNumber(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function pickString(source: unknown, paths: string[]): string | null | undefined {
  return asString(findFirst(source, paths));
}

function normalizeAgreements(value: unknown): RawAgreement[] | null | undefined {
  if (!Array.isArray(value)) return undefined;
  const normalized: RawAgreement[] = [];
  for (const a of value) {
    if (!a || typeof a !== 'object') continue;
    normalized.push({
      contentHash: asString(getByPath(a, 'contentHash') ?? getByPath(a, 'content_hash')),
      mimeType: asString(getByPath(a, 'mimeType') ?? getByPath(a, 'mime_type')),
      type: asString(getByPath(a, 'type')),
      url: asString(getByPath(a, 'url')),
    });
  }
  return normalized;
}

function firstAgreementFunding(agreements: unknown): { value: string | null; currency: string | null } {
  if (!Array.isArray(agreements)) return { value: null, currency: null };
  for (const a of agreements) {
    if (!a || typeof a !== 'object') continue;
    const value = asString(
      getByPath(a, 'fundingAmountValue') ?? getByPath(a, 'funding_amount.value')
    );
    const currency = asString(
      getByPath(a, 'fundingAmountCurrency') ?? getByPath(a, 'funding_amount.currency')
    );
    if (value || currency) return { value: value ?? null, currency: currency ?? null };
  }
  return { value: null, currency: null };
}

function normalizeOwner(value: unknown): { address?: string | null } | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return { address: value };
  if (typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (typeof obj.address === 'string') return { address: obj.address };
    if (typeof obj.owner_address === 'string') return { address: obj.owner_address };
  }
  return null;
}

export function extractRawIPNFT(enrichedMetadata: unknown, tokenId?: string): RawIPNFT | null {
  const source = findFirst(enrichedMetadata, IPNFT_ROOT_PATHS);
  if (!source || typeof source !== 'object') return null;

  const id = asString(getByPath(source, 'id')) ?? tokenId;
  if (!id) return null;

  const projectDetails = getByPath(source, 'properties.project_details');
  const properties = getByPath(source, 'properties');
  const details = projectDetails && typeof projectDetails === 'object' ? projectDetails : source;
  const props = properties && typeof properties === 'object' ? properties : null;
  const rawAgreements = getByPath(props, 'agreements') ?? getByPath(source, 'agreements');
  const agreementFunding = firstAgreementFunding(rawAgreements);

  return {
    id,
    name: pickString(source, ['name', 'properties.name']),
    symbol: asString(getByPath(source, 'symbol') ?? getByPath(props, 'initial_symbol')),
    description: pickString(source, ['description', 'properties.description']),
    image: pickString(source, ['image', 'properties.image']),
    externalUrl: pickString(source, ['externalUrl', 'external_url', 'properties.external_url']),
    topic: asString(getByPath(details, 'topic') ?? getByPath(source, 'topic')),
    trlValue: asNumber(getByPath(details, 'trlValue') ?? getByPath(source, 'trlValue')),
    trlRationale: asString(getByPath(details, 'trlRationale') ?? getByPath(source, 'trlRationale')),
    fundingAmountValue: asString(
      getByPath(details, 'fundingAmountValue') ??
        getByPath(details, 'funding_amount.value') ??
        getByPath(source, 'fundingAmountValue') ??
        agreementFunding.value
    ),
    fundingAmountCurrency: asString(
      getByPath(details, 'fundingAmountCurrency') ??
        getByPath(details, 'funding_amount.currency') ??
        getByPath(source, 'fundingAmountCurrency') ??
        agreementFunding.currency
    ),
    createdAt: asString(getByPath(source, 'createdAt')),
    mintedAt: asString(getByPath(source, 'mintedAt')),
    chainId: asString(getByPath(source, 'chainId')),
    tokenUri: asString(getByPath(source, 'tokenUri') ?? getByPath(source, 'tokenURI')),
    organization: asString(
      getByPath(details, 'organization') ?? getByPath(source, 'organization')
    ),
    originalOwner: asString(getByPath(source, 'originalOwner')),
    owner: normalizeOwner(
      getByPath(source, 'owner') ??
        getByPath(source, 'owner_address') ??
        getByPath(details, 'owner')
    ),
    researchLead: (getByPath(source, 'researchLead') as
      | { name?: string | null; email?: string | null }
      | null) ??
      (getByPath(details, 'research_lead') as { name?: string | null; email?: string | null } | null),
    agreements: normalizeAgreements(rawAgreements),
  };
}

export function extractIPNFTFromEnriched(
  enrichedMetadata: unknown,
  tokenId?: string
): IPNFTRecord | null {
  const raw = extractRawIPNFT(enrichedMetadata, tokenId);
  if (!raw) return null;
  return toIPNFTRecord(raw.organization ?? '', raw);
}

export function enrichIPNFTWithRpc(
  ipnft: IPNFTRecord,
  rpcData: ConciseRpcData | null
): IPNFTWithRpcData {
  return {
    ...ipnft,
    rpcData: rpcData ?? null,
  };
}

export function extractIPNFTWithRpc(
  enrichedMetadata: unknown,
  rpcData: unknown,
  tokenId?: string
): IPNFTWithRpcData | null {
  const ipnft = extractIPNFTFromEnriched(enrichedMetadata, tokenId);
  if (!ipnft) return null;
  const rpc = processRpcData(rpcData);
  return enrichIPNFTWithRpc(ipnft, rpc);
}

export function toGraphBuilderIpnftData(
  ipnft: IPNFTRecord,
  raw: RawIPNFT,
  rpc: ConciseRpcData | null,
  sourceTokenId: string,
  enrichedDataHash: string | null
): GraphBuilderIpnftData {
  const orgName = raw.organization ?? null;
  const orgIdValue = orgName ? orgId(orgName) : null;
  const chainName = chainNameFromId(ipnft.chainId);
  const displayName = ipnftNameFromData({ ...ipnft, rpcData: rpc });
  const agreements =
    ipnft.resources?.agreements && ipnft.resources.agreements.length > 0
      ? ipnft.resources.agreements
      : null;

  const flat: GraphBuilderIpnftData = {
    apiId: ipnft.id ?? null,
    ipnftName: ipnft.name ?? null,
    displayName,
    symbol: ipnft.symbol ?? null,
    description: ipnft.description ?? null,
    topic: ipnft.topic ?? null,
    organization: orgName,
    orgId: orgIdValue,
    labId: null,
    chainId: ipnft.chainId ?? null,
    chainName,
    tokenUri: ipnft.resources?.tokenUri ?? null,
    externalUrl: ipnft.resources?.externalUrl ?? null,
    image: ipnft.resources?.image ?? null,
    trlValue: ipnft.trl?.value ?? null,
    trlRationale: ipnft.trl?.rationale ?? null,
    fundingAmount: ipnft.funding?.amount ?? null,
    fundingCurrency: ipnft.funding?.currency ?? null,
    owner: ipnft.owner ?? null,
    researchLeadName: ipnft.researchLead?.name ?? null,
    researchLeadEmail: ipnft.researchLead?.email ?? null,
    createdAt: ipnft.createdAt ?? null,
    mintedAt: ipnft.mintedAt ?? null,
    agreements,
    labsSearchPrompt: ipnft.resources?.labs?.searchLabsPrompt ?? null,
    labsProjectsQuery: ipnft.resources?.labs?.projectsV2Query ?? null,
    rpcIsPoi: rpc?.isPoi ?? null,
    rpcOwner: rpc?.owner ?? null,
    rpcSymbol: rpc?.symbol ?? null,
    rpcTokenUri: rpc?.tokenURI ?? null,
    enrichedDataHash,
    processedIpnftData: null,
  };

  flat.processedIpnftData = {
    ...flat,
    processedIpnftData: undefined,
  };
  return flat;
}

export function extractGraphBuilderIpnftData(
  enrichedMetadata: unknown,
  rpcData: unknown,
  sourceTokenId?: string,
  enrichedDataHash?: string | null
): GraphBuilderIpnftData | null {
  const raw = extractRawIPNFT(enrichedMetadata, sourceTokenId);
  if (!raw) return null;
  const ipnft = toIPNFTRecord(raw.organization ?? '', raw);
  const rpc = processRpcData(rpcData);
  const tokenId = sourceTokenId ?? ipnft.id;
  return toGraphBuilderIpnftData(ipnft, raw, rpc, tokenId, enrichedDataHash ?? null);
}

export function ipnftNameFromData(data: IPNFTWithRpcData): string {
  return data.rpcData?.symbol ?? data.symbol ?? data.name ?? data.id ?? 'unknown';
}

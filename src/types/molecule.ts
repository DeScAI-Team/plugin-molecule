export type OrganizationType =
  | 'DAO'
  | 'University'
  | 'Research Institute'
  | 'Private Lab/Company'
  | 'Independent Researcher'
  | 'Protocol'
  | 'Research Group';

export interface Organization {
  id: string;
  name: string;
  type: OrganizationType;
  topics: string[];
  chains: string[];
  ownerAddresses: string[];
}

/** Org registry row — identity and affiliation only; IP-NFT-derived fields live on profile/IP-NFT layers. */
export type EnrichedOrganization = Organization;

export interface OrganizationsResult {
  organizations: Organization[];
  stats: { total: number; byType: Record<string, number> };
  meta: { fetchedAt: string; source: 'molecule-api' };
}

export interface OrganizationSummary {
  researchLeads: Array<{ name: string | null; email: string | null }>;
  trlValues: number[];
  funding: Array<{ amount: string | null; currency: string | null }>;
  dateRange: { firstMinted: string | null; latestCreated: string | null };
}

export interface OrganizationResources {
  agreements: string[];
  externalUrls: string[];
  images: string[];
  metadataUris: string[];
  labsSearchPrompt: string;
}

export interface IPNFTResources {
  agreements: Array<{
    type: string | null;
    url: string | null;
    contentHash: string | null;
    mimeType: string | null;
  }>;
  metadata: string | null;
  tokenUri: string | null;
  externalUrl: string | null;
  image: string | null;
  labs: { projectsV2Query: string; searchLabsPrompt: string };
}

export interface IPNFTRecord {
  id: string;
  name: string | null;
  symbol: string | null;
  description: string | null;
  topic: string | null;
  chainId: string | null;
  resources: IPNFTResources;
  trl: { value: number | null; rationale: string | null };
  funding: { amount: string | null; currency: string | null };
  owner: string | null;
  researchLead: { name: string | null; email: string | null } | null;
  createdAt: string | null;
  mintedAt: string | null;
}

export interface OrganizationIPNFTsResult {
  organization: string;
  ipnfts: IPNFTRecord[];
  meta: { count: number; fetchedAt: string; source: 'molecule-api' };
}

export interface OrganizationProfile {
  organization: Organization;
  summary: OrganizationSummary;
  ipnfts: IPNFTRecord[];
  resources: OrganizationResources;
  meta: { fetchedAt: string; source: 'molecule-api' };
}

export interface OrgNameResolution {
  name: string;
  matchedQuery: string;
  alternatives?: string[];
}

export interface DataRoomFileEntry {
  organization: string;
  ipnftId: string;
  ipnftName: string | null;
  ipnftSymbol: string | null;
  dataRoomAlias: string | null;
  path: string;
  downloadUrl: string;
  contentType: string;
  accessLevel: string;
  description: string | null;
  tags: string[];
  categories: string[];
  version: number;
}

export interface DataRoomBundleResult {
  query: { type: 'org' | 'ipnft'; value: string };
  summary: {
    ipnftCount: number;
    projectsWithDataRoom: number;
    fileCount: number;
    publicFileCount: number;
  };
  files: DataRoomFileEntry[];
  meta: { fetchedAt: string; source: 'molecule-api' };
}

export interface DataRoomProjectResult {
  ipnftId: string;
  ipnftSymbol: string | null;
  dataRoomAlias: string | null;
  files: Omit<DataRoomFileEntry, 'organization' | 'ipnftId' | 'ipnftName' | 'ipnftSymbol' | 'dataRoomAlias'>[];
}

export interface RawDataRoomFile {
  path: string;
  version: number;
  contentType: string;
  accessLevel: string;
  description?: string | null;
  tags?: string[];
  categories?: string[];
  downloadUrl: string;
}

export interface MoleculeAPIConfig {
  apiKey: string;
  endpoint?: string;
  pageSize?: number;
}

export interface RawAgreement {
  contentHash?: string | null;
  mimeType?: string | null;
  type?: string | null;
  url?: string | null;
}

export interface RawIPNFT {
  id: string;
  name?: string | null;
  symbol?: string | null;
  description?: string | null;
  image?: string | null;
  externalUrl?: string | null;
  topic?: string | null;
  trlValue?: number | null;
  trlRationale?: string | null;
  fundingAmountValue?: string | null;
  fundingAmountCurrency?: string | null;
  createdAt?: string | null;
  mintedAt?: string | null;
  chainId?: string | null;
  tokenUri?: string | null;
  organization?: string | null;
  originalOwner?: string | null;
  owner?: { address?: string | null } | null;
  researchLead?: { name?: string | null; email?: string | null } | null;
  agreements?: RawAgreement[] | null;
}

export interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string }>;
}

/** JSON-LD @id reference. */
export interface JsonLdIdRef {
  '@id': string;
}

/** Single node in a JSON-LD @graph. */
export interface JsonLdNode {
  '@id': string;
  '@type': string | string[];
  name?: string;
  identifier?: string;
  orgType?: string;
  chain?: string[];
  researches?: JsonLdIdRef[];
  hasWallet?: JsonLdIdRef[];
  partOfAsset?: JsonLdIdRef;
  [key: string]: unknown;
}

/** Full JSON-LD document (local / combined graph). */
export interface JsonLdDocument {
  '@context': Record<string, unknown>;
  '@graph': JsonLdNode[];
}

/** DKG asset.create() content shape. */
export interface DkgAssetContent {
  public: {
    '@context': Record<string, unknown>;
    '@graph': JsonLdNode[];
  };
  private?: {
    '@context': Record<string, unknown>;
    '@graph': JsonLdNode[];
  };
}

/** One org packaged as a DKG Knowledge Asset. */
export interface KnowledgeAssetDocument {
  kaUri: string;
  orgId: string;
  orgName: string;
  orgType: string;
  orgClass: string;
  content: DkgAssetContent;
  graph: JsonLdNode[];
}

export interface DkgJsonLdExportResult {
  combinedPath: string;
  kaDir: string;
  manifestPath: string;
  stats: {
    totalOrgs: number;
    totalNodes: number;
    totalKAs: number;
  };
}

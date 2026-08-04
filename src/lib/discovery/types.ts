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

export interface MoleculeAPIConfig {
  apiKey: string;
  endpoint?: string;
  pageSize?: number;
}

export interface OnChainField<T> {
  value?: T;
  error?: string;
  raw?: string;
}

export interface IPNFTOnChainProof {
  owner: OnChainField<string>;
  tokenURI: OnChainField<string>;
  symbol: OnChainField<string>;
  isPoi: OnChainField<boolean>;
  reservations: OnChainField<string>;
  getApproved: OnChainField<string>;
}

export interface EnrichedMetadata {
  source: 'ipfs' | 'ipfs+api' | 'api' | 'api-fallback';
  gateway?: string;
  metadata?: unknown;
  error?: string;
}

export interface StagingRow {
  token_id: string;
  symbol?: string | null;
  rpc_data?: IPNFTOnChainProof | null;
  on_chain_hash?: string | null;
  ipfs_uri?: string | null;
  enriched_metadata?: EnrichedMetadata | null;
  content_hash?: string | null;
}

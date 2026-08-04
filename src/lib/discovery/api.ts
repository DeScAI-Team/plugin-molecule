import type { GraphQLResponse, MoleculeAPIConfig, RawIPNFT } from './types.js';

export const DEFAULT_ENDPOINT = 'https://production.graphql.api.molecule.xyz/graphql';
export const IPNFT_CONTRACT = '0xcaD88677CA87a7815728C72D74B4ff4982d54Fc1';

const IPNFT_FIELDS = `
  id name symbol description image externalUrl topic
  trlValue trlRationale fundingAmountValue fundingAmountCurrency
  createdAt mintedAt chainId tokenUri organization originalOwner
  owner { address } researchLead { name email }
  agreements { contentHash mimeType type url }
`;

export class MoleculeAPIClient {
  private lastRequestAt = 0;

  constructor(
    private readonly apiKey: string,
    private readonly endpoint = DEFAULT_ENDPOINT,
    private readonly pageSize = 100
  ) {
    if (!apiKey.trim()) throw new Error('MOLECULE_API_KEY is required');
  }

  static fromConfig(config?: MoleculeAPIConfig) {
    return config
      ? new MoleculeAPIClient(config.apiKey, config.endpoint, config.pageSize)
      : new MoleculeAPIClient(process.env.MOLECULE_API_KEY ?? '');
  }

  async query<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    const wait = 150 - (Date.now() - this.lastRequestAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastRequestAt = Date.now();

    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': this.apiKey.trim() },
      body: JSON.stringify({ query, variables }),
    });

    if (!res.ok) throw new Error(`Molecule API failed: ${res.status} ${res.statusText}`);

    const payload = (await res.json()) as GraphQLResponse<T>;
    if (payload.errors?.length) {
      throw new Error(payload.errors.map((e) => e.message).join('; '));
    }
    if (!payload.data) throw new Error('Molecule API returned no data');
    return payload.data;
  }

  async fetchAllIPNFTs(): Promise<RawIPNFT[]> {
    const all: RawIPNFT[] = [];
    for (let skip = 0; ; skip += this.pageSize) {
      const data = await this.query<{ ipnfts: RawIPNFT[] }>(
        `query($limit:Int,$skip:Int){ ipnfts(limit:$limit,skip:$skip){ ${IPNFT_FIELDS} } }`,
        { limit: this.pageSize, skip }
      );
      const batch = data.ipnfts ?? [];
      all.push(...batch);
      if (batch.length < this.pageSize) break;
    }
    return all;
  }
}

export async function loadIPNFTs(config?: MoleculeAPIConfig): Promise<RawIPNFT[]> {
  return MoleculeAPIClient.fromConfig(config).fetchAllIPNFTs();
}

export async function getIpnftById(
  tokenId: string,
  config?: MoleculeAPIConfig
): Promise<RawIPNFT | null> {
  const data = await MoleculeAPIClient.fromConfig(config).query<{ ipnft: RawIPNFT | null }>(
    `query($id:ID!){ ipnft(id:$id){ ${IPNFT_FIELDS} }}`,
    { id: tokenId }
  );
  return data.ipnft ?? null;
}

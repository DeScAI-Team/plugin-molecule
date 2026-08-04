import type { IPNFTRecord, RawIPNFT } from '../../types/molecule.js';

const LABS_QUERY =
  'query { projectsV2(page: 0, perPage: 100) { nodes { ipnftUid ipnftSymbol ipnftAddress ipnftTokenId } totalCount } }';

export function toIPNFTRecord(orgName: string, ipnft: RawIPNFT): IPNFTRecord {
  const lead = ipnft.researchLead;
  const hasLead = !!(lead?.name?.trim() || lead?.email?.trim());
  const agreements = (ipnft.agreements ?? [])
    .map((a) => ({
      type: a.type ?? null,
      url: a.url ?? null,
      contentHash: a.contentHash ?? null,
      mimeType: a.mimeType ?? null,
    }))
    .filter((a) => a.url || a.contentHash);

  return {
    id: ipnft.id,
    name: ipnft.name ?? null,
    symbol: ipnft.symbol ?? null,
    description: ipnft.description ?? null,
    topic: ipnft.topic ?? null,
    chainId: ipnft.chainId != null ? String(ipnft.chainId) : null,
    resources: {
      agreements,
      metadata: ipnft.tokenUri ?? null,
      tokenUri: ipnft.tokenUri ?? null,
      externalUrl: ipnft.externalUrl ?? null,
      image: ipnft.image ?? null,
      labs: {
        projectsV2Query: LABS_QUERY,
        searchLabsPrompt: [orgName, ipnft.symbol, ipnft.name].filter(Boolean).join(' '),
      },
    },
    trl: { value: ipnft.trlValue ?? null, rationale: ipnft.trlRationale ?? null },
    funding: {
      amount: ipnft.fundingAmountValue ?? null,
      currency: ipnft.fundingAmountCurrency ?? null,
    },
    owner: ipnft.owner?.address ?? ipnft.originalOwner ?? null,
    researchLead: hasLead ? { name: lead?.name ?? null, email: lead?.email ?? null } : null,
    createdAt: ipnft.createdAt ?? null,
    mintedAt: ipnft.mintedAt ?? null,
  };
}

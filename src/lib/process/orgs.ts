export interface OrgJson {
  id: string;
  name: string;
  type: string;
  topics: string[];
  chains: string[];
  ownerAddresses: string[];
}

export interface EnrichedMetadataInput {
  source?: string;
  metadata?: Record<string, unknown>;
}

export interface EnrichedMetadataRow {
  enriched_metadata?: EnrichedMetadataInput | null;
}

const ORG_NAME_PATHS = [
  'metadata.organization',
  'metadata.properties.project_details.organization',
  'metadata.properties.organization',
  'organization',
];

const TOPIC_PATHS = [
  'metadata.topic',
  'metadata.properties.project_details.topic',
  'metadata.properties.topic',
  'topic',
];

const CHAIN_ID_PATHS = ['metadata.chainId', 'chainId'];

const OWNER_ADDRESS_PATHS = [
  'metadata.owner.address',
  'metadata.originalOwner',
  'owner.address',
  'originalOwner',
];

export function getByPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce((acc: unknown, key) => {
    if (acc && typeof acc === 'object' && !Array.isArray(acc)) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

export function findFirst(obj: unknown, paths: string[]): unknown {
  for (const path of paths) {
    const value = getByPath(obj, path);
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function normalizeOrgName(name: unknown): string | null {
  const str = typeof name === 'string' ? name.trim() : null;
  return str || null;
}

export function orgId(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 50);
}

function classifyOrgType(name: string): string {
  const n = name.toLowerCase();
  if (n.includes('dao')) return 'DAO';
  if (n.includes('university') || n.includes('college')) return 'University';
  if (n.includes('institute') || n.includes('foundation')) return 'Research Institute';
  if (n.includes('labs') || n.includes('llc') || n.includes('inc')) return 'Private Lab/Company';
  if (n.includes('protocol')) return 'Protocol';
  return 'Research Group';
}

export function chainNameFromId(chainId: unknown): string | null {
  if (chainId == null) return null;
  const id = typeof chainId === 'string' ? chainId : String(chainId);
  if (id === '1') return 'ethereum';
  if (id === '8453') return 'base';
  return `chain:${id}`;
}

function collectOwnerAddresses(obj: unknown): string[] {
  const addresses = new Set<string>();
  for (const path of OWNER_ADDRESS_PATHS) {
    const value = getByPath(obj, path);
    if (typeof value === 'string' && value.startsWith('0x')) {
      addresses.add(value.toLowerCase());
    } else if (
      value &&
      typeof value === 'object' &&
      'address' in value &&
      typeof value.address === 'string' &&
      value.address.startsWith('0x')
    ) {
      addresses.add(value.address.toLowerCase());
    }
  }
  return [...addresses];
}

export function extractOrgs(
  input: EnrichedMetadataInput | EnrichedMetadataRow | unknown
): OrgJson[] {
  const enriched =
    input && typeof input === 'object' && 'enriched_metadata' in input
      ? (input as EnrichedMetadataRow).enriched_metadata
      : (input as EnrichedMetadataInput);

  if (!enriched || typeof enriched !== 'object') return [];

  const orgName = normalizeOrgName(findFirst(enriched, ORG_NAME_PATHS));
  if (!orgName) return [];

  const topic = normalizeOrgName(findFirst(enriched, TOPIC_PATHS));
  const chainId = findFirst(enriched, CHAIN_ID_PATHS);
  const chainName = chainNameFromId(chainId);

  return [
    {
      id: orgId(orgName),
      name: orgName,
      type: classifyOrgType(orgName),
      topics: topic ? [topic] : [],
      chains: chainName ? [chainName] : [],
      ownerAddresses: collectOwnerAddresses(enriched),
    },
  ];
}

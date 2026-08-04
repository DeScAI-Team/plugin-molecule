import type { OrgJson } from '../process/orgs.js';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export interface MergedOrg {
  id: string;
  name: string;
  type: string;
  topics: string[];
  chains: string[];
  wallets: string[];
  sourceCount: number;
}

function isNonEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].filter((v) => isNonEmpty(v)).sort();
}

export function mergeOrgs(orgs: OrgJson[]): MergedOrg[] {
  const groups = new Map<string, OrgJson[]>();

  for (const org of orgs) {
    if (!org.id || !org.name) continue;
    const group = groups.get(org.id) ?? [];
    group.push(org);
    groups.set(org.id, group);
  }

  const merged: MergedOrg[] = [];

  for (const [orgId, group] of groups) {
    const name = group[0]?.name ?? orgId;
    const type = group[0]?.type ?? 'Research Group';

    const topics = uniqueSorted(group.flatMap((org) => org.topics ?? []));
    const chains = uniqueSorted(group.flatMap((org) => org.chains ?? []));
    const wallets = uniqueSorted(
      group
        .flatMap((org) => org.ownerAddresses ?? [])
        .filter((addr) => addr.toLowerCase() !== ZERO_ADDRESS)
    );

    merged.push({
      id: orgId,
      name,
      type,
      topics,
      chains,
      wallets,
      sourceCount: group.length,
    });
  }

  return merged.sort((a, b) => a.name.localeCompare(b.name));
}

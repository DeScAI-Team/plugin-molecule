import { createHash } from 'node:crypto';

function sortKeys(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  return value;
}

export function hashObject(value: unknown): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(sortKeys(value)));
  return hash.digest('hex');
}

export function hashOnChainData(rpcData: unknown): string | null {
  if (rpcData === null || rpcData === undefined) return null;
  return hashObject(rpcData);
}

export function hashContent(enrichedMetadata: unknown): string | null {
  if (enrichedMetadata === null || enrichedMetadata === undefined) return null;
  return hashObject(enrichedMetadata);
}

export function compositeHash(
  tokenId: string,
  onChainHash: string | null,
  contentHash: string | null
): string {
  return hashObject({
    token_id: tokenId,
    on_chain_hash: onChainHash,
    content_hash: contentHash,
  });
}

export function buildMerkleTree(leaves: string[]): string {
  if (leaves.length === 0) {
    throw new Error('Cannot build Merkle tree from empty leaves');
  }

  let level = [...leaves].sort();
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] ?? left;
      const data = Buffer.from(left + right, 'hex');
      next.push(createHash('sha256').update(data).digest('hex'));
    }
    level = next;
  }

  return level[0];
}

import { discoveryConfig } from '../../config.js';
import type { EnrichedMetadata } from './types.js';

export function parseIpfsCid(uri: string): string | null {
  if (!uri) return null;
  if (uri.startsWith('ipfs://')) return uri.slice(7).replace(/^\/+/, '');
  const m = uri.match(/\/ipfs\/([^/?#]+)/);
  return m ? m[1] : null;
}

function gatewayUrl(gateway: string, cid: string): string {
  const base = gateway.endsWith('/') ? gateway : gateway + '/';
  return base + cid;
}

async function fetchFromGateway(
  gateway: string,
  cid: string,
  timeoutMs: number,
  attempt: number
): Promise<{ gateway: string; metadata: unknown }> {
  const url = gatewayUrl(gateway, cid);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: controller.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const metadata = await r.json();
    return { gateway, metadata };
  } finally {
    clearTimeout(timer);
  }
}

export async function enrichIpfs(ipfsUri: string): Promise<EnrichedMetadata> {
  const cid = parseIpfsCid(ipfsUri);
  if (!cid) return { source: 'ipfs', error: 'Invalid IPFS URI' };

  const gateways = discoveryConfig.ipfsGateways;
  if (gateways.length === 0) return { source: 'ipfs', error: 'No IPFS gateways configured' };

  // First attempt: 2s timeout per gateway
  const firstAttemptPromises = gateways.map((g, i) =>
    fetchFromGateway(g, cid, discoveryConfig.ipfsTimeoutMs, i).catch(() => null)
  );

  try {
    const result = await Promise.any(firstAttemptPromises);
    if (result) return { source: 'ipfs', gateway: result.gateway, metadata: result.metadata };
  } catch {
    // All first attempts failed, retry with longer timeout
  }

  // Retry: 5s timeout per gateway
  const retryPromises = gateways.map((g, i) =>
    fetchFromGateway(g, cid, discoveryConfig.ipfsRetryTimeoutMs, i).catch(() => null)
  );

  try {
    const result = await Promise.any(retryPromises);
    if (result) return { source: 'ipfs', gateway: result.gateway, metadata: result.metadata };
  } catch {
    // All retries failed too
  }

  return { source: 'ipfs', error: 'All gateways failed (2s then 5s attempts)' };
}

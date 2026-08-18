import { discoveryConfig } from '../../config.js';
import { withRetry } from './retry.js';
import { IPNFT_CONTRACT } from './api.js';
import type { IPNFTOnChainProof, OnChainField } from './types.js';

const SELECTORS = {
  ownerOf: '6352211e',
  tokenURI: 'c87b56dd',
  symbol: '4e41a1fb',
  isPoi: '36d5399a',
  reservations: '067cf832',
  getApproved: '081812fc',
} as const;

function padUint256(n: string | bigint): string {
  return BigInt(n).toString(16).padStart(64, '0');
}

function decodeAddress(hex: string): string {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  return '0x' + clean.slice(-40);
}

function decodeBool(hex: string): boolean {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  return BigInt('0x' + clean) !== 0n;
}

function decodeString(hex: string): string {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length < 128) return '';
  const offset = Number(BigInt('0x' + clean.slice(0, 64)));
  const len = Number(BigInt('0x' + clean.slice(offset * 2, offset * 2 + 64)));
  const data = clean.slice(offset * 2 + 64, offset * 2 + 64 + len * 2);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = parseInt(data.slice(i * 2, i * 2 + 2), 16);
  return new TextDecoder().decode(bytes);
}

async function ethCall(data: string): Promise<string> {
  const urls = [discoveryConfig.rpcUrl, discoveryConfig.rpcFallbackUrl].filter(
    (url, index, all) => url && all.indexOf(url) === index
  );
  let lastError: unknown;
  for (const rpcUrl of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), discoveryConfig.rpcTimeoutMs);
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_call',
          params: [{ to: IPNFT_CONTRACT, data }, 'latest'],
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        lastError = new Error(`RPC HTTP ${res.status}`);
        if (res.status === 429) continue;
        throw lastError;
      }
      const json = (await res.json()) as { result?: string; error?: { message: string } };
      if (json.error) {
        lastError = new Error(json.error.message);
        if (/429|too many requests|over rate limit/i.test(json.error.message)) continue;
        throw lastError;
      }
      if (!json.result) throw new Error('RPC returned empty result');
      return json.result;
    } catch (e) {
      lastError = e;
      const message = e instanceof Error ? e.message : String(e);
      if (/429|too many requests|over rate limit|abort|timeout|fetch failed/i.test(message)) {
        continue;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function callAndDecode<T>(
  label: string,
  data: string,
  decode: (hex: string) => T
): Promise<OnChainField<T>> {
  try {
    const raw = await withRetry(() => ethCall(data), { label: `RPC ${label}` });
    return { value: decode(raw), raw };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function queryOwnerOf(tokenId: string): Promise<OnChainField<string>> {
  const data = '0x' + SELECTORS.ownerOf + padUint256(tokenId);
  return callAndDecode('ownerOf', data, decodeAddress);
}

export async function queryTokenURI(tokenId: string): Promise<OnChainField<string>> {
  const data = '0x' + SELECTORS.tokenURI + padUint256(tokenId);
  return callAndDecode('tokenURI', data, decodeString);
}

export async function querySymbol(tokenId: string): Promise<OnChainField<string>> {
  const data = '0x' + SELECTORS.symbol + padUint256(tokenId);
  return callAndDecode('symbol', data, decodeString);
}

export async function queryIsPoi(tokenId: string): Promise<OnChainField<boolean>> {
  const data = '0x' + SELECTORS.isPoi + padUint256(tokenId);
  return callAndDecode('isPoi', data, decodeBool);
}

export async function queryReservations(tokenId: string): Promise<OnChainField<string>> {
  const data = '0x' + SELECTORS.reservations + padUint256(tokenId);
  return callAndDecode('reservations', data, decodeAddress);
}

export async function queryGetApproved(tokenId: string): Promise<OnChainField<string>> {
  const data = '0x' + SELECTORS.getApproved + padUint256(tokenId);
  return callAndDecode('getApproved', data, decodeAddress);
}

export async function fetchOnChainForId(tokenId: string): Promise<IPNFTOnChainProof> {
  const [owner, tokenURI, symbol, isPoi, reservations, getApproved] = await Promise.all([
    queryOwnerOf(tokenId),
    queryTokenURI(tokenId),
    querySymbol(tokenId),
    queryIsPoi(tokenId),
    queryReservations(tokenId),
    queryGetApproved(tokenId),
  ]);
  return { owner, tokenURI, symbol, isPoi, reservations, getApproved };
}

export { IPNFT_CONTRACT };

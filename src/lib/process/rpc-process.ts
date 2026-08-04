import type { IPNFTOnChainProof } from '../discovery/types.js';

export interface ConciseRpcData {
  isPoi: string;
  owner: string | undefined;
  symbol: string | undefined;
  tokenURI: string | undefined;
}

export interface RpcDataRow {
  rpc_data?: IPNFTOnChainProof | null;
}

export function processRpcData(input: unknown): ConciseRpcData | null {
  const rpcData =
    input && typeof input === 'object' && 'rpc_data' in input
      ? (input as RpcDataRow).rpc_data
      : (input as IPNFTOnChainProof | null);

  if (!rpcData || typeof rpcData !== 'object') return null;

  return {
    isPoi: rpcData.isPoi?.value ? 'true' : 'false',
    owner: rpcData.owner?.value,
    symbol: rpcData.symbol?.value,
    tokenURI: rpcData.tokenURI?.value,
  };
}

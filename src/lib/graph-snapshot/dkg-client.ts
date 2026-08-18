import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

export interface DkgQueryBody {
  sparql: string;
  contextGraphId?: string;
  view?: string;
  agentAddress?: string;
  graphSuffix?: string;
  includeSharedMemory?: boolean;
  includeContextGraphPartitions?: boolean;
  verifiedGraph?: string;
  assertionName?: string;
  minTrust?: string | number;
}

export interface DkgQueryResult {
  bindings?: Array<Record<string, string>>;
  quads?: Array<Record<string, string>>;
}

export interface DkgQueryResponse {
  result?: DkgQueryResult;
}

function resolveAuthTokenPath(path: string): string {
  if (path.startsWith('~/')) return `${homedir()}/${path.slice(2)}`;
  if (path === '~') return homedir();
  return path;
}

export function readDkgAuthToken(tokenPath: string): string | null {
  try {
    const text = readFileSync(resolveAuthTokenPath(tokenPath), 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      return trimmed;
    }
  } catch {
    // optional file
  }
  return null;
}

export class SnapshotDkgClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string
  ) {}

  private normalizeUrl(): string {
    return this.baseUrl.replace(/\/$/, '');
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json',
    };
  }

  async query(body: DkgQueryBody): Promise<DkgQueryResponse> {
    const response = await fetch(`${this.normalizeUrl()}/api/query`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
    });

    const text = await response.text();
    let payload: DkgQueryResponse = {};
    if (text) {
      try {
        payload = JSON.parse(text) as DkgQueryResponse;
      } catch {
        payload = { result: { bindings: [] } };
      }
    }

    if (!response.ok) {
      const message =
        typeof payload === 'object' && payload && 'error' in payload && typeof payload.error === 'string'
          ? payload.error
          : `DKG query API ${response.status}`;
      throw new Error(message);
    }

    return payload;
  }

  async getKnowledgeAssetStatus(
    contextGraphId: string,
    name: string,
    agentAddress?: string
  ): Promise<{
    exists: boolean;
    status?: string;
    lifecycleStatus?: string;
    memoryLayer?: string;
    ual?: string;
  }> {
    const url = new URL(`${this.normalizeUrl()}/api/knowledge-assets/${encodeURIComponent(name)}`);
    url.searchParams.set('contextGraphId', contextGraphId);
    if (agentAddress) {
      url.searchParams.set('agentAddress', agentAddress);
    }

    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.token}` },
    });

    if (response.status === 404) {
      return { exists: false };
    }

    const text = await response.text();
    let payload: Record<string, unknown> = {};
    if (text) {
      try {
        payload = JSON.parse(text) as Record<string, unknown>;
      } catch {
        payload = { error: text };
      }
    }

    if (!response.ok) {
      const message =
        typeof payload.error === 'string' ? payload.error : `DKG status API ${response.status}`;
      if (/not found|unknown knowledge asset|no lifecycle/i.test(message)) {
        return { exists: false };
      }
      throw new Error(message);
    }

    const status = typeof payload.state === 'string' ? payload.state : undefined;
    if (status === 'discarded') {
      return { exists: false, status };
    }

    const ual = this.extractUal(payload) ?? undefined;
    return {
      exists: true,
      status,
      lifecycleStatus: typeof payload.status === 'string' ? payload.status : undefined,
      memoryLayer: typeof payload.memoryLayer === 'string' ? payload.memoryLayer : undefined,
      ual,
    };
  }

  private extractUal(payload: Record<string, unknown>): string | null {
    if (typeof payload.ual === 'string' && payload.ual.trim()) {
      return payload.ual.trim();
    }
    if (typeof payload.reservedUal === 'string' && payload.reservedUal.trim()) {
      return payload.reservedUal.trim();
    }
    return null;
  }
}

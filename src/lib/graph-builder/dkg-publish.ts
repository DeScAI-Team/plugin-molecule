import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import type pg from 'pg';
import { graphBuilderConfig } from './config.js';
import { getPool } from './db.js';
import { buildRowQuads, type DkgQuad, type PlatformLink, type UriLink } from './quads.js';
import {
  hashQuads,
  syncKaFromSnapshot,
  recordKaEvent,
  DEFAULT_VOLATILE_COLUMNS,
  VOLATILE_COLUMNS_BY_KA_TYPE,
  type KaAction,
  type DkgVersionClient,
} from './versioning.js';
import { loadGraphKaIndex } from '../graph-snapshot/ka-index.js';

export interface TablePublishConfig {
  table: string;
  anchorColumn: string;
  namespace: string;
  predicateBase: string;
  contextGraphId?: string;
  namePrefix?: string;
  platformAnchor?: string;
  platformPredicate?: string;
  links?: UriLink[];
  volatileColumns?: string[];
  snapshotTypes?: Array<'org' | 'lab' | 'ipnft' | 'file'>;
  eventsClient?: pg.PoolClient;
}

export interface PublishResult {
  rowId: string;
  ual: string | null;
  action?: KaAction;
  error?: string;
}

const TABLE_ID_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertSafeIdent(name: string, label: string): string {
  if (!TABLE_ID_RE.test(name)) {
    throw new Error(`Invalid ${label}: ${name}`);
  }
  return name;
}

function resolveAuthTokenPath(path: string): string {
  if (path.startsWith('~/')) return `${homedir()}/${path.slice(2)}`;
  if (path === '~') return homedir();
  return path;
}

function readDkgAuthToken(tokenPath: string): string | null {
  try {
    const text = readFileSync(tokenPath, 'utf8');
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

function isKaIdAlreadyMintedError(message: unknown): boolean {
  const text = typeof message === 'string' ? message : '';
  return /KaIdAlreadyMinted/i.test(text);
}

const RPC_RETRY_ATTEMPTS = 5;
const RPC_RETRY_BASE_MS = 2000;
const RPC_RETRY_MAX_MS = 60_000;

function isTransientRpcError(message: string): boolean {
  return /429|too many requests|over rate limit|getblock|fetch failed|econnreset|etimedout|timeout|storage_ack_timeout|quorumunmet|core_temporarily_unavailable/i.test(
    message
  );
}

async function withTransientRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < RPC_RETRY_ATTEMPTS; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      const message = e instanceof Error ? e.message : String(e);
      if (!isTransientRpcError(message) || attempt === RPC_RETRY_ATTEMPTS - 1) {
        throw e;
      }
      const delay = Math.min(RPC_RETRY_BASE_MS * 2 ** attempt, RPC_RETRY_MAX_MS);
      console.warn(
        `[DKG] ${label} transient RPC error (attempt ${attempt + 1}/${RPC_RETRY_ATTEMPTS}), retrying in ${delay}ms`
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function recoverAlreadyMintedUal(
  client: DkgVersionClient,
  contextGraphId: string,
  name: string
): Promise<{ ual: string; status: string; memoryLayer?: string; recovered: true }> {
  const status = await client.getStatus(contextGraphId, name);
  if (!status.exists || !status.ual) {
    throw new Error(
      `vm/publish reported KaIdAlreadyMinted for "${name}" but no UAL could be recovered from the daemon status`
    );
  }
  return {
    ual: status.ual,
    status: status.lifecycleStatus ?? status.status ?? 'unknown',
    memoryLayer: status.memoryLayer,
    recovered: true,
  };
}

export class DaemonApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string
  ) {}

  private async postJson(
    path: string,
    body: Record<string, unknown>
  ): Promise<{ response: Response; payload: Record<string, unknown> }> {
    const response = await fetch(`${this.baseUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const text = await response.text();
    let payload: Record<string, unknown> = {};
    if (text) {
      try {
        payload = JSON.parse(text) as Record<string, unknown>;
      } catch {
        payload = { error: text };
      }
    }

    return { response, payload };
  }

  private parsePublishResult(response: Response, payload: Record<string, unknown>): {
    ual: string | null;
    status?: string;
  } {
    const ual =
      typeof payload.ual === 'string'
        ? payload.ual
        : typeof payload.reservedUal === 'string'
          ? payload.reservedUal
          : null;
    const status = typeof payload.status === 'string' ? payload.status : undefined;
    // 200/201 OK (WM-only may omit UAL); 207 / 502-tentative succeed when a UAL is present.
    const ok =
      response.ok ||
      (Boolean(ual) &&
        (response.status === 207 ||
          (response.status === 502 && status === 'tentative')));

    if (!ok) {
      const message =
        typeof payload.error === 'string' ? payload.error : `DKG API ${response.status}`;
      throw new Error(message);
    }

    // WM-only creates often return 201 with no UAL yet; caller recovers via waitForUal.
    return { ual, status };
  }

  private extractUal(payload: Record<string, unknown>): string | null {
    if (typeof payload.ual === 'string' && payload.ual.trim()) return payload.ual.trim();
    if (typeof payload.reservedUal === 'string' && payload.reservedUal.trim()) {
      return payload.reservedUal.trim();
    }
    return null;
  }

  async getStatus(
    contextGraphId: string,
    name: string
  ): Promise<{
    exists: boolean;
    status?: string;
    lifecycleStatus?: string;
    memoryLayer?: string;
    ual?: string;
  }> {
    const url = new URL(
      `${this.baseUrl.replace(/\/$/, '')}/api/knowledge-assets/${encodeURIComponent(name)}`
    );
    url.searchParams.set('contextGraphId', contextGraphId);

    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.token}` },
    });

    if (response.status === 404) return { exists: false };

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
        typeof payload.error === 'string' ? payload.error : `DKG API ${response.status}`;
      // Treat "not found" style errors as missing KAs.
      if (/not found|unknown knowledge asset|no lifecycle/i.test(message)) {
        return { exists: false };
      }
      throw new Error(message);
    }

    const status = typeof payload.state === 'string' ? payload.state : undefined;
    // Discarded shells must be recreated via publish, not update.
    if (status === 'discarded') {
      return { exists: false, status, memoryLayer: undefined };
    }

    const ual = this.extractUal(payload) ?? undefined;
    return {
      exists: true,
      status,
      lifecycleStatus: typeof payload.status === 'string' ? payload.status : undefined,
      memoryLayer:
        typeof payload.memoryLayer === 'string' ? payload.memoryLayer : undefined,
      ual,
    };
  }

  /**
   * Poll getStatus until a UAL is available or timeout is reached.
   * Used after WM-only publishes that return 201 without a UAL.
   */
  async waitForUal(
    contextGraphId: string,
    name: string,
    options?: { timeoutMs?: number; intervalMs?: number }
  ): Promise<string | null> {
    const timeoutMs = options?.timeoutMs ?? graphBuilderConfig.ualWaitMs;
    const initialInterval = options?.intervalMs ?? graphBuilderConfig.ualPollIntervalMs;
    const deadline = Date.now() + timeoutMs;
    let interval = Math.max(50, initialInterval);

    while (Date.now() < deadline) {
      const status = await this.getStatus(contextGraphId, name);
      if (status.ual) return status.ual;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(interval, remaining)));
      interval = Math.min(interval * 2, 5000);
    }

    // Final check after last sleep.
    const finalStatus = await this.getStatus(contextGraphId, name);
    return finalStatus.ual ?? null;
  }

  async publish(
    contextGraphId: string,
    name: string,
    quads: DkgQuad[]
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }> {
    const { response, payload } = await this.postJson('/api/knowledge-assets', {
      contextGraphId,
      name,
      quads,
      alsoPublishVm: false,
    });
    return this.parsePublishResult(response, payload);
  }

  async discard(contextGraphId: string, name: string): Promise<void> {
    const encoded = encodeURIComponent(name);
    const { response, payload } = await this.postJson(
      `/api/knowledge-assets/${encoded}/wm/discard`,
      { contextGraphId }
    );
    if (!response.ok && response.status !== 404) {
      throw new Error(
        typeof payload.error === 'string'
          ? payload.error
          : `DKG discard failed: ${response.status}`
      );
    }
  }

  /**
   * Open a writable WM draft, seeding from VM then SWM when the KA already
   * lives in a durable layer (WM drafts are consumed after promotion).
   */
  private async seedWritableDraft(contextGraphId: string, name: string): Promise<void> {
    const encoded = encodeURIComponent(name);
    for (const layer of ['vm', 'swm'] as const) {
      const pull = await this.postJson(`/api/knowledge-assets/${encoded}/wm/pull-from`, {
        contextGraphId,
        layer,
        onConflict: 'replace',
      });
      if (pull.response.ok) return;
      const pullError =
        typeof pull.payload.error === 'string'
          ? pull.payload.error
          : `DKG pull-from failed: ${pull.response.status}`;
      if (
        !/no (swm|vm) quads found|no member entities|wm draft was not modified|not an active working memory draft/i.test(
          pullError
        )
      ) {
        throw new Error(pullError);
      }
    }
  }

  private async writeDraft(
    contextGraphId: string,
    name: string,
    quads: DkgQuad[]
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }> {
    const encoded = encodeURIComponent(name);
    const write = await this.postJson(`/api/knowledge-assets/${encoded}/wm/write`, {
      contextGraphId,
      quads,
    });
    if (!write.response.ok) {
      throw new Error(
        typeof write.payload.error === 'string'
          ? write.payload.error
          : `DKG write failed: ${write.response.status}`
      );
    }

    const finalize = await this.postJson(`/api/knowledge-assets/${encoded}/wm/finalize`, {
      contextGraphId,
    });
    if (!finalize.response.ok) {
      const finalizeError =
        typeof finalize.payload.error === 'string'
          ? finalize.payload.error
          : `DKG finalize failed: ${finalize.response.status}`;
      if (/already finalized with a different merkleroot/i.test(finalizeError)) {
        await this.discard(contextGraphId, name);
        return this.publish(contextGraphId, name, quads);
      }
      throw new Error(finalizeError);
    }

    return {
      ual: this.extractUal(finalize.payload),
      status:
        typeof finalize.payload.status === 'string' ? finalize.payload.status : undefined,
    };
  }

  async update(
    contextGraphId: string,
    name: string,
    quads: DkgQuad[]
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }> {
    await this.seedWritableDraft(contextGraphId, name);
    return this.writeDraft(contextGraphId, name, quads);
  }

  async promoteToVm(
    contextGraphId: string,
    name: string
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }> {
    return withTransientRetry(async () => {
      const encoded = encodeURIComponent(name);
      const share = await this.postJson(`/api/knowledge-assets/${encoded}/swm/share`, {
        contextGraphId,
        entities: 'all',
      });
      if (!share.response.ok) {
        throw new Error(
          typeof share.payload.error === 'string'
            ? share.payload.error
            : `DKG share failed: ${share.response.status}`
        );
      }

      const { response, payload } = await this.postJson(
        `/api/knowledge-assets/${encoded}/vm/publish`,
        { contextGraphId }
      );

      if (!response.ok && isKaIdAlreadyMintedError(payload.error)) {
        return recoverAlreadyMintedUal(this, contextGraphId, name);
      }

      return this.parsePublishResult(response, payload);
    }, name);
  }

  async updateVm(
    contextGraphId: string,
    name: string,
    quads: DkgQuad[]
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }> {
    await this.seedWritableDraft(contextGraphId, name);
    await this.writeDraft(contextGraphId, name, quads);
    return this.promoteToVm(contextGraphId, name);
  }
}

/** Load all rows from a configured table (table-agnostic). */
export async function loadRows(table: string): Promise<Record<string, unknown>[]> {
  const safeTable = assertSafeIdent(table, 'table name');
  const pool = getPool();
  const client = await pool.connect();
  try {
    const { rows } = await client.query<Record<string, unknown>>(`SELECT * FROM ${safeTable}`);
    return rows;
  } finally {
    client.release();
  }
}

/** Publish every row in a table as its own KA via the DKG daemon API. */
export async function publishTable(config: TablePublishConfig): Promise<PublishResult[]> {
  assertSafeIdent(config.table, 'table name');
  assertSafeIdent(config.anchorColumn, 'anchor column');

  const token =
    readDkgAuthToken(resolveAuthTokenPath(graphBuilderConfig.dkgAuthTokenPath)) ?? '';
  if (!token) {
    throw new Error(
      `DKG auth token not found at ${graphBuilderConfig.dkgAuthTokenPath}`
    );
  }

  const rows = await loadRows(config.table);
  const client = new DaemonApiClient(graphBuilderConfig.dkgApiUrl, token);
  const contextGraphId = config.contextGraphId ?? graphBuilderConfig.dkgContextGraphId;
  const namePrefix = config.namePrefix ?? 'ka';
  const snapshotTypes = config.snapshotTypes ?? (
    namePrefix === 'org' || namePrefix === 'lab' || namePrefix === 'ipnft' || namePrefix === 'file'
      ? [namePrefix]
      : (['org', 'lab', 'ipnft'] as Array<'org' | 'lab' | 'ipnft' | 'file'>)
  );
  const graphIndex = await loadGraphKaIndex({
    contextGraphId,
    types: snapshotTypes,
    includeFiles: snapshotTypes.includes('file'),
  });
  const kaType =
    namePrefix === 'org'
      ? 'Organization'
      : namePrefix === 'lab'
        ? 'Lab'
        : namePrefix === 'ipnft'
          ? 'IPNFT'
          : namePrefix === 'file'
            ? 'File'
            : 'Unknown';
  const volatileColumns =
    config.volatileColumns ?? VOLATILE_COLUMNS_BY_KA_TYPE[kaType] ?? DEFAULT_VOLATILE_COLUMNS;
  const results: PublishResult[] = [];

  const platform: PlatformLink | undefined =
    config.platformAnchor && config.platformPredicate
      ? {
          anchor: config.platformAnchor,
          predicate: config.platformPredicate,
          namespace: config.namespace,
        }
      : undefined;

  for (const row of rows) {
    const anchor = String(row[config.anchorColumn] ?? '');
    try {
      const quads = buildRowQuads(
        row,
        config.anchorColumn,
        config.namespace,
        config.predicateBase,
        platform,
        config.links
      );
      if (quads.length === 0) {
        results.push({
          rowId: anchor,
          ual: null,
          action: 'error',
          error: 'No quads produced for row',
        });
        continue;
      }

      const name = `${namePrefix}-${anchor}`;
      const quadsHash = hashQuads(quads, config.predicateBase, volatileColumns);
      const versioned = await syncKaFromSnapshot(
        client,
        contextGraphId,
        name,
        quads,
        quadsHash,
        graphIndex.get(name)
      );

      if (
        config.eventsClient &&
        (versioned.action === 'created' || versioned.action === 'updated')
      ) {
        await recordKaEvent(config.eventsClient, {
          contextGraphId,
          kaName: name,
          action: versioned.action,
          ual: versioned.ual,
          quadsHash,
          status: versioned.status,
        });
      }

      if (versioned.recovered) {
        console.warn(
          `[DKG] KA "${name}" already minted on-chain (KaIdAlreadyMinted); daemon reports ${versioned.status}. Recorded UAL ${versioned.ual} and will skip on future runs.`
        );
      }

      results.push({
        rowId: anchor,
        ual: versioned.ual,
        action: versioned.action,
        error: versioned.error,
      });
    } catch (e) {
      results.push({
        rowId: anchor,
        ual: null,
        action: 'error',
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return results;
}

/** Convenience wrapper: publish the configured orgs table to working memory. */
export async function publishOrgs(options?: {
  contextGraphId?: string;
  eventsClient?: pg.PoolClient;
}): Promise<PublishResult[]> {
  return publishTable({
    table: graphBuilderConfig.orgsTable,
    anchorColumn: graphBuilderConfig.orgsAnchorColumn,
    namespace: graphBuilderConfig.orgsNamespace,
    predicateBase: graphBuilderConfig.orgsPredicateBase,
    contextGraphId: options?.contextGraphId ?? graphBuilderConfig.dkgContextGraphId,
    namePrefix: 'org',
    platformAnchor: graphBuilderConfig.orgsPlatformAnchor,
    platformPredicate: graphBuilderConfig.orgsPlatformPredicate,
    eventsClient: options?.eventsClient,
  });
}

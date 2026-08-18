import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { buildContextGraphSnapshot, type BuildSnapshotInput } from './build-snapshot.js';
import type { ContextGraphSnapshot } from './types.js';
import { graphBuilderConfig } from '../../config.js';

const DEFAULT_HOST = graphBuilderConfig.snapshotApiHost;
const DEFAULT_PORT = graphBuilderConfig.snapshotApiPort;

export interface SnapshotServerConfig {
  host?: string;
  port?: number;
  dkgApiUrl?: string;
  dkgAuthTokenPath?: string;
  defaultContextGraphId?: string;
  defaultAgentAddress?: string;
  ualEnrichConcurrency?: number;
}

function parseQueryParams(url: string | undefined): Record<string, string> {
  if (!url) return {};
  const queryIndex = url.indexOf('?');
  if (queryIndex === -1) return {};
  const params = new URLSearchParams(url.slice(queryIndex + 1));
  const result: Record<string, string> = {};
  for (const [key, value] of params) {
    result[key] = value;
  }
  return result;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function buildConfig(input: SnapshotServerConfig): Parameters<typeof buildContextGraphSnapshot>[1] {
  return {
    dkgApiUrl: input.dkgApiUrl ?? graphBuilderConfig.dkgApiUrl,
    dkgAuthTokenPath: input.dkgAuthTokenPath ?? graphBuilderConfig.dkgAuthTokenPath,
    defaultContextGraphId: input.defaultContextGraphId ?? graphBuilderConfig.dkgContextGraphId,
    defaultAgentAddress: input.defaultAgentAddress ??
      (graphBuilderConfig.snapshotAgentAddress ? graphBuilderConfig.snapshotAgentAddress : undefined),
    ualEnrichConcurrency: input.ualEnrichConcurrency,
  };
}

function snapshotEndpoint(
  config: ReturnType<typeof buildConfig>
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    const params = parseQueryParams(req.url);
    const input: BuildSnapshotInput = {
      contextGraphId: params.contextGraphId,
      view: params.view,
      types: params.types,
      includeUals: params.includeUals,
      includeFiles: params.includeFiles,
      includeTriples: params.includeTriples,
      agentAddress: params.agentAddress,
    };

    try {
      const snapshot = await buildContextGraphSnapshot(input, config);
      sendJson(res, 200, snapshot);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error });
    }
  };
}

function healthEndpoint(_req: IncomingMessage, res: ServerResponse): void {
  sendJson(res, 200, { ok: true });
}

export function startSnapshotServer(config: SnapshotServerConfig = {}): ReturnType<typeof createServer> {
  const host = config.host ?? process.env.SNAPSHOT_API_HOST ?? DEFAULT_HOST;
  const port = config.port ?? (process.env.SNAPSHOT_API_PORT ? Number(process.env.SNAPSHOT_API_PORT) : DEFAULT_PORT);
  const dkgConfig = buildConfig(config);

  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    const path = url.split('?')[0];

    if (req.method === 'GET' && path === '/health') {
      healthEndpoint(req, res);
      return;
    }

    if (req.method === 'GET' && path === '/snapshot') {
      snapshotEndpoint(dkgConfig)(req, res);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  server.listen(port, host, () => {
    console.log(`Graph snapshot API listening on http://${host}:${port}`);
  });

  return server;
}

export { type ContextGraphSnapshot };

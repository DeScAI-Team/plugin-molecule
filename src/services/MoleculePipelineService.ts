/**
 * ElizaOS-compatible Molecule pipeline service.
 *
 * Thin wrapper around the scripts in plugin-molecule/scripts:
 *   1. discover.mjs
 *   2. graph-builder.mjs (WM-only)
 *   3. build-ipnfts-and-labs.mjs (WM-only)
 *   4. add-files.mjs (WM-only)
 *   5. promote-wm-to-vm.mjs (snapshot-based dedup + promotion)
 *
 * Builders write to working memory only; promotion to verifiable memory runs
 * separately via the snapshot-based promoter.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service, logger, type IAgentRuntime } from '@elizaos/core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Ordered pipeline steps. Builders write WM-only; promoter handles VM. */
const PIPELINE_STEPS: ReadonlyArray<{ script: string; args: string[] }> = [
  { script: 'discover.mjs', args: [] },
  { script: 'graph-builder.mjs', args: [] },
  { script: 'build-ipnfts-and-labs.mjs', args: [] },
  { script: 'add-files.mjs', args: [] },
  { script: 'promote-wm-to-vm.mjs', args: [] },
];

function getScriptsDir(): string {
  if (process.env.MOLECULE_SCRIPTS_DIR) {
    return resolve(process.env.MOLECULE_SCRIPTS_DIR);
  }

  try {
    const require = createRequire(import.meta.url);
    const packageJsonPath = require.resolve('@descai/plugin-molecule/package.json');
    const packageScriptsDir = resolve(dirname(packageJsonPath), 'scripts');
    if (existsSync(packageScriptsDir)) {
      return packageScriptsDir;
    }
  } catch {
    // ignore and fall through
  }

  const localFallback = resolve(__dirname, '../../scripts');
  if (existsSync(localFallback)) {
    return localFallback;
  }

  return resolve(process.cwd(), '../plugin-molecule/scripts');
}

function getNodePath(): string {
  return process.env.MOLECULE_NODE_PATH || 'node';
}

export class MoleculePipelineService extends Service {
  static serviceType = 'molecule-pipeline';
  capabilityDescription =
    'Runs the Molecule discovery, graph-builder, labs/IP-NFT, and file pipelines in order, then promotes working-memory KAs to verifiable memory via snapshot-based dedup.';

  private intervalId: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(runtime?: IAgentRuntime) {
    super(runtime);
  }

  static async start(runtime: IAgentRuntime): Promise<MoleculePipelineService> {
    logger.info('Starting Molecule pipeline service');
    const service = new MoleculePipelineService(runtime);
    await service.init();
    return service;
  }

  static async stop(runtime: IAgentRuntime): Promise<void> {
    const service = runtime.getService(
      MoleculePipelineService.serviceType
    ) as MoleculePipelineService | null;
    await service?.stop();
  }

  async stop(): Promise<void> {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private intervalMs(): number {
    const raw =
      this.runtime?.getSetting('MOLECULE_PIPELINE_INTERVAL_MS') ??
      process.env.MOLECULE_PIPELINE_INTERVAL_MS;
    const n =
      typeof raw === 'string'
        ? Number.parseInt(raw, 10)
        : typeof raw === 'number'
          ? raw
          : NaN;
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_INTERVAL_MS;
  }

  private async init(): Promise<void> {
    await this.runtime?.initPromise;
    await this.runPipeline();
    this.intervalId = setInterval(() => {
      void this.runPipeline().catch((e) =>
        logger.error({ error: e }, 'Scheduled Molecule pipeline run failed')
      );
    }, this.intervalMs());
    logger.info({ intervalMs: this.intervalMs() }, 'Molecule pipeline service scheduled');
  }

  /** Run the full pipeline once. Safe to call manually; skips if already running. */
  async runPipeline(): Promise<void> {
    if (this.running) {
      logger.warn('Molecule pipeline already running, skipping');
      return;
    }
    this.running = true;
    const scriptsDir = getScriptsDir();
    try {
      logger.info({ scriptsDir }, 'Molecule pipeline starting');
      for (const step of PIPELINE_STEPS) {
        const scriptPath = resolve(scriptsDir, step.script);
        await this.runScript(scriptPath, step.args);
      }
      logger.info('Molecule pipeline complete');
    } catch (e) {
      logger.error({ error: e }, 'Molecule pipeline failed');
      throw e;
    } finally {
      this.running = false;
    }
  }

  private async runScript(scriptPath: string, args: string[] = []): Promise<void> {
    const nodePath = getNodePath();
    logger.info({ scriptPath, args, nodePath }, 'Spawning pipeline script');
    await new Promise<void>((resolvePromise, reject) => {
      const child = spawn(nodePath, [scriptPath, ...args], {
        cwd: dirname(scriptPath),
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stderr = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        for (const line of text.split('\n')) {
          if (line.trim()) logger.info({ script: scriptPath }, line);
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        stderr += text;
        for (const line of text.split('\n')) {
          if (line.trim()) logger.warn({ script: scriptPath }, line);
        }
      });

      child.on('error', (err) => {
        reject(new Error(`Failed to spawn ${scriptPath}: ${err.message}`));
      });

      child.on('close', (code, signal) => {
        if (code === 0) {
          logger.info({ scriptPath, code }, 'Pipeline script finished');
          resolvePromise();
          return;
        }
        const detail = stderr.trim().slice(-2000);
        reject(
          new Error(
            `Pipeline script failed: ${scriptPath} exited with code=${code ?? 'null'} signal=${signal ?? 'null'}${detail ? `\n${detail}` : ''}`
          )
        );
      });
    });
  }
}

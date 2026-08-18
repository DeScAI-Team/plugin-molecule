import type { Plugin } from '@elizaos/core';
import { z } from 'zod';
import { MoleculePipelineService } from './services/MoleculePipelineService.js';
import { moleculeSchemaExport } from './schema.js';

const configSchema = z.object({
  MOLECULE_API_KEY: z.string().min(1, 'MOLECULE_API_KEY is required'),
  MOLECULE_DATA_DIR: z.string().optional(),
  MOLECULE_PIPELINE_INTERVAL_MS: z.string().optional(),
});

export const moleculePlugin: Plugin = {
  name: 'molecule',
  description: 'Molecule DeSci pipeline for ElizaOS',
  schema: moleculeSchemaExport,
  config: {
    MOLECULE_API_KEY: process.env.MOLECULE_API_KEY,
    MOLECULE_DATA_DIR: process.env.MOLECULE_DATA_DIR,
    MOLECULE_PIPELINE_INTERVAL_MS: process.env.MOLECULE_PIPELINE_INTERVAL_MS,
  },
  async init(config) {
    await configSchema.parseAsync({
      MOLECULE_API_KEY: config.MOLECULE_API_KEY ?? process.env.MOLECULE_API_KEY,
      MOLECULE_DATA_DIR: config.MOLECULE_DATA_DIR ?? process.env.MOLECULE_DATA_DIR,
      MOLECULE_PIPELINE_INTERVAL_MS:
        config.MOLECULE_PIPELINE_INTERVAL_MS ?? process.env.MOLECULE_PIPELINE_INTERVAL_MS,
    });
  },
  services: [MoleculePipelineService as never],
  actions: [],
  providers: [],
};

export { MoleculePipelineService } from './services/MoleculePipelineService.js';
export {
  buildContextGraphSnapshot,
  startSnapshotServer,
  SnapshotDkgClient,
  readDkgAuthToken,
} from './lib/graph-snapshot/index.js';
export type * from './types/molecule.js';
export type * from './lib/graph-snapshot/index.js';

export default moleculePlugin;

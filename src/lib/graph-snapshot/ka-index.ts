import { graphBuilderConfig } from '../../config.js';
import {
  VOLATILE_COLUMNS_BY_KA_TYPE,
  type GraphKaEntry,
} from '../graph-builder/versioning.js';
import {
  allEntities,
  buildContextGraphSnapshot,
  hashEntityTriples,
  type SnapshotConfig,
} from './build-snapshot.js';
import type { SnapshotEntityType } from './types.js';

function snapshotConfig(): SnapshotConfig {
  return {
    dkgApiUrl: graphBuilderConfig.dkgApiUrl,
    dkgAuthTokenPath: graphBuilderConfig.dkgAuthTokenPath,
    defaultContextGraphId: graphBuilderConfig.dkgContextGraphId,
    defaultAgentAddress: graphBuilderConfig.snapshotAgentAddress || undefined,
  };
}

function indexSnapshot(
  snapshot: Awaited<ReturnType<typeof buildContextGraphSnapshot>>,
  layer: GraphKaEntry['layer'],
  index: Map<string, GraphKaEntry>
): void {
  for (const entity of allEntities(snapshot)) {
    if (index.has(entity.kaName)) continue;
    const volatile = VOLATILE_COLUMNS_BY_KA_TYPE[entity.kaType] ?? VOLATILE_COLUMNS_BY_KA_TYPE.Unknown;
    index.set(entity.kaName, {
      hash: hashEntityTriples(entity, snapshot.triples, graphBuilderConfig.orgsPredicateBase, volatile),
      layer,
    });
  }
}

/**
 * Hash index of KAs already on the durable graph.
 * VM wins when a name exists in both layers; SWM covers unfinished promotes.
 */
export async function loadGraphKaIndex(options: {
  contextGraphId: string;
  types: SnapshotEntityType[];
  includeFiles?: boolean;
}): Promise<Map<string, GraphKaEntry>> {
  const config = snapshotConfig();
  const includeFiles = options.includeFiles === true || options.types.includes('file');
  const sharedInput = {
    contextGraphId: options.contextGraphId,
    agentAddress: graphBuilderConfig.snapshotAgentAddress,
    types: options.types,
    includeUals: false,
    includeFiles,
    includeTriples: true,
  };

  const [vmSnapshot, swmSnapshot] = await Promise.all([
    buildContextGraphSnapshot({ ...sharedInput, view: 'verifiable-memory' }, config),
    buildContextGraphSnapshot({ ...sharedInput, view: 'shared-working-memory' }, config),
  ]);

  const index = new Map<string, GraphKaEntry>();
  indexSnapshot(vmSnapshot, 'vm', index);
  indexSnapshot(swmSnapshot, 'swm', index);
  return index;
}

export type { GraphKaEntry };

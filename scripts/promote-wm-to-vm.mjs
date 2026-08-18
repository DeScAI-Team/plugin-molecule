#!/usr/bin/env node
/**
 * Optional leftover sweeper: promote WM drafts that never made it to VM.
 * The main pipeline no longer needs this — builders snapshot the graph and
 * skip/create/update against VM+SWM directly.
 */
import { graphBuilderConfig } from '../dist/config.js';
import {
  getEventsPool,
  closeEventsPool,
  ensureEventsTable,
} from '../dist/lib/discovery/db.js';
import { DaemonApiClient } from '../dist/lib/graph-builder/dkg-publish.js';
import {
  promoteOrDiscard,
  recordKaEvent,
  VOLATILE_COLUMNS_BY_KA_TYPE,
} from '../dist/lib/graph-builder/versioning.js';
import {
  buildContextGraphSnapshot,
  hashEntityTriples,
  entityToQuads,
  allEntities,
  readDkgAuthToken,
} from '../dist/lib/graph-snapshot/index.js';

const PREDICATE_BASE = graphBuilderConfig.orgsPredicateBase;

function resolveAuthTokenPath(path) {
  if (path.startsWith('~/')) return `${process.env.HOME}/${path.slice(2)}`;
  return path;
}

function getVolatileColumns(entity) {
  return VOLATILE_COLUMNS_BY_KA_TYPE[entity.kaType] ?? VOLATILE_COLUMNS_BY_KA_TYPE.Unknown;
}

async function asyncPool(concurrency, items, fn) {
  const results = new Array(items.length);
  const iterator = items.entries();
  const workers = new Array(concurrency).fill(null).map(async () => {
    for (const [index, item] of iterator) {
      results[index] = await fn(item);
    }
  });
  await Promise.all(workers);
  return results;
}

async function main() {
  const contextGraphId = graphBuilderConfig.dkgContextGraphId;
  const token = readDkgAuthToken(resolveAuthTokenPath(graphBuilderConfig.dkgAuthTokenPath));
  if (!token) {
    throw new Error(`DKG auth token not found at ${graphBuilderConfig.dkgAuthTokenPath}`);
  }

  console.log(`DKG API: ${graphBuilderConfig.dkgApiUrl}`);
  console.log(`Context graph: ${contextGraphId}`);
  console.log(`Promotion concurrency: ${graphBuilderConfig.curationPromoteConcurrency}`);

  const apiClient = new DaemonApiClient(graphBuilderConfig.dkgApiUrl, token);
  const eventsPool = getEventsPool();
  const eventsClient = await eventsPool.connect();

  try {
    await ensureEventsTable(eventsClient);

    const [wmSnapshot, vmSnapshot] = await Promise.all([
      buildContextGraphSnapshot(
        {
          contextGraphId,
          view: 'working-memory',
          agentAddress: graphBuilderConfig.snapshotAgentAddress,
          types: ['all'],
          includeUals: true,
          includeFiles: true,
          includeTriples: true,
        },
        graphBuilderConfig
      ),
      buildContextGraphSnapshot(
        {
          contextGraphId,
          view: 'verifiable-memory',
          agentAddress: graphBuilderConfig.snapshotAgentAddress,
          types: ['all'],
          includeUals: true,
          includeFiles: true,
          includeTriples: true,
        },
        graphBuilderConfig
      ),
    ]);

    console.log(
      `WM snapshot: ${wmSnapshot.counts.organizations} orgs, ${wmSnapshot.counts.labs} labs, ${wmSnapshot.counts.ipnfts} ipnfts, ${wmSnapshot.counts.files} files`
    );
    console.log(
      `VM snapshot: ${vmSnapshot.counts.organizations} orgs, ${vmSnapshot.counts.labs} labs, ${vmSnapshot.counts.ipnfts} ipnfts, ${vmSnapshot.counts.files} files`
    );

    const vmHashByName = new Map();
    for (const entity of allEntities(vmSnapshot)) {
      const hash = hashEntityTriples(
        entity,
        vmSnapshot.triples,
        PREDICATE_BASE,
        getVolatileColumns(entity)
      );
      vmHashByName.set(entity.kaName, hash);
    }

    const wmEntities = allEntities(wmSnapshot);
    const summary = {
      promoted: 0,
      updated: 0,
      discarded: 0,
      unchanged: 0,
      errors: 0,
      total: wmEntities.length,
    };

    await asyncPool(
      graphBuilderConfig.curationPromoteConcurrency,
      wmEntities,
      async (entity) => {
        const wmHash = hashEntityTriples(
          entity,
          wmSnapshot.triples,
          PREDICATE_BASE,
          getVolatileColumns(entity)
        );
        const vmHash = vmHashByName.get(entity.kaName) ?? null;
        const quads = entityToQuads(
          entity,
          wmSnapshot.triples,
          PREDICATE_BASE,
          getVolatileColumns(entity)
        );

        const result = await promoteOrDiscard(
          apiClient,
          contextGraphId,
          entity.kaName,
          quads,
          vmHash,
          wmHash
        );

        if (result.action === 'created' || result.action === 'updated' || result.action === 'discarded') {
          await recordKaEvent(eventsClient, {
            contextGraphId,
            kaName: entity.kaName,
            action: result.action,
            ual: result.ual,
            quadsHash: wmHash,
            status: result.status,
          });
        }

        if (result.action === 'created') {
          summary.promoted += 1;
          console.log(`promoted ${entity.kaName}: ${result.ual}`);
        } else if (result.action === 'updated') {
          summary.updated += 1;
          console.log(`updated ${entity.kaName}: ${result.ual}`);
        } else if (result.action === 'discarded') {
          summary.discarded += 1;
          console.log(`discarded ${entity.kaName} (duplicate)`);
        } else if (result.action === 'unchanged') {
          summary.unchanged += 1;
        } else {
          summary.errors += 1;
          console.error(`error ${entity.kaName}: ${result.error}`);
        }
      }
    );

    console.log('\nPromotion summary:');
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.errors ? 1 : 0;
  } finally {
    eventsClient.release();
    await closeEventsPool();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

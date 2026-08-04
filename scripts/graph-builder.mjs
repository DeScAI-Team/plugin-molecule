#!/usr/bin/env node
/**
 * Thin orchestrator: discoveries -> orgs table -> DKG publish (versioned).
 * Assumes discoveries is already populated (run scripts/discover.mjs first).
 */
import { discoveryConfig, graphBuilderConfig } from '../dist/config.js';
import {
  getRowsForGraphBuild,
  getPool as getDiscoveryPool,
  closePool as closeDiscoveryPool,
  getEventsPool,
  closeEventsPool,
  ensureEventsTable,
} from '../dist/lib/discovery/db.js';
import { extractOrgs } from '../dist/lib/process/orgs.js';
import {
  getPool,
  closePool,
  ensureGraphBuilderTable,
  truncateGraphBuilder,
  insertGraphBuilderRows,
  mergeOrgs,
  publishTable,
} from '../dist/lib/graph-builder/index.js';

const alsoPublishVm = process.argv.includes('--publish-vm') ? true
  : process.argv.includes('--wm-only') ? false
  : graphBuilderConfig.publishVm;

async function main() {
  console.log(`Discovery DB: ${discoveryConfig.postgresUrl}`);
  console.log(`Graph-builder DB: ${graphBuilderConfig.postgresUrl}`);
  console.log(`Events DB: ${discoveryConfig.eventsPostgresUrl}`);
  console.log(`DKG API: ${graphBuilderConfig.dkgApiUrl}`);
  console.log(`Context graph: ${graphBuilderConfig.dkgContextGraphId}`);
  console.log(`Publish mode: ${alsoPublishVm ? 'VM+WM' : 'WM-only'}`);

  const discoveryPool = getDiscoveryPool();
  const builderPool = getPool();
  const eventsPool = getEventsPool();
  const discoveryClient = await discoveryPool.connect();
  const builderClient = await builderPool.connect();
  const eventsClient = await eventsPool.connect();

  try {
    const rows = await getRowsForGraphBuild(discoveryClient);
    console.log(`Read ${rows.length} discovery rows`);

    const allOrgs = [];
    for (const row of rows) {
      allOrgs.push(...extractOrgs(row.enriched_metadata));
    }
    const merged = mergeOrgs(allOrgs);
    console.log(`Extracted ${allOrgs.length} org candidates -> ${merged.length} merged orgs`);

    await ensureGraphBuilderTable(builderClient);
    await truncateGraphBuilder(builderClient);
    await insertGraphBuilderRows(
      builderClient,
      merged.map((org) => ({
        orgId: org.id,
        name: org.name,
        type: org.type,
        topics: org.topics,
        chains: org.chains,
        wallets: org.wallets,
        mergedOrgData: {
          id: org.id,
          name: org.name,
          type: org.type,
          topics: org.topics,
          chains: org.chains,
          wallets: org.wallets,
        },
        sourceCount: org.sourceCount,
        jsonld: null,
        timestamp: new Date(),
      }))
    );
    console.log(`Wrote ${merged.length} rows to ${graphBuilderConfig.orgsTable}`);

    await ensureEventsTable(eventsClient);

    const results = await publishTable({
      table: graphBuilderConfig.orgsTable,
      anchorColumn: graphBuilderConfig.orgsAnchorColumn,
      namespace: graphBuilderConfig.orgsNamespace,
      predicateBase: graphBuilderConfig.orgsPredicateBase,
      contextGraphId: graphBuilderConfig.dkgContextGraphId,
      namePrefix: 'org',
      platformAnchor: graphBuilderConfig.orgsPlatformAnchor,
      platformPredicate: graphBuilderConfig.orgsPlatformPredicate,
      eventsClient,
      alsoPublishVm,
    });

    const created = results.filter((r) => r.action === 'created');
    const updated = results.filter((r) => r.action === 'updated');
    const unchanged = results.filter((r) => r.action === 'unchanged');
    const failed = results.filter((r) => r.action === 'error' || (!r.ual && r.action !== 'unchanged'));

    console.log(
      `Versioning summary: created=${created.length} updated=${updated.length} unchanged=${unchanged.length} failed=${failed.length} total=${results.length}`
    );
    for (const r of created) console.log(`  created ${r.rowId}: ${r.ual}`);
    for (const r of updated) console.log(`  updated ${r.rowId}: ${r.ual}`);
    if (unchanged.length) {
      console.log(`  skipped (up to date): ${unchanged.length}`);
    }
    if (failed.length) {
      console.log(`Failed: ${failed.length}`);
      for (const r of failed) console.log(`  ${r.rowId}: ${r.error}`);
    }

    process.exitCode = failed.length ? 1 : 0;
  } finally {
    discoveryClient.release();
    builderClient.release();
    eventsClient.release();
    await closePool();
    await closeDiscoveryPool();
    await closeEventsPool();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

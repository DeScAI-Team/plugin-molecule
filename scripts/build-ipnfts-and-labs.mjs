#!/usr/bin/env node
/**
 * Orchestrator: discoveries + Labs API -> ipnfts + labs tables -> DKG publish.
 *
 * Phase order (avoids chicken-and-egg between labs and ipnfts):
 *   1. Bootstrap ipnfts from discoveries (org_id set, lab_id null)
 *   2. Discover/process labs, resolve ipnft_name from ipnfts, write labs
 *   3. Re-link ipnfts (lab_id set + org_id cleared when a lab exists)
 *   4. Publish lab KAs, then IP-NFT KAs
 *
 * Prefer running graph-builder.mjs first so org KAs exist for URI edges.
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
  insertEvent,
} from '../dist/lib/discovery/db.js';
import { MoleculeAPIClient } from '../dist/lib/discovery/api.js';
import { hashObject } from '../dist/lib/discovery/crypto.js';
import {
  LABS_TABLE,
  LABS_NAMESPACE,
  LABS_PREDICATE,
  IGNORED_LAB_SHORTNAMES,
  discoverLabs,
  processLabs,
  resolveIpnftAnchors,
  ensureLabsTable,
  truncateLabsTable,
  insertLabs,
  publishLabs,
} from '../dist/lib/discovery/labs.js';
import { extractGraphBuilderIpnftData } from '../dist/lib/process/ipnfts.js';
import {
  getPool,
  closePool,
  ensureIpnftBuilderTestTable,
  truncateIpnftBuilderTestTable,
  insertIpnftBuilderTestRows,
  publishTable,
} from '../dist/lib/graph-builder/index.js';

const alsoPublishVm = process.argv.includes('--publish-vm') ? true
  : process.argv.includes('--wm-only') ? false
  : graphBuilderConfig.publishVm;

function slugifyAnchor(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 80);
}

function summarizePublish(label, results) {
  const created = results.filter((r) => r.action === 'created');
  const updated = results.filter((r) => r.action === 'updated');
  const unchanged = results.filter((r) => r.action === 'unchanged');
  const failed = results.filter(
    (r) => r.action === 'error' || (!r.ual && r.action !== 'unchanged')
  );

  console.log(
    `${label} versioning: created=${created.length} updated=${updated.length} unchanged=${unchanged.length} failed=${failed.length} total=${results.length}`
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

  return failed.length;
}

function extractIpnftRows(discoveryRows) {
  const extracted = [];
  let skippedNull = 0;

  for (const row of discoveryRows) {
    const data = extractGraphBuilderIpnftData(
      row.enriched_metadata,
      row.rpc_data,
      row.token_id,
      row.content_hash
    );
    if (!data) {
      skippedNull += 1;
      continue;
    }

    const anchorRaw =
      data.displayName ?? data.ipnftName ?? data.symbol ?? row.token_id;
    const ipnftName = slugifyAnchor(String(anchorRaw)) || row.token_id;

    extracted.push({
      ipnftId: row.token_id,
      type: 'ipnft',
      ipnftName,
      symbol: data.symbol,
      description: data.description,
      topic: data.topic,
      organization: data.organization,
      orgId: data.orgId,
      labId: null,
      chainName: data.chainName,
      tokenUri: data.tokenUri,
      externalUrl: data.externalUrl,
      image: data.image,
      trlValue: data.trlValue,
      trlRationale: data.trlRationale,
      fundingAmount: data.fundingAmount,
      fundingCurrency: data.fundingCurrency,
      owner: data.owner,
      researchLeadName: data.researchLeadName,
      researchLeadEmail: data.researchLeadEmail,
      createdAt: data.createdAt,
      mintedAt: data.mintedAt,
      agreements: data.agreements,
      labsSearchPrompt: data.labsSearchPrompt,
      isPoi: data.rpcIsPoi,
      rpcOwner: data.rpcOwner,
      rpcSymbol: data.rpcSymbol,
      rpcTokenUri: data.rpcTokenUri,
      enrichedDataHash: data.enrichedDataHash,
      timestamp: new Date(),
    });
  }

  const seenAnchors = new Set();
  const deduped = [];
  let skippedCollision = 0;
  for (const row of extracted) {
    const anchor = row.ipnftName ?? '';
    if (!anchor) {
      skippedCollision += 1;
      console.warn(`Skipping token ${row.ipnftId}: empty ipnft_name`);
      continue;
    }
    if (seenAnchors.has(anchor)) {
      skippedCollision += 1;
      console.warn(
        `Skipping token ${row.ipnftId}: duplicate ipnft_name "${anchor}"`
      );
      continue;
    }
    seenAnchors.add(anchor);
    deduped.push(row);
  }

  return { extracted, deduped, skippedNull, skippedCollision };
}

function applyLabLinks(ipnftRows, ipnftIdToLab) {
  let labLinked = 0;
  let orgLinked = 0;

  const relinked = ipnftRows.map((row) => {
    const labId = ipnftIdToLab.get(row.ipnftId) ?? null;
    const orgId = labId ? null : row.orgId;
    if (labId) labLinked += 1;
    else if (orgId) orgLinked += 1;
    return { ...row, labId, orgId, timestamp: new Date() };
  });

  return { relinked, labLinked, orgLinked };
}

async function loadIpnftIdToLabId(client) {
  const { rows } = await client.query(
    `SELECT ipnft_id, shortname
     FROM ${LABS_TABLE}
     WHERE ipnft_id IS NOT NULL AND shortname IS NOT NULL`
  );

  const map = new Map();
  for (const row of rows) {
    map.set(String(row.ipnft_id), String(row.shortname));
  }
  return map;
}

async function main() {
  console.log(`Discovery DB: ${discoveryConfig.postgresUrl}`);
  console.log(`Graph-builder DB: ${graphBuilderConfig.postgresUrl}`);
  console.log(`Events DB: ${discoveryConfig.eventsPostgresUrl}`);
  console.log(`DKG API: ${graphBuilderConfig.dkgApiUrl}`);
  console.log(`Context graph: ${graphBuilderConfig.dkgContextGraphId}`);
  console.log(`Publish mode: ${alsoPublishVm ? 'VM+WM' : 'WM-only'}`);
  console.log(`IP-NFTs table: ${graphBuilderConfig.ipnftsTable}`);
  console.log(`Labs table: ${LABS_TABLE}`);

  const discoveryPool = getDiscoveryPool();
  const builderPool = getPool();
  const eventsPool = getEventsPool();
  const discoveryClient = await discoveryPool.connect();
  const builderClient = await builderPool.connect();
  const eventsClient = await eventsPool.connect();

  try {
    await ensureEventsTable(eventsClient);

    // ── Phase 1: bootstrap ipnfts (org links, no labs yet) ──────────────
    console.log('\n=== Phase 1: Bootstrap IP-NFTs ===');
    const discoveryRows = await getRowsForGraphBuild(discoveryClient);
    console.log(`Read ${discoveryRows.length} discovery rows`);

    const { extracted, deduped, skippedNull, skippedCollision } =
      extractIpnftRows(discoveryRows);
    console.log(
      `Extracted ${extracted.length} IP-NFTs` +
        (skippedNull ? ` (skipped null=${skippedNull})` : '') +
        (skippedCollision ? ` (skipped collisions=${skippedCollision})` : '') +
        ` -> ${deduped.length} unique by ${graphBuilderConfig.ipnftsAnchorColumn}`
    );

    await ensureIpnftBuilderTestTable(builderClient);
    await truncateIpnftBuilderTestTable(builderClient);
    await insertIpnftBuilderTestRows(builderClient, deduped);
    console.log(
      `Wrote ${deduped.length} rows to ${graphBuilderConfig.ipnftsTable} (org-linked bootstrap)`
    );

    // ── Phase 2: labs (needs ipnfts for resolveIpnftAnchors) ─────────────
    console.log('\n=== Phase 2: Labs ===');
    const client = MoleculeAPIClient.fromConfig();
    const rawLabs = await discoverLabs(client);
    console.log(`Fetched ${rawLabs.length} labs from Labs API`);

    const ignoredCount = rawLabs.filter((lab) => {
      const shortname = lab.shortname?.trim() ?? '';
      return shortname && IGNORED_LAB_SHORTNAMES.has(shortname);
    }).length;

    let labRows = processLabs(rawLabs);
    console.log(
      `Processed ${labRows.length} labs` +
        (ignoredCount ? ` (ignored ${ignoredCount} test/orphan shortnames)` : '') +
        ` (dropped ${rawLabs.length - ignoredCount - labRows.length} without org)`
    );

    labRows = await resolveIpnftAnchors(builderClient, labRows);
    const withIpnftName = labRows.filter((r) => r.ipnftName).length;
    console.log(
      `Resolved ipnft_name for ${withIpnftName}/${labRows.length} labs` +
        (labRows.length - withIpnftName
          ? ` (${labRows.length - withIpnftName} missing from ipnfts table)`
          : '')
    );

    await ensureLabsTable(builderClient);
    await truncateLabsTable(builderClient);
    const labsWritten = await insertLabs(builderClient, labRows);
    console.log(`Wrote ${labsWritten} rows to ${LABS_TABLE}`);

    const root = hashObject(
      labRows.map((row) => ({
        lab_id: row.labId,
        ocl_id: row.oclId,
        org_id: row.orgId,
        ipnft_id: row.ipnftId,
        ipnft_name: row.ipnftName,
        shortname: row.shortname,
        name: row.name,
      }))
    );

    const eventId = await insertEvent(eventsClient, {
      type: 'labs-discovery',
      subject: LABS_TABLE,
      root,
      metadata: {
        count: labRows.length,
        ignoredCount,
        fetched: rawLabs.length,
        withIpnftName,
        tableName: LABS_TABLE,
      },
    });

    console.log(
      JSON.stringify(
        {
          eventId,
          root,
          count: labRows.length,
          ignoredCount,
          fetched: rawLabs.length,
          withIpnftName,
          table: LABS_TABLE,
        },
        null,
        2
      )
    );

    // ── Phase 3: re-link ipnfts + publish both ───────────────────────────
    console.log('\n=== Phase 3: Re-link IP-NFTs & Publish ===');
    const ipnftIdToLab = await loadIpnftIdToLabId(builderClient);
    console.log(`Resolved ${ipnftIdToLab.size} IP-NFT → lab links from ${LABS_TABLE}`);

    const { relinked, labLinked, orgLinked } = applyLabLinks(deduped, ipnftIdToLab);
    console.log(
      `Linking: lab-linked=${labLinked} org-linked=${orgLinked} (lab supersedes org when present)`
    );

    await truncateIpnftBuilderTestTable(builderClient);
    await insertIpnftBuilderTestRows(builderClient, relinked);
    console.log(
      `Rewrote ${relinked.length} rows to ${graphBuilderConfig.ipnftsTable} (lab-linked where applicable)`
    );

    console.log('\nPublishing labs...');
    const labResults = await publishLabs({
      contextGraphId: graphBuilderConfig.dkgContextGraphId,
      eventsClient,
      alsoPublishVm,
    });
    const labFailed = summarizePublish('Labs', labResults);

    console.log('\nPublishing IP-NFTs...');
    const ipnftResults = await publishTable({
      table: graphBuilderConfig.ipnftsTable,
      anchorColumn: graphBuilderConfig.ipnftsAnchorColumn,
      namespace: graphBuilderConfig.ipnftsNamespace,
      predicateBase: graphBuilderConfig.ipnftsPredicateBase,
      contextGraphId: graphBuilderConfig.dkgContextGraphId,
      namePrefix: 'ipnft',
      links: [
        {
          column: graphBuilderConfig.ipnftsOrgLinkColumn,
          predicate: graphBuilderConfig.ipnftsOrgLinkPredicate,
          targetNamespace: graphBuilderConfig.ipnftsOrgLinkNamespace,
        },
        {
          column: 'lab_id',
          predicate: LABS_PREDICATE,
          targetNamespace: LABS_NAMESPACE,
        },
      ],
      volatileColumns: ['timestamp', 'enriched_data_hash'],
      eventsClient,
      alsoPublishVm,
    });
    const ipnftFailed = summarizePublish('IP-NFTs', ipnftResults);

    process.exitCode = labFailed || ipnftFailed ? 1 : 0;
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

#!/usr/bin/env node
/**
 * Orchestrator: labs (+ ipnft anchors) -> dataroom files -> files table -> DKG publish.
 *
 * Assumes build-ipnfts-and-labs.mjs has already populated the labs (and ipnfts) tables.
 * Fetches via Molecule labWithDataRoomAndFiles(shortname).
 * Downloads file bytes under plugin-molecule/files/ (local cache only).
 * Temporary download URLs are never written to the files table or KAs.
 */
import { discoveryConfig, graphBuilderConfig } from '../dist/config.js';
import {
  getEventsPool,
  closeEventsPool,
  ensureEventsTable,
  insertEvent,
} from '../dist/lib/discovery/db.js';
import { MoleculeAPIClient } from '../dist/lib/discovery/api.js';
import { hashObject } from '../dist/lib/discovery/crypto.js';
import {
  getPool,
  closePool,
} from '../dist/lib/graph-builder/index.js';
import {
  FILES_TABLE,
  FILES_DIR,
  loadFileSources,
  processFiles,
  ensureFilesTable,
  truncateFilesTable,
  insertFiles,
  publishFiles,
} from '../dist/lib/graph-builder/files.js';

const alsoPublishVm = process.argv.includes('--publish-vm') ? true
  : process.argv.includes('--wm-only') ? false
  : graphBuilderConfig.publishVm;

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
    for (const r of failed.slice(0, 25)) console.log(`  ${r.rowId}: ${r.error}`);
    if (failed.length > 25) {
      console.log(`  ... and ${failed.length - 25} more`);
    }
  }

  return failed.length;
}

async function main() {
  console.log(`Graph-builder DB: ${graphBuilderConfig.postgresUrl}`);
  console.log(`Events DB: ${discoveryConfig.eventsPostgresUrl}`);
  console.log(`DKG API: ${graphBuilderConfig.dkgApiUrl}`);
  console.log(`Context graph: ${graphBuilderConfig.dkgContextGraphId}`);
  console.log(`Publish mode: ${alsoPublishVm ? 'VM+WM' : 'WM-only'}`);
  console.log(`Files table: ${FILES_TABLE}`);
  console.log(`Local files dir: ${FILES_DIR}`);

  const builderPool = getPool();
  const eventsPool = getEventsPool();
  const builderClient = await builderPool.connect();
  const eventsClient = await eventsPool.connect();

  try {
    await ensureEventsTable(eventsClient);

    const sources = await loadFileSources(builderClient);
    console.log(`Loaded ${sources.length} lab sources (with optional IP-NFT links)`);
    if (sources.length === 0) {
      throw new Error(
        'No lab rows found. Run scripts/build-ipnfts-and-labs.mjs first.'
      );
    }

    const client = MoleculeAPIClient.fromConfig();
    const { rows, fetchedRooms, downloaded, failed } = await processFiles(
      client,
      sources,
      {
        concurrency: 3,
        onProgress: (msg) => console.log(`  ${msg}`),
      }
    );

    const publicCount = rows.filter((r) => r.isPublic).length;
    console.log(
      `Processed files: unique=${rows.length} public=${publicCount} rooms=${fetchedRooms} downloaded=${downloaded} failed=${failed}`
    );

    await ensureFilesTable(builderClient);
    await truncateFilesTable(builderClient);
    const written = await insertFiles(builderClient, rows);
    console.log(`Wrote ${written} rows to ${FILES_TABLE}`);

    const root = hashObject(
      rows.map((row) => ({
        file_path: row.filePath,
        file_hash: row.fileHash,
        path: row.path,
        access_level: row.accessLevel,
        is_public: row.isPublic,
        source_ipnft_names: row.sourceIpnftNames,
        source_lab_ids: row.sourceLabIds,
        source_lab_ipnft_pairs: row.sourceLabIpnftPairs,
      }))
    );

    const eventId = await insertEvent(eventsClient, {
      type: 'files-discovery',
      subject: FILES_TABLE,
      root,
      metadata: {
        count: rows.length,
        publicCount,
        fetchedRooms,
        downloaded,
        failed,
        tableName: FILES_TABLE,
      },
    });

    console.log(
      JSON.stringify(
        {
          eventId,
          root,
          count: rows.length,
          publicCount,
          fetchedRooms,
          downloaded,
          failed,
          table: FILES_TABLE,
        },
        null,
        2
      )
    );

    console.log('\nPublishing files...');
    const results = await publishFiles({
      contextGraphId: graphBuilderConfig.dkgContextGraphId,
      eventsClient,
      alsoPublishVm,
    });
    const failCount = summarizePublish('Files', results);
    process.exitCode = failCount ? 1 : 0;
  } finally {
    builderClient.release();
    eventsClient.release();
    await closePool();
    await closeEventsPool();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

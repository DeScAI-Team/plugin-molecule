import { discoveryConfig } from '../dist/config.js';
import {
  sync,
  getPool,
  getAllRows,
  compositeHash,
  buildMerkleTree,
  uploadDiscoveriesToD1,
  recordDiscoveryEvent,
} from '../dist/lib/discovery/index.js';

async function main() {
  console.log(`Discovery DB: ${discoveryConfig.postgresUrl}`);

  const syncResult = await sync();

  const pool = getPool();
  const client = await pool.connect();
  let root;
  let d1Result;
  try {
    const rows = await getAllRows(client);
    const leaves = rows.map((row) =>
      compositeHash(row.token_id, row.on_chain_hash, row.content_hash)
    );
    root = buildMerkleTree(leaves);
    d1Result = await uploadDiscoveriesToD1(rows, root);
  } finally {
    client.release();
  }

  const eventId = await recordDiscoveryEvent(root, d1Result, syncResult);
  console.log(JSON.stringify({ root, eventId, d1Result, syncResult }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

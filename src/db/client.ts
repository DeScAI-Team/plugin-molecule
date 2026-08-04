import type { IAgentRuntime } from '@elizaos/core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgliteDatabase } from 'drizzle-orm/pglite';

export type MoleculeDb = NodePgDatabase | PgliteDatabase;

export function getDb(runtime: IAgentRuntime): MoleculeDb | null {
  if (!runtime.db) return null;
  return runtime.db as MoleculeDb;
}

// Compile-time DB adapter. Uses the local SQLite driver and existing schema;
// does not run web startup migrations, auth initialization or classifications.
import { drizzle } from 'drizzle-orm/libsql'
import type { Client } from '@libsql/client'
import * as schema from './schema'
import shim from './shim-node.js'
import { ensurePrecomputeSchema } from './precompute-store.mjs'
const url = process.env.PRECOMPUTE_DB_URL ?? process.env.DATABASE_URL ?? 'file:./crypto-tax.db'
if (!url.startsWith('file:')) throw new Error('Precompute worker requires native local SQLite')
export const client = shim({ url }) as unknown as Client
// Cap native SQLite cache separately from the V8 heap. Temp financial tables
// may spill to disk to keep process memory bounded.
void client.executeMultiple('PRAGMA cache_size=-4096; PRAGMA temp_store=FILE; PRAGMA mmap_size=0;')
export const db = drizzle(client as never, { schema })
export async function initDb() { await ensurePrecomputeSchema(client) }

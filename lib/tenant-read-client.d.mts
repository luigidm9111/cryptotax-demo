import type { Client } from '@libsql/client'
export function tenantReadClient(base: Pick<Client, 'execute'>, userId: number): Pick<Client, 'execute'>

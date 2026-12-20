import { NextRequest, NextResponse } from 'next/server'
import { initDb, client } from '@/lib/db'
import type { InValue } from '@libsql/client'
import { findTransferMatches, autoApplyMatches } from '@/lib/transfer-matcher'
import { applyRulesToIds, parseRule, isRuleActive } from '@/lib/rules-engine'
import { getSyncActor } from '@/lib/sync-auth'
import { acquireSyncBarrier, renewSyncBarrier, releaseSyncBarrier, SYNC_BARRIER_LEASE_SECONDS } from '@/lib/precompute-store.mjs'
import { recordSyncEvent, sanitizeSyncError } from '@/lib/sync-events.mjs'
import { randomUUID } from 'node:crypto'
import type { Rule, Transaction } from '@/lib/schema'
import {
  blockscoutHostForChain,
  blockscoutTransferIdentity,
  legacyBlockscoutHashIdentity,
  shouldRunBlockscoutFallback,
} from '@/lib/blockscout-sync-policy.mjs'
import { applyKoinlyAuthoritativeLabels } from '@/lib/koinly-authoritative-labels.mjs'
import { safeEvmCursor } from '@/lib/evm-sync-cursor.mjs'

initDb()

const ETHERSCAN_V2_URL = 'https://api.etherscan.io/v2/api'

const CHAIN_APIS: Record<string, { chainId: number; label: string; nativeCurrency: string; apiType: 'etherscan' | 'vechain' }> = {
  eth:         { chainId: 1,     label: 'Etherscan',  nativeCurrency: 'ETH',  apiType: 'etherscan' },
  ethereum:    { chainId: 1,     label: 'Etherscan',  nativeCurrency: 'ETH',  apiType: 'etherscan' },
  base:        { chainId: 8453,  label: 'Base',       nativeCurrency: 'ETH',  apiType: 'etherscan' },
  scroll:      { chainId: 534352,label: 'Scroll',     nativeCurrency: 'ETH',  apiType: 'etherscan' },
  arbitrum:    { chainId: 42161, label: 'Arbitrum',   nativeCurrency: 'ETH',  apiType: 'etherscan' },
  xdai:        { chainId: 100,   label: 'Gnosis',     nativeCurrency: 'XDAI', apiType: 'etherscan' },
  gnosis:      { chainId: 100,   label: 'Gnosis',     nativeCurrency: 'XDAI', apiType: 'etherscan' },
  cronos:      { chainId: 25,    label: 'Cronos',     nativeCurrency: 'CRO',  apiType: 'etherscan' },
  optimism:    { chainId: 10,    label: 'Optimism',   nativeCurrency: 'ETH',  apiType: 'etherscan' },
  polygon:     { chainId: 137,   label: 'Polygon',    nativeCurrency: 'MATIC',apiType: 'etherscan' },
  matic:       { chainId: 137,   label: 'Polygon',    nativeCurrency: 'MATIC',apiType: 'etherscan' },
  bsc:         { chainId: 56,    label: 'BscScan',    nativeCurrency: 'BNB',  apiType: 'etherscan' },
  avalanche:   { chainId: 43114, label: 'SnowScan',   nativeCurrency: 'AVAX', apiType: 'etherscan' },
  celo:        { chainId: 42220, label: 'Celoscan',   nativeCurrency: 'CELO', apiType: 'etherscan' },
  plasma:      { chainId: 9745,  label: 'Plasmascan', nativeCurrency: 'XPL',  apiType: 'etherscan' },
  linea:       { chainId: 59144, label: 'Lineascan',  nativeCurrency: 'ETH',  apiType: 'etherscan' },
  vechain:     { chainId: 0,     label: 'VeChain Stats', nativeCurrency: 'VET', apiType: 'vechain' },
}

const NON_SYNCABLE = new Set(['nexo', 'nexo_pro', 'crypto_com', 'crypto_wallet', 'manual', 'starknet'])
const SOLANA_RPC_URL = 'https://api.mainnet-beta.solana.com'

const SPL_MINT_SYMBOLS: Record<string, string> = {
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': 'USDC',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': 'USDT',
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN': 'JUP',
  'So11111111111111111111111111111111111111112': 'SOL',
}
function splSymbol(mint: string): string {
  return SPL_MINT_SYMBOLS[mint] ?? `${mint.slice(0, 4)}..${mint.slice(-4)}`
}
function weiToEth(wei: string): number {
  if (!wei || wei === '0x') return 0
  return Number(BigInt(wei)) / 1e18
}
function tokenToDecimal(value: string, decimals: string): number {
  if (!value || value === '0x') return 0
  // '0' decimali e valido (prima diventava 18 e l'importo spariva); solo un valore mancante/non numerico vale 18.
  const parsed = parseInt(decimals, 10)
  const dec = Number.isInteger(parsed) && parsed >= 0 ? parsed : 18
  return Number(BigInt(value)) / Math.pow(10, dec)
}

async function fetchExplorer(chainId: number, apiKey: string, params: Record<string, string>): Promise<{ status: string; result: unknown }> {
  const qs = new URLSearchParams({ chainid: String(chainId), ...params, apikey: apiKey || 'YourApiKeyToken' })
  const res = await fetch(`${ETHERSCAN_V2_URL}?${qs}`, { next: { revalidate: 0 } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

async function solanaRpc(method: string, rpcParams: unknown[]): Promise<unknown> {
  const res = await fetch(SOLANA_RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: rpcParams }),
    next: { revalidate: 0 },
  })
  if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`)
  const data = await res.json()
  if (data.error) throw new Error(`Solana RPC: ${data.error.message}`)
  return data.result
}

interface SolTokenBalance {
  accountIndex: number; mint: string; owner: string; uiTokenAmount: { amount: string; decimals: number }
}
interface SolParsedTx {
  blockTime: number | null
  meta: { err: unknown; fee: number; preBalances: number[]; postBalances: number[]; preTokenBalances?: SolTokenBalance[]; postTokenBalances?: SolTokenBalance[] } | null
  transaction: { message: { accountKeys: { pubkey: string }[] } }
}

async function syncSolanaWallet(
  wallet: { id: number; name: string; address: string },
  walletByAddr: Map<string, string>,
  syncFromDate: string | null,
  lastSignature: string | null,
): Promise<{ inserted: number; skipped: number; transfersLinked: number; newestSignature: string | null; failedDetails: number; complete: boolean }> {
  const address = wallet.address
  const cutoffTs = syncFromDate ? Math.floor(new Date(syncFromDate).getTime() / 1000) : null
  const signatures: { signature: string; blockTime: number | null }[] = []
  let before: string | undefined
  let newestSignature: string | null = null
  let reachedCutoff = false
  let exhausted = false
  for (let page = 0; page < 5 && !reachedCutoff; page++) {
    const batch = await solanaRpc('getSignaturesForAddress', [address, { limit: 1000, before, until: lastSignature ?? undefined }]) as { signature: string; blockTime: number | null }[]
    if (!batch.length) break
    if (page === 0) newestSignature = batch[0].signature
    for (const s of batch) {
      if (cutoffTs !== null && s.blockTime !== null && s.blockTime < cutoffTs) { reachedCutoff = true; break }
      signatures.push(s)
    }
    if (batch.length < 1000) { exhausted = true; break }
    before = batch[batch.length - 1].signature
  }
  if (!signatures.length && !reachedCutoff) exhausted = true
  let failedDetails = 0
  let inserted = 0, skipped = 0, transfersLinked = 0
  for (let i = 0; i < signatures.length; i += 8) {
    const slice = signatures.slice(i, i + 8)
    const getTx = (sig: string) => solanaRpc('getTransaction', [sig, { maxSupportedTransactionVersion: 0, encoding: 'jsonParsed' }])
    const details = await Promise.all(slice.map(s => getTx(s.signature).catch(async () => {
      // Un secondo tentativo; se fallisce ancora la firma resta da rileggere (il cursore non avanza).
      await new Promise(r => setTimeout(r, 750))
      return getTx(s.signature).catch(() => { failedDetails++; return null })
    })))
    const stmts: { sql: string; args: InValue[]; isInterWallet: boolean }[] = []
    for (let j = 0; j < details.length; j++) {
      const tx = details[j] as SolParsedTx | null
      const sig = slice[j].signature
      if (!tx || !tx.meta || tx.meta.err) continue
      const blockTime = tx.blockTime ?? slice[j].blockTime
      if (blockTime === null) continue
      const date = new Date(blockTime * 1000).toISOString()
      const accountKeys = tx.transaction.message.accountKeys.map(k => k.pubkey)
      const ourIdx = accountKeys.indexOf(address)
      if (ourIdx === -1) continue
      const pre = tx.meta.preBalances, post = tx.meta.postBalances
      let solDelta = post[ourIdx] - pre[ourIdx]
      if (ourIdx === 0) solDelta += tx.meta.fee
      if (solDelta !== 0) {
        const solAmount = Math.abs(solDelta) / 1e9; const isReceive = solDelta > 0
        let counterAddr = '', bestAbs = 0
        for (let k = 0; k < accountKeys.length; k++) { if (k === ourIdx) continue; const d = post[k] - pre[k]; if ((isReceive && d < 0) || (!isReceive && d > 0)) { if (Math.abs(d) > bestAbs) { bestAbs = Math.abs(d); counterAddr = accountKeys[k] } } }
        const counterName = walletByAddr.get(counterAddr) ?? null; const isInterWallet = counterName !== null
        stmts.push({ sql: `INSERT OR IGNORE INTO transactions (external_id, date, type, label, description, sent_amount, sent_currency, received_amount, received_currency, pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name, wallet_id, source) VALUES (?,?,?,?,?,?,?,?,?,0,null,?,?,?,?,?)`, args: [sig, date, isInterWallet ? 'transfer' : (isReceive ? 'crypto_deposit' : 'crypto_withdrawal'), isInterWallet ? 'transfer' : null, `${isReceive ? 'From' : 'To'} ${counterAddr || '?'}`, isReceive ? null : solAmount, isReceive ? null : 'SOL', isReceive ? solAmount : null, isReceive ? 'SOL' : null, sig, isReceive ? (counterName ?? null) : wallet.name, isReceive ? wallet.name : (counterName ?? null), wallet.id, 'solana_sync'], isInterWallet })
      }
      const preTok = tx.meta.preTokenBalances ?? [], postTok = tx.meta.postTokenBalances ?? []
      const mints = new Set([...preTok.map(t => t.mint), ...postTok.map(t => t.mint)])
      for (const mint of mints) {
        const ourPre = preTok.find(t => t.owner === address && t.mint === mint); const ourPost = postTok.find(t => t.owner === address && t.mint === mint)
        const preAmt = ourPre ? Number(ourPre.uiTokenAmount.amount) / 10 ** ourPre.uiTokenAmount.decimals : 0; const postAmt = ourPost ? Number(ourPost.uiTokenAmount.amount) / 10 ** ourPost.uiTokenAmount.decimals : 0; const delta = postAmt - preAmt
        if (delta === 0) continue; const symbol = splSymbol(mint); const isReceive = delta > 0; const amount = Math.abs(delta)
        let counterAddr = '', bestAbs = 0; const owners = new Set([...preTok.filter(t => t.mint === mint).map(t => t.owner), ...postTok.filter(t => t.mint === mint).map(t => t.owner)])
        for (const owner of owners) { if (owner === address) continue; const oPre = preTok.find(t => t.owner === owner && t.mint === mint); const oPost = postTok.find(t => t.owner === owner && t.mint === mint); const oDelta = (oPost ? Number(oPost.uiTokenAmount.amount) / 10 ** oPost.uiTokenAmount.decimals : 0) - (oPre ? Number(oPre.uiTokenAmount.amount) / 10 ** oPre.uiTokenAmount.decimals : 0); if ((isReceive && oDelta < 0) || (!isReceive && oDelta > 0)) { if (Math.abs(oDelta) > bestAbs) { bestAbs = Math.abs(oDelta); counterAddr = owner } } }
        const counterName = walletByAddr.get(counterAddr) ?? null; const isInterWallet = counterName !== null
        stmts.push({ sql: `INSERT OR IGNORE INTO transactions (external_id, date, type, label, description, sent_amount, sent_currency, received_amount, received_currency, pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name, wallet_id, source) VALUES (?,?,?,?,?,?,?,?,?,0,null,?,?,?,?,?)`, args: [`${sig}_${symbol}_${mint.slice(0, 8)}`, date, isInterWallet ? 'transfer' : (isReceive ? 'crypto_deposit' : 'crypto_withdrawal'), isInterWallet ? 'transfer' : null, `${symbol} ${isReceive ? 'from' : 'to'} ${counterAddr || '?'}`, isReceive ? null : amount, isReceive ? null : symbol, isReceive ? amount : null, isReceive ? symbol : null, sig, isReceive ? (counterName ?? null) : wallet.name, isReceive ? wallet.name : (counterName ?? null), wallet.id, 'solana_sync'], isInterWallet })
      }
    }
    if (stmts.length) {
      const results = await client.batch(stmts.map(s => ({ sql: s.sql, args: s.args })), 'write')
      results.forEach((r, idx) => { if (r.rowsAffected > 0) { inserted++; if (stmts[idx].isInterWallet) transfersLinked++ } else skipped++ })
    }
  }
  // Cursore: avanza solo se la lista firme e stata letta tutta (o fino a sync_from_date) e nessun dettaglio e fallito.
  const complete = (exhausted || reachedCutoff) && failedDetails === 0
  return { inserted, skipped, transfersLinked, newestSignature: complete ? newestSignature : null, failedDetails, complete }
}

// ── Stellar (Horizon public API) ──────────────────────────────────────────
// Stellar non è EVM: indirizzi 'G...' (56 char). Usiamo l'API pubblica Horizon
// (nessuna key) leggendo le operazioni di pagamento dell'account. Ogni payment
// ha from/to/amount/asset (native = XLM, altrimenti asset_code+asset_issuer).
// I trasferimenti tra wallet propri vengono marcati come 'transfer' come per le
// altre chain.
const STELLAR_HORIZON_URL = 'https://horizon.stellar.org'

interface StellarPayment {
  id: string
  type: string // payment | create_account | path_payment_strict_send | path_payment_strict_receive | account_merge
  created_at: string
  transaction_hash: string
  from?: string
  to?: string
  funder?: string   // create_account
  account?: string  // create_account (the created account)
  starting_balance?: string // create_account
  amount?: string
  asset_type?: string // 'native' | 'credit_alphanum4' | 'credit_alphanum12'
  asset_code?: string
  asset_issuer?: string
}

async function syncStellarWallet(
  wallet: { id: number; name: string; address: string },
  walletByAddr: Map<string, string>,
  syncFromDate: string | null,
): Promise<{ inserted: number; skipped: number; transfersLinked: number }> {
  const address = wallet.address
  const cutoffMs = syncFromDate ? new Date(syncFromDate).getTime() : null
  const payments: StellarPayment[] = []
  let cursor: string | undefined
  let reachedCutoff = false

  // Pagina in ordine cronologico decrescente; ci fermiamo appena superiamo il cutoff.
  for (let page = 0; page < 20 && !reachedCutoff; page++) {
    const qs = new URLSearchParams({ limit: '200', order: 'desc' })
    if (cursor) qs.set('cursor', cursor)
    const res = await fetch(`${STELLAR_HORIZON_URL}/accounts/${address}/payments?${qs}`, { next: { revalidate: 0 } })
    if (!res.ok) {
      if (res.status === 404) break // account mai attivato / nessuna operazione
      throw new Error(`Horizon HTTP ${res.status}`)
    }
    const json = await res.json()
    const records: StellarPayment[] = json?._embedded?.records ?? []
    if (!records.length) break
    for (const p of records) {
      if (cutoffMs !== null && new Date(p.created_at).getTime() < cutoffMs) { reachedCutoff = true; break }
      payments.push(p)
    }
    if (records.length < 200) break
    cursor = records[records.length - 1].id
  }

  let inserted = 0, skipped = 0, transfersLinked = 0
  const stmts: { sql: string; args: InValue[]; isInterWallet: boolean }[] = []

  for (const p of payments) {
    // Normalizza payment / create_account / path_payment in {from,to,amount,symbol}
    let from: string | undefined, to: string | undefined, amount: string | undefined
    let symbol = 'XLM'
    if (p.type === 'create_account') {
      from = p.funder; to = p.account; amount = p.starting_balance; symbol = 'XLM'
    } else if (p.type === 'account_merge') {
      // l'intero saldo XLM confluisce: salta (non ha amount affidabile qui)
      continue
    } else {
      from = p.from; to = p.to; amount = p.amount
      symbol = p.asset_type === 'native' ? 'XLM' : (p.asset_code ?? 'XLM')
    }
    if (!amount || !from || !to) continue
    const qty = Number(amount)
    if (!(qty > 0)) continue

    const isReceive = to === address
    const isSend = from === address
    if (!isReceive && !isSend) continue
    const counterAddr = isReceive ? from : to
    const counterName = walletByAddr.get(counterAddr) ?? walletByAddr.get(counterAddr.toLowerCase()) ?? null
    const isInterWallet = counterName !== null

    stmts.push({
      sql: `INSERT OR IGNORE INTO transactions (external_id, date, type, label, description, sent_amount, sent_currency, received_amount, received_currency, pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name, wallet_id, source) VALUES (?,?,?,?,?,?,?,?,?,0,null,?,?,?,?,?)`,
      args: [
        `stellar_${p.id}`,
        new Date(p.created_at).toISOString(),
        isInterWallet ? 'transfer' : (isReceive ? 'crypto_deposit' : 'crypto_withdrawal'),
        isInterWallet ? 'transfer' : null,
        `${symbol} ${isReceive ? 'from' : 'to'} ${counterAddr.slice(0, 6)}…${counterAddr.slice(-4)}`,
        isReceive ? null : qty,
        isReceive ? null : symbol,
        isReceive ? qty : null,
        isReceive ? symbol : null,
        p.transaction_hash,
        isReceive ? (counterName ?? null) : wallet.name,
        isReceive ? wallet.name : (counterName ?? null),
        wallet.id,
        'stellar_sync',
      ],
      isInterWallet,
    })
  }

  for (let i = 0; i < stmts.length; i += 50) {
    const slice = stmts.slice(i, i + 50)
    const results = await client.batch(slice.map(s => ({ sql: s.sql, args: s.args })), 'write')
    results.forEach((r, idx) => { if (r.rowsAffected > 0) { inserted++; if (slice[idx].isInterWallet) transfersLinked++ } else skipped++ })
  }
  return { inserted, skipped, transfersLinked }
}

// ── VeChain (Thor node REST API) ──────────────────────────────────────────
// explore.vechain.org's old JSON API (used pre-2026) was retired; the domain
// now only serves the SPA frontend (HTML on every path). We query the public
// Thor node directly instead: /logs/transfer for native VET, /logs/event
// (VIP180 Transfer topic) for tokens like B3TR. Token symbol/decimals aren't
// in the log payload, so we resolve them via simulated `symbol()`/`decimals()`
// contract calls and cache the result per contract address for the process
// lifetime (module-level cache survives across sync calls on the same pm2 worker).
const VECHAIN_NODE_URL = 'https://mainnet.vechain.org'
const VIP180_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const VECHAIN_KNOWN_TOKENS: Record<string, { symbol: string; decimals: number }> = {
  '0x5ef79995fe8a89e0812330e4378eb2660cede699': { symbol: 'B3TR', decimals: 18 }, // VeBetterDAO reward token
  '0x0000000000000000000000000000456e65726779': { symbol: 'VTHO', decimals: 18 }, // energy, mirrors VET gas
}
const vechainTokenMetaCache = new Map<string, { symbol: string; decimals: number }>()

function padAddr(addr: string): string {
  return '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0')
}

async function vechainSimulate(contract: string, data: string): Promise<string | null> {
  const res = await fetch(`${VECHAIN_NODE_URL}/accounts/${contract}?revision=best`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clauses: [{ to: contract, value: '0x0', data }] }),
    next: { revalidate: 0 },
  })
  if (!res.ok) return null
  const json = await res.json()
  const out = json?.[0]
  if (!out || out.reverted) return null
  return out.data as string
}

function decodeAbiString(hex: string): string {
  // ABI-encoded dynamic string: [offset(32)][length(32)][bytes...]
  try {
    const clean = hex.replace(/^0x/, '')
    const lenHex = clean.slice(64, 128)
    const len = parseInt(lenHex, 16)
    const strHex = clean.slice(128, 128 + len * 2)
    return Buffer.from(strHex, 'hex').toString('utf8').replace(/\0/g, '')
  } catch {
    return ''
  }
}

async function resolveVechainToken(contract: string): Promise<{ symbol: string; decimals: number }> {
  const addr = contract.toLowerCase()
  if (VECHAIN_KNOWN_TOKENS[addr]) return VECHAIN_KNOWN_TOKENS[addr]
  const cached = vechainTokenMetaCache.get(addr)
  if (cached) return cached
  const [symbolData, decimalsData] = await Promise.all([
    vechainSimulate(addr, '0x95d89b41'), // symbol()
    vechainSimulate(addr, '0x313ce567'), // decimals()
  ])
  const symbol = symbolData ? decodeAbiString(symbolData) || `${addr.slice(0, 6)}..${addr.slice(-4)}` : `${addr.slice(0, 6)}..${addr.slice(-4)}`
  const decimals = (decimalsData && decimalsData !== '0x' && decimalsData.length > 2)
    ? parseInt(decimalsData.replace(/^0x/, ''), 16) || 18
    : 18
  const meta = { symbol, decimals }
  vechainTokenMetaCache.set(addr, meta)
  return meta
}

interface VechainTransferLog {
  sender: string; recipient: string; amount: string
  meta: { blockNumber: number; blockTimestamp: number; txID: string; clauseIndex: number }
}
interface VechainEventLog {
  address: string; topics: string[]; data: string
  meta: { blockNumber: number; blockTimestamp: number; txID: string; clauseIndex: number; logIndex?: number }
}

async function vechainQueryLogs<T>(kind: 'transfer' | 'event', criteriaSet: Record<string, string>[], fromBlock: number): Promise<T[]> {
  const all: T[] = []
  let offset = 0
  const limit = 256
  for (let page = 0; page < 200; page++) {
    const res = await fetch(`${VECHAIN_NODE_URL}/logs/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        range: { unit: 'block', from: fromBlock, to: 99999999 },
        criteriaSet,
        order: 'asc',
        options: { offset, limit },
      }),
      next: { revalidate: 0 },
    })
    if (!res.ok) throw new Error(`VeChain node HTTP ${res.status}`)
    const batch = await res.json() as T[]
    all.push(...batch)
    if (batch.length < limit) break
    offset += limit
  }
  return all
}

async function syncVechainWallet(
  wallet: { id: number; name: string; address: string; lastBlock: number },
  walletByAddr: Map<string, string>,
  cutoffTs: number | null,
): Promise<{ inserted: number; skipped: number; transfersLinked: number; maxBlock: number }> {
  const addr = wallet.address.toLowerCase()
  const fromBlock = wallet.lastBlock > 0 ? wallet.lastBlock + 1 : 0
  let inserted = 0, skipped = 0, transfersLinked = 0, maxBlock = wallet.lastBlock

  const [vetIn, vetOut, tokenIn, tokenOut] = await Promise.all([
    vechainQueryLogs<VechainTransferLog>('transfer', [{ recipient: addr }], fromBlock),
    vechainQueryLogs<VechainTransferLog>('transfer', [{ sender: addr }], fromBlock),
    vechainQueryLogs<VechainEventLog>('event', [{ topic0: VIP180_TRANSFER_TOPIC, topic2: padAddr(addr) }], fromBlock),
    vechainQueryLogs<VechainEventLog>('event', [{ topic0: VIP180_TRANSFER_TOPIC, topic1: padAddr(addr) }], fromBlock),
  ])

  const stmts: { sql: string; args: InValue[]; isInterWallet: boolean }[] = []

  for (const log of vetIn) {
    const ts = log.meta.blockTimestamp
    if (cutoffTs !== null && ts < cutoffTs) continue
    if (log.meta.blockNumber > maxBlock) maxBlock = log.meta.blockNumber
    const amountHex = log.amount && log.amount !== '0x' ? log.amount : null
    if (!amountHex) continue
    const value = Number(BigInt(amountHex)) / 1e18
    if (value === 0) continue
    const counterAddr = log.sender.toLowerCase()
    const counterName = walletByAddr.get(counterAddr) ?? null
    const isInterWallet = counterName !== null
    stmts.push({ sql: `INSERT OR IGNORE INTO transactions (external_id, date, type, label, description, sent_amount, sent_currency, received_amount, received_currency, pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name, wallet_id, source) VALUES (?,?,?,?,?,?,?,?,?,0,null,?,?,?,?,?)`, args: [`${log.meta.txID}_${log.meta.clauseIndex}_VET`, new Date(ts * 1000).toISOString(), isInterWallet ? 'transfer' : 'crypto_deposit', isInterWallet ? 'transfer' : null, `VET from ${counterAddr}`, null, null, value, 'VET', log.meta.txID, counterName ?? null, wallet.name, wallet.id, 'vechain_sync'], isInterWallet })
  }
  for (const log of vetOut) {
    const ts = log.meta.blockTimestamp
    if (cutoffTs !== null && ts < cutoffTs) continue
    if (log.meta.blockNumber > maxBlock) maxBlock = log.meta.blockNumber
    const amountHex = log.amount && log.amount !== '0x' ? log.amount : null
    if (!amountHex) continue
    const value = Number(BigInt(amountHex)) / 1e18
    if (value === 0) continue
    const counterAddr = log.recipient.toLowerCase()
    const counterName = walletByAddr.get(counterAddr) ?? null
    const isInterWallet = counterName !== null
    stmts.push({ sql: `INSERT OR IGNORE INTO transactions (external_id, date, type, label, description, sent_amount, sent_currency, received_amount, received_currency, pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name, wallet_id, source) VALUES (?,?,?,?,?,?,?,?,?,0,null,?,?,?,?,?)`, args: [`${log.meta.txID}_${log.meta.clauseIndex}_VET`, new Date(ts * 1000).toISOString(), isInterWallet ? 'transfer' : 'crypto_withdrawal', isInterWallet ? 'transfer' : null, `VET to ${counterAddr}`, value, 'VET', null, null, log.meta.txID, wallet.name, counterName ?? null, wallet.id, 'vechain_sync'], isInterWallet })
  }
  for (const log of tokenIn) {
    const ts = log.meta.blockTimestamp
    if (cutoffTs !== null && ts < cutoffTs) continue
    if (log.meta.blockNumber > maxBlock) maxBlock = log.meta.blockNumber
    const { symbol, decimals } = await resolveVechainToken(log.address)
    const dataHex = log.data && log.data !== '0x' ? log.data : null
    if (!dataHex) continue
    const value = Number(BigInt(dataHex)) / Math.pow(10, decimals)
    if (value === 0) continue
    const senderTopic = log.topics[1]
    const counterAddr = '0x' + senderTopic.slice(-40)
    const counterName = walletByAddr.get(counterAddr) ?? null
    const isInterWallet = counterName !== null
    stmts.push({ sql: `INSERT OR IGNORE INTO transactions (external_id, date, type, label, description, sent_amount, sent_currency, received_amount, received_currency, pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name, wallet_id, source) VALUES (?,?,?,?,?,?,?,?,?,0,null,?,?,?,?,?)`, args: [`${log.meta.txID}_${log.meta.clauseIndex}_${symbol}`, new Date(ts * 1000).toISOString(), isInterWallet ? 'transfer' : 'crypto_deposit', isInterWallet ? 'transfer' : null, `${symbol} from ${counterAddr}`, null, null, value, symbol, log.meta.txID, counterName ?? null, wallet.name, wallet.id, 'vechain_sync'], isInterWallet })
  }
  for (const log of tokenOut) {
    const ts = log.meta.blockTimestamp
    if (cutoffTs !== null && ts < cutoffTs) continue
    if (log.meta.blockNumber > maxBlock) maxBlock = log.meta.blockNumber
    const { symbol, decimals } = await resolveVechainToken(log.address)
    const dataHex = log.data && log.data !== '0x' ? log.data : null
    if (!dataHex) continue
    const value = Number(BigInt(dataHex)) / Math.pow(10, decimals)
    if (value === 0) continue
    const recipientTopic = log.topics[2]
    const counterAddr = '0x' + recipientTopic.slice(-40)
    const counterName = walletByAddr.get(counterAddr) ?? null
    const isInterWallet = counterName !== null
    stmts.push({ sql: `INSERT OR IGNORE INTO transactions (external_id, date, type, label, description, sent_amount, sent_currency, received_amount, received_currency, pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name, wallet_id, source) VALUES (?,?,?,?,?,?,?,?,?,0,null,?,?,?,?,?)`, args: [`${log.meta.txID}_${log.meta.clauseIndex}_${symbol}`, new Date(ts * 1000).toISOString(), isInterWallet ? 'transfer' : 'crypto_withdrawal', isInterWallet ? 'transfer' : null, `${symbol} to ${counterAddr}`, value, symbol, null, null, log.meta.txID, wallet.name, counterName ?? null, wallet.id, 'vechain_sync'], isInterWallet })
  }

  for (let i = 0; i < stmts.length; i += 100) {
    const slice = stmts.slice(i, i + 100)
    const results = await client.batch(slice.map(s => ({ sql: s.sql, args: s.args })), 'write')
    results.forEach((r, idx) => { if (r.rowsAffected > 0) { inserted++; if (slice[idx].isInterWallet) transfersLinked++ } else skipped++ })
  }

  return { inserted, skipped, transfersLinked, maxBlock }
}

async function assignWalletTransactionOwner(walletId: number, userId: number): Promise<void> {
  await client.execute({
    sql: 'UPDATE transactions SET user_id = ? WHERE wallet_id = ? AND user_id IS NULL',
    args: [userId, walletId],
  })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getSyncActor(req)
  if (!actor) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  await initDb()
  const { id } = await params
  const walletId = Number(id)
  const metadata = Number.isSafeInteger(walletId) && walletId > 0
    ? await client.execute({
        sql: actor.kind === 'control' ? 'SELECT id,name,chain,user_id FROM wallets WHERE id=?' : 'SELECT id,name,chain,user_id FROM wallets WHERE id=? AND user_id=?',
        args: actor.kind === 'control' ? [walletId] : [walletId, actor.userId],
      })
    : { rows: [] as any[] }
  const row = metadata.rows[0]
  // Wallet inesistente o di un altro utente: 404 prima di prendere la barriera globale (altrimenti si blocca il sync degli altri).
  if (!row) return NextResponse.json({ error: 'Wallet non trovato' }, { status: 404 })
  const walletEvent = row ? { userId: Number(row[3]), walletId, walletName: String(row[1]), chain: String(row[2]) } : null
  const source = actor.kind === 'control' && req.headers.get('x-precompute-source') === 'daily' ? 'daily' : 'manual'
  const token = randomUUID()
  const parent = actor.kind === 'control' ? req.headers.get('x-precompute-cycle') : null
  if (!await acquireSyncBarrier(client,`wallet-${id}`,token,parent)) {
    if (walletEvent) await recordSyncEvent(client, { ...walletEvent, phase: 'sync', status: 'failed', source, scope: 'wallet', error: 'Sync già in corso' })
    return NextResponse.json({ error: 'Sync già in corso' }, { status: 409 })
  }
  const barrierName=`wallet-${id}`
  let leaseLost=false
  const heartbeat=setInterval(()=>{void renewSyncBarrier(client,barrierName,token,parent).then(owned=>{if(!owned)leaseLost=true}).catch(()=>{leaseLost=true})},Math.min(30_000,SYNC_BARRIER_LEASE_SECONDS*100))
  heartbeat.unref?.()
  const startedAt = new Date().toISOString()
  const started = Date.now()
  if (walletEvent) await recordSyncEvent(client, { ...walletEvent, phase: 'sync', status: 'started', source, scope: 'wallet', startedAt, runId:token })
  try {
    const response = await syncWallet(req,{params:Promise.resolve({id})})
    if(leaseLost||!await renewSyncBarrier(client,barrierName,token,parent)) throw new Error('Lost wallet sync lease')
    if (walletEvent) {
      const result = await response.clone().json().catch(() => ({}))
      await recordSyncEvent(client, {
        ...walletEvent, phase: 'sync', status: response.ok ? 'succeeded' : 'failed', source, scope: 'wallet', startedAt, runId:token,
        durationMs: Date.now() - started,
        ...(!response.ok ? { error: result?.error ?? `HTTP ${response.status}` } : {}),
        ...(response.ok ? { summary: { inserted: result?.inserted, skipped: result?.skipped, transfersLinked: result?.transfersLinked } } : {}),
      })
    }
    return response
  } catch (error) {
    if (walletEvent) await recordSyncEvent(client, { ...walletEvent, phase: 'sync', status: 'failed', source, scope: 'wallet', startedAt, runId:token, durationMs: Date.now() - started, error })
    return NextResponse.json({ error: sanitizeSyncError(error) || 'Sync fallita' }, { status: 500 })
  }
  finally { clearInterval(heartbeat);await releaseSyncBarrier(client,`wallet-${id}`,token) }
}
async function syncWallet(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getSyncActor(req)
  if (!actor) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  const { id } = await params
  const walletId = parseInt(id)
  if (isNaN(walletId)) return NextResponse.json({ error: 'ID invalido' }, { status: 400 })

  await client.execute({ sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_external ON transactions(external_id) WHERE external_id IS NOT NULL`, args: [] })

  const walletRes = await client.execute({
    sql: actor.kind === 'control'
      ? 'SELECT id, name, address, chain, last_synced_block, sync_from_date, last_synced_signature, type, user_id FROM wallets WHERE id = ?'
      : 'SELECT id, name, address, chain, last_synced_block, sync_from_date, last_synced_signature, type, user_id FROM wallets WHERE id = ? AND user_id = ?',
    args: actor.kind === 'control' ? [walletId] : [walletId, actor.userId],
  })
  if (!walletRes.rows.length) return NextResponse.json({ error: 'Wallet non trovato' }, { status: 404 })
  const row = walletRes.rows[0]
  const wallet = { id: Number(row[0]), name: String(row[1]), address: row[2] as string | null, chain: String(row[3]), lastBlock: row[4] ? Number(row[4]) : 0, syncFromDate: row[5] as string | null, lastSignature: row[6] as string | null, type: row[7] as string | null, userId: Number(row[8]) }
  if (!wallet.address) return NextResponse.json({ error: 'Wallet senza indirizzo' }, { status: 422 })
  if (wallet.type !== 'onchain') return NextResponse.json({ error: 'Wallet non di tipo onchain, sync non applicabile' }, { status: 422 })
  if (NON_SYNCABLE.has(wallet.chain)) return NextResponse.json({ error: 'Chain non supportata per sync' }, { status: 422 })

  // ?force=1 → reset last_synced_block to 0 for full resync
  const force = req.nextUrl.searchParams.get('force') === '1'
  if (force && wallet.lastBlock > 0) {
    await client.execute({ sql: 'UPDATE wallets SET last_synced_block = 0, last_synced_at = NULL WHERE id = ?', args: [wallet.id] })
    wallet.lastBlock = 0
  }

  const allWalletsRes = await client.execute({
    sql: 'SELECT id, name, address FROM wallets WHERE address IS NOT NULL AND user_id = ?',
    args: [wallet.userId],
  })
  const walletByAddr = new Map<string, string>()
  const walletByAddrExact = new Map<string, string>()
  for (const r of allWalletsRes.rows) { if (r[2]) { walletByAddr.set(String(r[2]).toLowerCase(), String(r[1])); walletByAddrExact.set(String(r[2]), String(r[1])) } }

  if (wallet.chain === 'solana') {
    const result = await syncSolanaWallet({ id: wallet.id, name: wallet.name, address: wallet.address }, walletByAddrExact, wallet.syncFromDate, wallet.lastSignature)
    await assignWalletTransactionOwner(wallet.id, wallet.userId)
    const authoritativeLabelsApplied = await applyKoinlyAuthoritativeLabels(client, { userId: wallet.userId, walletId: wallet.id })
    const rulesApplied = await reapplyRulesToInsertedTxs(wallet.id)
    const linkedCount = await crossLinkByTxHash(wallet.id, wallet.name)
    const candidates = await findTransferMatches(wallet.id, 730, wallet.userId)
    const autoMatched = await autoApplyMatches(candidates)
    await client.execute({ sql: 'UPDATE wallets SET last_synced_at = ?, last_synced_signature = COALESCE(?, last_synced_signature) WHERE id = ?', args: [new Date().toISOString(), result.newestSignature, wallet.id] })
    return NextResponse.json({ ok: true, wallet: wallet.name, chain: wallet.chain, explorer: 'Solana RPC pubblico', inserted: result.inserted, skipped: result.skipped, transfersLinked: result.transfersLinked + linkedCount, autoMatched, authoritativeLabelsApplied: authoritativeLabelsApplied.applied, rulesApplied, partial: !result.complete, failedDetails: result.failedDetails })
  }

  if (wallet.chain === 'stellar') {
    const result = await syncStellarWallet({ id: wallet.id, name: wallet.name, address: wallet.address }, walletByAddrExact, wallet.syncFromDate)
    await assignWalletTransactionOwner(wallet.id, wallet.userId)
    const authoritativeLabelsApplied = await applyKoinlyAuthoritativeLabels(client, { userId: wallet.userId, walletId: wallet.id })
    const rulesApplied = await reapplyRulesToInsertedTxs(wallet.id)
    const linkedCount = await crossLinkByTxHash(wallet.id, wallet.name)
    const candidates = await findTransferMatches(wallet.id, 730, wallet.userId)
    const autoMatched = await autoApplyMatches(candidates)
    await client.execute({ sql: 'UPDATE wallets SET last_synced_at = ? WHERE id = ?', args: [new Date().toISOString(), wallet.id] })
    return NextResponse.json({ ok: true, wallet: wallet.name, chain: wallet.chain, explorer: 'Stellar Horizon', inserted: result.inserted, skipped: result.skipped, transfersLinked: result.transfersLinked + linkedCount, autoMatched, authoritativeLabelsApplied: authoritativeLabelsApplied.applied, rulesApplied })
  }

  const api = CHAIN_APIS[wallet.chain]
  const startBlock = wallet.lastBlock > 0 ? String(wallet.lastBlock + 1) : '0'
  const cutoffTs = wallet.syncFromDate ? Math.floor(new Date(wallet.syncFromDate).getTime() / 1000) : null

  // --- Wirex One on Arc mainnet (public RPC + arcexplorer indexer, no key) ---
  // Non custodial: il wallet è l'indirizzo on-chain; saldi/tx letti da Arc.
  // Catena `wirex_arc` NON è nel CHAIN_APIS (Arc non ha API Etherscan-style):
  // va gestita PRIMA del lookup Etherscan, via la canonica wirex-arc-sync.mjs.
  if (!api) return NextResponse.json({ error: `Chain ${wallet.chain} non mappata` }, { status: 422 })
  const addr = wallet.address.toLowerCase()
  const nativeCurrency = api.nativeCurrency

  // VeChain sync via public Thor node (explore.vechain.org's JSON API is dead)
  if (api.apiType === 'vechain') {
    const v = await syncVechainWallet({ id: wallet.id, name: wallet.name, address: wallet.address, lastBlock: wallet.lastBlock }, walletByAddr, cutoffTs)
    await assignWalletTransactionOwner(wallet.id, wallet.userId)
    const authoritativeLabelsApplied = await applyKoinlyAuthoritativeLabels(client, { userId: wallet.userId, walletId: wallet.id })
    const rulesAppliedV = await reapplyRulesToInsertedTxs(wallet.id)
    const linkedCount = await crossLinkByTxHash(wallet.id, wallet.name)
    const candidates = await findTransferMatches(wallet.id, 730, wallet.userId)
    const autoMatched = await autoApplyMatches(candidates)
    await client.execute({ sql: 'UPDATE wallets SET last_synced_at = ?, last_synced_block = ? WHERE id = ?', args: [new Date().toISOString(), v.maxBlock || null, wallet.id] })
    return NextResponse.json({ ok: true, wallet: wallet.name, chain: wallet.chain, explorer: api.label, inserted: v.inserted, skipped: v.skipped, transfersLinked: v.transfersLinked + linkedCount, autoMatched, authoritativeLabelsApplied: authoritativeLabelsApplied.applied, rulesApplied: rulesAppliedV, fromBlock: startBlock, toBlock: v.maxBlock })
  }

  // --- Etherscan V2 EVM sync ---
  const apiKey = process.env.ETHERSCAN_API_KEY ?? ''
  if (!apiKey) return NextResponse.json({ error: 'ETHERSCAN_API_KEY non configurata' }, { status: 422 })
  const commonParams = { module: 'account', address: wallet.address, startblock: startBlock, endblock: '99999999', sort: 'asc', offset: '10000', page: '1' }
  let inserted = 0, tokenInserted = 0, skipped = 0, transfersLinked = 0, maxBlock = wallet.lastBlock
  // Esito per flusso (txlist / tokentx): il cursore avanza solo se entrambi hanno risposto davvero.
  const streams: { name: string; ok: boolean; lastBlock: number; truncated: boolean }[] = []
  const readStream = (name: string, data: { status: string; result: unknown; message?: string }) => {
    const rows = Array.isArray(data.result) ? data.result as Record<string, string>[] : null
    const empty = data.status === '0' && /no transactions found/i.test(String(data.message ?? '') + ' ' + String(data.result ?? ''))
    const ok = (data.status === '1' && rows !== null) || empty
    const lastBlock = rows?.length ? Math.max(...rows.map(r => parseInt(r.blockNumber) || 0)) : 0
    streams.push({ name, ok, lastBlock, truncated: !!rows && rows.length >= 10000 })
    if (!ok) console.error(`${name} non valido (status=${data.status}): ${String(data.message ?? '')} ${typeof data.result === 'string' ? data.result.slice(0, 120) : ''}`)
    return data.status === '1' && rows ? rows : null
  }

  // Dedup: load existing transactions across ALL wallet_ids sharing this same
  // (chain, address) pair - multiple wallet rows can point at the same on-chain
  // address, so scoping the dedup check to wallet.id alone lets siblings double-insert
  // the same real-world event. Also compares tx_hash first (strongest identity signal)
  // before falling back to date+currency+amount, and normalizes currency case since
  // sources disagree on symbol casing (e.g. EURe vs EURE).
  const existingRes = await client.execute({
    sql: `SELECT date, sent_currency, sent_amount, received_currency, received_amount, tx_hash, external_id, source
          FROM transactions
          WHERE wallet_id IN (SELECT id FROM wallets WHERE chain = ? AND address = ? AND user_id = ?)`,
    args: [wallet.chain, wallet.address, wallet.userId],
  })
  const existingKeySet = new Set<string>()
  const existingHashSet = new Set<string>()
  const crossProviderHashSet = new Set<string>()
  const existingExternalIds = new Set<string>()
  const legacyBlockscoutHashes = new Set<string>()
  for (const r of existingRes.rows) {
    const date = String(r[0])
    if (r[3] && r[4] != null) { const hashKey = `${String(r[5])}|${String(r[3]).toUpperCase()}`; existingKeySet.add(`${date}|${String(r[3]).toUpperCase()}|${Number(r[4]).toFixed(6)}`); if (r[5]) { existingHashSet.add(hashKey); if (r[7] !== 'blockscout_sync') crossProviderHashSet.add(hashKey) } }
    if (r[1] && r[2] != null) { const hashKey = `${String(r[5])}|${String(r[1]).toUpperCase()}`; existingKeySet.add(`${date}|${String(r[1]).toUpperCase()}|${Number(r[2]).toFixed(6)}`); if (r[5]) { existingHashSet.add(hashKey); if (r[7] !== 'blockscout_sync') crossProviderHashSet.add(hashKey) } }
    if (r[6]) existingExternalIds.add(String(r[6]))
    if (r[7] === 'blockscout_sync' && r[5] && !String(r[6] ?? '').includes('|')) {
      const symbol = String(r[3] ?? r[1] ?? '').toUpperCase()
      if (symbol) legacyBlockscoutHashes.add(legacyBlockscoutHashIdentity(r[5], symbol))
    }
  }

  function buildStmt(extId: string, date: string, txHash: string, isReceive: boolean, amount: number, currencyRaw: string, counterAddr: string, description: string): { sql: string; args: InValue[]; isInterWallet: boolean } | null {
    const currency = currencyRaw.toUpperCase()
    const counterName = walletByAddr.get(counterAddr.toLowerCase()) ?? null; const isInterWallet = counterName !== null
    // Dedup: tx_hash+currency is the strongest identity signal (survives date-format
    // drift across ingestion sources); date+currency+amount is the fallback for rows
    // without a tx_hash (e.g. koinly imports).
    if (existingHashSet.has(`${txHash}|${currency}`)) return null
    const recvKey = isReceive ? `${date}|${currency}|${Number(amount).toFixed(6)}` : null
    const sentKey = !isReceive ? `${date}|${currency}|${Number(amount).toFixed(6)}` : null
    if ((recvKey && existingKeySet.has(recvKey)) || (sentKey && existingKeySet.has(sentKey))) return null
    return { sql: `INSERT OR IGNORE INTO transactions (external_id, date, type, label, description, sent_amount, sent_currency, received_amount, received_currency, pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name, wallet_id, source, user_id) VALUES (?,?,?,?,?,?,?,?,?,0,null,?,?,?,?,?,?)`, args: [extId, date, isInterWallet ? 'transfer' : (isReceive ? 'crypto_deposit' : 'crypto_withdrawal'), isInterWallet ? 'transfer' : null, description, isReceive ? null : amount, isReceive ? null : currency, isReceive ? amount : null, isReceive ? currency : null, txHash, isReceive ? (counterName ?? null) : wallet.name, isReceive ? wallet.name : (counterName ?? null), wallet.id, 'etherscan_sync', wallet.userId], isInterWallet }
  }

  try {
    const data = await fetchExplorer(api.chainId, apiKey, { ...commonParams, action: 'txlist' })
    const rows = readStream('txlist', data)
    if (rows) {
      const stmts: { sql: string; args: InValue[]; isInterWallet: boolean }[] = []
      for (const tx of rows) {
        const blockNum = parseInt(tx.blockNumber); if (blockNum > maxBlock) maxBlock = blockNum
        if (cutoffTs !== null && parseInt(tx.timeStamp) < cutoffTs) continue
        const isReceive = tx.to?.toLowerCase() === addr; const amount = weiToEth(tx.value || '0')
        if (amount === 0 && tx.input === '0x') continue
        const stmt = buildStmt(`u${wallet.userId}_${tx.hash}`, new Date(parseInt(tx.timeStamp) * 1000).toISOString(), tx.hash, isReceive, amount, nativeCurrency, isReceive ? tx.from : tx.to, `${isReceive ? 'From' : 'To'} ${isReceive ? tx.from : tx.to}`)
        if (stmt) stmts.push(stmt)
      }
      if (stmts.length) { const results = await client.batch(stmts.map(s => ({ sql: s.sql, args: s.args })), 'write'); results.forEach((r, i) => { if (r.rowsAffected > 0) { inserted++; if (stmts[i].isInterWallet) transfersLinked++ } else skipped++ }) }
    }
  } catch (e) { console.error('txlist error:', e); if (!streams.some(s => s.name === 'txlist')) streams.push({ name: 'txlist', ok: false, lastBlock: 0, truncated: false }) }

  try {
    const data = await fetchExplorer(api.chainId, apiKey, { ...commonParams, action: 'tokentx' })
    const rows = readStream('tokentx', data)
    if (rows) {
      const stmts: { sql: string; args: InValue[]; isInterWallet: boolean }[] = []
      for (const tx of rows) {
        const blockNum = parseInt(tx.blockNumber); if (blockNum > maxBlock) maxBlock = blockNum
        if (cutoffTs !== null && parseInt(tx.timeStamp) < cutoffTs) continue
        const isReceive = tx.to?.toLowerCase() === addr; const amount = tokenToDecimal(tx.value || '0', tx.tokenDecimal ?? '18')
        const stmt = buildStmt(`u${wallet.userId}_${tx.hash}_${(tx.tokenSymbol || 'UNKNOWN').toUpperCase()}_${tx.value}`, new Date(parseInt(tx.timeStamp) * 1000).toISOString(), tx.hash, isReceive, amount, tx.tokenSymbol || 'UNKNOWN', isReceive ? tx.from : tx.to, `${tx.tokenSymbol} ${isReceive ? 'from' : 'to'} ${isReceive ? tx.from : tx.to}`)
        if (stmt) stmts.push(stmt)
      }
      if (stmts.length) { const results = await client.batch(stmts.map(s => ({ sql: s.sql, args: s.args })), 'write'); results.forEach((r, i) => { if (r.rowsAffected > 0) { inserted++; tokenInserted++; if (stmts[i].isInterWallet) transfersLinked++ } else skipped++ }) }
    }
  } catch (e) { console.error('tokentx error:', e); if (!streams.some(s => s.name === 'tokentx')) streams.push({ name: 'tokentx', ok: false, lastBlock: 0, truncated: false }) }
  const cursor = safeEvmCursor(wallet.lastBlock, maxBlock, streams)
  const partial = cursor.partial

  // If Etherscan V2 inserted no token transfers, try Blockscout API fallback.
  // Native inserts do not suppress token discovery.
  if (shouldRunBlockscoutFallback({ chain: wallet.chain, inserted: tokenInserted })) {
    const bsResult = await syncBlockscout(wallet, walletByAddr, crossProviderHashSet, existingKeySet, existingExternalIds, legacyBlockscoutHashes, cutoffTs)
    if (bsResult.inserted > 0) {
      inserted += bsResult.inserted
      skipped += bsResult.skipped
      await assignWalletTransactionOwner(wallet.id, wallet.userId)
      const authoritativeLabelsApplied = await applyKoinlyAuthoritativeLabels(client, { userId: wallet.userId, walletId: wallet.id })
      const rulesAppliedBs = await reapplyRulesToInsertedTxs(wallet.id)
      const linkedCountBs = await crossLinkByTxHash(wallet.id, wallet.name)
      const candidatesBs = await findTransferMatches(wallet.id, 730, wallet.userId)
      const autoMatchedBs = await autoApplyMatches(candidatesBs)
      transfersLinked += bsResult.transfersLinked + linkedCountBs
      const finalMaxBlock = cursor.block
      await client.execute({ sql: 'UPDATE wallets SET last_synced_at = ?, last_synced_block = ? WHERE id = ?', args: [new Date().toISOString(), finalMaxBlock || null, wallet.id] })
      return NextResponse.json({ ok: true, wallet: wallet.name, chain: wallet.chain, explorer: 'Blockscout', inserted, skipped, transfersLinked, partial, autoMatched: autoMatchedBs, authoritativeLabelsApplied: authoritativeLabelsApplied.applied, rulesApplied: rulesAppliedBs, fromBlock: startBlock, toBlock: finalMaxBlock })
    }
  }

  await assignWalletTransactionOwner(wallet.id, wallet.userId)
  const authoritativeLabelsApplied = await applyKoinlyAuthoritativeLabels(client, { userId: wallet.userId, walletId: wallet.id })
  const rulesApplied = await reapplyRulesToInsertedTxs(wallet.id)
  const linkedCount = await crossLinkByTxHash(wallet.id, wallet.name)
  const candidates = await findTransferMatches(wallet.id, 730, wallet.userId)
  const autoMatched = await autoApplyMatches(candidates)
  await client.execute({ sql: 'UPDATE wallets SET last_synced_at = ?, last_synced_block = ? WHERE id = ?', args: [new Date().toISOString(), cursor.block || null, wallet.id] })
  return NextResponse.json({ ok: true, wallet: wallet.name, chain: wallet.chain, explorer: `${api.label} (chainId=${api.chainId})`, inserted, skipped, partial, transfersLinked: transfersLinked + linkedCount, autoMatched, authoritativeLabelsApplied: authoritativeLabelsApplied.applied, rulesApplied, fromBlock: startBlock, toBlock: maxBlock })
}

// Blockscout API fallback for chains not supported by Etherscan V2 free.
// IMPORTANT: the legacy *.blockscout.com hosts 301-redirect to the official
// chain explorer (e.g. optimism.blockscout.com → explorer.optimism.io). The
// Node fetch follows redirects by default but Next.js's `next.revalidate` can
// cache the 301 HTML; we point straight at the redirect target to skip the
// extra hop and to be resilient to the legacy host going away.
async function syncBlockscout(
  wallet: { id: number; name: string; address: string | null; chain: string; lastBlock: number; userId: number },
  walletByAddr: Map<string, string>,
  crossProviderHashSet: Set<string>,
  existingKeySet: Set<string>,
  existingExternalIds: Set<string>,
  legacyBlockscoutHashes: Set<string>,
  cutoffTs: number | null,
): Promise<{ inserted: number; skipped: number; transfersLinked: number; maxBlock: number }> {
  const host = blockscoutHostForChain(wallet.chain)
  if (!host || !wallet.address) return { inserted: 0, skipped: 0, transfersLinked: 0, maxBlock: 0 }

  const addr = wallet.address.toLowerCase()
  let inserted = 0, skipped = 0, transfersLinked = 0, maxBlock = wallet.lastBlock

  // Helper to build a statement with dedup
  function buildBsStmt(extId: string, hasLogIdentity: boolean, allowExactLogIdentity: boolean, date: string, txHash: string, isReceive: boolean, amount: number, currency: string, counterAddr: string, description: string): { sql: string; args: InValue[]; isInterWallet: boolean } | null {
    const cur = currency.toUpperCase()
    const counterName = walletByAddr.get(counterAddr.toLowerCase()) ?? null
    const isInterWallet = counterName !== null
    if (existingExternalIds.has(extId)) return null
    if (legacyBlockscoutHashes.has(legacyBlockscoutHashIdentity(txHash, cur)) && !(hasLogIdentity && allowExactLogIdentity)) return null
    // Cross-provider guard: Etherscan and Blockscout external IDs differ.
    if (crossProviderHashSet.has(`${txHash}|${cur}`) && !(hasLogIdentity && allowExactLogIdentity)) return null
    const recvKey = isReceive ? `${date}|${cur}|${Number(amount).toFixed(6)}` : null
    const sentKey = !isReceive ? `${date}|${cur}|${Number(amount).toFixed(6)}` : null
    if (!hasLogIdentity && ((recvKey && existingKeySet.has(recvKey)) || (sentKey && existingKeySet.has(sentKey)))) return null
    return { sql: `INSERT OR IGNORE INTO transactions (external_id, date, type, label, description, sent_amount, sent_currency, received_amount, received_currency, pnl_realized, net_value, tx_hash, wallet_source_name, wallet_dest_name, wallet_id, source, user_id) VALUES (?,?,?,?,?,?,?,?,?,0,null,?,?,?,?,?,?)`, args: [extId, date, isInterWallet ? 'transfer' : (isReceive ? 'crypto_deposit' : 'crypto_withdrawal'), isInterWallet ? 'transfer' : null, description, isReceive ? null : amount, isReceive ? null : cur, isReceive ? amount : null, isReceive ? cur : null, txHash, isReceive ? (counterName ?? null) : wallet.name, isReceive ? wallet.name : (counterName ?? null), wallet.id, 'blockscout_sync', wallet.userId], isInterWallet }
  }


  // Fetch token transfers across ALL pages. The Blockscout v2 API returns
  // ~50 items per page and a `next_page_params` cursor; without pagination
  // wallets like Etherfi (hundreds of USDC cashback payouts) only see the
  // newest ~50 and miss every historical entry.
  const seenTransferIds = new Set<string>()
  const allItems: Record<string, unknown>[] = []
  let nextParams: Record<string, string> | null = null
  for (let page = 0; page < 50; page++) {
    const params = new URLSearchParams(nextParams || {})
    const url = `https://${host}/api/v2/addresses/${wallet.address}/token-transfers${params.toString() ? `?${params}` : ''}`
    let res: Response
    try {
      res = await fetch(url, {
        next: { revalidate: 0 },
        redirect: 'follow',
        headers: { Accept: 'application/json', 'User-Agent': 'crypto-tax-italy-sync/1.0' },
      })
    } catch (e) { console.error('Blockscout fetch error:', e); break }
    if (!res.ok) break
    const data = await res.json() as { items?: Record<string, unknown>[]; next_page_params?: Record<string, string> | null }
    const items = data.items || []
    if (!items.length) break
    for (const it of items) allItems.push(it)
    if (!data.next_page_params) break
    nextParams = data.next_page_params
  }

  const stmts: { sql: string; args: InValue[]; isInterWallet: boolean }[] = []
  console.log(`[Blockscout ${wallet.chain}] wallet=${wallet.address} pages=${allItems.length ? '>' + allItems.length : 'empty'} items=${allItems.length}`)
  for (const t of allItems) {
    const ts = (t.timestamp as string) || ''
    if (!ts) continue
    const date = new Date(ts).toISOString()
    const blockNum = (t.block_number as number) || 0
    if (blockNum > maxBlock) maxBlock = blockNum
    if (cutoffTs !== null && new Date(ts).getTime() / 1000 < cutoffTs) continue
    const token = (t.token as Record<string, string>) || {}
    const symbol = token.symbol || 'UNKNOWN'
    const decimals = parseInt(token.decimals || '18')
    const totalObj = t.total as { value?: string | number } | undefined
    const rawAmount = String(totalObj?.value ?? '')
    const rawVal = Number(rawAmount || '0')
    const amount = rawVal / Math.pow(10, decimals)
    if (amount === 0) continue
    const toObj = t.to as { hash?: string } | undefined
    const fromObj = t.from as { hash?: string } | undefined
    const to = toObj?.hash || ''
    const from = fromObj?.hash || ''
    const txHash = (t.transaction_hash as string) || ''
    if (!txHash) continue
    const transferIdentity = blockscoutTransferIdentity(t)
    if (seenTransferIds.has(transferIdentity)) continue
    seenTransferIds.add(transferIdentity)
    const isReceive = to.toLowerCase() === addr
    const counterAddr = isReceive ? from : to
    const desc = `${symbol} ${isReceive ? 'from' : 'to'} ${counterAddr}`
    const extId = `u${wallet.userId}_blockscout_${transferIdentity}`
    const logIndex = Number(t.log_index)
    const tokenAddress = String(token.address_hash || token.address || '').toLowerCase()
    const transfer = {
      txHash,
      logIndex,
      asset: tokenAddress,
      from: from.toLowerCase(),
      to: to.toLowerCase(),
      amountRaw: rawAmount,
    }
    const stmt = buildBsStmt(extId, t.log_index != null, false, date, txHash, isReceive, amount, symbol, counterAddr, desc)
    if (!stmt) continue
    stmts.push(stmt)
  }
  if (stmts.length) {
    const results = await (client as any).batch(stmts.map(s => ({ sql: s.sql, args: s.args })), 'write')
    results.forEach((r: any, i: number) => { if (r.rowsAffected > 0) { inserted++; if (stmts[i].isInterWallet) transfersLinked++ } else skipped++ })
  }

  return { inserted, skipped, transfersLinked, maxBlock }
}

async function crossLinkByTxHash(walletId: number, walletName: string): Promise<number> {
  const matches = await client.execute({ sql: `SELECT a.id AS myId, b.id AS otherId, b.wallet_id AS otherWalletId, w.name AS otherWalletName, a.type AS myType, b.type AS otherType FROM transactions a JOIN transactions b ON b.tx_hash = a.tx_hash AND b.wallet_id != a.wallet_id JOIN wallets w ON w.id = b.wallet_id WHERE a.wallet_id = ? AND a.source = 'etherscan_sync' AND b.source = 'etherscan_sync' AND a.label IS NULL AND b.label IS NULL AND a.tx_hash IS NOT NULL AND a.user_id = (SELECT user_id FROM wallets WHERE id = ?) AND b.user_id = a.user_id AND w.user_id = a.user_id LIMIT 500`, args: [walletId, walletId] })
  let linked = 0
  for (const r of matches.rows) {
    const myId = Number(r[0]), otherId = Number(r[1]), otherName = String(r[3]), myType = String(r[4])
    const isSend = myType === 'crypto_withdrawal' || myType === 'transfer'
    await Promise.all([client.execute({ sql: `UPDATE transactions SET type='transfer', label='transfer', wallet_dest_name = CASE WHEN ? THEN ? ELSE wallet_dest_name END, wallet_source_name = CASE WHEN ? THEN wallet_source_name ELSE ? END WHERE id=?`, args: [isSend ? 1 : 0, otherName, isSend ? 1 : 0, otherName, myId] }), client.execute({ sql: `UPDATE transactions SET type='transfer', label='transfer', wallet_source_name = CASE WHEN ? THEN ? ELSE wallet_source_name END, wallet_dest_name = CASE WHEN ? THEN wallet_dest_name ELSE ? END WHERE id=?`, args: [isSend ? 1 : 0, walletName, isSend ? 1 : 0, walletName, otherId] })])
    linked++
  }
  return linked
}

/**
 * Re-apply active cashback/reward rules to transactions that are unlabeled or
 * carry the provisional `to_pool` label assigned by an on-chain sync. This is
 * the durable piece: every future sync auto-labels its txs without waiting for
 * someone to click "Apply Rules".
 *
 * Rules that have a `maxEur` cap (declared in lib/cashback-rules.ts) are also
 * enforced here at apply time: if a tx is bigger than the cap we don't label
 * it, even if the other conditions match. This is the safety net that
 * prevents the "100k cashback" recurrence even if a rule's conditions turn
 * out to be too permissive.
 *
 * Returns the number of txs whose label was changed.
 */
async function reapplyRulesToInsertedTxs(walletId: number): Promise<number> {
  // Ether.fi labels are receipt-proven only. Generic description/currency
  // rules (including legacy cashback rules) must never classify its mints,
  // top-ups, or ordinary deposits.
  const walletMeta = await client.execute({ sql: `SELECT chain, address, type, name FROM wallets WHERE id = ?`, args: [walletId] })
  const walletRow = walletMeta.rows[0]

  // Include provisional `to_pool` rows: block explorers assign it before the
  // provider-specific rule engine sees the verified sender.
  const walletName = String(walletRow?.[3] ?? '')
  const [txRes, ruleRes] = await Promise.all([
    client.execute({
      sql: `SELECT id, type, label, description,
                   sent_amount, sent_currency,
                   received_amount, received_currency,
                   sent_value_eur, received_value_eur,
                   pnl_realized, net_value,
                   tx_hash, wallet_source_name, wallet_dest_name
            FROM transactions
            WHERE wallet_id = ? AND (label IS NULL OR label = 'to_pool')
              AND (source LIKE '%_sync' OR source = 'manual' OR source LIKE 'manual_%')`,
      args: [walletId],
    }),
    client.execute({
      sql: `SELECT id, name, priority, conditions, action_label, action_type, is_active
            FROM rules
            WHERE is_active = 1
              AND (user_id = (SELECT user_id FROM wallets WHERE id = ?) OR user_id IS NULL)
            ORDER BY priority DESC, id ASC`,
          args: [walletId],
    }),
  ])

  if (!txRes.rows.length) return 0

  // Normalize rules to the shape the engine expects (Drizzle camelCase)
  const rules = ruleRes.rows.map(r => ({
    id: Number(r[0]),
    name: String(r[1]),
    priority: Number(r[2]),
    conditions: String(r[3]),
    actionLabel: String(r[4]),
    actionType: String(r[5]),
    isActive: Number(r[6]),
    is_active: Number(r[6]),
  }))

  // Sync rows do not repeat their own wallet name. Supply it as destination
  // context for deposits, so wallet-scoped rules remain strict without needing
  // duplicate denormalized data in every transaction.
  const ruleCandidates = txRes.rows.map(tx => ({
    ...tx,
    wallet_dest_name: tx.wallet_dest_name ?? walletName,
  }))
  const labelMap = applyRulesToIds(ruleCandidates as unknown as Array<Record<string, unknown>>, rules as unknown as Parameters<typeof applyRulesToIds>[1], { onlyUnlabeled: false })
  if (!labelMap.size) return 0

  // Enforce maxEur caps. Rules don't store maxEur in DB; we re-derive from
  // the canonical definitions so a synced tx above the cap is left alone.
  const { CANONICAL_CASHBACK_RULES } = await import('@/lib/cashback-rules')
  const capsByName = new Map<string, number>()
  for (const r of CANONICAL_CASHBACK_RULES) {
    if (r.maxEur != null) capsByName.set(r.name, r.maxEur)
  }

  let applied = 0
  for (const [txId, label] of labelMap.entries()) {
    const txRow = txRes.rows.find(r => Number(r.id) === txId)
    if (!txRow) continue
    const parsedRules = (rules as unknown as Rule[])
      .map(parseRule)
      .filter(r => isRuleActive(r as unknown as { isActive?: number; is_active?: number }))
      .sort((a, b) => b.priority - a.priority)
    const tx = {
      id: txId,
      type: String(txRow.type ?? ''),
      label: (txRow.label as string | null) ?? null,
      description: (txRow.description as string | null) ?? null,
      sentCurrency: (txRow.sent_currency as string | null) ?? null,
      receivedCurrency: (txRow.received_currency as string | null) ?? null,
      sentValueEur: txRow.sent_value_eur != null ? Number(txRow.sent_value_eur) : null,
      receivedValueEur: txRow.received_value_eur != null ? Number(txRow.received_value_eur) : null,
      pnlRealized: txRow.pnl_realized != null ? Number(txRow.pnl_realized) : null,
      netValue: txRow.net_value != null ? Number(txRow.net_value) : null,
      txHash: (txRow.tx_hash as string | null) ?? null,
      walletSourceName: (txRow.wallet_source_name as string | null) ?? null,
      walletDestName: (txRow.wallet_dest_name as string | null) ?? walletName,
    }
    const { matchesRule } = await import('@/lib/rules-engine')
    const matched = parsedRules.find(r => matchesRule(tx as unknown as Transaction, r))
    if (!matched) continue
    const cap = capsByName.get(matched.name)
    if (cap != null) {
      const eur = tx.receivedValueEur ?? tx.netValue ?? 0
      if (eur > cap) continue // over cap: leave it unlabeled
    }
    await client.execute({ sql: 'UPDATE transactions SET label = ? WHERE id = ?', args: [label, txId] })
    applied++
  }
  return applied
}
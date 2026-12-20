import { NextRequest, NextResponse } from 'next/server'
import { client, initDb } from '@/lib/db'
import { requireUserOr401 } from '@/lib/api-auth'
import { parseFiscalYear } from '@/lib/tax-policy'
import { portfolioTodayRome } from '@/lib/portfolio-date.mjs'
import {
  ASSISTANT_DISCLAIMER_IT,
  DEFAULT_SUGGESTIONS_IT,
  buildContextSummary,
  buildWelcomeMessage,
  collectAssistantContext,
  detectAssistantProvider,
  runTaxAssistant,
} from '@/lib/tax-assistant.mjs'

async function queryAll(sql: string, args: unknown[] = []) {
  const res = await client.execute({ sql, args: args as (string | number | null)[] })
  return res.rows as Record<string, unknown>[]
}

function resolveYear(raw: unknown): number | null {
  if (raw == null || raw === '') return Number(portfolioTodayRome().slice(0, 4))
  return parseFiscalYear(String(raw))
}

export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) {
    return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  }
  const year = resolveYear(req.nextUrl.searchParams.get('year'))
  if (year == null) {
    return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  }

  await initDb()
  const context = await collectAssistantContext(queryAll, user.id, year)
  const provider = detectAssistantProvider(process.env)

  return NextResponse.json({
    mode: provider.mode,
    providerLabel: provider.providerLabel,
    year: context.year,
    welcome: buildWelcomeMessage(context, provider),
    suggestions: DEFAULT_SUGGESTIONS_IT,
    contextSummary: buildContextSummary(context),
    disclaimer: ASSISTANT_DISCLAIMER_IT,
  })
}

export async function POST(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) {
    return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  }

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Richiesta JSON non valida' }, { status: 400 })
  }

  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (!message) {
    return NextResponse.json({ error: 'Inserisci una domanda' }, { status: 400 })
  }
  if (message.length > 1500) {
    return NextResponse.json({ error: 'Messaggio troppo lungo (max 1500 caratteri)' }, { status: 400 })
  }

  const year = resolveYear(body.year)
  if (year == null) {
    return NextResponse.json({ error: 'Anno fiscale non valido' }, { status: 400 })
  }

  const history = Array.isArray(body.history)
    ? body.history
        .filter((m): m is { role: 'user' | 'assistant'; content: string } =>
          Boolean(m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'),
        )
    : []

  await initDb()
  const result = await runTaxAssistant({
    message,
    history,
    year,
    queryAll,
    userId: user.id,
    env: process.env,
  })

  return NextResponse.json(result)
}

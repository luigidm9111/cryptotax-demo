'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import Link from 'next/link'

type ChatRole = 'user' | 'assistant'

interface ChatMessage {
  id: string
  role: ChatRole
  content: string
  mode?: 'local-demo' | 'llm'
  notice?: string
  suggestions?: string[]
  ts: string
}

interface ContextSummary {
  year: number
  availableYears: number[]
  walletCount: number
  txCount: number
  yearTxCount: number
  portfolioTotalEur: number
  unrealizedEur: number | null
  imponibileEur: number
  impostaQuadroTEur: number
  impostaQuadroWEur: number | null
  minusDisponibiliEur: number
  openChecks: number
  integrityStatus: string
}

interface AssistantMeta {
  mode: 'local-demo' | 'llm'
  providerLabel: string
  year: number
  welcome: string
  suggestions: string[]
  contextSummary: ContextSummary
  disclaimer: string
}

const DEFAULT_PROMPTS = [
  'Riassumi Quadro T e W',
  'Quali anomalie devo correggere?',
  'Analizza le minusvalenze',
  'Riepilogo wallet e PnL',
]

const STORAGE_KEY_PREFIX = 'cryptotax_ai_chat_v1_'

const fmtEur = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return 'n.d.'
  return new Intl.NumberFormat('it-IT', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n)
}

function renderInline(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g
  let last = 0
  let match: RegExpExecArray | null
  let key = 0
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) tokens.push(text.slice(last, match.index))
    const chunk = match[0]
    if (chunk.startsWith('**') && chunk.endsWith('**')) {
      tokens.push(<strong key={key++} className="font-semibold text-white">{chunk.slice(2, -2)}</strong>)
    } else if (chunk.startsWith('`') && chunk.endsWith('`')) {
      const codeText = chunk.slice(1, -1)
      const isRoute = /^\/(dashboard|transactions|rules|import|wallets|anomalie|tax-report|impostazioni|assistant)$/.test(codeText)
      if (isRoute) {
        tokens.push(
          <Link
            key={key++}
            href={codeText}
            className="rounded bg-[#0a84ff]/15 px-1.5 py-0.5 font-mono text-[12px] text-[#60a5fa] hover:underline"
          >
            {codeText}
          </Link>,
        )
      } else {
        tokens.push(
          <code key={key++} className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[12px] text-[#e5e5ea]">
            {codeText}
          </code>,
        )
      }
    } else if (chunk.startsWith('*') && chunk.endsWith('*')) {
      tokens.push(<em key={key++} className="italic text-[#d1d1d6]">{chunk.slice(1, -1)}</em>)
    }
    last = match.index + chunk.length
  }
  if (last < text.length) tokens.push(text.slice(last))
  return tokens
}

function FormattedMarkdown({ content }: { content: string }) {
  const lines = content.split('\n')
  const blocks: React.ReactNode[] = []
  let listItems: string[] = []
  let listType: 'ul' | 'ol' | null = null
  let bKey = 0

  const flushList = () => {
    if (!listItems.length) return
    if (listType === 'ol') {
      blocks.push(
        <ol key={bKey++} className="my-1.5 list-decimal space-y-1 pl-5 text-[14px] leading-relaxed text-[#e5e5ea]">
          {listItems.map((item, idx) => <li key={idx}>{renderInline(item)}</li>)}
        </ol>,
      )
    } else {
      blocks.push(
        <ul key={bKey++} className="my-1.5 list-disc space-y-1 pl-5 text-[14px] leading-relaxed text-[#e5e5ea]">
          {listItems.map((item, idx) => <li key={idx}>{renderInline(item)}</li>)}
        </ul>,
      )
    }
    listItems = []
    listType = null
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      flushList()
      continue
    }
    if (line.startsWith('### ') || line.startsWith('## ')) {
      flushList()
      const title = line.replace(/^#{2,3}\s+/, '')
      blocks.push(
        <h4 key={bKey++} className="mt-1 mb-1.5 text-[15px] font-semibold tracking-tight text-white">
          {renderInline(title)}
        </h4>,
      )
      continue
    }
    if (/^[-•]\s+/.test(line)) {
      if (listType && listType !== 'ul') flushList()
      listType = 'ul'
      listItems.push(line.replace(/^[-•]\s+/, ''))
      continue
    }
    if (/^\d+\.\s+/.test(line)) {
      if (listType && listType !== 'ol') flushList()
      listType = 'ol'
      listItems.push(line.replace(/^\d+\.\s+/, ''))
      continue
    }
    flushList()
    blocks.push(
      <p key={bKey++} className="my-1 text-[14px] leading-relaxed text-[#e5e5ea]">
        {renderInline(line)}
      </p>,
    )
  }
  flushList()

  return <div className="space-y-0.5">{blocks}</div>
}

export default function TaxAssistant({
  variant = 'page',
  onClose,
}: {
  variant?: 'page' | 'drawer'
  onClose?: () => void
}) {
  const [year, setYear] = useState<number>(2026)
  const [meta, setMeta] = useState<AssistantMeta | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [booting, setBooting] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const storageKey = `${STORAGE_KEY_PREFIX}${year}`

  const loadMeta = useCallback(async (targetYear: number, resetMessages = false) => {
    setBooting(true)
    setError(null)
    try {
      const resp = await fetch(`/api/assistant?year=${targetYear}`, { cache: 'no-store' })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const data: AssistantMeta = await resp.json()
      setMeta(data)

      const key = `${STORAGE_KEY_PREFIX}${targetYear}`
      let restored: ChatMessage[] = []
      if (!resetMessages) {
        try {
          const raw = window.sessionStorage.getItem(key)
          if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed) && parsed.length > 0) restored = parsed
          }
        } catch { /* ignore storage errors */ }
      }

      if (restored.length > 0) {
        setMessages(restored)
      } else {
        setMessages([
          {
            id: `welcome-${targetYear}`,
            role: 'assistant',
            content: data.welcome,
            mode: data.mode,
            suggestions: data.suggestions,
            ts: new Date().toISOString(),
          },
        ])
      }
    } catch {
      setError('Impossibile caricare il contesto fiscale dal database.')
    } finally {
      setBooting(false)
    }
  }, [])

  useEffect(() => {
    void loadMeta(year)
  }, [year, loadMeta])

  useEffect(() => {
    if (!messages.length) return
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(messages.slice(-24)))
    } catch { /* ignore */ }
  }, [messages, storageKey])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, loading])

  const sendMessage = useCallback(async (rawText: string) => {
    const text = rawText.trim()
    if (!text || loading) return
    setError(null)
    setInput('')

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      ts: new Date().toISOString(),
    }
    const historyPayload = messages
      .filter((m) => !m.id.startsWith('welcome-'))
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }))

    setMessages((prev) => [...prev, userMsg])
    setLoading(true)

    try {
      const resp = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, year, history: historyPayload }),
      })
      const data = await resp.json()
      if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`)

      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: data.reply,
        mode: data.mode,
        notice: data.notice,
        suggestions: Array.isArray(data.suggestions) ? data.suggestions : DEFAULT_PROMPTS,
        ts: new Date().toISOString(),
      }
      setMessages((prev) => [...prev, assistantMsg])
      if (data.contextSummary && meta) {
        setMeta({
          ...meta,
          mode: data.mode ?? meta.mode,
          providerLabel: data.providerLabel ?? meta.providerLabel,
          contextSummary: data.contextSummary,
        })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Errore durante la richiesta.')
    } finally {
      setLoading(false)
      inputRef.current?.focus()
    }
  }, [loading, messages, meta, year])

  const handleReset = () => {
    try { window.sessionStorage.removeItem(storageKey) } catch { /* ignore */ }
    void loadMeta(year, true)
  }

  const handleCopy = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.content)
      setCopiedId(msg.id)
      setTimeout(() => setCopiedId((prev) => (prev === msg.id ? null : prev)), 1800)
    } catch { /* ignore */ }
  }

  const modeBadge = meta?.mode === 'llm'
    ? { label: meta.providerLabel || 'LLM collegato', cls: 'border-[#30d158]/35 bg-[#30d158]/15 text-[#30d158]' }
    : { label: meta?.providerLabel || 'Modalità demo locale (dati DB)', cls: 'border-[#0a84ff]/35 bg-[#0a84ff]/15 text-[#60a5fa]' }

  const summary = meta?.contextSummary
  const latestSuggestions = [...messages].reverse().find((m) => m.role === 'assistant' && m.suggestions?.length)?.suggestions ?? DEFAULT_PROMPTS
  const years = summary?.availableYears?.length ? summary.availableYears : [2024, 2025, 2026]
  const isDrawer = variant === 'drawer'

  const chatCard = (
    <div
      className={`flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#161b27] ${
        isDrawer ? 'h-full rounded-none border-0 sm:rounded-2xl sm:border' : 'h-[calc(100dvh-7.5rem)] min-h-[620px]'
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#0a84ff] to-[#5e5ce6] text-base font-bold text-white shadow-lg shadow-[#0a84ff]/20">
            ✦
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-[16px] font-semibold tracking-tight text-white">
                AI Tax Assistant
              </h2>
              <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${modeBadge.cls}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${meta?.mode === 'llm' ? 'bg-[#30d158]' : 'bg-[#0a84ff]'}`} />
                {modeBadge.label}
              </span>
            </div>
            <p className="truncate text-[12px] text-[#8e8e93]">
              {summary
                ? `${summary.walletCount} wallet · ${summary.txCount} transazioni · ${summary.openChecks} verifiche aperte`
                : 'Connesso al database SQLite demo'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="Anno fiscale"
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            className="rounded-lg border border-white/10 bg-[#0f1117] px-2.5 py-1.5 text-[13px] font-medium text-white outline-none focus:border-[#0a84ff]"
          >
            {years.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleReset}
            className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[12px] font-medium text-[#cbd5e1] transition-colors hover:bg-white/10 hover:text-white"
            title="Nuova conversazione"
          >
            Nuova chat
          </button>
          {isDrawer && (
            <>
              <Link
                href="/assistant"
                onClick={onClose}
                className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[12px] font-medium text-[#60a5fa] transition-colors hover:bg-white/10"
              >
                Espandi
              </Link>
              <button
                type="button"
                onClick={onClose}
                aria-label="Chiudi chat AI"
                className="rounded-lg px-2 py-1 text-lg leading-none text-[#8e8e93] hover:bg-white/10 hover:text-white"
              >
                ×
              </button>
            </>
          )}
        </div>
      </div>

      {/* Quick prompt chips strip */}
      <div className="flex items-center gap-2 overflow-x-auto border-b border-white/[0.06] bg-black/20 px-4 py-2.5 sm:px-5">
        {DEFAULT_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            disabled={loading || booting}
            onClick={() => void sendMessage(prompt)}
            className="flex-shrink-0 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1.5 text-[12px] font-medium text-[#e5e5ea] transition-colors hover:border-[#0a84ff]/50 hover:bg-[#0a84ff]/15 hover:text-white disabled:opacity-40"
          >
            {prompt}
          </button>
        ))}
      </div>

      {/* Transcript */}
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
        {booting && messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-[#8e8e93]">
            Caricamento contesto fiscale dal database…
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[90%] rounded-2xl px-4 py-3 sm:max-w-[82%] ${
                  msg.role === 'user'
                    ? 'rounded-br-sm bg-[#0a84ff] text-[14px] leading-relaxed text-white shadow-sm'
                    : 'rounded-bl-sm border border-white/10 bg-[#0f1117]/80 text-[#e5e5ea]'
                }`}
              >
                {msg.role === 'assistant' ? (
                  <>
                    {msg.notice && (
                      <div className="mb-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[12px] text-amber-200">
                        {msg.notice}
                      </div>
                    )}
                    <FormattedMarkdown content={msg.content} />
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2">
                      <span className="text-[11px] text-[#8e8e93]">
                        {msg.mode === 'llm' ? 'Generato via LLM' : 'Calcolato localmente dai dati DB'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy(msg)}
                        className="text-[11px] font-medium text-[#8e8e93] transition-colors hover:text-white"
                      >
                        {copiedId === msg.id ? 'Copiato' : 'Copia'}
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                )}
              </div>
            </div>
          ))
        )}

        {loading && (
          <div className="flex justify-start">
            <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-sm border border-white/10 bg-[#0f1117]/80 px-4 py-3 text-[13px] text-[#8e8e93]">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#0a84ff]" />
              Analisi dei dati fiscali {year}…
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-[#ff453a]/40 bg-[#ff453a]/10 px-3.5 py-2.5 text-[13px] text-[#ff453a]">
            {error}
          </div>
        )}

        <div ref={endRef} />
      </div>

      {/* Follow-up suggestions */}
      {!loading && messages.length > 1 && latestSuggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] bg-black/10 px-4 py-2 sm:px-5">
          <span className="mr-1 text-[11px] text-[#8e8e93]">Prossime domande:</span>
          {latestSuggestions.slice(0, 3).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => void sendMessage(s)}
              className="rounded-full border border-[#0a84ff]/30 bg-[#0a84ff]/10 px-2.5 py-1 text-[11.5px] font-medium text-[#60a5fa] transition-colors hover:bg-[#0a84ff]/20 hover:text-white"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void sendMessage(input)
        }}
        className="border-t border-white/10 bg-black/25 p-3 sm:px-5 sm:py-3.5"
      >
        <div className="flex items-end gap-2.5">
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void sendMessage(input)
              }
            }}
            placeholder={`Chiedi qualcosa sui tuoi numeri ${year} (es. “Quali anomalie devo correggere?”)`}
            className="max-h-28 min-h-[44px] flex-1 resize-none rounded-xl border border-white/10 bg-[#1c1c1e] px-3.5 py-2.5 text-[14px] text-white placeholder:text-[#8e8e93] outline-none focus:border-[#0a84ff]"
          />
          <button
            type="submit"
            disabled={loading || booting || !input.trim()}
            className="ios-btn ios-btn-filled h-[44px] px-5 text-[14px] whitespace-nowrap"
          >
            Invia
          </button>
        </div>
        <p className="mt-2 text-center text-[11px] text-[#8e8e93]">
          Non costituisce consulenza fiscale. I numeri provengono dal database SQLite demo locale dell’utente.
        </p>
      </form>
    </div>
  )

  if (isDrawer) return chatCard

  return (
    <div className="mx-auto max-w-[1320px] space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">AI Tax Assistant</h1>
          <p className="mt-0.5 text-[13px] text-[#8e8e93]">
            Discuti i tuoi numeri in linguaggio naturale, individua anomalie e prepara la revisione fiscale più velocemente.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/tax-report" className="ios-btn ios-btn-tinted ios-btn-sm">
            Apri Report Fiscale
          </Link>
          <Link href="/anomalie" className="ios-btn ios-btn-gray ios-btn-sm">
            Controlla Anomalie
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[290px_1fr]">
        {/* Left live DB context panel */}
        <aside className="hidden flex-col gap-3 lg:flex">
          <section className="rounded-2xl border border-white/10 bg-[#161b27] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[13px] font-semibold uppercase tracking-wider text-[#8e8e93]">
                Contesto DB {year}
              </h3>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  summary?.integrityStatus === 'complete'
                    ? 'bg-[#30d158]/15 text-[#30d158]'
                    : 'bg-amber-400/15 text-amber-300'
                }`}
              >
                {summary?.integrityStatus || 'sync'}
              </span>
            </div>

            <div className="space-y-2.5 text-[13px]">
              <div className="rounded-xl border border-white/[0.06] bg-black/25 p-3">
                <div className="text-[11px] text-[#8e8e93]">Portafoglio stimato</div>
                <div className="mt-0.5 text-lg font-semibold text-white">
                  {fmtEur(summary?.portfolioTotalEur)}
                </div>
                {summary?.unrealizedEur != null && (
                  <div className={`text-[11.5px] ${summary.unrealizedEur >= 0 ? 'text-[#30d158]' : 'text-[#ff453a]'}`}>
                    Non realizzato: {summary.unrealizedEur >= 0 ? '+' : ''}{fmtEur(summary.unrealizedEur)}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl border border-white/[0.06] bg-black/25 p-2.5">
                  <div className="text-[11px] text-[#8e8e93]">Quadro T (stima)</div>
                  <div className="mt-0.5 font-semibold text-white">{fmtEur(summary?.impostaQuadroTEur)}</div>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-black/25 p-2.5">
                  <div className="text-[11px] text-[#8e8e93]">Quadro W (2‰)</div>
                  <div className="mt-0.5 font-semibold text-white">{fmtEur(summary?.impostaQuadroWEur)}</div>
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-black/25 p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[#8e8e93]">Minus pregresse</span>
                  <span className="font-medium text-white">{fmtEur(summary?.minusDisponibiliEur)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8e8e93]">Imponibile stimato</span>
                  <span className="font-medium text-white">{fmtEur(summary?.imponibileEur)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8e8e93]">Verifiche aperte</span>
                  <span className={`font-semibold ${(summary?.openChecks ?? 0) > 0 ? 'text-amber-300' : 'text-[#30d158]'}`}>
                    {summary?.openChecks ?? 0}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8e8e93]">Wallet / Tx totali</span>
                  <span className="font-medium text-white">
                    {summary ? `${summary.walletCount} / ${summary.txCount}` : '—'}
                  </span>
                </div>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-white/10 bg-[#161b27] p-4 space-y-2.5">
            <h3 className="text-[13px] font-semibold uppercase tracking-wider text-[#8e8e93]">
              Domande rapide
            </h3>
            <div className="flex flex-col gap-1.5">
              {[
                'Riassumi Quadro T e W',
                'Quali anomalie devo correggere?',
                'Analizza le minusvalenze',
                'Riepilogo wallet e PnL',
                'Mostra le ultime operazioni',
                'Spiegami L. 199/2025 e aliquota 33% / 26%',
              ].map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={loading || booting}
                  onClick={() => void sendMessage(q)}
                  className="rounded-xl border border-white/[0.06] bg-white/[0.04] px-3 py-2 text-left text-[12.5px] text-[#e5e5ea] transition-colors hover:border-[#0a84ff]/40 hover:bg-[#0a84ff]/10 hover:text-white disabled:opacity-40"
                >
                  {q}
                </button>
              ))}
            </div>
          </section>
        </aside>

        {/* Main chat panel */}
        {chatCard}
      </div>
    </div>
  )
}

export function TaxAssistantLauncher() {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    setOpen(false)
  }, [pathname])

  if (pathname === '/assistant') return null

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Apri AI Tax Assistant"
        className="fixed bottom-[calc(var(--nav)+var(--sab)+14px)] right-4 z-40 inline-flex items-center gap-2 rounded-full border border-[#0a84ff]/50 bg-gradient-to-r from-[#0a84ff] to-[#4f46e5] px-4 py-2.5 text-[13px] font-semibold text-white shadow-xl shadow-[#0a84ff]/25 transition-transform hover:scale-[1.03] active:scale-[0.97] md:bottom-6 md:right-6"
      >
        <span className="text-[14px] leading-none">✦</span>
        <span>AI Copilot</span>
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="absolute inset-0 bg-black/55 backdrop-blur-sm"
            onClick={() => setOpen(false)}
          />
          <div className="relative z-10 h-full w-full max-w-[540px] p-0 sm:p-3">
            <TaxAssistant variant="drawer" onClose={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  )
}

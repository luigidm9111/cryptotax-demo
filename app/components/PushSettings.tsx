'use client'
import { useEffect, useState } from 'react'

function toKey(base64: string) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4)
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, c => c.charCodeAt(0))
}

type State = 'checking' | 'unsupported' | 'need-install' | 'off' | 'on' | 'denied' | 'unconfigured'

export default function PushSettings() {
  const [state, setState] = useState<State>('checking')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [hours, setHours] = useState(4)
  const [newsOn, setNewsOn] = useState(true)

  async function refresh() {
    const ios = /iPhone|iPad/.test(navigator.userAgent)
    const standalone = (navigator as unknown as { standalone?: boolean }).standalone || matchMedia('(display-mode:standalone)').matches
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) { setState(ios && !standalone ? 'need-install' : 'unsupported'); return }
    const cfg = await fetch('/api/trading/push', { cache: 'no-store' }).then(r => r.json()).catch(() => null)
    if (!cfg?.configured) { setState('unconfigured'); return }
    if (Notification.permission === 'denied') { setState('denied'); return }
    const reg = await navigator.serviceWorker.ready
    const sub = await reg.pushManager.getSubscription()
    setState(sub && cfg.endpoints?.includes(sub.endpoint) ? 'on' : 'off')
  }

  useEffect(() => {
    refresh().catch(() => setState('unsupported'))
    fetch('/api/trading/prefs', { cache: 'no-store' }).then(r => r.json()).then(j => { setHours(j.prefs?.news_interval_hours ?? 4); setNewsOn(j.prefs?.news_enabled !== false) }).catch(() => {})
  }, [])

  async function enable() {
    setBusy(true); setMsg('')
    try {
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') { setState('denied'); return }
      const cfg = await fetch('/api/trading/push', { cache: 'no-store' }).then(r => r.json())
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(cfg.publicKey) })
      const res = await fetch('/api/trading/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub.toJSON()) })
      if (!res.ok) throw new Error('Iscrizione rifiutata dal server')
      setState('on')
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Errore') } finally { setBusy(false) }
  }

  async function disable() {
    setBusy(true); setMsg('')
    try {
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.getSubscription()
      if (sub) {
        await fetch('/api/trading/push', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) })
        await sub.unsubscribe()
      }
      setState('off')
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Errore') } finally { setBusy(false) }
  }

  async function test() {
    setBusy(true); setMsg('')
    try {
      const res = await fetch('/api/trading/push/test', { method: 'POST' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Errore')
      setMsg(json.results.map((r: { host: string; status: number }) => `${r.host}: ${r.status}`).join(' · '))
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Errore') } finally { setBusy(false) }
  }

  async function savePrefs(next: { news_interval_hours?: number; news_enabled?: boolean }) {
    const res = await fetch('/api/trading/prefs', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setMsg(json.error || 'Errore'); return }
    setHours(json.prefs.news_interval_hours); setNewsOn(json.prefs.news_enabled)
  }

  const label: Record<State, string> = {
    checking: 'Controllo…', unsupported: 'Questo browser non supporta le notifiche.',
    'need-install': 'Su iPhone aggiungi prima l\'app alla schermata Home (Condividi → Aggiungi a Home), poi riaprila da li.',
    off: 'Notifiche spente su questo dispositivo.', on: 'Notifiche attive su questo dispositivo.',
    denied: 'Notifiche bloccate: riattivale dalle impostazioni del telefono.', unconfigured: 'Notifiche non ancora configurate sul server.',
  }
  const btn = 'ios-btn'
  return (
    <section className="bg-[#161b27] border border-[#252d3d] rounded-xl p-4 space-y-3">
      <h2 className="text-xl font-semibold text-white">Notifiche posizioni</h2>
      <p className="text-sm text-[#94a3b8]">Avvisi quando un livello scatta o ci si avvicina, e notizie che cambiano il quadro. Solo avvisi: nessun ordine.</p>
      <div className="text-sm text-[#cbd5e1]">{label[state]}</div>
      <div className="flex flex-wrap gap-2">
        {state === 'off' && <button type="button" disabled={busy} onClick={enable} className={`${btn} ios-btn-filled`}>Attiva notifiche</button>}
        {state === 'on' && <button type="button" disabled={busy} onClick={test} className={`${btn} ios-btn-filled`}>Invia prova</button>}
        {state === 'on' && <button type="button" disabled={busy} onClick={disable} className={`${btn} ios-btn-gray`}>Disattiva</button>}
      </div>
      <div className="flex items-center gap-3 text-sm text-[#cbd5e1] pt-1">
        <label className="flex items-center gap-3 min-h-[44px]"><input type="checkbox" className="ios-switch" checked={newsOn} onChange={e => savePrefs({ news_enabled: e.target.checked })} /> Notizie ogni</label>
        <select value={hours} onChange={e => savePrefs({ news_interval_hours: Number(e.target.value) })} className="ios-field bg-[#1e2535] border border-[#252d3d] rounded-lg px-3 py-1 text-white">
          {[1, 2, 4, 6, 8, 12, 24].map(h => <option key={h} value={h}>{h} {h === 1 ? 'ora' : 'ore'}</option>)}
        </select>
      </div>
      {msg && <div className="text-xs text-[#94a3b8] break-words">{msg}</div>}
    </section>
  )
}

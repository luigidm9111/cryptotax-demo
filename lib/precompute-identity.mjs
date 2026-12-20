import { portfolioTodayRome } from './portfolio-date.mjs'
import { validateOptions } from './precompute-options.mjs'
// Stable tenant-local identity. Unknown options are retained rather than silently
// conflating fiscal or historical variants. No historical combination is invented.
export function derivedIdentity(view, params = new URLSearchParams(), now = new Date()) {
  validateOptions(view,params)
  const today = portfolioTodayRome(now)
  const options = Object.fromEntries(params)
  if (['dashboard','portfolio','portfolio-by-wallet'].includes(view)) {
    if (view === 'dashboard') options.year ??= today.slice(0,4)
    options.date ??= view === 'dashboard' && options.year !== today.slice(0,4) ? `${options.year}-12-31` : today
    if (view === 'portfolio' && !options.includeSpam) options.includeSpam = '0'
  }
  if (view.startsWith('chart-') || view === 'tax-report' || view === 'tax-pdf' || view === 'tax-xlsx') options.year ??= today.slice(0,4)
  if (view === 'pnl-history') { options.year ??= '2025'; options.granularity ??= 'month' }
  const sorted = Object.fromEntries(Object.entries(options).sort(([a],[b]) => a.localeCompare(b)))
  const rolling = ['dashboard','portfolio','portfolio-by-wallet'].includes(view) && sorted.date === today
  const familyOptions = { ...sorted }
  if (rolling) delete familyOptions.date
  return { view, options: sorted, key: JSON.stringify([view,sorted]), family: JSON.stringify([view,familyOptions]), rolling }
}

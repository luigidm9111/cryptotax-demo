export function matchAction(match) {
  return match.crossCurrency ? 'exchange' : 'transfer'
}

export function manualActionAllowed(action, match) {
  if (action === 'mark_transfer') return !match.crossCurrency
  if (action === 'mark_exchange') return match.crossCurrency
  return true
}

export function shouldAutoApply(match, opts = {}) {
  if (match.crossCurrency) return false
  return match.confidence === 'high'
}

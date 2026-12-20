export function withCurrentWalletValue(history, today, currentValueEur) {
  if (!Number.isFinite(currentValueEur)) return history
  const current = { date: today, valueEur: currentValueEur }
  const todayIndex = history.findIndex(point => point.date === today)
  if (todayIndex === -1) return [...history, current]
  return history.map((point, index) => index === todayIndex ? current : point)
}

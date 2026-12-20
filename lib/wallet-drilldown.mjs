export function nextWalletSelection(selectedWalletId, clickedWalletId) {
  return selectedWalletId === clickedWalletId ? null : clickedWalletId
}

export function prepareWalletHoldings(holdings) {
  return [...holdings]
    .filter(holding => Number(holding.qty) > 0)
    .sort((a, b) => Number(b.valueEur) - Number(a.valueEur))
}

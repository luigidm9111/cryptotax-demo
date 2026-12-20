import type { IntegrityStatus } from './tax-integrity'

export interface PortfolioAssetInput {
  currency: string
  qty: number
}

export interface PortfolioPriceEvidence {
  price: number
  source: string
  timestamp?: string
}

export interface ValuedPortfolioHolding {
  currency: string
  qty: number
  price: number | null
  valueEur: number | null
  priceSource: string
  priceTimestamp?: string
}

export interface PortfolioValuation {
  total: number | null
  observedTotal: number
  status: IntegrityStatus
  holdings: ValuedPortfolioHolding[]
  missingPrices: string[]
}

export function assessPortfolioValuation(
  assets: readonly PortfolioAssetInput[],
  prices: Readonly<Record<string, PortfolioPriceEvidence | undefined>>,
): PortfolioValuation {
  const holdings = assets.map(asset => {
    const evidence = prices[asset.currency]
    const validQuantity = Number.isFinite(asset.qty)
    const price = evidence && Number.isFinite(evidence.price) && evidence.price > 0 ? evidence.price : null
    return {
      currency: asset.currency,
      qty: asset.qty,
      price,
      valueEur: price === null || !validQuantity ? null : asset.qty * price,
      priceSource: !validQuantity ? 'invalid_quantity' : price === null ? 'unavailable' : evidence!.source,
      ...(evidence?.timestamp ? { priceTimestamp: evidence.timestamp } : {}),
    }
  })
  const missingPrices = holdings.filter(holding => holding.valueEur === null).map(holding => holding.currency)
  const observedTotal = holdings.reduce((total, holding) => total + (holding.valueEur ?? 0), 0)
  const status: IntegrityStatus = missingPrices.length === 0
    ? 'complete'
    : missingPrices.length === holdings.length ? 'unavailable' : 'partial'
  return {
    total: status === 'complete' ? Math.round(observedTotal * 100) / 100 : null,
    observedTotal: Math.round(observedTotal * 100) / 100,
    status,
    holdings,
    missingPrices,
  }
}

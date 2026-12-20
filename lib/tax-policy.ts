export const FISCAL_YEAR_MIN = 2020
export const FISCAL_YEAR_MAX = 2100

export interface FiscalYearBounds {
  start: string
  endExclusive: string
}

export function fiscalYearBounds(year: number): FiscalYearBounds {
  if (!Number.isInteger(year) || year < FISCAL_YEAR_MIN || year > FISCAL_YEAR_MAX) {
    throw new RangeError('Anno fiscale non valido')
  }
  return {
    start: `${year}-01-01`,
    endExclusive: `${year + 1}-01-01`,
  }
}

export function parseFiscalYear(raw: string | null | undefined): number | null {
  if (!raw || !/^\d{4}$/.test(raw)) return null
  const year = Number(raw)
  return Number.isInteger(year) && year >= FISCAL_YEAR_MIN && year <= FISCAL_YEAR_MAX ? year : null
}

export type TaxPolicyStatus = 'configured' | 'estimate' | 'unsupported'
export type AssetQualification = 'unqualified' | 'ordinary_crypto' | 'qualified_eur_emoney'

export interface TaxPolicy {
  year: number
  /** Null for an aggregate portfolio whose assets were not qualified. */
  capitalGainsRate: number | null
  ordinaryCapitalGainsRate: number
  qualifiedEurEmoneyRate: number
  assetQualification: AssetQualification
  capitalGainsStatus: TaxPolicyStatus
  incomeTreatment: TaxPolicyStatus
  patrimonyRate: number
  patrimonyStatus: TaxPolicyStatus
  threshold: number
  thresholdStatus: 'legacy' | 'eliminated'
  version: string
}

// These values encode the application's conservative policy matrix, not a
// legal opinion. From the 2026 model (period 2025) the ordinary reference is
// 26% for 2025; from 2026 ordinary crypto is 33%. The 26% treatment after
// 2025 is restricted to qualifying EUR-denominated MiCA e-money tokens whose
// reserves are fully EUR. An unqualified multi-asset aggregate is unsupported.
function ordinaryRateForYear(year: number): number {
  return year >= 2026 ? 0.33 : 0.26
}

export function getTaxPolicy(
  year: number,
  assetQualification: AssetQualification = 'unqualified',
): TaxPolicy {
  fiscalYearBounds(year)
  const ordinaryCapitalGainsRate = ordinaryRateForYear(year)
  const qualifiedEurEmoneyRate = 0.26
  const capitalGainsRate = assetQualification === 'ordinary_crypto'
    ? ordinaryCapitalGainsRate
    : assetQualification === 'qualified_eur_emoney'
      ? qualifiedEurEmoneyRate
      : null
  const capitalGainsStatus: TaxPolicyStatus = assetQualification === 'unqualified' ? 'unsupported' : 'configured'
  const thresholdStatus = year >= 2025 ? 'eliminated' : 'legacy'
  // Pre-2023: 51,645.69 EUR holding threshold (100M lire). 2023-2024: 2,000 EUR
  // capital-gains exemption (L. 197/2022). 2025+: eliminated (L. 207/2024).
  const threshold = year <= 2022 ? 51645.69 : year <= 2024 ? 2000 : 0

  // Income (cashback/reward/lending) follows the same capital-gains ordinary
  // schedule once the portfolio is qualified. Only an unqualified aggregate
  // leaves income unfathomable.
  const incomeTreatment: TaxPolicyStatus = assetQualification === 'unqualified' ? 'unsupported' : 'configured'

  return {
    year,
    capitalGainsRate,
    ordinaryCapitalGainsRate,
    qualifiedEurEmoneyRate,
    assetQualification,
    capitalGainsStatus,
    incomeTreatment,
    patrimonyRate: 0.002,
    patrimonyStatus: 'estimate',
    threshold,
    thresholdStatus,
    version: 'L.199-2025-art1-c28-model-2026',
  }
}

/** Reference schedule only; callers must qualify assets before applying it. */
export function ordinaryTaxRate(year: number): number {
  return getTaxPolicy(year, 'ordinary_crypto').ordinaryCapitalGainsRate
}

/** @deprecated Use getTaxPolicy(year, qualification) explicitly. */
export function taxRate(year: number): number {
  return ordinaryTaxRate(year)
}

function cents(value) {
  return Math.round((Number(value) || 0) * 100)
}

function euros(valueInCents) {
  return valueInCents / 100
}

export function calculateDeclaredCarryForward(targetYear, annualResults) {
  const target = Number(targetYear)
  let lots = []

  for (const result of [...annualResults].sort((a, b) => a.year - b.year)) {
    const year = Number(result.year)
    // Older lots still matter: they may consume intermediate gains before
    // expiring and thereby preserve newer losses that remain valid.
    if (!Number.isInteger(year) || year >= target) continue

    lots = lots.filter(lot => lot.expiresAfterYear >= year)
    const diff = cents(result.diff)

    if (diff < 0) {
      lots.push({ year, cents: Math.abs(diff), expiresAfterYear: year + 4 })
      continue
    }

    let gain = diff
    for (const lot of lots) {
      if (gain <= 0) break
      const used = Math.min(gain, lot.cents)
      lot.cents -= used
      gain -= used
    }
    lots = lots.filter(lot => lot.cents > 0)
  }

  lots = lots.filter(lot => lot.expiresAfterYear >= target && lot.cents > 0)
  return {
    available: euros(lots.reduce((sum, lot) => sum + lot.cents, 0)),
    sources: lots.map(lot => ({
      year: lot.year,
      amount: euros(lot.cents),
      expiresAfterYear: lot.expiresAfterYear,
    })),
  }
}

export function applyCarryForward(grossResult, availableCarryForward) {
  const gross = cents(grossResult)
  const available = Math.max(0, cents(availableCarryForward))
  const used = gross > 0 ? Math.min(gross, available) : 0
  const taxable = Math.max(0, gross - used)
  const remaining = available - used + (gross < 0 ? Math.abs(gross) : 0)

  return {
    gross: euros(gross),
    available: euros(available),
    used: euros(used),
    taxable: euros(taxable),
    remaining: euros(remaining),
  }
}

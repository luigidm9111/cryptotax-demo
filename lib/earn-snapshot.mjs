export function nextEarnSnapshot({ valueEur, previous, netFundingEur = 0 }) {
  const value = Number(valueEur)
  const funding = Number(netFundingEur)
  if (!Number.isFinite(value) || value < 0 || !Number.isFinite(funding)) throw new Error('Invalid earn snapshot')
  const principalEur = previous ? Math.max(0, Number(previous.principalEur) + funding) : value
  return {
    principalEur: Math.round(principalEur * 1e8) / 1e8,
    earnedEur: Math.round(Math.max(0, value - principalEur) * 1e8) / 1e8,
  }
}

// Net capital moved into/out of the Ether.fi euro vault, read from THIS wallet's own EURC flows
// with the vault deposit address (0x0d3f9d9b...). Mint/burn legs and *_value_eur are ignored on
// purpose: weEUR != 1 EUR (share price ~1.02) and the mint+redeem legs sit in the same tx.
// Principal is anchored once to the app's balance/rewards; only these net flows move it afterwards.
export const ETHERFI_VAULT_DEPOSIT = '0x0d3f9d9b'
export const EARN_FUNDING_SQL = `SELECT COALESCE(SUM(CASE
    WHEN lower(t.sent_currency)='eurc' AND lower(COALESCE(t.description,'')) LIKE '%to ${ETHERFI_VAULT_DEPOSIT}%' THEN COALESCE(t.sent_amount,0)
    WHEN lower(t.received_currency)='eurc' AND lower(COALESCE(t.description,'')) LIKE '%from ${ETHERFI_VAULT_DEPOSIT}%' THEN -COALESCE(t.received_amount,0)
    -- weEUR sold to an external address (not the gateway) against EURC from that same address in the same tx = collateral withdrawal
    WHEN lower(t.received_currency)='eurc' AND lower(COALESCE(t.description,'')) LIKE 'eurc from 0x%'
      AND lower(t.description) NOT LIKE '%from 0x01f8cdfb%'
      AND EXISTS (SELECT 1 FROM transactions s WHERE s.wallet_id=t.wallet_id AND s.tx_hash=t.tx_hash AND lower(s.sent_currency)='weeur'
        AND lower(COALESCE(s.description,'')) LIKE 'weeur to 0x%' AND lower(s.description) NOT LIKE '%to 0x01f8cdfb%'
        AND substr(lower(s.description),10,10)=substr(lower(t.description),11,10)) THEN -COALESCE(t.received_amount,0)
    ELSE 0 END), 0)
  FROM transactions t WHERE t.wallet_id=? AND t.date>? AND t.date<=?`

// Yield can never exceed what the vault could plausibly earn: refuse to store an obviously broken split.
export const MAX_PLAUSIBLE_EARN_RATIO = 0.15
export function assertPlausibleEarn({ valueEur, earnedEur }) {
  if (valueEur > 0 && earnedEur / valueEur > MAX_PLAUSIBLE_EARN_RATIO) {
    throw new Error(`Implausible earn split: earned ${earnedEur.toFixed(2)} on value ${valueEur.toFixed(2)}`)
  }
}

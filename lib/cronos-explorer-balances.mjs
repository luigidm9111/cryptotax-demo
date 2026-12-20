const NEXT_DATA_RE = /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i

function normalizedAddress(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function parsedAmount(raw, decimals) {
  const digits = String(raw ?? '')
  if (!/^\d+$/.test(digits) || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error('Cronos explorer amount is malformed')
  }
  const padded = digits.padStart(decimals + 1, '0')
  const whole = decimals ? padded.slice(0, -decimals) : padded
  const fraction = decimals ? padded.slice(-decimals).replace(/0+$/, '') : ''
  const amount = Number(fraction ? `${whole}.${fraction}` : whole)
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Cronos explorer amount is malformed')
  return amount
}

export function parseCronosExplorerBalances(html, expectedAddress) {
  const match = String(html).match(NEXT_DATA_RE)
  if (!match) throw new Error('Cronos explorer response has no __NEXT_DATA__')

  const nextData = JSON.parse(match[1])
  const pageProps = nextData?.props?.pageProps
  const address = nextData?.query?.address
    ?? pageProps?.data?.address?.address
    ?? pageProps?.address?.address
    ?? pageProps?.address
  if (!normalizedAddress(address) || normalizedAddress(address) !== normalizedAddress(expectedAddress)) {
    throw new Error('Cronos explorer address mismatch')
  }

  const tokenTable = pageProps?.scope === 'erc20TokenBalance'
  const tokenBalance = tokenTable ? pageProps.data : pageProps?.data?.tokenBalance ?? pageProps?.tokenBalance
  const tokens = tokenBalance?.result
  if (!Array.isArray(tokens)) throw new Error('Cronos explorer token inventory missing')

  // ponytail: explorer caps inventory at queryLimit; reject truncation rather than claiming coverage.
  const queryLimit = Number(tokenBalance?.metadata?.queryLimit)
  if (Number.isFinite(queryLimit) && tokens.length >= queryLimit) throw new Error('Cronos explorer token inventory reached query limit')
  const pagination = tokenBalance?.pagination
  const totalRecords = Number(pagination?.totalRecord)
  const totalPages = Number(pagination?.totalPage)
  const currentPage = Number(pagination?.currentPage)
  if (!Number.isSafeInteger(totalRecords) || totalRecords < 0
      || !Number.isSafeInteger(totalPages) || totalPages < 0
      || currentPage !== 1 || totalPages > 1 || totalRecords !== tokens.length) {
    throw new Error('Cronos explorer token inventory is paginated')
  }

  const native = pageProps?.data?.nativeTokenBalance?.result
    ?? pageProps?.nativeTokenBalance?.result
    ?? pageProps?.data?.nativeTokenBalance
    ?? pageProps?.nativeTokenBalance

  if (!tokenTable && (!native || typeof native !== 'object')) throw new Error('Cronos explorer native balance missing')
  const balances = []
  if (!tokenTable) {
  const nativeSymbol = String(native.tokenSymbol ?? native.symbol ?? '').trim().toUpperCase()
  if (!nativeSymbol) throw new Error('Cronos explorer native balance malformed')
  const nativeAmount = parsedAmount(native.balance ?? native.value, Number(native.decimals))
  if (nativeAmount > 0) balances.push({ symbol: nativeSymbol, amount: nativeAmount, allowSymbolPrice: true })
  }

  for (const token of tokens) {
    const addressValue = token.tokenAddress ?? token.address
    const symbol = String(token.tokenSymbol ?? token.symbol ?? '').trim().toUpperCase()
    const decimals = Number(token.decimals)
    if (!/^0x[0-9a-fA-F]{40}$/.test(String(addressValue)) || !symbol) {
      throw new Error('Cronos explorer token identity malformed')
    }
    const amount = parsedAmount(token.balance, decimals)
    if (amount > 0) {
      const identity = normalizedAddress(addressValue)
      balances.push({
        symbol,
        snapshotCurrency: `${symbol} [${identity}]`,
        spamIdentity: `cronos: ${symbol} [${identity}]`,
        contractAddress: identity,
        amount,
        allowSymbolPrice: false,
      })
    }
  }

  return balances
}

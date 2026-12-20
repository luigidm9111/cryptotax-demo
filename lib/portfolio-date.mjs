function dateInTimeZone(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${value.year}-${value.month}-${value.day}`
}

export function portfolioTodayRome(now = new Date()) {
  return dateInTimeZone(now, 'Europe/Rome')
}

export function isCurrentPortfolioDate(date, now = new Date()) {
  return date === portfolioTodayRome(now)
}

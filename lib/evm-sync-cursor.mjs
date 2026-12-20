// Cursore del sync EVM (Etherscan V2). Il blocco salvato avanza solo se txlist e tokentx hanno
// risposto davvero: con errore/rate limit il cursore resta dov'era, cosi il tratto viene riletto
// (i duplicati li ferma la deduplica). Con risposta troncata a 10.000 righe si riparte dall'ultimo
// blocco visto (il blocco stesso puo essere incompleto), mai oltre.
export function safeEvmCursor(previous, maxBlock, streams) {
  const prev = Number(previous) || 0
  if (!streams.length || streams.some(s => !s.ok)) return { block: prev, partial: true }
  const truncated = streams.filter(s => s.truncated && s.lastBlock > 0)
  if (truncated.length) return { block: Math.max(prev, Math.min(...truncated.map(s => s.lastBlock)) - 1), partial: true }
  return { block: Math.max(prev, Number(maxBlock) || 0), partial: false }
}

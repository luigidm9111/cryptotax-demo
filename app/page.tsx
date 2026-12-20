import Link from 'next/link'

const FEATURES = [
  { icon: '🔗', title: 'Wallet non-custodial multi-chain', desc: 'Aggiungi i tuoi wallet on-chain e monitorali su Ethereum, Base, Arbitrum, Optimism, Polygon, Scroll, Gnosis, BNB Chain, Avalanche, Celo, Plasma, Linea e altre. Sync automatico dei saldi e delle transazioni.' },
  { icon: '📥', title: 'Import CSV', desc: 'Supporta i 4 parser inclusi: Koinly, Koinly Wallets, Nexo e Nexo Pro. Importazione con deduplica e regole personalizzabili.' },
  { icon: '📊', title: 'Dashboard Live', desc: 'Portfolio unificato in tempo reale tra wallet non-custodial ed exchange: prezzi live, PnL non realizzato, concentrazione e analisi per asset.' },
  { icon: '🧮', title: 'Calcolo Automatico', desc: 'Analisi di guadagni, costi e minusvalenze: i risultati richiedono dati completi e criteri fiscali verificati.' },
  { icon: '📋', title: 'Report Quadro RT', desc: 'Organizza i dati per la verifica fiscale. Riepiloghi ed export non sostituiscono il controllo della dichiarazione.' },
]

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-[#0f1117]">
      {/* Nav */}
      <nav className="flex items-center justify-between px-6 md:px-12 py-5">
        <div className="flex items-center gap-2">
          <span className="text-white font-bold text-xl tracking-tight">Crypto Tax</span>
          <span className="text-[#3b82f6] font-bold text-xl">IT</span>
        </div>
        <div className="flex items-center gap-4">
          <Link href="/login" className="text-[#94a3b8] hover:text-white text-sm transition-colors">
            Accedi
          </Link>
          <Link href="/register" className="bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white text-sm font-medium px-4 py-2 rounded-lg transition-all">
            Registrati
          </Link>
        </div>
      </nav>

      {/* Hero */}
      <section className="flex flex-col items-center text-center px-6 pt-16 pb-24 md:pt-24 md:pb-32">
        <div className="inline-flex items-center gap-2 bg-[#1e2535] border border-[#252d3d] rounded-full px-4 py-1.5 text-xs text-[#94a3b8] mb-6">
          <span className="w-2 h-2 rounded-full bg-[#10b981] animate-pulse" />
          Fatto in Italia, per italiani
        </div>
        <h1 className="text-4xl md:text-6xl font-bold text-white leading-tight max-w-3xl">
          Gestisci il tuo portafoglio crypto,
          <br />
          <span className="bg-gradient-to-r from-blue-400 to-purple-500 bg-clip-text text-transparent">
            prepara dati fiscali verificabili
          </span>
        </h1>
        <p className="mt-6 text-lg text-[#94a3b8] max-w-xl leading-relaxed">
          Un unico posto per monitorare wallet non-custodial multi-chain ed exchange e preparare
          riepiloghi da verificare con il commercialista prima della dichiarazione.
        </p>
        <div className="flex flex-col sm:flex-row items-center gap-3 mt-10">
          <Link href="/register" className="bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white font-semibold px-8 py-3.5 rounded-xl text-base transition-all shadow-lg shadow-blue-600/20">
            Crea Account Locale
          </Link>
          <Link href="/login" className="text-[#94a3b8] hover:text-white text-sm transition-colors px-4 py-3.5">
            Hai gia un account? Accedi
          </Link>
        </div>
        <p className="text-xs text-[#475569] mt-4">Demo locale-first con dataset sintetico e import CSV (Koinly, Koinly Wallets, Nexo, Nexo Pro).</p>
      </section>

      {/* Features */}
      <section className="px-6 md:px-12 pb-24">
        <div className="max-w-5xl mx-auto">
          <h2 className="text-2xl md:text-3xl font-bold text-white text-center mb-4">
            Gestione del portafoglio e monitoraggio fiscale, insieme
          </h2>
          <p className="text-[#64748b] text-center mb-12 max-w-lg mx-auto">
            Valutazioni e riepiloghi dipendono dalla completezza delle fonti, dai prezzi storici e dalla classificazione delle operazioni.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {FEATURES.map((f) => (
              <div key={f.title} className="bg-[#161b27] border border-[#252d3d] rounded-xl p-6 hover:border-[#3b82f6]/30 transition-colors">
                <div className="text-3xl mb-3">{f.icon}</div>
                <h3 className="text-white font-semibold text-base mb-2">{f.title}</h3>
                <p className="text-[#64748b] text-sm leading-relaxed">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="px-6 md:px-12 pb-24">
        <div className="max-w-2xl mx-auto bg-gradient-to-r from-blue-600/10 to-purple-600/10 border border-[#252d3d] rounded-2xl p-8 md:p-12 text-center">
          <h2 className="text-2xl md:text-3xl font-bold text-white mb-3">
            Pronto a semplificare le tue tasse?
          </h2>
          <p className="text-[#94a3b8] mb-8 max-w-md mx-auto">
            Raccogli transazioni e documenti, individua i dati mancanti e prepara la verifica fiscale.
          </p>
          <Link href="/register" className="inline-block bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white font-semibold px-8 py-3.5 rounded-xl text-base transition-all shadow-lg shadow-blue-600/20">
            Crea Account Locale
          </Link>
        </div>
      </section>

      {/* Footer */}
      <footer className="px-6 md:px-12 py-8 border-t border-[#252d3d]">
        <div className="max-w-5xl mx-auto flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="text-white font-bold">Crypto Tax</span>
            <span className="text-[#3b82f6] font-bold">IT</span>
          </div>
          <p className="text-[#475569] text-xs">
            &copy; {new Date().getFullYear()} Crypto Tax Italia. Non costituisce consulenza fiscale.
          </p>
        </div>
      </footer>
    </div>
  )
}

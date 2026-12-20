# Crypto Tax IT — Demo (`cryptotax-demo`)

> **Disclaimer / Avvertenza:** Questo software è una dimostrazione tecnica e un supporto organizzativo per l'analisi di portafogli crypto. **NON costituisce consulenza fiscale, legale o contabile.** I riepiloghi, le risposte dell'assistente AI e le esportazioni generati devono sempre essere verificati con un commercialista abilitato e confrontati con la completezza delle fonti documentali prima di qualsiasi adempimento dichiarativo.
>
> *This software is a technical demonstration and organizational aid for crypto portfolio analysis. It **does NOT constitute tax, legal, or accounting advice**. All generated summaries, AI assistant responses, and exports must be verified with a qualified tax advisor and checked against complete source records before filing.*

---

## 🇮🇹 Italiano

### Novità chiave: AI Tax Assistant conversazionale in-app

Al posto di shell o script manuali da terminale, `cryptotax-demo` integra un **AI Tax Assistant conversazionale nativo** direttamente dentro l'interfaccia web — sia come pagina dedicata (`/assistant`, voce **AI Copilot** nella sidebar) sia come **drawer rapido flottante** accessibile da qualsiasi schermata (Dashboard, Transazioni, Wallet, Anomalie, Fisco):

- **Discuti i tuoi numeri in linguaggio naturale**: chiedi *"Riassumi Quadro T e W"*, *"Quali anomalie devo correggere?"*, *"Analizza le minusvalenze"*, *"Riepilogo wallet e PnL"* o domande sulle regole italiane (L. 197/2022–L. 199/2025, aliquote 33% / 26%, token EMT MiCA).
- **Velocizza la riconciliazione e il controllo errori**: legge **in sola lettura i dati reali scoped per `user_id`** dal database SQLite (wallet, transazioni recenti, anomalie aperte, transfer match candidati, regole attive, `tax_snapshots` e viste precalcolate `precompute_outputs`) e propone un piano operativo immediato con link diretti alle pagine `/anomalie`, `/transactions`, `/rules` e `/tax-report`.
- **Chat multi-turno leggibile e trasparente**: rendering markdown pulito (elenchi, grassetto, importi formattati in EUR), chip di domande suggerite contestuali, selettore anno fiscale (`2024`–`2026`), cronologia persistente in sessione, copia risposta e disclaimer discreto non-consulenza.
- **Pattern profilo Hermes dedicato + fallback locale deterministico**:
  - Se `HERMES_API_BASE` + `HERMES_API_KEY` (oppure `OPENAI_API_BASE` / `OPENAI_API_KEY`) sono configurati, `app/api/assistant/route.ts` inoltra il contesto numerico sintetizzato al provider LLM compatibile OpenAI (badge **`LLM collegato`**).
  - Senza chiavi esterne, risponde automaticamente il motore locale deterministico (`lib/tax-assistant.mjs`, badge **`Modalità demo locale (dati DB)`**) senza inviare alcun dato all'esterno e senza mai inventare cifre.

| AI Tax Assistant — Riepilogo fiscale e minusvalenze (`/assistant`) | AI Copilot Drawer — Analisi anomalie sopra la Dashboard |
| :---: | :---: |
| ![AI Tax Assistant Quadro T/W e minusvalenze](docs/img/00-ai-assistant-tax.png) | ![AI Copilot Drawer anomalie e azioni rapide](docs/img/00b-ai-assistant-anomalies.png) |

### Il problema fiscale delle cripto-attività in Italia

Gestire la fiscalità delle cripto-attività in Italia comporta una complessità operativa elevata per chi opera tra exchange centralizzati (CEX), wallet non-custodial su più chain L1/L2 e protocolli DeFi:

- **Frammentazione dei dati**: depositi SEPA, acquisti spot, swap on-chain, bridge cross-chain, interessi da lending e cashback si distribuiscono su CSV eterogenei ed explorer EVM/non-EVM, rendendo difficile distinguere tra trasferimenti interni (fiscalmente irrilevanti) e cessioni imponibili.
- **Ricostruzione del costo di carico (LIFO)**: il calcolo di plusvalenze e minusvalenze richiede l'ordinamento cronologico dei lotti, la gestione delle permutazioni crypto-crypto (quando fiscalmente rilevanti) e il tracciamento rigoroso di eventuali lotti mancanti, senza azzerare arbitrariamente il costo.
- **Evoluzione normativa rapida**: tra il 2023 e il 2026 sono cambiate aliquote, soglie di esenzione e distinzioni tra tipologie di token (crypto-attività ordinarie vs. token di moneta elettronica in euro conformi MiCA).
- **Compilazione e verificabilità**: occorre produrre dati coerenti sia per il calcolo delle imposte sostitutive (**Quadro T / RT**) sia per il monitoraggio e l'imposta sul valore delle cripto-attività (**Quadro W / IVAFE**), mantenendo il riporto delle minusvalenze nei 4 periodi d'imposta successivi e bloccando le esportazioni dichiarative in presenza di lacune.

### Funzionalità implementate nel codice

- **AI Tax Assistant in-app (`lib/tax-assistant.mjs`, `app/api/assistant/route.ts`, `components/TaxAssistant.tsx`, `app/assistant/page.tsx`)**: assistente conversazionale multi-turno protetto dalla sessione utente, con contesto DB SQLite reale, fallback deterministico offline (`mode: "local-demo"`), integrazione OpenAI-compat/Hermes (`mode: "llm"`), drawer globale e pagina dedicata `/assistant`.
- **Autenticazione multi-tenant e isolamento dati**: gestione utenti con password hashate tramite `scrypt`, cookie di sessione e query SQLite scoped per `user_id` (incluse tutte le query dell'assistente AI).
- **Sincronizzazione wallet multi-chain**:
  - Client **Etherscan API v2** (con fallback **Blockscout**) per Ethereum, Base, Arbitrum, Optimism, Polygon, Scroll, Gnosis, Cronos, BNB Chain, Avalanche, Celo, Plasma e Linea (`app/api/wallets/[id]/sync/route.ts`).
  - Supporto dedicato **VeChain Stats** (`vechain`) e **Solana RPC** (`solana`), oltre a wallet manuali/exchange.
  - Deduplicazione canonica delle transazioni on-chain per evitare doppi conteggi nei saldi e nel report fiscale.
- **Parser CSV integrati**: importazione con anteprima e deduplicazione incrementale per **Koinly** (transazioni e wallet), **Nexo** e **Nexo Pro** (`lib/csv-parsers/`).
- **Motore di regole e transfer matching**:
  - Regole personalizzabili con priorità e condizioni (`lib/rules-engine.ts`) e set di regole predefinite stile Koinly (`lib/koinly-default-rules.ts`).
  - Riconoscimento automatico dei trasferimenti intra-portafoglio (`lib/transfer-matcher.ts`) con gestione delle corrispondenze ignorate.
- **Motore LIFO & Fail-Closed Tax Integrity**:
  - Calcolo LIFO (`lib/lifo.ts`) con esposizione di `partialCost`, `missingQty` e warning espliciti (`missing_cost_basis`, `missing_proceeds`, ecc.): nessun costo mancante viene mai trasformato silenziosamente in zero.
  - Gate dichiarativo fail-closed (`lib/tax-integrity.ts`): consente bozze di controllo e dati grezzi, ma blocca l'export finale (`final=1`) quando mancano controvalori, prezzi o qualificazione degli asset.
- **Reportistica fiscale italiana e riporto minusvalenze**:
  - Calcolo centralizzato per **Quadro T** (plusvalenze/minusvalenze), **Quadro W** (monitoraggio/valore iniziale e finale, stima 2‰) e **Sintesi fiscale** (`app/api/tax-report/route.ts`).
  - Riporto deterministico delle minusvalenze su 4 anni (`lib/tax-carryforward.mjs`) a partire dalla baseline dichiarata (2025) tramite `tax_snapshots`.
  - Esportazione multi-formato allineata alla stessa fonte dati: **PDF** (`pdfkit`), **XLSX** (`xlsx`, dettaglio riga per riga per il commercialista) e testo strutturato.
- **Dashboard, Anomalie & Precompute Worker**:
  - Dashboard (`app/dashboard/page.tsx`) con PnL realizzato, PnL non realizzato (prezzo corrente meno costo medio sulle posizioni aperte non-stable), timeline PnL e cashback/rewards con grafici `recharts`.
  - Pagina **Anomalie** (`app/anomalie/page.tsx`) per individuare saldi negativi/mancanti (escludendo spese reali/burn/loan), possibili trasferimenti non abbinati e lotti LIFO.
  - Worker di precalcolo in background (`lib/precompute-worker.ts`, compilato via `esbuild` in `lib/runtime/precompute-worker.cjs`) e supporto **PWA** (`public/manifest.json`, `public/sw.js`).

### Fonti normative pubbliche di riferimento

Il motore di policy fiscale (`lib/tax-policy.ts`) e i riepiloghi dell'assistente AI fanno riferimento alle seguenti disposizioni pubbliche italiane:

| Fonte normativa | Riferimento | Aspetti modellati nell'applicazione |
| :--- | :--- | :--- |
| **Legge 29 dicembre 2022, n. 197** | Legge di Bilancio 2023 (art. 1, commi 126–147) | Introduzione del regime fiscale delle cripto-attività (art. 67 TUIR), imposta sostitutiva al **26%**, criterio **LIFO**, riporto delle minusvalenze fino a **4 periodi d'imposta**, imposta sul valore delle cripto-attività (**0,2%** / 2‰), previgente soglia di esenzione di € 2.000 fino al 2024. |
| **Circolare Agenzia delle Entrate n. 30/E** | 27 ottobre 2023 | Chiarimenti operativi su monitoraggio fiscale (Quadro RW/W), tracciamento del costo di acquisto, trattamento di permutazioni, staking/lending/cashback e onere documentale a carico del contribuente. |
| **Legge 30 dicembre 2024, n. 207** | Legge di Bilancio 2025 | Eliminazione della franchigia di € 2.000 a decorrere dal periodo d'imposta **2025**, mantenimento dell'aliquota al **26%** per il 2025 e previsione dell'aumento al **33%** dal 2026. |
| **Legge 30 dicembre 2025, n. 199** | Legge di Bilancio 2026 (art. 1, comma 28) | Conferma dell'aliquota ordinaria al **33%** dal 2026 per le cripto-attività (`ordinary_crypto`) e mantenimento del **26%** per i token di moneta elettronica (EMT) denominati in euro conformi al Regolamento MiCA con riserve interamente in euro (`qualified_eur_emoney`). |

### Architettura e flusso dei dati

```mermaid
flowchart LR
    S["Fonti Dati (CSV Koinly/Nexo + Sync On-Chain)"] --> N["Normalizzazione e Regole (Deduplica + Transfer Match)"]
    N --> DB[("SQLite / Drizzle")]
    DB --> LIFO["Motore LIFO e Cost Basis"]
    DB --> PORT["Valutazione Portafoglio e Anomalie"]
    DB --> AI["AI Tax Assistant (Hermes LLM o Local Demo)"]
    AI --> CHAT["Chat In-App (/assistant + Drawer Copilot)"]
    LIFO --> POL["Policy Fiscale (L. 197/2022 - L. 207/2024 - L. 199/2025)"]
    POL --> GATE["Gate Integrita Fail-Closed (lib/tax-integrity.ts)"]
    GATE -->|"Bozza / Dati Grezzi"| EXP["Export TXT / XLSX / Anteprima UI"]
    GATE -->|"Dati Completi e Qualificati"| PDF["Report Finale PDF (Quadro T + W + Riporto)"]
```

### Avvio rapido (con dataset demo sintetico)

Il repository include un generatore deterministico (`scripts/seed-demo.mjs`) che popola un database SQLite locale con wallet fittizi (`0xde00...`), prezzi sintetici e transazioni di esempio 2024–2026.

```bash
# 1. Installa le dipendenze
npm install

# 2. Prepara la configurazione locale (opzionale per solo uso demo)
cp .env.example .env

# 3. Genera il database demo sintetico (crypto-tax.db)
npm run seed:demo

# 4. Compila il worker di precalcolo e la build Next.js
npm run build

# 5. Popola le viste precalcolate
npm run precompute:once

# 6. Avvia il server locale
COOKIE_SECURE=false DATABASE_URL=file:./crypto-tax.db npm run start
```

*(Opzionale)* Per collegare un profilo Hermes dedicato o un endpoint LLM compatibile OpenAI, valorizza `HERMES_API_BASE` + `HERMES_API_KEY` (oppure `OPENAI_API_KEY` / `OPENAI_API_BASE`) nel file `.env`. Se lasciati vuoti, la chat funziona istantaneamente in **modalità demo locale deterministica** sui dati del DB SQLite.

Apri [http://127.0.0.1:3000](http://127.0.0.1:3000) e accedi con le credenziali del seed demo:
- **Email (utente seed)**: `demo@example.invalid`
- **Password**: `DemoPassword2026!`

### Test automatici

La suite di test integrata (`node --test test/*.test.mjs`) verifica isolamento multi-tenant, **AI Tax Assistant** (provider detection, isolamento `user_id`, risposte locali IT/EN, chiamata LLM e fallback automatico), deduplicazione anomalie, lotti parziali LIFO, riporto minusvalenze su 4 anni, policy fiscale 2025/2026, gate fail-closed sugli export e calcoli unrealized/sintesi:

```bash
npm test
```

Esito verificato su questo repository: **43/43 test passati** (`ℹ tests 43`, `ℹ pass 43`, `ℹ fail 0`).

### Galleria schermate (dataset demo)

| **AI Tax Assistant (Quadro T/W e minusvalenze)** | **AI Copilot Drawer (Anomalie e azioni rapide)** |
| :---: | :---: |
| ![AI Tax Assistant](docs/img/00-ai-assistant-tax.png) | ![AI Copilot Drawer](docs/img/00b-ai-assistant-anomalies.png) |
| **Dashboard (con AI Copilot integrato)** | **Transazioni** |
| ![Dashboard](docs/img/01-dashboard.png) | ![Transazioni](docs/img/02-transactions.png) |
| **Wallet Multi-Chain** | **Report Fiscale (Quadro T / W)** |
| ![Wallet](docs/img/03-wallets.png) | ![Report Fiscale](docs/img/04-tax-report.png) |
| **Dettaglio Wallet** | **Anomalie e Lotti LIFO** |
| ![Dettaglio Wallet](docs/img/05-wallet-detail.png) | ![Anomalie](docs/img/06-anomalies.png) |
| **Regole Automatiche** | **Importazione CSV** |
| ![Regole](docs/img/07-rules.png) | ![Importazione](docs/img/08-import.png) |

## Contatti

Per maggiori informazioni, collaborazioni o una demo guidata scrivi a: **luigidm91@gmail.com**

### Licenza

Rilasciato sotto licenza **MIT** — vedere il file [LICENSE](LICENSE).

---

## 🇬🇧 English

### Highlight: In-App Conversational AI Tax Assistant

Instead of exposing terminal shells or manual scripts, `cryptotax-demo` embeds a native **conversational AI Tax Assistant** right inside the web app — both as a dedicated `/assistant` workspace (**AI Copilot** in the sidebar) and as a **floating quick drawer** available from every page:

- **Discuss your real numbers in natural language**: ask to summarize Quadro T/W, explain open anomalies and transfer matches, inspect 4-year loss carry-forwards, review wallets/PnL, or clarify Italian crypto tax rules (Law 197/2022–Law 199/2025, 33% / 26% MiCA EMT split).
- **Speed up reconciliation & review**: queries strictly user-scoped SQLite tables and precomputed views (`wallets`, `transactions`, `rules`, `tax_snapshots`, `precompute_outputs`) and returns structured markdown replies with direct links to `/anomalie`, `/transactions`, `/rules`, and `/tax-report`.
- **Multi-turn chat UX**: clean safe markdown rendering (lists, bold highlights, EUR formatting), contextual quick-prompt chips, fiscal year selector (`2024`–`2026`), session persistence, copy action, and a discreet non-tax-advice disclaimer.
- **Dedicated Hermes profile pattern + transparent local fallback**:
  - When `HERMES_API_BASE` + `HERMES_API_KEY` (or `OPENAI_API_BASE` / `OPENAI_API_KEY`) are configured, `app/api/assistant/route.ts` calls the OpenAI-compatible LLM with a compact numeric DB snapshot (`LLM collegato`).
  - When unconfigured, a deterministic local responder (`lib/tax-assistant.mjs`, badge **`Modalità demo locale (dati DB)`**) answers immediately from real DB rows with zero external calls and zero hallucinated figures.

| AI Tax Assistant — Tax Summary & Carry-Forward (`/assistant`) | AI Copilot Drawer — Anomaly Review over Dashboard |
| :---: | :---: |
| ![AI Tax Assistant](docs/img/00-ai-assistant-tax.png) | ![AI Copilot Drawer](docs/img/00b-ai-assistant-anomalies.png) |

### The Italian Crypto Tax Challenge

Tracking cryptocurrency taxes in Italy requires reconciling fragmented activity across centralized exchanges (CEX), non-custodial L1/L2 wallets, and DeFi protocols:

- **Data fragmentation**: SEPA deposits, spot trades, on-chain swaps, cross-chain bridges, lending interest, and card cashback arrive from heterogeneous CSVs and blockchain explorers, making it error-prone to separate non-taxable internal transfers from taxable disposals.
- **LIFO cost-basis reconstruction**: computing capital gains and losses requires chronological lot consumption and strict tracking of missing lots without silently defaulting unknown cost bases to zero.
- **Evolving tax legislation**: between 2023 and 2026, Italy changed tax rates, removed the €2,000 exemption threshold, and introduced distinct treatment for ordinary crypto-assets versus MiCA-compliant EUR e-money tokens.
- **Verifiable filing preparation**: taxpayers must reconcile data for **Quadro T / RT** (capital gains/income), **Quadro W / RW** (asset monitoring and 0.2% wealth tax), and 4-year loss carry-forwards, while preventing incomplete figures from being exported as final declarations.

### Implemented Features

- **In-app AI Tax Assistant (`lib/tax-assistant.mjs`, `app/api/assistant/route.ts`, `components/TaxAssistant.tsx`, `app/assistant/page.tsx`)**: session-protected conversational copilot grounded in real user-scoped SQLite data, supporting both dedicated Hermes/OpenAI-compatible LLM profiles and a deterministic offline fallback (`mode: "local-demo"`).
- **Multi-tenant authentication & isolation**: `scrypt`-hashed credentials, session cookies, and user-scoped SQLite queries across all routes.
- **Multi-chain wallet sync**:
  - **Etherscan API v2** (with **Blockscout** fallback) for Ethereum, Base, Arbitrum, Optimism, Polygon, Scroll, Gnosis, Cronos, BNB Chain, Avalanche, Celo, Plasma, and Linea (`app/api/wallets/[id]/sync/route.ts`).
  - Dedicated **VeChain Stats** and **Solana RPC** sync, plus manual/exchange wallets and canonical deduplication of duplicate on-chain rows.
- **Built-in CSV parsers**: preview and incremental deduplicated imports for **Koinly** (transactions & wallets), **Nexo**, and **Nexo Pro** (`lib/csv-parsers/`).
- **Rules engine & transfer matching**: priority-based rule engine (`lib/rules-engine.ts`), Koinly default ruleset (`lib/koinly-default-rules.ts`), and intra-portfolio transfer matcher (`lib/transfer-matcher.ts`).
- **LIFO & Fail-Closed Tax Integrity**:
  - LIFO engine (`lib/lifo.ts`) exposing `partialCost`, `missingQty`, and explicit warnings; never fabricates a zero cost basis.
  - Fail-closed declarative gate (`lib/tax-integrity.ts`) allowing drafts and raw exports while blocking final exports (`final=1`) whenever valuations, cost basis, or asset qualifications are incomplete.
- **Italian Tax Report & Carry-Forward**:
  - Unified calculation for **Quadro T**, **Quadro W**, and **Sintesi** (`app/api/tax-report/route.ts`), plus 4-year loss carry-forward from declared `tax_snapshots` (`lib/tax-carryforward.mjs`).
  - Consistent multi-format exports: **PDF** (`pdfkit`), **XLSX** (`xlsx`), and structured text.
- **Dashboard, Anomalies & Precompute Worker**:
  - Realized & unrealized PnL, cashback/rewards timelines, portfolio allocation (`recharts`), anomaly detection (`/anomalie`), `esbuild`-bundled background precompute worker, and PWA support.

### Public Legislative References

| Reference | Scope | Implemented Rules |
| :--- | :--- | :--- |
| **Law 197/2022** (2023 Budget Law, Art. 1, paras. 126–147) | Core crypto-asset tax regime | 26% substitute tax, **LIFO** lot ordering, **4-year** loss carry-forward, 0.2% asset value tax, legacy €2,000 threshold (through 2024). |
| **AdE Circular 30/E** (27 Oct 2023) | Italian Revenue Agency guidance | Fiscal monitoring (Quadro RW/W), valuation criteria, crypto-to-crypto swaps, staking/lending/cashback, and taxpayer documentation burden. |
| **Law 207/2024** (2025 Budget Law) | 2025 reforms | Repeal of the €2,000 threshold starting in **2025**, 26% rate for 2025, and scheduled increase to **33%** from 2026. |
| **Law 199/2025** (2026 Budget Law, Art. 1, para. 28) | 2026 rate split (`lib/tax-policy.ts`) | **33%** ordinary rate from 2026 (`ordinary_crypto`), preserving **26%** for MiCA-compliant EUR-denominated e-money tokens backed 100% by EUR reserves (`qualified_eur_emoney`). |

### Quickstart (Synthetic Demo Dataset)

```bash
npm install
cp .env.example .env
npm run seed:demo
npm run build
npm run precompute:once
COOKIE_SECURE=false DATABASE_URL=file:./crypto-tax.db npm run start
```

*(Optional)* Set `HERMES_API_BASE` + `HERMES_API_KEY` (or `OPENAI_API_KEY` / `OPENAI_API_BASE`) in `.env` to connect an OpenAI-compatible LLM / dedicated Hermes profile. When omitted, the chat runs in deterministic local-demo mode against the SQLite DB.

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) and sign in with the synthetic demo password `DemoPassword2026!` (seed account `demo@example.invalid`).

### Automated Tests

```bash
npm test
```

Verified result: **43/43 passing tests** (`node --test test/*.test.mjs`).

## Contacts

For further information, questions, or a guided walkthrough, reach out at: **luigidm91@gmail.com**

### License

Released under the **MIT License** — see [LICENSE](LICENSE).

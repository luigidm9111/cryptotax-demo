import type { NextConfig } from 'next'

// Deploy usa "next start" (pm2), non "node .next/standalone/server.js" -
// "output: standalone" con next start e' esplicitamente non supportato da
// Next.js e ha causato 404 intermittenti su asset statici subito dopo il
// boot (sw.js, chunk CSS) finche' un restart non "scaldava" il processo.
const nextConfig: NextConfig = {
  // pdfkit legge i font .afm da percorsi relativi a __dirname a runtime (fs.readFileSync).
  // Se webpack lo bundla, riscrive __dirname verso .next/server/... dove i file .afm
  // non esistono (ENOENT). serverExternalPackages lascia pdfkit un require() normale
  // da node_modules, preservando i suoi percorsi interni.
  serverExternalPackages: ['pdfkit'],
}

export default nextConfig

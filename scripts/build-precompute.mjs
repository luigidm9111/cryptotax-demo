import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nativeDb = {
  name: 'native-worker-db',
  setup(b) {
    b.onResolve({ filter: /(?:^@\/lib\/db$|^\.\/db$|^@libsql\/client$)/ }, args => ({
      path: path.join(root, 'lib', args.path === '@libsql/client' ? 'shim-node.js' : 'precompute-worker-db.ts'),
    }))
  },
}
await build({
  absWorkingDir: root,
  entryPoints: ['lib/precompute-worker.ts'],
  outfile: 'lib/runtime/precompute-worker.cjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['better-sqlite3', 'pdfkit'],
  plugins: [nativeDb],
  sourcemap: false,
  logLevel: 'info',
  tsconfig: 'tsconfig.json',
})

import { defineConfig } from 'vite'

// Bundles the Devvit server into the single self-contained CommonJS file
// required by devvit.json (`server.entry`). Client build stays in vite.config.ts.
export default defineConfig({
  ssr: {
    noExternal: true,
  },
  build: {
    ssr: 'src/server/index.ts',
    outDir: 'dist/server',
    emptyOutDir: true,
    target: 'node22',
    sourcemap: false,
    rollupOptions: {
      output: {
        format: 'cjs',
        entryFileNames: 'index.cjs',
        inlineDynamicImports: true,
      },
    },
  },
})

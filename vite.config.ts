import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: { host: true },
  build: {
    // Devvit uploads everything in post.dir (devvit.json); keep the client
    // bundle separate from the private server bundle in dist/server.
    outDir: 'dist/client',
  },
})

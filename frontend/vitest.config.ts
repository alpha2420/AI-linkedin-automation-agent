import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Deliberately separate from vite.config.ts (rather than merging a `test` block into it):
// vitest bundles its own internal copy of Vite, which doesn't type-match the project's directly
// installed `vite` package closely enough for `@vitejs/plugin-react`'s plugin type to satisfy
// both at once — merging them broke `tsc -b`'s type-check of vite.config.ts during the
// production build. A standalone config avoids that collision entirely; only `vitest` ever reads
// this file.
export default defineConfig({
  plugins: [react()],
  // Explicit rather than relying on tsconfig detection — tsconfig.app.json (which sets
  // "jsx": "react-jsx") now excludes *.test.tsx files (see its own comment for why), so nothing
  // otherwise tells esbuild's transform these files use the automatic JSX runtime, and it was
  // falling back to the classic runtime (which needs `React` in scope) — failing with
  // "ReferenceError: React is not defined" on the very first render() call.
  esbuild: {
    jsx: 'automatic'
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test/setup.ts']
  }
})

import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@shared': resolve(__dirname, 'shared') } },
  test: { environment: 'jsdom', restoreMocks: true, setupFiles: ['tests/ui/setup.ts'] }
})

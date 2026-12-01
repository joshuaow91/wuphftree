import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('shared') }
    },
    build: {
      lib: { entry: resolve('electron/main/index.ts') },
      rollupOptions: {
        // Keep the Claude Agent SDK external: it extracts a bundled claude-code
        // binary from files relative to its own package dir at runtime, so it
        // must be loaded from node_modules, never inlined into out/main.
        external: ['@anthropic-ai/claude-agent-sdk']
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('shared') }
    },
    build: {
      lib: { entry: resolve('electron/preload/index.ts') }
    }
  },
  renderer: {
    // @milkdown/crepe (the Obsidian pane's editor) is built on Vue, so a Vue runtime
    // ships inside this React app. Vue's esm-bundler build expects these compile-time
    // flags from the bundler and warns at startup without them; Vite only injects them
    // for Vue projects. OPTIONS_API stays true — Milkdown's components are third-party
    // and dropping it to shrink the bundle would be a guess about their internals.
    define: {
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false'
    },
    // Pin to a dedicated port OUTSIDE the dev-stack pools so the harness renderer
    // never collides with a dashboard/form preview the harness itself launches.
    // 5180 used to sit INSIDE dashWeb's pool (5174-5182, see devstack.config.ts):
    // once a dashboard worktree was allocated 5180 and the harness was restarted,
    // strictPort could not reclaim 5180 and the window loaded the dashboard instead
    // of the harness. 5199 is clear of every pool (dashWeb 5173-5182, formWeb
    // 3000-3009, api 8080-8089, socket 9093-9099). strictPort still fails loudly.
    server: { port: 5199, strictPort: true },
    root: 'src',
    resolve: {
      alias: {
        '@': resolve('src'),
        '@shared': resolve('shared')
      }
    },
    build: {
      rollupOptions: {
        input: resolve('src/index.html')
      }
    },
    // @pierre/diffs' worker is a code-splitting build; Vite's default 'iife'
    // worker format rejects that, so emit ES-module workers.
    worker: { format: 'es' },
    plugins: [react(), tailwindcss()]
  }
})

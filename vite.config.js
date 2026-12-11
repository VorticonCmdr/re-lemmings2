import { defineConfig } from 'vite'
import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const root = import.meta.dirname

export default defineConfig(({ command }) => {
  // gamesource.js globs /game/**: a build next to a game/ folder would copy the (copyrighted)
  // game files into dist/. Builds must come from a clean checkout (the Pages workflow does).
  if (command === 'build' && existsSync(resolve(root, 'game')) && readdirSync(resolve(root, 'game')).length && !process.env.L2_BUILD_WITH_GAME) {
    throw new Error('game/ is present: build from a clean checkout so no game files end up in dist/ (or set L2_BUILD_WITH_GAME=1 for a private build)')
  }
  return {
    root: '.',
    // GitHub Pages serves the site under /<repo>/
    base: process.env.L2_BASE ?? '/',
    server: {
      open: '/tools/index.html',
    },
    build: {
      outDir: 'dist',
      target: 'es2022', // top-level await (game/main.js)
      emptyOutDir: true,
      rollupOptions: {
        input: {
          home: resolve(root, 'index.html'),
          inspector: resolve(root, 'tools/index.html'),
          game: resolve(root, 'tools/game/index.html'),
          editor: resolve(root, 'tools/editor/index.html'),
        },
      },
    },
  }
})

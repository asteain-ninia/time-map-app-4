import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

// バージョン情報に出す版。package.json から読み、`define` で `__APP_VERSION__` として埋め込む。
const require = createRequire(import.meta.url);
const pkg = require('./package.json') as { readonly version: string };

export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      lib: {
        entry: resolve(__dirname, 'src/shell/main/index.ts'),
      },
      rollupOptions: {
        output: {
          // パッケージが `"type": "module"` なので、`.js` は ESM と読まれる。Electron の
          // main は組み込みの `electron` を ESM として読めないので、CommonJS で出し、拡張子を
          // `.cjs` にする。
          format: 'cjs',
          entryFileNames: 'index.cjs',
        },
      },
    },
  },
  preload: {
    build: {
      outDir: 'out/preload',
      lib: {
        entry: resolve(__dirname, 'src/shell/preload/index.ts'),
      },
      rollupOptions: {
        output: {
          // サンドボックスの preload は CommonJS でなければならない。`.js` は ESM と読まれるので
          // `.cjs` にする。main は `../preload/index.cjs` で読む。
          format: 'cjs',
          entryFileNames: 'index.cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/ui'),
    // 文字列として置き換わるように `JSON.stringify` する。
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: resolve(__dirname, 'src/ui/index.html'),
      },
    },
    plugins: [react()],
  },
});

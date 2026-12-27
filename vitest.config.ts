import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Domain + pure-logic tests run in plain Node (no Electron, no jsdom, no React).
// React component operation tests (`*.test.tsx`) run under jsdom so rendering,
// input, toggles and button clicks can be exercised (受け入れ基準8 / 開発ガイド
// 1.9: React コンポーネントの操作テストを実装と同時に作成). The environment is
// chosen per-file via `environmentMatchGlobs` below: `.test.tsx` → jsdom; every
// other test file stays in node.
// テストのファイルを集める起点。ドライブ文字を大文字に揃える（開発ガイド §5.52）。
// vitest は `environmentMatchGlobs` の glob を絶対パスにするときドライブ文字を必ず大文字にするが、
// 集めたファイルのパスは作業ディレクトリの綴りのまま持つ。`e:\` で起動すると両者が食い違って
// glob が 1 つも当たらず、`.test.tsx` が node で走って `document is not defined` で落ちる。
// `root` を直す手は使えない。読み込み済みの vitest 本体が別物として読まれ、全部の検査が
// 「Vitest failed to find the current suite」で落ちる。
const testDir = process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase());

export default defineConfig({
  // `@vitejs/plugin-react` provides the JSX/TSX transform for the .test.tsx files.
  plugins: [react()],
  // Mirror the renderer build's `__APP_VERSION__` define (electron.vite.config.ts)
  // so the バージョン情報 view + its component test read the SAME constant under
  // vitest as in the shipped bundle (HB-9). A fixed test value is sufficient here —
  // the build injects the real package.json version.
  define: {
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
  },
  test: {
    dir: testDir,
    environment: 'node',
    // Per-file environment: component tests need a DOM; domain/logic tests do not.
    environmentMatchGlobs: [['src/**/*.test.tsx', 'jsdom']],
    // Determinism of the test GATE (build-health). The full suite mixes node and
    // jsdom files and runs the React (`@vitejs/plugin-react`) transform on the
    // `.test.tsx` set. Under a shared worker, jsdom global state and the React
    // transform's per-module registry can leak across files in the same process,
    // surfacing as a phantom cross-file error (e.g. a stale `useEffect is not
    // defined` originating from a file that no longer imports it) and making the
    // green/red signal non-reproducible — unusable as an acceptance gate. We pin a
    // fully isolated `forks` pool so EVERY test file gets a fresh child process
    // with a clean module graph and clean globals; one file can never contaminate
    // another. This makes vitest 2.x's current defaults explicit (guarding against
    // a future default change) and is the build-health complement to the results-
    // cache being disabled below (single, reproducible source of truth for "what
    // passed", 開発ガイド §4).
    //
    // isolate を外す軽い構成は試して、やめた（2026-10-31）。src/domain だけで 18 秒が 7 秒になるが、
    // モジュールの状態が漏れて 7〜9 件が赤になり、落ちる件数も回ごとに変わる。threads に替えても
    // 2 秒しか縮まない。ここの幻のエラーと同じ種類の事故なので、隔離は保つ。
    pool: 'forks',
    poolOptions: {
      forks: {
        isolate: true,
        // 同じ PC で所有者の作業が動いているので、既定（24 スレッドなら 23）まで広げない。
        // 実測（全件。CPU は PC 全体の平均）: 23 本 84 秒・95%、12 本 102 秒・83%、8 本 119 秒・69%。
        // 待ちは 35 秒延びるが、PC に 3 割の余裕が残る。急ぐときは
        // `npx vitest run --poolOptions.forks.maxForks=23`。
        maxForks: 8,
        minForks: 1,
      },
    },
    // 1 件の上限。既定の 5 秒では、App を丸ごと描く検査が GitHub Actions
    // （4 vCPU に 8 並行）の負荷で超えることがある（実測: 手元 1.4 秒の検査が
    // 5.6 秒）。時間切れは非同期の検査を止めないので、走り続けた検査が後片付けと
    // 次の検査を壊し、1 件の時間切れが同じファイルの残り全部の失敗になる
    // （B671 の 8 件）。上限は「止まった検査を切り上げる」ためのもので、
    // 速さの判定ではないので、負荷でも超えない長さにする。
    testTimeout: 30_000,
    // `src` の検査は置き場によらず全部走らせる。ディレクトリを並べる形にすると、新しい置き場の検査が
    // 知らせも無く走らなくなる（開発ガイド §5.80）。
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'manual/tools/**/*.test.ts'],
    // Pin the fast-check seed once for the whole suite so property tests are
    // reproducible (no flaky green/red across runs); see src/test-setup.ts.
    // `jest-dom` adds DOM matchers (toBeInTheDocument 等) for the .test.tsx files.
    setupFiles: ['src/test-setup.ts', 'src/test-setup-dom.ts'],
    // Disable the on-disk results/sequencing cache (default:
    // `node_modules/.vite/vitest/results.json`). That cache persists the prior
    // run's per-file results to order slow files first; but when test files are
    // added/renamed/removed by *concurrent* work (this repo is built unit-by-
    // unit in parallel), a stale cached path can be replayed and surface as a
    // phantom "failed to load <deleted>.test.ts" entry in a later run, while the
    // actual file no longer exists on disk or is referenced anywhere. That makes
    // `npm run test` flaky and its green/red signal untrustworthy as an
    // acceptance gate. The file set is always re-globbed from `include`, so the
    // suite is fully determined by the source tree; persisting run history adds
    // no correctness value and only a flakiness surface. Recomputing from a
    // clean module graph each run is the single source of truth for "what is
    // tested" (開発ガイド §4: 単一の真実源). Determinism of *outcomes* is still
    // pinned by FAST_CHECK_SEED above; this only drops the timing cache.
    cache: false,
  },
});

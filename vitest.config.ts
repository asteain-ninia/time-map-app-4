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
    // Domain tests + the framework-free UI/session state store tests (U16) + the
    // render-layer VTransform / contract tests (U17). The store is built on
    // `zustand/vanilla` and needs no DOM; the render tests cover the PURE
    // transform math and the renderer contract against a fake 2D context / mock
    // renderer, so they too run in the same Node environment without jsdom
    // (技術方針 2.5; VTransform is renderer-independent, 技術方針 2.4 / NFR 5.8).
    // 1 件の上限。既定の 5 秒では、App を丸ごと描く検査が GitHub Actions
    // （4 vCPU に 8 並行）の負荷で超えることがある（実測: 手元 1.4 秒の検査が
    // 5.6 秒）。時間切れは非同期の検査を止めないので、走り続けた検査が後片付けと
    // 次の検査を壊し、1 件の時間切れが同じファイルの残り全部の失敗になる
    // （B671 の 8 件）。上限は「止まった検査を切り上げる」ためのもので、
    // 速さの判定ではないので、負荷でも超えない長さにする。
    testTimeout: 30_000,
    include: [
      // テスト基盤そのものの検査（「検査が走っているか」を見る 1 本がここに居る）。
      'src/test-support/**/*.test.ts',
      // 環境の割り当てが効いていることを見る番兵（`vitest-environment.test.tsx`）。
      'src/test-support/**/*.test.tsx',
      'src/domain/**/*.test.ts',
      'src/ui/state/**/*.test.ts',
      'src/render/**/*.test.ts',
      // U21 timeline pure-logic tests: BC display, range<->slider mapping, step
      // arithmetic, speed->days conversion, marker model. These import only pure
      // `.ts` (never React/.tsx), so they run in node without a DOM.
      'src/ui/timeline/**/*.test.ts',
      // 時刻の共有ロジック（増分 6 で `src/ui/time/` へ出した）: 時間バーの
      // time↔pixel 写像・錨レーンの 1 パス集計と当たり判定・レールの畳みの規則・
      // 目盛りの位置。**ここを足し忘れると、移した瞬間にその検査が走らなくなる**
      // （`timebar.test.ts` は増分 6 まで `src/ui/property/` に居たので拾われていた）。
      'src/ui/time/**/*.test.ts',
      // U20 shell pure-logic tests: mode/tool mapping, edit-permission gate,
      // command registry, shortcut keymap/resolve/dispatch, drag reducer,
      // z-order, resize throttle, menu↔keymap agreement, window-size contract.
      // These import only pure `.ts` (never React/.tsx), so they run in node.
      'src/ui/shell/**/*.test.ts',
      // U37 survey mode pure-logic tests: render-batch builder + distance/string
      // formatting. These import only pure `.ts` (domain survey + render primitive
      // types), so they run in node without a DOM.
      'src/ui/survey/**/*.test.ts',
      // U35 conflict-resolution pure-logic tests: the resolution-draft model
      // (全件指定済み判定・時間表示・drafts→Resolution 写像) and the minimap
      // preview build (U19 描画コマンド列の再利用). These import only pure `.ts`
      // (domain consistency/geometry + render feature-layer), so they run in node.
      'src/ui/conflict/**/*.test.ts',
      // 結合の、画面を使わない検査（隣の境の確かめ）。
      'src/ui/merge/**/*.test.ts',
      // U32 property-panel pure-logic tests: selection-display judgment (FR-83),
      // 時間バー time↔pixel mapping + label occupancy (FR-60), open-detail-panels
      // model (FR-99), edit-intent no-op guard (FR-97). These import only pure
      // `.ts` (domain + time-display), so they run in node without a DOM. React
      // component operation tests are `.test.tsx` (jsdom; covered by the .tsx glob below).
      'src/ui/property/**/*.test.ts',
      // U40 map-interaction pure-logic tests: the (mode × button × hit) dispatch
      // decision + drag threshold, the pan camera-center math (over U17's
      // VTransform), and the PointerDispatcher sequence/teardown/wheel wiring with
      // faked ports. These import only pure `.ts` (domain selection + render
      // transform), so they run in node without a DOM.
      'src/ui/map/**/*.test.ts',
      // U23 add-host pure-logic test: the host frame composition (composeFrame)
      // that places COMMITTED features into the draw batch under the tool overlay
      // (P0-A). Imports only pure `.ts` (render feature-layer + primitive types),
      // so it runs in node without a DOM. The add-tool React operation tests are
      // `.test.tsx` (jsdom; covered by the .tsx glob below).
      'src/ui/add/**/*.test.ts',
      // U15 shell IO + typed-IPC pure-logic tests: .gimoza ZIP build/read,
      // atomic write (temp→fsync→rename) with an injected fs port, generation
      // backup naming/selection, auto-save scheduler with a fake clock, the
      // load Zod-boundary adapter, the save pipeline, and the両側 IPC contract
      // (receiver handlers + preload exposure). These import only pure `.ts`
      // (no Electron runtime), so they run in node without a DOM.
      'src/shell/**/*.test.ts',
      // U41 discovery pure-logic tests: filter axes / display-state resolution /
      // search over the visible母集合 / sanitize入口 / validation / error→message
      // conversion / diagnostic log / global error handlers. These import only
      // pure `.ts` (domain ids + zod), so they run in node without a DOM. The
      // ErrorBoundary component test is `.test.tsx` (jsdom; .tsx glob below).
      'src/ui/discovery/**/*.test.ts',
      // U38 settings pure-logic tests: validation (range/boundary), defaults
      // factory, draft→commit diff (no-op guard). These import only pure `.ts`
      // (U16 settings types + U18 grid predicate), so they run in node without a
      // DOM. The dialog component/hook operation test is `.test.tsx` (jsdom; .tsx
      // glob below).
      'src/ui/settings/**/*.test.ts',
      // U39 file-ops pure-logic tests: zoom-limit validation + ZoomRange supply
      // (FR-10), the unsaved-changes guard branch logic (FR-107), the save-context
      // / new-project initialisation (教訓 5.36 / FR-03), the load-flow classifier
      // (FR-104/106), and the load-time auto-repair flow over U14 (FR-106). These
      // import only pure `.ts` (domain persistence/basemap + U16 settings), so they
      // run in node without a DOM.
      'src/ui/file-ops/**/*.test.ts',
      // E2E 専用の操作口の登録簿 (ui/e2e/harness.ts): preload のブリッジが無ければ window に
      // 何も生えない (本番の露出ゼロ) ことと、登録・解除の対称性を固定する。純粋 .ts なので node。
      'src/ui/e2e/**/*.test.ts',
      // a11y shared-helper pure-logic tests: the tablist arrow-key traversal math
      // (第5次バグハント MEDIUM / a11y). Imports only pure `.ts` (no React/DOM), so
      // it runs in node. The focus-trap hook test is `.test.tsx` (jsdom; .tsx glob
      // below).
      'src/ui/a11y/**/*.test.ts',
      // U33 auto-color recolor-binding pure-logic tests: the store/App-independent
      // FeatureColorPort adapter + palette resolution + the maybeComposeAutoRecolor
      // funnel wrapper (FR-100/101). These import only pure `.ts` (domain coloring /
      // editing + live-lookup), so they run in node without a DOM.
      'src/ui/coloring/**/*.test.ts',
      // React component operation tests (jsdom; see environmentMatchGlobs):
      // U20 shell layout / mode toggle / view-only disabling / drag / tooltip /
      // overlay layering, etc.
      'src/ui/**/*.test.tsx',
      // マニュアルの見本の生成器（manual/tools）: 定義の検査・組み立て・形の検査。node で走る。
      'manual/tools/**/*.test.ts',
    ],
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

// E2E（Playwright for Electron）の設定。ビルド済みのアプリ（out/main/index.cjs）を `_electron` で
// 起動して検査する。
//
// - ブラウザは設定しない。Electron を直接起動するので、`playwright install` は要らない。
// - E2E ではウィンドウを画面に出さない（main が E2E_TEST=1 を読む）。
// - OS の保存・開くダイアログは出さない。出すと、画面の無い実行が止まる。
//
// 検査は次の 2 つに分ける。
//
// - `main`: 毎回の検査。
// - `explore`: 探索的なバグ探しと、見た目の記録（`e2e/__bughunt__` と `e2e/__visual__`）。
//   毎回は走らせない。
//
// 並列に動かしても、次の理由でぶつからない。
//
// - userData は、e2e/helpers.ts がワーカーごとに作る。
// - 実データを使う検査は、それぞれ別の写しを読む。
// - `E2E_SAVE_AS_PATH` などの環境変数は、launchApp が子プロセスにだけ渡す。
// - スクリーンショットの名前は、検査ごとに違う。
// - fullyParallel は false。ファイル単位で分けるので、ファイルの中の順序は変わらない。

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // 残った一時フォルダの片付け。
  globalSetup: './e2e/global-setup.ts',
  // 起動と少しの確認は速く終わる。壊れた起動で止まり続けないように上限を置く。
  timeout: 60_000,
  expect: { timeout: 15_000 },
  // テスト 1 つごとに Electron を 1 つ起動するので重い。24 コアで測って 6 に決めた（技術方針
  // 2.14）。ファイル単位で分けるので、いちばん長い 1 ファイルが下限になり、増やしても縮まない。
  workers: 6,
  // ファイル単位の分配にとどめる (ファイル内の順序依存を壊さない)。
  fullyParallel: false,
  forbidOnly: true,
  // 最初の起動だけは、V8 の準備と描画側の読み込みで時間がばらつく。1 回のやり直しで、
  // 起動の遅さだけで落ちるのを防ぐ。e2e/helpers.ts の、画面が出るまでの 45 秒の待ちと合わせてある。
  retries: 1,
  reporter: [['list']],
  // 見た目の基準の画像（e2e/*-snapshots/）の名前に、project の名前を入れない。既定から
  // `{-projectName}` だけを抜いてある。入れると、今ある基準の画像がどれも見つからなくなる。
  //
  // 先頭の `{snapshotDir}/` は外さない。`{testFileDir}` は testDir からの相対パスなので、
  // 外すとリポジトリの外に書き出す。
  snapshotPathTemplate:
    '{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{-snapshotSuffix}{ext}',
  use: {
    // 落ちたときに、画面が無くても調べられるように trace を残す。
    trace: 'retain-on-failure',
  },
  projects: [
    {
      // 毎回の検査。見た目（絵・寸法・色）を測る検査には `@visual` を付ける。描画の環境の差で
      // 落ちるので、GitHub Actions では `--grep-invert @visual` で除き、手元の PC で流す。
      name: 'main',
      testIgnore: ['**/__bughunt__/**', '**/__visual__/**', '**/__tour__/**', '**/__manual__/**'],
    },
    {
      // 探索的なバグ探しと、見た目の記録（npm run e2e:explore）。
      name: 'explore',
      testMatch: ['**/__bughunt__/**/*.spec.ts', '**/__visual__/**/*.spec.ts'],
    },
    {
      // 画面の文言の巡回。場面ごとに写真と画面の文字を書き出すもので、`npm run e2e:tour` だけが
      // 走らせる。1 つのテストが 20 場面以上を回るので、時間の上限を広げる。書き出しが混ざるので、
      // やり直しはしない。
      name: 'tour',
      testMatch: ['**/__tour__/**/*.spec.ts'],
      timeout: 600_000,
      retries: 0,
    },
    {
      // マニュアルの動画の録画（`e2e/__manual__/`）。`npm run e2e:manual` だけが走らせる。
      // 並列にすると CPU の取り合いで動きがかくつくので、1 本ずつ流す。やり直しもしない。
      name: 'manual',
      testMatch: ['**/__manual__/**/*.spec.ts'],
      workers: 1,
      // trace は画面を撮り続けるので、録画と取り合わないように切る（取り合うかは比べていない）。
      use: { trace: 'off' },
      timeout: 300_000,
      retries: 0,
    },
  ],
});

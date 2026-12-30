import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// 検査のファイルを集める起点。ドライブ文字を大文字にそろえる。vitest は `environmentMatchGlobs` の
// ドライブ文字を大文字にするが、集めたファイルのパスは元のまま持つ。`e:\` で起動すると
// 1 つも当たらず、`.test.tsx` が node で動いて `document is not defined` で落ちる。
//
// `root` を直す方法は使えない。vitest の本体が別のものとして読まれ、全部の検査が「Vitest failed to
// find the current suite」で落ちる。
const testDir = process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase());

export default defineConfig({
  // .test.tsx の JSX を変換する。
  plugins: [react()],
  // ビルドと同じ `__APP_VERSION__`（electron.vite.config.ts）。検査では決まった値でよい。
  define: {
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
  },
  test: {
    dir: testDir,
    environment: 'node',
    // React の検査（.test.tsx）は jsdom、ほかは node で動かす。
    environmentMatchGlobs: [['src/**/*.test.tsx', 'jsdom']],
    // 検査のファイルごとに、別のプロセスで動かす。プロセスを使い回すと、jsdom や読み込んだ
    // モジュールの状態がほかのファイルへ漏れ、あり得ない失敗が出る。
    //
    // isolate を外す構成は採らない。src/domain だけで 18 秒が 7 秒になるが、7〜9 件が落ち、
    // 件数も回ごとに変わる。threads に替えても 2 秒しか縮まない。
    pool: 'forks',
    poolOptions: {
      forks: {
        isolate: true,
        // 同じ PC で所有者の作業が動いているので、既定（24 スレッドなら 23）まで広げない。
        // 全件を測ると、23 で 84 秒・CPU 95%、12 で 102 秒・83%、8 で 119 秒・69%。急ぐときは
        // `npx vitest run --poolOptions.forks.maxForks=23`。
        maxForks: 8,
        minForks: 1,
      },
    },
    // 1 件の上限。既定の 5 秒では、App を丸ごと描く検査が GitHub Actions の負荷で超えることがある
    // （手元で 1.4 秒の検査が 5.6 秒）。時間切れになっても検査は止まらず、後片付けと次の検査を
    // 壊すので、1 件の時間切れで同じファイルの残りが全部落ちる。止まった検査を切り上げるための
    // 値で、速さの判定ではない。
    testTimeout: 30_000,
    // `src` の検査は、場所によらず全部走らせる。ディレクトリを並べると、新しい場所の検査が知らせも
    // 無く走らなくなる。
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'manual/tools/**/*.test.ts'],
    // 性質テストを同じ結果で繰り返せるように、fast-check の種を固定する（src/test-setup.ts）。
    // jest-dom は、.test.tsx で使う DOM の比べ方を足す。
    setupFiles: ['src/test-setup.ts', 'src/test-setup-dom.ts'],
    // 前の回の結果の控えを使わない。検査のファイルを足す・消す作業が並行すると、消えたファイルを
    // 読もうとして「failed to load」で落ちることがある。
    cache: false,
  },
});

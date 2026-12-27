// 開発と検査のための環境変数を 1 か所で読む（B928）。Electron を import しない。
//
// 配布版（`app.isPackaged`）では 1 つも読まない。配布版で効くと、環境変数を書き替えられる別のプログラムが、
// 検査用の口を開かせたり、読み込む画面を手元の別のサーバーへ替えたりできる。
// 環境変数を増やすときはここへ足し、メインプロセスのほかの場所で `process.env` を読まない。

export interface DevEnv {
  /** `SMOKE_TEST=1`: 起動だけを確かめて自動で終了する。 */
  readonly smokeTest: boolean;
  /** `E2E_TEST=1`: Playwright が操作する。検査用の口を開く。 */
  readonly e2eTest: boolean;
  /** `E2E_OFFSCREEN=1`: ウィンドウを出さない。検査用の口は開かない。 */
  readonly e2eOffscreen: boolean;
  /** `E2E_SAVE_AS_PATH`: 「名前を付けて保存」の保存先。`E2E_TEST=1` のときだけ読む。 */
  readonly e2eSaveAsPath: string | null;
  /** `E2E_OPEN_PATH`: 「開く」で選ぶファイル。`E2E_TEST=1` のときだけ読む。 */
  readonly e2eOpenPath: string | null;
  /** `ELECTRON_RENDERER_URL`: electron-vite の開発サーバー。使う前に `isTrustedDevServerUrl` で確かめる。 */
  readonly rendererUrl: string | undefined;
}

export function readDevEnv(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean,
): DevEnv {
  const read = (name: string): string | undefined => (isPackaged ? undefined : env[name]);
  const e2eTest = read('E2E_TEST') === '1';
  return {
    smokeTest: read('SMOKE_TEST') === '1',
    e2eTest,
    e2eOffscreen: read('E2E_OFFSCREEN') === '1',
    e2eSaveAsPath: e2eTest ? (read('E2E_SAVE_AS_PATH') ?? null) : null,
    e2eOpenPath: e2eTest ? (read('E2E_OPEN_PATH') ?? null) : null,
    rendererUrl: read('ELECTRON_RENDERER_URL'),
  };
}

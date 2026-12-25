// レンダラーの読み込み先 URL を制限する純粋なロジック（Codex 全体レビュー MED「dev URL」対処）。
// Electron を import しない。
//
// 開発時の読み込み先 URL は、electron-vite が設定する環境変数 `ELECTRON_RENDERER_URL` から得る。
// メインプロセスはこの値を検証せずに `loadURL` へ渡してはならない。
// 改ざんされた環境変数により、プリロードと型付き IPC ブリッジが付いたウィンドウに任意の外部
// オリジンが読み込まれるおそれがあるためである。開発サーバーとして許可するのはループバックの http
// オリジンだけである。それ以外の値は、バンドル済みのファイル読み込みを代わりの処理として使う（FR-02
// オフライン完結: 外部 URL は一切読み込まない）。
//
// このモジュールはページ内遷移（`will-navigate`）の可否も判定する。
// 開発時は同一オリジンの遷移（HMR の完全リロード）だけを許可する。
// 本番ではすべてのページ内遷移を拒否する。バンドル済みのエントリは `loadFile` で 1 回だけ読み
// 込まれ、アプリがページ遷移を行うことはない。ドロップ領域外への誤ったファイルドロップでアプリ
// 画面が置き換わるのを防ぐためである。

/**
 * `url` が開発サーバーの読み込み先として許可できる場合（ループバックホスト上の http）だけ `true` を
 * 返す。
 */
export function isTrustedDevServerUrl(url: string | undefined): boolean {
  if (url === undefined) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  const host = parsed.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

/**
 * `targetUrl` へのページ内遷移が許可される場合だけ `true` を返す。
 * `trustedDevUrl` は {@link isTrustedDevServerUrl} を通過した開発時の読み込み先 URL であり、
 * 本番では `undefined` である。開発時は同一オリジン（HMR）だけ許可し、本番では一切許可しない。
 */
export function isAllowedNavigation(
  targetUrl: string,
  trustedDevUrl: string | undefined,
): boolean {
  if (trustedDevUrl === undefined) return false;
  try {
    return new URL(targetUrl).origin === new URL(trustedDevUrl).origin;
  } catch {
    return false;
  }
}

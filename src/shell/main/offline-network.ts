// Electron（Chromium）が勝手に行う通信を止める。止めないと、起動しただけで次の通信が出る。
// - つづりの検査の辞書を、Google（redirector.gvt1.com）から取ってくる。
// - Windows の「設定を自動的に検出する」が有効なら、プロキシの設定を
//   LAN の中（http://wpad/wpad.dat）へ探しに行く。

/** Electron の `app.commandLine` のうち、使う部分。 */
export interface CommandLinePort {
  appendSwitch: (name: string) => void;
}

/** プロキシを使わない。app の ready より前に呼ぶ。 */
export function disableProxyLookup(commandLine: CommandLinePort): void {
  commandLine.appendSwitch('no-proxy-server');
}

/** Electron の `Session` のうち、使う部分。 */
export interface SpellCheckPort {
  setSpellCheckerDictionaryDownloadURL: (url: string) => void;
}

/**
 * 辞書の取得先を、通信が発生しないアドレスにする。最初のウィンドウを作る前に呼ぶ。
 * `spellcheck: false` と `setSpellCheckerEnabled(false)` は、辞書を取りに行く動作を止めないため
 * 使えない（Electron 31 で実測）。
 */
export function blockSpellCheckDownloads(session: SpellCheckPort): void {
  session.setSpellCheckerDictionaryDownloadURL('about:blank');
}

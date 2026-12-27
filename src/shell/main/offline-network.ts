// Electron（Chromium）が、アプリの指示なしに行う通信を止める（FR-02、B924）。Electron を import しない。
//
// 止めないと、起動しただけで次の 2 つが起きる。
// - つづりの検査の辞書が OS に無い言語では、Google の配布元（redirector.gvt1.com）から取得する。
// - Windows の「設定を自動的に検出する」が有効なとき、プロキシの設定を LAN の中（http://wpad/wpad.dat）へ探しに行く。

/** Electron の `app.commandLine` のうち使う部分。 */
export interface CommandLinePort {
  appendSwitch: (name: string) => void;
}

/** プロキシを使わない。app の ready より前に呼ぶ。 */
export function disableProxyLookup(commandLine: CommandLinePort): void {
  commandLine.appendSwitch('no-proxy-server');
}

/** Electron の `Session` のうち使う部分。 */
export interface SpellCheckPort {
  setSpellCheckerDictionaryDownloadURL: (url: string) => void;
}

/**
 * 辞書の取得先を、通信にならないアドレスにする。最初のウィンドウを作る前に呼ぶ。
 * OS の辞書による検査は今までどおり動く。`spellcheck: false` と `setSpellCheckerEnabled(false)` は、
 * 検査を止めるだけで辞書を取りに行くので使えない（Electron 31 で実測）。
 */
export function blockSpellCheckDownloads(session: SpellCheckPort): void {
  session.setSpellCheckerDictionaryDownloadURL('about:blank');
}

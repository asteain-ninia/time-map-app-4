// Electron の既定アプリケーションメニューを無効化する（データ損失リスクの解消）。
//
// 既定メニューを放置すると、Electron/Chromium 側のロールが以下のアクセラレータをアプリより先に
// 処理する（実測済み）。
// - Ctrl+R / Ctrl+Shift+R: リロード。未保存確認が出ず、編集中のプロジェクトが破棄される。
//   データ損失の直接原因である。
// - Ctrl+W: ウィンドウを閉じる。未保存確認を経ずに閉じる経路になる。
//   責務の境界として、このモジュールが防ぐのは Ctrl+W キーの所有権だけである。
//   × ボタン、Alt+F4、タスクバー、OS シャットダウン時の未保存確認は FR-107 close ブリッジ
//   （main/close-guard.ts と createWindow の `window.on('close')`）が担当する。
//   どちらが欠けても別経路が空くため、両方が必要である。
// - Ctrl+0 / Ctrl+= / Ctrl+-: ページズーム。CSS px の尺度が変わり、FR-16 の座標対応（画面 px と経緯
//   度）および地図ズームの単一真実源が壊れる。
// - Ctrl+Shift+I: DevTools。
//
// このアプリは `autoHideMenuBar: true` で自前のメニューバー（FR-111）を主たる操作面として持つため、
// 既定メニューは冗長かつ有害である。
//
// このモジュールはどのアプリケーションメニューを設定するかの判断だけを持つ純粋ロジックであり、
// Electron を import しない（開発ガイド §5.41）。メインプロセスのロジックを Electron 非依存に保ち、
// 合成ルートだけが実物を結び付ける。
//
// 方針:
// - win32 / linux: メニューを一切設定しない（`null`）。テキスト編集の Ctrl+C/V/X/A は Chromium の
//   ネイティブ編集コマンドが処理するためメニュー由来ではなく、クリップボード操作は退行しない
//   （e2e/app-menu.spec.ts で実測固定済み）。
// - darwin: macOS は Cmd 系のキー配送がアプリメニューに依存するため、最小メニュー（`appMenu` の終了
//   等と `editMenu` のコピー・貼り付け等）だけを残す。`viewMenu`（リロード、ページズーム、
//   DevTools）と `windowMenu`（Cmd+W）は含めない。
//
// どちらの分岐でも、テンプレートに含めてよいロールは {@link ALLOWED_MENU_ROLES} の許可リストに
// 限る。将来 viewMenu などが紛れ込んで Ctrl+R が復活するのを防ぐためである。

/** アプリケーションメニューに含めてよいロール（クリップボードと終了のみ）。 */
export const ALLOWED_MENU_ROLES = ['appMenu', 'editMenu'] as const;

export type AllowedMenuRole = (typeof ALLOWED_MENU_ROLES)[number];

/** ロールだけを持つ最小のメニュー項目。click ハンドラを持たないため、Electron の型に依存しない。 */
export interface RoleMenuEntry {
  readonly role: AllowedMenuRole;
}

export type ApplicationMenuTemplate = readonly RoleMenuEntry[];

/**
 * 対象プラットフォームで設定すべきアプリケーションメニューのテンプレート。
 * `null` はメニューを設定しない（`Menu.setApplicationMenu(null)`）ことを示す。
 */
export function applicationMenuTemplate(platform: NodeJS.Platform): ApplicationMenuTemplate | null {
  if (platform === 'darwin') {
    return [{ role: 'appMenu' }, { role: 'editMenu' }];
  }
  return null;
}

/**
 * Electron の `Menu` に対する最小限のインターフェース。合成ルート（main/index.ts）だけが実物を
 * 渡し、このモジュールはテストから代替実装で検証できる。
 */
export interface ApplicationMenuApi<TMenu> {
  buildFromTemplate(template: ApplicationMenuTemplate): TMenu;
  setApplicationMenu(menu: TMenu | null): void;
}

/**
 * 既定メニューを置き換えて無効化する。必ず `setApplicationMenu` を 1 回呼ぶ。
 * 呼ばない限り Electron の既定メニューが残り、Ctrl+R で編集中のデータが破棄される。
 */
export function installApplicationMenu<TMenu>(
  api: ApplicationMenuApi<TMenu>,
  platform: NodeJS.Platform,
): void {
  const template = applicationMenuTemplate(platform);
  api.setApplicationMenu(template === null ? null : api.buildFromTemplate(template));
}

// --- dev 限定 DevTools バインド ---------------------------------------------
//
// 既定メニューを外した結果、唯一の DevTools 導線だった `toggleDevTools` ロール（Ctrl+Shift+I）が
// 無くなり、`npm run dev` でもレンダラーを確認する手段が無くなる。
// Electron は F12 を既定で割り当てていない（これは Chrome ブラウザ側の挙動である）。
// 製品ビルドでは無効のままにするため、dev サーバー経由で起動したときだけ単発のキーバインドで
// 復元する。`ALLOWED_MENU_ROLES` に `viewMenu` を戻すとリロードやページズームが復活するため
// 不可とする。判定はこのモジュールの純粋な処理に置き、`openDevTools` の呼び出しは合成ルート
// （main/index.ts）が行う。

/**
 * `before-input-event` が渡すキー入力の必要最小限の型。Electron の `Input` の構造的部分集合である。
 */
export interface KeyInputLike {
  readonly type: string;
  readonly key: string;
  readonly control: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
}

/**
 * DevTools バインドを有効にしてよいかを判定する。index.ts が読み込み先の分岐に使う
 * `ELECTRON_RENDERER_URL`（dev サーバー起動の有無）という単一の真実源に従う。
 */
export function devToolsBindingEnabled(devServerUrl: string | undefined): boolean {
  return devServerUrl !== undefined && devServerUrl !== '';
}

/**
 * 入力が DevTools 切り替え（Ctrl/Cmd+Shift+I または F12）かを判定する。
 * `keyDown` のみを見るため、1 回の打鍵で二重に発火しない。
 * アプリ自身が持つショートカット（Ctrl+Z、Ctrl+F、F5 など）には反応しない。
 */
export function isDevToolsChord(input: KeyInputLike): boolean {
  if (input.type !== 'keyDown') return false;
  if (input.key === 'F12') return true;
  return (input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i';
}

// Electron の既定のメニューを外す。どのメニューを使うかを決めるだけで、Electron は読み込まない。
//
// 既定のメニューを残すと、次のキーをアプリより先に取ってしまう（実測）。
//
// - Ctrl+R・Ctrl+Shift+R: 再読み込み。確認なしに、編集中のプロジェクトが消える。
// - Ctrl+W: ウィンドウを閉じる。
// - Ctrl+0・Ctrl+±: ページの拡大・縮小。画面の px と経緯度の対応がくずれる。
// - Ctrl+Shift+I: DevTools。
//
// Windows と Linux では、メニューを付けない。Ctrl+C・V・X・A は Chromium が処理するので、
// メニューが無くても使える（`e2e/app-menu.spec.ts` で確認）。
//
// macOS では Cmd のキーがメニュー頼みなので、`appMenu` と `editMenu` だけを残す。
// `viewMenu`（再読み込み・拡大）と `windowMenu`（Cmd+W）は入れない。使ってよいものは
// {@link ALLOWED_MENU_ROLES} に限る。

/** アプリケーションメニューに含めてよいロール（クリップボードと終了のみ）。 */
export const ALLOWED_MENU_ROLES = ['appMenu', 'editMenu'] as const;

export type AllowedMenuRole = (typeof ALLOWED_MENU_ROLES)[number];

/** メニューの項目。Electron の役割の名前だけを持つ。 */
export interface RoleMenuEntry {
  readonly role: AllowedMenuRole;
}

export type ApplicationMenuTemplate = readonly RoleMenuEntry[];

/** その OS で使うメニュー。`null` ならメニューを付けない。 */
export function applicationMenuTemplate(platform: NodeJS.Platform): ApplicationMenuTemplate | null {
  if (platform === 'darwin') {
    return [{ role: 'appMenu' }, { role: 'editMenu' }];
  }
  return null;
}

/** Electron の `Menu` のうち、使う部分。 */
export interface ApplicationMenuApi<TMenu> {
  buildFromTemplate(template: ApplicationMenuTemplate): TMenu;
  setApplicationMenu(menu: TMenu | null): void;
}

/**
 * 既定のメニューを置き換える。`setApplicationMenu` を呼ばないと、Electron の既定のメニューが
 * 残る。
 */
export function installApplicationMenu<TMenu>(
  api: ApplicationMenuApi<TMenu>,
  platform: NodeJS.Platform,
): void {
  const template = applicationMenuTemplate(platform);
  api.setApplicationMenu(template === null ? null : api.buildFromTemplate(template));
}

// 既定のメニューを外すと、DevTools を開くキーも無くなる。開発サーバーで起動したときだけ、
// キーで開けるようにする。`viewMenu` を戻すと、再読み込みと拡大も戻るので使わない。

/** `before-input-event` が渡すキー入力のうち、使う部分。 */
export interface KeyInputLike {
  readonly type: string;
  readonly key: string;
  readonly control: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
}

/** DevTools のキーを使えるようにするか。開発サーバーで起動したときだけ真。 */
export function devToolsBindingEnabled(devServerUrl: string | undefined): boolean {
  return devServerUrl !== undefined && devServerUrl !== '';
}

/**
 * DevTools のキー（Ctrl/Cmd+Shift+I か F12）か。`keyDown` だけを見るので、1 回押して
 * 2 回動くことは無い。
 */
export function isDevToolsChord(input: KeyInputLike): boolean {
  if (input.type !== 'keyDown') return false;
  if (input.key === 'F12') return true;
  return (input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i';
}

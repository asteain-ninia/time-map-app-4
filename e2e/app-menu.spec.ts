// Electron の既定のアプリケーションメニューを外してあることを、実アプリで確かめる。既定のメニューがあると、Chromium の
// 側のロールがアプリより先に次のキーを受け取る:
//   - Ctrl+R / Ctrl+Shift+R = リロード。未保存の確認も出ずに、編集中のプロジェクトが消える。
//   - Ctrl+W = ウィンドウを閉じる。未保存の確認を通らない。× / Alt+F4 / OS のシャットダウンの経路の未保存の確認は
//     e2e/close-guard.spec.ts が見る。
//   - Ctrl+0 / Ctrl+= / Ctrl+- = ページのズーム。CSS px の尺度が変わり、座標の対応（FR-16）が壊れる。
//   - Ctrl+Shift+I = DevTools。
//
// Playwright の keyboard.press は CDP の合成キーイベントで、ネイティブのアクセラレータを発火しない。
// 既定メニューの撤去は実行中の Menu と src/shell/main/app-menu.test.ts で確かめる。
// 地図のズームと入力欄での合成キーによるコピー・貼り付け・切り取りはレンダラで確かめる。

import { test, expect, type ElectronApplication, type Page } from '@playwright/test';

import { launchApp } from './helpers';

/** The window's PAGE zoom factor, read from the main process (the real truth source). */
async function pageZoomFactor(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return win === undefined ? -1 : win.webContents.getZoomFactor();
  });
}

/** The live MAP zoom mirrored onto the map input layer. */
async function mapZoom(page: Page): Promise<number> {
  const layer = page.getByTestId('map-input-layer');
  await expect(layer).toHaveAttribute('data-zoom', /.+/);
  return Number(await layer.getAttribute('data-zoom'));
}

test.describe('Electron 既定アプリケーションメニューの無効化', () => {
  // #1 実行中のアプリの Menu そのものを main の側で読む。Electron の既定のメニュー（File/Edit/View/Window/Help。
  // reload・ページのズーム・DevTools・Ctrl+W を含む）が入っていれば失敗する。
  test('起動後のアプリケーションメニューに reload / ページズーム / DevTools / 閉鎖 が存在しない', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // Flatten the WHOLE menu tree (submenus included) into role+accelerator pairs.
      const state = await app.evaluate(({ Menu }) => {
        const root = Menu.getApplicationMenu();
        if (root === null) return null;
        const out: { role: string; label: string; accelerator: string }[] = [];
        const walk = (menu: Electron.Menu): void => {
          for (const item of menu.items) {
            out.push({
              role: item.role ?? '',
              label: item.label,
              accelerator: item.accelerator ?? '',
            });
            // NOTE: leaf items expose `submenu` as NULL (not undefined) across the
            // Electron bridge, so an `!== undefined` guard crashes the walk.
            const sub: Electron.Menu | null | undefined = item.submenu;
            if (sub !== null && sub !== undefined) walk(sub);
          }
        };
        walk(root);
        return out;
      });

      if (state === null) {
        // win32 / linux: メニューは丸ごと外れている（既定メニューは存在し得ない）.
        expect(process.platform === 'darwin').toBe(false);
        return;
      }

      // darwin: appMenu + editMenu の最小構成のみ。危険なロールは1つも無い.
      const roles = state.map((i) => i.role);
      for (const forbidden of [
        'reload',
        'forcereload',
        'toggledevtools',
        'resetzoom',
        'zoomin',
        'zoomout',
        'close',
        'togglefullscreen',
      ]) {
        expect(roles.map((r) => r.toLowerCase())).not.toContain(forbidden);
      }
      // ...and no menu item claims any of the chords the app owns.
      const accelerators = state.map((i) => i.accelerator.replace(/CmdOrCtrl/i, 'Ctrl'));
      for (const chord of ['Ctrl+R', 'Ctrl+Shift+R', 'Ctrl+W', 'Ctrl+0', 'Ctrl+=', 'Ctrl+-']) {
        expect(accelerators, chord).not.toContain(chord);
      }
    } finally {
      await app.close();
    }
  });

  // Ctrl+= / Ctrl+- のハンドラが接続されていることの確認。chord の宣言だけがあってハンドラが無いと、
  // キーを押してもメニューの行を押しても data-zoom は変わらない。
  test('Ctrl+= / Ctrl+- は MAP ズームを変える（メニュー行と同一挙動）', async () => {
    const { app, page } = await launchApp();
    try {
      const boot = await mapZoom(page);
      expect(boot).toBeGreaterThan(0);

      // --- 導線 A: アクセラレータ ------------------------------------------------
      await page.keyboard.press('Control+=');
      await expect.poll(async () => mapZoom(page)).toBeGreaterThan(boot);
      const zoomedIn = await mapZoom(page);

      await page.keyboard.press('Control+-');
      await expect.poll(async () => mapZoom(page)).toBeLessThan(zoomedIn);
      // 1 回押したときの倍率は互いに逆数なので、往復すると元の倍率へ戻る（対称ステップ）。
      expect(await mapZoom(page)).toBeCloseTo(boot, 6);

      // --- 導線 A': ラベル「Ctrl++」通りの打鍵 (shift 付き) ------------------------
      // メニューは '=' を '+' として表示する（Ctrl++）。ユーザーが素直にそれを打つと
      // shift が乗る（Playwright/US 配列では key='+'）。JIS 配列では '=' 自体が Shift+「-」
      // なので **shift 無しの Ctrl+= は原理的に発生し得ず**、この経路が拡大の唯一の導線。
      // menu.ts の shift 別名が無いと未登録=無反応.
      await page.keyboard.press('Control+Shift+=');
      await expect.poll(async () => mapZoom(page)).toBeGreaterThan(boot);
      expect(await mapZoom(page)).toBeCloseTo(zoomedIn, 6);
      await page.keyboard.press('Control+-');
      await expect.poll(async () => mapZoom(page)).toBeCloseTo(boot, 6);

      // --- 導線 B: 表示メニューの行 -----------------------------------------------
      await page.getByTestId('menu-view').click();
      await page.locator('button[data-command="view.zoomIn"]').click();
      await expect.poll(async () => mapZoom(page)).toBeGreaterThan(boot);
      // メニュー行とアクセラレータは同じ COMMAND_ID / 同じ算出を通る — 小数まで一致する.
      expect(await mapZoom(page)).toBeCloseTo(zoomedIn, 6);

      await page.getByTestId('menu-view').click();
      await page.locator('button[data-command="view.zoomOut"]').click();
      await expect.poll(async () => mapZoom(page)).toBeLessThan(zoomedIn);
      expect(await mapZoom(page)).toBeCloseTo(boot, 6);

      // ...and the PAGE zoom never moved while the MAP zoom did (単一真実源).
      expect(await pageZoomFactor(app)).toBeCloseTo(1, 6);
    } finally {
      await app.close();
    }
  });

  // CDP の合成キーによる Blink の文字編集を確認する。native のメニュー経由の入力はこの検査では
  // 保証できない。macOS の editMenu によるキー入力の伝達は実機で別に確かめる必要がある。
  test('入力欄の合成 Ctrl+C / Ctrl+V / Ctrl+X でコピー・貼り付け・切り取りができる', async () => {
    const { app, page } = await launchApp();
    try {
      // 起動直後から操作できるテキスト入力欄として、地物一覧の絞り込み欄を使う。
      const input = page.getByTestId('unified-list-filter');
      await expect(input).toBeVisible();

      const copied = `コピー元テキスト-${process.pid}-${Date.now()}`;
      await input.fill(copied);
      // Select through the DOM (not Ctrl+A) so this test isolates copy/paste only.
      await input.selectText();
      await page.keyboard.press('Control+c');

      await input.fill('');
      await expect(input).toHaveValue('');
      await input.click();
      await page.keyboard.press('Control+v');

      // レンダラで貼り付けが妨げられていれば、空欄のままになる。
      await expect(input).toHaveValue(copied);

      // Ctrl+X も同じ Chromium ネイティブ編集コマンド経路 — 切り取りで空になる.
      await input.selectText();
      await page.keyboard.press('Control+x');
      await expect(input).toHaveValue('');
    } finally {
      await app.close();
    }
  });
});

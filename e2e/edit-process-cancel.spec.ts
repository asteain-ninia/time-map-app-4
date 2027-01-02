// B490: 面の移動・頂点の移動・頂点の削除・存続期間の編集の最初の計算は区切って進み、その間も画面が
// 応答する。計算が長いときだけ進捗表示が出て、Esc で操作前の状態に戻る。すぐ終わる計算では何も出ない。
// 計算が終わった直後の入力は、前の画面状態のままでは受け付けない。

import { expect, test, type Page } from '@playwright/test';

import { RESOLVED_STRINGS } from '../src/ui/conflict/strings';
import { PROCESS_PROGRESS_STRINGS } from '../src/ui/shell/strings';

import { jumpToYear, launchApp, loadProject, worldToClient } from './helpers';
import { EDITS, drag, pauseCalculation, selectA, writeProject } from './many-anchors';
import { FRESH_LAUNCH } from './shared-launch';

/** 計算が画面へ譲り、進みの表示が出る長さになる、歴史の錨の数。 */
const LONG = 8000;

/** 進捗表示が一度でも描画されたかを、以降のすべての再描画で確認する。 */
async function watchProcess(page: Page): Promise<() => Promise<boolean>> {
  await page.evaluate(() => {
    document.body.dataset['processSeen'] = 'false';
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="edit-process"]') !== null) document.body.dataset['processSeen'] = 'true';
    }).observe(document.body, { childList: true, subtree: true });
  });
  return async () => (await page.locator('body').getAttribute('data-process-seen')) === 'true';
}

for (const edit of EDITS) {
  test(`B490: ${edit.name}の計算中は、ほかの操作を受けずに断り、Esc で取りやめると記録されない`, async () => {
    const path = writeProject(edit.other(), LONG);
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, edit.year);
      const panel = page.getByTestId('edit-process');
      const status = page.getByTestId('statusbar-result');

      const resume = await pauseCalculation(page);
      await edit.run(page);
      await expect(panel).toBeAttached({ timeout: 5_000 });
      // 離した後にマウスを動かして何も無い所をクリックしても、計算も選択も変わらない。
      const empty = await worldToClient(page, { lon: 100, lat: 40 });
      await page.mouse.move(empty.x, empty.y, { steps: 3 });
      await page.mouse.click(empty.x, empty.y);
      await expect(status).toContainText(PROCESS_PROGRESS_STRINGS.busyEdit);
      await page.keyboard.press('Control+z');
      await expect(status).toContainText(PROCESS_PROGRESS_STRINGS.busyEdit);
      await expect(panel).toBeAttached();
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(status).toContainText(PROCESS_PROGRESS_STRINGS.cancelledEdit);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      await resume();
      // 残りの計算が最後まで実行される状態だと、この間に重なりの解決の画面が表示される。
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');

      // 取りやめた後は同じ所をつかめる（動かす前の形へ戻っている）。今度は最後まで待つ。
      await edit.run(page);
      await expect(page.getByTestId('conflict-dialog')).toBeVisible({ timeout: 30_000 });
      await expect(panel).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test(`B490: ${edit.name}の計算がすぐ終わるときは、進みの表示が一度も出ない`, async () => {
    const path = writeProject(edit.other(), 1);
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, edit.year);
      const seen = await watchProcess(page);
      await edit.run(page);
      await expect(page.getByTestId('conflict-dialog')).toBeVisible({ timeout: 30_000 });
      expect(await seen()).toBe(false);
    } finally {
      await app.close();
    }
  });
}

/**
 * 次に終わる計算の「最後の区切りが終わってから、React が次の実行で描くまで」の間を、`release` を呼ぶまで延ばす。
 * ふだんは一瞬なので、そのままでは本物の打鍵をここへ決まって届けられない。
 *
 * 区切りは「描画の合図か 100ms の時間切れ → `setTimeout(…, 0)`」で進み（`useDeferredCommit.ts`）、合図と時間切れには
 * 同じ関数が渡る（地図の描画が頼む合図とは、これで見分ける）。最後の区切りだけは、次の区切りを頼まない。
 * React は描く予約を `MessagePort.postMessage` で送るので、最後の区切りの中で送られた分だけを預かる。区切りの中で
 * 描き終えていれば、預かっても画面は変わらない。
 *
 * 同じ頼み方で区切って進む処理は、編集のほかにもある（ファイルを開いた後の知らせの計算）。計算を始める操作の直前に呼び、次にマウスの
 * ボタンを離した後の区切りだけを数える。
 *
 * 速い PC では、計算が画面へ一度も譲らずに終わり、区切りが 1 つも無い。譲るかどうかは `performance.now` で決まるので、
 * 計算の間だけ時計を 10 倍の速さで進める。
 */
async function holdPaintAfterFinish(page: Page): Promise<{
  readonly finished: () => Promise<void>;
  readonly release: () => Promise<void>;
}> {
  await page.evaluate(() => {
    const [timeout, frame, post] = [window.setTimeout, window.requestAnimationFrame, MessagePort.prototype.postMessage];
    const starts = new WeakSet<() => void>(); // 計算の区切りを始める関数
    let lastFrame: unknown; // 最後に描画の合図へ渡された関数
    let starting = false; // 区切りを始める関数の中
    let continued = false; // いまの区切りが、次の区切りを頼んだ
    let committed = false; // 計算を始める操作が届いた
    const now = performance.now.bind(performance);
    window.addEventListener('pointerup', () => {
      committed = true;
      const from = now();
      performance.now = () => from + (now() - from) * 10;
    }, { capture: true, once: true });
    const finish = (): void => {
      document.body.dataset['calcFinished'] = 'true';
      const ahead = performance.now() - now();
      performance.now = () => now() + ahead; // 元の速さに戻す。時刻は戻さない。
    };
    let held: (() => void)[] | null = null;
    const start = (run: () => void): void => {
      starting = true;
      try { run(); } finally { starting = false; }
    };
    const slice = (run: () => void): void => {
      if (!committed || document.body.dataset['calcFinished'] === 'true') { run(); return; }
      continued = false;
      held = [];
      try { run(); } finally {
        if (continued) {
          for (const send of held) send();
          held = null;
        } else finish();
      }
    };
    window.requestAnimationFrame = (run) => {
      lastFrame = run;
      return frame.call(window, (time) => {
        const asStart = run as () => void;
        if (starts.has(asStart)) start(asStart);
        else run(time);
      });
    };
    window.setTimeout = ((run: () => void, ms?: number) => {
      if (ms === 100 && run === lastFrame) {
        starts.add(run);
        continued = true;
        return timeout.call(window, () => { start(run); }, ms);
      }
      return timeout.call(window, starting ? () => { slice(run); } : run, ms);
    }) as typeof window.setTimeout;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]): void {
      const send = (): void => { Reflect.apply(post, this, args); };
      if (held === null) send();
      else held.push(send);
    };
    window.addEventListener('e2e-release-paint', () => {
      [window.setTimeout, window.requestAnimationFrame, MessagePort.prototype.postMessage] = [timeout, frame, post];
      for (const send of held ?? []) send();
      held = null;
    }, { once: true });
  });
  return {
    finished: () => expect(page.locator('body')).toHaveAttribute('data-calc-finished', 'true', { timeout: 30_000 }),
    release: () => page.evaluate(() => { window.dispatchEvent(new Event('e2e-release-paint')); }),
  };
}

for (const [edit, corner] of [[EDITS[0]!, [-100, -10]], [EDITS[1]!, [-100, 0]], [EDITS[2]!, [-100, -50]]] as const) {
  test(`B490: ${edit.name}の計算が重なりで止まった直後の Ctrl+Z は、1 手前を戻さない`, async () => {
    const path = writeProject(edit.other());
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, edit.year);
      const [undo, redo] = [page.getByTestId('app-can-undo'), page.getByTestId('app-can-redo')];
      // 先に、同じ面の別の角を 1 手動かしておく。
      await selectA(page, [-90, corner[1] + 10], 'tool-edit.vertex');
      await drag(page, corner, [corner[0] - 8, corner[1]]);
      await expect(undo).toHaveText('1', { timeout: 30_000 });

      let paint!: Awaited<ReturnType<typeof holdPaintAfterFinish>>;
      await edit.run(page, async () => { paint = await holdPaintAfterFinish(page); });
      await paint.finished();
      await page.keyboard.press('Control+z');
      await paint.release();
      const dialog = page.getByTestId('conflict-dialog');
      await expect(undo).toHaveText('1');
      await expect(redo).toHaveText('0');
      await expect(dialog).toBeVisible();

      if (await page.getByTestId('conflict-guide').isVisible()) await page.getByTestId('conflict-guide-close').click();
      await page.getByRole('radio', { name: /leaf-b/ }).first().check();
      await page.getByTestId('conflict-apply').click();
      await expect(dialog).toHaveCount(0, { timeout: 30_000 });
      // 解決した編集は、先の 1 手の上に別の 1 手として積まれている。
      await page.keyboard.press('Control+z');
      await expect(redo).toHaveText('1');
      await expect(undo).toHaveText('1');
    } finally {
      await app.close();
    }
  });
}

test('B490: 重なりの解決の［適用］が記録した直後の Esc で、「やめました」と言わない', async () => {
  const edit = EDITS[0]!;
  const path = writeProject(edit.other());
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, edit.year);
    await edit.run(page);
    const dialog = page.getByTestId('conflict-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    if (await page.getByTestId('conflict-guide').isVisible()) await page.getByTestId('conflict-guide-close').click();
    await page.getByRole('radio', { name: /leaf-b/ }).first().check();

    const paint = await holdPaintAfterFinish(page);
    await page.getByTestId('conflict-apply').click();
    await paint.finished();
    await page.keyboard.press('Escape');
    await paint.release();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('app-can-undo')).toHaveText('1');
    await expect(page.getByTestId('statusbar-result')).not.toContainText(RESOLVED_STRINGS.cancelled);
  } finally {
    await app.close();
  }
});

test('B490: 計算が重なりで止まった直後に窓を閉じようとすると、閉じずに聞く', { annotation: FRESH_LAUNCH }, async () => {
  const edit = EDITS[0]!;
  const path = writeProject(edit.other());
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, edit.year);
    let paint!: Awaited<ReturnType<typeof holdPaintAfterFinish>>;
    await edit.run(page, async () => { paint = await holdPaintAfterFinish(page); });
    await paint.finished();
    let closed = false;
    page.on('close', () => { closed = true; });
    // × や Alt+F4 と同じ経路。閉じてよいと答えれば、窓はすぐ閉じる。
    await app.evaluate(({ BrowserWindow }) => { setTimeout(() => { BrowserWindow.getAllWindows()[0]?.close(); }, 0); });
    await new Promise<void>((done) => { setTimeout(done, 1000); });
    expect(closed, '聞かずに窓が閉じた').toBe(false);
    await paint.release();
    await expect(page.getByTestId('unsaved-body')).toContainText('重なりの解決待ちの変更');
    await page.getByTestId('unsaved-cancel').click();
    await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  } finally {
    await app.close();
  }
});

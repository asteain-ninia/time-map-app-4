// B64: 道具が対象だけを掴んでいて戻す点が無いとき、Ctrl+Z / Ctrl+Y は大域の取り消し・やり直しへ
// 届く。点があるあいだは今までどおり道具が 1 つ戻し、大域へは届かない。
//
// **輪郭だけは違う**（2026-11-03 の所有者の裁定）: 面を掴んで頂点が無いときの Ctrl+Z は、掴んだ面を
// 離して面の選び直しへ戻る（B64 の取り込みの前の動き）。大域へ届くのは面を離したあと。

import { expect, test, type Page } from '@playwright/test';

import { STATUS_STRINGS } from '../src/ui/shell/strings';

import {
  besideSquareX,
  commitOneFace,
  commitSquareFace,
  launchApp,
  DEFAULT_FACE_HALF,
  clearSelection,
} from './helpers';

const SMALL_HALF = 60;

interface Faces {
  readonly a: { readonly x: number; readonly y: number };
  readonly b: { readonly x: number; readonly y: number };
}

/** 面を 2 つ確定する（取り消しの相手は後から足した面 B）。地物を選択していない状態で返す。 */
async function twoFaces(page: Page): Promise<Faces> {
  const first = await commitOneFace(page);
  const bx = besideSquareX(first.cx, DEFAULT_FACE_HALF, SMALL_HALF);
  await commitSquareFace(page, bx, first.cy, SMALL_HALF);
  await clearSelection(page);
  await expect(page.getByTestId('app-can-undo')).toHaveText('1');
  await expect(page.getByTestId('app-can-redo')).toHaveText('0');
  return { a: { x: first.cx, y: first.cy }, b: { x: bx, y: first.cy } };
}

const TOOLS = [
  { label: '分割', tool: 'tool-edit.knife', promotes: true },
  { label: '穴あけ', tool: 'tool-edit.drill', promotes: true },
  // 結ぶは掴んだ面を選択へ引き上げない。
  { label: '結合', tool: 'tool-edit.merge', promotes: false },
] as const;

test.describe('B64 — 対象だけを掴んでいるあいだの Ctrl+Z / Ctrl+Y', () => {
  // B10 との重なり: 枠が履歴の名前を言うのは、次の Ctrl+Z が本当にそれを戻すときだけ。
  for (const { label, tool, count, holdsTarget } of [
    { label: '分割', tool: 'tool-edit.knife', count: 'knife-point-count', holdsTarget: false },
    // 輪郭では、面を選択しているあいだ、次の Ctrl+Z で選択を解除する（所有者の裁定）ため、名前を
    // 表示するのは解除したあとになる。
    { label: '穴・飛び地', tool: 'tool-edit.ring', count: 'ring-edit-vertex-count', holdsTarget: true },
    { label: '穴あけ', tool: 'tool-edit.drill', count: 'drill-vertex-count', holdsTarget: false },
  ] as const) {
    test(`${label}: 点を打っているあいだ、元に戻す枠は履歴の名前を言わない`, async () => {
      const { app, page } = await launchApp();
      try {
        const { a } = await twoFaces(page);
        const frame = page.getByTestId('statusbar-undo');
        const named = (await frame.textContent()) ?? '';
        expect(named.startsWith(STATUS_STRINGS.undoAvailablePrefix)).toBe(true);
        const whileHeld = holdsTarget ? STATUS_STRINGS.undoAvailable : named;

        await page.getByTestId(tool).click();
        await page.mouse.click(a.x, a.y);
        await expect(frame).toHaveText(whileHeld);

        await page.mouse.click(a.x - 20, a.y - 20);
        await expect(page.getByTestId(count)).toHaveText('1');
        await expect(frame).toHaveText(STATUS_STRINGS.undoAvailable);

        // 点を戻し切ると、次の Ctrl+Z は履歴へ届くので名前が戻る（輪郭は面を離したあと）。
        await page.keyboard.press('Control+z');
        await expect(page.getByTestId(count)).toHaveText('0');
        await expect(page.getByTestId('app-can-redo')).toHaveText('0');
        await expect(frame).toHaveText(whileHeld);
        if (holdsTarget) {
          await page.keyboard.press('Control+z');
          await expect(page.getByTestId('app-can-redo')).toHaveText('0');
          await expect(frame).toHaveText(named);
        }
      } finally {
        await app.close();
      }
    });
  }

  for (const { label, tool, promotes } of TOOLS) {
    test(`${label}: 別の面の追加を取り消してやり直せる。掴んだ対象はそのまま`, async () => {
      const { app, page } = await launchApp();
      try {
        const { a } = await twoFaces(page);
        await page.getByTestId(tool).click();
        await page.mouse.click(a.x, a.y);
        await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
        const active = await page.getByTestId('app-active-feature').textContent();

        await page.keyboard.press('Control+z');
        await expect(page.getByTestId('app-can-redo')).toHaveText('1');
        // 対象は掴んだまま（道具は鍵盤を持ち続け、選択も変わらない）。
        await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
        if (promotes) await expect(page.getByTestId('app-active-feature')).toHaveText(active ?? '');

        await page.keyboard.press('Control+y');
        await expect(page.getByTestId('app-can-redo')).toHaveText('0');
        await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
      } finally {
        await app.close();
      }
    });
  }

  for (const { label, tool, kept } of [
    { label: '分割', tool: 'tool-edit.knife', kept: 'knife-tool' },
    { label: '穴あけ', tool: 'tool-edit.drill', kept: 'drill-tool' },
  ] as const) {
    test(`${label}: 点があるあいだは道具が 1 つ戻し、無くなってから大域へ届く`, async () => {
      const { app, page } = await launchApp();
      try {
        const { a } = await twoFaces(page);
        await page.getByTestId(tool).click();
        await page.mouse.click(a.x, a.y);
        const flowBefore = await page.getByTestId(kept).getAttribute('data-flow');
        // 面の内側に 1 点打つ（穴あけ・輪郭）／分断線の 1 点目（分ける）。
        await page.mouse.click(a.x - 20, a.y - 20);

        await page.keyboard.press('Control+z');
        // 大域へは届かない。
        await expect(page.getByTestId('app-can-redo')).toHaveText('0');
        // 掴んだ対象は離さない。
        await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
        await expect(page.getByTestId(kept)).toHaveAttribute('data-flow', flowBefore ?? '');

        // 2 回目は戻す点が無いので大域へ届く。対象はやはり掴んだまま。
        await page.keyboard.press('Control+z');
        await expect(page.getByTestId('app-can-redo')).toHaveText('1');
        await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
      } finally {
        await app.close();
      }
    });
  }

  test('B391: 穴あけの点を受け取った直後の Ctrl+Z は大域へ届かない', async () => {
    const { app, page } = await launchApp();
    try {
      const { a } = await twoFaces(page);
      const count = page.getByTestId('drill-vertex-count');
      const canRedo = page.getByTestId('app-can-redo');
      await page.getByTestId('tool-edit.drill').click();
      await page.mouse.click(a.x, a.y);
      await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
      await expect(count).toHaveText('0');
      // native のクリックを受けた点が DOM に反映された瞬間に、キー入力を同じ処理経路に届ける。枠の
      // 文やグローバルなキー入力が切り替わるまで待つと、B391 の順番を検査できない。
      await count.evaluate((el) => {
        const observer = new MutationObserver(() => {
          if (el.textContent !== '1') return;
          observer.disconnect();
          const target = document.activeElement ?? document.body;
          target.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
          }));
          el.setAttribute('data-b391-accepted-point', 'true');
        });
        observer.observe(el, { childList: true, characterData: true, subtree: true });
      });
      await page.mouse.click(a.x - 20, a.y - 20);
      await expect(count).toHaveAttribute('data-b391-accepted-point', 'true');
      await expect.soft(canRedo).toHaveText('0');
      await expect(count).toHaveText('0');
      await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');

      // 点を戻し切れば、同じ対象を掴んだまま大域を取り消してやり直せる。
      await page.keyboard.press('Control+z');
      await expect(canRedo).toHaveText('1');
      await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
      await page.keyboard.press('Control+y');
      await expect(canRedo).toHaveText('0');
      await page.getByTestId('tool-edit.select').click();
      await expect(page.getByTestId('app-focus-owner')).not.toHaveText('tool-drawing');
      await page.keyboard.press('Control+z');
      await expect(canRedo).toHaveText('1');
    } finally {
      await app.close();
    }
  });

  test('輪郭: 面を掴んだ直後の Ctrl+Z は、地物の履歴を戻さずに面を離す（B391）', async () => {
    const { app, page } = await launchApp();
    try {
      const { a } = await twoFaces(page);
      await page.getByTestId('tool-edit.ring').click();
      const tool = page.getByTestId('ring-edit-tool');
      const redo = page.getByTestId('app-can-redo');
      const owner = page.getByTestId('app-focus-owner');
      const count = page.getByTestId('ring-edit-vertex-count');
      await expect(tool).toHaveAttribute('data-flow', 'selecting-target');

      // 面を掴んだ DOM 更新を見たその場で押す。最初の頂点を打つ前に面を離す。
      await tool.evaluate((element) => {
        const observer = new MutationObserver(() => {
          if (element.getAttribute('data-flow') !== 'drafting') return;
          observer.disconnect();
          element.setAttribute('data-accepted-target', '1');
          (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', {
            key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
          }));
        });
        observer.observe(element, { attributes: true, attributeFilter: ['data-flow'] });
      });
      await page.mouse.click(a.x, a.y);
      await expect(tool).toHaveAttribute('data-accepted-target', '1');
      expect(await redo.textContent()).toBe('0');
      await expect(tool).toHaveAttribute('data-flow', 'selecting-target');
      await expect(owner).toHaveText('map');

      // 待機中は大域が受ける。掴み直したあとは従来の頂点取り消しと Escape を保つ。
      await page.keyboard.press('Control+z');
      await expect(redo).toHaveText('1');
      await page.keyboard.press('Control+y');
      await expect(redo).toHaveText('0');
      await page.mouse.click(a.x, a.y);
      await expect(count).toHaveText('0');
      await page.mouse.click(a.x - 20, a.y - 20);
      await expect(count).toHaveText('1');
      await page.keyboard.press('Control+z');
      await expect(count).toHaveText('0');
      await expect(tool).toHaveAttribute('data-flow', 'drafting');
      await expect(redo).toHaveText('0');
      await page.keyboard.press('Escape');
      await expect(tool).toHaveAttribute('data-flow', 'selecting-target');
      await page.keyboard.press('Control+z');
      await expect(redo).toHaveText('1');
    } finally {
      await app.close();
    }
  });

  test('輪郭: 頂点が無いときの Ctrl+Z は掴んだ面を離す。大域へ届くのは離したあと（所有者の裁定）', async () => {
    const { app, page } = await launchApp();
    try {
      const { a } = await twoFaces(page);
      await page.getByTestId('tool-edit.ring').click();
      await page.mouse.click(a.x, a.y);
      await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
      await expect(page.getByTestId('ring-edit-tool')).toHaveAttribute('data-flow', 'drafting');
      // 頂点を 1 つ打つ → 1 回目の Ctrl+Z はその頂点を戻す（大域へは届かない）。
      await page.mouse.click(a.x - 20, a.y - 20);
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      await expect(page.getByTestId('ring-edit-tool')).toHaveAttribute('data-flow', 'drafting');

      // 2 回目は頂点が無いので、掴んだ面を離して選び直しへ戻る。大域へはまだ届かない。
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('ring-edit-tool')).toHaveAttribute(
        'data-flow',
        'selecting-target',
      );
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      await expect(page.getByTestId('tool-edit.ring')).toHaveAttribute('aria-pressed', 'true');

      // 面を離したあとの Ctrl+Z は大域の取り消しへ届く。
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
    } finally {
      await app.close();
    }
  });

  for (const { label, tool } of TOOLS) {
    test(`${label}: 掴んでいる面そのものを取り消しで消しても壊れない`, async () => {
      const { app, page } = await launchApp();
      try {
        const { a, b } = await twoFaces(page);
        await page.getByTestId(tool).click();
        await page.mouse.click(b.x, b.y);
        await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');

        await page.keyboard.press('Control+z');
        await expect(page.getByTestId('app-can-redo')).toHaveText('1');
        // 消えた面を掴んだままにならない: 残った面 A を掴み直せて、道具は動き続ける。
        await page.mouse.click(a.x, a.y);
        await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
        await expect(page.getByTestId(tool)).toHaveAttribute('aria-pressed', 'true');
      } finally {
        await app.close();
      }
    });
  }
});

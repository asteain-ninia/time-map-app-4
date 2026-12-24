// B503: 分割の「継承先を選択」と結合の画面は、中のいちばん長い名前の幅まで広がっていた。幅が名前の長さと窓の
// 大きさで変わらないこと、中身が枠に収まること、低い窓でも確定のボタンが押せることを実寸で見る。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import type { Feature } from '../src/domain/feature';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';

import { answerDraftDiscardIfAsked, enterEditMode, jumpToYear, launchApp, loadProject, worldToClient } from './helpers';

const NAMES = {
  短い名前: '国',
  '日本語 40 字': '東方辺境諸侯領連合王国及び北部高原自治都市同盟共同統治地域特別行政管区第七番区画',
  '区切りの無い英数字 80 字': 'Abcdefghij'.repeat(8),
} as const;

const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 700 },
  { width: 800, height: 600 },
] as const;

/** 板の幅 440px と左右の余白 16px ずつ（`shell.css` の `--dialog-w`・`--dialog-pad`）。 */
const DIALOG_WIDTH = 472;

/** 隣り合う最上位の末端 f・g と、上位領域の候補になる集約地物 s・w。 */
function writeProject(name: string): string {
  const named = (f: Feature): Feature => ({ ...f, attributes: { ...f.attributes, name: `${name}${f.id}` } });
  const leaves = [
    leafTile('a', -40, -20, 30, 40, 's'),
    leafTile('e', 10, -20, 30, 40, 'w'),
    leafTile('f', -10, -20, 10, 40),
    leafTile('g', 0, -20, 10, 40),
  ];
  const path = test.info().outputPath('long-names.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    buildTmap({
      manifest: serialize({
        ...buildEmptyProject(),
        histories: [
          history('s', [{ year: 1000, features: [named(aggregate('s', ['a']))], vertices: [] }]),
          history('w', [{ year: 1000, features: [named(aggregate('w', ['e']))], vertices: [] }]),
          ...leaves.map((l) =>
            history(l.feature.id, [{ year: 1000, features: [named(l.feature)], vertices: l.vertices }]),
          ),
        ],
      }),
      baseMapImage: new Uint8Array(),
    }),
  );
  return path;
}

async function clickWorld(page: Page, lon: number, lat: number): Promise<void> {
  const p = await worldToClient(page, { lon, lat });
  await page.mouse.click(p.x, p.y);
}

async function expectFits(page: Page, testId: string, confirmTestId?: string): Promise<void> {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    const fit = await page.getByTestId(testId).evaluate((el) => {
      const box = el.getBoundingClientRect();
      return {
        width: Math.round(box.width),
        hidden: el.scrollWidth - el.clientWidth,
        outside: Array.from(el.querySelectorAll('*'))
          .filter((c) => c.tagName !== 'OPTION' && c.getBoundingClientRect().right > box.right)
          .map((c) => c.getAttribute('data-testid') ?? c.className),
      };
    });
    expect(fit, `${testId} ${String(size.width)}x${String(size.height)}`).toEqual({
      width: DIALOG_WIDTH,
      hidden: 0,
      outside: [],
    });
  }
  if (confirmTestId !== undefined) {
    // 中身が窓に入らない高さでも、巻き取る前から確定のボタンが見えて押せる。
    await page.setViewportSize({ width: 800, height: 420 });
    const reachable = await page.getByTestId(confirmTestId).evaluate((button) => {
      const b = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
    });
    expect(reachable, `${confirmTestId} が低い窓で押せない`).toBe(true);
  }
  await page.setViewportSize(SIZES[0]);
}

for (const [label, name] of Object.entries(NAMES)) {
  test(`B503: 結合・分割・描きかけの確認の幅が、名前の長さで変わらない（${label}）`, async () => {
    test.setTimeout(120_000);
    const path = writeProject(name);
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize(SIZES[0]);
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1200);
      await enterEditMode(page);

      await page.getByTestId('tool-edit.merge').click();
      await clickWorld(page, -5, 0);
      await clickWorld(page, 5, 0);
      await expect(page.getByTestId('merge-target-count')).toHaveText('2');
      await page.getByTestId('merge-confirm').click();
      await page.getByTestId('merge-parent-existing').click();
      await expectFits(page, 'merge-options-dialog', 'merge-options-confirm');
      // 先頭が同じ長い名前どうしでも、選んでいるほうの全文が読める。
      const picks = { 'merge-property-inherit-pick': ['f', 'g'], 'merge-parent-existing-pick': ['s', 'w'] } as const;
      for (const [pick, ids] of Object.entries(picks)) {
        for (const id of ids) {
          await page.getByTestId(pick).selectOption(id);
          await expect(page.getByTestId(pick)).toHaveAttribute('title', `${name}${id}`);
        }
      }
      await page.getByTestId('merge-options-cancel').click();

      await page.getByTestId('tool-edit.knife').click();
      await clickWorld(page, -5, 0);
      await clickWorld(page, -12, 5);
      await clickWorld(page, 1, 5);
      await expect(page.getByTestId('knife-cut-count')).toHaveText('2');

      await page.getByTestId('tool-edit.merge').click();
      const discard = page.locator('[data-testid$="-draft-discard-confirm"]');
      await expect(discard).toBeVisible();
      await expectFits(page, (await discard.getAttribute('data-testid')) ?? '');
      expect(await answerDraftDiscardIfAsked(page, 'no')).toBe(true);

      await page.getByTestId('knife-confirm-cut').click();
      await expect(page.getByTestId('knife-inheritor-dialog')).toBeVisible();
      await expectFits(page, 'knife-inheritor-dialog', 'knife-confirm-inheritor');
      const first = await page.getByTestId('knife-choose-0').innerText();
      expect(await page.getByTestId('knife-choose-1').innerText()).not.toBe(first);
      await expect(page.getByTestId('knife-inherit-sentence')).toContainText(`「${name}f」`);
    } finally {
      await app.close();
    }
  });
}

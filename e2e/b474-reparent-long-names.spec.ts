// B474: 所属を変える画面の枠（fieldset）が、候補の一覧のいちばん長い名前の幅まで広がり、画面の外へ出て
// 横の送り棒が出ていた。行き先の選び方ごとに、中身が画面の幅に収まることを実寸で見る。
// B502: 行の中で省略した候補の名前は、一覧の行と同じく `title` で全文を出し、選ぶと予告の文にも全文が出る。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import type { Feature } from '../src/domain/feature';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';

import { enterEditMode, jumpToYear, launchApp, loadProject } from './helpers';

const NAMES = {
  '日本語 40 字': '東方辺境諸侯領連合王国及び北部高原自治都市同盟共同統治地域特別行政管区第七番区画',
  '区切りの無い英数字 80 字': 'Abcdefghij'.repeat(8),
} as const;

const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 700 },
  { width: 800, height: 600 },
] as const;

/** 最上位の末端 f と、下位領域を 1 つずつ持つ集約地物 s・w。名前は全部長い。 */
function writeProject(name: string): string {
  const named = (f: Feature): Feature => ({
    ...f,
    attributes: { ...f.attributes, name: `${name}${f.id}` },
  });
  const a = leafTile('a', -40, -20, 30, 40, 's');
  const e = leafTile('e', 10, -20, 30, 40, 'w');
  const f = leafTile('f', -10, -20, 10, 40);
  const path = test.info().outputPath('long-names.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    buildTmap({
      manifest: serialize({
        ...buildEmptyProject(),
        histories: [
          history('s', [{ year: 1000, features: [named(aggregate('s', ['a']))], vertices: [] }]),
          history('a', [{ year: 1000, features: [named(a.feature)], vertices: a.vertices }]),
          history('w', [{ year: 1000, features: [named(aggregate('w', ['e']))], vertices: [] }]),
          history('e', [{ year: 1000, features: [named(e.feature)], vertices: e.vertices }]),
          history('f', [{ year: 1000, features: [named(f.feature)], vertices: f.vertices }]),
        ],
      }),
      baseMapImage: new Uint8Array(),
    }),
  );
  return path;
}

/** 画面の横のはみ出し。候補の一覧の中で省略される名前は、切られて見えないので数えない。 */
async function sideways(page: Page): Promise<{ readonly hidden: number; readonly outside: readonly string[] }> {
  return page.getByTestId('reparent-options-dialog').evaluate((dialog) => {
    const right = dialog.getBoundingClientRect().left + dialog.clientLeft + dialog.clientWidth;
    return {
      hidden: dialog.scrollWidth - dialog.clientWidth,
      outside: Array.from(dialog.querySelectorAll('*'))
        .filter((el) => el.closest('.parent-tree__pick') === null || el.matches('.parent-tree__pick'))
        .filter((el) => el.getBoundingClientRect().right > right + 0.5)
        .map((el) => el.getAttribute('data-testid') ?? el.className),
    };
  });
}

for (const [label, name] of Object.entries(NAMES)) {
  test(`B474: 長い名前（${label}）でも、所属を変える画面が横にはみ出さない`, async () => {
    test.setTimeout(120_000);
    const path = writeProject(name);
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1200);
      await enterEditMode(page);
      await page.getByTestId('ledger-expand-s').click();
      await page.getByTestId('feature-list-item-a').click();
      await page.getByTestId('parent-pick').click();
      await expect(page.getByTestId('reparent-options-dialog')).toBeVisible();

      const choices: Readonly<Record<string, () => Promise<void>>> = {
        既存の集約地物: async () => {
          await page.getByTestId('reparent-parent-existing').click();
          for (const id of ['s', 'w', 'f']) {
            // 選べる行は名前に、選べない行は理由と一緒にボタンに、全文の札が付く。
            const item = page.getByTestId(`reparent-parent-existing-pick-item-${id}`);
            const titled = (await item.isDisabled()) ? item : item.locator('.parent-tree__name');
            await expect(titled).toHaveAttribute('title', new RegExp(`(^|\\n)${name}${id}(\\n|$)`));
          }
          await page.getByTestId('reparent-parent-existing-pick-item-w').click();
          await expect(page.getByTestId('reparent-preview')).toContainText(`${name}w`);
        },
        '既存の末端地物（分け残しができる）': async () => {
          await page.getByTestId('reparent-parent-existing-pick-item-f').click();
          await expect(page.getByTestId('reparent-direct-domain')).toBeVisible();
        },
        '新しく作る（別の上位領域の下）': async () => {
          await page.getByTestId('reparent-parent-create').click();
          await page.getByTestId('reparent-parent-create-name').fill(name);
          await page.getByTestId('reparent-create-terminal-under').click();
          await page.getByTestId('reparent-create-terminal-pick-item-w').click();
        },
        最上位: async () => {
          await page.getByTestId('reparent-parent-none').click();
        },
      };
      for (const [choice, pick] of Object.entries(choices)) {
        await pick();
        for (const size of SIZES) {
          await page.setViewportSize(size);
          expect(await sideways(page), `${choice} ${String(size.width)}x${String(size.height)}`).toEqual({
            hidden: 0,
            outside: [],
          });
        }
      }
    } finally {
      await app.close();
    }
  });
}

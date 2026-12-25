// 所属の変更で、移す地物が一度存在しなくなって再び現れるとき、再び現れた後の所属を選ばせる（B389）。
// 2 つの選択をマウスで選び、後の年の所属が選んだとおりになることを見る。
//
// 選択を出す条件と既定は `src/ui/reparent/ReparentOptionsDialog.test.tsx`、引き継ぎの記録は
// `src/domain/affiliation/parent-carry.test.ts` が見る。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test } from '@playwright/test';

import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { REPARENT_STRINGS } from '../src/ui/reparent/strings';

import { enterEditMode, jumpToYear, launchApp, loadProject } from './helpers';

/**
 * 集約地物 s は最上位で、下位領域 a が離れる 1500〜1800 年は存在しない。w は s の行き先になる別の
 * 集約地物。
 */
function writeProject(parentEnd?: number): string {
  const inside = leafTile('a', -40, -20, 30, 40, 's');
  const alone = leafTile('a', -40, -20, 30, 40);
  const e = leafTile('e', 10, -20, 30, 40, 'w');
  const path = test.info().outputPath('absence.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [
        history('s', [
          { year: 1000, end: 1500, features: [aggregate('s', ['a'])], vertices: [] },
          { year: 1500, end: 1800, features: [aggregate('s', [])], vertices: [] },
          { year: 1800, features: [aggregate('s', ['a'])], vertices: [] },
        ]),
        history('a', [
          { year: 1000, end: 1500, features: [inside.feature], vertices: inside.vertices },
          { year: 1500, end: 1800, features: [alone.feature], vertices: alone.vertices },
          { year: 1800, features: [inside.feature], vertices: inside.vertices },
        ]),
        history('w', [{ year: 1000, ...(parentEnd === undefined ? {} : { end: parentEnd }), features: [aggregate('w', ['e'])], vertices: [] }]),
        history('e', [{ year: 1000, ...(parentEnd === undefined ? {} : { end: parentEnd }), features: [e.feature], vertices: e.vertices }]),
      ],
    }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

for (const { parentEnds, choice } of [false, true].flatMap((parentEnds) =>
  (['stop', 'carry'] as const).map((choice) => ({ parentEnds, choice })))) {
  test(`${parentEnds ? 'B561: 親の不在予告も選択に従う' : 'B389: 存在しない期間の後の所属をマウスで選び、後の年の所属が選んだとおりになる'}（${choice}）`, async () => {
    const path = writeProject(parentEnds ? 2000 : undefined);
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1200);
      await enterEditMode(page);
      await page.getByTestId('feature-list-item-s').click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('s');
      await page.getByTestId('sidebar-tab-properties').click();
      const parent = page.getByTestId('parent-value');
      await expect(parent).toHaveText(PROPERTY_STRINGS.parentNone);

      // 右の欄の「上位領域」のボタンから、所属の変え方を選ぶ画面へ入る。
      await page.getByTestId('parent-pick').click();
      const dialog = page.getByTestId('reparent-options-dialog');
      await expect(dialog).toBeVisible();
      await page.getByTestId('reparent-parent-existing').click();
      await page.getByTestId('reparent-parent-existing-pick-item-w').click();

      await expect(page.getByTestId('reparent-absence-crossing')).toContainText(
        REPARENT_STRINGS.absenceCrossingLine('agg-s', '1500年', '1800年', 'その年'),
      );
      const stop = page.getByTestId('reparent-absence-stop');
      const carry = page.getByTestId('reparent-absence-carry');
      await expect(stop).toBeChecked();
      const preview = page.getByTestId('reparent-preview');
      if (parentEnds) await expect(preview).not.toContainText('2000年で終了して存在しなくなるため');
      await carry.click();
      await expect(carry).toBeChecked();
      await expect(stop).not.toBeChecked();
      if (parentEnds) await expect(preview).toContainText('2000年で終了して存在しなくなるため');
      if (choice === 'stop') {
        await stop.click();
        await expect(stop).toBeChecked();
        await expect(carry).not.toBeChecked();
        if (parentEnds) await expect(preview).not.toContainText('2000年で終了して存在しなくなるため');
      }
      await page.getByTestId('reparent-options-confirm').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');

      const after = choice === 'carry' ? 'agg-w' : PROPERTY_STRINGS.parentNone;
      for (const [year, expected] of [
        [1100, PROPERTY_STRINGS.parentNone],
        [1200, 'agg-w'],
        [1499, 'agg-w'],
        [1800, after],
        [parentEnds ? 1999 : 2500, after],
      ] as const) {
        await jumpToYear(page, year);
        await expect(parent, `${String(year)}年の上位領域`).toHaveText(expected);
      }
      // 間の年は、どちらを選んでも存在しないまま。
      await jumpToYear(page, 1600);
      await expect(page.getByTestId('property-absent')).toBeVisible();
    } finally {
      await app.close();
    }
  });
}

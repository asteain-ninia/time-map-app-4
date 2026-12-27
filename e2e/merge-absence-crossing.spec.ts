// 結合で、対象が一度存在しなくなって再び存在するとき、再び存在する年からの扱いを選ばせる（B389）。
// 2 つの選択をマウスで選び、後の年の所属が選んだとおりになることを見る。
//
// 選択を出す条件・予告・持ち越しは `src/ui/app-merge-absence-choice.test.tsx`、確定した記録は
// `src/ui/merge/merge-absence-choice.test.tsx` が見る。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test } from '@playwright/test';

import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { MERGE_OPTIONS_STRINGS } from '../src/ui/merge/strings';

import { enterEditMode, jumpToYear, launchApp, loadProject } from './helpers';

/** 国 k（州 a）と、連合 u。u の州は 1500 年に終わる e と、1800 年に始まる n。 */
function writeProject(): string {
  const a = leafTile('a', -60, -20, 30, 40, 'k');
  const e = leafTile('e', -20, -20, 30, 40, 'u');
  const n = leafTile('n', 20, -20, 30, 40, 'u');
  const path = test.info().outputPath('merge-absence.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [
        history('k', [{ year: 1000, features: [aggregate('k')], vertices: [] }]),
        history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        history('u', [{ year: 1000, features: [aggregate('u')], vertices: [] }]),
        history('e', [{ year: 1000, end: 1500, features: [e.feature], vertices: e.vertices }]),
        history('n', [{ year: 1800, features: [n.feature], vertices: n.vertices }]),
      ],
    }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

for (const choice of ['stop', 'carry'] as const) {
  test(`B389: 結合した後、再び存在する年からの扱いをマウスで選ぶ（${choice}）`, async () => {
    const path = writeProject();
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1200);
      await enterEditMode(page);
      await page.getByTestId('ledger-mark-k').click();
      await page.getByTestId('ledger-mark-u').click();
      await page.getByTestId('tool-edit.merge').click();
      await page.getByTestId('merge-confirm').click();
      const dialog = page.getByTestId('merge-options-dialog');
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId('merge-absence-crossing')).toContainText(
        MERGE_OPTIONS_STRINGS.absenceCrossingLine('agg-u', '1500年', '1800年', 'その年'),
      );
      const stop = page.getByTestId('merge-absence-stop');
      const carry = page.getByTestId('merge-absence-carry');
      await expect(stop).toBeChecked();
      await carry.click();
      await expect(carry).toBeChecked();
      await expect(stop).not.toBeChecked();
      if (choice === 'stop') {
        await stop.click();
        await expect(stop).toBeChecked();
      }
      await page.getByTestId('merge-options-confirm').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');

      const union = page.getByTestId('feature-list-item-u');
      for (const [year, present] of [[1100, 1], [1200, 0], [1600, 0], [1800, choice === 'stop' ? 1 : 0]] as const) {
        await jumpToYear(page, year);
        await expect(union, `${String(year)}年の連合`).toHaveCount(present);
      }
    } finally {
      await app.close();
    }
  });
}

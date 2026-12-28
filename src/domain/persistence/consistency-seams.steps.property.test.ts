// 境の継ぎ目の検出を区切りながら進めても、最後まで 1 度に回した答えと件数・組・順・名前が同じであること。
// 開いた後の知らせは区切りながら数える（`ui/file-ops/file-commands.ts`）。
//
//   npx vitest run src/domain/persistence/consistency-seams.steps.property.test.ts

import { expect, it } from 'vitest';

import { getCalendar } from '../time/calendar';
import {
  checkConsistency,
  checkRepairConsistency,
  INCONSISTENCY,
  detectUnsharedSeamInconsistencies,
  detectUnsharedSeamInconsistencySteps,
  distinctAnchorTimes,
} from './consistency';
import { detectUnsharedSeams, detectUnsharedSeamSteps, UNSHARED_SEAM_DETAIL } from './consistency-seams';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { randomSeamHistories } from './fixtures-unshared-seams';

const CAL = getCalendar('gregorian');

/** 区切りを 1 つずつ進めて、答えと区切りの数を返す。 */
function stepThrough<T>(steps: Generator<void, T, void>): { value: T; pauses: number } {
  let pauses = 0;
  for (;;) {
    const step = steps.next();
    if (step.done === true) return { value: step.value, pauses };
    pauses += 1;
  }
}

it('区切りながら進めた答えは、1 度に回した答えと件数・組・順・名前まで同じ', () => {
  const seen = { same: 0, tJunction: 0, line: 0, pauses: 0, mostPauses: 0 };
  for (let seed = 1; seed <= 240; seed += 1) {
    const histories = randomSeamHistories(seed, seed % 20 === 0);
    const times = distinctAnchorTimes(histories, CAL);
    const atOnce = detectUnsharedSeams(histories, times, CAL);
    const stepped = stepThrough(detectUnsharedSeamSteps(histories, times, CAL));
    expect(stepped.value, `種 ${String(seed)}`).toEqual(atOnce);

    // 2 本を交互に進めても、互いの答えを変えない（途中の表を共有していない）。
    const first = detectUnsharedSeamSteps(histories, times, CAL);
    const second = detectUnsharedSeamSteps(histories, times, CAL);
    let a = first.next();
    let b = second.next();
    while (a.done !== true || b.done !== true) {
      if (a.done !== true) a = first.next();
      if (b.done !== true) b = second.next();
    }
    expect(a.value, `種 ${String(seed)}（交互の 1 本目）`).toEqual(atOnce);
    expect(b.value, `種 ${String(seed)}（交互の 2 本目）`).toEqual(atOnce);

    seen.same += atOnce.filter((f) => f.detail === UNSHARED_SEAM_DETAIL.SameCoordinate).length;
    seen.tJunction += atOnce.filter((f) => f.detail === UNSHARED_SEAM_DETAIL.TJunction).length;
    seen.line += atOnce.filter((f) => String(f.featureIds[0]).startsWith('l')).length;
    seen.pauses += stepped.pauses;
    seen.mostPauses = Math.max(seen.mostPauses, stepped.pauses);
  }
  // テストデータが、どちらの形も線情報の組も含み、検出の途中で区切りが何度も入る大きさであること。
  expect(seen.same).toBeGreaterThan(1000);
  expect(seen.tJunction).toBeGreaterThan(1000);
  expect(seen.line).toBeGreaterThan(20);
  expect(seen.mostPauses).toBeGreaterThan(10);
});

it('読み込みの検査の知らせの行も、区切りながら数えた行と同じ', () => {
  for (const seed of [3, 20, 40, 77]) {
    const histories = randomSeamHistories(seed, seed % 20 === 0);
    const rows = detectUnsharedSeamInconsistencies(histories, CAL);
    expect(stepThrough(detectUnsharedSeamInconsistencySteps(histories, CAL)).value).toEqual(rows);
    const project = { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    const report = checkConsistency(project, CAL);
    expect((report.notices ?? []).filter((r) => r.kind === INCONSISTENCY.UnsharedSeam)).toEqual(rows);
    expect(rows.length).toBeGreaterThan(0);
    // 開くときの検査は、修復の行は同じで、知らせを入れない。
    expect(checkRepairConsistency(project, CAL)).toEqual({ ok: report.ok, inconsistencies: report.inconsistencies });
  }
});

it('歴史の錨が 1 つも無い記録は、区切らずに 0 件を返す', () => {
  expect(stepThrough(detectUnsharedSeamSteps([], [], CAL))).toEqual({ value: [], pauses: 0 });
});

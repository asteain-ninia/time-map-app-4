import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { withName } from '../../domain/attributes';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import { isDirectDomainLeaf, type Feature } from '../../domain/feature';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { timePointYearMonthDay } from '../../domain/time/time-point';
import { mountApp } from '../fixtures-app-bench';
import { latestStore } from '../fixtures-store-capture';
import { existingFeaturesAt } from '../live-lookup';

import { calendar, commitMerge, expectClean, project, Y } from './fixtures-commit-merge';
import { mergeLaterNotice } from './merge-later-anchors-notice';

vi.mock('../state/store', async (load) =>
  (await import('../fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function named<F extends Feature>(feature: F, name: string): F {
  return { ...feature, attributes: withName(feature.attributes, name) };
}

function country(id: string, name: string, parent?: string) {
  return history(id, [{ year: 1000, features: [named(aggregate(id, parent), name)], vertices: [] }]);
}

/** 重ならない面を、同じ形のまま別の所属に移す。 */
function province(id: string, name: string, x: number, records: readonly [number, string | undefined][], end?: number) {
  return history(id, records.map(([year, parent], i) => {
    const tile = leafTile(id, x, 0, 5, 5, parent);
    return { year, features: [named(tile.feature, name)], vertices: tile.vertices,
      ...(i === records.length - 1 && end !== undefined ? { end } : {}) };
  }));
}

function world(mixed: boolean) {
  return project([
    country('A', '甲国'), country('B', '乙国'), country('M', '丙国'),
    province('a', '甲本州', -120, [[1000, 'A']]),
    province('b', '乙本州', -100, [[1000, 'B']]),
    province('m', '丙本州', -80, [[1000, 'M']]),
    province('p', '北州', -60, [[1000, 'A'], [1200, 'M']]),
    province('q', '南州', -40, [[1000, 'A'], [1250, undefined]]),
    province('d', '終州', -20, [[1000, 'B']], 1300),
    province('e', '東州', 0, [[1000, 'M'], [1400, 'A']]),
    province('f', '西州', 20, [[1400, 'B']]),
    province('i', '内州', 40, [[1000, 'A'], [1450, 'B']]),
    ...(mixed ? [province('l', '末端', 60, [[1000, undefined]])] : []),
  ]);
}

const ordinaryUnderResult = (root: ReturnType<typeof world>, year: number): string[] =>
  existingFeaturesAt(root, Y(year)).filter((f) => f.parentId === fid('R') && !isDirectDomainLeaf(f)).map((f) => String(f.id)).sort();

const expectedLines = [
  '1200年: 「北州」が「丙国」の下位領域へ移り、結合後の地物の下位領域から外れます。',
  '1250年: 「南州」が最上位の地物になり、結合後の地物の下位領域から外れます。',
  '1300年: 下位領域「終州」が終了します。',
  '1400年: 「東州」「西州」が結合後の地物の下位領域に加わります。',
];

describe('B559: 結合した国の州がより新しい年に外れる／加わる予告', () => {
  it.each([false, true])('実際の所属変更と予告が同じになる（末端地物混在=%s）', (mixed) => {
    const root = world(mixed);
    const targets = mixed ? ['A', 'B', 'l'] : ['A', 'B'];
    const features = existingFeaturesAt(root, Y(1100));
    const notice = mergeLaterNotice(root.histories, features, targets.map(fid), Y(1100), calendar);
    const after = commitMerge(root, targets, undefined, undefined, Y(1100));
    expectClean(after);
    const stable = mixed ? ['a', 'b', 'l'] : ['a', 'b'];
    const under = (year: number, children: readonly string[]) =>
      expect(ordinaryUnderResult(after, year)).toEqual([...stable, ...children].sort());
    under(1199, ['p', 'q', 'd', 'i']);
    under(1200, ['q', 'd', 'i']);
    expect(existingFeaturesAt(after, Y(1200)).find((f) => f.id === 'p')?.parentId).toBe('M');
    under(1249, ['q', 'd', 'i']);
    under(1250, ['d', 'i']);
    expect(existingFeaturesAt(after, Y(1250)).find((f) => f.id === 'q')).toBeDefined();
    expect(existingFeaturesAt(after, Y(1250)).find((f) => f.id === 'q')?.parentId).toBeUndefined();
    under(1299, ['d', 'i']);
    under(1300, ['i']);
    expect(existingFeaturesAt(after, Y(1300)).some((f) => f.id === 'd')).toBe(false);
    under(1399, ['i']);
    under(1400, ['e', 'f', 'i']);
    under(1449, ['e', 'f', 'i']);
    under(1450, ['e', 'f', 'i']);
    expect(notice.inheritedLines).toEqual(expectedLines);
  });

  it.each([false, true])('実際のAppの結合確認に出て、そのまま確定する（末端地物混在=%s）', async (mixed) => {
    const app = await mountApp(latestStore, world(mixed));
    await app.moveTo(1100);
    await app.click('mode-view');
    await app.click('ledger-mark-A');
    await app.click('ledger-mark-B');
    if (mixed) await app.click('ledger-mark-l');
    await app.click('tool-edit.merge');
    await app.click('merge-confirm');
    expect(app.has('merge-options-inherited')).toBe(true);
    expect(screen.getAllByTestId('merge-inherited-line').map((line) => line.textContent)).toEqual(expectedLines);
    const before = app.store.getState().domain;
    await app.click('merge-options-confirm');
    await waitFor(() => expect(app.has('merge-options-dialog')).toBe(false));
    const after = app.store.getState().domain;
    expect(after).not.toBe(before);
    const resultId = existingFeaturesAt(after, Y(1100)).find((f) =>
      f.kind === 'aggregate' && f.id !== fid('M'))?.id;
    expect(resultId).toBeDefined();
    const parentAt = (id: string, year: number) => existingFeaturesAt(after, Y(year)).find((f) => f.id === id)?.parentId;
    expect(parentAt('p', 1199)).toBe(resultId);
    expect(parentAt('p', 1200)).toBe(fid('M'));
    expect(parentAt('q', 1250)).toBeUndefined();
    expect(existingFeaturesAt(after, Y(1300)).some((f) => f.id === 'd')).toBe(false);
    expect(parentAt('e', 1400)).toBe(resultId);
    expect(parentAt('f', 1400)).toBe(resultId);
    expect(parentAt('i', 1449)).toBe(resultId);
    expect(parentAt('i', 1450)).toBe(resultId);
  });

  it('同年の変更は1行、行き先ごとにまとめ、直轄領を二重に数えない', () => {
    const dd = leafTile('ad', -140, 0, 5, 5, 'A');
    const root = project([
      country('A', '甲国'), country('B', '乙国'), country('M', '丙国'), country('N', '丁国'),
      province('a', '甲本州', -120, [[1000, 'A']]),
      province('b', '乙本州', -100, [[1000, 'B']]),
      province('m', '丙本州', -80, [[1000, 'M']]),
      province('n', '丁本州', -70, [[1000, 'N']]),
      province('p', '北州', -60, [[1000, 'A'], [1200, 'M']]),
      province('q', '南州', -40, [[1000, 'B'], [1200, 'M']]),
      province('r', '離州', -20, [[1000, 'B'], [1200, 'N']]),
      province('t', '独州', 0, [[1000, 'A'], [1200, undefined]]),
      province('d', '終州', 20, [[1000, 'A']], 1200),
      province('e1', '新一州', 40, [[1200, 'A']]),
      province('e2', '新二州', 60, [[1200, 'A']]),
      province('e3', '新三州', 80, [[1200, 'B']]),
      history('ad', [{ year: 1200, features: [named({ ...dd.feature, directDomain: true }, '甲国 直轄領')], vertices: dd.vertices }]),
    ]);
    const notice = mergeLaterNotice(root.histories, existingFeaturesAt(root, Y(1100)), [fid('A'), fid('B')], Y(1100), calendar);
    const after = commitMerge(root, ['A', 'B'], undefined, undefined, Y(1100));
    expectClean(after);
    expect(ordinaryUnderResult(after, 1199)).toEqual(['a', 'b', 'd', 'p', 'q', 'r', 't']);
    expect(ordinaryUnderResult(after, 1200)).toEqual(['a', 'b', 'e1', 'e2', 'e3']);
    const afterFeatures = existingFeaturesAt(after, Y(1200));
    expect(afterFeatures.find((f) => f.id === 'p')?.parentId).toBe('M');
    expect(afterFeatures.find((f) => f.id === 'q')?.parentId).toBe('M');
    expect(afterFeatures.find((f) => f.id === 'r')?.parentId).toBe('N');
    expect(afterFeatures.find((f) => f.id === 't')).toBeDefined();
    expect(afterFeatures.find((f) => f.id === 't')?.parentId).toBeUndefined();
    expect(afterFeatures.some((f) => f.id === 'd')).toBe(false);
    expect(afterFeatures.filter((f) => isDirectDomainLeaf(f) && f.parentId === 'R')).toHaveLength(1);
    expect(notice.inheritedLines).toEqual([
      '1200年: 「甲国」の直轄領の形の変化を引き継ぎます。' +
      '「北州」「南州」が「丙国」の下位領域へ移り、結合後の地物の下位領域から外れます。' +
      '「離州」が「丁国」の下位領域へ移り、結合後の地物の下位領域から外れます。' +
      '「独州」が最上位の地物になり、結合後の地物の下位領域から外れます。' +
      '下位領域「終州」が終了します。' +
      '「新一州」「新二州」 ほか 1 件が結合後の地物の下位領域に加わります。',
    ]);
  });

  it('州が結果地物の中で別の下位領域の下へ移るだけなら外れたとは言わない', () => {
    const root = project([
      country('A', '甲国'), country('B', '乙国'), country('Q', '中州', 'A'),
      province('a', '甲本州', -120, [[1000, 'A']]),
      province('b', '乙本州', -100, [[1000, 'B']]),
      province('q', '中州の郡', -80, [[1000, 'Q']]),
      province('p', '往復州', -60, [[1000, 'A'], [1200, 'Q'], [1300, 'B']]),
    ]);
    const notice = mergeLaterNotice(root.histories, existingFeaturesAt(root, Y(1100)), [fid('A'), fid('B')], Y(1100), calendar);
    const after = commitMerge(root, ['A', 'B'], undefined, undefined, Y(1100));
    expectClean(after);
    expect(ordinaryUnderResult(after, 1199)).toEqual(['Q', 'a', 'b', 'p']);
    expect(ordinaryUnderResult(after, 1200)).toEqual(['Q', 'a', 'b']);
    expect(existingFeaturesAt(after, Y(1200)).find((f) => f.id === 'p')?.parentId).toBe('Q');
    expect(ordinaryUnderResult(after, 1300)).toEqual(['Q', 'a', 'b', 'p']);
    expect(notice.inheritedLines).toEqual([]);
  });

  it('一度内側の州へ移った後に外へ出たり戻ったりする年も言う', () => {
    const root = project([
      country('A', '甲国'), country('B', '乙国'), country('Q', '中州', 'A'), country('M', '丙国'),
      province('a', '甲本州', -120, [[1000, 'A']]), province('b', '乙本州', -100, [[1000, 'B']]),
      province('q', '中州の郡', -80, [[1000, 'Q']]), province('m', '丙本州', -70, [[1000, 'M']]),
      province('p', '往復州', -60, [[1000, 'A'], [1200, 'Q'], [1300, 'M'], [1400, 'Q']]),
    ]);
    const notice = mergeLaterNotice(root.histories, existingFeaturesAt(root, Y(1100)), [fid('A'), fid('B')], Y(1100), calendar);
    const after = commitMerge(root, ['A', 'B'], undefined, undefined, Y(1100));
    expectClean(after);
    for (const [year, parent] of [[1200, 'Q'], [1300, 'M'], [1400, 'Q']] as const) {
      expect(existingFeaturesAt(after, Y(year)).find((f) => f.id === 'p')?.parentId).toBe(parent);
    }
    expect(existingFeaturesAt(after, Y(1400)).find((f) => f.id === 'Q')?.parentId).toBe('R');
    expect(notice.inheritedLines).toEqual([
      '1300年: 「往復州」が「丙国」の下位領域へ移り、結合後の地物の下位領域から外れます。',
      '1400年: 「往復州」が結合後の地物の下位領域に加わります。',
    ]);
  });

  it('同じ年月日の変化はまとめ、同じ年の別の日は別の行で言う', () => {
    const date = (month: number, day: number) => timePointYearMonthDay(1200, month, day);
    const retime = (h: FeatureHistory, start: ReturnType<typeof date>): FeatureHistory => ({
      ...h, series: { entries: h.series.entries.map((entry, i) => i === 0 ? entry : { ...entry, start }) },
    });
    const root = project([
      country('A', '甲国'), country('B', '乙国'),
      province('a', '甲本州', -120, [[1000, 'A']]), province('b', '乙本州', -100, [[1000, 'B']]),
      retime(province('p', '北州', -60, [[1000, 'A'], [1200, undefined]]), date(1, 15)),
      retime(province('e', '東州', -40, [[1000, undefined], [1200, 'A']]), date(1, 15)),
      retime(province('q', '南州', -20, [[1000, 'B'], [1200, undefined]]), date(2, 20)),
    ]);
    const notice = mergeLaterNotice(root.histories, existingFeaturesAt(root, Y(1100)), [fid('A'), fid('B')], Y(1100), calendar);
    const after = commitMerge(root, ['A', 'B'], undefined, undefined, Y(1100));
    expectClean(after);
    const parent = (id: string, time: ReturnType<typeof date>) =>
      existingFeaturesAt(after, time).find((f) => f.id === id)?.parentId;
    expect(parent('p', date(1, 14))).toBe('R');
    expect(parent('p', date(1, 15))).toBeUndefined();
    expect(parent('e', date(1, 14))).toBeUndefined();
    expect(parent('e', date(1, 15))).toBe('R');
    expect(parent('q', date(2, 19))).toBe('R');
    expect(parent('q', date(2, 20))).toBeUndefined();
    expect(notice.inheritedLines).toEqual([
      '1200年1月15日: 「北州」が最上位の地物になり、結合後の地物の下位領域から外れます。「東州」が結合後の地物の下位領域に加わります。',
      '1200年2月20日: 「南州」が最上位の地物になり、結合後の地物の下位領域から外れます。',
    ]);
  });

  it('州が集約地物なら、その記録が続いても実在を失い、戻る年を言う', () => {
    const sub = leafTile('s', -60, 0, 5, 5, 'Q');
    const root = project([
      country('A', '甲国'), country('B', '乙国'), country('Q', '中州', 'A'),
      province('a', '甲本州', -120, [[1000, 'A']]),
      province('b', '乙本州', -100, [[1000, 'B']]),
      history('s', [
        { year: 1000, end: 1200, features: [sub.feature], vertices: sub.vertices },
        { year: 1300, features: [sub.feature], vertices: sub.vertices },
      ]),
    ]);
    const notice = mergeLaterNotice(root.histories, existingFeaturesAt(root, Y(1100)), [fid('A'), fid('B')], Y(1100), calendar);
    const after = commitMerge(root, ['A', 'B'], undefined, undefined, Y(1100));
    expectClean(after);
    expect(ordinaryUnderResult(after, 1199)).toEqual(['Q', 'a', 'b']);
    expect(ordinaryUnderResult(after, 1200)).toEqual(['a', 'b']);
    expect(ordinaryUnderResult(after, 1300)).toEqual(['Q', 'a', 'b']);
    expect(notice.inheritedLines).toEqual([
      '1200年: 下位領域「中州」が終了します。',
      '1300年: 「中州」が結合後の地物の下位領域に加わります。',
    ]);
  });
});

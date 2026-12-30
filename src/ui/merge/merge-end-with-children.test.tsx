// 下位領域ごと終わる予定の国を、その終わりより古い年に合体（結合）するとき、下位領域を残すか、予定どおり終わらせるかを
// 選べる（B730。所有者の答え 2026-12-30。初めは「残す」）。

import { describe, expect, it } from 'vitest';

import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { CARRY_ACROSS_ABSENCE } from '../../domain/affiliation/parent-carry';
import { setEnd, setEndWithChildren } from '../../domain/anchor-series';
import { fid } from '../../domain/deletion/fixtures';
import { projectsEqual, type DomainProject } from '../../domain/persistence/index';
import { existingFeaturesAt } from '../live-lookup';
import { agg, calendar, commitMerge, direct, expectClean, project, rec, standing, tile, Y, type Histories } from './fixtures-commit-merge';
import { mergeEndWithChildrenLines } from './merge-end-with-children-notice';

const YEARS = [999, 1000, 1200, 1299, 1300, 1399, 1400, 1499, 1500, 1599, 1600, 1799, 1800, 2500];

/** `year` 年の終わりに、下位領域ごと終わる印を付けた記録。 */
const marked = (h: Histories[number], year: number): Histories[number] => ({ ...h, series: setEndWithChildren(h.series, Y(year), true, calendar) });

/** 1500 年に下位領域ごと終わる国 N（州 P と直轄領 D）。 */
const nation = (parent?: string): Histories => [
  marked(rec('N', [1000, 1500, agg('N', parent)]), 1500),
  rec('P', [1000, undefined, tile('P', 0, 'N')]),
  rec('D', [1000, undefined, direct('D', 1, 'N')]),
];
/** 終わりの年を渡した国 M（州 Q。`land` なら直轄領 E も）。 */
const other = (end: number | undefined, withChildren: boolean, land = false): Histories => {
  const m = rec('M', [1000, end, agg('M')]);
  return [
    withChildren && end !== undefined ? marked(m, end) : m,
    rec('Q', [1000, undefined, tile('Q', 2, 'M')]),
    ...(land ? [rec('E', [1000, undefined, direct('E', 3, 'M')])] : []),
  ];
};

const asks = (histories: Histories, targets: readonly string[] = ['N', 'M'], carry?: Parameters<typeof commitMerge>[2]): boolean => {
  const root = project(histories);
  return mergeEndWithChildrenLines(histories, existingFeaturesAt(root, Y(1300)), targets.map(fid), Y(1300), calendar, carry).length > 0;
};
const merge = (histories: Histories, together: boolean | undefined, decision: ParentDecision = parentNone, targets = ['N', 'M']): DomainProject =>
  commitMerge(project(histories), targets, undefined, decision, Y(1300), undefined, together);
const withResult = (root: DomainProject, edit: (h: Histories[number]) => Histories[number]): DomainProject =>
  ({ ...root, histories: root.histories.map((h) => (h.featureId === fid('R') ? edit(h) : h)) });
/** 結果の国の終わりを外す。 */
const endless = (root: DomainProject): DomainProject => withResult(root, (h) => {
  const cleared = setEnd(h.series, h.series.entries.at(-1)!.anchor.id, null, calendar);
  if (!cleared.ok) throw new Error('終わりを外せない');
  return { ...h, series: cleared.series };
});

/**
 * 「残す」との違いは、`gone` が 1500 年から（戻る年まで）居ないことだけ。印を外せば、同じ枚数の面が同じ上位領域の下に残る
 * （直轄領がまとまる形では番号が替わるので、番号は比べない）。
 */
function expectOnlyEnds(histories: Histories, gone: readonly (readonly [string, number])[], decision?: ParentDecision, targets?: string[]): DomainProject {
  expect(asks(histories, targets)).toBe(true);
  const [together, keep] = [merge(histories, true, decision, targets), merge(histories, false, decision, targets)];
  for (const root of [together, keep]) expectClean(root);
  const unmarked = withResult(together, (h) => ({ ...h, series: setEndWithChildren(h.series, Y(1500), false, calendar) }));
  for (const year of YEARS) {
    const absent = new Set(gone.flatMap(([id, back]) => (year >= 1500 && year < back ? [id] : [])));
    expect.soft(standing(together, year), `${String(year)} 年`).toEqual(standing(keep, year).filter((s) => !absent.has(s.split('^')[0]!)));
    expect.soft(standing(unmarked, year).map((s) => s.split('^')[1]).sort(), `印を外す ${String(year)} 年`)
      .toEqual(standing(keep, year).map((s) => s.split('^')[1]).sort());
  }
  return together;
}

describe('下位領域ごと終わる予定の国を、その終わりより古い年に合体する（B730）', () => {
  const sooner = [...nation(), ...other(1400, false, true)];

  it('初めの値（残す）は、選択を渡さない確定と同じ記録になる', () => {
    expect(projectsEqual(merge(sooner, undefined), merge(sooner, false))).toBe(true);
    expect(standing(merge(sooner, undefined), 1500)).toEqual(['D^-', 'E^-', 'P^-', 'Q^-']);
  });

  it('終わらせると、N の州と直轄領だけが 1500 年で終わる。先に終わる M の州と直轄領は残る', () => {
    const after = expectOnlyEnds(sooner, [['P', 9999], ['D', 9999]]);
    expect(standing(after, 1300)).toEqual(['P^R', 'Q^R', 'R^-', '直^R']);
    expect(standing(after, 1500)).toEqual(['E^-', 'Q^-']);
  });

  it('結果の国の終わりを外すと、州も直轄領も終わらずに続く', () => {
    for (const land of [false, true]) {
      const after = endless(merge([...nation(), ...other(1400, false, land)], true));
      expect(standing(after, 2500), String(land)).toEqual(expect.arrayContaining(['P^R', 'R^-', '直^R']));
      expectClean(after);
    }
  });

  it('同じ年に下位領域ごと終わる国どうしなら、両方の下位領域が終わる', () => {
    const both = [...nation(), ...other(1500, true, true)];
    expect(asks(both)).toBe(true);
    const after = merge(both, true);
    expectClean(after);
    expect(standing(after, 1499)).toEqual(['P^R', 'Q^R', 'R^-', '直^R']);
    expect(standing(after, 1500)).toEqual([]);
    expect(standing(endless(after), 2500)).toEqual(['P^R', 'Q^R', 'R^-', '直^R']);
  });

  it('終わらない国どうしを合体してから、結果の国を 1500 年に下位領域ごと終わらせたのと同じ記録になる（原則 3）', () => {
    for (const m of [other(1400, false, true), other(1400, false), other(1500, true, true)]) {
      const planned = [...nation(), ...m];
      const unplanned = planned.map((h) => {
        if (h.featureId !== fid('N') && !(h.featureId === fid('M') && h.series.entries[0]!.end?.year === 1500)) return h;
        const cleared = setEnd(h.series, h.series.entries[0]!.anchor.id, null, calendar);
        if (!cleared.ok) throw new Error('終わりを外せない');
        return { ...h, series: cleared.series };
      });
      const endedLater = withResult(merge(unplanned, undefined), (h) => {
        const ended = setEnd(h.series, h.series.entries.at(-1)!.anchor.id, Y(1500), calendar);
        if (!ended.ok) throw new Error('終わらせられない');
        return marked({ ...h, series: ended.series }, 1500);
      });
      expect(projectsEqual(merge(planned, true), endedLater)).toBe(true);
    }
  });

  it('同じ年に州を残して終わる国の州は、終わらない', () => {
    expect(standing(expectOnlyEnds([...nation(), ...other(1500, false)], [['P', 9999], ['D', 9999]]), 1500)).toEqual(['Q^-']);
  });

  it('1500 年までに終わる 1 枚の面とも合体できる', () => {
    expectOnlyEnds([...nation(), rec('L', [1000, 1400, tile('L', 4)])], [['P', 9999], ['D', 9999]], parentNone, ['N', 'L']);
  });

  it('N が 1800 年に戻るなら、州と直轄領も N の下に戻る', () => {
    const back = (land: boolean): Histories => {
      const n = marked(rec('N', [1000, 1500, agg('N')], [1800, undefined, agg('N')]), 1500);
      return [n, ...nation().slice(1), ...other(1400, false, land)];
    };
    for (const land of [false, true]) {
      const after = expectOnlyEnds(back(land), [['P', 1800], ['D', 1800]]);
      expect(standing(after, 1799)).toEqual(land ? ['E^-', 'Q^-'] : ['Q^-']);
      expect(standing(after, 1800)).toEqual(land ? ['E^-', 'N^-', 'P^N', 'Q^-', '直^N'] : ['N^-', 'P^N', 'Q^-', '直^N']);
      expectClean(endless(after));
    }
  });

  it('自分の歴史の錨で 1600 年に戻る州と直轄領は、その記録のまま戻る', () => {
    const histories = [
      nation()[0]!, rec('P', [1000, undefined, tile('P', 0, 'N')], [1600, undefined, tile('P', 0, 'N')]),
      rec('D', [1000, undefined, direct('D', 1, 'N')], [1600, undefined, direct('D', 1, 'N')]), ...other(1400, false, true),
    ];
    const after = expectOnlyEnds(histories, [['P', 1600], ['D', 1600]]);
    const own = after.histories.find((h) => h.featureId === fid('P'))!.series.entries.at(-1)!;
    expect([own.start, own.anchor.snapshot.features[0]!.parentId]).toEqual([Y(1600), fid('N')]);
  });

  it('合体した年より後にできた直轄領も一緒に終わり、結果の国の終わりを外すと続く', () => {
    const after = expectOnlyEnds([...nation().slice(0, 2), rec('D', [1400, undefined, direct('D', 1, 'N')]), ...other(1400, false)], [['P', 9999], ['D', 9999]]);
    expect(standing(endless(after), 2500)).toEqual(['P^R', 'Q^-', 'R^-', '直^R']);
  });

  it('州の下の郡も一緒に終わる', () => {
    expectOnlyEnds([
      nation()[0]!, rec('P', [1000, undefined, agg('P', 'N')]), rec('g', [1000, undefined, tile('g', 0, 'P')]),
      ...other(1400, false),
    ], [['P', 9999], ['g', 9999]]);
  });

  it('連合の下に置いても、新しい上位領域の下に置いても、同じに終わる', () => {
    const union = (end?: number): Histories => [
      rec('U', [1000, end, agg('U')]), rec('u', [1000, undefined, tile('u', 5, 'U')]), ...nation('U'), ...other(1400, false),
    ];
    for (const decision of [parentExisting(fid('U')), parentCreate({ name: 'F' }, parentNone), parentNone]) {
      expectOnlyEnds(union(), [['P', 9999], ['D', 9999]], decision);
    }
    // 連合も、後で下位領域ごと終わる。
    const later = union(1800).map((h) => (h.featureId === fid('U') ? marked(h, 1800) : h));
    expectOnlyEnds(later, [['P', 9999], ['D', 9999]], parentExisting(fid('U')));
  });

  it('1400 年に国になる 1 枚の面どうしの合体でも選べる', () => {
    const histories = [
      marked(rec('N', [1000, undefined, tile('N', 0)], [1400, 1500, agg('N')]), 1500),
      rec('P', [1400, undefined, tile('P', 0, 'N')]),
      rec('M', [1000, 1450, tile('M', 1)]),
    ];
    expect(standing(expectOnlyEnds(histories, [['P', 9999]]), 1499)).toEqual(['P^R', 'R^-']);
  });
});

describe('選択を出さない形（B730）', () => {
  it('予定の終わりと結果の国の終わりが違えば、表せないので出さず、どちらを渡しても残す', () => {
    for (const histories of [
      [...nation(), ...other(undefined, false, true)],
      [...nation(), ...other(1600, false)],
      [...nation(), ...other(1400, true)],
      [...nation(), ...other(1600, true)],
    ]) {
      expect(asks(histories)).toBe(false);
      expect(projectsEqual(merge(histories, true), merge(histories, undefined))).toBe(true);
    }
  });

  it('1500 年まで続く直轄領が 2 つあり、片方だけが終わるか、戻る年が違えば出さない', () => {
    expect(asks([...nation(), ...other(1500, false, true)])).toBe(false);
    const returning = [...nation(), ...other(1500, true, true)].map((h) =>
      h.featureId === fid('E') ? rec('E', [1000, undefined, direct('E', 3, 'M')], [1600, undefined, direct('E', 3, 'M')]) : h);
    expect(asks(returning)).toBe(false);
  });

  it('下位領域がその年より前に終わるなら、結果が変わらないので出さない', () => {
    expect(asks([nation()[0]!, rec('P', [1000, 1450, tile('P', 0, 'N')]), ...other(1400, false)])).toBe(false);
  });

  it('下位領域を残して終わる国だけなら出さない', () => {
    expect(asks([rec('N', [1000, 1500, agg('N')]), ...nation().slice(1), ...other(1400, false)])).toBe(false);
  });

  it('結合する相手が、存在しない期間の後に N の下位領域として戻るなら出さない', () => {
    const histories = [
      ...nation(), rec('M', [1000, undefined, agg('M')], [1450, undefined, agg('M', 'N')]),
      rec('Q', [1000, 1350, tile('Q', 2, 'M')]), rec('q', [1450, undefined, tile('q', 2, 'M')]),
    ];
    expect(asks(histories, undefined, CARRY_ACROSS_ABSENCE.Stop)).toBe(false);
  });

  it('N が連合と一緒に先に終わる予定なら出さない', () => {
    const histories = [
      marked(rec('U', [1000, 1450, agg('U')]), 1450), rec('u', [1000, undefined, tile('u', 5, 'U')]), ...nation('U'), ...other(1400, false),
    ];
    expect(asks(histories)).toBe(false);
  });

  it('存在しない期間の後は元の国に戻すと選んだら出さない。結合後の国に含めるなら出す', () => {
    const histories = [
      nation()[0]!, rec('P', [1000, 1350, tile('P', 0, 'N')], [1450, undefined, tile('P', 0, 'N')]), ...other(1400, false),
    ];
    expect(asks(histories, undefined, CARRY_ACROSS_ABSENCE.Stop)).toBe(false);
    expect(asks(histories, undefined, CARRY_ACROSS_ABSENCE.Carry)).toBe(true);
  });
});

// 下位領域ごと終わる予定の国を、その終わりより古い年に合体（結合）するとき、下位領域を残すか、予定どおり終わらせるかを
// 選べる（B730。初めは「残す」）。

import { fcSeed } from '../../test-setup';
import { describe, expect, it } from 'vitest';

import fc from 'fast-check';

import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { CARRY_ACROSS_ABSENCE } from '../../domain/affiliation/parent-carry';
import { insideAny } from '../../domain/affiliation/series-intervals';
import { setEnd, setEndWithChildren } from '../../domain/anchor-series';
import { fid } from '../../domain/deletion/fixtures';
import { FEATURE_KIND, isDirectDomainLeaf } from '../../domain/feature';
import { endedWithParentIntervals, existenceIndexOf } from '../../domain/hierarchy/existence';
import { asVertexId } from '../../domain/ids';
import { checkConsistency, projectsEqual, type DomainProject } from '../../domain/persistence/index';
import { existingFeaturesAt, featuresAt, verticesAt } from '../live-lookup';
import { agg, calendar, commitMerge, direct, expectClean, project, rec, standing, tile, Y, type Drawn, type Histories } from './fixtures-commit-merge';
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

  it('終わらない国どうしを合体してから、結果の国を 1500 年に下位領域ごと終わらせたのと同じ記録になる（原則 4）', () => {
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

/** 頂点の番号を座標から付け直した面（隣り合う面が同じ頂点を引く）。 */
const shared = (drawn: Drawn): Drawn => {
  const { feature, vertices } = drawn;
  if (feature.kind !== FEATURE_KIND.Leaf) return drawn;
  const ids = new Map(vertices.map((v) => [v.id, asVertexId(`v${String(v.coordinate.lon)}_${String(v.coordinate.lat)}`)]));
  const rings = feature.shape.rings.map((r) => ({ ...r, vertexIds: r.vertexIds.map((id) => ids.get(id)!) }));
  return { feature: { ...feature, shape: { ...feature.shape, rings } }, vertices: vertices.map((v) => ({ ...v, id: ids.get(v.id)! })) };
};
/** その年の面ごとの、輪と頂点の番号と座標。 */
const outlines = (root: DomainProject, year: number): Map<string, string> => {
  const { byId } = verticesAt(root, Y(year));
  return new Map(featuresAt(root, Y(year)).flatMap((f) => (f.kind !== FEATURE_KIND.Leaf ? [] : [[
    String(f.id), JSON.stringify(f.shape.rings.map((r) => [r.id, ...r.vertexIds.map((id) => [id, byId.get(id)!.coordinate])])),
  ] as const])));
};
/**
 * 「残す」との違いが、`gone` の地物が居ないことだけなのを、面の輪と頂点の番号まで含めて確かめる。
 */
function expectOnlyGone(together: DomainProject, keep: DomainProject, year: number, gone: ReadonlySet<string>): void {
  const placed = (root: DomainProject, out: ReadonlySet<string>): string[] => {
    const features = featuresAt(root, Y(year)).filter((f) => !out.has(String(f.id)));
    const ids = new Set(features.map((f) => f.id));
    return features.map((f) => `${String(f.id)}^${f.parentId !== undefined && ids.has(f.parentId) ? String(f.parentId) : '-'}`).sort();
  };
  expect(placed(together, new Set()), `${String(year)} 年`).toEqual(placed(keep, gone));
  const [now, kept] = [outlines(together, year), outlines(keep, year)];
  for (const [id, outline] of now) expect(outline, `${String(year)} 年の ${id}`).toBe(kept.get(id));
}
/** 下位領域のそれぞれに終わりを書く形: 選択が出て、`gone` の地物が、その年から（戻る年まで）居ないことだけが違う。 */
function expectWritten(histories: Histories, gone: readonly (readonly [string, number, number])[]): DomainProject {
  expect(asks(histories)).toBe(true);
  const [together, keep] = [merge(histories, true), merge(histories, false)];
  for (const root of [together, keep]) expectClean(root);
  expect(projectsEqual(keep, merge(histories, undefined))).toBe(true);
  for (const year of YEARS) expectOnlyGone(together, keep, year, new Set(gone.flatMap(([id, from, to]) => (year >= from && year < to ? [id] : []))));
  return together;
}
const recordOf = (root: DomainProject, id: string): Histories[number] => root.histories.find((h) => h.featureId === fid(id))!;
/** 結果の国の直轄領の、面のある横の範囲（10 度の升目の番号）。 */
const landColumns = (root: DomainProject, year: number): number[] => {
  const { byId } = verticesAt(root, Y(year));
  const land = featuresAt(root, Y(year)).find((f) => f.parentId === fid('R') && isDirectDomainLeaf(f));
  if (land?.kind !== FEATURE_KIND.Leaf) return [];
  return [...new Set(land.shape.rings.flatMap((r) => {
    const lons = r.vertexIds.map((id) => byId.get(id)!.coordinate.lon);
    const from = Math.min(...lons) / 10;
    return Array.from({ length: Math.max(...lons) / 10 - from }, (_, i) => from + i);
  }))].sort((a, b) => a - b);
};

describe('結果の国の終わりでは表せないとき、下位領域のそれぞれに終わりを書く（B730）', () => {
  /** P・D・E・Q が隣り合い、境の頂点を共有する。 */
  const adjacent = (end?: number): Histories => [
    nation()[0]!,
    rec('P', [1000, undefined, shared(tile('P', 0, 'N'))]), rec('D', [1000, undefined, shared(direct('D', 1, 'N'))]),
    rec('M', [1000, end, agg('M')]),
    rec('E', [1000, undefined, shared(direct('E', 2, 'M'))]), rec('Q', [1000, undefined, shared(tile('Q', 3, 'M'))]),
  ];

  it('終わりの無い国と合体すると、P は 1500 年で終わり、結果の国の直轄領は 1500 年から E の土地だけになる', () => {
    const after = expectWritten(adjacent(), [['P', 1500, 9999], ['D', 1500, 9999]]);
    expect(standing(after, 1499)).toEqual(['P^R', 'Q^R', 'R^-', '直^R']);
    expect(standing(after, 1500)).toEqual(['Q^R', 'R^-', '直^R']);
    expect([1300, 1499, 1500, 2500].map((year) => landColumns(after, year))).toEqual([[1, 2], [1, 2], [2], [2]]);
    expect(recordOf(after, 'P').series.entries.at(-1)!.end).toEqual(Y(1500));
    // E の角と、Q との境は、合体の前と同じ番号。
    const land = featuresAt(after, Y(1500)).find((f) => isDirectDomainLeaf(f))!;
    expect(new Set(land.kind === FEATURE_KIND.Leaf ? land.shape.rings[0]!.vertexIds : [])).toEqual(new Set(['v20_0', 'v30_0', 'v30_10', 'v20_10']));
  });

  it('州が N より後の年に郡ごと終わる予定でも、N と一緒に終わり、先に自分の歴史の錨で戻った郡は残る', () => {
    const after = merge([
      nation()[0]!, marked(rec('P', [1000, 1700, agg('P', 'N')]), 1700), rec('g', [1000, undefined, tile('g', 0, 'P')], [1600, undefined, tile('g', 0, 'P')]),
      ...other(undefined, false),
    ], true);
    expectClean(after);
    expect([1499, 1500, 1600, 1700].map((year) => standing(after, year).filter((s) => /^[Pg]/.test(s)))).toEqual([['P^R', 'g^P'], [], ['g^-'], ['g^-']]);
  });

  it('1600 年に終わる国との合体でも、同じに終わる', () => {
    expectWritten(adjacent(1600), [['P', 1500, 9999], ['D', 1500, 9999]]);
  });

  it('M に直轄領が無ければ、結果の国の直轄領も 1500 年で終わる', () => {
    const after = expectWritten([...nation(), ...other(undefined, false)], [['P', 1500, 9999], ['D', 1500, 9999]]);
    expect(standing(after, 1499)).toEqual(['P^R', 'Q^R', 'R^-', '直^R']);
    expect(standing(after, 1500)).toEqual(['Q^R', 'R^-']);
  });

  it('自分の歴史の錨で 1600 年に戻る州は、その歴史の錨のまま戻る', () => {
    const histories = adjacent().map((h) => (h.featureId === fid('P')
      ? rec('P', [1000, undefined, shared(tile('P', 0, 'N'))], [1600, undefined, shared(tile('P', 0, 'N'))]) : h));
    const after = expectWritten(histories, [['P', 1500, 1600], ['D', 1500, 9999]]);
    expect(recordOf(after, 'P').series.entries.at(-1)).toEqual(recordOf(project(histories), 'P').series.entries.at(-1));
  });

  it('N が 1800 年に戻るなら、州と直轄領も N の下に戻る', () => {
    const n = marked(rec('N', [1000, 1500, agg('N')], [1800, undefined, agg('N')]), 1500);
    const after = expectWritten([n, ...adjacent().slice(1)], [['P', 1500, 1800], ['D', 1500, 1800]]);
    expect(standing(after, 1799)).toEqual(['Q^R', 'R^-', '直^R']);
    expect(standing(after, 1800)).toEqual(['N^-', 'P^N', 'Q^R', 'R^-', '直^N', '直^R']);
  });

  it('州の下の郡も一緒に終わり、州の終わりを外すと、州も郡も結果の国の下で続く', () => {
    const histories = [
      nation()[0]!, rec('P', [1000, undefined, agg('P', 'N')]), rec('g', [1000, undefined, tile('g', 0, 'P')]), ...other(undefined, false),
    ];
    const after = expectWritten(histories, [['P', 1500, 9999], ['g', 1500, 9999]]);
    const p = recordOf(after, 'P');
    const cleared = setEnd(p.series, p.series.entries.at(-1)!.anchor.id, null, calendar);
    if (!cleared.ok) throw new Error('終わりを外せない');
    const again = { ...after, histories: after.histories.map((h) => (h === p ? { ...h, series: cleared.series } : h)) };
    expectClean(again);
    expect(standing(again, 2500)).toEqual(['P^R', 'Q^R', 'R^-', 'g^P']);
  });

  it('違う年に下位領域ごと終わる国どうしなら、先に終わる国の下位領域に終わりを書き、残りは結果の国の終わりで表す', () => {
    const later = expectWritten([...nation(), ...other(1600, true, true)], [
      ['P', 1500, 9999], ['D', 1500, 9999], ['Q', 1600, 9999], ['E', 1600, 9999],
    ]);
    expect(standing(endless(later), 2500)).toEqual(['Q^R', 'R^-', '直^R']);
    const sooner = expectWritten([...nation(), ...other(1400, true)], [['Q', 1400, 9999], ['P', 1500, 9999], ['D', 1500, 9999]]);
    expect(standing(endless(sooner), 2500)).toEqual(['P^R', 'R^-', '直^R']);
  });

  it('同じ年に終わる国の片方だけが下位領域ごと終わり、どちらも直轄領を持つなら、その国の下位領域だけが終わる', () => {
    const after = expectWritten([...nation(), ...other(1500, false, true)], [['P', 1500, 9999], ['D', 1500, 9999]]);
    expect(standing(after, 1500)).toEqual(['E^-', 'Q^-']);
  });

  it('同じ年に終わる直轄領の、戻る年が違うときも、それぞれの年に戻る', () => {
    const returning = [...nation(), ...other(1500, true, true)].map((h) =>
      h.featureId === fid('E') ? rec('E', [1000, undefined, direct('E', 3, 'M')], [1600, undefined, direct('E', 3, 'M')]) : h);
    expectWritten(returning, [['P', 1500, 9999], ['D', 1500, 9999], ['Q', 1500, 9999], ['E', 1500, 1600]]);
  });

  it('連合と一緒に先に終わる予定の国が入っていれば、画面が言わないその国の下位領域は終わらせない', () => {
    const histories = [
      marked(rec('U', [1000, 1450, agg('U')]), 1450), rec('u', [1000, undefined, tile('u', 5, 'U')]), ...nation('U'), ...other(1500, true),
    ];
    expect(standing(expectWritten(histories, [['Q', 1500, 9999]]), 1500)).toEqual(['D^-', 'P^-']);
  });

  it('その連合が後の年に戻る形でも、画面が言わない国の下位領域は終わらせない', () => {
    const histories = [
      marked(rec('U', [1000, 1450, agg('U')], [1900, undefined, agg('U')]), 1450),
      rec('u', [1000, undefined, tile('u', 5, 'U')]),
      rec('N', [1000, undefined, agg('N', 'U')]), ...nation().slice(1), ...other(1500, true),
    ];
    const stop = (together: boolean): DomainProject =>
      commitMerge(project(histories), ['N', 'M'], CARRY_ACROSS_ABSENCE.Stop, parentNone, Y(1300), undefined, together);
    const [after, keep] = [stop(true), stop(false)];
    expectClean(after);
    expect(standing(keep, 1500)).toEqual(['D^-', 'P^-', 'Q^-']);
    expect(standing(after, 1500)).toEqual(['D^-', 'P^-']);
  });

  it('結果の国が続くかどうかで、確認の文が違う', () => {
    const lines = (histories: Histories): readonly string[] =>
      mergeEndWithChildrenLines(histories, existingFeaturesAt(project(histories), Y(1300)), [fid('N'), fid('M')], Y(1300), calendar);
    const [plan, written, land] = lines(adjacent());
    expect(plan).toContain('1500年で終了する予定です');
    expect(written).toBe('終わらせる場合は、下位領域それぞれの終了年が1500年になります。後で結合後の地物の終了年を変更しても、下位領域の終了年は変わりません。');
    expect(land).toBe('直轄領「leaf-D」だった土地は、1500年に結合後の地物の直轄領から外れます。');
    expect(lines([...nation(), ...other(1500, false, true)])).toEqual([plan, written]);
    expect(lines([...nation(), ...other(1400, false)])).toEqual([plan]);
  });

  it('どの記録でも、残す合体との違いは、予定どおり終わる下位領域が居ないことだけ', () => {
    const year = (...years: number[]) => fc.constantFrom(...years);
    const child = fc.record({
      start: year(1000, 1000, 1350, 1450), end: fc.option(year(1420, 1700)), again: fc.option(year(1500, 1550, 1750)), nested: fc.boolean(),
    });
    const world = fc.record({
      returns: fc.option(year(1600, 1800)), end: fc.option(year(1400, 1500, 1600), { freq: 1 }), mark: fc.boolean(),
      children: fc.array(child, { minLength: 6, maxLength: 6 }),
    });
    let compared = 0;
    fc.assert(fc.property(world, ({ returns, end, mark, children }) => {
      const kids = children.flatMap(({ start, end: until, again, nested }, i): Histories => {
        const [parent, id] = [i < 3 ? 'N' : 'M', `c${String(i)}`];
        // どちらの国にも、いつも居る州を 1 つ持たせる。
        const [from, to] = i === 1 || i === 4 ? [1000, undefined] : [start, until ?? undefined];
        const own = i === 2 || i === 3 ? shared(direct(id, i, parent)) : nested ? agg(id, parent) : shared(tile(id, i, parent));
        const back = again !== null && (to === undefined || again >= to) ? [[again, undefined, own] as const] : [];
        return [rec(id, [from, to, own], ...back), ...(own.feature.kind === FEATURE_KIND.Aggregate ? [rec(`${id}g`, [1000, undefined, shared(tile(`${id}g`, i, id))])] : [])];
      });
      const m = rec('M', [1000, end ?? undefined, agg('M')]);
      const histories = [
        marked(rec('N', [1000, 1500, agg('N')], ...(returns === null ? [] : [[returns, undefined, agg('N')] as const])), 1500),
        mark && end !== null ? marked(m, end) : m, ...kids,
      ];
      fc.pre(checkConsistency(project(histories), calendar).inconsistencies.length === 0 && asks(histories));
      compared += 1;
      const [together, keep] = [merge(histories, true), merge(histories, false)];
      expectClean(keep);
      expectClean(together);
      const index = existenceIndexOf(histories, calendar);
      for (const t of [...YEARS, 1420, 1450, 1550, 1700, 1750]) {
        expectOnlyGone(together, keep, t, new Set(histories.flatMap(({ featureId }) =>
          (insideAny(Y(t), endedWithParentIntervals(index, featureId), calendar) ? [String(featureId)] : []))));
      }
    }), { numRuns: 120, seed: fcSeed(730) });
    expect(compared).toBeGreaterThan(60);
  });
});

describe('選択を出さない形（B730）', () => {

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

// 集約地物を含む合体（結合）の結果地物の直轄領（`domain/merge/result-direct-domain.ts`。所有者の答え 2026-12-23・2026-12-24）。
// どの年でも 1 つ以下で、主体の直轄領と、主体が 1 枚の面へ戻っている年の土地を合わせた形になる。州はそのまま結果地物の下へ移る。
//
//   npx vitest run src/ui/merge/merge-result-direct-domain.test.tsx

import { describe, expect, it } from 'vitest';

import { withName, type ColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, fid } from '../../domain/deletion/fixtures';
import { isDirectDomainLeaf, withParentId, type Feature, type LeafFeature } from '../../domain/feature';
import { existingSliceAt } from '../../domain/hierarchy/existence';
import { manifestToProject, parseManifest, projectsEqual, serialize, type DomainProject } from '../../domain/persistence/index';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { timePointYearMonthDay } from '../../domain/time/time-point';
import { formatTimePoint } from '../timeline/time-display';
import {
  area,
  box,
  calendar,
  circling,
  commitMerge,
  hist,
  merge,
  move,
  outlines,
  problems,
  project,
  recordAt,
  timeOf,
  tryMerge,
  unsharedPoints,
  vertexAt,
  type Corner,
  type Drawn,
  type Record1,
  type When,
} from './fixtures-merge-result-series';
import { mergeLaterNotice } from './merge-later-anchors-notice';

const under = (drawn: Drawn, parent: string): Drawn => ({ ...drawn, feature: withParentId(drawn.feature, fid(parent)) });
/** `parent` の直轄領にする（名前は既定の名前。`extra` で利用者の書いた中身を足す）。 */
const direct = (drawn: Drawn, parent: string, extra: Partial<LeafFeature> = {}): Drawn => {
  const feature = under(drawn, parent).feature as LeafFeature;
  return { ...drawn, feature: { ...feature, directDomain: true, attributes: withName(feature.attributes, `${parent} 直轄領`), ...extra } };
};
const country = (id: string, children: readonly string[], name = id): Drawn => {
  const feature = aggregate(id, children);
  return { feature: { ...feature, attributes: withName(feature.attributes, name) }, vertices: [] };
};
const namedByUser = (name: string): Partial<LeafFeature> => ({
  attributes: { name, startYear: 0, endYear: 1 },
  directDomainNamedByUser: true,
});

/** その年の `parent` の直轄領。 */
function directDomainsAt(root: DomainProject, year: number, parent = 'RES1'): readonly Feature[] {
  return effectiveStateAt(root, timeOf(year), calendar).features.filter((f) => isDirectDomainLeaf(f) && f.parentId === fid(parent));
}
const idsAt = (root: DomainProject, year: number, parent = 'RES1'): readonly string[] =>
  directDomainsAt(root, year, parent).map((f) => String(f.id));
/** 直轄領 `id` の、合体した年からの歴史。 */
const later = (root: DomainProject, id: string, from: number): readonly string[] =>
  outlines(root, id).filter((line) => Number(line.split('→')[0]) >= from);
/** その年に存在する地物。 */
const existingIdsAt = (root: DomainProject, year: number): readonly string[] =>
  existingSliceAt(root.histories, timeOf(year), calendar).features.map((f) => String(f.id)).sort();
const childIdsAt = (root: DomainProject, id: string, year: number): readonly string[] => {
  const feature = recordAt(root, id, year)?.feature;
  return feature?.kind === 'aggregate' ? feature.childIds.map(String).sort() : [];
};

// 国 A（直轄領 AD・州 AS）と国 B（直轄領 BD・州 BS）が東西に並ぶ。下の段は直轄領、上の段は州。右端に隣の国 N。
const ad = box('AD', 0);
const bd = box('BD', 10);
const as = under(box('AS', 0, 10, 10), 'A');
const bs = under(box('BS', 10, 10, 10), 'B');
const n = box('N', 20);
const base = [
  hist('A', [[0, country('A', ['AD', 'AS'])]]),
  hist('AS', [[0, as]]),
  hist('B', [[0, country('B', ['BD', 'BS'])]]),
  hist('BS', [[0, bs]]),
  hist('N', [[0, n]]),
];
const twoDirectDomains = (adExtra: Partial<LeafFeature> = {}, bdExtra: Partial<LeafFeature> = {}): DomainProject =>
  project([...base, hist('AD', [[0, direct(ad, 'A', adExtra)]]), hist('BD', [[0, direct(bd, 'B', bdExtra)]])]);

describe('直轄領を持つ国どうしの合体（結合）: 直轄領は 1 つにまとまる', () => {
  it('2 つの直轄領を合わせた形の、新しい番号の直轄領 1 つになる。州と隣は変わらない', () => {
    const root = twoDirectDomains();
    expect(problems(root)).toEqual([]);
    const done = commitMerge(root, 1000, ['A', 'B']);
    const next = done.state;
    expect(problems(next)).toEqual([]);
    for (const year of [1000, 5000]) expect(idsAt(next, year)).toHaveLength(1);
    const id = idsAt(next, 1000)[0]!;
    expect(outlines(next, id)).toEqual(['1000→∞ [0,0 0,10 10,10 20,10 20,0 10,0]']);
    expect(recordAt(next, id, 1000)?.feature.attributes.name).toBe('RES 直轄領');
    expect(childIdsAt(next, 'RES1', 1000)).toEqual(['AS', 'BS', id].sort());
    // 元の直轄領は合体した年で終わる。
    expect(outlines(next, 'AD')).toEqual(['0→1000 [0,0 0,10 10,10 10,0]']);
    expect(outlines(next, 'BD')).toEqual(['0→1000 [10,0 10,10 20,10 20,0]']);
    // 州と隣は、頂点の番号まで同じ。
    for (const other of ['AS', 'BS']) {
      expect((recordAt(next, other, 1000)?.feature as LeafFeature).shape).toEqual((recordAt(root, other, 1000)?.feature as LeafFeature).shape);
    }
    expect(next.histories.find((h) => h.featureId === fid('N'))).toBe(root.histories.find((h) => h.featureId === fid('N')));
    expect(unsharedPoints(next, 1000)).toEqual([]);
    // 元に戻す・やり直すは 1 手。保存して開き直しても同じ。
    const undone = done.command.undo(next).state;
    expect(undone).toEqual(root);
    expect(done.command.redo(undone).state).toEqual(next);
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(next))));
    if (parsed.outcome !== 'ok') throw new Error('読み込めない');
    expect(projectsEqual(manifestToProject(parsed.manifest), next)).toBe(true);
  });

  it('片方だけが直轄領を持つなら、その直轄領が番号も中身もそのまま結果地物の下へ移る', () => {
    const root = project([
      hist('A', [[0, country('A', ['AD', 'AS'])]]),
      hist('AD', [[0, direct(ad, 'A', { detailDocument: '王の土地' })]]),
      hist('AS', [[0, as]]),
      hist('B', [[0, country('B', ['BS'])]]),
      hist('BS', [[0, bs]]),
    ]);
    const next = merge(root, 1000, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    expect(idsAt(next, 1000)).toEqual(['AD']);
    expect((recordAt(next, 'AD', 1000)?.feature as LeafFeature).shape).toEqual((ad.feature as LeafFeature).shape);
    expect(recordAt(next, 'AD', 1000)?.feature.detailDocument).toBe('王の土地');
  });

  it('後の年に形が変わる・終わる: 変わる年にだけ歴史の錨ができる', () => {
    const wide = area('BD', [[['p10_0', 10, 0], ['q18_-5', 18, -5], ['p20_0', 20, 0], ['p20_10', 20, 10], ['p10_10', 10, 10]]]);
    const root = project([
      ...base.filter((h) => h.featureId !== fid('B') && h.featureId !== fid('BS')),
      hist('AD', [[0, direct(ad, 'A')], [1500, direct(ad, 'A')]]),
      hist('B', [[0, country('B', ['BD', 'BS'])], [2500, country('B', ['BD', 'BS'], 'B 改'), 3000]]),
      hist('BD', [[0, direct(bd, 'B')], [2000, direct(wide, 'B')], [2500, direct({ ...wide, feature: { ...wide.feature, attributes: withName(wide.feature.attributes, 'x') } }, 'B', { attributes: withName(wide.feature.attributes, 'B 改 直轄領') }), 3000]]),
      hist('BS', [[0, bs, 3000]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1000, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    expect(outlines(next, idsAt(next, 1000)[0]!)).toEqual([
      '1000→2000 [0,0 0,10 10,10 20,10 20,0 10,0]',
      '2000→3000 [0,0 0,10 10,10 20,10 20,0 18,-5 10,0]',
      '3000→∞ [0,0 0,10 10,10 10,0]',
    ]);
  });

  it('合体の後に戻る主体: 戻る年から、元の番号の直轄領が主体の下に戻り、結果地物の直轄領から外れる', () => {
    const root = project([
      hist('A', [[0, country('A', ['AD', 'AS']), 2000], [3000, country('A', ['AD', 'AS'])]]),
      hist('AD', [[0, direct(ad, 'A'), 2000], [3000, direct(ad, 'A')]]),
      hist('AS', [[0, as, 2000], [3000, as]]),
      ...base.slice(2),
      hist('BD', [[0, direct(bd, 'B')]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1000, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    const id = idsAt(next, 1000)[0]!;
    expect(outlines(next, id)).toEqual(['1000→2000 [0,0 0,10 10,10 20,10 20,0 10,0]', '2000→∞ [10,0 10,10 20,10 20,0]']);
    expect(idsAt(next, 3000)).toEqual([id]);
    expect(idsAt(next, 3000, 'A')).toEqual(['AD']);
    expect(later(next, 'AD', 1000)).toEqual(['3000→∞ [0,0 0,10 10,10 10,0]']);
  });

  it('合体した後に、より古い年の主体の直轄領の角を動かすと、結果地物の直轄領も同じ形になる', () => {
    const root = twoDirectDomains();
    const moved = move(merge(root, 1000, ['A', 'B']), 'AD', 500, [[[0, 0], [-4, -4]]]);
    const id = idsAt(moved, 1000)[0]!;
    expect(outlines(moved, id)).toEqual(['1000→∞ [-4,-4 0,10 10,10 20,10 20,0 10,0]']);
    // 先に動かしてから合体したのと同じ。
    const first = merge(move(root, 'AD', 500, [[[0, 0], [-4, -4]]]), 1000, ['A', 'B']);
    expect(outlines(first, idsAt(first, 1000)[0]!)).toEqual(outlines(moved, id));
  });

  it('一緒に合体する末端地物は、直轄領に入らず、結果地物の下位領域として続く（混在の合体）', () => {
    const next = merge(twoDirectDomains(), 1000, ['A', 'B', 'N']);
    expect(problems(next)).toEqual([]);
    expect(childIdsAt(next, 'RES1', 1000)).toEqual(['AS', 'BS', 'N', idsAt(next, 1000)[0]!].sort());
    expect(outlines(next, idsAt(next, 1000)[0]!)).toEqual(['1000→∞ [0,0 0,10 10,10 20,10 20,0 10,0]']);
  });
});

describe('結果地物の直轄領が引き継ぐ名前・色・作業メモ', () => {
  const RED: ColorInfo = { ...(ad.feature.color), fillColor: '#ff0000' };
  const mine = { ...namedByUser('王領'), detailDocument: '王の土地', color: RED, directDomainColorByUser: true } as const;
  const lookOf = (next: DomainProject, year = 1000): readonly unknown[] => {
    const f = directDomainsAt(next, year)[0]!;
    return [f.attributes.name, f.detailDocument, f.color.fillColor === '#ff0000', f.directDomainNamedByUser, f.directDomainColorByUser];
  };
  const inherit = (root: DomainProject, from: string): DomainProject => {
    const done = tryMerge(root, 1000, ['A', 'B'], 'RES', undefined, from);
    if (done.status !== PROCESS_STATUS.Committed) throw new Error('確定しなかった');
    return done.state;
  };

  it('プロパティの引き継ぎ元に選んだ主体の直轄領のものになる', () => {
    const root = twoDirectDomains({}, mine);
    expect(lookOf(inherit(root, 'B'))).toEqual(['王領', '王の土地', true, true, true]);
    expect(lookOf(inherit(root, 'A'))).toEqual(['A 直轄領', undefined, false, undefined, undefined]);
  });

  it('プロパティを新しく入力したなら、結合の主体の並びで最初の直轄領のものになる', () => {
    expect(lookOf(merge(twoDirectDomains(mine), 1000, ['A', 'B']))).toEqual(['王領', '王の土地', true, true, true]);
    expect(lookOf(merge(twoDirectDomains({}, mine), 1000, ['A', 'B']))).toEqual(['RES 直轄領', undefined, false, undefined, undefined]);
  });

  it('手本の直轄領が後の年に改名・作業メモを書き換える年も引き継ぐ', () => {
    const root = project([
      ...base,
      hist('AD', [[0, direct(ad, 'A')], [2000, direct(ad, 'A', mine)]]),
      hist('BD', [[0, direct(bd, 'B')]]),
    ]);
    const next = inherit(root, 'A');
    expect(lookOf(next, 1999)).toEqual(['A 直轄領', undefined, false, undefined, undefined]);
    expect(lookOf(next, 2000)).toEqual(['王領', '王の土地', true, true, true]);
    expect(outlines(next, idsAt(next, 1000)[0]!).map((l) => l.split(' ')[0])).toEqual(['1000→2000', '2000→∞']);
  });
});

describe('形', () => {
  it('日付変更線をまたぐ直轄領どうし', () => {
    const west = box('AD', 165);
    const east = area('BD', [[['p175_0', 175, 0], ['w', -175, 0], ['x', -175, 10], ['p175_10', 175, 10]]]);
    const root = project([
      hist('A', [[0, country('A', ['AD', 'AS'])]]),
      hist('AD', [[0, direct(west, 'A')]]),
      hist('AS', [[0, under(box('AS', 165, 10, 10), 'A')]]),
      hist('B', [[0, country('B', ['BD', 'BS'])]]),
      hist('BD', [[0, direct(east, 'B')]]),
      hist('BS', [[0, under(area('BS', [[['p175_10', 175, 10], ['x', -175, 10], ['y', -175, 20], ['p175_20', 175, 20]]]), 'B')]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1000, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    expect(unsharedPoints(next, 1000)).toEqual([]);
    expect(outlines(next, idsAt(next, 1000)[0]!)).toEqual(['1000→∞ [-175,0 -175,10 175,10 165,10 165,0 175,0]']);
  });

  it('州を囲む直轄領（穴）と、離れた直轄領（飛び地）', () => {
    const hole: Corner[] = [['h1', 3, 3], ['h2', 7, 3], ['h3', 7, 7], ['h4', 3, 7]];
    const ringed = area('AD', [[['p0_0', 0, 0], ['p10_0', 10, 0], ['p10_10', 10, 10], ['p0_10', 0, 10]]], [hole]);
    const root = project([
      hist('A', [[0, country('A', ['AD', 'AS'])]]),
      hist('AD', [[0, direct(ringed, 'A')]]),
      hist('AS', [[0, under(area('AS', [hole]), 'A')]]),
      hist('B', [[0, country('B', ['BD', 'BS'])]]),
      hist('BD', [[0, direct(box('BD', 40), 'B')]]),
      hist('BS', [[0, under(box('BS', 50), 'B')]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1000, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    expect(outlines(next, idsAt(next, 1000)[0]!)).toEqual([
      '1000→∞ [0,0 0,10 10,10 10,0][40,0 40,10 50,10 50,0]穴[3,3 3,7 7,7 7,3]',
    ]);
    expect(vertexAt(next, 'AS', 1000, 3, 3)).toBe('h1');
  });

  it('同じ点を別々の番号で引く角が 1 つにまとまるときは、州も隣も同じ番号に揃う', () => {
    // B の側は A と角を共有しない。まとめた角は、後の年に AD の歴史の錨が出てくるので作り直しになる。
    const bdOwn = box('BD', 10, 10, 0, 'b');
    const bsOwn = under(box('BS', 10, 10, 10, 'b'), 'B');
    const root = project([
      hist('A', [[0, country('A', ['AD', 'AS'])]]),
      hist('AD', [[0, direct(ad, 'A')], [2000, direct(ad, 'A', { detailDocument: 'x' })]]),
      hist('AS', [[0, as]]),
      hist('B', [[0, country('B', ['BD', 'BS'])]]),
      hist('BD', [[0, direct(bdOwn, 'B')]]),
      hist('BS', [[0, bsOwn]]),
    ]);
    const next = merge(root, 1000, ['A', 'B']);
    const id = idsAt(next, 1000)[0]!;
    for (const year of [1000, 2000, 4000]) {
      const shared = vertexAt(next, id, year, 10, 10);
      expect(shared).toBeDefined();
      expect([vertexAt(next, 'AS', year, 10, 10), vertexAt(next, 'BS', year, 10, 10)]).toEqual([shared, shared]);
    }
    // 州の形（座標）は変わらない。
    expect(outlines(next, 'AS').map((l) => l.slice(l.indexOf(' ')))).toEqual([' [0,10 0,20 10,20 10,10]', ' [0,10 0,20 10,20 10,10]']);
  });

  it('後の年に合わせた形を作れないなら断る。ダイアログも確定の前に同じ文を言う', () => {
    // A の直轄領は、州を除く北緯 20 度から北の全部。2000 年に B の直轄領が、州を除くその南の全部へ広がり、合わせると
    // 外周の無い形になる。
    const at = (lon: number, lat: number): Corner => [`p${String(lon)}_${String(lat)}`, lon, lat];
    const rect = (x: number, y: number): readonly Corner[] => [at(x, y), at(x + 10, y), at(x + 10, y + 10), at(x, y + 10)];
    const around = (id: string, side: 'north' | 'south', state: readonly Corner[]): Drawn =>
      circling(area(id, [[at(0, 20), at(120, 20), at(-120, 20)]], [state]), side);
    const root = project([
      hist('A', [[0, country('A', ['AD', 'AS'])]]),
      hist('AD', [[0, direct(around('AD', 'north', rect(0, 30)), 'A')]]),
      hist('AS', [[0, under(box('AS', 0, 10, 30), 'A')]]),
      hist('B', [[0, country('B', ['BD', 'BS'])]]),
      hist('BD', [[0, direct(box('BD', 60), 'B')], [2000, direct(around('BD', 'south', rect(20, -30)), 'B')]]),
      hist('BS', [[0, under(box('BS', 20, 10, -30), 'B')]]),
    ]);
    expect(problems(root)).toEqual([]);
    const refusal = '2000年の「A」と「B」を合わせた形を作成できないため、結合できません。';
    const result = tryMerge(root, 1000, ['A', 'B']);
    expect(result.status === PROCESS_STATUS.Rejected && result.message).toBe(refusal);
    const { features } = effectiveStateAt(root, timeOf(1000), calendar);
    expect(mergeLaterNotice(root.histories, features, [fid('A'), fid('B')], timeOf(1000), calendar)).toEqual({
      refusal,
      inheritedLines: [],
      laterAnchorLines: [],
    });
  });
});

describe('結合のダイアログの予告（確定と同じ計画から言う。B559）', () => {
  const linesOf = (root: DomainProject, targets: readonly string[] = ['A', 'B'], when: When = 100) => {
    const at = timeOf(when);
    return mergeLaterNotice(root.histories, effectiveStateAt(root, at, calendar).features, targets.map(fid), at, calendar);
  };
  const wideAd = area('AD', [[['p0_0', 0, 0], ['p10_0', 10, 0], ['p10_10', 10, 10], ['p0_10', 0, 10], ['u', -4, 5]]]);
  const partOf = (name: string): string => `「${name}」が終了し、結合後の地物から「${name}」の部分が外れます。`;
  const back = (name: string, time: string): string => `「${name}」は${time}の記録から再び存在します（結合後の地物には含まれません）。`;
  /** 国 A（直轄領の形が 300 年に変わる）と国 B（400 年に終わり、600 年に再び現れる）。 */
  const example = (withDirectDomain: boolean, times: readonly [When, When, When] = [300, 400, 600]): DomainProject => {
    const b = country('B', withDirectDomain ? ['BD', 'BS'] : ['BS']);
    const twice = (id: string, drawn: Drawn) => hist(id, [[-1000, drawn, times[1]], [times[2], drawn]]);
    return project([
      hist('A', [[-1000, country('A', ['AD', 'AS'])]]),
      hist('AD', [[-1000, direct(ad, 'A')], [times[0], direct(wideAd, 'A')]]),
      hist('AS', [[-1000, as]]),
      twice('B', b),
      ...(withDirectDomain ? [twice('BD', direct(bd, 'B'))] : []),
      twice('BS', bs),
    ]);
  };

  it.each([
    ['国 B が直轄領を持つ（直轄領を作り直す）', true],
    ['国 B が直轄領を持たない（直轄領がそのまま移る）', false],
  ])('直轄領の形が変わる年・主体が終わる年・再び現れる年: %s', (_, withDirectDomain) => {
    const root = example(withDirectDomain);
    expect(problems(root)).toEqual([]);
    expect(linesOf(root)).toEqual({
      inheritedLines: ['300年: 「A」の直轄領の形の変化を引き継ぎます。', `400年: ${partOf('B')}`, back('B', '600年')],
      laterAnchorLines: [],
    });
    const next = merge(root, 100, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    expect(later(next, idsAt(next, 100)[0]!, 101).map((l) => l.split('→')[0])).toEqual(withDirectDomain ? ['300', '400'] : ['300']);
    expect(childIdsAt(next, 'B', 600)).toEqual(withDirectDomain ? ['BD', 'BS'] : ['BS']);
  });

  it('月日・紀元前の時点も、記録のとおりに言う', () => {
    const times = [timePointYearMonthDay(-50, 3, 1), timePointYearMonthDay(-20, 11, 9), timePointYearMonthDay(5, 2, 28)] as const;
    expect(linesOf(example(true, times), ['A', 'B'], -500).inheritedLines).toEqual([
      `${formatTimePoint(times[0])}: 「A」の直轄領の形の変化を引き継ぎます。`,
      `${formatTimePoint(times[1])}: ${partOf('B')}`,
      back('B', formatTimePoint(times[2])),
    ]);
    expect(formatTimePoint(times[0])).toBe('紀元前50年3月1日');
  });

  it('同じ年の変化は 1 行にまとめ、主体が全部終わる年は、結果地物が終わると言う', () => {
    const until = (id: string, drawn: Drawn, end: number) => hist(id, [[0, drawn, end]]);
    const root = project([
      until('A', country('A', ['AD', 'AS']), 700),
      hist('AD', [[0, direct(ad, 'A')], [400, direct(wideAd, 'A'), 700]]),
      until('AS', as, 700),
      until('B', country('B', ['BS']), 400),
      until('BS', bs, 400),
    ]);
    expect(linesOf(root).inheritedLines).toEqual([
      `400年: 「A」の直轄領の形の変化を引き継ぎます。${partOf('B')}`,
      '700年: 結合後の地物が終了します。',
    ]);
    expect(existingIdsAt(merge(root, 100, ['A', 'B']), 699)).toContain('RES1');
    expect(existingIdsAt(merge(root, 100, ['A', 'B']), 700)).toEqual([]);
  });

  it('主体が終わる年に、その州がほかの主体の下へ移るなら、外れるとは言わない', () => {
    const root = project([
      hist('A', [[0, country('A', ['AS'])], [400, country('A', ['AS', 'BS'])]]),
      hist('AS', [[0, as]]),
      hist('B', [[0, country('B', ['BS']), 400]]),
      hist('BS', [[0, bs], [400, under(bs, 'A')]]),
    ]);
    expect(problems(root)).toEqual([]);
    expect(linesOf(root).inheritedLines).toEqual([]);
    expect(childIdsAt(merge(root, 100, ['A', 'B']), 'RES1', 400)).toEqual(['AS', 'BS']);
  });

  it('州が全部終わって主体が存在しなくなる年も、主体の終わりとして言う（主体の記録は続いている）', () => {
    const root = project([
      ...base.filter((h) => h.featureId !== fid('BS') && h.featureId !== fid('B')),
      hist('AD', [[0, direct(ad, 'A')]]),
      hist('B', [[0, country('B', ['BS'])]]),
      hist('BS', [[0, bs, 400]]),
    ]);
    expect(linesOf(root).inheritedLines).toEqual([`400年: ${partOf('B')}`]);
  });

  it('主体が 1 枚の面（末端地物）に戻る年は、その形を直轄領が引き継ぐと言う', () => {
    const free = box('AS', 0, 10, 30);
    const root = project([
      hist('A', [[0, country('A', ['AD', 'AS'])], [300, { ...wideAd, feature: { ...wideAd.feature, id: fid('A') } }]]),
      hist('AD', [[0, direct(ad, 'A'), 300]]),
      hist('AS', [[0, under(free, 'A')], [300, free]]),
      ...base.slice(2),
      hist('BD', [[0, direct(bd, 'B')]]),
    ]);
    expect(problems(root)).toEqual([]);
    expect(linesOf(root).inheritedLines).toEqual(['300年: 「A」の形を、結合後の地物の直轄領が引き継ぎます。']);
  });

  it('直轄領の形と同じ年に、主体の名前も変わるなら、形の変化のほかは引き継がないと言う', () => {
    const root = project([
      ...base.filter((h) => h.featureId !== fid('A')),
      hist('A', [[0, country('A', ['AD', 'AS'])], [200, country('A', ['AD', 'AS'], 'A 改')], [300, country('A', ['AD', 'AS'], 'A 新')]]),
      hist('AD', [[0, direct(ad, 'A')], [300, direct(wideAd, 'A')]]),
    ]);
    expect(linesOf(root)).toEqual({
      inheritedLines: ['300年: 「A」の直轄領の形の変化を引き継ぎます。'],
      laterAnchorLines: ['「A」には、200年からの歴史の錨があります。', '「A」の300年からの歴史の錨のうち、引き継がれるのは形の変化だけです。'],
    });
  });

  it('混在の合体（結合）で下位領域として続く末端地物も、終わる年と再び現れる年を言う', () => {
    const root = (ending: readonly Record1[]): DomainProject =>
      project([...base.slice(0, 4), hist('AD', [[0, direct(ad, 'A')]]), hist('BD', [[0, direct(bd, 'B')]]), hist('N', ending)]);
    expect(linesOf(root([[0, n, 300], [500, n]]), ['A', 'N']).inheritedLines).toEqual([`300年: ${partOf('N')}`, back('N', '500年')]);
    // 形を無くした年をはさむと、確定した記録では結果地物の下に戻る（B558）ので、再び現れる行は言わない。
    const emptied = root([[0, n], [300, null], [500, n]]);
    expect(linesOf(emptied, ['A', 'N']).inheritedLines).toEqual([`300年: ${partOf('N')}`]);
    expect(recordAt(merge(emptied, 100, ['A', 'N']), 'N', 500)?.feature.parentId).toBe(fid('RES1'));
  });

  it('戻る年の下位領域を下までたどると一緒に合体した地物しか無い主体は、再び現れるとは言わない', () => {
    // A は 600 年に戻るが、下位領域は連合 C だけで、C の下位領域は一緒に合体した B だけ。
    const root = project([
      hist('A', [[0, country('A', ['AS']), 400], [600, country('A', ['C'])]]),
      hist('AS', [[0, as, 400]]),
      hist('C', [[600, under(country('C', ['B']), 'A')]]),
      hist('B', [[0, country('B', ['BS'])], [600, under(country('B', ['BS']), 'C')]]),
      hist('BS', [[0, bs]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 100, ['A', 'B']);
    expect(existingIdsAt(next, 600)).toEqual(['BS', 'RES1']);
    expect(linesOf(root).inheritedLines).toEqual([`400年: ${partOf('A')}`]);
  });

  it('下位領域として続く末端地物が、外で現れた後に結果地物の下へ入ってまた終わっても、最初に外で現れる年を言う', () => {
    const inA = under(n, 'A');
    const root = project([
      hist('A', [[0, country('A', ['AS'])], [900, country('A', ['AS', 'N'])], [1100, country('A', ['AS'])]]),
      hist('AS', [[0, as]]),
      hist('N', [[0, n, 300], [500, n, 700], [900, inA, 1100], [1300, n]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 100, ['A', 'N']);
    expect(recordAt(next, 'N', 500)?.feature.parentId).toBeUndefined();
    expect(recordAt(next, 'N', 1000)?.feature.parentId).toBe(fid('RES1'));
    expect(linesOf(root, ['A', 'N']).inheritedLines).toEqual([
      `300年: ${partOf('N')}`,
      `1100年: ${partOf('N')}`,
      back('N', '500年'),
    ]);
  });
});

describe('主体が後の年に 1 枚の面へ戻る（B358）', () => {
  // 国 A は 2000 年に州 AS を手放して 1 枚の面 AW に戻り、3000 年にまた州 AS と直轄領 AD を持つ。
  const whole = box('A', 0);
  const wide = area('A', [[['p0_0', 0, 0], ['p10_0', 10, 0], ['p10_10', 10, 10], ['u', 5, 14], ['p0_10', 0, 10]]]);
  const free = box('AS', 0, 10, 30);
  const freeUnderA = under(free, 'A');
  const aParts = [
    hist('A', [[0, country('A', ['AD', 'AS'])], [2000, whole], [2500, wide], [3000, country('A', ['AD', 'AS'])]]),
    hist('AS', [[0, freeUnderA], [2000, free], [3000, freeUnderA]]),
  ];

  it('相手が直轄領を持たないなら、主体の直轄領が番号・名前・作業メモを保って、その年の面の形で続く', () => {
    const extra = { ...namedByUser('王領'), detailDocument: '王の土地' };
    const root = project([
      ...aParts,
      hist('AD', [[0, direct(ad, 'A', extra), 2000], [3000, direct(ad, 'A', extra)]]),
      hist('B', [[0, country('B', ['BS'])]]),
      hist('BS', [[0, bs]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1000, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    expect(outlines(next, 'AD')).toEqual([
      '0→1000 [0,0 0,10 10,10 10,0]',
      '1000→2500 [0,0 0,10 10,10 10,0]',
      '2500→3000 [0,0 0,10 5,14 10,10 10,0]',
      '3000→∞ [0,0 0,10 10,10 10,0]',
    ]);
    for (const year of [1000, 2000, 2500, 3000]) {
      expect(directDomainsAt(next, year).map((f) => [String(f.id), f.attributes.name, f.detailDocument])).toEqual([['AD', '王領', '王の土地']]);
    }
    expect(childIdsAt(next, 'RES1', 2000)).toEqual(['AD', 'BS']);
  });

  it('相手が直轄領を持つなら、面の土地も合わせた 1 つになる', () => {
    const root = project([
      ...aParts,
      hist('AD', [[0, direct(ad, 'A'), 2000], [3000, direct(ad, 'A')]]),
      ...base.slice(2),
      hist('BD', [[0, direct(bd, 'B')]]),
    ]);
    const next = merge(root, 1000, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    const both = '[0,0 0,10 10,10 20,10 20,0 10,0]';
    expect(outlines(next, idsAt(next, 1000)[0]!)).toEqual([`1000→2500 ${both}`, '2500→3000 [0,0 0,10 5,14 10,10 20,10 20,0 10,0]', `3000→∞ ${both}`]);
  });

  it('どちらも直轄領を持ったことが無く、同じ年に 1 枚の面へ戻る: 結果地物の名前と色の直轄領ができる', () => {
    const root = project([
      hist('A', [[0, country('A', ['AS'])], [2000, whole]]),
      hist('AS', [[0, freeUnderA], [2000, free]]),
      hist('B', [[0, country('B', ['BS'])], [2000, box('B', 10)]]),
      hist('BS', [[0, under(box('BS', 10, 10, 30), 'B')], [2000, box('BS', 10, 10, 30)]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1000, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    expect(idsAt(next, 1000)).toEqual([]);
    expect(directDomainsAt(next, 2000).map((f) => f.attributes.name)).toEqual(['RES 直轄領']);
    expect(outlines(next, idsAt(next, 2000)[0]!)).toEqual(['2000→∞ [0,0 0,10 10,10 20,10 20,0 10,0]']);
  });

  it('合体した年に直轄領の無かった主体が、後の年に得る直轄領も結果地物の下に入る', () => {
    const root = project([
      hist('A', [[0, country('A', ['AS'])], [2000, country('A', ['AD', 'AS'])]]),
      hist('AD', [[2000, direct(ad, 'A')]]),
      hist('AS', [[0, as]]),
      hist('B', [[0, country('B', ['BS'])]]),
      hist('BS', [[0, bs]]),
    ]);
    expect(problems(root)).toEqual([]);
    const next = merge(root, 1000, ['A', 'B']);
    expect(problems(next)).toEqual([]);
    expect(idsAt(next, 1999)).toEqual([]);
    expect(idsAt(next, 2000)).toEqual(['AD']);
  });
});

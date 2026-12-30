// B729: 国に下位領域を追加して直轄領を作るとき、直轄領と下位領域の境の頂点を、両方の面が引く（要件定義書の原則 9）。
//
// 片方だけが引く頂点が残ると、後でその頂点を動かしたとき、境に隙間か重なりができる。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { parentExisting } from '../affiliation/decision';
import { buildAffiliationProposal } from '../affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { applyAffiliationProposal, toAffiliationEditProposal } from '../editing/apply-affiliation-proposal';
import { settleParentAfterAdd } from '../editing/settle-after-add';
import { createAggregateFeature, createLeafFeature, FEATURE_KIND, isDirectDomainLeaf } from '../feature';
import { createIdGeneratorState } from '../id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, idToString, type FeatureId } from '../ids';
import { checkConsistency, detectUnsharedSeamInconsistencies } from '../persistence/consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { collectRawIds, effectiveStateAt, materializeDirectDomainOverTime } from './materialize-over-time';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const P = asFeatureId('P');
const A = asFeatureId('A');
const B = asFeatureId('B');

/** 点の並び。`shared` は、ほかの面に吸着した点の、吸着先の頂点の番号。 */
type Points = readonly (readonly [lon: number, lat: number, shared?: string])[];
interface Form {
  readonly outer: Points;
  readonly hole?: Points;
}
const box = (w: number, s: number, e: number, n: number): Points => [[w, s], [e, s], [e, n], [w, n]];

/** `forms` の年ごとの形を持つ面の歴史。頂点の番号は並びで決まる（後の年に動いた角も同じ頂点）。 */
function area(id: FeatureId, forms: readonly (readonly [year: number, form: Form])[], parentId?: FeatureId): FeatureHistory {
  const name = idToString(id);
  const entries = forms.map(([year, { outer, hole = [] }], i) => {
    const vertices = [...outer, ...hole].map(([lon, lat, shared], k) => createVertex(asVertexId(shared ?? `${name}${String(k)}`), { lon, lat }));
    const ids = vertices.map((v) => v.id);
    const outline = createTerritoryRing(asRingId(`${name}-r`), ids.slice(0, outer.length));
    const holes = hole.length === 0 ? [] : [createHoleRing(asRingId(`${name}-h`), ids.slice(outer.length), outline.id)];
    const feature = createLeafFeature(id, createBasicAttributes(name, 0, 9999), COLOR, createShape([outline, ...holes]), {
      ...(parentId === undefined ? {} : { parentId }),
    });
    const anchor = createAnchor(asAnchorId(`${name}-${String(year)}`), { features: [feature], vertices: createVertexStore(vertices) });
    const next = forms[i + 1];
    return createAnchorEntry(anchor, Y(year), next === undefined ? null : Y(next[0]));
  });
  return { featureId: id, series: { entries } };
}
const project = (...histories: readonly FeatureHistory[]): DomainProject => ({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS });

/** 国 P を置き、`children` を順に P の下位領域として追加する。 */
function addInto(parent: FeatureHistory, ...children: readonly FeatureHistory[]): DomainProject {
  return children.reduce(
    (root, child) => settleParentAfterAdd({ ...root, histories: [...root.histories, child] }, child.featureId, child.series.entries[0]!.start, CAL),
    project(parent),
  );
}

/** `year` 年の直轄領か下位領域が引く頂点の番号。 */
function cited(root: DomainProject, year: number, id: FeatureId | 'domain'): readonly string[] {
  const found = effectiveStateAt(root, Y(year), CAL).features.find((f) => (id === 'domain' ? isDirectDomainLeaf(f) : f.id === id));
  if (found?.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(id)} が面として居ない`);
  return found.shape.rings.flatMap((ring) => ring.vertexIds.map(idToString));
}

function expectShared(root: DomainProject): void {
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  expect(detectUnsharedSeamInconsistencies(root.histories, CAL)).toEqual([]);
}

describe('2 人目の下位領域を追加した年と、国の境が動いた後の年とで、境の交点が違う', () => {
  // 国の東の境は 1700 年に経度 10、1800 年に経度 12。B の南北の辺との交点は年ごとに違い、B は両方の年の交点を引く。
  const parent = area(P, [[1600, { outer: box(0, 0, 10, 10) }], [1800, { outer: box(0, 0, 12, 10) }]]);
  const inner = area(A, [[1700, { outer: box(2, 2, 3, 3) }]], P);
  const crossing = area(B, [[1700, { outer: box(8, 4, 14, 6) }]], P);

  it('1700 年の交点を、1800 年の直轄領も引く', () => {
    const root = addInto(parent, inner, crossing);
    expectShared(root);
    expect(root.histories.find((h) => h.featureId === B)?.series.entries).toHaveLength(1);
  });

  it('1 人目として追加しても同じ', () => {
    expectShared(addInto(parent, crossing));
  });
});

describe('国の角が、下位領域の辺の途中に乗る', () => {
  // 国の南の境は (6,0) で折れ、下位領域の西の辺（経度 6）がその角を通って国の中へ入る。
  const parent = area(P, [[1600, { outer: [[0, 0], [6, 0], [10, 4], [10, 10], [0, 10]] }]]);
  const child: Form = { outer: [[6, -3], [12, -3], [12, 5], [6, 5]] };

  it('1 人目の追加: 下位領域も国の角を引く', () => {
    const root = addInto(parent, area(A, [[1700, child]], P));
    expectShared(root);
    expect(cited(root, 1700, A)).toContain('P1');
    expect(cited(root, 1700, 'domain')).toContain('P1');
  });

  it('2 人目の追加: 下位領域も国の角を引く', () => {
    const root = addInto(parent, area(A, [[1700, { outer: box(1, 7, 2, 8) }]], P), area(B, [[1700, child]], P));
    expectShared(root);
    expect(cited(root, 1700, B)).toContain('P1');
  });

  it('読み込みの修復: 下位領域も国の角を引く', () => {
    const root = materializeDirectDomainOverTime(project(parent, area(A, [[1700, child]], P)), P, CAL);
    expectShared(root);
    expect(cited(root, 1700, A)).toContain('P1');
  });

  it('所属変更: 下位領域も国の角を引く', () => {
    const root = project(parent, area(A, [[1700, child]]));
    const { features, store } = effectiveStateAt(root, Y(1700), CAL);
    const built = buildAffiliationProposal(features, A, parentExisting(P), {
      idState: createIdGeneratorState(),
      now: () => 0,
      vertexStore: store,
      reservedIds: collectRawIds(root),
    });
    if (built.status !== 'proposal') throw new Error(JSON.stringify(built));
    const moved = applyAffiliationProposal(root, toAffiliationEditProposal(built.proposal, Y(1700)), CAL);
    expectShared(moved);
    expect(cited(moved, 1700, A)).toContain('P1');
  });

  it('国の穴の角でも、下位領域が引く', () => {
    const holed = area(P, [[1600, { outer: box(0, 0, 20, 20), hole: [[8, 8], [8, 12], [12, 12], [12, 8]] }]]);
    // A の西の辺（経度 12）が、穴の南東の角 (12,8) を通る。
    const root = addInto(holed, area(A, [[1700, { outer: box(12, 5, 16, 10) }]], P));
    expectShared(root);
    expect(cited(root, 1700, A)).toContain('P7');
  });

  it('終わった下位領域の角が直轄領に残る所へ描いた下位領域も、その角を引く', () => {
    // A は 1700〜1750 年。1800 年に、A の跡にかかる B を描く。A の角 (15,5)・(15,15) は直轄領に残り、B の辺の途中に乗る。
    const ended = area(A, [[1700, { outer: box(5, 5, 15, 15) }]], P);
    const entry = ended.series.entries[0]!;
    const until1750: FeatureHistory = { ...ended, series: { entries: [createAnchorEntry(entry.anchor, entry.start, Y(1750))] } };
    const land = area(P, [[1600, { outer: box(0, 0, 40, 40) }]]);
    const first = addInto(land, ended);
    const root = { ...first, histories: first.histories.map((h) => (h.featureId === A ? until1750 : h)) };
    const second = area(B, [[1800, { outer: box(10, 5, 20, 15) }]], P);
    const settled = settleParentAfterAdd({ ...root, histories: [...root.histories, second] }, B, Y(1800), CAL);
    expect(detectUnsharedSeamInconsistencies(settled.histories, CAL)).toEqual([]);
    expect(cited(settled, 1800, B)).toEqual(expect.arrayContaining(['A1', 'A2']));
  });

  it.each([
    ['国の角の所で重なる', [[6, 0, 'P1'], [9, 0], [9, 3], [6, 3]] as Points],
    ['国の角から離れた所で重なる', [[6, 0, 'P1'], [5, 2], [7, 4.5], [7, 5], [4, 5], [4, 2]] as Points],
  ])('重なる兄弟も国の角を引くとき、下位領域も引く: %s', (_, sibling) => {
    const root = materializeDirectDomainOverTime(project(parent, area(B, [[1700, child]], P), area(A, [[1700, { outer: sibling }]], P)), P, CAL);
    expect(cited(root, 1700, 'domain')).toContain('P1');
    expect(cited(root, 1700, B)).toContain('P1');
  });

  it('1 点で触れる国の角も、下位領域の辺を曲げずに共有する', () => {
    // A は国の外にあり、北西の辺が国の角 (10,0) を 1 点だけ通る。
    const root = addInto(area(P, [[1600, { outer: box(0, 0, 10, 10) }]]), area(A, [[1700, { outer: [[8, -2], [14, -4], [12, 2]] }]], P));
    expect(cited(root, 1700, A)).toEqual(['A0', 'A1', 'A2', 'P1']);
    expectShared(root);
    expect(root.histories.find((h) => h.featureId === A)?.series.entries).toHaveLength(1);
  });

  it('角と辺が 1 目盛り離れているときは辺を曲げない', () => {
    const root = addInto(area(P, [[1600, { outer: box(0, 0, 10, 10) }]]),
      area(A, [[1700, { outer: [[8, -2.0000001], [14, -4], [12, 1.9999999]] }]], P));
    expect(cited(root, 1700, A)).toEqual(['A0', 'A1', 'A2']);
  });

  it('接点が 1 目盛り離れる年の錨はそのままにし、正確に接する年だけ共有する', () => {
    const root = addInto(area(P, [[1600, { outer: box(0, 0, 10, 10) }]]), area(A, [
      [1700, { outer: [[8, -2], [14, -4], [12, 2]] }],
      [1800, { outer: [[8, -2.0000001], [14, -4], [12, 1.9999999]] }],
    ], P));
    expect(cited(root, 1700, A)).toEqual(['A0', 'A1', 'A2', 'P1']);
    expect(cited(root, 1800, A)).toEqual(['A0', 'A1', 'A2']);
    expect(root.histories.find((h) => h.featureId === A)?.series.entries).toHaveLength(2);
  });

  it('別の年に辺が途中で折れて接点から外れても、正確に接する年の共有を保つ', () => {
    const root = addInto(area(P, [[1600, { outer: box(0, 0, 10, 10) }]]), area(A, [
      [1700, { outer: [[8, -2], [14, -4], [12, 2]] }],
      [1800, { outer: [[8, -2], [14, -4], [12, 2], [11, 0.9999999]] }],
    ], P));
    expect(cited(root, 1700, A)).toEqual(['A0', 'A1', 'A2', 'P1']);
    expect(cited(root, 1800, A)).toEqual(['A0', 'A1', 'A2', 'A3']);
    expect(root.histories.find((h) => h.featureId === A)?.series.entries).toHaveLength(2);
  });

  it.each([12, 8.0000001, 8.0000003])('国が広がる年に兄弟の境の分け方が変わっても、どちらの年の交点も共有する（東端 %s）', (east) => {
    const first = area(A, [
      [1600, { outer: [[2, 2], [14, 2], [14, 5], [8, 5, 'west'], [2, 5]] }],
      [1800, { outer: [[2, 2], [14, 2], [14, 5], [east, 5, 'east'], [2, 5]] }],
    ], P);
    const root = addInto(
      area(P, [[1600, { outer: box(0, 0, 8, 10) }], [1800, { outer: box(0, 0, east, 10) }]]),
      first, area(B, [[1700, { outer: [[2, 5, 'A4'], [14, 5, 'A2'], [14, 9], [2, 9]] }]], P),
    );
    for (const year of [1700, 1800]) {
      for (const id of [A, B]) expect(cited(root, year, id)).toEqual(expect.arrayContaining(['west', 'east']));
    }
    expectShared(root);
  });
});

describe('下位領域の角が、直轄領の辺の途中に乗る', () => {
  const parent = area(P, [[1600, { outer: box(0, 0, 10, 10) }]]);
  const inner = area(A, [[1700, { outer: box(2, 2, 3, 3) }]], P);
  // 国の外から、北の境に辺で接する。
  const outside: Form = { outer: [[3, 10], [7, 10], [5, 14]] };

  it('国の外から境に接する 2 人目の角を、直轄領も引く（1 人目と同じ）', () => {
    const first = addInto(parent, area(B, [[1700, outside]], P));
    const second = addInto(parent, inner, area(B, [[1700, outside]], P));
    for (const root of [first, second]) {
      expectShared(root);
      expect(cited(root, 1700, 'domain')).toEqual(expect.arrayContaining(['B0', 'B1']));
    }
    // 直轄領の形は変わらないので、歴史の錨を増やさない。
    const domain = second.histories.find((h) => h.series.entries.some((e) => e.anchor.snapshot.features.some(isDirectDomainLeaf)));
    expect(domain?.series.entries).toHaveLength(1);
  });

  it('2 人目を引いた直轄領も、辺の途中にある 1 人目の角を引き続ける', () => {
    const slanted = area(P, [[1600, { outer: [[8, 0], [8, 1], [-4, 4], [9, -1]] }]]);
    const root = addInto(
      slanted,
      area(A, [[1700, { outer: [[0, 5], [-3, 4], [0, 3]] }]], P),
      area(B, [[1700, { outer: [[11, 3], [3, 3], [8, 0, 'P0']] }]], P),
    );
    expectShared(root);
    expect(cited(root, 1700, 'domain')).toContain('A2');
  });
});

describe('所属は年ごとに見る', () => {
  const C = asFeatureId('C');
  const parent = area(P, [[1600, { outer: box(0, 0, 10, 10) }]]);
  const inner = area(A, [[1600, { outer: box(2, 2, 3, 3) }]], P);
  // 国の外から、北の境に辺で接する。
  const outside: Form = { outer: [[3, 10], [7, 10], [5, 14]] };
  /** `years` の年から、書いた上位領域を持つ集約地物 C の歴史。 */
  const group = (...years: readonly (readonly [year: number, parentId?: FeatureId])[]): FeatureHistory => ({
    featureId: C,
    series: {
      entries: years.map(([year, parentId], i) => createAnchorEntry(
        createAnchor(asAnchorId(`C-${String(year)}`), {
          features: [createAggregateFeature(C, createBasicAttributes('C', 0, 9999), COLOR, parentId === undefined ? {} : { parentId })],
          vertices: createVertexStore([]),
        }),
        Y(year),
        years[i + 1] === undefined ? null : Y(years[i + 1]![0]),
      )),
    },
  });

  it('国の下位領域でない年の面の角は、直轄領に入れない', () => {
    // B は 1800 年から国の下位領域になり、国の中へ移る。
    const free = area(B, [[1600, outside]]).series.entries[0]!;
    const joined = area(B, [[1800, { outer: box(5, 5, 6, 6) }]], P).series.entries[0]!;
    const history: FeatureHistory = { featureId: B, series: { entries: [createAnchorEntry(free.anchor, Y(1600), Y(1800)), joined] } };
    const root = materializeDirectDomainOverTime(project(parent, inner, history), P, CAL);
    expect(cited(root, 1650, 'domain')).not.toContain('B0');
    expect(cited(root, 1650, 'domain')).not.toContain('B1');
  });

  it('途中の集約地物が後の年に国へ入ると、その年の直轄領にだけ入れる', () => {
    const root = materializeDirectDomainOverTime(project(parent, inner, group([1600], [1800, P]), area(B, [[1600, outside]], C)), P, CAL);
    expect(cited(root, 1650, 'domain')).not.toContain('B0');
    expect(cited(root, 1850, 'domain')).toEqual(expect.arrayContaining(['B0', 'B1']));
  });

  it('追加した地物が後の年に集約地物になっていれば、その下位領域の角を直轄領も引く', () => {
    const first = materializeDirectDomainOverTime(project(parent, inner), P, CAL);
    const drawn = area(C, [[1700, { outer: box(5, 5, 6, 6) }]], P).series.entries[0]!;
    const added: FeatureHistory = { featureId: C, series: { entries: [createAnchorEntry(drawn.anchor, Y(1700), Y(1800)), ...group([1800, P]).series.entries] } };
    const root = settleParentAfterAdd(
      { ...first, histories: [...first.histories, added, area(B, [[1800, outside]], C)] }, C, Y(1700), CAL,
    );
    expectShared(root);
    expect(cited(root, 1850, 'domain')).toEqual(expect.arrayContaining(['B0', 'B1']));
  });

  it('同じ形で続く前の歴史の錨にも国の角を入れ、歴史の錨は増やさない', () => {
    // 境へ入れる頂点は、同じ辺を持つより古い年の歴史の錨にも入れる（所有者の答え 2026-12-11。技術方針 §6.24）。形は
    // 変わらない。
    const bent = area(P, [[1600, { outer: [[0, 0], [6, 0], [10, 4], [10, 10], [0, 10]] }]]);
    const same: Form = { outer: [[6, -3], [12, -3], [12, 5], [6, 5]] };
    const free = area(B, [[1600, same]]).series.entries[0]!;
    const joined = area(B, [[1800, same]], P).series.entries[0]!;
    const history: FeatureHistory = { featureId: B, series: { entries: [createAnchorEntry(free.anchor, Y(1600), Y(1800)), joined] } };
    const root = materializeDirectDomainOverTime(project(bent, history), P, CAL);
    expect(cited(root, 1850, B)).toContain('P1');
    expect(cited(root, 1650, B)).toEqual(['B0', 'B1', 'B2', 'B3', 'P1']);
    expect(root.histories.find((h) => h.featureId === B)?.series.entries.map((e) => e.start.year)).toEqual([1600, 1800]);
  });
});

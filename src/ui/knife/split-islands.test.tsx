// 飛び地のある国を線で分け、画面と同じ束ねで確定する（B69）。線が通らない島も、行き先を変えた島も、隣と頂点を共有したまま、
// 隣のより新しい年の歴史の錨と上位領域が正しく続くことを見る。
import { describe, expect, it } from 'vitest';

import { type LeafFeature, referencedVertexIds } from '../../domain/feature';
import { asRingId, asVertexId } from '../../domain/ids';
import { checkSplittable, createOpenKnifeLine, type IslandPlace, ISLAND_PLACE, SPLIT_REJECT } from '../../domain/knife/index';
import { detectUnsharedSeamInconsistencies } from '../../domain/persistence/consistency';
import { createShape, createTerritoryRing } from '../../domain/ring';
import type { DomainRoot } from '../consistency-context';
import { aggOf, calendar, existsIn, F, hist, issues, leafOf, preSave, project, reopen, standingChildIdsAt, verts, Y } from '../fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { split } from './fixtures-split';

const RINGS = { 本土: ['m0', 'm1', 'm2', 'm3'], 切る島: ['c0', 'c1', 'c2', 'c3'], 残る島: ['k0', 'k1', 'k2', 'k3'] };
const MAIN = verts([['m0', 0, 0], ['m1', 10, 0], ['m2', 10, 10], ['m3', 0, 10]]);
const CUT = verts([['c0', 14, 3], ['c1', 18, 3], ['c2', 18, 9], ['c3', 14, 9]]);
const KEPT = verts([['k0', 30, 2], ['k1', 33, 2], ['k2', 33, 9], ['k3', 30, 9]]);

const CHILD = verts([['s0', -20, 0], ['s1', -15, 0], ['s2', -15, 10], ['s3', -20, 10]]);

/** 本土と 2 つの島を持つ国（上位領域 P の下。`directDomain` なら、子を持つ P の直轄領。`renamed` なら 1400 年に名前だけ変える）と、それぞれの島の東の辺を共有する隣。隣は 1400 年に東の辺を動かす。 */
function world({ directDomain = false, renamed = false } = {}): DomainRoot {
  const country: LeafFeature = {
    ...leafOf('国', RINGS.本土, { parent: 'P', directDomain }),
    shape: createShape(Object.entries(RINGS).map(([id, ids]) => createTerritoryRing(asRingId(id), ids.map(asVertexId)))),
  };
  const later: LeafFeature = { ...country, attributes: { ...country.attributes, name: '新しい名' } };
  const neighbour = (id: string, [low, high]: readonly [string, string], shared: typeof CUT, east: number) =>
    hist(id, [1000, 1400].map((year) => ({
      year,
      ...(year === 1000 ? { end: 1400 } : {}),
      features: [leafOf(id, [low, `${id}1`, `${id}2`, high])],
      vertices: [...shared.slice(1, 3), ...verts([[`${id}1`, east + (year === 1000 ? 0 : 1), 0], [`${id}2`, east, 12]])],
    })));
  return project([
    hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
    ...(directDomain ? [hist('子', [{ year: 1000, features: [leafOf('子', ['s0', 's1', 's2', 's3'], { parent: 'P' })], vertices: CHILD }])] : []),
    hist('国', [
      { year: 1000, ...(renamed ? { end: 1400 } : {}), features: [country], vertices: [...MAIN, ...CUT, ...KEPT] },
      ...(renamed ? [{ year: 1400, features: [later], vertices: [...MAIN, ...CUT, ...KEPT] }] : []),
    ]),
    neighbour('隣A', ['c1', 'c2'], CUT, 22),
    neighbour('隣B', ['k1', 'k2'], KEPT, 38),
  ]);
}
const leafAt = (root: DomainRoot, id: string, year: number) => featureByIdAt(root, Y(year), F(id)) as LeafFeature;
/** 地物の外周が、経度 `lon` で持つ頂点の緯度。 */
const latsAt = (root: DomainRoot, id: string, lon: number, year = 1000): number[] => {
  const { byId } = verticesAt(root, Y(year));
  return [...new Set(referencedVertexIds(leafAt(root, id, year)))]
    .map((v) => byId.get(v)!.coordinate).filter((p) => p.lon === lon).map((p) => p.lat).sort((a, b) => a - b);
};
const LINE = [[-1, 6], [20, 6]] as const;
/** 線の北側（小さいほう）を新しい地物にして分ける。島の番号は大きい順（0 は切る島、1 は残る島）。 */
const divide = (...places: readonly (readonly [number, IslandPlace])[]): DomainRoot => {
  const after = split(world(), '国', LINE, { inherit: 1, places: new Map(places) });
  for (const root of [after, reopen(after)]) {
    expect(issues(root)).toEqual([]);
    expect(preSave(root)).toEqual([]);
    expect(detectUnsharedSeamInconsistencies(root.histories, calendar)).toEqual([]);
    expect(standingChildIdsAt(root, 'P', 1000)!.sort()).toEqual(['NEW1', '国'].sort());
  }
  return after;
};

describe('飛び地のある国の分割の確定', () => {
  it('最初の行き先: 線が通る島だけが割れ、切り口は隣のどの年の歴史の錨にも入る', () => {
    const after = divide();
    expect([latsAt(after, '国', 18), latsAt(after, 'NEW1', 18)]).toEqual([[3, 6], [6, 9]]);
    expect([latsAt(after, '国', 33), latsAt(after, 'NEW1', 33)]).toEqual([[2, 9], []]);
    for (const year of [1000, 1400]) {
      expect(latsAt(after, '隣A', 18, year)).toEqual([3, 6, 9]);
      expect(latsAt(after, '隣B', 33, year)).toEqual([2, 9]);
    }
  });

  it('線が通らない島を新しい地物に入れても、隣との頂点の共有が続く', () => {
    const after = divide([1, ISLAND_PLACE.New]);
    expect([latsAt(after, '国', 33), latsAt(after, 'NEW1', 33)]).toEqual([[], [2, 9]]);
    for (const year of [1000, 1400]) expect(latsAt(after, '隣B', 33, year)).toEqual([2, 9]);
  });

  it.each([[ISLAND_PLACE.Keep, '国', 'NEW1'], [ISLAND_PLACE.New, 'NEW1', '国']] as const)(
    '線が通る島を割らずに %s にすると、隣のどの年にも切り口ができない', (place, owner, other) => {
      const after = divide([0, place]);
      expect([latsAt(after, owner, 18), latsAt(after, other, 18)]).toEqual([[3, 9], []]);
      for (const year of [1000, 1400]) expect(latsAt(after, '隣A', 18, year)).toEqual([3, 9]);
      expect([latsAt(after, '国', 10), latsAt(after, 'NEW1', 10)]).toEqual([[0, 6], [6, 10]]);
    },
  );

  it('子を持つ国は分割できない。その直轄領を分け、飛び地を新しい地物に入れると、新しい地物は国の下位領域になる', () => {
    const before = world({ directDomain: true });
    const line = createOpenKnifeLine(LINE.map(([lon, lat]) => ({ lon, lat })));
    expect(checkSplittable(featureByIdAt(before, Y(1000), F('P'))!, verticesAt(before, Y(1000)), line)).toMatchObject({ reason: SPLIT_REJECT.NotTerminal });
    const after = split(before, '国', LINE, { inherit: 1, places: new Map([[1, ISLAND_PLACE.New]]) });
    expect([latsAt(after, '国', 33), latsAt(after, 'NEW1', 33)]).toEqual([[], [2, 9]]);
    expect([leafAt(after, '国', 1000).directDomain, leafAt(after, 'NEW1', 1000).directDomain]).toEqual([true, undefined]);
    expect(standingChildIdsAt(after, 'P', 1000)!.sort()).toEqual(['NEW1', '国', '子'].sort());
    expect([issues(after), issues(reopen(after))]).toEqual([[], []]);
  });

  it('分ける国に名前だけ変えた後の歴史の錨があると、新しい地物に入れた飛び地も、その年から元の国に戻る', () => {
    const after = split(world({ renamed: true }), '国', LINE, { inherit: 1, places: new Map([[1, ISLAND_PLACE.New]]) });
    expect([latsAt(after, '国', 33), latsAt(after, 'NEW1', 33)]).toEqual([[], [2, 9]]);
    expect(existsIn(after, 'NEW1')).toEqual(['1000-1400']);
    expect(latsAt(after, '国', 33, 1400)).toEqual([2, 9]);
    expect([issues(after), issues(reopen(after))]).toEqual([[], []]);
    expect(detectUnsharedSeamInconsistencies(after.histories, calendar)).toEqual([]);
  });
});

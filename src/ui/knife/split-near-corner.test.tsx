// 分断線が面の頂点のすぐ横を通るとき、切り口を頂点の 1 目盛り隣に作らず、その頂点で切る（B976）。
//
//   npx vitest run src/ui/knife/split-near-corner.test.tsx
import { describe, expect, it } from 'vitest';

import { multiPolygonAreaKm2 } from '../../domain/geo/geodesy';
import { createGeoParams } from '../../domain/geo/geo-params';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { type LeafFeature, referencedVertexIds } from '../../domain/feature';
import { detectUnsharedSeamInconsistencies } from '../../domain/persistence/consistency';
import type { DomainRoot } from '../consistency-context';
import { calendar, F, hist, issues, leafOf, project, reopen, verts, Y } from '../fixtures-vanish-shape';
import type { LonLat } from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { split } from './fixtures-split';

type Corners = Readonly<Record<string, LonLat>>;
const land = (id: string, ids: readonly string[], corners: Corners) => hist(id, [{
  year: 1000,
  features: [leafOf(id, ids)],
  vertices: verts(ids.map((v) => [v, ...corners[v]!] as const)),
}]);
const citedAt = (root: DomainRoot, id: string) => referencedVertexIds(featureByIdAt(root, Y(1000), F(id)) as LeafFeature);
const areaOf = (root: DomainRoot, id: string): number =>
  multiPolygonAreaKm2(resolveLeafShape((featureByIdAt(root, Y(1000), F(id)) as LeafFeature).shape, verticesAt(root, Y(1000)))!, createGeoParams(40000, 0));

describe('頂点のすぐ横を通る分断線', () => {
  // 並んだ国を、画面上の同じ 2 点を押した線で順に分割する。2 本目の線は、前の切り口から 1 目盛りずれて
  // 境界をまたぐ。
  it.each<[string, Corners, readonly LonLat[]]>([
    ['2 つ目の国でずれる線', {
      o: [8.0959477, 8.8672776], p: [8.0556178, 7.2540827], a: [9.5155592, 8.6011004], b: [9.7414064, 6.8588499],
      c: [11.4271951, 8.5285066], d: [11.2981395, 6.9395097], e: [13.032324, 8.5204407], f: [12.9677962, 6.9233777],
    }, [[7.313548131336875, 7.681579308995193], [13.354962996876619, 7.9235585425949155]]],
    ['3 つ目の国でずれる線', {
      o: [-34.4450653, 32.2573309], p: [-35.9381373, 24.4406597], a: [-25.6622887, 33.0477808], b: [-26.8918774, 23.211071],
      c: [-16.8795121, 33.6186612], d: [-18.3286702, 24.7919708], e: [-8.667616, 31.8621059], f: [-8.0089077, 22.7719322],
    }, [[-37.87034812719766, 27.51463151748721], [-3.705347195804464, 29.22727295235139]]],
  ])('同じ線で隣の国も続けて分けても、境の頂点は全部共有される（%s）', (_, corners, line) => {
    let root = project([
      land('A', ['o', 'p', 'b', 'a'], corners), land('B', ['a', 'b', 'd', 'c'], corners), land('C', ['c', 'd', 'f', 'e'], corners),
    ]);
    for (const [i, id] of ['A', 'B', 'C'].entries()) {
      root = split(root, id, line, { idsFrom: 100 * i });
      expect(detectUnsharedSeamInconsistencies(root.histories, calendar)).toEqual([]);
    }
    expect([issues(root), issues(reopen(root))]).toEqual([[], []]);
  });

  it('一直線の辺の途中の頂点のすぐ横を渡る線は、その頂点で切れ、隣の形も土地の広さも変わらない（B975）', () => {
    const corners: Corners = { a: [0, 0], b: [4, 0.5], c: [8, 1], d: [8, 2], e: [0, 1], x: [4, -3] };
    const before = project([land('T', ['a', 'b', 'c', 'd', 'e'], corners), land('N', ['a', 'x', 'c', 'b'], corners)]);
    const after = split(before, 'T', [[-1.0000001, 0.25], [11.9999999, 0.9]]);
    for (const id of ['T', 'NEW1']) expect(citedAt(after, id)).toContain('b');
    expect(citedAt(after, 'N')).toEqual(citedAt(before, 'N'));
    expect(areaOf(after, 'T') + areaOf(after, 'NEW1')).toBeCloseTo(areaOf(before, 'T'), 6);
    expect(detectUnsharedSeamInconsistencies(after.histories, calendar)).toEqual([]);
    expect([issues(after), issues(reopen(after))]).toEqual([[], []]);
  });

  // 置いた点が頂点のすぐそばにあると、線が面の輪郭を横切る所も頂点から 1〜2 目盛りの所になる。その切り口を目盛りへ
  // 丸めると辺の向きから外れ、隣の輪郭が折り返して、目に見えない重なりが検出されていた。
  it.each<[string, readonly LonLat[], string, Corners, readonly LonLat[]]>([
    ['面の 1 目盛り外', [[2.9151462, -5.3807647], [-1.4326275, 4.7903632], [-2.0056786, 6.7065082]], 'p0', {
      p0: [-1.4326275, 4.7903631], p1: [-4.9780111, -0.4684073], p2: [1.4175349, -4.7948509], p3: [4.9898491, 0.3184423],
      c0: [-5.3368672, 2.2237676], c1: [-1.0498885, -3.9566937], c2: [4.3938564, -1.5261716], c3: [1.7164157, 3.2371993],
    }, []],
    ['面の 4 目盛り中', [[-6.0576083, 6.6562288], [-2.3295365, -1.5363705], [-3.4068565, -4.3362604]], 'p2', {
      p0: [5.215491, 2.9394314], p1: [-4.045237, 1.8061694], p2: [-2.3295367, -1.5363708], p3: [4.1448932, -1.8883465],
      c0: [0.5367443, 2.9855743], c1: [-4.3675237, 0.0763028], c2: [0.9560609, -2.3251325], c3: [5.8603289, 0.5841389],
    }, [[-2.3295365, -1.5363705]]],
  ])('置いた点が頂点から%sにある線は、輪郭を横切る所のすぐそばの頂点で切れ、隣に余分な頂点が入らない（B975）', (_, line, corner, corners, kept) => {
    const ids = ['p0', 'p1', 'p2', 'p3'];
    const before = project([
      land('T', ids, corners), ...ids.map((id, i) => land(`C${String(i)}`, [ids[(i + 1) % 4]!, id, `c${String(i)}`], corners)),
    ]);
    const after = split(before, 'T', line);
    for (const id of ['T', 'NEW1']) expect(citedAt(after, id)).toContain(corner);
    // 隣に入る頂点は、遠いほうの切り口 1 つだけである。
    const added = ['C0', 'C1', 'C2', 'C3'].flatMap((id) => citedAt(after, id).filter((v) => !citedAt(before, id).includes(v)));
    expect(added).toHaveLength(1);
    // 置いた点は動かさない。面の中に置いた点は、2 つの片が同じ頂点で持つ。
    const placed = (id: string) => citedAt(after, id).filter((v) => {
      const { lon, lat } = verticesAt(after, Y(1000)).byId.get(v)!.coordinate;
      return kept.some(([x, y]) => x === lon && y === lat);
    });
    expect(placed('T')).toHaveLength(kept.length);
    expect(placed('NEW1')).toEqual(placed('T'));
    // 遠いほうの切り口は辺の途中にでき、隣も同じ頂点を持つ。全部の面を合わせた広さは変わらない。
    const total = (root: DomainRoot, faces: readonly string[]) => faces.reduce((sum, id) => sum + areaOf(root, id), 0);
    expect(total(after, ['T', 'NEW1', 'C0', 'C1', 'C2', 'C3'])).toBeCloseTo(total(before, ['T', 'C0', 'C1', 'C2', 'C3']), 6);
    expect(detectUnsharedSeamInconsistencies(after.histories, calendar)).toEqual([]);
    expect([issues(after), issues(reopen(after))]).toEqual([[], []]);
  });

  // 閉じた分断線の 1 辺が面の辺に沿い、その先に置いた点が角を 3 目盛りだけ通り過ぎる。次の辺は、通り過ぎた
  // 角のすぐ横で輪郭を横切って面の中へ戻る。角へ寄せると、線が角と置いた点の間を往復して、自身と交わる。
  it('面の辺に沿って角を通り過ぎた点から折り返す閉じた線は、角へ寄せずに分ける（B1162）', () => {
    const corners: Corners = {
      t0: [0.11000997917726636, 0.16063031433150174], t1: [9.990968564804643, 0.1639187932945788],
      t2: [9.87660674257204, 10.06476795906201], t3: [-0.12109204679727555, 10.144345664232969],
      n0: [16, 0], n1: [16, 10],
    };
    const before = project([land('T', ['t0', 't1', 't2', 't3'], corners), land('N', ['t1', 'n0', 'n1', 't2'], corners)]);
    const loop: LonLat[] = [
      [9.87660694257204, 10.06476805906201], [-0.12109234679727554, 10.144345664232969], [4.920542276126798, 8.317961927570868],
    ];
    const after = split(before, 'T', loop, { closed: true });
    expect(areaOf(after, 'T')).toBeGreaterThan(100_000);
    expect(areaOf(after, 'NEW1')).toBeGreaterThan(100_000);
    expect(areaOf(after, 'T') + areaOf(after, 'NEW1')).toBeCloseTo(areaOf(before, 'T'), 1);
    expect(areaOf(after, 'N')).toBeCloseTo(areaOf(before, 'N'), 1);
    expect(detectUnsharedSeamInconsistencies(after.histories, calendar)).toEqual([]);
    expect([issues(after), issues(reopen(after))]).toEqual([[], []]);
  });
});

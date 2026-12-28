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
});

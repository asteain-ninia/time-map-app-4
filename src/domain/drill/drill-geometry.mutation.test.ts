// drill-geometry.ts の判定の変異検査で、既存の検査が検出できなかった分を固定する。対象は
// flatRegionReject 以外（包含の前段の判定、集合演算が拒否したときの理由、一周する面の拒否方法）。
// 理由の区別が利用者への案内になる所を中心に置く。

import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { createVertex, createVertexStore, type VertexStore } from '../vertex';
import { checkDrillable, DRILL_CHECK_STATUS, DRILL_REJECT } from './drill-geometry';
import { ATTRS, COLOR, centralRegion, unitSquare } from './fixtures';

const at = (points: readonly (readonly [number, number])[]): WorldCoordinate[] =>
  points.map(([lon, lat]) => createCoordinate(lon, lat));

/** 輪の並びから面と頂点ストアを作る。`side` を付けた輪は世界を一周する輪になる。 */
function face(
  id: string,
  rings: readonly { readonly points: readonly (readonly [number, number])[]; readonly holeOf?: number; readonly side?: 'north' | 'south' }[],
): { feature: LeafFeature; store: VertexStore } {
  const vertices: { id: VertexId; point: WorldCoordinate }[] = [];
  const built: Ring[] = rings.map((ring, i) => {
    const ids = ring.points.map((point) => {
      const vid = asVertexId(`${id}-v${String(vertices.length)}`);
      vertices.push({ id: vid, point: createCoordinate(point[0], point[1]) });
      return vid;
    });
    return ring.holeOf === undefined
      ? createTerritoryRing(asRingId(`${id}-r${String(i)}`), ids, undefined, ring.side)
      : createHoleRing(asRingId(`${id}-r${String(i)}`), ids, asRingId(`${id}-r${String(ring.holeOf)}`), ring.side);
  });
  return {
    feature: createLeafFeature(asFeatureId(id), ATTRS, COLOR, createShape(built)),
    store: createVertexStore(vertices.map(({ id: vid, point }) => createVertex(vid, point))),
  };
}

/** 北極側で世界を一周する面（緯度 60 度の海岸線）。 */
const cap = () => face('cap', [{ points: [[0, 60], [120, 60], [-120, 60]], side: 'north' }]);

describe('checkDrillable — 変異検査で残った判定', () => {
  it('面の頂点が置き場に無ければ、形を読み取れないと断る', () => {
    const { feature } = unitSquare();
    const res = checkDrillable(feature, createVertexStore([]), centralRegion());
    expect(res).toMatchObject({ status: DRILL_CHECK_STATUS.NotDrillable, reason: DRILL_REJECT.Unresolvable });
  });

  it('頂点の無い穴の輪を持つ面は、細い部分ではなく形が壊れていると断る', () => {
    // 集合演算が例外を発生させる形状。不変条件の違反を伴わないため、細さの理由にはしない。
    const { feature, store } = face('broken', [
      { points: [[0, 0], [10, 0], [10, 10], [0, 10]] },
      { points: [], holeOf: 0 },
    ]);
    const res = checkDrillable(feature, store, centralRegion());
    expect(res).toMatchObject({ status: DRILL_CHECK_STATUS.NotDrillable, reason: DRILL_REJECT.InvalidShape });
  });

  it('日付変更線の両側に片を持つ面でも、線をまたぐ範囲をくり抜ける', () => {
    const { feature, store } = face('seam', [
      { points: [[170, 0], [180, 0], [180, 10], [170, 10]] },
      { points: [[-180, 0], [-170, 0], [-170, 10], [-180, 10]] },
    ]);
    const res = checkDrillable(feature, store, at([[175, 3], [185, 3], [185, 7], [175, 7]]));
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
  });
});

describe('checkDrillable — 世界を一周する面の変異検査で残った判定', () => {
  it('土地の中の範囲は、一周する面の穴あけとして通る', () => {
    const { feature, store } = cap();
    const res = checkDrillable(feature, store, at([[10, 65], [30, 65], [30, 75], [10, 75]]));
    expect(res.status).toBe(DRILL_CHECK_STATUS.DrillableCircling);
  });

  it('閉じる辺だけがちょうど 180 度の範囲は、長い辺として断る', () => {
    const { feature, store } = cap();
    const res = checkDrillable(feature, store, at([[0, 65], [90, 75], [180, 65]]));
    expect(res).toMatchObject({ status: DRILL_CHECK_STATUS.NotDrillable, reason: DRILL_REJECT.DrawnLongEdge });
  });

  it('一周する面の頂点が置き場に無ければ、形を読み取れないと断る', () => {
    const { feature } = cap();
    const res = checkDrillable(feature, createVertexStore([]), at([[10, 65], [30, 65], [30, 75], [10, 75]]));
    expect(res).toMatchObject({ status: DRILL_CHECK_STATUS.NotDrillable, reason: DRILL_REJECT.Unresolvable });
  });
});

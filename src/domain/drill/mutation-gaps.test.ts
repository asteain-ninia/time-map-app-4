// 穴あけの変異検査で生き残った境目の固定。
// 対象は drill-geometry.ts / proposal.ts の判定のうち、既存検査が
// 「頂点が境界の上だけ」「片側だけ長い辺」「穴の縁の共有の確認」
// 「触れた地物の並び」を通っていなかった所。

import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon } from '../geometry/index';
import { asRingId, asVertexId } from '../ids';
import { checkDrillable, DRILL_CHECK_STATUS } from './drill-geometry';
import { ATTRS, COLOR, fid, freshIdPorts, squareLeaf, unitSquare } from './fixtures';
import { assembleDrillProposal } from './proposal';

const c = createCoordinate;

describe('checkDrillable — 指定領域の頂点が全部外周の上にある', () => {
  it('頂点が全部外周の上にあっても、辺の中点が内側なら穴あけできる', () => {
    const { feature, store } = unitSquare();
    // 最初の辺は外周に沿い中点も境界の上、後の辺の中点が内側に入る。
    const res = checkDrillable(feature, store, [
      c(0, 3),
      c(0, 7),
      c(5, 10),
      c(10, 5),
      c(5, 0),
    ]);
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) return;
    expect(res.newRegion.length).toBe(1);
  });

  it('ひし形の辺の中点が全部内側でも穴あけできる', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, [c(5, 0), c(10, 5), c(5, 10), c(0, 5)]);
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) return;
    expect(res.newRegion.length).toBe(1);
    expect(res.holedOriginal.length).toBe(4);
  });
});

const outer: WorldCoordinate[] = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];
const hole: WorldCoordinate[] = [c(3, 3), c(7, 3), c(7, 7), c(3, 7)];

function assemble(
  holedOriginal: GeoMultiPolygon,
  newRegion: GeoMultiPolygon,
  edgeCuts: Parameters<typeof assembleDrillProposal>[0]['geometry']['edgeCuts'] = [],
  parentId?: ReturnType<typeof fid>,
) {
  const { feature, store } = unitSquare('sq', parentId === undefined ? {} : { parentId });
  return assembleDrillProposal({
    target: feature,
    store,
    geometry: { holedOriginal, newRegion, edgeCuts },
    newProperties: { attributes: ATTRS, color: COLOR },
    ids: freshIdPorts(),
  });
}

describe('assembleDrillProposal — 触れた地物の並び', () => {
  it('親があるときは元の地物・新しい地物・親の3つ、無いときは2つだけ', () => {
    const withParent = assemble([[outer, hole]], [[hole]], [], fid('parent'));
    expect(withParent.touchedFeatureIds).toEqual([
      fid('sq'),
      withParent.newFeature.id,
      fid('parent'),
    ]);
    const topLevel = assemble([[outer, hole]], [[hole]]);
    expect(topLevel.touchedFeatureIds).toEqual([fid('sq'), topLevel.newFeature.id]);
  });
});

describe('assembleDrillProposal — 穴の縁の共有の確認', () => {
  it('元の地物だけにある点が元の頂点から遠ければ投げる（経度が合っていても）', () => {
    // 経度は元の角と合うが緯度が10度離れている。緯度と経度の両方が
    // 近いときだけ「元の頂点」と見なす。
    const shifted: WorldCoordinate[] = [c(0, 20), c(10, 20), c(10, 30), c(0, 30)];
    expect(() => assemble([[shifted]], [[outer]])).toThrow(/not shared/);
  });

  it('緯度の符号が逆の点は、元の頂点と見なさない', () => {
    const nearMirror: WorldCoordinate[] = [
      c(0, -10),
      c(0.0000001, -10),
      c(0, -9.9999999),
    ];
    expect(() => assemble([[nearMirror]], [[outer]])).toThrow(/not shared/);
  });

  it('目盛り1つ半ちょうど離れた点は、元の頂点と見なす', () => {
    // 元の角が目盛りの外 (緯度 -0.5 目盛り) にあり、穴の縁の点が
    // 目盛りの上 (緯度 1 目盛り) にあると、差はちょうど 1.5 目盛り。
    // 境目は含む側で、共有の確認を通る。
    const assembleNear = (corner: WorldCoordinate, holed: WorldCoordinate[]) => {
      const { feature, store } = squareLeaf('sq', [corner, c(10, 0), c(10, 10), c(0, 10)]);
      return assembleDrillProposal({
        target: feature,
        store,
        geometry: { holedOriginal: [[holed]], newRegion: [[outer]], edgeCuts: [] },
        newProperties: { attributes: ATTRS, color: COLOR },
        ids: freshIdPorts(),
      });
    };
    expect(() =>
      assembleNear(c(0, -0.00000005), [c(0, 0.0000001), c(0.0000001, 0), c(0.0000001, 0.0000001)]),
    ).not.toThrow();
  });

  it('新しい地物だけにある点が元の辺の切り口なら、共有していなくても通る', () => {
    const newRegion: WorldCoordinate[] = [c(5, 0), c(10, 10), c(0, 10)];
    const proposal = assemble([[outer]], [[newRegion]], [
      {
        ringId: asRingId('sq-r0'),
        edgeStartIndex: 0,
        edgeStartVertexId: asVertexId('sq-v0'),
        edgeEndVertexId: asVertexId('sq-v1'),
        coordinate: c(5, 0),
      },
    ]);
    expect(proposal.sharedEdgeCuts.length).toBe(1);
  });
});

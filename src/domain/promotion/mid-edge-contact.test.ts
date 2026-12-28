// `midEdgeIndexOnRing`: 点が輪の辺の途中に乗るか。輪の頂点と同じ点は、辺の途中ではない。
//
// 同じ点かは継ぎ目をまたいで読む（開発ガイド §5.107）。辺の途中の判定（`liesMidEdge`）は経度を点の周へ寄せて
// 測るので、頂点と同じ点かの見方も揃える。揃えないと、継ぎ目のすぐ手前の目盛りの外にある頂点（手で書き換えた
// ファイルなどの頂点）と同じ点にある -180 の点が、その頂点から出る辺の「途中」に見える。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { asRingId, asVertexId } from '../ids';
import { createTerritoryRing } from '../ring';
import { createVertex, createVertexStore } from '../vertex';

import { midEdgeIndexOnRing } from './mid-edge-contact';

type Pt = readonly [id: string, lon: number, lat: number];

function ringOf(points: readonly Pt[]) {
  return {
    ring: createTerritoryRing(
      asRingId('r'),
      points.map(([id]) => asVertexId(id)),
    ),
    store: createVertexStore(points.map(([id, lon, lat]) => createVertex(asVertexId(id), createCoordinate(lon, lat)))),
  };
}

describe('midEdgeIndexOnRing', () => {
  it('辺の途中の点は、その辺の始まりの添字を返す（継ぎ目をまたぐ辺でも）', () => {
    const { ring, store } = ringOf([
      ['a', 170, 5],
      ['b', -170, 5],
      ['c', -170, 15],
      ['d', 170, 15],
    ]);
    expect(midEdgeIndexOnRing(createCoordinate(-180, 5), ring, store)).toBe(0);
    expect(midEdgeIndexOnRing(createCoordinate(180, 5), ring, store)).toBe(0);
    expect(midEdgeIndexOnRing(createCoordinate(-175, 15), ring, store)).toBe(2);
  });

  it('輪の頂点と同じ座標の点は -1', () => {
    const { ring, store } = ringOf([
      ['a', 170, 5],
      ['b', -170, 5],
      ['c', -170, 15],
    ]);
    expect(midEdgeIndexOnRing(createCoordinate(170, 5), ring, store)).toBe(-1);
  });

  it('輪の頂点と同じ点の別の表記（経度 180 と -180、目盛りに揃えると 180 になる 179.99999996）は -1', () => {
    for (const seamLon of [180, -180, 179.99999996]) {
      const { ring, store } = ringOf([
        ['a', seamLon, 5],
        ['b', -170, 5],
        ['c', -170, 15],
      ]);
      expect(midEdgeIndexOnRing(createCoordinate(-180, 5), ring, store)).toBe(-1);
      expect(midEdgeIndexOnRing(createCoordinate(180, 5), ring, store)).toBe(-1);
    }
  });
});

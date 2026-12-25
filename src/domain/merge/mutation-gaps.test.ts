// 合体の部品（末端地物の和・和の使い回し）の変異検査で、広い範囲の検査でも生き残った境目を固定する。
import { describe, expect, it, vi } from 'vitest';

import { createBasicAttributes } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature, type LeafFeature } from '../feature';
import type { GeoMultiPolygon } from '../geometry/types';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import type { PeriodicUnion } from '../promotion/periodic-union';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { REUSE_ALWAYS } from '../vertex-reuse';

import { COLOR, makeIdPorts } from './fixtures';
import { uniteLeafShapes } from './leaf-union';
import { memoizeRecordUnion } from './record-union-memo';

function leaf(
  id: string,
  rings: readonly (readonly (readonly [number, number])[])[],
): { feature: LeafFeature; vertices: Vertex[] } {
  const vertices: Vertex[] = [];
  const ringObjs: Ring[] = rings.map((pts, ri) => {
    const ids: VertexId[] = pts.map(([lon, lat], i) => {
      const vid = asVertexId(`${id}-v${ri}-${i}`);
      vertices.push(createVertex(vid, createCoordinate(lon, lat)));
      return vid;
    });
    return ri === 0
      ? createTerritoryRing(asRingId(`${id}-r${ri}`), ids)
      : createHoleRing(asRingId(`${id}-r${ri}`), ids, asRingId(`${id}-r0`));
  });
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 100),
    COLOR,
    createShape(ringObjs),
  );
  return { feature, vertices };
}

const rect = (id: string, x0: number, y0: number, x1: number, y1: number) =>
  leaf(id, [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]]);

function unite(parts: readonly { feature: LeafFeature; vertices: Vertex[] }[]) {
  const store = createVertexStore(parts.flatMap((p) => p.vertices));
  return uniteLeafShapes(parts.map((p) => p.feature), store, makeIdPorts(), REUSE_ALWAYS);
}

describe('uniteLeafShapes の境目', () => {
  it('経度180度ちょうどの辺を持つ和は、長い辺として断る', () => {
    // 和の輪の上下の辺がどちらも180度。輪が同じ座標を2回引く形ではないので、
    // 長い辺の確認だけで断る所。
    const wide = rect('wide', -170, -80, 10, 80);
    const other = rect('other', 60, 5, 180, 10);
    expect(unite([wide, other]).kind).toBe('long-edge');
  });

  it('組み立てた形を読み直した輪の並びが和と違っても、同じ土地なら受け入れる', () => {
    // 離れた2つの末端地物。読み直した形は経度の枠を揃えても点の並びが和と一致せず、
    // 土地としての比べで同じと分かる形。
    const holed = leaf('holed', [
      [[-32.7, -45.9], [-76.6, -20.6], [-117.5, -37.0], [-124.1, -57.2], [-73.3, -76.3]],
      [[-93.0, -48.9], [-96.0, -45.9], [-93.0, -42.9], [-90.0, -45.9]],
    ]);
    const tri = leaf('tri', [[[130.2, -25.3], [79.9, -19.2], [79.3, -32.0]]]);
    expect(unite([holed, tri]).kind).toBe('ok');
  });
});

/** 点の数だけが意味を持つ面（1つの片に2つの輪）。座標は全部同じ物を使い回す。 */
function bigArea(ringPoints: readonly [number, number]): GeoMultiPolygon {
  const c: WorldCoordinate = createCoordinate(0, 0);
  return [[Array.from({ length: ringPoints[0] }, () => c), Array.from({ length: ringPoints[1] }, () => c)]];
}

describe('memoizeRecordUnion の境目', () => {
  it('入力の値の数が下限ちょうどなら使い回す', () => {
    // 鍵の長さ = 2 + (1 + 1 + (1 + 2*600) + (1 + 2*421)) = 2048 = 2 * 1024（下限ちょうど）。
    const area = bigArea([600, 421]);
    const compute = vi.fn((): PeriodicUnion => ({ kind: 'ok', area: bigArea([3, 3]) }));
    const merge = memoizeRecordUnion(compute);
    merge([area], []);
    merge([bigArea([600, 421])], []);
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('覚える値の合計が上限ちょうどなら覚える', () => {
    // 鍵2048 + 結果の値 4 + 2*(200000 + 118974) = 640000（上限ちょうど）。
    const area = bigArea([600, 421]);
    const result = bigArea([200000, 118974]);
    const compute = vi.fn((): PeriodicUnion => ({ kind: 'ok', area: result }));
    const merge = memoizeRecordUnion(compute);
    merge([area], []);
    merge([bigArea([600, 421])], []);
    expect(compute).toHaveBeenCalledTimes(1);
  });
});

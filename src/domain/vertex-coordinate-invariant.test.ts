// 頂点不変化の不変条件検査（塊1a前半）— 同じ番号の頂点の体が、どの履歴・どの錨でも
// 同じ座標を持つかを一覧する検査の固定。
//
// 材料は地物を置かない最小の履歴（錨の頂点表に体だけ入れる）。地物が引いていない体も
// 走査の対象であることは、この材料の形そのもので固定する。
//
// この 1 本だけ走らせる:
//   npx vitest run src/domain/vertex-coordinate-invariant.test.ts

import { describe, expect, it } from 'vitest';

import { checkVertexCoordinateInvariant } from './vertex-coordinate-invariant';
import { createAnchor, createAnchorSnapshot } from './anchor';
import { createAnchorEntry } from './anchor-series';
import { coordinatesEqual, type WorldCoordinate } from './coordinate';
import { quantizeCoordinate } from './geometry/quantize';
import { asAnchorId, asFeatureId, asVertexId } from './ids';
import type { FeatureHistory } from './persistence/serialize';
import { timePointYear } from './time/time-point';
import { createVertex, createVertexStore } from './vertex';

/** 錨ごとに `[開始年, [頂点番号, 座標]...]` を並べた最小の履歴。地物は置かない。 */
function history(
  featureIdRaw: string,
  anchors: ReadonlyArray<readonly [number, ReadonlyArray<readonly [string, WorldCoordinate]>]>,
): FeatureHistory {
  return {
    featureId: asFeatureId(featureIdRaw),
    series: {
      entries: anchors.map(([year, bodies], i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`anc-${featureIdRaw}-${String(year)}`),
            createAnchorSnapshot(
              [],
              createVertexStore(bodies.map(([id, at]) => createVertex(asVertexId(id), at))),
            ),
          ),
          timePointYear(year),
          i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null,
        ),
      ),
    },
  };
}

const AT = { lon: 10, lat: 20 };

describe('頂点の座標の不変条件検査', () => {
  it('履歴が無い・頂点の無い錨だけなら、食い違いも表記の割れも無い', () => {
    expect(checkVertexCoordinateInvariant([])).toEqual({ divergences: [], notationSplits: [] });
    const report = checkVertexCoordinateInvariant([
      history('f-a', [[1000, []]]),
      history('f-b', [
        [1000, []],
        [1500, []],
      ]),
    ]);
    expect(report).toEqual({ divergences: [], notationSplits: [] });
  });

  it('同じ番号・同じ座標が複数の履歴・錨にあっても、どちらにも出ない', () => {
    const report = checkVertexCoordinateInvariant([
      history('f-a', [
        [1000, [['v-1', AT]]],
        [1500, [['v-1', AT]]],
      ]),
      history('f-b', [[2000, [['v-1', AT]]]]),
    ]);
    expect(report).toEqual({ divergences: [], notationSplits: [] });
  });

  it('同じ番号が履歴をまたいで別の点を持つと、食い違いに両方の錨が出る', () => {
    const other = { lon: 30, lat: 20 };
    const report = checkVertexCoordinateInvariant([
      history('f-a', [[1000, [['v-1', AT]]]]),
      history('f-b', [[1500, [['v-1', other]]]]),
    ]);
    expect(report.notationSplits).toEqual([]);
    expect(report.divergences).toEqual([
      {
        vertexId: asVertexId('v-1'),
        occurrences: [
          {
            featureId: asFeatureId('f-a'),
            anchorId: asAnchorId('anc-f-a-1000'),
            start: timePointYear(1000),
            coordinate: AT,
          },
          {
            featureId: asFeatureId('f-b'),
            anchorId: asAnchorId('anc-f-b-1500'),
            start: timePointYear(1500),
            coordinate: other,
          },
        ],
      },
    ]);
  });

  it('同じ履歴の後の錨で別の点を持つ形（年とともに動いた記録）も食い違いに出る', () => {
    const report = checkVertexCoordinateInvariant([
      history('f-a', [
        [1000, [['v-1', AT]]],
        [1500, [['v-1', { lon: 30, lat: 20 }]]],
      ]),
    ]);
    expect(report.notationSplits).toEqual([]);
    expect(report.divergences).toHaveLength(1);
    expect(report.divergences[0]!.occurrences.map((o) => o.start)).toEqual([
      timePointYear(1000),
      timePointYear(1500),
    ]);
  });

  it('経度 180 と -180 の割れは食い違いではなく表記の割れに出る', () => {
    const report = checkVertexCoordinateInvariant([
      history('f-a', [[1000, [['v-1', { lon: 180, lat: 5 }]]]]),
      history('f-b', [[1000, [['v-1', { lon: -180, lat: 5 }]]]]),
    ]);
    expect(report.divergences).toEqual([]);
    expect(report.notationSplits).toHaveLength(1);
    expect(report.notationSplits[0]!.occurrences.map((o) => o.coordinate)).toEqual([
      { lon: 180, lat: 5 },
      { lon: -180, lat: 5 },
    ]);
  });

  it('目盛りの外と上の割れ（同じ点に量子化される組）は表記の割れに出る', () => {
    const onGrid = { lon: 22.71, lat: 11.13 };
    const offGrid = { lon: 22.71, lat: 10 + 1.13 };
    // 前提: 表記は違うが、量子化すると同じ点になる。
    expect(coordinatesEqual(onGrid, offGrid)).toBe(false);
    expect(quantizeCoordinate(offGrid)).toEqual(quantizeCoordinate(onGrid));

    const report = checkVertexCoordinateInvariant([
      history('f-a', [[1000, [['v-1', onGrid]]]]),
      history('f-b', [[1500, [['v-1', offGrid]]]]),
    ]);
    expect(report.divergences).toEqual([]);
    expect(report.notationSplits).toHaveLength(1);
    expect(report.notationSplits[0]!.occurrences).toHaveLength(2);
  });

  it('別の点と表記の割れが混ざる番号は食い違いにだけ入り、体は全部出る', () => {
    const report = checkVertexCoordinateInvariant([
      history('f-a', [
        [1000, [['v-1', { lon: 180, lat: 5 }]]],
        [1500, [['v-1', { lon: -180, lat: 5 }]]],
        [2000, [['v-1', { lon: 30, lat: 5 }]]],
      ]),
    ]);
    expect(report.notationSplits).toEqual([]);
    expect(report.divergences).toHaveLength(1);
    expect(report.divergences[0]!.occurrences.map((o) => o.coordinate)).toEqual([
      { lon: 180, lat: 5 },
      { lon: -180, lat: 5 },
      { lon: 30, lat: 5 },
    ]);
  });

  it('並びは決定的: 番号の文字列順、体は履歴の並び→錨の並びの順', () => {
    const report = checkVertexCoordinateInvariant([
      history('f-b', [
        [1500, [['v-2', { lon: 1, lat: 1 }]]],
        [1000, [['v-1', { lon: 2, lat: 2 }]]],
      ]),
      history('f-a', [
        [
          1000,
          [
            ['v-2', { lon: 3, lat: 3 }],
            ['v-1', { lon: 4, lat: 4 }],
          ],
        ],
      ]),
    ]);
    expect(report.divergences.map((d) => d.vertexId)).toEqual([
      asVertexId('v-1'),
      asVertexId('v-2'),
    ]);
    // 履歴 f-b が先に渡されているので、その体が先に出る（年の順ではない）。
    expect(
      report.divergences[0]!.occurrences.map((o) => [o.featureId, o.start.year]),
    ).toEqual([
      [asFeatureId('f-b'), 1000],
      [asFeatureId('f-a'), 1000],
    ]);
  });
});

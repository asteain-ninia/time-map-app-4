// 合体（結合）の結果地物の、より新しい年の形を比べるキーを、時点ごとに作り直さないこと（B537）。形のキーは
// 頂点の数だけの数値を文字列に書き出すので、時間ではなく、輪郭のキーのために座標のキーを作った回数で
// 確認する。
import { describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ keys: 0 }));
vi.mock('../piece-vertices', async (original) => {
  const real = await original<typeof import('../piece-vertices')>();
  return {
    ...real,
    pieceCoordKey: (...args: Parameters<typeof real.pieceCoordKey>) => {
      work.keys += 1;
      return real.pieceCoordKey(...args);
    },
  };
});

import { createCoordinate } from '../coordinate';
import { leafTile } from '../deletion/fixtures';
import type { LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { previewIds, walkMergedLand, type TargetLand } from './result-series';

const base = leafTile('A', 0, 0, 10, 10);
const landOf = (vertices: readonly Vertex[]): TargetLand => ({
  featureId: asFeatureId('A'),
  leaves: [{
    feature: { ...(base.feature as LeafFeature), shape: createShape([createTerritoryRing(asRingId('r'), vertices.map((v) => v.id))]) },
    store: createVertexStore(vertices),
  }],
  childOnly: [],
});
/** `base` を動かした形。`suffix` は頂点の番号に付ける。 */
const moved = (east: number, north: number, suffix = '') => landOf(base.vertices.map((v) =>
  createVertex(asVertexId(`${String(v.id)}${suffix}`), createCoordinate(v.coordinate.lon + east, v.coordinate.lat + north))));

/**
 * 時点ごとの土地 `lands` を順に合わせ、形が変わった時点ごとに、形が変わった主体の数と座標のキーを作った回数を返す。
 */
function walk(lands: readonly TargetLand[]) {
  const years = lands.map((_, i) => timePointYear(1900 + i));
  const landAt = new Map(years.map((t, i) => [t, [lands[i]!]]));
  work.keys = 0;
  const walked = walkMergedLand({ times: years, landsAt: (t) => landAt.get(t)!, reusable: () => () => true, ids: previewIds });
  if (walked.kind !== 'ok') throw new Error(walked.kind);
  return { steps: walked.steps.map((step) => [years.indexOf(step.at), step.changed.length]), keys: work.keys };
}

describe('時点ごとの形の比べ', () => {
  it('年ごとに形が違えば、座標の鍵を作らずに見分ける', () => {
    expect(walk(Array.from({ length: 6 }, (_, i) => moved(0, i)))).toEqual({
      steps: [[0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [5, 1]], keys: 0,
    });
  });

  it('同じ記録が続く時点は、鍵を作らずに飛ばす', () => {
    // 番号込みの鍵は、頂点の経度を文字列に書き出す。
    let written = 0;
    const land = landOf(base.vertices.map((v) => createVertex(v.id, {
      get lon() {
        written += 1;
        return v.coordinate.lon;
      },
      lat: v.coordinate.lat,
    })));
    expect(walk([land, { ...land }, { ...land }]).steps).toEqual([[0, 1]]);
    expect(written).toBe(0);
  });

  it('緯度の和が同じでも、東西へ動いた形・番号だけが替わった形・書き直した同じ形を見分ける', () => {
    const reversed = landOf([...base.vertices].reverse());
    expect(walk([moved(0, 0), moved(1, 0)]).steps).toEqual([[0, 1], [1, 1]]);
    expect(walk([moved(0, 0), moved(0, 0, 'x')]).steps).toEqual([[0, 1], [1, 0]]);
    expect(walk([moved(0, 0), moved(0, 0), reversed]).steps).toEqual([[0, 1]]);
  });
});

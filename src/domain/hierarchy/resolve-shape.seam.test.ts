// B260 — 地図に描く集約地物の形（resolveFeatureArea の和集合）は、下位領域の並び順によって断片の
// 数が変わってはいけない。幅が半周を大きく超える集まりでは、2 つずつ組み合わせて和集合を取る途中で
// 遠い断片どうしが先に組になり、相手が基準 ±180 度の範囲の反対側へ置かれて、つながるはずの土地が 1
// 周ずれて割れていた。検査側（validate.ts、B231）と同じく、先に全部の面を 1 つの経度範囲に
// 揃えてから和集合を取る処理を固定する。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { buildForest } from './forest';
import { resolveFeatureArea } from './resolve-shape';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

/**
 * 鎖状に重なる矩形 8 個（経度 -170 度から幅 52 度・間隔 32.5 度、全体の幅 279.5 度。縦横の辺のみ）
 * を、指定した順序で集約地物の下に配置して形を解決する。
 */
function resolveChain(order: readonly number[]) {
  const features: Feature[] = [
    createAggregateFeature(
      asFeatureId('agg'),
      createBasicAttributes('agg', 0, 1),
      COLOR,
    ),
  ];
  const vertices: Vertex[] = [];
  for (const i of order) {
    const west = -170 + 32.5 * i;
    const coords = [
      createCoordinate(west, 0),
      createCoordinate(west + 52, 0),
      createCoordinate(west + 52, 10),
      createCoordinate(west, 10),
    ];
    const vs = coords.map((c, j) => createVertex(asVertexId(`v-${i}-${j}`), c));
    vertices.push(...vs);
    const ring = createTerritoryRing(
      asRingId(`r-${i}`),
      vs.map((v) => v.id),
    );
    features.push(
      createLeafFeature(
        asFeatureId(`c${i}`),
        createBasicAttributes(`c${i}`, 0, 1),
        COLOR,
        createShape([ring]),
        { parentId: asFeatureId('agg') },
      ),
    );
  }
  const forest = buildForest(features);
  return resolveFeatureArea(forest, createVertexStore(vertices), asFeatureId('agg'));
}

describe('B260: 集約地物の形は下位領域の並び順で割れない', () => {
  it('遠い子が先に並ぶ記録でも、つながる土地は 1 片になる', () => {
    const res = resolveChain([0, 7, 1, 6, 2, 5, 3, 4]);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.area).toHaveLength(1);
    const lons = res.area[0]![0]!.map((c) => c.lon);
    expect(Math.max(...lons) - Math.min(...lons)).toBeCloseTo(279.5, 6);
  });

  it('並びを逆にしても片数と幅は変わらない', () => {
    const forward = resolveChain([0, 1, 2, 3, 4, 5, 6, 7]);
    const reversed = resolveChain([7, 6, 5, 4, 3, 2, 1, 0]);
    expect(forward.status).toBe('ok');
    expect(reversed.status).toBe('ok');
    if (forward.status !== 'ok' || reversed.status !== 'ok') return;
    expect(reversed.area).toHaveLength(forward.area.length);
    const width = (area: typeof forward.area) => {
      const lons = area.flatMap((piece) => piece[0]!.map((c) => c.lon));
      return Math.max(...lons) - Math.min(...lons);
    };
    expect(width(reversed.area)).toBeCloseTo(width(forward.area), 6);
  });
});

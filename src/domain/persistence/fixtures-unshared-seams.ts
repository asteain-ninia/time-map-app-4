// 境の継ぎ目の検査（`consistency-seams.ts`）に渡す、乱数で作った材料。検査だけが使う。

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import { history, leafTile, rng, type EntrySpec } from '../deletion/fixtures';
import { createLeafFeature, createLineFeature, type Feature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, type Vertex } from '../vertex';
import type { FeatureHistory } from './serialize';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

/**
 * シード値から生成するテストデータ。粗い升目に四角を置くので、角が隣の角と同じ座標・隣の辺の途中・離れた
 * 所のいずれにも来る。次の形を混ぜる: 隣と頂点を共有する角と共有しない角、辺の途中に足した頂点、歴史の錨ごとに違う
 * 名前、終了年のある歴史の錨、開始年の順に並んでいない歴史、同じ地物の歴史が 2 本ある記録、経度 180 をまたぐ四角、
 * 極端に長い辺、線情報。`large` を真にすると地物と歴史の錨を増やす（検出の区切りが何度も入る大きさ）。
 */
export function randomSeamHistories(seed: number, large = false): FeatureHistory[] {
  const next = rng(seed);
  const int = (n: number): number => Math.floor(next() * n);
  const base = seed % 3 === 0 ? 176 : 0;
  const spread = large ? 8 : 3;
  const made: { vertices: Vertex[] }[] = [];
  const histories: FeatureHistory[] = [];

  const areaCount = large ? 24 + int(8) : 2 + int(4);
  for (let n = 0; n < areaCount; n += 1) {
    const id = `a${String(n)}`;
    const specs = Array.from({ length: 1 + int(large ? 8 : 5) }, (_, k): EntrySpec => {
      const year = int(12);
      const tile = leafTile(
        id, base + int(spread) * 2, int(spread) * 2, 2 + int(2) * 2, 2 + int(2) * 2, undefined,
        next() < 0.4 ? made : [],
      );
      const vertices = [...tile.vertices];
      // 辺の途中の頂点。隣の角と同じ座標になることも、隣の辺の途中に乗ることもある。
      if (next() < 0.3) {
        const at = int(vertices.length);
        const a = vertices[at]!.coordinate;
        const b = vertices[(at + 1) % vertices.length]!.coordinate;
        vertices.splice(at + 1, 0, createVertex(
          asVertexId(`m-${id}-${String(k)}`), createCoordinate((a.lon + b.lon) / 2, (a.lat + b.lat) / 2),
        ));
      }
      made.push({ vertices });
      const feature = createLeafFeature(
        asFeatureId(id), createBasicAttributes(`${id}@${String(k)}`, 0, 1), COLOR,
        createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
      );
      return { year, ...(next() < 0.3 ? { end: year + 1 + int(4) } : {}), features: [feature], vertices };
    });
    if (next() < 0.8) specs.sort((p, q) => p.year - q.year);
    histories.push(history(id, specs));
    if (next() < 0.1) histories.push(history(id, specs.slice(0, 1)));
  }

  // 升目 4096 個分より広い範囲にまたがる辺を持つ四角（緯度が世界を外れた古い記録の形）。
  if (next() < 0.2) {
    const tall = leafTile('tall', base + 2, -10_000_000, 2, 20_000_000);
    histories.push(history('tall', [{ year: int(12), features: [tall.feature], vertices: tall.vertices }]));
  }

  const lineCount = int(4);
  const lineVertices: Vertex[] = [];
  for (let n = 0; n < lineCount; n += 1) {
    const id = `l${String(n)}`;
    const vertices = Array.from({ length: 2 + int(3) }, (_, k): Vertex => {
      const at = createCoordinate(base + int(spread) * 2, int(spread) * 2);
      const known = lineVertices.find((v) => v.coordinate.lon === at.lon && v.coordinate.lat === at.lat);
      return known !== undefined && next() < 0.5 ? known : createVertex(asVertexId(`v-${id}-${String(k)}`), at);
    });
    lineVertices.push(...vertices);
    const feature: Feature = createLineFeature(
      asFeatureId(id), createBasicAttributes(`line-${id}`, 0, 1), pointLineColorOf(COLOR), vertices.map((v) => v.id),
    );
    const year = int(12);
    histories.push(history(id, [{
      year, ...(next() < 0.3 ? { end: year + 1 + int(6) } : {}), features: [feature], vertices: [...new Set(vertices)],
    }]));
  }
  return histories;
}

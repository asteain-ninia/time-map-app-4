// 整合性の検査に渡すテストデータ。すべての地物が自分の歴史の錨を持つ形で書く。

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { shareCorners } from '../deletion/fixtures';
import {
  createAggregateFeature,
  createLeafFeature,
  type AggregateFeature,
  type Feature,
  type LeafFeature,
  type OptionalAreaFields,
} from '../feature';
import { b191Root } from '../hierarchy/fixtures-b191';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { checkConsistency } from './consistency';
import type { DomainProject, FeatureHistory } from './serialize';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

/** 報告を「種類:細目@年:地物」の文字列にする（並びは報告の順のまま）。 */
export function issues(project: DomainProject): string[] {
  return checkConsistency(project, calendar).inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}@${i.atTime === undefined ? '' : String(i.atTime.year)}:${i.featureIds.map(String).join(',')}`,
  );
}

/**
 * 左下 (x, y)・一辺 10 の四角の面と、その頂点。頂点の id は地物の id を頭に付ける。`shareWith` の四角と同じ座標の角は
 * その頂点を使う（隣と共有頂点でつなぐ）。
 */
export function square(
  id: string,
  x: number,
  y: number,
  optional: OptionalAreaFields = {},
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): { feature: LeafFeature; vertices: Vertex[] } {
  return area(id, [[x, y], [x + 10, y], [x + 10, y + 10], [x, y + 10]], optional, shareWith);
}

/** 面情報 `id`。`corners` は外周の［経度, 緯度］。 */
export function area(
  id: string,
  corners: readonly (readonly [number, number])[],
  optional: OptionalAreaFields = {},
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): { feature: LeafFeature; vertices: Vertex[] } {
  const vertices = shareCorners(
    corners.map(([lon, lat], i) => createVertex(asVertexId(`${id}${String(i)}`), { lon, lat })),
    shareWith,
  );
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 1000, 1000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    optional,
  );
  return { feature, vertices };
}

export function aggregate(id: string, optional: OptionalAreaFields = {}): AggregateFeature {
  return createAggregateFeature(asFeatureId(id), createBasicAttributes(id, 1000, 1000), COLOR, optional);
}

/** 自分の歴史の錨。`spans` は［始まり, 終わり］の組で、錨ごとに中身を変えられる。 */
export function history(owner: string, spans: readonly (readonly [number, number | null, Feature, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: spans.map(([start, end, feature, vertices]) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(start)}`), { features: [feature], vertices: createVertexStore(vertices) }),
          timePointYear(start),
          end === null ? null : timePointYear(end),
        ),
      ),
    },
  };
}

export function project(histories: readonly FeatureHistory[]): DomainProject {
  return { ...b191Root(), histories };
}

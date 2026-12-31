// U24 test fixtures — minimal builders for features / vertices / coordinates so
// the tests read as "input state → operation → expected" (NFR 5.8). Kept tiny and
// local to the editing unit's tests; not part of the public API.

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  type Feature,
  type LeafFeature,
  type LineFeature,
  type PointFeature,
} from '../feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type RingId, type VertexId } from '../ids';
import { history as historyOf, shareCorners } from '../deletion/fixtures';
import { resolveAt } from '../anchor-series';
import { CAL } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing, createHoleRing, type Ring } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';

export const fid = (s: string): FeatureId => asFeatureId(s);
export const vid = (s: string): VertexId => asVertexId(s);
export const rid = (s: string): RingId => asRingId(s);
export const coord = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);

const ATTRS = createBasicAttributes('test', 0, 100);
const COLOR = createColorInfo(true, '#111', '#222', '#333');

export function store(...pairs: ReadonlyArray<[string, number, number]>): VertexStore {
  return createVertexStore(pairs.map(([id, lon, lat]) => createVertex(vid(id), coord(lon, lat))));
}

export function point(id: string, vertexId: string): PointFeature {
  return createPointFeature(fid(id), ATTRS, pointLineColorOf(COLOR), vid(vertexId));
}

export function line(id: string, vertexIds: readonly string[]): LineFeature {
  return createLineFeature(fid(id), ATTRS, pointLineColorOf(COLOR), vertexIds.map(vid));
}

export function territory(id: string, vertexIds: readonly string[], parent?: string): Ring {
  return parent === undefined
    ? createTerritoryRing(rid(id), vertexIds.map(vid))
    : createTerritoryRing(rid(id), vertexIds.map(vid), rid(parent));
}

export function hole(id: string, vertexIds: readonly string[], parent: string): Ring {
  return createHoleRing(rid(id), vertexIds.map(vid), rid(parent));
}

export function leaf(id: string, rings: readonly Ring[]): LeafFeature {
  return createLeafFeature(fid(id), ATTRS, COLOR, createShape(rings));
}

/** 経度 `ox` から 10 度角の四角（緯度 0〜10）。`shareWith` の四角と同じ座標の角は、その頂点を使う（隣と共有頂点でつなぐ）。 */
export function square(
  id: string,
  ox: number,
  parentId?: string,
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [ox, 0],
    [ox + 10, 0],
    [ox + 10, 10],
    [ox, 10],
  ];
  const vertices = shareCorners(
    corners.map((c, i) => createVertex(asVertexId(`${id}-v${i}`), { lon: c[0]!, lat: c[1]! })),
    shareWith,
  );
  const ring = createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1'),
    createShape([ring]),
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
  return { feature, vertices };
}

/** 歴史の錨 1 本（`start` 年から `end` 年。null なら終わりなし）の履歴。 */
export const history = (
  id: string,
  features: readonly Feature[],
  vertices: readonly Vertex[],
  start: number,
  end: number | null,
): FeatureHistory => historyOf(id, [{ year: start, end, features, vertices }]);

/** `year` の切り口（錨を引いて、その年に居る地物）。 */
export function featuresAtYear(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

export function verticesAtYear(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

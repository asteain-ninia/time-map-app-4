// 元データ（GeoJSON）から、見本の定義が名指しした地物を取り出す。
//
// 取り出すだけで、座標はまだ連続の枠にも目盛りにも揃えない（build.ts の仕事）。GeoJSON のリングは
// 最後に先頭の点を繰り返すので、ここで落とす（アプリのリングは暗に閉じている。geometry/types.ts）。

import type { SamplePart } from './definition';

export interface GeoJsonFeature {
  readonly type: 'Feature';
  readonly properties: Readonly<Record<string, unknown>> | null;
  readonly geometry: GeoJsonGeometry | null;
}

export type GeoJsonGeometry =
  | { readonly type: 'Point'; readonly coordinates: readonly number[] }
  | { readonly type: 'Polygon'; readonly coordinates: readonly (readonly (readonly number[])[])[] }
  | { readonly type: 'MultiPolygon'; readonly coordinates: readonly (readonly (readonly (readonly number[])[])[])[] }
  | { readonly type: string; readonly coordinates?: unknown };

export interface GeoJsonCollection {
  readonly type: 'FeatureCollection';
  readonly features: readonly GeoJsonFeature[];
}

/** 経度・緯度の組のリング（閉じる点は無い）。 */
export type LonLatRing = readonly (readonly [number, number])[];
/** 外周 1 本と穴の列。 */
export type LonLatPolygon = readonly LonLatRing[];

export function parseCollection(text: string, label: string): GeoJsonCollection {
  const v: unknown = JSON.parse(text);
  if (
    typeof v !== 'object' ||
    v === null ||
    (v as { type?: unknown }).type !== 'FeatureCollection' ||
    !Array.isArray((v as { features?: unknown }).features)
  ) {
    throw new Error(`${label} は GeoJSON の FeatureCollection ではない`);
  }
  return v as GeoJsonCollection;
}

function matches(props: Readonly<Record<string, unknown>> | null, where: SamplePart['where']): boolean {
  if (props === null) return false;
  return Object.entries(where).every(([k, want]) => {
    const got = props[k];
    const wants = Array.isArray(want) ? want : [want];
    return wants.some((w) => w === got);
  });
}

/** 定義の 1 つの元に当たる地物。1 つも無ければ例外。 */
export function selectFeatures(collection: GeoJsonCollection, part: SamplePart): GeoJsonFeature[] {
  const hit = collection.features.filter((f) => matches(f.properties, part.where));
  if (hit.length === 0) {
    throw new Error(`元 ${part.source} に ${JSON.stringify(part.where)} に当たる地物が無い`);
  }
  return hit;
}

function toRing(raw: readonly (readonly number[])[], label: string): LonLatRing {
  const pts = raw.map((c) => {
    const [lon, lat] = c;
    if (typeof lon !== 'number' || typeof lat !== 'number') throw new Error(`${label}: 座標が数でない`);
    return [lon, lat] as const;
  });
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (first !== undefined && last !== undefined && first[0] === last[0] && first[1] === last[1]) pts.pop();
  return pts;
}

/** 面の地物を、多角形（外周＋穴）の列にする。面でなければ例外。 */
export function polygonsOf(feature: GeoJsonFeature, label: string): LonLatPolygon[] {
  const g = feature.geometry;
  if (g === null) throw new Error(`${label}: 形が無い`);
  if (g.type === 'Polygon') {
    const coords = g.coordinates as readonly (readonly (readonly number[])[])[];
    return [coords.map((r) => toRing(r, label))];
  }
  if (g.type === 'MultiPolygon') {
    const coords = g.coordinates as readonly (readonly (readonly (readonly number[])[])[])[];
    return coords.map((p) => p.map((r) => toRing(r, label)));
  }
  throw new Error(`${label}: 面ではない（${g.type}）`);
}

/** 線の地物を、部品（経度・緯度の列）の列にする。線でなければ例外。 */
export function linesOf(feature: GeoJsonFeature, label: string): LonLatRing[] {
  const g = feature.geometry;
  if (g === null) throw new Error(`${label}: 形が無い`);
  const toPath = (raw: readonly (readonly number[])[]): LonLatRing =>
    raw.map((c) => {
      const [lon, lat] = c;
      if (typeof lon !== 'number' || typeof lat !== 'number') throw new Error(`${label}: 座標が数でない`);
      return [lon, lat] as const;
    });
  if (g.type === 'LineString') return [toPath(g.coordinates as readonly (readonly number[])[])];
  if (g.type === 'MultiLineString') return (g.coordinates as readonly (readonly (readonly number[])[])[]).map(toPath);
  throw new Error(`${label}: 線ではない（${g.type}）`);
}

/** 点の地物の経度・緯度。点でなければ例外。 */
export function pointOf(feature: GeoJsonFeature, label: string): readonly [number, number] {
  const g = feature.geometry;
  if (g === null || g.type !== 'Point') throw new Error(`${label}: 点ではない`);
  const [lon, lat] = g.coordinates as readonly number[];
  if (typeof lon !== 'number' || typeof lat !== 'number') throw new Error(`${label}: 座標が数でない`);
  return [lon, lat];
}

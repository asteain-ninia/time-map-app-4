// 同じフォルダの polygon-clipping.js の型。
export type Pair = [number, number];
export type Ring = Pair[];
export type Polygon = Ring[];
export type MultiPolygon = Polygon[];
type Geom = Polygon | MultiPolygon;

declare const polygonClipping: {
  union(geom: Geom, ...geoms: Geom[]): MultiPolygon;
  intersection(geom: Geom, ...geoms: Geom[]): MultiPolygon;
  xor(geom: Geom, ...geoms: Geom[]): MultiPolygon;
  difference(subjectGeom: Geom, ...clipGeoms: Geom[]): MultiPolygon;
};
export default polygonClipping;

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
  differenceAndIntersection(
    subjectGeom: Geom,
    clipGeom: Geom,
  ): {
    diff: { ok: true; geom: MultiPolygon } | { ok: false; geom: null };
    inter: { ok: true; geom: MultiPolygon } | { ok: false; geom: null };
  };
};
export default polygonClipping;

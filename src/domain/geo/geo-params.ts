// Geodesic parameters injected from project settings (FR-109, 技術方針 §2.9).
//
// Every public geo function takes its scale from this object — the module holds
// NO hidden constants for the planet's size or shape (AC-5). Bundling the two
// values into one parameter object (like the calendar settings object) prevents
// argument-order mix-ups at the call site (spec §2.1, 教訓 5.33/5.34).

export interface GeoParams {
  /** Length of the equator (latitude 0) once around the map, in km. */
  readonly equatorKm: number;
  /**
   * Flattening f (dimensionless): the planet is the ellipsoid of revolution whose
   * polar radius is (1 − f) times the equatorial radius. f = 0 is a true sphere.
   */
  readonly flattening: number;
}

export function createGeoParams(equatorKm: number, flattening: number): GeoParams {
  return { equatorKm, flattening };
}

// --- Derived body (single helper — every measure shares it) -----------------
//
// 教訓 5.30 / "single source of truth": the radii of the body are derived in
// exactly one place so distance / length / area cannot drift apart. Do not
// recompute them ad hoc in the consumers.

const TWO_PI = 2 * Math.PI;

/** The ellipsoid of revolution the measures run on (a sphere when f = 0). */
export interface GeoBody {
  /** Equatorial radius a = equatorKm / (2π), km. */
  readonly equatorialRadiusKm: number;
  /** Polar radius b = a · (1 − f), km. */
  readonly polarRadiusKm: number;
  /** First eccentricity squared e² = f · (2 − f). 0 for a sphere. */
  readonly eccentricitySquared: number;
  /**
   * Polar-to-equatorial ratio δ = b / a = 1 − f. Kept separately because
   * e² = 1 − δ² rounds to exactly 1 once δ ≲ 1e-8, which would erase the
   * polar radius from every formula that reads it back out of e² (B337).
   */
  readonly polarRatio: number;
}

export function deriveBody(geoParams: GeoParams): GeoBody {
  const a = geoParams.equatorKm / TWO_PI;
  const f = geoParams.flattening;
  return {
    equatorialRadiusKm: a,
    polarRadiusKm: a * (1 - f),
    eccentricitySquared: f * (2 - f),
    polarRatio: 1 - f,
  };
}

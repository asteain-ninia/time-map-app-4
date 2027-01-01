import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import {
  anyRingArb,
  continuousLonArb,
  representativeRingArb,
  seamLatArb,
} from './seam-arbitraries';
import {
  isRepresentativeRing,
  maxAdjacentLonGap,
  normalizeCoordinate,
  rewrapRing,
  unwrapRing,
  worldWrapReplicas,
} from './seam';

// Criterion 1: normalization always lands in the representative interval and is
// periodically congruent to the input.
describe('property: ±360° normalization', () => {
  it('always yields a longitude in [-180, +180)', () => {
    fc.assert(
      fc.property(continuousLonArb(), seamLatArb(), (lon, lat) => {
        const n = normalizeCoordinate(createCoordinate(lon, lat));
        expect(n.lon).toBeGreaterThanOrEqual(-180);
        expect(n.lon).toBeLessThan(180);
      }),
    );
  });

  it('differs from the input by an integer multiple of 360 (periodic congruence)', () => {
    fc.assert(
      fc.property(continuousLonArb(), (lon) => {
        const n = normalizeCoordinate(createCoordinate(lon, 0)).lon;
        const turns = (lon - n) / 360;
        expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-6);
      }),
    );
  });

  it('passes latitude through unchanged', () => {
    fc.assert(
      fc.property(continuousLonArb(), seamLatArb(), (lon, lat) => {
        // createCoordinate turns -0 into +0 (JSON round-trip identity), so the
        // expectation is the constructed coordinate's latitude, not the raw
        // generated number: normalization itself must not touch latitude.
        const c = createCoordinate(lon, lat);
        expect(normalizeCoordinate(c).lat).toBe(c.lat);
      }),
    );
  });
});

// Criterion 2: after unwrapping, adjacent longitude gaps are <= 180°.
//
// The spec's invariant is "adjacent gap < 180" for seam-CROSSING rings (a gap
// that exceeds 180 in representative space is reduced below 180 by unwrapping).
// The single unavoidable boundary is an *exactly antipodal* adjacent pair (e.g.
// a vertex at 0° next to one at ±180°): such a pair is 180° apart in EITHER
// unwinding direction, so no ±360° offset can shrink it below 180. The honest,
// achievable bound over arbitrary rings is therefore |Δ| <= 180, reached only
// at genuine antipodes — that exact 180 is the floor, not a defect.
//
// This is asserted as a *strict* `<= 180` with NO epsilon. The unwrap adds whole turns to the
// vertex's own longitude; only when that rounds a gap past 180 does it place the vertex at
// `previousUnwrapped + shortest delta` and pull it back until the *stored* gap honours the bound.
describe('property: ring continuation', () => {
  it('unwrapped adjacent longitude gaps are all <= 180 (exact bound; 180 only at antipodes)', () => {
    fc.assert(
      fc.property(anyRingArb(), (r) => {
        const u = unwrapRing(r);
        // <= 180 exactly: equality occurs only for an antipodal-adjacent pair,
        // which is the geometric floor, not a seam crossing left unresolved.
        expect(maxAdjacentLonGap(u)).toBeLessThanOrEqual(180);
      }),
    );
  });

  // Determinism policy (test-setup.ts: a suite that gates an acceptance check must
  // be reproducible from the single pinned seed). We deliberately do NOT brute-force
  // many { seed, numRuns } overrides here: per-test seed overrides violate the
  // single-source seed policy and, worse, would only paper over a defect that must
  // be fixed in the unwrap itself. The near-antipodal float-spill class is instead
  // locked as deterministic, seed-independent unit cases below — these are the
  // exact rings an un-clamped running-sum unwrap would mis-round to
  // 180.00000000000003, and they hold for ANY seed because the clamp removes the
  // spill at its source.
  it('does not spill past 180 for the near-antipodal float-rounding counterexamples', () => {
    const counterexamples = [
      // shrunk fast-check counterexample (≈0, then -180, then 0):
      [
        createCoordinate(7.105427357601003e-14, 0),
        createCoordinate(-180, 0),
        createCoordinate(0, 0),
      ],
      // the review's canonical near-antipodal pair:
      [
        createCoordinate(0, 0),
        createCoordinate(-179.99999999999997, 0),
        createCoordinate(0, 0),
      ],
      // four-vertex variant from a second failing seed:
      [
        createCoordinate(0.038678127371284184, 0),
        createCoordinate(-180, 0),
        createCoordinate(0, 0),
        createCoordinate(0, 0),
      ],
    ];
    for (const ring of counterexamples) {
      expect(maxAdjacentLonGap(unwrapRing(ring))).toBeLessThanOrEqual(180);
    }
  });
});

// Criterion 3: round-trip invariance.
// Round-trip is exact for non-crossing rings but, for seam-crossing / multi-wind
// rings, unwrapping grows the longitude into a large continuous scalar whose
// fold-back is not bit-exact (e.g. -179.999999 - 1080 is not representable). The invariant
// therefore holds to within a quantization-scale tolerance, compared on the seam so +180/-180
// count as equal (R2: the round-trip never moves a vertex out of its quantization cell).
const SEAM_TOL = 1e-7;
function seamClose(a: number, b: number): boolean {
  const raw = a - b;
  return Math.abs(raw - Math.round(raw / 360) * 360) < SEAM_TOL;
}

describe('property: round-trip (unwrap -> identity -> rewrap)', () => {
  it('returns the representative form of the input vertex-for-vertex', () => {
    fc.assert(
      fc.property(anyRingArb(), (r) => {
        const normalized = rewrapRing(r);
        const back = rewrapRing(unwrapRing(normalized));
        expect(back).toHaveLength(normalized.length);
        normalized.forEach((c, i) => {
          expect(seamClose(back[i]!.lon, c.lon)).toBe(true);
          expect(back[i]!.lat).toBe(c.lat);
        });
      }),
    );
  });

  it('any ±360°-offset replica rewraps back to the representative form', () => {
    fc.assert(
      fc.property(representativeRingArb(), fc.integer({ min: -5, max: 5 }), (r, turns) => {
        const normalized = rewrapRing(r);
        const replicas = worldWrapReplicas(normalized, [turns]);
        const back = rewrapRing(replicas[0]!.ring);
        normalized.forEach((c, i) => {
          expect(seamClose(back[i]!.lon, c.lon)).toBe(true);
          expect(back[i]!.lat).toBe(c.lat);
        });
      }),
    );
  });
});

// Criterion 4 & 5: replicas keep every piece and all rewrap into range.
describe('property: world-wrap replicas', () => {
  it('every replica rewraps into the representative interval (no piece dropped)', () => {
    fc.assert(
      fc.property(anyRingArb(), (r) => {
        const replicas = worldWrapReplicas(rewrapRing(r), [-1, 0, 1]);
        expect(replicas).toHaveLength(3);
        for (const replica of replicas) {
          expect(isRepresentativeRing(rewrapRing(replica.ring))).toBe(true);
        }
      }),
    );
  });
});

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { createGeoParams } from '../geo/geo-params';
import {
  equirectangularDistanceKm,
  greatCircleDistanceKm,
} from '../geo/geodesy';
import { measureSurveyPair } from './measure';

const GEO = createGeoParams(40075, 0.0034);

describe('measureSurveyPair (FR-14, delegates to U04)', () => {
  it('returns both distances equal to U04 (no re-implemented formula, AC-1)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -179, max: 179, noNaN: true }),
        fc.double({ min: -85, max: 85, noNaN: true }),
        fc.double({ min: -179, max: 179, noNaN: true }),
        fc.double({ min: -85, max: 85, noNaN: true }),
        (lonA, latA, lonB, latB) => {
          const a = { lon: lonA, lat: latA };
          const b = { lon: lonB, lat: latB };
          const m = measureSurveyPair(a, b, GEO);
          expect(m.equirectangularKm).toBe(equirectangularDistanceKm(a, b, GEO));
          expect(m.greatCircleKm).toBe(greatCircleDistanceKm(a, b, GEO));
        },
      ),
    );
  });
});

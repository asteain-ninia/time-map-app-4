// Non-finite coordinates must not cross the save→load boundary.
//
// The persistence boundary cannot carry non-finite numbers:
//   - JSON.stringify(Infinity | NaN)  ===  "null"   (JSON has no Inf/NaN)
//   - the Zod schema's finiteNumber (.finite()) then REJECTS null
//     → parseManifest returned the Invalid outcome (the WHOLE file failed to load).
//
// So if the domain value factories accepted non-finite numbers without a
// guard, a project containing one (reachable upstream via a divide-by-zero in a
// projection / drag computation, or a corrupted import) would not be
// round-trip-safe: it would either differ in memory (NaN !== NaN) or silently
// corrupt to null on save and then make the ENTIRE manifest un-loadable —
// total data loss for that project, with no targeted error.
//
// Therefore `createCoordinate` throws a RangeError on a non-finite scalar — the
// same fail-loud stance the downstream `quantizeCoordinate` takes — so the bad
// value can never be born, persisted, or silently differ from itself.
// `editing/move.ts#shift` routes through that same seam, so a non-finite delta
// also fails at birth.

import { describe, it } from 'vitest';

import { expect } from '../../test-support/fast-expect';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createPointFeature } from '../feature';
import { asAnchorId, asFeatureId, asVertexId } from '../ids';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';
import { moveVertexSet } from '../editing/move';
import {
  PARSE_OUTCOME,
  manifestToProject,
  parseManifest,
  projectsEqual,
  serialize,
  type DomainProject,
} from '../persistence';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const CAL = getCalendar('gregorian');
// 座標だけを検査する材料なので、色は正しい値でそろえる。
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

function projectWithCoord(lon: number, lat: number): DomainProject {
  const v = createVertex(asVertexId('v'), createCoordinate(lon, lat));
  const f = createPointFeature(asFeatureId('p'), createBasicAttributes('n', 0, 1), pointLineColorOf(COLOR), v.id);
  const anchor = createAnchor(asAnchorId('a'), createAnchorSnapshot([f], createVertexStore([v])));
  return {
    histories: [
      {
        featureId: asFeatureId('p'),
        series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], CAL),
      },
    ],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('non-finite coordinate save→load asymmetry (fixed: finite-guard at the seam)', () => {
  it('createCoordinate rejects a NaN scalar at construction (fail loud, not silent)', () => {
    expect(() => createCoordinate(NaN, 0)).toThrow(RangeError);
    expect(() => createCoordinate(0, NaN)).toThrow(RangeError);
  });

  it('createCoordinate rejects a ±Infinity scalar at construction', () => {
    expect(() => createCoordinate(Infinity, 0)).toThrow(RangeError);
    expect(() => createCoordinate(0, -Infinity)).toThrow(RangeError);
  });

  it('a move delta that drives a vertex non-finite fails loudly (shift routes through the seam)', () => {
    const v = createVertex(asVertexId('v'), createCoordinate(0, 0));
    const store = createVertexStore([v]);
    // An Infinity dLon (e.g. from an upstream divide-by-zero) must not silently
    // produce a poisoned vertex body.
    expect(() => moveVertexSet([v.id], store, { dLon: Infinity, dLat: 0 })).toThrow(RangeError);
    expect(() => moveVertexSet([v.id], store, { dLon: NaN, dLat: 0 })).toThrow(RangeError);
  });

  it('a project can never be built with a non-finite coordinate, so the save→load identity always holds', () => {
    // Construction is now impossible — the data-loss scenario is unreachable.
    expect(() => projectWithCoord(NaN, 0)).toThrow(RangeError);
    expect(() => projectWithCoord(Infinity, 0)).toThrow(RangeError);
  });

  it('a finite project still round-trips through the real JSON+Zod boundary (the identity)', () => {
    const p = projectWithCoord(123.456, -7.89);
    // real save (JSON) then load through the Zod parse boundary (R8) succeeds and
    // reconstructs the identical project — the data-loss path is gone for finite
    // coords and unreachable for non-finite ones (they cannot be constructed).
    const json = JSON.parse(JSON.stringify(serialize(p))) as unknown;
    const parsed = parseManifest(json);
    expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
    if (parsed.outcome === PARSE_OUTCOME.Ok) {
      expect(projectsEqual(p, manifestToProject(parsed.manifest))).toBe(true);
    }
  });
});

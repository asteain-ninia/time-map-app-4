import { describe, expect, it } from 'vitest';

import { ADD_TOOL_KIND, placeVertex, startSession } from '../add/session';
import { confirmShape, CONFIRM_STATUS, SHAPE_REJECT } from '../add/shape-draft';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { history } from '../deletion/fixtures';
import { checkDrillable, DRILL_REJECT } from '../drill/drill-geometry';
import { squareLeaf } from '../drill/fixtures';
import { createLeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency, checkRepairConsistency, type DomainProject } from '../persistence';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import { checkBeforeSave } from '../persistence/pre-save';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex } from '../vertex';
import { checkMultiPolygonInvariants, INVARIANT_VIOLATION } from './invariants';
import { ringSelfCrossingCount, ringSelfIntersects } from './predicates';
import { firstRingFlaw, ringFlaws } from './ring-flaws';
import { quantizeCoordinate } from './quantize';
import { foldedCoordinate } from '../geo/seam';

const touching = [
  { lon: -0.0384722, lat: -0.3224139 },
  { lon: 1.583043, lat: 0.7735907 },
  { lon: 2.1310453, lat: -0.0371669 },
  { lon: 0.7722854, lat: 0.2255884 },
  { lon: 0.5095301, lat: -1.1331715 },
];
const inward = touching.map((p, i) => i === 3 ? { ...p, lon: 0.7722855 } : p);
const legacy = touching.map((p, i) => i === 3 ? { ...p, lon: 0.77228541 } : p);
const add = (points: typeof touching) => confirmShape(points.reduce(
  (session, p) => placeVertex(session, p),
  startSession(ADD_TOOL_KIND.Face),
));
function project(points: typeof touching): DomainProject {
  const vertices = points.map((p, i) => createVertex(asVertexId(`v-${i}`), p));
  const feature = createLeafFeature(asFeatureId('A'), createBasicAttributes('国A', 0, 1),
    createColorInfo(true, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId('r'), vertices.map(v => v.id))]));
  return {
    histories: [history('A', [{ year: 1200, features: [feature], vertices }])],
    settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('B643: 自輪の斜めの辺の途中に頂点が触れる', () => {
  it('2 組の接触を数え、巡回・逆順でも変わらない', () => {
    for (let i = 0; i < touching.length; i += 1) {
      const ring = [...touching.slice(i), ...touching.slice(0, i)];
      for (const points of [ring, [...ring].reverse()]) {
        expect(ringSelfIntersects(points)).toBe(true);
        expect(ringSelfCrossingCount(points)).toBe(2);
      }
    }
  });

  it('隣接する斜めの辺の正しい細分や、1 目盛りだけ内側の角を拒まない', () => {
    const [a, b, c, d, e] = touching;
    expect(ringSelfIntersects([a!, d!, b!, c!, e!])).toBe(false);
    expect(ringSelfCrossingCount(inward)).toBe(0);
    expect(add(inward).status).toBe(CONFIRM_STATUS.Ok);
    expect(checkMultiPolygonInvariants([[inward]])).toEqual([]);
    expect(firstRingFlaw(inward)).toBeUndefined();
  });

  it('連続経度をそろえるときも保存座標が格子上なら整数で判定する', () => {
    const saved = touching.map(p => quantizeCoordinate(foldedCoordinate({ ...p, lon: p.lon + 179 })));
    const moved = touching.map(p => ({ ...p, lon: p.lon + 179 }));
    expect(ringSelfIntersects(moved, saved)).toBe(true);
    expect(ringSelfCrossingCount(moved, saved)).toBe(2);
    expect(firstRingFlaw(saved)).toBe('self-cross');
    expect(add(saved)).toMatchObject({ status: CONFIRM_STATUS.Rejected,
      rejection: { kind: SHAPE_REJECT.SelfIntersecting } });
  });

  it('格子外の古い頂点は丸めて無かった接触を作らない', () => {
    expect(ringSelfIntersects(legacy)).toBe(false);
    expect(ringSelfCrossingCount(legacy)).toBe(0);
    expect(ringSelfIntersects(legacy.map(quantizeCoordinate))).toBe(true);
    const legacyThin = [{ lon: 0, lat: 0 }, { lon: 0.1, lat: 0.30000004 }, { lon: 0.3, lat: 0.9 }];
    expect(ringFlaws(legacyThin)).toEqual({ zeroLength: 0, collinear: 0, crossings: 0 });
    expect(firstRingFlaw(legacyThin)).toBeUndefined();
  });

  it('面追加の確定を止める', () => {
    expect(add(touching)).toMatchObject({ status: CONFIRM_STATUS.Rejected,
      rejection: { kind: SHAPE_REJECT.SelfIntersecting } });
  });

  it('穴あけの自己交差として拒否する', () => {
    const { feature, store } = squareLeaf('target', [{ lon: -10, lat: -10 }, { lon: 10, lat: -10 }, { lon: 10, lat: 10 }, { lon: -10, lat: 10 }]);
    expect(checkDrillable(feature, store, touching)).toMatchObject({ reason: DRILL_REJECT.SelfIntersecting });
  });

  it('演算結果の検査も止め、傷の有無と数が一致する', () => {
    expect(checkMultiPolygonInvariants([[touching]])).toEqual([
      { kind: INVARIANT_VIOLATION.SelfIntersection, polygonIndex: 0, ringIndex: 0 },
    ]);
    expect(ringFlaws(touching)).toEqual({ zeroLength: 0, collinear: 0, crossings: 2 });
    expect(firstRingFlaw(touching)).toBe('self-cross');
  });

  it('読込の知らせは名前・輪・年だけを増やし、修復や保存を妨げない', () => {
    const p = project(touching);
    const snapshot = JSON.stringify(p);
    expect(checkConsistency(p, CAL)).toEqual({ ok: true, inconsistencies: [], notices: [{
      kind: 'broken-territory-ring', featureIds: ['A'], featureNames: ['国A'],
      ringId: 'r', atTime: timePointYear(1200), detail: 'self-cross',
    }] });
    expect(checkRepairConsistency(p, CAL)).toEqual({ ok: true, inconsistencies: [] });
    expect(checkBeforeSave(p, CAL)).toEqual([]);
    expect(JSON.stringify(p)).toBe(snapshot);
    expect(checkConsistency(project(inward), CAL)).toEqual({ ok: true, inconsistencies: [] });
  });
});

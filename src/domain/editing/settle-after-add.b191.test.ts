// B191: 上位領域の記録が途切れて再び現れる形（[1000, 1500) と [1600, 終わりなし]）の中に、1100 年に
// 下位領域を描いたときの、下位領域の錨。
//
// 下位領域の錨は 1100 年の 1 本で、所属は P のまま。上位領域の居ない [1500, 1600) は、読む側で最上位と読む。
//
// 所有者の答え（2026-12-10）は「上位領域が存在しない年は、読む側で最上位と読む。錨は増やさない」。前は追加の
// 確定の後始末が [1500, 1600) だけ所属を外し、錨が 1100・1500・1600 の 3 本になっていた（段階 B191-3 でやめた）。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { FEATURE_KIND, createLeafFeature, isDirectDomainLeaf, type Feature, type LeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../persistence/index';
import { effectiveParentId } from '../hierarchy/effective-parent';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { settleParentAfterAdd } from './settle-after-add';
import { childIdsIn } from '../hierarchy/fixtures-existence';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number): TimePoint => timePointYear(y);
const P = asFeatureId('P');
const C = asFeatureId('C');

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

function face(id: string, corners: readonly (readonly [string, number, number])[], parent?: FeatureId): Face {
  const vertices = corners.map(([vid, lon, lat]) => createVertex(asVertexId(vid), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 1000, 1000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: parent },
  );
  return { feature, vertices };
}

function history(owner: string, f: Face, spans: readonly (readonly [number, number | null])[]): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: spans.map(([start, end]) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(start)}`), {
            features: [f.feature],
            vertices: createVertexStore(f.vertices),
          }),
          Y(start),
          end === null ? null : Y(end),
        ),
      ),
    },
  };
}

/** P は (0,0)-(40,40)、[1000, 1500) と [1600, 終わりなし]。C は中の 10×10、1100 年から終わりなし、P の下。 */
function drawn(): DomainProject {
  const p = face('P', [['p0', 0, 0], ['p1', 40, 0], ['p2', 40, 40], ['p3', 0, 40]]);
  const c = face('C', [['c0', 10, 10], ['c1', 20, 10], ['c2', 20, 20], ['c3', 10, 20]], P);
  return {
    histories: [history('P', p, [[1000, 1500], [1600, null]]), history('C', c, [[1100, null]])],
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

const at = (root: DomainProject, year: number): readonly Feature[] => effectiveStateAt(root, Y(year), calendar).features;
const parentAt = (root: DomainProject, year: number) => at(root, year).find((f) => f.id === C)?.parentId;
const startsOf = (root: DomainProject, id: FeatureId): readonly number[] =>
  root.histories.find((h) => h.featureId === id)!.series.entries.map((e) => e.start.year);
const problems = (root: DomainProject): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

describe('途切れて再び現れる上位領域の中に下位領域を描く（B191）', () => {
  it('下位領域の錨は 1100 年の 1 本。1550 年は最上位と読み、1650 年は P の下。直轄領は 2 本。読み込みの検査は何も言わない', () => {
    const next = settleParentAfterAdd(drawn(), C, Y(1100), calendar);

    expect(startsOf(next, C)).toEqual([1100]);
    // 記録の所属は、上位領域の居ない年も P のまま。
    expect(parentAt(next, 1550)).toBe(P);
    // 読む側（その年の実効の上位領域）は、1550 年だけ最上位。
    const effectiveAt = (year: number) => {
      const slice = at(next, year);
      const c = slice.find((f) => f.id === C)!;
      return effectiveParentId(c, new Set(slice.map((f) => f.id)));
    };
    expect(effectiveAt(1200)).toBe(P);
    expect(effectiveAt(1550)).toBeUndefined();
    expect(effectiveAt(1650)).toBe(P);
    // 下位領域は上位領域の居ない年にも居て、形は変わらない。
    const shapeAt = (year: number) => {
      const state = effectiveStateAt(next, Y(year), calendar);
      const c = state.features.find((f) => f.id === C);
      if (c?.kind !== 'leaf') return undefined;
      return c.shape.rings.map((r) => r.vertexIds.map((v) => state.store.byId.get(v)?.coordinate));
    };
    expect(shapeAt(1200)).toBeDefined();
    expect(shapeAt(1550)).toEqual(shapeAt(1200));
    expect(shapeAt(1650)).toEqual(shapeAt(1200));
    const dd = next.histories.find((h) => h.series.entries.some((e) => e.anchor.snapshot.features.some(isDirectDomainLeaf)));
    // 直轄領は上位領域が存在する 2 つの区間に 1 本ずつ置かれる。上位領域そのものが存在しない区間には
    // 存在しない（計画の D7）。
    expect(existenceIntervals(existenceIndexOf(next.histories, calendar), dd!.featureId).map((i) => [i.start.year, i.end?.year ?? null])).toEqual([
      [1100, 1500],
      [1600, null],
    ]);
    // 描く前から終了していた上位領域の土地が、終了後に現れないように、記録も上位領域の終了時点で終える。
    expect(dd?.series.entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([
      [1100, 1500],
      [1600, null],
    ]);
    // 上位領域が戻る 1600 年から、C はその下位領域に数えられる。
    expect(at(next, 1650).find((f) => f.id === P)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(childIdsIn(at(next, 1650), P)).toContain(C);
    expect(problems(next)).toEqual([]);
  });
});

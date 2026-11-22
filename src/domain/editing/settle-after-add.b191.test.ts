// B191: 上位領域の記録が途切れて再び現れる形（[1000, 1500) と [1600, 終わりなし]）の中に、1100 年に
// 下位領域を描いたときの、下位領域の錨。
//
// いまの動き: 追加の確定の後始末（`settleParentAfterAdd` の手順 5、`detachWhereParentAbsent`）が、
// 上位領域の居ない [1500, 1600) だけ下位領域の所属を外すので、下位領域の錨は 1100・1500・1600 の 3 本に
// なる（P の下 → 最上位 → P の下）。
//
// 3 本は余分な写しではなく、所属の 3 つの状態の記録そのもの: 所属（`parentId`）は地物の錨の中に書くので、
// 錨を 1 本にすると 1550 年にも「P の下」と読め、読み込みの検査が「上位領域が居ない」と言う（下の 2 本目）。
// 減らすには「上位領域の居ない年の所属は、読む側で最上位と読む」へ扱いごと変える必要があり、所有者の
// 判断を待っている（`docs/現状.md` の B191）。ここは今の動きと、その根拠を固定する。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, isDirectDomainLeaf, type Feature, type LeafFeature } from '../feature';
import { createGeoParams } from '../geo/geo-params';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../persistence/index';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { settleParentAfterAdd } from './settle-after-add';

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
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

const at = (root: DomainProject, year: number): readonly Feature[] => effectiveStateAt(root, Y(year), calendar).features;
const parentAt = (root: DomainProject, year: number) => at(root, year).find((f) => f.id === C)?.parentId;
const startsOf = (root: DomainProject, id: FeatureId): readonly number[] =>
  root.histories.find((h) => h.featureId === id)!.series.entries.map((e) => e.start.year);
const problems = (root: DomainProject): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

describe('途切れて再び現れる上位領域の中に下位領域を描く（B191）', () => {
  it('いまの動き: 下位領域の錨は 1100・1500・1600 の 3 本で、姿は正しく、読み込みの検査は何も言わない', () => {
    const next = settleParentAfterAdd(drawn(), C, Y(1100), calendar);

    expect(startsOf(next, C)).toEqual([1100, 1500, 1600]);
    expect(parentAt(next, 1200)).toBe(P);
    expect(parentAt(next, 1550)).toBeUndefined();
    expect(parentAt(next, 1650)).toBe(P);
    // 下位領域は上位領域の居ない年にも居て、形は変わらない（所属だけが変わる）。
    const shapeAt = (year: number) => {
      const state = effectiveStateAt(next, Y(year), calendar);
      const c = state.features.find((f) => f.id === C);
      if (c?.kind !== 'leaf') return undefined;
      return c.shape.rings.map((r) => r.vertexIds.map((v) => state.store.byId.get(v)?.coordinate));
    };
    expect(shapeAt(1200)).toBeDefined();
    expect(shapeAt(1550)).toEqual(shapeAt(1200));
    expect(shapeAt(1650)).toEqual(shapeAt(1200));
    // 直轄領は上位領域の居る 2 つの区間に 1 本ずつ（上位領域そのものが居ない区間には作れない）。
    const dd = next.histories.find((h) => h.series.entries.some((e) => e.anchor.snapshot.features.some(isDirectDomainLeaf)));
    expect(dd?.series.entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([
      [1100, 1500],
      [1600, null],
    ]);
    expect(problems(next)).toEqual([]);
  });

  it('根拠: 所属を外した 2 本を「P の下」に戻すと（＝錨 1 本と同じ中身）、読み込みの検査が上位領域が居ないと言う', () => {
    const next = settleParentAfterAdd(drawn(), C, Y(1100), calendar);
    const withP = at(next, 1200).find((f) => f.id === C)!;
    const single: DomainProject = {
      ...next,
      histories: next.histories.map((h) =>
        h.featureId !== C
          ? h
          : {
              featureId: C,
              series: {
                entries: h.series.entries.map((e) =>
                  createAnchorEntry(
                    createAnchor(e.anchor.id, { features: [withP], vertices: e.anchor.snapshot.vertices }),
                    e.start,
                    e.end,
                  ),
                ),
              },
            },
      ),
    };
    expect(parentAt(single, 1550)).toBe(P);
    expect(problems(single)).toEqual(['tree-topology:dangling-parent']);
  });
});

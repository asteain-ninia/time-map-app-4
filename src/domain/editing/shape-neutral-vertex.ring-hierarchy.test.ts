// B383: 切り口がより新しい年の、外周に接する穴の辺にだけ入ると、目盛りに丸めた分だけ穴が
// 外周からはみ出して領土リングの検査に違反する。壊れる歴史の錨には入れず、その年は T 字を残す。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, FEATURE_KIND } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { validateRingHierarchy } from '../ring-hierarchy';
import { getCalendar } from '../time/calendar';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { insertCollinearVertex } from './shape-neutral-vertex';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const v = (id: string, lon: number, lat: number): Vertex =>
  createVertex(asVertexId(id), createCoordinate(lon, lat));

const s1 = v('s1', 0, 0);
const s2 = v('s2', 3, 1);
// 辺 s1–s2 の線（lat = lon / 3）より目盛り未満だけ外側（上）に丸まった切り口。
const m = v('m', 2, 0.6666667);

function hist(
  id: string,
  records: readonly {
    readonly start: number;
    readonly rings: readonly (readonly Vertex[])[];
  }[],
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: records.map(({ start, rings }) => {
        const vertices = [...new Map(rings.flat().map((x) => [x.id, x])).values()];
        const shape = createShape(
          rings.map((ring, i) =>
            i === 0
              ? createTerritoryRing(asRingId(`r-${id}-${String(start)}-0`), ring.map((c) => c.id))
              : createHoleRing(
                  asRingId(`r-${id}-${String(start)}-${String(i)}`),
                  ring.map((c) => c.id),
                  asRingId(`r-${id}-${String(start)}-0`),
                ),
          ),
        );
        const feature = createLeafFeature(
          asFeatureId(id),
          createBasicAttributes(id, 0, 9999),
          COLOR,
          shape,
        );
        return createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}-${String(start)}`),
            createAnchorSnapshot([feature], createVertexStore(vertices)),
          ),
          Y(start),
          null,
        );
      }),
    },
  };
}

describe('領土リングを壊す錨には頂点を入れない（B383）', () => {
  it('後の年の穴の辺にだけ入る切り口は、その錨を外してほかの年は縫う', () => {
    // A: 1000 年は s1–s2 を上辺に持つ単純な面。1500 年は外周の斜辺 p–q（s1–s2 の延長）に
    // 穴の辺 s1–s2 が接する形（入れる前は検査に通る）。
    const a = hist('A', [
      { start: 1000, rings: [[s1, s2, v('a2', 3, -4), v('a3', 0, -4)]] },
      {
        start: 1500,
        rings: [
          [v('p', -3, -1), v('q', 6, 2), v('a4', 6, -4), v('a5', -3, -4)],
          [s1, s2, v('h', 1.5, -2)],
        ],
      },
    ]);
    // K: s1–s2 を共有する隣（辺の上側）。
    const k = hist('K', [{ start: 1000, rings: [[s1, s2, v('k2', 3, 4), v('k3', 0, 4)]] }]);
    for (const h of [a, k]) {
      for (const e of h.series.entries) {
        const f = e.anchor.snapshot.features[0]!;
        if (f.kind !== FEATURE_KIND.Leaf) throw new Error('面情報でない');
        expect(validateRingHierarchy(f.shape, e.anchor.snapshot.vertices).valid).toBe(true);
      }
    }

    const r = insertCollinearVertex(
      [a, k],
      { a: new Set([asVertexId('s1')]), b: new Set([asVertexId('s2')]) },
      [m],
      Y(1300),
      CAL,
    );
    expect(r.applied).toBe(true);
    const cites = (h: FeatureHistory, index: number): boolean =>
      h.series.entries[index]!.anchor.snapshot.features.some(
        (f) =>
          f.kind === FEATURE_KIND.Leaf &&
          f.shape.rings.some((ring) => ring.vertexIds.includes(asVertexId('m'))),
      );
    // 操作した年と前の年は縫い、壊れる 1500 年の穴には入れない（その年は T 字が残る）。
    expect(cites(r.histories[0]!, 0)).toBe(true);
    expect(cites(r.histories[0]!, 1)).toBe(false);
    expect(cites(r.histories[1]!, 0)).toBe(true);
    for (const h of r.histories) {
      for (const e of h.series.entries) {
        const f = e.anchor.snapshot.features[0]!;
        if (f.kind !== FEATURE_KIND.Leaf) throw new Error('面情報でない');
        expect(validateRingHierarchy(f.shape, e.anchor.snapshot.vertices).valid).toBe(true);
      }
    }
  });
});

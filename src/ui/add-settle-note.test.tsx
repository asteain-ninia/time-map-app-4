// B39 — 追加の確定のあとに状態行で「上位領域を整えられなかった」と言うかの判定（`add-settle-note.ts`）。
// App の分かれ道をそのまま純粋な関数にしたものを固定する（2026-11-08 の審査の 5）。
//
//   npx vitest run src/ui/add-settle-note.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  createPointFeature,
  type Feature,
} from '../domain/feature';
import { createGeoParams } from '../domain/geo/geo-params';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import type { DomainProject, FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';

import { addCommitStatusText, addParentNotSettledNote } from './add-settle-note';
import { APP_STRINGS, SENTENCE_END } from './shell/strings';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number) => timePointYear(y);
const P = asFeatureId('P');
const C = asFeatureId('C');
const DD = asFeatureId('DD');

function box(id: string, west: number, east: number, south: number, north: number, parent?: FeatureId) {
  const p = id.toLowerCase();
  const vertices: Vertex[] = (
    [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
    ] as const
  ).map(([lon, lat], i) => createVertex(asVertexId(`${p}${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 1000, 1000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: parent },
  );
  return { feature, vertices };
}

function entry(owner: string, year: number, features: readonly Feature[], vertices: readonly Vertex[], end?: number) {
  return createAnchorEntry(
    createAnchor(asAnchorId(`a-${owner}-${String(year)}`), { features, vertices: createVertexStore(vertices) }),
    Y(year),
    end === undefined ? null : Y(end),
  );
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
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

const parentLeaf = box('P', 0, 40, 0, 40);
const child = box('C', 5, 15, 5, 15, P);
const childHistory: FeatureHistory = { featureId: C, series: { entries: [entry('C', 1000, [child.feature], child.vertices)] } };
const aggregateP = createAggregateFeature(P, createBasicAttributes('P', 1000, 1000), COLOR, [C, DD]);

describe('addParentNotSettledNote — 上位領域を整えられなかったかの判定', () => {
  it('描いた年に上位領域が形を持ったまま下位領域を持つ末端のまま → 1 文を返す', () => {
    const state = project([
      { featureId: P, series: { entries: [entry('P', 1000, [parentLeaf.feature], parentLeaf.vertices)] } },
      childHistory,
    ]);
    expect(addParentNotSettledNote(state, C, Y(1000), calendar)).toBe(APP_STRINGS.addParentNotSettled);
  });

  it('描いた年には集約地物でも、後の年に末端へ戻る錨が下位領域を持ったまま → 1 文を返す（審査の 3(c)）', () => {
    const dd = box('DD', 20, 40, 0, 40, P);
    const state = project([
      {
        featureId: P,
        series: {
          entries: [
            entry('P', 1000, [aggregateP], []),
            entry('P', 1500, [parentLeaf.feature], parentLeaf.vertices),
          ],
        },
      },
      childHistory,
      { featureId: DD, series: { entries: [entry('DD', 1000, [dd.feature], dd.vertices, 1500)] } },
    ]);
    expect(addParentNotSettledNote(state, C, Y(1000), calendar)).toBe(APP_STRINGS.addParentNotSettled);
  });

  it('整っている（上位領域は全部の年で集約地物） → null', () => {
    const dd = box('DD', 20, 40, 0, 40, P);
    const state = project([
      { featureId: P, series: { entries: [entry('P', 1000, [aggregateP], [])] } },
      childHistory,
      { featureId: DD, series: { entries: [entry('DD', 1000, [dd.feature], dd.vertices)] } },
    ]);
    expect(addParentNotSettledNote(state, C, Y(1000), calendar)).toBeNull();
  });

  it('上位領域が末端のまま残るのが、足した面の居ない年だけなら → null（足した面のせいではない）', () => {
    // 1500 年からの P は末端で、その年に C はもう居ない。
    const dd = box('DD', 20, 40, 0, 40, P);
    const endedChild: FeatureHistory = {
      featureId: C,
      series: { entries: [entry('C', 1000, [child.feature], child.vertices, 1500)] },
    };
    const state = project([
      {
        featureId: P,
        series: {
          entries: [entry('P', 1000, [aggregateP], []), entry('P', 1500, [parentLeaf.feature], parentLeaf.vertices)],
        },
      },
      endedChild,
      { featureId: DD, series: { entries: [entry('DD', 1000, [dd.feature], dd.vertices, 1500)] } },
    ]);
    expect(addParentNotSettledNote(state, C, Y(1000), calendar)).toBeNull();
  });

  it('上位領域の無い面・点 → null', () => {
    const top = box('C', 5, 15, 5, 15);
    const point = createPointFeature(asFeatureId('Q'), createBasicAttributes('Q', 1000, 1000), COLOR, asVertexId('q0'), {
      parentId: P,
    });
    const state = project([
      { featureId: P, series: { entries: [entry('P', 1000, [parentLeaf.feature], parentLeaf.vertices)] } },
      { featureId: C, series: { entries: [entry('C', 1000, [top.feature], top.vertices)] } },
      { featureId: asFeatureId('Q'), series: { entries: [entry('Q', 1000, [point], [createVertex(asVertexId('q0'), { lon: 1, lat: 1 })])] } },
    ]);
    expect(addParentNotSettledNote(state, C, Y(1000), calendar)).toBeNull();
    expect(addParentNotSettledNote(state, asFeatureId('Q'), Y(1000), calendar)).toBeNull();
  });
});

describe('addCommitStatusText — 板を通った確定の状態行の文', () => {
  const resolved = '「C1」と「C2」の重なりを解消しました（1000年）';
  it('解消の文だけ → そのまま', () => {
    expect(addCommitStatusText(resolved, null)).toBe(resolved);
  });
  it('整えられなかった文だけ → そのまま（解消の文が無くても言う）', () => {
    expect(addCommitStatusText(null, APP_STRINGS.addParentNotSettled)).toBe(APP_STRINGS.addParentNotSettled);
  });
  it('両方 → 句点で区切ってつなぐ', () => {
    const text = addCommitStatusText(resolved, APP_STRINGS.addParentNotSettled);
    expect(text).toBe(`${resolved}${SENTENCE_END}${APP_STRINGS.addParentNotSettled}`);
  });
  it('どちらも無い → null', () => {
    expect(addCommitStatusText(null, null)).toBeNull();
  });
});

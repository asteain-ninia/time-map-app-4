// 後の年の歴史の錨が多い面を古い年で動かす確定が、錨 1 つにつき調べ直す量。時間ではなく数で見る。
//
// 後の年の切れ目ごとに、動いていない面まで頂点の表を組み・経度をそろえ・積を計算すると、確定が「錨の数 × 全部の面」
// に比例して遅くなる。動いていない面の数を増やしても、錨を増やした分の仕事が増えないことを固定する。

import { beforeEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ fullStores: 0, lookedFeatures: 0, aligned: 0, intersections: 0 }));

vi.mock('../domain/hierarchy/existence', async (original) => {
  const real = await original<typeof import('../domain/hierarchy/existence')>();
  return {
    ...real,
    sliceVertexStore: (slice: Parameters<typeof real.sliceVertexStore>[0], only?: Iterable<Feature>) => {
      if (only === undefined) work.fullStores += 1;
      else work.lookedFeatures += [...only].length;
      return real.sliceVertexStore(slice, only);
    },
  };
});
vi.mock('../domain/geo/seam', async (original) => {
  const real = await original<typeof import('../domain/geo/seam')>();
  return {
    ...real,
    alignMultiPolygon: (...args: Parameters<typeof real.alignMultiPolygon>) => {
      work.aligned += 1;
      return real.alignMultiPolygon(...args);
    },
  };
});
vi.mock('../domain/geometry/boolean-ops', async (original) => {
  const real = await original<typeof import('../domain/geometry/boolean-ops')>();
  return {
    ...real,
    settledIntersection: (...args: Parameters<typeof real.settledIntersection>) => {
      work.intersections += 1;
      return real.settledIntersection(...args);
    },
  };
});

import { createAnchorEntry } from '../domain/anchor-series';
import { withAttributes, withLeafShape, type Feature, type LeafFeature } from '../domain/feature';
import { createBasicAttributes } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, finishProcessSteps } from '../domain/consistency/index';
import { anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { asRingId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createHoleRing, createShape } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';
import { createLiveShapeEditBinding } from './consistency-binding';
import { createTerminalShapeCache } from '../domain/spatial/index';
import type { DomainRoot, DomainRootAccess } from './consistency-context';
import { introducedOverlapsDetector } from './consistency-overlap-detector';
import { clearLiveLookupCache } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const T = timePointYear(1000);

function hotTile(): { feature: LeafFeature; vertices: Vertex[] } {
  const outer = leafTile('hot', 0, 0, 5, 5);
  const inner = leafTile('hole', 1, 1, 1, 1);
  const feature = outer.feature as LeafFeature;
  const [territory] = feature.shape.rings;
  const hole = createHoleRing(asRingId('r-hole'), (inner.feature as LeafFeature).shape.rings[0]!.vertexIds, territory!.id);
  return { feature: withLeafShape(feature, createShape([territory!, hole])), vertices: [...outer.vertices, ...inner.vertices] };
}

/**
 * 形は同じで名前だけ違う記録（`moving` なら、年ごとに右上の角も違う）を、より新しい年に `later` 本持つ系列。穴が 1
 * つある。
 */
function hotHistory(later: number, moving: boolean): FeatureHistory {
  const tile = hotTile();
  const entries = Array.from({ length: later + 1 }, (_, i) => {
    const vertices: Vertex[] = tile.vertices.map((v, k) =>
      moving && k === 2 ? createVertex(v.id, { lon: 5, lat: 5 + i * 0.01 }) : v,
    );
    const feature = withAttributes(tile.feature, createBasicAttributes(`名前${String(i)}`, 0, 9999));
    return createAnchorEntry(anchorOf(`hot-${String(i)}`, [feature], vertices), timePointYear(1000 + i * 10), null);
  });
  return { featureId: fid('hot'), series: { entries } };
}

/** 錨の多い面・そのすぐ隣の面（右の辺に接する）・`others` 個の触っていない面。 */
function world(later: number, others: number, moving: boolean, insideHole = false): DomainRoot {
  // 積の覚えを試すときは、外接矩形が正の面積で交わるが実際には穴の中の面を置く。
  const near = insideHole ? leafTile('near', 1.25, 1.25, 0.5, 0.5) : leafTile('near', 5, 0, 5, 5);
  const still = [near, ...Array.from({ length: others }, (_, i) => leafTile(`o${String(i)}`, -170 + i * 6, -40, 5, 5))];
  return {
    histories: [
      hotHistory(later, moving),
      ...still.map(({ feature, vertices }) => ({
        featureId: feature.id,
        series: { entries: [createAnchorEntry(anchorOf(`a-${String(feature.id)}`, [feature], vertices), T, null)] },
      })),
    ],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 1000 年に左下の角を動かして確定し、そのあいだの仕事の数を返す。 */
function commit(later: number, others: number, moving = true, insideHole = false): typeof work {
  const root = world(later, others, moving, insideHole);
  let n = 0;
  const binding = createLiveShapeEditBinding(
    {
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    },
    UI_COMMAND_LABEL.Edit,
  );
  const { feature } = hotTile();
  const corner = feature.shape.rings[0]!.vertexIds[0]!;
  Object.assign(work, { fullStores: 0, lookedFeatures: 0, aligned: 0, intersections: 0 });
  const result = binding.startProcess(
    createEditProposal(feature.id, T, {
      feature: root.histories[0]!.series.entries[0]!.anchor.snapshot.features[0]!,
      vertices: [createVertex(corner, { lon: -0.5, lat: -0.5 })],
    }),
  );
  expect(result.status).toBe(PROCESS_STATUS.Committed);
  return { ...work };
}

describe('検出を止めているあいだに、同じ形の覚えをほかの確定が使ったとき', () => {
  it('覚えを信じず確かめ直すので、答えは止めなかったときと同じ', () => {
    const root = world(3, 2, true);
    // 隣の面が、地物は同じ物のまま、頂点の体だけ左へ寄って重なる別の根。
    const near = root.histories[1]!;
    const { features, vertices } = near.series.entries[0]!.anchor.snapshot;
    const shifted = [...vertices.byId.values()].map((v) => createVertex(v.id, { lon: v.coordinate.lon - 2, lat: v.coordinate.lat }));
    const other: DomainRoot = {
      ...root,
      histories: root.histories.map((h) =>
        h === near ? { ...h, series: { entries: [createAnchorEntry(anchorOf('other', features, shifted), T, null)] } } : h,
      ),
    };
    // 確定した後の姿: 錨の多い面の、1000 年と後の年の全部の角が動いている。
    const moved = (from: DomainRoot): DomainRoot => ({
      ...from,
      histories: from.histories.map((h) =>
        h.featureId !== fid('hot')
          ? h
          : { ...h, series: { entries: h.series.entries.map((e) => {
              const { snapshot } = e.anchor;
              const bodies = [...snapshot.vertices.byId.values()].map((v, i) => (i === 0 ? createVertex(v.id, { lon: -0.5, lat: -0.5 }) : v));
              return createAnchorEntry(anchorOf(`moved-${String(e.anchor.id)}`, snapshot.features, bodies), e.start, e.end);
            }) } },
      ),
    });
    const cache = createTerminalShapeCache();
    const proposal = createEditProposal(fid('hot'), T, {});
    const detect = introducedOverlapsDetector(createTerminalShapeCache());
    const steps = detect({ getRoot: () => root } as DomainRootAccess, proposal, cache).steps!(moved(root));
    // 1 つ目の年を調べ終え、2 つ目の年に入った所で止める。
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done === true) throw new Error('後の年を調べていない');
      if (step.value.stage === 'detect' && step.value.slice?.current === 2) break;
    }
    finishProcessSteps(detect({ getRoot: () => other } as DomainRootAccess, proposal, cache).steps!(moved(other)));
    expect(finishProcessSteps(steps)).toEqual([]);
  });
});

describe('確定済みの重なりとの比べ', () => {
  beforeEach(() => clearLiveLookupCache());

  it('結果で重なっている組だけを比べ、重なっていない面の数では仕事が増えない', () => {
    // hot の右の角を動かして near に重ねる。穴の中の面 n 個は、外接矩形だけが交わり、動かした後も重ならない。
    const count = (inside: number): number => {
      const base = world(0, 0, false);
      const apart = Array.from({ length: inside }, (_, i) => leafTile(`t${String(i)}`, 1.25 + i * 0.1, 1.25, 0.05, 0.5));
      const root: DomainRoot = { ...base, histories: [...base.histories, ...apart.map(({ feature, vertices }) => ({
        featureId: feature.id, series: { entries: [createAnchorEntry(anchorOf(`a-${String(feature.id)}`, [feature], vertices), T, null)] },
      }))] };
      const { feature } = hotTile();
      const binding = createLiveShapeEditBinding({ getRoot: () => root, nextVertexId: () => asVertexId('n'), nextRingId: () => asRingId('n') },
        UI_COMMAND_LABEL.Edit);
      work.intersections = 0;
      const result = binding.startProcess(createEditProposal(feature.id, T, {
        feature, vertices: [createVertex(feature.shape.rings[0]!.vertexIds[2]!, { lon: 7, lat: 5 })],
      }));
      expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
      return work.intersections;
    };
    // 穴の中の面 1 個につき、結果の形で 1 回だけ。確定済みの形では調べない。
    expect(count(5) - count(0)).toBe(5);
  });
});

describe('後の年の歴史の錨が多い面を古い年で動かす確定の仕事の量', () => {
  beforeEach(() => clearLiveLookupCache());

  it('頂点の表を全部組む回数は、後の年の錨の数で増えない', () => {
    expect(commit(12, 20).fullStores).toBe(commit(2, 20).fullStores);
  });

  it('錨を増やした分の仕事は、触っていない面の数に依らない', () => {
    const extra = (others: number, key: 'lookedFeatures' | 'aligned' | 'intersections'): number =>
      commit(12, others)[key] - commit(2, others)[key];
    for (const key of ['lookedFeatures', 'aligned', 'intersections'] as const) {
      expect(extra(40, key), key).toBe(extra(5, key));
    }
    // 錨 1 つにつき、作り直した面 1 つ分だけ。
    expect(extra(40, 'aligned')).toBe(10);
  });

  it('名前だけが違う後の年では、積を計算し直さない', () => {
    const { intersections } = commit(2, 5, false, true);
    expect(intersections).toBeGreaterThan(0);
    expect(commit(12, 5, false, true).intersections).toBe(intersections);
    // B227: 辺で接するだけなら、積の覚え以前に計算そのものが不要。
    expect(commit(2, 5, false).intersections).toBe(0);
    expect(commit(12, 5, false).intersections).toBe(0);
  });
});

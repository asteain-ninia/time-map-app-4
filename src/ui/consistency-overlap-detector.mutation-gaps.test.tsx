// 変異検査（M22。existence.ts と consistency-overlap-detector.ts の quietSliceTest の比べ方）で、
// 直接の検査と後の年の検査が落ちなかった所を固定する。
//
// quietSliceTest は「後の切れ目で重なりが変わらない」と言えるときだけ、その切れ目の調べ直しを
// 飛ばす近道。ここでは、飛ばしてはいけない切れ目（後の年に相手が来る・集約地物になって
// 直轄領が現れるなど）で競合が見つかることと、飛ばしてよい切れ目（名前だけの変更・遠くの
// 変更）では競合を調べた年が増えないことを見る。

import { describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ fullStores: 0, lookedFeatures: 0 }));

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

import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes } from '../domain/attributes';
import { createEditProposal, finishProcessSteps, type SpatialCheckResult } from '../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, withAttributes, type Feature } from '../domain/feature';
import { createTerminalShapeCache } from '../domain/spatial/index';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';
import type { FeatureHistory } from '../domain/persistence/serialize';
import type { DomainRoot, DomainRootAccess } from './consistency-context';
import { introducedOverlapsDetector } from './consistency-overlap-detector';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const T = timePointYear(1000);

interface EntrySpec {
  readonly year: number;
  readonly end?: number | undefined;
  readonly features: readonly Feature[];
  readonly vertices: readonly Vertex[];
}

function history(id: string, entries: readonly EntrySpec[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: entries.map((e) =>
        createAnchorEntry(
          anchorOf(`a-${id}-${String(e.year)}`, e.features, e.vertices),
          timePointYear(e.year),
          e.end === undefined ? null : timePointYear(e.end),
        ),
      ),
    },
  };
}

function root(histories: readonly FeatureHistory[]): DomainRoot {
  return {
    histories: [...histories],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** hot の右上の角を (cornerX, 5) へ動かした結果の記録で、増えた重なりを調べる。 */
function detect(committed: DomainRoot, result: DomainRoot): SpatialCheckResult {
  const detectFn = introducedOverlapsDetector(createTerminalShapeCache());
  return finishProcessSteps(
    detectFn({ getRoot: () => committed } as DomainRootAccess, createEditProposal(fid('hot'), T, {}), createTerminalShapeCache()).steps!(result),
  );
}

/** hot（0..5 × 0..5）の右上の角を 7 へ動かした系列。 */
function hotMoved(x = 0): { committed: FeatureHistory; result: FeatureHistory } {
  const tile = leafTile('hot', x, 0, 5, 5);
  const corner = tile.vertices[2]!;
  const moved = tile.vertices.map((v) => (v === corner ? createVertex(v.id, { lon: x + 7, lat: 5 }) : v));
  return {
    committed: history('hot', [{ year: 1000, features: [tile.feature], vertices: tile.vertices }]),
    result: history('hot', [{ year: 1000, features: [tile.feature], vertices: moved }]),
  };
}

function tileHistory(id: string, entries: readonly { year: number; end?: number; x: number; y: number; w?: number; parent?: string }[]): FeatureHistory {
  return history(
    id,
    entries.map((e) => {
      const tile = leafTile(id, e.x, e.y, e.w ?? 5, 5, e.parent);
      return { year: e.year, end: e.end, features: [tile.feature], vertices: tile.vertices };
    }),
  );
}

describe('quietSliceTest: 後の切れ目を飛ばしてはいけない形', () => {
  it('後の年に相手が近づいて重なるなら、その年で競合が見つかる', () => {
    const hot = hotMoved();
    const near = tileHistory('near', [
      { year: 1000, x: 50, y: 50 },
      { year: 1100, x: 5, y: 0 },
    ]);
    const conflicts = detect(root([hot.committed, near]), root([hot.result, near]));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.slices!.map((t) => t.year)).toEqual([1100]);
  });

  it('同じ年に境目のある系列が 2 つあれば、2 つ目の変化も見る', () => {
    const hot = hotMoved();
    const far = tileHistory('far', [
      { year: 1000, x: -50, y: 50 },
      { year: 1100, x: -40, y: 50 },
    ]);
    const near = tileHistory('near', [
      { year: 1000, x: 50, y: 50 },
      { year: 1100, x: 5, y: 0 },
    ]);
    const conflicts = detect(root([hot.committed, far, near]), root([hot.result, far, near]));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.slices!.map((t) => t.year)).toEqual([1100]);
  });

  it('日付変更線の東側で動かした面と、西側から来る相手の重なりも後の年で見つかる', () => {
    // hot は 170..175、結果では右上の角が 182 へ。near は 1100 年に -180..-175 へ来る
    // （経度を 1 周ずらすと 180..185 で、hot の広がった所と重なる）。
    const tile = leafTile('hot', 170, 0, 5, 5);
    const corner = tile.vertices[2]!;
    const moved = tile.vertices.map((v) => (v === corner ? createVertex(v.id, { lon: 182, lat: 5 }) : v));
    const committedHot = history('hot', [{ year: 1000, features: [tile.feature], vertices: tile.vertices }]);
    const resultHot = history('hot', [{ year: 1000, features: [tile.feature], vertices: moved }]);
    const near = tileHistory('near', [
      { year: 1000, x: 50, y: 50 },
      { year: 1100, x: -180, y: 0 },
    ]);
    const conflicts = detect(root([committedHot, near]), root([resultHot, near]));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.slices!.map((t) => t.year)).toEqual([1100]);
  });

  it('日付変更線の西側で動かした面と、東側から来る相手の重なりも後の年で見つかる', () => {
    const tile = leafTile('hot', -175, 0, 5, 5);
    const corner = tile.vertices[3]!;
    const moved = tile.vertices.map((v) => (v === corner ? createVertex(v.id, { lon: -182, lat: 5 }) : v));
    const committedHot = history('hot', [{ year: 1000, features: [tile.feature], vertices: tile.vertices }]);
    const resultHot = history('hot', [{ year: 1000, features: [tile.feature], vertices: moved }]);
    const near = tileHistory('near', [
      { year: 1000, x: 50, y: 50 },
      { year: 1100, x: 175, y: 0 },
    ]);
    const conflicts = detect(root([committedHot, near]), root([resultHot, near]));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.slices!.map((t) => t.year)).toEqual([1100]);
  });

  it('結果に新しい系列が増えていても、後の切れ目で落ちない', () => {
    const hot = hotMoved();
    const near = tileHistory('near', [{ year: 1000, x: 5, y: 0 }]);
    const added = tileHistory('added', [{ year: 1100, x: 50, y: 50 }]);
    const conflicts = detect(root([hot.committed, near]), root([hot.result, near, added]));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.slices!.map((t) => t.year)).toEqual([1000, 1100]);
  });

  it('遠くの地物が末端地物から集約地物になって直轄領が現れる年は飛ばさない', () => {
    const hot = hotMoved();
    const pLeaf = leafTile('P', 50, 50, 5, 5);
    const p = history('P', [
      { year: 1000, features: [pLeaf.feature], vertices: pLeaf.vertices },
      { year: 1100, features: [aggregate('P')], vertices: [] },
    ]);
    const dTile = leafTile('D', 5, 0, 5, 5, 'P');
    if (dTile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('leaf');
    const dFeature = createLeafFeature(dTile.feature.id, dTile.feature.attributes, dTile.feature.color, dTile.feature.shape, {
      parentId: fid('P'),
      directDomain: true,
    });
    const d = history('D', [{ year: 1000, features: [dFeature], vertices: dTile.vertices }]);
    const conflicts = detect(root([hot.committed, p, d]), root([hot.result, p, d]));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.slices!.map((t) => t.year)).toEqual([1100]);
  });

  it('遠くの地物が後の年で終わっても落ちず、競合は続く', () => {
    const hot = hotMoved();
    const near = tileHistory('near', [{ year: 1000, x: 5, y: 0 }]);
    const far = tileHistory('far', [{ year: 1000, end: 1100, x: 50, y: 50 }]);
    const conflicts = detect(root([hot.committed, near, far]), root([hot.result, near, far]));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.slices!.map((t) => t.year)).toEqual([1000]);
  });
});

describe('quietSliceTest: 飛ばしてよい切れ目は調べ直さない', () => {
  /** hot と接する near が居て、hot を動かすと 1000 年に重なる世界で、競合を調べた年を返す。 */
  function sliceYearsWith(extra: readonly FeatureHistory[]): number[] {
    const hot = hotMoved();
    const near = tileHistory('near', [{ year: 1000, x: 5, y: 0 }]);
    work.fullStores = 0;
    work.lookedFeatures = 0;
    const conflicts = detect(root([hot.committed, near, ...extra]), root([hot.result, near, ...extra]));
    expect(conflicts).toHaveLength(1);
    return conflicts[0]!.slices!.map((t) => t.year);
  }

  function workWith(extra: readonly FeatureHistory[]): number {
    sliceYearsWith(extra);
    return work.fullStores + work.lookedFeatures;
  }

  it('接している相手の名前だけが後の年で変わっても、その年は調べ直さない', () => {
    const renamed = (year: number): EntrySpec => {
      const tile = leafTile('near', 5, 0, 5, 5);
      return {
        year,
        features: [withAttributes(tile.feature, createBasicAttributes(`名前${String(year)}`, 0, 9999))],
        vertices: tile.vertices,
      };
    };
    const hot = hotMoved();
    const first = leafTile('near', 5, 0, 5, 5);
    const near = history('near', [
      { year: 1000, features: [first.feature], vertices: first.vertices },
      renamed(1100),
      renamed(1200),
    ]);
    work.fullStores = 0;
    work.lookedFeatures = 0;
    const conflicts = detect(root([hot.committed, near]), root([hot.result, near]));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.slices!.map((t) => t.year)).toEqual([1000]);
    expect(work.fullStores + work.lookedFeatures).toBe(workWith([]));
  });

  it('緯度で離れた地物が後の年で動いても、その年は調べ直さない', () => {
    const far = tileHistory('far', [
      { year: 1000, x: 0, y: 50 },
      { year: 1100, x: 0, y: 60 },
    ]);
    expect(sliceYearsWith([far])).toEqual([1000]);
    expect(workWith([far])).toBe(workWith([]));
  });

  it('所属のある遠くの地物が後の年で動いても、その年は調べ直さない', () => {
    const q = history('Q', [{ year: 1000, features: [aggregate('Q')], vertices: [] }]);
    const far = tileHistory('far', [
      { year: 1000, x: 50, y: 50, parent: 'Q' },
      { year: 1100, x: 60, y: 50, parent: 'Q' },
    ]);
    expect(sliceYearsWith([q, far])).toEqual([1000]);
    expect(workWith([q, far])).toBe(workWith([]));
  });

  it('外接矩形の辺で接する地物が後の年で動いた年は、調べ直す', () => {
    const edge = tileHistory('edge', [
      { year: 1000, x: 0, y: 20 },
      { year: 1100, x: 1, y: 5 },
    ]);
    expect(workWith([edge])).toBeGreaterThan(workWith([]));
    const below = tileHistory('below', [
      { year: 1000, x: 0, y: -20 },
      { year: 1100, x: 1, y: -5 },
    ]);
    expect(workWith([below])).toBeGreaterThan(workWith([]));
  });
});

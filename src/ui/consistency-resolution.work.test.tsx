// 後の年に歴史の錨が多い面との重なりの解決で、［適用］の計算が 1 区切りの間に行う量と、全部で行う量。時間ではなく数で見る。
//
// 画面へ譲るのは区切りの所だけなので、1 区切りの仕事が「錨の数 × 錨の数」になると、錨の多い書類で画面が止まる。
// 錨を 2 倍にしたとき、いちばん重い区切りの仕事も、全部の仕事も 2 倍ほどで済むことを固定する。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ times: 0, longitudes: 0, vertexTables: 0, cuts: 0, edgeSearches: 0, faceTables: 0 }));

vi.mock('../domain/time/normalized', async (original) => {
  const real = await original<typeof import('../domain/time/normalized')>();
  const counted = <A extends unknown[], R>(run: (...args: A) => R) => (...args: A): R => {
    work.times += 1;
    return run(...args);
  };
  return { ...real, compare: counted(real.compare), normalize: counted(real.normalize), isWithin: counted(real.isWithin) };
});
vi.mock('../domain/geo/seam', async (original) => {
  const real = await original<typeof import('../domain/geo/seam')>();
  return {
    ...real,
    anchorLonToRef: (...args: Parameters<typeof real.anchorLonToRef>) => {
      work.longitudes += 1;
      return real.anchorLonToRef(...args);
    },
  };
});
vi.mock('../domain/promotion/subtract-across-seam', async (original) => {
  const real = await original<typeof import('../domain/promotion/subtract-across-seam')>();
  return {
    ...real,
    subtractAcrossSeam: (...args: Parameters<typeof real.subtractAcrossSeam>) => {
      work.cuts += 1;
      return real.subtractAcrossSeam(...args);
    },
  };
});
vi.mock('../domain/promotion/mid-edge-contact', async (original) => {
  const real = await original<typeof import('../domain/promotion/mid-edge-contact')>();
  return {
    ...real,
    midEdgeIndexOnRing: (...args: Parameters<typeof real.midEdgeIndexOnRing>) => {
      work.edgeSearches += 1;
      return real.midEdgeIndexOnRing(...args);
    },
  };
});
vi.mock('./live-lookup', async (original) => {
  const real = await original<typeof import('./live-lookup')>();
  return {
    ...real,
    verticesOfAt: (...args: Parameters<typeof real.verticesOfAt>) => {
      work.faceTables += 1;
      return real.verticesOfAt(...args);
    },
  };
});
vi.mock('../domain/hierarchy/existence', async (original) => {
  const real = await original<typeof import('../domain/hierarchy/existence')>();
  return {
    ...real,
    // `live-lookup.ts` の `verticesAt` が、その年の全部の頂点の表を組む所。
    sliceVertexStore: (...args: Parameters<typeof real.sliceVertexStore>) => {
      if (args[1] === undefined) work.vertexTables += 1;
      return real.sliceVertexStore(...args);
    },
  };
});
vi.mock('./shell/useDeferredCommit', async (original) => ({
  ...(await original<typeof import('./shell/useDeferredCommit')>()),
  defaultCommitScheduler: (run: () => void) => queueMicrotask(run),
}));

import { createCoordinate } from '../domain/coordinate';
import { PROCESS_STATUS, conflictIdFor, createEditProposal, type ProcessResult, type ResolutionRow } from '../domain/consistency/index';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildSnapshot } from '../domain/editing/index';
import { referencedVertexIds, withLeafShape, type LeafFeature } from '../domain/feature';
import { samePointAcrossSeam } from '../domain/geo/seam';
import { asRingId, asVertexId } from '../domain/ids';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';
import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { buildEmptyProject } from './file-ops/save-context';
import { applyResolutionAt } from './consistency-resolution';
import { clearLiveLookupCache, existingFeatureByIdAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

const T = timePointYear(1000);

interface Work { times: number; longitudes: number; trims: number; allTimes: number; vertexTables: number }

/**
 * `root` へ `proposal` を確定し、重なりは `keeps` の地物を残して解決する。いちばん重い区切りの処理量と、年を比較した
 * 回数の合計を返す。
 */
async function applyCounting(
  root: DomainRoot,
  proposal: ReturnType<typeof createEditProposal<ReturnType<typeof buildSnapshot>>>,
  keeps: (featureId: string) => boolean,
): Promise<Work> {
  let n = 0;
  const binding = createLiveShapeEditBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  }, UI_COMMAND_LABEL.VertexMove);
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
  const most = { times: 0, longitudes: 0, trims: 0, allTimes: 0, vertexTables: 0 };
  const closeStep = (): void => {
    most.allTimes += work.times;
    most.times = Math.max(most.times, work.times);
    most.longitudes = Math.max(most.longitudes, work.longitudes);
    work.times = 0;
    work.longitudes = 0;
  };
  work.times = 0;
  work.longitudes = 0;
  work.vertexTables = 0;
  const result = await new Promise<ProcessResult<DomainRoot> | undefined>((onFinished) => {
    binding.applyResolutionsWithProgressFor(proposal)(
      first.conflicts.map((c) => {
        const [priority, adjust] = keeps(String(c.a.featureId)) ? [c.a, c.b] : [c.b, c.a];
        return { conflictId: c.id, priorityFeatureId: priority.featureId, adjustFeatureId: adjust.featureId };
      }),
      {
        isCurrent: () => true,
        onProgress: ({ stage }) => {
          closeStep();
          if (stage === 'trim') most.trims += 1;
        },
        onFinished,
      },
    );
  });
  closeStep();
  most.vertexTables = work.vertexTables;
  expect(result?.status).toBe(PROCESS_STATUS.Committed);
  return most;
}

/** a の右上の角を、歴史の錨が `anchors` 本ある b の中へ動かし、`keep` を残して解決する。 */
async function resolve(anchors: number, keep: 'a' | 'b'): Promise<Work> {
  clearLiveLookupCache();
  const a = leafTile('a', -100, 0, 40, 30);
  const root: DomainRoot = {
    ...buildEmptyProject(),
    histories: [
      history('b', Array.from({ length: anchors }, (_, i) => {
        // a と重ならない側の辺だけが、年ごとに少しずつ違う。
        const tile = leafTile('b', -40, -20, 30 + (i % 50) * 0.1, 40);
        return { year: 1000 + i, features: [tile.feature], vertices: tile.vertices };
      })),
      history('a', [{ year: 900, features: [a.feature], vertices: a.vertices }]),
    ],
  };
  const corner = a.vertices[2]!;
  const proposal = createEditProposal(fid('a'), T, buildSnapshot({
    feature: a.feature, vertices: [createVertex(corner.id, createCoordinate(-25, 30))],
  }));
  return applyCounting(root, proposal, (id) => id === keep);
}

/**
 * a を、歴史の錨が `anchors` 本ある b と、その西隣の c にまたがる所へ動かし、b と c を残して解決する。a は b と c を
 * 合わせると全部覆われる。`uncoveredAtLast` が真なら、最後の年に c が縮み、a の一部が覆われなくなる。
 */
async function resolveCoveredByTwo(anchors: number, uncoveredAtLast: boolean): Promise<Work> {
  clearLiveLookupCache();
  const a = leafTile('a', -50, 30, 20, 10);
  const c = leafTile('c', -60, -20, 20, 40);
  const shrunk = leafTile('c', -60, -20, 15, 40);
  const root: DomainRoot = {
    ...buildEmptyProject(),
    histories: [
      history('b', Array.from({ length: anchors }, (_, i) => {
        // a と重ならない側の辺だけが、年ごとに少しずつ違う。
        const tile = leafTile('b', -40, -20, 30 + (i % 50) * 0.1, 40);
        return { year: 1000 + i, features: [tile.feature], vertices: tile.vertices };
      })),
      history('c', [
        { year: 900, features: [c.feature], vertices: c.vertices },
        ...(uncoveredAtLast ? [{ year: 1000 + anchors - 1, features: [shrunk.feature], vertices: shrunk.vertices }] : []),
      ]),
      history('a', [{ year: 900, features: [a.feature], vertices: a.vertices }]),
    ],
  };
  const proposal = createEditProposal(fid('a'), T, buildSnapshot({
    feature: a.feature,
    vertices: a.vertices.map((v) => createVertex(v.id, createCoordinate(v.coordinate.lon, v.coordinate.lat - 30))),
  }));
  return applyCounting(root, proposal, (id) => id !== 'a');
}

describe('後の年に歴史の錨が多い面との重なりの解決', () => {
  // 時計を区切りのたびに進めて、区切りごとに必ず画面へ譲らせる。
  beforeEach(() => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 200));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['a', 'b'] as const)('%s を残すとき、いちばん重い区切りの仕事も全部の仕事も、錨の数の 2 乗にならない', async (keep) => {
    // 錨の少ない系列は引き方が違う（`anchor-series.ts` の `ORDER_PROOF_MIN_ENTRIES`）ので、それより多い本数で比べる。
    const few = await resolve(200, keep);
    const many = await resolve(400, keep);
    expect(few.times).toBeGreaterThan(100);
    expect(few.longitudes).toBeGreaterThan(0);
    expect(many.times / few.times).toBeLessThan(2.6);
    expect(many.longitudes / few.longitudes).toBeLessThan(2.6);
    expect(many.allTimes / few.allTimes).toBeLessThan(2.6);
  });

  it.each(['a', 'b'] as const)('%s を残すとき、その年の全部の頂点の表を、削る年ごとに組み直さない', async (keep) => {
    expect((await resolve(60, keep)).vertexTables).toBeLessThan(10);
  });

  it('錨の多い面を削るときは、削る年ごとに区切る', async () => {
    expect((await resolve(100, 'a')).trims).toBeGreaterThanOrEqual(100);
  });

  // 残す 2 つを合わせて見る判定（B668）は、残した面の形が変わる年ごとに調べる。年ごとに区切り、同じ年を調べ直さない。
  it.each([
    ['記録の終わりまで覆われ続ける', false],
    ['最後の年に覆われなくなる', true],
  ] as const)('残す 2 つが合わせて全部覆う面（%s）でも、仕事が錨の数の 2 乗にならない', async (_name, uncoveredAtLast) => {
    const few = await resolveCoveredByTwo(200, uncoveredAtLast);
    const many = await resolveCoveredByTwo(400, uncoveredAtLast);
    expect(few.times).toBeGreaterThan(100);
    // 覆われ続ける形は、経度を寄せる計算（一部を削るときの打ち直し）を通らないことがある。
    expect(many.times / few.times).toBeLessThan(2.6);
    expect(many.longitudes).toBeLessThanOrEqual(few.longitudes * 2.6);
    expect(many.allTimes / few.allTimes).toBeLessThan(2.6);
  });
});

describe('1 本の辺に多くの隣が並ぶ面', () => {
  /** 上の辺が緯線に沿う a を、その辺に並ぶ `count` 枚の上へ置き、a を残して解決する。引き算の数を返す。 */
  const cutsAmong = async (count: number): Promise<number> => {
    clearLiveLookupCache();
    const a = leafTile('a', -70, -10, 140, 10);
    const away = leafTile('a', -70, 20, 140, 10);
    const root: DomainRoot = {
      ...buildEmptyProject(),
      histories: [
        history('a', [{ year: 900, features: [away.feature], vertices: away.vertices }]),
        ...Array.from({ length: count }, (_, i) => {
          const tile = leafTile(`b${String(i)}`, -70 + (i * 140) / count, -5, 105 / count, 10);
          return history(`b${String(i)}`, [{ year: 900, features: [tile.feature], vertices: tile.vertices }]);
        }),
      ],
    };
    const proposal = createEditProposal(fid('a'), T, buildSnapshot({ feature: a.feature, vertices: a.vertices }));
    work.cuts = 0;
    await applyCounting(root, proposal, (id) => id === 'a');
    return work.cuts;
  };

  it('引き算は、隣 1 枚に 1 回だけ', async () => {
    expect(await cutsAmong(16)).toBe(16);
    expect(await cutsAmong(32)).toBe(32);
  });
});

/** 面 1 枚と、その頂点。 */
type Tile = ReturnType<typeof leafTile>;

/**
 * a から `kept` をすべて引く計算（確定の後始末は含めない）を最後まで進める。1 区切りで作られた面の頂点テーブル数の
 * 最大値も返す。
 */
function trimFrom(a: Tile, kept: readonly Tile[]): { readonly state: DomainRoot; readonly edgeSearches: number; readonly mostFaceTables: number } {
  clearLiveLookupCache();
  const root: DomainRoot = {
    ...buildEmptyProject(),
    histories: [a, ...kept].map(({ feature, vertices }) => history(String(feature.id), [{ year: 1000, features: [feature], vertices }])),
  };
  const side = ({ feature }: Tile) => ({ featureId: feature.id, displayName: String(feature.id) });
  const rows = kept.map((keep): ResolutionRow => {
    const id = conflictIdFor(keep.feature.id, a.feature.id);
    return {
      conflict: {
        id, kind: 'terminal-overlap', time: { kind: 'range', from: T, spans: [{ from: T, until: null }] }, slices: [T],
        a: side(keep), b: side(a), overlap: [],
      },
      resolution: { conflictId: id, priorityFeatureId: keep.feature.id, adjustFeatureId: a.feature.id },
    };
  });
  let n = 0;
  const steps = applyResolutionAt({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  }, T).steps(root, rows[0]!.conflict, rows[0]!.resolution, rows);
  work.edgeSearches = 0;
  let mostFaceTables = 0;
  for (;;) {
    work.faceTables = 0;
    const step = steps.next();
    mostFaceTables = Math.max(mostFaceTables, work.faceTables);
    if (step.done !== true) continue;
    if (step.value === undefined) throw new Error('削れなかった');
    return { state: step.value, edgeSearches: work.edgeSearches, mostFaceTables };
  }
}

describe('同じ年に多くの相手を残して削る面', () => {
  /** 東西に長い a と重なり、離れて並ぶ `count` 枚を残して削る。`south` が 0 より大きければ、全部が a の内側にある。 */
  const trimAmong = (count: number, south: number) => trimFrom(leafTile('a', -70, 0, 140, 10), Array.from({ length: count }, (_, i) =>
    leafTile(`b${String(i)}`, -70 + ((i + 0.25) * 140) / count, south, 70 / count, 5)));

  it('切り口を相手と共有する計算は、相手 1 枚ごとに区切る', () => {
    // a の内側にある相手には、入れる角が無い。角を入れるたびの区切りも無いので、相手ごとの区切りだけが残る。
    const few = trimAmong(16, 3).mostFaceTables;
    expect(few).toBeGreaterThan(0);
    expect(trimAmong(32, 3).mostFaceTables).toBe(few);
  });

  it('切り口を入れる辺は、近くの相手の中だけで探す', () => {
    const few = trimAmong(16, -2).edgeSearches;
    expect(few).toBeGreaterThan(0);
    expect(trimAmong(32, -2).edgeSearches / few).toBeLessThan(2.6);
  });
});

describe('切り口を相手と共有する計算で、相手の範囲の外として外す頂点', () => {
  /** 角を並べた相手の面。`circling` を渡すと、輪が世界を一周する。 */
  const polygon = (corners: readonly (readonly [number, number])[], circling?: 'north'): Tile => {
    const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`b${String(i)}`), createCoordinate(lon, lat)));
    const ring = createTerritoryRing(asRingId('r-b'), vertices.map((v) => v.id), undefined, circling);
    return { feature: withLeafShape(leafTile('b', 0, 0, 1, 1).feature as LeafFeature, createShape([ring])), vertices };
  };
  /** 面 `id` が引く頂点。 */
  const citedBy = (state: DomainRoot, id: string): readonly Vertex[] => {
    const feature = existingFeatureByIdAt(state, T, fid(id))!;
    return referencedVertexIds(feature).map((v) => verticesAt(state, T).byId.get(v)!);
  };

  // 角は、記録どおりの経度（-180 度以上 180 度以下）で書く。
  it.each([
    ['日付変更線をまたぐ相手の、線より西の側', leafTile('a', 165, 5, 10, 20), leafTile('b', 170, 0, 20, 10), [[170, 5], [175, 10]]],
    ['日付変更線をまたぐ相手の、線より東の側', leafTile('a', -175, 5, 10, 20), leafTile('b', 170, 0, 20, 10), [[-170, 5], [-175, 10]]],
    ['日付変更線をまたぐ相手を、またいで横切る', leafTile('a', 165, 5, 30, 20), leafTile('b', 170, 0, 20, 10), [[170, 5], [-170, 5]]],
    ['-180 度から始まる相手の、線の上', leafTile('a', 170, 5, 20, 20), leafTile('b', -180, 0, 20, 10), [[180, 5], [-170, 10]]],
    ['北極に届く相手', leafTile('a', 10, 70, 30, 20), leafTile('b', -20, 60, 40, 30), [[20, 70]]],
    ['南極に届き、日付変更線をまたぐ相手', leafTile('a', -175, -90, 30, 20), leafTile('b', 160, -90, 40, 30), [[-160, -70]]],
    ['半周より広い相手', leafTile('a', 95, 5, 20, 20), polygon([[-100, 0], [0, 0], [100, 0], [100, 10], [0, 10], [-100, 10]]), [[100, 5], [95, 10]]],
    ['北極を含んで世界を一周する相手', leafTile('a', 150, 40, 60, 30), polygon([[0, 60]], 'north'), [[150, 60], [-150, 60]]],
  ] as const)('%s', (_name, a, b, corners) => {
    const { state } = trimFrom(a, [b]);
    const cut = new Set(citedBy(state, 'a').map((v) => v.id));
    const shared = citedBy(state, 'b').filter((v) => cut.has(v.id));
    for (const [lon, lat] of corners) {
      expect(shared.some(({ coordinate }) => samePointAcrossSeam(coordinate, createCoordinate(lon, lat))), `${String(lon)},${String(lat)}`).toBe(true);
    }
  });
});

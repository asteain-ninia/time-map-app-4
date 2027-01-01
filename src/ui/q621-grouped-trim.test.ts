// B728 の差の覚えを、確定の実際のバインディングで従来の経路と比較する。
import { expect, it, vi } from 'vitest';
import { createHistory, execute, redo, undo } from '../domain/command/index';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { storedCoordinate } from '../domain/geo/seam';
import { FEATURE_KIND, withLeafShape } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { serialize } from '../domain/persistence/serialize';
import * as directDomain from '../domain/promotion/direct-domain';
import * as released from '../domain/promotion/direct-domain-released';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import { createShape, createTerritoryRing, type PoleSide } from '../domain/ring';
import * as grouped from '../domain/world-ring/grouped-subtraction';
import * as world from '../domain/world-ring/world-land';
import { applyToEnd } from '../test-support/apply-to-end';
import { createLiveAddBinding } from './consistency-binding';
import * as scheduler from './shell/useDeferredCommit';
import { featureByIdAt, verticesAt } from './live-lookup';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { F, Y, hist, issues, leafOf, project, reopen, verts } from './fixtures-vanish-shape';
type Coords = readonly (readonly [number, number])[];
function shape(id: string, coords: Coords, side?: PoleSide) {
  const points = coords.map(([lon, lat], i) => {
    const p = storedCoordinate({ lon, lat });
    return [id + '-' + String(i), p.lon, p.lat] as const;
  });
  const ids = points.map(([v]) => asVertexId(v));
  const leaf = leafOf(id, ids);
  return {
    feature: side === undefined ? leaf : withLeafShape(leaf,
      createShape([createTerritoryRing(asRingId('r-' + id), ids, undefined, side)])),
    vertices: verts(points),
  };
}
const square = (x: number, y: number): Coords => [[x, y], [x + 3, y], [x + 3, y + 4], [x, y + 4]];
function run(seed: number, enabled: boolean, count = 12, coastSize = 3, material?: { readonly clips: readonly Coords[]; readonly coast: Coords }, mode?: 'mixed' | 'cancel' | 'progress') {
  let hits = 0;
  let preparations = 0;
  let next = 0;
  const actual = grouped.prepareGroupedLandCuts;
  const allocations: string[] = [];
  const intermediate: ReturnType<typeof directDomain.buildLandShape>[] = [];
  const build = directDomain.buildLandShape;
  const trace = vi.spyOn(directDomain, 'buildLandShape').mockImplementation((...args) => {
    const result = build(...args);
    if (count === 12 || material !== undefined) intermediate.push(structuredClone(result));
    return result;
  });
  const spy = vi.spyOn(grouped, 'prepareGroupedLandCuts').mockImplementation(function* (...args) {
    if (!enabled) return undefined;
    const cache = yield* actual(...args);
    if (cache === undefined) return undefined;
    preparations += 1;
    return {
      next(...input) {
        const result = cache.next(...input);
        if (result !== undefined) hits += 1;
        return result;
      },
    };
  });
  try {
    const north = seed % 2 === 0;
    const sign = north ? 1 : -1;
    const keep = Array.from({ length: count }, (_, i) => {
      const cols = count === 12 ? 6 : 12;
      const x = -150 + i % cols * (count === 12 ? 45 : 26);
      const y = sign * (18 + Math.floor(i / cols) * (count > 72 ? 8 : 10));
      return shape('K' + String(i), material?.clips[i] ?? square(x, y));
    });
    const histories = keep.map((k, i) => hist(String(k.feature.id), [
      { year: 900, features: [k.feature], vertices: k.vertices },
      ...(seed % 3 === 0 && i === 2 ? [{
        year: 1300, features: [k.feature], vertices: k.vertices.map((v) => ({
          ...v, coordinate: { ...v.coordinate, lat: v.coordinate.lat + sign * 2 },
        })),
      }] : []),
    ]));
    const root = project(histories);
    const coast: Coords = material?.coast ?? (coastSize === 3 ? [[-120, sign * 4], [0, sign * 2], [120, sign * 6]] :
      Array.from({ length: coastSize }, (_, i) => {
        const lon = -179 + i * 360 / coastSize;
        return [Math.round(lon * 1e6) / 1e6, Math.round(sign * (4 + 2 * Math.sin(lon)) * 1e6) / 1e6] as const;
      }));
    const cap = shape('X', coast, north ? 'north' : 'south');
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => {
        const id = asVertexId('v-' + String(++next)); allocations.push(id); return id;
      },
      nextRingId: () => {
        const id = asRingId('r-' + String(++next)); allocations.push(id); return id;
      },
    });
    const proposal = createEditProposal(cap.feature.id, Y(1000), {
      feature: cap.feature, vertices: cap.vertices, sharedCandidateIds: new Map(),
    });
    const first = binding.startProcess(proposal);
    expect(first.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw Error('not pending');
    const choices = first.conflicts.map(({ id, a, b }) => {
      const priority = a.featureId === cap.feature.id ? b.featureId : a.featureId;
      return { conflictId:id, priorityFeatureId:priority, adjustFeatureId:cap.feature.id };
    });
    if (seed % 4 === 1) choices.reverse();
    if (mode === 'mixed') {
      const row = choices[5]!;
      choices[5] = { ...row, priorityFeatureId: row.adjustFeatureId, adjustFeatureId: row.priorityFeatureId };
    }
    if (mode === 'cancel' || mode === 'progress') {
      let time = 0;
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => time += 200);
      const queue: (() => void)[] = [];
      const schedule = vi.spyOn(scheduler, 'defaultCommitScheduler').mockImplementation((resume) => queue.push(resume));
      const finished = vi.fn();
      const overlap = vi.spyOn(world, 'worldOverlap');
      const checks: number[] = [];
      let current = true;
      const before = serialize(root);
      try {
        binding.applyResolutionsWithProgressFor(proposal)(choices, {
          isCurrent: () => current,
          onProgress: (stage) => {
            if (stage.stage === 'final-check') checks.push(overlap.mock.calls.length);
            if (mode === 'cancel' && hits === 4) {
              expect(stage).toMatchObject({ stage: 'trim', total: count });
              current = false;
            }
          },
          onFinished: finished,
        });
        while (queue.length) queue.shift()!();
        if (mode === 'cancel') {
          expect(hits).toBe(4);
          expect(finished).toHaveBeenCalledWith(undefined);
        } else {
          expect(finished).toHaveBeenCalledWith(expect.objectContaining({ status: PROCESS_STATUS.Committed }));
          expect(checks.some((n) => n > checks[0]! && n < overlap.mock.calls.length)).toBe(true);
        }
        expect(serialize(root)).toEqual(before);
      } finally {
        overlap.mockRestore();
        schedule.mockRestore();
        clock.mockRestore();
      }
    }
    const started = process.hrtime.bigint();
    const result = applyToEnd(binding, proposal)(choices);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    if (result.status !== PROCESS_STATUS.Committed) throw Error(JSON.stringify(result).slice(0,500));
    expect(issues(result.state)).toEqual([]);
    const manifest = serialize(result.state);
    expect(serialize(reopen(result.state))).toEqual(manifest);
    const bytes = buildTmap({ manifest, baseMapImage: new Uint8Array([1, 2]) });
    const loaded = loadTmapBytes('/tmp/grouped-binding.gimoza', bytes);
    if (!loaded.ok) throw Error(loaded.reason);
    expect(loaded.manifest).toEqual(manifest);
    const applied = execute(createHistory(root), result.command).history;
    expect(applied.state).toEqual(result.state);
    expect(applied.undoStack).toHaveLength(1);
    const undone = undo(applied).history;
    expect(serialize(undone.state)).toEqual(serialize(root));
    expect(serialize(redo(undone).history.state)).toEqual(manifest);
    return { state: result.state, allocations, hits, preparations, ms, intermediate };
  } finally {
    trace.mockRestore();
    spy.mockRestore();
  }
}
// 途中の輪を作らない分、新しく振った輪の番号だけを出現順にそろえる。
function comparable(record: ReturnType<typeof serialize> | undefined) {
  const rings = new Map<string, number>();
  return JSON.stringify(record, (_, value: unknown) => {
    if (typeof value !== 'string' || !/^r-\d+$/.test(value)) return value;
    if (!rings.has(value)) rings.set(value, rings.size);
    return 'ring-' + String(rings.get(value));
  });
}

it('途中の行だけ残す側が違えば、逐次と同じ順で削る', () => {
  const mixed = (enabled: boolean) => run(2, enabled, 12, 3, undefined, 'mixed');
  const result = mixed(true);
  expect(result.hits).toBe(0);
  expect(result.state).toEqual(mixed(false).state);
});

it('元の頂点を全部使う穴では、直轄領だけに残る頂点を相手ごとに探さない', () => {
  const scan = vi.spyOn(released, 'dropReleasedDirectDomainVertices');
  try {
    run(2, true);
    expect(scan).not.toHaveBeenCalled();
  } finally {
    scan.mockRestore();
  }
});

it('確定直前の一周の輪の検査も、相手を調べる途中に画面へ譲れる', () => {
  run(2, true, 48, 3, undefined, 'progress');
});

it('まとめて引く途中にも進捗を表示し、中止してやり直せる', () => {
  expect(run(2, true, 12, 3, undefined, 'cancel').hits).toBe(16);
});

it.each([1,2,3,4,5,6])('同じ記録と共有頂点、実バインディング種%s', (seed) => {
  const stock = run(seed, false);
  const cached = run(seed, true);
  expect(cached.preparations).toBe(1);
  expect(cached.allocations).toHaveLength(13);
  expect(cached.intermediate).toHaveLength(1);
  expect(comparable(serialize(cached.state))).toEqual(comparable(serialize(stock.state)));
  expect(cached.hits).toBe(12);
},60000);

// 計測を指定しない通常の検査では重い素材を生成しない。
it.skipIf(process.env.Q621_BINDING_BENCH !== '1')('実際の確定の差の時間を交互に測る', () => {
  const count = Number(process.env.Q621_BINDING_COUNT ?? 48);
  const coast = Number(process.env.Q621_BINDING_COAST ?? 256);
  const a: number[] = [];
  const b: number[] = [];
  let reference: ReturnType<typeof run> | undefined;
  for (const enabled of [false, true, true, false, false, true]) {
    const result = run(8, enabled, count, coast);
    if (enabled) expect(result.hits).toBe(count);
    if (reference === undefined) reference = result;
    else {
      expect(comparable(serialize(result.state))).toEqual(comparable(serialize(reference.state)));
    }
    (enabled ? b : a).push(result.ms);
  }
  console.log(JSON.stringify({ count, coast, stockMs: a, groupedMs: b }));
}, 240_000);

it('合わせて全部覆うかの試算にも、同じ狭い隙間を残す差を渡す', () => {
  function nearFull(enabled: boolean) {
    let hits = 0;
    let preparations = 0;
    let next = 0;
    const actual = grouped.prepareGroupedLandCuts;
    const spy = vi.spyOn(grouped, 'prepareGroupedLandCuts').mockImplementation(function* (...args) {
      if (!enabled) return undefined;
      const cache = yield* actual(...args);
      if (!cache) return undefined;
      preparations++;
      return {
        next(...input) {
          const result = cache.next(...input);
          if (result) hits++;
          return result;
        },
      };
    });
    try {
      const keep = Array.from({ length: 8 }, (_, i) => {
        const x = -180 + i * 45;
        return shape('K' + String(i), [
          [x + 0.000002, 89.500002], [x + 44.999998, 89.500002],
          [x + 44.999998, 89.999998], [x + 0.000002, 89.999998],
        ]);
      });
      // 目盛りに揃っていても、合計面積と元の面積の差は丸め余裕に近い。面積だけの証明が決められない形。
      const state = project(keep.map((f) => hist(String(f.feature.id), [{
        year: 900, features: [f.feature], vertices: f.vertices,
      }])));
      const cap = shape('X', [[0, 89.5]], 'north');
      const binding = createLiveAddBinding({
        getRoot: () => state,
        nextVertexId: () => asVertexId('v-' + String(++next)),
        nextRingId: () => asRingId('r-' + String(++next)),
      });
      const proposal = createEditProposal(cap.feature.id, Y(1000), {
        feature: cap.feature, vertices: cap.vertices, sharedCandidateIds: new Map(),
      });
      const first = binding.startProcess(proposal);
      if (first.status !== PROCESS_STATUS.ConflictsPending) return { result: first.status, hits, preparations };
      const choices = first.conflicts.map(({ id, a, b }) => ({
        conflictId: id,
        priorityFeatureId: a.featureId === cap.feature.id ? b.featureId : a.featureId,
        adjustFeatureId: cap.feature.id,
      }));
      const result = applyToEnd(binding, proposal)(choices);
      return {
        result: result.status,
        record: result.status === PROCESS_STATUS.Committed ? serialize(result.state) : undefined,
        hits,
        preparations,
      };
    } finally {
      spy.mockRestore();
    }
  }
  const stock = nearFull(false);
  const cached = nearFull(true);
  expect(cached.result).toBe(stock.result);
  expect(comparable(cached.record)).toEqual(comparable(stock.record));
  expect(cached.preparations).toBe(2);
  expect(cached.hits).toBe(16);
}, 60_000);

// 8面。K0を引いたあとにK1の細いくびれが組み直される。
it('細いくびれを含む8面を実際に確定するとき、逐次と穴と採番が同じになる', () => {
  const clips: readonly Coords[] = [
    [[-0.000001, 20], [10, 21], [10, 21.1]],
    [[20, 20], [30, 20.0000001], [30, 30], [26, 30], [25, 20.0000001], [24, 30], [20, 30]],
    ...[40, 60, 80, 100, 120, 140].map((x) => square(x, 30)),
  ];
  const material = { clips, coast: [[0, 0]] as const };
  const stock = run(2, false, 8, 1, material);
  const cached = run(2, true, 8, 1, material);
  const holes = (result: typeof stock) => {
    const f = featureByIdAt(result.state, Y(1000), F('X'));
    if (f?.kind !== FEATURE_KIND.Leaf) throw Error('面がない');
    return resolveWorldArea(f.shape, verticesAt(result.state, Y(1000)))![0]!.holes.length;
  };
  console.log(JSON.stringify({ stockHoles: holes(stock), cachedHoles: holes(cached), stockIds: stock.allocations.length, cachedIds: cached.allocations.length, cachedHits: cached.hits }));
  expect(holes(stock)).toBe(9);
  expect(holes(cached)).toBe(9);
  expect(cached.allocations).toEqual(stock.allocations);
  expect(cached.intermediate).toEqual(stock.intermediate);
  expect(cached.state).toEqual(stock.state);
  expect(cached.hits).toBe(0);
}, 60_000);

it('離れた穴は一度で組み、逐次と同じ土地と共有頂点を残す', () => {
  let random = 73;
  const jitter = () => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return random / 4294967296;
  };
  for (let seed = 1; seed <= 16; seed++) {
    const sign = seed % 2 === 0 ? 1 : -1;
    const clips = Array.from({ length: 12 }, (_, i): Coords => {
      const x = -150 + i * 25 + jitter();
      const y = sign * (25 + jitter() * 25);
      return [[x, y], [x + 4, y + jitter()], [x + 3 + jitter(), y + 4], [x, y + 3]];
    });
    const material = { coast: [[-120, 3], [0, 1], [120, 4]] as const, clips };
    const stock = run(seed, false, 12, 3, material);
    const batch = run(seed, true, 12, 3, material);
    for (const year of [1000, 1300]) {
      const shape = (result: typeof stock) => {
        const f = featureByIdAt(result.state, Y(year), F('X'));
        if (f?.kind !== FEATURE_KIND.Leaf) throw Error('面がない');
        return {
          land: resolveWorldArea(f.shape, verticesAt(result.state, Y(year))),
          ids: f.shape.rings.map((r) => r.vertexIds),
        };
      };
      expect(shape(batch)).toEqual(shape(stock));
    }
    expect(batch.intermediate).toHaveLength(1);
  }
}, 60_000);

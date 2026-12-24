// 集約地物の形の途中結果の使い回し（AreaUnionMemo）が、形も失敗の中身も変えないことを見る。
// 使い回しは前の回の続きで効くので、1 つの入れ物を持ったまま編集を重ね、毎回、使い回さずに
// 作った答えと比べる。一度も使い回さなくても答えは合うので、足し算の回数も数える。

import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { buildForest } from './forest';
import { resolveFeatureArea, type AreaUnionMemo } from './resolve-shape';

const work = vi.hoisted(() => ({ unions: 0, rejectLat: 45 }));

// 緯度 45 の点を含む面の和は断る。断りの中身は入力で変わるようにする（使い回しが古い断りを返すと違いが出る）。
vi.mock('../geometry/boolean-ops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../geometry/boolean-ops')>();
  const { INVARIANT_VIOLATION } = await import('../geometry/invariants');
  const union: typeof actual.union = (a, b) => {
    work.unions += 1;
    const refused = [...a, ...b].some((piece) => piece.some((ring) => ring.some((p) => p.lat === work.rejectLat)));
    if (!refused) return actual.union(a, b);
    return {
      status: actual.BOOLEAN_OP_STATUS.Rejected,
      op: actual.BOOLEAN_OP.Union,
      violations: [{ kind: INVARIANT_VIOLATION.SelfIntersection, polygonIndex: a.length, ringIndex: b.length }],
    };
  };
  return { ...actual, union };
});

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const attrs = (name: string) => createBasicAttributes(name, 0, 1);
const ROOT = asFeatureId('root');
const SUB = asFeatureId('sub');
const COLUMNS = 9;
const ROWS = 3;
/** 経度を一周する帯の番号。 */
const BAND = COLUMNS * ROWS;
/** 和を断られる面の番号。 */
const REFUSED = BAND + 1;

interface World {
  /** 並んでいる順の下位領域。 */
  readonly tiles: readonly number[];
  /** 入れ子の集約地物の下にある面。 */
  readonly nested: ReadonlySet<number>;
  /** 穴のある面。 */
  readonly holed: ReadonlySet<number>;
  readonly vertices: ReadonlyMap<string, Vertex>;
}

const vertex = (id: string, lon: number, lat: number): Vertex =>
  createVertex(asVertexId(id), createCoordinate(lon >= 180 ? lon - 360 : lon, lat));

/** 角を隣と共有する 40 度幅の升目（右端の列は日付変更線をまたぐ）と、一周する帯と、断られる面。 */
function baseVertices(): Map<string, Vertex> {
  const out: Vertex[] = [];
  for (let c = 0; c < COLUMNS; c += 1) {
    const lon = -170 + 40 * c;
    for (let r = 0; r <= ROWS; r += 1) out.push(vertex(`g${c}-${r}`, lon, r * 10));
    for (let r = 0; r < ROWS; r += 1) {
      out.push(vertex(`h${c}-${r}-0`, lon + 10, r * 10 + 3), vertex(`h${c}-${r}-1`, lon + 20, r * 10 + 3));
      out.push(vertex(`h${c}-${r}-2`, lon + 15, r * 10 + 7));
    }
  }
  for (let i = 0; i <= 6; i += 1) {
    out.push(createVertex(asVertexId(`b${i}`), createCoordinate(-180 + 60 * i, -20)));
    out.push(createVertex(asVertexId(`t${i}`), createCoordinate(-180 + 60 * i, -10)));
  }
  out.push(vertex('x0', 0, 41), vertex('x1', 10, 41), vertex('x2', 5, 45));
  return new Map(out.map((v) => [v.id, v]));
}

function ringsOf(tile: number, holed: boolean): Ring[] {
  const outer = asRingId(`r${tile}`);
  const territory = (ids: string[]) => createTerritoryRing(outer, ids.map(asVertexId));
  if (tile === BAND) {
    const along = [0, 1, 2, 3, 4, 5, 6];
    return [territory([...along.map((i) => `b${i}`), ...along.reverse().map((i) => `t${i}`)])];
  }
  if (tile === REFUSED) return [territory(['x0', 'x1', 'x2'])];
  const c = tile % COLUMNS;
  const r = Math.floor(tile / COLUMNS);
  const e = (c + 1) % COLUMNS;
  const rings: Ring[] = [territory([`g${c}-${r}`, `g${e}-${r}`, `g${e}-${r + 1}`, `g${c}-${r + 1}`])];
  if (holed) rings.push(createHoleRing(asRingId(`q${tile}`), [0, 1, 2].map((i) => asVertexId(`h${c}-${r}-${i}`)), outer));
  return rings;
}

function resolveWorld(world: World, id: FeatureId, memo?: AreaUnionMemo) {
  const leafId = (tile: number) => asFeatureId(`f${tile}`);
  const under = (nested: boolean) => world.tiles.filter((t) => world.nested.has(t) === nested).map(leafId);
  const features: Feature[] = [
    createAggregateFeature(ROOT, attrs('root'), COLOR, [SUB, ...under(false)]),
    createAggregateFeature(SUB, attrs('sub'), COLOR, under(true), { parentId: ROOT }),
    ...world.tiles.map((t) =>
      createLeafFeature(leafId(t), attrs(`f${t}`), COLOR, createShape(ringsOf(t, world.holed.has(t))), {
        parentId: world.nested.has(t) ? SUB : ROOT,
      }),
    ),
  ];
  return resolveFeatureArea(buildForest(features), createVertexStore([...world.vertices.values()]), id, memo);
}

const toggled = (set: ReadonlySet<number>, item: number): Set<number> => {
  const out = new Set(set);
  if (!out.delete(item)) out.add(item);
  return out;
};

type Edit =
  | { readonly op: 'move' | 'moveHole' | 'dropVertex'; readonly tile: number; readonly corner: number; readonly by: number }
  | { readonly op: 'toggle' | 'nest' | 'hole' | 'toEnd'; readonly tile: number }
  | { readonly op: 'renew' | 'back' };

/** 直前までの状態の並びに 1 つ編集を当てた次の状態。`back` は 2 つ前（元に戻す）。 */
function apply(past: readonly World[], edit: Edit): World {
  const world = past[past.length - 1]!;
  switch (edit.op) {
    case 'move':
    case 'moveHole':
    case 'dropVertex': {
      const c = edit.tile % COLUMNS;
      const r = Math.floor(edit.tile / COLUMNS);
      const id = edit.op === 'moveHole' ? `h${c}-${r}-${edit.corner % 3}` : `g${c}-${r + (edit.corner % 2)}`;
      const vertices = new Map(world.vertices);
      const v = vertices.get(id);
      if (edit.op === 'dropVertex') vertices.delete(id);
      else if (v !== undefined) vertices.set(id, createVertex(v.id, createCoordinate(v.coordinate.lon, v.coordinate.lat + edit.by)));
      return { ...world, vertices };
    }
    case 'toggle': {
      const without = world.tiles.filter((t) => t !== edit.tile);
      return { ...world, tiles: without.length < world.tiles.length ? without : [...world.tiles, edit.tile] };
    }
    case 'toEnd':
      return { ...world, tiles: [...world.tiles.filter((t) => t !== edit.tile), ...world.tiles.filter((t) => t === edit.tile)] };
    case 'nest':
      return { ...world, nested: toggled(world.nested, edit.tile) };
    case 'hole':
      return { ...world, holed: toggled(world.holed, edit.tile) };
    case 'renew':
      return { ...world, vertices: new Map([...world.vertices].map(([id, v]) => [id, createVertex(v.id, createCoordinate(v.coordinate.lon, v.coordinate.lat))])) };
    case 'back':
      return past[past.length - 2] ?? world;
  }
}

const tile = fc.nat(BAND - 1);
const editArb: fc.Arbitrary<Edit> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ op: fc.constantFrom('move' as const, 'moveHole' as const), tile, corner: fc.nat(5), by: fc.constantFrom(-0.5, 0.25, 0.75) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('dropVertex' as const), tile, corner: fc.nat(1), by: fc.constant(0) }) },
  { weight: 5, arbitrary: fc.record({ op: fc.constantFrom('toggle' as const, 'nest' as const, 'hole' as const, 'toEnd' as const), tile }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('toggle' as const), tile: fc.constantFrom(BAND, REFUSED) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constantFrom('renew' as const, 'back' as const, 'back' as const) }) },
);
const worldArb: fc.Arbitrary<World> = fc
  .record({ tiles: fc.uniqueArray(tile, { minLength: 2, maxLength: 20 }), nested: fc.uniqueArray(tile, { maxLength: 8 }), holed: fc.uniqueArray(tile, { maxLength: 8 }) })
  .map((w) => ({ tiles: w.tiles, nested: new Set(w.nested), holed: new Set(w.holed), vertices: baseVertices() }));

beforeEach(() => {
  work.unions = 0;
});

/** `run` の間に足し算をした回数。 */
function unionsIn(run: () => void): number {
  const before = work.unions;
  run();
  return work.unions - before;
}

describe('集約地物の形の途中結果の使い回し', () => {
  it('編集を重ねても、形も失敗の中身も、使い回さないときと 1 点も違わない', () => {
    let reused = 0;
    let fresh = 0;
    const seen = { ok: 0, failed: new Set<string>() };
    fc.assert(
      fc.property(worldArb, fc.array(editArb, { minLength: 8, maxLength: 25 }), (start, edits) => {
        const memo: AreaUnionMemo = new Map();
        const past: World[] = [start];
        for (const edit of [undefined, ...edits]) {
          if (edit !== undefined) past.push(apply(past, edit));
          const world = past[past.length - 1]!;
          for (const id of [ROOT, SUB]) {
            let got, want;
            reused += unionsIn(() => { got = resolveWorld(world, id, memo); });
            fresh += unionsIn(() => { want = resolveWorld(world, id); });
            expect(got).toStrictEqual(want);
          }
          const root = resolveWorld(world, ROOT);
          if (root.status === 'ok') seen.ok += 1;
          else seen.failed.add(root.reason.kind);
        }
      }),
    );
    // 比べた中に、できた形も、両方の失敗も入っている。
    expect(seen.ok).toBeGreaterThan(500);
    expect([...seen.failed].sort()).toEqual(['missing-vertex', 'union-rejected']);
    expect(reused).toBeLessThan(fresh * 0.6);
  });

  it('帯が加わって経度を一周する集まりになったら、入力が同じ組も足し直す', () => {
    // 覆わないのは 150 度から -170 度の間だけなので、最初の組（-170 度からの面と 150 度までの面）は、どちらも
    // 保存した経度のまま足される。帯が入って一周すると、同じ 2 つの面を近い側へ寄せて足す。
    const memo: AreaUnionMemo = new Map();
    const world: World = { tiles: [0, 7, 1, 2, 3, 4, 5, 6], nested: new Set(), holed: new Set(), vertices: baseVertices() };
    resolveWorld(world, ROOT, memo);
    const wrapped: World = { ...world, tiles: [...world.tiles, BAND] };
    expect(resolveWorld(wrapped, ROOT, memo)).toStrictEqual(resolveWorld(wrapped, ROOT));
    expect(resolveWorld(world, ROOT, memo)).toStrictEqual(resolveWorld(world, ROOT));
  });

  /** 横に並ぶ面 `count` 個。`moved` 番の右上の角だけを動かせる（角はどの面とも共有しない）。 */
  function row(count: number, moved = -1) {
    const features: Feature[] = [createAggregateFeature(ROOT, attrs('root'), COLOR, [])];
    const vertices: Vertex[] = [];
    for (let i = 0; i < count; i += 1) {
      const corners = [[i, 0], [i + 1, 0], [i + 1, i === moved ? 1.5 : 1], [i, 1]] as const;
      const own = corners.map(([lon, lat], k) => vertex(`v${i}-${k}`, lon, lat));
      vertices.push(...own);
      const ring = createTerritoryRing(asRingId(`r${i}`), own.map((v) => v.id));
      features.push(createLeafFeature(asFeatureId(`f${i}`), attrs(`f${i}`), COLOR, createShape([ring]), { parentId: ROOT }));
    }
    return (memo?: AreaUnionMemo) => resolveFeatureArea(buildForest(features), createVertexStore(vertices), ROOT, memo);
  }

  it.each([[63, 0], [63, 30], [63, 62], [64, 63]])('下位領域 %i 個のうち %i 番だけが変わると、足し算は段の数より増えない', (count, moved) => {
    const memo: AreaUnionMemo = new Map();
    expect(unionsIn(() => row(count)(memo))).toBe(count - 1);
    // 中身が同じなら、配列も点も作り直されていても足さない。
    expect(unionsIn(() => row(count)(memo))).toBe(0);
    const calls = unionsIn(() => row(count, moved)(memo));
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(6);
  });

  it('末尾に下位領域が 1 つ足されたときも、前の組は足し直さない', () => {
    const memo: AreaUnionMemo = new Map();
    row(63)(memo);
    expect(unionsIn(() => row(64)(memo))).toBeLessThanOrEqual(6);
  });

  it('編集を重ねても、持つのは地物ごとに直近の 1 回分だけ', () => {
    const memo: AreaUnionMemo = new Map();
    for (let i = 0; i < 20; i += 1) row(63, i)(memo);
    expect([...memo.keys()]).toEqual([ROOT]);
    expect(memo.get(ROOT)!.steps.flat()).toHaveLength(62);
    row(1)(memo);
    expect(memo.size).toBe(0);
  });
});

// 集約地物の形の検査（`checkAggregateShapes`）を、素直な組み方と比べる。
//
// 素直な組み方（`naive-shape-check.ts`）: 集約地物ごとに、下位領域の面を並びの順に 1 つずつ足して
// 和を作り、作れなければ ShapeUnresolved とする。下位領域が増えると 2 乗で重くなる
// （消す前に見せる影響の一覧が、下位領域 5,000 件で 1 回 12〜13 秒）。
// 和の作り方を速くしても、前の検査の結果を使い回しても、違反の列（種類・地物 id・並び）が同じ
// 文字列になることを見る。

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { wrapLonDeg } from '../geo/index';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';

import { validForestArb, withEnclosedVoid } from './arbitraries';
import { buildForest } from './forest';
import { naiveCheckAggregateShapes as naiveCheck } from './naive-shape-check';
import {
  checkAggregateShapes,
  createAggregateShapeMemo,
  HIERARCHY_VIOLATION,
  type HierarchyViolation,
  validateHierarchy,
} from './validate';

// --- 入力 --------------------------------------------------------------------

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const box = (w: number, s: number, e: number, n: number): WorldCoordinate[] => [c(w, s), c(e, s), c(e, n), c(w, n)];

interface LeafSpec {
  readonly id: string;
  readonly parent?: string;
  readonly outer: readonly WorldCoordinate[];
  readonly hole?: readonly WorldCoordinate[];
  /** 真なら、頂点を 1 つ表に入れない（面が解決できない）。 */
  readonly dropVertex?: boolean;
}
interface AggSpec {
  readonly id: string;
  readonly parent?: string;
}
interface Scene {
  readonly features: readonly Feature[];
  readonly store: VertexStore;
}

/** 葉と集約地物から、地物の列と頂点の表を作る。経度は保存の範囲（-180〜180）へ畳む。 */
function scene(leaves: readonly LeafSpec[], aggs: readonly AggSpec[], order: 'aggs-first' | 'aggs-last' = 'aggs-last'): Scene {
  const vertices: Vertex[] = [];
  const mint = (owner: string, tag: string, ring: readonly WorldCoordinate[], drop: boolean) =>
    ring.map((q, i) => {
      const v = createVertex(asVertexId(`${owner}-${tag}${String(i)}`), c(wrapLonDeg(q.lon), q.lat));
      if (!(drop && i === 0)) vertices.push(v);
      return v.id;
    });
  const leafFeatures: Feature[] = leaves.map((k) => {
    const outerId = asRingId(`${k.id}-o`);
    const rings: Ring[] = [createTerritoryRing(outerId, mint(k.id, 'o', k.outer, k.dropVertex === true))];
    if (k.hole !== undefined) rings.push(createHoleRing(asRingId(`${k.id}-h`), mint(k.id, 'h', k.hole, false), outerId));
    return createLeafFeature(
      asFeatureId(k.id),
      createBasicAttributes(k.id, 0, 0),
      COLOR,
      createShape(rings),
      k.parent === undefined ? {} : { parentId: asFeatureId(k.parent) },
    );
  });
  const childrenOf = (id: string): FeatureId[] => [
    ...leaves.filter((k) => k.parent === id).map((k) => asFeatureId(k.id)),
    ...aggs.filter((a) => a.parent === id).map((a) => asFeatureId(a.id)),
  ];
  const aggFeatures: Feature[] = aggs.map((a) =>
    createAggregateFeature(
      asFeatureId(a.id),
      createBasicAttributes(a.id, 0, 0),
      COLOR,
      childrenOf(a.id),
      a.parent === undefined ? {} : { parentId: asFeatureId(a.parent) },
    ),
  );
  return {
    features: order === 'aggs-first' ? [...aggFeatures, ...leafFeatures] : [...leafFeatures, ...aggFeatures],
    store: createVertexStore(vertices),
  };
}

/** 種から決まる乱数（mulberry32）。 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * でたらめな升目の場面。升を集約地物へ割り振り、升の抜け（隙間になりうる）・升自身の穴・
 * 離れた升・少し重なる升・継ぎ目（経度 180 度）をまたぐ位置・半周を超える幅・入れ子の集約地物・
 * 解決できない升・並びの入れ替えを混ぜる。
 *
 * 3 回に 1 回は升の角をずらして、辺を斜めにする。隣り合う升は角を共有したまま（隙間なく並ぶ）で、
 * 重なる升では傾きの違う辺が交わる。交点は量子化の格子に乗らないので、和の順序で途中の結果が
 * 変わりうる形になる（軸に平行な箱だけでは、交点がいつも格子に乗る）。
 */
function randomScene(seed: number): Scene {
  const next = rng(seed);
  const int = (n: number): number => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!;
  const cols = 1 + int(6);
  const rows = 1 + int(4);
  // 升の歩幅: 升と同じ（隣り合う）・升より広い（離れる）・升より狭い（重なる）。
  const stride = pick([1, 1, 1, 1.5, 0.9]);
  // 升目の全体の幅は 200 度までにする（半周は超える）。全体が 210 度を超える升目では、素直な組み方の
  // ほうが、下位領域の並びによって本当の隙間を見落とす（足すたびに整列の基準経度が動くため。B231）。
  // 本体は経度の基準を集約地物ごとに 1 つ決めるので並びによらず、210 度を超える幅は
  // 手で組んだ 240 度・300 度の升目で正しい答えと比べる（下の「継ぎ目をまたぐ升目と、
  // 半周を超える幅の升目（囲まれた所あり・なし）」の検査）。
  const cellW = pick([2, 5, 10, 40, 60].filter((w) => cols * w * stride <= 200));
  const cellH = pick([2, 5, 10]);
  const lon0 = pick([0, -120, 150, 170, 175, -179, 60]);
  const lat0 = pick([0, -40, 30]);
  const skewed = next() < 1 / 3;
  // 升目の節（col, row）ごとに決まるずれ。升の 1 割までで、7 分の 1 刻み（格子に乗らない値）。
  const shift = (a: number, b: number, salt: number): number =>
    skewed ? ((((a * 31 + b * 17 + salt * 7 + seed) % 7) + 7) % 7 - 3) / 30 : 0;
  const corner = (w: number, s: number, col: number, row: number, dx: number, dy: number): WorldCoordinate => {
    // 隣り合う升（歩幅 1）は同じ節を見るので角が一致する。歩幅が違えば升ごとに別の節になる。
    const a = stride === 1 ? col + dx : col * 2 + dx;
    const b = stride === 1 ? row + dy : row * 2 + dy;
    return c(w + dx * cellW + shift(a, b, 1) * cellW, s + dy * cellH + shift(a, b, 2) * cellH);
  };
  const aggCount = 1 + int(3);
  const aggs: AggSpec[] = [];
  for (let g = 0; g < aggCount; g += 1) {
    // 2 つ目からは、まれに前の集約地物の下位領域にする（入れ子）。
    const parent = g > 0 && next() < 0.4 ? `agg${String(int(g))}` : undefined;
    aggs.push(parent === undefined ? { id: `agg${String(g)}` } : { id: `agg${String(g)}`, parent });
  }
  const leaves: LeafSpec[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (next() < 0.2) continue; // 升の抜け
      const w = lon0 + col * cellW * stride;
      const s = lat0 + row * cellH * stride;
      const r = next();
      const parent = r < 0.1 ? undefined : `agg${String(int(aggCount))}`;
      const hole = next() < 0.15 ? box(w + cellW * 0.25, s + cellH * 0.25, w + cellW * 0.75, s + cellH * 0.75) : undefined;
      const dropVertex = next() < 0.02;
      leaves.push({
        id: `t${String(col)}-${String(row)}`,
        outer: [corner(w, s, col, row, 0, 0), corner(w, s, col, row, 1, 0), corner(w, s, col, row, 1, 1), corner(w, s, col, row, 0, 1)],
        ...(parent === undefined ? {} : { parent }),
        ...(hole === undefined ? {} : { hole }),
        ...(dropVertex ? { dropVertex } : {}),
      });
    }
  }
  // 並びの入れ替え（下位領域の並びは、地物の列の並びで決まる）。
  for (let i = leaves.length - 1; i > 0; i -= 1) {
    const j = int(i + 1);
    [leaves[i], leaves[j]] = [leaves[j]!, leaves[i]!];
  }
  return scene(leaves, aggs, next() < 0.5 ? 'aggs-first' : 'aggs-last');
}

function dump(violations: readonly HierarchyViolation[]): string {
  return JSON.stringify(violations);
}

function expectSame(s: Scene): readonly HierarchyViolation[] {
  const forest = buildForest(s.features);
  const actual = checkAggregateShapes(forest, s.store);
  expect(dump(actual)).toBe(dump(naiveCheck(forest, s.store)));
  return actual;
}

// --- 比べる ------------------------------------------------------------------

describe('集約地物の形の検査は、1 つずつ足す素直な組み方と同じ違反を返す', () => {
  it('離れた正方形が 100 個並ぶ集約地物（世界の幅いっぱいに散る）', () => {
    const leaves: LeafSpec[] = [];
    for (let i = 0; i < 100; i += 1) {
      const w = -179 + i * 3.5;
      leaves.push({ id: `s${String(i)}`, parent: 'agg', outer: box(w, 0, w + 0.05, 0.05) });
    }
    expect(expectSame(scene(leaves, [{ id: 'agg' }]))).toEqual([]);
  });

  it('隙間なく並ぶ升目と、真ん中が抜けた升目（どちらも何も言わない。囲まれた所は隙間と数えない）', () => {
    const tiles = (skipCenter: boolean): LeafSpec[] => {
      const out: LeafSpec[] = [];
      for (let row = 0; row < 3; row += 1) {
        for (let col = 0; col < 3; col += 1) {
          if (skipCenter && row === 1 && col === 1) continue;
          out.push({ id: `t${String(col)}${String(row)}`, parent: 'agg', outer: box(col * 10, row * 10, col * 10 + 10, row * 10 + 10) });
        }
      }
      return out;
    };
    expect(expectSame(scene(tiles(false), [{ id: 'agg' }]))).toEqual([]);
    expect(expectSame(scene(tiles(true), [{ id: 'agg' }]))).toEqual([]);
  });

  it('下位領域自身の穴・下位領域 1 つだけ・解決できない下位領域', () => {
    expect(
      expectSame(
        scene(
          [
            { id: 'a', parent: 'agg', outer: box(0, 0, 10, 10), hole: box(2, 2, 8, 8) },
            { id: 'b', parent: 'agg', outer: box(10, 0, 20, 10) },
            { id: 'only', parent: 'solo', outer: box(40, 0, 50, 10), hole: box(42, 2, 48, 8) },
            { id: 'broken', parent: 'bad', outer: box(60, 0, 70, 10), dropVertex: true },
            { id: 'fine', parent: 'bad', outer: box(70, 0, 80, 10) },
          ],
          [{ id: 'agg' }, { id: 'solo' }, { id: 'bad' }],
        ),
      ),
    ).toEqual([{ kind: HIERARCHY_VIOLATION.ShapeUnresolved, featureIds: [asFeatureId('bad')] }]);
  });

  it('継ぎ目をまたぐ升目と、半周を超える幅の升目（囲まれた所あり・なし）', () => {
    const seam = scene(
      [
        { id: 'a', parent: 'agg', outer: box(170, 0, 180, 10) },
        { id: 'b', parent: 'agg', outer: box(180, 0, 190, 10) },
        { id: 'c', parent: 'agg', outer: box(190, 0, 200, 10) },
      ],
      [{ id: 'agg' }],
    );
    expect(expectSame(seam)).toEqual([]);
    const wideEnclosing = scene(
      [
        { id: 'south-w', parent: 'agg', outer: box(0, 0, 120, 2) },
        { id: 'south-e', parent: 'agg', outer: box(120, 0, 240, 2) },
        { id: 'north-w', parent: 'agg', outer: box(0, 8, 120, 10) },
        { id: 'north-e', parent: 'agg', outer: box(120, 8, 240, 10) },
        { id: 'west', parent: 'agg', outer: box(0, 2, 1, 8) },
        { id: 'east', parent: 'agg', outer: box(239, 2, 240, 8) },
      ],
      [{ id: 'agg' }],
    );
    expect(expectSame(wideEnclosing)).toEqual([]);
    const wideFull = scene(
      [
        { id: 'a', parent: 'agg', outer: box(0, 0, 120, 10) },
        { id: 'b', parent: 'agg', outer: box(120, 0, 240, 10), hole: box(200, 2, 210, 8) },
        { id: 'c', parent: 'agg', outer: box(240, 0, 300, 10) },
      ],
      [{ id: 'agg' }],
    );
    expect(expectSame(wideFull)).toEqual([]);
  });

  it('入れ子の集約地物（内側の下位領域が囲む所があっても、どちらも何も言わない）', () => {
    const ring: LeafSpec[] = [
      { id: 'b', parent: 'inner', outer: box(0, 0, 30, 10) },
      { id: 't', parent: 'inner', outer: box(0, 20, 30, 30) },
      { id: 'l', parent: 'inner', outer: box(0, 10, 10, 20) },
      { id: 'r', parent: 'inner', outer: box(20, 10, 30, 20) },
      { id: 'side', parent: 'outer', outer: box(30, 0, 40, 30) },
    ];
    expect(expectSame(scene(ring, [{ id: 'outer' }, { id: 'inner', parent: 'outer' }]))).toEqual([]);
  });

  it('でたらめな升目の場面 2,000 通り', () => {
    const kinds = new Map<string, number>();
    for (let seed = 1; seed <= 2000; seed += 1) {
      for (const v of expectSame(randomScene(seed))) kinds.set(v.kind, (kinds.get(v.kind) ?? 0) + 1);
    }
    // 入力が偏って「違反なし」しか比べていない、ということが無いこと。
    expect(kinds.get(HIERARCHY_VIOLATION.ShapeUnresolved) ?? 0).toBeGreaterThan(5);
  });

  it('正しい森と、真ん中の空いた所を囲む集約地物を足した森（性質。どちらも何も言わない）', () => {
    fc.assert(
      fc.property(validForestArb(), (sample) => {
        expect(expectSame(sample)).toEqual([]);
        expect(expectSame(withEnclosedVoid(sample))).toEqual([]);
      }),
      { numRuns: 60 },
    );
  });
});

describe('前の検査の結果を使い回しても、全部を調べ直したときと同じ違反を返す', () => {
  it('同じ覚えを、でたらめな場面の列へ続けて渡す（同じ場面・別の場面・似た場面が混ざる）', () => {
    const memo = createAggregateShapeMemo();
    let hits = 0;
    for (let seed = 1; seed <= 120; seed += 1) {
      // 3 回続けて同じ種にする（同じ形を別のオブジェクトで作り直した場面。座標で比べるので当たる）。
      const s = randomScene(seed % 3 === 0 ? seed : seed - (seed % 3));
      const forest = buildForest(s.features);
      const before = memo.hits;
      expect(dump(checkAggregateShapes(forest, s.store, memo))).toBe(dump(naiveCheck(forest, s.store)));
      // 同じ場面をそのまま（同じオブジェクトで）もう 1 度: 覚えから答える。
      expect(dump(checkAggregateShapes(forest, s.store, memo))).toBe(dump(naiveCheck(forest, s.store)));
      hits += memo.hits - before;
    }
    expect(hits).toBeGreaterThan(100);
  });

  it('下位領域の頂点が 1 つ変わったら、その集約地物だけを調べ直す', () => {
    const leaves: LeafSpec[] = [
      { id: 'a', parent: 'left', outer: box(0, 0, 10, 10) },
      { id: 'b', parent: 'left', outer: box(10, 0, 20, 10) },
      { id: 'p', parent: 'right', outer: box(40, 0, 70, 10) },
      { id: 'q', parent: 'right', outer: box(40, 20, 70, 30) },
      { id: 'r', parent: 'right', outer: box(40, 10, 50, 20) },
      { id: 's', parent: 'right', outer: box(60, 10, 70, 20) },
    ];
    const full = scene(leaves, [{ id: 'left' }, { id: 'right' }]);
    // 1 回目は s の頂点 1 つが表に無い（s の面が解決できず、right の和が作れない）。
    const first = createVertexStore([...full.store.byId.values()].filter((v) => v.id !== asVertexId('s-o0')));
    const memo = createAggregateShapeMemo();
    const forest = buildForest(full.features);
    expect(checkAggregateShapes(forest, first, memo).map((v) => v.featureIds[0])).toEqual([
      asFeatureId('right'),
    ]);
    expect(memo.hits).toBe(0);
    // 同じ地物のまま、頂点の揃った表。
    const second = full.store;
    expect(dump(checkAggregateShapes(forest, second, memo))).toBe(dump(naiveCheck(forest, second)));
    expect(checkAggregateShapes(forest, second, memo)).toEqual([]);
    // 1 回目の呼び出しでは left だけが覚えから、2 回目は両方が覚えから答える。
    expect(memo.hits).toBe(3);
  });
});

describe('B226: 深い入れ子で面の控えを重複して作らない', () => {
  it('温めた覚えで、下の頂点の座標を祖先ごとに読み直さない', () => {
    const depth = 100;
    const points = Array.from({ length: 512 }, (_, i) => {
      const angle = 2 * Math.PI * i / 512;
      return c(10 + 5 * Math.cos(angle), 10 + 5 * Math.sin(angle));
    });
    const aggs = Array.from({ length: depth }, (_, i): AggSpec => i === 0
      ? { id: 'p0' } : { id: `p${i}`, parent: `p${i-1}` });
    const s = scene([{ id: 'leaf', parent: `p${depth-1}`, outer: points }], aggs, 'aggs-first');
    const forest = buildForest(s.features);
    const memo = createAggregateShapeMemo();
    expect(checkAggregateShapes(forest, s.store, memo)).toEqual([]);
    const read = vi.spyOn(s.store.byId, 'get');
    try {
      const hits = memo.hits;
      expect(checkAggregateShapes(forest, s.store, memo)).toEqual([]);
      expect(memo.hits - hits).toBe(depth);
      // 祖先100段でも頂点512個は1度分しか読まない（時刻や機械速度に依存しない）。
      expect(read.mock.calls.length).toBe(points.length);
      // 覚えに残る座標の列も、祖先ごとの平らな写しではない。参照が同じ物は1度だけ数える。
      const seen = new Set<object>();
      const stack: unknown[] = [...memo.entries.values()].map((entry) => entry.signature);
      let scalars = 0;
      while (stack.length > 0) {
        const value = stack.pop();
        if (typeof value === 'number' || typeof value === 'string') { scalars++; continue; }
        if (typeof value !== 'object' || value === null || seen.has(value)) continue;
        seen.add(value);
        stack.push(...Object.values(value));
      }
      expect(scalars).toBeLessThanOrEqual(points.length * 2 + depth * 4);
    } finally {
      read.mockRestore();
    }
  });
  it('同じ面を別の id で組んでも木の値が同じなら当たり、違う座標・欠けた頂点は調べ直す', () => {
    const aggs = [{ id: 'root' }, { id: 'nested', parent: 'root' }, { id: 'other' }];
    const material = (id: string, lon: number, dropVertex = false) => scene([
      { id, parent: 'nested', outer: box(lon, 0, lon + 10, 10), dropVertex },
      { id: 'stable', parent: 'other', outer: box(30, 0, 40, 10) },
    ], aggs);
    const memo = createAggregateShapeMemo();
    const check = (s: Scene) => {
      const forest = buildForest(s.features);
      expect(dump(checkAggregateShapes(forest, s.store, memo))).toBe(dump(naiveCheck(forest, s.store)));
    };
    check(material('a', 0));
    expect(memo.hits).toBe(0);
    check(material('b', 0));
    expect(memo.hits).toBe(3);
    check(material('b', 1));
    expect(memo.hits).toBe(4);
    check(material('b', 1, true));
    expect(memo.hits).toBe(5);
    check(material('b', 1));
    expect(memo.hits).toBe(6);
    check(material('b', 1));
    expect(memo.hits).toBe(9);
  });

  it('手組みで子を重ねた森でも、従来どおりの検査結果・順序を保つ', () => {
    const s = scene([{ id: 'a', parent: 'nested', outer: box(0, 0, 10, 10) }],
      [{ id: 'root' }, { id: 'nested', parent: 'root' }]);
    const source = buildForest(s.features);
    const forest = { ...source, childrenOf: new Map(source.childrenOf) };
    forest.childrenOf.set(asFeatureId('nested'), [asFeatureId('a'), asFeatureId('a')]);
    const memo = createAggregateShapeMemo();
    const expected = dump(checkAggregateShapes(forest, s.store));
    expect(dump(checkAggregateShapes(forest, s.store, memo))).toBe(expected);
    expect(dump(checkAggregateShapes(forest, s.store, memo))).toBe(expected);
    expect(memo.hits).toBe(2);
  });

});

describe('B226: 直前と違っても同じ面へ戻った時の判定', () => {
  it('A/B/A/Bの面・失敗を値で比べ、直前でない控えも使う', () => {
    const material = (suffix: string, reverse: boolean, dropVertex: boolean) => {
      const leaves = [
        { id: `a-${suffix}`, parent: 'p', outer: box(172, 0, 182, 10), hole: box(174, 2, 176, 4) },
        { id: `b-${suffix}`, parent: 'p', outer: box(182, 0, 190, 10), dropVertex },
      ];
      return scene(reverse ? [...leaves].reverse() : leaves, [{ id: 'p' }]);
    };
    const memo = createAggregateShapeMemo();
    const check = (s: Scene) => {
      const forest = buildForest(s.features);
      const actual = checkAggregateShapes(forest, s.store, memo);
      expect(actual).toEqual(checkAggregateShapes(forest, s.store));
      expect(dump(actual)).toBe(dump(naiveCheck(forest, s.store)));
      return actual;
    };
    expect(check(material('first', false, false))).toEqual([]);
    expect(check(material('second', false, true))).toEqual([{ kind: HIERARCHY_VIOLATION.ShapeUnresolved, featureIds: [asFeatureId('p')] }]);
    expect(memo.hits).toBe(0);
    expect(check(material('third', false, false))).toEqual([]);
    expect(check(material('fourth', false, true))).toHaveLength(1);
    expect(memo.hits).toBe(2);
    // 下位領域の並びを変えれば別の和の入力。元の2つと同じと扱わない。
    check(material('fifth', true, true));
    expect(memo.hits).toBe(2);
    check(material('sixth', true, true));
    expect(memo.hits).toBe(3);
    // 2つより前の控えを無限に保持しない。
    check(material('seventh', false, false));
    expect(memo.hits).toBe(3);
  });

  it('A/B/Aと、別の形・入れ子・壊れた形を混ぜた500回の列', () => {
    const memo = createAggregateShapeMemo();
    for (let i = 0; i < 500; i += 1) {
      const seed = Math.floor(i / 5) * 2 + (i % 5 === 1 || i % 5 === 3 ? 1 : 0);
      const s = randomScene(seed);
      const forest = buildForest(s.features);
      const actual = checkAggregateShapes(forest, s.store, memo);
      expect(actual).toEqual(checkAggregateShapes(forest, s.store));
      expect(dump(actual)).toBe(dump(naiveCheck(forest, s.store)));
    }
  });
});

describe('B226: 追加の控えの上限と形以外の検査', () => {
  it('形が帰ってきても、その年のほかの階層検査は省かない', () => {
    const make = (shift: number) => scene([
      { id: 'a', parent: 'p', outer: box(0 + shift, 0, 10 + shift, 10) },
      { id: 'b', parent: 'p', outer: box(10 + shift, 0, 20 + shift, 10) },
    ], [{ id: 'p' }]);
    const memo = createAggregateShapeMemo();
    for (const shift of [0, 1]) {
      const s = make(shift);
      expect(validateHierarchy(s.features, { vertexStore: s.store, aggregateShapeMemo: memo }).ok).toBe(true);
    }
    const s = make(0);
    const lost = createAggregateFeature(asFeatureId('lost'), createBasicAttributes('lost', 0, 0), COLOR, [], {
      parentId: asFeatureId('gone'),
    });
    const features = [...s.features, lost];
    const result = validateHierarchy(features, { vertexStore: s.store, aggregateShapeMemo: memo });
    expect(memo.hits).toBe(1);
    expect(result).toEqual(validateHierarchy(features, { vertexStore: s.store }));
    expect(result.violations).toContainEqual({ kind: HIERARCHY_VIOLATION.DanglingParent, featureIds: [asFeatureId('lost')] });
  });

  it('多くの集約地物が面を替えても、古い控えを際限なく残さない', () => {
    const count = 4100;
    const make = (shift: number) => scene(Array.from({ length: count }, (_, i) => ({
      id: `leaf${i}`, parent: `p${i}`, outer: box(shift, 0, shift+1, 1),
    })), Array.from({ length: count }, (_, i) => ({ id: `p${i}` })));
    const memo = createAggregateShapeMemo();
    const check = (shift: number) => {
      const s = make(shift);
      expect(checkAggregateShapes(buildForest(s.features), s.store, memo)).toEqual([]);
      expect(memo.previousFlat.size).toBeLessThanOrEqual(4096);
      expect(memo.previousFlatValues).toBe([...memo.previousFlat.values()].reduce((sum, e) => sum + e.signature.values.length, 0));
    };
    check(0);
    expect(memo.previousFlat.size).toBe(0);
    check(1);
    expect(memo.previousFlat.size).toBe(4096);
    expect(memo.previousFlat.has(asFeatureId('p0'))).toBe(false);
    expect(memo.previousFlat.has(asFeatureId('p4099'))).toBe(true);
    check(0);
  }, 30_000);

  it('座標の列が長い控えも、全体の値の数で制限する', () => {
    const count = 230;
    const points = 450;
    const make = (shift: number) => {
      const outer = Array.from({ length: points }, (_, i) => {
        const angle = 2 * Math.PI * i / points;
        return c(shift + 2 * Math.cos(angle), 2 * Math.sin(angle));
      });
      return scene(Array.from({ length: count }, (_, i) => ({ id: `a${i}`, parent: `p${i}`, outer })),
        Array.from({ length: count }, (_, i) => ({ id: `p${i}` })));
    };
    const memo = createAggregateShapeMemo();
    for (const shift of [0, 1, 2]) {
      const s = make(shift);
      expect(checkAggregateShapes(buildForest(s.features), s.store, memo)).toEqual([]);
      expect(memo.previousFlatValues).toBe([...memo.previousFlat.values()].reduce((sum, e) => sum + e.signature.values.length, 0));
      expect(memo.previousFlatValues).toBeLessThanOrEqual(200_000);
    }
    expect(memo.previousFlat.size).toBeLessThan(count);
    expect(memo.previousFlat.size).toBeGreaterThan(200);
    expect(memo.previousFlat.has(asFeatureId('p0'))).toBe(false);
  }, 30_000);
});

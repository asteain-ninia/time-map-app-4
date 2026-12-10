// 子の和が半周を超える集約地物の隙間の判定。
//
// 途中の和に経度 180 度以上の辺があると、次の整列で別の形（裏回り）になり、子の間の隙間が見えなく
// なる。`checkAggregateShapes` は確定前の検査なので、見逃すと隙間のある集約地物が確定する。
//
// 和を作るたびに整列の基準の経度を取り直すと、和が育つにつれて基準が動き、下位領域の並びで答えが
// 変わった（B231。誤りのほとんどは本当の隙間の見落とし）。下の「並びによらない」の組は、極を覆う
// 升目・世界中に散る植民地・世界を一周する帯・でたらめな幅の広い升目で、どの並びでも正しい答えに
// なることを見る。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { wrapLonDeg } from '../geo/index';
import { difference, isOk, union } from '../geometry/boolean-ops';
import type { GeoMultiPolygon, GeoPolygon } from '../geometry/types';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { buildForest } from './forest';
import { resolveFeatureArea } from './resolve-shape';
import { checkAggregateShapes, HIERARCHY_VIOLATION, interChildGap } from './validate';

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const AGG = asFeatureId('AGG');
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const box = (w: number, s: number, e: number, n: number): WorldCoordinate[] => [
  c(w, s),
  c(e, s),
  c(e, n),
  c(w, n),
];

interface Child {
  readonly id: string;
  readonly outer: readonly WorldCoordinate[];
  readonly hole?: readonly WorldCoordinate[];
}

function run(children: readonly Child[]) {
  const { forest, store } = build(children);
  return checkAggregateShapes(forest, store).map((v) => v.kind);
}

function build(children: readonly Child[]) {
  const vertices: Vertex[] = [];
  let n = 0;
  const mint = (ring: readonly WorldCoordinate[]) =>
    ring.map((q) => {
      const v = createVertex(asVertexId(`v${(n += 1)}`), c(wrapLonDeg(q.lon), q.lat));
      vertices.push(v);
      return v.id;
    });
  const features: Feature[] = children.map((k) => {
    const outerId = asRingId(`${k.id}-o`);
    const rings: Ring[] = [createTerritoryRing(outerId, mint(k.outer))];
    if (k.hole !== undefined) rings.push(createHoleRing(asRingId(`${k.id}-h`), mint(k.hole), outerId));
    return createLeafFeature(
      asFeatureId(k.id),
      createBasicAttributes(k.id, 0, 0),
      COLOR,
      createShape(rings),
      { parentId: AGG },
    );
  });
  features.push(
    createAggregateFeature(AGG, createBasicAttributes('AGG', 0, 0), COLOR, children.map((k) => asFeatureId(k.id))),
  );
  return { forest: buildForest(features), store: createVertexStore(vertices) };
}

describe('子の和が半周を超える集約地物', () => {
  it('子の間に囲まれた隙間があれば、隙間と言う', () => {
    expect(
      run([
        { id: 'south-w', outer: box(0, 0, 120, 2) },
        { id: 'south-e', outer: box(120, 0, 240, 2) },
        { id: 'north-w', outer: box(0, 8, 120, 10) },
        { id: 'north-e', outer: box(120, 8, 240, 10) },
        { id: 'west', outer: box(0, 2, 1, 8) },
        { id: 'east', outer: box(239, 2, 240, 8) },
      ]),
    ).toEqual([HIERARCHY_VIOLATION.AggregateShapeMismatch]);
  });

  it('隙間なく並ぶ子には何も言わない', () => {
    expect(
      run([
        { id: 'a', outer: box(0, 0, 120, 10) },
        { id: 'b', outer: box(120, 0, 240, 10) },
        { id: 'c', outer: box(240, 0, 300, 10) },
      ]),
    ).toEqual([]);
  });

  it('子自身の穴は隙間と言わない', () => {
    expect(
      run([
        { id: 'a', outer: box(0, 0, 120, 10) },
        { id: 'b', outer: box(120, 0, 240, 10), hole: box(200, 2, 210, 8) },
        { id: 'c', outer: box(240, 0, 300, 10) },
      ]),
    ).toEqual([]);
  });
});

// --- 下位領域の並びによらない（B231） -----------------------------------------------

/** 連続の経度で書いた四角。辺は 30 度ごとに点を打つ（1 辺が 180 度を超えない）。 */
function strip(w: number, s: number, e: number, n: number): WorldCoordinate[] {
  const steps = Math.max(1, Math.ceil((e - w) / 30));
  const at = (i: number): number => w + ((e - w) * i) / steps;
  const out: WorldCoordinate[] = [];
  for (let i = 0; i < steps; i += 1) out.push(c(at(i), s));
  out.push(c(e, s), c(e, n));
  for (let i = steps - 1; i > 0; i -= 1) out.push(c(at(i), n));
  out.push(c(w, n));
  return out;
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

function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const next = rng(seed);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const GAP = HIERARCHY_VIOLATION.AggregateShapeMismatch;
const verdict = (kinds: readonly string[]): string => (kinds.length === 0 ? 'ok' : kinds.join(','));

/** 並び（そのまま・逆・でたらめ 4 通り）のどれでも、答えが `expected` になる。 */
function expectEveryOrder(children: readonly Child[], expected: 'ok' | typeof GAP): void {
  const orders = [[...children], [...children].reverse(), ...[1, 2, 3, 4].map((s) => shuffled(children, s * 7919))];
  expect(orders.map((o) => verdict(run(o)))).toEqual(orders.map(() => expected));
}

/** 極の冠を升目に切る（`cols` 列 × 緯度 3 段、始まりの経度 -170）。 */
function cap(pole: 'S' | 'N', cols: number, opts: { omit?: number; lake?: number } = {}): Child[] {
  const bands = pole === 'S' ? [-90, -82, -74, -66] : [66, 74, 82, 90];
  const w = 360 / cols;
  const out: Child[] = [];
  for (let col = 0; col < cols; col += 1) {
    for (let row = 0; row < 3; row += 1) {
      // 抜く升と湖のある升は中段（極にも外の縁にも接しない）。
      if (opts.omit === col && row === 1) continue;
      const x0 = -170 + col * w;
      const s = bands[row]!;
      const n = bands[row + 1]!;
      const hole = opts.lake === col && row === 1 ? strip(x0 + w * 0.3, s + 2, x0 + w * 0.7, n - 2) : undefined;
      out.push({ id: `p${String(col)}-${String(row)}`, outer: strip(x0, s, x0 + w, n), ...(hole ? { hole } : {}) });
    }
  }
  return out;
}

/** 緯度 0〜30 の帯を 10 度の升に切る。 */
function band(start: number, width: number, opts: { omit?: number; lake?: number } = {}): Child[] {
  const out: Child[] = [];
  for (let col = 0; col < Math.round(width / 10); col += 1) {
    for (let row = 0; row < 3; row += 1) {
      if (opts.omit === col && row === 1) continue;
      const w = start + col * 10;
      const hole = opts.lake === col && row === 1 ? box(w + 3, 13, w + 7, 17) : undefined;
      out.push({ id: `b${String(col)}-${String(row)}`, outer: box(w, row * 10, w + 10, row * 10 + 10), ...(hole ? { hole } : {}) });
    }
  }
  return out;
}

/** 30 度ごとに散る植民地 12 と、本国の塊（3×3 の升。`kind` が gap なら真ん中が抜け、lake なら真ん中に湖）。 */
function colonies(clusterAt: number, kind: 'gap' | 'full' | 'lake'): Child[] {
  const out: Child[] = [];
  for (let k = 0; k < 12; k += 1) {
    const w = -175 + k * 30;
    if (Math.abs(((w - clusterAt + 540) % 360) - 180) < 12) continue; // 塊と重ならないように
    out.push({ id: `col${String(k)}`, outer: box(w, -40 + (k % 5) * 15, w + 4, -36 + (k % 5) * 15) });
  }
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      if (kind === 'gap' && i === 1 && j === 1) continue;
      const w = clusterAt - 3 + i * 2;
      const s = 20 + j * 2;
      const hole = kind === 'lake' && i === 1 && j === 1 ? box(w + 0.5, s + 0.5, w + 1.5, s + 1.5) : undefined;
      out.push({ id: `cl${String(i)}${String(j)}`, outer: box(w, s, w + 2, s + 2), ...(hole ? { hole } : {}) });
    }
  }
  return out;
}

/**
 * でたらめな幅の広い升目（全体の経度の幅 240〜350 度）。升の抜け・升自身の穴・離れた升・少し
 * 重なる升・斜めの辺を混ぜる。辺は 30 度ごとに点を打つ。
 */
function wideScene(seed: number): Child[] {
  const next = rng(seed);
  const int = (n: number): number => Math.floor(next() * n);
  const pick = <T,>(xs: readonly T[]): T => xs[int(xs.length)]!;
  const cols = 3 + int(6);
  const rows = 1 + int(4);
  const stride = pick([1, 1, 1, 1.5, 0.9]);
  const cellW = (240 + next() * 110) / (cols * stride);
  const cellH = pick([2, 5, 10]);
  const lon0 = pick([0, -120, 150, 170, 175, -179, 60, -180]);
  const lat0 = pick([0, -40, 30, 60]);
  const skewed = next() < 1 / 3;
  const shift = (a: number, b: number, salt: number): number =>
    skewed ? ((((a * 31 + b * 17 + salt * 7 + seed) % 7) + 7) % 7 - 3) / 30 : 0;
  const corner = (w: number, s: number, col: number, row: number, dx: number, dy: number): WorldCoordinate => {
    const a = stride === 1 ? col + dx : col * 2 + dx;
    const b = stride === 1 ? row + dy : row * 2 + dy;
    return c(w + dx * cellW + shift(a, b, 1) * cellW, s + dy * cellH + shift(a, b, 2) * cellH);
  };
  const seg = (p: WorldCoordinate, q: WorldCoordinate): WorldCoordinate[] => {
    const k = Math.max(1, Math.ceil(Math.abs(q.lon - p.lon) / 30));
    return Array.from({ length: k }, (_, i) => c(p.lon + ((q.lon - p.lon) * i) / k, p.lat + ((q.lat - p.lat) * i) / k));
  };
  const out: Child[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (next() < 0.2) continue;
      const w = lon0 + col * cellW * stride;
      const s = lat0 + row * cellH * stride;
      const hole = next() < 0.15 ? strip(w + cellW * 0.25, s + cellH * 0.25, w + cellW * 0.75, s + cellH * 0.75) : undefined;
      const p = [0, 1, 2, 3].map((k) => corner(w, s, col, row, k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0));
      out.push({
        id: `t${String(col)}-${String(row)}`,
        outer: [...seg(p[0]!, p[1]!), ...seg(p[1]!, p[2]!), ...seg(p[2]!, p[3]!), ...seg(p[3]!, p[0]!)],
        ...(hole ? { hole } : {}),
      });
    }
  }
  return shuffled(out, seed);
}

/**
 * 正しい答え: 升目を作ったときの連続の経度のまま（整列も経度の畳み込みもせず）、同じ手順
 * （和の穴から下位領域自身の穴を引く）で隙間を見る。全体の幅が 360 度未満なので、平らな図形の
 * 和がそのまま球の上の和になる。
 */
function truth(children: readonly Child[]): 'ok' | typeof GAP {
  const ok = (r: ReturnType<typeof union>): GeoMultiPolygon => {
    if (!isOk(r)) throw new Error('正しい答えの集合演算が弾かれた');
    return r.result;
  };
  const holes = (a: GeoMultiPolygon): GeoMultiPolygon => ok(difference(a.map((p) => [p[0]!] as GeoPolygon), a));
  const areas = children.map((k) => ok(union([], [[k.outer, ...(k.hole ? [k.hole] : [])] as GeoPolygon])));
  const unionHoles = holes(areas.reduce((acc, a) => ok(union(acc, a)), [] as GeoMultiPolygon));
  const ownHoles = areas.map(holes).reduce((acc, a) => ok(union(acc, a)), [] as GeoMultiPolygon);
  return ok(difference(unionHoles, ownHoles)).length > 0 ? GAP : 'ok';
}

/**
 * 入れ子の集約地物の場面の違反（`種類:集約地物の id` を並べ替えたもの）。`groups` は直接の上位領域
 * ごとの葉、`aggs` は集約地物と、その上位領域。`reverse` なら葉と集約地物の並びを逆にする。
 */
function runNested(
  groups: readonly { readonly parent: string; readonly children: readonly Child[] }[],
  aggs: readonly { readonly id: string; readonly parent?: string }[],
  reverse: boolean,
): string[] {
  const vertices: Vertex[] = [];
  const mint = (owner: string, tag: string, ring: readonly WorldCoordinate[]) =>
    ring.map((q, i) => {
      const v = createVertex(asVertexId(`${owner}-${tag}${String(i)}`), c(wrapLonDeg(q.lon), q.lat));
      vertices.push(v);
      return v.id;
    });
  const leaves = groups.flatMap((g) => g.children.map((k) => ({ ...k, parent: g.parent })));
  const leafFeatures: Feature[] = leaves.map((k) => {
    const outerId = asRingId(`${k.id}-o`);
    const rings: Ring[] = [createTerritoryRing(outerId, mint(k.id, 'o', k.outer))];
    if (k.hole !== undefined) rings.push(createHoleRing(asRingId(`${k.id}-h`), mint(k.id, 'h', k.hole), outerId));
    return createLeafFeature(asFeatureId(k.id), createBasicAttributes(k.id, 0, 0), COLOR, createShape(rings), {
      parentId: asFeatureId(k.parent),
    });
  });
  const aggFeatures: Feature[] = aggs.map((a) =>
    createAggregateFeature(
      asFeatureId(a.id),
      createBasicAttributes(a.id, 0, 0),
      COLOR,
      [...leaves.filter((k) => k.parent === a.id).map((k) => asFeatureId(k.id)), ...aggs.filter((b) => b.parent === a.id).map((b) => asFeatureId(b.id))],
      a.parent === undefined ? {} : { parentId: asFeatureId(a.parent) },
    ),
  );
  const features = reverse ? [...leafFeatures, ...aggFeatures].reverse() : [...leafFeatures, ...aggFeatures];
  return checkAggregateShapes(buildForest(features), createVertexStore(vertices))
    .map((v) => `${v.kind}:${v.featureIds[0]!}`)
    .sort();
}

const prefixed = (prefix: string, children: readonly Child[]): Child[] => children.map((k) => ({ ...k, id: `${prefix}${k.id}` }));

describe('下位領域の並びによらず、同じ答えを出す（B231）', () => {
  it('極を覆う升目: 中段の升が抜ければ隙間、抜けなしや升の湖は隙間でない', () => {
    for (const pole of ['S', 'N'] as const) {
      for (const cols of [4, 6]) {
        expectEveryOrder(cap(pole, cols), 'ok');
        for (let col = 0; col < cols; col += 1) expectEveryOrder(cap(pole, cols, { omit: col }), GAP);
        expectEveryOrder(cap(pole, cols, { lake: 1 }), 'ok');
      }
    }
  });

  it('格子に乗らない座標（B148 より前のファイル）で接する升目の、囲まれた隙間を見落とさない', () => {
    // 上下の列は同じ座標 10.00000006 で東西に分かれ、中段の真ん中（経度 5〜15）が空いている。
    // 離れた所の葉 3 つで経度の残り（20〜360.00000004）を覆うので、下位領域の全体は一周する。
    const cut = 10.00000006;
    const west = 0.00000004;
    const children: Child[] = [
      { id: 'sw', outer: box(west, 0, cut, 10) },
      { id: 'se', outer: box(cut, 0, 20, 10) },
      { id: 'nw', outer: box(west, 20, cut, 30) },
      { id: 'ne', outer: box(cut, 20, 20, 30) },
      { id: 'mw', outer: box(west, 10, 5, 20) },
      { id: 'me', outer: box(15, 10, 20, 20) },
      { id: 'far1', outer: box(20, -50, 140, -40) },
      { id: 'far2', outer: box(140, -50, 260, -40) },
      { id: 'far3', outer: box(260, -50, 360 + west, -40) },
    ];
    expectEveryOrder(children, GAP);
    // 真ん中を埋めれば隙間でない。
    expectEveryOrder([...children, { id: 'mid', outer: box(5, 10, 15, 20) }], 'ok');
  });

  it('1 枚で一周する面（南極大陸）は、赤道の小国と並べても、湖があっても隙間でない', () => {
    const antarctica = strip(-180, -90, 180, -65);
    const small = { id: 'x', outer: box(0, 0, 10, 10) };
    expectEveryOrder([{ id: 'ant', outer: antarctica }], 'ok');
    expectEveryOrder([{ id: 'ant', outer: antarctica }, small], 'ok');
    expectEveryOrder([{ id: 'ant', outer: antarctica, hole: strip(40, -80, 60, -72) }, small], 'ok');
    expectEveryOrder([{ id: 'ant', outer: antarctica, hole: strip(170, -80, 178, -72) }, small], 'ok');
  });

  it('世界中に散る植民地と本国の塊: 塊の真ん中が抜ければ隙間、埋まっていれば湖があっても隙間でない', () => {
    for (const at of [-178, 0, 66, 68, 170]) {
      expectEveryOrder(colonies(at, 'gap'), GAP);
      expectEveryOrder(colonies(at, 'full'), 'ok');
      expectEveryOrder(colonies(at, 'lake'), 'ok');
    }
  });

  it('幅 350 度の帯と世界を一周する帯: 中段の升が抜ければ隙間', () => {
    expectEveryOrder(band(-60, 350), 'ok');
    expectEveryOrder(band(-60, 350, { omit: 1 }), GAP);
    expectEveryOrder(band(-60, 350, { omit: 33 }), GAP);
    expectEveryOrder(band(-60, 350, { lake: 33 }), 'ok');
    expectEveryOrder(band(-60, 360), 'ok');
    expectEveryOrder(band(-60, 360, { omit: 1 }), GAP);
    expectEveryOrder(band(-170, 360, { omit: 18 }), GAP);
  });

  it('入れ子の集約地物: 幅の広い下位の集約地物どうしの境の隙間は上の集約地物、下位の中の隙間は下位の集約地物だけ', () => {
    const outerGap = `${GAP}:outer`;
    const two = [{ id: 'outer' }, { id: 'west', parent: 'outer' }, { id: 'east', parent: 'outer' }];
    // west（-170〜10）と east（10〜190）で一周する。east の西の端の中段の升を抜くと、east だけでは
    // 西が開いていて隙間でなく、west と並べると囲まれる。
    const west = { parent: 'west', children: prefixed('w', band(-170, 180)) };
    for (const reverse of [false, true]) {
      expect(runNested([west, { parent: 'east', children: prefixed('e', band(10, 180, { omit: 0 })) }], two, reverse)).toEqual([outerGap]);
      expect(runNested([west, { parent: 'east', children: prefixed('e', band(10, 180)) }], two, reverse)).toEqual([]);
      // 幅 300 度の下位の集約地物の中の隙間と、隣に並ぶ葉。
      const inner = [{ id: 'outer' }, { id: 'inner', parent: 'outer' }];
      const side = { parent: 'outer', children: [{ id: 'side', outer: box(240, 0, 250, 30) }] };
      expect(runNested([{ parent: 'inner', children: band(-60, 300, { omit: 1 }) }, side], inner, reverse)).toEqual([`${GAP}:inner`]);
      expect(runNested([{ parent: 'inner', children: band(-60, 300, { lake: 5 }) }, side], inner, reverse)).toEqual([]);
    }
  });

  it('でたらめな幅の広い升目 150 通り: そのままの並びでも逆でも、一周の経路に通しても正しい答え', () => {
    let gaps = 0;
    for (let seed = 1; seed <= 150; seed += 1) {
      const children = wideScene(seed);
      if (children.length === 0) continue;
      const expected = truth(children);
      if (expected === GAP) gaps += 1;
      expect([verdict(run(children)), verdict(run([...children].reverse()))]).toEqual([expected, expected]);
      // 一周しない形を、一周する形の経路（±360 度の写しを並べて、窓の中の穴だけを数える）に通す。
      const { forest, store } = build(children);
      const areas = children.map((k) => {
        const r = resolveFeatureArea(forest, store, asFeatureId(k.id));
        if (r.status !== 'ok') throw new Error('下位領域の面が解決できない');
        return r.area;
      });
      const forced = interChildGap(areas, { ref: 0, wraps: true });
      expect(forced === undefined ? 'unresolved' : forced ? GAP : 'ok').toBe(expected);
    }
    // 入力が偏って「隙間なし」しか比べていない、ということが無いこと。
    expect(gaps).toBeGreaterThan(10);
  });
});

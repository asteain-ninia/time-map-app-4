// U10 受け入れ検査 — 末端地物の組の排他検出（FR-26 / FR-27）と、その候補を絞る空間索引（NFR 5.1 /
// 5.2）。題名に criterion の付いた describe は specs/U10.md の受け入れ基準に対応する。

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import { createCoordinate } from '../coordinate';
import { asFeatureId, type FeatureId } from '../ids';
import { wrapLonDeg } from '../geo/longitude';
import { checkMultiPolygonInvariants } from '../geometry/invariants';
import { isSliverPolygon } from '../geometry/sliver';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from '../geometry/types';
import { netLonLatArea } from '../promotion/subtract-across-seam';
import * as bbox from './bbox';
import { square } from './fixtures';
import {
  createOverlapRecall,
  detectTerminalOverlapSteps,
  detectTerminalOverlaps,
  detectTerminalOverlapsNaive,
  type OverlapPair,
  type PredicateCounter,
  type TerminalShape,
} from './overlap';

function id(s: string): FeatureId {
  return asFeatureId(s);
}

function rect(x0: number, y0: number, x1: number, y1: number): GeoMultiPolygon {
  const ring: GeoRing = [
    createCoordinate(x0, y0),
    createCoordinate(x1, y0),
    createCoordinate(x1, y1),
    createCoordinate(x0, y1),
  ];
  return [[ring]];
}

function term(name: string, shape: GeoMultiPolygon): TerminalShape {
  return { id: id(name), shape };
}

/** Set of normalised "a|b" pair keys from a result list, for order-free compare. */
function pairKeys(pairs: readonly OverlapPair[]): Set<string> {
  return new Set(pairs.map((p) => `${p.a}|${p.b}`));
}

function centeredSquare(cx: number, cy: number, half: number): GeoRing {
  return [
    createCoordinate(cx - half, cy - half),
    createCoordinate(cx + half, cy - half),
    createCoordinate(cx + half, cy + half),
    createCoordinate(cx - half, cy + half),
  ];
}

/** Rectangle whose vertices are stored FOLDED per-vertex into [-180, 180): a rect
 * that crosses ±180 gets the intra-ring 179 → −179 jump (the M6 folded class). */
function foldedRect(x0: number, y0: number, x1: number, y1: number): GeoMultiPolygon {
  const ring: GeoRing = [
    createCoordinate(wrapLonDeg(x0), y0),
    createCoordinate(wrapLonDeg(x1), y0),
    createCoordinate(wrapLonDeg(x1), y1),
    createCoordinate(wrapLonDeg(x0), y1),
  ];
  return [[ring]];
}

// 重なりの形は頂点数でなく座標で比べる（頂点数が同じ別の片への置き換えを見逃すため）。
// 両検出器とも同じ量子化済み U06 `intersection` を通るので、形が同じなら座標も一致し、
// 違いは表現（片の順、輪の回転・向き）だけ。正規化して比べる。
// 座標の一致は、両者が同じ地物を基準にしたときだけ保証される。indexed は小さい id、
// naive は入力順が基準なので、以下の性質検査は入力順=id 順（T0, T1, …／ゼロ埋め）にする。

type CanonPoint = readonly [number, number];

function pointLess(a: CanonPoint, b: CanonPoint): boolean {
  return a[0] !== b[0] ? a[0] < b[0] : a[1] < b[1];
}

/** 輪の正規形: 両向きで辞書順最小の頂点から回転し、小さい方の列を採る（回転・向きに依らない）。 */
function canonicalRing(ring: GeoRing): CanonPoint[] {
  const forward: CanonPoint[] = ring.map((c) => [c.lon, c.lat] as const);
  const rotateToMin = (pts: CanonPoint[]): CanonPoint[] => {
    if (pts.length === 0) return pts;
    let min = 0;
    for (let i = 1; i < pts.length; i += 1) {
      if (pointLess(pts[i]!, pts[min]!)) min = i;
    }
    return [...pts.slice(min), ...pts.slice(0, min)];
  };
  const a = rotateToMin(forward);
  const b = rotateToMin([...forward].reverse());
  return JSON.stringify(a) <= JSON.stringify(b) ? a : b;
}

/** 多角形の正規形（文字列）。穴と片を並べ替え、外側の輪は位置 0 のまま（約束）。
 * 正規形が等しいことと、表現の違いを除いて同じ形であることは同値。 */
function canonicalMultiPolygon(mp: GeoMultiPolygon): string {
  const piecesCanon = mp.map((poly) => {
    const outer = canonicalRing(poly[0] ?? []);
    const holes = poly
      .slice(1)
      .map((ring) => JSON.stringify(canonicalRing(ring)))
      .sort();
    return JSON.stringify([JSON.stringify(outer), ...holes]);
  });
  return JSON.stringify([...piecesCanon].sort());
}

/** indexed と naive が同じ組・同じ重なり形（正規化した座標まで）か確かめる。 */
function expectSameDetections(
  indexed: readonly OverlapPair[],
  naive: readonly OverlapPair[],
): void {
  const indexedByKey = new Map(indexed.map((p) => [`${p.a}|${p.b}`, p] as const));
  const naiveByKey = new Map(naive.map((p) => [`${p.a}|${p.b}`, p] as const));
  expect([...indexedByKey.keys()].sort()).toEqual([...naiveByKey.keys()].sort());
  for (const [key, naivePair] of naiveByKey) {
    const indexedPair = indexedByKey.get(key)!;
    expect(canonicalMultiPolygon(indexedPair.overlap)).toBe(
      canonicalMultiPolygon(naivePair.overlap),
    );
  }
}

// Single-turn options isolate non-seam behaviour from the ±360° machinery.
const NO_SEAM = { seamTurns: [0] as const };

// 入力は集約地物を除いた後の一覧（除くことは terminals.test.ts が確かめる）。

describe('criterion 1: only terminals with an area are tested', () => {
  it('empty-shape terminals (points/lines resolved to no area) are ignored', () => {
    const terminals = [term('A', square(0, 0, 10)), term('EMPTY', [])];
    const pairs = detectTerminalOverlaps(terminals, NO_SEAM);
    expect(pairs).toHaveLength(0);
  });
});

describe('criterion 2: positive-area overlap vs boundary contact (FR-26)', () => {
  it('reports a positive-area overlap', () => {
    const pairs = detectTerminalOverlaps(
      [term('A', square(0, 0, 10)), term('B', square(5, 0, 10))],
      NO_SEAM,
    );
    expect(pairKeys(pairs)).toEqual(new Set(['A|B']));
    expect(pairs[0]!.overlap.length).toBeGreaterThan(0);
  });
});

// B227 案 C: 面積を持たない外接矩形の共通部分だけを、積より前に除く。
describe('B227: 外接矩形が線・点で接する組は集合演算を呼ばない', () => {
  it.each([
    ['縦の辺', square(2, 0, 2)],
    ['横の辺', square(0, 2, 2)],
    ['角', square(2, 2, 2)],
  ] as const)('%s', (_name, b) => {
    const terminals = [term('a', square(0, 0, 2)), term('b', b)];
    const counter = { count: 0 };
    expect(detectTerminalOverlaps(terminals, { ...NO_SEAM, counter })).toEqual([]);
    expect(detectTerminalOverlapsNaive(terminals, NO_SEAM)).toEqual([]);
    expect(counter.count).toBe(0);
  });

  it('経度の写しの間で接しても集合演算を呼ばない', () => {
    const terminals = [term('a', rect(178, 0, 180, 2)), term('b', rect(-180, 0, -178, 2))];
    const counter = { count: 0 };
    expect(detectTerminalOverlaps(terminals, { counter })).toEqual([]);
    expect(detectTerminalOverlapsNaive(terminals)).toEqual([]);
    expect(counter.count).toBe(0);
  });

  it.each([1e-7, 3e-8])('正の幅 %s は目盛りにかかわらず集合演算へ渡す', (width) => {
    const terminals = [
      term('a', rect(0, 0, 1, 1)),
      term('b', rect(1 - width, 0.2, 2, 0.8)),
    ];
    const counter = { count: 0 };
    const pairs = detectTerminalOverlaps(terminals, { ...NO_SEAM, counter });
    expect(pairs).toEqual(detectTerminalOverlapsNaive(terminals, NO_SEAM));
    expect(counter.count).toBe(1);
    // 1目盛りと、丸めて接する3/10目盛りを区別するのは引き続きU06。
    expect(pairs).toHaveLength(width === 1e-7 ? 1 : 0);
  });

  it('年を前後して正の重なりから接触に替わっても、覚えの無い積と同じ答えになる', () => {
    const world = (x: number) => [term('a', square(0, 0, 2)), term('b', square(x, 0, 2))];
    const recall = createOverlapRecall();
    const counter = { count: 0 };
    const first = detectTerminalOverlaps(world(1), { ...NO_SEAM, recall, counter });
    expect(first).toEqual(detectTerminalOverlapsNaive(world(1), NO_SEAM));
    expect(first).toHaveLength(1);
    expect(counter.count).toBe(1);
    expect(detectTerminalOverlaps(world(2), { ...NO_SEAM, recall, counter })).toEqual([]);
    expect(counter.count).toBe(1);
    expect(detectTerminalOverlaps(world(1), { ...NO_SEAM, recall, counter })).toEqual(first);
    expect(counter.count).toBe(1);
    const moved = detectTerminalOverlaps(world(1.5), { ...NO_SEAM, recall, counter });
    expect(moved).toEqual(detectTerminalOverlapsNaive(world(1.5), NO_SEAM));
    expect(moved).not.toEqual(first);
    expect(counter.count).toBe(2);
  });
});

describe('criterion 3: candidate narrowing avoids O(n^2) and loses nothing', () => {
  it('predicate calls stay well below N(N-1)/2 for spread-out non-overlapping terminals', () => {
    const n = 40;
    const terminals: TerminalShape[] = [];
    for (let i = 0; i < n; i += 1) {
      terminals.push(term(`F${i}`, square(i * 1000, 0, 1)));
    }
    const counter: PredicateCounter = { count: 0 };
    // 外接矩形の再検査でも離れた組を除けるので、積の回数だけでは索引が総当たりに置き換わっても分からない。
    // 索引から来た組の検査回数も測る。onlyPair と再検査の両方を見ると、それぞれの処理順が変わってもよい。
    let candidateCount = 0;
    const bboxChecks = vi.spyOn(bbox, 'bboxesIntersect');
    try {
      const pairs = detectTerminalOverlaps(terminals, {
        ...NO_SEAM,
        counter,
        onlyPair: () => { candidateCount += 1; return true; },
      });
      expect(pairs).toHaveLength(0);
      expect(candidateCount, '索引から来た組の数').toBeLessThanOrEqual(n);
      expect(bboxChecks.mock.calls.length, '外接矩形の再検査の数').toBeLessThanOrEqual(n);
      expect(counter.count).toBeLessThanOrEqual(n);
    } finally {
      bboxChecks.mockRestore();
    }
  });

  // ±360° の継ぎ目を有効にして、組だけでなく重なりの形まで naive と比べる。
  // 世界中に散らした複数片の地物で、1 組が複数の継ぎ目で重なる場合を作る。
  it('indexed overlap GEOMETRY matches the naive reference with seams on (property)', () => {
    const piece = fc.record({
      x: fc.integer({ min: -200, max: 200 }),
      y: fc.integer({ min: 0, max: 40 }),
      w: fc.integer({ min: 1, max: 40 }),
      h: fc.integer({ min: 1, max: 40 }),
    });
    const feature = fc.array(piece, { minLength: 1, maxLength: 3 });
    fc.assert(
      fc.property(fc.array(feature, { minLength: 0, maxLength: 5 }), (feats) => {
        const terminals = feats.map((pcs, i) =>
          term(
            `T${i}`,
            pcs.map((p) => rect(p.x, p.y, p.x + p.w, p.y + p.h)[0]!),
          ),
        );
        // 既定の継ぎ目（{-1, 0, +1}）で ±360° の写しを通す。
        expectSameDetections(detectTerminalOverlaps(terminals), detectTerminalOverlapsNaive(terminals));
      }),
      { numRuns: 400 },
    );
  });
});

// criterion 3（絞り込み）: 共通の外接矩形に届かない側がある組は積を呼ばずに除く。
// A∩B はその矩形の中なので、届かない側があれば積は空。除いてよいのは積が空の組だけで、
// 本物の重なりを落としてはいけない。落としやすいのは (a) 大きい地物にすっぽり入る小さい地物
// （大きい側の辺が近くに無く、角が内側かを見る判定だけが組を残す）と (b) L 字の欠けに
// 入る地物（重なりは無く、除いても答えは同じでなければならない）。

describe('criterion 3 (narrowing): overlap-box early-reject never drops a detection', () => {
  it('still detects a small terminal fully CONTAINED in a large one (no edge near it)', () => {
    // SMALL は BIG の内側で、BIG の辺は SMALL の外接矩形に届かない。
    // 角が内側かを見る判定だけが組を残す（重なっているので残さなければならない）。
    const pairs = detectTerminalOverlaps(
      [term('BIG', square(0, 0, 100)), term('SMALL', square(40, 40, 5))],
      NO_SEAM,
    );
    expect(pairKeys(pairs)).toEqual(new Set(['BIG|SMALL']));
    expect(pairs[0]!.overlap.length).toBeGreaterThan(0);
  });

  it('does NOT falsely report a feature in the concave notch of an L-shaped wide feature', () => {
    // L は右上が欠けた形で、小さい四角は欠けの中（L の外接矩形の中だが領域の外）にある。除いても
    // 除かなくても答えは「重なり無し」。
    const L: GeoMultiPolygon = [
      [
        [
          createCoordinate(0, 0),
          createCoordinate(100, 0),
          createCoordinate(100, 50),
          createCoordinate(50, 50),
          createCoordinate(50, 100),
          createCoordinate(0, 100),
        ],
      ],
    ];
    const notch = square(60, 60, 20);
    const terminals = [term('L', L), term('NOTCH', notch)];
    expect(detectTerminalOverlaps(terminals, NO_SEAM)).toHaveLength(0);
    expect(detectTerminalOverlapsNaive(terminals, NO_SEAM)).toHaveLength(0);
  });

  it('indexed result matches the naive reference with WIDE and NESTED shapes (property)', () => {
    // 大きく広い外接矩形と小さい形に偏らせ、除く判定と内包の両方を通す。
    const box = fc.record({
      x: fc.integer({ min: -80, max: 80 }),
      y: fc.integer({ min: -80, max: 80 }),
      w: fc.integer({ min: 1, max: 160 }),
      h: fc.integer({ min: 1, max: 160 }),
    });
    fc.assert(
      fc.property(fc.array(box, { minLength: 0, maxLength: 10 }), (boxes) => {
        const terminals = boxes.map((b, i) => term(`T${i}`, rect(b.x, b.y, b.x + b.w, b.y + b.h)));
        expectSameDetections(
          detectTerminalOverlaps(terminals, NO_SEAM),
          detectTerminalOverlapsNaive(terminals, NO_SEAM),
        );
      }),
      { numRuns: 400 },
    );
  });
});

// criterion 3（入力の種類）: 上の性質検査は軸平行な長方形だけなので、難しい種類へ広げる。穴の中の
// 地物は外接矩形に含まれても面積は重ならず、角の判定では組を残して積の計算で判定する。穴と飛び地、
// 折り返した継ぎ目（179 → −179、M6）、辺・角での接触（FR-26）も入れる。目盛り（1e-7）
// 前後のずれでは、除く判定は丸める前の外接矩形、積は量子化した入力を参照する。丸めは単調なので、
// 離れている組が接触になることはあっても正の面積の重なりにはならない。

describe('criterion 3 (input classes): holes / enclaves / seam folds / touches / sub-grid offsets', () => {
  it("still agrees when a terminal sits wholly inside another feature's hole", () => {
    // 内側の地物は穴の中にあり、ドーナツの辺は共通の外接矩形（=内側の地物の外接矩形）に届かない。
    // 角の判定だけが組を残し、積が空と判定される。判定では穴を考慮しない（除く機会を逃すだけの
    // 安全側）。
    const donut: GeoMultiPolygon = [[centeredSquare(0, 0, 20), centeredSquare(0, 0, 8)]];
    const resident: GeoMultiPolygon = [[centeredSquare(0, 0, 5)]];
    const terminals = [term('A', donut), term('B', resident)];
    expect(detectTerminalOverlaps(terminals, NO_SEAM)).toHaveLength(0);
    expect(detectTerminalOverlapsNaive(terminals, NO_SEAM)).toHaveLength(0);
  });

  it('detects a hole resident that DOES cross onto the donut solid', () => {
    // 内側の地物は穴の右の辺をまたいでドーナツの本体に重なるので、正の面積がある。
    const donut: GeoMultiPolygon = [[centeredSquare(0, 0, 20), centeredSquare(0, 0, 8)]];
    const crossing: GeoMultiPolygon = [[centeredSquare(8, 0, 3)]];
    const terminals = [term('A', donut), term('B', crossing)];
    const indexed = detectTerminalOverlaps(terminals, NO_SEAM);
    expect(pairKeys(indexed)).toEqual(new Set(['A|B']));
    expectSameDetections(indexed, detectTerminalOverlapsNaive(terminals, NO_SEAM));
  });

  it('a strict sub-grid separation (3e-8 gap) never flips into a positive-area overlap', () => {
    const terminals = [term('A', rect(0, 0, 10, 10)), term('B', rect(10 + 3e-8, 0, 20, 10))];
    expect(detectTerminalOverlaps(terminals, NO_SEAM)).toHaveLength(0);
    expect(detectTerminalOverlapsNaive(terminals, NO_SEAM)).toHaveLength(0);
  });

  it('an over-grid sliver (1.5e-7) IS a positive-area overlap and the detectors agree on its geometry', () => {
    const terminals = [term('A', rect(0, 0, 10, 10)), term('B', rect(10 - 1.5e-7, 0, 20, 10))];
    const indexed = detectTerminalOverlaps(terminals, NO_SEAM);
    expect(pairKeys(indexed)).toEqual(new Set(['A|B']));
    expectSameDetections(indexed, detectTerminalOverlapsNaive(terminals, NO_SEAM));
  });

  it('indexed === naive across the widened input-class generator (property)', () => {
    const pos = fc.integer({ min: -60, max: 60 });
    const size = fc.integer({ min: 2, max: 30 });

    const rectsFeature: fc.Arbitrary<GeoMultiPolygon[]> = fc
      .array(fc.record({ x: pos, y: pos, w: size, h: size }), { minLength: 1, maxLength: 2 })
      .map((pcs) => [pcs.map((p) => rect(p.x, p.y, p.x + p.w, p.y + p.h)[0]!)]);

    // ドーナツ（[[outer, hole]]）に、穴の中の飛び地と、穴の中だけにある／辺をまたぐ別の地物を任意に
    // 付ける。
    const donutFeatures: fc.Arbitrary<GeoMultiPolygon[]> = fc
      .record({
        cx: pos,
        cy: pos,
        hole: fc.integer({ min: 2, max: 6 }),
        extra: fc.integer({ min: 2, max: 15 }),
        enclave: fc.boolean(),
        resident: fc.constantFrom('none', 'inHole', 'crossing'),
      })
      .map(({ cx, cy, hole, extra, enclave, resident }) => {
        const donutPiece: GeoPolygon = [
          centeredSquare(cx, cy, hole + extra),
          centeredSquare(cx, cy, hole),
        ];
        const donut: GeoMultiPolygon = enclave
          ? [donutPiece, [centeredSquare(cx, cy, 1)]]
          : [donutPiece];
        const out: GeoMultiPolygon[] = [donut];
        // inHole は穴の内側に余白 1 で置く。飛び地があればそれと重なるが、どちらでもよい。
        if (resident === 'inHole') out.push([[centeredSquare(cx, cy, hole - 1)]]);
        if (resident === 'crossing') out.push([[centeredSquare(cx + hole, cy, 2)]]);
        return out;
      });

    // ±180 近くの折り返した継ぎ目（0 < off < w でまたぐ。off = 0 は端が接するだけ）。ずらしたもう一方の地物を
    // 付けると、折り返しの向こうで重なる／接する／離れる組ができる。
    const seamFeatures: fc.Arbitrary<GeoMultiPolygon[]> = fc
      .record({
        y: fc.integer({ min: -40, max: 40 }),
        w: fc.integer({ min: 2, max: 8 }),
        h: fc.integer({ min: 2, max: 10 }),
        off: fc.integer({ min: 0, max: 10 }),
        companion: fc.boolean(),
        shift: fc.integer({ min: -6, max: 6 }),
        dy: fc.integer({ min: -3, max: 3 }),
      })
      .map(({ y, w, h, off, companion, shift, dy }) => {
        const out: GeoMultiPolygon[] = [foldedRect(180 + off - w, y, 180 + off, y + h)];
        if (companion) {
          out.push(foldedRect(180 + off - w + shift, y + dy, 180 + off + shift, y + h + dy));
        }
        return out;
      });

    // 辺か角を共有する 2 つの長方形（接触だけでは報告しない、FR-26。他の地物とは重なってよい）。
    const touchFeatures: fc.Arbitrary<GeoMultiPolygon[]> = fc
      .record({ x: pos, y: pos, w: size, h: size, w2: size, h2: size, corner: fc.boolean() })
      .map(({ x, y, w, h, w2, h2, corner }) => [
        rect(x, y, x + w, y + h),
        corner
          ? rect(x + w, y + h, x + w + w2, y + h + h2)
          : rect(x + w, y, x + w + w2, y + h),
      ]);

    // 向かい合う辺の差が目盛り（1e-7）前後の 2 つの長方形。丸めの境目（.5）を含め、「接触」と
    // 「細片」の両方のケースを作る。
    const microFeatures: fc.Arbitrary<GeoMultiPolygon[]> = fc
      .record({
        x: pos,
        y: pos,
        w: size,
        h: size,
        w2: size,
        eps: fc.constantFrom(
          -2e-7, -1.5e-7, -9e-8, -5.1e-8, -5e-8, -4.9e-8, -1e-8, 0, 1e-8, 4.9e-8, 5e-8, 5.1e-8, 9e-8, 1.5e-7,
        ),
      })
      .map(({ x, y, w, h, w2, eps }) => [
        rect(x, y, x + w, y + h),
        rect(x + w + eps, y, x + w + eps + w2, y + h),
      ]);

    const featureGroup = fc.oneof(
      rectsFeature,
      donutFeatures,
      seamFeatures,
      touchFeatures,
      microFeatures,
    );
    fc.assert(
      fc.property(fc.array(featureGroup, { minLength: 0, maxLength: 3 }), (groups) => {
        const shapes = groups.flat();
        // ゼロ埋めの id で入力順=id 順にし、基準の地物を両検出器でそろえる（冒頭の注記）。
        const terminals = shapes.map((s, i) => term(`T${String(i).padStart(2, '0')}`, s));
        expectSameDetections(
          detectTerminalOverlaps(terminals),
          detectTerminalOverlapsNaive(terminals),
        );
      }),
      { numRuns: 200 },
    );
  });
});

describe('criterion 4: seam-crossing overlap (U05)', () => {
  it('detects an east-edge terminal overlapping a west-edge terminal across the seam', () => {
    // A は連続経度で [175, 185)、B は [-183, -177)。B に +360 すると [177, 183) で A と重なる。
    // 継ぎ目の写しが無いとこの組を見落とす。
    const a = rect(175, 0, 185, 10);
    const b = rect(-183, 0, -177, 10);
    const pairs = detectTerminalOverlaps([term('EAST', a), term('WEST', b)]);
    expect(pairKeys(pairs)).toEqual(new Set(['EAST|WEST']));
  });

  it('does NOT report seam-near terminals that stay apart after wrapping', () => {
    // A は [170, 175]、B は [-175, -170] で +360 すると [185, 190] になり A に届かない。
    const a = rect(170, 0, 175, 10);
    const b = rect(-175, 0, -170, 10);
    const pairs = detectTerminalOverlaps([term('EAST', a), term('WEST', b)]);
    expect(pairs).toHaveLength(0);
  });

  it('never reports a feature as overlapping its own ±360° replica', () => {
    const a = rect(-10, 0, 10, 10);
    const pairs = detectTerminalOverlaps([term('ONLY', a)]);
    expect(pairs).toHaveLength(0);
  });

  // M6: 継ぎ目をまたぐ末端地物が折り返して保存されると、輪の中で 179 → −179 と跳ぶ。そのまま読むと
  // 外接矩形が世界を逆回りに約 358°（[−179, 179]）広がり、遠い地物がその中に入って見かけの重なりが
  // 出る。正規化すると約 2° 幅で、2 つは離れている。
  it('does NOT report a folded seam-crossing leaf as overlapping a distant Greenwich terminal (no phantom 358° bbox)', () => {
    const folded: GeoMultiPolygon = [
      [
        [
          createCoordinate(179, 0),
          createCoordinate(-179, 0),
          createCoordinate(-179, 10),
          createCoordinate(179, 10),
        ],
      ],
    ];
    const greenwich = rect(-1, 2, 1, 8);
    const pairs = detectTerminalOverlaps([term('SEAM', folded), term('GREENWICH', greenwich)]);
    expect(pairs).toHaveLength(0);
    const naive = detectTerminalOverlapsNaive([term('SEAM', folded), term('GREENWICH', greenwich)]);
    expect(naive).toHaveLength(0);
  });

  it('DOES detect two folded seam-crossing leaves that genuinely overlap near the antimeridian', () => {
    const a: GeoMultiPolygon = [
      [
        [
          createCoordinate(178, 0),
          createCoordinate(-179, 0),
          createCoordinate(-179, 10),
          createCoordinate(178, 10),
        ],
      ],
    ];
    const b: GeoMultiPolygon = [
      [
        [
          createCoordinate(179, 2),
          createCoordinate(-178, 2),
          createCoordinate(-178, 8),
          createCoordinate(179, 8),
        ],
      ],
    ];
    const pairs = detectTerminalOverlaps([term('A', a), term('B', b)]);
    expect(pairKeys(pairs)).toEqual(new Set(['A|B']));
  });
});

describe('criterion 7: multiple overlaps and multiple pieces (教訓5.1)', () => {
  it('reports every pair when one terminal overlaps several others', () => {
    // Center C overlaps L, R and T. (L–T and R–T overlap too; only the pairs with C are asserted.)
    const c = square(0, 0, 10);
    const l = square(-5, 0, 10);
    const r = square(5, 0, 10);
    const t = square(0, 5, 10);
    const pairs = detectTerminalOverlaps(
      [term('C', c), term('L', l), term('R', r), term('T', t)],
      NO_SEAM,
    );
    const keys = pairKeys(pairs);
    expect(keys.has('C|L')).toBe(true);
    expect(keys.has('C|R')).toBe(true);
    expect(keys.has('C|T')).toBe(true);
  });

  it('keeps all pieces when an overlap splits into disjoint regions', () => {
    // B は A の外から差し込む 2 つの四角で、A∩B は離れた 2 片になる。
    const a = rect(0, 0, 30, 10);
    const pieceLeft: GeoRing = [
      createCoordinate(5, -5),
      createCoordinate(10, -5),
      createCoordinate(10, 5),
      createCoordinate(5, 5),
    ];
    const pieceRight: GeoRing = [
      createCoordinate(20, -5),
      createCoordinate(25, -5),
      createCoordinate(25, 5),
      createCoordinate(20, 5),
    ];
    const b: GeoMultiPolygon = [[pieceLeft], [pieceRight]];
    const pairs = detectTerminalOverlaps([term('A', a), term('B', b)], NO_SEAM);
    expect(pairKeys(pairs)).toEqual(new Set(['A|B']));
    expect(pairs[0]!.overlap.length).toBe(2);
  });
});

// criterion 3（形）: 世界中に片を持つ地物どうしは、同じ組が 2 つの継ぎ目で同時に重なりうる。
// 継ぎ目の位置合わせで片は世界 1 周分離れたままなので、どちらの継ぎ目でも正の面積が出る。
// 報告する組は重なりの全体を持つ（受け入れ基準 3「取りこぼさない」/ 教訓 5.1、
// `OverlapPair.overlap` の約束）ので、全ての継ぎ目の片を集める。

describe('criterion 3 (geometry): a pair overlapping at two seam turns keeps both pieces', () => {
  function pieces(...boxes: readonly [number, number, number, number][]): GeoMultiPolygon {
    return boxes.map(([x0, y0, x1, y1]) => rect(x0, y0, x1, y1)[0]!);
  }

  it('indexed overlap geometry equals the naive reference when a pair overlaps at two turns', () => {
    // 組の最初の片で止めると 1 片落とす最小の入力。A の [0, 1] の片と B の [0, 1] の片が
    // 継ぎ目 0 で重なり、A の [−90, −89] の片と B の [−115, −89] の片が世界 1 周ずれて重なる。
    // B の片は最初の片（70 度）に近い側へそろえられ [245, 271] として扱われるため、
    // 保存した座標だけを見ると同じ周回に見える。
    // 2 つの継ぎ目で、同じ組 (A, B) に 2 片の重なりが出る。
    const a = pieces([-90, 0, -89, 1], [0, 0, 1, 1]);
    const b = pieces([70, 0, 86, 1], [0, 0, 1, 1], [-115, 0, -89, 1]);
    const terminals = [term('A', a), term('B', b)];

    const indexed = detectTerminalOverlaps(terminals);
    const naive = detectTerminalOverlapsNaive(terminals);

    // naive が実際に 2 片出すことを確かめる。位置合わせで 1 片に潰れると、この検査は何も検証せずに
    // 通ってしまう。
    expect(naive[0]!.overlap.length).toBe(2);

    expectSameDetections(indexed, naive);
  });
});

describe('pair de-duplication: A,B reported once in normalised order', () => {
  it('reports a single normalised pair regardless of input order', () => {
    const forward = detectTerminalOverlaps(
      [term('B', square(5, 0, 10)), term('A', square(0, 0, 10))],
      NO_SEAM,
    );
    expect(forward).toHaveLength(1);
    const p = forward[0]!;
    expect(p.a).toBe(id('A'));
    expect(p.b).toBe(id('B'));
  });
});

describe('onlyInvolving: 指定した面を含む組だけを調べる', () => {
  const terminals = [
    term('a', rect(0, 0, 2, 2)),
    term('b', rect(1, 0, 3, 2)),
    term('c', rect(2.5, 0, 4, 2)),
    term('d', rect(3.5, 0, 5, 2)),
  ];

  it('その面を含む組だけを返し、他の組は調べない', () => {
    expect(pairKeys(detectTerminalOverlaps(terminals, NO_SEAM))).toEqual(
      new Set(['a|b', 'b|c', 'c|d']),
    );
    expect(
      pairKeys(
        detectTerminalOverlaps(terminals, { ...NO_SEAM, onlyInvolving: new Set([id('a')]) }),
      ),
    ).toEqual(new Set(['a|b']));
    const counter = { count: 0 };
    detectTerminalOverlaps(terminals, { ...NO_SEAM, onlyInvolving: new Set([id('d')]), counter });
    expect(counter.count).toBe(1);
  });

  it('複数の面（共有頂点を動かして形が変わった面の全部）を含む組を返す', () => {
    expect(
      pairKeys(
        detectTerminalOverlaps(terminals, {
          ...NO_SEAM,
          onlyInvolving: new Set([id('a'), id('d')]),
        }),
      ),
    ).toEqual(new Set(['a|b', 'c|d']));
  });

  it('空の集合なら何も調べない', () => {
    const counter = { count: 0 };
    expect(
      detectTerminalOverlaps(terminals, { ...NO_SEAM, onlyInvolving: new Set(), counter }),
    ).toEqual([]);
    expect(counter.count).toBe(0);
  });
});

describe('前に調べた組の積の覚え（後の年の切れ目を続けて調べるとき）', () => {
  // 継ぎ目をまたいで、写し（±360 度）とだけ重なる組も入れる。
  const world = (dx: number): TerminalShape[] => [
    term('a', rect(0, 0, 2, 2)),
    term('b', rect(1 + dx, 0, 3, 2)),
    term('c', rect(178, 0, 181, 2)),
    term('d', rect(-180, 1, -177, 3)),
    term('e', rect(2, 0, 4, 2)),
  ];

  it('別のオブジェクトでも座標が同じなら集合演算を呼び直さず、同じ答えを同じ順で返す', () => {
    const recall = createOverlapRecall();
    const counter = { count: 0 };
    const first = detectTerminalOverlaps(world(0), { recall, counter });
    expect(pairKeys(first)).toEqual(new Set(['a|b', 'b|e', 'c|d']));
    const calls = counter.count;
    expect(calls).toBeGreaterThan(0);
    expect(detectTerminalOverlaps(world(0), { recall, counter })).toEqual(first);
    expect(counter.count).toBe(calls);
  });

  it('1 つの面が動けば、その面を含む組だけを計算し直し、覚えの無い検出と同じ答えになる', () => {
    const recall = createOverlapRecall();
    detectTerminalOverlaps(world(0), { recall });
    const counter = { count: 0 };
    const moved = detectTerminalOverlaps(world(0.25), { recall, counter });
    expect(moved).toEqual(detectTerminalOverlaps(world(0.25)));
    expect(moved).not.toEqual(detectTerminalOverlaps(world(0)));
    expect(counter.count).toBe(2); // a|b と b|e
  });
});

describe('組の鍵は、区切りの文字を含む id でも別の組と混ざらない（B137 の審査）', () => {
  it('A=a・B=b(NUL)c の組と C=a(NUL)b・D=c の組を、両方とも別々に返す', () => {
    // id を NUL でつなぐだけのキーにすると、どちらの組も 'a\u0000b\u0000c' になり、後の組が先の組に
    // 形だけ足されて消える。id は任意の文字列を許す。
    const terminals = [
      term('a', square(0, 0, 10)),
      term('b\u0000c', square(5, 0, 10)),
      term('a\u0000b', square(100, 0, 10)),
      term('c', square(105, 0, 10)),
    ];
    const keys = pairKeys(detectTerminalOverlaps(terminals));
    expect(keys).toEqual(new Set(['a|b\u0000c', 'a\u0000b|c']));
    expect(pairKeys(detectTerminalOverlapsNaive(terminals))).toEqual(keys);
  });
});

describe('一直線の片がある形の重なり（B409）', () => {
  it('面積の無い片が混ざっても、本物の重なりを見落とさない', () => {
    // 一直線の部分と有効な面を持つ形が、両方を覆う面と重なる。積の出力で一直線の輪郭を
    // エラーにすると「重なり無し」と扱われて本物の重なりが消えるので、出力で除外する。
    const collinear: GeoRing = [
      createCoordinate(0, 0),
      createCoordinate(0.1, 0.3),
      createCoordinate(0.3, 0.9),
    ];
    const land: GeoMultiPolygon = [[collinear], [square(10, 10, 5)[0]![0]!]];
    const pairs = detectTerminalOverlaps(
      [term('a', land), term('b', rect(-1, -1, 19, 19))],
      NO_SEAM,
    );
    expect(pairKeys(pairs)).toEqual(new Set(['a|b']));
    expect(pairs[0]!.overlap).toHaveLength(1);
  });
});

describe('共通部分の丸めが壊れる形の重なり（B457）', () => {
  // どれも B の角が A の辺の線の上を目盛りへ丸めた点で、度の大きさで重なっている。
  // 丸めた輪が検査に落ちるかカーネルが例外を投げると「重なり無し」と返してしまう。
  const face = (...points: readonly (readonly [number, number])[]): GeoMultiPolygon => [
    [points.map(([lon, lat]) => createCoordinate(lon, lat))],
  ];
  const cases: readonly { name: string; a: GeoMultiPolygon; b: GeoMultiPolygon; area: number }[] = [
    {
      name: '大きな重なりの横の細片が 2 点に潰れる',
      a: face([5, 7], [-7, -15], [17, -20]),
      b: face([8.0463114, 0.1457994], [15, -18], [-2.3501464, -6.4752684]),
      area: 117.3464,
    },
    {
      name: '尖った先で、丸めた辺どうしが交わる',
      a: face([-6, -4], [-6, 12], [5, -11]),
      b: face([-1.0381304, 1.6251818], [-6, -0.6949926], [-0.9449821, -7.2168296]),
      area: 22.0445,
    },
    {
      name: '重なりが 2 片に分かれ、丸めた片どうしが重なる',
      a: face([-20, 1], [-4, -2], [4, -7]),
      b: face([-2.0815046, -3.1990596], [-8.5226542, -2.8257819], [20, -9], [-8.9648248, -1.0690954]),
      area: 5.3225,
    },
    {
      name: 'カーネルが例外を投げる',
      a: face([14, 11], [20, 2], [-5, -8]),
      b: face([2.1339925, -0.8660075], [20, 2], [-18, 13]),
      area: 46.7502,
    },
  ];

  for (const { name, a, b, area } of cases) {
    it(`${name}形でも、重なりとその範囲を答える`, () => {
      const pairs = detectTerminalOverlaps([term('a', a), term('b', b)], NO_SEAM);
      expect(pairKeys(pairs)).toEqual(new Set(['a|b']));
      expect(netLonLatArea(pairs[0]!.overlap)).toBeCloseTo(area, 3);
      expect(checkMultiPolygonInvariants(pairs[0]!.overlap)).toEqual([]);
    });
  }

  it('日付変更線をまたいで保存された面どうしでも同じ', () => {
    const shifted = (mp: GeoMultiPolygon): GeoMultiPolygon =>
      mp.map((poly) => poly.map((ring) => ring.map((p) => createCoordinate(wrapLonDeg(p.lon + 180), p.lat))));
    const { a, b, area } = cases[0]!;
    const pairs = detectTerminalOverlaps([term('a', shifted(a)), term('b', shifted(b))]);
    expect(pairKeys(pairs)).toEqual(new Set(['a|b']));
    expect(netLonLatArea(pairs[0]!.overlap)).toBeCloseTo(area, 3);
  });

  it('共通部分が目盛りより細く、丸めると面積が残らない組は、今までどおり重なりと言わない', () => {
    // 2 点に潰れた輪だけが残る形。輪を落とすと何も残らない。
    const a = face(
      [159.3030443, 59.3348859], [158.0154348, 60.4026117], [156.7494702, 62.6133577], [155.039661, 64.6365311],
      [151.9148364, 61.9170192], [152.9385384, 59.7779269], [152.5025679, 58.0804885], [154.2150429, 57.69127],
      [154.8973126, 55.9386226], [156.5560018, 55.7783634], [158.6498929, 55.656673], [158.4351972, 58.5811217],
    );
    const b = face(
      [158.5146381, 57.8320425], [158.4351972, 58.5811217], [159.3030443, 59.3348859], [158.0154348, 60.4026117],
      [156.7494702, 62.6133577], [155.1470415, 64.5094706], [155.039661, 64.6365311], [164.3823817, 54.8287736],
    );
    expect(detectTerminalOverlaps([term('a', a), term('b', b)], NO_SEAM)).toEqual([]);
  });
});

describe('座標の目盛りより細い重なりの見分け（B457 の残り）', () => {
  // 全体が目盛りより細い片は、削っても丸めで元へ戻ることがある。検出処理はこの重なりも返し、印
  // （`belowGrid`）を付ける。数えない処理はこの印で見分ける。
  const cells = (...points: readonly (readonly [number, number])[]): GeoMultiPolygon => [
    [points.map(([x, y]) => createCoordinate(x / 1e7, y / 1e7))],
  ];
  // 針の形の面 B を残して A を削った後の 2 つの面。A の片の角が B の辺から 1 目盛り以内に丸まり、
  // 長さ約 0.24 度・太さ約 0.18 目盛りの三角が共通部分に残る。
  const thinA: GeoMultiPolygon = [
    ...cells([1054349329, 90658407], [1069737720, 78588699], [1067323034, 102597880]),
    ...cells(
      [1067323037, 102597883], [1069737720, 78588699], [1083741740, 90876807], [1093322534, 105288226],
      [1082307491, 116387813],
    ),
  ];
  const thinB = cells(
    [1069737720, 78588698], [1067323034, 102597880], [1064791558, 127768312], [1064791568, 127768277],
    [1067323037, 102597883],
  );

  it('削った後に残る、太さが 1 目盛りに満たない三角だけの共通部分は、目盛りより細い重なりと見分ける', () => {
    const pairs = detectTerminalOverlaps([term('a', thinA), term('b', thinB)], NO_SEAM);
    expect(pairKeys(pairs)).toEqual(new Set(['a|b']));
    expect(pairs[0]!.belowGrid).toBe(true);
  });

  it.each([1, 2])('幅 %d 目盛りの細長い重なりは、目盛りより細い重なりにしない', (width) => {
    const a = cells([0, 0], [10000000, 0], [10000000, 10000000], [0, 10000000]);
    const b = cells([10000000 - width, 2000000], [20000000, 2000000], [20000000, 8000000], [10000000 - width, 8000000]);
    const pairs = detectTerminalOverlaps([term('a', a), term('b', b)], NO_SEAM);
    expect(pairKeys(pairs)).toEqual(new Set(['a|b']));
    expect(netLonLatArea(pairs[0]!.overlap) * 1e14).toBeCloseTo(width * 6000000, 0);
    expect('belowGrid' in pairs[0]!).toBe(false);
  });

  it('太い片と細い片に分かれる重なりは、目盛りより細い重なりにしない', () => {
    // 上の 2 つの面のそれぞれに、遠くの四角を足す。四角どうしは幅 3 目盛りの帯で重なる。
    const pairs = detectTerminalOverlaps(
      [
        term('a', [...thinA, ...cells([0, 0], [10000000, 0], [10000000, 10000000], [0, 10000000])]),
        term('b', [...thinB, ...cells([9999997, 2000000], [20000000, 2000000], [20000000, 8000000], [9999997, 8000000])]),
      ],
      NO_SEAM,
    );
    expect(pairKeys(pairs)).toEqual(new Set(['a|b']));
    expect('belowGrid' in pairs[0]!).toBe(false);
  });

  it('長く細い重なりの端に小さな土地が付いていれば、目盛りより細い重なりにしない', () => {
    // 長さ約 21 度・太さ 1 目盛り未満の細片の端に、一辺約 6,000 目盛り（約 60 m）の四角が付いている。
    const a = cells([0, 0], [164212337, 138412123], [35315431, 291335593], [-128896906, 152923470]);
    const b = cells(
      [128896906, -152923470], [293109243, -14511347], [164212337, 138412123], [164211657, 138404149],
      [164204363, 138412803], [164200036, 138409156], [164203683, 138404829], [50051190, 42187400], [0, 0],
    );
    const pairs = detectTerminalOverlaps([term('a', a), term('b', b)], NO_SEAM);
    expect(pairKeys(pairs)).toEqual(new Set(['a|b']));
    expect('belowGrid' in pairs[0]!).toBe(false);
  });

  it('途中の頂点が丸めで動いて少し太くなった細片は、目盛りより細い重なりのままにする', () => {
    // 丸める前はどこも幅 0.5 目盛りに満たず、丸めると途中が幅約 0.68 目盛りになる。
    const a: GeoMultiPolygon = [
      ...cells(
        [-1418021349, -321197890], [-1407928583, -333025653], [-1386727485, -349088820], [-1386252961, -343560431],
        [-1362998848, -336414415], [-1363878933, -323559067], [-1379687733, -319088496], [-1381209813, -317542034],
        [-1388743096, -309888073], [-1389153207, -309471393], [-1390945511, -307650377], [-1390946958, -307648906],
        [-1390962831, -307632779], [-1391041692, -307552655], [-1391497456, -307089590], [-1406716505, -311665316],
      ),
      ...cells(
        [-1391497455, -307089590], [-1390946958, -307648906], [-1380048706, -318721740], [-1379687733, -319088496],
        [-1378988346, -303328628],
      ),
    ];
    const b = cells(
      [-1379687731, -319088498], [-1380048706, -318721740], [-1390946958, -307648906], [-1390962831, -307632779],
      [-1391041692, -307552655], [-1391497455, -307089590], [-1391497456, -307089590], [-1398944377, -299523373],
      [-1398944391, -299523361],
    );
    const pairs = detectTerminalOverlaps([term('a', a), term('b', b)], NO_SEAM);
    expect(pairKeys(pairs)).toEqual(new Set(['a|b']));
    expect(pairs[0]!.belowGrid).toBe(true);
  });

  it('丸めた共通部分が細く見えても、丸める前の太さが 1 目盛り以上なら、目盛りより細い重なりにしない', () => {
    // 針の形の面 B の先が A の角から 1 目盛りの所にある。丸める前の共通部分は太さ約 1.5 目盛りの三角で、
    // 丸めた答えは太さ 1 目盛りに満たない。
    const a = cells(
      [-1327657088, 688872963], [-1327447186, 682978044], [-1329521728, 682310889], [-1327845566, 680734621],
      [-1327356227, 679776002], [-1324526263, 680713621], [-1322737821, 676244071], [-1321848342, 676530007],
    );
    const b = cells([-1324526264, 680713620], [-1313853023, 679574101], [-1313853008, 679574121]);
    const pairs = detectTerminalOverlaps([term('a', a), term('b', b)], NO_SEAM);
    expect(pairKeys(pairs)).toEqual(new Set(['a|b']));
    const rounded = pairs[0]!.overlap.map((poly) => poly.map((ring) => ring.map((c) => [c.lon * 1e7, c.lat * 1e7] as const)));
    expect(rounded.every((poly) => isSliverPolygon(poly, 0.75))).toBe(true);
    expect('belowGrid' in pairs[0]!).toBe(false);
  });

  it('総当たり・積の覚えがある検出も同じ印を付ける', () => {
    const world = [term('a', thinA), term('b', thinB)];
    const expected = detectTerminalOverlapsNaive(world, NO_SEAM);
    expect(expected[0]?.belowGrid).toBe(true);
    const recall = createOverlapRecall();
    const counter = { count: 0 };
    expect(detectTerminalOverlaps(world, { ...NO_SEAM, recall, counter })).toEqual(expected);
    expect(counter.count).toBe(1);
    // 別年で積のある組が接触だけになっても、前の印を誤って返さない。
    const touch = [term('a', square(0, 0, 2)), term('b', square(2, 0, 2))];
    expect(detectTerminalOverlaps(touch, { ...NO_SEAM, recall, counter })).toEqual([]);
    expect(counter.count).toBe(1);
    expect(detectTerminalOverlaps(structuredClone(world), { ...NO_SEAM, recall, counter })).toEqual(expected);
    expect(counter.count).toBe(1);
  });
});

describe('区切って進める検出と、調べる組の絞り込み（B490）', () => {
  const terminals = [term('a', square(0, 0, 10)), term('b', square(5, 0, 10)), term('c', square(-5, 0, 10)), term('d', square(0, 5, 10))];

  it('集合演算を 1 回呼ぶたびに区切り、結果は一気に調べたときと同じ', () => {
    const counter: PredicateCounter = { count: 0 };
    const steps = detectTerminalOverlapSteps(terminals, { ...NO_SEAM, counter });
    let yields = 0;
    let step = steps.next();
    while (step.done !== true) {
      expect(counter.count).toBe(yields); // 区切りの間に呼ぶのは多くて 1 回。
      yields += 1;
      step = steps.next();
    }
    expect(yields).toBe(counter.count);
    expect(yields).toBeGreaterThan(3);
    expect(step.value).toEqual(detectTerminalOverlaps(terminals, NO_SEAM));
  });

  it('区切りごとに、調べる組の全部の数と、いま何組目かを返す', () => {
    const progress = [...detectTerminalOverlapSteps(terminals, NO_SEAM)];
    expect(progress).toEqual([1, 2, 3, 4, 5].map((current) => ({ current, total: 5 })));
  });

  it('onlyPair が偽の組は調べず、残りの組の結果は変わらない', () => {
    const counter: PredicateCounter = { count: 0 };
    const only = detectTerminalOverlaps(terminals, { ...NO_SEAM, counter, onlyPair: (a, b) => a === id('a') && b === id('b') });
    expect(counter.count).toBe(1);
    expect(only).toEqual(detectTerminalOverlaps(terminals, NO_SEAM).filter((p) => p.a === id('a') && p.b === id('b')));
    expect(only).toHaveLength(1);
  });
});

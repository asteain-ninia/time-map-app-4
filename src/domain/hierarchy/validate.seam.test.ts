// U08 階層検証の世界シーム整列テスト (audit root cause A の横展開).
//
// checkAggregateShapes は子の派生面積を unionAll で合体し、和が作れるかを見る。子は
// resolveLeafShape の RAW representative 座標由来なので、シームをまたいで隣接する 2 子
// (+179 付近 と −179 付近) は representative 空間で ~360° 離れて格納され得る。整列せず
// union/difference に渡すと、隙間なくタイルしている子同士が逆回り ~358° で散らばり、
// (1) 和が弾かれて ShapeUnresolved を報告、または (2) areasEqualWithinTolerance が誤って
// 不一致を返す。共有ヘルパ alignMultiPolygon / referenceLonForMultiPolygon (単一真実源) で
// 共通 world-turn へ揃えてから演算することを固定する。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  type Feature,
} from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createHoleRing, createTerritoryRing, type Ring } from '../ring';
import { wrapLonDeg } from '../geo/index';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { buildForest } from './forest';
import {
  checkAggregateShapes,
} from './validate';
import { areasEqualWithinTolerance } from './fixtures-area-equality';
import type { GeoMultiPolygon } from '../geometry/types';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

/** Leaf from an explicit coordinate ring (controls seam placement / vertex order). */
function leafFromRing(
  id: string,
  coords: readonly WorldCoordinate[],
  parentId?: string,
): { feature: Feature; vertices: Vertex[] } {
  const vertices = coords.map((c, i) => createVertex(asVertexId(`v-${id}-${i}`), c));
  const ring = createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id));
  const fid = asFeatureId(id);
  const feature =
    parentId === undefined
      ? createLeafFeature(fid, createBasicAttributes(id, 0, 1), COLOR, createShape([ring]))
      : createLeafFeature(fid, createBasicAttributes(id, 0, 1), COLOR, createShape([ring]), {
          parentId: asFeatureId(parentId),
        });
  return { feature, vertices };
}

function aggFeature(id: string, childIds: readonly string[]): Feature {
  return createAggregateFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 1),
    COLOR,
    childIds.map(asFeatureId),
  );
}

describe('U08 階層検証 — 世界シーム整列 (root cause A 横展開)', () => {
  it('シームをまたいで隙間なくタイルする 2 子は何も言わない', () => {
    // 子 A: [170,180]×[0,10] (東端), 子 B: [-180,-170]×[0,10] (西端, representative)。
    // 連続フレームでは 180==-180 を共有辺として隙間なく [170,190] をタイルする。
    const a = leafFromRing(
      'a',
      [
        createCoordinate(170, 0),
        createCoordinate(180, 0),
        createCoordinate(180, 10),
        createCoordinate(170, 10),
      ],
      'agg',
    );
    const b = leafFromRing(
      'b',
      [
        createCoordinate(-180, 0),
        createCoordinate(-170, 0),
        createCoordinate(-170, 10),
        createCoordinate(-180, 10),
      ],
      'agg',
    );
    const features = [aggFeature('agg', ['a', 'b']), a.feature, b.feature];
    const store = createVertexStore([...a.vertices, ...b.vertices]);
    const forest = buildForest(features);

    expect(checkAggregateShapes(forest, store)).toEqual([]);
  });

  it('シームをまたぐ子自身の lake hole を持つ集約地物も何も言わない', () => {
    // 子 A: 連続フレーム [170,190]×[0,10] の外環に、自身の lake hole [178,182]×[3,7] を
    // 持つ (どちらも representative で seam をまたいで格納)。子 B: [150,170]×[0,10] が隣接。
    const outer = [
      createVertex(asVertexId('A-o0'), createCoordinate(170, 0)),
      createVertex(asVertexId('A-o1'), createCoordinate(-170, 0)), // 連続 190
      createVertex(asVertexId('A-o2'), createCoordinate(-170, 10)),
      createVertex(asVertexId('A-o3'), createCoordinate(170, 10)),
    ];
    const hole = [
      createVertex(asVertexId('A-h0'), createCoordinate(178, 3)),
      createVertex(asVertexId('A-h1'), createCoordinate(178, 7)),
      createVertex(asVertexId('A-h2'), createCoordinate(-178, 7)), // 連続 182
      createVertex(asVertexId('A-h3'), createCoordinate(-178, 3)),
    ];
    const trA = createTerritoryRing(asRingId('A-tr'), outer.map((v) => v.id));
    const hrA = createHoleRing(asRingId('A-hr'), hole.map((v) => v.id), asRingId('A-tr'));
    const a = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('A', 0, 1),
      COLOR,
      createShape([trA, hrA]),
      { parentId: asFeatureId('agg') },
    );
    const b = leafFromRing(
      'B',
      [
        createCoordinate(150, 0),
        createCoordinate(170, 0),
        createCoordinate(170, 10),
        createCoordinate(150, 10),
      ],
      'agg',
    );
    const features = [aggFeature('agg', ['A', 'B']), a, b.feature];
    const store = createVertexStore([...outer, ...hole, ...b.vertices]);
    const forest = buildForest(features);

    expect(checkAggregateShapes(forest, store)).toEqual([]);
  });

  it('areasEqualWithinTolerance: シームをまたぐ同一領域を等価判定する', () => {
    // 同一の連続矩形を、(1) 単一シーム跨ぎリング、(2) representative 2 片、で表現。
    // 整列が無いと 360° 窓ズレで「不一致」になる。
    const folded: GeoMultiPolygon = [
      [
        [
          createCoordinate(170, 0),
          createCoordinate(-170, 0), // 連続フレームで 190
          createCoordinate(-170, 10),
          createCoordinate(170, 10),
        ],
      ],
    ];
    const same: GeoMultiPolygon = [
      [
        [
          createCoordinate(170, 0),
          createCoordinate(190, 0),
          createCoordinate(190, 10),
          createCoordinate(170, 10),
        ],
      ],
    ];
    expect(areasEqualWithinTolerance(folded, same)).toBe(true);
  });

  it('areasEqualWithinTolerance: シームから離れた通常領域の判定は不変', () => {
    const a: GeoMultiPolygon = [
      [
        [
          createCoordinate(0, 0),
          createCoordinate(10, 0),
          createCoordinate(10, 10),
          createCoordinate(0, 10),
        ],
      ],
    ];
    const b: GeoMultiPolygon = [
      [
        [
          createCoordinate(0, 0),
          createCoordinate(10, 0),
          createCoordinate(10, 10),
          createCoordinate(0, 10),
        ],
      ],
    ];
    const disjoint: GeoMultiPolygon = [
      [
        [
          createCoordinate(40, 0),
          createCoordinate(50, 0),
          createCoordinate(50, 10),
          createCoordinate(40, 10),
        ],
      ],
    ];
    expect(areasEqualWithinTolerance(a, b)).toBe(true);
    expect(areasEqualWithinTolerance(a, disjoint)).toBe(false);
  });
});

// --- 一周する形（和を ±360 度の写しで作る経路） ----------------------------------------
//
// 下位領域の全体が経度を一周する集約地物は、和を ±360 度の写しを並べて作る（`commonLonFrame` が一周と答える形）。
// その経路でも和が作れ、囲まれた所（升の抜け）があっても何も言わないことを見る。

/** 連続の経度で書いた四角。辺は 30 度ごとに点を打つ（1 辺が 180 度を超えない）。 */
function strip(w: number, s: number, e: number, n: number): WorldCoordinate[] {
  const steps = Math.max(1, Math.ceil((e - w) / 30));
  const at = (i: number): number => w + ((e - w) * i) / steps;
  const out: WorldCoordinate[] = [];
  for (let i = 0; i < steps; i += 1) out.push(createCoordinate(at(i), s));
  out.push(createCoordinate(e, s), createCoordinate(e, n));
  for (let i = steps - 1; i > 0; i -= 1) out.push(createCoordinate(at(i), n));
  out.push(createCoordinate(w, n));
  return out;
}

interface WrapChild {
  readonly id: string;
  readonly outer: readonly WorldCoordinate[];
  readonly hole?: readonly WorldCoordinate[];
}

/** 下位領域を並びの順に `AGG` の下へ置いて調べる。経度は保存の範囲（-180〜180）へ畳む。 */
function checkWrapped(children: readonly WrapChild[]) {
  const vertices: Vertex[] = [];
  let n = 0;
  const mint = (ring: readonly WorldCoordinate[]) =>
    ring.map((q) => {
      const v = createVertex(asVertexId(`w${String((n += 1))}`), createCoordinate(wrapLonDeg(q.lon), q.lat));
      vertices.push(v);
      return v.id;
    });
  const features: Feature[] = children.map((k) => {
    const outerId = asRingId(`${k.id}-o`);
    const rings: Ring[] = [createTerritoryRing(outerId, mint(k.outer))];
    if (k.hole !== undefined) rings.push(createHoleRing(asRingId(`${k.id}-h`), mint(k.hole), outerId));
    return createLeafFeature(asFeatureId(k.id), createBasicAttributes(k.id, 0, 1), COLOR, createShape(rings), {
      parentId: asFeatureId('AGG'),
    });
  });
  features.push(aggFeature('AGG', children.map((k) => k.id)));
  return checkAggregateShapes(buildForest(features), createVertexStore(vertices));
}

/** 極の冠を `cols` 列 × 緯度 3 段の升に切る（`omit` 列の中段を抜く）。 */
function cap(cols: number, omit?: number): WrapChild[] {
  const bands = [-90, -82, -74, -66];
  const w = 360 / cols;
  const out: WrapChild[] = [];
  for (let col = 0; col < cols; col += 1) {
    for (let row = 0; row < 3; row += 1) {
      if (omit === col && row === 1) continue;
      const x0 = -170 + col * w;
      out.push({ id: `p${String(col)}-${String(row)}`, outer: strip(x0, bands[row]!, x0 + w, bands[row + 1]!) });
    }
  }
  return out;
}

/** 緯度 0〜30 の、経度を一周する帯を 10 度の升に切る（`omit` 列の中段を抜く）。 */
function band(omit?: number): WrapChild[] {
  const out: WrapChild[] = [];
  for (let col = 0; col < 36; col += 1) {
    for (let row = 0; row < 3; row += 1) {
      if (omit === col && row === 1) continue;
      const w = -60 + col * 10;
      out.push({ id: `b${String(col)}-${String(row)}`, outer: [createCoordinate(w, row * 10), createCoordinate(w + 10, row * 10), createCoordinate(w + 10, row * 10 + 10), createCoordinate(w, row * 10 + 10)] });
    }
  }
  return out;
}

describe('U08 階層検証 — 下位領域の全体が経度を一周する集約地物', () => {
  it('極を覆う升目・1 枚で一周する面・一周する帯は、升が抜けて囲まれた所があっても、並びによらず何も言わない', () => {
    const antarctica: WrapChild = { id: 'ant', outer: strip(-180, -90, 180, -65), hole: strip(170, -80, 178, -72) };
    const scenes: WrapChild[][] = [
      cap(6),
      cap(6, 2),
      [antarctica],
      [antarctica, { id: 'x', outer: [createCoordinate(0, 0), createCoordinate(10, 0), createCoordinate(10, 10), createCoordinate(0, 10)] }],
      band(),
      band(18),
    ];
    for (const scene of scenes) {
      expect(checkWrapped(scene)).toEqual([]);
      expect(checkWrapped([...scene].reverse())).toEqual([]);
    }
  });
});

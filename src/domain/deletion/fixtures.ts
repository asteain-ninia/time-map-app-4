// U31 deletion — shared test fixtures (教訓 5.39: build via real factories, not
// hand-written literals). Consumed only by *.test.ts files.

import { materializeOwnSeries } from '../affiliation/materialize';
import { createAnchor, createAnchorSnapshot, type Anchor } from '../anchor';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  type Feature,
} from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import type { Calendar } from '../time/calendar';
import { timePointYear, timePointYearMonth } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';

import { createDeletionState, type DeletionState } from './state';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

export function fid(raw: string): FeatureId {
  return asFeatureId(raw);
}

/**
 * `vertices` のうち、`shareWith` の頂点と同じ座標のものを、その頂点（id ごと）に置き換える。単体の組み立てで、
 * 隣り合う面の境を共有頂点でつなぐ（アプリの吸着が作る形。つながない境はデータ整合性チェックが言う。B324）。
 */
export function shareCorners(
  vertices: readonly Vertex[],
  shareWith: readonly { readonly vertices: readonly Vertex[] }[],
): Vertex[] {
  const others = shareWith.flatMap((t) => t.vertices);
  return vertices.map(
    (v) => others.find((o) => o.coordinate.lon === v.coordinate.lon && o.coordinate.lat === v.coordinate.lat) ?? v,
  );
}

/**
 * A square leaf tile [x,x+w]x[y,y+h] with 4 vertices, optional parent. 角の頂点は `v-<id>-<n>`。ただし
 * `shareWith` の四角が同じ座標に頂点を持つ角は、その頂点（id ごと）を使う（{@link shareCorners}）。隣り合う四角を
 * 同じ年に並べるときは隣を渡す。
 */
export function leafTile(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  parentId?: string,
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): { feature: Feature; vertices: Vertex[] } {
  const corners = [
    createCoordinate(x, y),
    createCoordinate(x + w, y),
    createCoordinate(x + w, y + h),
    createCoordinate(x, y + h),
  ];
  const vertices = shareCorners(
    corners.map((c, i) => createVertex(asVertexId(`v-${id}-${i}`), c)),
    shareWith,
  );
  const ring = createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id));
  const attrs = createBasicAttributes(`leaf-${id}`, 0, 1);
  const feature =
    parentId === undefined
      ? createLeafFeature(asFeatureId(id), attrs, COLOR, createShape([ring]))
      : createLeafFeature(asFeatureId(id), attrs, COLOR, createShape([ring]), {
          parentId: asFeatureId(parentId),
        });
  return { feature, vertices };
}

/** An aggregate over the given child ids, optional parent. */
export function aggregate(
  id: string,
  childIds: readonly string[],
  parentId?: string,
): Feature {
  const attrs = createBasicAttributes(`agg-${id}`, 0, 1);
  return parentId === undefined
    ? createAggregateFeature(asFeatureId(id), attrs, COLOR, childIds.map(asFeatureId))
    : createAggregateFeature(asFeatureId(id), attrs, COLOR, childIds.map(asFeatureId), {
        parentId: asFeatureId(parentId),
      });
}

/** Build a single anchor from features + the vertices its leaves reference. */
export function anchorOf(
  anchorId: string,
  features: readonly Feature[],
  vertices: readonly Vertex[],
): Anchor {
  const store: VertexStore = createVertexStore(vertices);
  return createAnchor(asAnchorId(anchorId), createAnchorSnapshot(features, store));
}

/** A deletion state from a list of anchors. */
export function stateOf(...anchors: readonly Anchor[]): DeletionState {
  return createDeletionState(anchors);
}

/**
 * A simple 2-strip forest: aggregate `agg` over two adjacent gapless leaves
 * `a` (left) and `b` (right), so the aggregate's shape = union of children with no
 * gap. Returns the features + vertices for one anchor.
 */
export function aggregateOfTwoLeaves(): { features: Feature[]; vertices: Vertex[] } {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const b = leafTile('b', 10, 0, 10, 10, 'agg');
  const agg = aggregate('agg', ['a', 'b']);
  return { features: [agg, a.feature, b.feature], vertices: [...a.vertices, ...b.vertices] };
}

/**
 * A 3x3 tiling forest whose aggregate `agg` owns all NINE 10x10 leaves of a 30x30
 * square (a ring of 8 border tiles around one CENTER tile `center`). The children
 * currently tile the whole square with no gap (valid). Deleting the center tile
 * leaves the 8 border tiles enclosing an empty 10x10 hole — a genuine INTER-CHILD
 * gap that {@link checkAggregateShapes} flags as AggregateShapeMismatch, so the
 * post-deletion state cannot pass U08's invariants (再編不能). This is the fixture
 * for the ReorganizationImpossible rejection path (受け入れ基準 1, 拒否経路).
 *
 * Returns the features, vertices, the aggregate id and the center tile id so the
 * test can delete the center and assert the structured rejection.
 */
export function aggregateRingWithCenter(): {
  features: Feature[];
  vertices: Vertex[];
  aggId: FeatureId;
  centerId: FeatureId;
} {
  const tiles: { feature: Feature; vertices: Vertex[] }[] = [];
  const childIds: string[] = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const id = row === 1 && col === 1 ? 'center' : `t-${col}-${row}`;
      childIds.push(id);
      tiles.push(leafTile(id, col * 10, row * 10, 10, 10, 'agg'));
    }
  }
  const agg = aggregate('agg', childIds);
  const features: Feature[] = [agg, ...tiles.map((t) => t.feature)];
  const vertices: Vertex[] = tiles.flatMap((t) => t.vertices);
  return { features, vertices, aggId: asFeatureId('agg'), centerId: asFeatureId('center') };
}

/** 系列 1 本の錨 1 枚の指定（{@link history} に渡す）。 */
export interface EntrySpec {
  readonly year: number;
  readonly end?: number;
  /** 真なら始まりを「year 年 1 月」で書く（「year 年」と同じ時点で、書き方だけが違う）。 */
  readonly monthOfStart?: boolean;
  readonly features: readonly Feature[];
  readonly vertices: readonly Vertex[];
}

/** 持ち主 `owner` の系列（錨は指定の順に並べる。並べ直さない）。 */
export function history(owner: string, specs: readonly EntrySpec[]): FeatureHistory {
  return {
    featureId: fid(owner),
    series: {
      entries: specs.map((s, i) => ({
        anchor: anchorOf(`anchor-${owner}-${String(i)}`, s.features, s.vertices),
        start: s.monthOfStart === true ? timePointYearMonth(s.year, 1) : timePointYear(s.year),
        end: s.end === undefined ? null : timePointYear(s.end),
      })),
    },
  };
}

/**
 * 上位領域の歴史の錨の中に書いた下位領域を、錨 1 本ずつ、その下位領域の自分の歴史の錨へ写した形（ファイルを開いた
 * 後と同じ「置き場は 1 通り」の形。B58）。写し方は錨の区切りをそのまま保ち、開くときの揃える処理と違って、同じ中身の
 * 錨を畳まない（材料が「後の年に記録がある」形を、自分の歴史の錨の後の年の錨として残すため）。単体の材料を組むときに、
 * 上位領域の錨へ並べて書いてから通す。
 */
export function eachInOwnSeries(histories: readonly FeatureHistory[], calendar: Calendar): FeatureHistory[] {
  const guests = new Set<FeatureId>();
  for (const h of histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) if (f.id !== h.featureId) guests.add(f.id);
    }
  }
  return [...materializeOwnSeries(histories, guests, calendar).histories];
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
 * でたらめな系列の並び（削除の束の検査用）。正しい形に限らない: 親の指す先が居ない・同じ id が
 * 別の系列にも居る・錨ごとに種別や親が違う・同じ始まりの年の錨・終わりのある錨・余りの頂点・
 * 始まりの順に並んでいない系列・同じ時点を「年」と「年 1 月」で書き分けた始まり、を混ぜる。
 */
export function randomHistories(seed: number): FeatureHistory[] {
  const next = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!;
  const count = 3 + Math.floor(next() * 6);
  const names = Array.from({ length: count }, (_, i) => `f${String(i)}`);
  const isAggregate = names.map(() => next() < 0.35);
  const years = [1000, 1100, 1200, 1300];

  const parentOf = (self: string): string | undefined => {
    const r = next();
    if (r < 0.45) return undefined;
    if (r < 0.5) return 'どこにも居ない親';
    const other = pick(names);
    return other === self ? undefined : other;
  };
  const copyOf = (name: string, forcedParent?: string): { feature: Feature; vertices: Vertex[] } => {
    const index = names.indexOf(name);
    const parent = forcedParent ?? parentOf(name);
    // まれに、錨ごとに種別が入れ替わる（壊れたデータ）。
    const asAggregate = next() < 0.05 ? !isAggregate[index] : isAggregate[index];
    if (asAggregate === true) {
      const children = names.filter((n) => n !== name && next() < 0.4);
      return { feature: aggregate(name, children, parent), vertices: [] };
    }
    const tile = leafTile(name, index * 20, 0, 10 + Math.floor(next() * 3), 10, parent);
    return { feature: tile.feature, vertices: tile.vertices };
  };

  const histories: FeatureHistory[] = [];
  names.forEach((name, index) => {
    if (next() < 0.15) return; // 自分の系列を持たない（居候だけ、またはどこにも居ない）
    const entryCount = 1 + Math.floor(next() * 3);
    const specs: EntrySpec[] = [];
    let cursor = Math.floor(next() * 2);
    for (let k = 0; k < entryCount && cursor < years.length; k += 1) {
      const year = years[cursor]!;
      const self = copyOf(name);
      const features: Feature[] = [self.feature];
      const vertices: Vertex[] = [...self.vertices];
      if (isAggregate[index] === true) {
        for (const other of names) {
          if (other === name || next() >= 0.3) continue;
          const resident = copyOf(other, name);
          features.push(resident.feature);
          vertices.push(...resident.vertices);
        }
      }
      if (next() < 0.1) vertices.push(...leafTile(`余り${String(k)}`, 900, 0, 10, 10).vertices.slice(0, 1));
      if (next() < 0.1) vertices.reverse();
      const end = next() < 0.2 ? year + 50 + Math.floor(next() * 3) * 100 : undefined;
      const monthOfStart = next() < 0.15;
      specs.push({ year, ...(end === undefined ? {} : { end }), ...(monthOfStart ? { monthOfStart } : {}), features, vertices });
      // まれに同じ始まりの年をもう 1 本（壊れた系列）。
      cursor += next() < 0.08 ? 0 : 1 + Math.floor(next() * 2);
    }
    // まれに、始まりの順に並んでいない系列（読み込みの修復を通っていない壊れたファイル）。
    if (specs.length > 1 && next() < 0.1) specs.reverse();
    if (specs.length > 0) histories.push(history(name, specs));
  });
  return histories;
}

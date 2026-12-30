// B74-1: 集約地物の存続期間を延ばした期間のうち、下位領域の居ない区間を末端地物にする（所有者の答え 2026-12-10）。
//
// 固定するのは「単体で固定すること」1〜9。
//   1. 開始を前へ動かした期間が、下位領域ができた最初の年の和の形の末端地物になる（面積・輪・穴が同じ。頂点を共有
//      しない。下位領域は延ばさない。読み込みの検査が何も言わない。全部の欄を写す）。
//   2. さらに前へ動かすと、末端地物の記録が延び、形は写し直さない。
//   3. 下位領域が全部終わった集約地物の終わりを延ばすと、延ばした期間が直前の年の和の形の末端地物になる。
//   4. 2026-11-08 の裁定の形（終わらせて最上位にした子が居る）では、子が戻り、末端地物の区間はできない。
//   5. 一部の区間だけ子を戻せる形では、残りだけが末端地物になる。後の錨で子が入るまでの途中の空も末端地物になる。
//   6. 飛び地・穴・経度 180 度をまたぐ形と接する形・入れ子の集約地物。
//   7. 和が作れない形では、理由を言って断る。
//   8. 予告と確定（同じ入力で 2 回呼ぶ）が同じになる。採番は記録の id と、渡した避ける id を避ける。
//   9. 質問 b: 写す形の元の下位領域がその期間に既に居れば断る（終わりの側も。進め役の決定 2026-12-11）。相手が
//      下位領域でなければ断らない。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { changeStart, deleteAnchor, resolveAt, setEnd, type AnchorSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import {
  FEATURE_KIND,
  createAggregateFeature,
  createLeafFeature,
  withChosenParentId,
  type Feature,
  type AggregateFeature,
  type LeafFeature,
  type AreaFeature,
} from '../feature';
import { alignMultiPolygon } from '../geo/index';
import { buildForest } from '../hierarchy/forest';
import { resolveFeatureArea } from '../hierarchy/resolve-shape';
import { asAnchorId, asFeatureId, asRingId, asVertexId, idToString, type FeatureId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { collectRawIds, effectiveStateAt } from '../promotion/materialize-over-time';
import { netLonLatArea } from '../promotion/subtract-across-seam';
import { RING_KIND, createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { LEAF_PERIOD_SOURCE, leafPeriodMint, makeAggregateLeafPeriod } from './aggregate-leaf-period';
import { editFeatureInterval, emptyAggregateIntervals } from './interval-edit';
import { childIdsIn } from '../hierarchy/fixtures-existence';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import { resolveDrawnArea } from '../world-ring/feature-world-area';
import { worldPerimeter } from '../world-ring/world-land';
import { worldAreaDeg2 } from '../world-ring/world-ring';

const calendar = getCalendar('gregorian');
const Y = timePointYear;
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

type Pt = readonly [lon: number, lat: number];
const square = (w: number, s: number, e: number, n: number): readonly Pt[] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
];

/** 同じ座標（経度 180 は -180 として扱う）には同じ頂点を返す頂点ストア。隣り合う面の境界が共有頂点になる。 */
function vertexPool(prefix: string): (p: Pt) => Vertex {
  const byKey = new Map<string, Vertex>();
  return ([lon, lat]) => {
    const folded = lon >= 180 ? lon - 360 : lon;
    const key = `${String(folded)},${String(lat)}`;
    let v = byKey.get(key);
    if (v === undefined) {
      v = createVertex(asVertexId(`${prefix}v${String(byKey.size)}`), createCoordinate(folded, lat));
      byKey.set(key, v);
    }
    return v;
  };
}

interface Piece {
  readonly outer: readonly Pt[];
  readonly holes?: readonly (readonly Pt[])[];
}

/** 輪を組んだ末端地物（飛び地は `pieces` を 2 つ以上、穴は `holes`）と、引く頂点。 */
function leaf(
  id: string,
  pieces: readonly Piece[],
  vtx: (p: Pt) => Vertex,
  parentId?: string,
): { readonly feature: LeafFeature; readonly vertices: readonly Vertex[] } {
  const rings: Ring[] = [];
  const vertices = new Map<string, Vertex>();
  const idsOf = (pts: readonly Pt[]) =>
    pts.map((p) => {
      const v = vtx(p);
      vertices.set(idToString(v.id), v);
      return v.id;
    });
  pieces.forEach((piece, k) => {
    const outerId = asRingId(`r-${id}-${String(k)}`);
    rings.push(createTerritoryRing(outerId, idsOf(piece.outer)));
    (piece.holes ?? []).forEach((hole, h) => {
      rings.push(createHoleRing(asRingId(`r-${id}-${String(k)}-h${String(h)}`), idsOf(hole), outerId));
    });
  });
  const optional = parentId === undefined ? {} : { parentId: asFeatureId(parentId) };
  return {
    feature: createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 1), COLOR, createShape(rings), optional),
    vertices: [...vertices.values()],
  };
}

function aggregateOf(id: string, parentId?: string): AggregateFeature {
  return createAggregateFeature(
    asFeatureId(id),
    createBasicAttributes(`集約-${id}`, 0, 1),
    COLOR,
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
}

type EntrySpec = readonly [start: number, features: readonly Feature[], vertices: readonly Vertex[], end?: number];

function own(id: string, specs: readonly EntrySpec[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: specs.map(([start, features, vertices, end]) => ({
        anchor: createAnchor(asAnchorId(`a-${id}-${String(start)}`), createAnchorSnapshot(features, createVertexStore(vertices))),
        start: Y(start),
        end: end === undefined ? null : Y(end),
      })),
    },
  };
}

function projectOf(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function issues(histories: readonly FeatureHistory[]): string[] {
  return checkConsistency(projectOf(histories), calendar).inconsistencies.map(
    (i) => `${i.kind}/${i.detail ?? ''}@${String(i.atTime?.year ?? '?')}:${i.featureIds.map(String).join(',')}`,
  );
}

function featureAt(histories: readonly FeatureHistory[], id: string, year: number): Feature | undefined {
  return effectiveStateAt({ histories }, Y(year), calendar).features.find((f) => f.id === asFeatureId(id));
}

/** その年の地物 `id` の形（末端なら自分の形、集約地物なら下位領域の和）の、連続の座標での面積と輪の数。 */
function outlineAt(histories: readonly FeatureHistory[], id: string, year: number) {
  const state = effectiveStateAt({ histories }, Y(year), calendar);
  const resolved = resolveFeatureArea(buildForest(state.features), state.store, asFeatureId(id));
  if (resolved.status !== 'ok') throw new Error('unresolved');
  const aligned = alignMultiPolygon(resolved.area);
  return {
    area: netLonLatArea(aligned),
    pieces: aligned.length,
    holes: aligned.reduce((n, poly) => n + poly.length - 1, 0),
  };
}

/** 末端地物の輪の種類ごとの数。 */
function ringCounts(feature: Feature | undefined): { territory: number; hole: number } {
  if (feature?.kind !== FEATURE_KIND.Leaf) throw new Error('not a leaf');
  return {
    territory: feature.shape.rings.filter((r) => r.kind === RING_KIND.Territory).length,
    hole: feature.shape.rings.filter((r) => r.kind === RING_KIND.Hole).length,
  };
}

function leafVertexIds(feature: Feature | undefined): Set<string> {
  if (feature?.kind !== FEATURE_KIND.Leaf) throw new Error('not a leaf');
  return new Set(feature.shape.rings.flatMap((r) => r.vertexIds.map(idToString)));
}

/** 地物 `id` の、その年に効いている自分の錨の開始を `newStart` へ動かす（存続期間の欄の「開始」）。 */
function moveStart(histories: readonly FeatureHistory[], id: string, atYear: number, newStart: number, avoidIds?: ReadonlySet<string>) {
  const series = histories.find((h) => h.featureId === asFeatureId(id))!.series;
  const r = resolveAt(series, Y(atYear), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  return editFeatureInterval(
    histories,
    asFeatureId(id),
    (s: AnchorSeries) => changeStart(s, anchorId, Y(newStart), calendar),
    calendar,
    avoidIds === undefined ? {} : { avoidIds },
  );
}

/** 地物 `id` の、その年に効いている自分の錨の終わりを置き直す（null は継続中にする）。 */
function moveEnd(histories: readonly FeatureHistory[], id: string, atYear: number, newEnd: number | null) {
  const series = histories.find((h) => h.featureId === asFeatureId(id))!.series;
  const r = resolveAt(series, Y(atYear), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  return editFeatureInterval(
    histories,
    asFeatureId(id),
    (s: AnchorSeries) => setEnd(s, anchorId, newEnd === null ? null : Y(newEnd), calendar),
    calendar,
  );
}

/** 「この年で終了する」。 */
function endHere(histories: readonly FeatureHistory[], id: string, year: number): readonly FeatureHistory[] {
  const series = histories.find((h) => h.featureId === asFeatureId(id))!.series;
  const r = resolveAt(series, Y(year), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  const result = editFeatureInterval(
    histories,
    asFeatureId(id),
    (s: AnchorSeries) => setEnd(s, anchorId, Y(year), calendar),
    calendar,
  );
  if (!result.ok) throw new Error(JSON.stringify(result.reason));
  return result.histories;
}

const periods = (ps: readonly { featureId: FeatureId; interval: { start: { year: number }; end: { year: number } | null }; source: string; shapeAt: { year: number } }[]) =>
  ps.map((p) => `${String(p.featureId)}:${String(p.interval.start.year)}-${p.interval.end === null ? '' : String(p.interval.end.year)}/${p.source}@${String(p.shapeAt.year)}`);

/**
 * 0 年に作成した集約地物 F と、0 年から F の下にある下位領域 a・b（各自の系列を持ち、隣どうしは頂点を
 * 共有）。F は種別ラベル・作業メモ・参照名を持つ（すべての欄がコピーされるかを確認する）。
 */
function federation(): readonly FeatureHistory[] {
  const vtx = vertexPool('p');
  const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'F');
  const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'F');
  const F = createAggregateFeature(asFeatureId('F'), createBasicAttributes('ローマ帝国', 0, 1), COLOR, {
    kindLabel: '帝国',
    detailDocument: '作業メモ',
    referenceName: 'Roma',
  });
  return [own('F', [[0, [F], []]]), own('a', [[0, [a.feature], a.vertices]]), own('b', [[0, [b.feature], b.vertices]])];
}

describe('B74-1 の 1・2: 開始年を前へ動かした期間は、下位領域ができた最初の年の和の形の末端地物になる', () => {
  it('1: -100〜0 年が末端地物になり、形は 0 年の和と同じ。頂点は共有しない。下位領域は延ばさない。検査は何も言わない', () => {
    const base = federation();
    expect(issues(base)).toEqual([]);
    const result = moveStart(base, 'F', 0, -100);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    const after = result.histories;
    expect(periods(result.leafPeriods)).toEqual(['F:-100-0/following@0']);
    // 末端地物になり、全部の欄を写している（§5.17）。
    const early = featureAt(after, 'F', -50);
    const later = featureAt(after, 'F', 0);
    expect(early?.kind).toBe(FEATURE_KIND.Leaf);
    expect(later?.kind).toBe(FEATURE_KIND.Aggregate);
    const fieldsOf = (f: Feature | undefined) =>
      f === undefined ? undefined : Object.fromEntries(Object.entries(f).filter(([k]) => k !== 'kind' && k !== 'shape'));
    expect(fieldsOf(early)).toEqual(fieldsOf(later));
    expect(fieldsOf(early)).toMatchObject({ kindLabel: '帝国', detailDocument: '作業メモ', referenceName: 'Roma' });
    // 形は 0 年の和と同じ（面積・飛び地の数・穴の数）。
    expect(outlineAt(after, 'F', -50)).toEqual(outlineAt(base, 'F', 0));
    expect(ringCounts(early)).toEqual({ territory: 1, hole: 0 });
    // 頂点 id は下位領域と共有しない。
    const childVertexIds = new Set(base.flatMap((h) => h.series.entries.flatMap((e) => [...e.anchor.snapshot.vertices.byId.keys()].map(idToString))));
    expect([...leafVertexIds(early)].filter((v) => childVertexIds.has(v))).toEqual([]);
    // 下位領域は延ばさない。
    expect(featureAt(after, 'a', -50)).toBeUndefined();
    expect(featureAt(after, 'b', -50)).toBeUndefined();
    expect(featureAt(after, 'a', 0)?.parentId).toBe(asFeatureId('F'));
    // 0 年からは下位領域を持つ集約地物のまま。下位領域の無い区間は残らない。
    expect(emptyAggregateIntervals(after, asFeatureId('F'), calendar)).toEqual([]);
    expect(issues(after)).toEqual([]);
    // 一緒に終わるもの・戻した下位領域は無い。
    expect(result.cascaded).toEqual([]);
    expect(result.restored).toEqual([]);
  });

  it('2: さらに -300 年へ動かすと、末端地物の記録が延び、形は写し直さない', () => {
    const first = moveStart(federation(), 'F', 0, -100);
    if (!first.ok) throw new Error(JSON.stringify(first.reason));
    const second = moveStart(first.histories, 'F', -100, -300);
    if (!second.ok) throw new Error(JSON.stringify(second.reason));
    expect(second.leafPeriods).toEqual([]);
    const at200 = featureAt(second.histories, 'F', -200);
    expect(at200).toEqual(featureAt(first.histories, 'F', -50));
    expect(featureAt(second.histories, 'F', -50)).toEqual(featureAt(first.histories, 'F', -50));
    expect(issues(second.histories)).toEqual([]);
  });
});

describe('B74-1 の 3〜5: 終わりを後ろへ延ばした期間（下位領域を戻す裁定を先に当てる）', () => {
  it('3: 下位領域が全部 500 年に終わる集約地物の終わりを 700 年へ延ばすと、500〜700 年が直前の年の和の末端地物になる', () => {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'F');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'F');
    const base = [
      own('F', [[0, [aggregateOf('F')], [], 500]]),
      own('a', [[0, [a.feature], a.vertices, 500]]),
      own('b', [[0, [b.feature], b.vertices, 500]]),
    ];
    expect(issues(base)).toEqual([]);
    const result = moveEnd(base, 'F', 0, 700);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(periods(result.leafPeriods)).toEqual(['F:500-700/preceding@0']);
    expect(featureAt(result.histories, 'F', 600)?.kind).toBe(FEATURE_KIND.Leaf);
    expect(featureAt(result.histories, 'F', 700)).toBeUndefined();
    expect(outlineAt(result.histories, 'F', 600)).toEqual(outlineAt(base, 'F', 400));
    expect(result.cascaded).toEqual([]);
    expect(issues(result.histories)).toEqual([]);
  });

  /** 子 a・b を持つ agg（1000 年〜）を 1500 年で終わらせた形（a・b は 1500 年から最上位と読まれる。記録は指したまま）。 */
  function endedNested(): readonly FeatureHistory[] {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'agg');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'agg');
    const base = [
      own('agg', [[1000, [aggregateOf('agg')], []]]),
      own('a', [[1000, [a.feature], a.vertices]]),
      own('b', [[1000, [b.feature], b.vertices]]),
    ];
    return endHere(base, 'agg', 1500);
  }

  it('4: 2026-11-08 の裁定の形では、子が戻り、末端地物の区間はできない', () => {
    const result = moveEnd(endedNested(), 'agg', 1000, null);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.restored.map((r) => String(r.featureId)).sort()).toEqual(['a', 'b']);
    expect(result.leafPeriods).toEqual([]);
    expect(featureAt(result.histories, 'agg', 3000)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(issues(result.histories)).toEqual([]);
  });

  it('5: 一部の区間だけ子を戻せる形（子が 1700 年に終わる）では、残りの 1700 年からだけが末端地物になる', () => {
    let base = endedNested();
    base = endHere(base, 'a', 1700);
    base = endHere(base, 'b', 1700);
    const result = moveEnd(base, 'agg', 1000, 3500);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.restored.map((r) => String(r.featureId)).sort()).toEqual(['a', 'b']);
    expect(featureAt(result.histories, 'a', 1600)?.parentId).toBe(asFeatureId('agg'));
    expect(featureAt(result.histories, 'agg', 1600)?.kind).toBe(FEATURE_KIND.Aggregate);
    // 写す形の年は 1700 年より前の最も遅い境目。B191 段階 4 以後は 1500 年で終わらせても子の錨が
    // 分割されないので、境目は 1000 年になる（写す形そのものは下の輪郭の一致で固定する）。
    expect(periods(result.leafPeriods)).toEqual(['agg:1700-3500/preceding@1000']);
    expect(featureAt(result.histories, 'agg', 3000)?.kind).toBe(FEATURE_KIND.Leaf);
    expect(outlineAt(result.histories, 'agg', 3000)).toEqual(outlineAt(result.histories, 'agg', 1600));
    expect(result.cascaded).toEqual([]);
    expect(issues(result.histories)).toEqual([]);
    // 終了年を消したときは、終わらせる前と同じ記録に戻る。1700 年からは存在しない（B259）。
    const cleared = moveEnd(base, 'agg', 1000, null);
    if (!cleared.ok) throw new Error(JSON.stringify(cleared.reason));
    expect(cleared.leafPeriods).toEqual([]);
    expect(featureAt(cleared.histories, 'agg', 1800)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(issues(cleared.histories)).toEqual([]);
  });

  it('5 の途中の空: 後の錨で下位領域が入るまでの間（1500〜2000 年）は、直前の年の形の末端地物として続き、終わって再び現れる形にしない', () => {
    // P は 1000〜1500 年に子 a（1500 年に終わる）を持ち、2000 年の歴史の錨から子 b（2000 年より前は存在しない）を
    // 持つ。最初の錨の終了年を 2000 年へ延ばす。
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'P');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'P');
    const base = [
      own('P', [
        [1000, [aggregateOf('P')], [], 1500],
        [2000, [aggregateOf('P')], []],
      ]),
      own('a', [[1000, [a.feature], a.vertices, 1500]]),
      own('b', [[2000, [b.feature], b.vertices]]),
    ];
    expect(issues(base)).toEqual([]);
    const result = moveEnd(base, 'P', 1000, 2000);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(periods(result.leafPeriods)).toEqual(['P:1500-2000/preceding@1000']);
    expect([1200, 1700, 2000].map((year) => featureAt(result.histories, 'P', year)?.kind)).toEqual([
      FEATURE_KIND.Aggregate,
      FEATURE_KIND.Leaf,
      FEATURE_KIND.Aggregate,
    ]);
    expect(outlineAt(result.histories, 'P', 1700)).toEqual(outlineAt(base, 'P', 1200));
    expect(result.cascaded).toEqual([]);
    expect(result.restored).toEqual([]);
    expect(issues(result.histories)).toEqual([]);
  });

  it('時間的飛び地の後の、一度も下位領域の居ない記録に終了年を書いても、断らず、末端地物の区間も作らない', () => {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'P');
    const base = [
      own('P', [
        [1000, [aggregateOf('P')], [], 1500],
        [2000, [aggregateOf('P')], []],
      ]),
      own('a', [[1000, [a.feature], a.vertices, 1500]]),
    ];
    const result = moveEnd(base, 'P', 2000, 2500);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.leafPeriods).toEqual([]);
    expect(featureAt(result.histories, 'P', 2400)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(featureAt(result.histories, 'P', 2500)).toBeUndefined();
  });

  /**
   * B428: P（0〜500 年）の下位領域 a と、P を指す集約地物 c（下位領域 d）。a・d は 500 年に
   * 終わるので、500 年から c は下位領域のない空の記録になる。`cEnd` は c の記録の終了年（undefined
   * は終了年なし）。
   */
  function emptyChildPointing(cEnd?: number): readonly FeatureHistory[] {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'P');
    const d = leaf('d', [{ outer: square(10, 0, 20, 10) }], vtx, 'c');
    return [
      own('P', [[0, [aggregateOf('P')], [], 500]]),
      own('a', [[0, [a.feature], a.vertices, 500]]),
      own('c', [
        [0, [aggregateOf('c', 'P')], [], 500],
        cEnd === undefined
          ? [500, [aggregateOf('c', 'P')], []]
          : [500, [aggregateOf('c', 'P')], [], cEnd],
      ]),
      own('d', [[0, [d.feature], d.vertices, 500]]),
    ];
  }

  it('B428: 空の記録の下位領域が指す期間は集約地物＋直轄領になるので、末端地物にしたとは言わない', () => {
    const base = emptyChildPointing();
    const result = moveEnd(base, 'P', 0, 700);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    // 記録は従来どおり集約地物＋直轄領（形は同じ）。知らせの材料だけが記録に合う。
    expect(featureAt(result.histories, 'P', 600)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(outlineAt(result.histories, 'P', 600)).toEqual(outlineAt(base, 'P', 400));
    expect(result.leafPeriods).toEqual([]);
    expect(issues(result.histories)).toEqual([]);
  });

  it('B428: 空の記録が途中で終わる期間は、末端地物のままの区間だけを言う', () => {
    const base = emptyChildPointing(600);
    const result = moveEnd(base, 'P', 0, 700);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(featureAt(result.histories, 'P', 550)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(featureAt(result.histories, 'P', 650)?.kind).toBe(FEATURE_KIND.Leaf);
    expect(periods(result.leafPeriods)).toEqual(['P:600-700/preceding@0']);
    expect(issues(result.histories)).toEqual([]);
  });

  it('B428: 開始年を前へ動かした期間でも、空の記録が指す分は末端地物にしたとは言わない', () => {
    // P は 1000 年から下位領域 a を持つ。c は 500 年から空の記録で P を指している。
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'P');
    const d = leaf('d', [{ outer: square(10, 0, 20, 10) }], vtx, 'c');
    const base = [
      own('P', [[1000, [aggregateOf('P')], []]]),
      own('a', [[1000, [a.feature], a.vertices]]),
      own('c', [
        [0, [aggregateOf('c', 'P')], [], 500],
        [500, [aggregateOf('c', 'P')], []],
      ]),
      own('d', [[0, [d.feature], d.vertices, 500]]),
    ];
    const result = moveStart(base, 'P', 1000, 700);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(featureAt(result.histories, 'P', 800)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(result.leafPeriods).toEqual([]);
    expect(issues(result.histories)).toEqual([]);
  });
});

describe('B74-1 の 6: 飛び地・穴・経度 180 度・入れ子の集約地物', () => {
  /** 0 年に作った F と、0 年から F の下に居る下位領域（`children`）。F の開始を -100 年へ動かした結果。 */
  function movedFederation(children: readonly { feature: Feature; vertices: readonly Vertex[] }[]) {
    const base = [
      own('F', [[0, [aggregateOf('F')], []]]),
      ...children.map((c) => own(String(c.feature.id), [[0, [c.feature], c.vertices]])),
    ];
    expect(issues(base)).toEqual([]);
    const result = moveStart(base, 'F', 0, -100);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(issues(result.histories)).toEqual([]);
    return { base, after: result.histories };
  }

  it('飛び地: 離れた 2 つの下位領域は、1 つの末端地物の 2 つの領土の輪になる', () => {
    const vtx = vertexPool('p');
    const { base, after } = movedFederation([
      leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'F'),
      leaf('b', [{ outer: square(50, 0, 60, 10) }], vtx, 'F'),
    ]);
    expect(ringCounts(featureAt(after, 'F', -50))).toEqual({ territory: 2, hole: 0 });
    expect(outlineAt(after, 'F', -50)).toEqual(outlineAt(base, 'F', 0));
    expect(outlineAt(after, 'F', -50).area).toBe(200);
  });

  it('穴: 下位領域の穴（湖）は穴として写す', () => {
    const vtx = vertexPool('p');
    const { base, after } = movedFederation([
      leaf('a', [{ outer: square(0, 0, 30, 30), holes: [square(10, 10, 20, 20)] }], vtx, 'F'),
      leaf('b', [{ outer: square(30, 0, 40, 30) }], vtx, 'F'),
    ]);
    expect(ringCounts(featureAt(after, 'F', -50))).toEqual({ territory: 1, hole: 1 });
    expect(outlineAt(after, 'F', -50)).toEqual(outlineAt(base, 'F', 0));
    expect(outlineAt(after, 'F', -50).area).toBe(1100);
  });

  it('経度 180 度をまたぐ: 継ぎ目の両側の下位領域は、またぐ 1 つの領土の輪になる', () => {
    const vtx = vertexPool('p');
    const { base, after } = movedFederation([
      leaf('a', [{ outer: square(170, 0, 180, 10) }], vtx, 'F'),
      leaf('b', [{ outer: square(180, 0, 190, 10) }], vtx, 'F'),
    ]);
    expect(ringCounts(featureAt(after, 'F', -50))).toEqual({ territory: 1, hole: 0 });
    expect(outlineAt(after, 'F', -50)).toEqual(outlineAt(base, 'F', 0));
    expect(outlineAt(after, 'F', -50).area).toBe(200);
  });

  it('経度 180 度に接する: 東の端がちょうど 180 で、穴を持つ形も、穴が陸に変わらない（§5.107）', () => {
    const vtx = vertexPool('p');
    const { base, after } = movedFederation([
      leaf('a', [{ outer: square(150, 0, 180, 30), holes: [square(160, 10, 170, 20)] }], vtx, 'F'),
      leaf('b', [{ outer: square(140, 0, 150, 30) }], vtx, 'F'),
    ]);
    expect(ringCounts(featureAt(after, 'F', -50))).toEqual({ territory: 1, hole: 1 });
    expect(outlineAt(after, 'F', -50)).toEqual(outlineAt(base, 'F', 0));
    expect(outlineAt(after, 'F', -50).area).toBe(1100);
  });

  describe('下位領域が経度 20 度から並んで世界を一周するとき、下位領域の境で切らず、集約地物と同じ輪郭にする', () => {
    const north: readonly Pt[] = [[20, 90], [140, 90], [260, 90], [380, 90]];
    const south: readonly Pt[] = [[20, -90], [140, -90], [260, -90], [380, -90]];
    const lake = square(70, -5, 90, 5);
    // 北と南の海岸線。`touching` は、経度 140 度で 1 点に集まる。
    const coast = (lat: number): readonly Pt[] => [[20, lat], [140, lat], [260, lat], [380, lat]];
    const touching = (lat: number): readonly Pt[] => coast(lat).map(([lon, l]) => [lon, lon === 140 ? 0 : l]);

    /** 隣り合う 2 つの経度の間を 1 つずつ占める、3 つの下位領域。 */
    function around(southCoast: readonly Pt[], northCoast: readonly Pt[], holes: readonly (readonly Pt[])[]) {
      const vtx = vertexPool('p');
      return [0, 1, 2].map((i) => {
        const corners = [southCoast[i]!, southCoast[i + 1]!, northCoast[i + 1]!, northCoast[i]!];
        const outer = corners.filter((p, k) => corners.findIndex((o) => o[0] === p[0] && o[1] === p[1]) === k);
        const folded = outer.map(([lon, lat]): Pt => [lon >= 180 ? lon - 360 : lon, lat]);
        return leaf(`c${String(i)}`, [{ outer: folded, ...(i === 0 ? { holes } : {}) }], vtx, 'F');
      });
    }
    const drawnAt = (histories: readonly FeatureHistory[], year: number) => {
      const { features, store } = effectiveStateAt({ histories }, Y(year), calendar);
      return resolveDrawnArea(buildForest(features), store, asFeatureId('F'));
    };
    const ringsAt = (histories: readonly FeatureHistory[], year: number) => {
      const f = featureAt(histories, 'F', year);
      if (f?.kind !== FEATURE_KIND.Leaf) throw new Error('not a leaf');
      return f.shape.rings.map((r) => [r.kind, r.circlingSide]);
    };
    const land = RING_KIND.Territory;
    const sea = RING_KIND.Hole;

    it.each([
      ['海岸線が 2 本の帯', around(coast(-30), coast(30), []), [[land, 'north'], [sea, 'north']]],
      ['南極まで', around(south, coast(-60), []), [[land, 'south']]],
      ['北極から南極まで', around(south, north, []), [[land, 'north']]],
      ['北極から南極まで、湖が 1 つ', around(south, north, [lake]), [[land, 'north'], [sea, undefined]]],
      ['北と南の海岸線が 1 点で触れる帯', around(touching(-30), touching(30), []), [[land, 'north'], [sea, 'north']]],
    ])('%s', (_, children, rings) => {
      const { base, after } = movedFederation(children);
      expect(ringsAt(after, -50)).toEqual(rings);
      const drawn = drawnAt(after, -50);
      expect(drawn.kind).toBe('world');
      if (drawn.kind !== 'world') return;
      const aggregate = drawnAt(base, 0);
      if (aggregate.kind !== 'world') throw new Error('not a world area');
      expect(worldPerimeter(drawn.area)).toBeCloseTo(worldPerimeter(aggregate.area), 9);
      expect(worldAreaDeg2(drawn.area)).toBeCloseTo(worldAreaDeg2(aggregate.area), 9);
    });

    it('終わりを延ばした期間も同じ輪郭になり、終了年を消すと集約地物に戻る', () => {
      const base = [
        own('F', [[0, [aggregateOf('F')], [], 500]]),
        ...around(south, north, [lake]).map((c) => own(String(c.feature.id), [[0, [c.feature], c.vertices, 500]])),
      ];
      const extended = moveEnd(base, 'F', 0, 700);
      if (!extended.ok) throw new Error(JSON.stringify(extended.reason));
      expect(ringsAt(extended.histories, 600)).toEqual([[land, 'north'], [sea, undefined]]);
      expect(issues(extended.histories)).toEqual([]);
      const cleared = moveEnd(extended.histories, 'F', 600, null);
      if (!cleared.ok) throw new Error(JSON.stringify(cleared.reason));
      const entries = cleared.histories.find((h) => h.featureId === asFeatureId('F'))!.series.entries;
      expect(entries.map((e) => e.anchor.snapshot.features[0]?.kind)).toEqual([FEATURE_KIND.Aggregate]);
    });
  });

  it('入れ子: 上位領域 G の下の集約地物 M を前へ延ばすと、M は G の下の末端地物になり、G の下位領域に数えられる', () => {
    const vtx = vertexPool('p');
    const c = leaf('c', [{ outer: square(100, 0, 110, 10) }], vtx, 'G');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'M');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'M');
    const base = [
      own('G', [
        [-500, [aggregateOf('G')], []],
        [0, [aggregateOf('G')], []],
      ]),
      own('c', [[-500, [c.feature], c.vertices]]),
      own('M', [[0, [aggregateOf('M', 'G')], []]]),
      own('a', [[0, [a.feature], a.vertices]]),
      own('b', [[0, [b.feature], b.vertices]]),
    ];
    expect(issues(base)).toEqual([]);
    const result = moveStart(base, 'M', 0, -100);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    const M = featureAt(result.histories, 'M', -50);
    expect(M?.kind).toBe(FEATURE_KIND.Leaf);
    expect(M?.parentId).toBe(asFeatureId('G'));
    expect(featureAt(result.histories, 'G', -50)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(childIdsIn(effectiveStateAt(result, Y(-50), calendar).features, asFeatureId('G')).map(String).sort()).toEqual(['M', 'c']);
    expect(outlineAt(result.histories, 'G', -50).area).toBe(300);
    expect(issues(result.histories)).toEqual([]);
  });

  it('入れ子: 下位領域が集約地物の上位領域を前へ延ばすと、孫まで合わせた形を写す（下位の集約地物は延ばさない）', () => {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'M');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'M');
    const base = [
      own('G', [[0, [aggregateOf('G')], []]]),
      own('M', [[0, [aggregateOf('M', 'G')], []]]),
      own('a', [[0, [a.feature], a.vertices]]),
      own('b', [[0, [b.feature], b.vertices]]),
    ];
    const result = moveStart(base, 'G', 0, -100);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(featureAt(result.histories, 'G', -50)?.kind).toBe(FEATURE_KIND.Leaf);
    expect(featureAt(result.histories, 'M', -50)).toBeUndefined();
    expect(outlineAt(result.histories, 'G', -50)).toEqual(outlineAt(base, 'G', 0));
    expect(issues(result.histories)).toEqual([]);
  });
});

describe('B74-1 の 7〜9: 断る形・予告と確定・質問 b', () => {
  it('7: 和が作れない形（下位領域が引く頂点が記録に無い）では、理由を言って断る', () => {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'F');
    const base = [own('F', [[0, [aggregateOf('F')], []]]), own('a', [[0, [a.feature], a.vertices.slice(1)]])];
    const result = moveStart(base, 'F', 0, -100);
    expect(result.ok ? 'ok' : result.reason?.code).toBe('leafPeriodShapeUnresolved');
  });

  it('7: 写す年に集約地物が居ない・下位領域の居る年が無い区間は、共有の関数が断る', () => {
    const base = federation();
    const mint = leafPeriodMint(base);
    // 形を取る年（区間の終わり）が無い。
    const open = makeAggregateLeafPeriod(base, asFeatureId('F'), { start: Y(5000), end: null }, LEAF_PERIOD_SOURCE.Following, calendar, mint);
    expect(open.ok ? 'ok' : open.reason.code).toBe('leafPeriodShapeUnresolved');
    // 直前の年に集約地物が居ない。
    const before = makeAggregateLeafPeriod(base, asFeatureId('F'), { start: Y(-100), end: Y(0) }, LEAF_PERIOD_SOURCE.Preceding, calendar, mint);
    expect(before.ok ? 'ok' : before.reason.code).toBe('leafPeriodShapeUnresolved');
  });

  it('8: 同じ入力からは同じ記録になる（押す前の予告と確定）。採番は記録の id と、渡した避ける id を避ける', () => {
    const base = federation();
    const once = moveStart(base, 'F', 0, -100);
    const twice = moveStart(base, 'F', 0, -100);
    expect(twice).toEqual(once);
    if (!once.ok) throw new Error(JSON.stringify(once.reason));
    const existing = collectRawIds(projectOf(base));
    const minted = leafVertexIds(featureAt(once.histories, 'F', -50));
    expect([...minted].filter((id) => existing.has(id))).toEqual([]);
    // 吸着の書き置きが指す頂点のように、記録に無い id を避けるよう渡すと、その id は使わない。
    const avoided = moveStart(base, 'F', 0, -100, new Set(minted));
    if (!avoided.ok) throw new Error(JSON.stringify(avoided.reason));
    const again = leafVertexIds(featureAt(avoided.histories, 'F', -50));
    expect([...again].filter((id) => minted.has(id))).toEqual([]);
  });

  it('9: 写す形の元の下位領域が、延ばした期間に最上位の地物として既に居れば、開始年を動かさずに理由を言う（仮決定 4）', () => {
    // 0 年に、-500 年からある国 a・b を束ねて連邦 F を作った形。
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx);
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx);
    const under = (f: LeafFeature): Feature => ({ ...f, parentId: asFeatureId('F') });
    const base = [
      own('F', [[0, [aggregateOf('F')], []]]),
      own('a', [[-500, [a.feature], a.vertices], [0, [under(a.feature)], a.vertices]]),
      own('b', [[-500, [b.feature], b.vertices], [0, [under(b.feature)], b.vertices]]),
    ];
    expect(issues(base)).toEqual([]);
    const result = moveStart(base, 'F', 0, -100);
    expect(result.ok).toBe(false);
    if (!result.ok && result.reason?.code === 'leafPeriodChildrenPresent') {
      expect(result.reason.featureIds.map(String).sort()).toEqual(['a', 'b']);
    } else {
      throw new Error(JSON.stringify(result));
    }
  });

  it('9: 重なる相手が下位領域でない地物なら断らない（重なりは確定の束ねの競合解決プロセスが扱う。B74-2）', () => {
    const vtx = vertexPool('p');
    const x = leaf('x', [{ outer: square(5, 2, 15, 8) }], vertexPool('x'));
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'F');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'F');
    const base = [
      own('F', [[0, [aggregateOf('F')], []]]),
      own('a', [[0, [a.feature], a.vertices]]),
      own('b', [[0, [b.feature], b.vertices]]),
      own('x', [[-500, [x.feature], x.vertices, 0]]),
    ];
    const result = moveStart(base, 'F', 0, -100);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(featureAt(result.histories, 'F', -50)?.kind).toBe(FEATURE_KIND.Leaf);
    expect(featureAt(result.histories, 'x', -50)).toBeDefined();
  });

  it('9 の終わりの側（進め役の決定 2026-12-11）: 延ばした期間に、利用者が最上位にした元の下位領域が居れば、終わりを延ばさずに理由を言う', () => {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'F');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'F');
    const top = (f: AreaFeature): AreaFeature => withChosenParentId(f, undefined);
    const base = [
      own('F', [[0, [aggregateOf('F')], [], 500]]),
      own('a', [[0, [a.feature], a.vertices], [500, [top(a.feature)], a.vertices]]),
      own('b', [[0, [b.feature], b.vertices], [500, [top(b.feature)], b.vertices]]),
    ];
    expect(issues(base)).toEqual([]);
    const result = moveEnd(base, 'F', 0, 900);
    expect(result.ok).toBe(false);
    if (!result.ok && result.reason?.code === 'leafPeriodFormerChildrenPresent') {
      expect(result.reason.featureIds.map(String).sort()).toEqual(['a', 'b']);
    } else {
      throw new Error(JSON.stringify(result));
    }
    // 終了年を消すだけなら末端地物の期間を作らないので、断らない（B435）。
    const cleared = moveEnd(base, 'F', 0, null);
    if (!cleared.ok) throw new Error(JSON.stringify(cleared.reason));
    expect(cleared.leafPeriods).toEqual([]);
    expect(issues(cleared.histories)).toEqual([]);
  });
});

describe('末端地物の期間へ集約地物の歴史の錨を広げる編集は断る（B74 の直し残し 6-d）', () => {
  // 終了年を書いて延ばした期間の末端地物の歴史の錨を消す操作だけは、その年が元の「存在しない」に戻るので許可する
  // （B259。`interval-edit.written-end.test.ts`）。B74 で、延ばした期間のうち下位領域が存在しない区間は
  // 末端地物になる（所有者の答え 2026-12-10「下位領域ができた年から集約地物」）。その後、同じ地物が末端地物として
  // 存在した年へ集約地物の歴史の錨を広げる（開始年をより古い年へ動かす・末端地物の歴史の錨を消す・その開始年をより
  // 新しい年へ動かす）と、存在する区間は増えないため末端地物にする処理を通らず、下位領域の無い集約地物が残っていた。
  // 拒否して理由を示す。

  /** F の `index` 番目の歴史の錨に、開始・終わり・削除の編集を当てる。 */
  function editAnchor(histories: readonly FeatureHistory[], index: number, op: 'start' | 'end' | 'delete', year: number | null = null) {
    const series = histories.find((h) => h.featureId === asFeatureId('F'))!.series;
    const anchorId = series.entries[index]!.anchor.id;
    return editFeatureInterval(
      histories,
      asFeatureId('F'),
      (s: AnchorSeries) =>
        op === 'start'
          ? changeStart(s, anchorId, Y(year!), calendar)
          : op === 'end'
            ? setEnd(s, anchorId, year === null ? null : Y(year), calendar)
            : deleteAnchor(s, anchorId, calendar),
      calendar,
    );
  }
  /** F の歴史の錨の並び（`開始:種類`）。 */
  const kindsOf = (histories: readonly FeatureHistory[]) =>
    histories
      .find((h) => h.featureId === asFeatureId('F'))!
      .series.entries.map((e) => `${String(e.start.year)}:${e.anchor.snapshot.features.find((f) => f.id === asFeatureId('F'))?.kind ?? '-'}`);

  /** 開始の側: federation の F の開始を -100 年へ動かした後（-100 年の末端地物、0 年の集約地物）。 */
  function startSide(): readonly FeatureHistory[] {
    const r = moveStart(federation(), 'F', 0, -100);
    if (!r.ok) throw new Error(JSON.stringify(r.reason));
    return r.histories;
  }
  /**
   * 終了年側: 下位領域がすべて 500 年に終わる F の終了年を 900 年へ延ばした後（0 年の集約地物、500 年の末端地物）。
   */
  function endSide(): readonly FeatureHistory[] {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'F');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'F');
    const r = moveEnd(
      [own('F', [[0, [aggregateOf('F')], [], 500]]), own('a', [[0, [a.feature], a.vertices, 500]]), own('b', [[0, [b.feature], b.vertices, 500]])],
      'F',
      0,
      900,
    );
    if (!r.ok) throw new Error(JSON.stringify(r.reason));
    return r.histories;
  }
  /** 利用者が描いた末端地物 F（-500 年から。a より狭い）が、0 年に a・b の上位領域になった形（B74 を通らない）。 */
  function drawnLeaf(): readonly FeatureHistory[] {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'F');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'F');
    const F = leaf('F', [{ outer: square(2, 2, 8, 8) }], vertexPool('q'));
    return [own('F', [[-500, [F.feature], F.vertices], [0, [aggregateOf('F')], []]]), own('a', [[0, [a.feature], a.vertices]]), own('b', [[0, [b.feature], b.vertices]])];
  }
  /** 末端地物の歴史の錨が 2 本（-100 年と -50 年。形が違う）続いてから、0 年に集約地物になる形。 */
  function twoLeafAnchors(): readonly FeatureHistory[] {
    const vtx = vertexPool('p');
    const a = leaf('a', [{ outer: square(0, 0, 10, 10) }], vtx, 'F');
    const b = leaf('b', [{ outer: square(10, 0, 20, 10) }], vtx, 'F');
    const F1 = leaf('F', [{ outer: square(0, 0, 10, 10) }], vertexPool('q'));
    const F2 = leaf('F', [{ outer: square(0, 0, 20, 10) }], vertexPool('s'));
    return [
      own('F', [[-100, [F1.feature], F1.vertices], [-50, [F2.feature], F2.vertices], [0, [aggregateOf('F')], []]]),
      own('a', [[0, [a.feature], a.vertices]]),
      own('b', [[0, [b.feature], b.vertices]]),
    ];
  }

  it('前提: 4 つの形はどれも読み込みの検査が何も言わない', () => {
    expect(kindsOf(startSide())).toEqual(['-100:leaf', '0:aggregate']);
    expect(kindsOf(endSide())).toEqual(['0:aggregate', '500:leaf']);
    for (const base of [startSide(), endSide(), drawnLeaf(), twoLeafAnchors()]) expect(issues(base)).toEqual([]);
  });

  it.each([
    ['開始の側: 集約地物の開始年を末端地物の期間（-50 年）へ動かす', startSide, 1, 'start', -50, -50],
    ['終わりの側: 末端地物の歴史の錨の開始年を後ろ（600 年）へ動かす', endSide, 1, 'start', 600, 500],
    ['利用者が描いた末端地物: 集約地物の開始年を -100 年へ動かす', drawnLeaf, 1, 'start', -100, -100],
    ['末端地物の歴史の錨が 2 本: 集約地物の開始年を 2 本目の期間（-30 年）へ動かす', twoLeafAnchors, 2, 'start', -30, -30],
  ] as const)('%s と、下位領域の無い年に集約地物が残るので断り、その年を言う', (_label, base, index, op, year, from) => {
    const result = editAnchor(base(), index, op, year);
    expect(result.ok ? 'ok' : result.reason).toEqual({ code: 'aggregateWithoutChildren', from: Y(from) });
  });

  it('末端地物の期間へ広げない編集は、今までどおり確定し、読み込みの検査が何も言わない', () => {
    const cases: readonly [string, () => readonly FeatureHistory[], number, 'start' | 'end' | 'delete', number | null, readonly string[]][] = [
      ['末端地物の開始年をさらに前へ', startSide, 0, 'start', -200, ['-200:leaf', '0:aggregate']],
      ['末端地物の開始年を後ろへ（末端地物の期間の中）', startSide, 0, 'start', -50, ['-50:leaf', '0:aggregate']],
      ['末端地物の歴史の錨を消す', startSide, 0, 'delete', null, ['0:aggregate']],
      ['末端地物の期間に終わりを打つ', startSide, 0, 'end', -50, ['-100:leaf', '0:aggregate']],
      ['集約地物の期間に終わりを打つ', startSide, 1, 'end', 100, ['-100:leaf', '0:aggregate']],
      ['終わりの側の末端地物に終わりを打つ', endSide, 1, 'end', 700, ['0:aggregate', '500:leaf']],
      ['終わりの側の集約地物の開始年を前へ（延ばした期間は B74 の末端地物）', endSide, 0, 'start', -50, ['-50:leaf', '0:aggregate', '500:leaf']],
      ['終わりの側の末端地物の歴史の錨を消す（500 年からは存在しない。B259）', endSide, 1, 'delete', null, ['0:aggregate']],
      ['2 本目の末端地物の歴史の錨を消す', twoLeafAnchors, 1, 'delete', null, ['-100:leaf', '0:aggregate']],
    ];
    for (const [label, base, index, op, year, kinds] of cases) {
      const result = editAnchor(base(), index, op, year);
      if (!result.ok) throw new Error(`${label}: ${JSON.stringify(result.reason)}`);
      expect([label, kindsOf(result.histories)]).toEqual([label, kinds]);
      expect([label, issues(result.histories)]).toEqual([label, []]);
    }
  });
});

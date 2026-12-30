// 末端地物の結果地物について、合体（結合）した年より新しい年の形を、主体の記録から求める。確定と、
// 結合のダイアログの予告が、確定の前の記録から同じ計画を作る。土地を合わせて番号をそろえる
// {@link walkMergedLand} は、集約地物の結果地物の直轄領（`result-direct-domain.ts`）でも使う。
//
// - 結果地物は、主体が途切れずに続く間（{@link mergeRunAt}）、その時点に続いている主体の形を
//   合わせた形を持つ。時間的飛び地の後に戻る主体は入らない。
// - 主体の形は、末端地物ならその形、集約地物になっていれば直轄領の形。ほかの下位領域は結果地物の
//   下へ移るので、ここでは合わせない。合わせると、主体と頂点を共有しない下位領域の番号まで変わる。
// - どの主体も自分の土地を持たない時点では、下位領域 1 つの形を仮に持つ。確定が集約地物に
//   作り替えるときに、下位領域の土地を引くので残らない。
// - 調べるのは、主体の歴史の錨の開始、続きの終わり、集約地物になっている主体の下位領域が変わる
//   時点。合わせた形が 1 つ前と同じなら、歴史の錨は作らない。
// - 頂点の番号は、その時点の主体の記録のもの。合体した年に付け替えた番号は、頂点が同じ点にある間、
//   より新しい時点でも同じように付け替える。隣の地物も同じ決まりで付け替わるので、番号がそろう。
//   より新しい時点に初めて重なる頂点は、その時点から付け替え、隣にも当てる
//   （{@link MergeSeriesRemap}）。

import type { CarryAcrossAbsence } from '../affiliation/parent-carry';
import type { SourceReturns } from '../affiliation/return-anchors';
import { insideAny, type TimeInterval } from '../affiliation/series-intervals';
import { recordInSeriesAt } from '../editing/containing-history';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { samePointAcrossSeam } from '../geo/seam';
import { toCell } from '../geometry/quantize';
import { firstOwnerHistories, recordedSliceAt } from '../hierarchy/existence';
import { buildForest, leafDescendantIds } from '../hierarchy/forest';
import { asRingId, asVertexId, type FeatureId, type RingId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { pieceCoordKey, type PieceIdPorts } from '../piece-vertices';
import { childBoundaryCandidates } from '../promotion/materialize-over-time';
import { createShape, isWholeWorldOutline, RING_KIND, createHoleRing, createTerritoryRing, type Ring, type Shape } from '../ring';
import type { VertexRemap } from '../shared-vertex';
import type { Calendar } from '../time/calendar';
import { compare, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { createMergeVertexReuseCheck, createVertexReuseCheck, type VertexReuseCheck } from '../vertex-reuse';

import { uniteLeafShapes } from './leaf-union';
import { createNeighbourBorders, type NeighbourBorders } from './neighbour-borders';
import { mergeResultEndAt, mergeRunAt } from './result-period';

/** 結果地物の、ある時点の形。 */
export interface MergeSeriesLand {
  readonly shape: Shape;
  /** `shape` が引く頂点の体を全部含む。 */
  readonly vertices: readonly Vertex[];
}

/** 結果地物の形が変わる時点 1 つ。 */
export interface MergeSeriesStep {
  readonly at: TimePoint;
  /**
   * その時点からの形。続いている主体がどれも土地を持たなければ undefined で、
   * 結果地物はその間存在しない。
   */
  readonly land: MergeSeriesLand | undefined;
  /**
   * その時点で形が変わり、結果地物がその変化を引き継ぐ主体。座標で比べるので、頂点の番号だけが
   * 変わった主体は入らない。番号だけを替えるための時点では空。
   */
  readonly changed: readonly FeatureId[];
  /** その時点に終わった主体。 */
  readonly ended: readonly FeatureId[];
}

/** `at` からの、頂点の番号の付け替え。元の番号から新しい番号を引く。 */
export interface MergeSeriesRemap {
  readonly at: TimePoint;
  readonly remap: VertexRemap;
  /** 新しい番号の体を全部含む。 */
  readonly vertices: readonly Vertex[];
}

/** 結果地物の、合体した年より新しい年の計画。 */
export type MergeSeriesPlan =
  | {
      readonly kind: 'ok';
      /** 形が変わる時点（古い順。合体した年と、結果地物の終わりは入らない）。 */
      readonly steps: readonly MergeSeriesStep[];
      /** より新しい時点の和が出した付け替え（古い順。合体した年の分は入らない）。 */
      readonly remaps: readonly MergeSeriesRemap[];
      /** 結果地物の終わり（最後の主体の続きの終わり。null は終わり無し）。 */
      readonly end: TimePoint | null;
    }
  | {
      /** 合わせた形を作れない時点があった（最初の 1 つ）。 */
      readonly kind: 'refused';
      readonly at: TimePoint;
      /** その時点に続いている主体。 */
      readonly featureIds: readonly FeatureId[];
    };

export interface MergeSeriesInput {
  /** 確定の前の記録。 */
  readonly histories: readonly FeatureHistory[];
  readonly targetIds: readonly FeatureId[];
  /** 合体した年。 */
  readonly at: TimePoint;
  readonly calendar: Calendar;
  /** 合体した年の結果地物の形と、その和が出した付け替え。 */
  readonly first: MergeSeriesLand & { readonly remap: VertexRemap };
  /** 頂点と輪の新しい番号を作る関数。要るときに 1 度だけ作る。 */
  readonly ids: () => PieceIdPorts;
  /** 形だけ無い期間を越えて再び現れる主体も、結果地物へ入れるか（結合のダイアログの選択）。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence | undefined;
  /** 結果地物が上位領域と一緒に終わったままの間の、主体の戻り。 */
  readonly returns?: SourceReturns | undefined;
}

/** 末端地物 1 件の、ある時点の記録（頂点の体つき）。 */
interface LeafRecord {
  readonly feature: LeafFeature;
  readonly store: VertexStore;
}

/**
 * 形を比べるためのキー（輪ごとの、頂点の番号と座標）。輪の番号・始点・向き・並び順の違いは
 * 同じとみなす。
 */
export function shapeKey(shape: Shape, store: VertexStore): string {
  return ringsKey(shape, (id) => {
    const c = getVertex(store, id)?.coordinate;
    return `${id}@${String(c?.lon)},${String(c?.lat)}`;
  });
}

/**
 * 土地の輪郭を比べるためのキー。{@link shapeKey} と違って頂点の番号を含めず、経度 180 と
 * -180 は同じ点とみなす。
 */
export function outlineKey(shape: Shape, store: VertexStore): string {
  return ringsKey(shape, (id) => {
    const vertex = getVertex(store, id);
    return vertex === undefined ? String(id) : pieceCoordKey(vertex.coordinate);
  });
}

/** 輪ごとの、頂点の文字列 `pointOf` の並び（始点・向き・並び順を揃える）。 */
function ringsKey(shape: Shape, pointOf: (id: VertexId) => string): string {
  return shape.rings
    .map((ring) => {
      const points = ring.vertexIds.map(pointOf);
      let from = 0;
      for (let i = 1; i < points.length; i += 1) if (points[i]! < points[from]!) from = i;
      const forward = [...points.slice(from), ...points.slice(0, from)];
      const next = forward[1];
      const last = forward[forward.length - 1];
      const oneWay =
        next !== undefined && last !== undefined && last < next ? [forward[0]!, ...forward.slice(1).reverse()] : forward;
      return `${ring.kind}${ring.circlingSide ?? ''}:${oneWay.join(' ')}`;
    })
    .sort()
    .join('|');
}

/** 形と、その頂点の体。 */
interface KeyedPart {
  readonly shape: Shape;
  readonly store: VertexStore;
}

/**
 * 比べるときにだけ文字列を作るキー。時点ごとに全部作ると、予告と確定が長く止まる。違う形の多くは
 * `latSum` だけで分かる。
 */
interface LazyKey {
  readonly parts: readonly KeyedPart[];
  /**
   * 頂点の緯度（目盛りの整数）の和を 32 ビットに収めた数。輪の順・始点・向きによらず、
   * 同じ形なら必ず同じになる。
   */
  readonly latSum: number;
  readonly text: () => string;
}

function lazyKey(parts: readonly KeyedPart[], keyOf: (shape: Shape, store: VertexStore) => string): LazyKey {
  let latSum = 0;
  for (const { shape, store } of parts) {
    for (const ring of shape.rings) {
      for (const id of ring.vertexIds) {
        const vertex = getVertex(store, id);
        if (vertex !== undefined) latSum = (latSum + (toCell(vertex.coordinate.lat) | 0)) | 0;
      }
    }
  }
  let text: string | undefined;
  return { parts, latSum, text: () => (text ??= parts.map((p) => keyOf(p.shape, p.store)).sort().join('/')) };
}

/** 2 つのキーの文字列が同じか。 */
function sameKey(a: LazyKey | undefined, b: LazyKey | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.latSum !== b.latSum) return false;
  const sameRecords =
    a.parts.length === b.parts.length &&
    a.parts.every((p, i) => p.shape === b.parts[i]!.shape && p.store === b.parts[i]!.store);
  return sameRecords || a.text() === b.text();
}

/** 輪の番号を `idOf` で付け替えた形（穴・飛び地の親の輪の指し先も一緒に）。 */
function withRingIds(shape: Shape, idOf: (ring: Ring) => RingId): Shape {
  const ids = new Map<RingId, RingId>(shape.rings.map((ring) => [ring.id, idOf(ring)]));
  return createShape(
    shape.rings.map((ring) => {
      const id = ids.get(ring.id)!;
      const parentId = ring.parentRingId === undefined ? undefined : (ids.get(ring.parentRingId) ?? ring.parentRingId);
      return ring.kind === RING_KIND.Territory || parentId === undefined
        ? createTerritoryRing(id, ring.vertexIds, parentId, ring.circlingSide)
        : createHoleRing(id, ring.vertexIds, parentId, ring.circlingSide);
    }),
  );
}

/**
 * `next` の輪のうち、1 つ前の形 `previous` の輪と同じ種類で頂点を共有するものに、その輪の番号を
 * 使う。頂点の無い、世界全体の外周どうしも同じ番号にする。番号が年ごとに替わると、
 * 選んでいる頂点が年をまたいだときに外れる。
 */
function ringIdsFromPreviousYear(previous: Shape, next: Shape): Shape {
  const ringOf = new Map<VertexId, Ring[]>();
  for (const ring of previous.rings) {
    for (const id of ring.vertexIds) {
      const list = ringOf.get(id);
      if (list === undefined) ringOf.set(id, [ring]);
      else list.push(ring);
    }
  }
  const used = new Set<RingId>();
  return withRingIds(next, (ring) => {
    if (isWholeWorldOutline(ring)) return previous.rings.find(isWholeWorldOutline)?.id ?? ring.id;
    for (const id of ring.vertexIds) {
      const hit = ringOf.get(id)?.find((r) => r.kind === ring.kind && !used.has(r.id));
      if (hit === undefined) continue;
      used.add(hit.id);
      return hit.id;
    }
    return ring.id;
  });
}

/**
 * これまでに出た番号の付け替えを、古い順に適用する関数を作る。新しい番号の頂点と同じ
 * 点にあるものだけを付け替える。
 */
function createNaming(): {
  readonly add: (remap: VertexRemap, vertices: readonly Vertex[]) => void;
  readonly rename: (record: LeafRecord) => LeafRecord;
} {
  const layers: { readonly remap: VertexRemap; readonly bodies: ReadonlyMap<VertexId, Vertex> }[] = [];
  // 座標は、付け替え先の頂点のものを使う。同じ点でも、経度が 180 と -180 で書かれていることがある。
  const renamed = (vertex: Vertex): Vertex => {
    let out = vertex;
    for (const { remap, bodies } of layers) {
      const to = remap.get(out.id);
      const body = to === undefined ? undefined : bodies.get(to);
      if (body !== undefined && samePointAcrossSeam(vertex.coordinate, body.coordinate)) out = body;
    }
    return out;
  };
  return {
    add: (remap, vertices) => {
      if (remap.size > 0) layers.push({ remap, bodies: new Map(vertices.map((v) => [v.id, v])) });
    },
    rename: ({ feature, store }) => {
      const bodies = new Map<VertexId, Vertex>();
      const names = new Map<VertexId, VertexId>();
      for (const id of referencedVertexIds(feature)) {
        const vertex = getVertex(store, id);
        if (vertex === undefined) continue;
        const body = renamed(vertex);
        names.set(id, body.id);
        bodies.set(body.id, body);
      }
      const rings = feature.shape.rings.map((ring): Ring => ({ ...ring, vertexIds: ring.vertexIds.map((id) => names.get(id) ?? id) }));
      return { feature: withLeafShape(feature, createShape(rings)), store: { byId: bodies } };
    },
  };
}

/** 主体 1 件の、ある時点の自分の土地。 */
export interface TargetLand {
  readonly featureId: FeatureId;
  /** 自分の土地（末端地物ならそれ自身、集約地物なら直轄領）。 */
  readonly leaves: readonly LeafRecord[];
  /** 自分の土地が無い集約地物の、下位領域 1 つ（先頭の決まり）。 */
  readonly childOnly: readonly LeafRecord[];
}

/** 土地のキーを作る関数。次の時点でも比べるので、土地ごとに覚える。 */
function landKeyBy(keyOf: (shape: Shape, store: VertexStore) => string): (land: TargetLand) => LazyKey {
  const keys = new WeakMap<TargetLand, LazyKey>();
  return (land) => {
    let key = keys.get(land);
    if (key === undefined) {
      const parts = [...land.leaves, ...land.childOnly].map(({ feature, store }) => ({ shape: feature.shape, store }));
      keys.set(land, (key = lazyKey(parts, keyOf)));
    }
    return key;
  };
}
/** 主体の土地のキー（頂点の番号も含む）。変わったかを調べる。 */
const landKey = landKeyBy(shapeKey);
/** 主体の土地の輪郭のキー。番号だけが替わったかを調べる。 */
const landOutline = landKeyBy(outlineKey);

/** `featureId` の直轄領である記録を、どこかの年に持つ系列。 */
export function directDomainHistoriesOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
): readonly FeatureHistory[] {
  return histories.filter((h) =>
    h.series.entries.some((e) =>
      e.anchor.snapshot.features.some((f) => f.id === h.featureId && isDirectDomainLeaf(f) && f.parentId === featureId),
    ),
  );
}

/**
 * 主体のその時点の土地を読む関数を作る。`childFallback` が真なら、自分の土地が無い集約地物の
 * 下位領域 1 つを `childOnly` に入れる。偽なら空。
 */
export function createLandReader(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
  childFallback: boolean,
): (featureId: FeatureId, at: TimePoint) => TargetLand {
  const owners = firstOwnerHistories(histories);
  const seriesOf = new Map(owners.map((h) => [h.featureId, h.series]));
  const leafRecord = (feature: Feature | undefined, store: VertexStore | undefined): LeafRecord[] =>
    feature?.kind === FEATURE_KIND.Leaf && store !== undefined ? [{ feature, store }] : [];
  const recordOf = (featureId: FeatureId, at: TimePoint) => {
    const series = seriesOf.get(featureId);
    return series === undefined ? undefined : recordInSeriesAt(series, featureId, at, calendar);
  };
  const directDomainIds = new Map<FeatureId, readonly FeatureId[]>();
  const directDomainIdsOf = (featureId: FeatureId): readonly FeatureId[] => {
    let ids = directDomainIds.get(featureId);
    if (ids === undefined) {
      ids = directDomainHistoriesOf(owners, featureId).map((h) => h.featureId);
      directDomainIds.set(featureId, ids);
    }
    return ids;
  };
  const leafAt = (id: FeatureId, at: TimePoint): LeafRecord[] => {
    const record = recordOf(id, at);
    return leafRecord(record?.feature, record?.entry.anchor.snapshot.vertices);
  };
  return (featureId, at) => {
    const own = recordOf(featureId, at);
    const aggregate = own?.feature.kind === FEATURE_KIND.Aggregate;
    const leaves = aggregate
      ? directDomainIdsOf(featureId)
          .flatMap((id) => leafAt(id, at))
          .filter(({ feature }) => isDirectDomainLeaf(feature) && feature.parentId === featureId)
      : leafRecord(own?.feature, own?.entry.anchor.snapshot.vertices);
    const childOnly =
      childFallback && aggregate && leaves.length === 0
        ? leafDescendantIds(buildForest(recordedSliceAt(owners, at, calendar).features), featureId)
            .flatMap((id) => leafAt(id, at))
            .slice(0, 1)
        : [];
    return { featureId, leaves, childOnly };
  };
}

/** 主体の形が変わりうる時点（合体した年より新しいもの。先頭の決まり）。 */
function candidateTimes(
  histories: readonly FeatureHistory[],
  runs: readonly { readonly featureId: FeatureId; readonly run: TimeInterval }[],
  at: TimePoint,
  calendar: Calendar,
): readonly TimePoint[] {
  const times: TimePoint[] = [];
  for (const { featureId, run } of runs) {
    if (run.end !== null) times.push(run.end);
    const own = firstOwnerHistories(histories).find((h) => h.featureId === featureId);
    // 合体した年より古い錨で集約地物になっている主体も、下位領域の境目を見る。
    let aggregate =
      own !== undefined &&
      recordInSeriesAt(own.series, featureId, run.start, calendar)?.feature.kind === FEATURE_KIND.Aggregate;
    for (const entry of own?.series.entries ?? []) {
      if (!insideAny(entry.start, [run], calendar)) continue;
      times.push(entry.start);
      aggregate ||= entry.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Aggregate);
    }
    if (!aggregate) continue;
    for (const t of childBoundaryCandidates({ histories }, featureId, calendar)) {
      if (insideAny(t, [run], calendar)) times.push(t);
    }
  }
  return sortUniqueTimes(times, calendar).filter((t) => compare(t, at, calendar) > 0);
}

/**
 * より新しい時点 `t` で、主体の頂点の番号をそのまま使ってよいかを判定する。結果地物の形は主体の
 * 記録が変わる時点ごとに作るため、同じ番号が別の座標で現れても食い違わない。使えないのは、同じ点に
 * 別の番号の頂点が重なり、そのいずれかがより新しい歴史の錨にも現れるときである。1 つにまとめると、
 * 別々に動く片方だけが残ってしまう。
 */
export function reusableAt(histories: readonly FeatureHistory[], t: TimePoint, calendar: Calendar): VertexReuseCheck {
  const notInLater = createVertexReuseCheck(histories, t, calendar);
  return (vertex, alone) => alone || notInLater(vertex);
}

export interface MergedLandInput {
  /** 見る時点（古い順）。 */
  readonly times: readonly TimePoint[];
  /** その時点に合わせる土地。 */
  readonly landsAt: (t: TimePoint) => readonly TargetLand[];
  /** `t` の和で、主体の記録の頂点をそのまま使ってよいか。 */
  readonly reusable: (t: TimePoint) => VertexReuseCheck;
  /** 組み直した形を使ってよいかを決める、隣の地物との境。省略すると、組み直さずに断る。 */
  readonly neighbours?: NeighbourBorders;
  /** `times` より古い時点でもう決まっている形と、番号の付け替え。無ければ、最初の時点から作る。 */
  readonly start?: MergeSeriesLand & { readonly remap: VertexRemap; readonly lands: readonly TargetLand[] };
  /** `start` が無いとき、最初の形が輪の番号を引き継ぐ形（{@link ringIdsFromPreviousYear}）。 */
  readonly ringsOf?: Shape;
  readonly ids: () => PieceIdPorts;
}

/**
 * 時点ごとに土地を合わせ、頂点の番号か座標が 1 つ前と違う時点だけを返す。作れない時点があれば、
 * 最初のもので止める。
 */
export function walkMergedLand(input: MergedLandInput):
  | { readonly kind: 'ok'; readonly steps: readonly MergeSeriesStep[]; readonly remaps: readonly MergeSeriesRemap[] }
  | Extract<MergeSeriesPlan, { readonly kind: 'refused' }> {
  const { landsAt, start } = input;
  const naming = createNaming();
  if (start !== undefined) naming.add(start.remap, start.vertices);
  let ports: PieceIdPorts | undefined;
  const ids: PieceIdPorts = {
    nextVertexId: () => (ports ??= input.ids()).nextVertexId(),
    nextRingId: () => (ports ??= input.ids()).nextRingId(),
  };

  const steps: MergeSeriesStep[] = [];
  const remaps: MergeSeriesRemap[] = [];
  let previous = start?.lands ?? [];
  let shape = start?.shape ?? input.ringsOf;
  const startParts = start && [{ shape: start.shape, store: createVertexStore(start.vertices) }];
  let key = startParts && lazyKey(startParts, shapeKey);
  let outline = startParts && lazyKey(startParts, outlineKey);
  for (const t of input.times) {
    const lands = landsAt(t);
    const before = previous;
    previous = lands;
    const beforeOf = (l: TargetLand): TargetLand | undefined => before.find((b) => b.featureId === l.featureId);
    const touched = lands.filter((l) => {
      const was = beforeOf(l);
      return was === undefined || !sameKey(landKey(was), landKey(l));
    });
    const ended = before.filter((b) => !lands.some((l) => l.featureId === b.featureId)).map((b) => b.featureId);
    if (touched.length === 0 && ended.length === 0) continue;
    // 1 つ前の時点から `next` に変わるときに、形の変わった主体。`next` が undefined なら、
    // 土地が無くなる。
    const changedInto = (next: LazyKey | undefined): readonly FeatureId[] => {
      if (sameKey(next, outline)) return [];
      outline = next;
      return touched
        .filter((l) => {
          const was = beforeOf(l);
          return was === undefined || !sameKey(landOutline(was), landOutline(l));
        })
        .map((l) => l.featureId);
    };

    const own = lands.flatMap((l) => l.leaves);
    const leaves = (own.length > 0 ? own : lands.flatMap((l) => l.childOnly).slice(0, 1)).map(naming.rename);
    if (leaves.length === 0) {
      if (key !== undefined) steps.push({ at: t, land: undefined, changed: changedInto(undefined), ended });
      key = undefined;
      continue;
    }
    let land: MergeSeriesLand;
    let remap: VertexRemap | undefined;
    if (leaves.length === 1) {
      const { feature, store } = leaves[0]!;
      land = { shape: withRingIds(feature.shape, () => ids.nextRingId()), vertices: [...store.byId.values()] };
    } else {
      const united = uniteLeafShapes(
        leaves.map((l) => l.feature),
        createVertexStore(leaves.flatMap((l) => [...l.store.byId.values()])),
        ids,
        input.reusable(t),
        input.neighbours,
      );
      if (united.kind !== 'ok') return { kind: 'refused', at: t, featureIds: lands.map((l) => l.featureId) };
      land = united;
      remap = united.remap;
    }
    if (remap !== undefined && remap.size > 0) {
      remaps.push({ at: t, remap, vertices: land.vertices });
      naming.add(remap, land.vertices);
    }
    const landParts = [{ shape: land.shape, store: createVertexStore(land.vertices) }];
    const nextKey = lazyKey(landParts, shapeKey);
    if (sameKey(nextKey, key)) continue;
    key = nextKey;
    shape = shape === undefined ? land.shape : ringIdsFromPreviousYear(shape, land.shape);
    const changed = changedInto(lazyKey(landParts, outlineKey));
    steps.push({ at: t, land: { shape, vertices: land.vertices }, changed, ended });
  }
  return { kind: 'ok', steps, remaps };
}

/**
 * 調べる時点に、主体が戻る年（{@link SourceReturns}）を足し、結果地物がまだ戻っていない年を
 * 除く。
 */
export function withReturnTimes(
  times: readonly TimePoint[], returns: SourceReturns | undefined, calendar: Calendar,
): readonly TimePoint[] {
  return returns === undefined ? times : sortUniqueTimes([...times, ...returns.changes], calendar).filter((t) => !returns.awaiting(t));
}

/** 合体した年から続く主体と、形が変わりうる時点を、形を読まずに求める。予告と確定が使う。 */
function seriesTiming(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence: CarryAcrossAbsence | undefined,
) {
  const end = mergeResultEndAt(histories, targetIds, at, calendar, carryAcrossAbsence);
  const runs = [...new Set(targetIds)].flatMap((featureId) => {
    const run = mergeRunAt(histories, featureId, at, calendar, carryAcrossAbsence);
    return run === undefined ? [] : [{ featureId, run }];
  });
  // 結果地物の終わりは形を作る時点ではないが、予告に出るので候補からはまだ外さない。
  const candidates = candidateTimes(histories, runs, at, calendar);
  return { end, runs, candidates };
}

/** 末端地物どうしを `at` に合体した結果地物の、より新しい年の計画（先頭の決まり）。 */
export function planMergeResultSeries(input: MergeSeriesInput): MergeSeriesPlan {
  return planWithTiming(input, seriesTiming(input.histories, input.targetIds, input.at, input.calendar, input.carryAcrossAbsence));
}

function planWithTiming(input: MergeSeriesInput, timing: ReturnType<typeof seriesTiming>): MergeSeriesPlan {
  const { histories, at, calendar, first } = input;
  const { end, runs, candidates } = timing;
  const landOf = createLandReader(histories, calendar, true);
  const { returns } = input;
  const landsAt = (t: TimePoint): readonly TargetLand[] =>
    runs.filter(({ featureId, run }) => insideAny(t, [run], calendar) && returns?.counts(featureId, t) !== false).map(({ featureId }) => landOf(featureId, t));
  const walked = walkMergedLand({
    times: withReturnTimes(candidates, returns, calendar).filter((t) => end === null || compare(t, end, calendar) < 0),
    landsAt,
    reusable: (t) => reusableAt(histories, t, calendar),
    neighbours: createNeighbourBorders(histories, input.targetIds),
    start: { ...first, lands: landsAt(at) },
    ids: input.ids,
  });
  return walked.kind === 'ok' ? { ...walked, end } : walked;
}

/** 予告で使う、仮の番号を作る関数。記録へは書かない。 */
export function previewIds(): PieceIdPorts {
  let n = 0;
  return {
    nextVertexId: () => asVertexId(`merge-preview-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`merge-preview-r-${String((n += 1))}`),
  };
}

/**
 * 末端地物どうしを合体する前の、予告のための計画。合体した年の形も確定と同じ処理で作ってから、
 * {@link planMergeResultSeries} と同じ計画を作る。合体した年の形を作れなければ undefined で、
 * 断りは案の側が言う。
 *
 * より新しい時点に変わることが無く、結果地物の終わりも無ければ、形を作らずに undefined を返す。
 */
export function previewMergeResultSeries(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  options: { readonly omitEmptyNotice?: boolean; readonly carryAcrossAbsence?: CarryAcrossAbsence | undefined } = {},
): MergeSeriesPlan | undefined {
  const timing = seriesTiming(histories, targetIds, at, calendar, options.carryAcrossAbsence);
  if (options.omitEmptyNotice === true && timing.candidates.length === 0 && timing.end === null) return undefined;
  const landOf = createLandReader(histories, calendar, true);
  const leaves = targetIds.flatMap((id) => landOf(id, at).leaves);
  // 合体した年に作った仮の番号と、より新しい時点の番号が重ならないように、同じ関数で作り続ける。
  const ids = previewIds();
  const united = uniteLeafShapes(
    leaves.map((l) => l.feature),
    createVertexStore(leaves.flatMap((l) => [...l.store.byId.values()])),
    ids,
    createMergeVertexReuseCheck(histories, at, calendar),
    createNeighbourBorders(histories, targetIds),
  );
  if (united.kind !== 'ok') return undefined;
  return planWithTiming({ histories, targetIds, at, calendar, first: united, ids: () => ids }, timing);
}

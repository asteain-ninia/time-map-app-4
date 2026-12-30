// 合体（結合）の結果地物が末端地物のときの、**合体した年より新しい年の形**を、主体の記録から時点ごとに決める 1 本。
// 時点ごとに合わせて番号を揃える所（{@link walkMergedLand}）は、結果地物が集約地物のときの直轄領の形
// （`result-direct-domain.ts`）も通る。
// 確定（`editing/apply-merge-proposal.ts` の `applyMergeProposal`）が結果地物の歴史の錨を作るのと、結合のダイアログの
// 予告（`ui/merge/merge-later-anchors-notice.ts`）が、確定の前の記録に当てて数える（教訓 5.26）。純粋（id の採番は渡された口に
// 任せる）。
//
// **決まり**
// - 結果地物は、主体が合体した年から途切れずに続く間（`result-period.ts` の `mergeRunAt`）、その時点に続いている主体の形を
//   合わせた形を持つ。時間的飛び地の後に戻る主体は入らない（元の地物として戻る）。
// - 主体の形を読むのは、その時点の主体の記録。末端地物ならその形、集約地物になっていれば（後の年に下位領域を得た主体）、その
//   時点の直轄領の形。ほかの下位領域は自分の記録のまま結果地物の下へ移る（確定の手順 0c）ので、ここでは合わせない。合わせると、
//   下位領域の角と主体の角が別の番号で重なる点で、主体と頂点を共有していない下位領域やその隣の番号まで付け替わる。主体が
//   どれも自分の土地を持たない時点（直轄領の無い集約地物だけ）は、下位領域 1 つの形を仮に持つ。確定が集約地物へ作り替える
//   （手順 7b'）ときに下位領域の土地を引くので、残らない。和は合体した年と同じ 1 本（`leaf-union.ts`）を通す。
// - 見る時点は、主体の歴史の錨の始まりと続きの終わり、集約地物になっている主体の下位領域の境目。どの主体の形も変わらない
//   時点は和を取る前に落とす。合わせた形（頂点の番号と座標）が結果地物の 1 つ前の形と同じ時点（名前だけの錨、主体どうしの境の
//   中だけの変化）にも、歴史の錨は作らない。
// - 頂点の番号は、その時点の主体の記録の番号。合体した年の和が付け替えた番号（1 つにまとめた角・作り直した角）は、体が同じ点に
//   ある間だけ、より新しい時点でも同じに付け替える。隣の後ろの錨も同じ決まりで付け替わる（`repointSnapshotWhereUnmoved`）ので、
//   どの年も隣と同じ番号を引く。より新しい時点に初めて重なる角は、その時点の和が付け替えを出す（{@link MergeSeriesRemap}）。
//   確定は、それをその時点から隣にも当てる。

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
  /** その時点からの形（続いている主体のどれも土地を持たなければ undefined。結果地物はその間居ない）。 */
  readonly land: MergeSeriesLand | undefined;
  /**
   * その時点の形の変化を結果地物が引き継ぐ主体。形は座標で比較する。ほかの合体（結合）などで頂点の番号だけが替わった
   * 主体は入らない。結果地物の座標が前と同じ（番号だけを替えるために歴史の錨を作る）時点では空になる。
   */
  readonly changed: readonly FeatureId[];
  /** その時点に終わった主体。 */
  readonly ended: readonly FeatureId[];
}

/** 頂点の番号の付け替え。`at` の時点から、旧番号を新しい番号で引く。 */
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
  /** **確定の前の** 記録。 */
  readonly histories: readonly FeatureHistory[];
  readonly targetIds: readonly FeatureId[];
  /** 合体した年。 */
  readonly at: TimePoint;
  readonly calendar: Calendar;
  /** 合体した年の結果地物の形と、その和が出した付け替え。 */
  readonly first: MergeSeriesLand & { readonly remap: VertexRemap };
  /** 新しい頂点・輪の番号の口（要るときに 1 回だけ作る）。 */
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

/** 形の鍵（輪ごとの、頂点の番号と座標の並び）。輪の番号・始点・向き・並び順の違いは同じ形と読む。 */
export function shapeKey(shape: Shape, store: VertexStore): string {
  return ringsKey(shape, (id) => {
    const c = getVertex(store, id)?.coordinate;
    return `${id}@${String(c?.lon)},${String(c?.lat)}`;
  });
}

/** 土地の輪郭の鍵（{@link shapeKey} から頂点の番号を除いたもの。経度 180 と -180 は同じ点と読む）。 */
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
 * 比較するときだけ文字列化するキー。キーの文字列化では頂点数分の数値を書き出すため、時点ごとにすべて生成すると
 * 合体の予告と確定が長く停止する（B537）。異なる形状の多くは `latSum` だけで見分ける。
 */
interface LazyKey {
  readonly parts: readonly KeyedPart[];
  /** 頂点の緯度（目盛りの整数）の和を 32 ビットに詰めた数。輪の順・始点・向きによらず、文字列の鍵が同じなら必ず同じ。 */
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

/** 2 つの鍵の文字列が同じか。 */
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
 * `next` の輪のうち、結果地物の 1 つ前の形状 `previous` の輪と同じ種類で頂点を共有するものに、その輪の番号を使う（1
 * 本ずつ）。頂点を持たない世界全体の外周は、前の形状の外周も世界全体なら同じ番号にする。輪の番号が年ごとに替わると、
 * 画面で選んでいる角の選択がその年をまたぐと外れる。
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

/** これまでに出た付け替えを古い順に適用する関数。実体が新しい番号の実体と同じ点にある頂点だけを付け替える。 */
function createNaming(): {
  readonly add: (remap: VertexRemap, vertices: readonly Vertex[]) => void;
  readonly rename: (record: LeafRecord) => LeafRecord;
} {
  const layers: { readonly remap: VertexRemap; readonly bodies: ReadonlyMap<VertexId, Vertex> }[] = [];
  // 付け替えた頂点の体は、付け替え先の体を使う（同じ点の経度 180 と -180 の表記を、隣の付け替えと同じに揃える。B344）。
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

/** 土地の鍵を作る口。次の時点でも比べるので、土地ごとに覚える。 */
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
/** 主体の土地の鍵（頂点の番号込み。変わったかを見る）。 */
const landKey = landKeyBy(shapeKey);
/** 主体の土地の輪郭の鍵（番号だけが替わったかを見る）。 */
const landOutline = landKeyBy(outlineKey);

/** `featureId` を上位領域に指す直轄領の記録を、どれかの年に持つ歴史（記録の並び）。 */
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
 * 記録 `histories` から、主体のその時点の土地を読み取る関数。`childFallback` が真なら、自分の土地が無い集約地物の
 * 下位領域 1 つを `childOnly` に入れる（先頭の決まり）。偽なら空。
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
 * より新しい時点 `t` の和集合で、主体の記録の頂点をそのまま使ってよいかを判定する。結果地物の形は主体の記録が変わる
 * 時点ごとに作るので、その番号がより新しい年に別の座標で現れても食い違わない。作り直すのは、同じ点に別々の番号の
 * 頂点が重なっていて、どれかがより新しい年の錨に出てくるとき（1 つに統合すると、別々に動く片方の番号だけが残る。
 * `createMergeVertexReuseCheck` と同じ理由）。
 */
export function reusableAt(histories: readonly FeatureHistory[], t: TimePoint, calendar: Calendar): VertexReuseCheck {
  const notInLater = createVertexReuseCheck(histories, t, calendar);
  return (vertex, alone) => alone || notInLater(vertex);
}

/** {@link walkMergedLand} に渡すもの。 */
export interface MergedLandInput {
  /** 見る時点（古い順）。 */
  readonly times: readonly TimePoint[];
  /** その時点に合わせる土地。 */
  readonly landsAt: (t: TimePoint) => readonly TargetLand[];
  /** `t` の和で、主体の記録の頂点をそのまま使ってよいか。 */
  readonly reusable: (t: TimePoint) => VertexReuseCheck;
  /** 断られた和を組み直してよいかを決める、隣の地物との境（`leaf-union.ts`）。省略時は組み直さずに断る。 */
  readonly neighbours?: NeighbourBorders;
  /** `times` より古い時点に決まっている形と、その和が出した付け替え。無ければ、最初の時点から作る。 */
  readonly start?: MergeSeriesLand & { readonly remap: VertexRemap; readonly lands: readonly TargetLand[] };
  /** `start` が無いとき、最初の形が輪の番号を引き継ぐ形（{@link ringIdsFromPreviousYear}）。 */
  readonly ringsOf?: Shape;
  readonly ids: () => PieceIdPorts;
}

/**
 * 時点ごとの土地を合わせ、形（頂点の番号と座標）が前の時点と違う時点だけを返す。頂点の番号の決まりは先頭。作れない時点が
 * あれば、その最初の 1 つで止める。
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
    // 前の時点から、結果地物の輪郭が `next`（土地が無ければ undefined）に変わるときの、形の変わった主体。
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

/** 見る時点に、主体が戻る年（{@link SourceReturns}）を足し、結果地物がまだ戻っていない年を除く。 */
export function withReturnTimes(
  times: readonly TimePoint[], returns: SourceReturns | undefined, calendar: Calendar,
): readonly TimePoint[] {
  return returns === undefined ? times : sortUniqueTimes([...times, ...returns.changes], calendar).filter((t) => !returns.awaiting(t));
}

/** 形状を読まずに、結合した年から続く主体と形が変わりうる時点を取得する。予告と確定は同じ候補を使う。 */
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

/** 予告で使う仮の番号の口（記録へは書かない）。 */
export function previewIds(): PieceIdPorts {
  let n = 0;
  return {
    nextVertexId: () => asVertexId(`merge-preview-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`merge-preview-r-${String((n += 1))}`),
  };
}

/**
 * 末端地物どうしを `at` に合体する前の予告に使う計画（結合のダイアログ）。合体した年の形も確定と同じ 1 本で作ってから、
 * {@link planMergeResultSeries} と同じ計画を作る。合体した年の形が作れなければ undefined（その断りは提案が言う）。
 * 予告の文だけを求めるとき、より新しい候補の時点がなく、結果地物の終わりもなければ、形を作らず undefined を返す。
 * 主体がまた現れるのは続きが終わる場合だけなので、その予告もない。消える錨の一覧は画面側が従来どおり数える。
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
  // 合体した年の和集合で割り当てた仮の番号と、より新しい時点の番号が重ならないように、同じ採番処理を
  // 1 つ使い続ける。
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

// 共有頂点の番号の付け替えを、確定の年の錨とより新しい錨へ当てる。分割・穴あけ・結合・通常の編集の
// 確定が使う。
//
// 吸着の確定もここにある。頂点ツールの吸着（{@link resolveShareLanding}・{@link applySharePair}・
// {@link repointAsSnap}・{@link finishSnap}）と、重なりの解決で
// 1 つにした頂点（{@link applyWeldSnap}）。

import { createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import { splitSeriesAtTimes } from '../affiliation/series-intervals';
import { applyPastEdit, effectiveEnd, resolveAt, type AnchorEntry } from '../anchor-series';
import type { WriteReason } from '../anchor-write-reason';
import { compare as compareTime, sortUniqueTimes } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId } from '../ids';
import { FEATURE_KIND, visibleFeatureName, referencedVertexIds, isAreaFeature, type Feature } from '../feature';
import { createVertex, getVertex, type Vertex, type VertexStore } from '../vertex';
import type { VertexRemap } from '../shared-vertex';
import { samePointAcrossSeam } from '../geo/seam';
import type { FeatureSnapshot } from './edit-flow';
import { ShareLandingCollapseError } from './share-landing-refusal';
import {
  renameVertexAtSamePoint,
  collapseTest,
  collapsesOnRepoint,
} from './shape-neutral-vertex';
import { repointThroughRemap } from './vertex-repoint';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { appendSnapMark, appendSnapMarks, renameInSnapMarks, type SnapMark } from '../snap-mark';
import { vertexCoordKey } from '../vertex-weld';
import {
  anchorFor,
  snapshotOrEmpty,
  withHistories,
  remapVertexStore,
  STOP_CARRYING,
  carryIntoLaterAnchors,
} from './anchor-write';
import {
  type VertexTrack,
  vertexTracksAfter,
  followVertexTracksAcross,
} from './vertex-track-follow';

/** 付け替えの表のうち、別の番号へ替わる元の番号（自分自身への対応は除く）。 */
export function remappedOldIds(remap: VertexRemap): VertexId[] {
  const out: VertexId[] = [];
  for (const [from, to] of remap) if (from !== to) out.push(from);
  return out;
}

/**
 * 錨 1 つの中で、元の番号の座標が新しい番号の座標と同じものだけを付け替える。違えば、
 * その年には頂点が動いているので、付け替えると座標が食い違う。`skip` の地物は触らない。
 *
 * 判定は錨ごとに行う。より古い錨で座標が違っても、この錨で同じなら付け替える。
 * 何も付け替えなければ `touched` は偽で、入力をそのまま返す。
 */
export function repointSnapshotWhereUnmoved(
  snap: AnchorSnapshot,
  remap: VertexRemap,
  newBodies: ReadonlyMap<VertexId, Vertex>,
  newVertices: readonly Vertex[],
  skip: ReadonlySet<FeatureId>,
): { features: readonly Feature[]; store: VertexStore; touched: boolean } {
  const local = new Map<VertexId, VertexId>();
  for (const f of snap.features) {
    if (skip.has(f.id)) continue;
    for (const id of referencedVertexIds(f)) {
      const to = remap.get(id);
      if (to === undefined || to === id || local.has(id)) continue;
      const oldBody = getVertex(snap.vertices, id);
      const newBody = newBodies.get(to);
      if (oldBody === undefined || newBody === undefined) continue;
      // 180 と -180 は同じ点とみなす。面を動かして戻すと、同じ点の別の表記になることがある。
      if (samePointAcrossSeam(oldBody.coordinate, newBody.coordinate)) local.set(id, to);
    }
  }
  if (local.size === 0) return { features: snap.features, store: snap.vertices, touched: false };
  const features = snap.features.map((f) => (skip.has(f.id) ? f : repointThroughRemap(f, local)));
  return { features, store: remapVertexStore(snap.vertices, newVertices, features), touched: true };
}

/**
 * `anchorTime` に効く全部の履歴の錨を、`remap`（元の番号 → 新しい番号）で付け替える。
 * 元の番号を引いていた隣も新しい番号へ替わり、共有が続く。新しい番号の頂点を足し、
 * どこからも引かれなくなった頂点は消す。引いていない履歴は、同じ参照のまま返す。
 *
 * `repoints` は付け替える地物を選ぶ（既定は全部）。重なりの解決では面だけを付け替える
 * （{@link applyWeldSnap}）。付け替えない地物が元の番号を引くなら、その頂点は残る。
 */
export function applyVertexRemapToHistories(
  histories: readonly FeatureHistory[],
  remap: VertexRemap,
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  reason: WriteReason,
  repoints: (feature: Feature) => boolean = everyFeature,
): FeatureHistory[] {
  if (remap.size === 0) return [...histories];
  return histories.map((history) => {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') return history;
    const base = resolution.entry.anchor.snapshot;
    // 地物の頂点を 1 度だけたどり、表と照合する。元の番号ごとに頂点を走査すると、大きな結合で
    // 数秒かかる。
    const citesRemapped = base.features.some(
      (f) => repoints(f) && referencedVertexIds(f).some((vid) => remap.has(vid)),
    );
    if (!citesRemapped) return history;

    const updatedSeries = applyPastEdit(
      history.series,
      anchorTime,
      (effective): Anchor => {
        const effBase = snapshotOrEmpty(effective);
        const features = effBase.features.map((f) => (repoints(f) ? repointThroughRemap(f, remap) : f));
        const store = remapVertexStore(effBase.vertices, splitVertices, features);
        return anchorFor(features, store, history.featureId, anchorTime);
      },
      calendar,
      reason,
    );
    return { featureId: history.featureId, series: updatedSeries };
  });
}

/** {@link ShareLanding} のうち、付け替えに使う所（組と、吸着先の座標）。 */
type SnapRepoint = Pick<ShareLanding, 'pair' | 'targetBody'>;

/** まとめて付け替える組の 1 つ（{@link repointAllAsSnaps}）。 */
export interface JoinedPair extends SnapRepoint {
  /** この年からの錨へは持ち込まない。 */
  readonly until: TimePoint | null;
  /** 吸着の書き置きを残すか。 */
  readonly leaveMark: boolean;
}

/** 付け替える地物を選ぶ述語。「頂点」の道具の吸着は全部を付け替える。 */
export function everyFeature(): boolean {
  return true;
}

/**
 * 吸着先が、T より新しい年に動くか吸着し直される記録（{@link vertexTracksAfter}）。
 * `before` は確定の前の根。付け替えた錨は吸着したときの座標を持つので、確定の後から取ると違う
 * 座標になる。
 */
export function snapTargetTracks(
  before: DomainProject,
  snap: SnapRepoint | readonly SnapRepoint[],
  anchorTime: TimePoint,
  calendar: Calendar,
): Map<VertexId, VertexTrack> {
  const snaps = 'pair' in snap ? [snap] : snap;
  return vertexTracksAfter(
    before.histories,
    before.snapMarks ?? [],
    new Map(snaps.map(({ pair, targetBody }) => [pair.target, targetBody.coordinate])),
    anchorTime,
    calendar,
  );
}

/**
 * 吸着の付け替えの前半。T に適用される記録のうち、`repoints` で指定した地物の、つかんだ頂点を
 * 吸着先へ付け替え、より新しい錨にも適用する（{@link carryShareIntoLaterAnchors}）。頂点ツールの
 * 吸着で使う。{@link applyWeldSnap} も、すべての年へ付け替えられないときに使う。
 */
export function repointAsSnap(
  histories: readonly FeatureHistory[],
  snap: SnapRepoint,
  anchorTime: TimePoint,
  calendar: Calendar,
  repoints: (feature: Feature) => boolean,
): FeatureHistory[] {
  const remapped = applyVertexRemapToHistories(
    histories,
    new Map([[snap.pair.dragged, snap.pair.target]]),
    [snap.targetBody],
    anchorTime,
    calendar,
    'vertexRepointed',
    repoints,
  );
  return carryShareIntoLaterAnchors(remapped, [{ ...snap, until: null }], anchorTime, calendar, repoints);
}

/**
 * 複数の組を、1 組ずつ {@link repointAsSnap} と {@link finishSnap} に通したのと同じ記録にする。
 * 記録を何度もコピーしないよう、まとめて処理する。つかんだ頂点は組ごとに異なり、どの組の
 * 吸着先でもないこと。`tracks` は {@link snapTargetTracks}。
 */
export function repointAllAsSnaps(
  root: DomainProject,
  pairs: readonly JoinedPair[],
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  anchorTime: TimePoint,
  calendar: Calendar,
  repoints: (feature: Feature) => boolean,
): DomainProject {
  const remap = new Map(pairs.map(({ pair }) => [pair.dragged, pair.target] as const));
  const bodies = [...new Map(pairs.map(({ targetBody }) => [targetBody.id, targetBody] as const)).values()];
  const apply = (histories: readonly FeatureHistory[]): FeatureHistory[] => {
    const remapped = applyVertexRemapToHistories(histories, remap, bodies, anchorTime, calendar, 'vertexRepointed', repoints);
    return carryShareIntoLaterAnchors(remapped, pairs, anchorTime, calendar, repoints);
  };
  const ends = new Map<VertexId, TimePoint>();
  for (const { pair, until } of pairs) if (until !== null) ends.set(pair.dragged, until);
  const carried = apply(root.histories).map((history, h) => {
    const original = root.histories[h]!;
    if (ends.size === 0 || history === original) return history;
    // 共有を終える年が、付け替えた記録の途中にあるときだけ分ける。
    const cuts = new Set<TimePoint>();
    const { entries } = history.series;
    entries.forEach(({ start, anchor }, i) => {
      if (compareTime(start, anchorTime, calendar) < 0) return;
      const was = resolveAt(original.series, start, calendar);
      if (was.kind !== 'present' || was.entry.anchor === anchor) return;
      const end = effectiveEnd(entries, i, calendar);
      for (const id of was.entry.anchor.snapshot.vertices.byId.keys()) {
        const until = ends.get(id);
        if (!until || compareTime(start, until, calendar) >= 0) continue;
        if (end === null || compareTime(until, end, calendar) < 0) cuts.add(until);
      }
    });
    if (cuts.size === 0) return history;
    // 元の記録を写してから、分けた年ごとにまだ続く組だけを付け替える。
    const series = splitSeriesAtTimes(original.series, original.featureId, sortUniqueTimes([...cuts], calendar), calendar, 'vertexRepointed');
    return apply([{ ...original, series }])[0]!;
  });
  // 付け替えた頂点の移動先だけを追従させる。その面が元から持つほかの吸着先の頂点は変更しない。
  const followed = tracks.size === 0 ? carried : carried.map((history, h) => {
    const was = root.histories[h]!;
    if (was === history) return history;
    const own = new Map<VertexId, VertexTrack>();
    for (const { anchor } of was.series.entries) {
      for (const id of anchor.snapshot.vertices.byId.keys()) {
        const target = remap.get(id);
        const track = target === undefined ? undefined : tracks.get(target);
        if (track !== undefined) own.set(target!, track);
      }
    }
    return followVertexTracksAcross([was], [history], own, anchorTime, calendar)[0]!;
  });
  const marks: SnapMark[] = [];
  for (const { pair, leaveMark, until } of pairs) {
    if (!leaveMark) continue;
    marks.push({ at: anchorTime, from: pair.dragged, to: pair.target });
    if (until === null) continue;
    // 同じ年の番号変更も先に効くので、共有を終える年の吸着先の番号から戻す。
    let from = pair.target;
    for (const move of tracks.get(pair.target)?.moves ?? []) {
      if (compareTime(move.start, until, calendar) > 0) break;
      from = move.id;
    }
    if (from !== pair.dragged) marks.push({ at: until, from, to: pair.dragged, undoesSnap: true });
  }
  const next = withHistories(root, followed);
  return marks.length === 0 ? next : { ...next, snapMarks: appendSnapMarks(next.snapMarks, marks, calendar) };
}

/**
 * 吸着の付け替えの後半。付け替えた記録（`root` から変わった履歴）を、吸着先のより新しい年の
 * 動きに追わせる（{@link followVertexTracksAcross}）。
 *
 * `leaveMark` なら、吸着の記録を残す。より古い年に、つかんだ頂点へ吸着した地物を後から足しても、
 * {@link vertexTracksAfter} がこの記録を読んで同じ結果になる。
 */
export function finishSnap(
  root: DomainProject,
  histories: readonly FeatureHistory[],
  snap: SnapRepoint,
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  anchorTime: TimePoint,
  calendar: Calendar,
  leaveMark: boolean,
): DomainProject {
  const followed = withHistories(root, followVertexTracksAcross(root.histories, histories, tracks, anchorTime, calendar));
  if (!leaveMark) return followed;
  return {
    ...followed,
    snapMarks: appendSnapMark(
      followed.snapMarks,
      { at: anchorTime, from: snap.pair.dragged, to: snap.pair.target },
      calendar,
    ),
  };
}

/**
 * 重なりの解決で、削った面の頂点 `pair.dragged` が、同じ座標の相手の頂点 `pair.target` に
 * 替わったとき、利用者が吸着させたのと同じ確定にする。`after` では、削った面の輪はもう書き
 * 換わっている。元の頂点を引くほかの面も付け替え、相手のより新しい年の動きに追わせ、吸着の記録を
 * 残す。線と点は付け替えない。
 *
 * 付け替えは、2 つの頂点が同じ点にある全部の年の錨へ、錨を増やさずに入れる
 * （{@link renameVertexAtSamePoint}）。
 *
 * 次のときは、頂点ツールの吸着と同じ書き方（{@link repointAsSnap}）にする。
 * - 相手が分割・穴あけで作り直した角で、より新しい年に、元の地物の側の角だけが動く。
 *   より古い年まで付け替えると、その年に元の頂点へ吸着した地物が、どちらの角に付いて行くのか
 *   分からなくなる。
 * - {@link renameVertexAtSamePoint} が書かなかった。
 *
 * `before` は削る前の根。その年に相手の座標が無いか、同じ輪が両方を引いていれば、付け替えずに
 * `after` を返す。同じ輪が同じ座標の 2 つの頂点を引く形は元からの傷なので、
 * 解決ごと断ることはしない。
 */
export function applyWeldSnap(
  before: DomainProject,
  after: DomainProject,
  pair: { readonly dragged: VertexId; readonly target: VertexId },
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  let targetBody: Vertex | undefined;
  for (const history of after.histories) {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') continue;
    const { features, vertices } = resolution.entry.anchor.snapshot;
    if (features.some((f) => isAreaFeature(f) && collapsesOnRepoint(f, pair.dragged, pair.target))) return after;
    targetBody ??= getVertex(vertices, pair.target);
  }
  if (targetBody === undefined) return after;
  const snap: SnapRepoint = { pair, targetBody };
  const tracks = snapTargetTracks(before, snap, anchorTime, calendar);
  // T だけを付け替えると、ほかの面の錨が増えるなら、同じ座標を参照するすべての年の錨で付け替える。
  const sidesPart = (after.snapMarks ?? []).some(
    (m) =>
      m.from === pair.target &&
      m.trackedBefore !== undefined &&
      m.trackedBefore !== null &&
      compareTime(m.at, anchorTime, calendar) > 0 &&
      compareTime(anchorTime, m.trackedBefore, calendar) >= 0,
  );
  const renamed = renameVertexAtSamePoint(
    after.histories,
    sidesPart ? [] : [{ from: pair.dragged, to: targetBody }],
    anchorTime,
    calendar,
    isAreaFeature,
  );
  const spans = renamed.spans.get(pair.dragged);
  if (spans === undefined) {
    const histories = repointAsSnap(after.histories, snap, anchorTime, calendar, isAreaFeature);
    return finishSnap(after, histories, snap, tracks, anchorTime, calendar, true);
  }
  const snapMarks = renameInSnapMarks(
    after.snapMarks ?? [],
    { from: pair.dragged, to: pair.target },
    spans,
    anchorTime,
    false,
    calendar,
  );
  return finishSnap({ ...after, snapMarks }, renamed.histories, snap, tracks, anchorTime, calendar, true);
}

/** 吸着で共有に変わる確定の、付け替えの組と行き先の体。 */
interface ShareLanding {
  readonly pair: { readonly dragged: VertexId; readonly target: VertexId };
  /** 吸着先の確定済みの体。全履歴でこの 1 つの座標に揃える。 */
  readonly targetBody: Vertex;
  /** 掴んだ頂点を吸着先の座標へ置き直した、提案の頂点の一覧。 */
  readonly movedVertices: readonly Vertex[];
  /**
   * つかんだ頂点が、確定の前からその年の記録にあるか。辺に足したばかりの頂点は、ほかの記録から
   * 参照されていないので偽。真なら吸着の記録を残す。
   */
  readonly draggedExisted: boolean;
}

/**
 * 共有の組から、付け替え先を決める。吸着先の座標は、その年の確定済みの記録から引く（無ければ
 * 提案の座標）。組が無いか自分自身なら undefined。
 *
 * 同じ輪・線が 2 つの頂点を両方引いていれば例外にする。付け替えると同じ頂点が 2 度並ぶ。
 * 候補の側で外してあるので、ふつうは来ない（教訓 §5.94）。
 */
export function resolveShareLanding(
  root: DomainProject,
  snapshot: FeatureSnapshot,
  anchorTime: TimePoint,
  calendar: Calendar,
): ShareLanding | undefined {
  const pair = snapshot.sharePair;
  if (pair === undefined || pair.dragged === pair.target) return undefined;
  const { dragged, target } = pair;
  let held: Vertex | undefined;
  let draggedExisted = false;
  const assertKeepsContainers = (feature: Feature): void => {
    if (collapsesOnRepoint(feature, dragged, target)) {
      throw new ShareLandingCollapseError(
        feature.id, visibleFeatureName(feature), feature.kind === FEATURE_KIND.Line ? 'line' : 'ring', dragged, target,
      );
    }
  };
  if (snapshot.feature !== undefined) assertKeepsContainers(snapshot.feature);
  for (const history of root.histories) {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') continue;
    const { features, vertices } = resolution.entry.anchor.snapshot;
    for (const feature of features) assertKeepsContainers(feature);
    held ??= getVertex(vertices, target);
    draggedExisted ||= getVertex(vertices, dragged) !== undefined;
  }
  const draggedBody = snapshot.vertices.find((v) => v.id === dragged);
  const targetBody =
    held ?? (draggedBody === undefined ? undefined : createVertex(target, draggedBody.coordinate));
  if (targetBody === undefined) return undefined;
  return {
    pair,
    targetBody,
    movedVertices: snapshot.vertices.map((v) =>
      v.id === dragged ? createVertex(dragged, targetBody.coordinate) : v,
    ),
    draggedExisted,
  };
}

/**
 * 吸着の付け替えを、T より後の錨へ引き継ぐ。同じ点での付け替えで残った元の番号を扱う（座標が動く
 * 吸着では、`applyVertexCarryForward` が座標と番号を一緒に配る）。残すと、見かけは重なったまま、
 * より新しい年で共有が切れる。
 *
 * - つかんだ頂点を持たない錨は、飛ばして進む。
 * - 座標が吸着先と違う錨（その年に本当に動いた）と、同じ輪が吸着先も引いている錨で止める。
 * - 吸着先がより新しい年に動くときは、止めない。最後に {@link followVertexTracksAcross} が、
 *   動いた座標にそろえる。
 *
 * 付け替えるのは `repoints` が選ぶ地物だけ。変わらない履歴は同じ値を返す。
 */
function carryShareIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  snaps: readonly (SnapRepoint & Pick<JoinedPair, 'until'>)[],
  anchorTime: TimePoint,
  calendar: Calendar,
  repoints: (feature: Feature) => boolean,
): FeatureHistory[] {
  const byDragged = new Map(snaps.map((snap) => [snap.pair.dragged, snap] as const));
  return histories.map((history) => {
    /** この履歴で、もう先へ引き継がない組の、つかんだ頂点。 */
    const stopped = new Set<VertexId>();
    const rewrite = (snapshot: AnchorSnapshot, { start }: AnchorEntry): AnchorSnapshot | null | typeof STOP_CARRYING => {
      const held = byDragged.size < snapshot.vertices.byId.size
        ? [...byDragged.keys()].filter((id) => getVertex(snapshot.vertices, id) !== undefined)
        : [...snapshot.vertices.byId.keys()].filter((id) => byDragged.has(id));
      const mine = held.filter((id) => !stopped.has(id));
      if (mine.length === 0) return stopped.size === byDragged.size ? STOP_CARRYING : null;
      const faces = snapshot.features.filter(repoints);
      const collapses = collapseTest(faces);
      const cited = new Set(faces.flatMap(referencedVertexIds));
      const remap = new Map<VertexId, VertexId>();
      const bodies: Vertex[] = [];
      for (const dragged of mine) {
        const { pair: { target }, targetBody, until } = byDragged.get(dragged)!;
        const moved = vertexCoordKey(getVertex(snapshot.vertices, dragged)!.coordinate) !== vertexCoordKey(targetBody.coordinate);
        const reached = until !== null && compareTime(start, until, calendar) >= 0;
        if (reached || moved || collapses(dragged, target)) {
          stopped.add(dragged);
          continue;
        }
        if (!cited.has(dragged)) continue;
        collapses.join(dragged, target);
        remap.set(dragged, target);
        bodies.push(targetBody);
      }
      if (remap.size === 0) return null;
      const features = snapshot.features.map((f) => (repoints(f) ? repointThroughRemap(f, remap) : f));
      return createAnchorSnapshot(features, remapVertexStore(snapshot.vertices, bodies, features));
    };
    const series = carryIntoLaterAnchors(history.series, anchorTime, null, calendar, rewrite);
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}

/**
 * 錨 1 つの中で、つかんだ頂点を引く地物を全部、吸着先の番号へ付け替える。同じ編集の中で
 * 行うので、取り消しも一緒に戻る。
 *
 * 座標は吸着先のものを使う（{@link resolveShareLanding}）。吸着先がこの錨に無ければ足し、
 * どこからも引かれなくなった、つかんだ頂点は消す。ほかの錨の付け替えは、呼び出し側が行う。
 */
export function applySharePair(
  features: readonly Feature[],
  vertices: VertexStore,
  sharePair: { readonly dragged: VertexId; readonly target: VertexId },
  targetBody: Vertex,
): { readonly features: readonly Feature[]; readonly vertices: VertexStore } {
  const { dragged, target } = sharePair;

  const remap = new Map([[dragged, target]]);
  const repointed = features.map((f) => repointThroughRemap(f, remap));
  const stillReferencesDragged = repointed.some((f) => referencedVertexIds(f).includes(dragged));

  // 吸着先がこの錨に無ければ、確定済みの座標で足す。離した位置を使うと、同じ番号の座標が食い違う。
  let store = vertices;
  if (getVertex(store, target) === undefined) {
    const byId = new Map(store.byId);
    byId.set(target, targetBody);
    store = { byId };
  }
  // どこからも引かれなくなった、つかんだ頂点を消す。
  if (!stillReferencesDragged && getVertex(store, dragged) !== undefined) {
    const byId = new Map(store.byId);
    byId.delete(dragged);
    store = { byId };
  }
  return { features: repointed, vertices: store };
}

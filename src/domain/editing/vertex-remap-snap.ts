// 共有頂点の id の付け替え（古い id → 新しい id）を確定の年の錨と後の年の錨へ掛ける部品と、吸着の確定（「頂点」の
// 道具の吸着を共有に変える `resolveShareLanding`・`applySharePair`・`repointAsSnap`・`finishSnap`、重なりの
// ダイアログの溶接 `applyWeldSnap`）。
//
// 分割・穴あけ・合体（結合）・通常編集の確定が使う。確定の土台（`anchor-write.ts`）と頂点の後追い
// （`vertex-track-follow.ts`）を使う。純粋。

import { createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import { splitSeriesAtTimes } from '../affiliation/series-intervals';
import { applyPastEdit, effectiveEnd, resolveAt, type AnchorEntry } from '../anchor-series';
import { compare as compareTime, sortUniqueTimes } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId } from '../ids';
import { FEATURE_KIND, visibleFeatureName, referencedVertexIds, type Feature } from '../feature';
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

/** 対応表のうち、別の id へ付け替える旧 id（自分自身への対応は除く）。 */
export function remappedOldIds(remap: VertexRemap): VertexId[] {
  const out: VertexId[] = [];
  for (const [from, to] of remap) if (from !== to) out.push(from);
  return out;
}

/**
 * 1 つの錨の中で、旧→新の対応表にある id のうち **その錨での頂点データの座標が新しい頂点データと
 * 同じもの** だけを新しい id へ付け替える（座標が違えば、記録された歴史でその頂点が動いているため、
 * 付け替えると同じ id の頂点データが年ごとに食い違う）。`skip` の地物は触らない。分割でのより新しい
 * 年の錨への引き継ぎ (a) と、結合でのより新しい年の錨への引き継ぎは同じ関数を使う（§5.44）。判定は
 * 錨ごとに行い、より古い年の錨で座標が違っていてもこの錨で同じなら付け替える（新しい id の頂点
 * データは確定年の 1 つの座標だけなので、食い違いは生まれない。B144 の審査の指摘 3）。何も付け
 * 替えなければ `touched` は偽で、入力の地物と頂点表をそのまま返す。純関数。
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
      // 同じ点かどうかは継ぎ目をまたいで判定する（180 と -180 は同じ点。B344。より新しい年に面情報を
      // 動かして戻すと、より新しい年の錨の体は同じ点の別の表記になる）。
      if (samePointAcrossSeam(oldBody.coordinate, newBody.coordinate)) local.set(id, to);
    }
  }
  if (local.size === 0) return { features: snap.features, store: snap.vertices, touched: false };
  const features = snap.features.map((f) => (skip.has(f.id) ? f : repointThroughRemap(f, local)));
  return { features, store: remapVertexStore(snap.vertices, newVertices, features), touched: true };
}

/**
 * 共有頂点継続 transfer (FR-95): repoint EVERY history's anchor snapshot effective at
 * `anchorTime` through `remap` (old vertex id -> new vertex id), so neighbour features
 * that shared the split target's old boundary vertices follow the re-minted ids and
 * stay shared (FR-95: sharing is derived from references, so repointing every
 * citation is exactly carrying the sharing over). For each history that actually cites a
 * remapped old id at that time, a past-edit inserts/updates the anchor at `anchorTime`
 * with the repointed features and the split's vertex bodies merged in (so every new
 * id resolves to a body — no dangling references, 教訓5.31); orphaned old bodies that
 * nothing in that snapshot cites any more are pruned.
 *
 * Histories that cite no remapped id are returned untouched (referential identity
 * preserved), so applying an empty remap is a no-op and the common no-shared-boundary
 * split costs nothing. Pure.
 *
 * `repoints` は付け替える地物を選ぶ（既定は全部）。重なりの競合解決の付け替えは面情報だけを付け替える
 * （{@link applyWeldSnap}）。付け替えない地物が古い id を引き続けるなら、その体は写しに残る（剪定は写しの
 * 地物が引く id で決まる）。
 */
export function applyVertexRemapToHistories(
  histories: readonly FeatureHistory[],
  remap: VertexRemap,
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  repoints: (feature: Feature) => boolean = everyFeature,
): FeatureHistory[] {
  if (remap.size === 0) return [...histories];
  return histories.map((history) => {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') return history;
    const base = resolution.entry.anchor.snapshot;
    // A5 perf: "does any feature in this snapshot cite a remapped OLD id" is the set
    // intersection refs(f) ∩ keys(remap) ≠ ∅. Walk each feature's OWN vertex ids ONCE
    // (referencedVertexIds — the single source of the「地物が参照する頂点 id」規則,
    // 教訓 5.30) and test each against the remap Map in O(1). The prior form spread
    // [...remap.keys()] into a fresh array PER FEATURE and scanned the feature's vertices
    // once per old id (O(V)) — O(features × remap × V), which at the derle scale
    // (remap≈10k re-minted union vertices × 722 histories) cost ~5.3 s per merge commit
    // (実測: applyMergeProposal 5346ms→14.8ms without this step). Behaviour-identical.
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
    );
    return { featureId: history.featureId, series: updatedSeries };
  });
}

/** 吸着の付け替えの組と、吸着先の確定済みの体（{@link ShareLanding} のうち付け替えに使う所）。 */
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
 * 面情報か。同じ座標の頂点への付け替えは面情報のみを対象とする（重なりの競合解決の {@link applyWeldSnap} と、
 * 存続期間を延ばした期間の角 `extended-span-corners.ts`）。
 */
export function isAreaFeature(feature: Feature): boolean {
  return feature.kind === FEATURE_KIND.Leaf;
}

/**
 * 吸着先が時点 T より新しい年で動く・吸着し直される履歴の列（{@link vertexTracksAfter}）。`before` は **確定の前の**
 * ルートデータ（付け替えた錨は吸着した時の座標を持つため、確定後から取得すると意図しない座標になる）。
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
 * 吸着の付け替えの前半: T で有効な記録のうち `repoints` が選ぶ地物の掴んだ頂点を吸着先へ付け替え
 * （{@link applyVertexRemapToHistories}）、T より新しい年の歴史の錨にも反映する
 * （{@link carryShareIntoLaterAnchors}）。「頂点」の道具による吸着（{@link applyEditProposal}。掴んだ頂点が実際に
 * 動くため、T の歴史の錨が必要）が通る。重なりの競合解決の付け替え（{@link applyWeldSnap}）も、すべての年の歴史の錨へ
 * 付け替えられないときはこの処理を通る（開発ガイド §5.44）。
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
    repoints,
  );
  return carryShareIntoLaterAnchors(remapped, [{ ...snap, until: null }], anchorTime, calendar, repoints);
}

/**
 * 複数の組 `pairs` を、1 組ずつ {@link repointAsSnap} と {@link finishSnap} に通したのと同じ記録にする。組の数だけ
 * 記録を複製し直さないよう、まとめて 1 度で書き込む。掴んだ頂点は組ごとに異なり、どの組の吸着先でもないこと。`tracks`
 * は {@link snapTargetTracks}。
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
    const remapped = applyVertexRemapToHistories(histories, remap, bodies, anchorTime, calendar, repoints);
    return carryShareIntoLaterAnchors(remapped, pairs, anchorTime, calendar, repoints);
  };
  const ends = new Map<VertexId, TimePoint>();
  for (const { pair, until } of pairs) if (until !== null) ends.set(pair.dragged, until);
  const carried = apply(root.histories).map((history, h) => {
    const original = root.histories[h]!;
    if (ends.size === 0 || history === original) return history;
    // 付け替えで元の番号が消えた記録だけを分ける。途中で打ち切った組は同じ位置に戻っても分けない。
    const cuts = new Set<TimePoint>();
    const { entries } = history.series;
    entries.forEach(({ start, anchor }, i) => {
      if (compareTime(start, anchorTime, calendar) < 0) return;
      const was = resolveAt(original.series, start, calendar);
      if (was.kind !== 'present' || was.entry.anchor === anchor) return;
      const end = effectiveEnd(entries, i, calendar);
      for (const id of was.entry.anchor.snapshot.vertices.byId.keys()) {
        const until = ends.get(id);
        if (!until || anchor.snapshot.vertices.byId.has(id) || compareTime(start, until, calendar) >= 0) continue;
        if (end === null || compareTime(until, end, calendar) < 0) cuts.add(until);
      }
    });
    if (cuts.size === 0) return history;
    // 元の記録を写してから、分けた年ごとにまだ続く組だけを付け替える。
    const series = splitSeriesAtTimes(original.series, original.featureId, sortUniqueTimes([...cuts], calendar), calendar);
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
 * 吸着の付け替えの後半: 付け替えた記録を、吸着先の T より新しい年の動きに追従させる
 * （{@link followVertexTracksAcross}。対象は `root` から変わった履歴）。`leaveMark` なら吸着マークを残す
 * （B213。所有者の回答 2026-11-22、案 A。より古い年に掴んだ頂点へ吸着した地物を後から追加したときも、後追い処理
 * {@link vertexTracksAfter} がこのマークを読んで同じ記録にする）。{@link repointAsSnap} と組で使う。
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
 * **重なりの競合解決で削った面情報の頂点 `pair.dragged`（d）が、同じ座標にある相手の頂点 `pair.target`（e）に
 * 置き換わったとき**、利用者が d を e へ吸着したのと同じ確定にする（所有者の答え 2026-12-10: 吸着と同じく、d を
 * 使っている全部の面情報を e に付け替える）。削った面の輪は書き換え済みの `after` を受け取り、d を引くほかの面情報
 * （隣の面、上位領域の直轄領）を e へ付け替え、e の後の年の動きに追わせ、書き置きを残す。線情報・点情報は付け替えない
 * （線情報と面情報は頂点を共有しない。FR-30）。
 *
 * **付け替えは、d が e と同じ点にある全部の年の歴史の錨へ入れ、歴史の錨は増やさない**（B368 の S6。
 * {@link renameVertexAtSamePoint}。d の座標が違う年の錨は飛ばす）。前の年の d と e も 1 つの共有頂点になる。書き置きの
 * 頂点の名前も年ごとに揃える（`renameInSnapMarks`）。ただし、e が分割・穴あけの作り直した角で、後の年に元の地物の側の角
 * だけが動く（書き置きの `trackedBefore` に年がある）なら、分けた年から後の付け替えは前の年へ入れない。前の年の d も e にすると、
 * 前の年に d へ吸着した地物が、動かない側（d と一緒に残る）と動く側のどちらの角へ吸着したのか読めなくなる。このときと、部品が書かなかったとき（T だけの付け替えで歴史の錨が増えない・
 * 前の年へ付け替えられない）は、「頂点」の道具の吸着と同じ書き方にする（{@link repointAsSnap}。T に錨を立て、T より後ろの
 * 錨へは、d を持たない錨は飛ばし、d の座標が e と違う錨・付け替えると輪が潰れる錨で止めて持ち込む）。
 *
 * `before` は削る前の根（e の後の年の動きの列を採る）。その年に e の体が無い、または同じ面情報の輪が d と e を
 * 両方引いている（付け替えると同じ頂点が 2 度並ぶ。FR-32）なら、付け替えず書き置きも残さず `after` を返す。
 * 「頂点」の道具の吸着はこの形を候補の側で外してから投げて断るが、ここには候補の絞りが無く、同じ輪が同じ座標の
 * 2 つの頂点を引く形は元から長さ 0 の辺か輪の自己接触なので、解決ごとは断らない。純粋。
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
  // T だけを付け替えるとほかの面情報の歴史の錨が増えるなら、d を同じ座標で参照するすべての年の歴史の錨で付け替える
  // （B368）。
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
  /** 吸着先の確定済みの体。全履歴でこの 1 つの座標に揃える（教訓 5.94）。 */
  readonly targetBody: Vertex;
  /** 掴んだ頂点を吸着先の座標へ置き直した、提案の頂点の一覧。 */
  readonly movedVertices: readonly Vertex[];
  /**
   * 掴んだ頂点が、確定前からその年の記録にある頂点か（辺に追加したばかりの頂点は、ほかの記録が
   * 参照していないので偽）。真なら吸着マークを残す（B213）。
   */
  readonly draggedExisted: boolean;
}

/**
 * 共有の組から、付け替えの行き先を決める。吸着先の体はその時刻の確定済みの写しから引く
 * （写しに無ければ提案の座標で作る）。組が無い・自分自身なら undefined。
 *
 * **同じ輪・線が掴んだ頂点と吸着先を両方引いているなら投げる**（FR-32）。付け替えると同じ頂点が
 * 2 度並び、長さ 0 の辺ができる。候補の側（`slide-snap-neighbours.ts`）で外してあるので
 * ふつうは来ない。投げれば束ねが確定を断る（教訓 5.94。壊れた輪を記録しない）。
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
 * 吸着の付け替えを **T より後ろの錨** へ引き継ぐ（B100。歩き方は分割と同じ
 * {@link carryIntoLaterAnchors}）。通常の移動を伴う吸着では `applyVertexCarryForward` が座標と番号を一体にして
 * 配る（B459）。ここは同じ点での付け替えや溶接で残った旧番号を扱う。残すと、見かけは重なったまま後の年で共有が切れている。
 *
 * 歩き方は座標の引き継ぎ（`vertex-carry-forward.ts`）と揃える: 掴んだ頂点を持たない錨は「動いた」では
 * ないので触らず先へ進む。ここで打ち切ると、後の錨で引き直した面だけ同じ座標の別 id になり、見えないまま
 * 共有が切れる。打ち切る錨（記録された歴史を壊さない）: 座標が吸着先と違う（その年に本当に動いた。同じ点かは
 * 溶接と同じ量子化の鍵 `vertexCoordKey` で見る。日付変更線の手前で量子化すると 180 になる経度と -180 は同じ点）／
 * 同じ輪が吸着先も引いている（FR-32）。吸着先そのものが後の年に動くときは、ここでは止めない: 付け替えた
 * 先の体は吸着した時の座標のままにしておき、確定の最後の {@link followVertexTracksAcross} がその年から
 * 先を吸着先の動いた座標に揃える（所有者の裁定 2026-11-08: その年から先も一緒に動く）。
 *
 * 付け替えるのは `repoints` が選ぶ地物だけで、潰れ（FR-32）もその地物だけで見る。打ち切る条件を通ったうえで、
 * 選ぶ地物が掴んだ頂点を引いていない錨は、書き換えずに先へ進む。
 *
 * 純関数。変化の無い履歴は同じ値を返す。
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
    /** この履歴で、もう先へ持ち込まない組の掴んだ頂点。 */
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

// --- snap → share write-back (FR-31 / FR-32, U24 sharePair → U11) -----------

/**
 * Apply a decided share pair (受け入れ基準12 / FR-31) to the just-edited anchor
 * snapshot: every shape reference to the dragged vertex id is repointed to the
 * target id across ALL features in the snapshot, so the two coincident vertices
 * collapse to ONE shared id (single-source-of-truth, R6 / shared-vertex.ts §4.2).
 *
 * WHY HERE (not only as a separate U11 host call): `applyEditProposal` is the
 * keystone that turns the indivisible proposal into project state, and U24's
 * `confirmRelease` already forwards the decided pair in the proposal. Without
 * repointing here the dragged vertex stays a DISTINCT id at the same coordinate
 * (the bug): a later move of the partner tears the boundary apart. Doing the
 * repoint at apply makes the share part of the SAME indivisible edit (FR-59 /
 * 教訓5.20) so it undoes/redoes as one unit.
 *
 * The target's coordinate is canonical (the candidate's body is discarded).
 * {@link resolveShareLanding} found that body;
 * this function stores it under the TARGET id when it is absent from this anchor's store
 * (the target lives in a sibling history), so the snapshot never holds a dangling
 * reference (no-dangling-refs, 教訓5.31), and prunes the now-orphaned dragged body.
 * This covers the edited anchor only; neighbours citing the dragged id are repointed by
 * the caller (B100).
 *
 * Pure — returns the new feature list + vertex store; never mutates the inputs.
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

  // The target's confirmed body, when THIS anchor store does not hold it yet (single
  // source of truth, R6): never the release position, which would fork the id's body.
  let store = vertices;
  if (getVertex(store, target) === undefined) {
    const byId = new Map(store.byId);
    byId.set(target, targetBody);
    store = { byId };
  }
  // Prune the orphaned dragged body (it is no longer referenced after repointing).
  if (!stillReferencesDragged && getVertex(store, dragged) !== undefined) {
    const byId = new Map(store.byId);
    byId.delete(dragged);
    store = { byId };
  }
  return { features: repointed, vertices: store };
}

// 通常の編集（頂点・地物の移動、属性の保存、頂点の追加と削除、地物の削除、集約地物の移動）の確定。
// より新しい年の記録を何件書き換えるかの数えも持つ。
//
// 追加・分割・結合・所属変更の確定は、それぞれの `apply-*-proposal.ts` にある。渡された根は
// 書き換えず、新しい根を返す。歴史の錨の ID は地物の ID と年から作るので、同じ提案を当て直しても
// 同じになる。

import { pruneSelectionRenames } from '../selection/selection-renames';
import type { Anchor } from '../anchor';
import { applyPastEdit, resolveAt } from '../anchor-series';
import type { WriteReason } from '../anchor-write-reason';
import { finishProcessSteps } from '../finish-steps';
import type { Calendar } from '../time/calendar';
import { compare as compareTime, normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { applyCarryForward, carriedAttributesOf } from './carry-forward';
import {
  applyVertexCarryForward,
  limitCarriesAcrossHistories,
  movedVertexCarries,
  vertexCarryForwardTargets,
  type MovedVertexCarry,
} from './vertex-carry-forward';
import { asVertexId, type FeatureId, type RingId, type VertexId } from '../ids';
import { FEATURE_KIND, referencedVertexIds, toShapelessAggregate, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { shapeOwnerAt, soleDirectDomainAt } from '../hierarchy/sole-direct-domain';
import { colorInfoEqual } from '../attributes';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { samePointAcrossSeam } from '../geo/seam';
import { repointThroughRemap } from './vertex-repoint';
import { createEditProposal, type EditProposal } from '../consistency/types';
import { scrubReferencesToVanished } from '../affiliation/vanished-references';
import type { WorldCoordinate } from '../coordinate';
import type { FeatureSnapshot } from './edit-flow';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { seriesCarriesOwner, withoutOwnerlessHistory } from './ownerless-history';
import { dropSharedCollinearVertices, findJunctionVertexDelete, planCollinearDelete } from './shared-vertex-delete';
import { JunctionVertexDeleteError } from './junction-delete-refusal';
import {
  directDomainParentsIn,
  markDirectDomainEdits,
  syncDirectDomainLooks,
} from '../promotion/direct-domain-follow';
import {
  anchorFor,
  snapshotOrEmpty,
  withHistories,
  computeEditedFeatures,
  citationsDropped,
} from './anchor-write';
import { findHistoryIn } from './containing-history';
import { lazyMint } from '../project-ids';
import { applyEdgeInsertToHistories } from './shared-edge-insert';
import { followCitedVerticesAt, type VertexTrack } from './vertex-track-follow';
import { withNeighbourVerticesOnSnappedEdges } from './apply-add-proposal';
import {
  everyFeature,
  snapTargetTracks,
  repointAsSnap,
  finishSnap,
  resolveShareLanding,
  applySharePair,
} from './vertex-remap-snap';
import { aggregateMoveStayAt, cornerStayAt, dissolvedStayAt, editDissolvedAt, keptFrom, type CornerStay } from '../affiliation/dissolved-direct-domain';
import { buildForest, descendantIds } from '../hierarchy/forest';
import { settleParentsAfterVanish } from './parent-settle';
import { withVertexRenameMarks, type VertexRename } from './rename-marks';
import { carryVertexDeleteIntoLaterAnchors, deletedVertexCarries } from './vertex-delete-carry';

/**
 * 編集の提案を当て、対象の地物の記録を `anchorTime` で書き換える。その年に始まる錨があれば直し、
 * 無ければ挿す。より古い年の形は変えない。
 *
 * - 削除（`deletedFeatureId`）は、その年の錨から地物を外す。自分の歴史に載る錨が無くなれば、
 *   歴史ごと消す。
 * - 境を共有する面では、一直線上の頂点の削除と追加を、全部の面に同じ年から効かせる。
 * - 形が残る頂点の削除は、同じ地物のより新しい錨にも効かせる（`vertex-delete-carry.ts`）。
 *   その頂点を別の位置に持つ記録から先へは効かせない。見ている年に穴や飛び地がなくなる削除は、
 *   同じ形のままの輪だけを、より新しい年からもなくす。形が無くなる削除は、見ている年の錨だけを
 *   書き換える。
 * - 穴・飛び地の追加で既存の頂点へ吸着したとき（`reusedVertices`）は、地物の追加と同じに扱う
 *   （`apply-add-proposal.ts`）。吸着先の頂点は対象の記録にだけ入れ、吸着先がより新しい年に
 *   動けば、足した輪も一緒に動く（{@link followCitedVerticesAt}）。
 */
export function applyEditProposal(
  root: DomainProject,
  input: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { proposal, stay } = recordedEdit(root, input, calendar);
  if (stay?.stopsByVertex !== undefined) {
    return applyByMovePeriod(root, proposal, stay, calendar, (state, part) => writeEditProposal(state, part, calendar));
  }
  return editDissolvedAt(root, proposal.featureId, proposal.anchorTime, calendar, (r) => {
    const written = writeEditProposal(r, proposal, calendar);
    if (written === r || (proposal.snapshot.reusedVertices ?? []).length === 0) return written;
    return followCitedVerticesAt(r, written, proposal.featureId, proposal.anchorTime, calendar);
  }, stay);
}

/** 輪の追加・削除、一周の輪郭への変換、土地の側の反転か。 */
function replacesRings(before: LeafFeature, after: LeafFeature, { landFlipped }: FeatureSnapshot): boolean {
  const [was, now] = [before.shape.rings, after.shape.rings];
  return landFlipped === true || was.length !== now.length ||
    now.some((ring, i) => ring.id !== was[i]!.id || ring.circlingSide !== was[i]!.circlingSide);
}

/**
 * 直轄領だけの国では、形と属性の記録が別の系列にある。輪の追加・削除と、形を無くす編集は、
 * 国と直轄領のどちらかの次の錨の手前で止める。画面では次の錨の形になるので、その先は変えない。
 */
function recordedEdit(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): { proposal: EditProposal<FeatureSnapshot>; stay: CornerStay | undefined } {
  const { featureId, anchorTime, snapshot } = proposal;
  const { feature } = snapshot;
  if (feature === undefined || feature.kind === FEATURE_KIND.Leaf) {
    const single = soleDirectDomainAt(root.histories, featureId, anchorTime, calendar);
    if (single !== undefined) {
      const { domain, stopsAt } = single;
      if (feature !== undefined && snapshot.vertices.length === 0 && feature.shape === domain.shape) {
        return {
          proposal: createEditProposal(featureId, anchorTime, { ...snapshot, feature: toShapelessAggregate(feature) }),
          stay: undefined,
        };
      }
      const shapeEdit = feature === undefined
        ? { ...snapshot, deletedFeatureId: domain.id }
        : { ...snapshot, feature: withLeafShape(domain, feature.shape) };
      const recorded = createEditProposal(domain.id, anchorTime, shapeEdit);
      // 角の移動・追加・削除は、ほかの地物と同じく、より新しい年の歴史の錨にも引き継ぐ。
      const carries = snapshot.vertexDelete !== undefined || (feature !== undefined && !replacesRings(domain, feature, snapshot));
      return { proposal: recorded, stay: carries ? recordedStayOf(root, recorded, calendar) : { stopsAt } };
    }
  }
  return { proposal, stay: recordedStayOf(root, proposal, calendar) };
}

/**
 * 形の編集の効果が止まる年。解散の年の直轄領なら {@link dissolvedStayAt}、ほかの地物なら、動かした
 * 角・消した角・頂点を足した辺の両端で {@link cornerStayAt}。集約地物の移動では、角を参照する
 * 末端地物で決める。`root` は確定前のもの。
 */
export function editStayOf(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): CornerStay | undefined {
  return recordedEdit(root, proposal, calendar).stay;
}

function recordedStayOf(
  root: DomainProject,
  { featureId, anchorTime, snapshot }: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): CornerStay | undefined {
  const stay = dissolvedStayAt(root.histories, featureId, anchorTime, calendar);
  const now = findHistoryIn(root.histories, featureId)?.history.series;
  const at = now === undefined ? undefined : resolveAt(now, anchorTime, calendar);
  if (stay !== undefined || at?.kind !== 'present') return stay;
  const before = at.entry.anchor.snapshot.features.find((f) => f.id === featureId);
  if (before === undefined || snapshot.feature === undefined) return undefined;
  const kept = new Set(referencedVertexIds(snapshot.feature));
  const placed = new Map(snapshot.vertices.map((v) => [v.id, v.coordinate] as const));
  const { sharePair, edgeInsert, movedVertexRenames } = snapshot;
  /** この編集が動かす角。画面の移動は、動いた先を新しい番号で渡す（`movedVertexRenames`）。 */
  const movedOf = (f: Feature, vertices: VertexStore): readonly VertexId[] => referencedVertexIds(f).filter((v) => {
    const from = getVertex(vertices, v)?.coordinate;
    const to = placed.get(v);
    return movedVertexRenames?.has(v) === true || v === sharePair?.dragged ||
      (from !== undefined && to !== undefined && !samePointAcrossSeam(from, to));
  });
  if (before.kind !== FEATURE_KIND.Aggregate) {
    const corners = [
      ...movedOf(before, at.entry.anchor.snapshot.vertices),
      ...referencedVertexIds(before).filter((v) => !kept.has(v)),
      ...(edgeInsert === undefined ? [] : [edgeInsert.startVertexId, edgeInsert.endVertexId]),
    ];
    return cornerStayAt(root, new Map([[featureId, corners]]), anchorTime, calendar);
  }
  if (!isAggregateMove(snapshot)) return undefined;
  const moved = recordsUnderAt(root, featureId, anchorTime, calendar).map(([f, vertices]) => [f.id, movedOf(f, vertices)] as const)
    .filter(([, corners]) => corners.length > 0);
  return aggregateMoveStayAt(root, new Map(moved), anchorTime, calendar);
}

/** `at` の記録で、集約地物 `aggregateId` の下位にある地物と、その記録の頂点の表。 */
function recordsUnderAt(
  root: DomainProject,
  aggregateId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): readonly (readonly [Feature, VertexStore])[] {
  const present = root.histories.flatMap(({ series }) => {
    const r = resolveAt(series, at, calendar);
    return r.kind === 'present' ? r.entry.anchor.snapshot.features.map((f) => [f, r.entry.anchor.snapshot.vertices] as const) : [];
  });
  const under = new Set(descendantIds(buildForest(present.map(([f]) => f)), aggregateId));
  return present.filter(([f]) => under.has(f.id));
}

/**
 * 止まる年が頂点ごとに違う集約地物の移動を、同じ年で止まる組ごとに書く。戻すのは各組の
 * 変更だけなので、1 つの錨に両方の角があっても、続く角の移動は残る。
 */
export function applyByMovePeriod(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  stay: CornerStay | undefined,
  calendar: Calendar,
  apply: (state: DomainProject, part: EditProposal<FeatureSnapshot>, until: TimePoint | null) => DomainProject,
): DomainProject {
  // eslint-disable-next-line require-yield -- 区切らない `apply` を、区切る形に合わせる。
  return finishProcessSteps(applyByMovePeriodSteps(root, proposal, stay, calendar, function* (...args) {
    return apply(...args);
  }));
}

/** {@link applyByMovePeriod} を区切って進める版。 */
export function* applyByMovePeriodSteps(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  stay: CornerStay | undefined,
  calendar: Calendar,
  apply: (state: DomainProject, part: EditProposal<FeatureSnapshot>, until: TimePoint | null) => Generator<void, DomainProject, void>,
): Generator<void, DomainProject, void> {
  const stops = stay?.stopsByVertex;
  if (stops === undefined) return yield* apply(root, proposal, stay?.stopsAt ?? null);
  const { snapshot } = proposal;
  const oldIds = new Map<VertexId, VertexId>();
  for (const [from, to] of snapshot.movedVertexRenames ?? []) oldIds.set(to, from);
  const groups = new Map<number | null, { stop: TimePoint | null; vertices: Vertex[] }>();
  for (const v of snapshot.vertices) {
    const stop = stops.get(oldIds.get(v.id) ?? v.id) ?? null;
    const key = stop === null ? null : normalize(stop, calendar);
    const group = groups.get(key) ?? { stop, vertices: [] as Vertex[] };
    group.vertices.push(v);
    groups.set(key, group);
  }
  let state = root;
  for (const { stop, vertices } of groups.values()) {
    const movedVertexRenames = new Map<VertexId, VertexId>();
    for (const v of vertices) {
      const old = oldIds.get(v.id);
      if (old !== undefined) movedVertexRenames.set(old, v.id);
    }
    const part = createEditProposal(proposal.featureId, proposal.anchorTime, { ...snapshot, vertices, movedVertexRenames });
    const edited = yield* apply(state, part, stop);
    state = stop === null || edited === state ? edited : keptFrom(state, edited, stop, calendar, 'restoredFromStop');
  }
  return state;
}

/**
 * 足した輪が既存の頂点を引く提案の、確定する地物と、対象の記録にだけ入れる頂点。
 *
 * 吸着した 2 つの頂点の間の辺に乗る隣の頂点を、足した輪にだけ入れる
 * （{@link withNeighbourVerticesOnSnappedEdges}）。同じ面のほかの輪の頂点も見る。当てはまらない
 * 提案では、地物をそのまま、頂点は無しで返す。
 */
function reusedRingVertices(
  snapshot: FeatureSnapshot,
  featureBefore: Feature | null,
  histories: readonly FeatureHistory[],
  anchorTime: TimePoint,
  calendar: Calendar,
): { readonly feature: Feature | undefined; readonly bodies: readonly Vertex[] } {
  const { feature, reusedVertices } = snapshot;
  if (reusedVertices === undefined || reusedVertices.length === 0 || feature?.kind !== FEATURE_KIND.Leaf) {
    return { feature, bodies: [] };
  }
  const ringsBefore = new Set<RingId>(
    featureBefore?.kind === FEATURE_KIND.Leaf ? featureBefore.shape.rings.map((ring) => ring.id) : [],
  );
  const added = feature.shape.rings.filter((ring) => !ringsBefore.has(ring.id));
  const addedVertexIds = new Set<VertexId>(added.flatMap((ring) => ring.vertexIds));
  const minted = new Set<VertexId>(snapshot.vertices.map((v) => v.id));
  const drawn = withNeighbourVerticesOnSnappedEdges(
    feature,
    [...snapshot.vertices, ...reusedVertices].filter((v) => addedVertexIds.has(v.id)),
    histories,
    anchorTime,
    calendar,
    new Set(added.map((ring) => ring.id)),
  );
  return { feature: drawn.feature, bodies: [...reusedVertices, ...drawn.vertices].filter((v) => !minted.has(v.id)) };
}

function writeEditProposal(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, featureId, anchorTime } = proposal;

  if (isAggregateMove(snapshot)) {
    // 使える付け替えだけに絞り、使えないものは元の番号に戻す（{@link effectiveMovedRenames}）。
    const { renames, movedVertices } = effectiveMovedRenames(
      root,
      snapshot,
      snapshot.vertices,
      anchorTime,
      calendar,
    );
    return applyAggregateMove(root, featureId, movedVertices, renames, anchorTime, calendar);
  }

  const found = findHistoryIn(root.histories, featureId);
  if (found === undefined) {
    // ふつうは存在の検査が先に断る。例外にせず、そのまま返す。
    return root;
  }
  const { index, history } = found;

  // 画面の削除の計画と同じ判定を、確定するときの記録にも適用する。計画を通らない命令や、その後に
  // 記録が変わった場合でも、より新しい年の境を壊さない。面ごと消える削除は境が残らないので
  // 対象外とする。
  if (snapshot.vertexDelete !== undefined && snapshot.deletedFeatureId === undefined) {
    const junction = findJunctionVertexDelete(root.histories, featureId, snapshot.vertexDelete.vertexIds, anchorTime, calendar);
    if (junction !== undefined) throw new JunctionVertexDeleteError(junction.vertexId, junction.at);
  }

  // 吸着で共有頂点になるときの移動先は、吸着先の座標にする。提案の座標は離した位置のままなので、
  // そのまま当てると 1 つの頂点が 2 つに分かれる。
  const landing = resolveShareLanding(root, snapshot, anchorTime, calendar);
  // 動いた頂点の付け替えを、使えるものだけに絞る。吸着した主の頂点は対応に入っていないので、
  // 吸着の付け替えが優先される。
  const { renames: movedRenames, movedVertices } = effectiveMovedRenames(
    root,
    snapshot,
    landing?.movedVertices ?? snapshot.vertices,
    anchorTime,
    calendar,
  );

  // 引き継ぎの「前の値」は、編集の前の系列の、T に効いていた記録から取る。
  const effectiveBefore = resolveAt(history.series, anchorTime, calendar);
  const featureBefore =
    effectiveBefore.kind === 'present'
      ? (effectiveBefore.entry.anchor.snapshot.features.find((f) => f.id === featureId) ?? null)
      : null;
  // 頂点の「前の座標」も、編集の前の記録から取る。同じ番号の座標はどの履歴でも同じなので、
  // 1 度でよい。
  const beforeStore =
    effectiveBefore.kind === 'present' ? effectiveBefore.entry.anchor.snapshot.vertices : null;
  const vertexCarries = limitCarriesAcrossHistories(
    root.histories.map((h) => h.series),
    anchorTime,
    proposalVertexCarries(
      movedVertices,
      beforeBodiesOf(beforeStore, movedVertices, movedRenames),
      movedRenames,
      landing,
    ),
    calendar,
  );

  // 足した輪が引く既存の頂点は、この地物の記録にだけ入れる。
  const reused = reusedRingVertices(snapshot, featureBefore, root.histories, anchorTime, calendar);

  const updatedSeries = applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const base = snapshotOrEmpty(effective);
      const editedFeatures = computeEditedFeatures(base.features, featureId, reused.feature);
      // 動いた頂点を、前の頂点の表に上書きする。この編集で参照されなくなり、同じ歴史の錨のどの
      // 地物も参照しない頂点は消す。残すと、後で隣の地物がその頂点を動かしたときに、古い座標が
      // 残って食い違う。
      const dropped = citationsDropped(base.features, editedFeatures, featureId);
      const baseVertices = createVertexStore(
        [...base.vertices.byId.values(), ...reused.bodies, ...movedVertices].filter((v) => !dropped.has(v.id)),
      );
      // 吸着した頂点を、吸着先の番号にまとめる。同じ編集の中で行わないと、後で動かしたときに境が
      // 離れる。
      const shared =
        landing !== undefined
          ? applySharePair(editedFeatures, baseVertices, landing.pair, landing.targetBody)
          : { features: editedFeatures, vertices: baseVertices };
      // この歴史の錨で元の番号を参照する地物をすべて、新しい番号へ付け替える。ほかの履歴は
      // applyMovedVerticesToHistories、より新しい歴史の錨は引き継ぎ（`repointTo`）が行う。
      const renamed = repointMovedInSnapshot(shared.features, shared.vertices, movedRenames);
      return anchorFor(renamed.features, renamed.vertices, featureId, anchorTime);
    },
    calendar,
    'userEdit',
  );

  // 削除で、自分の歴史に載る錨が 1 本も残らなければ、歴史ごと消す（`ownerless-history.ts`）。
  if (
    snapshot.deletedFeatureId !== undefined &&
    history.featureId === featureId &&
    !seriesCarriesOwner(updatedSeries, featureId)
  ) {
    const histories = withoutOwnerlessHistory(
      root.histories.map((h, i) => (i === index ? { featureId, series: updatedSeries } : h)),
      featureId,
    );
    // どの年からも消えた上位領域を、ほかの記録が指さないようにする。
    return pruneSelectionRenames(withHistories(
      root,
      scrubReferencesToVanished(
        root.histories,
        settleParentsAfterVanish(root.histories, histories, featureBefore?.parentId, calendar),
        calendar,
      ),
    ));
  }

  // 保存した属性を、より新しい歴史の錨へ引き継ぐ（`carry-forward.ts`）。頂点だけの編集では何も
  // 変わらない。
  const carriedSeries =
    featureBefore === null || snapshot.feature === undefined
      ? updatedSeries
      : applyCarryForward(
          updatedSeries,
          anchorTime,
          featureId,
          carriedAttributesOf(featureBefore),
          carriedAttributesOf(snapshot.feature),
          calendar,
        );

  // 動かした頂点の座標を、より新しい歴史の錨へ引き継ぐ。引き継がないと、より新しい歴史の錨の年から
  // 元の境に戻ってしまう。引き継ぎは、その頂点が別の位置へ動く歴史の錨で止まる。
  const carriedWithVertices = applyVertexCarryForward(
    carriedSeries,
    anchorTime,
    vertexCarries,
    calendar,
  );

  // 右サイドバーで直轄領の名前や色を変えた記録に、利用者が決めた印を付ける（上位領域の値に戻したら
  // 外す）。印の無い直轄領は上位領域に追従する（`promotion/direct-domain-follow.ts`）。
  const newHistory: FeatureHistory = {
    featureId: history.featureId,
    series: markDirectDomainEdits(history.series, carriedWithVertices, featureId, root.histories, anchorTime, calendar),
  };
  let histories: readonly FeatureHistory[] = root.histories.map((h, i) => (i === index ? newHistory : h));

  // 動いた頂点を参照するほかの履歴の歴史の錨にも、新しい座標を入れる。そうしないと境が離れ、読み
  // 込み時に座標の食い違いになる。対象の履歴（`index`）は書き終えている。
  histories = applyMovedVerticesToHistories(
    histories,
    movedVertices,
    index,
    anchorTime,
    calendar,
    // 編集した地物の記録は上で書き込んだ。ここで書き込むのは、動かした共有頂点を参照している隣の
    // 地物。
    () => 'sharedVertexMoved',
    movedRenames,
  );
  // T より後の歴史の錨へも引き継ぐ。T に存在しない隣の地物も、より新しい年に存在すれば座標が食い
  // 違うので、T より後に歴史の錨を持つすべての履歴に適用する。
  histories = histories.map((h, i) =>
    i === index
      ? h // 対象の履歴は上で引き継ぎ済み。
      : carryVertexForwardIn(h, anchorTime, vertexCarries, calendar),
  );
  // 吸着の付け替えを、同じ頂点を引く隣の面にも当てる。しないと、隣は元の番号を引き続け、
  // 共有が切れる。
  //
  // 吸着先がより新しい年に動く・別の頂点へ付け替えられるなら、吸着した頂点もその年から一緒に動かす
  // （`followVertexTracksAcross`）。またぐ錨はその年で分ける。動きは確定の前の記録から取る。
  // 付け替えた後の錨は、吸着したときの座標を持っている。
  const tracks =
    landing === undefined ? new Map<VertexId, VertexTrack>() : snapTargetTracks(root, landing, anchorTime, calendar);
  if (landing !== undefined) histories = repointAsSnap(histories, landing, anchorTime, calendar, everyFeature);
  // 辺に追加した頂点を、その辺を共有するすべての輪にも入れる。同じ歴史の錨の中の隣の地物や、同じ
  // 地物の別の輪も対象とする。T より後の歴史の錨にも、両端がまだ続いて並ぶ輪には入れる。
  if (snapshot.edgeInsert !== undefined) {
    const mint = lazyMint(root, new Set(snapshot.vertices.map((v) => String(v.id))));
    histories = applyEdgeInsertToHistories(
      histories,
      snapshot.edgeInsert,
      snapshot.sharePair,
      movedVertices,
      anchorTime,
      calendar,
      {
        extendAlongMovedEdges: true,
        marks: root.snapMarks,
        nextVertexId: () => asVertexId(mint('v')),
      },
    );
  }
  // 境の途中で一直線に並ぶ頂点は、この年から、その頂点を参照している隣の面情報からも削除する。
  if (snapshot.vertexDelete !== undefined) {
    const collinear = planCollinearDelete(
      root.histories,
      featureId,
      snapshot.vertexDelete.vertexIds,
      anchorTime,
      calendar,
    );
    histories = dropSharedCollinearVertices(root.histories, histories, collinear, anchorTime, calendar, (snap, owner) =>
      anchorFor(snap.features, snap.vertices, owner, anchorTime),
    );
    // 消した頂点を、この地物のより新しい歴史の錨からも外す（`vertex-delete-carry.ts`）。隣の
    // 地物から外した後の記録に適用する。先に適用すると、隣の地物に残る頂点が、外した辺の
    // 途中にあると判定されてしまう。形が無くなる削除では、表示中の年の歴史の錨だけを書き換える。
    if (snapshot.deletedFeatureId === undefined && featureBefore !== null && beforeStore !== null) {
      const { parentId } = featureBefore;
      histories = carryVertexDeleteIntoLaterAnchors(
        histories,
        featureId,
        anchorTime,
        deletedVertexCarries(featureBefore, snapshot.vertexDelete.vertexIds, beforeStore),
        calendar,
        // 直轄領だけの国の形は、国が 1 枚の面へ戻る年からは国の錨にある。
        parentId !== undefined && shapeOwnerAt(root.histories, parentId, anchorTime, calendar) === featureId ? parentId : undefined,
      );
    }
  }
  if (snapshot.deletedFeatureId !== undefined) {
    histories = settleParentsAfterVanish(root.histories, histories, featureBefore?.parentId, calendar);
    // どの年からも消えた上位領域を、ほかの記録が指さないようにする。
    histories = scrubReferencesToVanished(root.histories, histories, calendar);
  }
  // 上位領域の名前や色を変えたら、直轄領も追従させる。直轄領を保存したときは、その上位領域の
  // 直轄領をそろえ直す。
  if (
    featureBefore !== null &&
    snapshot.feature !== undefined &&
    (featureBefore.attributes.name !== snapshot.feature.attributes.name ||
      !colorInfoEqual(featureBefore.color, snapshot.feature.color))
  ) {
    histories = syncDirectDomainLooks(
      histories,
      [featureId, ...directDomainParentsIn(history.series, featureId)],
      root.histories,
      calendar,
    );
  }
  const rootWithMarks = withMovedRenameMarks(root, vertexCarries, anchorTime, calendar, histories);
  if (landing === undefined) return withHistories(rootWithMarks, histories);
  // 辺に足したばかりの頂点は、ほかの記録が引いていないので書き置きを残さない。
  return pruneSelectionRenames(finishSnap(rootWithMarks, histories, landing, tracks, anchorTime, calendar, landing.draggedExisted));
}

/** 集約地物の移動か。集約地物は自分の頂点を持たないので、頂点を含む提案はほかの編集からは来ない。 */
function isAggregateMove(snapshot: FeatureSnapshot): boolean {
  return snapshot.feature?.kind === FEATURE_KIND.Aggregate && snapshot.vertices.length > 0;
}

/** 新しい番号の頂点を、元の番号に戻す。 */
function bodiesUnderOldIds(
  vertices: readonly Vertex[],
  renames: ReadonlyMap<VertexId, VertexId> | undefined,
): readonly Vertex[] {
  if (renames === undefined || renames.size === 0) return vertices;
  const oldIdOf = new Map<VertexId, VertexId>();
  for (const [from, to] of renames) oldIdOf.set(to, from);
  return vertices.map((v) => {
    const oldId = oldIdOf.get(v.id);
    return oldId === undefined ? v : createVertex(oldId, v.coordinate);
  });
}

/**
 * 提案の付け替えのうち、使えるものだけを残す。使えないものは元の番号に戻し、同じ番号で動かす。
 *
 * 使えないのは、頂点の追加・削除や地物の削除と一緒の提案、自分自身への対応、新しい番号の頂点が
 * 提案に無いもの、元の番号の頂点も提案にあるもの、連なる・重なる対応、吸着の組と重なるもの、
 * 新しい番号が編集する年に別の点としてあるもの。ほかの年の同じ番号は、
 * 引き継ぎの側（`applyVertexCarryForward`）が見る。
 */
function effectiveMovedRenames(
  root: DomainProject,
  snapshot: FeatureSnapshot,
  movedVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): { renames: ReadonlyMap<VertexId, VertexId>; movedVertices: readonly Vertex[] } {
  const proposed = snapshot.movedVertexRenames;
  if (proposed === undefined || proposed.size === 0) {
    return { renames: new Map(), movedVertices };
  }
  if (
    snapshot.edgeInsert !== undefined ||
    snapshot.vertexDelete !== undefined ||
    snapshot.deletedFeatureId !== undefined
  ) {
    return { renames: new Map(), movedVertices: bodiesUnderOldIds(movedVertices, proposed) };
  }
  const bodyById = new Map<VertexId, Vertex>(movedVertices.map((v) => [v.id, v]));
  const newIds = new Set<VertexId>(proposed.values());
  const shareIds = new Set<VertexId>(
    snapshot.sharePair === undefined ? [] : [snapshot.sharePair.dragged, snapshot.sharePair.target],
  );
  const renames = new Map<VertexId, VertexId>();
  const usedNewIds = new Set<VertexId>();
  for (const [from, to] of proposed) {
    if (from === to || usedNewIds.has(to)) continue;
    if (proposed.has(to) || newIds.has(from)) continue;
    if (shareIds.has(from) || shareIds.has(to)) continue;
    if (!bodyById.has(to) || bodyById.has(from)) continue;
    renames.set(from, to);
    usedNewIds.add(to);
  }
  // 編集年に新しい番号の体が既に別の点である対応は使わない。
  if (renames.size > 0) {
    const bodyOfNewId = new Map<VertexId, Vertex>();
    for (const to of renames.values()) bodyOfNewId.set(to, bodyById.get(to)!);
    for (const history of root.histories) {
      const resolution = resolveAt(history.series, anchorTime, calendar);
      if (resolution.kind !== 'present') continue;
      const store = resolution.entry.anchor.snapshot.vertices;
      const check = (held: Vertex): void => {
        const body = bodyOfNewId.get(held.id);
        if (body !== undefined && !samePointAcrossSeam(held.coordinate, body.coordinate)) {
          for (const [from, to] of renames) if (to === held.id) renames.delete(from);
        }
      };
      if (store.byId.size < renames.size) {
        for (const held of store.byId.values()) check(held);
      } else {
        for (const to of renames.values()) {
          const held = getVertex(store, to);
          if (held !== undefined) check(held);
        }
      }
      if (renames.size === 0) break;
    }
  }
  if (renames.size === proposed.size) return { renames, movedVertices };
  const dropped = new Map<VertexId, VertexId>();
  for (const [from, to] of proposed) if (!renames.has(from)) dropped.set(from, to);
  return { renames, movedVertices: bodiesUnderOldIds(movedVertices, dropped) };
}

/**
 * 1 つの歴史の錨の中で、元の番号を参照する地物をすべて付け替え、参照する地物が無くなった元の頂点を
 * 消す。新しい頂点は、呼び出し側が表に入れておく。
 */
function repointMovedInSnapshot(
  features: readonly Feature[],
  vertices: VertexStore,
  renames: ReadonlyMap<VertexId, VertexId>,
): { features: readonly Feature[]; vertices: VertexStore } {
  if (renames.size === 0) return { features, vertices };
  const repointed = features.map((f) => repointThroughRemap(f, renames));
  const cited = new Set<VertexId>();
  for (const f of repointed) for (const id of referencedVertexIds(f)) cited.add(id);
  // 消す番号が多くても、頂点の表の写しは 1 回だけ作る。1 件ごとに作ると、頂点の数の
  // 2 乗の時間がかかる。
  let byId: Map<VertexId, Vertex> | undefined;
  for (const from of renames.keys()) {
    if (!cited.has(from) && vertices.byId.has(from)) {
      byId ??= new Map(vertices.byId);
      byId.delete(from);
    }
  }
  return { features: repointed, vertices: byId === undefined ? vertices : { byId } };
}

const NO_HISTORY_INDEX = -1;

/**
 * 集約地物の移動の確定。`movedVertices` は下位の末端地物の頂点。
 *
 * 記録は、頂点を引く地物それぞれの系列に入る（{@link applyMovedVerticesToHistories}）。
 * 集約地物の系列は書き換わらない。前の座標は下位領域ごとに別の系列にあるので、T に効いている
 * 全部の系列から引く（{@link beforeBodiesAcrossHistories}）。外の面と共有して動かない頂点は、
 * 対応に入らない。`renames` は {@link effectiveMovedRenames} で絞ったものを渡す。
 */
function applyAggregateMove(
  root: DomainProject,
  aggregateId: FeatureId,
  movedVertices: readonly Vertex[],
  renames: ReadonlyMap<VertexId, VertexId>,
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  const carries = limitCarriesAcrossHistories(
    root.histories.map((h) => h.series),
    anchorTime,
    movedVertexCarries(
      movedVertices,
      beforeBodiesAcrossHistories(root.histories, movedVertices, anchorTime, calendar, renames),
      renames,
    ),
    calendar,
  );
  // 集約地物の形は下位領域そのものなので、下位の末端地物の記録はユーザーが編集した記録である。同じ
  // 頂点を参照している外の面情報の記録は、隣との境のために追加する。
  const under = new Set(recordsUnderAt(root, aggregateId, anchorTime, calendar).map(([f]) => f.id));
  const histories = applyMovedVerticesToHistories(
    root.histories,
    movedVertices,
    NO_HISTORY_INDEX,
    anchorTime,
    calendar,
    (features) => (features.some((f) => under.has(f.id)) ? 'userEdit' : 'sharedVertexMoved'),
    renames,
  ).map((h) => carryVertexForwardIn(h, anchorTime, carries, calendar));
  return withHistories(withMovedRenameMarks(root, carries, anchorTime, calendar, histories), histories);
}

/**
 * 動かした頂点の付け替えの記録を残したルートを返す（{@link withVertexRenameMarks}）。付け替えが
 * 無ければそのまま返す。
 */
function withMovedRenameMarks(
  root: DomainProject,
  carries: readonly MovedVertexCarry[],
  anchorTime: TimePoint,
  calendar: Calendar,
  historiesAfter: readonly FeatureHistory[],
): DomainProject {
  const renames: VertexRename[] = [];
  for (const { id, repointTo, until, resumeAt } of carries) {
    if (repointTo !== undefined) renames.push({ from: id, to: repointTo.id, until, resumeAt });
  }
  return withVertexRenameMarks(root, renames, anchorTime, calendar, historiesAfter);
}

/** T に効いている全部の系列から、動かす前の頂点を引く（元の番号がキー。{@link beforeBodiesOf}）。 */
function beforeBodiesAcrossHistories(
  histories: readonly FeatureHistory[],
  movedVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  renames?: ReadonlyMap<VertexId, VertexId>,
): ReadonlyMap<VertexId, WorldCoordinate> {
  const out = new Map<VertexId, WorldCoordinate>();
  for (const history of histories) {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') continue;
    for (const [id, coordinate] of beforeBodiesOf(
      resolution.entry.anchor.snapshot.vertices,
      movedVertices,
      renames,
    )) {
      out.set(id, coordinate);
    }
  }
  return out;
}

/** 1 つの履歴に頂点の引き継ぎを掛ける（変化が無ければ同じ値を返す）。 */
function carryVertexForwardIn(
  history: FeatureHistory,
  anchorTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
): FeatureHistory {
  const series = applyVertexCarryForward(history.series, anchorTime, carries, calendar);
  return series === history.series ? history : { featureId: history.featureId, series };
}

/** 動かす前の座標を、頂点の表から取得する。元の番号をキーにする。見つからない番号は含めない。 */
function beforeBodiesOf(
  store: VertexStore | null,
  movedVertices: readonly Vertex[],
  renames?: ReadonlyMap<VertexId, VertexId>,
): ReadonlyMap<VertexId, WorldCoordinate> {
  const oldIdOf = new Map<VertexId, VertexId>();
  if (renames !== undefined) for (const [from, to] of renames) oldIdOf.set(to, from);
  const out = new Map<VertexId, WorldCoordinate>();
  if (store === null) return out;
  for (const v of movedVertices) {
    const id = oldIdOf.get(v.id) ?? v.id;
    const held = getVertex(store, id);
    if (held !== undefined) out.set(id, held.coordinate);
  }
  return out;
}

/**
 * 吸着では座標だけをより新しい年へ配らず、番号の付け替えと同時に行う。座標が変わらない吸着でも
 * 参照が変わるので、予告と確定が同じ入力を使う。
 */
function proposalVertexCarries(
  movedVertices: readonly Vertex[],
  beforeBodies: ReadonlyMap<VertexId, WorldCoordinate>,
  renames: ReadonlyMap<VertexId, VertexId>,
  landing: ReturnType<typeof resolveShareLanding>,
): readonly MovedVertexCarry[] {
  const carries = movedVertexCarries(movedVertices, beforeBodies, renames);
  if (landing === undefined) return carries;
  const id = landing.pair.dragged;
  const before = beforeBodies.get(id);
  if (before === undefined) return carries;
  return [
    ...carries.filter((c) => c.id !== id),
    { id, before, after: landing.targetBody.coordinate, snapTo: landing.targetBody },
  ];
}

/**
 * 頂点の移動が、より新しい年の記録を何件書き換えるか（状態行の文に使う）。
 * 確定と同じ判定（`vertexCarryForwardTargets`）を使う。`root` は編集の前のもの。
 *
 * 解散の年の直轄領では、効果が止まる年から先は数えない。重なりを解決した後は、移動が残っている
 * 錨を `stillChanged` で選ぶ。
 */
export function reportVertexCarryForward(
  root: DomainProject,
  input: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
  stillChanged: (featureId: FeatureId, start: TimePoint) => boolean = () => true,
): VertexCarryForwardReport {
  const { proposal, stay } = recordedEdit(root, input, calendar);
  const { snapshot, featureId, anchorTime } = proposal;
  const found = findHistoryIn(root.histories, featureId);
  if (found === undefined) return NO_VERTEX_CARRY_FORWARD;
  const effectiveBefore = resolveAt(found.history.series, anchorTime, calendar);
  // 使える付け替えだけを入力にする。集約地物では、前の座標をすべての系列から取得する。
  const aggregate = isAggregateMove(snapshot);
  const landing = aggregate ? undefined : resolveShareLanding(root, snapshot, anchorTime, calendar);
  const { renames, movedVertices } = effectiveMovedRenames(
    root,
    snapshot,
    landing?.movedVertices ?? snapshot.vertices,
    anchorTime,
    calendar,
  );
  const carries = limitCarriesAcrossHistories(
    root.histories.map((h) => h.series),
    anchorTime,
    proposalVertexCarries(
      movedVertices,
      aggregate
        ? beforeBodiesAcrossHistories(root.histories, movedVertices, anchorTime, calendar, renames)
        : beforeBodiesOf(
            effectiveBefore.kind === 'present' ? effectiveBefore.entry.anchor.snapshot.vertices : null,
            movedVertices,
            renames,
          ),
      renames,
      landing,
    ),
    calendar,
  );
  if (carries.length === 0) return NO_VERTEX_CARRY_FORWARD;
  let anchorCount = 0;
  let firstStart: TimePoint | null = null;
  for (const history of root.histories) {
    for (const entry of vertexCarryForwardTargets(
      history.series.entries,
      anchorTime,
      carries,
      calendar,
      (id, start) => {
        const until = stay?.stopsByVertex?.get(id) ?? stay?.stopsAt;
        return until == null || compareTime(start, until, calendar) < 0;
      },
    )) {
      // 重なりを解決した後は、移動が残った記録だけを数える。
      if (!stillChanged(history.featureId, entry.start)) continue;
      anchorCount += 1;
      if (firstStart === null || compareTime(entry.start, firstStart, calendar) < 0) firstStart = entry.start;
    }
  }
  return { anchorCount, firstStart };
}

/**
 * 形が残る頂点の削除が、より新しい年の記録を何件書き換えるかを返す。確定処理を編集前の `root`
 * にそのまま適用し、変わった歴史の錨をすべての地物で数える。形が無くなる削除とほかの提案は 0 件。
 * 重なりを解決した後は、結果でも変わっている歴史の錨を `stillChanged` で選ぶ。
 */
export function reportVertexDeleteCarry(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
  stillChanged: (featureId: FeatureId, start: TimePoint) => boolean = () => true,
): VertexCarryForwardReport {
  const { snapshot } = proposal;
  if (snapshot.vertexDelete === undefined || snapshot.deletedFeatureId !== undefined) return NO_VERTEX_CARRY_FORWARD;
  return reportNewerRecordsWritten(root, proposal, calendar, stillChanged);
}

/**
 * 頂点の追加が、より新しい年の記録を何件書き換えるかを返す。追加した番号は編集前の記録に無く、
 * {@link reportVertexCarryForward} では数えられないため、{@link reportVertexDeleteCarry} と同じ
 * 方法で数える。
 */
export function reportVertexAddCarry(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
  stillChanged: (featureId: FeatureId, start: TimePoint) => boolean = () => true,
): VertexCarryForwardReport {
  if (proposal.snapshot.edgeInsert === undefined) return NO_VERTEX_CARRY_FORWARD;
  return reportNewerRecordsWritten(root, proposal, calendar, stillChanged);
}

/** 確定を編集の前の `root` に当てて、変わった、`anchorTime` より後の錨を数える。 */
function reportNewerRecordsWritten(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
  stillChanged: (featureId: FeatureId, start: TimePoint) => boolean,
): VertexCarryForwardReport {
  const { anchorTime } = proposal;
  const after = applyEditProposal(root, proposal, calendar);
  const priorById = new Map(root.histories.map((h) => [h.featureId, h]));
  let anchorCount = 0;
  let firstStart: TimePoint | null = null;
  for (const history of after.histories) {
    const prior = priorById.get(history.featureId);
    if (prior === history) continue;
    const priorSnapshots = new Set(prior?.series.entries.map((e) => e.anchor.snapshot));
    for (const entry of history.series.entries) {
      if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
      if (priorSnapshots.has(entry.anchor.snapshot) || !stillChanged(history.featureId, entry.start)) continue;
      anchorCount += 1;
      if (firstStart === null || compareTime(entry.start, firstStart, calendar) < 0) firstStart = entry.start;
    }
  }
  return { anchorCount, firstStart };
}

/** 数えの結果。 */
export interface VertexCarryForwardReport {
  /** 書き換わる錨の数（全履歴の合計）。0 なら「この年より後ろには触らない」。 */
  readonly anchorCount: number;
  /** 書き換わる錨の始まりのうち、いちばん古い時点。無ければ null。 */
  readonly firstStart: TimePoint | null;
}

const NO_VERTEX_CARRY_FORWARD: VertexCarryForwardReport = { anchorCount: 0, firstStart: null };

/**
 * 動いた頂点を、T に効いている、その頂点を引く全部の履歴の錨に入れる（`skipIndex` の履歴を
 * 除く）。`reasonOf` は、その錨の地物から、書き込む理由を決める。
 *
 * 入れるのは、その錨が引いているか、すでに持っている頂点だけ。引いていない頂点を置くと、
 * 後で動かしたときに古い座標が残って食い違う。引いていない履歴はそのまま返す。T より後の錨は
 * `applyVertexCarryForward` が別に配る。
 */
function applyMovedVerticesToHistories(
  histories: readonly FeatureHistory[],
  movedVertices: readonly Vertex[],
  skipIndex: number,
  anchorTime: TimePoint,
  calendar: Calendar,
  reasonOf: (features: readonly Feature[]) => WriteReason,
  renames: ReadonlyMap<VertexId, VertexId> = new Map(),
): FeatureHistory[] {
  if (movedVertices.length === 0) return [...histories];
  // 地物はまだ元の番号を引いているので、元の番号でも調べる。
  const oldIdOf = new Map<VertexId, VertexId>();
  for (const [from, to] of renames) oldIdOf.set(to, from);
  const movedIds = new Set<VertexId>(movedVertices.map((v) => v.id));
  for (const from of renames.keys()) movedIds.add(from);
  return histories.map((history, i) => {
    if (i === skipIndex) return history;
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') return history;
    const base = resolution.entry.anchor.snapshot;
    // 地物の頂点を 1 度だけたどり、動いた頂点の集まりと照らし合わせる。
    const cited = new Set<VertexId>();
    let citesMoved = false;
    for (const f of base.features) {
      for (const id of referencedVertexIds(f)) {
        cited.add(id);
        if (movedIds.has(id)) citesMoved = true;
      }
    }
    if (!citesMoved) return history;
    const applicable = movedVertices.filter((v) => {
      const oldId = oldIdOf.get(v.id);
      // 新しい番号の頂点は、元の番号を引いている錨にだけ入れる。
      if (oldId !== undefined) return cited.has(oldId);
      return cited.has(v.id) || getVertex(base.vertices, v.id) !== undefined;
    });

    const updatedSeries = applyPastEdit(
      history.series,
      anchorTime,
      (effective): Anchor => {
        const effBase = snapshotOrEmpty(effective);
        const store = createVertexStore([...effBase.vertices.byId.values(), ...applicable]);
        const renamed = repointMovedInSnapshot(effBase.features, store, renames);
        return anchorFor(renamed.features, renamed.vertices, history.featureId, anchorTime);
      },
      calendar,
      reasonOf(base.features),
    );
    return { featureId: history.featureId, series: updatedSeries };
  });
}

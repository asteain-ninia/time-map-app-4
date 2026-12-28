// U40 と U24 の間で、編集ドラッグの終わりに、変更後の {@link FeatureSnapshot} を作る純粋関数（受け入れ基準9 / 教訓 5.7 /
// 5.29）。U24 の `confirmRelease` が、これを U13 へ渡す。React やストアには依存せず、ルートと時刻は呼び出し側が渡す。
//
// 移動で変わるのは頂点の体だけなので、`feature` は確定済みのまま、`vertices` に新しい座標を入れる（FR-88 / FR-59）。動いた
// 頂点は、押したときに予約した新しい番号で運び、旧番号との対応を添える（{@link movedSnapshot}）。付け替えは確定が行う。
// 動かす量はドメイン層（moveDraggedVertexSet / moveFeatureVertices）で求め、ここで計算し直さない（教訓 5.30）。

import { EDIT_TOOL, type DragSession } from '../../domain/editing/drag-session';
import { dragDelta } from '../../domain/editing/drag-session';
import {
  moveDraggedVertexSet,
  moveFeatureVertices,
  moveVertexSet,
} from '../../domain/editing/move';
import { addVertexToLeafRing, addVertexToLine } from '../../domain/editing/edit-ops';
import { createVertex, withVertexCoordinate, type Vertex } from '../../domain/vertex';
import {
  buildSnapshot,
  decideSharePairAtRelease,
  type FeatureSnapshot,
  type MovingRing,
} from '../../domain/editing/edit-flow';
import { movingVertexIds } from '../../domain/editing/drag-session';
import {
  anchorLonToRef,
  foldedCoordinate,
  isRepresentativeRing,
  samePointAcrossSeam,
  storedCoordinate,
  unwrapRing,
  unwrapRingClosed,
} from '../../domain/geo/seam';
import { isOnQuantizeGrid } from '../../domain/geometry/quantize';
import { getVertex, type VertexStore } from '../../domain/vertex';
import { coordinatesEqual, createCoordinate } from '../../domain/coordinate';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { Feature } from '../../domain/feature';
import { FEATURE_KIND } from '../../domain/feature';
import type { RingId, VertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { aggregateMoveAt } from './aggregate-move';

/**
 * 保存する頂点の経度を [-180, 180) に収め、座標の格子に揃える（B80・B113・B148）。頂点のドラッグ、面情報の移動、辺への頂点の
 * 追加が全部ここを通る。辺の中点を押して足す頂点は、格子のちょうど中間に来るので、揃えないと、辺を共有する隣と別々の向きに
 * 丸められ、細い重なりができる（B148）。
 *
 * ドラッグ中の座標は連続した経度で、181° や、複製の上なら 538° にもなる。`session.preview` と `buildMovingRings` は収めない。
 * 確定の検査が、押したときの周回の位置で動いた量を見るので、収めると「半周以上」と誤って判定する。リングは隣り合う頂点を
 * 近い側でつなぐので、保存する体だけを収めても形は変わらない。
 *
 * 収め方と揃え方は {@link storedCoordinate} を使う。`align` が偽なら、収めるだけにする（{@link foldedCoordinate}、
 * {@link alignsRigidly}）。
 */
function storedBody(vertex: Vertex, align: boolean): Vertex {
  const stored = align ? storedCoordinate(vertex.coordinate) : foldedCoordinate(vertex.coordinate);
  return stored === vertex.coordinate ? vertex : withVertexCoordinate(vertex, stored);
}

/**
 * 動かす頂点を格子に揃えても、一緒に動く頂点の配置が崩れないかを判定する（B148）。動かす前の頂点と移動先がすべて
 * 格子の上にあれば、移動量は格子の間隔の整数倍になるため、揃えてもすべて同じ量だけ動く。1 つでも格子の外にあると、
 * 頂点ごとに丸めの向きが変わり、間隔が変わる。その場合は揃えず、「同じベクトルで動かす」（裁定 N725-10）を守る。動く
 * 頂点が 1 つなら、崩れる配置が無いので揃える。
 */
function alignsRigidly(before: readonly Vertex[], destination: WorldCoordinate): boolean {
  if (before.length <= 1) return true;
  return isOnQuantizeGrid(destination) && before.every((v) => isOnQuantizeGrid(v.coordinate));
}

/** 動かす前の頂点の実体を返す（`moved` と同じ ID）。 */
function bodiesBefore(store: VertexStore, moved: readonly Vertex[]): Vertex[] {
  const out: Vertex[] = [];
  for (const v of moved) {
    const before = getVertex(store, v.id);
    if (before !== undefined) out.push(before);
  }
  return out;
}

/**
 * 保存する範囲の外の経度（180 など）で記録された頂点が、同じ場所に戻っただけかを判定する。保存する座標は必ず [-180,
 * 180) に収めるので、ビットで比べると常に動いたと判定される。範囲内の座標は、ビットの比較で足りる。
 */
function returnedToOwnPlace(before: WorldCoordinate, stored: WorldCoordinate): boolean {
  return !isRepresentativeRing([before]) && samePointAcrossSeam(before, stored);
}

/**
 * 保存する頂点が、動かす前と同じ位置かを判定する。格子の外にある頂点が格子に揃うだけの差も、同じとみなす。ドラッグ
 * 全体で何も動かなかったかを調べるときにだけ使う。頂点ごとに使うと、差の小さい頂点だけが元の位置に残り、形が崩れる
 * （{@link alignsRigidly}）。
 */
function staysInPlace(before: Vertex | undefined, stored: Vertex): boolean {
  return before !== undefined && samePointAcrossSeam(before.coordinate, stored.coordinate);
}

/**
 * 確定する提案のデータを組み立てる。頂点の実体はここで経度を範囲 [-180, 180) に収め、座標の格子に
 * 揃える（{@link storedBody}）。
 */
function storedSnapshot(input: Parameters<typeof buildSnapshot>[0], align = true): FeatureSnapshot {
  return buildSnapshot({ ...input, vertices: input.vertices.map((v) => storedBody(v, align)) });
}

/**
 * 頂点と地物の移動の提案を作る。座標が変わった頂点だけを、押したときに予約した新しい番号（`reservations`）の体にし、対応を
 * 添える。動いていない頂点は旧番号のままにする。経度の表記だけが変わる移動も、動いていないとみなす
 * （{@link returnedToOwnPlace}）。吸着した主頂点（`sharePair.dragged`）は、吸着先の番号へ付け替わるので新しい番号を使わない。
 * 地物の記録は旧番号のまま渡し、付け替えは確定が全履歴に行う。
 *
 * 1 つも動かず、吸着も無ければ、空のスナップショットを返す。`confirmRelease` は何もしないので、「元に戻す」の 1 手も歴史の
 * 錨もできない（B544）。
 */
function movedSnapshot(
  feature: Feature,
  moved: readonly Vertex[],
  store: VertexStore,
  align: boolean,
  reservations: ReadonlyMap<VertexId, VertexId> | undefined,
  movedLonDeg: number,
  sharePair?: { readonly dragged: VertexId; readonly target: VertexId },
): FeatureSnapshot {
  const stored = moved.map((v) => storedBody(v, align));
  if (sharePair === undefined && stored.every((v) => staysInPlace(getVertex(store, v.id), v))) {
    return buildSnapshot({ vertices: [] });
  }
  if (reservations === undefined || reservations.size === 0) {
    return buildSnapshot({ feature, vertices: stored, sharePair, movedLonDeg });
  }
  const renames = new Map<VertexId, VertexId>();
  const vertices = stored.map((v) => {
    const reserved = reservations.get(v.id);
    if (reserved === undefined || reserved === v.id) return v;
    if (sharePair !== undefined && v.id === sharePair.dragged) return v;
    const before = getVertex(store, v.id);
    if (before === undefined || coordinatesEqual(before.coordinate, v.coordinate)) return v;
    if (returnedToOwnPlace(before.coordinate, v.coordinate)) return before;
    renames.set(v.id, reserved);
    return createVertex(reserved, v.coordinate);
  });
  return buildSnapshot({ feature, vertices, sharePair, movedVertexRenames: renames, movedLonDeg });
}

/**
 * スナップショットの構築対象となる現在のドメインコンテキスト。リリースごとに最新の値を読み取る。
 */
export interface EditSnapshotContext {
  /** 現在の確定済みドメインルート（単一の真実源、技術方針 2.3）。 */
  readonly getRoot: () => DomainProject;
  /** 歴史の錨として記録する、編集の基準となる現在の歴上点（FR-57）。 */
  readonly getTime: () => TimePoint;
}

/**
 * 編集ドラッグの終わりに、変更後の {@link FeatureSnapshot} を作る。`target` ごとに次のようになる。
 *
 * - VertexMove: 掴んだ頂点を最後の `preview` の位置へ動かす（FR-88）。
 * - FeatureMove: 地物の全頂点を同じだけ動かす（FR-88）。
 * - EdgeAdd: 押した辺の `preview` の位置に頂点を足し、地物の ID の並びにも加える（FR-87）。
 *
 * その年に地物・頂点・辺を解決できないか、どの頂点も動かなければ、空のスナップショットを返す。`confirmRelease` は何も
 * しない（教訓 5.18 / B544）。
 */
export function buildEditSnapshot(
  ctx: EditSnapshotContext,
  session: DragSession,
): FeatureSnapshot {
  const root = ctx.getRoot();
  const time = ctx.getTime();
  const featureId = session.target.featureId;
  const feature = featureByIdAt(root, time, featureId);
  if (feature === undefined) return buildSnapshot({ vertices: [] });
  const store = verticesAt(root, time);

  if (session.target.tool === EDIT_TOOL.VertexMove) {
    // 主頂点は最後のプレビューの位置に置き、ほかの頂点は同じベクトルで動かす。全部で 1 つの編集操作になる（FR-80）。
    // `active-feature-handles` のプレビューと同じ `moveDraggedVertexSet` を使うので、見ていた形のまま確定する（教訓 5.29）。
    const moved = moveDraggedVertexSet(
      session.target.vertexId,
      session.companionVertexIds,
      store,
      session.preview,
    );
    if (moved === undefined) return buildSnapshot({ vertices: [] });
    // 離すまで続いた吸着を共有ペアとして渡し、確定で、掴んだ頂点を吸着先の頂点にまとめる（受け入れ基準12 / FR-31）。
    // 古くなった候補は `decideSharePairAtRelease` が除く。一緒に動く頂点は吸着しないので、対象は掴んだ頂点だけである。
    const sharePair = decideSharePairAtRelease(session);
    return movedSnapshot(
      feature,
      moved,
      store,
      alignsRigidly(bodiesBefore(store, moved), session.preview),
      session.target.movedVertexRenames,
      dragDelta(session).dLon,
      sharePair,
    );
  }

  if (session.target.tool === EDIT_TOOL.FeatureMove) {
    const delta = dragDelta(session);
    // 集約地物は自身の頂点を持たないため、配下の末端地物の頂点のうち外部と共有していないものを
    // 動かす。動く頂点が無ければ確定処理へ進まず、空のスナップショットを返す（教訓 5.24）。
    // 付け替えの予約は、押下時点で移動計画に含まれる頂点の分だけ行われる。
    // 外部と共有していて動かない頂点は計画に入らないため、予約があっても使用されず元の番号を保つ。
    const aggregate = aggregateMoveAt(root, time, featureId);
    if (aggregate !== undefined) {
      const moved = moveVertexSet(aggregate.plan.movingVertexIds, store, delta);
      return moved.length === 0
        ? buildSnapshot({ vertices: [] })
        : movedSnapshot(
            feature,
            moved,
            store,
            alignsRigidly(bodiesBefore(store, moved), session.preview),
            session.target.movedVertexRenames,
            delta.dLon,
          );
    }
    const moved = moveFeatureVertices(feature, store, { dLon: delta.dLon, dLat: delta.dLat });
    return movedSnapshot(
      feature,
      moved,
      store,
      alignsRigidly(bodiesBefore(store, moved), session.preview),
      session.target.movedVertexRenames,
      delta.dLon,
    );
  }

  if (session.target.tool === EDIT_TOOL.EdgeAdd) {
    // 押した辺の上に、新しい頂点を足す（FR-87）。ID の並びへ入れるのはドメイン層の addVertexToLine / addVertexToLeafRing
    // （教訓 5.30）。辺の両端が隣り合わなくなっているか、リングが無ければ undefined が返るので、空のスナップショットを返す
    // （教訓 5.18）。点情報は辺を持たない。
    const { startVertexId, endVertexId, newVertexId } = session.target;
    const newVertex = createVertex(newVertexId, session.preview);
    let result;
    if (feature.kind === FEATURE_KIND.Line) {
      result = addVertexToLine(feature, startVertexId, endVertexId, newVertexId);
    } else if (feature.kind === FEATURE_KIND.Leaf && session.target.ringId !== undefined) {
      result = addVertexToLeafRing(
        feature,
        session.target.ringId,
        startVertexId,
        endVertexId,
        newVertexId,
      );
    }
    if (result === undefined || result.kind !== 'feature') return buildSnapshot({ vertices: [] });
    // 受け入れ基準12 / FR-31: リリース時まで維持された吸着により、新しい頂点を吸着先の頂点と
    // 共有する。予約された ID がセッションのドラッグ対象頂点になっているため、
    // `decideSharePairAtRelease` は頂点移動時と同じ方法で解決する。
    const sharePair = decideSharePairAtRelease(session);
    // 頂点を足した辺を隣の地物と共有していれば、隣のリングにも同じ頂点を入れる（`applyEditProposal`）。そのため、どの辺に
    // どの頂点を足したかを渡す。格子の外にある吸着先に合わせるときは、格子へ揃えない。プレビューも吸着先の座標のままで、
    // 確定も同じ位置に置くためである。
    return storedSnapshot(
      {
        feature: result.feature,
        vertices: [newVertex],
        sharePair,
        edgeInsert: { startVertexId, endVertexId, vertexId: newVertexId },
      },
      session.snap === null || isOnQuantizeGrid(session.preview),
    );
  }

  // ここでスナップショットを構築するツールは他にない（drag-session は EDIT_TOOL を網羅している）。
  return buildSnapshot({ vertices: [] });
}

/**
 * `time` の地物で、`vertexId` を引く最初のリングの ID を返す。点情報・線情報の頂点か、地物を解決できなければ undefined。
 * {@link DragSession} の対象と、エッジ滑りの包含の判定が、同じリングを見るために共有する。
 */
export function ringIdForLeafVertex(
  ctx: EditSnapshotContext,
  featureId: Feature['id'],
  vertexId: VertexId,
): RingId | undefined {
  const feature = featureByIdAt(ctx.getRoot(), ctx.getTime(), featureId);
  if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
  for (const ring of feature.shape.rings) {
    if (ring.vertexIds.includes(vertexId)) return ring.id;
  }
  return undefined;
}

/**
 * 確定の検査が使う「動かす前のリング」を作る。動いた量だけを見ると、1 回の移動が 180 度未満でも、隣の頂点から 180 度以上
 * 離れる形を通してしまう（160 度の移動で、経度差 211.8 度の辺ができる）。動いた後の辺を `introducedLongEdgeStartIndexes` で
 * 調べるために、動かす前の頂点の列が要る。
 *
 * 経度は、画面の並びと同じ連続した値で返す。ちょうど 180 度の辺の向きは、渡した値の向きで決まるためである。
 *
 * 返すのは、動く頂点と動かない頂点が混ざったリングだけ。全部が動くリングは、辺の長さが変わらない。地物全体を動かすときと、
 * 点情報は、空配列になる。集約地物では、外と共有する頂点が動かないので、辺が伸びる。
 */
export function buildMovingRings(
  ctx: EditSnapshotContext,
  session: DragSession,
): readonly MovingRing[] {
  const root = ctx.getRoot();
  const time = ctx.getTime();
  const aggregate =
    session.target.tool === EDIT_TOOL.FeatureMove
      ? aggregateMoveAt(root, time, session.target.featureId)
      : undefined;
  if (session.target.tool === EDIT_TOOL.FeatureMove && aggregate === undefined) return [];
  const feature = featureByIdAt(root, time, session.target.featureId);
  if (feature === undefined) return [];
  const store = verticesAt(root, time);
  const moving: ReadonlySet<VertexId> =
    aggregate === undefined ? movingVertexIds(session) : new Set(aggregate.plan.movingVertexIds);

  const out: MovingRing[] = [];
  const push = (ids: readonly VertexId[], closed: boolean, circling = false): void => {
    const coordinates: WorldCoordinate[] = [];
    const movingIndexes: number[] = [];
    for (const id of ids) {
      const v = getVertex(store, id);
      // 解決できない頂点が 1 つでもあるリングは検証しない（欠けた並びでは正確に測れないため）。
      if (v === undefined) return;
      coordinates.push(v.coordinate);
      if (moving.has(id)) movingIndexes.push(coordinates.length - 1);
    }
    // 連続した値に直すと末尾の桁に誤差が出るので、保存されている値に整数周を足したものに置き換える。検査で、記録と
    // 同じ値を使って辺を測れるようにする（B148）。
    const unwrapped = closed ? unwrapRingClosed(coordinates) : unwrapRing(coordinates);
    const continuous = unwrapped.map((u, i) =>
      createCoordinate(anchorLonToRef(coordinates[i]!.lon, u.lon), coordinates[i]!.lat),
    );
    // 動く頂点が 1 つも無いリングは、このドラッグでは形状が変わらない（教訓 5.18: 長さで決める）。1
    // 点の輪は世界を一周する円で、どこへ動かしても円のままなので、移動量で除外しないように渡す。
    if (coordinates.length < (circling ? 1 : 2) || movingIndexes.length === 0) return;
    // 集約地物では、全頂点が動くリングも辺の長さは変わらない。
    if (aggregate !== undefined && movingIndexes.length === coordinates.length) return;
    out.push({ coordinates: continuous, vertexIds: ids, closed, circling, movingIndexes });
  };

  if (aggregate !== undefined) {
    for (const leaf of aggregate.plan.leaves) {
      for (const ring of leaf.shape.rings) push(ring.vertexIds, true, ring.circlingSide !== undefined);
    }
  } else if (feature.kind === FEATURE_KIND.Leaf) {
    for (const ring of feature.shape.rings) push(ring.vertexIds, true, ring.circlingSide !== undefined);
  } else if (feature.kind === FEATURE_KIND.Line) {
    push(feature.vertexIds, false);
  }
  return out;
}

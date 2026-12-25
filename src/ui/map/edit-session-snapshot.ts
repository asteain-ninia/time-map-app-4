// U40 と U24 の連携モジュール。編集セッションの終了時に、変更後の状態を表すスナップショットを
// 構築する純粋関数を提供する（受け入れ基準9 / 教訓 5.7 完了トリガー / 5.29 単一真実源）。
//
// 理由: {@link createEditSessionPort} には `buildSnapshot` が必要である。
// この関数は、実行中の {@link DragSession}（頂点や地物全体の平行移動の最終プレビュー位置）を、
// U24 の `confirmRelease` が U13 に渡す完全な状態の {@link FeatureSnapshot} に変換する。
// 合成ルートはドメインのルートと時刻を保持する。ただし、レンダラーが描画したのと同じ確定済みの地物
// 記録と頂点ストアをもとにどの頂点の実体が動いたかを決める規則は、`App.tsx` に直接書かず、
// テスト可能な 1 か所にまとめる必要がある（教訓 5.7 合成ルートの結線漏れ / 5.34 契約越し）。
// このモジュールがその規則を担う。呼び出し側がルートと時刻を渡す純粋関数で構成されており、
// React やストアには依存しない。
//
// 移動で変わるのは頂点の実体のみである。頂点や地物の移動は地物記録の頂点 ID、リング ID、
// 形状構造を変えない。そのためスナップショットの `feature` は確定済みの地物を変更せずにそのまま
// 渡し、`vertices` には U13 のポートが統合する新しい座標を入れる（FR-88 / FR-59 一体編集）。
// 動いた頂点の実体は押下時に予約した新しい番号で運び、旧番号から新番号への対応を添える（頂点不
// 変化。{@link movedSnapshot}）。付け替えは確定側の処理が行う。
// 移動量の計算はドメイン層のヘルパー（moveDraggedVertexSet / moveFeatureVertices）を単一の真実
// 源とし、このモジュールでは座標の移動量を独自に再計算しない（教訓 5.30）。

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
 * 保存する頂点の実体の経度を範囲 [-180, 180) に収め、量子化の座標の格子に揃える（B80・B113・
 * B148）。頂点のドラッグ、面情報の移動、辺への頂点追加はすべてここを通す。
 * 辺の中点をクリックして追加する頂点は座標の格子のちょうど中間に来るため、ここで揃えないと隣接する
 * 地物と共有する辺の上でそれぞれ異なる向きに丸められ、細い重なりが生じる（B148）。
 *
 * ドラッグ中の座標は連続した経度であり、日付変更線を越えれば 181° や 184° になり、
 * ±360° の複製の上なら 538° にもなる。確定の検査は押下時の周回の位置で移動量を見るため、
 * `session.preview` と `buildMovingRings` は範囲 [-180, 180) に収めない。
 * 収めてしまうと「半周以上」という誤判定が再発する。範囲 [-180, 180) に収めるのは保存する頂点の
 * 実体だけである。リングは隣り合う頂点を最短の向きでつなぐため、収めても形状は変わらない。
 *
 * 範囲 [-180, 180) への収め方と座標の格子への揃え方は {@link storedCoordinate} に一本化している。
 * `align` が偽のときは範囲 [-180, 180) に収めるだけにする（{@link foldedCoordinate}、
 * {@link alignsRigidly}）。
 */
function storedBody(vertex: Vertex, align: boolean): Vertex {
  const stored = align ? storedCoordinate(vertex.coordinate) : foldedCoordinate(vertex.coordinate);
  return stored === vertex.coordinate ? vertex : withVertexCoordinate(vertex, stored);
}

/**
 * 動かす頂点を座標の格子に揃えても、一緒に動く形状が崩れないかを判定する（B148 の審査）。
 * 動かす前の頂点の実体と移動先の `session.preview` がすべて座標の格子の上にある場合、
 * 移動量は格子の間隔の整数倍となるため、揃えてもすべてが同じ量だけ動く。
 * なお、`session.preview` は吸着していなければすでに揃えてある。
 * いずれかが座標の格子の外にある場合、揃えると頂点ごとに丸めの向きが変わり、
 * 主の頂点だけが吸着先の実体に一致して間隔が変わる。修正前に保存したファイルの頂点や、
 * その実体への吸着がこれに該当する。その場合は座標の格子に揃えずに経度を範囲 [-180, 180) に
 * 収めるだけにし、裁定の「同じベクトルで動かす」（N725-10）を守る。
 * 動く頂点が 1 つであれば崩れる形状が無いため、座標の格子に揃える。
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
 * 保存範囲 [-180, 180) の外の表記で記録された頂点の実体が、同じ場所に戻っただけかを判定する。
 * 読み込んだ記録の経度 180 などが該当する。保存する実体は必ず範囲 [-180, 180) に収めるため、
 * ビット単位の比較では同じ場所であっても常に「動いた」と判定される。
 * 範囲内の実体は収めても値が変わらないため、ビット単位の比較で足りる。
 */
function returnedToOwnPlace(before: WorldCoordinate, stored: WorldCoordinate): boolean {
  return !isRepresentativeRing([before]) && samePointAcrossSeam(before, stored);
}

/**
 * 保存する頂点の実体が、動かす前と同じ点かを判定する。読み込んだ記録のように座標の格子の外にある
 * 実体が格子に揃うだけの差も、同じ点とみなす。この判定は、ドラッグ全体で何も変化が無かったかを
 * 調べるときにのみ使う。一部でも動いたドラッグで頂点ごとに使うと、格子の間隔より細かい差しかない
 * 頂点だけが元の位置に残り、一緒に動く形状が崩れる（{@link alignsRigidly}）。
 */
function staysInPlace(before: Vertex | undefined, stored: Vertex): boolean {
  return before !== undefined && samePointAcrossSeam(before.coordinate, stored.coordinate);
}

/**
 * 確定する提案の材料を組み立てる。頂点の実体はここで経度を範囲 [-180, 180) に収め、
 * 座標の格子に揃える（{@link storedBody}）。
 */
function storedSnapshot(input: Parameters<typeof buildSnapshot>[0], align = true): FeatureSnapshot {
  return buildSnapshot({ ...input, vertices: input.vertices.map((v) => storedBody(v, align)) });
}

/**
 * 頂点および地物の移動の提案を組み立てる。押下時に予約した新しい番号（`reservations`。
 * 旧番号から新番号への対応）のうち、保存する座標が動かす前の座標から変わった頂点だけを新しい番号の
 * 実体にし、その対応を提案に含める（頂点不変化）。動いていない頂点（差分がゼロ、
 * 吸着で元の点に戻ったなど）は旧番号のままにし、予約は破棄する。
 * 吸着が成立した主頂点（`sharePair.dragged`）は吸着先の番号へ付け替わる既存の経路を優先し、
 * 新しい番号は使わない。地物の記録は旧番号のまま渡し、付け替えは確定側の処理が全履歴に対して行う。
 * 同じ場所に戻って経度の表記だけが変わる移動（経度 180 から -180）も動いていないものとみなし、
 * 記録の実体をそのまま渡す（{@link returnedToOwnPlace}）。
 *
 * 運ぶ頂点が 1 つも動いておらず、吸着による共有も無ければ、空のスナップショットを返す。
 * `confirmRelease` はこれを「何もしない」として扱う（B544）。
 * 頂点から外れた場所で押して元の場所で離した場合に、元に戻す履歴の 1 手や歴史の錨を
 * 作らないためである。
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
 * 確定する編集セッションのリリースに対して、変更後の完全な状態を表す {@link FeatureSnapshot} を
 * 構築する。移動または追加される頂点は、セッションの `target` によって次のように決まる。
 *
 * - VertexMove: ドラッグされた単一の頂点を最終の `preview` 位置へ移動する（FR-88）。
 * - FeatureMove: 地物の全頂点をドラッグの移動量だけ平行移動する（FR-88 平行移動）。
 * - EdgeAdd: 押下された辺上の最終の `preview` 位置に新しい頂点を挿入し（FR-87）、
 *   ドメインの追加処理によって地物の ID リストを書き換える。
 *
 * 移動の場合は地物記録（ID や構造）を変更せず、頂点の実体のみが新しい座標を持つ。
 * 辺への頂点追加の場合は、地物記録の ID リストに新しい頂点が加わる。
 * その時刻において地物・頂点・辺を解決できない場合（データが古い場合）、または移動後にすべての
 * 頂点が元の位置から動かない場合は空のスナップショットを返す。
 * `confirmRelease` はこれを「何もしない」として扱う。不完全な編集を避ける片落とし禁止の原則に従う
 * （教訓 5.18 / B544）。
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
    // FR-80: 主頂点は最終のプレビュー位置（エッジ滑り・吸着後）に着地し、連動する他の頂点はすべて
    // 同じベクトルで移動する。1 つのスナップショットにまとめるため、整合性検証と元に戻す操作の
    // 単位はどちらも 1 つになる（FR-80「単一の編集操作として扱う」）。
    // ベクトルの計算はドメイン層の単一の真実源（`moveDraggedVertexSet`）を使い、
    // `active-feature-handles` 内のプレビュー用ストアと共有する。
    // これにより、ドラッグ中に利用者が確認した形がそのまま確定される（教訓 5.29）。
    const moved = moveDraggedVertexSet(
      session.target.vertexId,
      session.companionVertexIds,
      store,
      session.preview,
    );
    if (moved === undefined) return buildSnapshot({ vertices: [] });
    // 受け入れ基準12 / FR-31: リリース時まで維持された吸着を共有ペアとして渡し、
    // 適用処理でドラッグした頂点を吸着先の頂点に統合する。
    // これが U24 から U11 への唯一の受け渡し経路であり、`decideSharePairAtRelease` は失効した候補を
    // 除外する。共有ペアの対象は主頂点のみとする。連動する頂点は吸着しないため（アダプターの
    // applyMove を参照）、複数頂点のドラッグでも共有されるのは掴んだ頂点だけである。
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
    // 押下された辺の上に新しい頂点を追加する（FR-87）。構造上の ID リストへの挿入はドメイン層の
    // 単一の真実源である addVertexToLine / addVertexToLeafRing を使う（教訓 5.30）。
    // これらは辺ハンドルの追加処理と共通であり、地物の頂点またはリングの ID リストを書き換えて、
    // 辺の両端点の間に `newVertexId` を配置する。新しい頂点の実体はドラッグの最終 `preview` 位置に
    // 作成する。これにより、確定されるスナップショットには書き換え済みの地物記録と、
    // U13 のポートが統合する新座標の両方が含まれる（FR-59 一体編集）。
    // 辺が古くて両端点が隣接しなくなっている場合や、末端地物が指定されたリングを持たない場合は
    // undefined が返るため、不完全な挿入を防ぐ目的で空のスナップショットを返す（片落とし禁止、
    // 教訓 5.18）。点情報は辺を持たない。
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
    // 増分 8A の手直し（反証 重 2）: 頂点を追加した辺を隣の地物と共有している場合、
    // 隣のリングにも同じ頂点を挿入する（処理は `applyEditProposal` が行う）。
    // そのため「どの辺にどの頂点を追加したか」の情報を渡す。
    // クリックによる追加（N-06）もドラッグによる追加（FR-87）も同じ経路を通る。
    // 座標の格子の外にある吸着先の実体に一致させる場合は格子へ揃えない。
    // 作成中の形は吸着先の実体の座標のままであり、確定時も同じ位置に着地させるためである。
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
 * 末端地物の頂点が属するリング ID を返す純粋関数。U24 の {@link DragSession} の対象特定やエッジ
 * 滑りの包含判定に使う。`time` 時点で地物を解決し、`vertexId` を参照する最初のリングを返す。
 * 点情報・線情報の頂点、または地物を解決できない場合は undefined を返す。
 * ディスパッチャーの `ringIdForVertex` 依存やエッジ滑りの各クエリが同じリングを参照できるように
 * 共有している（単一真実源）。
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
 * 確定の検査（A5）が参照する「動かす前のリング」を組み立てる（増分 3 の手直し 2 回目）。
 *
 * 理由: 移動量だけを見る検査では、1 回の移動が 180 度未満であっても、移動先が隣の頂点から 180 度
 * 以上離れる形状を通してしまう。実測では、160 度の移動で経度差 211.8 度の辺が生成され、
 * そのまま保存された。移動後の辺そのものを `introducedLongEdgeStartIndexes`（確定手続きにおける長い
 * 辺の検査と同じ関数）で検証するには、動かす前の頂点列が必要になる。
 *
 * 経度は連続した値で返す。画面に表示されている並びは、経度を連続した値に直した列である。
 * 検査は隣り合う頂点を短い向きでつないで測るが、ちょうど 180 度の辺の向きは渡された値の向きで
 * 決まるため、画面と同じ向きの列を渡す。
 *
 * 地物全体を動かすときは空配列を返す。すべての頂点が同じだけ動くため、どの辺の長さも変わらず検証の
 * 意味が無い。辺を持たない点情報も空配列を返す。
 *
 * 集約地物を動かすときは、外部と共有する頂点が動かないため辺が伸びる。
 * 動く頂点と動かない頂点が混在するリングのみを返す。全頂点が動くリングは長さが変わらないため
 * 検証しない。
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
    // 経度を連続した値に直す処理は前の頂点からの差分を足し直すため、末尾の桁に丸め誤差が生じる。
    // 保存されている頂点の実体を、同じ周回にある ±360° ずらした値に置き換える（周回が同じなら元の
    // 値のまま）。検査が記録と同じ値で辺を測れるようにするためである（B148 の審査）。
    const unwrapped = closed ? unwrapRingClosed(coordinates) : unwrapRing(coordinates);
    const continuous = unwrapped.map((u, i) =>
      createCoordinate(anchorLonToRef(coordinates[i]!.lon, u.lon), coordinates[i]!.lat),
    );
    // 動く頂点が 1 つも無いリングは、このドラッグでは形状が変わらない（教訓 5.18: 長さで決める）。
    // 1 点の輪は世界を一周する円で、どこへ動かしても円のままなので、移動量で断らないように渡す。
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

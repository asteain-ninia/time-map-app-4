// ポインターの操作（{@link PointerDispatcher}）を、ドラッグの処理（`drag-session.ts` の純粋な
// 関数）につなぐ。
//
// - 押す: `beginDrag`。頂点なら移動、選んでいる地物なら全体の移動、辺の中点なら頂点の追加。
// - 動かす: `updateDrag`。必要な関数が渡されていれば、エッジ滑りと吸着も計算する。
// - 離す: ドラッグなら `confirmRelease` で確定する。クリックは、辺の中点を除いて何もしない。
// - 中断: `discardDrag`。
//
// ここは順序だけを決める。座標の変換・近傍の検索・記録の組み立ては、全部外から受け取る。

import {
  EDIT_TOOL,
  beginDrag,
  constrainSetSlide,
  constrainSlide,
  decideSnap,
  discardDrag,
  RELEASE_OUTCOME,
  movingVertexIds,
  prepareRelease,
  runReleaseProcess,
  setDeltaAdmitsSnap,
  updateDrag,
  type BoundaryEdge,
  type CandidateTerminal,
  type DragSession,
  type DragTarget,
  type EditTool,
  type FeatureSnapshot,
  type MovingRing,
  type MovingVertexConstraint,
  type ParentContainment,
  type ReleaseOutcome,
  type ReleaseProcess,
  type SlideResult,
  type SnapCandidate,
  type SnapDecision,
  type WorldToScreen,
} from '../../domain/editing';
import {
  HIT_KIND,
  companionVertexIdsFor,
  type HitResult,
  type SelectionState,
} from '../../domain/selection';
import type { WorldCoordinate } from '../../domain/coordinate';
import { PROCESS_STATUS, type EditProposal, type ProcessResult } from '../../domain/consistency';
import type { TimePoint } from '../../domain/time/time-point';
import type { FeatureId, RingId, VertexId } from '../../domain/ids';
import type { ScreenPoint } from '../../render';
import type { EditSessionPort } from './ports';
import { touchedBoundaries } from './slide-highlight';

/**
 * 確定の処理をツールごとに選ぶ型。まとめると、「元に戻す」に出る操作の名前が
 * 1 つになってしまう。
 */
export interface ReleaseProcessByTool<S> {
  readonly ports?: undefined;
  readonly runProcess?: undefined;
  /**
   * 結果は 1 度だけ `onFinished` へ渡す。計算の途中で描画に譲ると、離した後の別の回で呼ばれる。
   * 中止したときと、前提が変わったときは `undefined`。
   */
  readonly startProcessFor: (
    tool: EditTool,
  ) => (
    proposal: EditProposal<FeatureSnapshot>,
    onFinished: (result: ProcessResult<S> | undefined) => void,
  ) => void;
}

export interface SlideSnapNeighbours {
  /** ドラッグの前に頂点があった位置（辺に足す頂点は辺の中点）。押した点と同じ周の経度。`SlideInput` の `origin` に渡す。 */
  readonly origin?: WorldCoordinate;
  /** 近傍の末端地物の境界辺。`constrainSlide` の衝突判定に使う。 */
  readonly edges: readonly BoundaryEdge[];
  /** 近傍の末端地物のポリゴン。t=0 および端点での包含チェックに使う。 */
  readonly candidates: readonly CandidateTerminal[];
  /** ドラッグ中の頂点と共有できる近傍の頂点。`decideSnap` に使う。 */
  readonly snapCandidates: readonly SnapCandidate[];
  /**
   * 穴か飛び地の頂点が、親の輪郭から出ないための制約（FR-89）。ふつうの外周・線・点では
   * 省略する。
   */
  readonly containment?: ParentContainment;
  /** つかんだリングだけではこれらの親側の制約がすべてそろわなかったことを示す印。 */
  readonly checkSharedParentSnap?: true;
  /** 一緒に動くほかの頂点の、元の位置と、それぞれの障害物。1 つの頂点だけを動かすときは省略する。 */
  readonly movingSet?: {
    readonly primaryFrom: WorldCoordinate;
    readonly companions: readonly MovingVertexConstraint[];
  };
}

/**
 * 外から受け取る関数。
 *
 * 確定の処理は、1 つだけ渡す形（{@link ReleaseProcess}）と、ツールごとに選ぶ
 * 形（{@link ReleaseProcessByTool}）がある。本番はツールごと。
 */
export type EditSessionAdapterDeps<S> = (ReleaseProcess<S> | ReleaseProcessByTool<S>) & {
  /** 画面の座標を世界の座標に直す。 */
  readonly screenToWorld: (point: ScreenPoint) => WorldCoordinate;
  /** 末端地物の頂点が属するリング。それ以外の頂点では undefined。 */
  readonly ringIdForVertex?: (hit: Extract<HitResult, { kind: typeof HIT_KIND.Vertex }>) => RingId | undefined;
  /**
   * 新しい頂点の ID を採番する。追加や分割のツールと同じ採番器を渡すので、保存済みの
   * ID とぶつからない。
   *
   * 辺への追加では、押したときに予約した ID をそのまま挿入する。渡されなければ、辺を押しても
   * 始めない。移動では、動く頂点ごとの新しい ID を予約する。渡されなければ、同じ ID のまま動く。
   */
  readonly nextVertexId?: () => VertexId;
  /**
   * 地物を動かすときに動く頂点の一覧。押したときに読み、新しい ID の予約に使う。集約地物では、
   * 下位の末端地物の頂点のうち、外と共有していないもの。渡されなければ予約しない。
   */
  readonly featureVertexIds?: (featureId: FeatureId) => readonly VertexId[];
  /** 地物の上を押したときに、全体の移動を始めてよいか。渡されないか false なら、選択だけになる。 */
  readonly featureMoveAllowed?: (
    hit: Extract<HitResult, { kind: typeof HIT_KIND.FeatureBody }>,
  ) => boolean;
  /**
   * いまの頂点の選択（FR-80）。選んだ頂点の 1 つを掴むと、残りも一緒に動く
   * （{@link companionVertexIdsFor}）。渡されなければ、掴んだ頂点だけを動かす。
   */
  readonly vertexSelection?: () => SelectionState;
  /** 編集を確定する歴史の錨の歴上点（FR-59）。 */
  readonly anchorTime: () => TimePoint;
  /** 確定時の検証に使う現在のドメイン状態。 */
  readonly currentState: () => S;
  /** 確定に渡す、変更後の記録を作る。最後の位置と、続いている吸着を反映する。 */
  readonly buildSnapshot: (session: DragSession) => FeatureSnapshot;
  /**
   * 動かす前のリング（連続した経度）。確定の検査が使う。渡されなければ、動いた量だけの粗い
   * 判定になる。
   */
  readonly movingRings?: ((session: DragSession) => readonly MovingRing[]) | undefined;
  /**
   * 確定の結果を受け取る。ドラッグが始まらなかったときと、クリックで何もしなかったときは
   * 呼ばない。
   *
   * `tool` は、重なりで止まった提案を、同じツールの処理で適用するために渡す。`session` は確定に
   * 渡した最後の状態。何も変わらなかった結果には地物が入らないので、どの地物だったかをここから
   * 読む。
   */
  readonly onReleased: (outcome: ReleaseOutcome<S>, tool: EditTool, session: DragSession) => void;
  /**
   * ドラッグの途中の状態を知らせる（終わりは `null`）。動いている形を描くために使う。
   * 確定した記録ではない。
   */
  readonly onPreview?: (session: DragSession | null) => void;
  /**
   * 辺の中点の印をクリックしたときに、頂点を足す座標。undefined を返すと何もしない。
   * 渡されなければ、クリックでは足さない。
   */
  readonly edgeClickPoint?: (session: DragSession) => WorldCoordinate | undefined;

  // --- エッジ滑りと吸着 ---
  // 下の 3 つが全部渡されたときだけ計算する。欠けていれば、位置の更新だけをする。

  /** 世界の座標を画面の座標（px）に直す。 */
  readonly worldToScreen?: WorldToScreen;
  /** 吸着の半径（px）。0 以下なら吸着しない。 */
  readonly snapDistancePx?: () => number;
  readonly suppressedSnapTargets?: (id: VertexId, position: WorldCoordinate, radius: number, project: WorldToScreen) => readonly VertexId[];
  /**
   * 共有を解除した直後の、吸着の抑止。ドラッグの開始と終了を知らせる。途中で離れて外れた抑止は、
   * 確定したときだけ外したままにし、それ以外は元に戻す。
   */
  readonly snapSuppressionDrag?: {
    readonly begin: () => void;
    readonly settle: (committed: boolean) => void;
  };
  /** いまの位置の近くにある辺・末端地物・頂点。掴んだ頂点があるときだけ、移動のたびに呼ぶ。 */
  readonly neighboursAt?: (preview: WorldCoordinate, session: DragSession) => SlideSnapNeighbours;
};

/** いま動いている全部の頂点の位置。一緒に動く頂点は、主頂点と同じ量だけ動く（FR-80）。 */
function movingPositions(
  primary: WorldCoordinate,
  movingSet: SlideSnapNeighbours['movingSet'],
): readonly WorldCoordinate[] {
  if (movingSet === undefined) return [primary];
  const dLon = primary.lon - movingSet.primaryFrom.lon;
  const dLat = primary.lat - movingSet.primaryFrom.lat;
  return [primary, ...movingSet.companions.map((c) => ({ lon: c.from.lon + dLon, lat: c.from.lat + dLat }))];
}

/** 組み立てた提案を、`deps` で指定された方法で確定処理へ渡す。 */
function startRelease<S>(
  deps: EditSessionAdapterDeps<S>,
  tool: EditTool,
  proposal: EditProposal<FeatureSnapshot>,
  onFinished: (result: ProcessResult<S> | undefined) => void,
): void {
  if ('startProcessFor' in deps) deps.startProcessFor(tool)(proposal, onFinished);
  else onFinished(runReleaseProcess(deps, deps.currentState(), proposal));
}

/**
 * ドラッグを処理する {@link EditSessionPort} を作る。進行中のドラッグは 1 つだけ持ち、
 * 終わる経路の全部で捨てる。
 */
export function createEditSessionPort<S>(deps: EditSessionAdapterDeps<S>): EditSessionPort {
  // 進行中のドラッグ（無ければ null）。
  let session: DragSession | null = null;
  // ボタンを離して、確定の計算を待っているドラッグ。待つ間は `session` と同じもの。
  let confirming: DragSession | null = null;
  // 吸着の抑止へ開始を知らせたか。終了を 1 回だけ知らせるために持つ。
  let suppressionDragActive = false;
  function settleSuppression(committed: boolean): void {
    if (!suppressionDragActive) return;
    suppressionDragActive = false;
    deps.snapSuppressionDrag?.settle(committed);
  }
  function outcomeCommitted(outcome: ReleaseOutcome<S> | undefined): boolean {
    return outcome?.kind === RELEASE_OUTCOME.Processed &&
      outcome.result.status === PROCESS_STATUS.Committed;
  }

  function notifyPreview(): void {
    deps.onPreview?.(session);
  }

  /**
   * 動く頂点ごとに新しい ID を予約し、旧 ID からの対応を返す。採番できないか、動く頂点が無ければ
   * undefined。同じ ID が重なって渡されても、予約は 1 つだけ作る。
   */
  function reserveMovedVertexIds(
    vertexIds: Iterable<VertexId>,
  ): ReadonlyMap<VertexId, VertexId> | undefined {
    if (deps.nextVertexId === undefined) return undefined;
    const renames = new Map<VertexId, VertexId>();
    for (const id of vertexIds) {
      if (!renames.has(id)) renames.set(id, deps.nextVertexId());
    }
    return renames.size === 0 ? undefined : renames;
  }

  function targetFromHit(hit: HitResult): DragTarget | null {
    if (hit.kind === HIT_KIND.Vertex) {
      const ringId = deps.ringIdForVertex?.(hit);
      // 選んでいる頂点を掴んだら、選んだ頂点を全部一緒に動かす（FR-80）。
      const selection = deps.vertexSelection?.();
      const companionVertexIds =
        selection === undefined
          ? undefined
          : companionVertexIdsFor(selection, hit.featureId, hit.vertexId);
      const movedVertexRenames = reserveMovedVertexIds([
        hit.vertexId,
        ...(companionVertexIds ?? []),
      ]);
      return {
        tool: EDIT_TOOL.VertexMove,
        featureId: hit.featureId,
        vertexId: hit.vertexId,
        ...(ringId !== undefined ? { ringId } : {}),
        ...(companionVertexIds !== undefined ? { companionVertexIds } : {}),
        ...(movedVertexRenames !== undefined ? { movedVertexRenames } : {}),
      };
    }
    if (hit.kind === HIT_KIND.FeatureBody) {
      if (deps.featureMoveAllowed?.(hit) === true) {
        const movedVertexRenames = reserveMovedVertexIds(
          deps.featureVertexIds?.(hit.featureId) ?? [],
        );
        return {
          tool: EDIT_TOOL.FeatureMove,
          featureId: hit.featureId,
          ...(movedVertexRenames !== undefined ? { movedVertexRenames } : {}),
        };
      }
      return null;
    }
    if (hit.kind === HIT_KIND.Edge) {
      // 新しい頂点の ID を予約する。確定でも同じ ID を挿入するので、ドラッグ中はふつうの頂点と
      // 同じように吸着と共有化ができる。
      if (deps.nextVertexId === undefined) return null;
      const newVertexId = deps.nextVertexId();
      return {
        tool: EDIT_TOOL.EdgeAdd,
        featureId: hit.featureId,
        startVertexId: hit.startVertexId,
        endVertexId: hit.endVertexId,
        newVertexId,
        ...(hit.ringId !== undefined ? { ringId: hit.ringId } : {}),
      };
    }
    return null;
  }

  /**
   * 1 フレーム分の、エッジ滑りと吸着を計算する（FR-28・FR-31・FR-89）。
   * 頂点を掴んでいるときだけで、地物全体の移動では位置の更新だけをする。
   *
   * 複数の頂点を動かすときは、掴んだ頂点が方向を決め、全部を同じベクトルで動かす。ほかの頂点が
   * 障害物に当たるときは、ベクトルの長さだけを縮める（{@link constrainSetSlide}）。
   * 頂点ごとに滑らせると、選んだ形が歪む。
   *
   * もう FR-28・FR-89 に反している頂点は、計算から除く。止めると、壊れた地物を動かして
   * 直せなくなる。すり抜けた重なりは、確定のときの検査で見つける。
   */
  function applyMove(live: DragSession, preview: WorldCoordinate): DragSession {
    const canSlideSnap =
      deps.neighboursAt !== undefined &&
      deps.worldToScreen !== undefined &&
      deps.snapDistancePx !== undefined &&
      live.draggedVertexId !== undefined;

    if (!canSlideSnap) {
      // 各フレームの軽量なプレビュー更新のみを行う。共有状態は変更しない。
      return updateDrag(live, { preview });
    }

    const neighbours = deps.neighboursAt!(preview, live);
    const movingSet = neighbours.movingSet;
    const slideInput = {
      start: live.start,
      ...(neighbours.origin !== undefined ? { origin: neighbours.origin } : {}),
      target: preview,
      edges: neighbours.edges,
      candidates: neighbours.candidates,
      ...(neighbours.containment !== undefined ? { containment: neighbours.containment } : {}),
    };
    // エッジ滑り。一緒に動く頂点があれば、全体の移動量も縮める。
    const slid: SlideResult =
      movingSet === undefined || movingSet.companions.length === 0
        ? constrainSlide(slideInput)
        : constrainSetSlide({
            ...slideInput,
            primaryFrom: movingSet.primaryFrom,
            companions: movingSet.companions,
          });
    // 縮めた後の位置で吸着を調べる。縮める前の位置で調べると、どの頂点も居ない点で 2 つの頂点が
    // 共有されてしまう。一緒に動く頂点は候補から外す（吸着すると、選んだ形がつぶれる）。
    const radius = deps.snapDistancePx!();
    const suppressed = deps.suppressedSnapTargets?.(live.draggedVertexId!, slid.position, radius, deps.worldToScreen!) ?? [];
    const moving = movingVertexIds(live);
    let snap: SnapDecision | null = decideSnap({
      draggedPosition: slid.position,
      candidates: neighbours.snapCandidates,
      snapDistancePx: radius,
      toScreen: deps.worldToScreen!,
      exclude: suppressed.length === 0 ? moving : new Set([...moving, ...suppressed]),
    });

    // 吸着すると、離したときに掴んだ頂点が吸着先へ移る。一緒に動く頂点も同じだけ動かさないと形が
    // 歪むので、その移動量で障害物に当たらないかを調べ直す。
    // - どの頂点も当たらなければ、吸着先の位置で描く。
    // - 1 つでも当たれば、吸着をやめて、縮めた位置に留める。1 つの頂点だけのときも、吸着先の位置で
    //   描く（離した瞬間に位置が飛ばないように）。
    let previewOut = slid.position;
    if (snap !== null) {
      const snapVertexId = snap.vertexId;
      const snapTarget = neighbours.snapCandidates.find((c) => c.vertexId === snapVertexId);
      if (snapTarget !== undefined) {
        const admitted =
          movingSet === undefined ||
          movingSet.companions.length === 0 ||
          setDeltaAdmitsSnap(movingSet.primaryFrom, snapTarget.position, movingSet.companions, slid.position.lon - live.start.lon);
        // 吸着で親の輪郭を越えないよう、吸着先の位置でも調べる。
        let parentAdmits = true;
        if (admitted && neighbours.checkSharedParentSnap === true) {
          const atSnap = deps.neighboursAt!(snapTarget.position, live);
          const checked = constrainSlide({
            start: live.start,
            ...(atSnap.origin === undefined ? {} : { origin: atSnap.origin }),
            target: snapTarget.position,
            edges: atSnap.edges,
            candidates: atSnap.candidates,
            ...(atSnap.containment === undefined ? {} : { containment: atSnap.containment }),
          });
          parentAdmits = checked.position.lon === snapTarget.position.lon && checked.position.lat === snapTarget.position.lat;
        }
        if (admitted && parentAdmits) {
          previewOut = snapTarget.position; // 剛体を維持し、随伴頂点を d_snap で移動させ、主頂点を吸着先へ結合する。
        } else {
          snap = null; // 拘束を優先し、集合全体を妥当に移動できない吸着を破棄する。
        }
      }
    }
    return updateDrag(live, {
      preview: previewOut,
      slide: { boundaries: touchedBoundaries(slid.boundaries, movingPositions(previewOut, movingSet)), collided: slid.collided },
      snap,
    });
  }

  /** ドラッグを終えて、途中の表示を消す。確定しなかったときは、吸着の抑止を元に戻す。 */
  function endSession(committed: boolean): void {
    session = discardDrag();
    confirming = null;
    settleSuppression(committed);
    notifyPreview();
  }

  /**
   * 確定する。計算の途中で描画に譲るので、その間は動かした先の形を描いたままにする。途中の表示を
   * 消してから結果を渡すと、確定した形が次のフレームに出る。`undefined`（中止か、
   * 前提が変わった）なら元の形に戻る。
   */
  function confirm(released: DragSession, forceChanged: boolean): void {
    const tool = released.target.tool;
    session = released;
    const settle = (outcome: ReleaseOutcome<S> | undefined): void => {
      if (session !== released) return; // 計算中に取り消されたドラッグの結果は受け取らない。
      endSession(outcomeCommitted(outcome));
      if (outcome !== undefined) deps.onReleased(outcome, tool, released);
    };
    const rings = deps.movingRings?.(released);
    const { proposal, settled } = prepareRelease({
      session: released,
      anchorTime: deps.anchorTime(),
      snapshot: deps.buildSnapshot(released),
      forceChanged,
      ...(rings === undefined ? {} : { movingRings: rings }),
    });
    if (settled !== undefined) {
      settle(settled);
      return;
    }
    confirming = released;
    startRelease(deps, tool, proposal, (result) => {
      settle(result === undefined ? undefined : { kind: RELEASE_OUTCOME.Processed, result, proposal });
    });
    if (confirming === released) notifyPreview(); // 計算が描画に制御を譲ったため、離した位置の形を表示したままにする。
  }

  return {
    begin(hit: HitResult, point: ScreenPoint): boolean {
      if (confirming !== null) return false; // 前のドラッグを確定する計算がまだ終わっていない。
      settleSuppression(false); // 前のドラッグが残っていたら、未確定のまま終了する。
      const target = targetFromHit(hit);
      if (target === null) {
        session = null;
        return false;
      }
      session = beginDrag(target, deps.screenToWorld(point));
      if (session.draggedVertexId !== undefined && deps.snapSuppressionDrag !== undefined) {
        deps.snapSuppressionDrag.begin();
        suppressionDragActive = true;
      }
      notifyPreview(); // 押下位置で一時的なプレビューを開始する。
      return true;
    },

    update(point: ScreenPoint): void {
      if (session === null || confirming !== null) return; // 有効なセッションがない（選択のみの押下）。
      session = applyMove(session, deps.screenToWorld(point));
      notifyPreview(); // このフレームで形状をカーソルに追従させる。
    },

    release(point: ScreenPoint, wasDrag: boolean): void {
      if (session === null || confirming !== null) return;
      // クリックでは確定しない。小さなぶれが編集として残るのを防ぐ。
      if (!wasDrag) {
        // 辺の中点の印のクリックは、頂点の追加になる。押した点が中点と同じでも、変更として扱う。
        const at =
          session.target.tool === EDIT_TOOL.EdgeAdd
            ? deps.edgeClickPoint?.(session)
            : undefined;
        if (at !== undefined) {
          confirm(updateDrag(session, { preview: at }), true);
          return;
        }
        endSession(false); // 全経路で破棄し、クリックでは何も確定しない。
        return;
      }
      // 最後の位置も、エッジ滑りと吸着を通してから確定する。
      confirm(applyMove(session, deps.screenToWorld(point)), false);
    },

    cancel(): void {
      endSession(false); // 一時的な状態を破棄し、確定処理は実行しない。
    },
  };
}

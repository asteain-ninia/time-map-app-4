// 穴と飛び地を、追加・削除するツールの状態を持つ hook。形の計算と検査は domain に任せ、
// 確定までは記録を変えない。
//
// 追加でも削除でも、対象の面を選ぶクリックを、輪を描く・輪を選ぶクリックと分ける（理由は
// {@link UseRingEditToolActions.handleClick}）。やめる経路は、どれも `discard` を通る。

import { useCallback, useMemo, useState } from 'react';

import type { WorldCoordinate } from '../../domain/coordinate';
import type { GridSpacingDeg } from '../../domain/basemap/grid';
import { POINT_LOCATION } from '../../domain/geometry/index';
import { ADD_TOOL_KIND, resolveSnap, type AddToolKind } from '../../domain/add/index';
import {
  PROCESS_STATUS,
  type EditProposal,
  type ProcessResult,
} from '../../domain/consistency/index';
import type { LeafFeature } from '../../domain/feature';
import { FEATURE_KIND, referencedVertexIds } from '../../domain/feature';
import type { FeatureId, VertexId } from '../../domain/ids';
import { RING_KIND, type Ring, type RingKind, type Shape } from '../../domain/ring';
import type { TimePoint } from '../../domain/time/time-point';
import type { VertexStore } from '../../domain/vertex';
import type { FeatureSnapshot, ReleaseOutcome } from '../../domain/editing/index';
import { EDIT_REFUSAL, RELEASE_OUTCOME } from '../../domain/editing/index';
import { circlingProblem, firstPointWithin, VERTEX_REUSE } from '../../domain/world-ring/circling-draft';
import { readOutlinePress } from '../../domain/world-ring/pole-press';
import { resolveWorldArea } from '../../domain/world-ring/recorded-shape';
import { locateInWorldArea } from '../../domain/world-ring/world-ring';
import {
  RING_COMMAND_STATUS,
  RING_DELETE_OUTCOME,
  MIN_RING_VERTICES,
  addDraftedRing,
  canConfirm as canConfirmDraft,
  circleRing,
  clearPreview as clearDraftPreview,
  ringEncloses,
  deleteHoleRing,
  deleteOuterSea,
  deleteTerritoryRing,
  outerCoastlines,
  flipRingSide,
  placeFirstVertex,
  parentDepthOf,
  placeVertex,
  besideFirst,
  pressFirst,
  readRingCircling,
  resetDraft,
  ringDraftBreak,
  ringPlacementAt,
  setGridSnap,
  snapshotForDeletedFeature,
  snapshotForLeaf,
  startDraft,
  undoVertex,
  updatePreview,
  vertexReuse,
  RING_ADD_MODE,
  RING_REJECT,
  UNDO_RESULT,
  type RingAddDraft,
  type RingCommandResult,
  type RingDraftBreak,
  type RingDeleteOutcome,
  type RingIdPorts,
  type RingPreviewSnap,
  type RingRejectKind,
  type RingVertexShare,
} from '../../domain/ring-edit/index';

import { ADD_STRINGS } from '../add/strings';
import type { AddProximityCandidate } from '../add/useAddTool';

import { RING_BREAK, ringBreakOf } from '../ring-hierarchy-gate';

import { RING_EDIT_STRINGS, RING_REJECT_MESSAGES } from './strings';

import type { ResolveFeature, ResolveVertexStore, ResolveAnchorTime } from '../shell/tool-ports';

/**
 * 確定の手続きを始める。頂点のドラッグの確定と同じバインディングを使う。長い計算は描画に処理を
 * 譲りながら進むので、結果は後から届くことがある。取りやめたときと、計算中に前提が変わったときは
 * `undefined` を渡す。
 */
export type StartRingEditProcess<S> = (
  snapshot: FeatureSnapshot,
  anchorTime: TimePoint,
  onFinished: (outcome: ReleaseOutcome<S> | undefined) => void,
) => void;

/** 確認を待っている、輪の削除。 */
export interface PendingRingDelete {
  readonly ringKind: RingKind;
  /** 海を消すときに無くなる、世界を一周する海岸線の数。ほかの削除では 0。 */
  readonly coastlines: number;
  /** 最後の外周か（真なら、この年からこの地物そのものが消える）。 */
  readonly lastTerritory: boolean;
  /** 「はい」と答えたときに確定へ流す写し。 */
  readonly snapshot: FeatureSnapshot;
}

/** 追加か削除か。 */
export const RING_EDIT_SUBMODE = {
  Add: 'add',
  Delete: 'delete',
} as const;

export type RingEditSubMode = (typeof RING_EDIT_SUBMODE)[keyof typeof RING_EDIT_SUBMODE];

/** 今の段。 */
export const RING_EDIT_FLOW = {
  Idle: 'idle',
  /** 面を選ぶのを待っている。 */
  SelectingTarget: 'selecting-target',
  /** 面を選び、輪を描いている。 */
  Drafting: 'drafting',
  /** 面を選び、消す輪を押すのを待っている。 */
  Deleting: 'deleting',
  /**
   * 重なりの解決を待っている。点の行き先は、解決の画面で決まる。閉じると、ホストがツールを
   * 再開する。
   */
  ConflictPaused: 'conflict-paused',
} as const;

export type RingEditFlow = (typeof RING_EDIT_FLOW)[keyof typeof RING_EDIT_FLOW];

export interface UseRingEditToolOptions<S> {
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  readonly anchorTime: ResolveAnchorTime;
  readonly ids: RingIdPorts;
  /** グリッドの間隔。［面を追加］と同じ設定。 */
  readonly gridSpacing: GridSpacingDeg;
  /**
   * 近くにある既存の頂点。無ければ null。［面を追加］と同じ関数で、吸着のオン・オフと
   * 距離もそちらが決める。渡さなければ吸着しない。`exclude` は候補から外す
   * 頂点（{@link snapCandidateAt}）。
   */
  readonly resolveProximity?:
    | ((raw: WorldCoordinate, tool: AddToolKind, exclude?: ReadonlySet<VertexId>) => AddProximityCandidate | null)
    | undefined;
  readonly startProcess: StartRingEditProcess<S>;
  /** 確定した。`endsJoined` は、左右の端まで描いた輪を、一周の輪に書き直したか。 */
  readonly onCommitted: (result: ProcessResult<S>, snapshot: FeatureSnapshot, endsJoined: boolean) => void;
  /**
   * 重なりが見つかった。`resume` は、解決をやめたときに呼ぶ関数で、点を残したまま、
   * 確定を押す前へ戻る。
   */
  readonly onConflicts?:
    | ((
        result: ProcessResult<S>,
        proposal: EditProposal<FeatureSnapshot>,
        drawnShape: boolean,
        resume: () => void,
        endsJoined: boolean,
      ) => void)
    | undefined;
  /** 選んだ対象を、画面の選択にもする。末端の地物だと確かめた後にだけ呼ぶ。 */
  readonly onTargetSelected?: ((featureId: FeatureId) => void) | undefined;
  /** やめたときに、選択を元へ戻す。 */
  readonly onCancelled?: (() => void) | undefined;
}

export interface UseRingEditToolState {
  readonly flow: RingEditFlow;
  readonly subMode: RingEditSubMode;
  /** 描いている輪。面を選ぶ前と、削除のときは null。 */
  readonly draft: RingAddDraft | null;
  /** 対象の面の id。選んでいなければ null。 */
  readonly targetId: FeatureId | null;
  /**
   * グリッドに吸着するか。チェックボックスはこの値を出す。`draft` の値は、これに合わせる。
   *
   * 利用者の好みなので、確定しても、やめても、ツールを切り替えても残す。
   */
  readonly gridSnap: boolean;
  /** 段ごとの案内。 */
  readonly guide: string;
  /** 断られた理由や知らせ。無ければ null。 */
  readonly message: string | null;
  /**
   * 描いている輪が規則に反しているときの通知文・確定を押したときの拒否メッセージ・反している辺。
   * 反していなければ null。
   */
  readonly draftBreak: { readonly text: string; readonly refusal: string; readonly edges: RingDraftBreak['edges'] } | null;
  /** 確定できるか。3 点から。世界を一周する輪なら 1 点から。 */
  readonly canConfirm: boolean;
  /** 確認を待っている削除。無ければ null。 */
  readonly pendingDelete: PendingRingDelete | null;
}

export interface UseRingEditToolActions {
  /** 確認に「はい」と答えた（リングを実際に消す）。 */
  readonly confirmPendingDelete: () => void;
  /** 確認をやめた（何も起きない）。 */
  readonly cancelPendingDelete: () => void;
  /** 始める。 */
  start(): void;
  /** ツールかモードが切り替わったので、途中の状態を捨てる。 */
  resetForSwitch(): void;
  /** 追加と削除を切り替える。描きかけの輪は捨てる。 */
  toggleSubMode(): void;
  /**
   * 左クリック。`featureIdAtPoint` は、その点にある地物。使うのは対象を選ぶ段だけで、
   * 選んだ後は、選んだ面に対して点を打つか、輪を消す。飛び地は面の外に描き、穴の中は当たり
   * 判定では面に当たらないため。
   *
   * `suppressSnap` が真なら、既存の頂点に吸着しない（`Ctrl` を押している間）。グリッドには
   * 吸着する。
   *
   * `reachDeg` は、一周した輪の最初の点に戻ったとみなす近さ（度）。その中では、点を足さずに輪を
   * 閉じる。`poleReach` は、点を極とみなす、地図の端からの近さ（度）。
   */
  handleClick(
    point: WorldCoordinate,
    featureIdAtPoint: FeatureId | null,
    suppressSnap?: boolean,
    reachDeg?: number,
    poleReach?: number,
  ): void;
  /** カーソルを追う点と辺、吸着の予告を出し直す。 */
  updatePreview(point: WorldCoordinate, suppressSnap?: boolean, reachDeg?: number, poleReach?: number): void;
  /** 1〜2 点の輪を、世界を一周する輪にする。できなければ理由を出し、何も変えない。 */
  circleWorld(): void;
  /** 一周の輪郭の内側を、反対の極の側にする。 */
  flipCirclingSide(): void;
  /** カーソルを追う点と辺、吸着の予告を消す。次の {@link updatePreview} でまた出る。 */
  clearPreview(): void;
  /** 吸着の予告だけを消す（吸着の設定を変えた瞬間に呼ぶ。切ったのに予告が残らないようにする）。 */
  clearPreviewSnap(): void;
  /** 点を 1 つ戻す。点が無ければ、面を外す。 */
  undoLastVertex(): void;
  /** グリッドへの吸着を切り替える。 */
  setGridSnap(gridSnap: boolean): void;
  /** 描いた輪を確定する。 */
  confirm(): void;
  /**
   * 点をすべて捨て、面はそのままにする（Escape の 1 段階目）。1 つずつ戻すのは
   * {@link UseRingEditToolActions.undoLastVertex}。描いている輪が無ければ何もしない。
   */
  discardDraftVertices(): void;
  /** 面だけを外す（Escape の 1 段）。ツールは続ける。選択を戻すのは、呼び出し側が行う。 */
  releaseTarget(): void;
  /** 全部やめる。 */
  cancel(): void;
}

export type UseRingEditTool = UseRingEditToolState & UseRingEditToolActions;

/**
 * その点を囲む輪のうち、いちばん内側のもの。無ければ undefined。飛び地の中の穴を押せば、
 * 飛び地でなく穴を選ぶ。
 */
function ringAtPoint(shape: Shape, store: VertexStore, point: WorldCoordinate): Ring | undefined {
  let best: Ring | undefined;
  let bestDepth = -1;
  for (const ring of shape.rings) {
    if (!ringEncloses(ring, store, point)) continue;
    const depth = parentDepthOf(shape, ring);
    if (depth > bestDepth) {
      best = ring;
      bestDepth = depth;
    }
  }
  return best;
}

/** 世界を一周する海岸線の、外側の海にある点か。海岸線の上は含めない。 */
function isInOuterSea(shape: Shape, store: VertexStore, point: WorldCoordinate): boolean {
  if (outerCoastlines(shape).length === 0) return false;
  const land = resolveWorldArea(shape, store);
  return land !== undefined && locateInWorldArea(point, land) === POINT_LOCATION.Outside;
}

function rejectMessage(reason: RingRejectKind): string {
  return RING_REJECT_MESSAGES[reason];
}

/** 描いている輪の、知らせ（`text`）と、確定を押したときの断り（`refusal`）。 */
function breakTexts({ kind, closingOnly }: RingDraftBreak, mode: RingAddDraft['mode']): { text: string; refusal: string } {
  const breaks = kind === null ? RING_BREAK.Other : ringBreakOf(kind, mode === RING_ADD_MODE.Hole);
  switch (breaks) {
    case RING_BREAK.HoleLeavesOuter:
    case RING_BREAK.EnclaveLeavesHole:
    case RING_BREAK.HolesCross:
    case RING_BREAK.EnclavesCross: {
      const { breaks: now, breaksOnClosing, breakReasons, breakRemedy, breakRemedyOnClosing } = RING_EDIT_STRINGS;
      return {
        text: (closingOnly ? breaksOnClosing : now)[breaks],
        refusal: breakReasons[breaks] + (closingOnly ? breakRemedyOnClosing : breakRemedy),
      };
    }
    default: {
      // 新しい入れ子の違反で、個別の文を持たないもの。
      const text = RING_REJECT_MESSAGES['hierarchy-invalid'];
      return { text, refusal: text };
    }
  }
}

export function useRingEditTool<S>(options: UseRingEditToolOptions<S>): UseRingEditTool {
  const {
    resolveFeature,
    resolveStore,
    anchorTime,
    ids,
    gridSpacing,
    resolveProximity,
    startProcess,
    onCommitted,
    onConflicts,
    onTargetSelected,
    onCancelled,
  } = options;

  const [subMode, setSubMode] = useState<RingEditSubMode>(RING_EDIT_SUBMODE.Add);
  const [draft, setDraft] = useState<RingAddDraft | null>(null);
  // 削除のときは描いている輪が無いので、対象は別に持つ。
  const [deleteTargetId, setDeleteTargetId] = useState<FeatureId | null>(null);
  const [armed, setArmed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  /** 消す前に確認する。確認が済むまで、記録は変えない。 */
  const [pendingDelete, setPendingDelete] = useState<PendingRingDelete | null>(null);
  // グリッドに吸着するか。輪を描き直しても残す。
  const [gridSnap, setGridSnapState] = useState(false);
  // 確定の手続きへ渡して止まっているか。{@link discard} が必ず下ろす。
  const [conflictPaused, setConflictPaused] = useState(false);

  // 途中の状態を全部捨てる。`gridSnap` は残す。
  const discard = useCallback(() => {
    setDraft(resetDraft());
    setDeleteTargetId(null);
    setMessage(null);
    // 残すと、ツールを切り替えて戻ったときに、古い記録のまま確定できてしまう。
    setPendingDelete(null);
    setConflictPaused(false);
  }, []);

  /** カーソルを追う点と辺、吸着の予告を捨てる。 */
  const clearPreview = useCallback(() => {
    setDraft((d) => (d === null ? d : clearDraftPreview(d)));
  }, []);

  const clearPreviewSnap = useCallback(() => {
    setDraft((d) => (d === null || d.previewSnap === null ? d : { ...d, previewSnap: null }));
  }, []);

  const start = useCallback(() => {
    setArmed(true);
    setSubMode(RING_EDIT_SUBMODE.Add);
    discard();
  }, [discard]);

  const resetForSwitch = useCallback(() => {
    setArmed(false);
    discard();
  }, [discard]);

  const cancel = useCallback(() => {
    setArmed(false);
    discard();
    onCancelled?.();
  }, [discard, onCancelled]);

  // ここからの 2 つは Escape 用で、1 回に 1 段だけ戻る。［キャンセル］の `cancel` は、全部やめる。

  /** 1 段目: 打った頂点列だけをまとめて破棄し、対象の面は選択したままにする。 */
  const discardDraftVertices = useCallback(() => {
    setDraft((d) => (d === null || d.vertices.length === 0 ? d : startDraft(d.targetFeatureId, d.gridSnap)));
    setMessage(null);
  }, []);

  /** 2 段目: 対象の面だけを離して面選びへ戻す（道具は持ったまま）。 */
  const releaseTarget = useCallback(() => {
    setDraft(resetDraft());
    setDeleteTargetId(null);
    setMessage(null);
  }, []);

  const toggleSubMode = useCallback(() => {
    setSubMode((m) => (m === RING_EDIT_SUBMODE.Add ? RING_EDIT_SUBMODE.Delete : RING_EDIT_SUBMODE.Add));
    discard();
  }, [discard]);

  const setGridSnapAction = useCallback((next: boolean) => {
    setGridSnapState(next);
    setDraft((d) => (d === null ? d : setGridSnap(d, next)));
  }, []);

  // 押した地物を、末端の面と頂点の表にする。
  const resolveTargetLeaf = useCallback(
    (featureId: FeatureId): LeafFeature | undefined => {
      const feature = resolveFeature(featureId);
      if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
      return feature;
    },
    [resolveFeature],
  );

  // 確定の手続きへ渡す。追加と削除の両方が使う。
  const runConfirm = useCallback(
    (snapshot: FeatureSnapshot, drawnShape: boolean, endsJoined: boolean) => {
      startProcess(snapshot, anchorTime(), (outcome) => {
        // 取りやめた。理由は計算を進める側が言う。描いた輪は残す。
        if (outcome === undefined) return;
        if (outcome.kind === RELEASE_OUTCOME.Refused) {
          // 断られた理由を出し、描いた輪は残す。
          setMessage(
            outcome.reason === EDIT_REFUSAL.LongDrag
              ? RING_REJECT_MESSAGES['confirm-long-drag']
              : RING_REJECT_MESSAGES['confirm-outside-world'],
          );
          return; // 下書きは残す（直して確定し直せる）。
        }
        if (outcome.kind !== RELEASE_OUTCOME.Processed) {
          // 何も変わらなかった。
          discard();
          return;
        }
        switch (outcome.result.status) {
          case PROCESS_STATUS.Committed:
            onCommitted(outcome.result, snapshot, endsJoined);
            discard();
            return;
          case PROCESS_STATUS.ConflictsPending:
            // 重なりの解決を待つ。描いた輪は捨てない。カーソルを追う辺は消す。残すと、
            // ［確定］へ向かって地図を出た所までの辺が、解決の画面の間ずっと残る。
            clearPreview();
            setMessage(null);
            setConflictPaused(true);
            onConflicts?.(outcome.result, outcome.proposal, drawnShape, () => setConflictPaused(false), endsJoined);
            return;
          case PROCESS_STATUS.Rejected:
            setMessage(outcome.result.message);
            return;
        }
      });
    },
    [startProcess, anchorTime, onCommitted, onConflicts, discard, clearPreview],
  );

  /**
   * その位置で吸着する既存の頂点。無ければ null。予告とクリックの両方が使う。
   *
   * 1 点目だけは、対象の面自身の頂点を候補から外す。1 点目は、面の内側か外側かで、穴か飛び地かを
   * 決める。自分の輪の上の点だと、角の近くから描き始めた穴が飛び地とみなされ、確定できない。
   */
  const snapCandidateAt = useCallback(
    (leaf: LeafFeature, point: WorldCoordinate, placedCount: number, suppressSnap: boolean): AddProximityCandidate | null => {
      if (suppressSnap || resolveProximity === undefined) return null;
      return placedCount === 0
        ? resolveProximity(point, ADD_TOOL_KIND.Face, new Set(referencedVertexIds(leaf)))
        : resolveProximity(point, ADD_TOOL_KIND.Face);
    },
    [resolveProximity],
  );

  const placeAddVertex = useCallback(
    (leaf: LeafFeature, pressed: WorldCoordinate, placed: RingAddDraft, suppressSnap: boolean, poleReach: number) => {
      // 点の位置は、近くの既存の頂点・地図の端と極・グリッド・押した所、の順に決める（［面を
      // 追加］と同じ）。既存の頂点に吸着した点は、確定するとその頂点を共有する。
      const { point, near: proximity } = readOutlinePress(pressed, poleReach, (at) =>
        snapCandidateAt(leaf, at, placed.vertices.length, suppressSnap));
      // 同じ輪が同じ頂点を 2 回引く形は作らない（［面を追加］と同じ断り）。
      const reuse = proximity === null ? null : vertexReuse(placed, proximity.vertexId, proximity.coordinate);
      if (reuse === VERTEX_REUSE.SameTurn) {
        setMessage(ADD_STRINGS.snapAlreadyUsed);
        return;
      }
      const coordinate = resolveSnap({
        raw: point,
        gridSnap,
        gridSpacing,
        proximity,
      }).coordinate;
      const share: RingVertexShare | null =
        proximity === null || reuse !== null ? null : { vertexId: proximity.vertexId, bodyCoordinate: proximity.bodyCoordinate };
      setDraft((d) => {
        const base = d ?? startDraft(leaf.id, gridSnap);
        if (base.vertices.length === 0) {
          // 1 点目で、穴か飛び地かを決める。吸着した後の位置で決める。押した位置で決めると、
          // 記録する点と食い違う。
          return placeFirstVertex(base, coordinate, ringPlacementAt(leaf.shape, resolveStore(), coordinate), share);
        }
        return placeVertex(base, coordinate, share);
      });
      setMessage(null);
    },
    [gridSnap, gridSpacing, snapCandidateAt, resolveStore],
  );

  const deleteRingAt = useCallback(
    (leaf: LeafFeature, point: WorldCoordinate) => {
      const store = resolveStore();
      const ring = ringAtPoint(leaf.shape, store, point);
      if (ring === undefined && !isInOuterSea(leaf.shape, store, point)) {
        setMessage(RING_REJECT_MESSAGES['target-not-found']);
        return;
      }
      const outcome: RingDeleteOutcome =
        ring === undefined
          ? deleteOuterSea(leaf, store, ids.nextRingId)
          : ring.kind === RING_KIND.Hole
            ? deleteHoleRing(leaf, ring.id, store)
            : deleteTerritoryRing(leaf, ring.id, store);
      switch (outcome.kind) {
        case RING_DELETE_OUTCOME.FeatureSurvives:
          // すぐには消さず、確認を出す。
          setPendingDelete({
            ringKind: ring?.kind === RING_KIND.Hole ? RING_KIND.Hole : RING_KIND.Territory,
            coastlines: ring === undefined ? outerCoastlines(leaf.shape).length : 0,
            lastTerritory: false,
            snapshot: snapshotForLeaf(outcome.feature, []),
          });
          return;
        case RING_DELETE_OUTCOME.FeatureDeleted:
          // 最後の外周なら、面ごと消える。
          setPendingDelete({
            ringKind: RING_KIND.Territory,
            coastlines: 0,
            lastTerritory: true,
            snapshot: snapshotForDeletedFeature(leaf.id),
          });
          return;
        case RING_DELETE_OUTCOME.Rejected:
          setMessage(rejectMessage(outcome.reason));
          return;
      }
    },
    [resolveStore, ids],
  );

  /** 確認に「はい」と答えた ―― ここで初めて確定へ流す。 */
  const confirmPendingDelete = useCallback((): void => {
    const pending = pendingDelete;
    if (pending === null) return;
    setPendingDelete(null);
    runConfirm(pending.snapshot, false, false);
  }, [pendingDelete, runConfirm]);

  /** 確認をやめた。 */
  const cancelPendingDelete = useCallback((): void => {
    setPendingDelete(null);
  }, []);

  // 押した所の面を対象にする。できなければ、理由を出して undefined を返す。
  const acquireTarget = useCallback(
    (featureIdAtPoint: FeatureId | null): LeafFeature | undefined => {
      if (featureIdAtPoint === null) {
        setMessage(RING_EDIT_STRINGS.faceNotFound);
        return undefined;
      }
      const leaf = resolveTargetLeaf(featureIdAtPoint);
      if (leaf === undefined) {
        setMessage(RING_EDIT_STRINGS.selectLeafTarget);
        return undefined;
      }
      onTargetSelected?.(featureIdAtPoint);
      setMessage(null);
      return leaf;
    },
    [resolveTargetLeaf, onTargetSelected],
  );

  // 左クリック。追加でも削除でも、1 回目で面を選び、2 回目からその面に点を打つか、輪を消す。
  //
  // 1 回にまとめてはいけない。当たり判定は穴を通り抜けるので、面の塗った所を押さないと面が
  // 決まらない。まとめると、面の外から描く飛び地も、穴の中を押す穴の削除もできなくなる。
  const handleClick = useCallback(
    (point: WorldCoordinate, featureIdAtPoint: FeatureId | null, suppressSnap = false, reachDeg = 0, poleReach = 0) => {
      if (!armed || conflictPaused) return;
      if (subMode === RING_EDIT_SUBMODE.Add) {
        if (draft === null) {
          // 1 回目は面を選ぶだけで、点は打たない。
          const leaf = acquireTarget(featureIdAtPoint);
          if (leaf === undefined) return;
          setDraft(startDraft(leaf.id, gridSnap));
          return;
        }
        // 2 回目からは、どこにでも点を打てる。
        const leaf = resolveTargetLeaf(draft.targetFeatureId);
        if (leaf === undefined) {
          // 対象が無くなっていた。
          discard();
          setMessage(RING_REJECT_MESSAGES['target-not-found']);
          return;
        }
        const nearFirst = firstPointWithin(draft.vertices, point, reachDeg) !== null;
        if (!suppressSnap && nearFirst) {
          setMessage(null);
          const near = snapCandidateAt(leaf, draft.vertices[0]!, draft.vertices.length, false);
          setDraft((d) => (d === null ? d : pressFirst(d, near)));
          return;
        }
        if (nearFirst) setDraft((d) => (d === null ? d : besideFirst(d)));
        placeAddVertex(leaf, point, draft, suppressSnap, poleReach);
        return;
      }
      const targetId = deleteTargetId;
      if (targetId === null) {
        const leaf = acquireTarget(featureIdAtPoint);
        if (leaf === undefined) return;
        setDeleteTargetId(leaf.id);
        return;
      }
      const leaf = resolveTargetLeaf(targetId);
      if (leaf === undefined) {
        setMessage(RING_REJECT_MESSAGES['target-not-found']);
        setDeleteTargetId(null);
        return;
      }
      // 消す輪は、面の輪から探す。当たり判定は穴を通り抜けるので使えない。
      deleteRingAt(leaf, point);
    },
    [
      armed,
      conflictPaused,
      subMode,
      draft,
      gridSnap,
      deleteTargetId,
      acquireTarget,
      resolveTargetLeaf,
      placeAddVertex,
      snapCandidateAt,
      deleteRingAt,
      discard,
    ],
  );

  const updatePreviewAction = useCallback(
    (pressed: WorldCoordinate, suppressSnap = false, reachDeg = 0, poleReach = 0) => {
      // 解決を待つ間は、打つ点が無い。
      if (conflictPaused || draft === null) return;
      const first = firstPointWithin(draft.vertices, pressed, reachDeg);
      if (first !== null && !suppressSnap) {
        setDraft((d) => (d === null ? d : updatePreview(d, first)));
        return;
      }
      // 予告は、クリックと同じ条件で引く。
      const leaf = resolveTargetLeaf(draft.targetFeatureId);
      const { point, near: proximity } = readOutlinePress(pressed, poleReach, (at) =>
        leaf === undefined ? null : snapCandidateAt(leaf, at, draft.vertices.length, suppressSnap));
      const previewSnap: RingPreviewSnap | null =
        proximity === null
          ? null
          : { coordinate: proximity.coordinate, featureId: proximity.featureId, vertexId: proximity.vertexId };
      const { coordinate } = resolveSnap({ raw: point, gridSnap, gridSpacing, proximity });
      setDraft((d) => (d === null ? d : updatePreview(d, coordinate, previewSnap)));
    },
    [conflictPaused, draft, resolveTargetLeaf, snapCandidateAt, gridSnap, gridSpacing],
  );

  const undoLastVertex = useCallback(() => {
    setDraft((d) => {
      if (d === null) return d;
      const result = undoVertex(d);
      if (result.kind === UNDO_RESULT.Cancelled) return resetDraft();
      return result.draft;
    });
    setMessage(null);
  }, []);

  const circleWorld = useCallback(() => {
    if (draft === null || conflictPaused) return;
    const circled = circleRing(draft);
    const reading = readRingCircling(circled);
    const problem = reading === null ? null : circlingProblem(reading.ring);
    setMessage(problem === null ? null : rejectMessage(problem));
    if (problem === null) setDraft(circled);
  }, [draft, conflictPaused]);

  const flipCirclingSide = useCallback(() => {
    setDraft((d) => (d === null ? d : flipRingSide(d)));
    setMessage(null);
  }, []);

  // 描いている輪の検査。`draft` はポインターが動くたびに新しくなるので、メモ化のキーにしない。
  const drawing = conflictPaused ? null : draft;
  const drawnLeaf = drawing === null ? undefined : resolveTargetLeaf(drawing.targetFeatureId);
  const drawnStore = drawnLeaf === undefined ? undefined : resolveStore();
  const draftBreak = useMemo(() => {
    if (drawing === null || drawnLeaf === undefined || drawnStore === undefined) return null;
    const found = ringDraftBreak(drawnLeaf, drawing, drawnStore);
    return found === null ? null : { ...breakTexts(found, drawing.mode), edges: found.edges };
  }, [
    drawnLeaf,
    drawnStore,
    drawing?.vertices,
    drawing?.firstPresses,
    drawing?.mode,
    drawing?.circledByUser,
    drawing?.circlingSide,
    drawing?.containerSide,
  ]);

  const confirm = useCallback(() => {
    if (draft === null || conflictPaused) return;
    const leaf = resolveTargetLeaf(draft.targetFeatureId);
    if (leaf === undefined) {
      setMessage(RING_REJECT_MESSAGES['target-not-found']);
      return;
    }
    if (draft.mode === null) {
      setMessage(RING_REJECT_MESSAGES['too-few-vertices']);
      return;
    }
    const result: RingCommandResult = addDraftedRing(leaf, draft, resolveStore(), ids);
    if (result.status === RING_COMMAND_STATUS.Rejected) {
      setMessage(result.reason === RING_REJECT.HierarchyInvalid && draftBreak !== null ? draftBreak.refusal : rejectMessage(result.reason));
      return;
    }
    runConfirm(snapshotForLeaf(result.feature, result.vertices, result.reusedVertices), true, result.endsJoined);
  }, [draft, draftBreak, conflictPaused, resolveTargetLeaf, resolveStore, ids, runConfirm]);

  const targetId: FeatureId | null =
    draft?.targetFeatureId ?? deleteTargetId ?? null;

  // 面を選ぶまでは、追加でも削除でも同じ段にする。
  const flow: RingEditFlow = useMemo(() => {
    if (!armed) return RING_EDIT_FLOW.Idle;
    if (conflictPaused) return RING_EDIT_FLOW.ConflictPaused;
    if (subMode === RING_EDIT_SUBMODE.Delete) {
      return deleteTargetId !== null ? RING_EDIT_FLOW.Deleting : RING_EDIT_FLOW.SelectingTarget;
    }
    return draft !== null ? RING_EDIT_FLOW.Drafting : RING_EDIT_FLOW.SelectingTarget;
  }, [armed, conflictPaused, subMode, draft, deleteTargetId]);

  const deleteTarget = deleteTargetId === null ? undefined : resolveTargetLeaf(deleteTargetId);
  const seaDeletable = deleteTarget !== undefined && outerCoastlines(deleteTarget.shape).length > 0;
  const guide = useMemo(() => {
    if (subMode === RING_EDIT_SUBMODE.Delete) {
      if (deleteTargetId === null) return RING_EDIT_STRINGS.guideSelectDeleteTarget;
      return seaDeletable
        ? RING_EDIT_STRINGS.guideDeleteRingOrSea
        : RING_EDIT_STRINGS.guideDeleteRing;
    }
    if (draft === null) return RING_EDIT_STRINGS.guideSelectTarget;
    const circling = readRingCircling(draft);
    if (circling !== null) {
      return RING_EDIT_STRINGS.guideDrawRingCircling(draft.mode === RING_ADD_MODE.Hole, circling.ring.poleSide);
    }
    const placed = draft.vertices.length;
    if (placed === 0) return RING_EDIT_STRINGS.guideDrawRing;
    if (placed < MIN_RING_VERTICES) {
      return RING_EDIT_STRINGS.guideDrawRingMore(MIN_RING_VERTICES - placed);
    }
    return RING_EDIT_STRINGS.guideDrawRingReady;
  }, [subMode, draft, deleteTargetId, seaDeletable]);

  // 待つ間は確定できない。偽にするので、ツールを始め直しても「捨てますか」は出ない。
  const canConfirm = !conflictPaused && draft !== null && canConfirmDraft(draft);

  return {
    flow,
    subMode,
    draft,
    targetId,
    gridSnap,
    guide,
    message,
    draftBreak,
    canConfirm,
    start,
    resetForSwitch,
    toggleSubMode,
    handleClick,
    updatePreview: updatePreviewAction,
    clearPreview,
    clearPreviewSnap,
    undoLastVertex,
    circleWorld,
    flipCirclingSide,
    setGridSnap: setGridSnapAction,
    confirm,
    discardDraftVertices,
    releaseTarget,
    cancel,
    pendingDelete,
    confirmPendingDelete,
    cancelPendingDelete,
  };
}

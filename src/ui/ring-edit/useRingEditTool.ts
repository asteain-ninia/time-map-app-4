// U25 — the ring-edit (穴 / 飛び地 の追加・削除) interaction hook (FR-22 / FR-24 /
// FR-78 / FR-94, 教訓 5.2 / 5.7 / 5.11 / 5.22 / 5.26).
//
// UI layer: holds the TRANSIENT ring-edit state (the pure {@link RingAddDraft} for
// the add sub-mode + the add/delete sub-mode + a message) and DRIVES the whole
// interaction by delegating every decision to the pure U25 domain transitions —
// start → select target face → (add) place ≥3 vertices, the FIRST of which classifies
// hole/enclave / undo → confirm ⇒ addRing → snapshot → confirmRingEdit(U24→U13); or
// (delete) select target face → click a ring ⇒ deleteHoleRing / deleteTerritoryRing →
// snapshot → confirmRingEdit. Target selection is its OWN click in BOTH sub-modes —
// that split is what makes 飛び地追加 / 穴リング削除 reachable under the production
// 穴透過 hit-test (see {@link UseRingEditToolActions.handleClick}). It NEVER re-implements ring geometry / hierarchy and never mutates
// shared domain state before confirm (教訓 5.22 確定までの非破壊). The domain add /
// delete commands + confirm path already existed and were unit-tested; this hook is
// the消費する ui コンシューマ that makes them reachable from the UI (教訓 5.7).
//
// The single reset契約 ({@link resetDraft}) runs on every exit path (cancel / commit /
// tool switch / mode switch / sub-mode switch / Escape) so the transient draft never
// leaks (教訓 5.2). Every completion trigger (confirm add / confirm delete) is wired
// here to real logic.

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
import type { FeatureId, RingId, VertexId } from '../../domain/ids';
import { RING_KIND, type Ring, type RingKind, type Shape } from '../../domain/ring';
import type { TimePoint } from '../../domain/time/time-point';
import type { VertexStore } from '../../domain/vertex';
import type { FeatureSnapshot, ReleaseOutcome } from '../../domain/editing/index';
import { EDIT_REFUSAL, RELEASE_OUTCOME } from '../../domain/editing/index';
import { circlingProblem, firstPointWithin } from '../../domain/world-ring/circling-draft';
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
  placeVertex,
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

// --- Layer-crossing ports (the contracts; 教訓 5.33 / 5.34) ------------------

/** The current domain state the U13 pipeline validates against (host live-lookup). */
export type ResolveCurrent<S> = () => S;

/**
 * Drive U24's confirm → U13's fixed-order pipeline for the assembled snapshot. The
 * host injects the ports from the LIVE `createLiveEditBinding` (the SAME binding the
 * edit-session drag confirm uses — add/knife's U13 stub is bypassed, 教訓 5.7).
 */
export type StartRingEditProcess<S> = (
  snapshot: FeatureSnapshot,
  anchorTime: TimePoint,
  current: S,
) => ReleaseOutcome<S>;

/**
 * 確認待ちのリング削除（N-05 / 増分 7 の中身 7）。**確定に必要なものだけ**を持つ ――
 * 何を消すか（穴か外周か）、面ごと消えるか、そして確定へ渡す写しである。
 */
export interface PendingRingDelete {
  readonly ringKind: RingKind;
  /** 世界を一周する海岸線の外側の海を削除するとき、無くなる海岸線の数。穴・飛び地・外周の削除では 0。 */
  readonly coastlines: number;
  /** 最後の外周か（真なら、この年からこの地物そのものが消える）。 */
  readonly lastTerritory: boolean;
  /** 「はい」と答えたときに確定へ流す写し。 */
  readonly snapshot: FeatureSnapshot;
}

/** The add/delete sub-mode (対概念: リング追加 ↔ リング削除, 教訓 2.10 / 5.19). */
export const RING_EDIT_SUBMODE = {
  Add: 'add',
  Delete: 'delete',
} as const;

export type RingEditSubMode = (typeof RING_EDIT_SUBMODE)[keyof typeof RING_EDIT_SUBMODE];

/** The transient flow the chrome reads (mirrors the draft + sub-mode + verdicts). */
export const RING_EDIT_FLOW = {
  Idle: 'idle',
  /** Armed; awaiting a target-face click (no draft / no delete target yet). */
  SelectingTarget: 'selecting-target',
  /** A target face is chosen and the add draft is running (add sub-mode). */
  Drafting: 'drafting',
  /** A target face is chosen; awaiting a ring click to delete (delete sub-mode). */
  Deleting: 'deleting',
  /**
   * 確定の手続きへ渡して、重なり解決の板の答えを待っている（FR-62 / 教訓 5.95）。ここにある
   * 頂点はもう「打ちかけ」ではない。行き先は板が決める。板が閉じると宿主が道具を構え直す。
   */
  ConflictPaused: 'conflict-paused',
} as const;

export type RingEditFlow = (typeof RING_EDIT_FLOW)[keyof typeof RING_EDIT_FLOW];

export interface UseRingEditToolOptions<S> {
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  readonly anchorTime: ResolveAnchorTime;
  readonly current: ResolveCurrent<S>;
  readonly ids: RingIdPorts;
  /**
   * The project grid spacing (FR-13) used when the grid-snap draft is on (FR-78).
   * Same source the add tool reads (project settings via {@link coerceGridSpacing}),
   * so an add-hole vertex snaps to the identical graticule an add-tool vertex would.
   */
  readonly gridSpacing: GridSpacingDeg;
  /**
   * FR-31: 許容の距離の中にある既存の頂点（無ければ null）。供給元も候補の決まりも［面を追加］と同じ 1 本
   * （`ui/add/snap-ports.ts` の `resolveProximity`。吸着の ON/OFF・許容 px・面情報の頂点だけを候補にする、は供給元が持つ）。
   * 渡さなければ吸着しない。`exclude` は候補から外す頂点（{@link snapCandidateAt}）。
   */
  readonly resolveProximity?:
    | ((raw: WorldCoordinate, tool: AddToolKind, exclude?: ReadonlySet<VertexId>) => AddProximityCandidate | null)
    | undefined;
  readonly startProcess: StartRingEditProcess<S>;
  /**
   * Commit handler (教訓 5.11): host swaps state + re-resolves selection. `endsJoined` は、左右の端まで描いた輪を一周の輪郭に
   * 書き直したか（B665）。
   */
  readonly onCommitted: (result: ProcessResult<S>, snapshot: FeatureSnapshot, endsJoined: boolean) => void;
  /**
   * Conflict handler (FR-62): host opens the conflict-resolution flow. `resume` は、重なりの解決を
   * やめたときに宿主が呼ぶ口（B491）。止まった印だけを下ろすので、打った点（または消す相手）は
   * そのままで、確定を押す前の局面へ戻る。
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
  /**
   * Promote the chosen target face into the host selection so it is highlighted while
   * ring-editing (mirrors the knife/merge target promotion). Called ONLY after the
   * LEAF gate passes.
   */
  readonly onTargetSelected?: ((featureId: FeatureId) => void) | undefined;
  /** Un-promote the target on an explicit cancel (mirrors the knife onCancelled). */
  readonly onCancelled?: (() => void) | undefined;
}

export interface UseRingEditToolState {
  readonly flow: RingEditFlow;
  readonly subMode: RingEditSubMode;
  /** The in-progress add draft (null when no face is chosen / in delete mode). */
  readonly draft: RingAddDraft | null;
  /** The chosen target face id (null while still選択中). */
  readonly targetId: FeatureId | null;
  /**
   * The grid-snap toggle (FR-78). This — NOT `draft?.gridSnap` — is the state SOURCE
   * the chrome's checkbox reflects: the toggle is meaningful before a target face is
   * picked (no draft yet) and must survive draft discard/restart. `setGridSnap` keeps
   * the live draft in sync with it, so the two can never disagree (単一の真実源).
   *
   * CONTRACT — deliberately OUTSIDE the reset契約 (教訓 5.2): grid snap is a USER
   * PREFERENCE, not transient interaction state. It carries no geometry, no target and
   * no draft, so it cannot leak an in-progress operation into the next one, and it is
   * permanently VISIBLE in the checkbox whenever the tool chrome is up — the failure
   * mode 5.2 guards against (invisible残存 that silently changes the next operation's
   * result) cannot occur. It therefore survives commit / cancel / sub-mode switch /
   * tool switch, mirroring the add tool's "carry the current grid-snap preference
   * forward" (useAddTool.start). Pinned by a test so this is a decision, not a drift.
   */
  readonly gridSnap: boolean;
  /** The per-state Japanese guide (FR-92). */
  readonly guide: string;
  /** A rejection / info message kept until a meaningful event (教訓 5.12). null = none. */
  readonly message: string | null;
  /** 描いている輪が穴・飛び地の制約（FR-25）に反しているなら、その知らせ・確定を押したときの断り・反している線。反していなければ null。 */
  readonly draftBreak: { readonly text: string; readonly refusal: string; readonly edges: RingDraftBreak['edges'] } | null;
  /** Whether the add draft can confirm（3 点以上。利用者が一周と決めた輪は 1 点から）. */
  readonly canConfirm: boolean;
  /**
   * 確認待ちのリング削除（N-05 / 増分 7 の中身 7）。null なら確認は出ていない。
   * コントローラがこれを見て影響ダイアログを出す。
   */
  readonly pendingDelete: PendingRingDelete | null;
}

export interface UseRingEditToolActions {
  /** 確認に「はい」と答えた（リングを実際に消す）。 */
  readonly confirmPendingDelete: () => void;
  /** 確認をやめた（何も起きない）。 */
  readonly cancelPendingDelete: () => void;
  /** 起動: overlay on, awaiting a target-face click (教訓 5.7 start trigger). */
  start(): void;
  /** Run the reset契約 on an external tool / mode switch (教訓 5.2 (d)/(e)). */
  resetForSwitch(): void;
  /** Toggle between the add / delete sub-modes; discards the current draft (教訓 5.2). */
  toggleSubMode(): void;
  /**
   * A LEFT click. `featureIdAtPoint` is the controller's own hit-test result (the
   * feature id under the click, or null), passed in so the hook stays free of any
   * point→id geometry — mirrors the knife/merge split where the controller owns
   * `featureAtPoint` and the hook drives the state machine (教訓 5.14 / 5.33).
   *
   * It is consulted ONLY while no target face is chosen (phase 1). Once a face IS
   * chosen the id is ignored entirely and the click acts on that face — vertex
   * placement in add (so a 飛び地 can be drawn clean OUTSIDE the face), ring
   * containment in delete (so a HOLE's interior, which the 穴透過 hit-test reports as
   * a miss, still picks that hole ring).
   *
   * `suppressSnap` が真なら、既存の頂点への吸着をこのクリックだけ切る（`Ctrl` を押している間。［面を追加］と同じ）。
   * グリッドへの吸着は切らない。
   *
   * `reachDeg` は、世界を一周した輪の最初の点へ戻ったとみなす近さ（度）。その中では、点を足さずに輪を閉じる。
   * `poleReach` は、点を極と読む、地図の端からの近さ（度）。
   */
  handleClick(
    point: WorldCoordinate,
    featureIdAtPoint: FeatureId | null,
    suppressSnap?: boolean,
    reachDeg?: number,
    poleReach?: number,
  ): void;
  /** Update the cursor-follow preview (add draft; high-frequency, render-sink direct). 吸着の予告も同じ位置で出し直す。 */
  updatePreview(point: WorldCoordinate, suppressSnap?: boolean, reachDeg?: number, poleReach?: number): void;
  /** 頂点が 1〜2 個の輪を、世界を一周する輪郭にする（FR-07）。できない形なら理由を出し、何も変えない。 */
  circleWorld(): void;
  /** 一周の輪郭の内側を、反対の極の側にする。 */
  flipCirclingSide(): void;
  /** ポインタが地図を出た: カーソルを追う仮の頂点と辺・吸着の予告を消す（B338）。地図へ戻れば次の {@link updatePreview} がまた出す。 */
  clearPreview(): void;
  /** 吸着の予告だけを消す（吸着の設定を変えた瞬間に呼ぶ。切ったのに予告が残らないようにする）。 */
  clearPreviewSnap(): void;
  /** 最後の頂点を取り消す (FR-78). Cancelled at 0 vertices → discard. */
  undoLastVertex(): void;
  /** Toggle the grid-snap draft (FR-78). */
  setGridSnap(gridSnap: boolean): void;
  /** CONFIRM the drafted ring (add): addRing → snapshot → confirmRingEdit → switch. */
  confirm(): void;
  /**
   * **Esc の階段 1 段目**（設計書 §D.4 / §D.4.1）: 打った頂点列だけを **まとめて**捨て、
   * **対象の面は掴んだまま**輪郭の引き直しへ戻る。1 つずつ戻すのは `Ctrl+Z` と
   * オプションバーの［1 つ戻す］（{@link UseRingEditToolActions.undoLastVertex}）の役目。
   *
   * 下書きが無い局面（面を選ぶ前・穴を消す側）では何もしない（冪等）。
   */
  discardDraftVertices(): void;
  /**
   * **Esc の階段 2 段目**（設計書 §D.4）: 掴んでいる対象の面だけを離して面選びへ戻る。
   * **道具は持ったまま**。選択への昇格を戻すのはコントローラの持ち場である
   * （自分が昇格させたものだけを戻す）。
   */
  releaseTarget(): void;
  /** Cancel the whole operation; discard ALL transient state (Escape; 教訓 5.2). */
  cancel(): void;
}

export type UseRingEditTool = UseRingEditToolState & UseRingEditToolActions;

// --- Ring hit-test (delete sub-mode) — UI-layer composition of U06 --------------
//
// FR-24 needs a RING id under a click, but `featureAtPoint` only yields a FEATURE id
// and the domain exposes no ring-granular hit-test. This helper uses the SAME ring resolution and seam-aware containment as
// auto-mode.ts (単一の真実源 §4). It returns the DEEPEST ring (most parent-links)
// whose polygon strictly contains the point, so a click in a hole punched into an
// enclave picks that hole, not the outer territory.

/** Parent-link depth of a ring (top-level = 0), for picking the deepest container. */
function parentDepthOf(shape: Shape, ring: Ring): number {
  const byId = new Map<RingId, Ring>(shape.rings.map((r) => [r.id, r]));
  let depth = 0;
  let current: Ring | undefined = ring;
  const seen = new Set<RingId>();
  while (current !== undefined) {
    if (seen.has(current.id)) return depth; // defensive against a cycle
    seen.add(current.id);
    const parentId: RingId | undefined = current.parentRingId;
    if (parentId === undefined) return depth;
    current = byId.get(parentId);
    depth += 1;
  }
  return depth;
}

/** The deepest ring whose polygon strictly contains `point`, or undefined for a miss. */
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

/** `point` が、世界を一周する海岸線を持つ面の、海岸線の外側の海にあるか。海岸線の上は海に含めない。 */
function isInOuterSea(shape: Shape, store: VertexStore, point: WorldCoordinate): boolean {
  if (outerCoastlines(shape).length === 0) return false;
  const land = resolveWorldArea(shape, store);
  return land !== undefined && locateInWorldArea(point, land) === POINT_LOCATION.Outside;
}

// --- The hook ---------------------------------------------------------------

function rejectMessage(reason: RingRejectKind): string {
  return RING_REJECT_MESSAGES[reason];
}

/** 描いている輪の違反の文。途中の知らせ（`text`）と、そのまま確定を押したときの断り（`refusal`）。 */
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
      // もとからある輪の違反だけが理由で、確定できない。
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
    current,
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
  // In delete sub-mode there is no vertex draft, so the chosen target is tracked apart.
  const [deleteTargetId, setDeleteTargetId] = useState<FeatureId | null>(null);
  const [armed, setArmed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  /**
   * **消す前に見せる確認**（N-05 / 設計書 §A.3。増分 7 の中身 7）。押した瞬間に消す
   * のをやめ、何が消えるか（とくに「最後の外周を消すと面ごと消える」）を出してから
   * 確定する。確定までドメインは 1 バイトも動かない（教訓 5.22）。
   */
  const [pendingDelete, setPendingDelete] = useState<PendingRingDelete | null>(null);
  // Carries the grid-snap toggle across draft starts (mirrors startDraft's gridSnap arg).
  const [gridSnap, setGridSnapState] = useState(false);
  // 確定の手続きへ渡して止まっているか（教訓 5.95）。{@link discard} が必ず下ろす（教訓 5.2）。
  const [conflictPaused, setConflictPaused] = useState(false);

  // The SINGLE reset契約 every exit path funnels through (教訓 5.2). Drops the draft,
  // the delete target and the message together; `armed` (tool-active) is kept unless a
  // full stop is requested by the caller (start / resetForSwitch set it explicitly).
  // `gridSnap` is INTENTIONALLY not reset — it is a user preference, not transient
  // interaction state (see UseRingEditToolState.gridSnap for the full contract).
  const discard = useCallback(() => {
    setDraft(resetDraft());
    setDeleteTargetId(null);
    setMessage(null);
    // 確認待ちの輪郭削除も捨てる（反証 3-1）。捨て忘れると、道具を持ち替えて戻った
    // ときに **古い写しのまま**確認が残り、その写しで確定できてしまう（教訓 5.2:
    // 出口はすべてこの 1 か所を通る、の対象に含める）。
    setPendingDelete(null);
    setConflictPaused(false);
  }, []);

  /** カーソルを追う辺と仮の頂点・吸着の予告を捨てる（置いた頂点は残す）。地図を出たとき（B338）と、競合で止めたとき。 */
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

  // --- Esc の階段（設計書 §D.4 / §D.4.1。増分 5 の手直し B1）--------------------
  //
  // **`cancel` との違い**: `cancel` は［キャンセル］ボタンを押されたときの経路で「この作業を
  // やめる」という意思表示だから道具ごと降りてよい。下の 2 つは **Escape の経路**で、
  // 1 回押すごとに 1 段だけ戻る（頂点列 → 対象の面 → あとは大域の階段へ譲る）。

  /** 1 段目: 打った頂点列だけをまとめて捨て、対象の面は掴んだままにする。 */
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
    // A sub-mode switch is a transient-discard path (教訓 5.2): drop the in-progress
    // add draft / delete target so nothing leaks across the two 対概念 modes.
    discard();
  }, [discard]);

  const setGridSnapAction = useCallback((next: boolean) => {
    setGridSnapState(next);
    setDraft((d) => (d === null ? d : setGridSnap(d, next)));
  }, []);

  // Resolve + LEAF-gate a clicked feature id into a live leaf + its store (educated by
  // the SAME resolve ports the confirm uses so the hit and the edit agree, 教訓 5.29).
  const resolveTargetLeaf = useCallback(
    (featureId: FeatureId): LeafFeature | undefined => {
      const feature = resolveFeature(featureId);
      if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
      return feature;
    },
    [resolveFeature],
  );

  // --- Drive U24/U13 for an assembled snapshot (add + delete share this, 教訓 5.7) --
  const runConfirm = useCallback(
    (snapshot: FeatureSnapshot, drawnShape: boolean, endsJoined: boolean) => {
      const outcome = startProcess(snapshot, anchorTime(), current());
      if (outcome.kind === RELEASE_OUTCOME.Refused) {
        // **断られた理由を出す**（増分 3 の手直し 2 回目）。以前はここも `discard()` へ
        // 落としていたので、確定の関門（世界の外・半周以上の辺）が働いても画面には
        // 何も出ず、下書きだけが黙って消えた ―― 現状分析 C1 と同じ「無反応」である。
        setMessage(
          outcome.reason === EDIT_REFUSAL.LongDrag
            ? RING_REJECT_MESSAGES['confirm-long-drag']
            : RING_REJECT_MESSAGES['confirm-outside-world'],
        );
        return; // 下書きは残す（直して確定し直せる）。
      }
      if (outcome.kind !== RELEASE_OUTCOME.Processed) {
        // NoOp: nothing changed (should not happen for add/delete which force changed);
        // discard the transient state so the tool re-arms cleanly (教訓 5.2).
        discard();
        return;
      }
      switch (outcome.result.status) {
        case PROCESS_STATUS.Committed:
          onCommitted(outcome.result, snapshot, endsJoined);
          discard();
          return;
        case PROCESS_STATUS.ConflictsPending:
          // FR-62: 止める。下書きは捨てない（板が閉じるまで、行き先は決まっていない）。
          // カーソルを追う辺と仮の頂点は次に置く点の下見なので捨てる。残すと、確定のボタンへ
          // 向かったポインタが地図を出た所への辺が、板を閉じるまで地図に残る。
          clearPreview();
          setMessage(null);
          setConflictPaused(true);
          onConflicts?.(outcome.result, outcome.proposal, drawnShape, () => setConflictPaused(false), endsJoined);
          return;
        case PROCESS_STATUS.Rejected:
          setMessage(outcome.result.message);
          return;
      }
    },
    [startProcess, anchorTime, current, onCommitted, onConflicts, discard, clearPreview],
  );

  /**
   * その位置で配置すると吸着する既存の頂点（無ければ null）。予告と配置が同じこの 1 本で引く（食い違わせない）。
   *
   * **1 点目だけは、対象の面情報自身の頂点（外周・穴・飛び地のどれも。隣と共有している頂点も）を候補から外す。**
   * 1 点目は、面の内側か外側かで穴か飛び地かを決める点である。自分の輪の上の頂点へ吸着すると、内側でも外側でもない点に
   * なり、角の近くから配置し始めた穴が飛び地と判定されて確定できない。2 点目からは自分の頂点へも吸着する
   * （穴が外周の頂点を共有する形など。確定できるかは輪の階層の検査が決める）。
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

  // --- Add sub-mode: place a vertex / classify the first click (教訓 5.7) ----------
  const placeAddVertex = useCallback(
    (leaf: LeafFeature, pressed: WorldCoordinate, placed: RingAddDraft, suppressSnap: boolean, poleReach: number) => {
      // 配置する座標は、［面を追加］と同じ優先順の 1 本（`resolveSnap`）で決める: 近くの既存の頂点（FR-31）→
      // 地図の端と外の極 → グリッド（FR-78）→ クリックした座標。既存の頂点へ吸着した点は、確定するとその頂点を共有する（FR-30。B671）。
      // The hook's `gridSnap` is the state SOURCE (setGridSnap keeps the draft's copy in sync).
      const { point, near: proximity } = readOutlinePress(pressed, poleReach, (at) =>
        snapCandidateAt(leaf, at, placed.vertices.length, suppressSnap));
      // 同じ輪が同じ頂点を 2 回引く形は作らない（FR-32。［面を追加］と同じ断り）。
      const reuse = proximity === null ? null : vertexReuse(placed, proximity.vertexId, proximity.coordinate);
      if (reuse === 'same-turn') {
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
          // First click freezes the hole / enclave mode (FR-22): classify against the
          // target face's shape at the current time (FR-57) via the SAME resolve store.
          // Classification uses the SNAPPED coordinate so the hole/enclave verdict and the
          // stored vertex agree (they must be one point, not raw-vs-snapped).
          return placeFirstVertex(base, coordinate, ringPlacementAt(leaf.shape, resolveStore(), coordinate), share);
        }
        return placeVertex(base, coordinate, share);
      });
      setMessage(null);
    },
    [gridSnap, gridSpacing, snapCandidateAt, resolveStore],
  );

  // --- Delete sub-mode: click a ring → delete it → confirm (教訓 5.7) --------------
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
          // **消す前に確認する**（N-05 / 設計書 §A.3。増分 7 の中身 7）。旧版は押した
          // 瞬間に消えていた ―― 輪郭は形そのものなので、取り消せるとはいえ何が消えるかを
          // 言わずに消すのは削除の作法から外れている。
          setPendingDelete({
            ringKind: ring?.kind === RING_KIND.Hole ? RING_KIND.Hole : RING_KIND.Territory,
            coastlines: ring === undefined ? outerCoastlines(leaf.shape).length : 0,
            lastTerritory: false,
            snapshot: snapshotForLeaf(outcome.feature, []),
          });
          return;
        case RING_DELETE_OUTCOME.FeatureDeleted:
          // **最後の外周を消すと面ごと消える**（設計書 §A.3 が名指しした事前の文）。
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

  /** 確認をやめた ―― 何も起きない（教訓 5.22 確定までドメインを壊さない）。 */
  const cancelPendingDelete = useCallback((): void => {
    setPendingDelete(null);
  }, []);

  // Pick the target face from a click (the ONE target-acquisition path both sub-modes
  // share). Returns the resolved leaf, or undefined after surfacing WHY it failed —
  // never a silent no-op (教訓 5.12: 判断できる理由を必ず出す).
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

  // A LEFT click. TWO PHASES in BOTH sub-modes (到達可能性の要, FR-22 / FR-24):
  //
  //   phase 1 — TARGET: the click must hit a leaf face, so it is resolved through the
  //     host hit-test. That hit-test is 穴透過 (`leafAtPoint`), i.e. it only ever
  //     answers for the face's SOLID fill.
  //   phase 2 — ACT: every later click acts on the CHOSEN face and is deliberately
  //     hit-test INDEPENDENT — the hook already knows which face it edits, and the
  //     geometry question ("solid or not", "which ring contains this") is answered by
  //     the domain against that face's own rings.
  //
  // Collapsing the two phases into one click (the previous design) made half of FR-22 /
  // FR-24 UNREACHABLE: a first click had to BOTH hit the face (穴透過 ⇒ inside the
  // solid) AND land outside the solid to mean 飛び地 — mutually exclusive — and a
  // delete click inside a hole void resolved to no face at all, so the hole ring could
  // never be picked. Splitting them makes 穴 / 飛び地 / 穴削除 / 飛び地削除 all reachable
  // with plain clicks, and matches the guide copy the tool already showed.
  const handleClick = useCallback(
    (point: WorldCoordinate, featureIdAtPoint: FeatureId | null, suppressSnap = false, reachDeg = 0, poleReach = 0) => {
      if (!armed || conflictPaused) return;
      if (subMode === RING_EDIT_SUBMODE.Add) {
        if (draft === null) {
          // Phase 1: pick the face; NO vertex is placed by the selection click.
          const leaf = acquireTarget(featureIdAtPoint);
          if (leaf === undefined) return;
          setDraft(startDraft(leaf.id, gridSnap));
          return;
        }
        // Phase 2: a ring vertex — anywhere. The FIRST one classifies 穴 / 飛び地 by
        // geometry (classifyFirstClick over the target face's shape), so a click in a
        // hole void or clean outside the face is an ENCLAVE instead of a dropped click.
        const leaf = resolveTargetLeaf(draft.targetFeatureId);
        if (leaf === undefined) {
          // The target vanished (time move / delete) — abandon the stale draft.
          setMessage(RING_REJECT_MESSAGES['target-not-found']);
          discard();
          return;
        }
        const besideFirst = firstPointWithin(draft.vertices, point, reachDeg) !== null;
        if (!suppressSnap && besideFirst) {
          setMessage(null);
          setDraft((d) => (d === null ? d : { ...d, returnedToFirst: true }));
          return;
        }
        // 吸着を切って最初の点のすぐ横に置くのは、点をそこへ足す操作で、右の端の角を描く操作ではない。
        if (besideFirst) setDraft((d) => (d === null ? d : { ...d, returnedToFirst: false }));
        placeAddVertex(leaf, point, draft, suppressSnap, poleReach);
        return;
      }
      // Delete sub-mode — the same two phases.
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
      // Phase 2: the ring under the click is decided by the face's OWN ring containment
      // (ringAtPoint), never by the 穴透過 hit-test — that is what makes 穴リング削除
      // reachable at all.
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
      deleteRingAt,
      discard,
    ],
  );

  const updatePreviewAction = useCallback(
    (pressed: WorldCoordinate, suppressSnap = false, reachDeg = 0, poleReach = 0) => {
      // 止まっている間は置く点が無いので、下見を出さない。頂点を配置する局面でなければ、吸着先も引かない。
      if (conflictPaused || draft === null) return;
      const first = firstPointWithin(draft.vertices, pressed, reachDeg);
      if (first !== null && !suppressSnap) {
        setDraft((d) => (d === null ? d : updatePreview(d, first, null, true)));
        return;
      }
      // 吸着の予告は、クリックしたときと同じ供給元・同じ条件で引く（予告と配置を食い違わせない）。
      const leaf = resolveTargetLeaf(draft.targetFeatureId);
      const { point, near: proximity } = readOutlinePress(pressed, poleReach, (at) =>
        leaf === undefined ? null : snapCandidateAt(leaf, at, draft.vertices.length, suppressSnap));
      const previewSnap: RingPreviewSnap | null =
        proximity === null
          ? null
          : { coordinate: proximity.coordinate, featureId: proximity.featureId, vertexId: proximity.vertexId };
      setDraft((d) => (d === null ? d : updatePreview(d, point, previewSnap, first !== null)));
    },
    [conflictPaused, draft, resolveTargetLeaf, snapCandidateAt],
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

  // 描いている輪の検証（FR-25、B894）。点・一周の決めかた・対象の面のどれかが変わったときだけ調べ直す。`draft` は
  // ポインターを動かすたびに新しくなるので、覚えの鍵にしない。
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

  // --- Derived view -------------------------------------------------------
  const targetId: FeatureId | null =
    draft?.targetFeatureId ?? deleteTargetId ?? null;

  // Both sub-modes report SelectingTarget until a face is chosen, so the flow the chrome
  // (and an e2e probe) reads always states WHICH phase the click will run — 単一の真実源
  // with the guide below.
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

  // 止まっている間は確定できない。これが偽なので、宿主が道具を構え直しても見張り
  // （`useDraftSwitchGuard`）は「捨てますか」を出さない（教訓 5.95）。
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

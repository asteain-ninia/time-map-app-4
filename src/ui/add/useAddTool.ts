// U23 — the add-tool interaction hook (FR-76 / FR-77 / FR-78, 教訓 5.2 / 5.7 /
// 5.11 / 5.15 / 5.22).
//
// UI layer: holds the TRANSIENT add state (the {@link AddSession} + the flow
// phase) and drives the whole interaction — start → click vertices (with snap) →
// complete shape → property form → save / cancel. It delegates ALL domain
// decisions to the pure U23 domain core (session machine / shape validation /
// snap priority / proposal assembly) and ALL persistence to the injected U13
// adapter; it never mutates shared domain state (教訓 5.22 確定までの非破壊).
//
// 不変条件 (spec §目的):
//   - 教訓 5.2 全経路で破棄: the session is discarded through the SINGLE
//     `resetSession`契約 on every exit — cancel, save-commit, tool switch, mode
//     switch — via the host-provided `onResetExternally` plumbing AND this hook's
//     own resets. Re-start clears any残存 (start replaces the slot).
//   - 教訓 5.7 完了トリガー: the line/face COMPLETE trigger and the property-form
//     SAVE trigger are both wired to real logic here (`completeShape` / `save`).
//   - 教訓 5.15 / 5.16: the anchor start is the host-supplied current TimePoint
//     (complete value), never the system clock.
//   - 教訓 5.11: after a commit the host re-resolves selection from the new
//     feature id the proposal carries.

import { useCallback, useMemo, useRef, useState } from 'react';
import { timePointKey } from '../../domain/anchor-id';
import type { ProcessProgress } from '../../domain/consistency';
import type { ProgressRequest } from '../shell/process-progress';
import { PROCESS_PROGRESS_STRINGS } from '../shell/strings';
import { useProcessRun } from '../shell/useProcessRun';

import {
  ADD_TOOL_KIND,
  CONFIRM_STATUS,
  PARENT_UNSET,
  UNDO_RESULT,
  assembleAddProposal,
  draftLookupCoordinates,
  joinedFaceShape,
  chosenParentOf,
  parentSelectableFor,
  canCircleWorld,
  canConfirm,
  circleWorld,
  clearPreview,
  confirmShape,
  placedVertices,
  firstPointWithin,
  besideFirst,
  pressFirst,
  flipLandSide,
  terminalAroundAll,
  placedVertex,
  placeVertex,
  readCircling,
  resetSession,
  resolveSnap,
  revalidateParent,
  setGridSnap,
  setParentSelection,
  startSession,
  undoVertex,
  updatePreview,
  type AddIdPorts,
  type AddProposal,
  type AddSession,
  type AddToolKind,
  type ParentCandidate,
  type ParentSelection,
  type PreviewSnap,
  type ProximityCandidate,
  type ShapeDraft,
  type ShapeRejection,
} from '../../domain/add/index';
import type { WorldCoordinate } from '../../domain/coordinate';
import { isWorldLatitude } from '../../domain/geo/latitude';
import { circlingProblem, VERTEX_REUSE, vertexReuseOf } from '../../domain/world-ring/circling-draft';
import { readOutlinePress } from '../../domain/world-ring/pole-press';
import type { GridSpacingDeg } from '../../domain/basemap/grid';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import type { NewFeatureProperties } from '../../domain/feature';
import type { FeatureId, VertexId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

import { croppedProposal, cropToParent } from '../../domain/add/crop';
import type { WorldArea } from '../../domain/world-ring/world-ring';
import type { AddSnapPorts } from './snap-ports';
import { typedFieldsOf, type TypedFields } from './add-draft-store';
import { ADD_STRINGS, ADD_TEXT, shapeRejectionMessage } from './strings';
import { withReportHint } from '../strings';

/** 確定した追加について、状態行の結果に添えること。 */
export interface AddCommittedInfo {
  /** 吸着して共有した、既存の頂点の数。 */
  readonly sharedVertexCount: number;
  /** 左右の端がつながる面を、一周の輪郭に書き直したか（B665）。 */
  readonly endsJoined: boolean;
  readonly cropped?: true;
}

// --- The U13 adapter (the layer-crossing contract; 教訓 5.33) ----------------

/**
 * Start the consistency process for the add proposal and return its result
 * (U13「プロセス開始」). Generic over the opaque domain state `S`; the host binds
 * this to U13's `startProcess(current, proposal, ports)` via a thin closure. This
 * hook depends only on this signature (spec §依存, fixed by both-side tests).
 */
export type StartAddProcess<S> = (proposal: AddProposal) => ProcessResult<S>;
export type StartAddProcessWithProgress<S> = (proposal: AddProposal, request: ProgressRequest<S>) => void;

// --- Flow phase (型経由の分岐; 教訓 5.19) -----------------------------------

export const ADD_PHASE = {
  /** No add in progress (no tool active / session discarded). */
  Idle: 'idle',
  /** Collecting clicks: placing / previewing vertices. */
  Drawing: 'drawing',
  /** Shape confirmed; the property form is open awaiting save (FR-76). */
  PropertyForm: 'propertyForm',
  /** Save started U13 and it returned conflicts: confirmation paused (FR-62). */
  ConflictPaused: 'conflictPaused',
  /** U13 rejected the save; a Japanese message is shown (FR-115). */
  Rejected: 'rejected',
} as const;

export type AddPhase = (typeof ADD_PHASE)[keyof typeof ADD_PHASE];

// --- Hook options -----------------------------------------------------------

export interface UseAddToolOptions<S> {
  readonly parentCandidates?: readonly ParentCandidate[] | undefined;
  readonly facesContaining?: AddSnapPorts['facesContaining'] | undefined;
  readonly parentLand?: AddSnapPorts['parentLand'] | undefined;
  /** The current timeline time = the anchor start (教訓 5.15 / 5.16). */
  readonly currentTime: TimePoint;
  /** The project grid spacing (FR-13) for grid snap. */
  readonly gridSpacing: GridSpacingDeg;
  /** Injected ID minting (NFR 5.8 / 教訓 5.37). */
  readonly ids: AddIdPorts;
  /** Mint a fresh ring id (face only). */
  readonly nextRingId: () => import('../../domain/ids').RingId;
  /** The U13 process-start adapter. */
  readonly startProcess: StartAddProcess<S>;
  readonly startProcessWithProgress?: StartAddProcessWithProgress<S>;
  readonly captureSaveGuard?: () => () => boolean;
  /**
   * Called when U13 commits: the host swaps the new domain state in and
   * re-resolves selection from `newFeatureId` (教訓 5.11). The hook does NOT touch
   * the store directly — it reports the result so the single store-write path
   * stays in the host.
   */
  readonly onCommitted: (
    result: ProcessResult<S>,
    newFeatureId: FeatureId,
    committed?: AddCommittedInfo,
  ) => void;
  /** Called when U13 returns conflicts: the host opens the conflict-resolution flow. */
  readonly onConflicts?: ((result: ProcessResult<S>, proposal: AddProposal) => void) | undefined;
  /**
   * Resolve the nearest existing-vertex proximity candidate for a raw click
   * (FR-31; U10/U24-backed). Returns null when none is within snap distance. The
   * hook never re-implements the distance test (spec §やらないこと).
   *
   * **吸着の ON/OFF・許容 px も供給元が持つ**（増分 3）。切ってあるときは供給元が null を
   * 返す。ここで二重に判定しない（教訓 5.29 単一真実源）。**どの種類の地物の頂点を候補に
   * するか**（描いている道具と同じ種類だけ）も供給元が決めるので、描いている道具を渡す。
   */
  readonly resolveProximity?:
    | ((raw: WorldCoordinate, tool: AddToolKind) => AddProximityCandidate | null)
    | undefined;
  /**
   * FR-29: その座標が内側か境界の上にある末端地物の全部（内側のものが先）。U10 の当たり判定が供給する。線・点には
   * 排他が無いので、フックが道具の種類で先に振り分ける（教訓 5.25）。
   *
   * 真偽ではなく相手を返すのは、面の中に最初の下位領域を描く操作を許すためである。置いた頂点の全部に共通する
   * 末端地物があるかで見分ける（`terminalAroundAll`）。名前も同じ 1 回の解決から返す（教訓 5.46）。
   */
  readonly terminalsAt?: ((coordinate: WorldCoordinate) => readonly AddTerminalHit[]) | undefined;
  /**
   * 既存の頂点の、現在の記録における座標（無ければ null）。点を打った後に記録が変わって（編集メニューの「元に戻す」
   * など）、吸着先の頂点が消えたか動いたかを、保存時に確認する。渡さなければ確認しない。
   */
  readonly vertexBodyOf?: ((vertexId: VertexId) => WorldCoordinate | null) | undefined;
}

/** FR-29 の当たり: どの末端地物の内側／境界の上か（`name` は引けなければ null ―― U-1）。 */
export interface AddTerminalHit {
  readonly featureId: FeatureId;
  readonly name: string | null;
  /**
   * 拒否メッセージに出す **その面の呼び方**（増分 3 の手直し B3）。上位領域と種別ラベルが
   * 取得できれば「デーレ共和国の州『ガロアミド州』」の形になる。取得できなければ「『◯◯』」だけ。
   * 名前がまったく取得できなければ null。
   */
  readonly where?: string | null;
  /**
   * 内側ではなく **境界（線）の上**に載っているか（増分 3 の手直し B1）。境界の上は FR-29 では
   * 拒否しない（隣どうしが角を共有するのは正しい使い方）が、入れ子の判定では「その面の側」に
   * 数える。
   */
  readonly onBoundary?: boolean;
}

/**
 * 近接候補（FR-31）に **既存の頂点 id** を足したもの（増分 3）。
 *
 * ドメインの {@link ProximityCandidate} は「吸着後の座標」と「持ち主の地物」しか持たない。
 * ところが共有頂点の実体は **同じ `VertexId` を 2 つの地物が参照していること**なので、
 * 新しい地物に同じ id を持たせるには「どの頂点か」が要る。`resolveSnap` は余分な項を
 * 見ないので、ドメイン側（`domain/add/snap.ts`）には手を入れずに済む。
 */
export interface AddProximityCandidate extends ProximityCandidate {
  readonly vertexId: VertexId;
  /**
   * 吸着先の頂点の **保存されている座標**（＝その頂点の「体」）。
   *
   * `coordinate`（{@link ProximityCandidate} 側）は **押した位置と同じ周回**へ寄せた値で、
   * 下書きの連続経度の枠に合わせてある。地図を日付変更線の向こうへパンして描いていると、
   * この 2 つは 360 度ちょうど食い違う。
   *
   * **どちらも要る**:
   *  - 下書きには `coordinate`（周回を合わせた値）を入れる。入れないと、下書きの点が押した所から
   *    1 周離れた所に置かれる。
   *  - 保存する体には `bodyCoordinate`（元の値）を使う。共有頂点は 2 つの地物が同じ id を
   *    指すことなので、**体が食い違ってはいけない**（読み込みの整合チェックが咎める）。
   *    読み込み側はリングごとに ±360 度ずらして連続へ戻すので、体が元の周回のままでも
   *    形は正しく復元される（技術方針 §6.1 / §6.8）。
   */
  readonly bodyCoordinate: WorldCoordinate;
}

/**
 * 点を打った後に消えた・動いた頂点との共有を外す（その頂点は、打った場所に新しく作る）。外さずに保存すると、
 * 吸着した時の座標で隣の頂点を動かし直してしまう。その結果、取り消したはずの移動が戻り、同じ頂点の座標が年ごとに
 * 食い違う。
 */
function withLiveShares(
  draft: ShapeDraft,
  vertexBodyOf: (vertexId: VertexId) => WorldCoordinate | null,
): ShapeDraft {
  return {
    ...draft,
    vertices: draft.vertices.map((v) => {
      if (v.sharedVertexId == null) return v;
      const placedOn = v.sharedVertexCoordinate ?? v.coordinate;
      const body = vertexBodyOf(v.sharedVertexId);
      if (body !== null && body.lon === placedOn.lon && body.lat === placedOn.lat) return v;
      return placedVertex(v.coordinate, null, null, v.touchingTerminalIds);
    }),
  };
}

// --- Hook state surface -----------------------------------------------------

export interface UseAddToolState {
  readonly phase: AddPhase;
  /** The in-progress session, or null when idle (教訓 5.18: null is the真値). */
  readonly session: AddSession | null;
  /** The confirmed shape draft awaiting save (phase PropertyForm), else null. */
  readonly draft: ShapeDraft | null;
  readonly defaultParentId: FeatureId | null;
  readonly croppedArea: WorldArea | undefined;
  /** The Japanese rejection message (phase Rejected), else null. */
  readonly message: string | null;
  /** {@link message} が断りか。上位領域の内側だと知らせる案内（まだ何も断っていない）だけが false。 */
  readonly messageIsRefusal: boolean;
  /** Whether the current session can confirm its shape (FR-76 完了可否). */
  readonly canComplete: boolean;
  readonly saving: boolean;
  readonly progress: ProcessProgress | null;
  /**
   * 点を打つ状態へ戻ったときに引き継いでいる、直前に入力した名前・種別・上位領域（B491）。もう
   * 一度確定して名前欄が開いたら入れ直す。引き継いでいなければ null。
   */
  readonly carriedFields: AddCarriedFields | null;
}

/**
 * 保存が重なりで止まった後や断られた後に、点を打つ段階へ戻るとき持ち越す入力（B491）。名前の欄は
 * 段階が変わると画面から外れるため、保存に渡された値をここで保持する。描きかけを捨てたら一緒に
 * 捨てる。
 */
export interface AddCarriedFields extends TypedFields {
  /** 保存のときに選ばれていた上位領域（選んでいなければ未選択のまま）。 */
  readonly parent: ParentSelection;
}

export interface UseAddToolActions {
  /** Start a fresh add session for `tool` (spec §セッション開始). */
  start(tool: AddToolKind): void;
  /**
   * Place a vertex at a raw click (snap is applied here; FR-78 / FR-31).
   * `suppressSnap` が真なら **既存の頂点への吸着を一時的に切る**（設計書 §I.2:
   * `Ctrl` を押している間。増分 3 の手直し C6）。グリッドへの吸着は切らない
   * ―― 切っているのは「他の地物に吸い寄せられること」だけである。
   *
   * `reachDeg` は、世界を一周した輪の最初の点へ戻ったとみなす近さ（度）。その中では、点を足さずに輪を閉じる。
   * `poleReach` は、面の点を極と読む、地図の端からの近さ（度）。
   */
  placeAt(raw: WorldCoordinate, suppressSnap?: boolean, reachDeg?: number, poleReach?: number): void;
  /** Update the cursor-follow preview (high-frequency; FR-78). */
  preview(raw: WorldCoordinate, suppressSnap?: boolean, reachDeg?: number, poleReach?: number): void;
  /** 1〜2 点の形を、世界を一周する輪郭と決める。決められない置き方なら理由を出す。 */
  circleWorld(): void;
  /** 一周の輪郭か、北極から南極まで届く面の土地を、反対側にする。 */
  flipLandSide(): void;
  /**
   * 吸着のプレビューだけを消す（カーソルの位置はそのまま）。**吸着の設定を変えた瞬間**に呼ぶ。
   * 設定を切ったのに琥珀の輪が残り続けると「切ったのに効いている」ように見える（そのときは
   * カーソルがポップオーバーの上にあるので、次の移動まで消えない）。教訓 5.5。
   */
  clearPreviewSnap(): void;
  /**
   * **ポインタが地図を出たら、カーソルを追う仮の頂点と辺を消す**（B338。所有者の答え 2026-12-11 の問 23）。
   * 吸着の予告とカーソルの位置についての案内も一緒に捨てる。置いた頂点は残す。地図へ戻れば、次の
   * {@link preview} がまた出す。
   */
  clearPreview(): void;
  /** Undo the last placed vertex; at 0 vertices this cancels the add (FR-78). */
  undo(): void;
  /** Cancel the whole add; discard ALL transient state (Escape; 教訓 5.2). */
  cancel(): void;
  /** Toggle grid snap on/off (FR-78). */
  toggleGridSnap(on: boolean): void;
  /**
   * Set the face parent selection (FR-77). `byUser` は、利用者が名前の欄で選んだか（既定値を入れただけなら
   * 偽）。点を打つ段階へ戻るときに持ち越すのは、利用者が選んだ分だけ（B491。形を直すと既定値は変わりうる）。
   */
  chooseParent(parent: ParentSelection, byUser?: boolean): void;
  /**
   * Re-validate the chosen parent against a fresh candidate set after a time
   * change (教訓 5.5); clears an ineligible parent back to unset.
   */
  revalidateParentSelection(candidates: readonly ParentCandidate[]): void;
  /** COMPLETE the shape (line/face complete trigger; 教訓 5.7) → property form. */
  completeShape(): void;
  /** SAVE the anchor (property-form save trigger; 教訓 5.7) → U13. */
  save(properties: NewFeatureProperties): void;
  /** Run the reset契約 on an external tool/mode switch (教訓 5.2 (d)/(e)). */
  resetForSwitch(): void;
  /**
   * **保存が重なりで止まった・断られた局面から、点を打つ局面へ戻る**（B491。所有者の裁定 2026-12-23）。
   * 置いた頂点はそのまま残り、点を足す・最後の点を戻す・確定し直すができる。保存に渡した名前・種別・
   * 上位領域は {@link UseAddToolState.carriedFields} へ持ち越す。ほかの局面では何もしない。
   */
  resumeDrawing(): void;
}

export type UseAddTool = UseAddToolState & UseAddToolActions;

// --- The hook ---------------------------------------------------------------

export function useAddTool<S>(options: UseAddToolOptions<S>): UseAddTool {
  const {
    currentTime,
    gridSpacing,
    ids,
    nextRingId,
    startProcess,
    startProcessWithProgress,
    captureSaveGuard,
    onCommitted,
    onConflicts,
    resolveProximity,
    terminalsAt,
    vertexBodyOf,
    parentCandidates,
    facesContaining,
    parentLand,
  } = options;

  const [session, setSession] = useState<AddSession | null>(null);
  const [phase, setPhase] = useState<AddPhase>(ADD_PHASE.Idle);
  const [draft, setDraft] = useState<ShapeDraft | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // 保存の計算。描き直し・持ち替え・画面の終わりで取りやめる。
  const { busy: saving, progress, run: saveRun } = useProcessRun<S>();
  const [carriedFields, setCarriedFields] = useState<AddCarriedFields | null>(null);
  // 止まった・断られた保存に渡されていた入力（{@link resumeDrawing} が持ち越す元）。
  const pausedFieldsRef = useRef<AddCarriedFields | null>(null);
  // いまの上位領域の選択は、利用者が名前の欄で選んだものか（{@link chooseParent}）。
  const parentChosenByUserRef = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const timeRef = useRef(currentTime);
  timeRef.current = currentTime;
  /**
   * いま出ている文が **カーソルを動かしても消してはいけない**ものか（増分 3）。
   *
   * 出る文には 2 種類ある。①**押した場所についての案内**（「ここは〈バアカ〉の内側です」
   * 「その頂点はもう使っています」）は、カーソルが動けば古くなるので消す ―― 残すと
   * 「次の一手」欄を占領し続け、吸着の予告が出なくなる。②**確定を断った理由**
   * （頂点が足りない・自己交差・世界を半周以上）は、次にどうするかを決めるための文なので
   * **無関係な操作で消さない**（K-7 / 教訓 5.12）。
   */
  const [messageSticky, setMessageSticky] = useState(false);
  // カーソルの位置について最後に出した文が、断りでなく入れ子の案内か（{@link preview}）。
  const [hoverIsGuide, setHoverIsGuide] = useState(false);

  // クリック 1 回分の判定（吸着 → FR-29 のチェック）を **状態更新関数の外**で済ませるための参照。
  // 拒否のメッセージを出すには「置けなかった」ことを状態更新の外へ伝える必要があるが、更新関数の
  // 中で `setMessage` を呼ぶのは副作用を実行する場所として正しくない（React 18 の厳格モードは
  // 更新関数を 2 回呼ぶ）。
  const sessionRef = useRef<AddSession | null>(null);
  sessionRef.current = session;
  // カーソル移動は描画フレームまで遅れて届く（`AddToolController` の間引き）。確定より前に
  // 予約された移動が確定の後に届いても、プレビューを戻さないために現在の段階を ref で読む。
  const phaseRef = useRef<AddPhase>(phase);
  phaseRef.current = phase;

  // The SINGLE reset契約 every exit path funnels through (教訓 5.2). Discards the
  // session, the confirmed draft and any message together.
  const discard = useCallback(() => {
    saveRun.cancel();
    sessionRef.current = null;
    draftRef.current = null;
    phaseRef.current = ADD_PHASE.Idle;
    pausedFieldsRef.current = null;
    parentChosenByUserRef.current = false;
    setCarriedFields(null);
    setSession(resetSession()); // null
    setDraft(null);
    setMessage(null);
    setMessageSticky(false);
    setPhase(ADD_PHASE.Idle);
  }, [saveRun]);

  const start = useCallback(
    (tool: AddToolKind) => {
      saveRun.cancel();
      // Start replaces the slot — any残存 from a prior session is dropped
      // (教訓 5.2 (a)). Carry the current grid-snap preference forward.
      const prevGridSnap = session?.gridSnap ?? false;
      const fresh = startSession(tool, prevGridSnap);
      // **写しも同じ入力の中で更新する**（増分 3 の手直し D3）。保存のあとは待機に戻り、
      // 最初の地図クリックで作図を始めるので、1 回の pointerdown の中で `start` →
      // `placeAt` と続けて呼ぶ。React の state はこの入力が終わるまで反映されないので、
      // 写しを先に更新しておかないと最初の 1 点が黙って落ちる（教訓 5.7 の型の欠陥）。
      sessionRef.current = fresh;
      draftRef.current = null;
      phaseRef.current = ADD_PHASE.Drawing;
      // 別の図形を描き始めたら、前の図形の入力は持ち越さない（B491）。
      pausedFieldsRef.current = null;
      parentChosenByUserRef.current = false;
      setCarriedFields(null);
      setDraft(null);
      setMessage(null);
      setMessageSticky(false);
      setSession(fresh);
      setPhase(ADD_PHASE.Drawing);
    },
    [session, saveRun],
  );

  // 同じカーソル位置・設定なら、予告と配置は同じ吸着・判定を通る。共有頂点の体は保存された周回で
  // 判定する（snap-trace-border / 教訓 5.45）。
  const resolvePlacement = useCallback(
    (current: AddSession, raw: WorldCoordinate, suppressSnap: boolean, poleReach: number) => {
      const nearest = (at: WorldCoordinate) => suppressSnap || !toolCanShare(current.tool)
        ? null : (resolveProximity?.(at, current.tool) ?? null);
      // 面の輪郭は、地図の端と外を押すと極の点になる。線と点は、地図の外を断る。
      const { point, near: proximity } = current.tool === ADD_TOOL_KIND.Face
        ? readOutlinePress(raw, poleReach, nearest)
        : { point: raw, near: nearest(raw) };
      const resolved = resolveSnap({ raw: point, gridSnap: current.gridSnap, gridSpacing, proximity });
      if (blocksSharedVertexReuse(current, proximity)) {
        return { resolved, proximity, touching: [], nestingIn: undefined, refusal: ADD_STRINGS.snapAlreadyUsed };
      }
      if (!isWorldLatitude(resolved.coordinate.lat)) {
        return { resolved, proximity, touching: [], nestingIn: undefined, refusal: ADD_STRINGS.outsideWorldRefused };
      }
      const touching = current.tool === ADD_TOOL_KIND.Face
        ? (terminalsAt?.(proximity?.bodyCoordinate ?? resolved.coordinate) ?? [])
        : [];
      // 境界は拒否しない。内側は、置いたすべての頂点とこの点に共通する末端地物があるときだけ
      // 許可する。
      const inside = touching.find((hit) => hit.onBoundary !== true);
      const around = inside === undefined ? undefined : terminalAroundAll(current, touching);
      const refusal = inside !== undefined && around === undefined ? hoverName(inside, false) : null;
      return { resolved, proximity, touching, nestingIn: around, refusal };
    },
    [gridSpacing, resolveProximity, terminalsAt],
  );

  const placeAt = useCallback(
    (raw: WorldCoordinate, suppressSnap = false, reachDeg = 0, poleReach = 0) => {
      const current = sessionRef.current;
      if (current === null) return;
      const nearFirst = firstPointWithin(current, raw, reachDeg) !== null;
      if (!suppressSnap && nearFirst) {
        setMessage(null);
        setMessageSticky(false);
        const near = resolveProximity?.(current.vertices[0]!.coordinate, current.tool) ?? null;
        setSession((s) => (s === null ? s : pressFirst(s, near)));
        return;
      }
      const { resolved, proximity, touching, refusal } = resolvePlacement(current, raw, suppressSnap, poleReach);
      if (refusal !== null) {
        setMessage(refusal);
        setMessageSticky(false);
        setHoverIsGuide(false);
        return;
      }
      setMessage(null);
      // 形が変わったので、以前の確定を断った文は次の場所の予告を遮らない。
      setMessageSticky(false);
      setSession((s) => {
        if (s === null) return s;
        // 吸着を切って最初の点のすぐ横に置くのは、点をそこへ足す操作で、最初の点を押した後の点ではない。
        const before = nearFirst ? besideFirst(s) : s;
        const shared = alreadyShares(placeVertex(before, resolved.coordinate), proximity?.vertexId ?? null) ? null : proximity;
        return placeVertex(
          before,
          resolved.coordinate,
          shared === null ? null : resolved.sharedCandidateId,
          shared?.vertexId ?? null,
          touching.map((hit) => hit.featureId),
          shared?.bodyCoordinate ?? null,
        );
      });
    },
    [resolvePlacement, resolveProximity],
  );

  const preview = useCallback(
    (raw: WorldCoordinate, suppressSnap = false, reachDeg = 0, poleReach = 0) => {
      if (phaseRef.current !== ADD_PHASE.Drawing) return;
      const current = sessionRef.current;
      if (current === null) return;
      const first = firstPointWithin(current, raw, reachDeg);
      if (first !== null && !suppressSnap) {
        setMessage((currentMessage) => (messageSticky ? currentMessage : null));
        setSession((s) => (s === null ? s : updatePreview(s, first)));
        return;
      }
      const { resolved, proximity, nestingIn, refusal } = resolvePlacement(current, raw, suppressSnap, poleReach);
      const previewSnap: PreviewSnap | null = proximity === null
        ? null : { coordinate: proximity.coordinate, sharedCandidateId: proximity.featureId };
      // 拒否の通知は通常の吸着予告に優先する。許可された共有頂点では従来どおり吸着予告を、それ
      // 以外の許可された内側では入れ子の予告を使う。
      const hoverNotice = refusal ?? (proximity === null && nestingIn !== undefined ? hoverName(nestingIn, true) : null);
      setMessage((currentMessage) => (messageSticky ? currentMessage : hoverNotice));
      setHoverIsGuide(refusal === null);
      setSession((s) => (s === null ? s : updatePreview(s, resolved.coordinate, previewSnap)));
    },
    [resolvePlacement, messageSticky],
  );

  const clearPreviewSnap = useCallback(() => {
    setSession((current) => {
      if (current === null || current.previewSnap === null) return current;
      return { ...current, previewSnap: null };
    });
  }, []);

  const clearPreviewAction = useCallback(() => {
    setSession((s) => (s === null ? s : clearPreview(s)));
    // カーソルの位置についての案内も古くなる。確定を断った理由は残す（`preview` と同じ規則）。
    setMessage((currentMessage) => (messageSticky ? currentMessage : null));
  }, [messageSticky]);

  const undo = useCallback(() => {
    if (session === null) return;
    const result = undoVertex(session);
    if (result.kind === UNDO_RESULT.Cancelled) {
      // Undo at 0 vertices backs out of the add entirely (spec §注意点): run the
      // single reset契約 (教訓 5.2).
      discard();
      return;
    }
    // 点を全部戻したら、その図形はもう無い。次に描くのは別の図形なので、前の入力は持ち越さない（B491）。
    if (result.session.vertices.length === 0) {
      pausedFieldsRef.current = null;
      parentChosenByUserRef.current = false;
      setCarriedFields(null);
    }
    setSession(result.session);
    setMessage(null);
    setMessageSticky(false);
  }, [session, discard]);

  const cancel = useCallback(() => {
    discard();
  }, [discard]);

  const toggleGridSnap = useCallback((on: boolean) => {
    setSession((current) => (current === null ? current : setGridSnap(current, on)));
  }, []);

  const circleWorldAction = useCallback(() => {
    const current = sessionRef.current;
    if (current === null || !canCircleWorld(current)) return;
    const circled = circleWorld(current);
    const reading = readCircling(circled);
    const problem = reading === null ? null : circlingProblem(reading.ring);
    setMessage(problem === null ? null : rejectionToMessage({ kind: problem }));
    setMessageSticky(problem !== null);
    if (problem === null) setSession(circled);
  }, []);

  const flipLandSideAction = useCallback(() => {
    setSession((current) => (current === null ? current : flipLandSide(current)));
  }, []);

  const chooseParent = useCallback((parent: ParentSelection, byUser = false) => {
    parentChosenByUserRef.current = byUser;
    if (byUser && phaseRef.current === ADD_PHASE.PropertyForm) {
      setMessage(null);
      setMessageSticky(false);
    }
    setSession((current) => (current === null ? current : setParentSelection(current, parent)));
  }, []);

  const revalidateParentSelection = useCallback((candidates: readonly ParentCandidate[]) => {
    setSession((current) => {
      if (current === null) return current;
      const eligible = new Set<FeatureId>(candidates.map((c) => c.featureId));
      return revalidateParent(current, eligible);
    });
  }, []);

  // COMPLETE trigger (教訓 5.7): validate the shape; on success open the property
  // form, on failure surface the Japanese message and stay in Drawing.
  const completeShape = useCallback(() => {
    setSession((current) => {
      if (current === null) return current;
      const result = confirmShape(current);
      if (result.status === CONFIRM_STATUS.Rejected) {
        setMessage(rejectionToMessage(result.rejection));
        setMessageSticky(true); // 確定を断った理由は、カーソルを動かしても消さない。
        return current; // stay in Drawing; nothing recorded (教訓 5.22).
      }
      setDraft(result.draft);
      setMessage(null);
      setMessageSticky(false);
      setPhase(ADD_PHASE.PropertyForm);
      // カーソルを追う辺・仮の頂点・琥珀の輪は「次に置く点」のプレビューなので、確定したら捨てる。
      // 残すと、確定ボタンへ向かったポインタが地図を出た位置までの辺が、保存まで地図に残る。
      return clearPreview(current);
    });
  }, []);

  // 置いた点をすべて含み、土地が重なる面のうち選べるいちばん内側のもの。
  // 一周の輪郭は点だけでは土地の側を決められない。左右の端をつないだ面は描いた土地で判定できる。
  const defaultParentId = useMemo(() => {
    if (draft === null || !parentSelectableFor(draft.kind) || facesContaining === undefined) return null;
    if (draft.kind === ADD_TOOL_KIND.Face && draft.circlingSide !== undefined && draft.joinedHoles === undefined) return null;
    const known = new Set((parentCandidates ?? []).map((c) => c.featureId));
    return facesContaining(draftLookupCoordinates(draft), joinedFaceShape(draft)).find((id) => known.has(id)) ?? null;
  }, [parentCandidates, facesContaining, draft]);

  // 持ち越した選択を含め、描いた所の上位領域以外を選んだら元の形を使う。
  const selected = session === null ? undefined : chosenParentOf(session.parent);
  const crop = useMemo(() => {
    if (draft === null || defaultParentId === null || selected !== defaultParentId || parentLand === undefined) return undefined;
    return cropToParent(draft, parentLand(defaultParentId));
  }, [draft, defaultParentId, selected, parentLand, parentCandidates]);
  const cropMessage = crop?.kind === 'empty' ? ADD_STRINGS.noParentLand
    : crop?.kind === 'failed' ? ADD_STRINGS.cropFailed : null;

  // SAVE trigger (教訓 5.7): assemble the indivisible proposal and run U13. Branch
  // on the discriminated result (受け入れ基準 2).
  const save = useCallback(
    (properties: NewFeatureProperties) => {
      const current = session;
      const confirmedDraft = draft;
      if (current === null || confirmedDraft === null || saveRun.current !== null) return;
      if (startProcessWithProgress !== undefined && (sessionRef.current !== current ||
        draftRef.current !== confirmedDraft || phaseRef.current !== ADD_PHASE.PropertyForm)) return;
      if (crop !== undefined && crop.kind !== 'cropped') return;
      const original = assembleAddProposal({
        draft: vertexBodyOf === undefined ? confirmedDraft : withLiveShares(confirmedDraft, vertexBodyOf),
        properties,
        parent: current.parent,
        currentTime,
        ids,
        nextRingId,
      });
      const proposal = crop === undefined ? original
        : croppedProposal(original, crop.area, { nextVertexId: ids.nextVertexId, nextRingId });
      if (proposal === undefined) {
        setMessage(ADD_STRINGS.cropFailed);
        setMessageSticky(true);
        return;
      }
      // 止まった・断られたときに点を打つ局面へ戻れるよう、渡された入力を覚える（B491）。
      const typed: AddCarriedFields = {
        ...typedFieldsOf(properties),
        parent: parentChosenByUserRef.current ? current.parent : PARENT_UNSET,
      };
      const accept = (result: ProcessResult<S>): void => {
        switch (result.status) {
          case PROCESS_STATUS.Committed:
            // 教訓 5.11: hand the result + new feature id to the host to swap state
            // and re-resolve selection. Then discard ALL transient state (教訓 5.2).
            onCommitted(result, proposal.featureId, {
              sharedVertexCount: proposal.snapshot.sharedCandidateIds.size,
              endsJoined: proposal.snapshot.endsJoined === true,
              ...(proposal.snapshot.cropped ? { cropped: true } : {}),
            });
            discard();
            break;
          case PROCESS_STATUS.ConflictsPending:
            // FR-62: pause confirmation; the host opens the conflict flow. The
            // session/draft are kept (the edit is paused, not abandoned) until the
            // conflict flow commits (the host re-arms the tool) or cancels (the host
            // calls {@link resumeDrawing}).
            setMessage(null);
            pausedFieldsRef.current = typed;
            phaseRef.current = ADD_PHASE.ConflictPaused;
            setPhase(ADD_PHASE.ConflictPaused);
            onConflicts?.(result, proposal);
            break;
          case PROCESS_STATUS.Rejected:
            // FR-115 / 117: show the Japanese message; record nothing (教訓 5.22).
            setMessage(
              result.kind === 'internal-error' ? withReportHint(result.message) : result.message,
            );
            setMessageSticky(true);
            pausedFieldsRef.current = typed;
            phaseRef.current = ADD_PHASE.Rejected;
            setPhase(ADD_PHASE.Rejected);
            break;
        }
      };
      if (startProcessWithProgress === undefined) {
        accept(startProcess(proposal));
        return;
      }
      const hostCurrent = captureSaveGuard?.() ?? (() => true);
      // 下書きの年の関門と同じく、同じ粒度・年月日の書き直しは動きとみなさない。
      const savedTimeKey = timePointKey(currentTime);
      saveRun.start((request) => startProcessWithProgress(proposal, request), {
        isCurrent: () =>
          sessionRef.current === current &&
          draftRef.current === confirmedDraft && phaseRef.current === ADD_PHASE.PropertyForm &&
          timePointKey(timeRef.current) === savedTimeKey && hostCurrent(),
        onFinished: (result) => {
          if (result !== undefined) accept(result);
          else if (draftRef.current === confirmedDraft) {
            setMessage(PROCESS_PROGRESS_STRINGS.staleSave);
            setMessageSticky(true);
          }
        },
      });
    },
    [
      session,
      draft,
      crop,
      currentTime,
      ids,
      nextRingId,
      vertexBodyOf,
      startProcess,
      startProcessWithProgress,
      captureSaveGuard,
      saveRun,
      onCommitted,
      onConflicts,
      discard,
    ],
  );

  const resetForSwitch = useCallback(() => {
    discard();
  }, [discard]);

  const resumeDrawing = useCallback(() => {
    const from = phaseRef.current;
    if (from !== ADD_PHASE.ConflictPaused && from !== ADD_PHASE.Rejected) return;
    // 確定した形（`draft`）は捨て、置いた頂点（`session`）で作図へ戻る。もう一度確定すれば形は作り直す。
    draftRef.current = null;
    phaseRef.current = ADD_PHASE.Drawing;
    setDraft(null);
    setCarriedFields(pausedFieldsRef.current);
    // 上位領域の選択は持ち越し用だけに残し、描きかけのデータからは外す。形を直すと既定の上位領域は
    // 変わりうる。残したままだと、次に開いた欄が「最上位」を表示しているのに、以前の既定の面を
    // 上位領域として保存してしまう。
    parentChosenByUserRef.current = false;
    setSession((current) => (current === null ? current : setParentSelection(current, PARENT_UNSET)));
    // 拒否された理由は、修正の手がかりになるため次の操作まで残す（確定を拒否した理由と同じ扱い。
    // K-7）。重なりで止まった場合はメッセージを持たない。
    if (from === ADD_PHASE.ConflictPaused) {
      setMessage(null);
      setMessageSticky(false);
    }
    setPhase(ADD_PHASE.Drawing);
  }, []);

  const canComplete = useMemo(
    () => (session === null ? false : canConfirm(session)),
    [session],
  );

  return {
    phase,
    session,
    draft,
    defaultParentId,
    croppedArea: crop?.kind === 'cropped' ? crop.area : crop === undefined ? undefined : [],
    message: cropMessage ?? message,
    messageIsRefusal: cropMessage !== null || (message !== null && (messageSticky || !hoverIsGuide)),
    canComplete,
    saving,
    progress,
    carriedFields,
    start,
    placeAt,
    preview,
    clearPreviewSnap,
    clearPreview: clearPreviewAction,
    undo,
    cancel,
    toggleGridSnap,
    circleWorld: circleWorldAction,
    flipLandSide: flipLandSideAction,
    chooseParent,
    revalidateParentSelection,
    completeShape,
    save,
    resetForSwitch,
    resumeDrawing,
  };
}

// --- helpers ----------------------------------------------------------------

/**
 * その道具が **共有頂点を作ってよいか**（増分 3 の手直し 2 回目 / 司令塔の決定 3）。
 *
 * 点情報はどの地物とも頂点を共有しない（FR-30。共有頂点を作れるのは面情報どうしと線情報どうし
 * だけ）。都市（点情報）が国境の角と繋がって一緒に動くのは意味が通らない。吸着の候補を
 * 「描いている道具と同じ種類の頂点だけ」に絞るのは供給元 `ui/add/snap-ports.ts` で、ここは
 * 点の道具のときに供給元へ問い合わせもしない（カーソルが動くたびの当たり判定を回さない）。
 */
function toolCanShare(tool: AddToolKind): boolean {
  return tool !== ADD_TOOL_KIND.Point;
}

/** 作図中の形が、既存の頂点 `vertexId` をもう共有しているか。 */
function alreadyShares(session: AddSession, vertexId: VertexId | null): boolean {
  return vertexId !== null && placedVertices(session).some((v) => v.sharedVertexId === vertexId);
}

/**
 * 面・線の作図で同じ共有頂点を再び使うことを断る判定。押す前の予告と
 * 置くときの両方から使う。吸着していない点の形の妥当性は別の検査が見る。
 *
 * 線は自分と交わってよい（FR-32）ので、始点へ戻る・途中の頂点をもう一度通る・来た道を戻ることができる。1 本の線の
 * 2 か所が同じ共有頂点を使うことはできないので、2 回目からは同じ位置に共有しない頂点を置く（`placeAt`）。断るのは、
 * 直前に置いた頂点と同じ共有頂点だけである。共有しない頂点の所を続けて押した長さ 0 の辺は、完了の判定が断る。
 *
 * 面は、同じ頂点を地図の右の端と左の端で 1 度ずつ通れる（B665）。2 回目は、線と同じく共有しない頂点を置く。
 */
function blocksSharedVertexReuse(session: AddSession, near: AddProximityCandidate | null): boolean {
  if (near === null) return false;
  const { vertexId } = near;
  if (session.tool === ADD_TOOL_KIND.Face) {
    const points = placedVertices(placeVertex(session, near.coordinate));
    return vertexReuseOf(points.map((v) => v.coordinate), (i) => points[i]!.sharedVertexId === vertexId) === VERTEX_REUSE.SameTurn;
  }
  return session.vertices.at(-1)?.sharedVertexId === vertexId;
}

function rejectionToMessage(rejection: ShapeRejection): string {
  return shapeRejectionMessage(rejection);
}

/**
 * カーソルが面の内側にあるときに表示する案内文（増分 3 の手直し B3）。入れ子になるなら「このまま
 * 全部内側に打つと〜の中の領域になります」、そうでなければ**押したら断られる**ことを事前に
 * 表示する。文言は操作後の拒否メッセージと同じ箇所で生成し、内容が食い違わないようにする。
 */
function hoverName(hit: AddTerminalHit, nesting: boolean): string {
  const where = hit.where ?? (hit.name === null || hit.name === '' ? null : ADD_TEXT.quotedName(hit.name));
  if (nesting) {
    return hit.name === null || hit.name === ''
      ? ADD_STRINGS.insideTerminalNestingUnnamed
      : ADD_STRINGS.insideTerminalNesting(hit.name);
  }
  return where === null || where === ''
    ? ADD_STRINGS.insideTerminalRefusedUnnamed
    : ADD_STRINGS.insideTerminalRefused(where);
}

// Re-export the default parent (unset) for convenience at call sites.
export { PARENT_UNSET };

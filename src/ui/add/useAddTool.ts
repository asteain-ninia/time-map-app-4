// U23: 追加の道具の操作（FR-76 / FR-77 / FR-78）。
//
// 作図の途中の状態（{@link AddSession} と段階）を持ち、始める → 点を打つ（吸着つき）→ 形を確定する → 属性を入れる → 保存か
// やめる、を進める。判断はドメイン層の純粋関数に、保存は渡された U13 の口に任せ、確定するまで共有の状態を変えない（教訓 5.22）。
//
// - 作図の途中の状態は、やめる・保存・道具やモードの切り替えのどれでも `resetSession` で捨てる（教訓 5.2）。
// - 歴史の錨の始まりは、呼び出し側が渡す現在の TimePoint で、パソコンの時計は使わない（教訓 5.15 / 5.16）。
// - 確定した後の選び直しは、提案が持つ新しい地物の id で、呼び出し側が行う（教訓 5.11）。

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
  canCircleWorld,
  canConfirm,
  circleWorld,
  clearPreview,
  confirmShape,
  firstPointWithin,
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
import { circlingProblem } from '../../domain/world-ring/circling-draft';
import { readOutlinePress } from '../../domain/world-ring/pole-press';
import type { GridSpacingDeg } from '../../domain/basemap/grid';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import type { NewFeatureProperties } from '../../domain/feature';
import type { FeatureId, VertexId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

import { typedFieldsOf, type TypedFields } from './add-draft-store';
import { ADD_STRINGS, ADD_TEXT, shapeRejectionMessage } from './strings';
import { withReportHint } from '../strings';

// --- The U13 adapter (the layer-crossing contract; 教訓 5.33) ----------------

/** 追加の提案で整合性の処理を始め、結果を返す。呼び出し側が U13 の `startProcess(current, proposal, ports)` につなぐ。 */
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
   * U13 が確定したときに呼ぶ。呼び出し側が新しい状態に入れ替え、`newFeatureId` で選び直す（教訓 5.11）。ストアへ書くのは
   * 呼び出し側だけにする。
   */
  readonly onCommitted: (
    result: ProcessResult<S>,
    newFeatureId: FeatureId,
    /** 既存の頂点をいくつ共有したか。状態行の「直前の結果」に「既存の頂点 2 個を共有しました」と添える。 */
    committed?: { readonly sharedVertexCount: number },
  ) => void;
  /** Called when U13 returns conflicts: the host opens the conflict-resolution flow. */
  readonly onConflicts?: ((result: ProcessResult<S>, proposal: AddProposal) => void) | undefined;
  /**
   * 押した位置の近くにある既存の頂点を返す（FR-31）。無いか、吸着を切っていれば null。吸着のオン・オフ、許容 px、どの種類の
   * 地物を候補にするかは、渡す側が決め、ここでは判定しない（教訓 5.29）。
   */
  readonly resolveProximity?:
    | ((raw: WorldCoordinate, tool: AddToolKind) => AddProximityCandidate | null)
    | undefined;
  /**
   * FR-29: その座標が内側か境界の上にある末端地物の全部（内側のものが先）。線と点には排他が無いので、道具の種類で先に分ける
   * （教訓 5.25）。真偽でなく相手を返すのは、面の中に最初の下位領域を描けるようにするためである。置いた頂点の全部に共通する
   * 末端地物があるかで見分ける（`terminalAroundAll`）。名前も同じ結果から作る（教訓 5.46）。
   */
  readonly terminalsAt?: ((coordinate: WorldCoordinate) => readonly AddTerminalHit[]) | undefined;
  /**
   * 既存の頂点の、いまの記録での座標（無ければ null）。打った後に記録が変わって（編集メニューの「元に戻す」など）、
   * 吸着先の頂点が消えた・動いたかを、保存のときに確かめる。渡さなければ確かめない。
   */
  readonly vertexBodyOf?: ((vertexId: VertexId) => WorldCoordinate | null) | undefined;
}

/** FR-29 の当たり: どの末端地物の内側／境界の上か（`name` は引けなければ null ―― U-1）。 */
export interface AddTerminalHit {
  readonly featureId: FeatureId;
  readonly name: string | null;
  /**
   * 断り文に出す、その面の呼び方。上位領域と種別ラベルが引ければ「デーレ共和国の州『ガロアミド州』」、引けなければ「『◯◯』」。
   * 名前が無ければ null。
   */
  readonly where?: string | null;
  /**
   * 境界の上に載っているか。FR-29 では断らない（隣どうしが角を共有するのは正しい）が、入れ子の見分けでは「その面の側」に
   * 数える。
   */
  readonly onBoundary?: boolean;
}

/**
 * 近接候補（FR-31）に、既存の頂点の id を足したもの。共有頂点は、2 つの地物が同じ `VertexId` を引くことなので、新しい地物に
 * 同じ id を持たせるために要る。
 */
export interface AddProximityCandidate extends ProximityCandidate {
  readonly vertexId: VertexId;
  /**
   * 吸着先の頂点の、保存されている座標。`coordinate` は、押した位置と同じ周回へ寄せた値なので、地図を日付変更線の向こうへ
   * 動かして描いていると、360 度違う。
   *
   *  - 作図には `coordinate` を使う。使わないと、点が 1 周離れた所に置かれる。
   *  - 保存には `bodyCoordinate` を使う。同じ id の体が、2 つの地物で食い違ってはいけない。読み込みは、リングごとに連続した
   *    経度へ戻すので、形は正しく復元される（技術方針 §6.1 / §6.8）。
   */
  readonly bodyCoordinate: WorldCoordinate;
}

/**
 * 打った後に消えた・動いた頂点との共有を外す（その頂点は、打った場所に新しく作る）。外さずに保存すると、吸着した
 * 時の座標で隣の頂点を動かし直す ―― 取り消したはずの移動が戻り、同じ頂点の座標が年ごとに食い違う。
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
  /** The Japanese rejection message (phase Rejected), else null. */
  readonly message: string | null;
  /** {@link message} が断りか。上位領域の内側だと知らせる案内（まだ何も断っていない）だけが false。 */
  readonly messageIsRefusal: boolean;
  /** Whether the current session can confirm its shape (FR-76 完了可否). */
  readonly canComplete: boolean;
  readonly saving: boolean;
  readonly progress: ProcessProgress | null;
  /**
   * 点を打つ局面へ戻ったときに持ち越している、前に打った名前・種別・上位領域（B491）。もう一度確定して
   * 名前の欄が開いたら入れ直す。持ち越していなければ null。
   */
  readonly carriedFields: AddCarriedFields | null;
}

/**
 * 保存が重なりで止まった・断られた後に、点を打つ局面へ戻るとき持ち越す入力（B491）。名前の欄は
 * 局面が変わると外れるので、保存に渡された値をここで覚える。描きかけを捨てたら一緒に捨てる。
 */
export interface AddCarriedFields extends TypedFields {
  /** 保存のときに選ばれていた上位領域（選んでいなければ未選択のまま）。 */
  readonly parent: ParentSelection;
}

export interface UseAddToolActions {
  /** Start a fresh add session for `tool` (spec §セッション開始). */
  start(tool: AddToolKind): void;
  /**
   * 押した位置に頂点を置く（吸着はここで当てる。FR-78 / FR-31）。`suppressSnap` が真なら（`Ctrl` を押している間。設計書 §I.2）、
   * 既存の頂点への吸着だけを切る。グリッドへの吸着は切らない。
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
   * 吸着の予告だけを消す。吸着の設定を変えたときに呼ぶ。そのときカーソルは設定の板の上にあるので、消さないと、切ったのに予告の
   * 輪が残る（教訓 5.5）。
   */
  clearPreviewSnap(): void;
  /**
   * ポインタが地図を出たら、カーソルを追う仮の頂点と辺、吸着の予告、カーソルの位置の案内を消す（B338。所有者の答え）。置いた
   * 頂点は残す。地図へ戻れば、次の {@link preview} がまた出す。
   */
  clearPreview(): void;
  /** Undo the last placed vertex; at 0 vertices this cancels the add (FR-78). */
  undo(): void;
  /** Cancel the whole add; discard ALL transient state (Escape; 教訓 5.2). */
  cancel(): void;
  /** Toggle grid snap on/off (FR-78). */
  toggleGridSnap(on: boolean): void;
  /**
   * Set the face parent selection (FR-77). `byUser` は、利用者が名前の欄で選んだか（既定を入れただけなら偽）。
   * 点を打つ局面へ戻るときに持ち越すのは、利用者が選んだ分だけ（B491。形を直すと既定は変わりうる）。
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
   * 保存が重なりで止まったか断られたときに、点を打つ段階へ戻る（B491。所有者の裁定）。置いた頂点は残る。保存に渡した名前・
   * 種別・上位領域は {@link UseAddToolState.carriedFields} へ持ち越す。ほかの段階では何もしない。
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
   * 出ている文を、カーソルを動かしても残すか。押した場所の案内（「ここは〈バアカ〉の内側です」など）は、カーソルが動けば古く
   * なるので消す。残すと、吸着の予告が出なくなる。確定を断った理由（頂点が足りない・自己交差・世界を半周以上）は、次にどうするか
   * を決めるための文なので残す（K-7 / 教訓 5.12）。
   */
  const [messageSticky, setMessageSticky] = useState(false);
  // カーソルの位置について最後に出した文が、断りでなく入れ子の案内か（{@link preview}）。
  const [hoverIsGuide, setHoverIsGuide] = useState(false);

  // クリック 1 回ぶんの判断（吸着 → FR-29 の関門）を **状態更新関数の外**で済ませるための
  // 写し。断りの文を出すには「置けなかった」ことを状態更新の外へ伝える必要があるが、
  // 更新関数の中で `setMessage` を呼ぶのは副作用の置き場として正しくない（React 18 の
  // 厳格モードは更新関数を 2 回呼ぶ）。
  const sessionRef = useRef<AddSession | null>(null);
  sessionRef.current = session;
  // カーソル移動は描画フレームまで遅れて届く（`AddToolController` の間引き）。確定より前に
  // 予約された移動が確定の後に届いても、下見を戻さないために局面を写しで読む。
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
      // 写しも、同じ入力の中で更新する。待機中の最初のクリックは、1 回の pointerdown の中で `start` と `placeAt` を続けて呼ぶ。
      // React の state はこの入力が終わるまで変わらないので、写しを先に更新しないと、最初の 1 点が落ちる（教訓 5.7）。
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

  // 同じカーソル位置・設定なら、予告と配置は同じ吸着・関門を通る。
  // 共有頂点の体は保存された周回で判定する（snap-trace-border / 教訓 5.45）。
  const resolvePlacement = useCallback(
    (current: AddSession, raw: WorldCoordinate, suppressSnap: boolean, poleReach: number) => {
      const nearest = (at: WorldCoordinate) => suppressSnap || !toolCanShare(current.tool)
        ? null : (resolveProximity?.(at, current.tool) ?? null);
      // 面の輪郭は、地図の端と外を押すと極の点になる。線と点は、地図の外を断る。
      const { point, near: proximity } = current.tool === ADD_TOOL_KIND.Face
        ? readOutlinePress(raw, poleReach, nearest)
        : { point: raw, near: nearest(raw) };
      const resolved = resolveSnap({ raw: point, gridSnap: current.gridSnap, gridSpacing, proximity });
      if (blocksSharedVertexReuse(current, proximity?.vertexId ?? null)) {
        return { point, resolved, proximity, touching: [], nestingIn: undefined, refusal: ADD_STRINGS.snapAlreadyUsed };
      }
      if (!isWorldLatitude(resolved.coordinate.lat)) {
        return { point, resolved, proximity, touching: [], nestingIn: undefined, refusal: ADD_STRINGS.outsideWorldRefused };
      }
      const touching = current.tool === ADD_TOOL_KIND.Face
        ? (terminalsAt?.(proximity?.bodyCoordinate ?? resolved.coordinate) ?? [])
        : [];
      // 境界は断らない。内側は、置いた頂点の全部とこの点に共通する末端地物があるときだけ許す。
      const inside = touching.find((hit) => hit.onBoundary !== true);
      const around = inside === undefined ? undefined : terminalAroundAll(current, touching);
      const refusal = inside !== undefined && around === undefined ? hoverName(inside, false) : null;
      return { point, resolved, proximity, touching, nestingIn: around, refusal };
    },
    [gridSpacing, resolveProximity, terminalsAt],
  );

  const placeAt = useCallback(
    (raw: WorldCoordinate, suppressSnap = false, reachDeg = 0, poleReach = 0) => {
      const current = sessionRef.current;
      if (current === null) return;
      if (!suppressSnap && firstPointWithin(current, raw, reachDeg) !== null) {
        setMessage(null);
        setMessageSticky(false);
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
      setSession((s) =>
        s === null
          ? s
          : placeVertex(
              s,
              resolved.coordinate,
              resolved.sharedCandidateId,
              proximity?.vertexId ?? null,
              touching.map((hit) => hit.featureId),
              proximity?.bodyCoordinate ?? null,
            ),
      );
    },
    [resolvePlacement],
  );

  const preview = useCallback(
    (raw: WorldCoordinate, suppressSnap = false, reachDeg = 0, poleReach = 0) => {
      if (phaseRef.current !== ADD_PHASE.Drawing) return;
      const current = sessionRef.current;
      if (current === null) return;
      const first = suppressSnap ? null : firstPointWithin(current, raw, reachDeg);
      if (first !== null) {
        setMessage((currentMessage) => (messageSticky ? currentMessage : null));
        setSession((s) => (s === null ? s : updatePreview(s, first)));
        return;
      }
      const { point, proximity, nestingIn, refusal } = resolvePlacement(current, raw, suppressSnap, poleReach);
      const previewSnap: PreviewSnap | null = proximity === null
        ? null : { coordinate: proximity.coordinate, sharedCandidateId: proximity.featureId };
      // 拒否は通常の吸着予告に優先。許可された共有頂点では吸着予告、
      // それ以外の許可された内側では入れ子の予告を使う。
      const hoverNotice = refusal ?? (proximity === null && nestingIn !== undefined ? hoverName(nestingIn, true) : null);
      setMessage((currentMessage) => (messageSticky ? currentMessage : hoverNotice));
      setHoverIsGuide(refusal === null);
      // 琥珀の輪と生のカーソル位置は別の表示である。
      setSession((s) => (s === null ? s : updatePreview(s, point, previewSnap)));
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
      // カーソルを追う辺・仮の頂点・琥珀の輪は「次に置く点」の下見なので、確定したら捨てる。
      // 残すと、確定のボタンへ向かったポインタが地図を出た所への辺が、保存まで地図に残る。
      return clearPreview(current);
    });
  }, []);

  // SAVE trigger (教訓 5.7): assemble the indivisible proposal and run U13. Branch
  // on the discriminated result (受け入れ基準 2).
  const save = useCallback(
    (properties: NewFeatureProperties) => {
      const current = session;
      const confirmedDraft = draft;
      if (current === null || confirmedDraft === null || saveRun.current !== null) return;
      if (startProcessWithProgress !== undefined && (sessionRef.current !== current ||
        draftRef.current !== confirmedDraft || phaseRef.current !== ADD_PHASE.PropertyForm)) return;
      // 保存の直前に、上位領域が形を含むかは確かめない。集約地物の実領域は下位領域の和なので、上位領域自身の形の外に下位領域が
      // あってよい（V8「新しい上位領域を作る」）。ここで断ると、正しい手順をふさぐ。
      const proposal = assembleAddProposal({
        draft: vertexBodyOf === undefined ? confirmedDraft : withLiveShares(confirmedDraft, vertexBodyOf),
        properties,
        parent: current.parent,
        currentTime,
        ids,
        nextRingId,
      });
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
    // 上位領域の選択は持ち越しの側だけに残し、描きかけからは外す。形を直すと既定の上位領域は変わりうる。
    // 残したままだと、次に開いた欄が「最上位」を見せているのに、前の既定の面を上位領域にして保存する。
    parentChosenByUserRef.current = false;
    setSession((current) => (current === null ? current : setParentSelection(current, PARENT_UNSET)));
    // 断られた理由は、直す手がかりなので次の操作まで残す（確定を断った理由と同じ扱い。K-7）。
    // 重なりで止まった側は文を持っていない。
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
    message,
    messageIsRefusal: message !== null && (messageSticky || !hoverIsGuide),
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
 * その道具が共有頂点を作ってよいか。点情報は、どの地物とも頂点を共有しない（FR-30）。候補を同じ種類の頂点に絞るのは
 * `ui/add/snap-ports.ts` で、ここは、点の道具のときに当たり判定を呼ばないために使う。
 */
function toolCanShare(tool: AddToolKind): boolean {
  return tool !== ADD_TOOL_KIND.Point;
}

/**
 * 面・線の作図で、同じ共有頂点をもう一度使うのを断るか。押す前の予告と、置くときの両方で使う。線だけは、2 点以上を置いた後に
 * 始点へ戻って閉じられる。吸着していない点の形は、別の検査が見る。
 */
function blocksSharedVertexReuse(session: AddSession, vertexId: VertexId | null): boolean {
  if (vertexId === null || !session.vertices.some((v) => v.sharedVertexId === vertexId)) {
    return false;
  }
  return !(session.tool === ADD_TOOL_KIND.Line &&
    session.vertices.length >= 2 &&
    session.vertices[0]?.sharedVertexId === vertexId);
}

function rejectionToMessage(rejection: ShapeRejection): string {
  return shapeRejectionMessage(rejection);
}

/**
 * カーソルが面の内側にあるときの予告。入れ子になるなら「このまま全部内側に打つと〜の中の領域になります」、ならなければ、押すと
 * 断られることを先に言う。文は、押した後の断り文と同じ所から作る。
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

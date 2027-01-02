// 追加ツールの、描き始めてから保存するまでの状態。記録は書き換えず、保存の処理はホストに任せる。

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
  /** 面の端をつないで一周の輪郭に書き直したか。 */
  readonly endsJoined: boolean;
  readonly poleSpanJoined?: true;
  readonly cropped?: true;
}

/** 追加の案を渡して、記録の処理を始める関数。進み具合と結果は `request` で受け取る。 */
export type StartAddProcessWithProgress<S> = (proposal: AddProposal, request: ProgressRequest<S>) => void;

export const ADD_PHASE = {
  /** 追加していない。 */
  Idle: 'idle',
  /** 点を打っている。 */
  Drawing: 'drawing',
  /** 形を確定し、名前などを入力している。 */
  PropertyForm: 'propertyForm',
  /** 保存が重なりで止まっている。 */
  ConflictPaused: 'conflictPaused',
  /** 保存が断られた。 */
  Rejected: 'rejected',
} as const;

export type AddPhase = (typeof ADD_PHASE)[keyof typeof ADD_PHASE];

export interface UseAddToolOptions<S> {
  readonly parentCandidates?: readonly ParentCandidate[] | undefined;
  readonly facesContaining?: AddSnapPorts['facesContaining'] | undefined;
  readonly parentLand?: AddSnapPorts['parentLand'] | undefined;
  /** いま見ている時点。歴史の錨の開始になる。 */
  readonly currentTime: TimePoint;
  /** グリッドの間隔。 */
  readonly gridSpacing: GridSpacingDeg;
  /** id の採番。 */
  readonly ids: AddIdPorts;
  /** 輪の id の採番（面だけが使う）。 */
  readonly nextRingId: () => import('../../domain/ids').RingId;
  /** 記録の処理を始める関数。 */
  readonly startProcessWithProgress: StartAddProcessWithProgress<S>;
  readonly captureSaveGuard?: () => () => boolean;
  /** 保存できた。記録と選択の変更は、ホストが行う。 */
  readonly onCommitted: (
    result: ProcessResult<S>,
    newFeatureId: FeatureId,
    committed?: AddCommittedInfo,
  ) => void;
  /** 保存が重なりで止まった。ホストが解決の画面を開く。 */
  readonly onConflicts?: ((result: ProcessResult<S>, proposal: AddProposal) => void) | undefined;
  /**
   * 近くの既存の頂点を探す。無ければ null。吸着の設定と、候補にする地物の種類も、この関数の側で
   * 決める。
   */
  readonly resolveProximity?:
    | ((raw: WorldCoordinate, tool: AddToolKind) => AddProximityCandidate | null)
    | undefined;
  /**
   * その座標が、内側か境界の上にある末端地物。内側のものが先。面の追加でだけ使う。すべての点に
   * 共通する末端地物があれば、その中に下位領域を描いているとみなす
   * （{@link terminalAroundAll}）。
   */
  readonly terminalsAt?: ((coordinate: WorldCoordinate) => readonly AddTerminalHit[]) | undefined;
  /**
   * 既存の頂点の、いまの記録での座標。無ければ null。点を打った後に、吸着先の頂点が消えたか
   * 動いたかを、保存のときに確かめる。
   */
  readonly vertexBodyOf?: ((vertexId: VertexId) => WorldCoordinate | null) | undefined;
}

/** 点が触れている末端地物。`name` は、分からなければ null。 */
export interface AddTerminalHit {
  readonly featureId: FeatureId;
  readonly name: string | null;
  /**
   * 断りの文に出す呼び方。同じ名前の面を区別するために、上位領域や種別を添える。
   * 名前が分からなければ null。
   */
  readonly where?: string | null;
  /** 境界の上か。境界の上には点を置ける。 */
  readonly onBoundary?: boolean;
}

/** 吸着の候補。頂点を共有するために、既存の頂点の id を足したもの。 */
export interface AddProximityCandidate extends ProximityCandidate {
  readonly vertexId: VertexId;
  /**
   * 吸着先の頂点の、保存されている座標。`coordinate` は、押した位置に近い経度に直した値なので、
   * 360 度の倍数だけ違うことがある。描くには `coordinate` を、保存するにはこちらを使う。
   * 同じ頂点が 2 つの座標を持たないようにするためである。
   */
  readonly bodyCoordinate: WorldCoordinate;
}

/**
 * 点を打った後に、消えたか動いた頂点との共有を外す。外さないと、吸着したときの座標で隣の頂点を
 * 動かし直してしまう。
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

export interface UseAddToolState {
  readonly phase: AddPhase;
  /** 描いている形。無ければ null。 */
  readonly session: AddSession | null;
  /** 確定して保存を待っている形。無ければ null。 */
  readonly draft: ShapeDraft | null;
  readonly defaultParentId: FeatureId | null;
  readonly croppedArea: WorldArea | undefined;
  /** 表示する文。無ければ null。 */
  readonly message: string | null;
  /** {@link message} が断りか。面の内側だと知らせる案内だけが false。 */
  readonly messageIsRefusal: boolean;
  /** 形を確定できるか。 */
  readonly canComplete: boolean;
  readonly saving: boolean;
  readonly progress: ProcessProgress | null;
  /** 点を打つ所へ戻ったときに持ち越している、名前・種別・上位領域。無ければ null。 */
  readonly carriedFields: AddCarriedFields | null;
}

/**
 * 点を打つ段階へ戻るときに持ち越す入力。もう一度確定したら再設定する。描いている形を破棄したら、
 * 一緒に破棄する。
 */
export interface AddCarriedFields extends TypedFields {
  /** 保存のときに選ばれていた上位領域（選んでいなければ未選択のまま）。 */
  readonly parent: ParentSelection;
}

export interface UseAddToolActions {
  /** 描き始める。 */
  start(tool: AddToolKind): void;
  /**
   * 点を置く。`suppressSnap` が真なら、既存の頂点に吸着しない。グリッドへの吸着は変わらない。
   *
   * `reachDeg` は、世界を一周した輪で、最初の点をもう一度押したとみなす近さ（度）。
   * `poleReach` は、面の点を極とみなす、地図の端からの近さ（度）。
   */
  placeAt(raw: WorldCoordinate, suppressSnap?: boolean, reachDeg?: number, poleReach?: number): void;
  /** カーソルの位置で、次の点を予告する。 */
  preview(raw: WorldCoordinate, suppressSnap?: boolean, reachDeg?: number, poleReach?: number): void;
  /** 1〜2 点の形を、世界を一周する輪郭と決める。決められない置き方なら理由を出す。 */
  circleWorld(): void;
  /** 一周の輪郭か、北極から南極まで届く面の土地を、反対側にする。 */
  flipLandSide(): void;
  /** 吸着の予告だけを消す。吸着の設定を変えたときに呼ぶ。 */
  clearPreviewSnap(): void;
  /** ポインタが地図から出たら、次の点の予告と案内を消す。置いた点は残す。 */
  clearPreview(): void;
  /** 最後の点を取り消す。点が無ければ、追加をやめる。 */
  undo(): void;
  /** 追加をやめ、すべて捨てる。 */
  cancel(): void;
  /** グリッドへの吸着を切り替える。 */
  toggleGridSnap(on: boolean): void;
  /**
   * 上位領域を選ぶ。`byUser` は、利用者が選んだかどうかを示す。点を打つ段階へ戻るときに持ち
   * 越すのは、利用者が選んだものだけ。形を修正すると、既定値は変わることがある。
   */
  chooseParent(parent: ParentSelection, byUser?: boolean): void;
  /** 候補が変わったときに、選んだ上位領域がまだ使えるかを確かめ、使えなければ外す。 */
  revalidateParentSelection(candidates: readonly ParentCandidate[]): void;
  /** 形を確定し、名前などの入力へ進む。 */
  completeShape(): void;
  /** 保存する。 */
  save(properties: NewFeatureProperties): void;
  /** ツールが切り替わったので、すべて捨てる。 */
  resetForSwitch(): void;
  /**
   * 保存が重なりで中断されたか拒否されたときに、点を打つ作業へ戻る。置いた点は残し、入力内容は
   * {@link UseAddToolState.carriedFields} に持ち越す。
   */
  resumeDrawing(): void;
}

export type UseAddTool = UseAddToolState & UseAddToolActions;

export function useAddTool<S>(options: UseAddToolOptions<S>): UseAddTool {
  const {
    currentTime,
    gridSpacing,
    ids,
    nextRingId,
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
  // 止まった保存に渡していた入力。
  const pausedFieldsRef = useRef<AddCarriedFields | null>(null);
  // いまの上位領域は、利用者が選んだものか。
  const parentChosenByUserRef = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const timeRef = useRef(currentTime);
  timeRef.current = currentTime;
  /**
   * 現在のメッセージを、カーソルを動かしても残すかどうか。位置に関する案内は古くなるので消し、
   * 確定を拒否した理由は残す。
   */
  const [messageSticky, setMessageSticky] = useState(false);
  // いまの文が、断りではなく、面の中に描いているという案内か。
  const [hoverIsGuide, setHoverIsGuide] = useState(false);

  // 点を置けるかどうかは、状態の更新関数の外で判定する。React は更新関数を 2 回呼ぶことがあるため、
  // 更新関数の中でメッセージを表示できない。
  const sessionRef = useRef<AddSession | null>(null);
  sessionRef.current = session;
  // 予告は次のフレームまで遅れて届く。確定後に届いた予告を破棄するため、現在の段階を ref で
  // 参照する。
  const phaseRef = useRef<AddPhase>(phase);
  phaseRef.current = phase;

  // 描いている形・確定した形・文を、まとめて捨てる。
  const discard = useCallback(() => {
    saveRun.cancel();
    sessionRef.current = null;
    draftRef.current = null;
    phaseRef.current = ADD_PHASE.Idle;
    pausedFieldsRef.current = null;
    parentChosenByUserRef.current = false;
    setCarriedFields(null);
    setSession(resetSession());
    setDraft(null);
    setMessage(null);
    setMessageSticky(false);
    setPhase(ADD_PHASE.Idle);
  }, [saveRun]);

  const start = useCallback(
    (tool: AddToolKind) => {
      saveRun.cancel();
      // グリッドへの吸着の設定は引き継ぐ。
      const prevGridSnap = session?.gridSnap ?? false;
      const fresh = startSession(tool, prevGridSnap);
      // 同じクリックの中で続けて点を置くので、描画を待たずに ref も変える。
      sessionRef.current = fresh;
      draftRef.current = null;
      phaseRef.current = ADD_PHASE.Drawing;
      // 別の図形を描き始めたら、前の図形の入力は持ち越さない。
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

  // 予告と配置を同じ判定に通し、共有頂点は保存された周回の座標で面との関係を調べる。
  const resolvePlacement = useCallback(
    (current: AddSession, raw: WorldCoordinate, suppressSnap: boolean, poleReach: number) => {
      const nearest = (at: WorldCoordinate) => suppressSnap || !toolCanShare(current.tool)
        ? null : (resolveProximity?.(at, current.tool) ?? null);
      // 面の輪郭は、地図の端や外を押すと極の点になる。線と点は、地図の外への配置を受け付けない。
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
      // 境界の上には置ける。内側には、すべての点に共通する末端地物があるときだけ置ける。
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
      // 形が変わったので、確定を断った文は消してよい。
      setMessageSticky(false);
      setSession((s) => {
        if (s === null) return s;
        // 吸着せずに最初の点のすぐ横へ置いたときは、輪を閉じずに点を足す。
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
      // 断りを、吸着の予告より優先する。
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
    // 場所についての案内は消し、確定を断った理由は残す。
    setMessage((currentMessage) => (messageSticky ? currentMessage : null));
  }, [messageSticky]);

  const undo = useCallback(() => {
    if (session === null) return;
    const result = undoVertex(session);
    if (result.kind === UNDO_RESULT.Cancelled) {
      // 点が無ければ、追加をやめる。
      discard();
      return;
    }
    // 点をすべて戻したら、次は別の形なので、前の入力は持ち越さない。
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

  // 形を調べ、問題なければ入力へ進む。問題があれば理由を表示し、点を打つ操作に留まる。
  const completeShape = useCallback(() => {
    setSession((current) => {
      if (current === null) return current;
      const result = confirmShape(current);
      if (result.status === CONFIRM_STATUS.Rejected) {
        setMessage(rejectionToMessage(result.rejection));
        setMessageSticky(true); // 確定を断った理由は、カーソルを動かしても消さない。
        return current;
      }
      setDraft(result.draft);
      setMessage(null);
      setMessageSticky(false);
      setPhase(ADD_PHASE.PropertyForm);
      // 次の点の予告を消す。残すと、確定した後も地図に線が残る。
      return clearPreview(current);
    });
  }, []);

  // 描いた所を含む上位領域。置いた点をすべて含み、土地が重なる面のうち、選べるもの。
  // いちばん内側のものが上位領域の既定になる。
  const containingParentIds = useMemo(() => {
    if (draft === null || !parentSelectableFor(draft.kind) || facesContaining === undefined) return [];
    if (draft.kind === ADD_TOOL_KIND.Face && draft.circlingSide !== undefined && draft.joinedHoles === undefined) return [];
    const known = new Set((parentCandidates ?? []).map((c) => c.featureId));
    return facesContaining(draftLookupCoordinates(draft), joinedFaceShape(draft)).filter((id) => known.has(id));
  }, [parentCandidates, facesContaining, draft]);
  const defaultParentId = containingParentIds[0] ?? null;

  // 持ち越した選択を含め、描いた所を含む上位領域のどれを選んでも、その土地で切り取る
  // （B1530。州から国へ選び直しても国の範囲は広がらない）。含まない上位領域を
  // 選んだら元の形を使う。
  const selected = session === null ? undefined : chosenParentOf(session.parent);
  const crop = useMemo(() => {
    if (draft === null || selected === null || selected === undefined || parentLand === undefined) return undefined;
    if (!containingParentIds.includes(selected)) return undefined;
    return cropToParent(draft, parentLand(selected));
  }, [draft, containingParentIds, selected, parentLand]);
  const cropMessage = crop?.kind === 'empty' ? ADD_STRINGS.noParentLand
    : crop?.kind === 'failed' ? ADD_STRINGS.cropFailed : null;

  // 追加の案を組み立てて、記録の処理に渡す。
  const save = useCallback(
    (properties: NewFeatureProperties) => {
      const current = session;
      const confirmedDraft = draft;
      if (current === null || confirmedDraft === null || saveRun.current !== null) return;
      if (sessionRef.current !== current || draftRef.current !== confirmedDraft ||
        phaseRef.current !== ADD_PHASE.PropertyForm) return;
      if (crop !== undefined && crop.kind !== 'cropped') return;
      // 含む面が無くても保存できる。集約地物の下位領域は、離れていてもよい。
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
      // 中断または拒否されたときに点を打つ段階へ戻れるよう、渡された入力を保持する。
      const typed: AddCarriedFields = {
        ...typedFieldsOf(properties),
        parent: parentChosenByUserRef.current ? current.parent : PARENT_UNSET,
      };
      const accept = (result: ProcessResult<S>): void => {
        switch (result.status) {
          case PROCESS_STATUS.Committed:
            // 結果をホストに渡し、すべて捨てる。
            onCommitted(result, proposal.featureId, {
              sharedVertexCount: proposal.snapshot.sharedCandidateIds.size,
              endsJoined: proposal.snapshot.endsJoined === true,
              ...(proposal.snapshot.poleSpanJoined ? { poleSpanJoined: true } : {}),
              ...(proposal.snapshot.cropped ? { cropped: true } : {}),
            });
            discard();
            break;
          case PROCESS_STATUS.ConflictsPending:
            // 重なりを解決するまで、描いている形を残す。
            setMessage(null);
            pausedFieldsRef.current = typed;
            phaseRef.current = ADD_PHASE.ConflictPaused;
            setPhase(ADD_PHASE.ConflictPaused);
            onConflicts?.(result, proposal);
            break;
          case PROCESS_STATUS.Rejected:
            // 理由を出す。記録はしない。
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
      const hostCurrent = captureSaveGuard?.() ?? (() => true);
      // 同じ粒度・年月日の書き直しは動きとみなさない。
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
    // 確定した形は捨て、置いた点で描き直す。
    draftRef.current = null;
    phaseRef.current = ADD_PHASE.Drawing;
    setDraft(null);
    setCarriedFields(pausedFieldsRef.current);
    // 上位領域の選択は、描いている形から外す。形を修正すると既定値が変わることがあり、
    // 残したままにすると、欄に表示されているものとは異なる上位領域で保存してしまう。
    parentChosenByUserRef.current = false;
    setSession((current) => (current === null ? current : setParentSelection(current, PARENT_UNSET)));
    // 断られた理由は、直す手がかりになるので残す。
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

/** このツールで頂点を共有できるか。点は、どの地物とも頂点を共有しない。 */
function toolCanShare(tool: AddToolKind): boolean {
  return tool !== ADD_TOOL_KIND.Point;
}

/** 描いている形が、既存の頂点 `vertexId` をもう使っているか。 */
function alreadyShares(session: AddSession, vertexId: VertexId | null): boolean {
  return vertexId !== null && placedVertices(session).some((v) => v.sharedVertexId === vertexId);
}

/**
 * 同じ共有頂点を続けて使うのを断るか。
 *
 * 1 つの形の 2 か所で、同じ共有頂点を使うことはできない。線は自分と交わってよいので、
 * 2 回目からは同じ位置に別の頂点を置く。断るのは、直前と同じ頂点だけ。面も、地図の右の端と左の
 * 端で 1 度ずつ通るときは、同じようにする。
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
 * カーソルが面の内側にあるときのメッセージ。その中に下位領域を描いているならその案内を、
 * そうでなければ拒否のメッセージを返す。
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

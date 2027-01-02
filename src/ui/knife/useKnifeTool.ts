// 分割ツールの状態を持つ hook。段階の進め方と検査は domain（{@link KnifeState}）が担い、ここは
// 確定の手続きへ渡すことと、途中の状態を捨てることだけを行う。確定までは記録を変えない。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { WorldCoordinate } from '../../domain/coordinate';
import {
  PROCESS_STATUS,
  REJECTION_KIND,
  type EditProposal,
  type ProcessResult,
} from '../../domain/consistency/index';
import type { Feature, LeafFeature, NewFeatureProperties } from '../../domain/feature';
import { FEATURE_KIND } from '../../domain/feature';
import type { GeoParams } from '../../domain/geo/geo-params';
import type { FeatureId, ShapeToolIdPorts } from '../../domain/ids';
import { getVertex, type VertexStore } from '../../domain/vertex';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';
import {
  KNIFE_PHASE,
  assembleSplitProposal,
  backToDrawing,
  cancelKnife,
  splitRefusalText,
  clickInsideCircle as clickInsideCircleTx,
  confirmCut,
  confirmInheritor as confirmInheritorTx,
  createInheritanceChoiceAt,
  arrangeIslands,
  prepareSplit,
  fixedCutsOnly,
  islandArrangementProblem,
  inheritedSplit,
  ISLAND_ARRANGEMENT_PROBLEM,
  idle,
  knifeGuideText,
  placeCutPoint,
  circleCutLine,
  placeIsland as placeIslandTx,
  selectInheritor as selectInheritorTx,
  showIsland as showIslandTx,
  type IslandPlace,
  selectTarget as selectTargetTx,
  defaultInheritorIndex,
  startKnife,
  toEditProposal,
  undoLastCutPoint,
  type KnifeState,
  type SplitEditProposal,
  type SplitResult,
} from '../../domain/knife/index';
import { circlingCut } from '../../domain/knife/circling-cut';
import { SPLIT_REJECT_TEXT } from '../../domain/knife/messages';
import { circlingProblem } from '../../domain/world-ring/circling-draft';
import { shapeRejectionMessage } from '../add/strings';

import { typedFieldsOf, type TypedFields } from '../add/add-draft-store';
import { KNIFE_STRINGS, KNIFE_TARGET_GONE_MESSAGE, KNIFE_TOOL_TEXT } from './strings';
import { withReportHint } from '../strings';

import type { ResolveFeature, ResolveVertexStore, ResolveAnchorTime } from '../shell/tool-ports';

/**
 * 分割の提案について、確定の手続きを始める。引き継ぐ面の更新・新しい地物・頂点を 1 つの
 * 提案にまとめるため、「元に戻す」は 1 回分になる。
 */
export type StartSplitProcess<S> = (
  proposal: EditProposal<SplitEditProposal>,
) => ProcessResult<S>;

/** 行き先を変えたために成立しなくなった分割の文。 */
const arrangementRefusal = (result: SplitResult, selectedIndex: number): string | null => {
  const problem = islandArrangementProblem(result);
  return problem === ISLAND_ARRANGEMENT_PROBLEM.Empty ? KNIFE_STRINGS.emptyIslandSide
    : problem === ISLAND_ARRANGEMENT_PROBLEM.Thin ? KNIFE_STRINGS.thinIslandSide
      : inheritedSplit(result, selectedIndex) === undefined ? SPLIT_REJECT_TEXT.invalidShape : null;
};

export interface UseKnifeToolOptions<S> {
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  /** 赤道長と扁平率。いちばん大きい面を、画面に出す面積と同じ測り方で選ぶ。 */
  readonly resolveGeoParams: () => GeoParams;
  readonly anchorTime: ResolveAnchorTime;
  readonly ids: ShapeToolIdPorts;
  /**
   * 元の頂点を、新しい面が再利用してよいかの判定。より新しい年の歴史の錨に現れる頂点は
   * 再利用しない。省略すると、常に再利用する。
   */
  readonly reusableVertex?: () => VertexReuseCheck;
  /**
   * 分割後の形が、確定時の検査で却下されると分かっているときのメッセージ。名前を入力する前に
   * 表示する。却下されなければ null。分断線を確定した時点では仮の行き先で、引き継ぐ面と飛び地の行き
   * 先を決めた時点ではそのとおりの形で調べる。
   */
  readonly cutRefusal?: ((target: LeafFeature, result: SplitResult, inheritIndex: number) => string | null) | undefined;
  readonly startProcess: StartSplitProcess<S>;
  /** 確定した。 */
  readonly onCommitted: (result: ProcessResult<S>, snapshot: SplitEditProposal) => void;
  /**
   * 重なりが見つかった。`resume` は、解決をやめたときに呼ぶ関数で、分断線を引いている途中へ
   * 戻る。
   */
  readonly onConflicts?:
    | ((result: ProcessResult<S>, proposal: EditProposal<SplitEditProposal>, resume: () => void) => void)
    | undefined;
  /** 選んだ対象を、画面の選択状態にも反映する。末端地物だと確認した後にだけ呼ぶ。 */
  readonly onTargetSelected?: ((featureId: FeatureId) => void) | undefined;
  /**
   * 中止したときに、{@link onTargetSelected} の選択を元に戻す。戻さないと、Delete でその地物が
   * 消える。確定とツールの切り替えでは呼ばない。確定の後に呼ぶと、選び直した地物の選択まで消える。
   */
  readonly onCancelled?: (() => void) | undefined;
}

export const KNIFE_FLOW = {
  Idle: 'idle',
  SelectingTarget: 'selecting-target',
  DrawingCut: 'drawing-cut',
  ChoosingInheritor: 'choosing-inheritor',
  EnteringProperties: 'entering-properties',
  ConflictPaused: 'conflict-paused',
  Rejected: 'rejected',
} as const;

export type KnifeFlow = (typeof KNIFE_FLOW)[keyof typeof KNIFE_FLOW];

export interface UseKnifeToolState {
  /** 分割の状態。 */
  readonly state: KnifeState;
  /** 今の段。 */
  readonly flow: KnifeFlow;
  /** 対象の id。選んでいなければ null。 */
  readonly targetId: FeatureId | null;
  /** 段ごとの案内。 */
  readonly guide: string;
  /** 断られた理由。無ければ null。 */
  readonly message: string | null;
  /**
   * 引き継ぐ面か飛び地の行き先を、利用者が選び直したか。選び直していなければ、扁平率を
   * 変えたときに、新しい大小関係に合わせる。現在の大小関係と比較し直して決めると、扁平率を
   * 変えただけで結果が変わるため、フラグで持つ。
   */
  readonly inheritChosenByUser: boolean;
  /** 分断線へ戻るときに残しておく、入力した名前と種別。点が無くなるか、対象を外したら破棄する。 */
  readonly carriedFields: TypedFields | null;
}

export interface UseKnifeToolActions {
  /** 始める。 */
  start(): void;
  /** 対象を選ぶ。末端の地物だけ。 */
  selectTarget(featureId: FeatureId): void;
  /** 分断線の点を打つ。 */
  placeCutPoint(point: WorldCoordinate): void;
  /** 1〜2 点の分断線を、世界を一周する線にする。できない線は、面の追加と同じ文言で拒否する。 */
  circleCutLine(): void;
  /** 最初の点の円の中を押した。3 点以上なら線を閉じ、足りなければ点を打つ。 */
  clickInsideCircle(point: WorldCoordinate, insideCircle: boolean): void;
  /** 点を 1 つ戻す。 */
  undoCutPoint(): void;
  /** 分断線を確定する。 */
  confirmCut(): void;
  /** 引き継ぐ面を番号で選ぶ。 */
  selectInheritor(index: number): void;
  /** 飛び地の行き先を変える。 */
  placeIsland(island: number, place: IslandPlace): void;
  /** 図と地図で示す飛び地を選ぶ。null なら示さない。 */
  showIsland(island: number | null): void;
  /** 赤道長か扁平率が変わったら呼ぶ。選び直していなければ、いちばん大きい面を選び直す。 */
  followGeoParams(geoParams: GeoParams): void;
  /** 引き継ぐ面を決める。 */
  confirmInheritor(): void;
  /** 名前と種別を付けて保存する。 */
  save(props: NewFeatureProperties): void;
  /** 対象が隠れたか、その年に無くなった。理由を表示し、対象を選ぶ段階へ戻る。ツールは継続する。 */
  dropTarget(): void;
  /**
   * 点をすべて破棄し、対象はそのままにする（Escape の 1 段）。1 つずつ戻すのは
   * {@link UseKnifeToolActions.undoCutPoint}。線を引く段階でなければ、何もしない。
   */
  discardCutLine(): void;
  /**
   * 記録が変わったら呼ぶ。分割後に対象の形が変わっていたら、分割後の形を破棄し、分断線を残して引き
   * 直しへ戻る。そのまま確定すると、今の面の一部が消える。名前を入力している間も、編集メニューの
   * 「元に戻す」は押せる。
   */
  recheckCut(): void;
  /** 引き継ぐ面を選ぶ画面を閉じ、点を残して引き直しへ戻る（Escape の 1 段）。 */
  backToCut(): void;
  /** 保存を断られた後、点と、入れた名前・種別を残して引き直しへ戻る。 */
  resumeFromRejected(): void;
  /** 年の移動時の［破棄する］。どの状態からでも、対象を選択したまま空の分断線へ戻す。 */
  discardForTimeMove(): void;
  /**
   * 対象だけを外す（Escape の 1 段階）。ツールは継続する。{@link dropTarget} と違い、利用者が自分で
   * 外したので、理由は表示しない。
   */
  releaseTarget(): void;
  /** 全部やめる。 */
  cancel(): void;
  /** ツールかモードが切り替わったので、途中の状態を捨てる。 */
  resetForSwitch(): void;
}

export type UseKnifeTool = UseKnifeToolState & UseKnifeToolActions;

/** 面の形を表す文字列。同じ形かを比べるためだけに使う。 */
function shapeKeyOf(feature: Feature, store: VertexStore): string {
  if (feature.kind !== FEATURE_KIND.Leaf) return '';
  // 頂点の id には何の文字でも入るので、区切り文字でつながず JSON にする。
  return JSON.stringify(
    feature.shape.rings.map((ring) => [
      ring.circlingSide ?? null,
      ring.vertexIds.map((id) => {
        const at = getVertex(store, id)?.coordinate;
        return [String(id), at?.lon ?? null, at?.lat ?? null];
      }),
    ]),
  );
}

export function useKnifeTool<S>(options: UseKnifeToolOptions<S>): UseKnifeTool {
  const {
    resolveFeature,
    resolveStore,
    resolveGeoParams,
    anchorTime,
    ids,
    reusableVertex,
    cutRefusal,
    startProcess,
    onCommitted,
    onConflicts,
    onTargetSelected,
    onCancelled,
  } = options;

  const [state, setState] = useState<KnifeState>(idle);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [message, setMessage] = useState<string | null>(null);
  const [conflictPaused, setConflictPaused] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [inheritChosenByUser, setInheritChosenByUser] = useState(false);
  const [carriedFields, setCarriedFields] = useState<TypedFields | null>(null);
  // 点が無くなったら、その線のために入れた名前も捨てる。
  const lineGone =
    state.phase === KNIFE_PHASE.Inactive ||
    state.phase === KNIFE_PHASE.SelectingTarget ||
    (state.phase === KNIFE_PHASE.DrawingCut && state.line.points.length === 0);
  useEffect(() => {
    if (lineGone) setCarriedFields(null);
  }, [lineGone]);
  /**
   * 分けたときの対象の形。{@link UseKnifeToolActions.recheckCut} が今の形と比べる。
   * 待っている形が無ければ null。
   */
  const cutShapeKeyRef = useRef<string | null>(null);

  // 途中の状態を全部捨てる。やめる経路は、どれもここを通る。
  const discard = useCallback(() => {
    setState(cancelKnife()); // = idle()
    setMessage(null);
    setConflictPaused(false);
    setRejected(false);
    setInheritChosenByUser(false);
  }, []);

  // 確定した後も、ツールは継続する。何も操作を受け付けない状態ではなく、次の対象を選ぶ段階へ戻る。
  const rearm = useCallback(() => {
    setState(startKnife());
    setMessage(null);
    setConflictPaused(false);
    setRejected(false);
    setInheritChosenByUser(false);
  }, []);

  const start = useCallback(() => {
    setMessage(null);
    setConflictPaused(false);
    setRejected(false);
    setInheritChosenByUser(false);
    setState(startKnife());
  }, []);

  const selectTarget = useCallback(
    (featureId: FeatureId) => {
      // 対象にできるのは末端の地物だけ。集約地物は、ここで断る。
      const feature = resolveFeature(featureId);
      if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) {
        setMessage(SPLIT_REJECT_TEXT.notTerminal);
        return;
      }
      setMessage(null);
      setState((s) => selectTargetTx(s, featureId));
      onTargetSelected?.(featureId);
    },
    [resolveFeature, onTargetSelected],
  );

  /** 分断線を変える。変わったら、前の線を断ったときの文を消す。 */
  const redrawLine = useCallback((next: (s: KnifeState) => KnifeState) => {
    if (next(stateRef.current) !== stateRef.current) setMessage(null);
    setState(next);
  }, []);

  const placeCutPointAction = useCallback(
    (point: WorldCoordinate) => redrawLine((s) => placeCutPoint(s, point)),
    [redrawLine],
  );

  const clickInsideCircle = useCallback(
    (point: WorldCoordinate, insideCircle: boolean) =>
      redrawLine((s) => clickInsideCircleTx(s, point, insideCircle)),
    [redrawLine],
  );

  const circleCutLineAction = useCallback(() => {
    const circled = circleCutLine(state);
    if (circled === state || circled.phase !== KNIFE_PHASE.DrawingCut) return;
    const ring = circlingCut(circled.line);
    const problem = ring === null ? null : circlingProblem(ring);
    if (problem === null) redrawLine(circleCutLine);
    else setMessage(shapeRejectionMessage({ kind: problem }));
  }, [state, redrawLine]);

  const undoCutPoint = useCallback(() => redrawLine(undoLastCutPoint), [redrawLine]);

  // 分断線を確定する。分割できれば、最も大きい面を選んだ状態で、引き継ぐ面を選ぶ段階へ進む。
  // 分割できなければ理由を表示し、線を引く段階に残る。
  const confirmCutAction = useCallback(() => {
    setState((s) => {
      if (s.phase !== KNIFE_PHASE.DrawingCut) return s;
      const feature = resolveFeature(s.targetId);
      const store = resolveStore();
      if (feature === undefined) {
        setMessage(SPLIT_REJECT_TEXT.unresolvable);
        return s;
      }
      const { check, result } = prepareSplit(feature, store, s.line);
      if (result === undefined) {
        setMessage(splitRefusalText(feature, s.line, check));
        return s; // stay in DrawingCut.
      }
      const inheritIndex = defaultInheritorIndex(result, resolveGeoParams());
      const unavoidable = result.outlines === undefined || result.outlines.geometric === true ? result : arrangeIslands(result, inheritIndex, fixedCutsOnly(result.outlines));
      // 行き先をどう変えても断られる切り口は、選ぶ画面を開く前に断る。
      const refusal = feature.kind === FEATURE_KIND.Leaf && inheritedSplit(unavoidable, inheritIndex) !== undefined
        ? cutRefusal?.(feature, unavoidable, inheritIndex) ?? null : null;
      if (refusal !== null) {
        setMessage(refusal);
        return s;
      }
      setMessage(arrangementRefusal(result, inheritIndex));
      setInheritChosenByUser(false);
      cutShapeKeyRef.current = shapeKeyOf(feature, store);
      return confirmCut(s, result, inheritIndex);
    });
  }, [resolveFeature, resolveStore, resolveGeoParams, cutRefusal]);

  const recheckCut = useCallback(() => {
    if (
      state.phase !== KNIFE_PHASE.ChoosingInheritor &&
      state.phase !== KNIFE_PHASE.EnteringProperties
    ) {
      return;
    }
    const feature = resolveFeature(state.targetId);
    // 対象が無くなった後の始末は {@link dropTarget} が行う。
    if (feature === undefined || cutShapeKeyRef.current === null) return;
    if (shapeKeyOf(feature, resolveStore()) === cutShapeKeyRef.current) return;
    setState(backToDrawing);
    setRejected(false);
    setMessage(KNIFE_TOOL_TEXT.targetShapeChanged);
  }, [state, resolveFeature, resolveStore]);

  // いちばん大きい面と、元の行き先に戻したら、「選び直していない」に戻す。
  const choose = useCallback(
    (next: KnifeState) => {
      if (next.phase !== KNIFE_PHASE.ChoosingInheritor) return;
      setMessage(arrangementRefusal(next.result, next.selectedIndex));
      setInheritChosenByUser(
        (next.result.islandPlaces?.size ?? 0) > 0 || next.selectedIndex !== defaultInheritorIndex(next.result, resolveGeoParams()),
      );
      setState(next);
    },
    [resolveGeoParams],
  );
  const selectInheritor = useCallback((index: number) => choose(selectInheritorTx(state, index)), [state, choose]);
  const placeIsland = useCallback(
    (island: number, place: IslandPlace) => choose(placeIslandTx(state, island, place)),
    [state, choose],
  );
  const showIsland = useCallback((island: number | null) => setState((s) => showIslandTx(s, island)), []);

  const followGeoParams = useCallback(
    (geoParams: GeoParams) => {
      if (state.phase !== KNIFE_PHASE.ChoosingInheritor || inheritChosenByUser) return;
      const largest = defaultInheritorIndex(state.result, geoParams);
      if (largest !== state.selectedIndex) {
        const next = selectInheritorTx(state, largest);
        if (next.phase === KNIFE_PHASE.ChoosingInheritor) setMessage(arrangementRefusal(next.result, next.selectedIndex));
        setState(next);
      }
    },
    [state, inheritChosenByUser],
  );

  // 引き継ぎ先の面を確定する。飛び地の切り口が隣の地物を壊さないかは、引き継ぎ先が決まるこの時点で
  // 検証する。拒否された場合は、選び直せるよう画面を維持する。
  const confirmInheritor = useCallback(() => {
    if (state.phase !== KNIFE_PHASE.ChoosingInheritor) return;
    const { result, selectedIndex, targetId } = state;
    const feature = result.outlines !== undefined || result.pieces.length > 2 ? resolveFeature(targetId) : undefined;
    const refusal = arrangementRefusal(result, selectedIndex) ?? (feature?.kind === FEATURE_KIND.Leaf ? cutRefusal?.(feature, result, selectedIndex) ?? null : null);
    setMessage(refusal);
    if (refusal === null) setState(confirmInheritorTx);
  }, [state, resolveFeature, cutRefusal]);

  // 保存する。分割の全部を 1 つの提案にして、確定の手続きへ渡す。
  //
  // `setState` に渡す関数の中では行わない。React が 2 回呼ぶことがあり、確定が 2 回記録される。
  // 段は、進行の表示を描く間に変わりうるので、今の値を読む。
  const save = useCallback(
    (props: NewFeatureProperties) => {
      const s = stateRef.current;
      if (s.phase !== KNIFE_PHASE.EnteringProperties) return;
      const feature = resolveFeature(s.targetId);
      const store = resolveStore();
      if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) {
        setMessage(SPLIT_REJECT_TEXT.unresolvable);
        return;
      }
      const leaf: LeafFeature = feature;
      const proposal = assembleSplitProposal({
        target: leaf,
        store: store.byId,
        result: s.result,
        choice: createInheritanceChoiceAt(s.inheritIndex),
        nonInherited: props,
        ids,
        ...(reusableVertex === undefined ? {} : { reusable: reusableVertex() }),
      });
      const edit = toEditProposal(proposal, anchorTime());
      const outcome = startProcess(edit);
      switch (outcome.status) {
        case PROCESS_STATUS.Committed:
          // 自分の確定で変わった形を、「分けた後に変わった」と読まないため。
          cutShapeKeyRef.current = null;
          onCommitted(outcome, edit.snapshot);
          rearm();
          return;
        case PROCESS_STATUS.ConflictsPending:
          // 重なりの解決を待つ。終わるまで点は捨てない。分け直すと面も作り直しになるので、
          // 引き継ぐ面の選択は残さない。
          setConflictPaused(true);
          setMessage(null);
          onConflicts?.(outcome, edit, () => {
            setState(backToDrawing);
            setConflictPaused(false);
            setCarriedFields(typedFieldsOf(props));
          });
          return;
        case PROCESS_STATUS.Rejected:
          // 内部エラーなら、「開発者へ報告」の案内も付ける。
          setRejected(true);
          setCarriedFields(typedFieldsOf(props));
          setMessage(
            outcome.kind === REJECTION_KIND.Internal
              ? withReportHint(outcome.message)
              : outcome.message,
          );
          return;
      }
    },
    [
      resolveFeature,
      resolveStore,
      ids,
      reusableVertex,
      anchorTime,
      startProcess,
      onCommitted,
      onConflicts,
      rearm,
    ],
  );

  // すべて中止し、選択を元に戻す。ツールの切り替え（resetForSwitch）では選択を変更しない。確定で
  // 選び直した地物の選択まで消えるため。
  const cancel = useCallback(() => {
    discard();
    onCancelled?.();
  }, [discard, onCancelled]);
  const resetForSwitch = useCallback(() => discard(), [discard]);

  // 対象が見えなくなったら、選択する段階へ戻る。押したときだけ調べると、見えない地物をそのまま
  // 分割できてしまう。対象が無ければ何もしないので、2 回呼ばれてもよい。
  const dropTarget = useCallback(() => {
    if (
      state.phase === KNIFE_PHASE.Inactive ||
      state.phase === KNIFE_PHASE.SelectingTarget
    ) {
      return;
    }
    setState(startKnife());
    setConflictPaused(false);
    setRejected(false);
    setMessage(KNIFE_TARGET_GONE_MESSAGE);
  }, [state.phase]);

  // ここからの 2 つは Escape 用で、1 回に 1 段だけ戻る。［キャンセル］の `cancel` は、全部やめる。

  /** 1 段目: 分断線の点列だけをまとめて捨て、対象は掴んだままにする。 */
  const discardCutLine = useCallback(() => {
    setState((s) => {
      if (s.phase !== KNIFE_PHASE.DrawingCut) return s;
      if (s.line.points.length === 0) return s;
      // 対象を選んだ直後と同じ状態へ戻す。
      return selectTargetTx(startKnife(), s.targetId);
    });
    setMessage(null);
  }, []);

  /**
   * 年を動かすときの［破棄する］。どの段階からでも、対象を残して、点の無い状態へ戻す。対象がその
   * 年に無いときに外すのは、呼び出し側が行う。
   */
  const discardForTimeMove = useCallback(() => {
    setState((s) =>
      s.phase === KNIFE_PHASE.Inactive || s.phase === KNIFE_PHASE.SelectingTarget
        ? s
        : selectTargetTx(startKnife(), s.targetId),
    );
    setRejected(false);
    setMessage(null);
  }, []);

  // 分けた面は確定し直したときに作り直すので、選びかけの引き継ぎ先は持ち越さない。
  const backToCut = useCallback(() => {
    setState(backToDrawing);
    setMessage(null);
  }, []);

  // 断られた理由の文は、直す手がかりなので残す。
  const resumeFromRejected = useCallback(() => {
    if (!rejected) return;
    setState(backToDrawing);
    setRejected(false);
  }, [rejected]);

  /** 2 段階目: 対象だけを解除して対象選択へ戻す（ツールは継続し、拒否のメッセージは表示しない）。 */
  const releaseTarget = useCallback(() => {
    if (
      state.phase === KNIFE_PHASE.Inactive ||
      state.phase === KNIFE_PHASE.SelectingTarget
    ) {
      return;
    }
    setState(startKnife());
    setConflictPaused(false);
    setRejected(false);
    setMessage(null);
  }, [state.phase]);

  const flow: KnifeFlow = useMemo(() => {
    if (rejected) return KNIFE_FLOW.Rejected;
    if (conflictPaused) return KNIFE_FLOW.ConflictPaused;
    switch (state.phase) {
      case KNIFE_PHASE.Inactive:
        return KNIFE_FLOW.Idle;
      case KNIFE_PHASE.SelectingTarget:
        return KNIFE_FLOW.SelectingTarget;
      case KNIFE_PHASE.DrawingCut:
        return KNIFE_FLOW.DrawingCut;
      case KNIFE_PHASE.ChoosingInheritor:
        return KNIFE_FLOW.ChoosingInheritor;
      case KNIFE_PHASE.EnteringProperties:
        return KNIFE_FLOW.EnteringProperties;
    }
  }, [state, rejected, conflictPaused]);

  const targetId: FeatureId | null =
    state.phase === KNIFE_PHASE.DrawingCut ||
    state.phase === KNIFE_PHASE.ChoosingInheritor ||
    state.phase === KNIFE_PHASE.EnteringProperties
      ? state.targetId
      : null;

  const guide = useMemo(() => knifeGuideText(state), [state]);

  return {
    state,
    flow,
    targetId,
    guide,
    message,
    inheritChosenByUser,
    carriedFields,
    start,
    selectTarget,
    placeCutPoint: placeCutPointAction,
    circleCutLine: circleCutLineAction,
    clickInsideCircle,
    undoCutPoint,
    confirmCut: confirmCutAction,
    selectInheritor,
    placeIsland,
    showIsland,
    followGeoParams,
    confirmInheritor,
    save,
    dropTarget,
    recheckCut,
    discardCutLine,
    backToCut,
    resumeFromRejected,
    discardForTimeMove,
    releaseTarget,
    cancel,
    resetForSwitch,
  };
}

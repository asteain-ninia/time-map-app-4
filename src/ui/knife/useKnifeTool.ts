// U26 — the knife-tool interaction hook (FR-90 / FR-92 / FR-93 / FR-94,
// 教訓 5.2 / 5.7 / 5.8 / 5.11 / 5.14 / 5.22).
//
// UI layer: holds the TRANSIENT knife state (the domain {@link KnifeState}
// discriminated machine) and DRIVES the whole interaction by delegating every
// decision to the pure U26 domain transitions — start → select target → place /
// undo / close cut points → confirm cut (= 分割可能検証) → choose継承先 → confirm
// → 非継承側プロパティ入力 → U13. It never re-implements geometry or mutates shared
// domain state (教訓 5.22 確定までの非破壊).
//
// This hook is exactly the消費する ui コンシューマ the integration lens flagged as
// missing: the domain session.ts transitions are unreachable code WITHOUT a UI that
// subscribes to and drives them (教訓 5.7「ロジック側に関数があっても UI からの呼び出し
// がなければ機能しない」). Every completion trigger — confirmCut / confirmInheritor /
// save — is wired here to real logic, and the SINGLE `discard` 契約 runs on every
// exit path (cancel / commit / tool switch / mode switch / Escape) so一時状態
// (オーバーレイ・分断線ドラフト・固定円・選択中継承先・プレビュー) never leaks (受け入れ
// 基準 8 / 教訓 5.2).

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
import { getVertex, type Vertex, type VertexStore } from '../../domain/vertex';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';
import {
  KNIFE_PHASE,
  SPLIT_CHECK_STATUS,
  assembleSplitProposal,
  backToDrawing,
  cancelKnife,
  checkSplittable,
  splitRefusalText,
  clickInsideCircle as clickInsideCircleTx,
  confirmCut,
  confirmInheritor as confirmInheritorTx,
  createInheritanceChoiceAt,
  arrangeIslands,
  executeSplit,
  fixedCutsOnly,
  islandArrangementProblem,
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
import { circlingProblem } from '../../domain/world-ring/circling-draft';
import { shapeRejectionMessage } from '../add/strings';

import { typedFieldsOf, type TypedFields } from '../add/add-draft-store';
import { KNIFE_STRINGS, KNIFE_TARGET_GONE_MESSAGE, KNIFE_TOOL_TEXT } from './strings';
import { withReportHint } from '../strings';

import type { ResolveFeature, ResolveVertexStore, ResolveAnchorTime } from '../shell/tool-ports';

// --- Layer-crossing ports (the contracts; 教訓 5.33 / 5.34) ------------------

/**
 * Start the U13 consistency process for the split proposal (FR-94 / §依存 U13).
 * Generic over the opaque domain state `S`; the host binds it to U13's
 * `startProcess(current, proposal, ports)`. The proposal carries the WHOLE split
 * (継承先更新 + 非継承側新規 + 頂点 + 共有継続) in ONE snapshot so U13 confirms it as a
 * single不可分 undo unit (FR-94).
 */
export type StartSplitProcess<S> = (
  proposal: EditProposal<SplitEditProposal>,
) => ProcessResult<S>;

/** 行き先を変えたために成立しなくなった分割の文。 */
const arrangementRefusal = (result: SplitResult): string | null => {
  const problem = islandArrangementProblem(result);
  return problem === ISLAND_ARRANGEMENT_PROBLEM.Empty ? KNIFE_STRINGS.emptyIslandSide
    : problem === ISLAND_ARRANGEMENT_PROBLEM.Thin ? KNIFE_STRINGS.thinIslandSide : null;
};

export interface UseKnifeToolOptions<S> {
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  /**
   * 確定の時点のプロジェクトの赤道長・扁平率。既定の継承先（いちばん大きい片）を、板に出す
   * 面積と同じ惑星の上の面積で選ぶ（B325）。
   */
  readonly resolveGeoParams: () => GeoParams;
  readonly anchorTime: ResolveAnchorTime;
  readonly ids: ShapeToolIdPorts;
  /**
   * 元の頂点を新しい片が使い回してよいかの判定を、確定の時点で作成して返す（後ろの錨に出てくる id
   * は使い回さない。`createVertexReuseCheck`）。省略時は常に使い回す。
   */
  readonly reusableVertex?: () => VertexReuseCheck;
  /**
   * 分割後の形が確定時の検査で拒否されると分かっているときのエラーメッセージ。名前を入力する前に表示する。
   * 拒否されなければ null。分断線を確定した時点では切る土地だけを分割した形で、引き継ぎ先と飛び地の行き先を確定した
   * 時点ではそのとおりに分割した形で確認する。
   */
  readonly cutRefusal?: ((target: LeafFeature, result: SplitResult, inheritIndex: number) => string | null) | undefined;
  readonly startProcess: StartSplitProcess<S>;
  /** Commit handler (教訓 5.11): host swaps state + re-resolves selection. */
  readonly onCommitted: (result: ProcessResult<S>, snapshot: SplitEditProposal) => void;
  /**
   * Conflict handler (FR-62): host opens the conflict-resolution flow. `resume` は、重なりの解決を
   * やめたときに宿主が呼ぶ口（B491）。分断線の点を打っている途中へ戻る。
   */
  readonly onConflicts?:
    | ((result: ProcessResult<S>, proposal: EditProposal<SplitEditProposal>, resume: () => void) => void)
    | undefined;
  /**
   * Promote the chosen target into the host selection (HB3-6 / HB3-18): so the
   * knife target is highlighted (its resolved shape drawn via the live selection)
   * AND drawn in the selection color while the knife operates on it. Called ONLY
   * after the LEAF gate passes, so clicking an aggregate never selects it.
   */
  readonly onTargetSelected?: ((featureId: FeatureId) => void) | undefined;
  /**
   * Undo the {@link onTargetSelected} promotion when the user CANCELS (Escape /
   * cancel button / rejection dismiss). Without this, a promoted knife target leaks
   * into the host selection after cancel — it stays highlighted and becomes the
   * Delete target (review-confirmed HIGH). NOT called on commit (the host's
   * onCommitted re-resolves selection to the inheritor) nor on tool/mode switch
   * (setActiveTool/setMode already clear selection — clearing again post-commit
   * would wipe the just-promoted inheritor).
   */
  readonly onCancelled?: (() => void) | undefined;
}

// --- Flow phase the chrome reads (mirrors the domain phase + U13 outcomes) ----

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
  /** The domain session state (the render layer + chrome read this). */
  readonly state: KnifeState;
  /** The flow phase the chrome branches on (domain phase + U13 outcomes). */
  readonly flow: KnifeFlow;
  /** The selected target id (or null while still选択中). */
  readonly targetId: FeatureId | null;
  /** The per-phase Japanese guide line (FR-92), from the domain. */
  readonly guide: string;
  /** The Japanese rejection message (分割可能検証失敗 / U13 reject), else null. */
  readonly message: string | null;
  /**
   * 継承先を既定（いちばん大きい片）から選び直したか、飛び地の行き先を変えたか。選び直した継承先は、板を開いたまま
   * 扁平率が変わって片の大小が入れ替わっても変更しない（B330）。既定のままなら追随する。素性入力の局面で Escape が
   * 効くかどうかの判定にもこの値を使う（今の設定の大小と比べ直すと、扁平率を変えただけで「選び直した」
   * 扱いになったり、選び直した履歴が消えたりする）。
   */
  readonly inheritChosenByUser: boolean;
  /**
   * 重なりの解決をやめた後や、保存が拒否された後に分断線へ戻るときに持ち越す、入力済みの名前・種別（B491）。線の点が
   * 無くなるか、対象の選択を解除したら破棄する。持ち越していなければ null。
   */
  readonly carriedFields: TypedFields | null;
}

export interface UseKnifeToolActions {
  /** 起動: overlay on, awaiting a target click (教訓 5.7 start trigger). */
  start(): void;
  /** Select the clicked target (LEAF only; FR-44). No-op on aggregate / miss. */
  selectTarget(featureId: FeatureId): void;
  /** Place a cut-line vertex (FR-90). */
  placeCutPoint(point: WorldCoordinate): void;
  /** 1〜2 点の分断線を、世界を一周する線にする。一周させられない線は、面の追加と同じ文で断る。 */
  circleCutLine(): void;
  /** A click inside the固定円: closes the cut at ≥3 pts, else adds a vertex (FR-92). */
  clickInsideCircle(point: WorldCoordinate, insideCircle: boolean): void;
  /** 最後の頂点取り消し (FR-78). */
  undoCutPoint(): void;
  /** CONFIRM the cut (= 分割可能検証 + executeSplit; 教訓 5.7 完了トリガー). */
  confirmCut(): void;
  /** Highlight a継承先 piece by INDEX (FR-93 / HB3-5/19 n-way). */
  selectInheritor(index: number): void;
  /** 飛び地の行き先を変える（B69）。 */
  placeIsland(island: number, place: IslandPlace): void;
  /** 図と地図で示す飛び地を選ぶ。null なら示さない。 */
  showIsland(island: number | null): void;
  /**
   * 測地の設定（赤道長・扁平率）が変わったら呼ぶ。継承先を選び直していない間は、既定の
   * 継承先を新しい設定のいちばん大きい片へ追随させる（B330。板の面積は描くたびに今の
   * 設定で測り直すので、既定だけ古い大小のままだと面積と食い違う）。
   */
  followGeoParams(geoParams: GeoParams): void;
  /** CONFIRM the继承先 → 非継承側プロパティ入力 (教訓 5.7 完了トリガー). */
  confirmInheritor(): void;
  /** SAVE非継承側 props → assemble proposal → U13 (教訓 5.7 完了トリガー). */
  save(props: NewFeatureProperties): void;
  /**
   * The acquired target stopped being a valid split target (it went FR-113-hidden, or
   * the time moved to an instant where it is not effective). Return to 対象選択 with a
   * Japanese explanation, keeping the tool ARMED — the mirror of the store's own
   * activeFeature heal (setCurrentTime → revalidateForTime / setFeatureHidden →
   * deselect). NOT a cancel: the user did not ask to leave the knife (W3-AB).
   */
  dropTarget(): void;
  /**
   * **Esc の階段 1 段目**（設計書 §D.4 / §D.4.1）: 引いた分断線の点列だけを **まとめて**
   * 捨て、**対象は掴んだまま**分断線の引き直しへ戻る。1 点ずつ戻すのは `Ctrl+Z` と
   * オプションバーの［1 つ戻す］（{@link UseKnifeToolActions.undoCutPoint}）の役目である
   * ―― 200 点打っていたら 200 回押すことになる形を、いちばん押しやすい打鍵に持たせない。
   *
   * DrawingCut 以外では何もしない（冪等）。
   */
  discardCutLine(): void;
  /**
   * 記録が変わったら呼ぶ。分割した後（継承先を選ぶ・プロパティを入力する局面）に対象の形が変わっていたら、分割した
   * 形を破棄し、分断線を残したまま引き直しの局面へ戻して理由を表示する。分割した形は分割時点の面から
   * 作ってあるので、そのまま確定すると現在の面の一部が消える（編集メニューの「元に戻す」は、プロパティを
   * 入力している間も押せる）。
   */
  recheckCut(): void;
  /** 引き継ぎ先を選ぶ画面を閉じ、点と対象を残したまま分断線の引き直しへ戻る（Escape の 1 段）。 */
  backToCut(): void;
  /** 保存が拒否された局面から、点を残したまま分断線の引き直しへ戻る。入力した名前・種別は持ち越す。 */
  resumeFromRejected(): void;
  /** 年の移動の［破棄する］。どの局面からでも、対象を掴んだまま空の分断線へ戻す（B112）。 */
  discardForTimeMove(): void;
  /**
   * **Esc の階段 2 段目**（設計書 §D.4）: 掴んでいる対象だけを離して対象選択へ戻る。
   * **道具は持ったまま**で、下書きも選択も道具側では触らない ―― 対象を選択へ昇格させた
   * 後始末はコントローラの持ち場である（自分が昇格させたものだけを戻す）。
   *
   * {@link dropTarget} と状態遷移は同じだが、**理由が違うので分けてある**: あちらは
   * 「対象が見えなくなった」ので日本語の断りを出す、こちらは利用者自身が Escape で
   * 離したので断りは出さない（何も起きていないのに理由が出るのは嘘である）。
   */
  releaseTarget(): void;
  /** Cancel the whole operation; discard ALL transient state (Escape; 教訓 5.2). */
  cancel(): void;
  /** Run the reset契約 on an external tool/mode switch (教訓 5.2 (d)/(e)). */
  resetForSwitch(): void;
}

export type UseKnifeTool = UseKnifeToolState & UseKnifeToolActions;

/** 面の形（輪ごとの頂点の並びと座標）を 1 つの文字列にしたもの。同じ形かを比べるためだけに使う。 */
function shapeKeyOf(feature: Feature, store: VertexStore): string {
  if (feature.kind !== FEATURE_KIND.Leaf) return '';
  // 頂点 id は任意の文字列を許すため、区切り文字でつなぐと別の形が同じキーになりうる（B308）。輪・
  // 頂点・座標の境目が保たれる JSON の入れ子にする。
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

// --- The hook ---------------------------------------------------------------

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
  // 引いた線が無くなったら（全部戻した・破棄した・対象の選択を解除した・確定して初期状態に戻った）、その線に
  // 付けた名前も破棄する。
  const lineGone =
    state.phase === KNIFE_PHASE.Inactive ||
    state.phase === KNIFE_PHASE.SelectingTarget ||
    (state.phase === KNIFE_PHASE.DrawingCut && state.line.points.length === 0);
  useEffect(() => {
    if (lineGone) setCarriedFields(null);
  }, [lineGone]);
  /**
   * 確定を待っている切った形の、切った時の対象の形（{@link shapeKeyOf}）。{@link UseKnifeToolActions.recheckCut} が
   * 今の形と比べる。確定したら、待っている形は無いので null。
   */
  const cutShapeKeyRef = useRef<string | null>(null);

  // The SINGLE reset契約 every exit path funnels through (教訓 5.2). Drops the
  // session, the message and any U13 outcome flag together.
  const discard = useCallback(() => {
    setState(cancelKnife()); // = idle()
    setMessage(null);
    setConflictPaused(false);
    setRejected(false);
    setInheritChosenByUser(false);
  }, []);

  // **確定したあとは道具を持ったまま次の対象を待つ**（設計書 §D.2 の「道具の確定」の行 /
  // §D.4「確定したあとも同じ」/ 増分 5 の手直し B2）。
  //
  // 旧版は確定でも {@link discard} を走らせて Idle（＝構えていない）へ落としていた。
  // これが成り立っていたのは、**合成ルートが確定直後に `setActiveTool(null)` を呼んで
  // いた**からで、5 道具のうちナイフだけが確定で道具を降りていた（GPT #10）。道具を
  // 保持する形へ揃えると、Idle へ落とす旧版は「構えているのに何も受け付けない」死んだ
  // 状態になる ―― だから確定は「捨てる」ではなく「**構え直す**」である。
  const rearm = useCallback(() => {
    setState(startKnife());
    setMessage(null);
    setConflictPaused(false);
    setRejected(false);
    setInheritChosenByUser(false);
  }, []);

  const start = useCallback(() => {
    // Start replaces the slot — any残存 from a prior session is dropped (教訓 5.2 (a)).
    setMessage(null);
    setConflictPaused(false);
    setRejected(false);
    setInheritChosenByUser(false);
    setState(startKnife());
  }, []);

  const selectTarget = useCallback(
    (featureId: FeatureId) => {
      // FR-44 / 教訓 5.25: only LEAF features are valid targets. Resolve + gate here
      // so the geometry path never sees an aggregate.
      const feature = resolveFeature(featureId);
      if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) {
        setMessage(KNIFE_TOOL_TEXT.notTerminal);
        return;
      }
      setMessage(null);
      setState((s) => selectTargetTx(s, featureId));
      // HB3-6 / HB3-18: promote the (valid leaf) target into the host selection so
      // it is highlighted + drawn in the selection color while the knife runs.
      onTargetSelected?.(featureId);
    },
    [resolveFeature, onTargetSelected],
  );

  /**
   * 分断線を描き替える。線が変わったら、前の線を拒否したときのエラー文を消す（変わらない操作では残す。
   * 教訓 5.12）。
   */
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

  // CONFIRM CUT trigger (教訓 5.7): re-run the SAME domain validation (教訓 5.26 確定
  // 前にも同じサービスで) and execute the split. On success advance to継承先選択 seeded
  // with the LARGEST piece (増分 8B の手直し: 元の地物は既定でいちばん大きい片に残る。
  // FR-93 の赤い枠は今までどおり小さい方を囲む; HB3-5/19 n-way); on failure
  // surface the Japanese message and stay in DrawingCut — nothing is recorded (教訓 5.22).
  const confirmCutAction = useCallback(() => {
    setState((s) => {
      if (s.phase !== KNIFE_PHASE.DrawingCut) return s;
      const feature = resolveFeature(s.targetId);
      const store = resolveStore();
      if (feature === undefined) {
        setMessage(KNIFE_TOOL_TEXT.shapeUnresolvable);
        return s;
      }
      const check = checkSplittable(feature, store, s.line);
      if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
        setMessage(splitRefusalText(feature, s.line, check));
        return s; // stay in DrawingCut (教訓 5.22).
      }
      const result = executeSplit(feature, store, s.line);
      if (result === undefined) {
        // Re-validation failed at execute time — surface a fresh message (教訓 5.26).
        const fresh = checkSplittable(feature, store, s.line);
        setMessage(fresh.status === SPLIT_CHECK_STATUS.NotSplittable ? splitRefusalText(feature, s.line, fresh) : null);
        return s;
      }
      const inheritIndex = defaultInheritorIndex(result, resolveGeoParams());
      const unavoidable = result.outlines === undefined || result.outlines.originalPieces !== undefined ? result : arrangeIslands(result, inheritIndex, fixedCutsOnly(result.outlines));
      // 閉じた線・一周する線の島は割らないため、行き先を替えても切り口は変わらない。
      // 開いた線と同じく、避けられない切り口は選択の板を開く前に確かめる。
      const refusal = feature.kind === FEATURE_KIND.Leaf ? cutRefusal?.(feature, unavoidable, inheritIndex) ?? null : null;
      if (refusal !== null) {
        setMessage(refusal);
        return s;
      }
      setMessage(null);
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
    // 居なくなった対象は {@link dropTarget} が手放す。確定した後は、見直す切った形が無い。
    if (feature === undefined || cutShapeKeyRef.current === null) return;
    if (shapeKeyOf(feature, resolveStore()) === cutShapeKeyRef.current) return;
    setState(backToDrawing);
    setRejected(false);
    setMessage(KNIFE_TOOL_TEXT.targetShapeChanged);
  }, [state, resolveFeature, resolveStore]);

  // 既定の片と行き先を選び直したら「選び直していない」に戻る（その後の扁平率の変更に追随する）。
  const choose = useCallback(
    (next: KnifeState) => {
      if (next.phase !== KNIFE_PHASE.ChoosingInheritor) return;
      setMessage(arrangementRefusal(next.result));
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
        setState((s) => selectInheritorTx(s, largest));
      }
    },
    [state, inheritChosenByUser],
  );

  // CONFIRM INHERITOR trigger (教訓 5.7): advance to非継承側プロパティ入力. 飛び地の切り口が隣接する地物を
  // 壊すかは、行き先が決まったここで確認する。拒否されたら、行き先を選び直せるよう画面に残る。
  const confirmInheritor = useCallback(() => {
    if (state.phase !== KNIFE_PHASE.ChoosingInheritor) return;
    const { result, selectedIndex, targetId } = state;
    const feature = result.outlines === undefined ? undefined : resolveFeature(targetId);
    const refusal = arrangementRefusal(result) ?? (feature?.kind === FEATURE_KIND.Leaf ? cutRefusal?.(feature, result, selectedIndex) ?? null : null);
    setMessage(refusal);
    if (refusal === null) setState(confirmInheritorTx);
  }, [state, resolveFeature, cutRefusal]);

  // SAVE trigger (教訓 5.7): assemble the indivisible proposal (継承先 = the confirmed
  // side, 非継承側 = the other with U23 props), adapt to a U13 EditProposal carrying
  // the WHOLE split in one snapshot (FR-94), and run U13. Branch on the discriminated
  // result (受け入れ基準 6).
  //
  // 計算と結果の受け渡しは、`setState` の更新関数の外で行う。更新関数は React が何度呼んでもよい決まりで、
  // StrictMode では 2 回呼ばれ、確定が 2 回記録される。局面は、進行表示を描く間に変わりうるので今の値を読む。
  const save = useCallback(
    (props: NewFeatureProperties) => {
      const s = stateRef.current;
      if (s.phase !== KNIFE_PHASE.EnteringProperties) return;
      const feature = resolveFeature(s.targetId);
      const store = resolveStore();
      if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) {
        setMessage(KNIFE_TOOL_TEXT.shapeUnresolvable);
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
          // 記録の変化は、下の構え直しより先に描かれることがある。自分の確定が変えた形を「切った後に
          // 変わった」と読ませない（B581）。
          cutShapeKeyRef.current = null;
          // 教訓 5.11: host swaps state + re-resolves selection from the snapshot
          // (継承先 = inheritorFeatureId, 新規 = newFeature.id). Then discard ALL
          // transient state (教訓 5.2).
          onCommitted(outcome, edit.snapshot);
          // **道具は降りない**（B2）。次の対象を待つ構えへ戻す。
          rearm();
          return;
        case PROCESS_STATUS.ConflictsPending:
          // FR-62: pause; the host opens the conflict flow. Keep the session
          // (paused, not abandoned) until the conflict flow commits (the host re-arms the
          // tool) or cancels (the host calls the resume below, B491). 片は切り直しで作り直すので、
          // 継承先の選択は持ち越さない（切るたびに継承先を選ぶ画面で確かめる）。
          setConflictPaused(true);
          setMessage(null);
          onConflicts?.(outcome, edit, () => {
            setState(backToDrawing);
            setConflictPaused(false);
            setCarriedFields(typedFieldsOf(props));
          });
          return;
        case PROCESS_STATUS.Rejected:
          // FR-115 / 117: an internal-error (e.g. a guarded applyProposal throw on
          // a stale inheritor) carries the「開発者へ報告」hint, matching add/conflict
          // — never surface the raw internal message without the guidance.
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

  // HB3-6/18 review fix: an explicit cancel (Escape / cancel button / rejection
  // dismiss) un-promotes the knife target from the host selection (onCancelled), so a
  // cancelled target does not leak as the highlighted + Delete-able selection. The
  // tool/mode-switch path (resetForSwitch) does NOT clear here — setActiveTool/setMode
  // already cleared selection, and clearing on the post-commit setActiveTool(null)
  // would wipe the inheritor the commit just promoted.
  const cancel = useCallback(() => {
    discard();
    onCancelled?.();
  }, [discard, onCancelled]);
  const resetForSwitch = useCallback(() => discard(), [discard]);

  // W3-AB fix-forward: the acquired target went FR-113-hidden / stopped existing at the
  // current time. The visibility gate must be a SKIP that keeps working, not a one-shot
  // check at the click — otherwise the emphasis freezes on a shape the user can no longer
  // see and 確定 would split a hidden feature (不変条件「非表示地物はツール取得からも
  // 消える」の破れ). Return to 対象選択 (tool stays ARMED — the user did not cancel) with a
  // message, mirroring the store's own selection heal. Idle / SelectingTarget hold no
  // target, so the call is a no-op there (idempotent: the host effect may fire twice).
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

  // --- Esc の階段（設計書 §D.4 / §D.4.1。増分 5 の手直し B1）--------------------
  //
  // **`cancel` との違い**: `cancel` は［キャンセル］ボタン・拒否の dismiss・板の取消 ―― つまり
  // 利用者が「この作業をやめる」と**言った**ときの経路で、道具ごと降りてよい。下の 2 つは
  // **Escape の経路**で、1 回押すごとに 1 段だけ戻る（下書き → 対象 → …）。同じ「やめる」
  // でも、ボタンは意思表示、Escape は 1 段戻すという別の意味を持たせてある。

  /** 1 段目: 分断線の点列だけをまとめて捨て、対象は掴んだままにする。 */
  const discardCutLine = useCallback(() => {
    setState((s) => {
      if (s.phase !== KNIFE_PHASE.DrawingCut) return s;
      if (s.line.points.length === 0) return s;
      // 対象を選び直したのと同じ状態（＝空の分断線を持つ DrawingCut）へ戻す。
      // 点列の作り方をここで書き起こさず、ドメインの遷移を 2 つ重ねる（教訓 5.29）。
      return selectTargetTx(startKnife(), s.targetId);
    });
    setMessage(null);
  }, []);

  /**
   * 年の移動の［破棄する］（B112）。どの局面からでも、対象を掴んだまま空の分断線へ戻す。Escape の
   * 1 段戻りとは別の処理である ―― 素性の局面の Escape は対象を離す段まで戻る。対象がその年に
   * 居なければ、手放すのは宿主の見張りの持ち場。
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

  // 片は確定し直したときに作り直すので、選びかけの引き継ぎ先は持ち越さない。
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

  /** 2 段目: 対象だけを離して対象選択へ戻す（道具は持ったまま・断りは出さない）。 */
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

  // --- Derived view -------------------------------------------------------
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

// Re-export inheritance helpers callers commonly need at the wiring site.
export { type Vertex };

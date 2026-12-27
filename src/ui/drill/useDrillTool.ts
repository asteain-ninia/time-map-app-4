// U27 — the drill-tool (穴あけによる新地物生成) interaction hook (FR-45 / FR-92 /
// FR-94 / FR-97, 教訓 5.2 / 5.7 / 5.11 / 5.22 / 5.26).
//
// UI layer: holds the TRANSIENT drill state (chosen target末端 + the region vertex
// draft + a message) and DRIVES the whole interaction by delegating every domain
// decision to the pure U27 functions — start → select target末端 (LEAF gate) → place
// ≥3 region vertices / undo → confirm region → 新地物プロパティ入力 (U23 form re-use) →
// save runs `drillRegion` (妥当性検証 + U06 差/積 + 新地物生成 + 上位領域初期継承) and
// adapts the DrillEditProposal to a U13 EditProposal<DrillEditProposal> (via the domain's
// `toEditProposal`) then runs U13 through the injected startProcess. It NEVER
// re-implements geometry or mutates shared domain state before confirm (教訓 5.22
// 確定までの非破壊). The domain command + assembler already existed and were unit-tested;
// this hook is the消費する ui コンシューマ that makes them reachable (教訓 5.7 —
// integration-lens: dead code until the UI drives it).
//
// The single reset契約 ({@link discard}) runs on every exit path (cancel / commit /
// tool switch / mode switch / Escape) so the transient draft never leaks (教訓 5.2).
// Drill is structurally the KNIFE flow (target末端 → geometry input → 新地物プロパティ →
// 2 地物 1 undo 確定) with the ring-edit face-select+vertex-input bridge.

import { useCallback, useEffect, useMemo, useState } from 'react';

import type { WorldCoordinate } from '../../domain/coordinate';
import {
  PROCESS_STATUS,
  REJECTION_KIND,
  type EditProposal,
  type ProcessResult,
} from '../../domain/consistency/index';
import type { LeafFeature, NewFeatureProperties } from '../../domain/feature';
import { FEATURE_KIND } from '../../domain/feature';
import type { FeatureId, ShapeToolIdPorts, VertexId } from '../../domain/ids';
import { ADD_TOOL_KIND, resolveSnap, SNAP_SOURCE, type AddToolKind } from '../../domain/add/index';
import { DEFAULT_GRID_SPACING_DEG, type GridSpacingDeg } from '../../domain/basemap/grid';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';
import {
  checkDrillable,
  DRILL_CHECK_STATUS,
  DRILL_REJECT,
  DRILL_STATUS,
  drillRegion,
  drillRejectMessage,
  toEditProposal as toDrillEditProposal,
  type DrillEditProposal,
} from '../../domain/drill/index';

import { DRILL_STRINGS } from './strings';
import { withReportHint } from '../strings';
import { typedFieldsOf, type TypedFields } from '../add/add-draft-store';
import type { AddProximityCandidate } from '../add/useAddTool';
// 世界の外の断りは追加の道具と同じ文（画面の言い方を道具ごとに割らない。B143）。
import { ADD_STRINGS, shapeRejectionMessage } from '../add/strings';
import { readOutlinePress } from '../../domain/world-ring/pole-press';
import { closingEdgeCirclesWorld, placedShortWay } from '../../domain/geo/long-edge';
import { beforeNextPoint, VERTEX_REUSE, vertexReuseOf, withoutClosingPoint } from '../../domain/world-ring/circling-draft';
import { continuousCorners, poleCornerProblem } from '../../domain/world-ring/pole-corner';

import type { ResolveFeature, ResolveVertexStore, ResolveAnchorTime } from '../shell/tool-ports';

// --- Layer-crossing ports (the contracts; 教訓 5.33 / 5.34) ------------------

/**
 * Start the U13 consistency process for the drill proposal (FR-94 / §依存 U13).
 * Generic over the opaque domain state `S`; the host binds it to U13's
 * `startProcess(current, proposal, ports)` via {@link createLiveDrillBinding}. The
 * proposal carries the WHOLE drill (原末端への穴形成 + 新地物 + 頂点) in ONE snapshot so
 * U13 confirms it as a single不可分 undo unit (FR-94).
 */
export type StartDrillProcess<S> = (
  proposal: EditProposal<DrillEditProposal>,
) => ProcessResult<S>;

export interface UseDrillToolOptions<S> {
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  readonly anchorTime: ResolveAnchorTime;
  readonly ids: ShapeToolIdPorts;
  /**
   * 元の頂点を新しくできた地物が使い回してよいかの判定を、確定の時点で作って返す
   * （より新しい年の歴史の錨に出てくる id は使い回さない。`createVertexReuseCheck`。分割ツールと
   * 同じ）。省略時は常に使い回す。
   */
  readonly reusableVertex?: () => VertexReuseCheck;
  /** グリッドへの吸着（FR-78）の間隔。［面を追加］と同じプロジェクトの設定から読む。省略すると既定の間隔。 */
  readonly gridSpacing?: GridSpacingDeg | undefined;
  /** FR-31: 許容の距離の中にある既存の頂点（無ければ null）。供給元は［面を追加］と同じ。省略すると頂点へは吸着しない。 */
  readonly resolveProximity?: ((raw: WorldCoordinate, tool: AddToolKind) => AddProximityCandidate | null) | undefined;
  readonly startProcess: StartDrillProcess<S>;
  /** Commit handler (教訓 5.11): host swaps state + re-resolves selection. */
  readonly onCommitted: (result: ProcessResult<S>, snapshot: DrillEditProposal) => void;
  /**
   * Conflict handler (FR-62): host opens the conflict-resolution flow. `resume` は、重なりの解決を
   * やめたときに宿主が呼ぶ口（B491）。くり抜く形の点を打っている途中へ戻る。
   */
  readonly onConflicts?:
    | ((result: ProcessResult<S>, proposal: EditProposal<DrillEditProposal>, resume: () => void) => void)
    | undefined;
  /**
   * Promote the chosen target末端 into the host selection so it is highlighted while
   * drilling (mirrors the knife/ring-edit target promotion). Called ONLY after the
   * LEAF gate passes, so clicking an aggregate never selects it.
   */
  readonly onTargetSelected?: ((featureId: FeatureId) => void) | undefined;
  /** Un-promote the target on an explicit cancel (mirrors the knife onCancelled). */
  readonly onCancelled?: (() => void) | undefined;
}

// --- Flow phase the chrome reads (mirrors the transient state + U13 outcomes) ----

/** くり抜く領域を確定できる最少の頂点の数。 */
const MIN_REGION_VERTICES = 3;

export const DRILL_FLOW = {
  Idle: 'idle',
  /** Armed; awaiting a target末端 click (no draft yet). */
  SelectingTarget: 'selecting-target',
  /** A target末端 is chosen and the region vertex draft is running. */
  DrawingRegion: 'drawing-region',
  /** The region is confirmed; the新地物プロパティ input form is up. */
  EnteringProperties: 'entering-properties',
  /** U13 paused on a spatial conflict (FR-62). */
  ConflictPaused: 'conflict-paused',
  /** drillRegion / U13 rejected; a Japanese message is shown (教訓 5.22). */
  Rejected: 'rejected',
} as const;

export type DrillFlow = (typeof DRILL_FLOW)[keyof typeof DRILL_FLOW];

/** 配置した点。既存の頂点へ吸着した点は、その頂点の番号も持つ（確定すると同じ頂点を引く。FR-30）。 */
interface RegionPoint {
  readonly at: WorldCoordinate;
  readonly snappedTo: VertexId | null;
}

/** 吸着の予告。`used` は、この範囲でもう使った頂点か（クリックすると断られる）。 */
export interface DrillPreviewSnap {
  readonly coordinate: WorldCoordinate;
  readonly featureId: FeatureId;
  readonly used: boolean;
}

export interface UseDrillToolState {
  readonly flow: DrillFlow;
  /** The chosen target末端 id (null while still選択中). */
  readonly targetId: FeatureId | null;
  /** The in-progress region vertices (empty until a target is chosen). */
  readonly region: readonly WorldCoordinate[];
  /** 置いた点の数。範囲を閉じるために最初の点へ重ねた点も数えるので、取り消すたびに 1 つ減る。 */
  readonly placedCount: number;
  /** 仮の線に描く点。カーソルの所へ次の点を置くと形に入る点も含む。 */
  readonly drawnRegion: readonly WorldCoordinate[];
  /** The cursor-follow preview point（吸着した後の、クリックすると点を置く位置。null when idle / no draft）. */
  readonly preview: WorldCoordinate | null;
  /** クリックすると吸着する既存の頂点（無ければ null）。 */
  readonly previewSnap: DrillPreviewSnap | null;
  /** グリッドへの吸着が有効か。利用者の設定なので、範囲を破棄しても保持する（輪郭ツールと同じ）。 */
  readonly gridSnap: boolean;
  /** The per-state Japanese guide (FR-92). */
  readonly guide: string;
  /** A rejection / info message kept until a meaningful event (教訓 5.12). null = none. */
  readonly message: string | null;
  /** Whether the region draft can confirm (≥3 vertices). */
  readonly canConfirm: boolean;
  /**
   * 重なりの解決を中止したあとや保存が拒否されたあと、点を打つ状態へ戻るときに持ち越す名前・種別（B491）。点が
   * 無くなったら破棄する。持ち越していなければ null。
   */
  readonly carriedFields: TypedFields | null;
}

export interface UseDrillToolActions {
  /** 起動: overlay on, awaiting a target末端 click (教訓 5.7 start trigger). */
  start(): void;
  /** Run the reset契約 on an external tool / mode switch (教訓 5.2 (d)/(e)). */
  resetForSwitch(): void;
  /**
   * A LEFT click. `featureIdAtPoint` is the controller's own hit-test result (the
   * feature id under the click, or null), passed in so the hook stays free of any
   * point→id geometry — mirrors the knife/ring-edit split where the controller owns
   * `featureAtPoint` and the hook drives the state machine (教訓 5.14 / 5.33).
   *
   * TWO PHASES (N725-2 裁定 2026-07-25: ring-edit と同型に揃える): the FIRST click
   * picks the target末端 face ONLY (LEAF gate; no region vertex is placed by the
   * selection click); each SUBSEQUENT click adds a region vertex — deliberately
   * hit-test independent, so a vertex can sit in a hole void or outside the face
   * (the domain rejects an escaping region at save, not the click).
   */
  handleClick(point: WorldCoordinate, featureIdAtPoint: FeatureId | null, suppressSnap?: boolean, poleReach?: number): void;
  /** Update the cursor-follow preview (region draft). `suppressSnap` は、既存の頂点への吸着を切るか（`Ctrl`）。 */
  updatePreview(point: WorldCoordinate, suppressSnap?: boolean, poleReach?: number): void;
  /** 吸着の予告だけを消す（吸着の設定を変えたとき）。 */
  clearPreviewSnap(): void;
  setGridSnap(gridSnap: boolean): void;
  /** ポインタが地図を出た: カーソルを追う仮の頂点と辺を消す（B338）。地図へ戻れば次の {@link updatePreview} がまた出す。 */
  clearPreview(): void;
  /** 最後の頂点を取り消す (FR-78). */
  undoLastVertex(): void;
  /** CONFIRM the region → 新地物プロパティ入力 (教訓 5.7 完了トリガー). */
  confirmRegion(): void;
  /** SAVE新地物 props → drillRegion → toEditProposal → U13 (教訓 5.7 完了トリガー). */
  save(props: NewFeatureProperties): void;
  /**
   * **Esc の階段 1 段目**（設計書 §D.4 / §D.4.1）: くり抜く形の頂点列だけを **まとめて**
   * 捨て、**対象は掴んだまま**引き直しへ戻る。1 つずつ戻すのは `Ctrl+Z` と
   * オプションバーの［1 つ戻す］（{@link UseDrillToolActions.undoLastVertex}）の役目。
   */
  discardRegion(): void;
  /** 保存が拒否された状態から、点を残したままくり抜く形の描き直しへ戻る。入力した名前・種別は持ち越す。 */
  resumeFromRejected(): void;
  /** 年の移動の［破棄する］。どの局面からでも、対象を掴んだまま空の形へ戻す（B112）。 */
  discardForTimeMove(): void;
  /**
   * **Esc の階段 2 段目**（設計書 §D.4）: 掴んでいる対象だけを離して対象選びへ戻す。
   * **道具は持ったまま**。選択への昇格を戻すのはコントローラの持ち場である。
   */
  releaseTarget(): void;
  /** Cancel the whole operation; discard ALL transient state (Escape; 教訓 5.2). */
  cancel(): void;
}

export type UseDrillTool = UseDrillToolState & UseDrillToolActions;

// --- The hook ---------------------------------------------------------------

export function useDrillTool<S>(options: UseDrillToolOptions<S>): UseDrillTool {
  const {
    resolveFeature,
    resolveStore,
    anchorTime,
    ids,
    reusableVertex,
    gridSpacing = DEFAULT_GRID_SPACING_DEG,
    resolveProximity,
    startProcess,
    onCommitted,
    onConflicts,
    onTargetSelected,
    onCancelled,
  } = options;

  const [armed, setArmed] = useState(false);
  const [targetId, setTargetId] = useState<FeatureId | null>(null);
  const [placed, setPlaced] = useState<readonly RegionPoint[]>([]);
  // 最初の点をもう一度押したのは範囲を閉じる操作なので、その点は形に入れない。
  const region = useMemo(() => withoutClosingPoint(placed.map(({ at }) => ({ coordinate: at }))).map((p) => p.coordinate), [placed]);
  const [preview, setPreview] = useState<WorldCoordinate | null>(null);
  const drawnRegion = useMemo(
    () => preview === null ? region : beforeNextPoint([...placed.map(({ at }) => at), preview].map((coordinate) => ({ coordinate }))).map((p) => p.coordinate),
    [placed, region, preview],
  );
  const [previewSnap, setPreviewSnap] = useState<DrillPreviewSnap | null>(null);
  const [gridSnap, setGridSnap] = useState(false);
  const [entering, setEntering] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [conflictPaused, setConflictPaused] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [carriedFields, setCarriedFields] = useState<TypedFields | null>(null);
  // 囲んだ形が無くなったら（全部戻した・捨てた・対象を離した・確定した）、その形に付けた名前も捨てる。
  const regionGone = region.length === 0;
  useEffect(() => {
    if (regionGone) setCarriedFields(null);
  }, [regionGone]);

  // The SINGLE reset契約 every exit path funnels through (教訓 5.2). Drops the target,
  // the region draft, the preview, the message and any U13 outcome flag together;
  // `armed` (tool-active) is kept unless a full stop is requested (start / cancel /
  // resetForSwitch set it explicitly).
  const clearPreview = useCallback(() => {
    setPreview(null);
    setPreviewSnap(null);
  }, []);
  const clearPreviewSnap = useCallback(() => {
    setPreviewSnap(null);
  }, []);

  const discard = useCallback(() => {
    setTargetId(null);
    setPlaced([]);
    clearPreview();
    setEntering(false);
    setMessage(null);
    setConflictPaused(false);
    setRejected(false);
  }, [clearPreview]);

  const start = useCallback(() => {
    setArmed(true);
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
  // **`cancel` との違い**: `cancel` は［キャンセル］ボタン・拒否の dismiss・素性入力の板の
  // 取消 ―― 利用者が「この作業をやめる」と言った経路なので道具ごと降りてよい。下の 2 つは
  // **Escape の経路**で、1 回押すごとに 1 段だけ戻る。

  /** 1 段目: くり抜く形の頂点列だけをまとめて捨て、対象は掴んだままにする。 */
  const discardRegion = useCallback(() => {
    setPlaced([]);
    clearPreview();
    setMessage(null);
  }, [clearPreview]);

  /**
   * 年の移動時の［破棄する］（B112）。どの状態からでも、対象を選択したまま空の形へ戻す。Escape の 1
   * 段戻しとは別の処理である。属性入力の状態での Escape は対象を解除する段階まで戻る。対象がその
   * 年に存在しなければ、選択を解除するのは呼び出し側の監視処理の担当。
   */
  const discardForTimeMove = useCallback(() => {
    setPlaced([]);
    clearPreview();
    setEntering(false);
    setRejected(false);
    setMessage(null);
  }, [clearPreview]);

  // 断られた理由の文は、直す手がかりなので残す。
  const resumeFromRejected = useCallback(() => {
    if (!rejected) return;
    setEntering(false);
    setRejected(false);
  }, [rejected]);

  /** 2 段目: 対象だけを離して対象選びへ戻す（`armed` は保つので道具は持ったまま）。 */
  const releaseTarget = useCallback(() => {
    discard();
  }, [discard]);

  // Resolve + LEAF-gate a clicked feature id (educated by the SAME resolve ports the
  // confirm uses so the hit and the edit agree, 教訓 5.29). checkDrillable also gates
  // NotTerminal at confirm time, so this is a двойное防御 for the UX message.
  const resolveTargetLeaf = useCallback(
    (featureId: FeatureId): LeafFeature | undefined => {
      const feature = resolveFeature(featureId);
      if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
      return feature;
    },
    [resolveFeature],
  );

  /**
   * その位置で配置すると吸着する既存の頂点（無ければ null）。プレビューと配置の両方で同じこの関数を使う。対象の
   * 面自身の頂点も候補になる。
   */
  const snapCandidateAt = useCallback(
    (point: WorldCoordinate, suppressSnap: boolean): AddProximityCandidate | null =>
      suppressSnap ? null : (resolveProximity?.(point, ADD_TOOL_KIND.Face) ?? null),
    [resolveProximity],
  );
  /** その頂点を、範囲がもう同じ周で通っているか（{@link vertexReuseOf}）。 */
  const usesVertex = useCallback(
    ({ vertexId, coordinate }: AddProximityCandidate): boolean => {
      const next = placedShortWay(placed.at(-1)?.at, coordinate);
      return vertexReuseOf([...placed.map(({ at }) => at), next], (i) => placed[i]!.snappedTo === vertexId) === VERTEX_REUSE.SameTurn;
    },
    [placed],
  );

  const handleClick = useCallback(
    (pressed: WorldCoordinate, featureIdAtPoint: FeatureId | null, suppressSnap = false, poleReach = 0) => {
      if (!armed || entering) return;
      // A target末端 is chosen ⇒ this click adds a region vertex; else it picks the target.
      if (targetId !== null) {
        // Guard: the target must still exist (time move / delete abandons the draft).
        if (resolveTargetLeaf(targetId) === undefined) {
          setMessage(DRILL_STRINGS.targetGone);
          discard();
          return;
        }
        // 配置する座標は、［面を追加］と同じ優先順の 1 本で決める: 近くの既存の頂点（FR-31）→ 地図の端と外の極 →
        // グリッド（FR-78）→ クリックした座標。
        const { point, near: proximity } = readOutlinePress(pressed, poleReach, (at) => snapCandidateAt(at, suppressSnap));
        // 同じ輪が同じ頂点を 2 回引く形は作らない（FR-32。［面を追加］と同じ断り）。
        if (proximity !== null && usesVertex(proximity)) {
          setMessage(ADD_STRINGS.snapAlreadyUsed);
          return;
        }
        const { coordinate, source } = resolveSnap({ raw: point, gridSnap, gridSpacing, proximity });
        // どこにも吸着しない点は、押した座標のまま保持する。目盛りへ丸めると、斜めの線の上に並べた点と、1 目盛りの
        // 幅のある形を見分けられない（`drill-geometry.ts` の `flatRegionReject`）。記録する座標は、確定時の計算で
        // 丸める。
        const at = source === SNAP_SOURCE.None ? point : coordinate;
        setPlaced((p) => [
          ...p,
          { at: placedShortWay(p.at(-1)?.at, at), snappedTo: proximity?.vertexId ?? null },
        ]);
        clearPreviewSnap();
        setMessage(null);
        return;
      }
      if (featureIdAtPoint === null) return;
      const leaf = resolveTargetLeaf(featureIdAtPoint);
      if (leaf === undefined) {
        setMessage(DRILL_STRINGS.notLeaf);
        return;
      }
      // Phase 1 (N725-2): the selection click picks the face and places NO vertex —
      // the region starts empty and every vertex is an explicit phase-2 click.
      setTargetId(featureIdAtPoint);
      setPlaced([]);
      setMessage(null);
      onTargetSelected?.(featureIdAtPoint);
    },
    [armed, entering, targetId, resolveTargetLeaf, discard, onTargetSelected, snapCandidateAt, usesVertex, gridSnap, gridSpacing, clearPreviewSnap],
  );

  const updatePreview = useCallback(
    (pressed: WorldCoordinate, suppressSnap = false, poleReach = 0) => {
      const { point, near: proximity } = readOutlinePress(pressed, poleReach, (at) =>
        targetId === null ? null : snapCandidateAt(at, suppressSnap));
      setPreview(resolveSnap({ raw: point, gridSnap, gridSpacing, proximity }).coordinate);
      setPreviewSnap(
        proximity === null
          ? null
          : { coordinate: proximity.coordinate, featureId: proximity.featureId, used: usesVertex(proximity) },
      );
    },
    [targetId, snapCandidateAt, usesVertex, gridSnap, gridSpacing],
  );

  const undoLastVertex = useCallback(() => {
    setPlaced((p) => p.slice(0, -1));
    clearPreviewSnap();
    setMessage(null);
  }, [clearPreviewSnap]);

  // CONFIRM REGION trigger (教訓 5.7): advance to新地物プロパティ入力. The actual geometry
  // 妥当性検証 runs at `save` through drillRegion (教訓 5.26 確定前に同じサービスで検証),
  // so a too-small / invalid region surfaces its typed message there, not here.
  // 世界を一周する範囲だけはここで断る。頂点を動かしても直らず、別のツールを使うことになるので、名前を入力させない。
  const confirmRegion = useCallback(() => {
    if (targetId === null || region.length < MIN_REGION_VERTICES) return;
    const feature = resolveFeature(targetId);
    const cut = continuousCorners(region);
    if (feature !== undefined && closingEdgeCirclesWorld(cut)) {
      const check = checkDrillable(feature, resolveStore(), cut);
      if (check.status === DRILL_CHECK_STATUS.NotDrillable && check.reason === DRILL_REJECT.RegionCirclesWorld) {
        setMessage(drillRejectMessage(check.reason));
        return;
      }
    }
    setEntering(true);
    clearPreview();
    setMessage(null);
  }, [targetId, region, resolveFeature, resolveStore, clearPreview]);

  // SAVE trigger (教訓 5.7): assemble the新地物プロパティ, run the pure U27 command
  // (妥当性検証 + U06 差/積 + 新地物生成 + 上位領域初期継承), adapt the DrillEditProposal to
  // a U13 EditProposal<DrillEditProposal> (carrying the WHOLE drill in one snapshot, FR-94),
  // and run U13. Branch on the discriminated result (受け入れ基準 6): a DrillRejected
  // surfaces the domain's own Japanese文言 (二重定義回避) and moves to the Rejected step.
  const save = useCallback(
    (props: NewFeatureProperties) => {
      if (targetId === null) return;
      const feature = resolveFeature(targetId);
      const store = resolveStore();
      if (feature === undefined) {
        setMessage(DRILL_STRINGS.targetGone);
        return;
      }
      const newProperties: NewFeatureProperties =
        props.kindLabel === undefined
          ? { attributes: props.attributes, color: props.color }
          : { attributes: props.attributes, color: props.color, kindLabel: props.kindLabel };

      // 描いた範囲を拒否する。修正対象は描いた形なので、確定処理で拒否されたときと同じ状態へ移し、［戻って
      // 編集］と Esc で点と名前を残して描き直しへ戻れるようにする（B616）。何も記録しない（教訓 5.22）。
      const refuse = (reason: string): void => {
        setRejected(true);
        setCarriedFields(typedFieldsOf(props));
        setMessage(reason);
      };
      const poleProblem = poleCornerProblem(region);
      if (poleProblem !== null) {
        refuse(shapeRejectionMessage({ kind: poleProblem }));
        return;
      }
      const drilled = drillRegion({
        target: feature,
        store,
        region: continuousCorners(region),
        snappedVertexIds: placed.flatMap(({ snappedTo }) => (snappedTo === null ? [] : [snappedTo])),
        editBaseTime: anchorTime(),
        newProperties,
        ids,
        ...(reusableVertex === undefined ? {} : { reusable: reusableVertex() }),
      });
      if (drilled.status === DRILL_STATUS.Rejected) {
        // 妥当性検証拒否: surface the domain's Japanese文言 (教訓 5.26).
        refuse(drilled.message);
        return;
      }

      const edit = toDrillEditProposal(drilled.proposal, drilled.anchorTime);
      const snapshot = edit.snapshot;
      const outcome = startProcess(edit);
      switch (outcome.status) {
        case PROCESS_STATUS.Committed:
          // 教訓 5.11: host swaps state + re-resolves selection (promoting the new
          // feature). Then discard ALL transient state (教訓 5.2). Defer side effects
          // out of the synchronous save so React batches the discard cleanly.
          onCommitted(outcome, snapshot);
          discard();
          return;
        case PROCESS_STATUS.ConflictsPending:
          // FR-62: pause; the host opens the conflict flow. Keep the session (paused,
          // not abandoned) until the conflict flow commits (the host re-arms the tool) or
          // cancels (the host calls the resume below, B491).
          onConflicts?.(outcome, edit, () => {
            setConflictPaused(false);
            setEntering(false);
            setCarriedFields(typedFieldsOf(props));
          });
          setConflictPaused(true);
          setMessage(null);
          return;
        case PROCESS_STATUS.Rejected:
          // FR-115 / 117: an internal-error carries the「開発者へ報告」hint, matching
          // add/knife — never surface the raw internal message without guidance.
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
      targetId,
      resolveFeature,
      resolveStore,
      region,
      placed,
      anchorTime,
      ids,
      reusableVertex,
      startProcess,
      onCommitted,
      onConflicts,
      discard,
    ],
  );

  // --- Derived view -------------------------------------------------------
  const flow: DrillFlow = useMemo(() => {
    if (rejected) return DRILL_FLOW.Rejected;
    if (conflictPaused) return DRILL_FLOW.ConflictPaused;
    if (!armed) return DRILL_FLOW.Idle;
    if (entering) return DRILL_FLOW.EnteringProperties;
    return targetId !== null ? DRILL_FLOW.DrawingRegion : DRILL_FLOW.SelectingTarget;
  }, [rejected, conflictPaused, armed, entering, targetId]);

  const guide = useMemo(() => {
    if (entering) return DRILL_STRINGS.guideEnterProperties;
    if (targetId === null) return DRILL_STRINGS.guideSelectTarget;
    if (region.length === 0) return DRILL_STRINGS.guideDrawRegion;
    if (region.length < MIN_REGION_VERTICES) {
      return DRILL_STRINGS.guideDrawRegionMore(MIN_REGION_VERTICES - region.length);
    }
    return DRILL_STRINGS.guideDrawRegionReady;
  }, [entering, targetId, region.length]);

  const canConfirm = targetId !== null && region.length >= MIN_REGION_VERTICES;

  return {
    flow,
    targetId,
    region,
    placedCount: placed.length,
    drawnRegion,
    preview,
    previewSnap,
    gridSnap,
    guide,
    message,
    carriedFields,
    canConfirm,
    start,
    resetForSwitch,
    handleClick,
    updatePreview,
    clearPreview,
    clearPreviewSnap,
    setGridSnap,
    undoLastVertex,
    confirmRegion,
    save,
    discardRegion,
    resumeFromRejected,
    discardForTimeMove,
    releaseTarget,
    cancel,
  };
}

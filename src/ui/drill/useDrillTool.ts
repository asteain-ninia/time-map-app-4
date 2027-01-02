// 穴あけのツールの状態。対象の面・くり抜く形の点・文を持つ。形の計算と確定は
// domain（`drillRegion` など）が行い、確定するまで記録は変えない。
//
// やめる道（キャンセル・確定・ツールやモードの切り替え）は、どれも同じ片付けを通る。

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
import { ADD_STRINGS, shapeRejectionMessage } from '../add/strings';
import { readOutlinePress } from '../../domain/world-ring/pole-press';
import { closingEdgeCirclesWorld, placedShortWay } from '../../domain/geo/long-edge';
import { beforeNextPoint, VERTEX_REUSE, vertexReuseOf, withoutClosingPoint } from '../../domain/world-ring/circling-draft';
import { continuousCorners, poleCornerProblem } from '../../domain/world-ring/pole-corner';

import type { ResolveFeature, ResolveVertexStore, ResolveAnchorTime } from '../shell/tool-ports';

/**
 * 確定の手続きを始める関数。穴のあいた元の地物と、新しい地物を、まとめて渡す。元に戻すのも
 * 1 回で済む。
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
   * 元の頂点を、新しい地物が使い回してよいかの判定を作る。後の歴史の錨に出てくる頂点は使い
   * 回さない（`createVertexReuseCheck`）。省けば、いつも使い回す。
   */
  readonly reusableVertex?: () => VertexReuseCheck;
  /** グリッドの間隔。省けば既定の間隔。 */
  readonly gridSpacing?: GridSpacingDeg | undefined;
  /** 近くにある既存の頂点（無ければ null）。省けば、頂点には吸着しない。 */
  readonly resolveProximity?: ((raw: WorldCoordinate, tool: AddToolKind) => AddProximityCandidate | null) | undefined;
  readonly startProcess: StartDrillProcess<S>;
  /** 確定した。 */
  readonly onCommitted: (result: ProcessResult<S>, snapshot: DrillEditProposal) => void;
  /** 重なりが見つかった。`resume` は、重なりの解決をやめたときに呼ぶ。点を打っている途中へ戻る。 */
  readonly onConflicts?:
    | ((result: ProcessResult<S>, proposal: EditProposal<DrillEditProposal>, resume: () => void) => void)
    | undefined;
  /** 選んだ対象を、画面の選択にもする。集約地物は断るので、選択にもならない。 */
  readonly onTargetSelected?: ((featureId: FeatureId) => void) | undefined;
  /** キャンセルした。画面の選択を外す。 */
  readonly onCancelled?: (() => void) | undefined;
}

/** くり抜く領域を確定できる最少の頂点の数。 */
const MIN_REGION_VERTICES = 3;

export const DRILL_FLOW = {
  Idle: 'idle',
  /** 対象を選ぶのを待っている。 */
  SelectingTarget: 'selecting-target',
  /** 点を打っている。 */
  DrawingRegion: 'drawing-region',
  /** 名前を入れている。 */
  EnteringProperties: 'entering-properties',
  /** 重なりの解決を待っている。 */
  ConflictPaused: 'conflict-paused',
  /** 断られた。 */
  Rejected: 'rejected',
} as const;

export type DrillFlow = (typeof DRILL_FLOW)[keyof typeof DRILL_FLOW];

/** 打った点。既存の頂点に吸着したら、その頂点の番号も持つ。確定すると同じ頂点を使う。 */
interface RegionPoint {
  readonly at: WorldCoordinate;
  readonly snappedTo: VertexId | null;
}

/** 吸着の予告。`used` は、もう使った頂点か（クリックすると断る）。 */
export interface DrillPreviewSnap {
  readonly coordinate: WorldCoordinate;
  readonly featureId: FeatureId;
  readonly used: boolean;
}

export interface UseDrillToolState {
  readonly flow: DrillFlow;
  /** 対象の面。まだなら null。 */
  readonly targetId: FeatureId | null;
  /** 打った点。 */
  readonly region: readonly WorldCoordinate[];
  /** 打った点の数。形を閉じるために最初の点へ重ねた点も数えるので、戻すたびに 1 つ減る。 */
  readonly placedCount: number;
  /** 仮の線に描く点。カーソルの所へ次の点を置くと形に入る点も含む。 */
  readonly drawnRegion: readonly WorldCoordinate[];
  /** 次に点を打つ位置（吸着した後）。無ければ null。 */
  readonly preview: WorldCoordinate | null;
  /** クリックすると吸着する既存の頂点（無ければ null）。 */
  readonly previewSnap: DrillPreviewSnap | null;
  /** グリッドに吸着するか。利用者の設定なので、形を捨てても残す。 */
  readonly gridSnap: boolean;
  /** 案内の文。 */
  readonly guide: string;
  /** 断りや知らせの文。無ければ null。 */
  readonly message: string | null;
  /** 確定できるか（3 点以上）。 */
  readonly canConfirm: boolean;
  /** 点を打つ段へ戻ったときに持ち越す、名前と種別。点が無くなったら捨てる。 */
  readonly carriedFields: TypedFields | null;
}

export interface UseDrillToolActions {
  /** 始める。 */
  start(): void;
  /** ツールかモードの切り替えで、片付ける。 */
  resetForSwitch(): void;
  /**
   * 左クリック。`featureIdAtPoint` は、その点にある地物。
   *
   * 最初のクリックは対象を選ぶだけで、点は打たない。その後のクリックは、地物があるかに関わらず
   * 点を打つ。面の外の点も打てる。はみ出した形は、確定のときに断る。
   */
  handleClick(point: WorldCoordinate, featureIdAtPoint: FeatureId | null, suppressSnap?: boolean, poleReach?: number): void;
  /** カーソルに付いてくる予告を動かす。`suppressSnap` なら、既存の頂点に吸着しない（`Ctrl`）。 */
  updatePreview(point: WorldCoordinate, suppressSnap?: boolean, poleReach?: number): void;
  /** 吸着の予告だけを消す（吸着の設定を変えたとき）。 */
  clearPreviewSnap(): void;
  setGridSnap(gridSnap: boolean): void;
  /** カーソルが地図の外に出たので、予告を消す。 */
  clearPreview(): void;
  /** 最後の頂点を取り消す (FR-78). */
  undoLastVertex(): void;
  /** 形を決め、名前を入れる段へ進む。 */
  confirmRegion(): void;
  /** 名前を受けて、確定する。 */
  save(props: NewFeatureProperties): void;
  /** 点を全部捨て、対象は残す。1 つずつ戻すのは {@link UseDrillToolActions.undoLastVertex}。 */
  discardRegion(): void;
  /** 断られた後、点と名前を残して、描き直しへ戻る。 */
  resumeFromRejected(): void;
  /** 年の移動の［破棄する］。どの段階からでも、対象を選択したまま空の形へ戻す。 */
  discardForTimeMove(): void;
  /** 対象を外し、選び直しへ戻る。ツールは続ける。 */
  releaseTarget(): void;
  /** 全部やめる。 */
  cancel(): void;
}

export type UseDrillTool = UseDrillToolState & UseDrillToolActions;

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
  // 最初の点をもう一度押したのは、閉じる操作なので、形には入れない。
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
  // 形が無くなったら、その形に付けた名前も捨てる。
  const regionGone = region.length === 0;
  useEffect(() => {
    if (regionGone) setCarriedFields(null);
  }, [regionGone]);

  // やめるときの片付け。`armed` は、呼び出し側が決める。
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

  // Escape で 1 段戻る。`cancel` と違い、ツールは続ける。

  /** 1 段目: くり抜く形の頂点列だけをまとめて捨て、対象は選択したままにする。 */
  const discardRegion = useCallback(() => {
    setPlaced([]);
    clearPreview();
    setMessage(null);
  }, [clearPreview]);

  /**
   * 年を動かすときの［破棄する］。どの段階からでも、対象を残して点を捨てる。対象がその年に
   * 無いときの扱いは、呼び出し側が決める。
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

  /** 2 段目: 対象だけを解除して対象選択へ戻す（`armed` は保つので道具は有効なまま）。 */
  const releaseTarget = useCallback(() => {
    discard();
  }, [discard]);

  // クリックした地物が末端なら返す。確定のときにも、もう一度調べる。
  const resolveTargetLeaf = useCallback(
    (featureId: FeatureId): LeafFeature | undefined => {
      const feature = resolveFeature(featureId);
      if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
      return feature;
    },
    [resolveFeature],
  );

  /**
   * その位置で吸着する既存の頂点（無ければ null）。予告と点の配置の両方が使う。対象の面の頂点も
   * 入る。
   */
  const snapCandidateAt = useCallback(
    (point: WorldCoordinate, suppressSnap: boolean): AddProximityCandidate | null =>
      suppressSnap ? null : (resolveProximity?.(point, ADD_TOOL_KIND.Face) ?? null),
    [resolveProximity],
  );
  /** その頂点を、もう使ったか（{@link vertexReuseOf}）。 */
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
      // 対象があれば点を打ち、無ければ対象を選ぶ。
      if (targetId !== null) {
        // 対象が無くなっていたら、やめる。
        if (resolveTargetLeaf(targetId) === undefined) {
          discard();
          setMessage(DRILL_STRINGS.targetGone);
          return;
        }
        // 点の位置は［面を追加］と同じ順で決める。近くの既存の頂点、地図の端と極、グリッド、
        // クリックした位置。
        const { point, near: proximity } = readOutlinePress(pressed, poleReach, (at) => snapCandidateAt(at, suppressSnap));
        // 同じ輪が同じ頂点を 2 回引く形は作らない（FR-32。［面を追加］と同じ断り）。
        if (proximity !== null && usesVertex(proximity)) {
          setMessage(ADD_STRINGS.snapAlreadyUsed);
          return;
        }
        const { coordinate, source } = resolveSnap({ raw: point, gridSnap, gridSpacing, proximity });
        // 吸着しない点は、押した座標のまま持つ。ここで丸めると、斜めの線に並べた点と、
        // 少しだけ幅のある形を見分けられない（`drill-geometry.ts` の `flatRegionReject`）。
        // 記録するときに丸める。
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
      // 対象を選ぶクリックでは、点を打たない。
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

  // 名前を入れる段階へ進む。形の検査は `save` で行う。点を動かしても直らないため、世界を一周する
  // 形だけは、ここで拒否する。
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

  // 新しい地物を作り、確定の手続きを始める。断られたら、domain の文をそのまま出す。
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

      // 形を断る。確定で断られたときと同じ状態にし、点と名前を残して描き直しへ戻れるようにする。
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
        refuse(drilled.message);
        return;
      }

      const edit = toDrillEditProposal(drilled.proposal, drilled.anchorTime);
      const snapshot = edit.snapshot;
      const outcome = startProcess(edit);
      switch (outcome.status) {
        case PROCESS_STATUS.Committed:
          onCommitted(outcome, snapshot);
          discard();
          return;
        case PROCESS_STATUS.ConflictsPending:
          // 重なりの解決が終わるまで、状態を保持する。確定すれば呼び出し側がツールを始め直し、
          // 中止すれば下の関数を呼ぶ。
          onConflicts?.(outcome, edit, () => {
            setConflictPaused(false);
            setEntering(false);
            setCarriedFields(typedFieldsOf(props));
          });
          setConflictPaused(true);
          setMessage(null);
          return;
        case PROCESS_STATUS.Rejected:
          // 内部エラーには、開発者へ報告する案内を付ける。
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

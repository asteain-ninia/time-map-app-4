import { useHistoryToolInput } from '../shell/history-tool-draft';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';
import { TOOL_ID } from '../shell/tools';
// 所属変更のダイアログ。既存の上位領域に移す・新しい上位領域を作る・最上位にする、の 3 つから選ぶ。
// 割譲や独立などの操作名は、説明文に添える。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { keepFocusOnBackdropPress, useKeepFocusInModal, useModalKeydown, useModalRegistration } from '../a11y/index';
import {
  aggregatesAbsentAfterMove,
  CREATE_TERMINAL,
  destinationCandidateFeatures,
  featuresWithDestination,
  parentCreateWithTerminal,
  parentExisting,
  parentNone,
  gainingParentId,
  MOVED_TARGET_DROP,
  detachesAny,
  msgAffiliationAlreadyTop,
  msgAffiliationAlreadyUnder,
  planMovedTargets,
  previewDirectDomain,
  type MovedTargetPlan,
  type ParentDecision,
  PARENT_DECISION,
} from '../../domain/affiliation/index';
import {
  carryDestinationOfDecision,
  CARRY_ACROSS_ABSENCE,
  type CarryAcrossAbsence,
  type CarryDestination,
} from '../../domain/affiliation/parent-carry';
import { featureDisplayName, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { absentAggregates } from '../../domain/hierarchy/existence';
import { buildForest, directChildIds, walkToRoot } from '../../domain/hierarchy/forest';
import { displayedFeatures } from '../../domain/hierarchy/sole-direct-domain';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
import { defaultDirectDomainName } from '../../domain/promotion/direct-domain';

import { AbsenceCrossingChoice } from './AbsenceCrossingChoice';
import {
  DirectDomainNameField,
  directDomainNameOverrideOf,
  useDirectDomainName,
} from './DirectDomainNameField';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';

import type { ReparentEmptiedNotice } from './carry-notice';
import { ParentTreePicker } from './ParentTreePicker';
import { REPARENT_STRINGS, REPARENT_TEXT } from './strings';
import type { ReparentCarriedChoice } from './useReparentTool';
import {
  PREVIEW_AGGREGATE_NAME,
  PREVIEW_DIRECT_DOMAIN_NAME,
  needsOverlapResolution,
  type RecordPreviewPresentation,
  type ReparentCommitOptions,
} from './preview-decision';

/** 選択肢。 */
export const REPARENT_CHOICE = {
  Existing: 'existing',
  Create: 'create',
  None: 'none',
} as const;

export type ReparentChoice = (typeof REPARENT_CHOICE)[keyof typeof REPARENT_CHOICE];

export interface ReparentOptionsDialogProps {
  readonly historyStore?: object;
  readonly historyTargets?: readonly FeatureId[];
  /** 確定の時点（予告の文が指す）。 */
  readonly at: TimePoint;
  /** その年に存在する地物の全件（対象と予告を数える元。名前の解決にも使う）。 */
  readonly features: readonly Feature[];
  /**
   * その年の記録にあるすべての地物。その年に存在しない集約地物も、移動先の候補にするために使う。
   * 渡さなければ、候補は存在する地物だけになる。
   */
  readonly recordedFeatures?: readonly Feature[] | undefined;
  /** 実際に移す対象。予告の文と件数は、ここから作る。 */
  readonly plan: MovedTargetPlan;
  /** 最初に開く選択肢。 */
  readonly initialChoice: ReparentChoice;
  /** 地図で選んであった新しい上位領域。既存から選ぶときの初期値。 */
  readonly initialParentId: FeatureId | null;
  /** 重なりの解決をやめて戻ったとき、前に確定した選択を入れ直す。無ければ空のまま。 */
  readonly carried?: ReparentCarriedChoice | null;
  /** 選べるか。null なら選べる。文字列なら、選べない理由。 */
  readonly eligibility: (featureId: FeatureId) => string | null;
  /** 同じ提案を本番の束ねで試して、前後の記録を比較した文。 */
  readonly recordPreview?: (decision: ParentDecision, options: ReparentCommitOptions) => RecordPreviewPresentation | null;
  readonly recordPreviewRevision?: unknown;
  /** 断りの理由（前の確定が拒否されていれば）。 */
  readonly message: string | null;
  /** 確定中か（進行表示を出し、確定ボタンを止める）。 */
  readonly committing: boolean;
  /** 確定する。移動先の決め方と、直轄領の名前を渡す。 */
  readonly onConfirm: (
    decision: ParentDecision,
    options: ReparentCommitOptions,
  ) => void;
  /** ダイアログを閉じる。選んだ地物は残す。 */
  readonly onCancel: () => void;
  /** 選んでいる移動先の呼び名。オプションバーに出す。 */
  readonly onDestinationChange?: (label: string) => void;
  /** ダイアログが開いた・閉じたことを知らせる。 */
  readonly onModalChange?: (open: boolean) => void;
  /** 移動先がより新しい年に存在しなくなるときの予告。無ければ null。 */
  readonly parentAbsenceNotice?: (
    parentId: FeatureId,
    targetIds: readonly FeatureId[],
    carryAcrossAbsence?: CarryAcrossAbsence,
  ) => string | null;
  /**
   * 移す地物の、より新しい年の記録への引き継ぎの予告。無ければ空。`features` は、確定に使うのと
   * 同じ地物（`decisionFeatures`）。
   */
  readonly carryNotice?: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
    carryAcrossAbsence?: CarryAcrossAbsence,
    removedRecords?: ReadonlyMap<FeatureId, readonly TimePoint[]>,
  ) => readonly string[];
  /**
   * 下位領域をすべて失って、どの年にも存在しなくなるか、より新しい年から始まる集約地物と、その
   * 説明文。引数は `carryNotice` と同じ。
   */
  readonly emptiedNotice?: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
    carryAcrossAbsence?: CarryAcrossAbsence,
  ) => ReparentEmptiedNotice;
  /**
   * 引き継ぎが、存在しない期間をまたぐときの通知。空でなければ、「再び存在した後の所属」の選択肢を
   * 表示する。
   */
  readonly absenceCrossingNotice?: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
  ) => readonly string[];
  /** より新しい年に、移動先が移す地物の下に入るので確定できないときの文。確定できるなら null。 */
  readonly cycleNotice?: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
    carryAcrossAbsence?: CarryAcrossAbsence,
  ) => string | null;
  /** 移動先 `ownerId` がほかの年に持っていて、使い回す直轄領の名前。無ければ undefined。 */
  readonly reusedDirectDomainName?: (
    ownerId: FeatureId,
    targetIds: readonly FeatureId[],
  ) => string | undefined;
  readonly reusedDirectDomainNames?: (ownerId: FeatureId, targetIds: readonly FeatureId[]) => ReadonlySet<string>;
  /** その年の候補に無い地物の名前を、記録から探す。 */
  readonly recordedNameOf?: (featureId: FeatureId) => string | undefined;
}

/** 存在しない集約地物が無いときの、共有の空配列（同一性を保つ）。 */
const NO_FEATURES: readonly Feature[] = [];

export function ReparentOptionsDialog(props: ReparentOptionsDialogProps): JSX.Element {
  const {
    features,
    recordedFeatures,
    plan,
    initialChoice,
    initialParentId,
    eligibility,
    message,
    committing,
    onConfirm,
    onCancel,
    onModalChange,
  } = props;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // 出ている間は、開いていることを知らせる。
  useModalRegistration(onModalChange, true);

  const [choice, setChoice] = useState<ReparentChoice>(initialChoice);
  const [existingParentId, setExistingParentId] = useState<FeatureId | null>(initialParentId);
  // 地図で上位領域を選んで開いたときは、一覧を閉じておく。
  const [listOpen, setListOpen] = useState(initialParentId === null);
  // 押したボタンは一覧と入れ替わって消えるので、開いたときだけ絞り込みの欄へフォーカスを移す。
  const listFilterRef = useRef<HTMLInputElement>(null);
  const listWasOpenRef = useRef(listOpen);
  useEffect(() => {
    if (listOpen && !listWasOpenRef.current) listFilterRef.current?.focus();
    listWasOpenRef.current = listOpen;
  }, [listOpen]);
  const carried = props.carried ?? null;
  const created = carried?.decision.kind === PARENT_DECISION.Create ? carried.decision : null;
  const placedUnder = created === null ? undefined : gainingParentId(created);
  const [newName, setNewName] = useState(created?.spec.name ?? '');
  const [newKindLabel, setNewKindLabel] = useState(created?.spec.kindLabel ?? '');
  const initialText = useRef({ name: newName, kind: newKindLabel }).current;
  const [terminalTop, setTerminalTop] = useState(placedUnder === undefined);
  // 形だけ無い期間を越える引き継ぎの選択。既定は止める側。
  const [carryAcrossAbsence, setCarryAcrossAbsence] = useState<CarryAcrossAbsence>(
    carried?.carryAcrossAbsence ?? CARRY_ACROSS_ABSENCE.Stop,
  );
  // 前に選んだ置き場がもう無ければ、選んでいない状態にする。
  const [terminalParentId, setTerminalParentId] = useState<FeatureId | null>(
    [...features, ...(recordedFeatures ?? [])].some((f) => f.id === placedUnder) ? (placedUnder ?? null) : null,
  );

  // 開いている間に別のボタンが押されたら、選択肢を切り替える。
  useEffect(() => {
    setChoice(initialChoice);
  }, [initialChoice]);

  // Escape で閉じ、Tab はダイアログの中を回る。
  const onKeyDown = useModalKeydown(dialogRef, onCancel);
  // フォーカスを、画面の外（body）へ落ちたままにしない。
  useKeepFocusInModal(dialogRef);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const thisTime = formatThisTime(props.at);
  /** その年に存在しない集約地物（記録はあるが下位領域が居ない）。 */
  const absent = useMemo(
    () => (recordedFeatures === undefined ? NO_FEATURES : absentAggregates(recordedFeatures)),
    [recordedFeatures],
  );
  /**
   * 名前・種類・下位領域の数は、地図と同じ形で見せる。確定の計算には、記録のままの `features` を
   * 使う。
   */
  const shownFeatures = useMemo(() => displayedFeatures(features), [features]);
  /** 移動先の候補。存在する地物の後ろに、存在しない集約地物を並べる。 */
  const candidateFeatures = useMemo(() => destinationCandidateFeatures(shownFeatures, absent), [shownFeatures, absent]);
  const absentIds = useMemo<ReadonlySet<FeatureId>>(() => new Set(absent.map((f) => f.id)), [absent]);

  const recordedNameOf = props.recordedNameOf;
  const nameOf = useCallback(
    (featureId: FeatureId | null): string | null => {
      if (featureId === null) return null;
      const f = candidateFeatures.find((x) => x.id === featureId);
      // その年に存在する地物は、名前が無ければ id で表示する（一覧・地図と同じ）。記録から
      // 探すのは、その年に存在しない地物だけ。
      if (f !== undefined && !absentIds.has(featureId)) return featureDisplayName(f);
      return recordedNameOf?.(featureId) ?? (f === undefined ? null : featureDisplayName(f));
    },
    [candidateFeatures, absentIds, recordedNameOf],
  );

  /** 一覧を閉じている間に出す、選択中の上位領域（オプションバーの対象欄と同じ書き方）。 */
  const pickedFeature = shownFeatures.find((f) => f.id === existingParentId);
  const pickedText = pickedFeature === undefined ? (nameOf(existingParentId) ?? '') : describeOptionBarTarget(pickedFeature);

  const onDestinationChange = props.onDestinationChange;
  const destinationLabel =
    choice === REPARENT_CHOICE.None
      ? REPARENT_STRINGS.parentDetached
      : choice === REPARENT_CHOICE.Create
        ? newName.trim() || REPARENT_TEXT.newAggregateWithoutName
        : (nameOf(existingParentId) ?? REPARENT_STRINGS.parentUnset);
  useEffect(() => {
    onDestinationChange?.(destinationLabel);
  }, [onDestinationChange, destinationLabel]);

  /** いまの選択を、確定に渡す形にしたもの。足りないものがあれば null。 */
  const decision = useMemo<ParentDecision | null>(() => {
    switch (choice) {
      case REPARENT_CHOICE.Existing:
        return existingParentId === null ? null : parentExisting(existingParentId);
      case REPARENT_CHOICE.Create: {
        if (newName.trim() === '') return null;
        const spec =
          newKindLabel.trim() === ''
            ? { name: newName.trim() }
            : { name: newName.trim(), kindLabel: newKindLabel.trim() };
        if (terminalTop) {
          return parentCreateWithTerminal(spec, { kind: CREATE_TERMINAL.NewTop });
        }
        if (terminalParentId === null) return null;
        return parentCreateWithTerminal(spec, {
          kind: CREATE_TERMINAL.ExistingTop,
          topId: terminalParentId,
        });
      }
      case REPARENT_CHOICE.None:
        return parentNone;
    }
  }, [choice, existingParentId, newName, newKindLabel, terminalTop, terminalParentId]);

  // 新しく作るときは、名前が空でも構造は決まるので、入力を待たずに試す。
  const decisionShape = useMemo<ParentDecision|null>(() => {
    if (choice === REPARENT_CHOICE.None) return parentNone;
    if (choice === REPARENT_CHOICE.Existing) return existingParentId===null?null:parentExisting(existingParentId);
    if (terminalTop) return parentCreateWithTerminal({name:PREVIEW_AGGREGATE_NAME},{kind:CREATE_TERMINAL.NewTop});
    return terminalParentId===null?null:parentCreateWithTerminal({name:PREVIEW_AGGREGATE_NAME},
      {kind:CREATE_TERMINAL.ExistingTop,topId:terminalParentId});
  },[choice,existingParentId,terminalTop,terminalParentId]);
  const previewDecisionKey=decisionShape===null?null:JSON.stringify(decisionShape);
  /** 下位領域を得る既にある地物（移動先。新しく作るときは、その置き場）。 */
  const gainingId = decisionShape === null ? undefined : gainingParentId(decisionShape);
  /**
   * 予告の計算に使う地物。確定と同じく、移動先がその年に存在しない集約地物なら、それと、
   * その上位の存在しない集約地物を足す。
   */
  const decisionFeatures = useMemo(
    () => (recordedFeatures === undefined ? features : featuresWithDestination(features, recordedFeatures, gainingId)),
    [features, recordedFeatures, gainingId],
  );

  /** 実際に移す地物と、もう移動先にある地物。確定と同じ {@link planMovedTargets} で分ける。 */
  const { movedIds, alreadyThereIds } = useMemo(() => {
    if (decisionShape === null) return { movedIds: plan.movedIds, alreadyThereIds: [] };
    const moved = planMovedTargets(decisionFeatures, plan.movedIds, decisionShape);
    return {
      // 外すものが無ければ同じ配列のまま返す（名前を打つたびに、下の予告を数え直さない）。
      movedIds: moved.dropped.length === 0 ? plan.movedIds : moved.movedIds,
      alreadyThereIds: moved.dropped.flatMap((d) => (d.reason === MOVED_TARGET_DROP.AlreadyThere ? [d.featureId] : [])),
    };
  }, [decisionShape, decisionFeatures, plan.movedIds]);

  /** できる直轄領の見込み。 */
  const reusedNameOf = props.reusedDirectDomainName;
  const directDomain = useMemo(
    () =>
      decisionShape === null
        ? null
        : previewDirectDomain(
            decisionFeatures,
            decisionShape,
            reusedNameOf === undefined ? undefined : (ownerId) => reusedNameOf(ownerId, movedIds),
          ),
    [decisionFeatures, decisionShape, reusedNameOf, movedIds],
  );
  /** 直轄領の名前。空なら既定の名前を使う。上位領域を選び直すと空に戻る。 */
  const [directDomainName, setDirectDomainName, directDomainInput] = useDirectDomainName(
    directDomain,
    carried === null
      ? undefined
      : { ownerId: gainingParentId(carried.decision), value: carried.directDomainNameOverride },
  );

  useHistoryToolInput(props.historyStore, () => {
    const changed = newName !== initialText.name || newKindLabel !== initialText.kind ||
      directDomainInput.modified;
    if (!changed || props.historyTargets === undefined) return null;
    return {
      tool: TOOL_ID.EditReparent, targets: props.historyTargets,
      revision: JSON.stringify([newName, newKindLabel, directDomainInput.revision, choice, gainingId, terminalTop, terminalParentId, carryAcrossAbsence]),
      held: DRAFT_DISCARD_STRINGS.held(DRAFT_DISCARD_STRINGS.historyReparent, true, newName || directDomainName),
    };
  });

  /** 選んでいる移動先を使えない理由。ダイアログの本文に出す。 */
  const ineligibleLine = useMemo<string | null>(() => {
    // B1300: 選択中の枝が実際に使う行き先だけを検査する。別の枝の入力は持ち越しても断らない。
    const pick = gainingId;
    if (pick === undefined) return null;
    const reason = eligibility(pick);
    if (reason === null) return null;
    return REPARENT_STRINGS.previewIneligible(nameOf(pick) ?? '', reason);
  }, [gainingId, eligibility, nameOf]);

  /**
   * より新しい年への引き継ぎの予告。計算が重いので、移動先が変わったときだけ計算し直す。
   * 新しい上位領域の名前を入力するたびには計算しない。
   */
  const carryNotice = props.carryNotice;
  const carryDestinationKey =
    decisionShape === null || (choice === REPARENT_CHOICE.Existing && ineligibleLine !== null)
      ? null
      : JSON.stringify(carryDestinationOfDecision(decisionShape));
  /** より新しい年に、移動先が移す地物の下に入るので確定できない、という文。 */
  const cycleNotice = props.cycleNotice;
  const cycleLineOf = useCallback((carry: CarryAcrossAbsence): string | null => {
    if (cycleNotice === undefined || carryDestinationKey === null) return null;
    return cycleNotice(JSON.parse(carryDestinationKey) as CarryDestination, movedIds, decisionFeatures, carry);
  }, [cycleNotice, carryDestinationKey, movedIds, decisionFeatures]);
  const cycleLine = useMemo(() => cycleLineOf(carryAcrossAbsence), [cycleLineOf, carryAcrossAbsence]);
  /** 選んでいる移動先へ移せない理由（あれば［所属を変更］を押せない）。 */
  const refusalLine = ineligibleLine ?? cycleLine;
  const absenceCrossingNotice = props.absenceCrossingNotice;
  const absenceCrossingLines = useMemo<readonly string[]>(() => {
    // どちらを選んでも拒否されるときは、選択肢を表示しない。引き継ぐときだけ拒否されるなら、選び
    // 直せるように残す。
    if (absenceCrossingNotice === undefined || carryDestinationKey === null || cycleLineOf(CARRY_ACROSS_ABSENCE.Stop) !== null)
      return [];
    return absenceCrossingNotice(
      JSON.parse(carryDestinationKey) as CarryDestination,
      movedIds,
      decisionFeatures,
    );
  }, [absenceCrossingNotice, carryDestinationKey, cycleLineOf, movedIds, decisionFeatures]);

  const recordPreview = props.recordPreview;
  // 確定を試すのは、結果の構造が変わるときだけ。上位領域の名前と種別は、表示だけに使う。
  // 直轄領の名前は、記録の分かれ方が変わることがある。
  const knownDirectNames = useMemo(() => directDomain === null ? undefined
    : props.reusedDirectDomainNames?.(directDomain.ownerId, movedIds),
    [directDomain, movedIds, props.reusedDirectDomainNames, props.recordPreviewRevision]);
  const typedName = directDomainName.trim();
  // 空欄・既定の名前・ほかの記録と同じ名前は、記録の分かれ方が変わるので、そのまま試す。
  // ほかの名前は、同じ仮の名前で試す。
  const exactName = directDomain !== null && typedName !== '' &&
    (typedName === defaultDirectDomainName(directDomain.ownerName) ||
      typedName === directDomain.defaultName || knownDirectNames?.has(typedName) === true);
  const previewName = directDomain === null || typedName === '' ? undefined
    : exactName ? typedName : PREVIEW_DIRECT_DOMAIN_NAME;
  const directDomainPreviewKey = directDomain === null ? undefined :
    JSON.stringify(typedName === '' ? ['blank'] : exactName ? ['exact', typedName] : ['novel']);
  const carryForPreview = absenceCrossingLines.length>0 ? carryAcrossAbsence : undefined;
  const previewRequest = useMemo(() => {
    if(recordPreview===undefined || previewDecisionKey===null || movedIds.length===0 || refusalLine!==null) return null;
    return { decision: JSON.parse(previewDecisionKey) as ParentDecision, options: {
      ...(previewName === undefined ? {} : {directDomainNameOverride: previewName}),
      ...(directDomainPreviewKey === undefined ? {} : {directDomainPreviewKey}),
      ...(carryForPreview===undefined ? {} : {carryAcrossAbsence:carryForPreview}),
    }, recordPreview, revision: props.recordPreviewRevision };
  }, [recordPreview,previewDecisionKey,movedIds.length,refusalLine,previewName,directDomainPreviewKey,carryForPreview,props.recordPreviewRevision]);
  const [previewResult,setPreviewResult]=useState<{
    request: NonNullable<typeof previewRequest>; presentation: RecordPreviewPresentation | null;
  } | null>(null);
  useEffect(() => {
    if (previewRequest===null) return;
    const timer=setTimeout(() => {
      let presentation: RecordPreviewPresentation | null;
      try {
        presentation=previewRequest.recordPreview(previewRequest.decision,previewRequest.options);
      } catch {
        // 計算できないときは、増減しないとは断定しない。確定の既存の拒否経路を保つ。
        presentation=null;
      }
      setPreviewResult({request:previewRequest,presentation});
    },150); // 選び直しの途中では重い試しを始めない。
    return () => clearTimeout(timer);
  },[previewRequest]);
  const previewPending=previewRequest!==null && previewResult?.request!==previewRequest;
  const recordLines=useMemo<readonly string[]>(()=>{
    if(previewRequest===null)return [];
    // 新しい上位領域の名前を入れる前でも、予告は出す。確定に渡す `decision` は null のまま。
    const shownDecision=decision??(decisionShape?.kind==='create'
      ? {...decisionShape,spec:{name:REPARENT_TEXT.newAggregateWithoutName}}:null);
    if(shownDecision===null)return [];
    if(previewPending)return [REPARENT_STRINGS.previewRecordsChecking];
    const presentation=previewResult?.presentation;
    if(presentation===undefined || presentation===null)return [REPARENT_STRINGS.previewRecordsUnavailable];
    if(needsOverlapResolution(presentation))return [REPARENT_STRINGS.previewRecordsNeedOverlapResolution];
    const lines='records' in presentation ? presentation.records(shownDecision,{
      ...directDomainNameOverrideOf(directDomainName),
      ...(carryForPreview===undefined ? {} : {carryAcrossAbsence:carryForPreview}),
    }) : presentation;
    return lines??[REPARENT_STRINGS.previewRecordsUnavailable];
  },[previewRequest,previewPending,previewResult,decision,decisionShape,directDomainName,carryForPreview]);

  /** 確定を試した結果。試し終わるまでと、試せないときは null で、見込みを出す。 */
  const presented=previewPending ? null : previewResult?.presentation ?? null;
  const outcome=previewRequest!==null && presented!==null && 'outcome' in presented ? presented.outcome : null;
  const removedRecords=outcome?.removedRecords;
  const carryLines = useMemo<readonly string[]>(() => {
    if (carryNotice === undefined || carryDestinationKey === null || cycleLine !== null) return [];
    return carryNotice(
      JSON.parse(carryDestinationKey) as CarryDestination,
      movedIds,
      decisionFeatures,
      carryAcrossAbsence,
      ...(removedRecords === undefined ? [] : [removedRecords] as const),
    );
  }, [carryNotice, carryDestinationKey, cycleLine, movedIds, decisionFeatures, carryAcrossAbsence, removedRecords]);

  const emptiedNotice = props.emptiedNotice;
  const emptied = useMemo<ReparentEmptiedNotice | null>(() => {
    if (emptiedNotice === undefined || carryDestinationKey === null || cycleLine !== null) return null;
    return emptiedNotice(JSON.parse(carryDestinationKey) as CarryDestination, movedIds, decisionFeatures, carryAcrossAbsence);
  }, [emptiedNotice, carryDestinationKey, cycleLine, movedIds, decisionFeatures, carryAcrossAbsence]);
  /**
   * 下位領域をすべて失って、その年から存在しなくなる集約地物。その上位領域も、
   * 下位領域がなくなれば含める。より新しい年のことは `carry-notice.ts` が扱う。
   */
  const autoRemoved = useMemo<readonly string[]>(
    () =>
      aggregatesAbsentAfterMove(decisionFeatures, movedIds, gainingId).flatMap((id) => {
        const feature = decisionFeatures.find((f) => f.id === id);
        return feature === undefined || emptied?.ids.has(id) === true ? [] : [featureDisplayName(feature)];
      }),
    [decisionFeatures, movedIds, gainingId, emptied],
  );

  // 木と、より新しい年に存在しないことの説明も、名前だけを直した描画では数え直さない。
  const previewForest=useMemo(()=>buildForest(shownFeatures),[shownFeatures]);
  const previewDestinationForest=useMemo(()=>shownFeatures===decisionFeatures?previewForest:buildForest(decisionFeatures),
    [shownFeatures,decisionFeatures,previewForest]);
  const parentAbsenceNotice=props.parentAbsenceNotice;
  const parentAbsenceLine=useMemo(()=>
    gainingId!==undefined && refusalLine===null && movedIds.length>0
      ? (carryForPreview===undefined
        ? parentAbsenceNotice?.(gainingId,movedIds)
        : parentAbsenceNotice?.(gainingId,movedIds,carryForPreview))??null : null,
    [gainingId,refusalLine,parentAbsenceNotice,movedIds,features,props.recordPreviewRevision,carryForPreview]);

  /** 予告の文。 */
  const previewLines = useMemo<readonly string[]>(() => {
    const lines: string[] = [];
    // すでに移動先にあるので移さない地物（確定の断りと同じ文）。
    if (alreadyThereIds.length > 0) {
      const names = alreadyThereIds.map((id) => nameOf(id) ?? '');
      lines.push(
        choice === REPARENT_CHOICE.None
          ? msgAffiliationAlreadyTop(names)
          : msgAffiliationAlreadyUnder(names, nameOf(existingParentId) ?? ''),
      );
    }
    // 移せない移動先では何も起きない。理由は `refusalLine` が本文の下で言う。
    if (refusalLine !== null) return lines;
    const count = movedIds.length;
    const nothingMoves = count === 0;
    if (nothingMoves) {
      // 移す地物が残らないので、何件をどこへ入れるかは言わない。
    } else if (choice === REPARENT_CHOICE.None) {
      lines.push(REPARENT_STRINGS.previewNone(count));
    } else if (choice === REPARENT_CHOICE.Create) {
      lines.push(REPARENT_STRINGS.previewCreate(count, newName.trim() || REPARENT_TEXT.newNameMissing));
    } else {
      const parentName = nameOf(existingParentId);
      if (parentName !== null) lines.push(REPARENT_STRINGS.previewInto(count, parentName));
    }
    // 集約地物は、下位領域ごと移る。
    const forest = previewForest;
    for (const id of movedIds) {
      const children = directChildIds(forest, id).length;
      if (children > 0) lines.push(REPARENT_STRINGS.previewMovesWhole(nameOf(id) ?? '', children));
    }
    // 直轄領を元の国の外へ移すと、元の国の土地が減る。国の中で移すなら減らない。
    if (decisionShape !== null) {
      const origins = movedIds.flatMap((id) => {
        const feature = forest.byId.get(id);
        if (feature === undefined || !isDirectDomainLeaf(feature)) return [];
        const parent = effectiveParentId(feature, forest.byId);
        return parent === undefined ? [] : [parent];
      });
      if (origins.length > 0) {
        if (gainingId === undefined) {
          lines.push(REPARENT_STRINGS.previewDirectDomainLandLoss);
        } else {
          const destination = walkToRoot(previewDestinationForest, gainingId);
          if (!destination.cyclic && origins.some((parent) => !destination.chain.includes(parent))) {
            lines.push(REPARENT_STRINGS.previewDirectDomainLandLoss);
          }
        }
      }
    }
    // 一緒に選んだ地物の下に居る地物は、上の地物ごとに 1 行で言う。
    const along = new Map<FeatureId, FeatureId[]>();
    for (const d of plan.dropped) {
      if (d.underId === undefined) continue;
      along.set(d.underId, [...(along.get(d.underId) ?? []), d.featureId]);
    }
    for (const [aboveId, ids] of along) {
      if (!movedIds.includes(aboveId)) continue;
      lines.push(REPARENT_STRINGS.previewMovesAlong(nameOf(ids[0]!) ?? '', ids.length, nameOf(aboveId) ?? ''));
    }
    const missing = plan.dropped.filter((d) => d.reason === MOVED_TARGET_DROP.Missing).length;
    if (missing > 0) lines.push(REPARENT_STRINGS.previewDroppedMissing(missing));
    const notArea = plan.dropped.filter((d) => d.reason === MOVED_TARGET_DROP.NotArea).length;
    if (notArea > 0) lines.push(REPARENT_STRINGS.previewDroppedNotArea(notArea));
    const empty = plan.dropped.filter((d) => d.reason === MOVED_TARGET_DROP.EmptyAggregate).length;
    if (empty > 0) lines.push(REPARENT_STRINGS.previewDroppedEmpty(empty));
    if (nothingMoves) return lines;
    // 下位領域を全て失って、その年から存在しなくなる集約地物。
    if (autoRemoved.length > 0) {
      lines.push(REPARENT_STRINGS.previewAutoRemoved(autoRemoved.join(REPARENT_TEXT.nameSeparator), thisTime));
    }
    if (emptied !== null) lines.push(...emptied.lines);
    // 直轄領ができるとき。
    if (directDomain !== null) {
      const requestedName = directDomainName.trim() || directDomain.defaultName;
      const { ownerId, ownerName, reused } = directDomain;
      const periods = outcome?.directDomainNamePeriods.get(ownerId) ?? [];
      const shownName = (name: string): string => name === PREVIEW_DIRECT_DOMAIN_NAME ? requestedName : name;
      const firstName = periods.find(period => period.startsAtConfirmation)?.name;
      const name = firstName === undefined ? requestedName : shownName(firstName);
      lines.push(
        outcome === null
          ? REPARENT_STRINGS.affiliationRemainderPreview(ownerName, name, reused)
          : outcome.directDomainOwners.has(ownerId)
            ? REPARENT_STRINGS.affiliationRemainderExists(ownerName, name, reused)
            : REPARENT_STRINGS.affiliationRemainderNone(ownerName, thisTime),
      );
      if (outcome !== null) {
        if (periods.length === 0) lines.push(REPARENT_STRINGS.directDomainNameNoPeriod);
        else if (periods.length !== 1 || !periods[0]!.startsAtConfirmation || periods[0]!.end !== null) {
          for (const period of periods) {
            lines.push(REPARENT_STRINGS.directDomainNamePeriod(
              formatTimePoint(period.start), period.end === null ? null : formatTimePoint(period.end), shownName(period.name),
            ));
          }
        }
      } else if (presented !== null && needsOverlapResolution(presented)) {
        lines.push(REPARENT_STRINGS.directDomainNamePeriodPending);
      }
    }
    // 移動先がその年に存在しない集約地物なら、確定するとその年から存在することを知らせる。
    if (outcome !== null) lines.push(...outcome.lines);
    else if (gainingId !== undefined && absentIds.has(gainingId)) {
      lines.push(REPARENT_STRINGS.previewAbsentDestination(nameOf(gainingId) ?? '', thisTime));
    }
    if (presented !== null && needsOverlapResolution(presented)) lines.push(...presented.settledLines);
    // 新しい記録・消える記録・既存の変更は、確定を試した記録の差分そのものから言う。
    lines.push(...recordLines);
    // より新しい年の記録にも新しい所属を入れる範囲と、止まる年。
    lines.push(...carryLines);
    // 移動先がより新しい年に存在しなくなり、その年から最上位になること。
    if (parentAbsenceLine !== null) lines.push(parentAbsenceLine);
    lines.push(REPARENT_STRINGS.previewUndo);
    return lines;
  }, [
    choice,
    plan,
    thisTime,
    movedIds,
    alreadyThereIds,
    previewForest,
    previewDestinationForest,
    newName,
    existingParentId,
    decisionShape,
    nameOf,
    recordLines,
    outcome,
    presented,
    autoRemoved,
    emptied,
    directDomain,
    directDomainName,
    gainingId,
    absentIds,
    refusalLine,
    carryLines,
    parentAbsenceLine,
  ]);

  // 移動先が使えなければ、確定できない。地図で選んだ上位領域は、一覧を通らずに入ってくるので、
  // ここでも確かめる。
  const canConfirm =
    decision !== null && movedIds.length > 0 && !committing && refusalLine === null && !previewPending;

  const confirm = useCallback(() => {
    if (decision === null || movedIds.length === 0 || committing || previewPending) return;
    if (refusalLine !== null) return;
    onConfirm(decision, {
      ...directDomainNameOverrideOf(directDomainName),
      ...(recordPreview===undefined || directDomainPreviewKey===undefined ? {} : {directDomainPreviewKey}),
      ...(absenceCrossingLines.length > 0 ? { carryAcrossAbsence } : {}),
    });
  }, [
    decision,
    movedIds.length,
    committing,
    previewPending,
    onConfirm,
    directDomainName,
    directDomainPreviewKey,
    recordPreview,
    refusalLine,
    absenceCrossingLines.length,
    carryAcrossAbsence,
  ]);

  return (
    <div className="reparent-options-root" data-testid="reparent-options-modal-root">
      {/* 背面を覆い、ダイアログが出ている間は地図の入力を止める。 */}
      <div
        className="reparent-options-backdrop"
        data-testid="reparent-options-backdrop"
        aria-hidden="true"
        onPointerDownCapture={(e) => {
          e.stopPropagation();
          keepFocusOnBackdropPress(e);
        }}
        onClickCapture={(e) => e.stopPropagation()}
      />
      <div
        className="reparent-options-dialog"
        data-testid="reparent-options-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={REPARENT_STRINGS.optionsTitleWithCount(plan.movedIds.length)}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <header className="reparent-options-dialog__header">
          <h2 className="reparent-options-dialog__title" data-testid="reparent-options-title">
            {REPARENT_STRINGS.optionsTitleWithCount(plan.movedIds.length)}
          </h2>
        </header>
        {/* 選ぶ部分だけをスクロールさせる。説明・断り・確定のボタンは、いつも見えるようにする。 */}
        <div className="reparent-options-dialog__body" data-testid="reparent-options-body">
          <p className="reparent-options-dialog__hint">{REPARENT_STRINGS.optionsHint}</p>

          <fieldset className="reparent-options-dialog__section" data-testid="reparent-options-parent">
            <legend>{REPARENT_STRINGS.parentHeading}</legend>

            <label className="reparent-options-dialog__choice">
              <input
                type="radio"
                name="reparent-parent"
                data-testid="reparent-parent-existing"
                checked={choice === REPARENT_CHOICE.Existing}
                onChange={() => setChoice(REPARENT_CHOICE.Existing)}
              />
              {REPARENT_STRINGS.parentExisting}
            </label>
            {choice === REPARENT_CHOICE.Existing && !listOpen && existingParentId !== null && (
              <div className="reparent-options-dialog__picked" data-testid="reparent-parent-picked">
                <span className="reparent-options-dialog__picked-name" title={pickedText}>
                  {REPARENT_STRINGS.parentPickedOnMap(pickedText)}
                </span>
                <button type="button" data-testid="reparent-parent-open-list" onClick={() => setListOpen(true)}>
                  {REPARENT_STRINGS.parentOpenList}
                </button>
              </div>
            )}
            {choice === REPARENT_CHOICE.Existing && listOpen && (
              <ParentTreePicker
                features={candidateFeatures}
                absentIds={absentIds}
                thisTime={thisTime}
                eligibility={eligibility}
                value={existingParentId}
                onChange={setExistingParentId}
                testIdPrefix="reparent-parent-existing-pick"
                label={REPARENT_STRINGS.parentExistingPickLabel}
                filterRef={listFilterRef}
              />
            )}

            <label className="reparent-options-dialog__choice">
              <input
                type="radio"
                name="reparent-parent"
                data-testid="reparent-parent-create"
                checked={choice === REPARENT_CHOICE.Create}
                onChange={() => setChoice(REPARENT_CHOICE.Create)}
              />
              {REPARENT_STRINGS.parentCreate}
            </label>
            {choice === REPARENT_CHOICE.Create && (
              <div className="reparent-options-dialog__branch">
                <input
                  type="text"
                  className="reparent-options-dialog__text"
                  data-testid="reparent-parent-create-name"
                  aria-label={REPARENT_STRINGS.parentCreateNameLabel}
                  placeholder={REPARENT_STRINGS.parentCreateNameLabel}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
                <input
                  type="text"
                  className="reparent-options-dialog__text"
                  data-testid="reparent-parent-create-kind"
                  aria-label={REPARENT_STRINGS.parentCreateKindLabel}
                  placeholder={REPARENT_STRINGS.parentCreateKindLabel}
                  value={newKindLabel}
                  onChange={(e) => setNewKindLabel(e.target.value)}
                />
                <fieldset className="reparent-options-dialog__terminal">
                  <legend>{REPARENT_STRINGS.parentCreateTerminalHeading}</legend>
                  <label className="reparent-options-dialog__choice">
                    <input
                      type="radio"
                      name="reparent-create-terminal"
                      data-testid="reparent-create-terminal-top"
                      checked={terminalTop}
                      onChange={() => setTerminalTop(true)}
                    />
                    {REPARENT_STRINGS.parentCreateTerminalTop}
                  </label>
                  <label className="reparent-options-dialog__choice">
                    <input
                      type="radio"
                      name="reparent-create-terminal"
                      data-testid="reparent-create-terminal-under"
                      checked={!terminalTop}
                      onChange={() => setTerminalTop(false)}
                    />
                    {REPARENT_STRINGS.parentCreateTerminalUnder}
                  </label>
                  {!terminalTop && (
                    <ParentTreePicker
                      features={candidateFeatures}
                      absentIds={absentIds}
                      thisTime={thisTime}
                      eligibility={eligibility}
                      value={terminalParentId}
                      onChange={setTerminalParentId}
                      testIdPrefix="reparent-create-terminal-pick"
                      label={REPARENT_STRINGS.parentExistingPickLabel}
                    />
                  )}
                </fieldset>
              </div>
            )}

            <label className="reparent-options-dialog__choice">
              <input
                type="radio"
                name="reparent-parent"
                data-testid="reparent-parent-none"
                checked={choice === REPARENT_CHOICE.None}
                onChange={() => setChoice(REPARENT_CHOICE.None)}
              />
              {REPARENT_STRINGS.parentNone}
            </label>
            {choice === REPARENT_CHOICE.None && detachesAny(decisionFeatures, movedIds) && (
              <p className="reparent-options-dialog__warning" data-testid="reparent-detach-confirm">
                {REPARENT_STRINGS.detachConfirmBody}
              </p>
            )}

            {/* 解体は選択肢に無い操作なので、行き方だけを書く。 */}
            <p className="reparent-options-dialog__note" data-testid="reparent-dismantle-note">
              {REPARENT_STRINGS.parentDismantleNote}
            </p>
          </fieldset>

          {/* 直轄領の名前。確定する前に変えられる（FR-37）。 */}
          {directDomain !== null && (
            <DirectDomainNameField
              thisTime={thisTime}
              preview={directDomain}
              notice={REPARENT_STRINGS.affiliationRemainderNotice}
              value={directDomainName}
              onChange={setDirectDomainName}
              classNames={{
                section: 'reparent-options-dialog__section',
                note: 'reparent-options-dialog__note',
                text: 'reparent-options-dialog__text',
              }}
              testIds={{ section: 'reparent-direct-domain', input: 'reparent-direct-domain-name' }}
            />
          )}

          {absenceCrossingLines.length > 0 && (
            <AbsenceCrossingChoice
              lines={absenceCrossingLines}
              value={carryAcrossAbsence}
              onChange={setCarryAcrossAbsence}
              text={{
                heading: REPARENT_STRINGS.absenceCrossingHeading,
                stop: REPARENT_STRINGS.absenceCrossingStop,
                carry: REPARENT_STRINGS.absenceCrossingCarry,
              }}
              classNames={{
                section: 'reparent-options-dialog__section',
                note: 'reparent-options-dialog__note',
                choice: 'reparent-options-dialog__choice',
              }}
              testIdPrefix="reparent"
            />
          )}
        </div>

        <ul className="reparent-options-dialog__preview" data-testid="reparent-preview">
          {previewLines.map((line, i) => (
            <li key={`${String(i)}-${line}`}>{line}</li>
          ))}
        </ul>

        {/* 移動先が使えない理由。ツールチップだけでは、マウスを載せないと読めない。 */}
        {refusalLine !== null && (
          <p
            className="reparent-options-dialog__message"
            role="alert"
            data-testid="reparent-options-ineligible"
          >
            {refusalLine}
          </p>
        )}

        {message !== null && (
          <p className="reparent-options-dialog__message" role="alert" data-testid="reparent-options-message">
            {message}
          </p>
        )}

        {committing && (
          <p
            className="reparent-options-dialog__progress"
            role="status"
            aria-live="polite"
            data-testid="reparent-commit-progress"
          >
            {REPARENT_STRINGS.committing}
          </p>
        )}

        <footer className="reparent-options-dialog__footer">
          <button
            type="button"
            className="reparent-options-dialog__cancel"
            data-testid="reparent-options-cancel"
            onClick={() => onCancel()}
          >
            {REPARENT_STRINGS.optionsCancel}
          </button>
          <button
            type="button"
            className="reparent-options-dialog__confirm"
            data-testid="reparent-options-confirm"
            disabled={!canConfirm}
            aria-busy={committing || previewPending}
            onClick={() => confirm()}
          >
            {REPARENT_STRINGS.optionsConfirm}
          </button>
        </footer>
      </div>
    </div>
  );
}

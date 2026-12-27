// UI layer (U28 / 所属変更): **3 択の作業ダイアログ**（増分 7 の中身 1・2・4・9・11）。
//
// 所属変更は「割譲・帰属・連邦化・独立・直轄化・自治化」を **1 つのフローのパラメータ違い**
// として表す（FR-46 / FR-47）。ドメインは最初からその形（`ParentDecision` の判別共用体）
// なのに、画面からは `existing`（地図で親をクリック）と `none`（最上位へ）の 2 つしか
// 触れず、**`parentCreate` / `parentCreateWithTerminal` に呼び出し側が 1 つも無かった**
// （G-3 の未結線）。この板がその呼び出し側である。
//
// **形は結合の板を写す**（`MergeOptionsDialog`。3 択の並び・背面の覆い・Esc の罠・
// 確定の関門）。違うのは 3 つ:
//   1. 既存から選ぶ枝が **台帳と同じツリー**（`ParentTreePicker`）である（773 件の素の
//      プルダウンをやめる＝増分 7 の中身 2）。
//   2. **分け残し（直轄領）の名前**を確定前に上書きできる（G-4 / FR-37 must）。
//   3. **確定に時間がかかる**（実測 2.8 秒）ので進行表示を出し、その間は押せない
//      （増分 7 の中身 9）。
//
// **用語集の 7 操作名は説明文に出す**（N-31 / 設計書 §H.1 / 増分 7 の中身 11）。
// ボタンのラベルにはしない ―― 画面の第一表記は平たい言葉で、分類名は括弧に添える。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useKeepFocusInModal, useModalKeydown, useModalRegistration } from '../a11y/index';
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
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
import { defaultDirectDomainName } from '../../domain/promotion/direct-domain';

import {
  DirectDomainNameField,
  directDomainNameOverrideOf,
  useDirectDomainName,
} from './DirectDomainNameField';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { formatThisTime } from '../timeline/time-display';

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

/** 板が出す 3 択（設計書 §C.6 の親欄の 3 ボタンと 1 対 1）。 */
export const REPARENT_CHOICE = {
  Existing: 'existing',
  Create: 'create',
  None: 'none',
} as const;

export type ReparentChoice = (typeof REPARENT_CHOICE)[keyof typeof REPARENT_CHOICE];

export interface ReparentOptionsDialogProps {
  /** 確定の時点（予告の文が指す）。 */
  readonly at: TimePoint;
  /** その年に存在する地物の全件（対象と予告を数える元。名前の解決にも使う）。 */
  readonly features: readonly Feature[];
  /**
   * その年の記録の断面の地物（`features` に、その年に存在しない集約地物＝記録はあるが下位領域が居ないもの、などを
   * 足した全部。系列の順）。存在しない集約地物は、行き先の候補の木に添え書き付きで足す（問 2 の段 Q2-11a）。選ぶと、
   * 予告は確定と同じ地物（`featuresWithDestination`）で数える。渡さなければ、候補は存在する地物だけ。
   */
  readonly recordedFeatures?: readonly Feature[] | undefined;
  /** 洗い直し済みの対象（予告文と件数はここから作る）。 */
  readonly plan: MovedTargetPlan;
  /** どの枝を開いた状態で出すか（親欄の 3 ボタン・確定欄・設定欄が指定する）。 */
  readonly initialChoice: ReparentChoice;
  /** 地図で拾ってあった新しい上位領域（既存の枝の初期値）。 */
  readonly initialParentId: FeatureId | null;
  /** 重なりの解決をやめて戻ったとき、前に確定した選択を入れ直す（B491）。無ければ空のまま。 */
  readonly carried?: ReparentCarriedChoice | null;
  /**
   * 候補として選べるか（null = 選べる／文字列 = 断りの理由）。ドメインの
   * `isLegalNewParent` を呼び出し側が回した結果を渡す（教訓 5.26）。
   */
  readonly eligibility: (featureId: FeatureId) => string | null;
  /** B466: 同じ提案を本番の束ねで試して、前後の記録を比較した文。 */
  readonly recordPreview?: (decision: ParentDecision, options: ReparentCommitOptions) => RecordPreviewPresentation | null;
  readonly recordPreviewRevision?: unknown;
  /** 断りの理由（前の確定が拒否されていれば）。 */
  readonly message: string | null;
  /** 確定中か（進行表示を出し、確定ボタンを止める）。 */
  readonly committing: boolean;
  /** 確定（決定と、分け残しの名前の上書き）。 */
  readonly onConfirm: (
    decision: ParentDecision,
    options: ReparentCommitOptions,
  ) => void;
  /** 板を閉じる（選んだ地物は保つ）。 */
  readonly onCancel: () => void;
  /** いま選んでいる行き先の呼び名（選んでいなければ `parentUnset`）。オプションバーの対象欄が出す。 */
  readonly onDestinationChange?: (label: string) => void;
  /** 「板が出ている」と名乗る口（司令塔の決定 (13)）。 */
  readonly onModalChange?: (open: boolean) => void;
  /**
   * 選んだ上位領域が後の年に居なくなるときの予告の文（B146）。居なくならなければ null。
   * 年の計算は確定と同じ（ホストが渡す）。
   */
  readonly parentAbsenceNotice?: (
    parentId: FeatureId,
    targetIds: readonly FeatureId[],
    carryAcrossAbsence?: CarryAcrossAbsence,
  ) => string | null;
  /**
   * 移す地物の後の記録への引き継ぎの予告の文（B160。無ければ空）。年の計算は確定と同じ
   * （ホストが根から作って渡す。板は根を持たない）。`features` は確定と同じ、その年の地物（`decisionFeatures`）。
   */
  readonly carryNotice?: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
    carryAcrossAbsence?: CarryAcrossAbsence,
    removedRecords?: ReadonlyMap<FeatureId, readonly TimePoint[]>,
  ) => readonly string[];
  /** 下位領域を全て失って、どの年にも存在しなくなる・後の年から始まる集約地物と、その文（B576・B763。`carry-notice.ts`）。引数は `carryNotice` と同じ。 */
  readonly emptiedNotice?: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
    carryAcrossAbsence?: CarryAcrossAbsence,
  ) => ReparentEmptiedNotice;
  /**
   * 引き継ぎが形だけ無い期間を越える所の知らせ（B389）。空でないときだけ
   * 「再び現れた後の所属」の選択を出す。年の計算は確定と同じ（ホストが渡す）。
   */
  readonly absenceCrossingNotice?: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
  ) => readonly string[];
  /**
   * 後の年に行き先が移す地物の下へ入るので確定できないときの、断りの文（確定できるなら null）。年の計算は確定と同じ
   * （ホストが根から作って渡す）。`carryAcrossAbsence` は「再び現れた後の所属」の選択。
   */
  readonly cycleNotice?: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
    carryAcrossAbsence?: CarryAcrossAbsence,
  ) => string | null;
  /**
   * 行き先 `ownerId` がほかの年に持っていて、確定が使い回す直轄領の名前（B219。無ければ undefined）。選び方は
   * 確定と同じ（ホストが根から作って渡す。板は根を持たない）。
   */
  readonly reusedDirectDomainName?: (
    ownerId: FeatureId,
    targetIds: readonly FeatureId[],
  ) => string | undefined;
  readonly reusedDirectDomainNames?: (ownerId: FeatureId, targetIds: readonly FeatureId[]) => ReadonlySet<string>;
  /**
   * その年の候補に居ない地物の名前を記録から引く（B432。予告が空の名前へ落ちないため。
   * ホストが根から作って渡す。板は根を持たない）。
   */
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
  // 出ている間は自分で名乗る（決定 (13)）。
  useModalRegistration(onModalChange, true);

  const [choice, setChoice] = useState<ReparentChoice>(initialChoice);
  const [existingParentId, setExistingParentId] = useState<FeatureId | null>(initialParentId);
  // 地図で上位領域を選択して開いたときは一覧を閉じておき、［一覧から選択］を押したときだけ開く（B592）。
  const [listOpen, setListOpen] = useState(initialParentId === null);
  const carried = props.carried ?? null;
  const created = carried?.decision.kind === PARENT_DECISION.Create ? carried.decision : null;
  const placedUnder = created === null ? undefined : gainingParentId(created);
  const [newName, setNewName] = useState(created?.spec.name ?? '');
  const [newKindLabel, setNewKindLabel] = useState(created?.spec.kindLabel ?? '');
  const [terminalTop, setTerminalTop] = useState(placedUnder === undefined);
  // 形だけ無い期間を越える引き継ぎの選択（B389）。既定は止める側。
  const [carryAcrossAbsence, setCarryAcrossAbsence] = useState<CarryAcrossAbsence>(
    carried?.carryAcrossAbsence ?? CARRY_ACROSS_ABSENCE.Stop,
  );
  // 前の置き場がもう居なければ、選んでいない状態から選んでもらう。
  const [terminalParentId, setTerminalParentId] = useState<FeatureId | null>(
    [...features, ...(recordedFeatures ?? [])].some((f) => f.id === placedUnder) ? (placedUnder ?? null) : null,
  );

  // **外から来た枝の要求に追従する**（反証 1-6）。旧版は `initialChoice` を
  // `useState` の初期値にしか使っていなかったので、板が開いたまま素性欄の別のボタンを
  // 押しても枝が変わらず、「新しく作る」を押したのに「既存から選ぶ」のままだった。
  useEffect(() => {
    setChoice(initialChoice);
  }, [initialChoice]);

  // Esc で閉じ、Tab は板の中を回る（背面へ抜けない）。ほかの 6 つの板と同じ共有の罠。
  const onKeyDown = useModalKeydown(dialogRef, onCancel);
  // 焦点が画面の外（body）へ落ちたままにしない（範囲8・止める指摘）。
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
  /** 行き先の候補の母集団（存在する地物の後ろに、存在しない集約地物）。 */
  const candidateFeatures = useMemo(() => destinationCandidateFeatures(features, absent), [features, absent]);
  const absentIds = useMemo<ReadonlySet<FeatureId>>(() => new Set(absent.map((f) => f.id)), [absent]);

  const recordedNameOf = props.recordedNameOf;
  const nameOf = useCallback(
    (featureId: FeatureId | null): string | null => {
      if (featureId === null) return null;
      const f = candidateFeatures.find((x) => x.id === featureId);
      // その年に居る地物は、名前が無ければ id で呼ぶ（仮決定 74。一覧・地図と同じ）。
      // 記録から引くのは、その年に居ない地物（存在しない集約地物の候補・候補に居ない行き先）だけ。
      if (f !== undefined && !absentIds.has(featureId)) return featureDisplayName(f);
      return recordedNameOf?.(featureId) ?? (f === undefined ? null : featureDisplayName(f));
    },
    [candidateFeatures, absentIds, recordedNameOf],
  );

  /** 一覧を閉じている間に出す、選択中の上位領域（オプションバーの対象欄と同じ書き方）。 */
  const pickedFeature = features.find((f) => f.id === existingParentId);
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

  /** いま選んでいる決定（3 択 → `ParentDecision`）。不足があれば null。 */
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

  // 新設の枝は名前が空でも構造は決まる。入力と試しを同じ待ちにしない。
  const decisionShape = useMemo<ParentDecision|null>(() => {
    if (choice === REPARENT_CHOICE.None) return parentNone;
    if (choice === REPARENT_CHOICE.Existing) return existingParentId===null?null:parentExisting(existingParentId);
    if (terminalTop) return parentCreateWithTerminal({name:PREVIEW_AGGREGATE_NAME},{kind:CREATE_TERMINAL.NewTop});
    return terminalParentId===null?null:parentCreateWithTerminal({name:PREVIEW_AGGREGATE_NAME},
      {kind:CREATE_TERMINAL.ExistingTop,topId:terminalParentId});
  },[choice,existingParentId,terminalTop,terminalParentId]);
  const previewDecisionKey=decisionShape===null?null:JSON.stringify(decisionShape);
  /** 下位領域を得る既にある地物（行き先。新しく作る枝なら、その置き場）。 */
  const gainingId = decisionShape === null ? undefined : gainingParentId(decisionShape);
  /**
   * 予告を数える地物。確定（`useReparentTool` の `driveProposal`）と同じ 1 本で、行き先がその年に存在しない集約地物なら、
   * その行き先と上の存在しない集約地物を足す（教訓 5.26）。
   */
  const decisionFeatures = useMemo(
    () => (recordedFeatures === undefined ? features : featuresWithDestination(features, recordedFeatures, gainingId)),
    [features, recordedFeatures, gainingId],
  );

  /**
   * 選んだ行き先へ実際に移す地物と、すでにそこに居るので移さない地物。確定の提案と同じ 1 本（`planMovedTargets`）で
   * 数える（教訓 5.26）。行き先が決まらない間は、対象の全部を移す地物とみなす。
   */
  const { movedIds, alreadyThereIds } = useMemo(() => {
    if (decisionShape === null) return { movedIds: plan.movedIds, alreadyThereIds: [] };
    const moved = planMovedTargets(decisionFeatures, plan.movedIds, decisionShape);
    return {
      // 外すものが無ければ同じ配列のまま返す（名前を打つたびに、下の予告を数え直さない）。
      movedIds: moved.dropped.length === 0 ? plan.movedIds : moved.movedIds,
      alreadyThereIds: moved.dropped.flatMap((d) => (d.reason === MOVED_TARGET_DROP.AlreadyThere ? [d.featureId] : [])),
    };
  }, [decisionShape, decisionFeatures, plan.movedIds]);

  /**
   * 分け残しが増える見込み（G-4 / FR-37）。**決定から先読みする**ので、既存の親が
   * 自分の形を持つ面のときと、新しく作る枝の置き場所が面のときの両方で出る。
   */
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
  /** 分け残しの名前の上書き（空＝既定名称を使う。親を選び直すと空に戻る）。 */
  const [directDomainName, setDirectDomainName] = useDirectDomainName(
    directDomain,
    carried === null
      ? undefined
      : { ownerId: gainingParentId(carried.decision), value: carried.directDomainNameOverride },
  );

  /** 選んでいる行き先が候補として使えない理由（Fable #6: 板の本文に出す）。 */
  const ineligibleLine = useMemo<string | null>(() => {
    const pick = choice === REPARENT_CHOICE.Existing ? existingParentId : terminalParentId;
    if (pick === null) return null;
    const reason = eligibility(pick);
    if (reason === null) return null;
    return REPARENT_STRINGS.previewIneligible(nameOf(pick) ?? '', reason);
  }, [choice, existingParentId, terminalParentId, eligibility, nameOf]);

  /**
   * 後の記録への引き継ぎの予告（B160）。根を歩く計算なので、新しく作る上位領域の名前を打つたびには
   * 数え直さない（行き先が変わったときだけ。行き先は決定から作り、中身を文字にして比べる）。新しく作る
   * 上位領域を既にある上位領域の下に置くなら、その置き場も行き先に入る。
   */
  const carryNotice = props.carryNotice;
  const carryDestinationKey =
    decisionShape === null || (choice === REPARENT_CHOICE.Existing && ineligibleLine !== null)
      ? null
      : JSON.stringify(carryDestinationOfDecision(decisionShape));
  /** 後の年に行き先が移す地物の下へ入るので確定できない、という断り（確定と同じ判定・同じ文）。 */
  const cycleNotice = props.cycleNotice;
  const cycleLineOf = useCallback((carry: CarryAcrossAbsence): string | null => {
    if (cycleNotice === undefined || carryDestinationKey === null) return null;
    return cycleNotice(JSON.parse(carryDestinationKey) as CarryDestination, movedIds, decisionFeatures, carry);
  }, [cycleNotice, carryDestinationKey, movedIds, decisionFeatures]);
  const cycleLine = useMemo(() => cycleLineOf(carryAcrossAbsence), [cycleLineOf, carryAcrossAbsence]);
  /** 選んでいる行き先へ移せない理由（あれば［所属を変更］を押せない）。 */
  const refusalLine = ineligibleLine ?? cycleLine;
  const absenceCrossingNotice = props.absenceCrossingNotice;
  const absenceCrossingLines = useMemo<readonly string[]>(() => {
    // 止めても避けられない断りがあるときだけ、選択を出さない。越えるときだけの断りなら、止めるを選び直せるように残す。
    if (absenceCrossingNotice === undefined || carryDestinationKey === null || cycleLineOf(CARRY_ACROSS_ABSENCE.Stop) !== null)
      return [];
    return absenceCrossingNotice(
      JSON.parse(carryDestinationKey) as CarryDestination,
      movedIds,
      decisionFeatures,
    );
  }, [absenceCrossingNotice, carryDestinationKey, cycleLineOf, movedIds, decisionFeatures]);

  const recordPreview = props.recordPreview;
  // 上位領域の名前・種別は表示だけに使う。直轄領名の区分は記録の本数にも影響する。
  // 行き先・復活後の扱い・記録/時刻・名前の区分を変えたときだけ試しを作る。
  const knownDirectNames = useMemo(() => directDomain === null ? undefined
    : props.reusedDirectDomainNames?.(directDomain.ownerId, movedIds),
    [directDomain, movedIds, props.reusedDirectDomainNames, props.recordPreviewRevision]);
  const typedName = directDomainName.trim();
  // 空欄・既定名・既存の記録と同じ名前は、直轄領の分割／統合そのものが変わる。
  // 他の新しい名前だけを同じ仮名で試す。既定名は使い回す名前とは限らない。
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
    // 名前を入れる前でも試しの差分はある。確定用の decision は null のまま、
    // 表示にだけ「新しく作る上位領域」を当てる（B485）。仮の内部名は表示しない。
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

  /** 試した確定で実際に起きること（B469）。試しが済むまでと、試せないときは null で、記録の前の見込みを言う。 */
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
   * この操作で **下位領域を全て失って、その年から存在しなくなる集約地物**（FR-35。反証 2-4）。
   * 解体（3 択の「最上位へ」）はこれが主経路なので、予告に出ないと「集約地物が黙って
   * 消えた」に見える。その年の存在の前後の差で、その年の地物と対象集合だけで決まるので板の中で数える。下位領域を失った
   * 集約地物の上位領域も、それで下位領域が居なくなれば含める。後の年の分と再び現れる年は `carry-notice.ts`（B229）。
   * どの年にも存在しなくなるものと後の年から始まるものは、`emptiedNotice` の文が言う。
   */
  const autoRemoved = useMemo<readonly string[]>(
    () =>
      aggregatesAbsentAfterMove(decisionFeatures, movedIds, gainingId).flatMap((id) => {
        const feature = decisionFeatures.find((f) => f.id === id);
        return feature === undefined || emptied?.ids.has(id) === true ? [] : [featureDisplayName(feature)];
      }),
    [decisionFeatures, movedIds, gainingId, emptied],
  );

  // 木と後の年の不在の説明も、名前だけを直した描画では数え直さない。
  const previewForest=useMemo(()=>buildForest(features),[features]);
  const previewDestinationForest=useMemo(()=>features===decisionFeatures?previewForest:buildForest(decisionFeatures),
    [features,decisionFeatures,previewForest]);
  const parentAbsenceNotice=props.parentAbsenceNotice;
  const parentAbsenceLine=useMemo(()=>
    gainingId!==undefined && refusalLine===null && movedIds.length>0
      ? (carryForPreview===undefined
        ? parentAbsenceNotice?.(gainingId,movedIds)
        : parentAbsenceNotice?.(gainingId,movedIds,carryForPreview))??null : null,
    [gainingId,refusalLine,parentAbsenceNotice,movedIds,features,props.recordPreviewRevision,carryForPreview]);

  /** 予告文（設計書 §E.1 の V6・V7・V8。反証 2-3〜2-5 / Fable #2 で実際の増え方へ合わせた）。 */
  const previewLines = useMemo<readonly string[]>(() => {
    const lines: string[] = [];
    // すでに行き先に居るので移さない地物（確定の断りと同じ文）。
    if (alreadyThereIds.length > 0) {
      const names = alreadyThereIds.map((id) => nameOf(id) ?? '');
      lines.push(
        choice === REPARENT_CHOICE.None
          ? msgAffiliationAlreadyTop(names)
          : msgAffiliationAlreadyUnder(names, nameOf(existingParentId) ?? ''),
      );
    }
    // 移せない行き先では何も起きない。理由は `refusalLine` が本文の下で言う。
    if (refusalLine !== null) return lines;
    const count = movedIds.length;
    const nothingMoves = count === 0 && alreadyThereIds.length > 0;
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
    // 直轄領を元の国の下から出す場合だけ、元の土地が減る（B254）。
    // 同じ国の中で別の上位領域の下に置くと、印は外れてもその国には土地が残る。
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
    const empty = plan.dropped.filter((d) => d.reason === MOVED_TARGET_DROP.EmptyAggregate).length;
    if (empty > 0) lines.push(REPARENT_STRINGS.previewDroppedEmpty(empty));
    if (nothingMoves) return lines;
    // 下位領域を全て失って、その年から存在しなくなる集約地物（解体の主経路。反証 2-4）。
    if (autoRemoved.length > 0) {
      lines.push(REPARENT_STRINGS.previewAutoRemoved(autoRemoved.join(REPARENT_TEXT.nameSeparator), thisTime));
    }
    if (emptied !== null) lines.push(...emptied.lines);
    // 分け残し（直轄領）が生まれる枝（反証 2-5）。
    if (directDomain !== null) {
      const name = directDomainName.trim() || directDomain.defaultName;
      const { ownerId, ownerName, reused } = directDomain;
      lines.push(
        outcome === null
          ? REPARENT_STRINGS.affiliationRemainderPreview(ownerName, name, reused)
          : outcome.directDomainOwners.has(ownerId)
            ? REPARENT_STRINGS.affiliationRemainderExists(ownerName, name, reused)
            : REPARENT_STRINGS.affiliationRemainderNone(ownerName, thisTime),
      );
    }
    // 行き先（新しく作る枝なら、その置き場）がその年に存在しない集約地物なら、確定でその年から存在することを言う。
    // 試しが済めば、上の存在しない集約地物や後の年の変化も含めて、記録の差から言う。
    if (outcome !== null) lines.push(...outcome.lines);
    else if (gainingId !== undefined && absentIds.has(gainingId)) {
      lines.push(REPARENT_STRINGS.previewAbsentDestination(nameOf(gainingId) ?? '', thisTime));
    }
    // 新しい記録・消える記録・既存の変更は、確定を試した記録の差分そのものから言う。
    lines.push(...recordLines);
    // 移す地物の後の記録にも新しい所属を入れる範囲と、止まる年を言う（B160。素性の欄の予告と同じ作法）。
    lines.push(...carryLines);
    // 行き先（新しく作る枝なら、その置き場）が後の年に居なくなるなら、確定すると最上位になることを先に言う（B146）。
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

  // **選んでいる行き先が候補として使えないなら確定させない**（増分 7 の手直し・探索
  // `explore-t2-r1` の循環の探り）。ツリーの行は理由つきで灰色だが、地図で拾った
  // 上位領域は「既存から選ぶ」枝の **初期値**として板へ入ってくるので、ツリーを通らずに
  // 使えない相手が選ばれた状態で開きうる。そのとき理由の行（`refusalLine`）は出て
  // いるのに［確定］が押せて、押すと断られて板が閉じない ―― 押せるのに断られるボタンを
  // 出さない（教訓 5.26: 確定前にも同じ判定で検証する）。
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
      {/* 背面を覆って入力を止める（教訓 5.14）。板が出ているあいだ地図は触れない。 */}
      <div
        className="reparent-options-backdrop"
        data-testid="reparent-options-backdrop"
        aria-hidden="true"
        onPointerDownCapture={(e) => {
          e.stopPropagation();
          // 覆いを押すと焦点が body へ移り Escape が届かなくなるので、
          // 焦点の移動を止めて画面へ戻す（範囲8・止める指摘）。
          e.preventDefault();
          dialogRef.current?.focus();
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
          {/* 件数は **どの枝でも**題に出す（Fable #16）。「既存から選ぶ」で開いたとき
              だけ件数が読めない、という不揃いを無くす。 */}
          <h2 className="reparent-options-dialog__title" data-testid="reparent-options-title">
            {REPARENT_STRINGS.optionsTitleWithCount(plan.movedIds.length)}
          </h2>
        </header>
        {/* 選ぶ部分だけを巻き取る。何が起きるかの説明・断り・確定の列はこの外に置き、巻き取っても動かない
            （B592。寸法は `reparent.css`）。 */}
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
                focusFilter={initialParentId !== null}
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

            {/* 用語集の 7 つ目（解体）の行き先。3 択には入らない操作なので、行き先だけ書く。 */}
            <p className="reparent-options-dialog__note" data-testid="reparent-dismantle-note">
              {REPARENT_STRINGS.parentDismantleNote}
            </p>
          </fieldset>

          {/* 分け残し（直轄領）の名前 — 確定前に上書きできる（G-4 / FR-37 must）。 */}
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
            <fieldset
              className="reparent-options-dialog__section"
              data-testid="reparent-absence-crossing"
            >
              <legend>{REPARENT_STRINGS.absenceCrossingHeading}</legend>
              {absenceCrossingLines.map((line, i) => (
                <p key={`${String(i)}-${line}`} className="reparent-options-dialog__note">
                  {line}
                </p>
              ))}
              <label className="reparent-options-dialog__choice">
                <input
                  type="radio"
                  name="reparent-absence-crossing"
                  data-testid="reparent-absence-stop"
                  checked={carryAcrossAbsence === CARRY_ACROSS_ABSENCE.Stop}
                  onChange={() => setCarryAcrossAbsence(CARRY_ACROSS_ABSENCE.Stop)}
                />
                {REPARENT_STRINGS.absenceCrossingStop}
              </label>
              <label className="reparent-options-dialog__choice">
                <input
                  type="radio"
                  name="reparent-absence-crossing"
                  data-testid="reparent-absence-carry"
                  checked={carryAcrossAbsence === CARRY_ACROSS_ABSENCE.Carry}
                  onChange={() => setCarryAcrossAbsence(CARRY_ACROSS_ABSENCE.Carry)}
                />
                {REPARENT_STRINGS.absenceCrossingCarry}
              </label>
            </fieldset>
          )}
        </div>

        <ul className="reparent-options-dialog__preview" data-testid="reparent-preview">
          {previewLines.map((line, i) => (
            <li key={`${String(i)}-${line}`}>{line}</li>
          ))}
        </ul>

        {/* 行き先が使えない理由を **板の本文に**出す（Fable #6）。ツリーの行の
            `title` だけだと、マウスを載せないと読めない。 */}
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

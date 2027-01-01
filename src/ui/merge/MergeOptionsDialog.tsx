// 合体（結合）の確認のダイアログ。結果地物の上位領域（最上位・既存から選ぶ・新しく作る）と、
// プロパティ（引き継ぐ・新しく入力）を選ぶ。初めの値は、最上位と、最初の地物からの引き継ぎ。
//
// 当てはまるときだけ、次も出す。
//
// - 消える地物の、より新しい歴史の錨の一覧。
// - 選んだ上位領域が末端地物で、直轄領を持つ集約地物に作り替えるときの予告と、直轄領の名前の欄。
// - 途中で存在しなくなってまた存在する地物を、その年からどう扱うかの選択。ほかの予告も変わるので、
//   値は呼び手が持つ。
// - 下位領域ごと終わる予定の地物の、下位領域の扱いの選択。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { keepFocusOnBackdropPress, useKeepFocusInModal, useModalKeydown } from '../a11y/index';
import {
  CREATE_TERMINAL,
  PARENT_DECISION,
  PROPERTY_DECISION,
  mergeGainingParentId,
  parentCreateWithTerminal,
  parentExisting,
  parentNone,
  propertyInherit,
  type MergeCandidate,
  type MergeParentCandidate,
  type ParentDecision,
  type PropertyDecision,
} from '../../domain/merge/index';
import type { FeatureId } from '../../domain/ids';
import { featureDisplayName } from '../../domain/feature';
import type { TimePoint } from '../../domain/time/time-point';

import type { DirectDomainPreview } from '../../domain/affiliation/preview';
import { AbsenceCrossingChoice, type AbsenceCrossingChoiceProps } from '../reparent/AbsenceCrossingChoice';
import { CreateParentFields } from '../reparent/CreateParentFields';
import { ParentTreePicker } from '../reparent/ParentTreePicker';
import {
  DirectDomainNameField,
  directDomainNameOverrideOf,
  directDomainPreviewLine,
  useDirectDomainName,
} from '../reparent/DirectDomainNameField';

import { PROPERTY_STRINGS } from '../property/messages';
import { END_CHILDREN_CHOICE, type EndChildrenChoice } from '../property/promoted-children-impact';
import { REPARENT_STRINGS } from '../reparent/strings';
import { ChoiceFieldset, type ChoiceFieldsetProps } from '../shell/ChoiceFieldset';
import { useHistoryToolInput } from '../shell/history-tool-draft';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';
import { TOOL_ID } from '../shell/tools';
import { formatThisTime, monthDayLabel } from '../timeline/time-display';

import { MERGE_OPTIONS_STRINGS } from './strings';
import type { MergeCarriedChoice, MergeParentTree } from './useMergeTool';

const PARENT_CHOICE = {
  None: 'none',
  Existing: 'existing',
  Create: 'create',
} as const;
type ParentChoice = (typeof PARENT_CHOICE)[keyof typeof PARENT_CHOICE];

const PROPERTY_CHOICE = {
  Inherit: 'inherit',
  New: 'new',
} as const;
type PropertyChoice = (typeof PROPERTY_CHOICE)[keyof typeof PROPERTY_CHOICE];

export interface MergeOptionsDialogProps {
  readonly historyStore?: object;
  readonly historyTargets?: readonly FeatureId[];
  /** 結合の時点（予告の文が指す）。 */
  readonly at: TimePoint;
  /**
   * 上位領域の候補。その年に存在しない集約地物（`absent`）には添え書きを付け、
   * 選ぶと「確定するとこの年から存在する」と予告する。
   */
  readonly parentCandidates: readonly MergeParentCandidate[];
  readonly parentTree: MergeParentTree;
  /** プロパティを引き継ぐ地物の候補。初めは最初のものを選んでおく。 */
  readonly propertyCandidates: readonly MergeCandidate[];
  /** 名前から、新しいプロパティを作る。色などは呼び手が決める。 */
  readonly buildNewProperties: (name: string) => PropertyDecision;
  /** 選んだ内容で結合する。 */
  readonly onConfirm: (
    parentDecision: ParentDecision,
    propertyDecision: PropertyDecision,
    options: { readonly directDomainNameOverride?: string },
  ) => void;
  /** 選んだ上位領域が、より新しい年に存在しなくなるときの予告。無ければ null。 */
  readonly parentAbsenceNotice?: (parentId: FeatureId) => string | null;
  /**
   * 下位領域を全て失って消える上位領域と、再び現れる年の予告。引数は、結果地物を下位領域として得る
   * 既存の地物（`mergeGainingParentId`）。
   */
  readonly emptiedNotice?: (gainingParentId: FeatureId | undefined) => readonly string[];
  /**
   * 結果地物を得る既存の地物が末端地物なら、確定時に作り替える直轄領の見込み。作り替えないなら
   * null。
   */
  readonly directDomainPreview?: (gainingParentId: FeatureId) => DirectDomainPreview | null;
  /**
   * 結合できないと分かっているときの文。あれば［結合を実行］を押せなくし、確定後の説明文と直轄領の
   * 名前の欄は表示しない。
   */
  readonly refusal?: string | undefined;
  /** 結果地物が引き継ぐ変化の行（`mergeLaterNotice`）。空なら欄ごと出さない。 */
  readonly inheritedLines?: readonly string[];
  /** 消える地物の、より新しい歴史の錨の行。空なら欄を出さない。 */
  readonly laterAnchorLines?: readonly string[];
  /** 存在しない期間の後の扱いの選択。`lines` が空か、省略なら、欄を出さない。 */
  readonly absenceChoice?: Pick<AbsenceCrossingChoiceProps, 'lines' | 'value' | 'onChange'>;
  /**
   * 下位領域ごと終わる予定の地物の、下位領域の扱いの選択。`lines` が空か、省略なら、
   * 欄を出さない。
   */
  readonly endChildrenChoice?: Pick<ChoiceFieldsetProps<EndChildrenChoice>, 'lines' | 'value' | 'onChange'>;
  /** 重なりの解決をやめたか断られて戻ったとき、前に確定した選択を入れ直す。無ければ既定のまま。 */
  readonly carried?: MergeCarriedChoice | null;
  /** 結合せずに閉じ、地物を選ぶ所へ戻る。 */
  readonly onCancel: () => void;
}

/**
 * ダイアログを開いたときの選択。持ち越した選択が、いまの候補に無い地物を指していたら、初期値に
 * 戻す。新規作成の所属先は、使えなくなった理由を出して選び直せるように保持する。
 */
function initialChoicesOf(
  carried: MergeCarriedChoice | null,
  parentCandidates: readonly MergeParentCandidate[],
  propertyCandidates: readonly MergeCandidate[],
): {
  readonly parentChoice: ParentChoice;
  readonly existingParentId: FeatureId | null;
  readonly newParentName: string;
  readonly newParentKind: string;
  readonly terminalTop: boolean;
  readonly terminalParentId: FeatureId | null;
  readonly propertyChoice: PropertyChoice;
  readonly inheritSourceId: FeatureId | null;
  readonly newPropertyName: string;
} {
  const parent = carried?.parentDecision;
  const property = carried?.propertyDecision;
  const terminalParentId = parent?.kind === PARENT_DECISION.Create && parent.above.kind === PARENT_DECISION.Existing
    ? parent.above.parentId : null;
  const parentId =
    parent?.kind === PARENT_DECISION.Existing && parentCandidates.some((c) => c.featureId === parent.parentId)
      ? parent.parentId
      : null;
  const sourceId =
    property?.kind === PROPERTY_DECISION.Inherit && propertyCandidates.some((c) => c.featureId === property.sourceId)
      ? property.sourceId
      : null;
  return {
    parentChoice:
      parentId !== null
        ? PARENT_CHOICE.Existing
        : parent?.kind === PARENT_DECISION.Create
          ? PARENT_CHOICE.Create
          : PARENT_CHOICE.None,
    existingParentId: parentId ?? parentCandidates[0]?.featureId ?? null,
    newParentName: parent?.kind === PARENT_DECISION.Create ? parent.spec.name : '',
    newParentKind: parent?.kind === PARENT_DECISION.Create ? parent.spec.kindLabel ?? '' : '',
    terminalTop: terminalParentId === null,
    terminalParentId,
    propertyChoice: property?.kind === PROPERTY_DECISION.New ? PROPERTY_CHOICE.New : PROPERTY_CHOICE.Inherit,
    inheritSourceId: sourceId ?? propertyCandidates[0]?.featureId ?? null,
    newPropertyName: property?.kind === PROPERTY_DECISION.New ? property.properties.attributes.name : '',
  };
}

export function MergeOptionsDialog(props: MergeOptionsDialogProps): JSX.Element {
  const { parentCandidates, propertyCandidates, buildNewProperties, onConfirm, onCancel } =
    props;
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // 重なりの解決をやめたか断られて戻ってきたときは、前に選んだ内容を使う。
  const carried = props.carried ?? null;
  const [initial] = useState(() => initialChoicesOf(carried, parentCandidates, propertyCandidates));
  const [parentChoice, setParentChoice] = useState<ParentChoice>(initial.parentChoice);
  const [existingParentId, setExistingParentId] = useState<FeatureId | null>(initial.existingParentId);
  const [newParentName, setNewParentName] = useState<string>(initial.newParentName);
  const [newParentKind, setNewParentKind] = useState(initial.newParentKind);
  const [terminalTop, setTerminalTop] = useState(initial.terminalTop);
  const [terminalParentId, setTerminalParentId] = useState<FeatureId | null>(initial.terminalParentId);

  const [propertyChoice, setPropertyChoice] = useState<PropertyChoice>(initial.propertyChoice);
  const [inheritSourceId, setInheritSourceId] = useState<FeatureId | null>(initial.inheritSourceId);
  const [newPropertyName, setNewPropertyName] = useState<string>(initial.newPropertyName);

  const thisTime = formatThisTime(props.at);
  const terminalRefusal = parentChoice === PARENT_CHOICE.Create && !terminalTop && terminalParentId !== null
    ? props.parentTree.eligibility(terminalParentId) : null;
  const terminalFeature = props.parentTree.features.find(f => f.id === terminalParentId);
  const refusal = props.refusal ?? (terminalRefusal === null ? undefined : REPARENT_STRINGS.previewIneligible(
    terminalFeature === undefined ? '' : featureDisplayName(terminalFeature), terminalRefusal,
  ));
  const inheritedLines = props.inheritedLines ?? [];
  const laterAnchorLines = props.laterAnchorLines ?? [];
  // 消える地物が合体した年で終わることを示す文。下の 2 つの欄のうち、後ろに出るほうに 1 度だけ
  // 付ける。
  const laterEnding = (
    <p className="merge-options-dialog__hint" data-testid="merge-later-anchors-ending">
      {MERGE_OPTIONS_STRINGS.laterAnchorsEnding(monthDayLabel(props.at))}
    </p>
  );

  // Escape で閉じ、Tab はダイアログの中で回る。
  const onKeyDown = useModalKeydown(dialogRef, onCancel);
  // フォーカスを画面の外（body）に残さない。
  useKeepFocusInModal(dialogRef);

  // 開いたらフォーカスを移し、Escape と Tab を受け取る。
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const parentDecision = useMemo<ParentDecision>(() => {
    switch (parentChoice) {
      case PARENT_CHOICE.Existing:
        return existingParentId !== null ? parentExisting(existingParentId) : parentNone;
      case PARENT_CHOICE.Create: {
        const kindLabel = newParentKind.trim();
        const spec = kindLabel === '' ? { name: newParentName } : { name: newParentName, kindLabel };
        if (terminalTop) return parentCreateWithTerminal(spec, { kind: CREATE_TERMINAL.NewTop });
        if (terminalParentId === null) return parentNone;
        return parentCreateWithTerminal(spec, { kind: CREATE_TERMINAL.ExistingTop, topId: terminalParentId });
      }
      case PARENT_CHOICE.None:
        return parentNone;
    }
  }, [parentChoice, existingParentId, newParentName, newParentKind, terminalTop, terminalParentId]);

  const propertyDecision = useMemo<PropertyDecision | null>(() => {
    if (propertyChoice === PROPERTY_CHOICE.New) {
      return buildNewProperties(newPropertyName);
    }
    return inheritSourceId !== null ? propertyInherit(inheritSourceId) : null;
  }, [propertyChoice, inheritSourceId, newPropertyName, buildNewProperties]);

  // 結合できないと分かっているとき（{@link refusal}）と、選んだ内容に足りない入力があるときは、
  // 押せない。
  const canConfirm = useMemo<boolean>(() => {
    if (refusal !== undefined) return false;
    if (parentChoice === PARENT_CHOICE.Existing && existingParentId === null) return false;
    if (parentChoice === PARENT_CHOICE.Create && (newParentName.trim() === '' || (!terminalTop && terminalParentId === null))) return false;
    if (propertyDecision === null) return false;
    return true;
  }, [refusal, parentChoice, existingParentId, newParentName, terminalTop, terminalParentId, propertyDecision]);

  // 上位領域をたどる計算なので、結果地物を得る地物が変わったときだけやり直す。新しい上位領域の
  // 名前を入力するたびには行わない。
  const gainingParentId = mergeGainingParentId(parentDecision);
  const absenceNotice = refusal === undefined && gainingParentId !== undefined
    ? (props.parentAbsenceNotice?.(gainingParentId) ?? null) : null;
  const emptiedNotice = props.emptiedNotice;
  const emptiedLines = useMemo<readonly string[]>(
    () => (refusal === undefined ? (emptiedNotice?.(gainingParentId) ?? []) : []),
    [refusal, emptiedNotice, gainingParentId],
  );

  /** 選んだ上位領域がその年に存在しない集約地物なら、その候補。 */
  const absentParent =
    refusal === undefined && gainingParentId !== undefined
      ? (parentCandidates.find((c) => c.absent && c.featureId === gainingParentId) ?? null)
      : null;

  const directDomainPreviewOf = props.directDomainPreview;
  const directDomain = useMemo<DirectDomainPreview | null>(
    () =>
      refusal !== undefined || gainingParentId === undefined ? null : (directDomainPreviewOf?.(gainingParentId) ?? null),
    [refusal, directDomainPreviewOf, gainingParentId],
  );
  /** 直轄領の名前。空なら既定の名前を使う。上位領域を選び直すと空に戻る。 */
  const [directDomainName, setDirectDomainName, directDomainInput] = useDirectDomainName(
    directDomain,
    carried === null
      ? undefined
      : { ownerId: mergeGainingParentId(carried.parentDecision), value: carried.directDomainNameOverride },
  );

  useHistoryToolInput(props.historyStore, () => {
    const changed = newParentName !== initial.newParentName || newParentKind !== initial.newParentKind || newPropertyName !== initial.newPropertyName ||
      directDomainInput.modified;
    if (!changed || props.historyTargets === undefined) return null;
    return {
      tool: TOOL_ID.EditMerge, targets: props.historyTargets,
      revision: JSON.stringify([newParentName, newParentKind, terminalTop, terminalParentId, newPropertyName, directDomainInput.revision, parentDecision, propertyChoice, inheritSourceId]),
      held: DRAFT_DISCARD_STRINGS.held(DRAFT_DISCARD_STRINGS.historyMerge, true, newPropertyName || newParentName || newParentKind || directDomainName),
    };
  });

  const confirm = useCallback(() => {
    if (!canConfirm || propertyDecision === null) return;
    // 欄が出ていないとき（置き場が末端地物でない）は値が空なので、前に入れた名前を渡さない。
    onConfirm(parentDecision, propertyDecision, directDomainNameOverrideOf(directDomainName));
  }, [canConfirm, parentDecision, propertyDecision, onConfirm, directDomainName]);

  return (
    <div className="merge-options-root" data-testid="merge-options-modal-root">
      <div
        className="merge-options-backdrop"
        data-testid="merge-options-backdrop"
        aria-hidden="true"
        onPointerDownCapture={(e) => {
          e.stopPropagation();
          keepFocusOnBackdropPress(e);
        }}
        onClickCapture={(e) => e.stopPropagation()}
      />
      <div
        className="merge-options-dialog"
        data-testid="merge-options-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={MERGE_OPTIONS_STRINGS.title}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <header className="merge-options-dialog__header">
          <h2 className="merge-options-dialog__title">{MERGE_OPTIONS_STRINGS.title}</h2>
        </header>
        <p className="merge-options-dialog__hint">{MERGE_OPTIONS_STRINGS.hint}</p>

        <fieldset className="merge-options-dialog__section" data-testid="merge-options-parent">
          <legend>{MERGE_OPTIONS_STRINGS.parentHeading}</legend>

          <label className="merge-options-dialog__choice">
            <input
              type="radio"
              name="merge-parent"
              data-testid="merge-parent-none"
              checked={parentChoice === PARENT_CHOICE.None}
              onChange={() => setParentChoice(PARENT_CHOICE.None)}
            />
            {MERGE_OPTIONS_STRINGS.parentNone}
          </label>

          <label className="merge-options-dialog__choice">
            <input
              type="radio"
              name="merge-parent"
              data-testid="merge-parent-existing"
              checked={parentChoice === PARENT_CHOICE.Existing}
              onChange={() => setParentChoice(PARENT_CHOICE.Existing)}
            />
            {MERGE_OPTIONS_STRINGS.parentExisting}
          </label>
          {parentChoice === PARENT_CHOICE.Existing && (
            <select
              className="merge-options-dialog__select"
              data-testid="merge-parent-existing-pick"
              aria-label={MERGE_OPTIONS_STRINGS.parentExistingPickLabel}
              title={parentCandidates.find((c) => c.featureId === existingParentId)?.displayName}
              value={existingParentId ?? ''}
              disabled={parentCandidates.length === 0}
              onChange={(e) => setExistingParentId(e.target.value as FeatureId)}
            >
              {parentCandidates.length === 0 ? (
                <option value="">{MERGE_OPTIONS_STRINGS.parentExistingEmpty}</option>
              ) : (
                parentCandidates.map((c) => (
                  <option key={c.featureId} value={c.featureId}>
                    {c.absent ? MERGE_OPTIONS_STRINGS.parentExistingAbsentOption(c.displayName, thisTime) : c.displayName}
                  </option>
                ))
              )}
            </select>
          )}

          <label className="merge-options-dialog__choice">
            <input
              type="radio"
              name="merge-parent"
              data-testid="merge-parent-create"
              checked={parentChoice === PARENT_CHOICE.Create}
              onChange={() => setParentChoice(PARENT_CHOICE.Create)}
            />
            {MERGE_OPTIONS_STRINGS.parentCreate}
          </label>
          {parentChoice === PARENT_CHOICE.Create && (
            <CreateParentFields
              prefix="merge"
              name={newParentName}
              kindLabel={newParentKind}
              top={terminalTop}
              onNameChange={setNewParentName}
              onKindChange={setNewParentKind}
              onTopChange={setTerminalTop}
              picker={
                <ParentTreePicker
                  {...props.parentTree}
                  thisTime={thisTime}
                  value={terminalParentId}
                  onChange={setTerminalParentId}
                  testIdPrefix="merge-create-terminal-pick"
                  label={REPARENT_STRINGS.parentExistingPickLabel}
                />
              }
            />
          )}
          {absentParent !== null && (
            <p className="merge-options-dialog__hint" data-testid="merge-parent-absent-notice">
              {REPARENT_STRINGS.previewAbsentDestination(absentParent.displayName, thisTime)}
            </p>
          )}
          {absenceNotice !== null && (
            <p className="merge-options-dialog__hint" data-testid="merge-parent-absence-notice">
              {absenceNotice}
            </p>
          )}

          {directDomain !== null && (
            <p className="merge-options-dialog__hint" data-testid="merge-direct-domain-notice">
              {directDomainPreviewLine(directDomain, directDomainName, thisTime)}
            </p>
          )}
          {/* B1303: 表示だけの行。同文の別地物が並んでも位置で区別する。 */}
          {emptiedLines.map((line, i) => (
            <p key={i} className="merge-options-dialog__hint" data-testid="merge-emptied-notice">
              {line}
            </p>
          ))}
        </fieldset>

        {/* 直轄領の名前の欄。 */}
        {directDomain !== null && (
          <DirectDomainNameField
            thisTime={thisTime}
            preview={directDomain}
            value={directDomainName}
            onChange={setDirectDomainName}
            classNames={{
              section: 'merge-options-dialog__section',
              note: 'merge-options-dialog__hint',
              text: 'merge-options-dialog__text',
            }}
            testIds={{ section: 'merge-direct-domain', input: 'merge-direct-domain-name' }}
          />
        )}

        <fieldset
          className="merge-options-dialog__section"
          data-testid="merge-options-property"
        >
          <legend>{MERGE_OPTIONS_STRINGS.propertyHeading}</legend>

          <label className="merge-options-dialog__choice">
            <input
              type="radio"
              name="merge-property"
              data-testid="merge-property-inherit"
              checked={propertyChoice === PROPERTY_CHOICE.Inherit}
              onChange={() => setPropertyChoice(PROPERTY_CHOICE.Inherit)}
            />
            {MERGE_OPTIONS_STRINGS.propertyInherit}
          </label>
          {propertyChoice === PROPERTY_CHOICE.Inherit && (
            <select
              className="merge-options-dialog__select"
              data-testid="merge-property-inherit-pick"
              aria-label={MERGE_OPTIONS_STRINGS.propertyInheritPickLabel}
              title={propertyCandidates.find((c) => c.featureId === inheritSourceId)?.displayName}
              value={inheritSourceId ?? ''}
              onChange={(e) => setInheritSourceId(e.target.value as FeatureId)}
            >
              {propertyCandidates.map((c) => (
                <option key={c.featureId} value={c.featureId}>
                  {c.displayName}
                </option>
              ))}
            </select>
          )}

          <label className="merge-options-dialog__choice">
            <input
              type="radio"
              name="merge-property"
              data-testid="merge-property-new"
              checked={propertyChoice === PROPERTY_CHOICE.New}
              onChange={() => setPropertyChoice(PROPERTY_CHOICE.New)}
            />
            {MERGE_OPTIONS_STRINGS.propertyNew}
          </label>
          {propertyChoice === PROPERTY_CHOICE.New && (
            <input
              type="text"
              className="merge-options-dialog__text"
              data-testid="merge-property-new-name"
              aria-label={MERGE_OPTIONS_STRINGS.propertyNewNameLabel}
              placeholder={MERGE_OPTIONS_STRINGS.propertyNewNameLabel}
              value={newPropertyName}
              onChange={(e) => setNewPropertyName(e.target.value)}
            />
          )}
        </fieldset>

        {props.absenceChoice !== undefined && props.absenceChoice.lines.length > 0 && (
          <AbsenceCrossingChoice
            {...props.absenceChoice}
            text={{
              heading: MERGE_OPTIONS_STRINGS.absenceCrossingHeading,
              stop: MERGE_OPTIONS_STRINGS.absenceCrossingStop,
              carry: MERGE_OPTIONS_STRINGS.absenceCrossingCarry,
            }}
            classNames={{
              section: 'merge-options-dialog__section',
              note: 'merge-options-dialog__hint',
              choice: 'merge-options-dialog__choice',
            }}
            testIdPrefix="merge"
          />
        )}

        {props.endChildrenChoice !== undefined && props.endChildrenChoice.lines.length > 0 && (
          <ChoiceFieldset
            {...props.endChildrenChoice}
            heading={PROPERTY_STRINGS.endChildrenHeading}
            options={[
              { value: END_CHILDREN_CHOICE.Keep, label: PROPERTY_STRINGS.endChildrenKeep, testId: 'merge-end-children-keep' },
              { value: END_CHILDREN_CHOICE.Together, label: PROPERTY_STRINGS.endChildrenTogether, testId: 'merge-end-children-together' },
            ]}
            classNames={{
              section: 'merge-options-dialog__section',
              note: 'merge-options-dialog__hint',
              choice: 'merge-options-dialog__choice',
            }}
            testId="merge-end-children"
          />
        )}

        {/* --- 結果地物が引き継ぐ変化。無ければ出さない。 ---------- */}
        {inheritedLines.length > 0 && (
          <fieldset className="merge-options-dialog__section" data-testid="merge-options-inherited">
            <legend>{MERGE_OPTIONS_STRINGS.inheritedHeading}</legend>
            {inheritedLines.map((line, i) => (
              <p key={i} className="merge-options-dialog__hint" data-testid="merge-inherited-line">
                {line}
              </p>
            ))}
            {laterAnchorLines.length === 0 && laterEnding}
          </fieldset>
        )}

        {/* --- 結合で消える地物の後の年の錨。後の年の錨が無ければ出さない。 ---------- */}
        {laterAnchorLines.length > 0 && (
          <fieldset
            className="merge-options-dialog__section"
            data-testid="merge-options-later-anchors"
          >
            <legend>{MERGE_OPTIONS_STRINGS.laterAnchorsHeading}</legend>
            {laterAnchorLines.map((line, i) => (
              <p key={i} className="merge-options-dialog__hint" data-testid="merge-later-anchors-line">
                {line}
              </p>
            ))}
            {laterEnding}
          </fieldset>
        )}

        {/* 結合できない理由。所属変更のダイアログと同じく、本文の下、ボタンの上に出す。 */}
        {refusal !== undefined && (
          <p className="merge-options-dialog__message" role="alert" data-testid="merge-options-refusal">
            {refusal}
          </p>
        )}

        <footer className="merge-options-dialog__footer">
          <button
            type="button"
            className="merge-options-dialog__cancel"
            data-testid="merge-options-cancel"
            onClick={() => onCancel()}
          >
            {MERGE_OPTIONS_STRINGS.cancel}
          </button>
          <button
            type="button"
            className="merge-options-dialog__confirm"
            data-testid="merge-options-confirm"
            disabled={!canConfirm}
            onClick={() => confirm()}
          >
            {MERGE_OPTIONS_STRINGS.confirm}
          </button>
        </footer>
      </div>
    </div>
  );
}

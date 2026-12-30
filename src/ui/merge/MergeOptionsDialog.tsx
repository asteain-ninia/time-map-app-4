// U30 — 結合オプションダイアログ (FR-52: 上位領域・属性継承元の選択, 教訓 5.14 / 5.19).
//
// Shown at the Choosing step (after ≥2 valid merge targets are picked and 確定 is
// pressed). It lets the user choose, BEFORE the merge proposal is built:
//   (1) the result's 上位領域 (parent): 親なし (最上位) / 既存の上位領域から選ぶ /
//       新規上位領域を作成する — populated by `allowedMergeParentCandidates` (FR-52 親候補);
//   (2) the プロパティ inheritance source: 結合対象のいずれかを引き継ぐ (per
//       `propertyInheritCandidates`) / 新規入力 (`propertyNew`).
// 結合で消える地物に後の年の錨があるときは、その一覧と、結合した年で終わることを言う 1 文を出す（B218。
// `merge-later-anchors-notice.ts`）。
// 結果地物の上位領域に形を持つ末端地物を選ぶと、確定はそれを集約地物 ＋ 直轄領に作り替える（B249）ので、所属変更の
// 板と同じ文でそう予告し、所属変更の板と同じ「分け残し（直轄領）の名前」の欄を出す（`directDomainPreview`。ホストが
// 渡す。欄と文は `ui/reparent/DirectDomainNameField.tsx` の 1 か所。所有者の答え 2026-12-10）。
// 結合対象が途中で存在しなくなって再び存在するなら、再び存在する年からの扱いの選択を出す（B389・B558。所属変更の確認と
// 同じ欄 `ui/reparent/AbsenceCrossingChoice.tsx`）。値は、ほかの予告も選択で変わるのでホストが持つ。
// 結合対象が下位領域ごと終わる予定なら、下位領域を残すか、予定どおり終わらせるかの選択を出す（B730）。
// On 確定 it assembles the chosen {@link ParentDecision} + {@link PropertyDecision} and
// hands them back; the seeded defaults (親なし + inherit-first) reproduce the prior
// hardcoded behaviour so a plain 確定 still merges (FR-52 既定値).
//
// Before this dialog the UI hardcoded parentNone + propertyInherit(first) and NEVER
// called the candidate functions — the parentCreate / parentExisting / propertyNew
// variants were structurally unreachable from the UI (the FR-52 wiring-gap this closes).
//
// INPUT-LAYER DESIGN (教訓 5.14, mirrors InheritorModal / ConflictResolutionModal): a
// full-surface BACKDROP UNDER the dialog captures pointer events so背面 (map / merge
// target picking) cannot be operated while the dialog is open; the dialog sits ABOVE it
// and its controls receive input directly. The dialog is focused on mount; Esc cancels.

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
import type { TimePoint } from '../../domain/time/time-point';

import type { DirectDomainPreview } from '../../domain/affiliation/preview';
import { AbsenceCrossingChoice, type AbsenceCrossingChoiceProps } from '../reparent/AbsenceCrossingChoice';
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
import { formatThisTime, monthDayLabel } from '../timeline/time-display';

import { MERGE_OPTIONS_STRINGS } from './strings';
import type { MergeCarriedChoice } from './useMergeTool';

/** The three parent choices the dialog offers (FR-52, 3 択). */
const PARENT_CHOICE = {
  None: 'none',
  Existing: 'existing',
  Create: 'create',
} as const;
type ParentChoice = (typeof PARENT_CHOICE)[keyof typeof PARENT_CHOICE];

/** The two property choices the dialog offers (FR-52, 2 択). */
const PROPERTY_CHOICE = {
  Inherit: 'inherit',
  New: 'new',
} as const;
type PropertyChoice = (typeof PROPERTY_CHOICE)[keyof typeof PROPERTY_CHOICE];

export interface MergeOptionsDialogProps {
  /** 結合の時点（予告の文が指す）。 */
  readonly at: TimePoint;
  /**
   * 親候補 (allowedMergeParentCandidates). The「既存から選ぶ」picker renders over these. その年に存在しない集約地物
   * （`absent`）は、選択肢に添え書きを付け、選ぶと「確定するとこの年から存在する」と予告する（問 2 の段 Q2-11a）。
   */
  readonly parentCandidates: readonly MergeParentCandidate[];
  /** プロパティ引き継ぎ元候補 (propertyInheritCandidates). The first is the seeded default. */
  readonly propertyCandidates: readonly MergeCandidate[];
  /**
   * Build a「新規プロパティ」decision from a name only (the host seeds color/period). Keeps
   * this dialog presentational over the domain decision types.
   */
  readonly buildNewProperties: (name: string) => PropertyDecision;
  /** Apply the chosen decisions + run the merge (the COMPLETE trigger, 教訓 5.7). */
  readonly onConfirm: (
    parentDecision: ParentDecision,
    propertyDecision: PropertyDecision,
    options: { readonly directDomainNameOverride?: string },
  ) => void;
  /**
   * 選んだ上位領域が後の年に居なくなるときの予告の文（B146）。居なくならなければ null。
   * 年の計算は確定と同じ（ホストが渡す）。
   */
  readonly parentAbsenceNotice?: (parentId: FeatureId) => string | null;
  /**
   * 結ぶ対象を失って下位領域を全て失い、自動で消える上位領域と、それが再び現れる年の予告の文（所属変更の板と
   * 同じ 2 文）。引数は結果の地物を下位領域に得る既にある地物（`mergeGainingParentId`）。年の計算は確定と同じ
   * （ホストが渡す）。
   */
  readonly emptiedNotice?: (gainingParentId: FeatureId | undefined) => readonly string[];
  /**
   * 結果地物を下位領域に得る既にある地物（`mergeGainingParentId`）が形を持つ末端地物なら、確定がそれを集約地物と
   * 直轄領に作り替える見込み（B249。所属変更の板と同じ `previewDirectDomain`）。作り替えないなら null。ホストが渡す。
   * null でなければ、予告の文と直轄領の名前の欄を出す。
   */
  readonly directDomainPreview?: (gainingParentId: FeatureId) => DirectDomainPreview | null;
  /**
   * 結合できないと分かっているときのメッセージ（`mergeLaterNotice`。結合できるなら無い）。あれば［結合を実行］を
   * 押せず、確定後の動作を説明する文と直轄領の名前の欄は表示しない。
   */
  readonly refusal?: string | undefined;
  /** 結果地物が引き継ぐ変化の行（`mergeLaterNotice`）。空なら欄ごと出さない。 */
  readonly inheritedLines?: readonly string[];
  /**
   * 結合で消える地物の後の年の錨の一覧の行（B218。`mergeLaterNotice`）。空なら欄ごと出さない。
   */
  readonly laterAnchorLines?: readonly string[];
  /** 存在しない期間の後の扱いの選択。`lines` が空（その期間が無い）か、渡さなければ、欄を出さない。 */
  readonly absenceChoice?: Pick<AbsenceCrossingChoiceProps, 'lines' | 'value' | 'onChange'>;
  /** 下位領域ごと終わる予定の結合対象の、下位領域の扱いの選択。`lines` が空か、渡さなければ、欄を出さない。 */
  readonly endChildrenChoice?: Pick<ChoiceFieldsetProps<EndChildrenChoice>, 'lines' | 'value' | 'onChange'>;
  /** 重なりの解決をやめて戻ったとき、前に確定した選択を入れ直す（B491）。無ければ既定のまま。 */
  readonly carried?: MergeCarriedChoice | null;
  /** Close the dialog without merging (Esc / cancel button) → back to selecting. */
  readonly onCancel: () => void;
}

/** ダイアログを開いたときの欄の中身。持ち越した選択が、いまの候補に居ない地物を指していたら既定に戻す。 */
function initialChoicesOf(
  carried: MergeCarriedChoice | null,
  parentCandidates: readonly MergeParentCandidate[],
  propertyCandidates: readonly MergeCandidate[],
): {
  readonly parentChoice: ParentChoice;
  readonly existingParentId: FeatureId | null;
  readonly newParentName: string;
  readonly propertyChoice: PropertyChoice;
  readonly inheritSourceId: FeatureId | null;
  readonly newPropertyName: string;
} {
  const parent = carried?.parentDecision;
  const property = carried?.propertyDecision;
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
    propertyChoice: property?.kind === PROPERTY_DECISION.New ? PROPERTY_CHOICE.New : PROPERTY_CHOICE.Inherit,
    inheritSourceId: sourceId ?? propertyCandidates[0]?.featureId ?? null,
    newPropertyName: property?.kind === PROPERTY_DECISION.New ? property.properties.attributes.name : '',
  };
}

export function MergeOptionsDialog(props: MergeOptionsDialogProps): JSX.Element {
  const { parentCandidates, propertyCandidates, buildNewProperties, onConfirm, onCancel } =
    props;
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // Seeded defaults (FR-52 既定値): 親なし + 引き継ぎ (first target) — the prior behaviour.
  // 重なりの解決をやめて戻ってきたときは、前に確定した選択（B491）。
  const carried = props.carried ?? null;
  const [initial] = useState(() => initialChoicesOf(carried, parentCandidates, propertyCandidates));
  const [parentChoice, setParentChoice] = useState<ParentChoice>(initial.parentChoice);
  const [existingParentId, setExistingParentId] = useState<FeatureId | null>(initial.existingParentId);
  const [newParentName, setNewParentName] = useState<string>(initial.newParentName);

  const [propertyChoice, setPropertyChoice] = useState<PropertyChoice>(initial.propertyChoice);
  const [inheritSourceId, setInheritSourceId] = useState<FeatureId | null>(initial.inheritSourceId);
  const [newPropertyName, setNewPropertyName] = useState<string>(initial.newPropertyName);

  const thisTime = formatThisTime(props.at);
  const refusal = props.refusal;
  const inheritedLines = props.inheritedLines ?? [];
  const laterAnchorLines = props.laterAnchorLines ?? [];
  // 消える地物が結合した年で終了することを知らせる 1 文。下の 2 つの欄のうち、後ろに出るほうに 1
  // 回だけ表示する。
  const laterEnding = (
    <p className="merge-options-dialog__hint" data-testid="merge-later-anchors-ending">
      {MERGE_OPTIONS_STRINGS.laterAnchorsEnding(monthDayLabel(props.at))}
    </p>
  );

  // Esc cancels and Tab / Shift+Tab cycle inside the dialog (背面へ抜けない) — the
  // shared trap (教訓 5.13 / 5.14), same as the other 5 modals.
  const onKeyDown = useModalKeydown(dialogRef, onCancel);
  // 焦点が画面の外（body）へ落ちたままにしない（範囲8・止める指摘）。
  useKeepFocusInModal(dialogRef);

  // Focus the dialog on mount so Esc / Tab are captured (教訓 5.14).
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  // The chosen ParentDecision (memoized for the confirm handler).
  const parentDecision = useMemo<ParentDecision>(() => {
    switch (parentChoice) {
      case PARENT_CHOICE.Existing:
        return existingParentId !== null ? parentExisting(existingParentId) : parentNone;
      case PARENT_CHOICE.Create:
        return parentCreateWithTerminal(
          { name: newParentName },
          { kind: CREATE_TERMINAL.NewTop },
        );
      case PARENT_CHOICE.None:
        return parentNone;
    }
  }, [parentChoice, existingParentId, newParentName]);

  const propertyDecision = useMemo<PropertyDecision | null>(() => {
    if (propertyChoice === PROPERTY_CHOICE.New) {
      return buildNewProperties(newPropertyName);
    }
    return inheritSourceId !== null ? propertyInherit(inheritSourceId) : null;
  }, [propertyChoice, inheritSourceId, newPropertyName, buildNewProperties]);

  // Confirm is blocked when the merge is known to be refused ({@link refusal}), or when a
  // chosen mode is missing its required input: an 既存 parent with no candidate selected,
  // a 新規 parent with a blank name, or an 引き継ぎ with no source.
  const canConfirm = useMemo<boolean>(() => {
    if (refusal !== undefined) return false;
    if (parentChoice === PARENT_CHOICE.Existing && existingParentId === null) return false;
    if (parentChoice === PARENT_CHOICE.Create && newParentName.trim() === '') return false;
    if (propertyDecision === null) return false;
    return true;
  }, [refusal, parentChoice, existingParentId, newParentName, propertyDecision]);

  const absenceNotice =
    refusal === undefined && parentChoice === PARENT_CHOICE.Existing && existingParentId !== null
      ? (props.parentAbsenceNotice?.(existingParentId) ?? null)
      : null;

  // ルートをたどる計算なので、新しく作る上位領域の名前を入力するたびには再計算しない（得る地物が
  // 変わったときだけ再計算する）。
  const gainingParentId = mergeGainingParentId(parentDecision);
  const emptiedNotice = props.emptiedNotice;
  const emptiedLines = useMemo<readonly string[]>(
    () => (refusal === undefined ? (emptiedNotice?.(gainingParentId) ?? []) : []),
    [refusal, emptiedNotice, gainingParentId],
  );

  /** 選んだ置き場がその年に存在しない集約地物なら、その候補（確定すると、合体した年から存在する）。 */
  const absentParent =
    refusal === undefined && parentChoice === PARENT_CHOICE.Existing
      ? (parentCandidates.find((c) => c.absent && c.featureId === existingParentId) ?? null)
      : null;

  const directDomainPreviewOf = props.directDomainPreview;
  const directDomain = useMemo<DirectDomainPreview | null>(
    () =>
      refusal !== undefined || gainingParentId === undefined ? null : (directDomainPreviewOf?.(gainingParentId) ?? null),
    [refusal, directDomainPreviewOf, gainingParentId],
  );
  /** 分け残しの名前の上書き（空＝既定の名前を使う。所属変更の板と同じ。置き場を選び直すと空に戻る）。 */
  const [directDomainName, setDirectDomainName] = useDirectDomainName(
    directDomain,
    carried === null
      ? undefined
      : { ownerId: mergeGainingParentId(carried.parentDecision), value: carried.directDomainNameOverride },
  );

  const confirm = useCallback(() => {
    if (!canConfirm || propertyDecision === null) return;
    // 欄が出ていないとき（置き場が末端地物でない）は値が空なので、前に入れた名前を渡さない。
    onConfirm(parentDecision, propertyDecision, directDomainNameOverrideOf(directDomainName));
  }, [canConfirm, parentDecision, propertyDecision, onConfirm, directDomainName]);

  return (
    <div className="merge-options-root" data-testid="merge-options-modal-root">
      {/* Backdrop captures input so背面 cannot be operated (教訓 5.14). */}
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

        {/* --- 上位領域 (parent) — the FR-52 3 択 ----------------------------- */}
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
          {absentParent !== null && (
            <p className="merge-options-dialog__hint" data-testid="merge-parent-absent-notice">
              {REPARENT_STRINGS.previewAbsentDestination(absentParent.displayName, thisTime)}
            </p>
          )}
          {parentChoice === PARENT_CHOICE.Existing && absenceNotice !== null && (
            <p className="merge-options-dialog__hint" data-testid="merge-parent-absence-notice">
              {absenceNotice}
            </p>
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
            <input
              type="text"
              className="merge-options-dialog__text"
              data-testid="merge-parent-create-name"
              aria-label={MERGE_OPTIONS_STRINGS.parentCreateNameLabel}
              placeholder={MERGE_OPTIONS_STRINGS.parentCreateNameLabel}
              value={newParentName}
              onChange={(e) => setNewParentName(e.target.value)}
            />
          )}
          {directDomain !== null && (
            <p className="merge-options-dialog__hint" data-testid="merge-direct-domain-notice">
              {directDomainPreviewLine(directDomain, directDomainName, thisTime)}
            </p>
          )}
          {emptiedLines.map((line) => (
            <p key={line} className="merge-options-dialog__hint" data-testid="merge-emptied-notice">
              {line}
            </p>
          ))}
        </fieldset>

        {/* 分け残し（直轄領）の名前 — 確定前に上書きできる（G-4 / FR-37 must。所属変更の板と同じ欄）。 */}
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

        {/* --- プロパティ (property) — the FR-52 2 択 ------------------------- */}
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
            {inheritedLines.map((line) => (
              <p key={line} className="merge-options-dialog__hint" data-testid="merge-inherited-line">
                {line}
              </p>
            ))}
            {laterAnchorLines.length === 0 && laterEnding}
          </fieldset>
        )}

        {/* --- 結合で消える地物の後の年の錨（B218）。後の年の錨が無ければ出さない。 ---------- */}
        {laterAnchorLines.length > 0 && (
          <fieldset
            className="merge-options-dialog__section"
            data-testid="merge-options-later-anchors"
          >
            <legend>{MERGE_OPTIONS_STRINGS.laterAnchorsHeading}</legend>
            {laterAnchorLines.map((line) => (
              <p key={line} className="merge-options-dialog__hint" data-testid="merge-later-anchors-line">
                {line}
              </p>
            ))}
            {laterEnding}
          </fieldset>
        )}

        {/* 結合できない理由（所属変更の板と同じく、板の本文の下、ボタンの上）。 */}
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

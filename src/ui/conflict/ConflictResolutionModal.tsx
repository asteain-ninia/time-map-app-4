// 重なりの解決の画面。重なりの一覧と、どちらを残すかの選択、小さい地図、使い方を出す。
//
// 背景の層がポインターの入力を全部受け、後ろの地図とツールを操作させない。画面はその上にあり、
// フォーカスも外へ出ない。Esc でキャンセルする。選んだ内容は `useConflictResolution` が持つ。

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { keepFocusOnBackdropPress, useKeepFocusInModal, useModalKeydown } from '../a11y/index';
import { createGeoParams } from '../../domain/geo/geo-params';
import type { FeatureId } from '../../domain/ids';
import type {
  Conflict,
  ConflictsPendingResult,
  ProcessResult,
} from '../../domain/consistency/index';

import {
  type ApplyResolutionsWithProgress,
  MODAL_PHASE,
  useConflictResolution,
} from './useConflictResolution';
import { PREVIEW_COLORS, buildThinOverlapView, type ConflictShapes } from './preview';
import { participantTags, type ParticipantTags } from './participant-color';
import { GuidePanel } from '../shell/GuidePanel';
import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';
import { processProgressText } from '../shell/process-progress';
import { MinimapPreview } from './MinimapPreview';
import { ThinOverlapNote } from './ThinOverlapNote';
import type { ThinOverlapView } from './thin-overlap';
import { ROW_STATE, type ResolutionDrafts, type RowState } from './model';
import {
  ACTION_STRINGS,
  CONFLICT_ROW_TEXT,
  CONFLICT_STRINGS,
  GUIDE_STRINGS,
  POLICY_STRINGS,
  PREVIEW_STRINGS,
  VANISH_STRINGS,
} from './strings';

/**
 * 重なり合う 2 つの形を取得する関数。`trialState` は、その重なりを検出した時点の途中の状態。元の
 * ルートから取得すると、2 回目以降の重なりで、削られる前の形が表示される。
 */
export type ConflictShapesLookup<S> = (conflict: Conflict, trialState: S) => ConflictShapes;

export interface ConflictResolutionModalProps<S> {
  /** この画面を開いた、確定の結果。 */
  readonly pending: ConflictsPendingResult<S>;
  readonly initialDrafts?: ResolutionDrafts | undefined;
  readonly repair?: boolean | undefined;
  /** 選んだ残し方をまとめて使い、もう一度調べる関数。 */
  readonly applyResolutionsWithProgress: ApplyResolutionsWithProgress<S>;
  readonly captureCurrent?: (() => () => boolean) | undefined;
  /** 小さい地図に出す 2 件の形を引く関数。 */
  readonly shapesFor: ConflictShapesLookup<S>;
  /** 使い方を最初に出すか（アプリ全体の設定）。 */
  readonly showGuide: boolean;
  /** 使い方を次から出さない、と記録する。 */
  readonly onSuppressGuide?: (() => void) | undefined;
  /** キャンセルした。止まっていた編集は記録しない。 */
  readonly onCancel?: (() => void) | undefined;
  /**
   * 記録する前に表示する文（無ければ空）。あれば確認を重ねて表示し、［適用］を押したときだけ
   * `onCommitted` を呼ぶ。
   */
  readonly noticeBeforeCommit?: ((result: ProcessResult<S>) => readonly string[]) | undefined;
  /** 記録の前の確認が出ている間、キーボードの持ち主を登録する。 */
  readonly onNoticeModalChange?: ((open: boolean) => void) | undefined;
  /** 確定した。`answered` は、答えた全部の組。 */
  readonly onCommitted?: ((result: ProcessResult<S>, answered: readonly Conflict[]) => void) | undefined;
  /**
   * 地図で塗っている色。名前の無い面どうしは呼び名が同じになるので、色で見分けられるようにする。
   * 無ければ、色見本を出さない。
   */
  readonly colorFor?:
    | ((conflict: Conflict, featureId: FeatureId, trialState: S) => string | undefined)
    | undefined;
  readonly devicePixelRatio?: number | undefined;
  /**
   * 見えない細さの重なりの幅を長さで表し、本体の地図を上限まで拡大しても見えないかを
   * 判定するための、プロジェクトの設定。
   */
  readonly mapSettings: ConflictMapSettings;
  /**
   * 追加ツールで描いている面。この面が相手の頂点を飛ばして結んだために細く重なっているときだけ、
   * 描き直し方を案内する。
   */
  readonly drawnFeatureId?: FeatureId | undefined;
}

/** 重なりの幅の説明に使う、プロジェクトの設定の項目。 */
export interface ConflictMapSettings {
  readonly equatorLengthKm: number;
  readonly flattening: number;
  /** 本体の地図の倍率の上限（1 度あたりの CSS px）。 */
  readonly zoomMax: number;
}

/** 下見の幅と高さ（CSS px）。 */
const PREVIEW_PX = 220;
/** 細い重なりの拡大図の幅（CSS px）。説明の枠の内側に収まる幅。 */
const THIN_FIGURE_PX = 200;

export function ConflictResolutionModal<S>(
  props: ConflictResolutionModalProps<S>,
): JSX.Element {
  const {
    pending,
    applyResolutionsWithProgress,
    shapesFor,
    showGuide,
    onSuppressGuide,
    onCancel,
    onCommitted,
    colorFor,
  } = props;

  const resolution = useConflictResolution<S>({
    pending,
    initialDrafts: props.initialDrafts,
    allowRetryAlternatives: !props.repair,
    applyResolutionsWithProgress,
    captureCurrent: props.captureCurrent,
    noticeBeforeCommit: props.noticeBeforeCommit,
    onCancel,
    onCommitted,
  });
  const { conflicts, trialState, drafts, listVM, phase, rejectionMessage, retrySuggestion, canApply, busy, progress } =
    resolution;

  // 小さい地図に出す重なり。最初は先頭。一覧が入れ替わったら、選び直す。
  const [focusedId, setFocusedId] = useState<string | null>(
    conflicts[0]?.id ?? null,
  );
  useEffect(() => {
    if (focusedId === null || !conflicts.some((c) => c.id === focusedId)) {
      setFocusedId(conflicts[0]?.id ?? null);
    }
  }, [conflicts, focusedId]);

  const [guideOpen, setGuideOpen] = useState(showGuide);

  const dialogRef = useRef<HTMLDivElement | null>(null);

  const cancel = useCallback(() => resolution.cancel(), [resolution]);
  const onKeyDown = useModalKeydown(dialogRef, cancel);

  // 開いたときと、押したボタンが消えたときに、フォーカスを画面へ移す。
  useKeepFocusInModal(dialogRef);

  // 一覧を入れ替えた時だけ、各行が参照する重なりと色の読み口を更新する。
  const conflictById = useMemo(() => new Map(conflicts.map((c) => [c.id, c])), [conflicts]);
  const lookupColor = useMemo(() => colorFor === undefined
    ? undefined
    : (conflict: Conflict, featureId: FeatureId) => colorFor(conflict, featureId, trialState),
    [colorFor, trialState],
  );
  const focusedConflict = conflicts.find((c) => c.id === focusedId) ?? null;
  const focusedShapes = useMemo(
    () => focusedConflict === null ? null : shapesFor(focusedConflict, trialState),
    [focusedConflict, trialState, shapesFor],
  );
  const focusedTags = useMemo(
    () => focusedConflict === null ? undefined : tagsFor(focusedConflict, lookupColor),
    [focusedConflict, lookupColor],
  );
  const hasFocusedTags = focusedTags !== undefined;
  // 見えない細さの重なりなら、その説明。選んでいる 1 件だけを測る。
  const { mapSettings, drawnFeatureId } = props;
  const thinView = useMemo(
    () =>
      focusedConflict === null || focusedShapes === null
        ? null
        : buildThinOverlapView(focusedConflict, focusedShapes, {
            viewport: { widthCss: PREVIEW_PX, heightCss: PREVIEW_PX, devicePixelRatio: 1 },
            figureWidthPx: THIN_FIGURE_PX,
            geoParams: createGeoParams(mapSettings.equatorLengthKm, mapSettings.flattening),
            mapMaxZoom: mapSettings.zoomMax,
            drawnFeatureId,
            withTags: hasFocusedTags,
          }),
    [focusedConflict, focusedShapes, mapSettings, drawnFeatureId, hasFocusedTags],
  );

  return (
    <div className="conflict-modal-root" data-testid="conflict-modal-root">
      {/* 後ろの地図とツールを操作させない。 */}
      <div
        className="conflict-backdrop"
        data-testid="conflict-backdrop"
        aria-hidden="true"
        onPointerDownCapture={(e) => {
          e.stopPropagation();
          keepFocusOnBackdropPress(e);
        }}
        onClickCapture={(e) => e.stopPropagation()}
      />

      <div
        className="conflict-dialog"
        data-testid="conflict-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={CONFLICT_STRINGS.title}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        {/* 見出しから本文までが縦に流れる。［適用］［キャンセル］は外に置き、低いウィンドウでも
           押せるようにする。 */}
        <div className="conflict-dialog__scroll" data-testid="conflict-dialog-scroll">
        <header className="conflict-dialog__header">
          <h2 className="conflict-dialog__title">{CONFLICT_STRINGS.title}</h2>
        </header>

        <p className="conflict-dialog__paused" data-testid="conflict-paused-banner">
          {props.repair === true ? CONFLICT_STRINGS.repairBanner : CONFLICT_STRINGS.pausedBanner}
        </p>
        {/* 冒頭の文の言い換え。冒頭の文そのものは変えずに添える。 */}
        <p className="conflict-dialog__paraphrase" data-testid="conflict-paraphrase">
          {CONFLICT_STRINGS.pausedBannerParaphrase}
        </p>

        {guideOpen && (
          <GuidePanel
            content={GUIDE_STRINGS}
            className="conflict-guide"
            testId="conflict-guide"
            onClose={() => setGuideOpen(false)}
            onSuppress={onSuppressGuide}
          />
        )}
        {!guideOpen && (
          <button
            type="button"
            className="conflict-guide__reshow"
            data-testid="conflict-guide-reshow"
            onClick={() => setGuideOpen(true)}
          >
            {GUIDE_STRINGS.reshow}
          </button>
        )}

        {/* 確定を断られたときの文。選び直すボタンも付け、ここで行き止まりにしない。 */}
        {phase === MODAL_PHASE.Rejected && rejectionMessage !== null && (
          <div
            className="conflict-dialog__error"
            role="alert"
            data-testid="conflict-rejection"
          >
            <p className="conflict-dialog__error-message">{rejectionMessage}</p>
            <button
              type="button"
              className="conflict-dialog__retry"
              data-testid="conflict-retry"
              onClick={() => resolution.resetToResolving()}
            >
              {ACTION_STRINGS.retry}
            </button>
            {retrySuggestion !== null && (
              <>
                {/* 断られた後の次の手。どの行が変わるかを、置く前に言う。 */}
                <p data-testid="conflict-retry-guide">
                  {retrySuggestion.drafts === null
                    ? ACTION_STRINGS.retryNone(2 ** conflicts.length)
                    : ACTION_STRINGS.retryNext(
                        conflicts.filter((c) => retrySuggestion.changed.includes(c.id)).map(rowNameOf),
                      )}
                </p>
                {retrySuggestion.drafts !== null && (
                  <button
                    type="button"
                    className="conflict-dialog__retry"
                    data-testid="conflict-retry-untried"
                    onClick={resolution.chooseUntried}
                  >
                    {ACTION_STRINGS.retryUntried}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        <div className="conflict-dialog__body">
          <section className="conflict-list" aria-label={CONFLICT_STRINGS.listHeading}>
            <div className="conflict-list__heading">
              <h3>{CONFLICT_STRINGS.listHeading}</h3>
              <span data-testid="conflict-remaining">
                {CONFLICT_STRINGS.remainingPrefix}
                {listVM.unresolvedCount}
                {CONFLICT_STRINGS.remainingSuffix}
              </span>
            </div>
            <ul className="conflict-list__rows" data-testid="conflict-rows">
              {listVM.rows.map((row) => (
                <ConflictRow
                  key={row.conflictId}
                  conflict={conflictById.get(row.conflictId)!}
                  timeLabel={row.timeLabel}
                  kindLabel={row.kindLabel}
                  state={row.state}
                  isFocused={row.conflictId === focusedId}
                  thinView={row.conflictId === focusedId ? thinView : null}
                  lookupColor={lookupColor}
                  priorityFeatureId={drafts.get(row.conflictId)}
                  suggestedChange={resolution.suggestedChanges.has(row.conflictId)}
                  repair={props.repair === true}
                  busy={busy}
                  onFocus={setFocusedId}
                  onChoose={resolution.choosePriority}
                />
              ))}
            </ul>
          </section>

          <section className="conflict-preview" aria-label={PREVIEW_STRINGS.ariaLabel}>
            {focusedConflict !== null && focusedShapes !== null ? (
              <>
                <MinimapPreview
                  conflict={focusedConflict}
                  shapes={focusedShapes}
                  priorityFeatureId={drafts.get(focusedConflict.id)}
                  tags={focusedTags}
                  widthPx={PREVIEW_PX}
                  heightPx={PREVIEW_PX}
                  devicePixelRatio={props.devicePixelRatio}
                />
                {/* 凡例。色は、小さい地図と同じ `PREVIEW_COLORS`。残す側を選ぶ前は両方を灰色で
                   描くので、その間だけ灰色の行も出す。 */}
                <ul className="conflict-preview__legend" data-testid="conflict-legend">
                  {drafts.get(focusedConflict.id) === undefined && (
                    <LegendItem role="neutral" color={PREVIEW_COLORS.neutral}>
                      {PREVIEW_STRINGS.legendNeutral}
                    </LegendItem>
                  )}
                  <LegendItem role="priority" color={PREVIEW_COLORS.priority}>
                    {PREVIEW_STRINGS.legendPriority}
                  </LegendItem>
                  <LegendItem role="remaining" color={PREVIEW_COLORS.remaining}>
                    {PREVIEW_STRINGS.legendRemaining}
                  </LegendItem>
                  <LegendItem role="overlap" color={PREVIEW_COLORS.overlap}>
                    {PREVIEW_STRINGS.legendOverlap}
                  </LegendItem>
                </ul>
                {drafts.get(focusedConflict.id) === undefined && (
                  <p className="conflict-preview__hint">{PREVIEW_STRINGS.chooseFirst}</p>
                )}
              </>
            ) : null}
          </section>
        </div>
        </div>

        <footer className="conflict-dialog__footer">
          <span
            className="conflict-dialog__status"
            data-testid="conflict-apply-status"
          >
            {progress !== null
              ? <span role="status" data-testid="conflict-progress">{processProgressText(progress)}</span>
              : busy || canApply ? CONFLICT_STRINGS.allResolved : ACTION_STRINGS.applyDisabledHint}
          </span>
          <div className="conflict-dialog__actions">
            <button
              type="button"
              className="conflict-dialog__cancel"
              data-testid="conflict-cancel"
              onClick={() => resolution.cancel()}
            >
              {ACTION_STRINGS.cancel}
            </button>
            <button
              type="button"
              className="conflict-dialog__apply"
              data-testid="conflict-apply"
              disabled={!canApply}
              aria-busy={busy}
              title={canApply ? undefined : ACTION_STRINGS.applyDisabledHint}
              onClick={() => resolution.apply()}
            >
              {ACTION_STRINGS.apply}
            </button>
          </div>
        </footer>
      </div>

      {/* 背面の覆いは重なりの解決の画面ごと覆う。画面の枠の中に置くと、枠の中しか覆わない。 */}
      {resolution.commitNotice !== null && (
        <ImpactConfirmDialog
          testIdPrefix="conflict-vanish"
          title={VANISH_STRINGS.title}
          groups={[{ testId: 'aggregates', heading: VANISH_STRINGS.heading, lines: resolution.commitNotice }]}
          confirmLabel={ACTION_STRINGS.apply}
          cancelLabel={ACTION_STRINGS.retry}
          onConfirm={resolution.acceptCommit}
          onCancel={resolution.reviseChoices}
          {...(props.onNoticeModalChange === undefined ? {} : { onModalChange: props.onNoticeModalChange })}
        />
      )}
    </div>
  );
}

/** 1 件だけ選び直したとき、無関係な行の色・文・ラジオボタンを作り直さない。 */
const ConflictRow = memo(function ConflictRow(props: {
  readonly conflict: Conflict;
  readonly timeLabel: string;
  readonly kindLabel: string;
  readonly state: RowState;
  readonly isFocused: boolean;
  readonly thinView: ThinOverlapView | null;
  readonly lookupColor: ConflictColorLookup | undefined;
  readonly priorityFeatureId: FeatureId | undefined;
  readonly suggestedChange: boolean;
  readonly repair: boolean;
  readonly busy: boolean;
  readonly onFocus: (id: string) => void;
  readonly onChoose: (id: string, featureId: FeatureId) => void;
}): JSX.Element {
  const { conflict, timeLabel, kindLabel, state, isFocused, thinView, lookupColor,
    priorityFeatureId, suggestedChange, repair, busy, onFocus, onChoose } = props;
  const names = [conflict.a.displayName, conflict.b.displayName] as const;
  const colorA = lookupColor?.(conflict, conflict.a.featureId);
  const colorB = lookupColor?.(conflict, conflict.b.featureId);
  const tags = participantTags(names, lookupColor === undefined ? undefined : [colorA, colorB]);
  return (
    <li
      className={
        'conflict-row' +
        (isFocused ? ' conflict-row--focused' : '') +
        (state === ROW_STATE.Resolved
          ? ' conflict-row--resolved'
          : ' conflict-row--unresolved')
      }
      data-testid={`conflict-row-${conflict.id}`}
      data-state={state}
    >
      <button
        type="button"
        className="conflict-row__select"
        data-testid={`conflict-row-select-${conflict.id}`}
        aria-pressed={isFocused}
        onClick={() => onFocus(conflict.id)}
      >
        <span className="conflict-row__time">{timeLabel}</span>
        <span className="conflict-row__features" data-testid="conflict-row-features">
          {/* 色見本。地図で塗られている色で 2 件を見分ける。 */}
          {/* 1 つの地物を 1 つの塊にし、「／」の所で折り返す。塊の中で折ると、
             名前が途中で切れる。 */}
          <span className="conflict-participant">
            <ParticipantSwatch color={colorA} />
            <ParticipantTag tag={tags?.a} />
            {names[0]}
          </span>
          {CONFLICT_ROW_TEXT.participantSeparator}{' '}
          <span className="conflict-participant">
            <ParticipantSwatch color={colorB} />
            <ParticipantTag tag={tags?.b} />
            {names[1]}
          </span>
        </span>
        <span className="conflict-row__kind">{kindLabel}</span>
        <span className="conflict-row__state">
          {state === ROW_STATE.Resolved
            ? CONFLICT_STRINGS.stateResolved
            : CONFLICT_STRINGS.stateUnresolved}
        </span>
      </button>

      {/* どちらを残すか。 */}
      <fieldset className="conflict-row__policy" disabled={busy}>
        <legend>{POLICY_STRINGS.prompt}</legend>
        {/* 案が、利用者が自分で選んだ残し方から残す地物を変えた行。 */}
        {suggestedChange && (
          <p className="conflict-row__changed" data-testid="conflict-row-changed">
            {CONFLICT_ROW_TEXT.changedFromOwnChoice}
          </p>
        )}
        <PolicyChoice
          conflict={conflict}
          colors={[colorA, colorB]}
          tags={tags}
          priorityFeatureId={priorityFeatureId}
          onChoose={(fid) => onChoose(conflict.id, fid)}
        />
        <p className="conflict-row__adjust-note">
          {repair ? POLICY_STRINGS.adjustNoteRepair : POLICY_STRINGS.adjustNote}
        </p>
      </fieldset>
      {/* 小さい地図で見えない細さの重なりなら、場所と細さの説明。選んでいる行にだけ出す。 */}
      {isFocused && thinView !== null && (
        <ThinOverlapNote
          view={thinView}
          conflictId={conflict.id}
          names={names}
          colors={[colorA, colorB]}
          tags={tags}
        />
      )}
    </li>
  );
});

/** 案内の文で行を呼ぶ名前（「地物／地物」）。行に出ている 2 件の呼び名と同じ。 */
function rowNameOf(conflict: Conflict): string {
  return ACTION_STRINGS.retryRowName(conflict.a.displayName, conflict.b.displayName);
}

/** 色見本。色が無ければ何も出さない。 */
function ParticipantSwatch(props: { readonly color: string | undefined }): JSX.Element | null {
  if (props.color === undefined) return null;
  return (
    <span
      className="conflict-swatch"
      data-testid="conflict-participant-swatch"
      data-color={props.color}
      aria-hidden="true"
      style={{ backgroundColor: props.color }}
    />
  );
}

/** 番号札。色見本で見分けられないときだけ出す。小さい地図にも同じ札を描く。 */
function ParticipantTag(props: { readonly tag: string | undefined }): JSX.Element | null {
  if (props.tag === undefined) return null;
  return (
    <span className="conflict-tag" data-testid="conflict-participant-tag">
      {props.tag}
    </span>
  );
}

type ConflictColorLookup = (conflict: Conflict, featureId: FeatureId) => string | undefined;

/**
 * その重なりの 2 件に付ける番号札（付けないなら undefined）。行・残す地物を選ぶ欄・小さい地図・細い
 * 重なりの図で同じ札を表示するよう、いずれもここから取得する。付けるかどうかは `participantTags` で
 * 決める。
 */
function tagsFor(
  conflict: Conflict,
  colorFor: ConflictColorLookup | undefined,
): ParticipantTags | undefined {
  return participantTags(
    [conflict.a.displayName, conflict.b.displayName],
    colorFor === undefined
      ? undefined
      : [colorFor(conflict, conflict.a.featureId), colorFor(conflict, conflict.b.featureId)],
  );
}

/** 凡例の 1 行（色見本＋説明）。色は `PREVIEW_COLORS` から渡す。 */
function LegendItem(props: {
  readonly role: 'neutral' | 'priority' | 'remaining' | 'overlap';
  readonly color: string;
  readonly children: string;
}): JSX.Element {
  return (
    <li className="conflict-preview__legend-item" data-testid={`conflict-legend-${props.role}`}>
      <span
        className="conflict-swatch"
        data-testid={`conflict-legend-swatch-${props.role}`}
        data-color={props.color}
        aria-hidden="true"
        style={{ backgroundColor: props.color }}
      />
      {props.children}
    </li>
  );
}

/** 1 つの重なりの、残す側を選ぶ 2 つのラジオボタン。 */
function PolicyChoice(props: {
  readonly conflict: Conflict;
  readonly colors: readonly [string | undefined, string | undefined];
  /** 番号札。見分けられないときだけ。 */
  readonly tags: ParticipantTags | undefined;
  readonly priorityFeatureId: FeatureId | undefined;
  readonly onChoose: (priorityFeatureId: FeatureId) => void;
}): JSX.Element {
  const { conflict, colors, tags, priorityFeatureId, onChoose } = props;
  const name = `policy-${conflict.id}`;
  return (
    <div className="policy-choice">
      {[conflict.a, conflict.b].map((p, i) => (
        <label key={p.featureId} className="policy-choice__option" data-testid="policy-choice-option">
          <input
            type="radio"
            name={name}
            data-testid={`policy-${conflict.id}-${p.featureId}`}
            checked={priorityFeatureId === p.featureId}
            onChange={() => onChoose(p.featureId)}
          />
          {POLICY_STRINGS.priorityPrefix}: <ParticipantSwatch color={colors[i]} />
          <ParticipantTag tag={i === 0 ? tags?.a : tags?.b} />
          {p.displayName}
        </label>
      ))}
    </div>
  );
}

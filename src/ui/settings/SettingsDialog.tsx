// 設定の画面。プロジェクト設定・アプリ全体設定・保存とバックアップの 3 つのタブに分ける。
// 変えた値は［保存］で検査してから書き、キャンセル・Esc・背景のクリックで捨てる。
//
// 閲覧モードでは、プロジェクト設定だけを変えられない。部品を押せなくするだけでは足りないので、
// ［保存］とベースマップの差し替えでも `canEdit` を確かめる。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { GRID_SPACINGS_DEG, coerceGridSpacing } from '../../domain/basemap/grid';
import { isFocusLost, keepFocusOnBackdropPress, useModalKeydown, nextTabForArrow } from '../a11y/index';
import { PROPERTY_STRINGS } from '../property/messages';
import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';
import type { PreparedProjectSettingsChange } from './settings-command';
import type { SettingsDraftStatusStore } from './settings-draft-status';
import type { ProjectSettingKey, ProjectSettings } from '../state/settings';
import {
  AUTO_SAVE_INTERVAL_MINUTES_RANGE,
  BACKUP_GENERATIONS_RANGE,
} from '../../shell/ipc/contract';

import {
  type SettingsStorePort,
  useSettingsDialog,
} from './useSettingsDialog';
import {
  type BackupSettingsPort,
  type UseBackupSettings,
  useBackupSettings,
} from './useBackupSettings';
import {
  APP_FIELD_STRINGS,
  BACKUP_SETTINGS_STRINGS,
  BASEMAP_STRINGS,
  PALETTE_STRINGS,
  PROJECT_FIELD_STRINGS,
  SETTINGS_DIALOG_TEXT,
  SETTINGS_STRINGS,
} from './strings';

/**
 * 数値欄の文字列を数値に変換する。空文字は NaN にする。`Number('')` は 0 なので、そのままだと
 * 空にした欄が黙って 0 になる。
 */
function numberFromInput(raw: string): number {
  return raw.trim() === '' ? Number.NaN : Number(raw);
}

/** 下書きの数を欄へ（空＝NaN は空の欄として出す）。 */
function inputValue(value: number): number | '' {
  return Number.isNaN(value) ? '' : value;
}

const SETTINGS_TAB = {
  Project: 'project',
  App: 'app',
  /** 保存とバックアップ（G-5。自動保存の間隔・世代数）。 */
  Backup: 'backup',
} as const;

type SettingsTab = (typeof SETTINGS_TAB)[keyof typeof SETTINGS_TAB];

/** タブの順（矢印キーで動く順）。 */
const SETTINGS_TAB_ORDER: readonly SettingsTab[] = [
  SETTINGS_TAB.Project,
  SETTINGS_TAB.App,
  SETTINGS_TAB.Backup,
];

export interface SettingsDialogProps {
  /** 今の設定と、書き込む関数。 */
  readonly store: SettingsStorePort;
  /** 画面を閉じる。 */
  readonly onClose: () => void;
  /**
   * プロジェクト設定を変えてよいか。`canEdit(mode)` をそのまま渡す。アプリ全体設定は、
   * 偽でも変えられる。渡し忘れると制限が抜けるので、省けないようにしてある。
   */
  readonly canEdit: boolean;
  /** 背景地図の差し替えを頼む。無ければボタンを押せなくする。 */
  readonly onRequestBasemapReplace?: (() => void) | undefined;
  /**
   * 「保存とバックアップ」が使う、`window.timeMapApi` の
   * `readAppPrefs`・`writeAppPrefs`・`countBackups`。無ければ、読めないと案内する。
   */
  readonly backupPort?: BackupSettingsPort | undefined;
  /** 変更したのに［保存］していない値があることを、終了の確認へ通知する先。 */
  readonly draftStatus?: Pick<SettingsDraftStatusStore, 'set'> | undefined;
  /**
   * 保存すると今の年が範囲の外になり、ツールの描きかけを捨てることになるか。真なら、
   * 保存の前に確認する。渡さなければ確認しない。
   */
  readonly drawingLostBySaving?: ((next: ProjectSettings) => boolean) | undefined;
  /** 設定画面の上に重ねる確認（世代の数を減らす確認）が開いているかを通知するコールバック。 */
  readonly onConfirmModalChange?: ((open: boolean) => void) | undefined;
}

export function SettingsDialog(props: SettingsDialogProps): JSX.Element {
  const { store, onClose, canEdit, onRequestBasemapReplace, backupPort, draftStatus } = props;
  const dialog = useSettingsDialog(store, canEdit);
  // 世代の数は、今のプロジェクトのファイルで数える。プロジェクトが替わったら数え直す（B1543）。
  const backup = useBackupSettings(backupPort, store.projectLoadNonce);
  // 世代を減らす確認の間と、書き込みを待つ間は、画面を操作させず、閉じさせない。その間に入力した
  // 値が、閉じるときに通知なく消えるため。
  const locked = backup.pendingShrink !== null || backup.writing;
  const [tab, setTab] = useState<SettingsTab>(SETTINGS_TAB.Project);

  // 値が変わるたびに同一性を作り直す（確認のあとに変わったら答えを使い回せない）。
  const hasDraft = dialog.hasDraft || backup.dirty;
  const draft = useMemo(
    () => (hasDraft ? {} : null),
    [hasDraft, dialog.projectDraft, dialog.appDraft, backup.intervalDraft, backup.generationsDraft],
  );
  useLayoutEffect(() => {
    draftStatus?.set(draft);
  }, [draftStatus, draft]);
  useLayoutEffect(() => () => { draftStatus?.set(null); }, [draftStatus]);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const cancelAndClose = useCallback(() => {
    if (locked) return;
    dialog.cancel();
    onClose();
  }, [dialog, locked, onClose]);

  // 世代が消える確認で「この数にする」を選び、書き込めたら、画面も閉じるか。
  const [closeAfterShrink, setCloseAfterShrink] = useState(false);
  const keepSettingsRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const restoreSaveFocus = useRef(false);
  const revision = [
    canEdit, dialog.projectDraft, dialog.appDraft, backup.saved, backup.intervalDraft,
    backup.generationsDraft, backup.generations,
  ] as const;
  const [propertyConsent, setPropertyConsent] = useState<{
    readonly prepared: PreparedProjectSettingsChange;
    readonly revision: typeof revision;
  } | null>(null);
  const [propertyConsentNotice, setPropertyConsentNotice] = useState<string | null>(null);
  // ツールの描きかけを捨ててよいかを確認しているか。右サイドバーの入力の確認より先に確認する。
  const [drawingConsent, setDrawingConsent] = useState(false);
  const keepDrawingRef = useRef<HTMLButtonElement>(null);
  const consentOpen = propertyConsent !== null || drawingConsent;
  useEffect(() => {
    if (drawingConsent) keepDrawingRef.current?.focus();
    else if (propertyConsent !== null) keepSettingsRef.current?.focus();
    else if (restoreSaveFocus.current) {
      restoreSaveFocus.current = false;
      saveRef.current?.focus();
    }
  }, [propertyConsent, drawingConsent]);


  // 世代が消える確認を挟んだ［保存］の続き。答えた後に、同じ条件で保存を再開する。
  const pendingSaveRef = useRef<{
    readonly approval: NonNullable<typeof propertyConsent> | undefined;
    readonly discardDrawing: boolean;
  } | null>(null);
  // 世代が消える確認に答えたときの世代数の入力。別の確認でやめて保存し直しても、同じ数なら
  // 確認を繰り返さない（B1541）。数を変えたら合わなくなり、もう一度確認する。
  const approvedShrinkRef = useRef<string | null>(null);

  const saveAndClose = async (
    approval?: NonNullable<typeof propertyConsent>,
    discardDrawing = false,
    shrinkApproved = false,
  ): Promise<void> => {
    if (approval === undefined && propertyConsent !== null) return;
    if (!discardDrawing && drawingConsent) return;
    if (discardDrawing) setDrawingConsent(false);
    setPropertyConsentNotice(null);
    if (approval !== undefined) {
      setPropertyConsent(null);
      if (!revision.every((entry, i) => entry === approval.revision[i])) {
        restoreSaveFocus.current = true;
        setPropertyConsentNotice(PROPERTY_STRINGS.draftDiscardChangedContext);
        return;
      }
    }
    // 「保存とバックアップ」で変更して［適用］していない値も、［保存］で書き込む。範囲の外なら、
    // そのタブを開いて理由を表示し、何も書き込まない。
    if (backup.dirty && backup.validate().length > 0) {
      setTab(SETTINGS_TAB.Backup);
      void backup.apply();
      return;
    }
    // 描きかけを捨てることになるなら、確定の前に確認する。後では戻せない。［設定に戻る］なら、
    // 描きかけも設定の入力も残る。`approval` があるときは、すでに確認済み。
    if (canEdit && approval === undefined && !discardDrawing) {
      if (!dialog.validateBeforeConsent()) return;
      if (props.drawingLostBySaving?.(dialog.projectDraft) === true) {
        setDrawingConsent(true);
        return;
      }
    }
    // 世代が消える確認は、プロジェクト設定を確定する前に挟む（B1541）。後に挟むと、
    // 確認でやめてもプロジェクト設定だけ確定済みになり、画面をキャンセルしても戻らない。
    if (!shrinkApproved && approvedShrinkRef.current !== backup.generationsDraft && backup.dirty && backup.beginShrinkConfirm()) {
      pendingSaveRef.current = { approval, discardDrawing };
      setTab(SETTINGS_TAB.Backup);
      setCloseAfterShrink(true);
      return;
    }
    const result = dialog.confirm(approval?.prepared);
    if (result.status === 'property-consent' && result.prepared !== undefined) {
      setPropertyConsent({ prepared: result.prepared, revision });
      return;
    }
    // 断られたら、直せるよう開いたままにする。
    if (result.status === 'rejected') {
      if (approval !== undefined && result.errors.length === 0) {
        restoreSaveFocus.current = true;
        setPropertyConsentNotice(PROPERTY_STRINGS.draftDiscardChangedContext);
      }
      return;
    }
    if (backup.dirty) {
      // 書き込みの結果を待ってから閉じる。世代が消えるなら確認を表示し、書き込めなければ理由を
      // 表示して閉じずに残る。
      const outcome = await backup.apply(
        shrinkApproved || approvedShrinkRef.current === backup.generationsDraft
          ? { confirmShrink: true }
          : undefined,
      );
      if (outcome === 'closed') return;
      if (outcome === 'needs-confirm') {
        setTab(SETTINGS_TAB.Backup);
        setCloseAfterShrink(true);
        return;
      }
      if (outcome !== 'applied' && outcome !== 'unchanged') {
        setTab(SETTINGS_TAB.Backup);
        return;
      }
    }
    onClose();
  };

  /** 「世代が消える」確認で「この数にする」を選んだときの処理。［保存］から開いた場合は、保存できたら閉じる。 */
  const confirmShrink = useCallback(async () => {
    const pending = pendingSaveRef.current;
    if (pending !== null) {
      // ［保存］の続きを再開する。書き込みは再開した保存の中で行う（B1541）。
      pendingSaveRef.current = null;
      approvedShrinkRef.current = backup.generationsDraft;
      setCloseAfterShrink(false);
      backup.dismissShrinkConfirm();
      await saveAndClose(pending.approval, pending.discardDrawing, true);
      return;
    }
    const outcome = await backup.apply({ confirmShrink: true });
    if (outcome === 'applied' && closeAfterShrink) onClose();
  }, [backup, closeAfterShrink, onClose]);

  /** 「世代が消える」確認でやめる（世代数は保存してある値へ戻る）。 */
  const cancelShrink = useCallback(() => {
    pendingSaveRef.current = null;
    approvedShrinkRef.current = null;
    setCloseAfterShrink(false);
    backup.cancelShrink();
  }, [backup]);

  // 世代が消える確認の間にプロジェクトが替わったら、確認を取り下げる（B1545）。消える世代の
  // 数は前のファイルのもので、保存の続きも前のプロジェクト向けのため。世代数は保存済みの
  // 値へ戻し、何も確定しない。
  const seenNonceRef = useRef(store.projectLoadNonce);
  useEffect(() => {
    if (seenNonceRef.current === store.projectLoadNonce) return;
    seenNonceRef.current = store.projectLoadNonce;
    approvedShrinkRef.current = null;
    if (backup.pendingShrink !== null) cancelShrink();
    else pendingSaveRef.current = null;
  }, [store.projectLoadNonce, backup.pendingShrink, cancelShrink]);

  // Esc で閉じ、Tab は画面の中で回る。
  const keepEditingSettings = () => {
    restoreSaveFocus.current = true;
    setPropertyConsent(null);
    setDrawingConsent(false);
  };
  const onKeyDown = useModalKeydown(
    dialogRef, consentOpen ? keepEditingSettings : cancelAndClose, consentOpen,
  );

  // 矢印キーでタブを移る。フォーカスも一緒に移す。
  const onTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      const next = nextTabForArrow(SETTINGS_TAB_ORDER, tab, e.key);
      if (next === null) return;
      e.preventDefault();
      setTab(next);
      document.getElementById(`settings-tab-${next}`)?.focus();
    },
    [tab],
  );

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);
  // 押せなくなった部品からは、フォーカスが外れる。どこにも無ければ画面へ戻す。戻さないと、
  // Tab が後ろの画面へ進み、Esc も届かない。上に別の確認が出ていれば奪わない。
  useEffect(() => {
    if (isFocusLost()) dialogRef.current?.focus();
  }, [locked, backup.pendingShrink]);

  return (
    <div className="settings-modal-root" data-testid="settings-modal-root">
      {/* 背景を押したら、変えた値を捨てて閉じる。 */}
      <div
        className="settings-backdrop"
        data-testid="settings-backdrop"
        aria-hidden="true"
        onPointerDown={keepFocusOnBackdropPress}
        onClick={cancelAndClose}
      />

      <div
        className="settings-dialog"
        data-testid="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={SETTINGS_STRINGS.title}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <header className="settings-dialog__header">
          <h2 className="settings-dialog__title">{SETTINGS_STRINGS.title}</h2>
        </header>

        {/* 操作を受け付けない間は、中の部品をここ 1 か所でまとめて無効にする。 */}
        <fieldset className="settings-dialog__controls" disabled={locked}>
          <div className="settings-tabs" role="tablist" aria-label={SETTINGS_STRINGS.title} hidden={consentOpen}>
            <button
              type="button"
              role="tab"
              id="settings-tab-project"
              aria-controls="settings-panel-project"
              aria-selected={tab === SETTINGS_TAB.Project}
              data-testid="settings-tab-project"
              onClick={() => setTab(SETTINGS_TAB.Project)}
              onKeyDown={onTabKeyDown}
            >
              {SETTINGS_STRINGS.tabProject}
            </button>
            <button
              type="button"
              role="tab"
              id="settings-tab-app"
              aria-controls="settings-panel-app"
              aria-selected={tab === SETTINGS_TAB.App}
              data-testid="settings-tab-app"
              onClick={() => setTab(SETTINGS_TAB.App)}
              onKeyDown={onTabKeyDown}
            >
              {SETTINGS_STRINGS.tabApp}
            </button>
            <button
              type="button"
              role="tab"
              id="settings-tab-backup"
              aria-controls="settings-panel-backup"
              aria-selected={tab === SETTINGS_TAB.Backup}
              data-testid="settings-tab-backup"
              onClick={() => setTab(SETTINGS_TAB.Backup)}
              onKeyDown={onTabKeyDown}
            >
              {SETTINGS_STRINGS.tabBackup}
            </button>
          </div>

          {/* 断られた理由。次に［保存］するか、閉じるまで残す。 */}
          {dialog.errors.length > 0 && (
            <ul className="settings-dialog__errors" role="alert" data-testid="settings-errors">
              {dialog.errors.map((e) => (
                <li key={e.field} data-testid={`settings-error-${e.field}`}>
                  {e.message}
                </li>
              ))}
            </ul>
          )}

          {/* どのタブの中身も描いておき、開いていないものは `hidden` にする。描かないと、タブの
             aria-controls の指す先が無くなる。 */}
          <div className="settings-dialog__body" hidden={consentOpen}>
            <ProjectTab
              dialog={dialog}
              canEdit={canEdit}
              onRequestBasemapReplace={onRequestBasemapReplace}
              hidden={tab !== SETTINGS_TAB.Project}
            />
            <AppTab dialog={dialog} hidden={tab !== SETTINGS_TAB.App} />
            <BackupTab
              backup={backup}
              hidden={tab !== SETTINGS_TAB.Backup}
              onApply={() => {
                setCloseAfterShrink(false);
                void backup.apply();
              }}
            />
          </div>

          {propertyConsentNotice !== null && (
            <p role="alert" data-testid="settings-property-consent-notice">{propertyConsentNotice}</p>
          )}
          {drawingConsent && (
            <div role="group" aria-label={DRAFT_DISCARD_STRINGS.title} data-testid="settings-drawing-consent" data-press-screen>
              <p role="alert">{SETTINGS_STRINGS.drawingConsentBody}</p>
              <button type="button" ref={keepDrawingRef} data-testid="settings-drawing-keep"
                onClick={keepEditingSettings}>
                {SETTINGS_STRINGS.drawingConsentKeep}
              </button>
              <button type="button" data-testid="settings-drawing-discard"
                onClick={() => void saveAndClose(undefined, true)}>
                {SETTINGS_STRINGS.drawingConsentDiscard}
              </button>
            </div>
          )}
          {propertyConsent !== null && (
            <div role="group" aria-label={PROPERTY_STRINGS.draftDiscardTitle} data-testid="settings-property-consent" data-press-screen>
              <p role="alert">{SETTINGS_STRINGS.propertyConsentBody}</p>
              <button type="button" ref={keepSettingsRef} data-testid="settings-property-keep"
                onClick={keepEditingSettings}>
                {SETTINGS_STRINGS.propertyConsentKeep}
              </button>
              <button type="button" data-testid="settings-property-discard"
                onClick={() => void saveAndClose(propertyConsent)}>
                {SETTINGS_STRINGS.propertyConsentDiscard}
              </button>
            </div>
          )}
          <footer className="settings-dialog__footer">
            <button
              type="button"
              className="settings-dialog__cancel"
              data-testid="settings-cancel"
              onClick={cancelAndClose}
            >
              {SETTINGS_STRINGS.cancel}
            </button>
            <button
              type="button"
              className="settings-dialog__save"
              data-testid="settings-save"
              ref={saveRef}
              disabled={consentOpen}
              onClick={() => void saveAndClose()}
            >
              {SETTINGS_STRINGS.save}
            </button>
          </footer>
        </fieldset>
      </div>

      {/* 設定の画面の枠の外に置く（枠は位置をずらす指定を持つので、中に置くと枠の中しか覆わない）。 */}
      {backup.pendingShrink !== null && (
        <ImpactConfirmDialog
          testIdPrefix="backup-shrink"
          title={BACKUP_SETTINGS_STRINGS.shrinkConfirmTitle(backup.pendingShrink.keep)}
          message={
            backup.pendingShrink.known === null
              ? BACKUP_SETTINGS_STRINGS.shrinkConfirmGeneric(backup.pendingShrink.keep)
              : BACKUP_SETTINGS_STRINGS.shrinkConfirm(
                  backup.pendingShrink.known.sourceName,
                  backup.pendingShrink.known.deleteCount,
                )
          }
          groups={[]}
          confirmLabel={BACKUP_SETTINGS_STRINGS.shrinkConfirmYes}
          cancelLabel={BACKUP_SETTINGS_STRINGS.shrinkConfirmNo}
          onConfirm={() => void confirmShrink()}
          onCancel={cancelShrink}
          {...(props.onConfirmModalChange !== undefined ? { onModalChange: props.onConfirmModalChange } : {})}
        />
      )}
    </div>
  );
}

function ProjectTab(props: {
  readonly dialog: ReturnType<typeof useSettingsDialog>;
  /** false =「読むだけ」。このタブの部品はすべて無効になる。 */
  readonly canEdit: boolean;
  readonly onRequestBasemapReplace?: (() => void) | undefined;
  /** 隠すだけで、外さない。aria-controls の指す先を残すため。 */
  readonly hidden: boolean;
}): JSX.Element {
  const { dialog, canEdit, onRequestBasemapReplace, hidden } = props;
  const d = dialog.projectDraft;
  const set = dialog.setProjectField;

  const setNum = (key: ProjectSettingKey, raw: string): void => {
    set(key as never, numberFromInput(raw) as never);
  };

  // このタブの各部品が操作できるかは、すべてこの値で決める。部品ごとに条件を書くと漏れが出る。
  const readOnly = !canEdit;

  return (
    <section
      className="settings-section settings-section--project"
      data-testid="settings-project"
      role="tabpanel"
      id="settings-panel-project"
      aria-labelledby="settings-tab-project"
      hidden={hidden}
    >
      <p className="settings-section__hint">{SETTINGS_STRINGS.projectScopeHint}</p>

      {/* なぜ触れないのかを画面に出す（無効化だけだと「壊れている」に見える）。 */}
      {readOnly && (
        <p className="settings-section__readonly" data-testid="settings-project-readonly">
          {SETTINGS_STRINGS.projectReadOnlyHint}
        </p>
      )}

      <label>
        {PROJECT_FIELD_STRINGS.projectName}
        <input
          type="text"
          aria-label={PROJECT_FIELD_STRINGS.projectName}
          value={d.projectName}
          disabled={readOnly}
          onChange={(e) => set('projectName', e.target.value)}
        />
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.projectDescription}
        <textarea
          aria-label={PROJECT_FIELD_STRINGS.projectDescription}
          value={d.projectDescription}
          disabled={readOnly}
          onChange={(e) => set('projectDescription', e.target.value)}
        />
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.equatorLengthKm}
        <input
          type="number"
          aria-label={PROJECT_FIELD_STRINGS.equatorLengthKm}
          value={inputValue(d.equatorLengthKm)}
          disabled={readOnly}
          onChange={(e) => setNum('equatorLengthKm', e.target.value)}
        />
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.flattening}
        <input
          type="number"
          step="0.001"
          aria-label={PROJECT_FIELD_STRINGS.flattening}
          value={inputValue(d.flattening)}
          disabled={readOnly}
          onChange={(e) => setNum('flattening', e.target.value)}
        />
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.timelineMinYear}
        <input
          type="number"
          aria-label={PROJECT_FIELD_STRINGS.timelineMinYear}
          value={inputValue(d.timelineMinYear)}
          disabled={readOnly}
          onChange={(e) => setNum('timelineMinYear', e.target.value)}
        />
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.timelineMaxYear}
        <input
          type="number"
          aria-label={PROJECT_FIELD_STRINGS.timelineMaxYear}
          value={inputValue(d.timelineMaxYear)}
          disabled={readOnly}
          onChange={(e) => setNum('timelineMaxYear', e.target.value)}
        />
      </label>

      {/* 拡大率の上限と下限。 */}
      <label>
        {PROJECT_FIELD_STRINGS.zoomMin}
        <input
          type="number"
          step="0.1"
          aria-label={PROJECT_FIELD_STRINGS.zoomMin}
          value={inputValue(d.zoomMin)}
          disabled={readOnly}
          onChange={(e) => setNum('zoomMin', e.target.value)}
        />
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.zoomMax}
        <input
          type="number"
          step="0.1"
          aria-label={PROJECT_FIELD_STRINGS.zoomMax}
          value={inputValue(d.zoomMax)}
          disabled={readOnly}
          onChange={(e) => setNum('zoomMax', e.target.value)}
        />
      </label>

      {/* グリッドを出すか。 */}
      <label>
        <input
          type="checkbox"
          data-testid="settings-grid-visible"
          aria-label={PROJECT_FIELD_STRINGS.gridVisible}
          checked={d.gridVisible}
          disabled={readOnly}
          onChange={(e) => set('gridVisible', e.target.checked)}
        />
        {PROJECT_FIELD_STRINGS.gridVisible}
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.gridSpacingDeg}
        <select
          aria-label={PROJECT_FIELD_STRINGS.gridSpacingDeg}
          value={d.gridSpacingDeg}
          disabled={readOnly}
          onChange={(e) => set('gridSpacingDeg', coerceGridSpacing(Number(e.target.value)))}
        >
          {GRID_SPACINGS_DEG.map((s) => (
            <option key={s} value={s}>
              {s}°
            </option>
          ))}
        </select>
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.gridColor}
        <input
          type="color"
          aria-label={PROJECT_FIELD_STRINGS.gridColor}
          value={d.gridColor}
          disabled={readOnly}
          onChange={(e) => set('gridColor', e.target.value)}
        />
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.gridOpacity}
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          aria-label={PROJECT_FIELD_STRINGS.gridOpacity}
          value={d.gridOpacity}
          disabled={readOnly}
          onChange={(e) => setNum('gridOpacity', e.target.value)}
        />
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.gridEmphasisColor}
        <input
          type="color"
          aria-label={PROJECT_FIELD_STRINGS.gridEmphasisColor}
          value={d.gridEmphasisColor}
          disabled={readOnly}
          onChange={(e) => set('gridEmphasisColor', e.target.value)}
        />
      </label>

      <label>
        {PROJECT_FIELD_STRINGS.gridEmphasisOpacity}
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          aria-label={PROJECT_FIELD_STRINGS.gridEmphasisOpacity}
          value={d.gridEmphasisOpacity}
          disabled={readOnly}
          onChange={(e) => setNum('gridEmphasisOpacity', e.target.value)}
        />
      </label>

      {/* ここは差し替えを頼むだけ。閲覧モードでは変えられないので、ボタンを押せなくし、
         押したときにも `canEdit` を確かめる。 */}
      <div className="settings-field settings-field--basemap">
        <span className="settings-field__label">{PROJECT_FIELD_STRINGS.baseMapId}</span>
        <button
          type="button"
          data-testid="settings-basemap-replace"
          disabled={readOnly || onRequestBasemapReplace === undefined}
          onClick={() => {
            if (readOnly) return;
            onRequestBasemapReplace?.();
          }}
        >
          {BASEMAP_STRINGS.replace}
        </button>
        <p className="settings-field__note">{BASEMAP_STRINGS.note}</p>
      </div>

      <label>
        {PROJECT_FIELD_STRINGS.areaLabelOccupancyThreshold}
        <input
          type="number"
          step="0.01"
          aria-label={PROJECT_FIELD_STRINGS.areaLabelOccupancyThreshold}
          value={inputValue(d.areaLabelOccupancyThreshold)}
          disabled={readOnly}
          onChange={(e) => setNum('areaLabelOccupancyThreshold', e.target.value)}
        />
      </label>

      <label>
        <input
          type="checkbox"
          aria-label={PROJECT_FIELD_STRINGS.newAreaAutoColorDefault}
          checked={d.newAreaAutoColorDefault}
          disabled={readOnly}
          onChange={(e) => set('newAreaAutoColorDefault', e.target.checked)}
        />
        {PROJECT_FIELD_STRINGS.newAreaAutoColorDefault}
      </label>

      <CustomPaletteEditor dialog={dialog} readOnly={readOnly} />
    </section>
  );
}

function CustomPaletteEditor(props: {
  readonly dialog: ReturnType<typeof useSettingsDialog>;
  /** true =「読むだけ」。色の追加・変更・削除をすべて塞ぐ。 */
  readonly readOnly: boolean;
}): JSX.Element {
  const { dialog, readOnly } = props;
  const palette = dialog.projectDraft.customPalette;

  const setAt = (index: number, color: string): void => {
    const next = palette.map((c, i) => (i === index ? color : c));
    dialog.setProjectField('customPalette', next);
  };
  const removeAt = (index: number): void => {
    dialog.setProjectField('customPalette', palette.filter((_, i) => i !== index));
  };
  const add = (): void => {
    dialog.setProjectField('customPalette', [...palette, '#000000']);
  };

  return (
    <fieldset className="settings-palette" data-testid="settings-custom-palette">
      <legend>{PROJECT_FIELD_STRINGS.customPalette}</legend>
      {palette.length === 0 && <p className="settings-palette__empty">{PALETTE_STRINGS.empty}</p>}
      <ul className="settings-palette__list">
        {palette.map((color, i) => (
          // 並びに意味があり、数も少ないので、番号をキーにする。
          <li key={`palette-${String(i)}`} className="settings-palette__item">
            <input
              type="color"
              aria-label={SETTINGS_DIALOG_TEXT.customPaletteColorLabel(String(i + 1))}
              value={color}
              disabled={readOnly}
              onChange={(e) => setAt(i, e.target.value)}
            />
            <button
              type="button"
              data-testid={`settings-palette-remove-${String(i)}`}
              disabled={readOnly}
              onClick={() => removeAt(i)}
            >
              {PALETTE_STRINGS.remove}
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        data-testid="settings-palette-add"
        disabled={readOnly}
        onClick={add}
      >
        {PALETTE_STRINGS.add}
      </button>
    </fieldset>
  );
}

function AppTab(props: {
  readonly dialog: ReturnType<typeof useSettingsDialog>;
  /** 隠すだけで、外さない。aria-controls の指す先を残すため。 */
  readonly hidden: boolean;
}): JSX.Element {
  const { dialog, hidden } = props;
  const d = dialog.appDraft;
  const set = dialog.setAppField;

  return (
    <section
      className="settings-section settings-section--app"
      data-testid="settings-app"
      role="tabpanel"
      id="settings-panel-app"
      aria-labelledby="settings-tab-app"
      hidden={hidden}
    >
      <p className="settings-section__hint">{SETTINGS_STRINGS.appScopeHint}</p>

      <label>
        {APP_FIELD_STRINGS.snapDistancePx}
        <input
          type="number"
          aria-label={APP_FIELD_STRINGS.snapDistancePx}
          value={inputValue(d.snapDistancePx)}
          onChange={(e) => set('snapDistancePx', numberFromInput(e.target.value))}
        />
      </label>

      <label>
        {APP_FIELD_STRINGS.renderFps}
        <input
          type="number"
          min={1}
          max={60}
          aria-label={APP_FIELD_STRINGS.renderFps}
          value={inputValue(d.renderFps)}
          onChange={(e) => set('renderFps', numberFromInput(e.target.value))}
        />
      </label>

      <label>
        {APP_FIELD_STRINGS.vertexMarkerCap}
        <input
          type="number"
          min={0}
          aria-label={APP_FIELD_STRINGS.vertexMarkerCap}
          value={inputValue(d.vertexMarkerCap)}
          onChange={(e) => set('vertexMarkerCap', numberFromInput(e.target.value))}
        />
      </label>

      <label>
        {APP_FIELD_STRINGS.undoStackSize}
        <input
          type="number"
          min={1}
          step={1}
          aria-label={APP_FIELD_STRINGS.undoStackSize}
          value={inputValue(d.undoStackSize)}
          onChange={(e) => set('undoStackSize', numberFromInput(e.target.value))}
        />
      </label>

      <label>
        <input
          type="checkbox"
          aria-label={APP_FIELD_STRINGS.fitNamesToArea}
          checked={d.fitNamesToArea}
          onChange={(e) => set('fitNamesToArea', e.target.checked)}
        />
        {APP_FIELD_STRINGS.fitNamesToArea}
      </label>
      <p className="settings-section__hint">{APP_FIELD_STRINGS.fitNamesToAreaHint}</p>

      <label>
        <input
          type="checkbox"
          aria-label={APP_FIELD_STRINGS.showConflictGuide}
          checked={d.showConflictGuide}
          onChange={(e) => set('showConflictGuide', e.target.checked)}
        />
        {APP_FIELD_STRINGS.showConflictGuide}
      </label>

      {/* 初回のガイド。「今後表示しない」を押した人は、ここで戻せる。 */}
      <label>
        <input
          type="checkbox"
          aria-label={APP_FIELD_STRINGS.showFirstRunGuide}
          checked={d.showFirstRunGuide}
          onChange={(e) => set('showFirstRunGuide', e.target.checked)}
        />
        {APP_FIELD_STRINGS.showFirstRunGuide}
      </label>
    </section>
  );
}

function generationText(backup: UseBackupSettings): string {
  const g = backup.generations;
  switch (g.kind) {
    case 'loading':
      return BACKUP_SETTINGS_STRINGS.generationLoading;
    case 'unavailable':
      return BACKUP_SETTINGS_STRINGS.generationUnavailable;
    case 'no-basis':
      return BACKUP_SETTINGS_STRINGS.generationNoBasis;
    case 'ready':
      return g.count === 0
        ? BACKUP_SETTINGS_STRINGS.generationNone
        : BACKUP_SETTINGS_STRINGS.generationCount(g.sourceName, g.count);
    default: {
      const never: never = g;
      return never;
    }
  }
}

/**
 * 自動保存の間隔と、残す世代の数。アプリ全体の設定なので、閲覧モードでも変えられる。
 * ［適用］はここだけをすぐ書き、画面は閉じない。
 */
function BackupTab(props: {
  readonly backup: UseBackupSettings;
  readonly hidden: boolean;
  readonly onApply: () => void;
}): JSX.Element {
  const { backup, hidden, onApply } = props;
  const loading = backup.saved === null;
  const errorFor = (field: 'autoSaveIntervalMinutes' | 'backupGenerations'): string | undefined =>
    backup.errors.find((e) => e.field === field)?.message;
  const intervalError = errorFor('autoSaveIntervalMinutes');
  const generationsError = errorFor('backupGenerations');
  return (
    <section
      className="settings-section settings-section--backup"
      data-testid="settings-backup"
      role="tabpanel"
      id="settings-panel-backup"
      aria-labelledby="settings-tab-backup"
      hidden={hidden}
    >
      <p className="settings-section__hint">{BACKUP_SETTINGS_STRINGS.hint}</p>

      <label>
        {BACKUP_SETTINGS_STRINGS.interval}
        <input
          type="number"
          min={AUTO_SAVE_INTERVAL_MINUTES_RANGE.min}
          max={AUTO_SAVE_INTERVAL_MINUTES_RANGE.max}
          step={1}
          data-testid="settings-backup-interval"
          aria-label={BACKUP_SETTINGS_STRINGS.interval}
          aria-invalid={intervalError !== undefined}
          value={backup.intervalDraft}
          disabled={loading}
          onChange={(e) => backup.setIntervalDraft(e.target.value)}
        />
      </label>
      {intervalError !== undefined && (
        <p className="settings-field__error" role="alert" data-testid="settings-backup-interval-error">
          {intervalError}
        </p>
      )}

      <label>
        {BACKUP_SETTINGS_STRINGS.generations}
        <input
          type="number"
          min={BACKUP_GENERATIONS_RANGE.min}
          max={BACKUP_GENERATIONS_RANGE.max}
          step={1}
          data-testid="settings-backup-generations"
          aria-label={BACKUP_SETTINGS_STRINGS.generations}
          aria-invalid={generationsError !== undefined}
          value={backup.generationsDraft}
          disabled={loading}
          onChange={(e) => backup.setGenerationsDraft(e.target.value)}
        />
      </label>
      {generationsError !== undefined && (
        <p
          className="settings-field__error"
          role="alert"
          data-testid="settings-backup-generations-error"
        >
          {generationsError}
        </p>
      )}
      {/* 世代数を下げると次の保存で消える数を、［適用］の前から出す。 */}
      {backup.shrinkPreview !== null && backup.pendingShrink === null && (
        <p className="settings-section__hint" data-testid="settings-backup-shrink-preview">
          {BACKUP_SETTINGS_STRINGS.shrinkPreview(
            backup.shrinkPreview.sourceName,
            backup.shrinkPreview.deleteCount,
            backup.shrinkPreview.keep,
          )}
        </p>
      )}
      {backup.loweredWithoutCount && (
        <p className="settings-section__hint" data-testid="settings-backup-shrink-generic">
          {BACKUP_SETTINGS_STRINGS.shrinkGeneric}
        </p>
      )}

      <div className="settings-backup__actions">
        <button
          type="button"
          data-testid="settings-backup-apply"
          disabled={loading}
          onClick={onApply}
        >
          {BACKUP_SETTINGS_STRINGS.apply}
        </button>
        {backup.appliedOnce && !backup.dirty && (
          <span className="settings-backup__applied" data-testid="settings-backup-applied">
            {BACKUP_SETTINGS_STRINGS.applied}
          </span>
        )}
      </div>
      {backup.writeError !== null && (
        <p className="settings-field__error" role="alert" data-testid="settings-backup-write-error">
          {backup.writeError}
        </p>
      )}

      <p className="settings-section__hint" data-testid="settings-backup-generation-count">
        {generationText(backup)}
      </p>
      <p className="settings-section__hint">{BACKUP_SETTINGS_STRINGS.autoSaveNote}</p>
    </section>
  );
}

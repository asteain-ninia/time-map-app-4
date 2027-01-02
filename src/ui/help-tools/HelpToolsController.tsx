// メニューの「ツール」と「ヘルプ」の画面（設定・バージョン情報・ショートカット一覧・診断情報）を
// 開く。コマンドの登録と、どの画面が開いているかを持つ。

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { keepFocusOnBackdropPress, useModalKeydown } from '../a11y/index';
import type { SessionStore } from '../state/store';
import {
  CommandRegistry,
  COMMAND_ID,
  canEdit,
  detectPlatform,
  type Platform,
  ABOUT_STRINGS,
  SHORTCUTS_STRINGS,
  formatTimestamp,
} from '../shell/index';
import { readProjectDrawing } from '../shell/project-drawing';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';
import { DRAFT_LOSS_CAUSE, type DraftLostHandler } from '../shell/useDraftTimeGate';
import { SettingsDialog, type SettingsDialogProps } from '../settings/index';
import type { BackupSettingsPort, SettingsStorePort } from '../settings/index';
import {
  DIAGNOSTICS_STRINGS,
  LOG_LEVEL,
  DiagnosticLogger,
  type LogEntry,
  type LogLevel,
} from '../discovery/index';

/** 診断ログの種類の、画面に出す語。 */
const LOG_LEVEL_LABELS: Readonly<Record<LogLevel, string>> = {
  [LOG_LEVEL.Info]: DIAGNOSTICS_TEXT.levelInfo,
  [LOG_LEVEL.Warning]: DIAGNOSTICS_TEXT.levelWarning,
  [LOG_LEVEL.Error]: DIAGNOSTICS_TEXT.levelError,
};
// 作中の時刻の書き方。
import { formatTimePoint } from '../timeline/time-display';
import { featuresAt } from '../live-lookup';
import type { DomainProject } from '../../domain/persistence/index';
import { DIAGNOSTICS_TEXT } from '../discovery/strings';
import { shortcutRows } from './shortcut-rows';

/** 開いている画面。1 度に 1 つだけ。 */
const HELP_VIEW = {
  None: 'none',
  Settings: 'settings',
  About: 'about',
  Shortcuts: 'shortcuts',
  Diagnostics: 'diagnostics',
} as const;

type HelpView = (typeof HELP_VIEW)[keyof typeof HELP_VIEW];

export interface HelpToolsControllerProps {
  readonly store: StoreApi<SessionStore<DomainProject>>;
  /** メニューとショートカットのコマンドの登録先。 */
  readonly registry: CommandRegistry;
  /** ショートカットの書き方を決める OS。 */
  readonly platform?: Platform;
  /** 画面が開いているかを伝える。開いている間、ホストは全体のショートカットを止める。 */
  readonly onModalOpenChange?: (open: boolean) => void;
  /** 背景地図の差し替えを依頼するコールバック。未指定なら、設定の差し替えボタンは押せない。 */
  readonly onRequestBasemapReplace?: () => void;
  /** 診断ログ。無ければ、診断情報は空の文を出す。 */
  readonly logger?: DiagnosticLogger;
  /**
   * 設定の［保存］を、1 回分の「元に戻す」にまとめるための関数。設定画面へ渡すだけ。無ければ、
   * 設定は 1 つずつ書き込まれ、元に戻せない。
   */
  readonly onPrepareProjectSettingsChange?: SettingsStorePort['prepareProjectSettingsChange'];
  /** 選んで［保存］を待っている背景地図の画像。設定画面へ渡すだけ。 */
  readonly basemapStaging?: { has(): boolean; discard(): void };
  /** 設定を開いたままプロジェクトが替わり、変更を捨てたときに呼ぶ。 */
  readonly onDraftLost?: DraftLostHandler;
  /** 設定画面で変更して［保存］していない値を、終了の確認処理へ伝えるための値。ここは渡すだけ。 */
  readonly settingsDraftStatus?: SettingsDialogProps['draftStatus'];
  /**
   * 設定画面の上に確認ダイアログが表示されているかどうかを、キーボード操作の管理元へ通知する
   * コールバック。ここは渡すだけ。
   */
  readonly onSettingsConfirmModalChange?: SettingsDialogProps['onConfirmModalChange'];
}

/** コマンドを登録し、開いた画面を出す。 */
export function HelpToolsController(props: HelpToolsControllerProps): JSX.Element | null {
  const { store, registry } = props;
  const [view, setView] = useState<HelpView>(HELP_VIEW.None);

  // 設定は閲覧モードでも開けるが、プロジェクトの設定は変更できない。モードが変われば、
  // 開いたままでも反映される。
  const editable = useStore(store, (s) => canEdit(s.mode));
  // プロジェクトを読み込んだら再描画する。設定画面へ渡す値は描画時点のものだから。
  useStore(store, (s) => s.projectLoadNonce);
  // アプリ全体の設定が変わったときも再描画する。書き込めなかった値が元に戻ったことを、設定画面に
  // 表示するため。
  useStore(store, (s) => s.appSettings);

  // コマンドを登録する。画面を開くだけなので、どのモードでも使える。
  useEffect(() => {
    registry.register(COMMAND_ID.ToolsSettings, { run: () => setView(HELP_VIEW.Settings) });
    registry.register(COMMAND_ID.HelpAbout, { run: () => setView(HELP_VIEW.About) });
    registry.register(COMMAND_ID.HelpShortcuts, { run: () => setView(HELP_VIEW.Shortcuts) });
    registry.register(COMMAND_ID.HelpDiagnostics, { run: () => setView(HELP_VIEW.Diagnostics) });
    return () => {
      registry.unregister(COMMAND_ID.ToolsSettings);
      registry.unregister(COMMAND_ID.HelpAbout);
      registry.unregister(COMMAND_ID.HelpShortcuts);
      registry.unregister(COMMAND_ID.HelpDiagnostics);
    };
  }, [registry]);

  // 画面が開いているかをホストへ伝える。部品が外れたら取り消す。
  const onModalOpenChange = props.onModalOpenChange;
  const modalOpenRef = useRef(false);
  useEffect(() => {
    if (onModalOpenChange === undefined) return;
    const open = view !== HELP_VIEW.None;
    if (open !== modalOpenRef.current) {
      modalOpenRef.current = open;
      onModalOpenChange(open);
    }
    return () => {
      if (modalOpenRef.current) {
        modalOpenRef.current = false;
        onModalOpenChange(false);
      }
    };
  }, [view, onModalOpenChange]);

  // 選んだ画像は、設定を開いている間だけ地図に表示される。設定をどのように閉じても、ここで
  // 破棄する。［保存］した後なら、すでに無い。
  const basemapStaging = props.basemapStaging;
  useEffect(() => {
    if (view !== HELP_VIEW.Settings || basemapStaging === undefined) return undefined;
    return () => basemapStaging.discard();
  }, [view, basemapStaging]);

  const close = (): void => setView(HELP_VIEW.None);

  switch (view) {
    case HELP_VIEW.Settings: {
      // 設定の画面。プロジェクトの設定を 1 回分として確定する関数は、渡されたときだけ付ける。
      const settingsPort: SettingsStorePort = {
        ...store.getState(),
        ...(props.onPrepareProjectSettingsChange !== undefined
          ? { prepareProjectSettingsChange: props.onPrepareProjectSettingsChange }
          : {}),
        ...(props.basemapStaging !== undefined
          ? {
              hasStagedBaseMap: () => props.basemapStaging?.has() === true,
              discardStagedBaseMap: () => props.basemapStaging?.discard(),
            }
          : {}),
        reportProjectDraftDiscarded: () =>
          props.onDraftLost?.(
            DRAFT_DISCARD_STRINGS.discardedSettings,
            DRAFT_LOSS_CAUSE.ProjectSwitched,
            store.getState().currentTime,
          ),
      };
      // 「保存とバックアップ」が使う、メインプロセスの関数。単体テストでは無い。
      const backupPort = (globalThis as { timeMapApi?: BackupSettingsPort }).timeMapApi;
      return (
        <SettingsDialog
          store={settingsPort}
          canEdit={editable}
          onClose={close}
          backupPort={backupPort}
          draftStatus={props.settingsDraftStatus}
          onConfirmModalChange={props.onSettingsConfirmModalChange}
          // 保存すると現在の年が範囲の外になり、描きかけのものが無くなるときは、先に確認する。
          // 描きかけかどうかは、終了時の確認と同じ判定を使う。
          drawingLostBySaving={(next) =>
            readProjectDrawing(store) !== null &&
            store.getState().timeRangeMovesCurrentTime(next.timelineMinYear, next.timelineMaxYear)
          }
          {...(props.onRequestBasemapReplace !== undefined
            ? { onRequestBasemapReplace: props.onRequestBasemapReplace }
            : {})}
        />
      );
    }
    case HELP_VIEW.About:
      return <AboutView onClose={close} />;
    case HELP_VIEW.Shortcuts:
      return (
        <ShortcutsView
          {...(props.platform !== undefined ? { platform: props.platform } : {})}
          onClose={close}
        />
      );
    case HELP_VIEW.Diagnostics:
      return (
        <DiagnosticsView
          store={store}
          onClose={close}
          {...(props.logger !== undefined ? { logger: props.logger } : {})}
        />
      );
    case HELP_VIEW.None:
    default:
      return null;
  }
}

/** 画面の枠。背景と閉じるボタンのどちらでも `onClose` を呼ぶ。`testid` は E2E 用。 */
function HelpModal(props: {
  readonly testid: string;
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): JSX.Element {
  // Esc で閉じ、Tab は画面の中で回る。
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onKeyDown = useModalKeydown(dialogRef, props.onClose);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  return (
    <div className="help-modal-root" data-testid={`${props.testid}-root`}>
      <div
        className="help-backdrop"
        data-testid={`${props.testid}-backdrop`}
        aria-hidden="true"
        onPointerDown={keepFocusOnBackdropPress}
        onClick={props.onClose}
      />
      <div
        className="help-dialog"
        data-testid={props.testid}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <header className="help-dialog__header">
          <h2 className="help-dialog__title">{props.title}</h2>
        </header>
        <div className="help-dialog__body">{props.children}</div>
        <footer className="help-dialog__footer">
          <button
            type="button"
            data-testid={`${props.testid}-close`}
            onClick={props.onClose}
          >
            {props.closeLabel}
          </button>
        </footer>
      </div>
    </div>
  );
}

function AboutView(props: { readonly onClose: () => void }): JSX.Element {
  return (
    <HelpModal
      testid="about-panel"
      title={ABOUT_STRINGS.title}
      closeLabel={ABOUT_STRINGS.close}
      onClose={props.onClose}
    >
      <p className="about-panel__name">{ABOUT_STRINGS.appName}</p>
      <p>
        {ABOUT_STRINGS.versionLabel}:{' '}
        {/* package.json の版。ビルドのときに入る。 */}
        <span data-testid="about-panel-version">{__APP_VERSION__}</span>
      </p>
      <p>{ABOUT_STRINGS.description}</p>
    </HelpModal>
  );
}

function ShortcutsView(props: {
  readonly platform?: Platform;
  readonly onClose: () => void;
}): JSX.Element {
  // メニューと同じ一覧から作るので、食い違わない。
  const platform = props.platform ?? detectPlatform();
  const rows = shortcutRows(platform);

  return (
    <HelpModal
      testid="shortcuts-panel"
      title={SHORTCUTS_STRINGS.title}
      closeLabel={SHORTCUTS_STRINGS.close}
      onClose={props.onClose}
    >
      {rows.length === 0 ? (
        <p>{SHORTCUTS_STRINGS.empty}</p>
      ) : (
        <table className="shortcuts-panel__table">
          <thead>
            <tr>
              <th>{SHORTCUTS_STRINGS.commandColumn}</th>
              <th>{SHORTCUTS_STRINGS.keyColumn}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} data-testid="shortcuts-panel-row">
                <td>{row.label}</td>
                <td>
                  {row.keys.length === 0 && SHORTCUTS_STRINGS.noToolKey}
                  {/* 先頭のキーの testid は操作の id だけ、2 つ目からはキーの表示を後ろに付ける。 */}
                  {row.keys.map((key, i) => (
                    <Fragment key={key}>
                      {i > 0 && SHORTCUTS_STRINGS.keySeparator}
                      <span data-testid={`shortcuts-panel-key-${row.id}${i > 0 ? `-${key}` : ''}`}>
                        {key}
                      </span>
                    </Fragment>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </HelpModal>
  );
}

/** ログが無いときの空の配列。毎回作ると、`useSyncExternalStore` が描き直しを繰り返す。 */
const EMPTY_LOG: readonly LogEntry[] = [];

/** 同上。ロガーが無いときの「購読しない購読」。解除も何もしない。 */
const NO_LOG_SUBSCRIPTION = (): void => undefined;

function DiagnosticsView(props: {
  readonly store: StoreApi<SessionStore<DomainProject>>;
  readonly onClose: () => void;
  readonly logger?: DiagnosticLogger;
}): JSX.Element {
  // 地物の数など。プロジェクトの中身は表示しない。ストアを購読し、年や編集に合わせて更新する。
  const featureCount = useStore(
    props.store,
    (s) => featuresAt(s.domain, s.currentTime).length,
  );
  const hasUnsavedChanges = useStore(props.store, (s) => s.projectDirty);
  const currentTime = useStore(props.store, (s) => s.currentTime);

  // ログも購読する。1 回読むだけだと、画面を開いている間のエラーが出ない。
  //
  // buildDiagnosticsSnapshot は毎回新しいものを作るので、`useSyncExternalStore` には使えない。
  const logger = props.logger;
  const subscribeLog = useCallback(
    (onChange: () => void): (() => void) =>
      logger === undefined ? NO_LOG_SUBSCRIPTION : logger.subscribe(onChange),
    [logger],
  );
  const readLog = useCallback(
    (): readonly LogEntry[] => (logger === undefined ? EMPTY_LOG : logger.getSnapshot()),
    [logger],
  );
  const log = useSyncExternalStore(subscribeLog, readLog, readLog);

  // 新しい順に出す（直近のエラーがいちばん上）。
  const entries = useMemo(() => [...log].reverse(), [log]);

  return (
    <HelpModal
      testid="diagnostics-panel"
      title={DIAGNOSTICS_STRINGS.panelTitle}
      closeLabel={ABOUT_STRINGS.close}
      onClose={props.onClose}
    >
      <p className="help-dialog__hint">{DIAGNOSTICS_STRINGS.help}</p>

      <section className="diagnostics-panel__overview">
        <h3>{DIAGNOSTICS_STRINGS.summarySectionTitle}</h3>
        <dl>
          <dt>{DIAGNOSTICS_TEXT.featureCount}</dt>
          <dd data-testid="diagnostics-feature-count">{featureCount}</dd>
          <dt>{DIAGNOSTICS_STRINGS.fieldContextTime}</dt>
          <dd data-testid="diagnostics-current-time">{formatTimePoint(currentTime)}</dd>
          <dt>{DIAGNOSTICS_TEXT.unsavedChanges}</dt>
          <dd data-testid="diagnostics-unsaved">{hasUnsavedChanges ? DIAGNOSTICS_TEXT.unsavedYes : DIAGNOSTICS_TEXT.unsavedNo}</dd>
        </dl>
      </section>

      <section>
        <h3>{DIAGNOSTICS_STRINGS.logSectionTitle}</h3>
        {/* 記録した時刻と、そのときの作中の時刻を並べる。片方だけでは、何をしていて起きたかが
           分からない。 */}
        {entries.length === 0 ? (
          <p data-testid="diagnostics-empty-log">{DIAGNOSTICS_STRINGS.emptyLog}</p>
        ) : (
          <ol className="diagnostics-panel__entries" data-testid="diagnostics-log">
            {entries.map((entry, index) => (
              <li
                key={`${String(entry.recordedAtMs)}:${String(index)}`}
                className="diagnostics-entry"
                data-testid="diagnostics-log-entry"
              >
                <div className="diagnostics-entry__head">
                  <span className="diagnostics-entry__level" data-testid="diagnostics-log-level">
                    {LOG_LEVEL_LABELS[entry.level]}
                  </span>
                  <span>
                    {formatTimestamp(entry.recordedAtMs)}
                  </span>
                  {entry.context.contextTime !== undefined && (
                    <span>
                      {DIAGNOSTICS_STRINGS.fieldContextTime}: {entry.context.contextTime}
                    </span>
                  )}
                </div>
                <div className="diagnostics-entry__message" data-testid="diagnostics-log-message">
                  {entry.message}
                </div>
                {entry.context.summary !== undefined && (
                  <div className="diagnostics-entry__meta">
                    {DIAGNOSTICS_STRINGS.fieldContext}: {entry.context.summary}
                  </div>
                )}
                {entry.context.cause !== undefined && (
                  <div className="diagnostics-entry__meta" data-testid="diagnostics-log-cause">
                    {DIAGNOSTICS_STRINGS.fieldCause}: {entry.context.cause}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>

      <p className="diagnostics-panel__privacy">{DIAGNOSTICS_STRINGS.privacyNote}</p>
    </HelpModal>
  );
}

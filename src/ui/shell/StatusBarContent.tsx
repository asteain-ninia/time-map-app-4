// ステータスバーの 5 つの枠（座標・縮尺・直前の結果・元に戻す・最終保存）。
//
// 枠の幅は固定で、中身が空でも残す（寸法は `shell.css`）。座標と縮尺は頻繁に変わるので、それぞれの
// 部品だけが購読する。

import { useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { SessionStore } from '../state/store';
import { COMMAND_ID } from './commands';
import { isViewOnlyRefusal } from './permissions';
import { CursorCoordinateStatus } from './CursorCoordinateStatus';
import type { CursorPositionStore } from './cursor-position';
import { formatClock, formatScale, scaleDenominator } from './status-format';
import type { StatusMessageStore } from './status-message';
import { STATUS_STRINGS } from './strings';

/** 「元に戻す」枠の中身（App の履歴から渡す）。 */
export interface UndoStatus {
  readonly canUndo: boolean;
  /** 直前の操作名。取れなければ null で、可否だけを出す。 */
  readonly lastLabel: string | null;
}

export interface StatusBarContentProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly cursorStore: CursorPositionStore;
  readonly messageStore: StatusMessageStore;
  readonly undo: UndoStatus;
  /** 最後に保存できた時刻（ミリ秒）。null はまだ保存していない。 */
  readonly lastSavedAtMs: number | null;
  /** 自動保存がファイルへ書き込める状態か。false の場合は、保存先が未確定か、開いてからまだ保存できていない。 */
  readonly autoSaveArmed?: boolean;
  /** 直前の自動保存で書けなかった理由。null または省略は成功。 */
  readonly autoSaveFailure?: string | null;
}

/** 縮尺 1:N。ズームと赤道長からその場で導く（新しい真実源を作らない）。 */
function ScaleStatus<S>(props: { readonly store: StoreApi<SessionStore<S>> }): JSX.Element {
  const zoom = useStore(props.store, (s) => s.camera.zoom);
  const equatorLengthKm = useStore(props.store, (s) => s.projectSettings.equatorLengthKm);
  return (
    <span className="statusbar__value" data-testid="statusbar-scale">
      {formatScale(scaleDenominator(zoom, equatorLengthKm))}
    </span>
  );
}

/** 直前の結果。時間では消えない。 */
function LastResultStatus(props: { readonly store: StatusMessageStore }): JSX.Element {
  const { store } = props;
  const message = useSyncExternalStore(
    (onChange) => store.subscribe(onChange),
    () => store.get(),
    () => store.get(),
  );
  if (message === null) {
    return (
      <span className="statusbar__muted" data-testid="statusbar-result">
        {STATUS_STRINGS.noResult}
      </span>
    );
  }
  return (
    <span
      className="statusbar__value"
      data-testid="statusbar-result"
      data-tone={message.tone}
      role="status"
    >
      {/* 切れても全文を読めるようにする。切れた断りは地図の上にも出る（`ClippedNotice.tsx`）。 */}
      <span className="statusbar__result-text" title={message.text}>{message.text}</span>
      {/* 押したらフォーカスを手放す。残ると、地図の単一キーが、地図を押し直すまで効かない。 */}
      {message.action !== undefined && (
        <button
          type="button"
          className="statusbar__action"
          data-testid="statusbar-result-action"
          onClick={(e) => {
            e.currentTarget.blur();
            message.action?.run();
          }}
        >
          {message.action.label}
        </button>
      )}
      <button
        type="button"
        className="statusbar__dismiss"
        aria-label={STATUS_STRINGS.dismissResult}
        data-testid="statusbar-result-dismiss"
        onClick={() => store.clear()}
      >
        ×
      </button>
    </span>
  );
}

function undoText(undo: UndoStatus): string {
  if (!undo.canUndo) return STATUS_STRINGS.undoUnavailable;
  if (undo.lastLabel === null) return STATUS_STRINGS.undoAvailable;
  return `${STATUS_STRINGS.undoAvailablePrefix}${undo.lastLabel}${STATUS_STRINGS.undoShortcutSuffix}`;
}

/** 最終保存枠の、保存した時刻の文。 */
function lastSavedText(lastSavedAtMs: number | null): string {
  return lastSavedAtMs === null
    ? STATUS_STRINGS.neverSaved
    : `${STATUS_STRINGS.lastSavedPrefix}${formatClock(lastSavedAtMs)}`;
}

/** 自動保存が待機中、または書き込めなかったときに、同じ枠に続けて表示する注記。無ければ空文字。 */
function autoSaveNote(autoSaveArmed: boolean, autoSaveFailed: boolean): string {
  const hold = autoSaveArmed ? '' : STATUS_STRINGS.autoSaveHold;
  const failed = autoSaveFailed ? STATUS_STRINGS.autoSaveFailed : '';
  return `${hold}${failed}`;
}

/** 切れても全文が読めるように、見えている文に理由を添える。 */
function lastSavedTitle(text: string, autoSaveArmed: boolean, autoSaveFailure: string | null): string {
  const details = [
    ...(autoSaveArmed ? [] : [STATUS_STRINGS.autoSaveHoldDetail]),
    ...(autoSaveFailure === null ? [] : [autoSaveFailure]),
  ];
  return [text, ...details].join('\n');
}

export function StatusBarContent<S>(props: StatusBarContentProps<S>): JSX.Element {
  const { store, cursorStore, messageStore, undo, lastSavedAtMs } = props;
  const undoLocked = useStore(store, (state) => isViewOnlyRefusal(COMMAND_ID.EditUndo, state.mode));
  const displayedUndo = undoLocked ? STATUS_STRINGS.undoLocked : undoText(undo);
  const autoSaveArmed = props.autoSaveArmed ?? true;
  const autoSaveFailure = props.autoSaveFailure ?? null;
  const savedText = lastSavedText(lastSavedAtMs);
  const savedNote = autoSaveNote(autoSaveArmed, autoSaveFailure !== null);

  return (
    <>
      <span className="statusbar__frame statusbar__frame--coords" data-testid="statusbar-coords">
        <CursorCoordinateStatus store={cursorStore} />
      </span>

      <span className="statusbar__frame statusbar__frame--scale">
        <ScaleStatus store={store} />
      </span>

      <span className="statusbar__frame statusbar__frame--result">
        <LastResultStatus store={messageStore} />
      </span>

      <span className="statusbar__frame statusbar__frame--undo">
        {/* 文字を要素で包む。横並びの箱に直に置いた文字には省略記号が付かない。 */}
        <span className="statusbar__value" data-testid="statusbar-undo" title={displayedUndo}>
          <span className="statusbar__result-text">{displayedUndo}</span>
        </span>
      </span>

      <span className="statusbar__frame statusbar__frame--saved">
        <span
          className="statusbar__value"
          data-testid="statusbar-last-saved"
          data-auto-save-armed={autoSaveArmed ? 'true' : 'false'}
          {...(autoSaveFailure === null ? {} : { 'data-tone': 'failure' })}
          title={lastSavedTitle(`${savedText}${savedNote}`, autoSaveArmed, autoSaveFailure)}
        >
          <span className="statusbar__saved-text">
            {savedText}
            {savedNote !== '' && <span className="statusbar__saved-note">{savedNote}</span>}
          </span>
        </span>
      </span>
    </>
  );
}

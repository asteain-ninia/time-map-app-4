// 「バックアップから開く」の世代の一覧。保存のたびに残る世代を、日時・大きさ・地物数で並べ、
// 行を押すとその世代を開く。未保存の確認・読み込み・修復は、呼び出し側が行う。
//
// どのファイルの世代を見ればよいか分からないとき（新規、元のファイルが壊れて開けない）は、
// 「世代はまだありません」とは言わず、元のファイルを選ばせる。
//
// 地物数は、一覧を出した後で 1 行ずつ埋まる（数えている間は「…」、読めなければ「—」）。
//
// 出ている間は、キー操作の持ち主を名乗る（`useModalRegistration`）。名乗らないと、Ctrl+Z が背後の
// 地図へ届く。

import { useCallback, useEffect, useRef } from 'react';

import { DraggablePanel } from '../shell/DraggablePanel';
import { formatTimestamp } from '../shell/status-format';
import { useKeepFocusInModal, useModalKeydown } from '../a11y/index';
import { useModalRegistration } from '../a11y/useModalRegistration';
import type { BackupEntry, BackupListing } from '../../shell/ipc/contract';
import { BACKUP_LIST_STRINGS, BACKUP_LIST_TEXT } from './strings';

export interface BackupListDialogProps {
  /** 主プロセスが返した一覧（基準が無ければ `basis: 'none'`。行は新しい順）。 */
  readonly listing: BackupListing;
  /**
   * 後から数えた地物数（id → 数。読めなければ null）。一覧に数が無い行だけが使う。
   * ここにも無ければ、数えている途中なので「…」を出す。
   */
  readonly featureCounts?: ReadonlyMap<string, number | null> | undefined;
  /** 行を押したらその id、やめたら null。 */
  readonly onChoose: (id: string | null) => void;
  /** ［元のファイルを選択…］を押したとき。無ければボタンを出さない。 */
  readonly onPickSource?: (() => void) | undefined;
  /** 元のファイルを選んでいる最中（ボタンを止める）。 */
  readonly picking?: boolean | undefined;
  /** 出ている間、キー操作の持ち主を名乗る（App の `toolModalChange('backup-list')`）。 */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  readonly zIndex?: number;
}

const NO_ENTRIES: readonly BackupEntry[] = [];

/**
 * ファイルの大きさを読みやすくする（「820 KB」「1.3 MB」）。OS の表示と同じく 1,024 で割る。
 * ロケールで変わる `toLocaleString` は使わない。
 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return BACKUP_LIST_TEXT.bytes(String(Math.round(bytes)));
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : String(Math.round(kb))} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : String(Math.round(mb))} MB`;
}

/** 1 行の地物数の表示（数えている途中は「…」、読めなければ「—」）。 */
function featureText(
  entry: BackupEntry,
  counts: ReadonlyMap<string, number | null> | undefined,
): string {
  const count = entry.featureCount !== undefined ? entry.featureCount : counts?.get(entry.id);
  if (count === undefined) return BACKUP_LIST_STRINGS.countingFeatures;
  if (count === null) return BACKUP_LIST_STRINGS.unknownFeatures;
  return BACKUP_LIST_STRINGS.features(count);
}

export function BackupListDialog(props: BackupListDialogProps): JSX.Element {
  const { listing, featureCounts, onChoose, onPickSource, picking, onModalChange, zIndex } = props;
  const entries = listing.basis === 'file' ? listing.entries : NO_ENTRIES;
  const rootRef = useRef<HTMLDivElement | null>(null);
  useModalRegistration(onModalChange, true);

  const cancel = useCallback(() => onChoose(null), [onChoose]);
  const onKeyDown = useModalKeydown(rootRef, cancel);
  // ［元のファイルを選択…］は選んでいる間は押せなくなり、フォーカスを失う。
  useKeepFocusInModal(rootRef);

  // 開いたら、一番新しい世代の行へフォーカスを移す。一覧が無ければ［元のファイルを選択…］、
  // それも無ければダイアログ自体へ移す。元のファイルを選んで一覧が替わったときも同じ。
  useEffect(() => {
    const first = rootRef.current?.querySelector<HTMLButtonElement>(
      '[data-testid="backup-row"], [data-testid="backup-pick-source"]',
    );
    (first ?? rootRef.current)?.focus();
  }, [listing]);

  const sourceName = listing.basis === 'file' ? listing.sourceName : null;

  return (
    <div
      className="backup-modal-root"
      data-testid="backup-modal-root"
      role="dialog"
      aria-modal="true"
      aria-label={BACKUP_LIST_STRINGS.title}
      tabIndex={-1}
      ref={rootRef}
      onKeyDown={onKeyDown}
    >
      <DraggablePanel
        id="backup-list"
        title={BACKUP_LIST_STRINGS.title}
        initialPosition="center"
        zIndex={zIndex ?? 1000}
        onClose={cancel}
      >
        <div className="backup-dialog" data-testid="backup-dialog">
          {sourceName !== null && (
            <p className="backup-dialog__intro" data-testid="backup-intro">
              {BACKUP_LIST_STRINGS.intro(sourceName)}
            </p>
          )}
          {listing.basis === 'none' ? (
            <div className="backup-dialog__no-basis" data-testid="backup-no-basis">
              <p>{BACKUP_LIST_STRINGS.noBasis}</p>
              {onPickSource !== undefined && (
                <button
                  type="button"
                  className="backup-dialog__pick"
                  data-testid="backup-pick-source"
                  disabled={picking === true}
                  onClick={onPickSource}
                >
                  {BACKUP_LIST_STRINGS.pickSource}
                </button>
              )}
            </div>
          ) : entries.length === 0 ? (
            <p className="backup-dialog__empty" data-testid="backup-empty">
              {BACKUP_LIST_STRINGS.empty}
            </p>
          ) : (
            <>
              <div className="backup-dialog__head" aria-hidden="true">
                <span>{BACKUP_LIST_STRINGS.columnSavedAt}</span>
                <span>{BACKUP_LIST_STRINGS.columnSize}</span>
                <span>{BACKUP_LIST_STRINGS.columnFeatures}</span>
              </div>
              <ul className="backup-dialog__list" data-testid="backup-list">
                {entries.map((entry) => {
                  const savedAt = formatTimestamp(entry.savedAtMs);
                  return (
                    <li key={entry.id}>
                      <button
                        type="button"
                        className="backup-row"
                        data-testid="backup-row"
                        aria-label={BACKUP_LIST_STRINGS.openRow(savedAt)}
                        onClick={() => onChoose(entry.id)}
                      >
                        <span className="backup-row__saved-at" data-testid="backup-row-saved-at">
                          {savedAt}
                        </span>
                        <span className="backup-row__size" data-testid="backup-row-size">
                          {formatByteSize(entry.byteSize)}
                        </span>
                        <span className="backup-row__features" data-testid="backup-row-features">
                          {featureText(entry, featureCounts)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <p className="backup-dialog__note" data-testid="backup-note">
                {BACKUP_LIST_STRINGS.note}
              </p>
            </>
          )}
          <div className="backup-dialog__actions">
            {/* 元のファイルを選んだ後も、選び直せるようにする。 */}
            {listing.basis === 'file' && onPickSource !== undefined && (
              <button
                type="button"
                className="backup-dialog__pick-other"
                data-testid="backup-pick-other"
                disabled={picking === true}
                onClick={onPickSource}
              >
                {BACKUP_LIST_STRINGS.pickOther}
              </button>
            )}
            <button
              type="button"
              className="backup-dialog__cancel"
              data-testid="backup-cancel"
              onClick={cancel}
            >
              {BACKUP_LIST_STRINGS.cancel}
            </button>
          </div>
        </div>
      </DraggablePanel>
    </div>
  );
}

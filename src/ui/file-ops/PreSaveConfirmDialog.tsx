// 保存前の検査で、年をまたぐ所属の食い違いを見つけたときの確認。中身は失われず、
// 開くときに修復できるので、止めずに、続けるかを聞く。地物が失われる形なら、この画面は出ず、
// 保存を止める。
//
// Esc と閉じるボタンは「やめる」。出ている間は、キー操作の持ち主を自分で名乗る
// （`useModalRegistration`）。

import { useCallback, useEffect, useRef } from 'react';

import { DraggablePanel } from '../shell/DraggablePanel';
import { useModalKeydown, useModalRegistration } from '../a11y/index';
import { PRE_SAVE_STRINGS } from './strings';

export interface PreSaveConfirmDialogProps {
  /** 1 行ごとの理由（名前と年で言う）。 */
  readonly lines: readonly string[];
  /** true = このまま保存する、false = やめる。Esc と閉じるは false。 */
  readonly onDecide: (confirmed: boolean) => void;
  readonly zIndex?: number;
  /** 出ている間、キー操作の持ち主を名乗る（App の `toolModalChange('pre-save')`）。 */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
}

/** 画面に並べる行の上限（それより多ければ「ほか n 件」で畳む）。 */
const MAX_LINES = 6;

export function PreSaveConfirmDialog(props: PreSaveConfirmDialogProps): JSX.Element {
  const { lines, onDecide, zIndex, onModalChange } = props;
  useModalRegistration(onModalChange, true);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const cancel = useCallback(() => onDecide(false), [onDecide]);
  const onKeyDown = useModalKeydown(rootRef, cancel);

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const shown = lines.slice(0, MAX_LINES);
  const rest = lines.length - shown.length;

  return (
    <div
      className="unsaved-modal-root"
      data-testid="pre-save-modal-root"
      role="dialog"
      aria-modal="true"
      aria-label={PRE_SAVE_STRINGS.title}
      tabIndex={-1}
      ref={rootRef}
      onKeyDown={onKeyDown}
    >
      <DraggablePanel
        id="pre-save-confirm"
        title={PRE_SAVE_STRINGS.title}
        initialPosition="center"
        // 終了・差し替えの確認に続いて表示されるため、同じ重なり順（1200）にし、重なりの解決の画面
        // （1000）より手前に表示する。
        zIndex={zIndex ?? 1200}
        onClose={cancel}
      >
        <div className="unsaved-dialog" data-testid="pre-save-dialog">
          <p className="unsaved-dialog__body" data-testid="pre-save-intro">
            {PRE_SAVE_STRINGS.intro}
          </p>
          <ul className="unsaved-dialog__body" data-testid="pre-save-lines">
            {shown.map((line, i) => (
              <li key={i} data-testid="pre-save-line">
                {line}
              </li>
            ))}
            {rest > 0 && <li data-testid="pre-save-more">{PRE_SAVE_STRINGS.more(rest)}</li>}
          </ul>
          <div className="unsaved-dialog__choices">
            <button
              type="button"
              className="unsaved-dialog__save"
              data-testid="pre-save-confirm"
              onClick={() => onDecide(true)}
            >
              {PRE_SAVE_STRINGS.confirm}
            </button>
            <button
              type="button"
              className="unsaved-dialog__cancel"
              data-testid="pre-save-cancel"
              onClick={cancel}
            >
              {PRE_SAVE_STRINGS.cancel}
            </button>
          </div>
        </div>
      </DraggablePanel>
    </div>
  );
}

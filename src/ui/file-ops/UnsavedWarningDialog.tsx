// 未保存の変更があるときの確認（保存して続行・保存せずに続行・キャンセル）。開く・終了・新規の
// 全部が、この画面を使う。答えた後の流れは `unsaved-guard.ts`。

import { useCallback, useEffect, useRef } from 'react';

import { DraggablePanel } from '../shell/DraggablePanel';
import { useModalKeydown } from '../a11y/index';
import { GUARD_PURPOSE, UNSAVED_CHOICE, hasAnyDraft, type ReplacementPrompt, type UnsavedChoice } from './unsaved-guard';
import { UNSAVED_STRINGS } from './strings';

export interface UnsavedWarningDialogProps {
  /**
   * 今の保存先の絶対パス（null は未確定）。「保存して続行」がどのファイルへ書くのかを、
   * 押す前に見せる。
   */
  readonly savePath?: string | null;
  readonly replacement?: ReplacementPrompt;
  /** 選んだ答えを返す。Esc と閉じるボタンは「キャンセル」。 */
  readonly onChoose: (choice: UnsavedChoice) => void;
  readonly zIndex?: number;
}

export function UnsavedWarningDialog(props: UnsavedWarningDialogProps): JSX.Element {
  const { onChoose, zIndex, savePath = null, replacement } = props;
  const canSave = replacement?.dirty !== false;
  const hasDraft = replacement !== undefined && hasAnyDraft(replacement);
  const quit = replacement?.purpose === GUARD_PURPOSE.Quit;
  const title = hasDraft ? UNSAVED_STRINGS.replacementTitle(replacement) : UNSAVED_STRINGS.title;
  const body = hasDraft ? UNSAVED_STRINGS.replacementBody(replacement, quit) : UNSAVED_STRINGS.body;
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Esc は「キャンセル」。
  const cancel = useCallback(() => onChoose(UNSAVED_CHOICE.Cancel), [onChoose]);
  const onKeyDown = useModalKeydown(rootRef, cancel);

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  return (
    <div
      className="unsaved-modal-root"
      data-testid="unsaved-modal-root"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      ref={rootRef}
      onKeyDown={onKeyDown}
    >
      <DraggablePanel
        id="unsaved-warning"
        title={title}
        initialPosition="center"
        // 重なりの解決の画面（1000）と、縦横比の確認（1100）より手前に出す。同じ高さでは、
        // 後に描いた画面がクリックを受けてしまう。
        zIndex={zIndex ?? 1200}
        onClose={() => onChoose(UNSAVED_CHOICE.Cancel)}
      >
        <div className="unsaved-dialog" data-testid="unsaved-dialog">
          <p className="unsaved-dialog__body" data-testid="unsaved-body">
            {body}
          </p>
          {/* 同じ名前のファイルは、フルパスでしか見分けられない。 */}
          {canSave && <p className="unsaved-dialog__path" data-testid="unsaved-destination">
            {UNSAVED_STRINGS.destinationLabel}:{' '}
            {savePath === null ? UNSAVED_STRINGS.destinationUndetermined : savePath}
          </p>}
          <div className="unsaved-dialog__choices">
            {canSave && <button
              type="button"
              className="unsaved-dialog__save"
              data-testid="unsaved-save"
              onClick={() => onChoose(UNSAVED_CHOICE.Save)}
            >
              {quit ? UNSAVED_STRINGS.saveQuit : UNSAVED_STRINGS.save}
            </button>}
            <button
              type="button"
              className="unsaved-dialog__discard"
              data-testid="unsaved-discard"
              onClick={() => onChoose(UNSAVED_CHOICE.Discard)}
            >
              {canSave
                ? quit ? UNSAVED_STRINGS.discardQuit : UNSAVED_STRINGS.discard
                : replacement?.property || replacement?.ledger || replacement?.settings || replacement?.pausedChange || replacement?.calculatingEdit
                  ? quit ? UNSAVED_STRINGS.discardDraftsQuit : UNSAVED_STRINGS.discardDrafts
                  : quit ? UNSAVED_STRINGS.drawingDiscardQuit : UNSAVED_STRINGS.drawingDiscard}
            </button>
            <button
              type="button"
              className="unsaved-dialog__cancel"
              data-testid="unsaved-cancel"
              onClick={() => onChoose(UNSAVED_CHOICE.Cancel)}
            >
              {UNSAVED_STRINGS.cancel}
            </button>
          </div>
        </div>
      </DraggablePanel>
    </div>
  );
}

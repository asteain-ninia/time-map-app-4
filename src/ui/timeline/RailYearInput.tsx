// UI layer (U21 / 時刻レール): 年の入力欄と［移動］。

import { useEffect, useRef } from 'react';

import { RAIL_STRINGS } from './rail-strings';
import type { RailYearDraft } from './useRailYearDraft';

export interface RailYearInputProps {
  readonly year: RailYearDraft;
  /** 増えるたびに年入力へ焦点を入れる（Ctrl+G）。 */
  readonly focusYearSignal: number;
}

/**
 * 年の入力欄。Enter で確定する（設計書 §I.2）。エラーは状態行に出し、ここでは `title` と読み上げと枠の色にだけ
 * 反映する。レールは 112px 固定で、表示行を増やすと地図が動く。
 */
export function RailYearInput(props: RailYearInputProps): JSX.Element {
  const { focusYearSignal } = props;
  const { draft, dirty, jumps, errors, composition, patch, confirm } = props.year;
  const yearRef = useRef<HTMLInputElement | null>(null);
  const yearFocusOriginRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const year = yearRef.current;
    if (focusYearSignal <= 0 || year === null) return;
    const origin = year.ownerDocument.activeElement;
    if (origin !== year) {
      yearFocusOriginRef.current = origin instanceof HTMLElement ? origin : null;
    }
    year.focus();
    year.select();
  }, [focusYearSignal]);

  const confirmYear = (): void => {
    confirm(() => {
      // 欄に残ると、続けて押したショートカットの文字が年の欄に入る（B583）。
      yearRef.current?.blur();
    });
  };

  return (
    <div className="rail__group rail__year" data-testid="rail-year">
      {/* `type="number"` にしない。`,` `.` `[` `]` 空白や全角の数字を打つと、ブラウザが値を丸ごと空にする。レールは
          これらのキーを使うので、押し間違いで打ちかけの年が消える。文字は `ymd-draft.ts` が読む。 */}
      <input
        ref={yearRef}
        type="text"
        inputMode="numeric"
        className="rail__year-input"
        aria-label={RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle)}
        aria-invalid={errors.year !== null}
        title={errors.year ?? RAIL_STRINGS.jumpFieldTitle}
        data-pristine={dirty ? 'false' : 'true'}
        data-text-history-key={jumps}
        value={draft.yearText}
        onChange={(e) => patch({ yearText: e.target.value })}
        {...composition.handlers}
        onBlur={() => {
          composition.handlers.onBlur();
          yearFocusOriginRef.current = null;
        }}
        onKeyDown={(e) => {
          // 変換の確定・取消は、年の確定や欄を抜ける操作とは区別する。
          if (composition.isComposing(e)) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            const year = e.currentTarget;
            const origin = yearFocusOriginRef.current;
            // 打った年は確定も破棄もせず、Ctrl+G を押した所へ戻す。
            if (origin?.isConnected) origin.focus({ preventScroll: true });
            if (year.ownerDocument.activeElement === year) year.blur();
            return;
          }
          if (e.key !== 'Enter') return;
          e.preventDefault();
          confirmYear();
        }}
      />
      <span className="rail__year-unit" aria-hidden="true">
        {RAIL_STRINGS.yearUnit}
      </span>
      <button
        type="button"
        className="rail__button"
        data-testid="rail-jump"
        onClick={confirmYear}
      >
        {RAIL_STRINGS.jumpLabel}
      </button>
      {/* 読み上げのためだけに置く。寸法は持たない。 */}
      {errors.announced !== null && (
        <span className="rail__year-error" role="alert" data-testid="rail-year-error">
          {errors.announced}
        </span>
      )}
    </div>
  );
}

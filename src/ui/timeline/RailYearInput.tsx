// UI layer (U21 / 時刻レール): 年の入力欄と［移動］。

import { useEffect, useRef } from 'react';

import { RAIL_STRINGS } from './rail-strings';
import type { RailYearDraft } from './useRailYearDraft';

export interface RailYearInputProps {
  readonly year: RailYearDraft;
  /** 増えるたびに年入力へ焦点を入れる（Ctrl+G）。 */
  readonly focusYearSignal: number;
}

// 年入力。Enter で確定（§I.2）。断りは欄の下ではなく状態行に出るので、
// ここでは `title` と読み上げに載せて枠の高さを動かさない（レールは 112px 固定）。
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
      {/* **`type="text"` ＋ `inputmode="numeric"`**（2026-09-07 の手直し）。
          `type="number"` の欄は **`,` `.` `[` `]` 空白を打つと値が丸ごと空になり**、
          全角の「１２００」も空になる（ブラウザが読めない文字を捨てるため）。
          レールは単一キーに `,` `.` `[` `]` `Space` を割り当てているので、
          打ちかけの年が **押し間違いで消える**。読むのは自前（全角→半角・区切りは無視）で
          `ymd-draft.ts` の 1 本に寄せてある。 */}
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
      {/* 断りは **見える形では状態行の「直前の結果」枠**に出す（中身 7）。ここに
          見える行を足すとレールが 112px を超えて地図が動く（旧実装が 200 → 220px に
          伸びた事故そのもの）。読み上げのためだけに、寸法を持たない `role="alert"` を
          置く ―― 欄の枠の色（`aria-invalid`）と `title` も同じ文を持つ。 */}
      {errors.announced !== null && (
        <span className="rail__year-error" role="alert" data-testid="rail-year-error">
          {errors.announced}
        </span>
      )}
    </div>
  );
}

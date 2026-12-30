// 深さ（0 以上の整数）の数値欄。
//
// 打っている途中の文字は残し、0 以上の整数として読めるときだけ値を渡す。変更のたびに
// `Number(文字)`を渡すと、欄を空にしただけで深さが 0 になる。欄から離れたとき、数として読めれば 0
// 以上へ丸めて渡し、読めなければ元の値へ戻す。

import { useRef, useState } from 'react';

export interface DepthNumberInputProps {
  /** いまの深さ。打っている間は下書きの文字が優先される。 */
  readonly value: number;
  readonly disabled: boolean;
  readonly testId: string;
  readonly ariaLabel: string;
  readonly className?: string;
  /** 深さが決まったときに呼ぶ。0 以上の安全な整数だけが渡る。 */
  readonly onCommit: (depth: number) => void;
}

export function DepthNumberInput(props: DepthNumberInputProps): JSX.Element {
  const { value, disabled, testId, ariaLabel, className, onCommit } = props;
  // 打っている途中の文字（null = 触っていない ＝ いまの値をそのまま出す）。
  const [draft, setDraft] = useState<string | null>(null);
  // 自分が最後に渡した値。外から値が変わったときと見分けるため。
  const lastCommitted = useRef<number | null>(null);
  const commit = (depth: number): void => {
    lastCommitted.current = depth;
    onCommit(depth);
  };

  // 無効になったときと、値が外から変わったときは下書きを破棄する。古い下書きで 1 回描画しないよう、
  // effect ではなく描画中に行う。
  const [prev, setPrev] = useState({ value, disabled });
  if (prev.value !== value || prev.disabled !== disabled) {
    setPrev({ value, disabled });
    if (disabled || value !== lastCommitted.current) setDraft(null);
  }

  const onChange = (text: string): void => {
    setDraft(text);
    if (!/^\d+$/.test(text.trim())) return;
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed) || parsed === value) return;
    commit(parsed);
  };

  const onBlur = (): void => {
    const text = draft;
    setDraft(null);
    if (text === null || text.trim() === '') return;
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) return;
    const next = Math.max(0, Math.round(parsed));
    if (!Number.isSafeInteger(next) || next === value) return;
    commit(next);
  };

  return (
    <input
      type="number"
      className={className}
      data-testid={testId}
      aria-label={ariaLabel}
      min={0}
      step={1}
      disabled={disabled}
      value={draft ?? String(value)}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
    />
  );
}

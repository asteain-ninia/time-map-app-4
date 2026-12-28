// 深さ（0 以上の整数）の数値欄。表示の設定の 2 欄と、個別フォーカスの深さ欄で共用する。
//
// **打っている途中の文字をそのまま残す**（吸着の許容値欄 `add/SnapOptions.tsx` と同じ作法）。
// 以前は欄の値を数そのもので描き、変更のたびに `Number(文字)` を渡していたので、
// 欄を空にすると `Number('') === 0` で深さが即 0 になり、地図が畳まれて打ち直しにくかった。
// 大きすぎる数（`1e999` など）も、受け止める側に検証が無い欄では無限大のまま渡っていた。
//
// 決まり:
//   - 打っている間は、0 以上の整数として読める文字のときだけ即座に渡す（地図の追随は今までどおり）。
//   - 空欄・小数・負の数など、途中の形では渡さない。
//   - 欄から離れたとき、有限の数として読めれば 0 以上へ丸めて渡す。読めなければ元の値へ戻す。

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

  // 無効化されたときと、自身が渡した値以外の値へ外部から変わったとき（取り消し・対象の切り
  // 替えなど）は下書きを破棄する。入力途中の値が新しい値を覆い隠さないようにするため。effect
  // ではなく描画中の調整にする（古い下書きで 1 回描画してから消す形にしない）。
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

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
//
// 文字の取り消し（B499）: この欄は焦点の入っている間の文字の履歴を自分で持ち、
// Ctrl+Z / Ctrl+Y を自分で受けて既定の動きを止める。名乗りは常に
// `data-text-history="blocked"`。以前は名乗りが無く、何も打っていないとき・
// 矢印キーで変えたとき・打った分を戻し切った後のもう1回は、この欄の履歴が
// 無いためブラウザの取り消しが前に打った別の欄（年の欄）へ届いていた。
// 戻すものが無いときは何もしない。焦点を外すと履歴は捨て、入れ直した時点の
// 文字が新しい基準になる。外から値が変わったときも古い履歴は捨てる。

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
  // 焦点の入っている間の文字の履歴（null = 焦点が無い）。index の位置が今の文字。
  const [history, setHistory] = useState<{ entries: string[]; index: number } | null>(null);
  // 自分が最後に渡した値。外から値が変わったときと見分けるため。
  const lastCommitted = useRef<number | null>(null);
  const commit = (depth: number): void => {
    lastCommitted.current = depth;
    onCommit(depth);
  };

  // 切られたときと、自分が渡したのではない値へ外から変わったとき（取り消し・
  // 対象の切り替えなど）は下書きを捨てる。打ちかけが新しい値を覆い隠さないように。
  // effect ではなく描画中の調整にする（古い下書きで 1 回描いてから消す形にしない）。
  const [prev, setPrev] = useState({ value, disabled });
  if (prev.value !== value || prev.disabled !== disabled) {
    setPrev({ value, disabled });
    if (disabled || value !== lastCommitted.current) {
      setDraft(null);
      // 自分が渡した値の覚えも消す。消さないと、外からその値へ戻ってきたときに
      // 自分の変更と見分けてしまい、下書きと文字の履歴が古いまま残る。
      lastCommitted.current = null;
      // 外から変わった値の前へ、古い文字の履歴で戻らないようにする。
      setHistory((h) => (h === null ? null : { entries: [String(value)], index: 0 }));
    }
  }

  // 文字を欄へ当て、0 以上の整数として読めれば即座に渡す（打ったときも、
  // 履歴を戻した・やり直したときも同じ扱い）。
  const applyText = (text: string): void => {
    setDraft(text);
    if (!/^\d+$/.test(text.trim())) return;
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed) || parsed === value) return;
    commit(parsed);
  };

  const onChange = (text: string): void => {
    const before = draft ?? String(value);
    setHistory((h) => {
      const base = h ?? { entries: [before], index: 0 };
      if (base.entries[base.index] === text) return base;
      const entries = [...base.entries.slice(0, base.index + 1), text];
      return { entries, index: entries.length - 1 };
    });
    applyText(text);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    const undo = key === 'z' && !e.shiftKey;
    const redo = key === 'y' || (key === 'z' && e.shiftKey);
    if (!undo && !redo) return;
    // 既定の動き（ブラウザの文字の取り消し）は常に止める。止めないと、戻すものが
    // 無いときに前に打った別の欄の文字が戻ってしまう（B499）。
    e.preventDefault();
    if (history === null) return;
    const index = history.index + (undo ? -1 : 1);
    const text = history.entries[index];
    if (text === undefined) return;
    setHistory({ entries: history.entries, index });
    applyText(text);
  };

  const onBlur = (): void => {
    const text = draft;
    setDraft(null);
    setHistory(null);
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
      data-text-history="blocked"
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      onFocus={() => setHistory({ entries: [draft ?? String(value)], index: 0 })}
      onBlur={onBlur}
    />
  );
}

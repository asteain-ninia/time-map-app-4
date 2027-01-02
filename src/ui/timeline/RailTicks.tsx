// 時間軸の目盛りと、今の年のつまみ。目盛りを押すと、その年へ移る。押すのを受けるのは
// `input[type=range]`。
//
// 右端の「単位」には専用の余白がある。目盛りの文字は、かからない所まで左へ寄せる
// （`tickLabelShiftPx`）。

import { useEffect, useRef, useState, type CSSProperties } from 'react';

import type { Calendar } from '../../domain/time/calendar';
import type { RailTick } from '../time/rail-ticks';
import { railTicks, tickLabelShiftPx, tickLabelWidthPx } from '../time/rail-ticks';
import type { TimeBarView } from '../time/timebar';

import { RAIL_STRINGS } from './rail-strings';

export interface RailTicksProps {
  readonly view: TimeBarView;
  readonly calendar: Calendar;
  /** 目盛りラベルの目標本数。 */
  readonly targetTicks?: number;
  /** つまみの値（表示範囲の中の割合 0〜1）。 */
  readonly fraction: number;
  /** 今の年月日。つまみの位置の値ではない。 */
  readonly currentTimeLabel: string;
  /** 現在時刻が表示範囲の外か（つまみは端に寄っている）。 */
  readonly playheadOutside: boolean;
  /** つまみ（軸）を押した。離すまでに何度動いても、ひと続きの引き。 */
  readonly onDragStart: () => void;
  /** つまみを動かした（割合を確定する）。 */
  readonly onFraction: (fraction: number) => void;
  /** 矢印キーで 1 単位動かす。`input` の既定の動きは割合なので、年に丸めると動かない。 */
  readonly onArrowStep: (direction: -1 | 1) => void;
}

export function RailTicks(props: RailTicksProps): JSX.Element {
  const {
    view,
    calendar,
    targetTicks = 10,
    fraction,
    currentTimeLabel,
    playheadOutside,
    onDragStart,
    onFraction,
    onArrowStep,
  } = props;

  // 確認で年が止まっている間も、ドラッグ中のつまみの値は受け取る。現在の割合へ毎回書き戻すと、元の
  // 位置へ引き戻したときに同じ値だとみなされ、最後の変更が反映されない。年が実際に動けば確定した
  // 割合を表示し、手を離したら未確定の割合を破棄する。
  const dragging = useRef(false);
  const [requested, setRequested] = useState<{ readonly from: number; readonly to: number } | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const end = (): void => {
      if (!dragging.current) return;
      dragging.current = false;
      // ブラウザは pointerup の後に、つまみの確定の change イベントを発火する。先に表示を戻すと、戻した値が最後の
      // 要求になる。
      timer = window.setTimeout(() => { if (!dragging.current) setRequested(null); }, 0);
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      window.clearTimeout(timer);
    };
  }, []);
  const ticks: readonly RailTick[] = railTicks(view, calendar, targetTicks);

  return (
    <div
      className="rail__ticks"
      data-testid="timeline-ticks"
      data-rail-wheel="true"
      data-playhead-outside={playheadOutside ? 'true' : 'false'}
    >
      <div className="rail__axis" data-testid="rail-axis">
        {ticks.map((tick) => (
          <span
            key={tick.key}
            className="rail__tick"
            style={{ left: `${String(tick.px)}px` } satisfies CSSProperties}
            data-tick-year={tick.year}
            /* 左端の文字は左揃えにする。中央揃えだと、左半分が切れる。 */
            data-align={tick.px - tickLabelWidthPx(tick.label) / 2 < 0 ? 'left' : 'center'}
            aria-hidden="true"
          >
            <span className="rail__tick-mark" />
            <span
              className="rail__tick-label"
              data-testid="timeline-tick-label"
              style={{ transform: `translateX(-${String(tickLabelShiftPx(tick, view.pixelLength))}px)` }}
            >
              {tick.label}
            </span>
          </span>
        ))}
        {/* 押せる軸そのもの。目盛りの上に重ねて全幅に敷く（どこを押してもその年へ飛ぶ）。 */}
        <input
          className="rail__slider"
          type="range"
          /* つまみにフォーカスがあっても、全体のショートカットを効かせる（focus-guard.ts）。 */
          data-global-shortcuts="true"
          aria-label={RAIL_STRINGS.sliderLabel}
          aria-valuetext={currentTimeLabel}
          min={0}
          max={1}
          step={0.0001}
          value={requested?.from === fraction ? requested.to : fraction}
          onPointerDown={() => {
            dragging.current = true;
            setRequested(null);
            onDragStart();
          }}
          onChange={(e) => {
            const to = Number(e.target.value);
            if (dragging.current) setRequested({ from: fraction, to });
            onFraction(to);
          }}
          onKeyDown={(e) => {
            // Alt+← は「戻る」のショートカットなので、ここでは扱わない。
            if (e.altKey) return;
            // 矢印キーは 1 単位動かす。
            if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
              e.preventDefault();
              onArrowStep(-1);
            } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
              e.preventDefault();
              onArrowStep(1);
            }
          }}
        />
      </div>
      {/* U-27: 消さない。軸の外の余白に置くので、目盛りラベルと重ならない。 */}
      <span
        className="rail__ticks-unit"
        data-testid="timeline-ticks-unit"
        aria-hidden="true"
      >
        {ticks[0]?.unit === 'day' ? RAIL_STRINGS.ticksUnitDay : ticks[0]?.unit === 'month' ? RAIL_STRINGS.ticksUnitMonth : RAIL_STRINGS.ticksUnit}
      </span>
    </div>
  );
}

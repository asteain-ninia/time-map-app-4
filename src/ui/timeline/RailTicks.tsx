// UI layer (U21 / 時刻レール): 目盛りと再生ヘッド（設計書 §C.7 の (c)）。
//
// **目盛りは押すとその年へ飛ぶ**（現状の目盛りは押せない飾りだった）。押せる実体は
// `input[type=range]` で、**読み上げ名「時間軸スライダー」は据え置く**（T-1: testid と
// 読み上げ名は役割で維持し、改名しない）。つまみの位置は表示範囲の中の割合なので、
// レールを拡大すると目盛りも錨の印も同じだけ動く ―― 軸の写像は 1 つである。
//
// **「単位: 年」は消さない**（U-27）。軸の右側に専用の余白（`--rail-unit-gutter`）を取り、そこに置く。
// 軸はその余白の手前で終わるが、右端のラベルは余白へ半分はみ出すので、長いラベルは「単位」にかからない所まで
// 左へ寄せる（`tickLabelShiftPx`）。日まで拡大して日付の目盛りになったら「単位: 日」と出す（B913）。

import type { CSSProperties } from 'react';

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
  /** The current date shown in the readout, not the encoded thumb position. */
  readonly currentTimeLabel: string;
  /** 現在時刻が表示範囲の外か（つまみは端に寄っている）。 */
  readonly playheadOutside: boolean;
  /** つまみ（軸）を押した。離すまでに何度動いても、ひと続きの引き。 */
  readonly onDragStart: () => void;
  /** つまみを動かした（割合を確定する）。 */
  readonly onFraction: (fraction: number) => void;
  /**
   * 矢印キーで 1 目盛りぶん動かす（2026-09-07 の手直し）。`input[type=range]` の既定の増分
   * （`step`）は割合なので、**年の切り下げで変化が無くなり何も起きなかった** ―― 送りボタンと同じ
   * 「単位 1 つ」を動かす。
   */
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
            /* **左端のラベルは軸の外へ出さない**（2026-09-07 の最終手直し）。
               ラベルは目盛りの上に中央揃えで置くので、いちばん左の目盛り（px≒0）の
               ラベルは軸の左へ半分はみ出す ―― 行は `overflow: hidden` なので、実測で
               「0年」の左 7.7px が切れて「年」しか読めなかった。右端は「単位」の
               余白が受けているが、左には受け皿が無いので **その目盛りだけ左揃え**に
               する（目盛りの線そのものの位置は動かさない）。 */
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
          /* 時間軸に焦点があるときも単一キーなどが効く決まりなので、つまみ一般の
             遮りからこの 1 本だけ外す名乗り（B404。focus-guard.ts）。 */
          data-global-shortcuts="true"
          aria-label={RAIL_STRINGS.sliderLabel}
          aria-valuetext={currentTimeLabel}
          min={0}
          max={1}
          step={0.0001}
          value={fraction}
          onPointerDown={onDragStart}
          onChange={(e) => onFraction(Number(e.target.value))}
          onKeyDown={(e) => {
            // Alt+← はグローバルなショートカット（時間を戻す）なので、Alt と一緒に押された
            // 矢印はここでは処理しない。処理すると年が動いたうえでグローバルなショートカットも動く
            // （B404）。
            if (e.altKey) return;
            // 矢印は「単位 1 つ」。既定の 1 歩（割合 0.0001）は年に届かず、
            // value が現在時刻から作り直されて元に戻っていた。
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

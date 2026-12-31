// 中心経度の操作（FR-12）。値はセッションストアが持ち、ここは表示と通知だけをする。返すのは生の
// 操作量で、ズーム倍率で割るのは `applyLongitudeShift` だけ（ここでも割ると二重になる。教訓
// 5.16）。

import { useState } from 'react';

import { useImeComposition } from '../ime-composition';

import {
  CENTER_LON_PRESET,
  type CenterLonPreset,
  formatCenterLonDisplay,
  parseAbsoluteCenterLon,
} from '../../domain/basemap/index';

import { LONGITUDE_SHIFT_TEXT } from './strings';

export interface LongitudeShiftControlProps {
  readonly centerLon: number;
  /** スライダーの操作量を渡す。ズーム倍率での割り算は受け取る側でする。 */
  readonly onShift: (shift: number) => void;
  /** 中心を経度プリセット（0度中心 / 180度中心）へ移動する。 */
  readonly onPreset: (preset: CenterLonPreset) => void;
  /** 中心を絶対経度へ移す。値は `parseAbsoluteCenterLon` が [-180, 180) に収めたもの。 */
  readonly onSetCenter: (centerLon: number) => void;
}

/** スライダーの範囲は −この値〜＋この値。 */
const SHIFT_SLIDER_RANGE = 10;

// 上部バー用の短いプリセットラベル。表示文字列を短くしてバーを 1 行に収める。
const PRESET_LABELS: Readonly<Record<CenterLonPreset, string>> = {
  [CENTER_LON_PRESET.PrimeMeridian]: LONGITUDE_SHIFT_TEXT.presetPrimeMeridian,
  [CENTER_LON_PRESET.Pacific]: LONGITUDE_SHIFT_TEXT.presetPacific,
};

// 架空の世界には地球の地名が無いので、ボタンの文は経度の値にし、説明は `title` に出す。
const PRESET_TITLES: Readonly<Record<CenterLonPreset, string>> = {
  [CENTER_LON_PRESET.PrimeMeridian]: LONGITUDE_SHIFT_TEXT.presetPrimeMeridianTitle,
  [CENTER_LON_PRESET.Pacific]: LONGITUDE_SHIFT_TEXT.presetPacificTitle,
};

// スライダーは相対的に動かすもので、離すと中央に戻る。その説明を `title` に出す。

// 絶対経度の入力の説明。入力欄と確定ボタンの `title` で共有する。
const ABSOLUTE_HINT =
  LONGITUDE_SHIFT_TEXT.absoluteHint;

export function LongitudeShiftControl(props: LongitudeShiftControlProps): JSX.Element {
  const { centerLon, onShift, onPreset, onSetCenter } = props;

  // つまみの位置。ドラッグの `change` は絶対位置で何度も届くので、そのまま送ると足し合わされて
  // 動きすぎる。直前の位置との差だけを通知し、操作が終わったら 0 に戻す。
  const [thumb, setThumb] = useState(0);

  const reset = (): void => {
    if (thumb !== 0) setThumb(0);
  };

  // 入力中の文字列。解析できない間は確定ボタンを無効にし、確定したら空に戻す。
  const [absoluteDraft, setAbsoluteDraft] = useState('');
  const ime = useImeComposition();
  const parsedAbsolute = parseAbsoluteCenterLon(absoluteDraft);

  const commitAbsolute = (): void => {
    if (parsedAbsolute === null) return;
    onSetCenter(parsedAbsolute);
    setAbsoluteDraft('');
  };

  return (
    <div className="longitude-shift" data-testid="longitude-shift">
      <div className="longitude-shift__readout" data-testid="center-lon-readout">
        {LONGITUDE_SHIFT_TEXT.readoutPrefix}{formatCenterLonDisplay(centerLon)}
      </div>

      <input
        type="range"
        aria-label={LONGITUDE_SHIFT_TEXT.sliderAriaLabel}
        title={LONGITUDE_SHIFT_TEXT.shiftHint}
        min={-SHIFT_SLIDER_RANGE}
        max={SHIFT_SLIDER_RANGE}
        step={0.1}
        value={thumb}
        onChange={(e) => {
          const next = Number(e.target.value);
          const delta = next - thumb;
          setThumb(next);
          if (delta !== 0) onShift(delta);
        }}
        // 操作の終わり。つまみを中央に戻し、次のドラッグを 0 から測る。
        onPointerUp={reset}
        onPointerCancel={reset}
        onBlur={reset}
      />

      <div className="longitude-shift__buttons">
        <button type="button" aria-label={LONGITUDE_SHIFT_TEXT.shiftLeftAriaLabel} onClick={() => onShift(-1)}>
          ◀
        </button>
        <button type="button" aria-label={LONGITUDE_SHIFT_TEXT.shiftRightAriaLabel} onClick={() => onShift(1)}>
          ▶
        </button>
      </div>

      <div className="longitude-shift__presets">
        {(Object.values(CENTER_LON_PRESET) as CenterLonPreset[]).map((preset) => (
          <button
            key={preset}
            type="button"
            title={PRESET_TITLES[preset]}
            onClick={() => onPreset(preset)}
          >
            {PRESET_LABELS[preset]}
          </button>
        ))}
      </div>

      <div className="longitude-shift__absolute">
        <input
          type="number"
          aria-label={LONGITUDE_SHIFT_TEXT.absoluteAriaLabel}
          title={ABSOLUTE_HINT}
          placeholder={LONGITUDE_SHIFT_TEXT.absolutePlaceholder}
          step={0.1}
          value={absoluteDraft}
          data-testid="center-lon-absolute-input"
          onChange={(e) => setAbsoluteDraft(e.target.value)}
          {...ime.handlers}
          onKeyDown={(e) => {
            // 数値の入力欄だが、ほかの入力欄と同様に変換中の Enter では確定しない。
            if (ime.isComposing(e)) return;
            if (e.key === 'Enter') commitAbsolute();
          }}
        />
        <button
          type="button"
          aria-label={LONGITUDE_SHIFT_TEXT.absoluteCommitAriaLabel}
          title={ABSOLUTE_HINT}
          disabled={parsedAbsolute === null}
          onClick={commitAbsolute}
        >
          {LONGITUDE_SHIFT_TEXT.absoluteCommitButton}
        </button>
      </div>
    </div>
  );
}

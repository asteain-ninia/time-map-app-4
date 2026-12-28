// 経度シフトウィジェット（U18 / FR-12）。UI 層にあり、業務 UI 向けの React 関数コンポーネントである
// （技術方針 2.3）。表示とコールバック駆動を担当する。中心経度の真の値は U16 のセッション
// ストアにあり（単一の真実源）、このウィジェットは現在の中心、プリセットボタン、
// シフトスライダーを描画し、利用者の操作をコールバックで通知する。
// カメラへの反映はストアや配線の側で行う（教訓 5.17）。
//
// ズームに応じたシフト量の変換はここでは行わない。このウィジェットは生のシフト操作量だけを返し、
// 配線またはドメイン（`applyLongitudeShift`）が 1 か所でズーム倍率による除算を行う（教訓 5.16
// 倍率の二重適用防止）。このウィジェットはズームを参照しないため、二重適用は起きない。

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
  /** 現在の連続した経度の中心値（U16 から受け取る）。 */
  readonly centerLon: number;
  /**
   * シフト操作量（スライダーのドラッグ量）を適用する。呼び出し側が呼ぶドメインの関数で操作量を
   * ズーム倍率で割り、新しい中心をカメラに反映する（教訓 5.16。ズーム倍率はここではなく 1 回だけ
   * 適用する）。
   */
  readonly onShift: (shift: number) => void;
  /** 中心を経度プリセット（0度中心 / 180度中心）へ移動する。 */
  readonly onPreset: (preset: CenterLonPreset) => void;
  /**
   * 中心を絶対経度へ移動する（HB3-1 裁定 2026-08-06、直接入力）。値はドメインの
   * `parseAbsoluteCenterLon` で解析し、範囲 [-180, 180) に収めたものである。呼び出し側は
   * プリセットと同様に、そのままカメラへ書き込む。
   */
  readonly onSetCenter: (centerLon: number) => void;
}

/** スライダーの半幅。スライダーの範囲は [−SHIFT_SLIDER_RANGE, +SHIFT_SLIDER_RANGE] である。 */
const SHIFT_SLIDER_RANGE = 10;

// 上部バー用の短いプリセットラベル。表示文字列を短くしてバーを 1 行に収める。
const PRESET_LABELS: Readonly<Record<CenterLonPreset, string>> = {
  [CENTER_LON_PRESET.PrimeMeridian]: LONGITUDE_SHIFT_TEXT.presetPrimeMeridian,
  [CENTER_LON_PRESET.Pacific]: LONGITUDE_SHIFT_TEXT.presetPacific,
};

// HB3-2→2026-07-12 実機フィードバック: デーレ世界には地球の地名が存在しないため、
// 基準経線は経度値そのものをラベルにする。操作の説明文はボタンの `title` ツールチップに残し、
// 上部バーを小さく保つ。
const PRESET_TITLES: Readonly<Record<CenterLonPreset, string>> = {
  [CENTER_LON_PRESET.PrimeMeridian]: LONGITUDE_SHIFT_TEXT.presetPrimeMeridianTitle,
  [CENTER_LON_PRESET.Pacific]: LONGITUDE_SHIFT_TEXT.presetPacificTitle,
};

// HB3-1: このスライダーは絶対位置ではなく相対的な移動操作用である（離すと中央に戻る）。
// 真の値は数値表示である。上部バーの行数を増やさずにこの補足を伝えるため、非表示のヒント段落
// （アクセシビリティおよび回帰確認用）とスライダーの `title` ツールチップの両方に出す。
const SHIFT_HINT =
  LONGITUDE_SHIFT_TEXT.shiftHint;

// HB3-1（裁定 2026-08-06）: 絶対経度入力のヒント。上部バーの行数を増やさないため、
// 1 つの文字列を入力欄と確定ボタンの `title` ツールチップで共有する。
const ABSOLUTE_HINT =
  LONGITUDE_SHIFT_TEXT.absoluteHint;

export function LongitudeShiftControl(props: LongitudeShiftControlProps): JSX.Element {
  const { centerLon, onShift, onPreset, onSetCenter } = props;

  // このスライダーは離すと中央に戻る一時的な操作部品であり、真の値はつまみの位置ではなく中心
  // 経度である。ネイティブの range 入力のドラッグでは、絶対位置を伴う `change` イベントが何度も
  // 発火する。各イベントをそのまま新しい相対シフトとして送ると、値が足し合わされて移動しすぎる
  // （Codex medium #8）。そのため直前のつまみ位置を保持し、前回イベントからの差分だけを通知する。
  // これにより、連続ドラッグで通知されるシフト量の合計が、正味のつまみ移動量と一致する。
  // 操作が終わると（pointer up / blur）つまみは 0 に戻り、次のドラッグは中央から始まる。
  const [thumb, setThumb] = useState(0);

  const reset = (): void => {
    if (thumb !== 0) setThumb(0);
  };

  // 絶対経度入力で入力中の文字列。解析して範囲 [-180, 180) に収める規則はドメイン
  // （`parseAbsoluteCenterLon`、単一の真実源）にある。解析結果が `null` の間は確定ボタンを
  // 無効にし、空や不正な入力で移動が起きないようにする。確定後は入力欄をクリアする。
  // 現在の中心の真の値は上の数値表示だけとする（離すと戻るスライダーと同じ方針）。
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

      {/* HB3-1: このスライダーは離すと中央に戻る相対的な移動操作用であり、絶対位置ではない。
          つまみが中心に追従しないのはそのためである。真の値は上の数値表示である。
          ヒントはアクセシビリティと回帰確認のため DOM に残すが、コンパクトな上部バーでは非
          表示にする（shell.css を参照）。同じ文言をスライダーの `title` にも付けて、
          マウスを重ねると確認できるようにしている。 */}
      <p className="longitude-shift__hint" data-testid="longitude-shift-hint">
        {SHIFT_HINT}
      </p>

      <input
        type="range"
        aria-label={LONGITUDE_SHIFT_TEXT.sliderAriaLabel}
        title={SHIFT_HINT}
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
        // 操作の終了。つまみを中央に戻し、真の値を中心経度に保つとともに、次のドラッグを 0 から
        // 測れるようにする（受け入れ基準 14）。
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

      {/* HB3-1（裁定 2026-08-06）: 絶対経度への移動。度数を入力し、Enter キーまたは「移動」
          ボタンで確定する。上の相対移動スライダーを置き換えるのではなく補完する。 */}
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

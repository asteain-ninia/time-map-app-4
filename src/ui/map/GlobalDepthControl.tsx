// 表示の階層深度（FR-42）と、選んだ地物だけの深さ（FR-43）の操作。値はセッションストアの
// `displayControl` が持ち、ここは表示と通知だけをする。

import type { TimePoint } from '../../domain/time/time-point';
import { DepthNumberInput } from '../shell/DepthNumberInput';
import { DISPLAY_CONTROL_STRINGS } from '../shell/index';
import { Tooltip } from '../shell/Tooltip';
import { formatThisTime } from '../timeline/time-display';

import { clampDepth, depthUpperLimit } from './depth-limit';
import { GLOBAL_DEPTH_TEXT } from './strings';

export interface GlobalDepthControlProps {
  /** グローバル階層深度のしきい値 N（FR-42）。 */
  readonly globalDepth: number;
  /**
   * いま選べる最大の深さ（`maxDepthOf`）。最上位の地物だけのときも、スライダーの上限は
   * 1 にする（`depthUpperLimit`）。超えた深さは全部を展開するだけで、害は無い。
   */
  readonly maxDepth: number;
  /** 深さを設定する。範囲の制限はストアの側でする。 */
  readonly onGlobalDepth: (depth: number) => void;

  /** 選択中の地物の短い名前（無ければ id）。未選択なら `null`。 */
  readonly activeFeatureLabel: string | null;
  /**
   * 選択した地物が存在しない歴上点を見ているときの、その歴上点。名前の代わりに「存在しない」と
   * 表示する。
   */
  readonly activeFeatureAbsentAt?: TimePoint | null;
  /** その年に存在する点情報・線情報を選んでいる。 */
  readonly activeFeatureNonArea?: boolean;
  /** ストア上で個別フォーカスが現在有効かどうか（`originId !== null`）。 */
  readonly focusActive: boolean;
  /** 個別フォーカスの深度しきい値 M（FR-43）。 */
  readonly focusDepth: number;
  /** 縦方向領域の強調表示が有効かどうか（FR-43、FR-82）。 */
  readonly focusEmphasize: boolean;
  /** 選択中の地物に深度 M で個別フォーカスを適用するコールバック（FR-43）。 */
  readonly onApplyFocus: () => void;
  /** 個別フォーカスの深度 M を設定するコールバック（FR-43）。 */
  readonly onFocusDepth: (depth: number) => void;
  /** 強調表示フラグを切り替えるコールバック（FR-43、FR-82）。 */
  readonly onEmphasize: (on: boolean) => void;
  /** 個別フォーカスを解除し、グローバル深度 N のみの表示へ戻すコールバック。 */
  readonly onClearFocus: () => void;
}

export function GlobalDepthControl(props: GlobalDepthControlProps): JSX.Element {
  const {
    globalDepth,
    maxDepth,
    onGlobalDepth,
    activeFeatureLabel,
    activeFeatureAbsentAt = null,
    activeFeatureNonArea = false,
    focusActive,
    focusDepth,
    focusEmphasize,
    onApplyFocus,
    onFocusDepth,
    onEmphasize,
    onClearFocus,
  } = props;

  const sliderMax = depthUpperLimit(maxDepth);
  const setN = (n: number): void => {
    const next = clampDepth(n, sliderMax);
    if (next !== globalDepth) onGlobalDepth(next);
  };

  // 条件を満たさないときも、消さずに無効にする。選択のたびに並びと幅が変わると、押す位置がずれる。
  const focusLabel = activeFeatureNonArea ? null : activeFeatureLabel;
  const canApplyFocus = focusLabel !== null;
  const unavailableLabel = activeFeatureNonArea
    ? DISPLAY_CONTROL_STRINGS.focusNonAreaLabel
    : activeFeatureAbsentAt !== null
      ? DISPLAY_CONTROL_STRINGS.focusAbsentLabel(formatThisTime(activeFeatureAbsentAt))
      : DISPLAY_CONTROL_STRINGS.focusNoTargetLabel;
  const unavailableHint = activeFeatureNonArea
    ? DISPLAY_CONTROL_STRINGS.focusNonAreaHint
    : activeFeatureAbsentAt !== null
      ? DISPLAY_CONTROL_STRINGS.focusAbsentHint(formatThisTime(activeFeatureAbsentAt))
      : DISPLAY_CONTROL_STRINGS.focusNoTargetHint;

  return (
    <div className="global-depth" data-testid="global-depth">
      <div className="global-depth__readout" data-testid="global-depth-readout">
        {DISPLAY_CONTROL_STRINGS.globalDepthLabel}: {globalDepth}
        <span className="global-depth__max"> / {sliderMax}</span>
      </div>

      <input
        type="range"
        className="global-depth__slider"
        data-testid="global-depth-slider"
        aria-label={DISPLAY_CONTROL_STRINGS.globalDepthLabel}
        title={DISPLAY_CONTROL_STRINGS.globalDepthHint}
        min={0}
        max={sliderMax}
        step={1}
        value={Math.min(globalDepth, sliderMax)}
        onChange={(e) => setN(Number(e.target.value))}
      />

      <div className="global-depth__buttons">
        <button
          type="button"
          aria-label={DISPLAY_CONTROL_STRINGS.globalDepthDownLabel}
          disabled={globalDepth <= 0}
          onClick={() => setN(globalDepth - 1)}
        >
          {GLOBAL_DEPTH_TEXT.depthDownButton}
        </button>
        <button
          type="button"
          aria-label={DISPLAY_CONTROL_STRINGS.globalDepthUpLabel}
          disabled={globalDepth >= sliderMax}
          onClick={() => setN(globalDepth + 1)}
        >
          {GLOBAL_DEPTH_TEXT.depthUpButton}
        </button>
      </div>

      {/* ボタンの文には地物名が入るので、`.global-depth__focus-apply` で固定幅にし、全文は
         `title` に出す。 */}
      <div className="global-depth__focus" data-testid="depth-focus">
        <span className="global-depth__focus-label">{DISPLAY_CONTROL_STRINGS.focusLabel}</span>

        <button
          type="button"
          className="global-depth__focus-apply"
          data-testid="depth-focus-apply"
          disabled={!canApplyFocus}
          title={focusLabel ?? unavailableHint}
          onClick={onApplyFocus}
        >
          {focusLabel === null
            ? unavailableLabel
            : focusActive
              ? GLOBAL_DEPTH_TEXT.focusSwitchTo(focusLabel)
              : GLOBAL_DEPTH_TEXT.focusDrill(focusLabel)}
        </button>

        <label className="global-depth__focus-depth">
          <span>{DISPLAY_CONTROL_STRINGS.focusDepthLabel}</span>
          <DepthNumberInput
            testId="depth-focus-depth"
            ariaLabel={DISPLAY_CONTROL_STRINGS.focusDepthLabel}
            disabled={!focusActive}
            value={focusDepth}
            onCommit={onFocusDepth}
          />
        </label>

        <label className="global-depth__focus-emph">
          <input
            type="checkbox"
            data-testid="depth-focus-emphasize"
            disabled={!focusActive}
            checked={focusEmphasize}
            onChange={(e) => onEmphasize(e.target.checked)}
          />
          <span>{DISPLAY_CONTROL_STRINGS.emphasizeLabel}</span>
        </label>

        <Tooltip text={DISPLAY_CONTROL_STRINGS.clearFocusHint}>
        <button
          type="button"
          data-testid="depth-focus-clear"
          disabled={!focusActive}
          onClick={onClearFocus}
        >
          {DISPLAY_CONTROL_STRINGS.clearFocusLabel}
        </button>
        </Tooltip>
      </div>
    </div>
  );
}

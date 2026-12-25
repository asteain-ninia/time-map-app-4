// 表示の階層深度コントロール（U34、FR-42 グローバル階層深度スライダー、FR-43 個別フォーカス）。
// UI 層の、表示とコールバック駆動の React コンポーネントである（技術方針 2.3）。
// 表示制御の状態は U16 のセッションストア（`displayControl`: グローバル深度 N と個別フォーカス
// M）に保持される。このコンポーネントは現在の N とフォーカスを描画し、利用者の操作をコールバックで
// 通知する。配線側の処理がストアの `setGlobalDepth` や `setDisplayFocus` などのアクションを呼んで
// 適用する。教訓 5.7 にあるとおり、これらの setter は実装済みであり、欠けていたのはこの UI
// だけだった。
//
// FR-42 非干渉: これはモード、ツール、選択とは独立した表示軸である。
// 深度やフォーカスを変更しても、編集・追加モードや作成中の形には影響しない（ストアスライスを
// 分離）。「グローバル深度スライダーと併存する」（FR-43）を満たすため、上部バーで経度シフトの隣に
// 配置する。

import type { TimePoint } from '../../domain/time/time-point';
import { DepthNumberInput } from '../shell/DepthNumberInput';
import { DISPLAY_CONTROL_STRINGS } from '../shell/index';
import { Tooltip } from '../shell/Tooltip';
import { formatThisTime } from '../timeline/time-display';

import { GLOBAL_DEPTH_TEXT } from './strings';

export interface GlobalDepthControlProps {
  /** グローバル階層深度のしきい値 N（FR-42）。 */
  readonly globalDepth: number;
  /**
   * 現在のフォレストから導出できる最大深度（U08 `maxDerivedDepth`）。
   * データがすべて最上位のみの場合（現状のデーレ実データ）でも操作できる状態を保つため、
   * スライダーの上限は `max(maxDepth, 1)` とする。N が `maxDepth` を超えても階層深度 ≤ N で全
   * 展開となるだけで無害であり、コンポーネントが動作していることを確認できる。
   */
  readonly maxDepth: number;
  /** グローバル深度 N を設定するコールバック（FR-42）。ストア境界の配線側で範囲を制限する。 */
  readonly onGlobalDepth: (depth: number) => void;

  /**
   * 選択中の地物の短いラベル（名前を優先し、無ければ id を代わりの値として使う）。
   * 未選択の場合は `null`。個別フォーカス領域（FR-43）は常に表示し、前提条件を満たさない操作は無効
   * 化する。「選択中地物の縦方向領域」が対象であるため、適用には選択中の地物が必要である
   * （教訓 5.7）。深度、強調表示、解除にはフォーカスが有効である必要がある。
   */
  readonly activeFeatureLabel: string | null;
  /**
   * 選択した地物が存在しない歴上点を見ているときの、その歴上点。
   * 名前の代わりに「存在しない」と表示するために使う（1-9）。
   */
  readonly activeFeatureAbsentAt?: TimePoint | null;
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
  /** 個別フォーカスを解除し、グローバル深度 N のみの表示へ戻すコールバック（教訓 5.2）。 */
  readonly onClearFocus: () => void;
}

/** コントロールを常に操作可能に保つためのスライダー上限の最小値（`maxDepth` の説明を参照）。 */
const MIN_SLIDER_MAX = 1;

export function GlobalDepthControl(props: GlobalDepthControlProps): JSX.Element {
  const {
    globalDepth,
    maxDepth,
    onGlobalDepth,
    activeFeatureLabel,
    activeFeatureAbsentAt = null,
    focusActive,
    focusDepth,
    focusEmphasize,
    onApplyFocus,
    onFocusDepth,
    onEmphasize,
    onClearFocus,
  } = props;

  const sliderMax = Math.max(maxDepth, MIN_SLIDER_MAX);
  const clampN = (n: number): number => Math.min(Math.max(0, Math.round(n)), sliderMax);
  const setN = (n: number): void => {
    const next = clampN(n);
    if (next !== globalDepth) onGlobalDepth(next);
  };

  // 第 6 工程（B2 根本修正）: 個別フォーカス領域は常に固定幅で描画し、前提条件が満たされないときは
  // 非表示にせず無効化する。以前の選択状態に応じた描画では、上部バーの占有幅が選択に依存していた。
  // そのため選択・解除のたびにメニューバーの折り返しが変わり（高さ auto）、地図領域全体が 28px
  // ずれていた（`depth-control`、`human-bugs-3`、`resize-coord`、`aggregate-select`、
  // `edit-drag-preview` の共通原因であり、5c72420 の測量コントロール追加で上部バーの余白がなくなり
  // 顕在化した）。レイアウトはウィンドウサイズだけに依存させ、選択状態には依存させてはならない。
  // 条件と理由を明示した無効化表示は不要な死んだコントロールではない。
  // 教訓 5.7 の趣旨は「配線されず機能しない UI を作らない」ことであり、これらすべては配線済みで前提
  // 条件を満たしたときに有効になる。
  const canApplyFocus = activeFeatureLabel !== null;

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

      {/* 常に固定幅で描画する（B2 の不変条件。`canApplyFocus` の注釈を参照）。
          適用ボタンのラベルには地物名が入るため、`.global-depth__focus-apply` で固定幅にして
          省略記号で切り詰め、`title` 属性に完全なラベルを保持する。 */}
      <div className="global-depth__focus" data-testid="depth-focus">
        <span className="global-depth__focus-label">{DISPLAY_CONTROL_STRINGS.focusLabel}</span>

        <button
          type="button"
          className="global-depth__focus-apply"
          data-testid="depth-focus-apply"
          disabled={!canApplyFocus}
          title={
            activeFeatureLabel ??
            (activeFeatureAbsentAt !== null
              ? DISPLAY_CONTROL_STRINGS.focusAbsentHint(formatThisTime(activeFeatureAbsentAt))
              : DISPLAY_CONTROL_STRINGS.focusNoTargetHint)
          }
          onClick={onApplyFocus}
        >
          {activeFeatureLabel === null
            ? activeFeatureAbsentAt !== null
              ? DISPLAY_CONTROL_STRINGS.focusAbsentLabel(formatThisTime(activeFeatureAbsentAt))
              : DISPLAY_CONTROL_STRINGS.focusNoTargetLabel
            : focusActive
              ? GLOBAL_DEPTH_TEXT.focusSwitchTo(activeFeatureLabel)
              : GLOBAL_DEPTH_TEXT.focusDrill(activeFeatureLabel)}
        </button>

        {/* 個別フォーカスの深度 M、強調表示、解除はフォーカス有効時だけ有効にする。
            グループの幅を一定に保つため、無効時も非表示にはせず無効化する。 */}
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

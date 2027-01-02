// オプションバーの「吸着」のポップオーバー。吸着の有無・頂点・許容範囲・グリッドを設定する。
//
// 辺と交点への吸着は、まだ作っていない。押せない形で出し、理由を書く。

import { useCallback, useState } from 'react';

import { OptionPopover } from '../shell/OptionPopover';
import {
  clampSnapTolerancePx,
  SNAP_TOLERANCE_MAX_PX,
  SNAP_TOLERANCE_MIN_PX,
  type SnapSettings,
} from '../state/session';

import { ADD_STRINGS, ADD_TEXT } from './strings';

/** 許容範囲の案内（「1〜50px」）。 */
const SNAP_TOLERANCE_RANGE_TEXT = ADD_TEXT.snapToleranceRange(SNAP_TOLERANCE_MIN_PX, SNAP_TOLERANCE_MAX_PX);

export interface SnapOptionsProps {
  readonly settings: SnapSettings;
  readonly onChange: (patch: Partial<SnapSettings>) => void;
  /** グリッドスナップ。作図セッションが無いときは undefined。 */
  readonly gridSnap: boolean | undefined;
  readonly onGridSnapChange: (on: boolean) => void;
  /** これが変わったら、開いているポップオーバーを閉じる（ツールの切り替えや年の移動）。 */
  readonly closeKey: string;
  /** 開いた・閉じたことを知らせる。 */
  readonly onOpenChange?: (open: boolean) => void;
}

export function SnapOptions(props: SnapOptionsProps): JSX.Element {
  const { settings, onChange, gridSnap, onGridSnapChange, closeKey, onOpenChange } = props;

  // 許容範囲の入力欄に入力中の文字列。null の場合は設定値を表示する。設定値をそのまま表示すると、
  // 「50」と入力する途中の「5」で、範囲内に丸めた値に置き換わってしまう。
  const [toleranceDraft, setToleranceDraft] = useState<string | null>(null);

  // 範囲の中の数なら、すぐに反映する。ほかは、欄を離れるまで待つ。
  const onToleranceInput = useCallback(
    (text: string): void => {
      setToleranceDraft(text);
      const parsed = Number(text);
      if (text.trim() === '' || !Number.isInteger(parsed)) return;
      if (parsed < SNAP_TOLERANCE_MIN_PX || parsed > SNAP_TOLERANCE_MAX_PX) return;
      onChange({ tolerancePx: parsed });
    },
    [onChange],
  );

  // 入力欄から離れたら、範囲内に丸める。数値として読めなければ、現在の値に戻す。
  const onToleranceBlur = useCallback((): void => {
    const text = toleranceDraft;
    setToleranceDraft(null);
    if (text === null) return;
    const parsed = Number(text);
    const next =
      text.trim() === '' || !Number.isFinite(parsed)
        ? settings.tolerancePx
        : clampSnapTolerancePx(parsed);
    if (next === settings.tolerancePx) return;
    onChange({ tolerancePx: next });
  }, [toleranceDraft, settings.tolerancePx, onChange]);

  return (
    <OptionPopover
      label={ADD_STRINGS.snapMenuLabel}
      buttonTestId="option-snap-button"
      panelTestId="option-snap-panel"
      buttonClassName="snap-options__button"
      panelClassName="snap-options__panel"
      ariaLabel={ADD_STRINGS.snapMenuLabel}
      closeKey={closeKey}
      // 行が 1 本増減する（グリッドの行）ので、配置を測り直すきっかけに含める。
      measureKey={gridSnap === undefined}
      {...(onOpenChange ? { onOpenChange } : {})}
    >
      {() => (
        <>
          <label className="snap-options__row">
            <input
              type="checkbox"
              data-testid="snap-enabled"
              checked={settings.enabled}
              onChange={(e) => onChange({ enabled: e.target.checked })}
            />
            {ADD_STRINGS.snapEnabled}
          </label>

          <label className="snap-options__row">
            <input
              type="checkbox"
              data-testid="snap-vertex"
              checked={settings.vertex}
              disabled={!settings.enabled}
              onChange={(e) => onChange({ vertex: e.target.checked })}
            />
            {ADD_STRINGS.snapVertex}
          </label>

          <label className="snap-options__row snap-options__row--disabled">
            <input type="checkbox" data-testid="snap-edge" checked={false} disabled readOnly />
            {ADD_STRINGS.snapEdge}
            <span className="snap-options__note">{ADD_STRINGS.snapNotYet}</span>
          </label>
          <label className="snap-options__row snap-options__row--disabled">
            <input
              type="checkbox"
              data-testid="snap-intersection"
              checked={false}
              disabled
              readOnly
            />
            {ADD_STRINGS.snapIntersection}
            <span className="snap-options__note">{ADD_STRINGS.snapNotYet}</span>
          </label>

          <label className="snap-options__row">
            {ADD_STRINGS.snapTolerance}
            <input
              type="number"
              className="snap-options__number"
              data-testid="snap-tolerance"
              min={SNAP_TOLERANCE_MIN_PX}
              max={SNAP_TOLERANCE_MAX_PX}
              step={1}
              value={toleranceDraft ?? String(settings.tolerancePx)}
              disabled={!settings.enabled}
              onChange={(e) => onToleranceInput(e.target.value)}
              onBlur={onToleranceBlur}
            />
            {ADD_STRINGS.snapToleranceUnit}
            {/* 範囲を画面に出す。出さないと、範囲の外の値が変わった理由が分からない。 */}
            <span className="snap-options__note" data-testid="snap-tolerance-range">
              {SNAP_TOLERANCE_RANGE_TEXT}
            </span>
          </label>

          {gridSnap !== undefined && (
            <label className="snap-options__row">
              <input
                type="checkbox"
                data-testid="add-grid-snap"
                checked={gridSnap}
                onChange={(e) => onGridSnapChange(e.target.checked)}
              />
              {ADD_STRINGS.gridSnapLabel}
            </label>
          )}
        </>
      )}
    </OptionPopover>
  );
}

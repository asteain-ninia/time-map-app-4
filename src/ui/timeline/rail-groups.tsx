// UI layer (U21 / 時刻レール): 操作列のまとまりのうち、状態を持たないもの。行にも「≫」の中にも同じものを出す。

import { PLAYBACK_SPEEDS, type PlaybackSpeed } from './playback';
import { RAIL_STRINGS } from './rail-strings';
import { STEP_UNIT, type StepUnit } from './step';

export const UNIT_LABELS: Readonly<Record<StepUnit, string>> = {
  [STEP_UNIT.Year]: RAIL_STRINGS.unitYear,
  [STEP_UNIT.Month]: RAIL_STRINGS.unitMonth,
  [STEP_UNIT.Day]: RAIL_STRINGS.unitDay,
};

export function RailUnitSelect(props: {
  readonly unit: StepUnit;
  readonly onUnitChange: (unit: StepUnit) => void;
}): JSX.Element {
  const { unit, onUnitChange } = props;
  return (
    <label className="rail__group rail__unit" data-testid="rail-unit">
      <span className="rail__unit-caption">{RAIL_STRINGS.unitCaption}</span>
      <select
        aria-label={RAIL_STRINGS.unitAriaLabel}
        title={RAIL_STRINGS.unitTitle}
        value={unit}
        onChange={(e) => { onUnitChange(e.target.value as StepUnit); }}
      >
        {Object.values(STEP_UNIT).map((u) => (
          <option key={u} value={u}>
            {UNIT_LABELS[u]}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * 再生速度。**行から落ちる段でも「≫」から開ける**（2026-09-07 の手直し）。
 * 旧版は 800px 台で行にも「≫」にも無く、速度を変える手が 1 つも無かった。
 */
export function RailSpeedSelect(props: {
  readonly speed: PlaybackSpeed;
  readonly onSpeedChange: (speed: PlaybackSpeed) => void;
}): JSX.Element {
  const { speed, onSpeedChange } = props;
  return (
    <label className="timeline-playback__speed" data-testid="rail-speed">
      <span className="timeline-playback__speed-caption">{RAIL_STRINGS.speedCaption}</span>
      <select
        aria-label={RAIL_STRINGS.speedAriaLabel}
        title={RAIL_STRINGS.speedTitle}
        value={speed}
        onChange={(e) => onSpeedChange(Number(e.target.value) as PlaybackSpeed)}
      >
        {PLAYBACK_SPEEDS.map((s) => (
          <option key={s} value={s}>
            {s}{RAIL_STRINGS.speedTimesSuffix}
          </option>
        ))}
      </select>
    </label>
  );
}

export function RailAnchorJump(props: {
  readonly onPrevAnchor: () => void;
  readonly onNextAnchor: () => void;
}): JSX.Element {
  const { onPrevAnchor, onNextAnchor } = props;
  return (
    <div className="rail__group rail__anchor-jump" data-testid="rail-anchor-jump">
      <button
        type="button"
        className="rail__button"
        data-testid="rail-prev-anchor"
        aria-label={RAIL_STRINGS.prevAnchorLabel}
        title={RAIL_STRINGS.prevAnchorTitle(RAIL_STRINGS.prevAnchorLabel)}
        onClick={onPrevAnchor}
      >
        {RAIL_STRINGS.prevAnchorButton}
      </button>
      <button
        type="button"
        className="rail__button"
        data-testid="rail-next-anchor"
        aria-label={RAIL_STRINGS.nextAnchorLabel}
        title={RAIL_STRINGS.nextAnchorTitle(RAIL_STRINGS.nextAnchorLabel)}
        onClick={onNextAnchor}
      >
        {RAIL_STRINGS.nextAnchorButton}
      </button>
    </div>
  );
}

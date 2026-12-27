// UI layer (U21 / 時刻レール): 「月日 ▾」。

import { OptionPopover } from '../shell/OptionPopover';

import { RAIL_STRINGS } from './rail-strings';
import type { RailYearDraft } from './useRailYearDraft';

export interface RailYmdMenuProps {
  readonly year: RailYearDraft;
  /** ポップオーバーの開閉（鍵盤の持ち主の導出に使う）。 */
  readonly onPopoverOpenChange?: (open: boolean) => void;
  /** ポップオーバーを閉じる契機の指紋（`OptionPopover` の作法 4）。 */
  readonly closeKey: string;
}

/**
 * 月日 ▾（直接ジャンプの月日）。**読み上げ名は現行のまま持ち越す**
 * （「直接ジャンプ 月」「直接ジャンプ 月 未指定」「直接ジャンプ 日」「直接ジャンプ 日 未指定」）。
 * 月日は **既定では使えない**（未指定）―― 月日を勝手に補わない（U-14）。
 */
export function RailYmdMenu(props: RailYmdMenuProps): JSX.Element {
  const { closeKey, onPopoverOpenChange } = props;
  const { draft, errors, composition, patch } = props.year;
  return (
    <div className="rail__group rail__ymd" data-testid="rail-ymd">
      <OptionPopover
        label={RAIL_STRINGS.ymdLabel}
        buttonTestId="rail-ymd-button"
        panelTestId="rail-ymd-panel"
        buttonClassName="rail__button rail__button--icon"
        panelClassName="rail__popover"
        ariaLabel={RAIL_STRINGS.ymdAriaLabel}
        closeKey={closeKey}
        measureKey={errors.ymd?.message ?? null}
        {...(onPopoverOpenChange ? { onOpenChange: onPopoverOpenChange } : {})}
      >
        {() => (
          <div className="rail__popover-row">
            <label className="rail__ymd-field">
              <span>{RAIL_STRINGS.ymdMonthCaption}</span>
              <input
                type="number"
                aria-label={RAIL_STRINGS.jumpFieldMonthLabel(RAIL_STRINGS.jumpFieldTitle)}
                aria-invalid={errors.ymd?.field === 'month'}
                value={draft.monthText}
                disabled={!draft.monthSpecified}
                {...composition.handlers}
                onChange={(e) => patch({ monthText: e.target.value }, { ymd: true })}
              />
              <button
                type="button"
                aria-pressed={!draft.monthSpecified}
                aria-label={RAIL_STRINGS.jumpFieldMonthUnsetLabel(RAIL_STRINGS.jumpFieldTitle)}
                onClick={() =>
                  patch(
                    draft.monthSpecified
                      ? { monthSpecified: false, daySpecified: false }
                      : { monthSpecified: true },
                    { ymd: true },
                  )
                }
              >
                {draft.monthSpecified ? RAIL_STRINGS.ymdSpecified : RAIL_STRINGS.ymdUnspecified}
              </button>
            </label>
            <label className="rail__ymd-field">
              <span>{RAIL_STRINGS.ymdDayCaption}</span>
              <input
                type="number"
                aria-label={RAIL_STRINGS.jumpFieldDayLabel(RAIL_STRINGS.jumpFieldTitle)}
                aria-invalid={errors.ymd?.field === 'day'}
                value={draft.dayText}
                disabled={!draft.monthSpecified || !draft.daySpecified}
                {...composition.handlers}
                onChange={(e) => patch({ dayText: e.target.value }, { ymd: true })}
              />
              <button
                type="button"
                aria-pressed={!draft.daySpecified}
                aria-label={RAIL_STRINGS.jumpFieldDayUnsetLabel(RAIL_STRINGS.jumpFieldTitle)}
                disabled={!draft.monthSpecified}
                onClick={() =>
                  patch(
                    draft.daySpecified ? { daySpecified: false } : { daySpecified: true },
                    { ymd: true },
                  )
                }
              >
                {draft.daySpecified ? RAIL_STRINGS.ymdSpecified : RAIL_STRINGS.ymdUnspecified}
              </button>
            </label>
            {/* 読み上げは年の欄の `role="alert"` が受け持つ。 */}
            {errors.ymd !== null && (
              <span className="rail__ymd-error" data-testid="rail-ymd-error">{errors.ymd.message}</span>
            )}
          </div>
        )}
      </OptionPopover>
    </div>
  );
}

// 右サイドバーの見た目の節。自動配色が有効な間は、色と透明度を変えられない。変えた値は
// `onChange` で親へ渡すだけで、確定は親が行う。

import { POINT_ICON, POINT_SIZE, isPointIcon, isPointSize, pointIconOf, pointSizeOf } from '../../domain/point-appearance';

import {
  STYLE_STRINGS,
  clampOpacity,
  resolveStylePermissions,
  type StyleValues,
} from './style-section';

export interface StyleSectionProps {
  readonly values: StyleValues;
  /** 自動配色が効く地物か（`usesAreaStyle`）。偽なら自動配色の欄を出さない。 */
  readonly areaStyle: boolean;
  /** 点情報の見た目の欄を出す。 */
  readonly pointStyle?: boolean;
  /** 節の全体を操作できるか。 */
  readonly sectionEnabled: boolean;
  readonly onChange: (next: StyleValues) => void;
}

export function StyleSection(props: StyleSectionProps): JSX.Element {
  const { values, areaStyle, pointStyle = false, sectionEnabled, onChange } = props;
  const perms = resolveStylePermissions(values.autoColorEnabled, areaStyle);

  const colorEditable = sectionEnabled && perms.colorValuesEditable;
  const toggleEditable = sectionEnabled && perms.autoColorToggleable;

  function patch(next: Partial<StyleValues>): void {
    onChange({ ...values, ...next });
  }

  return (
    /* 初めは畳んでおく。 */
    <details className="style-section" data-testid="style-section">
      <summary data-testid="style-section-summary">{STYLE_STRINGS.sectionTitle}</summary>

      {perms.autoColorShown && (
        <>
          <label className="style-section__field">
            <span>{STYLE_STRINGS.autoColorLabel}</span>
            <input
              type="checkbox"
              aria-label={STYLE_STRINGS.autoColorLabel}
              checked={values.autoColorEnabled === true}
              disabled={!toggleEditable}
              onChange={(e) => patch({ autoColorEnabled: e.target.checked })}
            />
          </label>
          {values.autoColorEnabled && (
            <p className="style-section__notice" data-testid="auto-color-notice">
              {STYLE_STRINGS.autoColorOnNotice}
            </p>
          )}
        </>
      )}

      {pointStyle && (
        <>
          <label className="style-section__field">
            <span>{STYLE_STRINGS.pointIconLabel}</span>
            <select
              aria-label={STYLE_STRINGS.pointIconLabel}
              value={pointIconOf(values)}
              disabled={!sectionEnabled}
              onChange={(e) => {
                if (isPointIcon(e.target.value)) patch({ pointIcon: e.target.value });
              }}
            >
              {Object.values(POINT_ICON).map((icon) => (
                <option key={icon} value={icon}>{STYLE_STRINGS.pointIcons[icon]}</option>
              ))}
            </select>
          </label>
          <label className="style-section__field">
            <span>{STYLE_STRINGS.pointSizeLabel}</span>
            <select
              aria-label={STYLE_STRINGS.pointSizeLabel}
              value={pointSizeOf(values)}
              disabled={!sectionEnabled}
              onChange={(e) => {
                if (isPointSize(e.target.value)) patch({ pointSize: e.target.value });
              }}
            >
              {Object.values(POINT_SIZE).map((size) => (
                <option key={size} value={size}>{STYLE_STRINGS.pointSizes[size]}</option>
              ))}
            </select>
          </label>
        </>
      )}

      <fieldset className="style-section__color" disabled={!colorEditable}>
        <legend>{STYLE_STRINGS.fillColorLabel}</legend>
        <input
          type="color"
          aria-label={STYLE_STRINGS.fillColorLabel}
          value={values.fillColor}
          disabled={!colorEditable}
          onChange={(e) => patch({ fillColor: e.target.value })}
        />
        <label className="style-section__opacity">
          <span>{STYLE_STRINGS.opacityLabel}</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            aria-label={`${STYLE_STRINGS.fillColorLabel}${STYLE_STRINGS.opacityLabel}`}
            value={values.fillOpacity}
            disabled={!colorEditable}
            onChange={(e) => patch({ fillOpacity: clampOpacity(Number(e.target.value)) })}
          />
        </label>
      </fieldset>

      <fieldset className="style-section__color" disabled={!colorEditable}>
        <legend>{STYLE_STRINGS.selectedColorLabel}</legend>
        <input
          type="color"
          aria-label={STYLE_STRINGS.selectedColorLabel}
          value={values.selectedColor}
          disabled={!colorEditable}
          onChange={(e) => patch({ selectedColor: e.target.value })}
        />
        <label className="style-section__opacity">
          <span>{STYLE_STRINGS.opacityLabel}</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            aria-label={`${STYLE_STRINGS.selectedColorLabel}${STYLE_STRINGS.opacityLabel}`}
            value={values.selectedOpacity}
            disabled={!colorEditable}
            onChange={(e) => patch({ selectedOpacity: clampOpacity(Number(e.target.value)) })}
          />
        </label>
      </fieldset>
    </details>
  );
}

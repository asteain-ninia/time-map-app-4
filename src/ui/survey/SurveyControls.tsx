// 測量の画面の部品。{@link SurveyControls} は左のレールの入口、{@link SurveyMeasurementPanel} は
// オプションバーに出す読み取り（距離・座標・クリア）。閲覧モードでも測れる。
//
// 距離は、描くたびに今の赤道長と扁平率で計算する。

import { useMemo, useState, type CSSProperties } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { createGeoParams } from '../../domain/geo/geo-params';
import type { CoordinateDisplay } from '../../domain/survey/coords-format';
import { OptionPopover } from '../shell/OptionPopover';
import { Tooltip } from '../shell/Tooltip';
import type { SessionStore } from '../state/store';

import { DEFAULT_SURVEY_STYLE, currentMeasurement } from './survey-batch';
import { SURVEY_STRINGS, SURVEY_TEXT, formatDistanceKm } from './strings';

/** 座標の出し方。 */
type CoordFormat = 'both' | 'dms' | 'decimal';

export interface SurveyControlsProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
}

/** 左のレールの、測量の入口。 */
export function SurveyControls<S>(props: SurveyControlsProps<S>): JSX.Element {
  const { store } = props;
  const survey = useStore(store, (s) => s.survey);

  return (
    <div className="survey-controls" data-testid="survey-controls">
      {/* ほかのツールと同じく、レールの横に出す。 */}
      <Tooltip text={SURVEY_STRINGS.modeTooltip} placement="beside-rail">
      <button
        type="button"
        className="survey-controls__toggle"
        data-testid="survey-toggle"
        aria-pressed={survey.active}
        onClick={() => {
          if (survey.active) {
            store.getState().surveyDisable();
          } else {
            // 測量を始めるとツールが外れるので、描きかけがあれば先に確認する。
            store.getState().runAfterDraftSettled(() => store.getState().surveyEnable(), false, 'action');
          }
        }}
      >
        {SURVEY_STRINGS.modeLabel}
      </button>
      </Tooltip>

      {/* E2E が読む、線の数。測量をやめた後も読めるよう、入口の側に置く。 */}
      <span data-testid="survey-line-count" hidden>
        {survey.lines.length}
      </span>
    </div>
  );
}

export interface SurveyMeasurementPanelProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 「座標 ▾」が開いた・閉じたことを伝える。 */
  readonly onCoordsOpenChange?: (open: boolean) => void;
}

/** オプションバーに出す測量の読み取り。 */
export function SurveyMeasurementPanel<S>(
  props: SurveyMeasurementPanelProps<S>,
): JSX.Element | null {
  const { store, onCoordsOpenChange } = props;
  const survey = useStore(store, (s) => s.survey);
  // 使う 2 つの値だけを購読する。
  const equatorLengthKm = useStore(store, (s) => s.projectSettings.equatorLengthKm);
  const flattening = useStore(store, (s) => s.projectSettings.flattening);
  // K-5「状態が移ったら閉じる」ための指紋（表示 ▾ / 深さ ▾ と同じ 4 つ）。
  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  const currentTime = useStore(store, (s) => s.currentTime);
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);

  const [format, setFormat] = useState<CoordFormat>('both');

  const geo = useMemo(
    () => createGeoParams(equatorLengthKm, flattening),
    [equatorLengthKm, flattening],
  );
  const readout = useMemo(() => currentMeasurement(survey, geo), [survey, geo]);

  const showClear = survey.active || survey.lines.length > 0;
  // 測量を使っていない間は設定欄に 1 文字も出さない（帯のスペースを空の表示で埋めない）。
  if (!showClear) return null;

  return (
    <div className="survey-controls survey-controls--bar" data-testid="survey-panel">
      <button
        type="button"
        className="survey-controls__clear"
        data-testid="survey-clear"
        onClick={() => store.getState().surveyClear()}
      >
        {SURVEY_STRINGS.clearLabel}{SURVEY_TEXT.countOpen}{survey.lines.length}{SURVEY_TEXT.countClose}
      </button>

      {/* 案内の文は、オプションバーの案内に出る。ここはテスト用に隠しておく。見せると二重になり、
         幅も足りずに読み取りが「≫」へ隠れる。 */}
      {survey.active && (
        <span data-testid="survey-guide" role="status" hidden>
          {survey.draft === null
            ? SURVEY_STRINGS.guideIdle
            : SURVEY_STRINGS.guideAwaitingEnd}
        </span>
      )}

      {/* 測る前から「—」で出しておく。値が入ったときに、幅が変わらない。 */}
      {(survey.active || readout !== null) && (
        <div className="survey-controls__readout" data-testid="survey-readout">
          {/* ラベルの下に、地図の線と同じ色と種類の線を引く（正距円筒は実線、大円は破線）。
             横に並べると幅が足りず、読み取りが「≫」へ隠れる。 */}
          <span className="survey-controls__distance" data-testid="survey-eq-distance">
            <LegendLabel
              testId="survey-legend-eq"
              stroke={DEFAULT_SURVEY_STYLE.equirectangularStroke}
              dashPx={null}
              title={SURVEY_STRINGS.legendEquirectangular}
            >
              {SURVEY_STRINGS.equirectangularShort}
            </LegendLabel>
            :{' '}
            {readout !== null
              ? formatDistanceKm(readout.equirectangularKm)
              : SURVEY_STRINGS.noValue}
          </span>
          <span className="survey-controls__distance" data-testid="survey-gc-distance">
            <LegendLabel
              testId="survey-legend-gc"
              stroke={DEFAULT_SURVEY_STYLE.greatCircleStroke}
              dashPx={DEFAULT_SURVEY_STYLE.greatCircleDashPx}
              title={SURVEY_STRINGS.legendGreatCircle}
            >
              {SURVEY_STRINGS.greatCircleShort}
            </LegendLabel>
            :{' '}
            {readout !== null
              ? formatDistanceKm(readout.greatCircleKm)
              : SURVEY_STRINGS.noValue}
          </span>
          {/* 座標は幅を取るので、「座標 ▾」の中に入れる。 */}
          <OptionPopover
            label={SURVEY_STRINGS.coordsMenuLabel}
            buttonTestId="survey-coords-button"
            panelTestId="survey-coords-panel"
            buttonClassName="option-popover__button"
            panelClassName="option-popover__panel option-popover__panel--survey"
            ariaLabel={SURVEY_STRINGS.coordsMenuLabel}
            closeKey={`${mode}|${activeTool ?? ''}|${String(currentTime)}|${projectLoadNonce}`}
            {...(onCoordsOpenChange ? { onOpenChange: onCoordsOpenChange } : {})}
          >
            {() => (
              <>
                <CoordinateReadout
                  label={SURVEY_STRINGS.startPointLabel}
                  testId="survey-start"
                  display={readout !== null ? readout.startDisplay : null}
                  format={format}
                />
                <CoordinateReadout
                  label={SURVEY_STRINGS.endPointLabel}
                  testId="survey-end"
                  display={readout !== null ? readout.endDisplay : null}
                  format={format}
                />
                <span
                  className="survey-controls__format"
                  role="group"
                  aria-label={SURVEY_STRINGS.formatLabel}
                >
                  <FormatButton current={format} value="both" onSelect={setFormat} />
                  <FormatButton current={format} value="dms" onSelect={setFormat} />
                  <FormatButton current={format} value="decimal" onSelect={setFormat} />
                </span>
              </>
            )}
          </OptionPopover>
        </div>
      )}
    </div>
  );
}

/**
 * 距離のラベル。下に引く線の色・太さ・破線は、描画と同じ `DEFAULT_SURVEY_STYLE` から取り、
 * CSS の変数で渡す（引くのは `survey.css` の `.survey-controls__legend`）。
 */
function LegendLabel(props: {
  readonly testId: string;
  readonly stroke: string;
  /** 破線の刻み `[線, すき間]`（px）。`null` は実線。 */
  readonly dashPx: readonly number[] | null;
  /** 指を載せると出る説明（どちらの線か）。 */
  readonly title: string;
  readonly children: string;
}): JSX.Element {
  const { testId, stroke, dashPx, title, children } = props;
  const dash = dashPx?.[0] ?? 0;
  const gap = dashPx?.[1] ?? 0;
  const vars: Record<string, string> = {
    '--survey-legend-color': stroke,
    '--survey-legend-width': `${String(DEFAULT_SURVEY_STYLE.lineWidthPx)}px`,
  };
  if (dashPx !== null) {
    vars['--survey-legend-dash'] = `${String(dash)}px`;
    vars['--survey-legend-period'] = `${String(dash + gap)}px`;
  }
  return (
    <span
      className={
        dashPx === null
          ? 'survey-controls__legend'
          : 'survey-controls__legend survey-controls__legend--dashed'
      }
      data-testid={testId}
      data-dash={dashPx === null ? 'solid' : 'dashed'}
      title={title}
      style={vars as CSSProperties}
    >
      {children}
    </span>
  );
}

function CoordinateReadout(props: {
  readonly label: string;
  readonly testId: string;
  /** null なら、まだ測っていない。「—」を出す。 */
  readonly display: CoordinateDisplay | null;
  readonly format: CoordFormat;
}): JSX.Element {
  const { label, testId, display, format } = props;
  return (
    <span className="survey-controls__coord">
      <span className="survey-controls__coord-label">{label}</span>
      {(format === 'both' || format === 'dms') && (
        <span data-testid={`${testId}-dms`}>
          {display !== null
            ? `${display.latDms} / ${display.lonDms}`
            : SURVEY_STRINGS.noValue}
        </span>
      )}
      {(format === 'both' || format === 'decimal') && (
        <span data-testid={`${testId}-decimal`}>
          {display !== null
            ? `${display.latDecimal} / ${display.lonDecimal}`
            : SURVEY_STRINGS.noValue}
        </span>
      )}
    </span>
  );
}

const FORMAT_LABEL: Record<CoordFormat, string> = {
  both: SURVEY_STRINGS.formatBoth,
  dms: SURVEY_STRINGS.formatDms,
  decimal: SURVEY_STRINGS.formatDecimal,
};

function FormatButton(props: {
  readonly current: CoordFormat;
  readonly value: CoordFormat;
  readonly onSelect: (format: CoordFormat) => void;
}): JSX.Element {
  const { current, value, onSelect } = props;
  return (
    <button
      type="button"
      data-testid={`survey-format-${value}`}
      aria-pressed={current === value}
      onClick={() => onSelect(value)}
    >
      {FORMAT_LABEL[value]}
    </button>
  );
}

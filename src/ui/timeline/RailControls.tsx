// UI layer (U21 / 時刻レール): 操作列（設計書 §C.7 の (d) / §B.4 の畳みの表）。
//
// **±1 の送りと再生の文字・読み上げ名は現行のまま残す**（設計書 §O の B-7）。
// `e2e/ux-cluster.spec.ts` の HB-13 が固定しているのは寸法だけではなく、可視テキスト
// 「次へ」「前へ」「再生」と読み上げ名「1年次へ進む」「1年前へ戻る」「再生」、そして
// 「ステップ単位」の `select` の実在である。10・100 の送りは **別のボタン**として足すので、
// 条文（FR-68「ステップ値は常に 1 単位」）にもテストにも触れない。
//
// **畳みは窓幅だけで決まる**（`rail-fold.ts`）。中身の量では決まらないので、教訓 5.69 の
// 「畳む → 器が縮む → もっと畳む」の輪が起きない。各まとまりの幅は `rail-fold.ts` の
// 見積りと **同じ数を CSS で嵌める**ので、教訓 5.74 の「予算と実寸がずれる」も起きない。

import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { OptionPopover } from '../shell/OptionPopover';
import {
  RAIL_ALL_GROUPS,
  RAIL_FOLD,
  railGroupsAt,
  type RailFoldLevel,
} from '../time/rail-fold';

import { RailAnchorJump, RailSpeedSelect, RailUnitSelect, UNIT_LABELS } from './rail-groups';
import { RAIL_STRINGS } from './rail-strings';
import type { StepDirection, StepUnit } from './step';
import { useLongPress } from './useLongPress';
import type { PlaybackController } from './usePlayback';
import { useRailYearDraft } from './useRailYearDraft';
import { RailYearInput } from './RailYearInput';
import { RailYmdMenu } from './RailYmdMenu';

export interface RailControlsProps {
  readonly fold: RailFoldLevel;
  /** 送り。`amount` は 1 / 10 / 100。 */
  readonly onStep: (unit: StepUnit, direction: StepDirection, amount: number) => void;
  /** 送りのボタンを押したとき真、離したとき偽。押している間の送りは、ひと続きの移動。 */
  readonly onStepHoldChange: (held: boolean) => void;
  /**
   * 送りの単位（年・月・日）。**持ち主はレール全体**（2026-09-07 の手直し）――
   * 目盛りの矢印キーも同じ単位で動くので、操作列の中に隠しておけない。
   */
  readonly unit: StepUnit;
  readonly onUnitChange: (unit: StepUnit) => void;
  readonly playback: PlaybackController;
  /** 年月日の欄の初期値（現在時刻）。**打ちかけがあるあいだは上書きしない**（中身 6）。 */
  readonly currentTime: TimePoint;
  /** 月日の検証に使う暦（U02）。 */
  readonly calendar: Calendar;
  /**
   * 時刻を確定する。断られたら理由の文が返る（範囲外は丸めない＝中身 7）。`onMoved` は年が動いたときだけ走る
   * （下書きを捨てるかの確認で止まったら走らず、［破棄する］で動いたときに走る）。
   */
  readonly onJumpTime: (point: TimePoint, onMoved: () => void) => string | null;
  /**
   * 打った文字が読めなかったときの断り（空欄・数字でない・月日が不正）。
   * **状態行へ出す**（欄の中だけに出すと、レールが 112px 固定なので誰も気づかない）。
   */
  readonly onRefuse: (message: string) => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onZoomFit: () => void;
  readonly onPrevAnchor: () => void;
  readonly onNextAnchor: () => void;
  /** 増えるたびに年入力へ焦点を入れる（Ctrl+G）。 */
  readonly focusYearSignal: number;
  /** ポップオーバーの開閉（鍵盤の持ち主の導出に使う）。 */
  readonly onPopoverOpenChange?: (open: boolean) => void;
  /** ポップオーバーを閉じる契機の指紋（`OptionPopover` の作法 4）。 */
  readonly closeKey: string;
  /** 読み込み・新規作成で動く世代の印。動いたら、年の欄の打ちかけを捨てる。 */
  readonly projectLoadNonce: number;
}

export function RailControls(props: RailControlsProps): JSX.Element {
  const {
    fold,
    onStep,
    onStepHoldChange,
    unit,
    onUnitChange,
    playback,
    currentTime,
    calendar,
    onJumpTime,
    onRefuse,
    onZoomIn,
    onZoomOut,
    onZoomFit,
    onPrevAnchor,
    onNextAnchor,
    focusYearSignal,
    onPopoverOpenChange,
    closeKey,
    projectLoadNonce,
  } = props;

  const unitLabel = UNIT_LABELS[unit];

  const shown = new Set(railGroupsAt(fold).map((g) => g.id));

  const year = useRailYearDraft({
    currentTime,
    calendar,
    onJumpTime,
    onRefuse,
    projectLoadNonce,
  });

  // --- まとまりごとの描画（行にも「≫」の中にも同じものを出す） ---------------
  const step100 = (
    <div className="rail__group rail__group--step100" data-testid="rail-step-100" key="step100">
      <StepButton
        label="◀100"
        ariaLabel={RAIL_STRINGS.stepBackLabel(100, unitLabel)}
        onStep={() => onStep(unit, -1, 100)}
        onHoldChange={onStepHoldChange}
      />
      <StepButton
        label="100▶"
        ariaLabel={RAIL_STRINGS.stepForwardLabel(100, unitLabel)}
        onStep={() => onStep(unit, 1, 100)}
        onHoldChange={onStepHoldChange}
      />
    </div>
  );

  const step10 = (
    <div className="rail__group rail__group--step10" data-testid="rail-step-10" key="step10">
      <StepButton
        label="◀10"
        ariaLabel={RAIL_STRINGS.stepBackLabel(10, unitLabel)}
        onStep={() => onStep(unit, -1, 10)}
        onHoldChange={onStepHoldChange}
      />
      <StepButton
        label="10▶"
        ariaLabel={RAIL_STRINGS.stepForwardLabel(10, unitLabel)}
        onStep={() => onStep(unit, 1, 10)}
        onHoldChange={onStepHoldChange}
      />
    </div>
  );

  const unitGroup = <RailUnitSelect key="unit" unit={unit} onUnitChange={onUnitChange} />;
  const ymdGroup = (
    <RailYmdMenu
      key="ymd"
      year={year}
      closeKey={closeKey}
      {...(onPopoverOpenChange ? { onPopoverOpenChange } : {})}
    />
  );
  const speedGroup = (
    <RailSpeedSelect key="speed" speed={playback.speed} onSpeedChange={playback.setSpeed} />
  );

  /** 拡大 3 ボタン（行に出す形。「≫」の中でも同じものを使う）。 */
  const zoomButtonsGroup = (
    <div className="rail__group rail__zoom" data-testid="rail-zoom" key="zoom">
      <ZoomButtons onZoomIn={onZoomIn} onZoomOut={onZoomOut} onZoomFit={onZoomFit} />
    </div>
  );

  const anchorJump = (
    <RailAnchorJump key="anchorJump" onPrevAnchor={onPrevAnchor} onNextAnchor={onNextAnchor} />
  );

  /**
   * 「≫」の中身。**行に出ていないものを母集団（`RAIL_ALL_GROUPS`）から引く**
   * （2026-09-07 の手直し）。旧版は「落としたものを 1 つずつ足す」形だったので、
   * **10 年送りと再生速度を数え落として**いた ―― 800〜959px では行にも「≫」にも
   * 無く、届く手が 1 つも無かった（進捗 §2 の約束に反する）。
   */
  const groupNodes: Readonly<Record<string, JSX.Element | undefined>> = {
    step100,
    step10,
    ymd: ymdGroup,
    unit: unitGroup,
    anchorJump,
    // 拡大は「拡大 ▾」でも届くので、そちらが行に居れば「≫」には出さない。
    // ±1 の送り・年入力はどの段でも行に残るので、母集団に居ても落ちない。
    zoomFull: shown.has('zoomMenu') ? undefined : zoomButtonsGroup,
    step1: undefined,
    year: undefined,
    playFull: shown.has('playMin') ? speedGroup : undefined,
  };
  const overflowItems: JSX.Element[] = [];
  for (const id of RAIL_ALL_GROUPS) {
    if (shown.has(id)) continue;
    const node = groupNodes[id];
    if (node !== undefined) overflowItems.push(node);
  }

  return (
    <div className="rail__controls" data-testid="rail-controls" data-fold={fold}>
      {shown.has('step100') && step100}
      {shown.has('step10') && step10}

      {/* ±1 の送り。**文字と読み上げ名は現行のまま**（HB-13）。 */}
      <div className="rail__group rail__group--step1" data-testid="timeline-step" key="step1">
        <StepButton
          className="timeline-step__button"
          ariaLabel={RAIL_STRINGS.stepBackLabel(1, unitLabel)}
          onStep={() => onStep(unit, -1, 1)}
          onHoldChange={onStepHoldChange}
          icon="◀"
          label={RAIL_STRINGS.stepBackText}
          labelClassName="timeline-step__label"
        />
        <StepButton
          className="timeline-step__button"
          ariaLabel={RAIL_STRINGS.stepForwardLabel(1, unitLabel)}
          onStep={() => onStep(unit, 1, 1)}
          onHoldChange={onStepHoldChange}
          label={RAIL_STRINGS.stepForwardText}
          iconAfter="▶"
          labelClassName="timeline-step__label"
        />
      </div>

      <RailYearInput year={year} focusYearSignal={focusYearSignal} />

      {shown.has('ymd') && ymdGroup}

      {/* 再生。**可視テキスト「再生」と読み上げ名「再生」を残す**（HB-13）。
          **ボタンの幅は固定**（2026-09-07 の手直し）―― 「再生」と「一時停止」で
          字数が違うので、押すたびに操作列の幅が変わって畳みの予算とずれていた。 */}
      <div className="rail__group rail__playback" data-testid="timeline-playback" key="play">
        <button
          type="button"
          className="timeline-playback__button"
          aria-label={playback.isPlaying ? RAIL_STRINGS.pauseLabel : RAIL_STRINGS.playLabel}
          aria-pressed={playback.isPlaying}
          title={playback.isPlaying ? RAIL_STRINGS.pauseTitle : RAIL_STRINGS.playTitle}
          onClick={playback.toggle}
        >
          <span aria-hidden="true">{playback.isPlaying ? '⏸' : '▶'}</span>
          {fold !== RAIL_FOLD.KeysOnly && (
            <span className="timeline-playback__label">
              {playback.isPlaying ? RAIL_STRINGS.pauseLabel : RAIL_STRINGS.playLabel}
            </span>
          )}
        </button>
        {fold !== RAIL_FOLD.KeysOnly && speedGroup}
      </div>

      {/* レールの拡大。狭い窓では「拡大 ▾」1 個へ畳む。 */}
      {shown.has('zoomFull') && zoomButtonsGroup}
      {shown.has('zoomMenu') && (
        <div className="rail__group rail__zoom rail__zoom--menu" data-testid="rail-zoom" key="zoomMenu">
          <OptionPopover
            label={RAIL_STRINGS.zoomMenuLabel}
            buttonTestId="rail-zoom-button"
            panelTestId="rail-zoom-panel"
            buttonClassName="rail__button"
            panelClassName="rail__popover"
            ariaLabel={RAIL_STRINGS.zoomMenuLabel}
            closeKey={closeKey}
            {...(onPopoverOpenChange ? { onOpenChange: onPopoverOpenChange } : {})}
          >
            {() => (
              <div className="rail__popover-row">
                <ZoomButtons
                  onZoomIn={onZoomIn}
                  onZoomOut={onZoomOut}
                  onZoomFit={onZoomFit}
                />
              </div>
            )}
          </OptionPopover>
        </div>
      )}

      {shown.has('anchorJump') && anchorJump}
      {shown.has('unit') && unitGroup}

      {shown.has('overflow') && (
        <div className="rail__group rail__overflow" key="overflow">
          <OptionPopover
            label={RAIL_STRINGS.overflowLabel}
            buttonTestId="rail-overflow-button"
            panelTestId="rail-overflow-panel"
            buttonClassName="rail__button rail__button--overflow"
            panelClassName="rail__popover"
            ariaLabel={RAIL_STRINGS.overflowAriaLabel}
            closeKey={closeKey}
            measureKey={overflowItems.length}
            {...(onPopoverOpenChange ? { onOpenChange: onPopoverOpenChange } : {})}
          >
            {() => <div className="rail__popover-row">{overflowItems}</div>}
          </OptionPopover>
        </div>
      )}
    </div>
  );
}

function ZoomButtons(props: {
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onZoomFit: () => void;
}): JSX.Element {
  return (
    <>
      <button
        type="button"
        className="rail__button rail__button--icon"
        data-testid="rail-zoom-out"
        aria-label={RAIL_STRINGS.zoomOutLabel}
        title={RAIL_STRINGS.zoomOutLabel}
        onClick={props.onZoomOut}
      >
        {RAIL_STRINGS.zoomOutButton}
      </button>
      <button
        type="button"
        className="rail__button rail__button--icon"
        data-testid="rail-zoom-in"
        aria-label={RAIL_STRINGS.zoomInLabel}
        title={RAIL_STRINGS.zoomInLabel}
        onClick={props.onZoomIn}
      >
        {RAIL_STRINGS.zoomInButton}
      </button>
      <button
        type="button"
        className="rail__button rail__button--icon"
        data-testid="rail-zoom-fit"
        aria-label={RAIL_STRINGS.zoomFitLabel}
        title={RAIL_STRINGS.zoomFitLabel}
        onClick={props.onZoomFit}
      >
        {RAIL_STRINGS.zoomFitButton}
      </button>
    </>
  );
}

/** 押しっぱなしで送り続けるボタン。キーボードでも押せる。 */
function StepButton(props: {
  readonly ariaLabel: string;
  readonly onStep: () => void;
  readonly onHoldChange: (held: boolean) => void;
  readonly label?: string;
  readonly icon?: string;
  readonly iconAfter?: string;
  readonly className?: string;
  readonly labelClassName?: string;
}): JSX.Element {
  const press = useLongPress(props.onStep, props.onHoldChange);
  return (
    <button
      type="button"
      className={props.className ?? 'rail__button'}
      aria-label={props.ariaLabel}
      title={props.ariaLabel}
      {...press}
      onClick={(e) => {
        // Enter・Space では pointerdown が来ず、detail が 0 の click だけが来る（押し続けると続けて来る）。
        // マウスとタッチの click は detail が 1 以上で、押したときにもう動いている。
        if (e.detail === 0) props.onStep();
      }}
    >
      {props.icon !== undefined && <span aria-hidden="true">{props.icon}</span>}
      {props.label !== undefined && (
        <span className={props.labelClassName}>{props.label}</span>
      )}
      {props.iconAfter !== undefined && <span aria-hidden="true">{props.iconAfter}</span>}
    </button>
  );
}

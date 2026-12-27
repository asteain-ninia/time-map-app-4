// UI layer (U21 / 時刻レール): 操作列（設計書 §C.7 の (d) / §B.4 の畳みの表）。
//
// - ±1 の送りと再生の文字・読み上げ名、「ステップ単位」の `select` は、`e2e/ux-cluster.spec.ts` の HB-13 が
//   固定している。ステップ値は常に 1 単位なので（FR-68）、10・100 の送りは別のボタンにする。
// - 畳み方は窓幅だけで決める（`rail-fold.ts`）。中身の量で決めると、畳む → 器が縮む → もっと畳む、と続く
//   （教訓 5.69）。各まとまりの幅は、`rail-fold.ts` の見積りと同じ数を CSS に書く（教訓 5.74）。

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
  /** 送りの単位（年・月・日）。目盛りの矢印キーも同じ単位で動くので、レール全体が持つ。 */
  readonly unit: StepUnit;
  readonly onUnitChange: (unit: StepUnit) => void;
  readonly playback: PlaybackController;
  /** 年月日の欄の初期値（現在時刻）。打ちかけがある間は上書きしない。 */
  readonly currentTime: TimePoint;
  /** 月日の検証に使う暦（U02）。 */
  readonly calendar: Calendar;
  /**
   * 時刻を確定する。拒否されたら理由の文が返る（範囲外は丸めない）。`onMoved` は年が変わったときだけ
   * 実行される（下書きを捨てるかの確認で止まったら実行されず、［破棄する］で年が変わったときに
   * 実行される）。
   */
  readonly onJumpTime: (point: TimePoint, onMoved: () => void) => string | null;
  /**
   * 入力された文字を解釈できなかったときのメッセージ（空欄・数字でない・月日が不正）。レールは 112px 固定で欄の下に
   * 出せないので、状態行へ出す。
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
   * 「≫」の中身。`RAIL_ALL_GROUPS` から、行に出ていないものを選ぶ。落としたものを 1 つずつ足す形にすると、
   * 足し忘れたものが行にも「≫」にも出なくなる。
   */
  const groupNodes: Readonly<Record<string, JSX.Element | undefined>> = {
    step100,
    step10,
    ymd: ymdGroup,
    unit: unitGroup,
    anchorJump,
    // 拡大は、「拡大 ▾」が行にあれば「≫」には出さない。±1 の送りと年入力は、どの幅でも行に残る。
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

      {/* ±1 の送り。文字と読み上げ名は HB-13 が固定している。 */}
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

      {/* 再生。文字と読み上げ名は HB-13 が固定している。「再生」と「一時停止」は字数が違うので、ボタンの幅は
          CSS で固定する（変わると、畳みの見積りとずれる）。 */}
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

      {/* レールの拡大。狭い窓では「拡大 ▾」に畳む。 */}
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
        // Enter・Space では pointerdown が発生せず、detail が 0 の click だけが発生する（押し続けると
        // 連続して発生する）。マウスとタッチの click は detail が 1 以上で、押した時点ですでに
        // 処理されている。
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

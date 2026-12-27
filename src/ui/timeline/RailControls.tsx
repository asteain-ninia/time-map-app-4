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

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { useImeComposition } from '../ime-composition';
import { OptionPopover } from '../shell/OptionPopover';
import {
  RAIL_ALL_GROUPS,
  RAIL_FOLD,
  railGroupsAt,
  type RailFoldLevel,
} from '../time/rail-fold';

import { RAIL_STRINGS } from './rail-strings';
import { STEP_UNIT, type StepDirection, type StepUnit } from './step';
import { useLongPress } from './useLongPress';
import type { PlaybackController } from './usePlayback';
import { PLAYBACK_SPEEDS, type PlaybackSpeed } from './playback';
import {
  draftFromTimePoint,
  parseYmdDraft,
  ymdErrorMessage,
  ymdTypingError,
  type YmdDraft,
} from './ymd-draft';

const UNIT_LABELS: Readonly<Record<StepUnit, string>> = {
  [STEP_UNIT.Year]: RAIL_STRINGS.unitYear,
  [STEP_UNIT.Month]: RAIL_STRINGS.unitMonth,
  [STEP_UNIT.Day]: RAIL_STRINGS.unitDay,
};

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

/** 打ちかけを作り直した直後（どの欄もまだ触っていない）。 */
const UNTOUCHED = { year: false, ymd: false } as const;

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

  // --- 年入力（打ちかけを他経路の時刻変更で消さない＝中身 6） -----------------
  //
  // 旧実装は現在時刻を `key` にして入力欄を **作り直して**いた。だから再生・つまみ・
  // 錨の選択で時刻が動くたびに、打っている途中の数字が消えた（教訓 5.2 の「捨てる」は
  // 一時状態の話で、**利用者が打っている最中の文字**はそれに当たらない ―― 設計書 §D.7 の
  // 「打ちかけの文字も確認してから捨てる」と同じ立場）。ここでは作り直さず、
  // **打ちかけが無いときだけ**現在の年に追従する。
  const [draft, setDraft] = useState<YmdDraft>(() => draftFromTimePoint(currentTime));
  const [dirty, setDirty] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** 年を移した回数。移した後の Ctrl+Z は、打った文字でなく地図の操作を戻す。 */
  const [jumps, setJumps] = useState(0);
  /**
   * **この打ちかけで、どの欄を触ったか**（決定 (5)、2026-09-07 の手直し / 2026-11-03 の
   * 所有者の裁定）。打ちかけを現在時刻から作り直すたびに両方とも下ろす。
   *
   * 一度「月日 ▾」で 1200年6月へ飛ぶと、欄は現在時刻から作り直されて月が「指定」の
   * ままになる。そこへ年だけ打ち直すと **前の月を引きずって 1300年6月** へ飛んでいた。
   * だから **年だけを触った**ときは年の粒度で飛ぶ（決定 (5)）。
   *
   * ただし **この打ちかけの中で月日を触っていたら、見えている月日で飛ぶ**（裁定）。旧版は
   * 「最後に触ったのが年の欄か」の 1 つの旗だったので、6 月を入れてから 1400 と打つと、
   * 月が見えたまま月を落として 1400 年へ飛んでいた。
   */
  const [touched, setTouched] = useState<{ readonly year: boolean; readonly ymd: boolean }>(
    UNTOUCHED,
  );
  const yearRef = useRef<HTMLInputElement | null>(null);
  const yearFocusOriginRef = useRef<HTMLElement | null>(null);
  /** IME の変換確定の Enter を、ジャンプの Enter と取り違えない（`ui/ime-composition.ts` の 1 本）。 */
  const ime = useImeComposition();
  /** 変換中か。`ime` の印は変わっても描き直さないので、入力中の誤りを出し直すために別に持つ。 */
  const [composing, setComposing] = useState(false);
  const composition = {
    onCompositionStart: (): void => {
      ime.handlers.onCompositionStart();
      setComposing(true);
    },
    onCompositionEnd: (): void => {
      ime.handlers.onCompositionEnd();
      setComposing(false);
    },
    onBlur: (): void => {
      ime.handlers.onBlur();
      setComposing(false);
    },
  };

  // 別の書類になったら、前の書類で打ちかけた年と断りは捨てる（B534）。下の追従が現在の年を入れ直す。
  useEffect(() => {
    setDirty(false);
    setRefusal(null);
  }, [projectLoadNonce]);

  // 描き直しと同時に追従させる。useEffect で遅らせると、年が動いた直後に入力した文字を今の年で上書きする。
  useLayoutEffect(() => {
    if (dirty) return;
    setDraft(draftFromTimePoint(currentTime));
    setTouched(UNTOUCHED);
  }, [currentTime, dirty]);

  /** 打ちかけを 1 つ書き換える（書いた瞬間から「打ちかけあり」になる）。 */
  const patch = (next: Partial<YmdDraft>, options?: { readonly ymd?: boolean }): void => {
    setDraft((prev) => ({ ...prev, ...next }));
    setDirty(true);
    setRefusal(null);
    setTouched((prev) =>
      options?.ymd === true ? { ...prev, ymd: true } : { ...prev, year: true },
    );
  };

  useEffect(() => {
    const year = yearRef.current;
    if (focusYearSignal <= 0 || year === null) return;
    const origin = year.ownerDocument.activeElement;
    if (origin !== year) {
      yearFocusOriginRef.current = origin instanceof HTMLElement ? origin : null;
    }
    year.focus();
    year.select();
  }, [focusYearSignal]);

  // **年だけ打ったなら年の粒度で確定する**（決定 (5)）。前に指定した月日を引きずらない。
  // この打ちかけで月日も触っていたら、見えている月日のまま確定する（裁定）。
  const effective: YmdDraft =
    touched.year && !touched.ymd
      ? { ...draft, monthSpecified: false, daySpecified: false }
      : draft;
  // 入力中の誤り（FR-67）。状態行には出さない（打つたびに直前の結果を消してしまう）。時間軸の範囲の外は、
  // 打っている途中の年（範囲が 1000 年からのときの「1」）と区別できないので、確定するときに断る。
  const typing = dirty && !composing ? ymdTypingError(effective, calendar) : null;
  const yearError = refusal ?? (typing?.field === 'year' ? typing.message : null);
  const ymdError = typing !== null && typing.field !== 'year' ? typing.message : null;
  const announced = refusal ?? typing?.message ?? null;

  const confirmYear = (): void => {
    // 文字 → 完全な時刻の変換は **共有の 1 本**（`ymd-draft.ts`）を通す。素性欄の
    // 存続期間の欄と同じ規則で読む（教訓 5.44: 写しを作らない）。
    const parsed = parseYmdDraft(effective, calendar);
    if (!parsed.ok) {
      // 空欄だけは **次の一手つきの文**にする（§H.5）。共有の文言は素性欄の欄の中に
      // 出る前提で「年を入力してください。」とだけ言うが、レールの断りは **状態行**へ
      // 出るので、どの欄のことかと何をすればよいかがその 1 文に要る。
      const message =
        parsed.error === 'year-empty'
          ? RAIL_STRINGS.emptyYear
          : ymdErrorMessage(parsed.error);
      setRefusal(message);
      // **読めなかったことも状態行へ出す**（2026-09-07 の手直し）。旧版は欄の
      // `title` と寸法を持たない読み上げにしか出ておらず、空欄で Enter を押すと
      // **画面のどこにも何も起きなかった**。
      onRefuse(message);
      return;
    }
    const message = onJumpTime(parsed.point, () => {
      setDirty(false);
      setJumps((n) => n + 1);
      // 欄に残ると、続けて押したショートカットの文字が年の欄に入る（B583）。
      yearRef.current?.blur();
    });
    setRefusal(message);
  };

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

  const unitGroup = (
    <label className="rail__group rail__unit" data-testid="rail-unit" key="unit">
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

  /**
   * 月日 ▾（直接ジャンプの月日）。**読み上げ名は現行のまま持ち越す**
   * （「直接ジャンプ 月」「直接ジャンプ 月 未指定」「直接ジャンプ 日」「直接ジャンプ 日 未指定」）。
   * 月日は **既定では使えない**（未指定）―― 月日を勝手に補わない（U-14）。
   */
  const ymdGroup = (
    <div className="rail__group rail__ymd" data-testid="rail-ymd" key="ymd">
      <OptionPopover
        label={RAIL_STRINGS.ymdLabel}
        buttonTestId="rail-ymd-button"
        panelTestId="rail-ymd-panel"
        buttonClassName="rail__button rail__button--icon"
        panelClassName="rail__popover"
        ariaLabel={RAIL_STRINGS.ymdAriaLabel}
        closeKey={closeKey}
        measureKey={ymdError}
        {...(onPopoverOpenChange ? { onOpenChange: onPopoverOpenChange } : {})}
      >
        {() => (
          <div className="rail__popover-row">
            <label className="rail__ymd-field">
              <span>{RAIL_STRINGS.ymdMonthCaption}</span>
              <input
                type="number"
                aria-label={RAIL_STRINGS.jumpFieldMonthLabel(RAIL_STRINGS.jumpFieldTitle)}
                aria-invalid={typing?.field === 'month'}
                value={draft.monthText}
                disabled={!draft.monthSpecified}
                {...composition}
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
                aria-invalid={typing?.field === 'day'}
                value={draft.dayText}
                disabled={!draft.monthSpecified || !draft.daySpecified}
                {...composition}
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
            {ymdError !== null && (
              <span className="rail__ymd-error" data-testid="rail-ymd-error">{ymdError}</span>
            )}
          </div>
        )}
      </OptionPopover>
    </div>
  );

  /**
   * 再生速度。**行から落ちる段でも「≫」から開ける**（2026-09-07 の手直し）。
   * 旧版は 800px 台で行にも「≫」にも無く、速度を変える手が 1 つも無かった。
   */
  const speedGroup = (
    <label className="timeline-playback__speed" data-testid="rail-speed" key="speed">
      <span className="timeline-playback__speed-caption">{RAIL_STRINGS.speedCaption}</span>
      <select
        aria-label={RAIL_STRINGS.speedAriaLabel}
        title={RAIL_STRINGS.speedTitle}
        value={playback.speed}
        onChange={(e) => playback.setSpeed(Number(e.target.value) as PlaybackSpeed)}
      >
        {PLAYBACK_SPEEDS.map((s) => (
          <option key={s} value={s}>
            {s}{RAIL_STRINGS.speedTimesSuffix}
          </option>
        ))}
      </select>
    </label>
  );

  /** 拡大 3 ボタン（行に出す形。「≫」の中でも同じものを使う）。 */
  const zoomButtonsGroup = (
    <div className="rail__group rail__zoom" data-testid="rail-zoom" key="zoom">
      <ZoomButtons onZoomIn={onZoomIn} onZoomOut={onZoomOut} onZoomFit={onZoomFit} />
    </div>
  );

  const anchorJump = (
    <div className="rail__group rail__anchor-jump" data-testid="rail-anchor-jump" key="anchorJump">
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

      {/* 年入力。Enter で確定（§I.2）。断りは欄の下ではなく状態行に出るので、
          ここでは `title` と読み上げに載せて枠の高さを動かさない（レールは 112px 固定）。 */}
      <div className="rail__group rail__year" data-testid="rail-year" key="year">
        {/* **`type="text"` ＋ `inputmode="numeric"`**（2026-09-07 の手直し）。
            `type="number"` の欄は **`,` `.` `[` `]` 空白を打つと値が丸ごと空になり**、
            全角の「１２００」も空になる（ブラウザが読めない文字を捨てるため）。
            レールは単一キーに `,` `.` `[` `]` `Space` を割り当てているので、
            打ちかけの年が **押し間違いで消える**。読むのは自前（全角→半角・区切りは無視）で
            `ymd-draft.ts` の 1 本に寄せてある。 */}
        <input
          ref={yearRef}
          type="text"
          inputMode="numeric"
          className="rail__year-input"
          aria-label={RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle)}
          aria-invalid={yearError !== null}
          title={yearError ?? RAIL_STRINGS.jumpFieldTitle}
          data-pristine={dirty ? 'false' : 'true'}
          data-text-history-key={jumps}
          value={draft.yearText}
          onChange={(e) => patch({ yearText: e.target.value })}
          {...composition}
          onBlur={() => {
            composition.onBlur();
            yearFocusOriginRef.current = null;
          }}
          onKeyDown={(e) => {
            // 変換の確定・取消は、年の確定や欄を抜ける操作とは区別する。
            if (ime.isComposing(e)) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              const year = e.currentTarget;
              const origin = yearFocusOriginRef.current;
              // 打った年は確定も破棄もせず、Ctrl+G を押した所へ戻す。
              if (origin?.isConnected) origin.focus({ preventScroll: true });
              if (year.ownerDocument.activeElement === year) year.blur();
              return;
            }
            if (e.key !== 'Enter') return;
            e.preventDefault();
            confirmYear();
          }}
        />
        <span className="rail__year-unit" aria-hidden="true">
          {RAIL_STRINGS.yearUnit}
        </span>
        <button
          type="button"
          className="rail__button"
          data-testid="rail-jump"
          onClick={confirmYear}
        >
          {RAIL_STRINGS.jumpLabel}
        </button>
        {/* 断りは **見える形では状態行の「直前の結果」枠**に出す（中身 7）。ここに
            見える行を足すとレールが 112px を超えて地図が動く（旧実装が 200 → 220px に
            伸びた事故そのもの）。読み上げのためだけに、寸法を持たない `role="alert"` を
            置く ―― 欄の枠の色（`aria-invalid`）と `title` も同じ文を持つ。 */}
        {announced !== null && (
          <span className="rail__year-error" role="alert" data-testid="rail-year-error">
            {announced}
          </span>
        )}
      </div>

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

// オプションバー。使っているツールの名前・対象・次の一手・設定・確定を 1 行で出す。中身は各ツールが
// {@link OptionBarStore} へ渡す。
//
// 設定欄に入り切らない部品は、右から「≫」へ送る。部品の幅は中身で変わるので、入るかどうかは実際に測って
// 決める。幅が 0 のとき（jsdom など）は、測れていないとみなして全部出す。

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { isImeComposingKey } from '../ime-composition';
import { anchoredPanelPosition, keepSamePosition, type PanelPosition } from './anchored-panel';
import { OPTION_BAR_STRINGS } from './strings';
import type { OptionBarSlot, OptionBarState, OptionBarStore } from './option-bar';


/** 設定欄の部品のすき間（px）。`shell.css` の `gap` と同じ値。 */
const SETTINGS_GAP = 6;
/** 「≫」がまだ描かれていなくて実測できないときに見込む幅。 */
const OVERFLOW_BUTTON_FALLBACK_WIDTH = 30;
/** 小数の丸めで 1px 足りずに 1 個落ちるのを防ぐ余裕。 */
const FIT_TOLERANCE = 0.5;
/**
 * 測り直しの上限。「≫」へ送ると幅が変わるので、数回は測り直す。
 *
 * 数えるのは自分の再描画が続けた分だけ。外から来た測り直しは 0 から数える。持ち越すと、やがて
 * 上限に達して「≫」から戻らなくなる。
 */
const MEASURE_STEP_LIMIT = 12;

/**
 * 設定欄に使える幅。
 *
 * 設定欄の `clientWidth` は使わない。部品を「≫」へ送ると設定欄も縮むので、測り直すたびに
 * 入るものまで送られてしまう。だから、帯の内寸から、ほかの 3 区画とすき間と「次の一手」に残す
 * 幅を引いて求める。
 *
 * 求めた幅は `max-width` としても付ける。付けないと「次の一手」が余分に取り、右端の「≫」が
 * 隠れる。
 */
function settingsBudget(settings: HTMLElement): number {
  const bar = settings.parentElement;
  if (bar === null) return 0;
  // 値が読めない環境では 0 になり、部品を全部出す。
  const px = (value: string): number => {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) ? n : 0;
  };
  const barStyle = getComputedStyle(bar);
  const inner = bar.clientWidth - px(barStyle.paddingLeft) - px(barStyle.paddingRight);
  if (inner <= 0) return 0;
  const gap = px(barStyle.columnGap === '' ? barStyle.gap : barStyle.columnGap);
  let fixed = 0;
  for (const key of ['tool', 'target', 'commit'] as const) {
    const el = bar.querySelector<HTMLElement>(`.option-bar__${key}`);
    if (el !== null) fixed += el.getBoundingClientRect().width;
  }
  // 帯の 5 区画のあいだのすき間は 4 つ。
  return inner - fixed - gap * 4 - NEXT_STEP_RESERVE;
}

/** 「次の一手」に必ず残す幅（px）。設定より案内を優先する。 */
const NEXT_STEP_RESERVE = 160;

/**
 * 設定欄の下限（px）。`shell.css` の `.option-bar__settings` の `min-width` と同じ値で、片方だけ
 * 変えない。
 */
const SETTINGS_MIN_WIDTH = 136;

/**
 * 「≫」の中の部品の幅を測る。閉じたパネルは `display: none` で測れないため、描画の前に `hidden` を
 * 外して計測し、その後戻す。
 */
function measureOverflowSlots(
  panel: HTMLDivElement | null,
  widths: Map<string, number>,
): void {
  if (panel === null) return;
  const closed = panel.hidden;
  if (closed) {
    panel.hidden = false;
    panel.style.visibility = 'hidden';
  }
  for (const el of Array.from(panel.querySelectorAll<HTMLElement>('[data-overflow-slot-id]'))) {
    const id = el.dataset['overflowSlotId'];
    if (id !== undefined) widths.set(id, el.getBoundingClientRect().width);
  }
  if (closed) {
    panel.style.removeProperty('visibility');
    panel.hidden = true;
  }
}

export interface OptionBarProps {
  readonly store: OptionBarStore;
  /** 「≫」が開閉したことの通知。開いている間はパネルがキーボードを受け取る。 */
  readonly onOverflowOpenChange?: (open: boolean) => void;
}

export function OptionBar(props: OptionBarProps): JSX.Element {
  const { store, onOverflowOpenChange } = props;
  const state: OptionBarState = useSyncExternalStore(
    (onChange) => store.subscribe(onChange),
    () => store.get(),
    () => store.get(),
  );

  const target = state.target;
  const nextStep = state.nextStep ?? state.idleNextStep ?? OPTION_BAR_STRINGS.defaultNextStep;
  const slots = state.slots;
  // スロットの顔ぶれ（並び順込み）の指紋。変わったら測り直す。
  const slotsKey = slots.map((s) => s.id).join('');

  // 帯に出す部品の数。残りは「≫」へ送る。`null` は測れていないので全部出す。
  const [visibleCount, setVisibleCount] = useState<number | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  const overflowButtonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  /** 部品ごとの実測幅。バーに表示されている部品も「≫」の中の部品も、計測のたびに測り直す。 */
  const widthsRef = useRef<Map<string, number>>(new Map());
  const slotsRef = useRef<readonly OptionBarSlot[]>(slots);
  slotsRef.current = slots;
  const lastAvailRef = useRef<number>(-1);
  const stepsRef = useRef(0);
  /** 次の測り直しが、自分の `setVisibleCount` の再描画によるものか。 */
  const chainedRef = useRef(false);
  const visibleCountRef = useRef<number | null>(visibleCount);
  visibleCountRef.current = visibleCount;

  // 表示する部品の構成が変わったら、いったんすべて表示して計測し直す（保存していた幅も破棄する）。
  useLayoutEffect(() => {
    widthsRef.current = new Map();
    lastAvailRef.current = -1;
    stepsRef.current = 0;
    setVisibleCount(null);
  }, [slotsKey]);

  const measure = useCallback(() => {
    // 自身の処理で配置を変更した再描画の続きでなければ、新しい計測としてカウントし直す。
    if (chainedRef.current) chainedRef.current = false;
    else stepsRef.current = 0;

    const box = settingsRef.current;
    if (box === null) return;

    /** 配置を変更する（同じなら何もしない）。変更した分だけ連鎖の回数をカウントする。 */
    const placeCount = (next: number | null): void => {
      if (visibleCountRef.current === next) return;
      stepsRef.current += 1;
      chainedRef.current = true;
      setVisibleCount(next);
    };

    // 出ている部品の幅を控える。
    //
    // 幅 0 も控える。中身が空の部品（測っていないときの測量の読み取り）の幅で、控えないと「まだ
    // 測れていない部品がある」と判断し続けて、畳まれなくなる。
    for (const el of Array.from(box.querySelectorAll<HTMLElement>('[data-slot-id]'))) {
      const id = el.dataset['slotId'];
      if (id !== undefined) widthsRef.current.set(id, el.getBoundingClientRect().width);
    }
    // 「≫」の中の部品も測り直す。古い幅のままだと、中身が空になった部品のせいで「≫」から戻らない。
    measureOverflowSlots(panelRef.current, widthsRef.current);

    const ids = slotsRef.current.map((s) => s.id);
    const raw = settingsBudget(box);
    // 測れないときは全部出す。幅を縛ると中身が切れるので `max-width` も外す。
    if (raw <= 0 || ids.length === 0) {
      box.style.removeProperty('max-width');
      setVisibleCount(null);
      return;
    }
    // CSS の下限を下回るときは、下限の幅になる。畳む判断もその幅で行う。
    const avail = Math.max(raw, SETTINGS_MIN_WIDTH);
    box.style.maxWidth = `${String(avail)}px`;
    // まだ 1 度も計測できていない部品があるうちは判断しない（すべて表示したまま次の計測を待つ）。
    if (ids.some((id) => !widthsRef.current.has(id))) return;

    // 器の幅が変わったら往復の数え直し（新しい窓幅で測り直す）。
    if (Math.abs(avail - lastAvailRef.current) > FIT_TOLERANCE) {
      lastAvailRef.current = avail;
      stepsRef.current = 0;
    } else if (stepsRef.current >= MEASURE_STEP_LIMIT) {
      return;
    }

    const widths = ids.map((id) => widthsRef.current.get(id) ?? 0);
    const totalAll =
      widths.reduce((a, b) => a + b, 0) + SETTINGS_GAP * Math.max(0, ids.length - 1);
    if (totalAll <= avail + FIT_TOLERANCE) {
      placeCount(null);
      return;
    }

    // 入り切らない。「≫」ぶんの幅を先に取り置いてから、前から順に詰める。
    const buttonWidth = overflowButtonRef.current?.getBoundingClientRect().width ?? 0;
    let used = buttonWidth > 0 ? buttonWidth : OVERFLOW_BUTTON_FALLBACK_WIDTH;
    let fit = 0;
    for (const width of widths) {
      const next = used + SETTINGS_GAP + width;
      if (next > avail + FIT_TOLERANCE) break;
      used = next;
      fit += 1;
    }
    placeCount(fit);
  }, []);

  // 描画のたびに測る。隠すと幅が変わるので、1 回では決まらない。
  useLayoutEffect(measure);

  // 窓幅が変わったら測り直す。
  //
  // 見張るのは設定欄でなく帯。設定欄は畳むと下限で止まって幅が動かないので、広げても戻らなくなる。
  useEffect(() => {
    const bar = settingsRef.current?.parentElement ?? null;
    if (bar === null) return;
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(bar);
    return () => {
      ro.disconnect();
    };
  }, [measure]);

  const shownSlots = visibleCount === null ? slots : slots.slice(0, visibleCount);
  const overflowSlots = visibleCount === null ? [] : slots.slice(visibleCount);
  const hasOverflow = overflowSlots.length > 0;

  // 「≫」のパネル。`OptionPopover` は見出しに「▾」が必ず付くので使えない。
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [panelPos, setPanelPos] = useState<PanelPosition | null>(null);
  const panelId = useId();

  const closeOverflow = useCallback(() => {
    setOverflowOpen(false);
  }, []);

  // 送るものが無くなったら閉じる（窓を広げた・道具が変わった）。
  useEffect(() => {
    if (!hasOverflow) setOverflowOpen(false);
  }, [hasOverflow]);
  useEffect(() => {
    setOverflowOpen(false);
  }, [slotsKey]);

  // ref から読む理由は `OptionPopover` と同じ。
  const openChangeRef = useRef(onOverflowOpenChange);
  openChangeRef.current = onOverflowOpenChange;
  useEffect(() => {
    openChangeRef.current?.(overflowOpen);
  }, [overflowOpen]);
  useEffect(
    () => () => {
      openChangeRef.current?.(false);
    },
    [],
  );

  // 開いた直後に、アンカーの矩形と実寸から置き場所を決める。
  useLayoutEffect(() => {
    if (!overflowOpen) return;
    const anchor = overflowButtonRef.current;
    const panel = panelRef.current;
    if (anchor === null || panel === null) return;
    const next = anchoredPanelPosition(anchor, panel);
    setPanelPos((prev) => keepSamePosition(prev, next));
  }, [overflowOpen, overflowSlots.length]);

  // 外を押すか Escape で閉じる。
  useEffect(() => {
    if (!overflowOpen) return;
    const onPointerDown = (e: PointerEvent): void => {
      const target_ = e.target;
      if (!(target_ instanceof Node)) return;
      if (panelRef.current?.contains(target_) === true) return;
      if (overflowButtonRef.current?.contains(target_) === true) return;
      closeOverflow();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || isImeComposingKey(e, false)) return;
      e.stopPropagation();
      e.preventDefault();
      closeOverflow();
      overflowButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [overflowOpen, closeOverflow]);

  return (
    <div
      className="option-bar"
      role="toolbar"
      aria-label={OPTION_BAR_STRINGS.ariaLabel}
      data-testid="option-bar"
    >
      <div className="option-bar__tool" data-testid="option-bar-tool">
        {state.toolName ?? OPTION_BAR_STRINGS.defaultToolName}
      </div>

      <div className="option-bar__target" data-testid="option-bar-target">
        {target.stage !== null && (
          <span className="option-bar__stage" data-testid="option-bar-stage">
            {target.stage}
          </span>
        )}
        {target.name !== null ? (
          <span className="option-bar__target-name" title={target.name}>
            {target.name}
          </span>
        ) : (
          <span className="option-bar__muted">{OPTION_BAR_STRINGS.noTarget}</span>
        )}
      </div>

      <div className="option-bar__next" data-testid="option-bar-next-step">
        {/* 切れた文の全文を読めるようにする。 */}
        <span
          className="option-bar__next-text"
          title={nextStep}
        >
          {nextStep}
        </span>
        {state.nextStepActions.map((action) => (
          <button
            key={action.id}
            type="button"
            className="option-bar__next-action"
            data-testid={`option-bar-next-action-${action.id}`}
            onClick={action.onClick}
          >
            {action.label}
          </button>
        ))}
      </div>

      <div className="option-bar__settings" data-testid="option-bar-settings" ref={settingsRef}>
        {slots.length === 0 ? (
          <span className="option-bar__muted">{OPTION_BAR_STRINGS.noSettings}</span>
        ) : (
          <>
            {shownSlots.map((slot) => (
              <span
                key={slot.id}
                className="option-bar__slot"
                data-slot-id={slot.id}
                data-testid={`option-slot-${slot.id}`}
              >
                {slot.node}
              </span>
            ))}
            {hasOverflow && (
              <button
                type="button"
                ref={overflowButtonRef}
                className="option-bar__overflow-button"
                data-testid="option-bar-overflow"
                aria-label={OPTION_BAR_STRINGS.overflowAriaLabel}
                aria-expanded={overflowOpen}
                aria-haspopup="dialog"
                aria-controls={panelId}
                onClick={() => setOverflowOpen((v) => !v)}
              >
                {OPTION_BAR_STRINGS.overflowLabel}
              </button>
            )}
          </>
        )}
      </div>

      {/* 閉じている間も消さず `hidden` にする。`[hidden]` の打ち消しを `shell.css` から消すと、
         閉じていても画面の左上に残って下のクリックを奪う。 */}
      {hasOverflow && (
        <div
          id={panelId}
          ref={panelRef}
          className="option-bar__overflow-panel"
          data-testid="option-bar-overflow-panel"
          role="dialog"
          aria-label={OPTION_BAR_STRINGS.overflowPanelAriaLabel}
          hidden={!overflowOpen}
          style={panelPos === null ? undefined : { left: panelPos.left, top: panelPos.top }}
        >
          {overflowSlots.map((slot) => (
            <span
              key={slot.id}
              className="option-bar__slot"
              data-overflow-slot-id={slot.id}
              data-testid={`option-slot-${slot.id}`}
            >
              {slot.node}
            </span>
          ))}
        </div>
      )}

      {/* 確定の要らないツールでも、幅が動かないように枠を残す。 */}
      <div className="option-bar__commit" data-testid="option-bar-commit">
        {state.commit.map((button) => (
          <button
            key={button.id}
            type="button"
            className="option-bar__commit-button"
            data-testid={button.testId ?? `option-bar-commit-${button.id}`}
            disabled={button.disabled ?? false}
            aria-busy={button.busy ?? false}
            onClick={button.onClick}
          >
            {button.label}
          </button>
        ))}
      </div>
    </div>
  );
}

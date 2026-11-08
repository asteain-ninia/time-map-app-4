// UI layer (U21 / timeline): the SHARED year/month/day input component.
//
// Reused by BOTH the timeline direct-jump field and the property-panel 存在期間
// input (FR-70 / 教訓 5.30). The input/validation/complete-value-handoff core is
// shared; per-use differences (title, allowing "未設定" for an open-ended end)
// are absorbed via props (過剰共有を避ける). The component is a controlled
// React function component and lives entirely in the `ui` layer.
//
// Contract (教訓 5.16 / 5.33 / 5.34): the confirm callback always delivers the
// COMPLETE TimePoint (year + granularity-resolved month/day). It never emits a
// standalone year/month/day partial. The receiver applies it once.

import { useCallback, useState } from 'react';

import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import {
  EMPTY_YMD_DRAFT,
  draftFromTimePoint,
  parseYmdDraft,
  ymdErrorMessage,
  type YmdDraft,
} from './ymd-draft';

import { YMD_INPUT_TEXT } from './strings';

export interface YearMonthDayInputProps {
  /** Title shown above the field (per-use, e.g. 「直接ジャンプ」「開始時刻」). */
  readonly title: string;
  /** The calendar used for validation (U02). */
  readonly calendar: Calendar;
  /**
   * Initial value (the field syncs to this when it changes via `key`/remount).
   *
   * `null` models an OPEN-ENDED value (継続中, FR-70 F2): a CLEARABLE field (one with
   * {@link onClear}) seeded with `null` starts in the OPEN state — the date fields are
   * empty + disabled and a「継続中」indicator shows, so an untouched confirm can never
   * emit a FABRICATED concrete TimePoint. Emitting a concrete value requires the explicit
   * 「終了を指定」action ({@link specifyLabel}). A REQUIRED field (no `onClear`, e.g. the
   * timeline direct-jump) is always seeded with a concrete TimePoint, so its DOM/behaviour
   * is byte-for-byte unchanged (加算的 optional — the `null` path is unreachable there).
   */
  readonly initialValue: TimePoint | null;
  /**
   * Confirm handler. Always receives the COMPLETE TimePoint at the granularity
   * the user specified (教訓 5.16: 完全値で一度だけ受け渡し). Called only when
   * validation passes.
   */
  readonly onConfirm: (point: TimePoint) => void;
  /**
   * When set, an explicit "未設定" choice is offered that confirms `null` (used by the
   * 存在期間 end time, FR-70). Its presence ALSO enables the open-ended (`null`
   * {@link initialValue}) modeling above. When omitted, the field is required.
   */
  readonly onClear?: () => void;
  /** Label for the confirm button (default 「反映」). */
  readonly confirmLabel?: string;
  /** Label for the clear button (default 「未設定」; e.g. 「継続中にする」for存続期間 end). */
  readonly clearLabel?: string;
  /**
   * FR-70 (F2): label for the「開放端を具体日付にする」action shown WHILE the field is
   * open-ended (default 「終了を指定」). Clicking it reveals empty date fields so the user
   * types the end explicitly — a concrete end is emitted ONLY after this deliberate step.
   */
  readonly specifyLabel?: string;
  /** FR-70 (F2): text shown while the field is open-ended (default 「継続中」). */
  readonly openStateLabel?: string;
  /**
   * 確定の直前に呼ぶ「受け取り側の断り」（2026-09-06、2 回目の手直し）。
   *
   * 文字として正しい日付でも、**受け取る側の都合で受け付けられない**ことがある
   * （直接ジャンプなら「時間軸の範囲の外」）。旧版はそれを受け取り側が黙って丸めて
   * いたので、打った年と行き先が違った。ここで断りの文を返せば、欄が既存の
   * エラー行にそのまま出し、`onConfirm` は呼ばれない（HB-3 の正直な失敗）。
   * 返り値が `null` なら受け付ける。渡さなければ従来どおり素通し。
   */
  readonly validate?: (point: TimePoint) => string | null;
  /**
   * Optional test id root. When set, the wrapper uses it (instead of the default
   * 'ymd-input') and each control gets a derived `${testId}-year|month|day|...`
   * id — needed when several inputs coexist (the per-anchor存続期間 list, FR-70).
   * Omitted for the single timeline jump field, whose DOM is left unchanged.
   */
  readonly testId?: string;
}

/**
 * The shared input. Holds its own transient draft + error message. The draft and
 * error are discarded on confirm/clear (教訓 5.2). The error is NOT cleared by
 * unrelated clicks — only by re-typing in a field or a successful confirm
 * (教訓 5.12).
 */
export function YearMonthDayInput(props: YearMonthDayInputProps): JSX.Element {
  const {
    title,
    calendar,
    initialValue,
    onConfirm,
    onClear,
    confirmLabel,
    clearLabel,
    specifyLabel,
    openStateLabel,
    testId,
    validate,
  } = props;

  // Derive a per-control test id when a root is provided (list context), else omit
  // the attribute so the timeline field's DOM stays byte-for-byte unchanged.
  const tid = (suffix: string): string | undefined =>
    testId !== undefined ? `${testId}-${suffix}` : undefined;

  // OPEN-ENDED (継続中) modeling (FR-70 F2): a CLEARABLE field seeded with `null` starts
  // open — the date entry is gated behind an explicit「終了を指定」so an untouched confirm
  // cannot fabricate a concrete end. A required field (no onClear) is always seeded
  // concrete, so `specifying` is true from the start and none of the open-state UI shows —
  // its DOM/behaviour is unchanged.
  const clearable = onClear !== undefined;
  const startsOpen = clearable && initialValue === null;
  const [specifying, setSpecifying] = useState<boolean>(!startsOpen);
  const [draft, setDraft] = useState<YmdDraft>(() =>
    initialValue !== null ? draftFromTimePoint(initialValue) : EMPTY_YMD_DRAFT,
  );
  const [error, setError] = useState<string | null>(null);

  // Re-typing in any field clears the prior error (同種の再入力, 教訓 5.12) but
  // unrelated UI interaction does not call these handlers, so the message
  // persists through clicks elsewhere.
  const patch = useCallback((next: Partial<YmdDraft>) => {
    setDraft((prev) => ({ ...prev, ...next }));
    setError(null);
  }, []);

  const handleConfirm = useCallback(() => {
    // While OPEN-ENDED (継続中, not yet specifying) confirm must emit NOTHING — the value
    // stays open until the user explicitly chooses「終了を指定」(FR-70 F2 存続期間データ
    // 保護). The button is also disabled in this state; this guard is the invariant.
    if (!specifying) return;
    const parsed = parseYmdDraft(draft, calendar);
    if (!parsed.ok) {
      setError(ymdErrorMessage(parsed.error));
      return;
    }
    // 受け取り側の断り（2026-09-06）。日付としては正しくても受け付けられない値は、
    // **丸めずにここで止めて理由を出す**。
    const refusal = validate?.(parsed.point) ?? null;
    if (refusal !== null) {
      setError(refusal);
      return;
    }
    setError(null);
    onConfirm(parsed.point);
  }, [specifying, draft, calendar, onConfirm, validate]);

  const handleClear = useCallback(() => {
    if (onClear === undefined) return;
    setError(null);
    // もう継続中（値が null）なら、欄を閉じ直すだけで呼び手には知らせない（バグ狩り 2026-11-08-5 の
    // 1-2）。知らせると、何も変わらない「存続期間の変更」が取り消しの 1 手として積まれ、未保存の印が
    // 付いた。継続中を表示している間（`!specifying`）はボタンそのものを押せなくする。この場合は値が
    // 変わらず呼び手の鍵の作り直しが起きないので、欄の側で継続中の表示へ戻す（開く→終了を指定→継続中にする）。
    if (initialValue === null) {
      setSpecifying(false);
      return;
    }
    // 終わりのある値なら、継続中にするかどうかは呼び手が決める。受け入れられれば値が null になり、
    // 呼び手が欄を作り直して継続中の表示になる。断られたり、後の年の重なりの板で「やめる」と値は
    // そのままなので、欄もそのまま（終わりの年を示し、ボタンも押せる）にしておく。ここで先に継続中の
    // 表示へ切り替えると、やめたあとに欄だけが「継続中」になり、［継続中にする］が押せなくなった
    // （取り込み後の E2E b131 で見つかった）。
    onClear();
  }, [onClear, initialValue]);

  // Reveal the date entry for an open-ended field (FR-70 F2). The draft stays EMPTY so the
  // user types the end explicitly — no fabricated default is ever emitted.
  const handleSpecify = useCallback(() => {
    setError(null);
    setSpecifying(true);
  }, []);

  return (
    <div className="ymd-input" data-testid={testId ?? 'ymd-input'}>
      <div className="ymd-input__title">{title}</div>
      <div className="ymd-input__fields">
        <label className="ymd-input__field">
          <span>{YMD_INPUT_TEXT.yearCaption}</span>
          <input
            type="number"
            aria-label={YMD_INPUT_TEXT.yearLabel(title)}
            data-testid={tid('year')}
            value={draft.yearText}
            disabled={!specifying}
            onChange={(e) => patch({ yearText: e.target.value })}
          />
        </label>

        <label className="ymd-input__field">
          <span>{YMD_INPUT_TEXT.monthCaption}</span>
          <input
            type="number"
            aria-label={YMD_INPUT_TEXT.monthLabel(title)}
            data-testid={tid('month')}
            value={draft.monthText}
            disabled={!specifying || !draft.monthSpecified}
            onChange={(e) => patch({ monthText: e.target.value })}
          />
          <button
            type="button"
            aria-pressed={!draft.monthSpecified}
            aria-label={YMD_INPUT_TEXT.monthUnsetLabel(title)}
            data-testid={tid('month-toggle')}
            disabled={!specifying}
            onClick={() =>
              patch(
                draft.monthSpecified
                  ? { monthSpecified: false, daySpecified: false }
                  : { monthSpecified: true },
              )
            }
          >
            {draft.monthSpecified ? YMD_INPUT_TEXT.specified : YMD_INPUT_TEXT.unspecified}
          </button>
        </label>

        <label className="ymd-input__field">
          <span>{YMD_INPUT_TEXT.dayCaption}</span>
          <input
            type="number"
            aria-label={YMD_INPUT_TEXT.dayLabel(title)}
            data-testid={tid('day')}
            value={draft.dayText}
            disabled={!specifying || !draft.monthSpecified || !draft.daySpecified}
            onChange={(e) => patch({ dayText: e.target.value })}
          />
          <button
            type="button"
            aria-pressed={!draft.daySpecified}
            aria-label={YMD_INPUT_TEXT.dayUnsetLabel(title)}
            data-testid={tid('day-toggle')}
            disabled={!specifying || !draft.monthSpecified}
            onClick={() =>
              patch(draft.daySpecified ? { daySpecified: false } : { daySpecified: true })
            }
          >
            {draft.daySpecified ? YMD_INPUT_TEXT.specified : YMD_INPUT_TEXT.unspecified}
          </button>
        </label>
      </div>

      {/* FR-70 (F2): while open-ended, an explicit「継続中」indicator makes the empty +
          disabled date fields honest (未指定=値なし, 教訓 5.18) — the field carries NO
          fabricated concrete date. */}
      {!specifying && (
        <div className="ymd-input__open" data-testid={tid('open')}>
          {openStateLabel ?? YMD_INPUT_TEXT.openStateDefault}
        </div>
      )}

      {error !== null && (
        <div className="ymd-input__error" role="alert" data-testid={tid('error')}>
          {error}
        </div>
      )}

      <div className="ymd-input__actions">
        {/* 反映 stays present (stable DOM) but is DISABLED while open-ended so an
            untouched confirm can never emit a fabricated concrete TimePoint (F2). */}
        <button
          type="button"
          data-testid={tid('confirm')}
          disabled={!specifying}
          onClick={handleConfirm}
        >
          {confirmLabel ?? YMD_INPUT_TEXT.confirmDefault}
        </button>
        {/* The deliberate「終了を指定」step reveals empty date fields — a concrete end is
            emitted ONLY after the user chooses to give the open interval one (F2). */}
        {!specifying && (
          <button type="button" data-testid={tid('specify')} onClick={handleSpecify}>
            {specifyLabel ?? YMD_INPUT_TEXT.specifyDefault}
          </button>
        )}
        {/* 継続中を表示している間は押せない（押しても何も変わらない。1-2）。理由は title で読める。 */}
        {onClear !== undefined && (
          <button
            type="button"
            data-testid={tid('clear')}
            disabled={!specifying}
            title={!specifying ? YMD_INPUT_TEXT.alreadyOpenReason : undefined}
            onClick={handleClear}
          >
            {clearLabel ?? YMD_INPUT_TEXT.clearDefault}
          </button>
        )}
      </div>
    </div>
  );
}

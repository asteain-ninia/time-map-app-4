// UI layer (U21 / 時刻レール): 年の欄と「月日 ▾」が共有する、打ちかけの年月日。

import { useEffect, useLayoutEffect, useState } from 'react';

import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { useImeComposition, type ImeComposition } from '../ime-composition';

import { RAIL_STRINGS } from './rail-strings';
import {
  draftFromTimePoint,
  parseYmdDraft,
  ymdErrorMessage,
  ymdTypingError,
  type YmdDraft,
} from './ymd-draft';

/** 打ちかけを作り直した直後（どの欄もまだ触っていない）。 */
const UNTOUCHED = { year: false, ymd: false } as const;

export interface RailYearDraftOptions {
  /** 年月日の欄の初期値（現在時刻）。打ちかけがある間は上書きしない。 */
  readonly currentTime: TimePoint;
  /** 月日の検証に使う暦（U02）。 */
  readonly calendar: Calendar;
  /**
   * 時刻を確定する。断られたら理由の文が返る（範囲外は丸めない）。`onMoved` は年が動いたときだけ走る
   * （下書きを捨てるかの確認で止まったら走らず、［破棄する］で動いたときに走る）。
   */
  readonly onJumpTime: (point: TimePoint, onMoved: () => void) => string | null;
  /**
   * 入力文字列を解釈できなかったときの拒否理由（空欄・数字でない・月日が不正）。レールは 112px 固定で欄の下に
   * 表示できないため、状態行へ表示する。
   */
  readonly onRefuse: (message: string) => void;
  /** 読み込み・新規作成で動く世代の印。動いたら、年の欄の打ちかけを捨てる。 */
  readonly projectLoadNonce: number;
}

/** 打ちかけの年月日と、それを読む・書く・確定する口。 */
export interface RailYearDraft {
  readonly draft: YmdDraft;
  /** 打ちかけがあるか。 */
  readonly dirty: boolean;
  /** 年を移した回数。移した後の Ctrl+Z は、打った文字でなく地図の操作を戻す。 */
  readonly jumps: number;
  readonly errors: {
    /** 年の欄の誤り（確定の断りを含む）。 */
    readonly year: string | null;
    /** 月日の誤りと、その欄。 */
    readonly ymd: { readonly field: 'month' | 'day'; readonly message: string } | null;
    /** 読み上げる文。 */
    readonly announced: string | null;
  };
  /** 日本語変換の口。年・月・日の欄は、同時に 1 つしか変換できない。 */
  readonly composition: Pick<ImeComposition, 'handlers' | 'isComposing'>;
  readonly patch: (next: Partial<YmdDraft>, options?: { readonly ymd?: boolean }) => void;
  /** 打ちかけの年月日へ移る。`onMoved` は年が動いたときだけ走る。 */
  readonly confirm: (onMoved: () => void) => void;
}

export function useRailYearDraft(options: RailYearDraftOptions): RailYearDraft {
  const { currentTime, calendar, onJumpTime, onRefuse, projectLoadNonce } = options;

  // 入力途中の値がないときだけ、現在の年に追従する。`key` で入力欄を作り直すと、再生などで時刻が動くたびに、
  // 入力途中の数字が消える（設計書 §D.7）。
  const [draft, setDraft] = useState<YmdDraft>(() => draftFromTimePoint(currentTime));
  const [dirty, setDirty] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [jumps, setJumps] = useState(0);
  /**
   * この入力で、どの欄を編集したか。年だけを編集したなら年の粒度で移動し、以前に「月日 ▾」で指定した月日が欄に
   * 残っていても適用しない。月日も編集したなら表示されている月日で移動する。入力値を現在時刻から作り直すたびに、
   * 両方のフラグを false に戻す。
   */
  const [touched, setTouched] = useState<{ readonly year: boolean; readonly ymd: boolean }>(
    UNTOUCHED,
  );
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

  // 別の書類に切り替わったら、前の書類で入力途中だった年とエラー表示を破棄する（B534）。下の
  // 追従処理によって現在の年が再設定される。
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

  const effective: YmdDraft =
    touched.year && !touched.ymd
      ? { ...draft, monthSpecified: false, daySpecified: false }
      : draft;
  // 入力中の誤り（FR-67）。状態行には出さない（打つたびに直前の結果を消してしまう）。時間軸の範囲の外は、
  // 打っている途中の年（範囲が 1000 年からのときの「1」）と区別できないので、確定するときに断る。
  const typing = dirty && !composing ? ymdTypingError(effective, calendar) : null;
  const ymdError =
    typing !== null && typing.field !== 'year'
      ? { field: typing.field, message: typing.message }
      : null;

  const confirm = (onMoved: () => void): void => {
    // 右サイドバーの存続期間の欄と同じ規則（`ymd-draft.ts`）で読む（教訓 5.44）。
    const parsed = parseYmdDraft(effective, calendar);
    if (!parsed.ok) {
      // 空欄のときは、共有の文「年を入力してください。」を使わない。状態行に出すので、どの欄のことかと、
      // 何をすればよいかも書く（設計書 §H.5）。
      const message =
        parsed.error === 'year-empty'
          ? RAIL_STRINGS.emptyYear
          : ymdErrorMessage(parsed.error);
      setRefusal(message);
      onRefuse(message);
      return;
    }
    const message = onJumpTime(parsed.point, () => {
      setDirty(false);
      setJumps((n) => n + 1);
      onMoved();
    });
    setRefusal(message);
  };

  return {
    draft,
    dirty,
    jumps,
    errors: {
      year: refusal ?? (typing?.field === 'year' ? typing.message : null),
      ymd: ymdError,
      announced: refusal ?? typing?.message ?? null,
    },
    composition: { handlers: composition, isComposing: ime.isComposing },
    patch,
    confirm,
  };
}

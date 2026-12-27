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

  // **年だけ打ったなら年の粒度で確定する**（決定 (5)）。前に指定した月日を引きずらない。
  // この打ちかけで月日も触っていたら、見えている月日のまま確定する（裁定）。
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

// 年の欄と「月日 ▾」が共に使う、入力の途中の年月日。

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

export interface RailYearDraftOptions {
  /** 年月日の欄の初期値（現在時刻）。打ちかけがある間は上書きしない。 */
  readonly currentTime: TimePoint;
  /** 月日の検証に使う暦。 */
  readonly calendar: Calendar;
  /**
   * 年を移動する。拒否されたら理由を返す。`onMoved` は、年が変わったときだけ呼ばれる。下書きの
   * 確認で止まったら、［破棄する］で年が変わったときに呼ばれる。
   */
  readonly onJumpTime: (point: TimePoint, onMoved: () => void, onNavigationKept: () => void) => string | null;
  /** 入れた文字が読めないときの文を、状態行に出す。 */
  readonly onRefuse: (message: string) => void;
  /** 読み込み・新規作成で変わる値。変わったら、年の入力欄の入力途中の内容を破棄する。 */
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
  /** 入力途中の年月日へ移動する。正しい要求なら真を返し、`onMoved` は年が変わったときだけ実行される。 */
  readonly confirm: (onMoved: () => void) => boolean;
}

export function useRailYearDraft(options: RailYearDraftOptions): RailYearDraft {
  const { currentTime, calendar, onJumpTime, onRefuse, projectLoadNonce } = options;

  // 入力の途中でなければ、今の年に合わせる。`key` で作り直すと、再生のたびに、打っている数字が
  // 消える。
  //
  // 月日を自分で変えたかも持つ。年だけを変えたなら、月日は未指定にする。
  const [{ draft }, setEditing] = useState(() => ({
    draft: draftFromTimePoint(currentTime), ymdTouched: false,
  }));
  const [dirty, setDirty] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [jumps, setJumps] = useState(0);
  /** 日本語の変換を確定する Enter を、移動の Enter と間違えない。 */
  const ime = useImeComposition();
  /** 変換中か。`ime` の印が変わっても描き直さないので、別に持つ。 */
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

  // 別のプロジェクトを開いたら、打っていた年と誤りの文を捨てる。
  useEffect(() => {
    setDirty(false);
    setRefusal(null);
  }, [projectLoadNonce]);

  // 再描画と同時に合わせる。遅れると、年が変わった直後に入力した文字を上書きする。
  useLayoutEffect(() => {
    if (dirty) return;
    setEditing({ draft: draftFromTimePoint(currentTime), ymdTouched: false });
  }, [currentTime, dirty]);

  /** 打ちかけを 1 つ書き換える（書いた瞬間から「打ちかけあり」になる）。 */
  const patch = (next: Partial<YmdDraft>, options?: { readonly ymd?: boolean }): void => {
    setEditing((prev) => ({
      draft: {
        ...prev.draft,
        // 数字はそのまま残す。指定を外した画面と確定値を、別々に持たない。
        ...(options?.ymd !== true && !prev.ymdTouched ? { monthSpecified: false, daySpecified: false } : {}),
        ...next,
      },
      ymdTouched: prev.ymdTouched || options?.ymd === true,
    }));
    setDirty(true);
    setRefusal(null);
  };

  // 入力途中の誤り。状態行には出さない。範囲外かどうかは入力途中の年と区別できないため、確定時に
  // 判定する。
  const typing = dirty && !composing ? ymdTypingError(draft, calendar) : null;
  const ymdError =
    typing !== null && typing.field !== 'year'
      ? { field: typing.field, message: typing.message }
      : null;

  const confirm = (onMoved: () => void): boolean => {
    // 右サイドバーの存続期間の欄と同じ規則（`ymd-draft.ts`）で読む。
    const parsed = parseYmdDraft(draft, calendar);
    if (!parsed.ok) {
      // 空のときは、どの欄に何を入れるかまで言う。状態行に出すため。
      const message =
        parsed.error === 'year-empty'
          ? RAIL_STRINGS.emptyYear
          : ymdErrorMessage(parsed.error);
      setRefusal(message);
      onRefuse(message);
      return false;
    }
    const message = onJumpTime(parsed.point, () => {
      setDirty(false);
      setJumps((n) => n + 1);
      onMoved();
    }, () => {
      // 右欄の［元の場所に戻る］では入力を現在の年へ合わせる。ツールの［続ける］では入力した年を
      // 残す。
      setDirty(false);
      setJumps((n) => n + 1);
    });
    setRefusal(message);
    return message === null;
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

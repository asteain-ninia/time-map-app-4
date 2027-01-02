// ステータスバーの「直前の結果」。
//
// 時間の経過や無関係な操作では消さない。変わるのは、次の結果が来たとき・利用者が
// 閉じたとき・プロジェクトを開き直したときなど、意味のある契機だけ。

import type { TimePoint } from '../../domain/time/time-point';

import { DRAFT_DISCARD_STRINGS, SENTENCE_END } from './strings';

/** 年を動かしたため下書きを捨てたことを、移動の知らせの後に続ける。 */
export function stageDraftDiscardMoveTrailer(
  status: StatusMessageStore,
  time: TimePoint,
  what: string,
): void {
  status.stageMoveTrailer(moveTrailerKey(time), DRAFT_DISCARD_STRINGS.trailer(what));
}

/**
 * 時刻の移動の知らせに続ける文のキー。粒度の違う同じ時刻（1500 年と 1500 年 1 月 1日）は同じ
 * キーになる。
 */
export function moveTrailerKey(t: TimePoint): string {
  const month = t.granularity === 'year' ? 1 : t.month;
  const day = t.granularity === 'yearMonthDay' ? t.day : 1;
  return `${String(t.year)}-${String(month)}-${String(day)}`;
}

/** 結果の色味。文言そのものは押し込む側が日本語で作る（FR-115）。 */
export const STATUS_TONE = {
  /** 成功（保存できた・所属を変えた など）。 */
  Success: 'success',
  /** 失敗・拒否（ドメインが返した理由をそのまま出す）。 */
  Failure: 'failure',
  /** 進行中（確定が 500ms を超えたとき）。 */
  Progress: 'progress',
  /**
   * 中止した・何も起きなかったなど、成功でも失敗でもない結果。成功の色で出すと「保存できた」と
   * 読み違える。
   */
  Neutral: 'neutral',
} as const;

export type StatusTone = (typeof STATUS_TONE)[keyof typeof STATUS_TONE];

export interface StatusMessage {
  readonly text: string;
  readonly tone: StatusTone;
  /**
   * 文に添えるボタン。意味を失ったら、渡した側が {@link StatusMessageStore.dropAction} で外す
   * （文は残す）。
   */
  readonly action?: StatusAction | undefined;
}

/** 文に添えるボタン。同じ操作には同じオブジェクトを使う（参照で見分ける）。 */
export interface StatusAction {
  readonly label: string;
  readonly run: () => void;
}

export type StatusMessageListener = (message: StatusMessage | null) => void;

/** 直前の結果の置き場。同じ内容なら同じオブジェクトを返す。 */
export class StatusMessageStore {
  private message: StatusMessage | null = null;
  private readonly listeners = new Set<StatusMessageListener>();
  /**
   * 時刻の移動の知らせ（「○○年へ移動しました。」）に続ける文。移動の知らせは後から出るので、
   * 先に出すと上書きされて読めない。鍵はその時刻。
   */
  private trailers: { readonly key: string; readonly text: string; readonly stillTrue: () => boolean }[] = [];

  /** 移動に続く処理を実行している間の、その時刻の鍵（{@link runMoveContinuation}）。 */
  private continuingMoveKey: string | null = null;

  get(): StatusMessage | null {
    return this.message;
  }

  subscribe(listener: StatusMessageListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 成功を出す。 */
  success(text: string): void {
    if (this.stageDuringMoveContinuation(text)) return;
    this.set(text, STATUS_TONE.Success);
  }

  /** 失敗・拒否の理由を出す（「何が起きたか → なぜか → 次に何をするか」の順）。 */
  failure(text: string): void {
    this.set(text, STATUS_TONE.Failure);
  }

  /**
   * 断りの文を出すが、いまのボタンは残す。
   *
   * 止めたショートカットの理由に使う。何も変わっていないので、直前の結果の［戻す］などはまだ
   * 使える。
   */
  refusalKeepingAction(text: string): void {
    this.set(text, STATUS_TONE.Failure, this.message?.action);
  }

  /** 進行中を出す。 */
  progress(text: string): void {
    this.set(text, STATUS_TONE.Progress);
  }

  /** 中立の結末を出す（やめた・何も変わらなかった）。 */
  notice(text: string): void {
    if (this.stageDuringMoveContinuation(text)) return;
    this.set(text, STATUS_TONE.Neutral);
  }

  /**
   * いま出ている結果の後ろへ続けて出す。何も無ければ {@link notice} と同じ。
   *
   * 読み込みの結果のように、同じ出来事の結果が先に出ていて、上書きすると読めなくなるときに使う。
   * 色は残し、ボタンは外す。
   */
  noticeAfter(text: string): void {
    this.appendNotice(text, undefined);
  }

  /**
   * {@link noticeAfter} と同じだが、ボタンも残す。遅れて届く知らせに使う。そのとき出ているのは
   * 別の操作の結果かもしれず、そのボタンはまだ使えるため。
   */
  noticeAfterKeepingAction(text: string): void {
    this.appendNotice(text, this.message?.action);
  }

  private appendNotice(text: string, action: StatusAction | undefined): void {
    const current = this.message;
    if (current === null) {
      this.notice(text);
      return;
    }
    const head = current.text.endsWith(SENTENCE_END) ? current.text : `${current.text}${SENTENCE_END}`;
    this.set(`${head}${text}`, current.tone, action);
  }

  /**
   * 時刻 `key` への移動の知らせに続ける文を保持する。`stillTrue` は、表示するときにまだ成り立つかを
   * 確かめる。
   */
  stageMoveTrailer(key: string, text: string, stillTrue: () => boolean = () => true): void {
    if (text === '') return;
    this.trailers.push({ key, text, stillTrue });
  }

  /**
   * 時刻 `key` への移動に続く処理を実行する。その間の成功・中立のメッセージは、移動の通知に
   * 上書きされないよう一時保持する。
   */
  runMoveContinuation(key: string, run: () => void): void {
    this.continuingMoveKey = key;
    try {
      run();
    } finally {
      this.continuingMoveKey = null;
    }
  }

  private stageDuringMoveContinuation(text: string): boolean {
    if (this.continuingMoveKey === null) return false;
    this.stageMoveTrailer(this.continuingMoveKey, text);
    return true;
  }

  /** 控えを全部捨てる（時刻が動くたびに、前の時刻の控えを残さない）。 */
  clearMoveTrailers(): void {
    this.trailers = [];
  }

  /** 預かった文を取り出し、残りはすべて捨てる。無ければ空文字。 */
  takeMoveTrailers(key: string): string {
    const text = this.trailers
      .filter((t) => t.key === key && t.stillTrue())
      .map((t) => (t.text.endsWith(SENTENCE_END) ? t.text : `${t.text}${SENTENCE_END}`))
      .join('');
    this.trailers = [];
    return text;
  }

  set(text: string, tone: StatusTone, action?: StatusAction): void {
    const current = this.message;
    if (
      current !== null &&
      current.text === text &&
      current.tone === tone &&
      current.action === action
    ) {
      return;
    }
    this.message = action === undefined ? { text, tone } : { text, tone, action };
    this.emit();
  }

  /** いまの結果のボタンが `action` なら、ボタンだけ外す。別の結果に替わっていれば何もしない。 */
  dropAction(action: StatusAction): void {
    const current = this.message;
    if (current === null || current.action !== action) return;
    this.message = { text: current.text, tone: current.tone };
    this.emit();
  }

  /**
   * 文を消す。呼ぶのは、利用者が閉じたとき、プロジェクトを開き直したとき、読み込み中の断りが
   * 要らなくなったときだけ。
   */
  clear(): void {
    if (this.message === null) return;
    this.message = null;
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l(this.message);
  }
}

// UI layer (U20 / shell): 状態行の「直前の結果」枠（設計書 §C.8 / §H.5）。
//
// **成功も失敗も映す、唯一の常設の場所**である。現状のアプリは成功を一度も知らせず
// （C6）、失敗だけが OS の警告ボックス（window.alert）で出ていた（N-21）。ここに置くのは
// 「消えない状態表示」で、§7.4 が非目標としている「数秒で自動消滅するトースト」ではない。
//
// 教訓 5.12「判断用メッセージを無関係な操作で消さない」(引用):「検証拒否・保存失敗など、
// ユーザーが次の判断に使うメッセージは、発生元と無関係なクリックやマウス操作で即時消去
// しない。消す契機は『同種操作の再試行』『明示的な閉じる』『成功した置換操作』など、意味を
// 持つイベントへ限定する。」
//
// 適用: このストアは**自分から消えない**。時間の経過でも、地図のクリックでも、時刻の移動でも
// 消えない。変わるのは (1) 次の結果が来て置き換わったとき (2) 利用者が明示的に閉じたとき
// (3) プロジェクトを開き直したとき の 3 つだけである（設計書 §H.5 の表）。
//
// React の外に置く理由は CursorPositionStore と同じ: 結果を押し込む側（ファイル操作・道具の
// 確定・ドメインの拒否理由）はシェルの外に散らばっているので、React state に置くと押し込みの
// たびにシェル全体が再レンダーする。購読するのは状態行の 1 ノードだけにする。

import type { TimePoint } from '../../domain/time/time-point';

import { DRAFT_DISCARD_STRINGS, SENTENCE_END } from './strings';

/** 年を動かしたため下書きを捨てたことを、移動の知らせの後に続ける（B112）。 */
export function stageDraftDiscardMoveTrailer(
  status: StatusMessageStore,
  time: TimePoint,
  what: string,
): void {
  status.stageMoveTrailer(moveTrailerKey(time), DRAFT_DISCARD_STRINGS.trailer(what));
}

/**
 * 時刻の移動の知らせに続ける文の鍵（{@link StatusMessageStore.stageMoveTrailer}）。粒度の
 * 違う同じ時刻（1500 年と 1500 年 1 月 1 日）を同じ鍵にする。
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
   * 中立（やめた・何も起きなかった）。**成功でも失敗でもない結末**を、成功の色味で
   * 出さないために足した。「保存をやめました。ファイルは変わっていません。」を
   * 緑で出すと「保存できた」と読み違える（実機で読み違えた）。
   */
  Neutral: 'neutral',
} as const;

export type StatusTone = (typeof STATUS_TONE)[keyof typeof STATUS_TONE];

export interface StatusMessage {
  readonly text: string;
  readonly tone: StatusTone;
  /**
   * 文の後ろに並べるボタン 1 個（省略可。増分 8C の手直し: 「測量の線を消しました［戻す］」）。
   * ボタンが意味を失ったら押し込んだ側が {@link StatusMessageStore.dropAction} で外す ――
   * 文は残す（教訓 5.12: 結果の文は無関係な操作で消さない）。
   */
  readonly action?: StatusAction | undefined;
}

/** 状態行の結果の文に添えるボタン。同じ操作には同じオブジェクトを使い回す（同一性で見分ける）。 */
export interface StatusAction {
  readonly label: string;
  readonly run: () => void;
}

export type StatusMessageListener = (message: StatusMessage | null) => void;

/**
 * 「直前の結果」1 個を持つ極小 pub/sub。**時間では消えない**（教訓 5.12 / K-7）。
 * スナップショットの同一性は保つ（同じ文言・同じ色味を押し込み直しても差し替えない）ので、
 * `useSyncExternalStore` に直接渡せる。
 */
export class StatusMessageStore {
  private message: StatusMessage | null = null;
  private readonly listeners = new Set<StatusMessageListener>();
  /**
   * 時刻の移動の知らせ（「○○年へ移動しました。」）の **後ろに続ける文**（増分 7 の手直し 2 回目 /
   * 設計適合 指摘 3・バグ狩り 2-4）。移動の知らせは時刻レールが描画のあとで出すので、移動と
   * 同時に起きたこと（居なくなった印を外した・その年に錨を作った）を先に出すと、すぐ
   * 上書きされて読めなかった。ここへ控えておき、移動の知らせが 1 つの文にまとめて出す。
   * 鍵はその時刻（別の時刻への知らせには付けない）。
   */
  private trailers: { readonly key: string; readonly text: string; readonly stillTrue: () => boolean }[] = [];

  /** 移動の続きを走らせている間の、その時刻の鍵（{@link runMoveContinuation}）。 */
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
   * 失敗・拒否の理由を出すが、**いまの結果のボタンは残す**（統合 8A〜8D の継ぎ目の検証 1-1）。
   *
   * 使うのは「打鍵を止めた理由」だけ（板や一覧が出ている間の Ctrl+Z など）。止めた打鍵は何も
   * 変えていないので、直前の結果に付いていたボタン（「測量の線を消しました［戻す］」の［戻す］）は
   * まだ意味を持つ。文だけ置き換えてボタンまで消すと、Ctrl+Z を押しただけで［戻す］が見えなく
   * なる（一覧を閉じれば Ctrl+Z で戻せるが、ボタンが消えたことは説明されない）。ボタンが意味を
   * 失ったときは、従来どおり押し込んだ側が {@link dropAction} で外す（同じオブジェクトを運ぶので
   * 外せる）。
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
   * 中立の結末を、いま出ている結果の **後ろへ続けて** 出す（B215）。何も出ていなければ {@link notice} と同じ。
   *
   * 使うのは、同じ出来事の結果がすでに出ているとわかっているときだけ。読み込み・新規は状態行を消して
   * から反映の結果（修復した件数など）を出し、打ちかけを捨てた知らせはそのあとで部品から届く。上書き
   * すると読み込みの結果が読めなくなる。色味はいま出ている結果のものを残し、ボタンは外す（続けた文に
   * 掛かるボタンではない）。
   */
  noticeAfter(text: string): void {
    this.appendNotice(text, undefined);
  }

  /**
   * {@link noticeAfter} と同じく後ろへ続けるが、いま出ている結果のボタンも残す。**遅れて届く知らせ** に使う
   * （ファイルを開いた後で数え終わる、共有頂点でつながっていない境界の件数。B324）。届いたときに出ているのは、
   * 開いた後の別の操作の結果かもしれない。その結果のボタン（「測量の線を消しました［戻す］」の［戻す］）は、
   * 知らせが届いても意味を失わないので外さない。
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
   * 時刻 `key` への移動の知らせに続ける文を控える。移動の続きで成り立たなくなることのある文は、取り出すときに
   * まだ本当かを `stillTrue` で確かめる（例: 選んでいる地物が居ないと控えた後で、別の地物を選び直した）。
   */
  stageMoveTrailer(key: string, text: string, stillTrue: () => boolean = () => true): void {
    if (text === '') return;
    this.trailers.push({ key, text, stillTrue });
  }

  /**
   * 時刻 `key` への移動の続き `run` を走らせる。その間に出た成功・中立の文は、移動の知らせに上書きされないよう、
   * 続ける文として控える（例: 地物一覧の年表の行で選んだ地物が、いまの表示では枠線だけで描かれる）。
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

  /**
   * 時刻 `key` への移動の知らせに続ける文を取り出す（取り出したら控えは全部捨てる）。
   * 無ければ空文字。
   */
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

  /**
   * いまの結果が `action` のボタンを持っていれば、**ボタンだけ** を外す（文と色味は残す）。
   * 別の結果に置き換わっていれば何もしない（新しい結果を消さない）。
   */
  dropAction(action: StatusAction): void {
    const current = this.message;
    if (current === null || current.action !== action) return;
    this.message = { text: current.text, tone: current.tone };
    this.emit();
  }

  /**
   * 消す。**呼んでよいのは 3 つの契機だけ**: 利用者が閉じるボタンを押したとき、
   * プロジェクトを開き直したとき（設計書 §H.5）、読み込みの間の断りが役目を終えたとき
   * （やめた・失敗した。もう断っていないのに断りの文が残らないように）。無関係な操作から呼ばない（K-7）。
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

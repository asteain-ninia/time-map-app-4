// 終了の確認のうち、メインプロセスの側の判断。Electron は読み込まない。
//
// × ボタン・Alt+F4・タスクバー・OS のシャットダウンの close を止め、画面に問い合わせる。
// true が返ったときだけ閉じる。断られた・返事が無い・返事の形が違うときは閉じない。閉じると編集が
// 消えるため。
//
// - (1) close を止め、画面へ CloseRequest(requestId) を送る。
// - (2) preload は、確認の画面を出す前に、受け取ったという返事（ACK）を返す。
// - (3) 2 秒たっても ACK が無ければ、OS の確認の画面で利用者に聞く。自動では閉じない。後から
//   ACK が届けば (4) へ進み、OS の画面の答えは捨てる。
// - (4) ACK の後は、いつまでも待つ。利用者が何分考えてもよい。
// - 再読み込みが始まったら（did-start-loading）、問い合わせをやめる。閉じない。次の × でまた聞く。
// - 画面が落ちたら（render-process-gone）、未保存の編集はもう無いので閉じる。
//
// 受け取る相手がいるかを、did-finish-load で立てる印では決めない。途中で終わった
// ページ移動（ダウンロードなど）で印が消え、編集中なのに確認なしで閉じる。読み込みは終わったが
// 購読が無いと、× が効かなくなる。
//
// 残る制限:
//
// - 固まったままの画面で「終了する」を選ぶと、未保存の編集は消える。
// - quitRequested は全体で 1 つ。ウィンドウを増やすなら、ウィンドウごとに要る。
// - 許した後に app.quit() を呼び直す所は、単体テストだけで、E2E では通していない。E2E の
//   electronApp.close() は forceAllow を通る。

import { CLOSE_GUARD_LOG } from './close-guard-log';

/** close イベントに対する判断。値で分岐する語彙とする。 */
export const CLOSE_DECISION = {
  /** 閉じてよい。 */
  Allow: 'allow',
  /** 閉じない。呼び出し側が preventDefault する。 */
  Block: 'block',
} as const;

export type CloseDecision = (typeof CLOSE_DECISION)[keyof typeof CLOSE_DECISION];

/**
 * ACK の待ち時間。利用者が操作を考える時間ではない。preload は確認前に応答を返すため、動作している
 * 画面なら必ず間に合う。
 */
export const CLOSE_GUARD_ACK_TIMEOUT_MS = 2_000;

/** タイマーハンドル。Node の Timeout とテストの数値の両方を受け入れる。 */
export type CloseGuardTimer = unknown;

/** 合成ルートが結び付ける環境（時計・ID 生成・ログ）。 */
export interface CloseGuardEnv {
  /** 要求 ID の生成（本番は randomUUID）。応答の照合に使う。 */
  readonly newRequestId: () => string;
  readonly setTimer: (fn: () => void, ms: number) => CloseGuardTimer;
  readonly clearTimer: (timer: CloseGuardTimer) => void;
  /** 診断ログ 1 行の出力先（本番は console と 診断ログ）。 */
  readonly log: (message: string) => void;
  /** ACK を待つ時間。既定は {@link CLOSE_GUARD_ACK_TIMEOUT_MS}。 */
  readonly ackTimeoutMs?: number;
}

/** ウィンドウ 1 つ分の操作。 */
export interface CloseGuardWindowPorts {
  /** 画面へ、未保存の確認を頼む。 */
  readonly requestGuard: (requestId: string) => void;
  /** 実際にウィンドウを閉じる（window.close()）。許可されたときだけ呼ばれる。 */
  readonly closeWindow: () => void;
  /** アプリを終了する。app.quit() から来た close を許したときだけ呼ぶ。 */
  readonly quitApp: () => void;
  /**
   * 画面が有効な状態か（破棄もクラッシュもしていないか）。無効であれば確認せずに閉じる。
   * 応答可能かどうかは ACK で確認する。
   */
  readonly rendererReachable: () => boolean;
  /** このウィンドウの webContents.id。ほかの webContents からの返事を断るために使う。 */
  readonly senderId: () => number;
  /**
   * ACK がないときに表示する OS の確認ダイアログ。「終了する」が選ばれたら true、キャンセル・
   * 閉じた・表示できなかった場合は false を返す。E2E とスモークテストでは操作できず停止するため、
   * 即座に true を返す関数を渡す。
   */
  readonly confirmUnresponsiveClose: () => Promise<boolean>;
}

/** ウィンドウ 1 枚に結び付くガード。 */
export interface WindowCloseGuard {
  /** `window.on('close')` から呼ぶ。Block なら、呼び出し側が preventDefault する。 */
  readonly onCloseAttempt: () => CloseDecision;
  /**
   * `webContents.on('did-start-loading')` から呼ぶ。問い合わせ中なら、
   * 返事はもう来ないのでやめる。閉じない。
   */
  readonly noteRendererReloading: () => void;
  /**
   * `webContents.on('render-process-gone')` から呼ぶ。問い合わせ中なら、未保存の編集はもう
   * 無いので閉じる。
   */
  readonly noteRendererGone: () => void;
  /** ウィンドウ破棄時（'closed'）に呼ぶ。保留中の要求とタイマーを解放する。 */
  readonly dispose: () => void;
}

/** {@link CloseGuardHub.inspect} の結果。 */
export interface CloseGuardHubState {
  /** 応答待ちの要求の数。 */
  readonly pendingCount: number;
  /** 直近の close がアプリ終了由来かどうか。 */
  readonly quitRequested: boolean;
  /** 結び付いているガードごとの状態（平常時は `idle`）。 */
  readonly phases: readonly string[];
}

/**
 * 全ウィンドウの終了確認をまとめて管理する。`ipcMain.handle` はチャネルごとに 1 回しか
 * 登録できないため、応答をここで受け取り、requestId で各ウィンドウに振り分ける。
 */
export interface CloseGuardHub {
  /** ウィンドウ 1 枚にガードを結び付ける（createWindow から呼ぶ）。 */
  readonly attach: (ports: CloseGuardWindowPorts) => WindowCloseGuard;
  /**
   * 画面からの ACK。形は検査していない。`senderId` は返事を送った webContents.id。
   */
  readonly acceptAck: (payload: unknown, senderId: number) => void;
  /**
   * 画面からの応答。形式は検査していない。形式が違う・古い・別の webContents からのものは捨てる。
   * `senderId` は {@link acceptAck} と同じ。
   */
  readonly acceptVerdict: (payload: unknown, senderId: number) => void;
  /** `app.on('before-quit')` から呼ぶ。この後の close が、アプリの終了によるものだと控える。 */
  readonly noteQuitRequested: () => void;
  /**
   * 今の状態を読む。E2E が、前のテストの残りを調べるときに使う
   * （`src/shell/main/e2e-main-probe.ts`）。
   */
  readonly inspect: () => CloseGuardHubState;
  /**
   * これ以降の close をすべて許可する。E2E の後処理でのみ使用する。これがないと、未保存のまま
   * 終了するテストが確認ダイアログで停止し、終わらなくなる。
   */
  readonly forceAllow: (reason: string) => void;
}

/** レンダラーからメインプロセスへの判定 payload。信用せず実行時に検証する。 */
interface ParsedVerdict {
  readonly requestId: string;
  readonly allow: boolean;
}

function parseVerdict(payload: unknown): ParsedVerdict | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { requestId, allow } = payload as { requestId?: unknown; allow?: unknown };
  if (typeof requestId !== 'string' || requestId === '') return null;
  if (typeof allow !== 'boolean') return null;
  return { requestId, allow };
}

/** ACK（`{ requestId }`）の形を調べる。 */
function parseRequestId(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { requestId } = payload as { requestId?: unknown };
  return typeof requestId === 'string' && requestId !== '' ? requestId : null;
}

/**
 * 終了の確認の状態。
 * - idle: 何もしていない。
 * - awaitingAck: 問い合わせを送り、ACK を待っている。
 * - asking: ACK が来て、答えを待っている。時間の上限は無い。
 * - unresponsive: ACK が来ず、OS の確認の画面を出している。
 * - allowed: 許した後、もう一度 close を呼んでいる。
 */
type GuardPhase = 'idle' | 'awaitingAck' | 'asking' | 'unresponsive' | 'allowed';

/** 応答待ちの 1 要求分の解決口。ハブが requestId で検索する。 */
interface PendingEntry {
  /** ACK が来た。awaitingAck か unresponsive から asking へ移る。 */
  readonly ack: () => void;
  /** 判定を受けたときに呼ぶ（許可なら閉じ、拒否なら idle へ戻す）。 */
  readonly settle: (allow: boolean) => void;
  /** この要求を送った webContents.id（応答の送信元と比べる）。 */
  readonly senderId: number;
}

export function createCloseGuardHub(env: CloseGuardEnv): CloseGuardHub {
  const ackTimeoutMs = env.ackTimeoutMs ?? CLOSE_GUARD_ACK_TIMEOUT_MS;
  /** 応答待ちの要求 ID と解決口の対応表。ウィンドウをまたいで一意である。 */
  const pending = new Map<string, PendingEntry>();
  /** 登録済みガードの解放関数（forceAllow 用）。 */
  const released = new Set<() => void>();
  /** 直前の close が `app.quit()` によるものか。 */
  let quitRequested = false;
  /** 全部のウィンドウの状態を読む関数（{@link CloseGuardHub.inspect} 用）。 */
  const phaseReaders = new Set<() => GuardPhase>();

  const attach = (ports: CloseGuardWindowPorts): WindowCloseGuard => {
    let phase: GuardPhase = 'idle';
    let requestId: string | null = null;
    /** ACK 待ちのタイムアウト。asking へ移ったら解除する。 */
    let ackTimer: CloseGuardTimer = null;

    /** 保留中の要求（マップ登録と ACK タイマー）を解放する。状態遷移は呼び出し側が決める。 */
    const clearPending = (): void => {
      if (requestId !== null) {
        pending.delete(requestId);
        requestId = null;
      }
      if (ackTimer !== null) {
        env.clearTimer(ackTimer);
        ackTimer = null;
      }
    };

    /** 許された close を行う。app.quit() によるものなら、app.quit() を呼び直す。 */
    const completeClose = (): void => {
      if (quitRequested) {
        quitRequested = false;
        ports.quitApp();
        return;
      }
      ports.closeWindow();
    };

    /** 受け取る相手がいると分かったので、答えを待つ。 */
    const onAck = (): void => {
      // OS の確認ダイアログを表示した後に ACK が届いた場合も、画面からの応答を待つ。OS ダイアログ
      // 側の選択結果は、requestId が一致しないため破棄される。
      if (phase !== 'awaitingAck' && phase !== 'unresponsive') return;
      if (ackTimer !== null) {
        env.clearTimer(ackTimer);
        ackTimer = null;
      }
      phase = 'asking';
      env.log(CLOSE_GUARD_LOG.acked);
    };

    const settle = (allow: boolean): void => {
      clearPending();
      if (!allow) {
        // 終了の印も消す。残すと、次の × がアプリの終了として扱われる。
        phase = 'idle';
        quitRequested = false;
        env.log(CLOSE_GUARD_LOG.blocked);
        return;
      }
      // 先に allowed にする。次の close はそのまま通るので、繰り返しにならない。
      phase = 'allowed';
      env.log(CLOSE_GUARD_LOG.allowed);
      completeClose();
    };

    /**
     * OS の確認ダイアログの選択結果。表示中に ACK が届いた場合、再読み込みされた場合、または次の
     * 確認が発生した場合は破棄する。
     */
    const onUnresponsiveDecision = (dialogRequestId: string | null, quit: boolean): void => {
      if (phase !== 'unresponsive' || requestId !== dialogRequestId) {
        env.log(CLOSE_GUARD_LOG.unresponsiveStale);
        return;
      }
      if (!quit) {
        // 閉じない。終了の印も消す。次の × でまた聞く。
        clearPending();
        phase = 'idle';
        quitRequested = false;
        env.log(CLOSE_GUARD_LOG.unresponsiveCancelled);
        return;
      }
      // 利用者が「終了する」を選んだ。
      clearPending();
      phase = 'allowed';
      env.log(CLOSE_GUARD_LOG.unresponsiveQuit);
      completeClose();
    };

    /**
     * ACK が来ない。自動では閉じず、OS の確認画面を表示する。pending は残し、後から ACK が届けば
     * asking へ移行できるようにする。
     */
    const onAckTimeout = (): void => {
      ackTimer = null;
      phase = 'unresponsive';
      env.log(CLOSE_GUARD_LOG.unresponsivePrompting);
      const dialogRequestId = requestId;
      void (async (): Promise<void> => {
        let quit = false;
        try {
          quit = (await ports.confirmUnresponsiveClose()) === true;
        } catch {
          // 画面を出せなかったら、閉じない。
          quit = false;
        }
        onUnresponsiveDecision(dialogRequestId, quit);
      })();
    };

    /** レンダラーが応答できないときの「閉じる」分岐。データ損失方向ではない。 */
    const allowWithoutRenderer = (): CloseDecision => {
      clearPending();
      phase = 'allowed';
      env.log(CLOSE_GUARD_LOG.rendererGone);
      return CLOSE_DECISION.Allow;
    };

    /** 問い合わせをやめ、この後の close を通す（E2E の後始末用）。 */
    const release = (): void => {
      clearPending();
      phase = 'allowed';
    };
    released.add(release);
    const readPhase = (): GuardPhase => phase;
    phaseReaders.add(readPhase);

    const guard: WindowCloseGuard = {
      onCloseAttempt: () => {
        // 許可済み（自分で再発行した close、または強制許可）。
        if (phase === 'allowed') return CLOSE_DECISION.Allow;
        // 問い合わせ中の × は無視する。2 回送ると、未保存の確認の画面が二重に開く。
        if (phase === 'awaitingAck' || phase === 'asking' || phase === 'unresponsive') {
          env.log(CLOSE_GUARD_LOG.duplicate);
          return CLOSE_DECISION.Block;
        }
        // 画面が残っていなければ、聞いても返事は来ない。
        if (!ports.rendererReachable()) return allowWithoutRenderer();

        phase = 'awaitingAck';
        const id = env.newRequestId();
        requestId = id;
        pending.set(id, { ack: onAck, settle, senderId: ports.senderId() });
        ackTimer = env.setTimer(onAckTimeout, ackTimeoutMs);
        try {
          ports.requestGuard(id);
        } catch {
          // 送れなかったときも、画面が残っていないのと同じに扱う。
          return allowWithoutRenderer();
        }
        env.log(CLOSE_GUARD_LOG.requested);
        return CLOSE_DECISION.Block;
      },
      noteRendererReloading: () => {
        // 終了確認を中止する。途中で中断されるページ移動もあるため、ウィンドウは閉じない。OS の確認
        // ダイアログの選択結果も破棄する。
        if (phase !== 'awaitingAck' && phase !== 'asking' && phase !== 'unresponsive') return;
        clearPending();
        phase = 'idle';
        quitRequested = false;
        env.log(CLOSE_GUARD_LOG.rendererReloading);
      },
      noteRendererGone: () => {
        // 未保存の編集はもう無いので、閉じる。OS の確認の画面の答えも捨てる。
        if (phase !== 'awaitingAck' && phase !== 'asking' && phase !== 'unresponsive') return;
        clearPending();
        phase = 'allowed';
        env.log(CLOSE_GUARD_LOG.rendererGone);
        completeClose();
      },
      dispose: () => {
        clearPending();
        phase = 'idle';
        released.delete(release);
        phaseReaders.delete(readPhase);
      },
    };

    return guard;
  };

  /** 応答（ACK または判定）が要求を発行した webContents から来たかを検証する。 */
  const senderMatches = (entry: PendingEntry, senderId: number): boolean => {
    if (entry.senderId === senderId) return true;
    env.log(CLOSE_GUARD_LOG.senderMismatch);
    return false;
  };

  return {
    attach,
    acceptAck: (payload, senderId) => {
      const id = parseRequestId(payload);
      if (id === null) {
        env.log(CLOSE_GUARD_LOG.invalidVerdict);
        return;
      }
      const entry = pending.get(id);
      if (entry === undefined) {
        // 古い返事か、知らない id。OS の確認の画面を出している間は pending が残っているので、
        // ここには来ない。
        env.log(CLOSE_GUARD_LOG.staleVerdict);
        return;
      }
      if (!senderMatches(entry, senderId)) return;
      entry.ack();
    },
    acceptVerdict: (payload, senderId) => {
      const verdict = parseVerdict(payload);
      if (verdict === null) {
        env.log(CLOSE_GUARD_LOG.invalidVerdict);
        return;
      }
      const entry = pending.get(verdict.requestId);
      if (entry === undefined) {
        // 閉じたウィンドウへの答えか、知らない id。
        env.log(CLOSE_GUARD_LOG.staleVerdict);
        return;
      }
      if (!senderMatches(entry, senderId)) return;
      entry.settle(verdict.allow);
    },
    noteQuitRequested: () => {
      quitRequested = true;
    },
    inspect: () => ({
      pendingCount: pending.size,
      quitRequested,
      phases: [...phaseReaders].map((read) => read()),
    }),
    forceAllow: (reason) => {
      env.log(`${CLOSE_GUARD_LOG.forceAllowed}${reason}`);
      for (const release of released) release();
    },
  };
}

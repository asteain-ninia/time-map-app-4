// FR-107 の終了確認のうち、メインプロセス側の判断（Electron を使わない状態機械。開発ガイド §5.41）。
//
// × ボタン・Alt+F4・タスクバー・OS のシャットダウンの close を止めてレンダラーに尋ね、true が返ったときだけ閉じる。拒否・
// 無応答・不正な応答では閉じない。閉じないほうの失敗は「閉じられず困る」で済むが、閉じるほうの失敗では編集内容が消える。
//
// 進み方:
// - (1) close を preventDefault し、レンダラーへ CloseRequest(requestId) を送る。
// - (2) プリロードは、判定より前に、購読の中で受領 ACK を返す。ACK が返れば、尋ねる相手がいると分かる。
// - (3) ACK が既定の 2 秒で返らなければ、相手がいないのか、固まっているのかを区別できない。自動では閉じず、メインプロセスの
//   ダイアログ（Electron dialog.showMessageBox。既定はキャンセル）で利用者に尋ねる。後から ACK が届けば通常に戻り、
//   ダイアログの答えは requestId が合わないので無視する。
// - (4) ACK の後の判定には、時間の上限を置かない。利用者が何分考えてから答えても有効である。レンダラーが止まったときは、
//   次のどちらかで終わる。
//   - did-start-loading（再読み込み）: 尋ねるのをやめて idle に戻す。自動では閉じず、次の × で尋ね直す。
//   - render-process-gone（クラッシュ）: 未保存のデータはもう失われているので、確認せずに閉じる。
//
// 相手がいるかを、did-finish-load で立てる印では決めない。確定せずに終わったナビゲーション（ダウンロードや
// ERR_ABORTED）では、編集中の画面が残っているのに印が消え、確認せずに閉じてしまう。逆に、読み込みは終わったが購読が
// 無いと、尋ねても届かず、× が効かなくなる。
//
// 残る制限:
// - 固まったまま戻らないレンダラーで利用者が終了を選ぶと、未保存の編集は失われる。ダイアログに、未保存の詳しい状態は
//   出せない。
// - quitRequested は、ハブに 1 つだけである。ウィンドウを複数にするなら、どのウィンドウの close が quit によるものかを、
//   ウィンドウごとに持つ必要がある。
// - app.quit() から close を許し、もう一度 app.quit() を呼ぶ経路は、単体テストだけで、E2E では試していない。Playwright の
//   electronApp.close() は E2E_TEST の forceAllow を通るので、E2E は × ボタンだけを見ている。

import { CLOSE_GUARD_LOG } from './close-guard-log';

/** close イベントに対する判断。値で分岐する語彙とする（教訓 5.19）。 */
export const CLOSE_DECISION = {
  /** 閉じてよい（preventDefault しない）。 */
  Allow: 'allow',
  /** 閉じない（preventDefault する）。 */
  Block: 'block',
} as const;

export type CloseDecision = (typeof CLOSE_DECISION)[keyof typeof CLOSE_DECISION];

/**
 * 受領 ACK の待ち時間の既定値（2 秒）。利用者が考える時間ではない。プリロードは判定の前に ACK を返すため、
 * 応答できるレンダラーなら必ず間に合う。タイムアウトしたら、ダイアログで利用者に確認する。
 */
export const CLOSE_GUARD_ACK_TIMEOUT_MS = 2_000;

/**
 * ログ文言（診断ログに出る単一の真実源）。表は `close-guard-log.ts` に置き、画面には表示しない。
 */
export { CLOSE_GUARD_LOG };

/** タイマーハンドル。Node の Timeout とテストの数値の両方を受け入れる。 */
export type CloseGuardTimer = unknown;

/** 合成ルートが結び付ける環境（時計・ID 生成・ログ）。 */
export interface CloseGuardEnv {
  /** 要求 ID の生成（本番は randomUUID）。応答の照合に使う。 */
  readonly newRequestId: () => string;
  readonly setTimer: (fn: () => void, ms: number) => CloseGuardTimer;
  readonly clearTimer: (timer: CloseGuardTimer) => void;
  /** 診断ログ 1 行の出力先（本番は console と FR-117 ローカルログ）。 */
  readonly log: (message: string) => void;
  /** 購読者不在を検出する ACK 待ちの上限。既定値は {@link CLOSE_GUARD_ACK_TIMEOUT_MS}。 */
  readonly ackTimeoutMs?: number;
}

/** 1 ウィンドウ分の実物（BrowserWindow / webContents / app）へのインターフェース。 */
export interface CloseGuardWindowPorts {
  /** レンダラーへ未保存確認を依頼する（webContents.send）。 */
  readonly requestGuard: (requestId: string) => void;
  /** 実際にウィンドウを閉じる（window.close()）。許可されたときだけ呼ばれる。 */
  readonly closeWindow: () => void;
  /** アプリごと終了する（app.quit()）。quit 由来の close を許可したときだけ呼ばれる。 */
  readonly quitApp: () => void;
  /**
   * レンダラーが動作しているか（webContents とウィンドウが破棄されておらず、クラッシュしていない）。
   * 動作していなければ、確認せずにすぐ閉じる。購読者がいるかは、ここではなく ACK で判定する。
   */
  readonly rendererReachable: () => boolean;
  /**
   * このウィンドウの webContents.id。要求の送信元からの ACK と判定だけを受け付ける。別の webContents が requestId を
   * 詐称して、ほかのウィンドウを閉じるのを防ぐ。
   */
  readonly senderId: () => number;
  /**
   * ACK が返らないときに表示する確認ダイアログ（Electron dialog.showMessageBox）。true は利用者が「終了する」を
   * 選んだとき、false はキャンセル・閉じた・表示できなかったとき。既定のボタンはキャンセル。E2E と SMOKE では処理が
   * 停止するため、すぐに true を返す実装を渡す（理由は src/shell/main/index.ts）。
   */
  readonly confirmUnresponsiveClose: () => Promise<boolean>;
}

/** ウィンドウ 1 枚に結び付くガード。 */
export interface WindowCloseGuard {
  /** `window.on('close')` から呼ぶ。Block が返った場合、呼び出し側が preventDefault する。 */
  readonly onCloseAttempt: () => CloseDecision;
  /**
   * `webContents.on('did-start-loading')` から呼ぶ。確認中であれば応答が届かなくなるため、照会を中止して idle に
   * 戻す。自動では閉じず、次に × が押されたときに再確認する。
   */
  readonly noteRendererReloading: () => void;
  /**
   * `webContents.on('render-process-gone')` から呼ぶ。確認中であれば未保存のデータはすでに失われているため、
   * 確認せずに閉じる。確認中でなければ何もしない。
   */
  readonly noteRendererGone: () => void;
  /** ウィンドウ破棄時（'closed'）に呼ぶ。保留中の要求とタイマーを解放する。 */
  readonly dispose: () => void;
}

/** {@link CloseGuardHub.inspect} の戻り値。 */
export interface CloseGuardHubState {
  /** 応答待ちの要求の数。 */
  readonly pendingCount: number;
  /** 直近の close がアプリ終了由来かどうか。 */
  readonly quitRequested: boolean;
  /** 結び付いているガードごとの状態（平常時は `idle`）。 */
  readonly phases: readonly string[];
}

/**
 * 全ウィンドウの終了ガードをまとめる。IPC のハンドラー（`ipcMain.handle`）はアプリ全体で 1 回しか登録できないため、
 * 応答を requestId で適切なガードへ振り分ける。
 */
export interface CloseGuardHub {
  /** ウィンドウ 1 枚にガードを結び付ける（createWindow から呼ぶ）。 */
  readonly attach: (ports: CloseGuardWindowPorts) => WindowCloseGuard;
  /**
   * レンダラーの受領 ACK（未検証）。届けば、購読者がいると分かる。`senderId` は応答を送った webContents.id で、本番は必ず
   * event.sender.id を渡す。省略すると送信元を調べない（単体テスト用）。
   */
  readonly acceptAck: (payload: unknown, senderId?: number) => void;
  /**
   * レンダラーからの判定（未検証の生 payload）。不正・失効・sender 不一致は無視する。
   * `senderId` の決まりは {@link acceptAck} と同じである。
   */
  readonly acceptVerdict: (payload: unknown, senderId?: number) => void;
  /** `app.on('before-quit')` 用。この close がアプリ終了由来であることを記録する。 */
  readonly noteQuitRequested: () => void;
  /**
   * 現在の状態を読み取るだけの関数。E2E の起動再利用時に、前の検査が残した状態を調べるために使う
   * （`src/shell/main/e2e-main-probe.ts`）。状態は変更しない。
   */
  readonly inspect: () => CloseGuardHubState;
  /**
   * これ以後の close をすべて通す。E2E の後始末だけで使い、E2E_TEST のときだけつなぐ。無いと、未保存のまま終わる spec が
   * ガードに止められて終わらない（Playwright の app.close() は `app.quit()` を呼ぶ）。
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

/** ACK payload（`{ requestId }`）の検証。判定と違い allow は持たない。 */
function parseRequestId(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { requestId } = payload as { requestId?: unknown };
  return typeof requestId === 'string' && requestId !== '' ? requestId : null;
}

/**
 * ガード 1 個の状態。
 * - idle: × を待っている。
 * - awaitingAck: CloseRequest を送り、受領 ACK を待っている（時間の上限あり）。
 * - asking: ACK を受け取り、判定を待っている（時間の上限なし）。
 * - unresponsive: ACK が来ず、確認のダイアログを出している。後から ACK が届けば asking に戻る。
 * - allowed: 許可した後の 1 回だけの再 close の途中。届いた close はそのまま通す。
 */
type GuardPhase = 'idle' | 'awaitingAck' | 'asking' | 'unresponsive' | 'allowed';

/** 応答待ちの 1 要求分の解決口。ハブが requestId で検索する。 */
interface PendingEntry {
  /**
   * 受領 ACK を受けたときに呼ぶ（awaitingAck / unresponsive から asking へ移り、
   * ACK タイマーを解除する）。
   */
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
  /** 直近の close が `app.quit()` 由来かどうか（before-quit で true になる）。 */
  let quitRequested = false;
  /** 登録済みガードの状態を読み取る関数（{@link CloseGuardHub.inspect} 用）。 */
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

    /** 許可された close を実際に実行する。quit 由来なら app.quit を再発行する。 */
    const completeClose = (): void => {
      if (quitRequested) {
        quitRequested = false;
        ports.quitApp();
        return;
      }
      ports.closeWindow();
    };

    /** 受領 ACK の処理。生きた購読者を確認できたため、判定待ちへ移り ACK タイマーを解除する。 */
    const onAck = (): void => {
      // awaitingAck からの通常経路、または unresponsive（ACK タイムアウトで確認ダイアログを表示中）
      // に遅れて正規の ACK が届いた経路。どちらも有効な購読者がいる証明なので、判定待ち（asking）へ
      // 移る。unresponsive の場合、後から返るネイティブダイアログの選択結果は世代不一致で無視される
      // （onUnresponsiveDecision の requestId チェック）。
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
        // 拒否時は閉じない。quit 由来フラグも解除する。残しておくと、後続の × 操作がアプリ
        // 終了として扱われてしまうためである。
        phase = 'idle';
        quitRequested = false;
        env.log(CLOSE_GUARD_LOG.blocked);
        return;
      }
      // 許可時は 1 回限りのラッチを立ててから再 close する。
      // 再入した close は Allow で素通しになるため、ループしない。
      phase = 'allowed';
      env.log(CLOSE_GUARD_LOG.allowed);
      completeClose();
    };

    /**
     * 確認のダイアログの答えを受ける（true は終了する、false はキャンセル）。出している間に ACK が届いた、再読み込みされた、
     * 別の要求へ進んだ、のどれかなら、この答えは無視する。
     */
    const onUnresponsiveDecision = (dialogRequestId: string | null, quit: boolean): void => {
      if (phase !== 'unresponsive' || requestId !== dialogRequestId) {
        env.log(CLOSE_GUARD_LOG.unresponsiveStale);
        return;
      }
      if (!quit) {
        // キャンセル、棄却、または表示失敗の場合は閉じずに idle へ戻す。
        // 次の × 操作で再照会し、遅れて復帰したレンダラーなら通常の 3 択が出る。
        // 中止された終了要求を残さないよう quit 由来フラグも解除する。
        clearPending();
        phase = 'idle';
        quitRequested = false;
        env.log(CLOSE_GUARD_LOG.unresponsiveCancelled);
        return;
      }
      // 「終了する」が明示選択されたため閉じる。quit 由来なら app.quit を再発行する。
      clearPending();
      phase = 'allowed';
      env.log(CLOSE_GUARD_LOG.unresponsiveQuit);
      completeClose();
    };

    /**
     * ACK が来ないときの処理。購読者がいないのか、フリーズしているのかは区別できないため、自動では閉じず、確認
     * ダイアログを表示する。pending は残し、後から ACK が届けば onAck が asking に移す。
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
          // ダイアログ表示自体が失敗または棄却された場合は、安全側として閉じない。本当に
          // 破棄されていれば、render-process-gone または did-start-loading の購読処理が照会を
          // 終了する。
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

    /** 強制許可（E2E teardown）用。保留中の要求を解放し、以後の close を素通しにする。 */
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
        // 照会中（ACK 待ち、判定待ち、応答なしダイアログ提示中）の再度の × 操作は無視する。
        // 2 通目の IPC を送らないことで、レンダラー側で未保存ダイアログが二重に開いて最初の
        // resolver が孤立するのと、応答なしダイアログの二重提示を防ぐ。
        if (phase === 'awaitingAck' || phase === 'asking' || phase === 'unresponsive') {
          env.log(CLOSE_GUARD_LOG.duplicate);
          return CLOSE_DECISION.Block;
        }
        // 物理的に到達不能（破棄済みまたはクラッシュ済み）なら照会しても無駄なため、
        // 即座に allow する。
        if (!ports.rendererReachable()) return allowWithoutRenderer();

        phase = 'awaitingAck';
        const id = env.newRequestId();
        requestId = id;
        pending.set(id, { ack: onAck, settle, senderId: ports.senderId() });
        ackTimer = env.setTimer(onAckTimeout, ackTimeoutMs);
        try {
          ports.requestGuard(id);
        } catch {
          // 送信自体が失敗した（照会の直前に webContents が消えたなど）場合は、
          // 到達不能と同じ扱いとする。
          return allowWithoutRenderer();
        }
        env.log(CLOSE_GUARD_LOG.requested);
        return CLOSE_DECISION.Block;
      },
      noteRendererReloading: () => {
        // 照会中に document 破棄が始まったため、照会を中止して idle へ戻す。中断ナビゲーションでも
        // fail-open しないよう自動では閉じない。応答なしダイアログ表示中（unresponsive）でも同様に
        // 中止し、後から届く選択結果は世代不一致で無効にする。
        if (phase !== 'awaitingAck' && phase !== 'asking' && phase !== 'unresponsive') return;
        clearPending();
        phase = 'idle';
        quitRequested = false;
        env.log(CLOSE_GUARD_LOG.rendererReloading);
      },
      noteRendererGone: () => {
        // 照会中にクラッシュした場合は、未保存データがプロセスごと失われているため確認を省略して
        // 閉じる。応答なしダイアログ表示中（unresponsive）でも同様とし、後から届く選択結果は
        // 世代不一致で無効にする。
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
  const senderMatches = (entry: PendingEntry, senderId: number | undefined): boolean => {
    // senderId が省略された場合（純ロジックテスト）は検証しない。
    // 合成ルートは必ず event.sender.id を渡す。
    if (senderId === undefined) return true;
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
        // ACK タイムアウト後に遅れて届いたもの、すでに解放済みのもの、または偽造 ID。
        // なお unresponsive 中は pending を保持するため、通常は届く。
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
        // すでに解放されたウィンドウ宛て、または偽造 ID。破棄タイムアウトは無いため通常は起きない。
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

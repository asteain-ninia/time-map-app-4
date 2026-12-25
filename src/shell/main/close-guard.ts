// FR-107 終了確認ガードの CLOSE ブリッジ（メインプロセス側の判断ロジック）。
//
// これまで `createWindow` には `window.on('close')` が無く、× ボタン、Alt+F4、タスクバー、
// OS シャットダウンは未保存確認を一切通さずにウィンドウを閉じていた（残 HIGH リスク）。
// レンダラー側の 3 択ガード（unsaved-guard.ts / quitGuard）は実装・結線済みであり、
// 欠けていたのはメインプロセス側の close を止めてそのガードを起動し、許可されたときだけ閉じる
// ブリッジだけだった。このモジュールはその状態機械を Electron 抜きで保持する（開発ガイド §5.41）。
// メインプロセスのロジックを Electron 非依存に置き、合成ルートだけが実物を結び付ける。
//
// 契約（STATE.md 2026-07-02 の教訓「配線時 false=閉じない契約厳守」）:
// close が届いたら preventDefault し、レンダラーへ照会して true が返ったときだけ再度 close する。
// 拒否・無応答・不正応答では閉じない（fail-closed）。
//
// ADR: 購読者が生きているかを片方向ラッチではなく即時 ACK で判定する。
//
// 旧実装は「did-finish-load でしか true に戻らない片方向 rendererLoaded ラッチ」で購読者の生存を
// 推定していた。これは敵対レビューで次の 3 つの実機バグを生むことがプローブで実証された。
// - [所見1 HIGH fail-OPEN] ナビゲーションが開始したものの確定せずに終わると（stop()、
//   ダウンロード化、did-fail-load、ERR_ABORTED）、元の document（App と未保存編集）が生きているのに
//   rendererLoaded が恒久的に false になり、close が毎回確認省略で閉じる。
// - [所見2 逆方向] did-finish-load は出たものの購読者がいない場合（別 document の確定、
//   App root のアンマウント、購読レース）、照会がどこにも届かない。
//   asking 中の再度の × 操作は無視されるため、× ボタンが恒久的に無効になる。
// - [所見3] タイムアウト後に届いた判定を無言で破棄するため、利用者の選択が消え、ラッチが孤立する。
//
// 解消のための設計（受領 ACK と判定の分離）:
// - (1) メインプロセスは close を preventDefault し、レンダラーへ CloseRequest(requestId) を送る。
// - (2) プリロードは CloseRequest 受信時点で、判定より前に同期的に ACK を返す。
//   ACK は購読ラッパーの中で送るため、ACK が返ることは生きた購読者が実在することの証明になる。
// - (3) メインプロセスは短い ACK タイムアウト（既定 2 秒）で ACK が返らない状態を検出する。
//   - ACK あり: 購読者が実在する。以後はラッチに依存せず判定を待つ。
//     中断ナビゲーション後も元 document の購読者が ACK を返すため、誤って fail-open しない（所見1
//     の解消）。
//   - ACK なし: 「購読者不在」か「生きているが JS が ackTimeout を超えてブロックしている
//     （フリーズ）」かを区別できない。旧実装はこれを購読者不在とみなして確認を省略し閉じていたが、
//     巨大な checkConsistency などでフリーズした未保存データ付きのレンダラーを黙って閉じるのは
//     fail-closed 契約違反だった（所見1 HIGH・最終レビュー）。
//     解消後は自動では閉じず、メインプロセスのネイティブダイアログ（Electron
//     dialog.showMessageBox、レンダラー不要、既定ボタンはキャンセル）で利用者に明示確認する。
//     遅れて正規の ACK が届けば通常フローへ復帰し、ダイアログの後着選択は requestId 世代で
//     失効させて無視する。
// - (4) ACK 後の判定には恣意的な破棄タイムアウトを置かない。
//   利用者がダイアログの前で何分悩んでも、遅れて届いた応答は必ず有効である（所見3 の解消）。
//   ハングして永遠に応答しないレンダラーは、代わりにレンダラー停止の購読で終了させる。
//   - did-start-loading（document 破棄開始・再読み込み）: 照会を中止して idle へ戻す。
//     中断ナビゲーションで fail-open しないため自動では閉じない。次の × 操作で再照会する。
//   - render-process-gone（クラッシュ）: 未保存データはプロセスごと失われているため、
//     ダイアログのままウィンドウが固まるのを防ぐ目的で確認を省略して閉じる。
//
// 非対称の原則（脱出口の設計思想は不変）: 閉じない側の失敗は「閉じられず困る（復旧可能）」だが、
// 閉じる側の失敗は「編集内容が消える（復旧不能）」である。安全側は常に「閉じない」である。
// ただし所見1〜3はいずれも「守るものがあるか」の誤判定だったため、ACK で購読者の生存を正しく
// 判定してから安全側へ倒す。
//
// 既知の残リスク（実装レビュー時に記録・ADR）:
// - [フリーズ] JS スレッドが ackTimeout 以上ブロックした「生きているが応答不能」なレンダラーは ACK
//   を返せない。所見1 の解消後はこれを黙って閉じず、ネイティブ確認ダイアログで利用者の判断に委ねる
//   （既定ボタンはキャンセルで閉じない）。ダイアログ表示中にレンダラーが回復して ACK を返せば通常の
//   3 択へ復帰し、ダイアログの後着選択は requestId 世代で失効させて無視する。
//   残る課題は「フリーズしたまま回復せず、利用者が終了を選ぶ」ケースだが、これは情報を与えた上での
//   明示選択なので黙ってのデータ損失ではない。ただしネイティブダイアログにアプリ内の未保存状態を
//   詳細表示できないという限界は残る。ACK は判定の実行より前に同期送出されるため、
//   通常の重い描画では ackTimeout 以内に必ず返り、真にフリーズしたときだけダイアログが出る。
// - [LOW-1 多重ウィンドウの quit 集約] quitRequested はハブ単位の 1 フラグである。
//   現行アプリは単一ウィンドウなので実害はないが、複数ウィンドウを常用する場合は「どのウィンドウの
//   close が quit 由来か」をウィンドウ単位で保持する必要がある（既知制限）。
// - [LOW-3 quit 再発行経路の実機未検証] app.quit() 由来の close 許可から app.quit() 再発行までの
//   経路は単体テストで固定しているが、E2E では未実測である。
//   Playwright の electronApp.close() は E2E_TEST の forceAllow に倒すため、
//   × ボタン経路のみ E2E 化している（既知ギャップ）。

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
 * ACK が返らないことを検出するための待ち時間の既定上限（2 秒）。利用者が悩む時間ではない。
 * プリロードは判定の実行より前に同期で ACK を送るため、生きて応答できる購読者はこの時間内に必ず
 * 返す。これを超えて ACK が無い場合は「購読者不在」か「フリーズ」かを区別できないため、
 * 自動では閉じずネイティブ確認ダイアログで明示確認する（所見1 HIGH の解消）。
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
   * レンダラーの物理的な生存（webContents が生存しており、クラッシュしておらず、
   * window も未破棄であること）。購読者が生きているかはここでは判定せず、ACK で判定する（所見1 の
   * 片方向ラッチ問題の解消）。破棄済みまたはクラッシュ済みなら照会しても無駄なため、
   * 即座に allow するために使う。
   */
  readonly rendererReachable: () => boolean;
  /**
   * このウィンドウの webContents.id（所見3 の event.sender 検証用）。
   * ハブは要求の送信先 id を記録し、ACK と判定がこの id の webContents から来た場合だけ受理する。
   * 別 webContents が要求 ID を詐称して他ウィンドウの close を許可または阻害するのを防ぐ。
   * 単一ウィンドウの現行アプリでは防御的措置である。
   */
  readonly senderId: () => number;
  /**
   * ACK タイムアウト時（レンダラーがフリーズまたは購読者不在で ACK が返らないとき）に利用者へ
   * 表示するネイティブ確認ダイアログ（Electron dialog.showMessageBox、レンダラー不要）。
   * 解決値は true が利用者の「終了する」明示選択、false がキャンセル・棄却・表示失敗を表す。
   * fail-closed のため既定ボタンは「キャンセル」（false）とする。
   * E2E と SMOKE ではハーネスが無限にブロックされるため、合成ルートが即座に true（従来の
   * allowWithoutRenderer 相当）へ結び付ける。理由は src/shell/main/index.ts のコメントを参照。
   */
  readonly confirmUnresponsiveClose: () => Promise<boolean>;
}

/** ウィンドウ 1 枚に結び付くガード。 */
export interface WindowCloseGuard {
  /** `window.on('close')` から呼ぶ。Block が返った場合、呼び出し側が preventDefault する。 */
  readonly onCloseAttempt: () => CloseDecision;
  /**
   * `webContents.on('did-start-loading')` から呼ぶ。照会中（ACK 待ち、判定待ち、
   * 応答なしダイアログ提示中）に document 破棄が始まったら、その照会は届かなくなるため中止して idle
   * に戻す。中断ナビゲーションで fail-open しないよう自動では閉じない。次の × 操作で再照会する。
   */
  readonly noteRendererReloading: () => void;
  /**
   * `webContents.on('render-process-gone')` から呼ぶ。照会中（ACK 待ち、判定待ち、
   * 応答なしダイアログ提示中）にレンダラーがクラッシュしたら、未保存データはプロセスごと
   * 失われているため、ダイアログのままウィンドウが固まらないよう確認を省略して閉じる。
   * 照会中でなければ無視し、通常操作中のクラッシュで勝手に閉じないようにする。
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
 * 全ウィンドウ分の close ガードを束ねるハブ。IPC 受け口（`ipcMain.handle`）はアプリ全体で 1 回しか
 * 登録できないため、応答の振り分けはこのハブが担当する。
 * ウィンドウ再作成や dev リロードでハンドラが多重登録されるのを防ぎ、要求 ID で正しいガードへ
 * 配送する。
 */
export interface CloseGuardHub {
  /** ウィンドウ 1 枚にガードを結び付ける（createWindow から呼ぶ）。 */
  readonly attach: (ports: CloseGuardWindowPorts) => WindowCloseGuard;
  /**
   * レンダラーからの受領 ACK（未検証の生 payload）。CloseRequest を受けた購読者が判定より前に
   * 返すため、これが届くことは生きた購読者が実在する証明になる（所見1/2 の判定の核心）。
   * `senderId` は応答を送った webContents.id（所見3 の検証用）。
   * 合成ルートは必ず event.sender.id を渡す。省略時（純ロジックテスト）は sender 検証を行わない。
   */
  readonly acceptAck: (payload: unknown, senderId?: number) => void;
  /**
   * レンダラーからの判定（未検証の生 payload）。不正・失効・sender 不一致は無視する。
   * `senderId` は所見3 の検証用であり、{@link acceptAck} と同じ規約である。
   */
  readonly acceptVerdict: (payload: unknown, senderId?: number) => void;
  /** `app.on('before-quit')` 用。この close がアプリ終了由来であることを記録する。 */
  readonly noteQuitRequested: () => void;
  /**
   * 現在の状態を読み取るだけの口。E2E の起動再利用時に、前の検査が残した状態を調べるために使う
   * （`src/shell/main/e2e-main-probe.ts`）。状態は変更しない。
   */
  readonly inspect: () => CloseGuardHubState;
  /**
   * 以後の close を無条件に素通しにする。この関数自体は閉じない。本番経路の呼び出し元は無い。
   * E2E ハーネス（Playwright の app.close() は `app.quit()` を評価する）の後始末専用の脱
   * 出口であり、合成ルートが E2E_TEST のときだけ結び付ける。
   * これが無いと、未保存状態で終わる既存 spec の終了処理がガードに阻まれて固まる。
   * テスト基盤の都合であり、製品の挙動は変えない。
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
 * - idle: 平常時。× 操作待ち。
 * - awaitingAck: CloseRequest を送って受領 ACK を待っている（ACK タイムアウト有効）。
 * - asking: ACK を受け取った（購読者が実在する）。判定を待っている。破棄タイムアウトは無い。
 * - unresponsive: ACK タイムアウトした（購読者不在またはフリーズ）。
 *   ネイティブ確認ダイアログを提示中。pending は保持し、遅れて正規の ACK が届けば asking へ
 *   復帰する。ダイアログの後着選択は requestId 世代で失効させて無視する（所見1）。
 * - allowed: 許可済み。1 回限りの再 close 中であり、再入した close は素通しにする。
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
  /** この要求を送った webContents.id（所見3 の応答 sender 検証用）。 */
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
      // awaitingAck からの通常経路、または unresponsive（ACK タイムアウトで確認ダイアログを提示
      // 中）に遅れて正規の ACK が届いた経路。どちらも生きた購読者がいる証明なので、
      // 判定待ち（asking）へ移る。unresponsive の場合、後から解決するネイティブダイアログの選択は
      // 世代不一致で無視される（onUnresponsiveDecision の requestId チェック）。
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
     * 応答なしダイアログの結果処理（true は終了する、false はキャンセルまたは棄却）。
     * 二重決定の競合を requestId 世代で防ぐ（所見1 の規律）。
     * ダイアログ表示中に正規の ACK が届いて asking へ移った場合、再読み込みで idle に戻った場合、
     * すでに別要求へ進んでいた場合は、このダイアログの後着選択を失効扱いとして無視し、
     * ACK 到着後の verdict を優先する。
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
     * ACK が来ない場合、「購読者不在」か「フリーズ（生きているが応答不能）」かを区別できない（所見1
     * HIGH）。旧実装はここで確認を省略して閉じていたが、フリーズした未保存レンダラーを黙って閉じる
     * fail-closed 契約違反だった。解消後は自動では閉じず、レンダラー不要のネイティブ確認
     * ダイアログで利用者の判断に委ねる。pending は解放しない。
     * 遅れて正規の ACK が届けば onAck が asking へ復帰させ、ダイアログの後着選択は世代で失効する。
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
          // ダイアログ表示自体が失敗または棄却された場合は、安全側として閉じない。
          // 本当に破棄されていれば、render-process-gone または did-start-loading の購読が照会を
          // 終わらせる。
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
        // 照会中に document 破棄が始まったため、照会を中止して idle へ戻す。
        // 中断ナビゲーションでも fail-open しないよう自動では閉じない（所見1 の核心）。
        // 応答なしダイアログ提示中（unresponsive）でも同様に中止し、後着選択は世代で失効させる。
        if (phase !== 'awaitingAck' && phase !== 'asking' && phase !== 'unresponsive') return;
        clearPending();
        phase = 'idle';
        quitRequested = false;
        env.log(CLOSE_GUARD_LOG.rendererReloading);
      },
      noteRendererGone: () => {
        // 照会中にクラッシュした場合は、未保存データがプロセスごと失われているため確認を省略して
        // 閉じる。応答なしダイアログ提示中（unresponsive）でも同様とし、後着選択は世代で
        // 失効させる。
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

  /** 応答（ACK または判定）が要求を発行した webContents から来たかを検証する（所見3）。 */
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

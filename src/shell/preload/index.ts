import { contextBridge, ipcRenderer } from 'electron';

import {
  IPC_CHANNEL,
  type AppPrefs,
  type AppPrefsWriteResult,
  type AutoSaveConfig,
  type BackupCount,
  type BackupListing,
  type BackupListRequest,
  type ConfigureAutoSaveResponse,
  type DiagnosticLogRecord,
  type LoadResponse,
  type SaveRequest,
  type SaveResponse,
  type TimeMapApi,
  type Unsubscribe,
} from '../ipc/contract';
import {
  E2E_HARNESS_BRIDGE_KEY,
  isE2eHarnessArgv,
  type E2eHarnessBridge,
} from '../ipc/e2e-harness';

// U15: プリロードの公開側（開発ガイド §5.33、受け入れ基準 4, 6）。
//
// `contextIsolation: true` と `sandbox: true` の環境で動作する。
// ブリッジを越えて公開するのは、型付きの `TimeMapApi` だけである。
// 保存・別名で保存・読み込み・ドラッグ＆ドロップによる読み込み・自動保存設定の最小限のラッパーを
// 提供する。レンダラーはチャネル文字列や生の `fs` ハンドルを参照できず、ファイル I/O にはこれらの型
// 付き呼び出しだけを経由する（FR-02 サンドボックス、受け入れ基準 6）。
//
// 単一の真実源: チャネル名と引数・戻り値の型は、メインプロセスの受信側と同じ `../ipc/contract` から
// 読み込む。公開テストでは、`buildApi()` が構造的に `TimeMapApi` を満たし、
// コントラクトのチャネルを使うことを検証する。そのため、片側だけチャネル名を変更するとテストが
// 失敗する。

/** レンダラーへ公開する型付き API オブジェクトを構築する。 */
export function buildApi(): TimeMapApi {
  // 所見 2 [MED]: `onCloseRequest` は単一購読に制限する（最新優先）。
  // この変数は、この API が保持する現在の終了要求リスナーである。
  // 複数の購読者がいるとそれぞれが受領確認（ACK）と判定を送り、メインプロセスは先に届いた判定を
  // 採用する。未保存の変更を持つ購読者の `allow: false` が遅れて届くと無視され、
  // 安全でない状態で終了し得る。2 回目の登録では必ず 1 つ目を解除してから登録し、
  // 購読者を常に最新の 1 つだけに保つことで先着優先を防ぐ。
  let closeRequestListener: ((event: unknown, requestId: unknown) => void) | null = null;

  return {
    save: (req: SaveRequest): Promise<SaveResponse> =>
      ipcRenderer.invoke(IPC_CHANNEL.Save, req) as Promise<SaveResponse>,
    saveAs: (req: SaveRequest): Promise<SaveResponse> =>
      ipcRenderer.invoke(IPC_CHANNEL.SaveAs, req) as Promise<SaveResponse>,
    load: (): Promise<LoadResponse> =>
      ipcRenderer.invoke(IPC_CHANNEL.Load) as Promise<LoadResponse>,
    loadDropped: (droppedPath: string): Promise<LoadResponse> =>
      ipcRenderer.invoke(IPC_CHANNEL.LoadDropped, droppedPath) as Promise<LoadResponse>,
    // UC1 round-2 の保存宛先の遅延昇格: レンダラー側の読み込み確定時点で、読み込み時の
    // `commitToken` を送り返す。これによりメインプロセスは、ドメイン層まで到達した
    // 読み込みについてのみ `currentPath` を更新する。読み込み成功で即座に更新する動作は廃止した。
    // 修復を中止したファイルを Ctrl+S で上書きしないためである。
    commitLoadedPath: (token: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC_CHANNEL.CommitLoadedPath, token) as Promise<boolean>,
    // FR-04 ベースマップ差し替え: メインプロセスが画像ダイアログを開いてファイルを読み込む。
    // レンダラーが受け取るのはバイト列だけである。キャンセルまたは読み込み失敗時は `null` が返る。
    openImage: (): Promise<Uint8Array | null> =>
      ipcRenderer.invoke(IPC_CHANNEL.OpenImage) as Promise<Uint8Array | null>,
    configureAutoSave: (config: AutoSaveConfig): Promise<ConfigureAutoSaveResponse> =>
      ipcRenderer.invoke(IPC_CHANNEL.ConfigureAutoSave, config) as Promise<ConfigureAutoSaveResponse>,
    // メインプロセスからレンダラーへの一方向イベント購読。
    // `ipcRenderer.on` をラップし、レンダラーに生の `IpcRendererEvent` やチャネル文字列を
    // 触れさせない（コールバックは引数なしで呼ぶ）。返す `Unsubscribe` は `removeAllListeners`
    // ではなく登録したリスナーだけを解除するため、複数購読者やアンマウント時の後始末でも安全に
    // 動作する。
    onAutoSaveTick: (listener: () => void): Unsubscribe => {
      const wrapped = (): void => {
        listener();
      };
      ipcRenderer.on(IPC_CHANNEL.AutoSaveTick, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNEL.AutoSaveTick, wrapped);
      };
    },
    // FR-107 終了ブリッジ: メインプロセスの終了照会を受け、レンダラーの未保存確認ガードを実行して
    // 応答する。一方向イベント `CloseRequest` で要求 ID を受け取り、ガードの判定を `CloseResponse`
    // で同じ ID とともに返す。メインプロセスは期限切れの応答を ID で破棄できる。
    //
    // 安全側（fail-closed）に倒す要点: ガードが例外を投げるか reject しても、必ず応答を返す。
    // ACK の後の判定待ちには時間切れが無いため、応答しないとメインプロセスは待ち続け、
    // 利用者には閉じるボタンが効かないように見える。例外時の判定は `false`（閉じない）とし、
    // 例外によって閉じる方向には倒さない。
    onCloseRequest: (runGuard: () => Promise<boolean>): Unsubscribe => {
      // 所見 2: 単一購読を強制する。既存の終了要求リスナーがあれば、新しいものを登録する前に必ず
      // 解除する（最新優先）。これにより先着の `allow: true` や二重の ACK、二重判定を防ぐ。
      if (closeRequestListener !== null) {
        ipcRenderer.removeListener(IPC_CHANNEL.CloseRequest, closeRequestListener);
        closeRequestListener = null;
      }
      const wrapped = (_event: unknown, requestId: unknown): void => {
        // メインプロセスは必ず空でない文字列の ID を送る。それ以外は照合できないため、
        // 何もせず破棄する。
        if (typeof requestId !== 'string' || requestId === '') return;
        // 受領確認 ACK（判定とは分離）: 判定を実行する前に同期的に、有効な購読者が存在することを
        // メインプロセスへ返す。この ACK は購読ラッパー内で送るため、到達したことは App が
        // `onCloseRequest` を購読済みであり元のドキュメントが生存している証になる。
        // メインプロセスは短い ACK タイムアウトで購読者不在を検出できるため、
        // 生存中に誤って安全でない終了側（fail-open）へ倒さない（`close-guard.ts` の ADR: 片方向
        // `rendererLoaded` ラッチの根治）。送信失敗は無視する。
        // ACK が届かなければメインプロセスは購読者不在として安全に処理する。
        void ipcRenderer.invoke(IPC_CHANNEL.CloseAck, { requestId }).catch(() => undefined);
        void (async (): Promise<void> => {
          let allow = false;
          try {
            allow = (await runGuard()) === true;
          } catch {
            allow = false;
          }
          try {
            await ipcRenderer.invoke(IPC_CHANNEL.CloseResponse, { requestId, allow });
          } catch {
            // 応答の送信自体が失敗した場合（ウィンドウ破棄中など）は、メインプロセスは判定を受け
            // 取れず、閉じない側（fail-closed）のままになる。
            // ここで再送すると二重応答になるため何もしない。
          }
        })();
      };
      closeRequestListener = wrapped;
      ipcRenderer.on(IPC_CHANNEL.CloseRequest, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNEL.CloseRequest, wrapped);
        // 自身がまだ現在のリスナーである場合だけ参照をクリアする。
        // 別の購読に置き換わっていれば触らない。
        if (closeRequestListener === wrapped) closeRequestListener = null;
      };
    },
    // 診断ログの追記（FR-117、FR-02）。共有の `AppendLog` チャネル経由で記録を送り、
    // メインプロセスがローカルの JSONL ファイルへ永続化する。
    // ベストエフォートであり、レンダラー側の送信先は reject を無視するため、
    // ログ出力経路がクラッシュの原因になることはない。
    appendLog: (record: DiagnosticLogRecord): Promise<void> =>
      ipcRenderer.invoke(IPC_CHANNEL.AppendLog, record) as Promise<void>,
    // アプリ側の設定（`userData` 配下の JSON ファイル 1 つ）。
    // プロジェクトの内容とは無関係で、初回起動ガイドを再表示しないといった、
    // この PC 上の記録だけを保存する。
    readAppPrefs: (): Promise<AppPrefs> =>
      ipcRenderer.invoke(IPC_CHANNEL.ReadAppPrefs) as Promise<AppPrefs>,
    writeAppPrefs: (patch: Partial<AppPrefs>): Promise<AppPrefsWriteResult> =>
      ipcRenderer.invoke(IPC_CHANNEL.WriteAppPrefs, patch) as Promise<AppPrefsWriteResult>,
    // 増分 8D: 世代の一覧取得と、一覧の `id` による開く操作。
    // レンダラーはファイルパスを一切扱わず、一覧も開く操作も `id` だけを使う。
    // 依頼内容は「元のファイルを選ばせる」の真偽値だけであり、レンダラーから受け取った
    // オブジェクトをそのまま渡さず、ここで組み立て直す。
    listBackups: (request?: BackupListRequest): Promise<BackupListing> =>
      (request?.pickSource === true
        ? ipcRenderer.invoke(IPC_CHANNEL.ListBackups, { pickSource: true })
        : ipcRenderer.invoke(IPC_CHANNEL.ListBackups)) as Promise<BackupListing>,
    openBackup: (id: string): Promise<LoadResponse> =>
      ipcRenderer.invoke(IPC_CHANNEL.OpenBackup, id) as Promise<LoadResponse>,
    // 増分 8D の修正: 世代の地物数の遅延取得、選択操作の終了、件数取得、保存先の解除（新規作成
    // 用）。
    countBackupFeatures: (id: string): Promise<number | null> =>
      ipcRenderer.invoke(IPC_CHANNEL.CountBackupFeatures, id) as Promise<number | null>,
    endBackupChoice: (): Promise<void> =>
      ipcRenderer.invoke(IPC_CHANNEL.EndBackupChoice) as Promise<void>,
    countBackups: (): Promise<BackupCount> =>
      ipcRenderer.invoke(IPC_CHANNEL.CountBackups) as Promise<BackupCount>,
    forgetSaveTarget: (): Promise<void> =>
      ipcRenderer.invoke(IPC_CHANNEL.ForgetSaveTarget) as Promise<void>,
  };
}

const api: TimeMapApi = buildApi();

contextBridge.exposeInMainWorld('timeMapApi', api);

/**
 * E2E 専用ブリッジ（`src/shell/ipc/e2e-harness.ts`）。メインプロセスが `E2E_TEST=1` のときだけ
 * `additionalArguments` で渡すフラグが `argv` に含まれる場合に限り、`timeMapE2E` を公開する。
 * 公開するのはハーネスが有効であるという印だけで、I/O は一切持たない。
 * 読み込みはレンダラー側が既存の型付き IPC を経由する。本番ビルドではフラグが無いため、
 * この関数は何も公開しない。テストで `contextBridge` をフェイクに差し替えて両側を検証できるよう、
 * `expose` を引数に取る。戻り値は公開したかどうかである。
 */
export function exposeE2eHarnessIfRequested(
  argv: readonly string[],
  expose: (key: string, value: E2eHarnessBridge) => void,
): boolean {
  if (!isE2eHarnessArgv(argv)) return false;
  expose(E2E_HARNESS_BRIDGE_KEY, Object.freeze({ harness: true }));
  return true;
}

// sandbox 付きプリロードでも `process.argv` は Electron から提供され、`additionalArguments`
// がここに格納される。フラグが無ければ何もしない。
exposeE2eHarnessIfRequested(process.argv, (key, value) => {
  contextBridge.exposeInMainWorld(key, value);
});

export type { TimeMapApi };

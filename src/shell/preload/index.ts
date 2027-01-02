import { contextBridge, ipcRenderer, webUtils } from 'electron';

import {
  IPC_CHANNEL,
  type AppPrefs,
  type AppPrefsWriteResult,
  type BackupCount,
  type BackupListing,
  type BackupListRequest,
  type DiagnosticLogRecord,
  type LoadResponse,
  type OpenImageResponse,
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

// 画面に公開する関数。画面から使えるのは `TimeMapApi` だけで、チャネルの名前も `fs` も見せない。
// チャネルの名前と型は `../ipc/contract` から読む。

/** レンダラーへ公開する型付き API オブジェクトを構築する。 */
export function buildApi(): TimeMapApi {
  // 閉じる問い合わせの購読は 1 つだけにする。2 つあると、先に届いた答えが使われ、未保存の変更がある
  // 側の「閉じない」が無視されることがある。新しく購読したら、前のものを外す。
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
    pathForDroppedFile: (file: File): string => webUtils.getPathForFile(file),
    // 読み込みを終えた画面からトークンを送り返す。読めただけでは保存先を変えない。変えると、
    // 修復をやめたファイルが次の Ctrl+S で上書きされる。
    commitLoadedPath: (token: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC_CHANNEL.CommitLoadedPath, token) as Promise<boolean>,
    // 背景地図の画像を選択させて読み込む。画面が受け取るのは、バイト列か、失敗した理由だけ。
    openImage: (): Promise<OpenImageResponse> =>
      ipcRenderer.invoke(IPC_CHANNEL.OpenImage) as Promise<OpenImageResponse>,
    // 自動保存の時刻通知を購読する。`IpcRendererEvent` は画面に渡さない。返す関数は、
    // 登録したものだけを解除する。
    onAutoSaveTick: (listener: () => void): Unsubscribe => {
      const wrapped = (): void => {
        listener();
      };
      ipcRenderer.on(IPC_CHANNEL.AutoSaveTick, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNEL.AutoSaveTick, wrapped);
      };
    },
    // ウィンドウを閉じる要求を受け取り、画面の確認を行って、同じ id で結果を返す。確認が
    // 失敗しても、必ず `false`（閉じない）を返す。返さないと、メインプロセスが待ち続け、× ボタンが
    // 効かなくなる。
    onCloseRequest: (runGuard: () => Promise<boolean>): Unsubscribe => {
      // 前の購読があれば、先に外す。
      if (closeRequestListener !== null) {
        ipcRenderer.removeListener(IPC_CHANNEL.CloseRequest, closeRequestListener);
      }
      const wrapped = (_event: unknown, requestId: unknown): void => {
        // id が無いものは、答えようがないので捨てる。
        if (typeof requestId !== 'string' || requestId === '') return;
        // 確認の前に、受け取ったことをすぐ返す（ACK）。購読している画面があるとメインプロセスに
        // 分かる。送れなくても無視する。届かなければ、メインプロセスが利用者に聞く。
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
            // 送信できなければ、閉じないままになる。再送すると二重の応答になるため行わない。
          }
        })();
      };
      closeRequestListener = wrapped;
      ipcRenderer.on(IPC_CHANNEL.CloseRequest, wrapped);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNEL.CloseRequest, wrapped);
        // 別の購読に替わっていれば、触らない。
        if (closeRequestListener === wrapped) closeRequestListener = null;
      };
    },
    // 診断ログを 1 件送る。ファイルにはメインプロセスが書く。
    appendLog: (record: DiagnosticLogRecord): Promise<void> =>
      ipcRenderer.invoke(IPC_CHANNEL.AppendLog, record) as Promise<void>,
    // アプリ全体の設定。
    readAppPrefs: (): Promise<AppPrefs> =>
      ipcRenderer.invoke(IPC_CHANNEL.ReadAppPrefs) as Promise<AppPrefs>,
    writeAppPrefs: (patch: Partial<AppPrefs>): Promise<AppPrefsWriteResult> =>
      ipcRenderer.invoke(IPC_CHANNEL.WriteAppPrefs, patch) as Promise<AppPrefsWriteResult>,
    // 世代の一覧と、一覧の `id` で開く操作。パスは画面に渡さない。画面から来たものはそのまま
    // 送らず、組み立て直す。
    listBackups: (request?: BackupListRequest): Promise<BackupListing> =>
      (request?.pickSource === true
        ? ipcRenderer.invoke(IPC_CHANNEL.ListBackups, { pickSource: true })
        : ipcRenderer.invoke(IPC_CHANNEL.ListBackups)) as Promise<BackupListing>,
    openBackup: (id: string): Promise<LoadResponse> =>
      ipcRenderer.invoke(IPC_CHANNEL.OpenBackup, id) as Promise<LoadResponse>,
    // 世代の地物数の遅延取得、選択操作の終了、件数取得、保存先の解除（新規作成用）。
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
 * E2E の印が `argv` にあるときだけ、`timeMapE2E` を公開する。公開するのは印だけで、
 * ファイルの操作は無い。`expose` を引数にするのは、単体テストのため。公開したら真を返す。
 */
export function exposeE2eHarnessIfRequested(
  argv: readonly string[],
  expose: (key: string, value: E2eHarnessBridge) => void,
): boolean {
  if (!isE2eHarnessArgv(argv)) return false;
  expose(E2E_HARNESS_BRIDGE_KEY, Object.freeze({ harness: true }));
  return true;
}

// `additionalArguments` は、sandbox の中でも `process.argv` に入る。
exposeE2eHarnessIfRequested(process.argv, (key, value) => {
  contextBridge.exposeInMainWorld(key, value);
});

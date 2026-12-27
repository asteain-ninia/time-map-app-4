// U15: 共通契約の全チャネルを受ける、メインプロセス側の IPC ハンドラ（開発ガイド §5.33 / 受け入れ基準 4, 6）。
// チャネル名は共通契約から読む。
//
// 副作用のある依存（IPC の登録・ダイアログ・ファイル・保存・自動保存）は `IpcDeps` で受け取るので、Electron が
// 無くても単体テストできる（受け入れ基準 7 / 開発ガイド §5.41）。実物は `main/index.ts` が渡す。

import { MAX_BASE_MAP_IMAGE_BYTES } from '../../domain/basemap/index';
import { isParsed, parseManifest } from '../../domain/persistence/boundary';
import {
  countBackupFeatures,
  countBackups,
  describeBackups,
  memoizedFeatureCount,
  parseBackupFileName,
  type BackupFileStat,
} from '../io/backup';
import { appPrefsWriteFailedMessage, type AppPrefsFileWriteResult } from '../io/app-prefs';
import { loadTmapBytes } from '../io/load';
import { saveTmap, type SaveEnv } from '../io/save';
import { SHELL_IO_STRINGS } from '../io/strings';
import {
  MAX_TMAP_BYTES,
  MAX_TMAP_ENTRY_BYTES,
  MAX_TMAP_TOTAL_BYTES,
  type ReadTmapCaps,
  type SerializedTmap,
} from '../io/tmap';
import { errorText, knownWriteFailureReason } from '../io/write-failure';
import {
  DEFAULT_APP_PREFS,
  IPC_CHANNEL,
  type AppPrefs,
  type AppPrefsWriteResult,
  type AutoSaveConfig,
  type BackupCount,
  type BackupEntry,
  type BackupListing,
  type CloseResponseAck,
  type DiagnosticLogRecord,
  type FailedFile,
  type IpcChannel,
  type LoadResponse,
  type OpenImageResponse,
  type SaveRequest,
  type SaveResponse,
} from '../ipc/contract';
import { SHELL_MAIN_STRINGS } from './strings';

/** チャネルと非同期ハンドラを紐づける登録関数である（Electron の `ipcMain.handle` に相当）。 */
export type IpcRegistrar = (
  channel: IpcChannel,
  handler: (...args: never[]) => unknown,
) => void;

/**
 * Electron の `IpcMainInvokeEvent` のうち、使う部分。送信元の `webContents` の ID を、問い合わせたウィンドウと
 * 比べる。別の `webContents` が requestId になりすまして終了を操作するのを防ぐ。
 */
interface IpcSenderEvent {
  readonly sender: { readonly id: number };
}

/**
 * ダイアログのポートである。利用者が選んだパスを返し、キャンセルされたときは `undefined` を返す。
 */
export interface DialogPort {
  /**
   * 「名前を付けて保存」のダイアログを開く。キャンセルなら `undefined`。`defaultPath` は、世代から開いた後の
   * 保存でのみ渡す。既定のファイル名を元のファイル名にする（設計書 §E.1）。
   */
  showSaveDialog: (defaultPath?: string) => Promise<string | undefined>;
  /** 「開く」ダイアログを開く。キャンセル時は `undefined` を返す。 */
  showOpenDialog: () => Promise<string | undefined>;
  /**
   * ベースマップ差し替え用の画像選択ダイアログを開く（FR-04）。キャンセル時は `undefined` を返す。
   */
  showOpenImageDialog: () => Promise<string | undefined>;
}

/** ファイル読み込みのポートである。生のバイト列を読み込む。拒否や例外はハンドラ側で捕捉する。 */
export interface ReadFilePort {
  readFile: (path: string) => Promise<Uint8Array>;
  /**
   * ファイルを読まずにバイト数を取得する（`stat`）。大きすぎる画像を読み込んで IPC で渡す前に拒否するために使う
   * （FR-04）。例外はハンドラが捕捉する。
   */
  statSize: (path: string) => Promise<number>;
  /**
   * ファイルの大きさと更新時刻を取得する。世代の地物数を「パス・大きさ・更新時刻」で記憶し、2 回目からはファイルを
   * 読まない。渡さなければ、大きさだけで記憶する。
   */
  statInfo?: ((path: string) => Promise<BackupFileStat>) | undefined;
}

/** 上書き保存の宛先となる「現在の文書パス」を保持する参照である（FR-105）。 */
export interface CurrentPathRef {
  get: () => string | undefined;
  set: (path: string | undefined) => void;
}

/**
 * 確定を待っている読み込み先。読み込みが成功しただけでは保存先を変えず、`{ token, path }` をここに保持し、`token` を
 * レンダラーへ返す。レンダラーが読み込みを反映し終えてトークンを返したときに、{@link handleCommitLoadedPath} が
 * `currentPath` を変更する。`senderId` は、同じウィンドウからの確定かを確かめるために持つ。
 */
export interface PendingLoadEntry {
  readonly token: string;
  readonly path: string;
  /**
   * 読み込みを始めた `webContents.id`。単体テストのようにイベントなしで呼ぶ場合は未指定となり、そのときは
   * トークンだけで確かめる。
   */
  readonly senderId?: number | undefined;
  /**
   * 世代から開いた読み込みだけが持つ、元のファイルの絶対パス。確定しても `currentPath` は世代のパスにならず、未確定に
   * 戻る。次の保存は「名前を付けて保存」になり、既定の名前と世代の一覧の対象は、この元のファイルになる。
   */
  readonly restoredFrom?: string | undefined;
}

/** 未確定の読み込み先を 1 件だけ保持する参照である。 */
export interface PendingLoadPathRef {
  get: () => PendingLoadEntry | undefined;
  set: (entry: PendingLoadEntry | undefined) => void;
}

/**
 * 読み込みの確定で保存先が変わるたび（{@link handleCommitLoadedPath}）に増やす番号。保存処理は、開始時と終了時でこの
 * 値が同じときだけ、`currentPath` を自分の保存先へ変更する。異なる場合は、保存の途中で別のファイルを
 * 開いたことになるため、保存先を元のファイルへ戻さない。レンダラーの `onSaved` の検査と対になる。
 */
export interface LoadCommitCounterRef {
  /** 現在の読み込み確定カウンタを返す。保存処理は開始時にこの値を取得する。 */
  get: () => number;
  /** カウンタを 1 増やす。保存先を移す読み込みの確定（破壊的置換）のたびに呼ぶ。 */
  bump: () => void;
}

/**
 * 世代の一覧でレンダラーへ渡した ID と、その実体。`ListBackups` のたびに全体を差し替えるので、前の一覧の ID は
 * 使えなくなる。`OpenBackup` はこの表の ID だけを受け付け、パスは受け取らない。
 */
export interface IssuedBackup {
  /** 世代の絶対パス。 */
  readonly path: string;
  /** 元の保存ファイルの絶対パス。 */
  readonly sourcePath: string;
  /** 元の保存ファイルの名前（拡張子込み）。 */
  readonly sourceName: string;
  /** その世代を保存した時刻（epoch ms）。 */
  readonly savedAtMs: number;
}

/** {@link IssuedBackup} の表を保持する参照。 */
export interface BackupListingRef {
  get: () => ReadonlyMap<string, IssuedBackup>;
  set: (listing: ReadonlyMap<string, IssuedBackup>) => void;
}

/**
 * 世代から戻した元のファイルのパス。世代を開くと `currentPath` は未確定に戻るので、世代の一覧の対象と「名前を付けて
 * 保存」の既定の名前のために、別に持つ。次に保存が成功したときか、別のファイルを開いたときに消す。
 */
export interface RestoredSourceRef {
  get: () => string | undefined;
  set: (path: string | undefined) => void;
}

/** IPC 受信処理が必要とする依存一式である。Electron 無しで実行できるよう外部から注入する。 */
export interface IpcDeps {
  readonly registrar: IpcRegistrar;
  readonly dialog: DialogPort;
  readonly readFile: ReadFilePort;
  readonly saveEnv: SaveEnv;
  readonly currentPath: CurrentPathRef;
  /** 確定を待っている読み込み先（{@link PendingLoadEntry}）。 */
  readonly pendingLoadPath: PendingLoadPathRef;
  /**
   * 読み込みが成功するたびに、推測できないトークンを作る（本番は `randomUUID`）。`LoadResponse.commitToken` で
   * レンダラーへ渡し、確定のときに返してもらう。
   */
  readonly newLoadToken: () => string;
  /** 読み込みを確定した回数（{@link LoadCommitCounterRef}）。 */
  readonly loadCommitCounter: LoadCommitCounterRef;
  /** 世代の一覧でレンダラーへ渡した ID の表。 */
  readonly backupListing: BackupListingRef;
  /** 世代から戻した元のファイル。 */
  readonly restoredSource: RestoredSourceRef;
  /**
   * 世代の一覧の対象の候補。開こうとしてまだ確定していないファイル（壊れていて開けない、修復の確認でやめた）と、
   * 一覧の画面で選んだ元のファイルが入る。保存先も、世代から戻した元のファイルも無いときだけ使う。保存先にはならない。
   * 読み込みの確定か新規作成で消す。
   */
  readonly sourceCandidate: RestoredSourceRef;
  /** 世代の地物数の覚え。キーは「パス・大きさ・更新時刻」。渡さなければ毎回読む。 */
  readonly backupFeatureMemo?: Map<string, number | null> | undefined;
  /** 自動保存の設定（間隔と世代数）をスケジューラへ適用する。 */
  readonly applyAutoSaveConfig: (config: AutoSaveConfig) => void;
  /** バックアップで保持する世代数の上限である。設定をまだ読めていない間は undefined（B963）。 */
  readonly maxGenerations?: number | undefined;
  /**
   * 診断ログを 1 件、JSONL ファイルに足す（FR-117 / FR-02）。書き込みの失敗は実装側で無視するので、この Promise は
   * 拒否されない。
   */
  readonly appendDiagnosticLog: (record: DiagnosticLogRecord) => Promise<void>;
  /**
   * アプリ側の設定（userData 配下の JSON ファイル 1 個）を読み書きする（決定 (2)）。
   * 合成ルートでファイルシステムのアダプターに紐づける。ファイルが無いとき（初回起動）と壊れて
   * いるときは既定値を返し、読めないときは例外を投げる。
   */
  readonly readAppPrefs: () => Promise<AppPrefs>;
  /** 書き込みの成否を返す。書き込めなかった設定値は有効にしない。 */
  readonly writeAppPrefs: (patch: Partial<AppPrefs>) => Promise<AppPrefsFileWriteResult>;
  /**
   * レンダラーの終了確認の判定を受け取る（FR-107）。終了ガード（`close-guard.ts`）につなぎ、
   * 検証はそちらで行う。`ipcMain.handle` の登録をここに集め、ウィンドウを作り直したときの多重登録を防ぐ。
   */
  readonly acceptCloseVerdict: (payload: unknown, senderId: number) => void;
  /**
   * レンダラーの受領 ACK を受け取る（FR-107）。判定より先に届き、購読者がいることを終了ガードに
   * 知らせる。検証は `close-guard.ts` で行う。`senderId` は応答を送った `webContents.id` で、要求を送ったウィンドウからの
   * 応答だけを受け付ける。
   */
  readonly acceptCloseAck: (payload: unknown, senderId: number) => void;
  /**
   * 送信元がこのアプリのウィンドウの `webContents` なら `true`。すべての invoke ハンドラで検証し、一致しない場合は
   * 例外を投げずにキャンセルや何もしない応答を返す。呼び出し側（単体テストを含む）が必ず指定するよう必須にしている。
   */
  readonly isTrustedSender: (senderId: number) => boolean;
}

const READ_FAILED_MSG = SHELL_MAIN_STRINGS.readFailed;
/** 一覧に無い ID で世代を開こうとしたときの文。古い一覧の ID か、不正な呼び出しで出る。 */
export const UNKNOWN_BACKUP_MSG =
  SHELL_MAIN_STRINGS.unknownBackup;
/**
 * 一覧で選んだ世代が、開く直前に見つからなかったときの文。一覧を出した後に、アプリの外で消されたか、名前が変わったときに
 * 出る。一覧に出ている世代は、アプリの間引きでは消えない。
 */
export const BACKUP_GONE_MSG =
  SHELL_MAIN_STRINGS.backupGone;
const FILE_TOO_LARGE_MSG = SHELL_MAIN_STRINGS.fileTooLarge(Math.floor(MAX_TMAP_BYTES / (1024 * 1024)));

/**
 * レンダラーから届いた {@link SaveRequest} を、書き込む前に調べる。読み込み側が断るファイルを書くと、二度と開けなくなる。
 * - 1. 形（ベースマップが実際の `Uint8Array` か）
 * - 2. 各エントリのバイト数の上限（manifest の JSON も含む。読み込み側も上限をかける）
 * - 3. manifest が、読み込み側と同じ Zod の検査（`parseManifest`）を通ること
 *
 * 問題が無ければ、検査した JSON の文字列を含む、書き込む内容を返す。呼び出し側は `req` を読み直さず、これを
 * そのまま書く。変換が 1 回で済み、検査した内容と書く内容が食い違わない（B24）。失敗したら、日本語の文を返す。
 * `caps` はテストから差し替える。本番は読み込み側の定数を使う。
 */
export function validateSaveRequest(
  req: SaveRequest,
  caps: ReadTmapCaps = {},
): { readonly ok: true; readonly contents: SerializedTmap } | { readonly ok: false; readonly message: string } {
  const refuse = (message: string) => ({ ok: false, message }) as const;
  const maxEntry = caps.maxEntryBytes ?? MAX_TMAP_ENTRY_BYTES;
  const maxTotal = caps.maxTotalBytes ?? MAX_TMAP_TOTAL_BYTES;
  if (typeof req !== 'object' || req === null) return refuse(SHELL_MAIN_STRINGS.saveRequestInvalid);
  if (!(req.baseMapImage instanceof Uint8Array)) return refuse(SHELL_MAIN_STRINGS.saveRequestInvalid);
  if (req.baseMapImage.length > maxEntry) {
    return refuse(SHELL_MAIN_STRINGS.baseMapTooLarge);
  }
  let totalBytes = req.baseMapImage.length;
  // manifest エントリの上限検査である（Sol review #4）。`buildTmapAsync` が埋め込む JSON の文字列そのものを
  // 測る。`Buffer.byteLength` は実体のバッファを確保せずに UTF-8 バイト数を計算する。循環参照などで
  // 直列化できない manifest は変換で例外になり、`undefined` は文字列にならず計測で例外になるので、
  // どちらもここで拒否する。
  let manifestJson: string;
  let manifestBytes: number;
  try {
    manifestJson = JSON.stringify(req.manifest);
    manifestBytes = Buffer.byteLength(manifestJson, 'utf8');
  } catch {
    return refuse(SHELL_MAIN_STRINGS.saveDataInvalid);
  }
  if (manifestBytes > maxEntry) {
    return refuse(SHELL_MAIN_STRINGS.manifestTooLarge);
  }
  // 展開後の合計も、読み込み側（`MAX_TMAP_TOTAL_BYTES`）と同じ上限で調べる。
  //
  // 残る隙間: ZIP のヘッダの数百バイトは数えていないので、合計がちょうど 1 GiB 付近なら、保存できても読み込み側の
  // 上限を超えることがある。実データは数十 MB なので、別の上限は設けない。
  totalBytes += manifestBytes;
  if (totalBytes > maxTotal) {
    return refuse(SHELL_MAIN_STRINGS.projectTooLarge);
  }
  // 読み込み側と同じ Zod の検査を通す。二度と開けないファイルを書くより、ここで断る。
  if (!isParsed(parseManifest(req.manifest))) {
    return refuse(SHELL_MAIN_STRINGS.saveDataInvalid);
  }
  return { ok: true, contents: { manifestJson, baseMapImage: req.baseMapImage } };
}

// --- ハンドラの実装（単体テストから直接呼ぶため公開している） ---------------

/** 現在のパスへ上書き保存する。パスが未設定なら「名前を付けて保存」を開く（FR-105）。 */
export function handleSave(deps: IpcDeps, req: SaveRequest): Promise<SaveResponse> {
  return runSave(deps, deps.currentPath.get(), req);
}

/** 名前を付けて保存する。常にダイアログを開いて保存先を選ぶ（FR-105）。 */
export function handleSaveAs(deps: IpcDeps, req: SaveRequest): Promise<SaveResponse> {
  return runSave(deps, undefined, req);
}

/** 保存ダイアログを開く。世代から戻した後だけ、元のファイルを既定値に渡す（設計書 §E.1）。 */
function askSaveTarget(deps: IpcDeps): Promise<string | undefined> {
  const restored = deps.restoredSource.get();
  return restored === undefined
    ? deps.dialog.showSaveDialog()
    : deps.dialog.showSaveDialog(restored);
}

/**
 * 保存の失敗を応答に変える。画面には日本語の理由だけを渡し（FR-115）、元のエラーメッセージは診断ログに
 * 残す。保存の応答を遅らせないため、ログの書き込みは待たない。
 */
function saveWriteFailed(deps: IpcDeps, error: unknown): SaveResponse {
  void handleAppendLog(deps, {
    level: 'error',
    message: SHELL_MAIN_STRINGS.logSaveFailed,
    recordedAtMs: deps.saveEnv.now(),
    context: { cause: errorText(error) },
  });
  return {
    ok: false,
    reason: 'write-failed',
    message: SHELL_MAIN_STRINGS.saveFailed(knownWriteFailureReason(error) ?? SHELL_IO_STRINGS.writeReasonOther),
  };
}

/**
 * この保存の後に残す世代数。設定をまだ読めていなければ、ここで読み直す。それでも読めなければ、古い世代を
 * 1 つも消さない（既定の 10 世代で間引くと、多く残す設定の人の世代が消える。B963）。
 */
async function generationsToKeep(deps: IpcDeps): Promise<number> {
  if (deps.maxGenerations !== undefined) return deps.maxGenerations;
  return (await restoreAutoSaveConfig(deps))?.maxGenerations ?? Number.POSITIVE_INFINITY;
}

async function runSave(
  deps: IpcDeps,
  knownTarget: string | undefined,
  req: SaveRequest,
): Promise<SaveResponse> {
  // 要求が届いた時点の文書番号（確定カウンタ）を取得する。
  // この行より前で非同期処理を待ってはいけない（B486）。保存先ダイアログの表示もこの後に
  // 置くことで、番号を取得する前に待機処理が混入するのを防ぐ。
  const documentAtStart = deps.loadCommitCounter.get();
  // 保存先ダイアログ自体の失敗も、後続の書き込み失敗と同じく `write-failed` で返す。
  // 例外のまま返すと、レンダラー側の手動保存は失敗通知を出さずに終わっていた（自動保存側だけが
  // 例外を捕捉していた）。
  let target: string | undefined;
  try {
    target = knownTarget ?? (await askSaveTarget(deps));
  } catch (error) {
    return saveWriteFailed(deps, error);
  }
  if (target === undefined) return { ok: false, reason: 'cancelled' };
  // レンダラーから届いた内容は、書き込む前に検査する。不正な内容で、既存のファイルとバックアップを壊さない。
  const checked = validateSaveRequest(req);
  if (!checked.ok) return { ok: false, reason: 'write-failed', message: checked.message };
  // 保存の途中で例外が出ても、IPC の拒否にはせず、必ず `write-failed` の応答にする。拒否では、レンダラーが理由を
  // 見分けられない。
  let result: Awaited<ReturnType<typeof saveTmap>>;
  try {
    result = await saveTmap(
      deps.saveEnv,
      target,
      checked.contents,
      await generationsToKeep(deps),
      // 「バックアップから開く」の一覧に出ている世代は間引かない。未保存の確認で「保存」を選んだときに、選んでいる
      // 世代が消えるのを防ぐ。
      protectedBackupPaths(deps),
    );
  } catch (error) {
    return saveWriteFailed(deps, error);
  }
  if (result.ok && deps.loadCommitCounter.get() === documentAtStart) {
    deps.currentPath.set(target);
    // 書き込み先が新しい保存先になったため、「世代から戻した元のファイル」の記録を消去する。
    // 以後の一覧は新しい保存先の世代を対象とし、「名前を付けて保存」の既定ファイル名も付けない。
    deps.restoredSource.set(undefined);
  }
  const { firstBackup } = result;
  const firstBackupFailed = firstBackup?.ok === false;
  if (firstBackupFailed) logBackupFailure(deps, SHELL_MAIN_STRINGS.logFirstBackupNotCreated, firstBackup.message);
  if (!result.ok) return saveWriteFailed(deps, result.error);
  // 本体ファイルの書き込みは成功しているため、バックアップの失敗は保存の失敗として扱わない。
  // 失敗理由は診断ログに残し、世代を作成できなかったときだけ画面へ通知する（B612・B889）。
  const { backup } = result;
  if (!backup.ok) {
    logBackupFailure(
      deps,
      backup.created ? SHELL_MAIN_STRINGS.logBackupNotPruned : SHELL_MAIN_STRINGS.logBackupNotCreated,
      backup.message,
    );
  }
  return firstBackupFailed || (!backup.ok && !backup.created)
    ? { ok: true, path: result.path, backupFailed: true }
    : { ok: true, path: result.path };
}

/** 保存の応答を遅らせないため、ログの書き込み完了は待たず、書き込み失敗も無視する。 */
function logBackupFailure(deps: IpcDeps, message: string, cause: string): void {
  void handleAppendLog(deps, { level: 'warning', message, recordedAtMs: deps.saveEnv.now(), context: { cause } });
}

/** ダイアログを開いてファイルを読み込み、Zod の境界検証を通す（FR-105）。 */
export async function handleLoad(deps: IpcDeps, senderId?: number): Promise<LoadResponse> {
  const path = await deps.dialog.showOpenDialog();
  if (path === undefined) return { ok: false, reason: 'cancelled' };
  return readAndParse(deps, path, senderId);
}

/** ドラッグ＆ドロップされた絶対パスのファイルを読み込み、検証する（FR-105）。 */
export async function handleLoadDropped(
  deps: IpcDeps,
  droppedPath: unknown,
  senderId?: number,
): Promise<LoadResponse> {
  // レンダラーからの値は信用せず型から確認する（B927）。
  if (typeof droppedPath !== 'string' || droppedPath === '') {
    return { ok: false, reason: 'read-failed', message: READ_FAILED_MSG };
  }
  return readAndParse(deps, droppedPath, senderId);
}

async function readAndParse(
  deps: IpcDeps,
  path: string,
  senderId?: number,
  restore?: IssuedBackup,
): Promise<LoadResponse> {
  // 世代のファイル（`<名前>.bak.<時刻>-<連番>`）を、ドラッグ＆ドロップや「開く」で直接開いたときも、一覧から
  // 開いたときと同じに扱う。保存先にすると、次の Ctrl+S で世代のファイルが上書きされてしまう。
  const asBackup = restore ?? backupFromFileName(deps, path);
  const sourcePath = asBackup?.sourcePath ?? path;
  if (restore === undefined) {
    // 開こうとしたファイルを一覧の基準候補として保存する。
    // 破損して開けなかった場合に、「バックアップから開く」でそのファイルの世代を
    // 表示できるようにするためである。読み込みが確定すれば消去する。
    deps.sourceCandidate.set(sourcePath);
  }
  const failedFile = (): FailedFile => ({
    name: deps.saveEnv.splitPath(sourcePath).name,
    isBackup: asBackup !== undefined,
    backupsListed: backupBasisOf(deps) === sourcePath,
  });
  let bytes: Uint8Array;
  try {
    // 読み込む前に大きさの上限を調べる。数 GB のファイルを読み込んで `unzipSync` へ渡すと、メインプロセスが止まる。
    // `readTmap` も、実際のバイト数と各エントリの展開後の大きさを調べる。
    const sizeBytes = await deps.readFile.statSize(path);
    if (sizeBytes > MAX_TMAP_BYTES) {
      return { ok: false, reason: 'read-failed', message: FILE_TOO_LARGE_MSG, file: failedFile() };
    }
    bytes = await deps.readFile.readFile(path);
  } catch {
    return { ok: false, reason: 'read-failed', message: READ_FAILED_MSG, file: failedFile() };
  }
  const response = loadTmapBytes(path, bytes);
  if (!response.ok) return response.reason === 'cancelled' ? response : { ...response, file: failedFile() };
  // ここでは保存先を変えない。この後、レンダラーが修復の確認（FR-106）で中止したり、反映に失敗したりすると、前の
  // プロジェクトが開いたまま残る。先に変えてしまうと、次の Ctrl+S で前のプロジェクトの内容が、開かなかったファイルに
  // 上書きされてしまう。そのためパスをトークンと一緒に保持し、レンダラーは反映するとき（`reflectProject`）にだけ
  // `CommitLoadedPath` を呼ぶ。
  const token = deps.newLoadToken();
  if (asBackup === undefined) {
    deps.pendingLoadPath.set({ token, path, senderId });
    return { ...response, commitToken: token };
  }
  // 世代から開いた読み込みは、確定しても保存先にしない。元のファイルのパスを保持し、どのファイルのいつの世代かを
  // 画面へ返す。
  deps.pendingLoadPath.set({ token, path, senderId, restoredFrom: asBackup.sourcePath });
  return {
    ...response,
    commitToken: token,
    restoredFrom: { sourceName: asBackup.sourceName, savedAtMs: asBackup.savedAtMs },
  };
}

/** ファイル名が世代の形なら、一覧から開いたときと同じ世代の情報を作る。違えば `undefined`。 */
function backupFromFileName(deps: IpcDeps, path: string): IssuedBackup | undefined {
  const { dir, name } = deps.saveEnv.splitPath(path);
  const parsed = parseBackupFileName(name);
  if (parsed === undefined) return undefined;
  return {
    path,
    sourcePath: deps.saveEnv.joinPath(dir, parsed.baseName),
    sourceName: parsed.baseName,
    savedAtMs: parsed.savedAtMs,
  };
}

/**
 * どのファイルの世代を一覧に出すかを決める。保存先、世代から戻した元のファイル、まだ確定していないファイル
 * （{@link IpcDeps.sourceCandidate}）の順に見る。
 */
function backupBasisOf(deps: IpcDeps): string | undefined {
  return deps.currentPath.get() ?? deps.restoredSource.get() ?? deps.sourceCandidate.get();
}

/** 一覧に表示中の世代の絶対パス集合を返す。これらのファイルは保存時の間引き対象から除外する。 */
function protectedBackupPaths(deps: IpcDeps): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const issued of deps.backupListing.get().values()) paths.add(issued.path);
  return paths;
}

/** ファイルの大きさと更新時刻を取得する関数を返す。未指定の場合は大きさだけを取得する。 */
function statOf(deps: IpcDeps): (path: string) => Promise<BackupFileStat> {
  const statInfo = deps.readFile.statInfo;
  if (statInfo !== undefined) return statInfo;
  return async (path) => ({ size: await deps.readFile.statSize(path), mtimeMs: -1 });
}

/**
 * `ListBackups` の要求で「元のファイルを選ばせる」指定かどうかを判定する。
 * レンダラーからの値は信用せず型と値を検査する。
 */
function wantsPickSource(request: unknown): boolean {
  return (
    typeof request === 'object' &&
    request !== null &&
    (request as { readonly pickSource?: unknown }).pickSource === true
  );
}

/**
 * 世代を新しい順に返す（設計書 §E.1）。
 *
 * 対象のファイルは {@link backupBasisOf} で決める。決まらなければ `basis: 'none'` を返す。「世代が 0 個」と返すと、事実と
 * 違う。`pickSource` が真なら、「開く」ダイアログで元のファイルを選ばせ、対象の候補にする。保存先は変えない。
 *
 * 世代のファイルは読まない。地物数は後から {@link handleCountBackupFeatures} が数え、数えたことのある世代は覚えた値を
 * 添える。各行には、この一覧だけで使う ID を付け、パスはレンダラーへ渡さない。表にある世代は、
 * {@link handleEndBackupChoice} などで表が空になるまで、保存のときに間引かない。
 */
export async function handleListBackups(
  deps: IpcDeps,
  request?: unknown,
): Promise<BackupListing> {
  let source = backupBasisOf(deps);
  if (wantsPickSource(request)) {
    let picked: string | undefined;
    try {
      picked = await deps.dialog.showOpenDialog();
    } catch {
      picked = undefined;
    }
    if (picked !== undefined) {
      source = backupFromFileName(deps, picked)?.sourcePath ?? picked;
      deps.sourceCandidate.set(source);
    }
  }
  if (source === undefined) {
    deps.backupListing.set(new Map());
    return { basis: 'none' };
  }
  const { dir, name } = deps.saveEnv.splitPath(source);
  const rows = await describeBackups(
    { listDir: deps.saveEnv.backupFs.listDir, stat: statOf(deps) },
    deps.saveEnv.joinPath,
    dir,
    name,
  ).catch(() => []);
  const listing = new Map<string, IssuedBackup>();
  const entries: BackupEntry[] = [];
  for (const row of rows) {
    const id = deps.newLoadToken();
    listing.set(id, { path: row.path, sourcePath: source, sourceName: name, savedAtMs: row.savedAtMs });
    const known = memoizedFeatureCount(deps.backupFeatureMemo, row);
    entries.push({
      id,
      savedAtMs: row.savedAtMs,
      byteSize: row.byteSize,
      sourceName: name,
      ...(known === undefined ? {} : { featureCount: known }),
    });
  }
  deps.backupListing.set(listing);
  return { basis: 'file', sourceName: name, entries };
}

/** 一覧の 1 行の世代の地物数を数える。`id` は直前の一覧のものだけ。読めないか、一覧に無ければ `null`。 */
export async function handleCountBackupFeatures(
  deps: IpcDeps,
  id: unknown,
): Promise<number | null> {
  const issued = typeof id === 'string' ? deps.backupListing.get().get(id) : undefined;
  if (issued === undefined) return null;
  return countBackupFeatures(
    { stat: statOf(deps), readFile: deps.readFile.readFile },
    issued.path,
    deps.backupFeatureMemo,
  );
}

/**
 * 「バックアップから開く」が終わったとき（キャンセルも読み込みの完了も）の後始末。一覧の表を空にし、世代を保存のときに
 * 間引けるように戻す。
 */
export function handleEndBackupChoice(deps: IpcDeps): void {
  deps.backupListing.set(new Map());
}

/** いまの対象のファイルの世代の数だけを返す（設定画面で使う）。ファイル名だけを見て、中は開かず、ID も付けない。 */
export async function handleCountBackups(deps: IpcDeps): Promise<BackupCount> {
  const source = backupBasisOf(deps);
  if (source === undefined) return { basis: 'none' };
  const { dir, name } = deps.saveEnv.splitPath(source);
  const count = await countBackups(deps.saveEnv.backupFs.listDir, dir, name);
  return { basis: 'file', sourceName: name, count };
}

/**
 * 新規作成のときに、保存先、世代から戻した元のファイル、一覧の対象の候補、一覧の表、確定を待っている読み込みを消す。
 * 途中の保存が終わったときに保存先を前のファイルへ戻さないよう、読み込みを確定した回数も進める。
 */
export function handleForgetSaveTarget(deps: IpcDeps): void {
  deps.currentPath.set(undefined);
  deps.restoredSource.set(undefined);
  deps.sourceCandidate.set(undefined);
  deps.pendingLoadPath.set(undefined);
  deps.backupListing.set(new Map());
  deps.loadCommitCounter.bump();
}

/**
 * 一覧で選んだ世代を開く。`id` は直前の {@link handleListBackups} が割り当てたものだけを受け付け、パスとしては
 * 扱わない。読み込む直前にファイルの存在を確認し、無ければ理由を返す。読み込み時の検査は通常と同じで、トークンに
 * 「世代から開いた」印を付ける。完了したら一覧の表を空にする。
 */
export async function handleOpenBackup(
  deps: IpcDeps,
  id: unknown,
  senderId?: number,
): Promise<LoadResponse> {
  const issued = typeof id === 'string' ? deps.backupListing.get().get(id) : undefined;
  if (issued === undefined) {
    return { ok: false, reason: 'read-failed', message: UNKNOWN_BACKUP_MSG };
  }
  try {
    try {
      await deps.readFile.statSize(issued.path);
    } catch {
      return { ok: false, reason: 'read-failed', message: BACKUP_GONE_MSG };
    }
    return await readAndParse(deps, issued.path, senderId, issued);
  } finally {
    deps.backupListing.set(new Map());
  }
}

/**
 * 確定を待っている読み込み先を、保存先にする。レンダラーが返したトークンが一致し、読み込みを始めたウィンドウからの
 * 要求であるときだけ。やめた読み込みや、後の読み込みで上書きされたもの、二重の要求は、トークンが合わないので無視する。
 *
 * 保存先を変えたかどうかを返す（B206）。`false` を受け取ったレンダラーは、保存先を取り消す。黙って捨てると、レンダラー
 * だけが新しいファイルを保存先と思い込み、次の上書き保存が前のファイルを新しい内容で上書きする。
 */
export function handleCommitLoadedPath(
  deps: IpcDeps,
  token: unknown,
  senderId: number,
): boolean {
  const pending = deps.pendingLoadPath.get();
  if (
    pending !== undefined &&
    typeof token === 'string' &&
    pending.token === token &&
    (pending.senderId === undefined || pending.senderId === senderId)
  ) {
    if (pending.restoredFrom === undefined) {
      deps.currentPath.set(pending.path);
      // 別のファイルを開いたため、世代から復元した元のファイルの記録を破棄する。
      deps.restoredSource.set(undefined);
    } else {
      // 世代から開いた読み込みは、保存先を未確定に戻す。世代のパスを保存先にすると、次の Ctrl+S で世代が
      // 上書きされてしまう。
      deps.currentPath.set(undefined);
      deps.restoredSource.set(pending.restoredFrom);
    }
    // 読み込みが確定したので、一覧の対象の候補と ID の表を消す。残すと、前の一覧の ID でファイルを開けてしまう。
    deps.sourceCandidate.set(undefined);
    deps.backupListing.set(new Map());
    deps.pendingLoadPath.set(undefined);
    // MED: 読み込みの確定で保存先が変更された。実行中の保存処理が完了したときに `currentPath` を
    // 元に戻さないよう、世代番号を進める。
    deps.loadCommitCounter.bump();
    return true;
  }
  return false;
}

/**
 * ベースマップを差し替える（FR-04）。画像を選ばせ、読み込んだバイト列を返す。返せないときは、例外を投げずに理由を返す。
 * レンダラーは、キャンセル以外の理由を利用者に知らせる（B929）。画像の形式と寸法は、レンダラーが調べる。
 *
 * 大きさの上限 {@link MAX_BASE_MAP_IMAGE_BYTES} は、読み込む前に `stat` で調べる。数 GB のファイルを読み込んで IPC で渡して
 * から断るのを防ぐ。上限はレンダラーの検査と同じ定数である（教訓 5.29）。ダイアログの失敗も含めて、全部を 1 つの `try` に
 * 入れる。
 */
export async function handleOpenImage(deps: IpcDeps): Promise<OpenImageResponse> {
  try {
    const path = await deps.dialog.showOpenImageDialog();
    if (path === undefined) return { ok: false, reason: 'cancelled' };
    // 読み込みと IPC 転送の前に、`stat` でバイト数の上限を確認する（F3）。
    const sizeBytes = await deps.readFile.statSize(path);
    if (sizeBytes > MAX_BASE_MAP_IMAGE_BYTES) return { ok: false, reason: 'too-large' };
    const bytes = await deps.readFile.readFile(path);
    // 実際の読み込み長を再確認する（F3、TOCTOU 対策）。`stat` と読み込みの間にファイルが大きくなる
    // 可能性があり、`stat` を通過しても上限を超えることがあるためである。
    // 上限を超えたバイト列を IPC で返してはならない。
    if (bytes.length > MAX_BASE_MAP_IMAGE_BYTES) return { ok: false, reason: 'too-large' };
    return { ok: true, bytes };
  } catch {
    return { ok: false, reason: 'read-failed' };
  }
}

/** アプリの設定から、自動保存の設定を作る。分をミリ秒に直す。 */
export function autoSaveConfigOf(prefs: AppPrefs): AutoSaveConfig {
  return {
    intervalMs: prefs.autoSaveIntervalMinutes * 60 * 1000,
    maxGenerations: prefs.backupGenerations,
  };
}

/**
 * 起動時に、保存してあった設定を自動保存に適用し、適用した値を返す。これが無いと、変更した間隔と世代数が再起動で
 * 既定値に戻る。設定ファイルを読めなければ何も適用せず undefined を返す。次の保存でもう一度読む（B963）。
 */
export async function restoreAutoSaveConfig(deps: IpcDeps): Promise<AutoSaveConfig | undefined> {
  let prefs: AppPrefs;
  try {
    prefs = await deps.readAppPrefs();
  } catch {
    return undefined;
  }
  const config = autoSaveConfigOf(prefs);
  deps.applyAutoSaveConfig(config);
  return config;
}

/**
 * 診断ログを 1 件、JSONL ファイルに追記する（FR-117 / FR-02）。失敗しても例外は無視する。エラーを記録する処理が
 * 新しいエラーを発生させないようにするためである。
 */
export async function handleAppendLog(
  deps: IpcDeps,
  record: DiagnosticLogRecord,
): Promise<void> {
  try {
    await deps.appendDiagnosticLog(record);
  } catch {
    // アダプター自体もベストエフォートで動作するが、拒否が IPC 境界を越えてレンダラーに
    // 戻らないようにここでも防御する（FR-117、`log.ts` の `LogSink` 契約）。
  }
}

/**
 * アプリ側の設定を読み込む（決定 (2)）。読み込めない場合は既定値を返す。
 * 初回起動時にはまだファイルが存在しないのが通常であり、異常ではないためである。
 */
export async function handleReadAppPrefs(deps: IpcDeps): Promise<AppPrefs> {
  try {
    return await deps.readAppPrefs();
  } catch {
    return DEFAULT_APP_PREFS;
  }
}

/**
 * アプリの設定の一部を書き換え、書き込めたかどうかを返す。例外は投げない。書き込めなかった値は適用しない。適用すると、
 * いまの世代数と再起動した後の世代数が食い違い、次の保存で複数の世代がまとめて消える。
 */
export async function handleWriteAppPrefs(
  deps: IpcDeps,
  patch: Partial<AppPrefs>,
): Promise<AppPrefsWriteResult> {
  let result: AppPrefsFileWriteResult;
  try {
    result = await deps.writeAppPrefs(patch);
  } catch (error) {
    result = { ok: false, prefs: await handleReadAppPrefs(deps), error };
  }
  if (!result.ok) return prefsWriteFailed(deps, result.prefs, result.error);
  // 自動保存の間隔と世代数は、書き込みが成功したらすぐに反映する。反映する箇所はここだけにする。レンダラーから値を
  // 直接渡せる経路を作ると、保存した値と食い違い、範囲の検査も通らない（世代数 0 になると、次の保存で
  // バックアップがすべて削除される。B927）。ほかの設定を変えただけなら、自動保存のタイマーは動かさない。
  if (touchesAutoSave(patch)) {
    deps.applyAutoSaveConfig(autoSaveConfigOf(result.prefs));
  }
  return result;
}

/**
 * 設定を書き込めなかったときの応答。画面には日本語の理由だけを返し、元のエラーの文は診断ログに残す
 * （保存の {@link saveWriteFailed} と同じ形）。応答を遅らせないため、ログの書き込みは待たない。
 */
function prefsWriteFailed(deps: IpcDeps, prefs: AppPrefs | null, error: unknown): AppPrefsWriteResult {
  void handleAppendLog(deps, {
    level: 'error',
    message: SHELL_MAIN_STRINGS.logPrefsWriteFailed,
    recordedAtMs: deps.saveEnv.now(),
    context: { cause: errorText(error) },
  });
  return { ok: false, prefs, message: appPrefsWriteFailedMessage(error) };
}

/**
 * 部分更新に自動保存の 2 項目のどちらかが含まれるかを判定する。
 * レンダラーからの値は信用せず型から確認する。
 */
function touchesAutoSave(patch: unknown): boolean {
  return (
    typeof patch === 'object' &&
    patch !== null &&
    ('autoSaveIntervalMinutes' in patch || 'backupGenerations' in patch)
  );
}

/** 信用しない送信元からの書き込み要求に対する応答値である。何も書き込まない。 */
const REFUSED_PREFS_WRITE: AppPrefsWriteResult = {
  ok: false,
  prefs: DEFAULT_APP_PREFS,
  message: SHELL_MAIN_STRINGS.prefsWriteRefused,
};

// --- 登録: 共有チャネルごとに 1 ハンドラー ----------------------------------

/**
 * 型の付いた IPC ハンドラを登録する。{@link IPC_CHANNEL} の全チャネルを 1 回ずつ登録し、過不足はテストで調べる
 * （受け入れ基準4）。
 */
export function registerIpcHandlers(deps: IpcDeps): void {
  // すべての invoke ハンドラで送信元を確認する。信頼できない送信元には、例外を投げずに、チャネルごとの拒否用の値を
  // 返す。拒否すると、プリロードの失敗に見えて原因を探しにくい。
  const trusted = (event: IpcSenderEvent): boolean => deps.isTrustedSender(event.sender.id);
  const REFUSED = { ok: false, reason: 'cancelled' } as const;

  deps.registrar(IPC_CHANNEL.Save, ((event: IpcSenderEvent, req: SaveRequest) =>
    trusted(event) ? handleSave(deps, req) : REFUSED) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.SaveAs, ((event: IpcSenderEvent, req: SaveRequest) =>
    trusted(event) ? handleSaveAs(deps, req) : REFUSED) as (...args: never[]) => unknown);
  // 読み込みは、送信元の ID を残す。確定（`CommitLoadedPath`）が同じウィンドウから来たかを確かめるためである。
  deps.registrar(IPC_CHANNEL.Load, ((event: IpcSenderEvent) =>
    trusted(event) ? handleLoad(deps, event.sender.id) : REFUSED) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.LoadDropped, ((event: IpcSenderEvent, p: unknown) =>
    trusted(event) ? handleLoadDropped(deps, p, event.sender.id) : REFUSED) as (...args: never[]) => unknown);
  // レンダラーが、読み込み先を保存先として確定する。
  deps.registrar(IPC_CHANNEL.CommitLoadedPath, ((event: IpcSenderEvent, token: unknown) =>
    trusted(event)
      ? handleCommitLoadedPath(deps, token, event.sender.id)
      : false) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.OpenImage, ((event: IpcSenderEvent) =>
    trusted(event)
      ? handleOpenImage(deps)
      : ({ ok: false, reason: 'cancelled' } satisfies OpenImageResponse)) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.AppendLog, ((event: IpcSenderEvent, record: DiagnosticLogRecord) =>
    trusted(event) ? handleAppendLog(deps, record) : undefined) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.ReadAppPrefs, ((event: IpcSenderEvent) =>
    trusted(event) ? handleReadAppPrefs(deps) : DEFAULT_APP_PREFS) as (
    ...args: never[]
  ) => unknown);
  deps.registrar(IPC_CHANNEL.WriteAppPrefs, ((event: IpcSenderEvent, patch: Partial<AppPrefs>) =>
    trusted(event) ? handleWriteAppPrefs(deps, patch) : REFUSED_PREFS_WRITE) as (
    ...args: never[]
  ) => unknown);
  // 世代の一覧と、一覧の ID で開くハンドラ。開くときは、通常の読み込みと同じく送信元の ID を残し、確定が同じウィンドウ
  // から来たかを確かめる。
  const NO_BASIS = { basis: 'none' } as const;
  deps.registrar(IPC_CHANNEL.ListBackups, ((event: IpcSenderEvent, request: unknown) =>
    trusted(event) ? handleListBackups(deps, request) : NO_BASIS) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.OpenBackup, ((event: IpcSenderEvent, id: unknown) =>
    trusted(event) ? handleOpenBackup(deps, id, event.sender.id) : REFUSED) as (
    ...args: never[]
  ) => unknown);
  // 地物数を後から数える、選ぶのを終える、件数を数える、新規作成で保存先を消す、の 4 つ。
  deps.registrar(IPC_CHANNEL.CountBackupFeatures, ((event: IpcSenderEvent, id: unknown) =>
    trusted(event) ? handleCountBackupFeatures(deps, id) : null) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.EndBackupChoice, ((event: IpcSenderEvent) =>
    trusted(event) ? handleEndBackupChoice(deps) : undefined) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.CountBackups, ((event: IpcSenderEvent) =>
    trusted(event) ? handleCountBackups(deps) : NO_BASIS) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.ForgetSaveTarget, ((event: IpcSenderEvent) =>
    trusted(event) ? handleForgetSaveTarget(deps) : undefined) as (...args: never[]) => unknown);
  // 終了確認の応答は、送信元の ID も渡す。問い合わせたウィンドウからの応答かを、終了ガードが確かめる。
  deps.registrar(IPC_CHANNEL.CloseAck, ((event: IpcSenderEvent, payload: unknown) =>
    trusted(event)
      ? handleCloseAck(deps, payload, event.sender.id)
      : { ok: true }) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.CloseResponse, ((event: IpcSenderEvent, payload: unknown) =>
    trusted(event)
      ? handleCloseResponse(deps, payload, event.sender.id)
      : { ok: true }) as (...args: never[]) => unknown);
}

/**
 * レンダラーの受領 ACK を、終了ガードへ渡す（FR-107）。検証はガードが行う。ガードが例外を投げても、応答は常に
 * `{ok:true}`。
 */
export function handleCloseAck(
  deps: IpcDeps,
  payload: unknown,
  senderId: number,
): CloseResponseAck {
  try {
    deps.acceptCloseAck(payload, senderId);
  } catch {
    // 例外を無視する（`handleCloseResponse` と同じ理由）。ガード側が独自にログを記録する。
  }
  return { ok: true };
}

/**
 * レンダラーの終了確認の判定を、終了ガード（`close-guard.ts`）へ渡す（FR-107）。検証はガードが行う。ガードが例外を投げても
 * 応答は常に `{ok:true}`。拒否すると、プリロードの送信の失敗に見える。閉じるかどうかは、応答ではなくガードが決める。
 */
export function handleCloseResponse(
  deps: IpcDeps,
  payload: unknown,
  senderId: number,
): CloseResponseAck {
  try {
    deps.acceptCloseVerdict(payload, senderId);
  } catch {
    // 例外を無視する（上記コメントを参照）。ガード側が独自にログを記録する。
  }
  return { ok: true };
}

// 画面からの IPC を受ける、メインプロセスの関数。ダイアログ・ファイル・自動保存などは `IpcDeps` で
// 受け取るので、Electron なしで単体テストできる。実物は `main/index.ts` が渡す。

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
  type DiagnosticLogRecord,
  type FailedFile,
  type IpcChannel,
  type LoadResponse,
  type OpenImageResponse,
  type SaveRequest,
  type SaveResponse,
} from '../ipc/contract';
import { SHELL_MAIN_STRINGS } from './strings';

/** チャネルに関数を登録する（Electron の `ipcMain.handle`）。 */
export type IpcRegistrar = (
  channel: IpcChannel,
  handler: (...args: never[]) => unknown,
) => void;

/** Electron の `IpcMainInvokeEvent` のうち、使う部分。どのウィンドウから来たかを調べる。 */
interface IpcSenderEvent {
  readonly sender: { readonly id: number };
}

/** ファイルを選ぶ画面。選んだパスを返し、キャンセルなら `undefined`。 */
export interface DialogPort {
  /**
   * 保存先を選ぶ画面。`defaultPath` は、世代から開いた後の保存だけで渡す。既定の名前が元の
   * ファイルの名前になる。
   */
  showSaveDialog: (defaultPath?: string) => Promise<string | undefined>;
  /** 「開く」ダイアログを開く。キャンセル時は `undefined` を返す。 */
  showOpenDialog: () => Promise<string | undefined>;
  /** 背景地図の画像を選ぶ画面。 */
  showOpenImageDialog: () => Promise<string | undefined>;
}

/** ファイル読み込みのポートである。生のバイト列を読み込む。拒否や例外はハンドラ側で捕捉する。 */
export interface ReadFilePort {
  readFile: (path: string) => Promise<Uint8Array>;
  /** ファイルの大きさ。読む前に、大きすぎるものを断るために使う。 */
  statSize: (path: string) => Promise<number>;
  /** 大きさと更新時刻。世代の地物の数を記録するときのキーに使う。無ければ、大きさだけを使う。 */
  statInfo?: ((path: string) => Promise<BackupFileStat>) | undefined;
}

/** 上書き保存の宛先となる「現在の文書パス」を保持する参照である。 */
export interface CurrentPathRef {
  get: () => string | undefined;
  set: (path: string | undefined) => void;
}

/**
 * 読み込んだが、まだ保存先にしていないファイル。画面が読み込みを終えて `token` を返したら、
 * {@link handleCommitLoadedPath} が `currentPath` にする。
 */
export interface PendingLoadEntry {
  readonly token: string;
  readonly path: string;
  /**
   * 読み込みを要求した `webContents.id`。単体テストでは無いことがあり、そのときは `token` だけを
   * 確認する。
   */
  readonly senderId?: number | undefined;
  /**
   * 世代から開いたときの、元のファイル。`currentPath` は空に戻り、次の保存は「名前を付けて
   * 保存」になる。既定の名前と世代の一覧には、このファイルを使う。
   */
  readonly restoredFrom?: string | undefined;
}

/** 未確定の読み込み先を 1 件だけ保持する参照である。 */
export interface PendingLoadPathRef {
  get: () => PendingLoadEntry | undefined;
  set: (entry: PendingLoadEntry | undefined) => void;
}

/**
 * 読み込みで保存先が変わるたびに増やす番号。保存の開始時と終了時で値が同じときだけ、`currentPath`
 * を更新する。異なる場合は、保存の間に別のファイルが開かれている。
 */
export interface CounterRef {
  get: () => number;
  bump: () => void;
}

/** 読み込み確定カウンタ。保存処理は開始時にこの値を取得する。 */
export type LoadCommitCounterRef = CounterRef;

/**
 * 世代の一覧で画面へ渡した id と、その中身。一覧を出すたびに全部入れ替える。画面からは、
 * パスでなくこの id を受け取る。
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

export interface BackupListingRef {
  get: () => ReadonlyMap<string, IssuedBackup>;
  set: (listing: ReadonlyMap<string, IssuedBackup>) => void;
}

/** 世代から開いた元のファイル。保存できたときか、別のファイルを開いたときにクリアする。 */
export interface RestoredSourceRef {
  get: () => string | undefined;
  set: (path: string | undefined) => void;
}

/** IPC の関数が使うもの。 */
export interface IpcDeps {
  readonly registrar: IpcRegistrar;
  readonly dialog: DialogPort;
  readonly readFile: ReadFilePort;
  readonly saveEnv: SaveEnv;
  readonly currentPath: CurrentPathRef;
  /** 保存先にするのを待っているファイル。 */
  readonly pendingLoadPath: PendingLoadPathRef;
  /** 読み込みのたびに、推測できない印を作る（本番は `randomUUID`）。 */
  readonly newLoadToken: () => string;
  /** 読み込みで保存先が変わった回数。 */
  readonly loadCommitCounter: LoadCommitCounterRef;
  /** 世代の一覧でレンダラーへ渡した ID の表。 */
  readonly backupListing: BackupListingRef;
  /**
   * 世代の一覧を閉じるたびに増やす番号。一覧を作っている間に増えていたら、後から届いた
   * 一覧を表へ残さない（B1544。残すとその世代が間引きから外れ続ける）。
   */
  readonly backupChoiceCounter: CounterRef;
  /** 世代から戻した元のファイル。 */
  readonly restoredSource: RestoredSourceRef;
  /**
   * 世代の一覧を出す候補。開こうとして、まだ保存先になっていない
   * ファイル（壊れていた・修復をやめた）か、一覧の画面で選んだファイル。保存先も元のファイルも
   * 無いときに使う。保存先にはしない。
   */
  readonly sourceCandidate: RestoredSourceRef;
  /** いま出している世代の一覧の基準ファイル。選び直しをキャンセルしたときに使う。 */
  readonly listedBackupSource: RestoredSourceRef;
  /** 世代の地物数のメモ。キーは「パス・大きさ・更新時刻」。渡さなければ毎回読む。 */
  readonly backupFeatureMemo?: Map<string, number | null> | undefined;
  /** 自動保存の設定（間隔と世代数）をスケジューラへ適用する。 */
  readonly applyAutoSaveConfig: (config: AutoSaveConfig) => void;
  /** バックアップで保持する世代数の上限である。設定をまだ読めていない間は undefined。 */
  readonly maxGenerations?: number | undefined;
  /** 診断ログを 1 件書く。書けなくても拒否しない。 */
  readonly appendDiagnosticLog: (record: DiagnosticLogRecord) => Promise<void>;
  /** アプリ全体の設定を読む。ファイルが無いか壊れていれば既定値、読めなければ例外。 */
  readonly readAppPrefs: () => Promise<AppPrefs>;
  /** 書き込みの成否を返す。書き込めなかった設定値は有効にしない。 */
  readonly writeAppPrefs: (patch: Partial<AppPrefs>) => Promise<AppPrefsFileWriteResult>;
  /** 閉じてよいかの判定を、終了の確認（`close-guard.ts`）へ渡す。形式の検査は受け取る側で行う。 */
  readonly acceptCloseVerdict: (payload: unknown, senderId: number) => void;
  /** ACK を、終了の確認へ渡す。`senderId` は送った `webContents.id`。 */
  readonly acceptCloseAck: (payload: unknown, senderId: number) => void;
  /** このアプリのウィンドウからの呼び出しか。違えば、例外にせず、拒否を示す値を返す。 */
  readonly isTrustedSender: (senderId: number) => boolean;
}

const READ_FAILED_MSG = SHELL_MAIN_STRINGS.readFailed;
/** 一覧に無い id で開こうとしたとき。 */
export const UNKNOWN_BACKUP_MSG =
  SHELL_MAIN_STRINGS.unknownBackup;
/**
 * 選んだ世代のファイルが無かったとき。一覧に出ている世代はアプリでは削除しないので、外部で
 * 削除されたか、名前が変わっている。
 */
export const BACKUP_GONE_MSG =
  SHELL_MAIN_STRINGS.backupGone;
const FILE_TOO_LARGE_MSG = SHELL_IO_STRINGS.fileTooLarge(Math.floor(MAX_TMAP_BYTES / (1024 * 1024)));

/**
 * 保存する中身を、書く前に調べる。読めないファイルを書くと、二度と開けない。
 * - 背景地図の画像が `Uint8Array` か。
 * - 1 つずつの大きさが、読み込みの上限の中か。
 * - 読み込みと同じ検査（`parseManifest`）に通るか。
 *
 * 通れば、書く中身を返す。検査した文字列をそのまま書くので、検査したものと違うものは書かれない。
 * だめなら日本語の文を返す。`caps` は単体テスト用。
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
  // 書き込む文字列そのもののサイズを測る。JSON にできないもの（循環参照・`undefined`）は、ここで
  // 拒否する。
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
  // 合計も、読み込みと同じ上限で確認する。ZIP の数百バイトは数えないため、1 GiB 付近では
  // 保存できても開けないことがある。実データは数十 MB なので、そのままにする。
  totalBytes += manifestBytes;
  if (totalBytes > maxTotal) {
    return refuse(SHELL_MAIN_STRINGS.projectTooLarge);
  }
  // 読み込み側と同じ Zod の検査を通す。二度と開けないファイルを書き込むより、ここで拒否する。
  if (!isParsed(parseManifest(req.manifest))) {
    return refuse(SHELL_MAIN_STRINGS.saveDataInvalid);
  }
  return { ok: true, contents: { manifestJson, baseMapImage: req.baseMapImage } };
}

/** 現在のパスへ上書き保存する。パスが未設定なら「名前を付けて保存」を開く。 */
export function handleSave(deps: IpcDeps, req: SaveRequest): Promise<SaveResponse> {
  return runSave(deps, deps.currentPath.get(), req);
}

/** 名前を付けて保存する。常にダイアログを開いて保存先を選ぶ。 */
export function handleSaveAs(deps: IpcDeps, req: SaveRequest): Promise<SaveResponse> {
  return runSave(deps, undefined, req);
}

/** 保存先を選ばせる。世代から開いた後は、元のファイルを既定にする。 */
function askSaveTarget(deps: IpcDeps): Promise<string | undefined> {
  const restored = deps.restoredSource.get();
  return restored === undefined
    ? deps.dialog.showSaveDialog()
    : deps.dialog.showSaveDialog(restored);
}

/**
 * 書き込めなかったときの応答を作る。画面には日本語の理由だけを返し、元のエラーは診断ログに残す。
 * ログの書き込みは待たない。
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
 * 残す世代の数。設定をまだ読めていなければ、ここで読む。それでも読めなければ、1 つも消さない。
 * 既定の 10 で消すと、多く残す設定の人の世代が消える。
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
  // 保存を頼まれた時点の番号。これより前で待つと、その間に別のファイルが開くことがある。
  const documentAtStart = deps.loadCommitCounter.get();
  // 保存先を選ぶ画面を出せなかったときも `write-failed` を返す。例外のままだと、手動の保存では何も
  // 通知が出ない。
  let target: string | undefined;
  try {
    target = knownTarget ?? (await askSaveTarget(deps));
  } catch (error) {
    return saveWriteFailed(deps, error);
  }
  if (target === undefined) return { ok: false, reason: 'cancelled' };
  // おかしな中身で、今のファイルと世代を壊さないため。
  const checked = validateSaveRequest(req);
  if (!checked.ok) return { ok: false, reason: 'write-failed', message: checked.message };
  // 例外も `write-failed` にする。拒否すると、画面で理由が分からない。
  let result: Awaited<ReturnType<typeof saveTmap>>;
  try {
    result = await saveTmap(
      deps.saveEnv,
      target,
      checked.contents,
      await generationsToKeep(deps),
      // 一覧に出ている世代は消さない。未保存の確認で「保存」を選ぶと、選んでいる世代が
      // 消えることがある。
      protectedBackupPaths(deps),
    );
  } catch (error) {
    return saveWriteFailed(deps, error);
  }
  if (result.ok && deps.loadCommitCounter.get() === documentAtStart) {
    deps.currentPath.set(target);
    // 保存先が決まったので、元のファイルは忘れる。
    deps.restoredSource.set(undefined);
  }
  const { firstBackup } = result;
  const firstBackupFailed = firstBackup?.ok === false;
  if (firstBackupFailed) logBackupFailure(deps, SHELL_MAIN_STRINGS.logFirstBackupNotCreated, firstBackup.message);
  if (!result.ok) return saveWriteFailed(deps, result.error);
  // 世代を作れなくても、保存は成功とする。理由は診断ログに残し、画面にも通知する。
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

/** ダイアログを開いてファイルを読み込み、Zod の境界検証を通す。 */
export async function handleLoad(deps: IpcDeps, senderId?: number): Promise<LoadResponse> {
  const path = await deps.dialog.showOpenDialog();
  if (path === undefined) return { ok: false, reason: 'cancelled' };
  return readAndParse(deps, path, senderId);
}

/** ドラッグ＆ドロップされた絶対パスのファイルを読み込み、検証する。 */
export async function handleLoadDropped(
  deps: IpcDeps,
  droppedPath: unknown,
  senderId?: number,
): Promise<LoadResponse> {
  // レンダラーからの値は信用せず型から確認する。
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
  // 世代のファイルを「開く」やドロップで直接開いたときも、一覧から開いたときと同じにする。
  // 保存先にすると、次の Ctrl+S で世代が上書きされる。
  const asBackup = restore ?? backupFromFileName(deps, path);
  const sourcePath = asBackup?.sourcePath ?? path;
  if (restore === undefined) {
    // 壊れていて開けなくても、「バックアップから開く」でこのファイルの世代を出せるようにする。
    deps.sourceCandidate.set(sourcePath);
  }
  const failedFile = (): FailedFile => ({
    name: deps.saveEnv.splitPath(sourcePath).name,
    isBackup: asBackup !== undefined,
    backupsListed: backupBasisOf(deps) === sourcePath,
  });
  let bytes: Uint8Array;
  try {
    // 数 GB のファイルを読むとアプリが止まるので、先に大きさを調べる。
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
  // ここでは保存先を変えない。この後で修復をやめると、前のプロジェクトが開いたまま残る。先に
  // 変えると、次の Ctrl+S で開かなかったファイルが前のプロジェクトで上書きされる。
  const token = deps.newLoadToken();
  if (asBackup === undefined) {
    deps.pendingLoadPath.set({ token, path, senderId });
    return { ...response, commitToken: token };
  }
  // 世代から開いたものは保存先にせず、どのファイルのいつの世代かを画面へ返す。
  deps.pendingLoadPath.set({ token, path, senderId, restoredFrom: asBackup.sourcePath });
  return {
    ...response,
    commitToken: token,
    restoredFrom: { sourceName: asBackup.sourceName, savedAtMs: asBackup.savedAtMs },
  };
}

/** ファイル名が世代の形なら、その情報。違えば `undefined`。 */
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
 * どのファイルの世代を対象にするか。保存先、世代から開いた元のファイル、
 * {@link IpcDeps.sourceCandidate} の順に確認する。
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

/** 「元のファイルを選ぶ」の指定があるか。 */
function wantsPickSource(request: unknown): boolean {
  return (
    typeof request === 'object' &&
    request !== null &&
    (request as { readonly pickSource?: unknown }).pickSource === true
  );
}

/**
 * 世代を新しい順に返す。
 *
 * どのファイルの世代かは {@link backupBasisOf} で決め、決まらなければ `basis: 'none'`。
 * `pickSource` が真なら、元のファイルを利用者に選ばせる。保存先は変えない。
 *
 * 中身は読まず、地物の数は、控えがあるときだけ付ける。表にある世代は、
 * {@link handleEndBackupChoice} などで表が空になるまで、保存のときに消さない。
 */
export async function handleListBackups(
  deps: IpcDeps,
  request?: unknown,
): Promise<BackupListing> {
  // 一覧を作り始めるたびに番号を進める。重なったときは、後から始めた一覧だけが残る。
  deps.backupChoiceCounter.bump();
  const choiceGen = deps.backupChoiceCounter.get();
  const closedMeanwhile = (): boolean => deps.backupChoiceCounter.get() !== choiceGen;
  let source = backupBasisOf(deps);
  let pickedSource: string | undefined;
  if (wantsPickSource(request)) {
    let picked: string | undefined;
    try {
      picked = await deps.dialog.showOpenDialog();
    } catch {
      picked = undefined;
    }
    // 選んでいる間に一覧が閉じていたら、選んだファイルを基準として残さない（B1544）。
    if (closedMeanwhile()) return { basis: 'none' };
    if (picked !== undefined) {
      source = backupFromFileName(deps, picked)?.sourcePath ?? picked;
      pickedSource = source;
    } else {
      // キャンセルしたら変更しない（B1531）。いま出している一覧の基準ファイルがあれば、
      // 開いているファイルよりそちらを基準にする（世代が無いファイルの一覧でも同じ）。
      source = deps.listedBackupSource.get() ?? source;
    }
  }
  if (source === undefined) {
    deps.backupListing.set(new Map());
    deps.listedBackupSource.set(undefined);
    return { basis: 'none' };
  }
  const { dir, name } = deps.saveEnv.splitPath(source);
  const rows = await describeBackups(
    { listDir: deps.saveEnv.backupFs.listDir, stat: statOf(deps) },
    deps.saveEnv.joinPath,
    dir,
    name,
  ).catch(() => []);
  // 数えている間に一覧が閉じていたら、対応表を残さない（B1544）。
  if (closedMeanwhile()) return { basis: 'none' };
  if (pickedSource !== undefined) deps.sourceCandidate.set(pickedSource);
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
  deps.listedBackupSource.set(source);
  return { basis: 'file', sourceName: name, entries };
}

/** 一覧の 1 行の、地物の数を数える。一覧に無いか、読めなければ `null`。 */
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

/** 「バックアップから開く」が終わった。表を空にし、世代を再び削除できるようにする。 */
export function handleEndBackupChoice(deps: IpcDeps): void {
  deps.backupChoiceCounter.bump();
  deps.backupListing.set(new Map());
  deps.listedBackupSource.set(undefined);
}

/** 世代の数だけを返す（設定の画面用）。ファイルの名前だけを見る。 */
export async function handleCountBackups(deps: IpcDeps): Promise<BackupCount> {
  const source = backupBasisOf(deps);
  if (source === undefined) return { basis: 'none' };
  const { dir, name } = deps.saveEnv.splitPath(source);
  const count = await countBackups(deps.saveEnv.backupFs.listDir, dir, name);
  return { basis: 'file', sourceName: name, count };
}

/**
 * 新規にしたとき、保存先と前のファイルに関する状態をすべて消去する。実行中の保存が保存先を
 * 戻さないよう、番号も進める。
 */
export function handleForgetSaveTarget(deps: IpcDeps): void {
  deps.currentPath.set(undefined);
  deps.restoredSource.set(undefined);
  deps.sourceCandidate.set(undefined);
  deps.pendingLoadPath.set(undefined);
  deps.backupChoiceCounter.bump();
  deps.backupListing.set(new Map());
  deps.listedBackupSource.set(undefined);
  deps.loadCommitCounter.bump();
}

/**
 * 一覧で選んだ世代を開く。受け取るのは、直前の {@link handleListBackups} が付けた id だけ。
 * 読み込めたら、表を空にする。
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
 * 待っているファイルを保存先にする。印が合い、読み込みと同じウィンドウから来たときだけ。
 *
 * 変えたかどうかを返す。`false` なら、画面も保存先を取り下げる。そうしないと、画面だけが新しい
 * ファイルを保存先と思い込み、次の保存が前のファイルを新しい中身で上書きする。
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
      // 世代を保存先にすると、次の Ctrl+S で上書きされる。
      deps.currentPath.set(undefined);
      deps.restoredSource.set(pending.restoredFrom);
    }
    // 残すと、前の一覧の id でファイルを開けてしまう。
    deps.sourceCandidate.set(undefined);
    deps.backupListing.set(new Map());
    deps.pendingLoadPath.set(undefined);
    // 動いている保存が、終わったときに `currentPath` を戻さないようにする。
    deps.loadCommitCounter.bump();
    return true;
  }
  return false;
}

/**
 * 背景地図の画像を選択させて読み込む。失敗した場合は理由を返す。形式と寸法は画面側で確認する。
 * ファイルサイズは、読み込む前に {@link MAX_BASE_MAP_IMAGE_BYTES} と比べる。
 */
export async function handleOpenImage(deps: IpcDeps): Promise<OpenImageResponse> {
  try {
    const path = await deps.dialog.showOpenImageDialog();
    if (path === undefined) return { ok: false, reason: 'cancelled' };
    // 読み込みと IPC 転送の前に、`stat` でバイト数の上限を確認する（F3）。
    const sizeBytes = await deps.readFile.statSize(path);
    if (sizeBytes > MAX_BASE_MAP_IMAGE_BYTES) return { ok: false, reason: 'too-large' };
    const bytes = await deps.readFile.readFile(path);
    // 調べてから読むまでの間に、大きくなることがある。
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
 * 保存してある自動保存の設定を使い、使った値を返す。読めなければ、何もせず undefined を返す。
 * 次の保存でまた読む。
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

/** 診断ログを 1 件書き込む。記録の失敗で新しいエラーを出さないため、失敗しても無視する。 */
export async function handleAppendLog(
  deps: IpcDeps,
  record: DiagnosticLogRecord,
): Promise<void> {
  try {
    await deps.appendDiagnosticLog(record);
  } catch {
    // 拒否を画面へ返さない。
  }
}

/** アプリ全体の設定を読む。読めなければ既定値。 */
export async function handleReadAppPrefs(deps: IpcDeps): Promise<AppPrefs> {
  try {
    return await deps.readAppPrefs();
  } catch {
    return DEFAULT_APP_PREFS;
  }
}

/**
 * 設定の一部を変更し、書き込めたかを返す。書き込めなかった値は反映しない。反映すると、再起動後と
 * 世代数が食い違い、世代がまとめて消える。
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
  // 自動保存の間隔と世代数は、書けたらすぐ使う。変えるのはここだけにする。画面から直接渡せると、
  // 範囲の検査を通らず、世代数 0 で世代が全部消えることがある。
  if (touchesAutoSave(patch)) {
    deps.applyAutoSaveConfig(autoSaveConfigOf(result.prefs));
  }
  return result;
}

/** 設定を書き込めなかったときの応答。画面には日本語の理由だけを返し、元のエラーは診断ログに残す。 */
function prefsWriteFailed(deps: IpcDeps, prefs: AppPrefs | null, error: unknown): AppPrefsWriteResult {
  void handleAppendLog(deps, {
    level: 'error',
    message: SHELL_MAIN_STRINGS.logPrefsWriteFailed,
    recordedAtMs: deps.saveEnv.now(),
    context: { cause: errorText(error) },
  });
  return { ok: false, prefs, message: appPrefsWriteFailedMessage(error) };
}

/** 自動保存の間隔か世代数を変えるものか。 */
function touchesAutoSave(patch: unknown): boolean {
  return (
    typeof patch === 'object' &&
    patch !== null &&
    ('autoSaveIntervalMinutes' in patch || 'backupGenerations' in patch)
  );
}

/** 信頼できない送信元からの書き込み要求に対する応答値である。何も書き込まない。 */
const REFUSED_PREFS_WRITE: AppPrefsWriteResult = {
  ok: false,
  prefs: DEFAULT_APP_PREFS,
  message: SHELL_MAIN_STRINGS.prefsWriteRefused,
};

/** IPC の関数を全部登録する。{@link IPC_CHANNEL} との過不足は、単体テストが調べる。 */
export function registerIpcHandlers(deps: IpcDeps): void {
  // 知らない送信元には、断る値を返す。拒否すると、preload の失敗と見分けにくい。
  const trusted = (event: IpcSenderEvent): boolean => deps.isTrustedSender(event.sender.id);
  const REFUSED = { ok: false, reason: 'cancelled' } as const;

  deps.registrar(IPC_CHANNEL.Save, ((event: IpcSenderEvent, req: SaveRequest) =>
    trusted(event) ? handleSave(deps, req) : REFUSED) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.SaveAs, ((event: IpcSenderEvent, req: SaveRequest) =>
    trusted(event) ? handleSaveAs(deps, req) : REFUSED) as (...args: never[]) => unknown);
  // 読み込みを要求したウィンドウを記録し、保存先にするときに同じウィンドウかを確認する。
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
  // 世代から開くときも、頼んだウィンドウを控える。
  const NO_BASIS = { basis: 'none' } as const;
  deps.registrar(IPC_CHANNEL.ListBackups, ((event: IpcSenderEvent, request: unknown) =>
    trusted(event) ? handleListBackups(deps, request) : NO_BASIS) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.OpenBackup, ((event: IpcSenderEvent, id: unknown) =>
    trusted(event) ? handleOpenBackup(deps, id, event.sender.id) : REFUSED) as (
    ...args: never[]
  ) => unknown);
  // 地物数を後から数える、選択を終える、件数を数える、新規作成で保存先を消す、の 4 つ。
  deps.registrar(IPC_CHANNEL.CountBackupFeatures, ((event: IpcSenderEvent, id: unknown) =>
    trusted(event) ? handleCountBackupFeatures(deps, id) : null) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.EndBackupChoice, ((event: IpcSenderEvent) =>
    trusted(event) ? handleEndBackupChoice(deps) : undefined) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.CountBackups, ((event: IpcSenderEvent) =>
    trusted(event) ? handleCountBackups(deps) : NO_BASIS) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.ForgetSaveTarget, ((event: IpcSenderEvent) =>
    trusted(event) ? handleForgetSaveTarget(deps) : undefined) as (...args: never[]) => unknown);
  // 問い合わせたウィンドウからの返事かを、終了の確認が調べる。
  deps.registrar(IPC_CHANNEL.CloseAck, ((event: IpcSenderEvent, payload: unknown) =>
    trusted(event) ? handleCloseAck(deps, payload, event.sender.id) : undefined) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.CloseResponse, ((event: IpcSenderEvent, payload: unknown) =>
    trusted(event) ? handleCloseResponse(deps, payload, event.sender.id) : undefined) as (...args: never[]) => unknown);
}

/** ACK を終了の確認へ渡す。例外は外へ出さない。 */
export function handleCloseAck(
  deps: IpcDeps,
  payload: unknown,
  senderId: number,
): void {
  try {
    deps.acceptCloseAck(payload, senderId);
  } catch {
    // 記録は、終了の確認の側が残す。
  }
}

/** 閉じてよいかの答えを、終了の確認へ渡す。例外は外へ出さない。 */
export function handleCloseResponse(
  deps: IpcDeps,
  payload: unknown,
  senderId: number,
): void {
  try {
    deps.acceptCloseVerdict(payload, senderId);
  } catch {
    // 例外を無視する（上記コメントを参照）。ガード側が独自にログを記録する。
  }
}

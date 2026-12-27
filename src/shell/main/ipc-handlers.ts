// U15: 共通契約にある全チャネルの型付きハンドラを実装する、メインプロセス側の IPC 受信処理である
// （開発ガイド §5.33 / 受け入れ基準 4, 6）。チャネル定数は共通契約モジュールから読み込むため、
// チャネル名の食い違いは起きない。各ハンドラは共通の引数型を受け取り、共通の戻り値型を返す。
//
// 副作用を伴う依存（IPC 登録処理、ファイルダイアログ、ファイル読み込み、保存パイプライン環境、
// 自動保存スケジューラ）はすべて `IpcDeps` 経由で注入する。
// これにより、Electron 実行環境が無くても受信側の単体テストができる（受け入れ基準 7 /
// 開発ガイド §5.41）。`main/index.ts` は実際の Electron のバインディングを渡して
// `registerIpcHandlers` を呼ぶ。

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
 * 終了確認ブリッジのハンドラが参照する、Electron の `IpcMainInvokeEvent` の一部である。
 * 送信元 `webContents` の数値 ID だけを持つ。終了の受領 ACK や判定が、実際に問い合わせた
 * ウィンドウから届いたことを検証するために使う（所見3 `event.sender` 検証）。
 * 単一ウィンドウのアプリでも、別の `webContents` が requestId をなりすまして別ウィンドウの終了を
 * 操作するのを防ぐための防御である。
 */
interface IpcSenderEvent {
  readonly sender: { readonly id: number };
}

/**
 * ダイアログのポートである。利用者が選んだパスを返し、キャンセルされたときは `undefined` を返す。
 */
export interface DialogPort {
  /**
   * 「名前を付けて保存」のダイアログを開く。キャンセル時は `undefined` を返す。
   *
   * `defaultPath` は世代から開いたあとの保存だけが渡す（増分 8D）。
   * 既定のファイル名を元の保存ファイルの名前にするためである（設計書 §E.1 の V14 の規則 ②）。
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
   * ファイルの内容を読まずにバイト数を取得する（`stat`）。
   * FR-04 では、選ばれた画像を読み込む前にベースマップの容量上限を検査するために使う。
   * 数 GB のファイルを読み込んで IPC 経由で構造化複製したあと、レンダラー（`handleOpenImage`）で
   * 拒否する事態を防ぐためである。拒否や例外はハンドラ側で捕捉する。
   */
  statSize: (path: string) => Promise<number>;
  /**
   * ファイルの大きさと更新時刻を取得する（増分 8D の手直し）。
   * 世代の地物数を「パス・大きさ・更新時刻」のキーでキャッシュし、2 回目以降はファイルを読み
   * 直さないために使う。未指定の場合は大きさだけでキーを作る。
   */
  statInfo?: ((path: string) => Promise<BackupFileStat>) | undefined;
}

/** 上書き保存の宛先となる「現在の文書パス」を保持する参照である（FR-105）。 */
export interface CurrentPathRef {
  get: () => string | undefined;
  set: (path: string | undefined) => void;
}

/**
 * UC1 round-2: 確定待ちの読み込み先 1 件を表す。読み込みが成功しただけでは現在の保存先を
 * 更新しない。代わりに `{ token, path }` をここに一時保存し、`token` をレンダラーへ返す。
 * レンダラーが読み込み確定点（`reflectProject` 成功時）でそのトークンを確定したときに初めて、
 * {@link handleCommitLoadedPath} が `currentPath` を `path` へ更新する。
 * `senderId` には読み込みを開始した `webContents` の ID を記録する。
 * 確定要求が同じウィンドウから届いたことを検証するためである（所見3 `event.sender` 検証、
 * FR-107 と同じ方式）。
 */
export interface PendingLoadEntry {
  readonly token: string;
  readonly path: string;
  /**
   * 読み込みを開始した `webContents.id` である（所見3 の検証用）。
   * `exactOptionalPropertyTypes` 対応のため `undefined` を明示的に許容する。
   * 単体テストのようにイベント無しでハンドラを直接呼ぶ場合は `senderId` 無しで一時保存できる。
   * その場合、確定時はトークンのみで検証する。
   */
  readonly senderId?: number | undefined;
  /**
   * 世代から開いた読み込みだけが持つ、元の保存ファイルの絶対パスである（増分 8D）。
   * この値がある読み込みを確定しても、`currentPath` は世代のパスにならず未確定へ戻る。
   * したがって、次の保存は「名前を付けて保存」になる。一覧の対象と、「名前を付けて保存」の既定
   * ファイル名は、この元のファイルになる。
   */
  readonly restoredFrom?: string | undefined;
}

/** 未確定の読み込み先を 1 件だけ保持する参照である。 */
export interface PendingLoadPathRef {
  get: () => PendingLoadEntry | undefined;
  set: (entry: PendingLoadEntry | undefined) => void;
}

/**
 * MED（保存と読み込みの競合による宛先の巻き戻し）: 読み込みの確定で保存先が移るたび
 * （{@link handleCommitLoadedPath}）に増やす単調増加カウンタである。
 * 保存処理は開始時にこの値を取得し、完了時に値が変化していない場合だけ `currentPath` を自身の保存
 * 先へ更新する。これにより、破壊的な読み込みの確定時に進行中だった保存処理が、
 * 保存先を置き換え前の古いファイルへ戻すのを防ぐ。現在の文書がどのファイルかは、
 * あとから完了した読み込み確定のほうが正しいため、古い保存の完了で上書きしてはいけない。
 * レンダラー側の `onSaved` のコンテキスト検査と対になる仕組みである。
 */
export interface LoadCommitCounterRef {
  /** 現在の読み込み確定カウンタを返す。保存処理は開始時にこの値を取得する。 */
  get: () => number;
  /** カウンタを 1 増やす。保存先を移す読み込みの確定（破壊的置換）のたびに呼ぶ。 */
  bump: () => void;
}

/**
 * 世代の一覧でレンダラーへ渡した ID と、その実体の対応である（増分 8D）。
 * `ListBackups` のたびに表全体を差し替えるため、前の一覧の ID は次の一覧を作った時点で無効になる。
 * `OpenBackup` はこの表にある ID しか受け付けず、任意のパスは受け取らない。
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
 * 世代から戻した元のファイルのパスを保持する参照である（増分 8D）。
 * 世代を開いて確定すると `currentPath` は未確定へ戻るため、どのファイルの世代を一覧するか、
 * 「名前を付けて保存」の既定ファイル名を何にするかを別に保存しておく必要がある。
 * 次に保存が成功したとき、または別のファイルを開いたときに消去する。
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
  /**
   * UC1 round-2: 未確定の読み込み先を保持する参照である。
   * `readAndParse` は読み込み成功時に `currentPath` を直接更新せず、ここへ一時保存する。
   * レンダラーが読み込み確定点で一致するトークンを送り返したときだけ、`handleCommitLoadedPath` が
   * `currentPath` へ反映する。
   */
  readonly pendingLoadPath: PendingLoadPathRef;
  /**
   * UC1 round-2: 読み込み成功のたびに推測困難な新規トークンを発行する（合成ルートで `randomUUID` を
   * 束縛する）。このトークンを `LoadResponse.commitToken` でレンダラーへ渡し、
   * 確定時に送り返してもらう。これにより、トークンを受け取ったウィンドウだけが保存先を更新できる。
   * トークンを主たる検査とし、`senderId` の確認は多層防御として併用する。
   */
  readonly newLoadToken: () => string;
  /**
   * MED（保存と読み込みの競合）: 読み込み確定の世代カウンタである。
   * `runSave` は保存開始時に値を取得し、非同期書き込み中に読み込みが確定してカウンタが進んでいた
   * 場合は、`currentPath` の更新を行わない。古い保存処理が保存先を巻き戻すのを防ぐためである。
   */
  readonly loadCommitCounter: LoadCommitCounterRef;
  /** 世代の一覧でレンダラーへ渡した ID の表である（増分 8D）。 */
  readonly backupListing: BackupListingRef;
  /** 世代から戻した元のファイル（増分 8D）。 */
  readonly restoredSource: RestoredSourceRef;
  /**
   * 世代の一覧の基準に使う候補である（増分 8D の手直し）。
   * 通常の手順で開こうとしてまだ確定していないファイル（破損して開けなかったファイルや、
   * 修復確認で中断したファイル）と、一覧の画面で利用者が選んだ元のファイルが入る。
   * 現在の保存先も「世代から戻した元のファイル」も無いときだけ、一覧の基準として使う。
   * この値が保存先になることはない。読み込みの確定または新規作成で消去する。
   */
  readonly sourceCandidate: RestoredSourceRef;
  /**
   * 世代の地物数のキャッシュである（増分 8D の手直し）。キーは「パス・大きさ・更新時刻」。
   * 未指定の場合はキャッシュせず、毎回読み込む。
   */
  readonly backupFeatureMemo?: Map<string, number | null> | undefined;
  /** 自動保存の設定（間隔と世代数）をスケジューラへ適用する。 */
  readonly applyAutoSaveConfig: (config: AutoSaveConfig) => void;
  /** バックアップで保持する世代数の上限である。設定をまだ読めていない間は undefined（B963）。 */
  readonly maxGenerations?: number | undefined;
  /**
   * ローカルの JSONL ファイルに診断ログを 1 件追記する（FR-117 / FR-02）。
   * `main/index.ts` で診断ログ用のファイルシステムのアダプターに紐づける。
   * ベストエフォートで動作し、書き込み失敗は実装側で無視するため、この Promise が
   * 拒否されることはない。
   */
  readonly appendDiagnosticLog: (record: DiagnosticLogRecord) => Promise<void>;
  /**
   * アプリ側の設定（userData 配下の JSON ファイル 1 個）を読み書きする（決定 (2)）。
   * 合成ルートでファイルシステムのアダプターに紐づける。ファイルが無いとき（初回起動）と壊れて
   * いるときは既定値を返し、読めないときは例外を投げる。
   */
  readonly readAppPrefs: () => Promise<AppPrefs>;
  /** 書き込みの成否を返す（増分 8D の手直し）。書き込めなかった設定値は有効にしない。 */
  readonly writeAppPrefs: (patch: Partial<AppPrefs>) => Promise<AppPrefsFileWriteResult>;
  /**
   * FR-107 終了確認ブリッジ: レンダラーから届く終了確認判定（{@link CloseVerdict} 形の生のペイ
   * ロード）を受け取る口である。合成ルートで終了ガードのハブ（`close-guard.ts`）に紐づける。
   * ペイロードは信用しないため、検証はハブ側で行う。メインプロセスはレンダラーの入力をそのまま
   * 通さない。この口をここに置くのは、`ipcMain.handle` の登録を 1 か所に集約し、
   * ウィンドウ再作成時の多重登録を防ぐためである。
   */
  readonly acceptCloseVerdict: (payload: unknown, senderId: number) => void;
  /**
   * FR-107 終了確認ブリッジ: レンダラーからの受領 ACK（{@link CloseAckPayload} 形の生のペイ
   * ロード）を受け取る口である。ACK は判定より先に届き、有効な購読者が存在することを終了ガードが
   * 確定するために使う。購読者の不在は短い ACK タイムアウトで検出する（`close-guard.ts` の ADR を
   * 参照）。判定と同様、ペイロードの検証はハブ側で行う。`senderId` は応答を送った `webContents.id`
   * である。要求を発行したウィンドウからの応答だけを受理する（所見3 `event.sender` 検証）。
   */
  readonly acceptCloseAck: (payload: unknown, senderId: number) => void;
  /**
   * U15 送信元の許可リスト（Codex MED）: 呼び出し元の `event.sender` がこのアプリのウィンドウの
   * `webContents` である場合だけ `true` を返す。すべての invoke ハンドラでこの検査を行う。
   * 信頼できない送信元（開発者ツールや注入されたフレームなど）には、例外を投げずに何もしない結果
   * （キャンセルや no-op 相当の応答）を返して拒否する。すべての呼び出し側（単体テストを含む）に
   * 信頼する送信元の判定を明示させるため、必須項目としている。
   */
  readonly isTrustedSender: (senderId: number) => boolean;
}

const READ_FAILED_MSG = SHELL_MAIN_STRINGS.readFailed;
/**
 * 一覧に無い ID で世代を開こうとした場合のメッセージである（増分 8D）。
 * メインプロセスは任意のパスを受け取らないため、ここに到達するのは古い一覧の ID か、
 * 不正な呼び出しだけである。
 */
export const UNKNOWN_BACKUP_MSG =
  SHELL_MAIN_STRINGS.unknownBackup;
/**
 * 一覧で選んだ世代のファイルが、開く直前に見つからなかった場合のメッセージである（増分 8D の
 * 手直し）。一覧を表示したあとに、別のアプリや手動操作で削除されたか名前が変わったときだけ起きる。
 * アプリ自身の保存時の間引き処理は、一覧に表示中の世代を削除しない。
 */
export const BACKUP_GONE_MSG =
  SHELL_MAIN_STRINGS.backupGone;
const FILE_TOO_LARGE_MSG = SHELL_MAIN_STRINGS.fileTooLarge(Math.floor(MAX_TMAP_BYTES / (1024 * 1024)));

/**
 * Codex 全体レビュー MED「main IPC 保存側 runtime validation 欠如」への対処である。
 * レンダラーから渡される {@link SaveRequest} は、この境界では信用できない入力として扱う。
 * レンダラーの不具合や侵害によって、読み込み側が拒否するファイルをメインプロセスがアトミック
 * 書き込みしないようにするためである（教訓 6.4.15 片側 shim の再発防止）。次の順序で検査する。
 * - 1. 構造の形式（ベースマップのバイト列が実際の `Uint8Array` であること）
 * - 2. 各エントリのバイト数上限（manifest JSON 自体も含む。
 *   Sol review #4: 読み込み側は manifest エントリにも上限をかけるため、上限超過の manifest を
 *   保存すると二度と開けなくなる。この検査で WRITE⊆READ の破れを防ぐ）
 * - 3. 読み込み側と同じ Zod 境界（`parseManifest`）を manifest が通過すること。
 *   二度と開けない `.gimoza` を書き込まないようにするためである。
 *
 * 問題が無ければ、検査した JSON の文字列を含む、書き込む内容を返す。呼び出し側は `req` を読み直さず、これを
 * そのまま書く。変換が 1 回で済み、検査した内容と書く内容が食い違わない（B24）。失敗時は日本語の
 * エラーメッセージを返す。
 * `caps` はテストから差し替え可能であり、本番では読み込み側の定数をそのまま使う。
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
  // 展開後の合計バイト数も、読み込み側（`MAX_TMAP_TOTAL_BYTES`）と対称に検査する（Sol 2周目 #2）。
  // 各エントリが上限内でも合計が読み込み上限を超えると、保存できたのに二度と開けなくなる。
  // ここで WRITE⊆READ の破れを防ぐ。
  //
  // 残余課題（Sol 3周目 #3、受容済み）: この値は展開後データの合計であり、実際の ZIP には数百
  // バイトのヘッダやディレクトリのオーバーヘッドが加わる。
  // 両上限が同じ 1 GiB のため、展開合計がちょうど 1 GiB 付近の場合に限り、保存成功後に読み込み側の
  // コンテナ上限をわずかに超える可能性がある。実データは数十 MB 級で境界に届かず、
  // オーバーヘッド分を引いた別上限を設けるのは局所的すぎるため導入しない。
  totalBytes += manifestBytes;
  if (totalBytes > maxTotal) {
    return refuse(SHELL_MAIN_STRINGS.projectTooLarge);
  }
  // WRITE⊆READ の対称性を守るため、読み込み側と同一の Zod 境界で検証する。
  // 利用者が二度と開けないファイルを書き込むより、ここで拒否する方が確実である（第6波 HIGH「自分の
  // 正当ファイルが二度と開けない」と同じ非対称クラスを防ぐ）。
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

/**
 * 保存ダイアログを開く。世代から戻したあとだけ、元の保存ファイルを既定値に渡す（増分 8D / 設計書
 * §E.1 の V14 の規則 ②「既定のファイル名は元の名前」）。それ以外は従来どおり何も渡さない。
 */
function askSaveTarget(deps: IpcDeps): Promise<string | undefined> {
  const restored = deps.restoredSource.get();
  return restored === undefined
    ? deps.dialog.showSaveDialog()
    : deps.dialog.showSaveDialog(restored);
}

/**
 * 保存の失敗を応答に変える。画面には日本語の理由だけを渡し（FR-115）、元のエラーの文は診断ログに残す。
 * 保存の応答を遅らせないため、ログの書き込みは待たない。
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
  // 実行時の境界検証（Codex MED）: レンダラーから渡されたバイト列や manifest は信用せず、
  // そのままアトミック書き込みへ渡さない。書き込み前に拒否することで、不正な要求からディスク上の
  // 既存ファイルとバックアップを保護する。
  const checked = validateSaveRequest(req);
  if (!checked.ok) return { ok: false, reason: 'write-failed', message: checked.message };
  // 保存パイプラインのファイル入出力は非同期（`node:fs/promises`）であり、保存中にメインプロセスの
  // イベントループを止めないよう `await` する（bughunt4）。
  // このハンドラは、アトミック書き込みとバックアップの完了後に結果を返す。
  //
  // 安全策（Sol 2周目 #3）: 事前検証が見落とした ZIP 生成時の上限超過など、パイプライン内で例外が
  // 起きても、レンダラーが分類できない IPC の拒否としては返さない。
  // 必ず契約上の `write-failed` 応答へ変換する。
  let result: Awaited<ReturnType<typeof saveTmap>>;
  try {
    result = await saveTmap(
      deps.saveEnv,
      target,
      checked.contents,
      await generationsToKeep(deps),
      // 増分 8D の手直し: 「バックアップから開く」の一覧に表示中の世代は間引かない。
      // 未保存確認で「保存」を選んだとき、その保存処理が選択中の世代を削除していた（重 3）。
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
  // 増分 8D の手直し: 世代のファイル（`<名前>.bak.<時刻>-<連番>`）をドラッグ＆ドロップや「開く」で
  // 直接開いた場合も、一覧から開いたときと同じ扱いとする。
  // 具体的には、保存先には設定せず、既定のファイル名は元のファイルとする。
  // 通常のファイルとして保存先を更新すると、次の Ctrl+S が世代ファイル自体を
  // 上書きしてしまうためである。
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
    // 読み込み前にサイズ上限を検査する（Codex MED「巨大ファイルで main 停止」、
    // `handleOpenImage` の F3 と同じ方針）。数 GB のファイルをメインプロセスへ読み込み、
    // IPC 経由で構造化複製して `unzipSync` へ渡すのを防ぐためである。
    // `readTmap` 側でも実際のバイト数を再検査し（TOCTOU 対策）、各エントリの展開サイズにも
    // 上限をかける。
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
  // UC1 round-2 確定点（HIGH）: ここでは現在の保存先を更新しない。
  // 読み込みの成功は構文解析の成功だけを意味する。このあとレンダラーが FR-106 の修復ダイアログで
  // 中断したり、反映処理で例外が起きたりする可能性がある。
  // その場合、ドメインデータ・アセット・表示地図はすべて前のプロジェクトのまま残る（round-1）。
  // ここで `currentPath` を更新すると、レンダラー側の読み込み文脈が変わらないため、
  // 次の Ctrl+S が上書き保存として実行され、前のプロジェクトの内容が開かなかったファイルへ
  // アトミック書き込みされて破壊される。しかも `currentPath` を戻す IPC は無い。
  // そのため、新しいトークンに紐づけてパスを一時保存し、そのトークンをレンダラーへ返す。
  // レンダラーは読み込んだアセットバイト列を反映するのと同じ確定点（`reflectProject`）でのみ
  // `CommitLoadedPath` を呼ぶ。これにより、読み込みが実際に現在のプロジェクトになったときだけ保存
  // 先が切り替わる。
  const token = deps.newLoadToken();
  if (asBackup === undefined) {
    deps.pendingLoadPath.set({ token, path, senderId });
    return { ...response, commitToken: token };
  }
  // 増分 8D: 世代から開いた読み込みは、確定しても保存先を世代のパスにはしない。
  // 元のファイルのパスを保存し、画面には「どのファイルの、いつの世代か」の情報を返す。
  deps.pendingLoadPath.set({ token, path, senderId, restoredFrom: asBackup.sourcePath });
  return {
    ...response,
    commitToken: token,
    restoredFrom: { sourceName: asBackup.sourceName, savedAtMs: asBackup.savedAtMs },
  };
}

/**
 * ファイル名が世代の形式であれば、一覧から開いたときと同じ世代情報を作成する（増分 8D の手直し）。
 * 世代でなければ `undefined` を返す。
 */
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
 * 一覧の基準（どのファイルの世代を表示するか）を決める。
 * 現在の保存先、世代から戻した元のファイル、まだ確定していないファイル（破損して開けなかった
 * ファイルや、利用者が一覧画面で選んだファイル）の優先順で参照する。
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
 * 世代を新しい順に返す（増分 8D / 設計書 §E.1 の V14）。
 *
 * 基準は {@link backupBasisOf} で決める。基準が決まらなければ `basis: 'none'` を返す。
 * 元のファイルが壊れて開けないときに「世代が 0 個」と返すと事実に反するためである。
 * `pickSource` が真なら、メインプロセスの「開く」ダイアログで利用者に元のファイルを選ばせ、
 * 同じディレクトリにある世代を調べる。このとき保存先は変更せず、選んだファイルを基準の候補として
 * 保存する。
 *
 * 世代ファイルの中身は読み込まない。地物数はあとから {@link handleCountBackupFeatures} が計算し、
 * 過去に数えた世代はキャッシュの値を添える。返す各行にその場限りの ID を割り当て、
 * ID と実体の表を全体で差し替えるため、前の一覧の ID はここで無効になる。
 * ファイルパスはレンダラーへ渡さない。この表に載っている世代は、{@link handleEndBackupChoice}
 * などで表が空になるまで保存時の間引き対象から除外する。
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

/**
 * 一覧の 1 行に対応する世代の地物数を数える（増分 8D の手直し）。
 * `id` は直前の一覧で割り当てたものだけを有効とする。読み込めない場合や一覧に無い ID の場合は
 * `null` を返す。
 */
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
 * 「バックアップから開く」の操作が終了したときの後処理である（増分 8D の手直し）。
 * キャンセル時と読み込み完了時の両方で呼ばれる。一覧の表を空にし、世代を保存時の間引き対象から
 * 除外する設定を解除する。
 */
export function handleEndBackupChoice(deps: IpcDeps): void {
  deps.backupListing.set(new Map());
}

/**
 * 現在の基準に対応する世代の件数だけを返す（増分 8D の手直し。設定画面の「いまの世代の数」用）。
 * ディレクトリ内のファイル名だけを確認し、ファイルの中身は開かない。ID の割り当ても行わない。
 */
export async function handleCountBackups(deps: IpcDeps): Promise<BackupCount> {
  const source = backupBasisOf(deps);
  if (source === undefined) return { basis: 'none' };
  const { dir, name } = deps.saveEnv.splitPath(source);
  const count = await countBackups(deps.saveEnv.backupFs.listDir, dir, name);
  return { basis: 'file', sourceName: name, count };
}

/**
 * 新規作成時の状態初期化である（増分 8D の手直し）。保存先、世代から戻した元のファイル、
 * 一覧の基準候補、一覧の表、確定待ちの読み込みをすべて破棄する。
 * 進行中の保存が完了したときに保存先を前のファイルへ戻さないよう、読み込み確定時と同じく確定
 * カウンタも進める。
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
 * 一覧で選んだ世代を開く（増分 8D）。`id` は直前の {@link handleListBackups} が割り当てたものとだけ
 * 照合する。表に無い ID や文字列でない値は拒否する（パスとして解釈する経路を持たない）。
 * 読み込みの直前にファイルの存在を確認し、無ければ理由を明示して中止する（増分 8D の手直し）。
 * 読み込めたら通常の読み込みと同じ検証を通し、確定用トークンに「世代から開いた」印を付けて一時
 * 保存する（確定時に {@link handleCommitLoadedPath} が保存先を未確定へ戻す）。
 * 処理後は間引き対象から外しておく必要が無いため、一覧の表を空にする。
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
 * UC1 round-2 の確定処理である。一時保持している読み込み先を現在の保存先に昇格する。
 * ただし、確定を求めるレンダラーがその読み込み用にメインプロセスが発行したトークンを正確に返し、
 * かつ読み込みを開始したウィンドウからの要求である場合（所見3 の `event.sender` 検証）に限る。
 * 修復ダイアログで利用者が中止した読み込み、後の読み込みで上書きされた状態、重複した確定要求など、
 * 古いか一致しないトークンは無視する。保存処理は `currentPath` を読むため、
 * 一時保持中の項目を参照することはない。そのため未確定の項目は、次の読み込みで上書きされるまで
 * 影響を持たない。昇格時に一時保持中の項目は消去されるため、この処理は冪等である。
 *
 * 戻り値は保存先を更新したかどうかを表す（B206）。以前は `void` で、照合に失敗すると黙って
 * 破棄していたため、レンダラーが新しいファイルを保存先と認識したまま、メインプロセスが前の
 * ファイルを指し続け、次の上書き保存で前のファイルに新しい内容が書き込まれていた。
 * `false` を受け取ったレンダラーは保存先を取り消す。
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
      // 増分 8D: 世代から開いた読み込みである。保存先は世代のパスにせず未確定へ戻す。
      // 通常の読み込みと同様に昇格すると、次の Ctrl+S が世代ファイル自体を
      // 上書きしてしまうためである。
      deps.currentPath.set(undefined);
      deps.restoredSource.set(pending.restoredFrom);
    }
    // 増分 8D の修正: 読み込みが確定したため、開こうとしていたファイルの候補と前の一覧の ID の対応
    // 表を破棄する。残していると、別のファイルを開いたあとも前の一覧の ID でファイルを
    // 開けてしまうためである。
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
 * FR-04 のベースマップ差し替え処理である。画像選択ダイアログを開き、選ばれたファイルを読み込んで
 * 生のバイト列を返す。返せないときは例外を送出せず、理由を返す。レンダラーは、キャンセル以外の理由を
 * 利用者に知らせる（B929）。
 * バイト列の検証（PNG または JPEG のヘッダー確認と画像サイズの上限確認）は採用前にレンダラーが
 * 行うため、ここでは形式を確認しない。メインプロセスはダイアログ表示と `fs` 読み込みの境界だけを
 * 担当する（FR-02）。
 *
 * F3（読み込み前のサイズ上限）: 選ばれたファイルは読み込み前に `stat` でサイズを確認し、
 * {@link MAX_BASE_MAP_IMAGE_BYTES} を超えていれば拒否する。
 * 数 GB のファイルをメインプロセスで読み込み、IPC 経由で構造化複製してからレンダラー側の検査で
 * 拒否することを防ぐためである。上限はレンダラー側の検査と共通の単一の真実源である（教訓 5.29）。
 *
 * F5: ダイアログ表示、`stat`、読み込みのすべてを 1 つの `try` ブロックに入れる。ダイアログの失敗も
 * IPC 境界を越えて伝播させない。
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

/** アプリ側の設定から自動保存の設定を生成する（増分 8D）。分をミリ秒へ変換する純粋関数である。 */
export function autoSaveConfigOf(prefs: AppPrefs): AutoSaveConfig {
  return {
    intervalMs: prefs.autoSaveIntervalMinutes * 60 * 1000,
    maxGenerations: prefs.backupGenerations,
  };
}

/**
 * 起動時に、保存されていたアプリ側の設定を自動保存に適用し、適用した値を返す（増分 8D）。
 * この処理がないと、設定画面で変更した間隔と世代数が再起動のたびに既定値へ戻る。
 * 設定ファイルを読めなければ何も適用せず undefined を返す。次の保存でもう一度読む（B963）。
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
 * 診断ログを 1 件、ローカルの JSONL ファイルに追記する（FR-117 / FR-02）。
 * 追記はベストエフォートで行い、失敗してもここで例外を無視して IPC 呼び出しを拒否しない。
 * エラー記録処理自体がエラーを表面化させないためである。
 * 戻り値は返さず、レンダラーの出力先も結果を参照しない。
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
 * アプリ側の設定を部分更新する。例外は送出しないが、書き込みに成功したかどうかを返す（増分 8D の
 * 修正）。書き込みに失敗した値は適用しない。その起動中だけ有効になって再起動時に既定値へ戻ると、
 * 適用中の世代数と次回起動時の世代数が食い違い、次の保存で複数の世代がまとめて
 * 削除されるためである。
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
  // 増分 8D: 自動保存の間隔と世代数は、書き込みと同時に適用する（設定の［適用］）。
  // 適用経路はここだけにする。レンダラーが値を直接渡せる口を別に作ると、保存した値と適用中の値が
  // 食い違い、範囲の検査も通らない（世代数 0 で、次の保存が前からあるバックアップを全部消す。B927）。
  // 修正として、書き込みが成功し、かつ自動保存の 2 項目を更新した場合に限り適用する。
  // 初回ガイドの「今後表示しない」の変更で自動保存のタイマーを再設定しないようにするためである。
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
 * 型付きの IPC ハンドラーを、注入された登録関数に登録する。
 * {@link IPC_CHANNEL} の全チャネルをちょうど 1 回ずつ割り当てる。
 * 登録済みチャネルの集合と契約のチャネル集合が一致することを双方向テストで検証しているため、
 * 契約に追加してハンドラーを忘れたチャネル、またはその逆があればテストが失敗する（受け入れ基準4）。
 */
export function registerIpcHandlers(deps: IpcDeps): void {
  // U15 の送信元許可リスト（Codex MED）: すべての invoke ハンドラーで送信元の `webContents` ID を
  // 検査する。信用しない送信元には各チャネルの安全な拒否値を返し、例外は送出しない。
  // invoke が拒否されるとプリロードの失敗として表面化し、原因の切り分けが難しくなるためである
  // （`handleCloseResponse` と同じ方針）。
  const trusted = (event: IpcSenderEvent): boolean => deps.isTrustedSender(event.sender.id);
  const REFUSED = { ok: false, reason: 'cancelled' } as const;

  deps.registrar(IPC_CHANNEL.Save, ((event: IpcSenderEvent, req: SaveRequest) =>
    trusted(event) ? handleSave(deps, req) : REFUSED) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.SaveAs, ((event: IpcSenderEvent, req: SaveRequest) =>
    trusted(event) ? handleSaveAs(deps, req) : REFUSED) as (...args: never[]) => unknown);
  // 所見3: 読み込みハンドラーは `event.sender.id` を読み取り、一時保持するパスと一緒に保存する。
  // 後の `CommitLoadedPath` が同じウィンドウからの確定要求であることを
  // 検証できるようにするためである。
  deps.registrar(IPC_CHANNEL.Load, ((event: IpcSenderEvent) =>
    trusted(event) ? handleLoad(deps, event.sender.id) : REFUSED) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.LoadDropped, ((event: IpcSenderEvent, p: unknown) =>
    trusted(event) ? handleLoadDropped(deps, p, event.sender.id) : REFUSED) as (...args: never[]) => unknown);
  // UC1 round-2 の保存先遅延昇格: レンダラーが一時保持された読み込み先を確定する。
  // `event.sender.id` は所見3 と同じ方針で要求元の検証に使う。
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
  // 増分 8D: 世代の一覧取得と、一覧の ID を指定して開くハンドラーである。
  // 開く側では通常の読み込みと同様に送信元の ID を一時保持し、確定のトークンが同じウィンドウから
  // 来たかを確認する。
  const NO_BASIS = { basis: 'none' } as const;
  deps.registrar(IPC_CHANNEL.ListBackups, ((event: IpcSenderEvent, request: unknown) =>
    trusted(event) ? handleListBackups(deps, request) : NO_BASIS) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.OpenBackup, ((event: IpcSenderEvent, id: unknown) =>
    trusted(event) ? handleOpenBackup(deps, id, event.sender.id) : REFUSED) as (
    ...args: never[]
  ) => unknown);
  // 増分 8D の修正: 地物数を後から取得するハンドラー、選択処理の終了、件数取得、
  // 新規作成に伴う保存先の解除の 4 つを登録する。
  deps.registrar(IPC_CHANNEL.CountBackupFeatures, ((event: IpcSenderEvent, id: unknown) =>
    trusted(event) ? handleCountBackupFeatures(deps, id) : null) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.EndBackupChoice, ((event: IpcSenderEvent) =>
    trusted(event) ? handleEndBackupChoice(deps) : undefined) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.CountBackups, ((event: IpcSenderEvent) =>
    trusted(event) ? handleCountBackups(deps) : NO_BASIS) as (...args: never[]) => unknown);
  deps.registrar(IPC_CHANNEL.ForgetSaveTarget, ((event: IpcSenderEvent) =>
    trusted(event) ? handleForgetSaveTarget(deps) : undefined) as (...args: never[]) => unknown);
  // 所見3: close ブリッジの受信側だけは、要求元の `webContents` を検証するため `event.sender.id` を
  // 読み取る。ハブ側でも問い合わせ先のウィンドウと送信元を再検証する（多層防御）。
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
 * FR-107 close ブリッジ: レンダラーの受領 ACK を close ガードへ渡す受信側の処理である。
 * 判定結果のときと同じ方針であり、解釈と検証はガード側の責務とする。
 * ここはそのまま渡す中継であり、ガード側が例外を送出してもレンダラーへは返さない。
 * 応答は常に `{ok:true}` である。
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
 * FR-107 close ブリッジ: レンダラーの終了確認判定を close ガードへ渡す受信側の処理である。
 * 判定の解釈と検証はガード側（`close-guard.ts`）の責務であるため、ここはそのまま渡す中継とする。
 * ガード側が例外を送出してもレンダラーへは返さない。応答の invoke が拒否されるとプリロード側の送信
 * 失敗に見え、原因の切り分けが難しくなるためである。応答は常に `{ok:true}` であり、
 * 閉じるかどうかは応答ではなく `payload` とメインプロセスの状態機械が決める。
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

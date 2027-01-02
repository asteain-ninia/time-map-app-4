// 画面とメインプロセスの間でやり取りするチャネル名と値の型。画面・preload・メインプロセスすべてから
// 参照される。型と定数のみで、Electron も `fs` も読み込まない。

import type { ParseResult } from '../../domain/persistence/boundary';
import type { Manifest } from '../../domain/persistence/schema';

// チャネル名。文字列を定義するのはここだけ。Electron の内部チャネルと重複しないよう `tmap:` を
// 付ける。
export const IPC_CHANNEL = {
  /** 今の保存先へ保存する。保存先が無ければ、選ぶ画面を出すことがある。 */
  Save: 'tmap:save',
  /** 名前を付けて保存する。保存先を選ぶ画面は、メインプロセスが出す。 */
  SaveAs: 'tmap:save-as',
  /** 開くファイルを選ばせて読む。 */
  Load: 'tmap:load',
  /** ドラッグ＆ドロップされたファイルを、絶対パスで読む。 */
  LoadDropped: 'tmap:load-dropped',
  /** 背景地図の画像を選択して読み込み、バイト列を返す。検査と差し替えは画面側が行う。 */
  OpenImage: 'tmap:open-image',
  /**
   * 自動保存の時刻になったことを画面へ通知する。データは画面側が保持しているため、画面が手動保存と
   * 同じ方法で保存する。応答はない。
   */
  AutoSaveTick: 'tmap:auto-save-tick',
  /**
   * 診断ログを 1 件書く。userData の中のファイルにだけ書き、外へは送らない。書けなくても
   * エラーにしない。
   */
  AppendLog: 'tmap:append-log',
  /**
   * ウィンドウを閉じる操作が行われたことを画面へ通知する。画面側は未保存の確認を行い、同じ
   * `requestId` を付けて {@link IPC_CHANNEL.CloseResponse} で応答する。メインプロセスは応答を待ち、
   * 許可されたときだけ閉じる（`close-guard.ts`）。
   */
  CloseRequest: 'tmap:close-request',
  /**
   * 終了確認の通知を受け取ったことを示す応答。preload が、確認画面を出す前にすぐ返す。
   * 届かなければ、メインプロセスは画面が応答不能とみなし、OS の確認ダイアログで利用者に確認する。
   */
  CloseAck: 'tmap:close-ack',
  /** 閉じてよいかの答え（`{ requestId, allow }`）。`requestId` は、古い答えを捨てるために使う。 */
  CloseResponse: 'tmap:close-response',
  /**
   * 読み込んだファイルを、今の保存先にする。画面が読み込みを終えた後で、
   * {@link LoadResponse.commitToken} を渡して呼ぶ。
   *
   * 読んだだけでは保存先を変えない。変えると、不整合のある B を開いて修復をやめた後の
   * Ctrl+S が、B を A の中身で上書きする。
   */
  CommitLoadedPath: 'tmap:commit-loaded-path',
  /** アプリ全体の設定を読む。userData の `app-prefs.json` にあり、プロジェクトとは別のもの。 */
  ReadAppPrefs: 'tmap:read-app-prefs',
  /** アプリ側の設定を書き込む（部分更新）。書き込み後の設定全体を返す。 */
  WriteAppPrefs: 'tmap:write-app-prefs',
  /**
   * 今の保存先の世代の一覧。新しい順。{@link IPC_CHANNEL.OpenBackup} に渡す、一時的な
   * `id` を付ける。
   */
  ListBackups: 'tmap:list-backups',
  /**
   * 一覧で選んだ世代を開く。受け取るのは、一覧が最後に返した `id` だけ。パスは受け取らない。
   * 開いた世代は保存先にしない。
   */
  OpenBackup: 'tmap:open-backup',
  /**
   * 一覧の 1 行分の地物数を数える。全件数えると 100 世代で 4〜6 秒かかるため、一覧を表示した後で 1
   * 行ずつ呼ぶ。
   */
  CountBackupFeatures: 'tmap:count-backup-features',
  /**
   * 「バックアップから開く」操作が終わった（開いた、または中止した）ことを通知する。一覧に表示中の
   * 世代は、この通知まで保存時に削除しない。
   */
  EndBackupChoice: 'tmap:end-backup-choice',
  /** 現在の保存先の世代数だけを返す。ファイルは 1 つも開かず、`id` も割り当てない。 */
  CountBackups: 'tmap:count-backups',
  /**
   * 新規にした。前の保存先と、世代の一覧の元のファイルを忘れる。忘れないと、名前を付けて保存の
   * 既定の名前や世代の一覧が、前のファイルのものになる。
   */
  ForgetSaveTarget: 'tmap:forget-save-target',
} as const;

export type IpcChannel = (typeof IPC_CHANNEL)[keyof typeof IPC_CHANNEL];

/**
 * メインプロセスから画面への一方向のチャネル。応答する関数がないため、全チャネルに関数があるかの
 * 検査から除外する。
 */
export const MAIN_TO_RENDERER_CHANNELS: readonly IpcChannel[] = [
  IPC_CHANNEL.AutoSaveTick,
  IPC_CHANNEL.CloseRequest,
];

/** 保存する中身。JSON にできる manifest と、背景地図の画像。 */
export interface SaveRequest {
  /** 検証・シリアライズ済みの manifest 値。 */
  readonly manifest: Manifest;
  /** ベースマップ画像のバイト列（ZIP 内のベースマップ素材）。 */
  readonly baseMapImage: Uint8Array;
}

/** 保存（アトミック書き込み）の結果。失敗を明示できるよう判別共用体にしている。 */
export type SaveResponse =
  // `backupFailed` は、保存はできたがバックアップの世代を作れなかったとき（上書き前のコピーを含む）
  // だけ付く。
  | { readonly ok: true; readonly path: string; readonly backupFailed?: true }
  // 利用者が保存ダイアログを閉じた場合。エラーでも成功でもない。
  | { readonly ok: false; readonly reason: 'cancelled' }
  | { readonly ok: false; readonly reason: 'write-failed'; readonly message: string };

/**
 * 読み込みの結果。開けたら、検査済みの manifest と背景地図の画像。開けなければ、理由と日本語の
 * 文。
 */
export type LoadResponse =
  | {
      readonly ok: true;
      readonly path: string;
      readonly manifest: Manifest;
      readonly baseMapImage: Uint8Array;
      /**
       * 保存先として確定するときに返すトークン。画面は読み込みを終えたら
       * {@link TimeMapApi.commitLoadedPath} に渡す。なければ、画面は保存先を変更しない。
       */
      readonly commitToken?: string;
      /** 世代から開いたときだけ付く。`path` は世代そのもののパスなので、保存先にしてはならない。 */
      readonly restoredFrom?: RestoredFrom;
    }
  | { readonly ok: false; readonly reason: 'cancelled' }
  | {
      readonly ok: false;
      readonly reason: 'read-failed' | 'corrupt' | 'invalid';
      readonly message: string;
      // `invalid` の場合に含まれる、構造化された解析結果。
      readonly parse?: ParseResult;
      /** 開けなかったファイル。どのファイルか分からないとき（一覧から消えた世代など）は付かない。 */
      readonly file?: FailedFile;
    };

/** 背景地図の画像を選んだ結果。`cancelled` のほかは、理由を利用者に知らせる。 */
export type OpenImageResponse =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | {
      readonly ok: false;
      /** `too-large` は、上限（`MAX_BASE_MAP_IMAGE_BYTES`）を超えたので読まなかった。 */
      readonly reason: 'cancelled' | 'too-large' | 'read-failed';
    };

/** 開けなかったファイル。通知のメッセージで、名前と次の操作を示すために使う。 */
export interface FailedFile {
  /** ファイル名（パスではない）。世代を開こうとした場合は、元の保存ファイルの名前。 */
  readonly name: string;
  /** 開こうとしたのが世代（バックアップ）かどうか。 */
  readonly isBackup: boolean;
  /** 選び直さなくても、「バックアップから開く」の一覧にこのファイルの世代が表示されるかどうか。 */
  readonly backupsListed: boolean;
}

/**
 * 世代の一覧の 1 行。パスは渡さない。`id` は一覧を作るたびに付け直すので、前の一覧の
 * `id` は使えない。
 */
export interface BackupEntry {
  /** `OpenBackup` に渡す、一時的な id。 */
  readonly id: string;
  /** 保存した時刻（epoch ms、実時間）。 */
  readonly savedAtMs: number;
  /** ファイルの大きさ（バイト）。 */
  readonly byteSize: number;
  /**
   * 地物の数。読めなければ `null`（「—」と出す）。まだ数えていなければ項目が無い（「…」と出し、
   * 後から埋める）。前に数えた世代なら、最初から入る。
   */
  readonly featureCount?: number | null;
  /** 元の保存ファイルの名前（拡張子込み。例 `derle-world.gimoza`）。 */
  readonly sourceName: string;
}

/** `ListBackups` の引数。 */
export interface BackupListRequest {
  /**
   * 元のファイルを利用者に選ばせ、同じフォルダにある世代を出す。元のファイルが壊れて
   * 開けないときに使う。保存先は変えない。
   */
  readonly pickSource?: boolean;
}

/** `ListBackups` の結果。「世代が無い」と「どのファイルの世代を見ればよいか分からない」を分ける。 */
export type BackupListing =
  | { readonly basis: 'none' }
  | {
      readonly basis: 'file';
      /** 元の保存ファイルの名前（拡張子込み）。 */
      readonly sourceName: string;
      /** 新しい順。 */
      readonly entries: readonly BackupEntry[];
    };

/** `CountBackups` の結果。 */
export type BackupCount =
  | { readonly basis: 'none' }
  | { readonly basis: 'file'; readonly sourceName: string; readonly count: number };

/** どのファイルの、いつの世代か（{@link LoadResponse} の `restoredFrom`）。 */
export interface RestoredFrom {
  /** 元の保存ファイルの名前（拡張子込み）。 */
  readonly sourceName: string;
  /** その世代を保存した時刻（epoch ms）。 */
  readonly savedAtMs: number;
}

/** 自動保存の設定。アプリ全体の設定から作る。 */
export interface AutoSaveConfig {
  /** 自動保存の間隔（ミリ秒）。設定値に由来し、ここには固定値を持たない。 */
  readonly intervalMs: number;
  /** タイムスタンプ付きバックアップの世代数上限（設定値に由来）。 */
  readonly maxGenerations: number;
}

/**
 * 診断ログ 1 件。画面の側の `LogEntry`（`src/ui/discovery/log.ts`）と同じ形。ここからは
 * `ui` を読み込めないので書いてあり、形が合うことは `ui` の側の単体テストが確かめる。
 *
 * メインプロセスは、受け取った項目を選び直し、長さを切ってから書く。プロジェクトの中身は
 * 入れない。
 */
export interface DiagnosticLogRecord {
  /** 重要度（`'info' | 'warning' | 'error'`）。 */
  readonly level: string;
  readonly message: string;
  /** 記録時のシステム実時間（epoch ms）。 */
  readonly recordedAtMs: number;
  readonly context: DiagnosticLogRecordContext;
  /** 上限を超えて切り詰めた印。メインプロセスだけが付ける。画面から来たものは消す。 */
  readonly truncated?: true;
}

/** 診断ログに添える情報。 */
export interface DiagnosticLogRecordContext {
  /** 操作時点の作中時刻（現在時刻）の表示用文字列。 */
  readonly contextTime?: string;
  /** 操作内容の短い要約（アクション名など）。 */
  readonly summary?: string;
  /** 原因やスタックトレースの文字列（診断用、ある場合のみ）。 */
  readonly cause?: string;
}

/** 購読をやめる関数。 */
export type Unsubscribe = () => void;

/**
 * アプリ全体の設定。この PC のアプリに紐づき、プロジェクトには含まれない。userData の
 * `app-prefs.json` に置く。
 */
export interface AppPrefs {
  /** 初回起動のガイドを出すか（「今後表示しない」で false になる）。 */
  readonly showFirstRunGuide: boolean;
  /** 自動保存の間隔（分）。 */
  readonly autoSaveIntervalMinutes: number;
  /** 保存ファイルごとに残す世代の数。 */
  readonly backupGenerations: number;
  // 設定の「アプリ全体設定」の項目。範囲は、保存ファイルを読むときと同じ `settings-constraints` で
  // 決める。
  /** 共有頂点の吸着距離（px。0 で吸着しない）。 */
  readonly snapDistancePx: number;
  /** 1 秒に描く回数の上限（1〜60）。 */
  readonly renderFps: number;
  /** 全頂点マーカー表示上限（0 以上の整数）。 */
  readonly vertexMarkerCap: number;
  /** 元に戻す操作の履歴上限（1 以上の整数）。 */
  readonly undoStackSize: number;
  /** 重なり解決画面の使い方を出すか。 */
  readonly showConflictGuide: boolean;
  /** 面の名前を、土地の形に合わせて大きく描くか。偽なら、同じ大きさで土地の中央に描く。 */
  readonly fitNamesToArea: boolean;
  /** 右サイドバーの境界を動かして決めた「地物一覧」の高さ（px）。動かしていなければ null（既定の割合）。 */
  readonly sidebarListHeight: number | null;
}

/** 自動保存の間隔（分）の範囲（両端を含む）。設定の画面も使う。 */
export const AUTO_SAVE_INTERVAL_MINUTES_RANGE = { min: 1, max: 120 } as const;
/**
 * 残す世代の数の範囲（両端を含む）。いちばん新しい世代は、今のファイルと同じ中身なので、
 * 1 では前の状態が残らない。
 */
export const BACKUP_GENERATIONS_RANGE = { min: 2, max: 100 } as const;

/** 設定を書いた結果。書けなければ、メインプロセスも新しい値を使わない。 */
export type AppPrefsWriteResult =
  | { readonly ok: true; readonly prefs: AppPrefs }
  | {
      readonly ok: false;
      /** 今効いている値。設定のファイルを読めず、分からなければ null。 */
      readonly prefs: AppPrefs | null;
      /** 画面に出す理由（日本語）。 */
      readonly message: string;
    };

/** 設定のファイルが無いか、読めないときの値。 */
export const DEFAULT_APP_PREFS: AppPrefs = {
  showFirstRunGuide: true,
  autoSaveIntervalMinutes: 5,
  backupGenerations: 10,
  // 設定の画面の既定値。操作の履歴の数は `domain/command/history` の `DEFAULT_HISTORY_LIMIT` と同じ
  // （単体テストが確かめる）。
  snapDistancePx: 50,
  renderFps: 60,
  vertexMarkerCap: 2000,
  undoStackSize: 100,
  showConflictGuide: true,
  fitNamesToArea: true,
  sidebarListHeight: null,
};

export interface TimeMapApi {
  readonly save: (req: SaveRequest) => Promise<SaveResponse>;
  readonly saveAs: (req: SaveRequest) => Promise<SaveResponse>;
  readonly load: () => Promise<LoadResponse>;
  readonly loadDropped: (droppedPath: string) => Promise<LoadResponse>;
  /**
   * ドロップされたファイルの絶対パス。ディスク上のファイルでなければ空文字列。`File` はパスを
   * 持たないため、preload が `webUtils` で取得する。
   */
  readonly pathForDroppedFile: (file: File) => string;
  /**
   * 背景地図の画像（PNG・JPEG）を選ばせ、バイト列を返す。返せなければ
   * 理由（{@link OpenImageResponse}）。
   */
  readonly openImage: () => Promise<OpenImageResponse>;
  /** 自動保存の時刻を受け取る。画面はこれで保存する。 */
  readonly onAutoSaveTick: (listener: () => void) => Unsubscribe;
  /**
   * 閉じる問い合わせを受け取る。`runGuard()` の結果をメインプロセスへ返す。例外が発生した場合は
   * 閉じないと返す。
   */
  readonly onCloseRequest: (runGuard: () => Promise<boolean>) => Unsubscribe;
  /** 診断ログを 1 件書く。書けなくてもエラーにしない。 */
  readonly appendLog: (record: DiagnosticLogRecord) => Promise<void>;
  /**
   * 読み込んだファイルを、今の保存先にする。画面がプロジェクトを差し替えた後で、
   * {@link LoadResponse.commitToken} を渡して呼ぶ。
   *
   * 印が合い、読み込みと同じウィンドウから来たときだけ、保存先を変えて真を返す。偽なら、
   * 画面の側も保存先を取り下げる。そうしないと、画面だけが新しいファイルを保存先と思い込む。
   */
  readonly commitLoadedPath: (token: string) => Promise<boolean>;
  /** アプリ全体の設定を読む。読めなければ {@link DEFAULT_APP_PREFS}。 */
  readonly readAppPrefs: () => Promise<AppPrefs>;
  /** アプリ全体の設定の一部を変える。書けなければ、値は変わらない。 */
  readonly writeAppPrefs: (patch: Partial<AppPrefs>) => Promise<AppPrefsWriteResult>;
  /**
   * 世代を新しい順に返す。元のファイルは、今の保存先・世代から開いた元のファイル・開けなかった
   * ファイルの順で決める。決められなければ `basis: 'none'`。`pickSource` が真なら、
   * 利用者に選ばせる。前の id は使えなくなる。
   */
  readonly listBackups: (request?: BackupListRequest) => Promise<BackupListing>;
  /**
   * {@link listBackups} が最後に返した id の世代を開く。ほかの id は断る（`read-failed`）。
   * 保存先にはしない。
   */
  readonly openBackup: (id: string) => Promise<LoadResponse>;
  /** 一覧の 1 行に含まれる地物数を返す。読めない場合は null を返す。 */
  readonly countBackupFeatures: (id: string) => Promise<number | null>;
  /** 「バックアップから開く」が終わった。一覧に出ていた世代を、また消せるようにする。 */
  readonly endBackupChoice: () => Promise<void>;
  /** 現在の保存先の世代数だけを返す。ファイルの中身は読まず、設定の「いまの世代の数」に使う。 */
  readonly countBackups: () => Promise<BackupCount>;
  /** 新規状態にしたことを伝える。メインプロセスは保存先と、世代の一覧の基準を破棄する。 */
  readonly forgetSaveTarget: () => Promise<void>;
}

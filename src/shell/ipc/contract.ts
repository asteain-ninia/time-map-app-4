// U15 で定義する型付き IPC 契約である。Electron のプロセス境界をまたぐすべてのチャネル名、引数型、
// 戻り値型の単一の真実源である（開発ガイド §5.33）。レンダラー（呼び出し側）、
// プリロード（公開側）、メインプロセス（受信側）のすべてがこのモジュールを参照し、
// 文字列の偶発的な一致に依存しないようにする。
//
// 層は shell である。純粋な型と定数のモジュールであり、参照するのはドメイン層の永続化の型（転送する
// 解析済み manifest の形状）だけである。Electron や `fs`/IO モジュールを一切インポートしないため、
// レンダラーに Node を持ち込まずにレンダラー側とメインプロセス側の両方から参照できる。
//
// 教訓 5.33 を適用している。チャネル名の変更は 1 か所の修正で完結する。
// チャネル文字列を記述するのは以下の定数マップだけであり、プリロードとメインプロセスはこれを
// 読み取る。片側だけで名前がずれた場合、`src/shell/main/ipc-handlers.test.ts` と
// `src/shell/preload/preload.test.ts` の両テストが失敗する（受け入れ基準 4）。

import type { ParseResult } from '../../domain/persistence/boundary';
import type { Manifest } from '../../domain/persistence/schema';

// --- チャネル名（文字列を書くのはここだけ） ---------------------------------
//
// Electron 本体の内部チャネルと衝突しないよう、`tmap:` プレフィックスを付ける。
// プリロードがこれらをラップするため、レンダラーからこれらの文字列は直接見えない。
export const IPC_CHANNEL = {
  /**
   * 現在のパスへ保存する（Ctrl+S 相当）。パスが未設定の場合、メインプロセスがダイアログを
   * 開くことがある。
   */
  Save: 'tmap:save',
  /**
   * 名前を付けて保存する。メインプロセスが保存ダイアログを開き、新しいパスを選択させる（FR-105）。
   */
  SaveAs: 'tmap:save-as',
  /**
   * ファイルを読み込む。メインプロセスが開くダイアログを表示し、ファイルを読み込んで Zod で検証する
   * （FR-105）。
   */
  Load: 'tmap:load',
  /**
   * ドラッグ＆ドロップで読み込む。レンダラーがドロップされた絶対パスをメインプロセスへ渡す
   * （FR-105）。
   */
  LoadDropped: 'tmap:load-dropped',
  /**
   * FR-04 ベースマップ差し替え。メインプロセスが画像選択ダイアログ（PNG / JPEG）を開き、
   * 選択されたファイルを読み込んで生のバイト列を返す。レンダラーはバイト列を検証して適用する
   * （画像のみを差し替え、投影と範囲は維持する）。大きすぎる画像と読めない画像は、理由を返して
   * レンダラーが知らせる（B929）。ダイアログの起動はメインプロセス側が担い（spec §やること:
   * ダイアログ起動はメイン側）、レンダラーは `fs` に触れない（FR-02 サンドボックス）。
   */
  OpenImage: 'tmap:open-image',
  /**
   * メインプロセスからレンダラーへの一方向イベントで、自動保存のスケジューラが発火したことを
   * 通知する。レンダラーはこれを受けて `save` を実行する（最新の manifest とアセットのバイト列は
   * レンダラーが所有しているため）。これにより、自動保存も手動保存と同じアトミックな保存経路を通る
   * （FR-108 / 受け入れ基準 3）。他のチャネルとは異なり、`invoke` の往復ではなく `send`/`on`
   * イベントだが、送信側（メインプロセス）とプリロードの購読側が偶然の文字列一致に依存しないよう、
   * チャネル名はここだけで定義する。
   */
  AutoSaveTick: 'tmap:auto-save-tick',
  /**
   * レンダラーからメインプロセスへの診断ログ追記（FR-117 / FR-02）。
   * レンダラーの {@link DiagnosticLogger} シンクがこれを呼び出し、アプリの userData 配下のローカル
   * JSONL ファイルへ 1 件のログを永続化する。ベストエフォートで動作する。
   * メインプロセスは書き込み失敗時もエラーを投げずに完了させ、レンダラーのシンクも拒否を無視して
   * ログ出力処理自体がクラッシュしないようにする（log.ts の LogSink 契約）。
   * 外部への送信は一切行わず、メインプロセスはローカルディスクにのみ書き込む（FR-02 オフライン・
   * ローカルのみ）。
   */
  AppendLog: 'tmap:append-log',
  /**
   * FR-107 close ブリッジ。メインプロセスからレンダラーへの一方向イベントである。
   * ウィンドウの close 要求（× / Alt+F4 / タスクバー / OS シャットダウン）が届いたことを通知する。
   * レンダラーは未保存確認ガード（quitGuard）を実行し、その判定結果を同じ `requestId` を付けて
   * {@link IPC_CHANNEL.CloseResponse} で返す。メインプロセスは preventDefault して応答を待ち、
   * 許可されたときだけ 1 回限りで再 close する（close-guard.ts）。
   * `AutoSaveTick` と同じ `send`/`on` の一方向イベントであるため、`ipcMain.handle` による受信側は
   * 持たない。
   */
  CloseRequest: 'tmap:close-request',
  /**
   * FR-107 close ブリッジ。レンダラーからメインプロセスへ送る、1 件の close 要求に対する受領 ACK
   * （{@link CloseAckPayload}）である。プリロードは CloseRequest を受け取った時点で、
   * 判定より前に同期的にこれを送信する。ACK が届くことが、生存している購読者が存在することの
   * 証拠になる。メインプロセスは短い ACK タイムアウトで購読者不在を検出し、その場合はネイティブの
   * 確認ダイアログで利用者に尋ねる。自動では閉じない（close-guard.ts の ADR: 片方向の
   * rendererLoaded ラッチによる fail-OPEN と fail-CLOSED の両方の問題を解消する仕組み）。
   */
  CloseAck: 'tmap:close-ack',
  /**
   * FR-107 close ブリッジ。レンダラーからメインプロセスへ送る、1 件の close 要求に対する判定結果
   * （{@link CloseVerdict}）である。`invoke` の戻り値は受領確認のみで、判定そのものはペイロードに
   * 含まれる。
   */
  CloseResponse: 'tmap:close-response',
  /**
   * UC1 round-2 の保存先パス遅延昇格。レンダラーからメインプロセスへの `invoke` である。
   * 読み込みが実際にドメインへ反映された確定時点（reflectProject 成功後）で、
   * レンダラーはその読み込みの {@link LoadResponse.commitToken} を返し、この読み込み先を現在の保存
   * 先へ昇格してよいことを通知する。メインプロセスはファイル読み取り成功だけでは `currentPath` を
   * 更新せず、保留中のトークンと一致したときだけ昇格する（FR-107 の ACK 分離と同じ考え方）。
   * これにより、「A を開く → 不整合な B を開く → 修復中止 → Ctrl+S」の操作で、
   * 開くのを拒否した B.gimoza を A の内容で上書き破壊する経路を防ぐ（読み取り成功時の即時昇格を
   * 廃止した）。
   */
  CommitLoadedPath: 'tmap:commit-loaded-path',
  /**
   * アプリ側の設定を読む（増分 6 の手直し。司令塔の決定 (2)、2026-09-07）。
   *
   * 初回起動ガイドの「今後表示しない」がプロジェクトファイルにしか保存されていなかったため、
   * チェックを入れても次の起動時に再表示されていた（未保存のプロジェクトには保存先が無いため）。
   * この 2 本のチャネルは userData 内の小さな JSON ファイル 1 つを読み書きするだけの機能であり、
   * プロジェクトの内容とは無関係である（FR-02 のとおり保存先はローカルの userData のみ）。
   */
  ReadAppPrefs: 'tmap:read-app-prefs',
  /** アプリ側の設定を書き込む（部分更新）。書き込み後の設定全体を返す。 */
  WriteAppPrefs: 'tmap:write-app-prefs',
  /**
   * 現在の保存先のバックアップ世代を一覧取得する（増分 8D。設計書 §E.1 の V14）。
   *
   * 世代（`<名前>.bak.<時刻>-<連番>`）は保存のたびに作られていたが、レンダラーから一覧取得や復元を
   * 行う手段が無かった。メインプロセスが保存先の同じディレクトリを読み取り、新しい順に返す。
   * 返す各項目には一時的な `id` を割り当て、`OpenBackup` はその `id` のみを受け付ける。
   */
  ListBackups: 'tmap:list-backups',
  /**
   * 一覧で選択した世代を開く（増分 8D）。引数は `ListBackups` が直前に返した `id` だけを
   * 受け付ける。任意のパスは受け取らない。メインプロセスが `id` とパスの対応表を保持し、
   * 表に無い `id` は拒否する。開いたファイルは現在の保存先にならないため、次の保存は必ず「名前を
   * 付けて保存」になる。
   */
  OpenBackup: 'tmap:open-backup',
  /**
   * 一覧の 1 行について地物数を数える（増分 8D の手直し）。
   * 一覧そのものは中身を読まずにすぐ返し、地物数は一覧画面を表示したあとで 1 行ずつ埋める（100
   * 世代で 4〜6 秒かかり、一覧画面が表示されなかったため）。
   * 引数は `ListBackups` が返した `id` だけを受け付ける。
   */
  CountBackupFeatures: 'tmap:count-backup-features',
  /**
   * 「バックアップから開く」の 1 回分の操作が終了したことをメインプロセスへ通知する（増分 8D の
   * 手直し）。一覧に表示している世代は、その間だけ保存時の削除対象から外している（確認ダイアログの
   * 「保存」が、選択した世代を消さないようにするため）。キャンセルした場合と開き終えた場合の両方で
   * 呼び出す。
   */
  EndBackupChoice: 'tmap:end-backup-choice',
  /**
   * 現在の保存先の世代数だけを返す（増分 8D の手直し。設定画面の「いまの世代の数」用）。
   * ファイルは 1 つも開かず、`id` も割り当てない。
   */
  CountBackups: 'tmap:count-backups',
  /**
   * 新規プロジェクトにしたことをメインプロセスへ通知する（増分 8D の手直し）。
   * メインプロセスは保存先、世代から復元した元のファイル、一覧の基準候補を破棄する。
   * これが無いと、新規作成後の「名前を付けて保存」の既定値に前のファイル名が残り、
   * 一覧や世代数も前のファイルのものを表示してしまう。
   */
  ForgetSaveTarget: 'tmap:forget-save-target',
} as const;

export type IpcChannel = (typeof IPC_CHANNEL)[keyof typeof IPC_CHANNEL];

/**
 * メインプロセスからレンダラーへの一方向イベント用チャネル（`webContents.send` /
 * `ipcRenderer.on`）。`invoke` の往復ではないため、受信側の `ipcMain.handle` を持たない。
 * 受信側の「契約の全チャネルにハンドラがあるか」のテストは、この一覧を除外して比較する（教訓 5.33:
 * 除外リストをテストに直書きせず、契約の 1 か所で宣言する）。
 */
export const MAIN_TO_RENDERER_CHANNELS: readonly IpcChannel[] = [
  IPC_CHANNEL.AutoSaveTick,
  IPC_CHANNEL.CloseRequest,
];

// --- 送受信する値の型 -------------------------------------------------------

/**
 * 保存要求には、U14 の `serialize` が直列化した、そのまま JSON にできる manifest と、
 * `.gimoza` ZIP に埋め込むベースマップ画像が含まれる。添付画像は含まれない。
 * FR-98 の改定（2026-11-03）により、地物の資料本文は本アプリの外が正本となり、
 * 本アプリは複製も保持もしない。レンダラーは `fs` に触れず、この型付きチャネル経由でバイト列を
 * 送り、メインプロセスがアトミック書き込みを行う。
 */
export interface SaveRequest {
  /** 検証・シリアライズ済みの manifest 値（FR-103 / FR-104）。 */
  readonly manifest: Manifest;
  /** ベースマップ画像のバイト列（ZIP 内のベースマップ素材）。 */
  readonly baseMapImage: Uint8Array;
}

/** 保存（アトミック書き込み）の結果。失敗を明示できるよう判別共用体にしている。 */
export type SaveResponse =
  // `backupFailed` は保存には成功したがバックアップ世代を作成できなかった場合に付く（B612）。バックアップの無い
  // ファイルへ上書きする前の複製（B889）に失敗した場合も含む。
  // 作成に成功した場合は付かない。
  | { readonly ok: true; readonly path: string; readonly backupFailed?: true }
  // 利用者が保存ダイアログを閉じた場合。エラーでも成功でもない。
  | { readonly ok: false; readonly reason: 'cancelled' }
  | { readonly ok: false; readonly reason: 'write-failed'; readonly message: string };

/**
 * 読み込みの結果。成功時は解析済み（Zod 検証済み、FR-104/116）の manifest と展開したベースマップ
 * 画像を含む。失敗時は理由と日本語メッセージを含む（拒否理由は通知と戻り値の両方で返す。
 * 教訓 5.26）。
 */
export type LoadResponse =
  | {
      readonly ok: true;
      readonly path: string;
      readonly manifest: Manifest;
      readonly baseMapImage: Uint8Array;
      /**
       * UC1 round-2 の保存先パス遅延昇格用トークン。メインプロセスが読み取り成功ごとに不透明な
       * トークンを発行する。メインプロセスは読み取り時に保存先を昇格せず、`{ token, path }` を
       * 保留する。レンダラーは確定時点（reflectProject 成功）で {@link TimeMapApi.commitLoadedPath}
       * を通じてこのトークンを返し、実際にドメインへ反映された読み込みに対してのみメインプロセスが
       * `currentPath` を `path` へ昇格させる。テストやフィクスチャでの `LoadResponse` 構築を
       * 壊さないよう省略可能にしてある。省略時はレンダラーが確定処理をスキップし、
       * 安全側として以前の保存先を維持する。
       */
      readonly commitToken?: string;
      /**
       * 世代から開いたときだけ付く（増分 8D）。どのファイルのいつの世代かを画面に表示するための
       * 情報であり、このとき `path` は世代そのもののパスである。
       * レンダラーはこれを保存先にしてはならない。アプリバーには「〈元の名前〉（…の世代から復旧・
       * 保存先は未確定）」と表示し、次の保存は「名前を付けて保存」にする。
       */
      readonly restoredFrom?: RestoredFrom;
    }
  | { readonly ok: false; readonly reason: 'cancelled' }
  | {
      readonly ok: false;
      readonly reason: 'read-failed' | 'corrupt' | 'invalid';
      readonly message: string;
      // `invalid` の場合に含まれる、構造化された解析結果（FR-104）。
      readonly parse?: ParseResult;
      /**
       * 開けなかったファイル（B596）。一覧から消えた世代など、読むファイルが特定できない拒否には
       * 付かない。
       */
      readonly file?: FailedFile;
    };

/** ベースマップの画像を選んだ結果（FR-04）。`cancelled` 以外は、理由を利用者に知らせる（FR-115）。 */
export type OpenImageResponse =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | {
      readonly ok: false;
      /** `too-large` は、画像の容量の上限（`MAX_BASE_MAP_IMAGE_BYTES`）を超えていて読まなかった。 */
      readonly reason: 'cancelled' | 'too-large' | 'read-failed';
    };

/**
 * 開けなかったファイルの詳細情報（{@link LoadResponse} の `file`）。
 * エラー文にファイル名と次の操作を示すために使う。
 */
export interface FailedFile {
  /** ファイル名（パスではない）。世代を開こうとした場合は、元の保存ファイルの名前。 */
  readonly name: string;
  /** 開こうとしたのが世代（バックアップ）かどうか。 */
  readonly isBackup: boolean;
  /** 選び直さなくても、「バックアップから開く」の一覧にこのファイルの世代が表示されるかどうか。 */
  readonly backupsListed: boolean;
}

/**
 * 世代一覧の 1 行（増分 8D。設計書 §E.1 の V14 の型）。
 *
 * パスは含めない。レンダラーが持つのは開くための `id` だけである。
 * メインプロセスは一覧を作成するたびに `id` を振り直すため、前の一覧の `id` は次の一覧を作成した
 * 時点で使用できなくなる。
 */
export interface BackupEntry {
  /** `OpenBackup` に渡す一時的な識別子。 */
  readonly id: string;
  /** 保存した時刻（epoch ms、実時間）。 */
  readonly savedAtMs: number;
  /** ファイルの大きさ（バイト）。 */
  readonly byteSize: number;
  /**
   * 地物の数。中身が読めなかった世代は `null`（画面には「—」を表示する）。
   * まだ数えていない世代はプロパティ自体が存在しない（画面には「…」を表示し、
   * `CountBackupFeatures` で後から埋める）。過去に数えた世代でパス・大きさ・更新時刻が同じ場合は、
   * キャッシュされた数が最初から入る。
   */
  readonly featureCount?: number | null;
  /** 元の保存ファイルの名前（拡張子込み。例 `derle-world.gimoza`）。 */
  readonly sourceName: string;
}

/**
 * `ListBackups` のリクエスト引数（増分 8D の手直し）。パスは含めない。
 * ファイルを選ぶのはメインプロセスのダイアログであり、レンダラーはどのファイルかを知らない。
 */
export interface BackupListRequest {
  /**
   * メインプロセスの「開く」ダイアログで利用者に元のファイルを選ばせ、同じディレクトリにある世代を
   * 一覧する。元のファイルが壊れて開けないときの入口である（保存先は変更しない）。
   */
  readonly pickSource?: boolean;
}

/**
 * `ListBackups` の戻り値（増分 8D の手直し）。「世代が 0 個」と「どのファイルの世代を見ればよいか
 * 分からない」を区別する。後者の場合に「戻せる世代はまだありません」と表示するのは事実に
 * 反するためである。
 */
export type BackupListing =
  | { readonly basis: 'none' }
  | {
      readonly basis: 'file';
      /** 元の保存ファイルの名前（拡張子込み）。 */
      readonly sourceName: string;
      /** 新しい順。 */
      readonly entries: readonly BackupEntry[];
    };

/** `CountBackups` の戻り値（増分 8D の手直し）。 */
export type BackupCount =
  | { readonly basis: 'none' }
  | { readonly basis: 'file'; readonly sourceName: string; readonly count: number };

/**
 * 世代から開いたときの「どのファイルのいつの世代か」の情報（{@link LoadResponse} の
 * `restoredFrom`）。
 */
export interface RestoredFrom {
  /** 元の保存ファイルの名前（拡張子込み）。 */
  readonly sourceName: string;
  /** その世代を保存した時刻（epoch ms）。 */
  readonly savedAtMs: number;
}

/** メインプロセスが自動保存に適用する設定（FR-108）。アプリ側の設定ファイルの値から作る。 */
export interface AutoSaveConfig {
  /** 自動保存の間隔（ミリ秒）。設定値に由来し、ここには固定値を持たない。 */
  readonly intervalMs: number;
  /** タイムスタンプ付きバックアップの世代数上限（設定値に由来）。 */
  readonly maxGenerations: number;
}

/**
 * ローカルファイル永続化のためメインプロセスへ転送する、診断ログ 1 件分のデータ（FR-117）。
 * 構造的にはレンダラーの `LogEntry`（`src/ui/discovery/log.ts`）と一致する。
 * この契約は shell 層にあるため ui 層の型をインポートできず（`import/no-restricted-paths`）、
 * JSON 安全なプレーンオブジェクトとしてここに再定義している。
 * `LogEntry` はこの型へ代入可能であり、ui 側のテストがコンパイル時にその代入可能性を検証している
 * （教訓 5.33）。`level` は文字列として転送する（レベルの意味付けは ui 側が担う）。
 * メインプロセスは受け取った値を信用せず、既知フィールドの抽出・文字列変換・長さ制限を行って再正規
 * 化してから 1 行の JSONL として書き込む（diagnostic-log.ts）。
 * 含めるのは機密性のない要約のみで、プロジェクトの内容は含めない（FR-02 / FR-117）。
 */
export interface DiagnosticLogRecord {
  /** 重要度（ui 側では `'info' | 'warning' | 'error'`）。 */
  readonly level: string;
  readonly message: string;
  /** 記録時のシステム実時間（epoch ms）。 */
  readonly recordedAtMs: number;
  readonly context: DiagnosticLogRecordContext;
  /**
   * 1 行あたりまたは 1 ファイルあたりのバイト上限に収めるためエントリを切り詰めたときに、
   * メインプロセスのみが設定する（diagnostic-log.ts）。レンダラーから渡されることはなく、
   * メインプロセスの正規化処理で受信データから除去される。
   * そのため、保存されたファイルにこのプロパティがあれば、メインプロセスが切り詰めたことを確実に
   * 示せる。
   */
  readonly truncated?: true;
}

/** {@link DiagnosticLogRecord} とともに記録される、機密性のないコンテキスト情報。 */
export interface DiagnosticLogRecordContext {
  /** 操作時点の作中時刻（現在時刻）の表示用文字列。 */
  readonly contextTime?: string;
  /** 操作内容の短い要約（アクション名など）。 */
  readonly summary?: string;
  /** 原因やスタックトレースの文字列（診断用、ある場合のみ）。 */
  readonly cause?: string;
}

/**
 * FR-107 close ブリッジ。1 件の close 要求に対するレンダラーの判定結果。
 * `requestId` はメインプロセスが発行した要求 ID をそのまま返す（タイムアウト後に遅れて届いた失効
 * 済みの応答などを、メインプロセス側で確実に破棄するため）。
 * `allow: true` のときだけウィンドウを閉じる。
 */
export interface CloseVerdict {
  readonly requestId: string;
  /** `true` なら閉じてよい（未保存確認を通過）。`false` なら閉じない。 */
  readonly allow: boolean;
}

/**
 * FR-107 close ブリッジ。close 要求に対する受領 ACK。判定（`allow`）は持たず、
 * 生存している購読者が存在することだけを、判定が出る前にメインプロセスへ即座に伝える
 * （close-guard.ts の購読者不在検出）。`requestId` はメインプロセスが発行した要求 ID をそのまま
 * 返す。
 */
export interface CloseAckPayload {
  readonly requestId: string;
}

/**
 * {@link IPC_CHANNEL.CloseResponse} と {@link IPC_CHANNEL.CloseAck} の受領確認。
 * 判定や受領そのものはペイロード側にあり、`invoke` の戻り値はメインプロセスが受け取ったことだけを
 * 表す。
 */
export type CloseResponseAck = { readonly ok: true };

/**
 * 一方向イベント購読の解除用ハンドル。呼び出すとリスナが解除され、レンダラー側で
 * クリーンアップできる（アンマウント時など）。
 */
export type Unsubscribe = () => void;

/**
 * `contextBridge` を通じてレンダラーへ公開する型付き API 全体。
 * このインターフェースはプリロード公開テストが検証する契約である（受け入れ基準 4）。
 * プリロードのオブジェクトは構造的に `TimeMapApi` を満たす必要があり、メインプロセスはすべての
 * チャネルにハンドラを登録しなければならない。「名前を付けて保存」はパス引数を取らず、
 * ダイアログはメインプロセスが管理する（spec §やること: ダイアログ起動はメイン側）。
 */
/**
 * アプリ側の設定。プロジェクトではなく、この PC のこのアプリに属する設定値であり、
 * userData の `app-prefs.json` 1 ファイルに保存する。項目を増やすときはここに追記する。
 */
export interface AppPrefs {
  /** 初回起動のガイドを出すか（「今後表示しない」で false になる）。 */
  readonly showFirstRunGuide: boolean;
  /**
   * 自動保存の間隔（分）。増分 8D（設計書 G-5 / FR-108、V12 の④）。
   * アプリ全体の設定であるため、保存ファイルではなくここに置く（どのプロジェクトを開いても同じ
   * 間隔になる）。
   */
  readonly autoSaveIntervalMinutes: number;
  /** 保存ファイルごとに残す世代の数（増分 8D。FR-108）。 */
  readonly backupGenerations: number;
  // --- 設定の「アプリ全体設定」のタブ（バグ狩り 2026-11-08-3 の 1-3） ---------
  //
  // 以前はプロジェクトファイル（`manifest.json` の `ui.app`）に入っていたため、
  // 新規作成・別ファイルの読み込み・再起動で通知なしに既定値へ戻り、変更しただけでプロジェクトに未
  // 保存マークが付いていた。画面の説明（「どのプロジェクトでも共通」）と要件（FR-110「アプリ全体に
  // 適用される設定」）に従い、ここへ移動した。範囲の規則は保存ファイルの読み込みと同じ
  // `settings-constraints` を使う。
  /** 共有頂点の吸着距離（px、FR-110。0 で吸着しない）。 */
  readonly snapDistancePx: number;
  /** 描画更新頻度（FPS。FR-110。1〜60）。 */
  readonly renderFps: number;
  /** 全頂点マーカー表示上限（FR-110。0 以上の整数）。 */
  readonly vertexMarkerCap: number;
  /** 元に戻す操作の履歴上限（FR-74。1 以上の整数）。 */
  readonly undoStackSize: number;
  /** 重なり解決画面の使い方を出すか（FR-118）。 */
  readonly showConflictGuide: boolean;
  /** 面情報の名前を、土地の形に合わせて大きく描くか（FR-86 / FR-110）。偽なら、同じ大きさで土地のまん中に描く。 */
  readonly fitNamesToArea: boolean;
}

/**
 * 自動保存の間隔（分）の範囲（両端を含む）。メインプロセスの読み込み処理と設定画面がこの同じ値を
 * 参照する。
 */
export const AUTO_SAVE_INTERVAL_MINUTES_RANGE = { min: 1, max: 120 } as const;
/**
 * 残す世代数の範囲（両端を含む）。下限は 2 である（増分 8D の手直し）。
 * 世代は保存後に本体をコピーするため、最新の世代は常に現在のファイルのコピーになり、
 * それより前の状態は世代数 − 1 個しか残らない。下限を 1 にすると、保存時にファイルが壊れた場合に
 * 復元先が 1 つも無くなる。
 */
export const BACKUP_GENERATIONS_RANGE = { min: 2, max: 100 } as const;

/**
 * アプリ側の設定を書き込んだ結果（増分 8D の手直し）。書き込みの成否を返す。
 * 以前は失敗しても現在の値を返していたため、画面には「適用しました」と表示され、
 * 再起動すると既定値に戻って次の保存で世代がまとめて消えていた。
 * 書き込みに失敗した場合、メインプロセスも新しい値を適用しない。
 */
export type AppPrefsWriteResult =
  | { readonly ok: true; readonly prefs: AppPrefs }
  | {
      readonly ok: false;
      /** 現在ディスクに保存され、有効になっている値。設定ファイルを読めず、分からなければ null。 */
      readonly prefs: AppPrefs | null;
      /** 画面に出す理由（日本語）。 */
      readonly message: string;
    };

/**
 * 設定ファイルが読めなかったときやまだ存在しないときの既定値（ガイドを表示・5 分ごと・10 世代）。
 * 5 分と 10 世代は FR-108 の既定値であり、`io/autosave.ts` および `io/backup.ts` の既定値と一致する
 * （app-prefs.test.ts が照合する）。
 */
export const DEFAULT_APP_PREFS: AppPrefs = {
  showFirstRunGuide: true,
  autoSaveIntervalMinutes: 5,
  backupGenerations: 10,
  // FR-110 の既定値（吸着 50px・60 FPS）、頂点マーカーの表示上限 2000、FR-74 の 100 操作
  // （`domain/command/history` の `DEFAULT_HISTORY_LIMIT` と一致。
  // ui の settings.test が照合する）。
  snapDistancePx: 50,
  renderFps: 60,
  vertexMarkerCap: 2000,
  undoStackSize: 100,
  showConflictGuide: true,
  fitNamesToArea: true,
};

export interface TimeMapApi {
  readonly save: (req: SaveRequest) => Promise<SaveResponse>;
  readonly saveAs: (req: SaveRequest) => Promise<SaveResponse>;
  readonly load: () => Promise<LoadResponse>;
  readonly loadDropped: (droppedPath: string) => Promise<LoadResponse>;
  /**
   * ドロップされたファイルの絶対パス（FR-105）。ディスク上のファイルでなければ空文字を返す。
   * レンダラーの `File` はパスを持たないため、プリロードの `webUtils` で得る。
   */
  readonly pathForDroppedFile: (file: File) => string;
  /**
   * FR-04。ネイティブの画像選択ダイアログ（PNG / JPEG）を開き、選択されたファイルを読み込んでベース
   * マップ差し替え用の生のバイト列を返す。返さないときは理由（{@link OpenImageResponse}）を返す。ダイアログと `fs` 読み込みはメインプロセスが担い、
   * レンダラーはバイト列だけを受け取る（FR-02）。
   */
  readonly openImage: () => Promise<OpenImageResponse>;
  /**
   * メインプロセスからレンダラーへの一方向の自動保存通知を購読する。
   * レンダラーはこれを `save` の実行に接続し、FR-108 の自動保存ループを完結させる
   * （受け入れ基準 3）。リスナを解除する {@link Unsubscribe} を返す。
   * contextIsolation と sandbox が有効な環境ではレンダラーが `ipcRenderer.on` に直接
   * 触れられないため、この型付きラッパーが通知を受け取る唯一の手段である。
   */
  readonly onAutoSaveTick: (listener: () => void) => Unsubscribe;
  /**
   * FR-107 終了確認ガードの起動経路。メインプロセスが close を preventDefault したうえでこの
   * イベントを送るため、レンダラーは `runGuard()`（未保存確認の 3 択ガード）を実行し、
   * その結果をプリロードが {@link IPC_CHANNEL.CloseResponse} でメインプロセスへ返す。
   * `runGuard` が reject または throw した場合も、プリロードは `false`（閉じない）を返す。
   * 例外によって閉じる方向へ倒さない（fail-closed）。戻り値の {@link Unsubscribe} でリスナを
   * 解除し、アンマウント時の多重購読を防ぐ。
   */
  readonly onCloseRequest: (runGuard: () => Promise<boolean>) => Unsubscribe;
  /**
   * ローカルの JSONL ファイルへ診断ログを 1 件追記する（FR-117 / FR-02）。
   * レンダラーでは {@link DiagnosticLogger} のシンクとして接続する。
   * ベストエフォートで動作し、書き込みに失敗しても返される Promise は resolve する（メイン
   * プロセスがエラーを無視する）。さらにレンダラー側のシンクでも拒否を無視するため、
   * ログ出力処理がクラッシュすることはない。外部へは一切送信せず、ローカルの userData のみに
   * 書き込む。
   */
  readonly appendLog: (record: DiagnosticLogRecord) => Promise<void>;
  /**
   * UC1 round-2 の保存宛先の遅延昇格として、読み込んだファイルを現在の保存先に確定する。
   * レンダラーの読み込み確定地点である reflectProject 成功（ドメイン確定）から、
   * 読み込み時に得た {@link LoadResponse.commitToken} を渡して呼び出す。
   * 読み込んだアセットのバイト列を有効化するのも同じ地点である。
   * メインプロセスは、トークンが保留中のエントリと一致し、かつ読み込みを開始したのと同じ
   * ウィンドウから送られた場合（所見3）に限り、`currentPath` を一時保持したパスへ昇格する。
   * これにより、FR-106 の修復ダイアログで中止された読み込みや、ドメインに到達しなかった読み込みでは
   * 保存先が移動しない。ベストエフォートで完了を待たずに呼び出す設計である。
   * 直後の通常保存は別の操作であり、IPC の送信順序によってメインプロセスはこの確定を先に受け取る。
   *
   * 戻り値は保存先を移したかどうかを表す真偽値である（B206）。
   * トークンの不一致、別のウィンドウからの送信、信頼できない送信元などにより照合に失敗した場合、
   * メインプロセスは保存先を変更せず false を返す。レンダラーは false を失敗と同様に扱い、
   * 保存先を取り下げる。メインプロセスが前のファイルを指したまま、レンダラーだけが新しいファイルを
   * 保存先と誤認するのを防ぐためである。
   */
  readonly commitLoadedPath: (token: string) => Promise<boolean>;
  /**
   * アプリ側の設定を読む（決定 (2)）。読めない場合は例外にせず {@link DEFAULT_APP_PREFS} を返す。
   * 初回はまだファイルが存在しないためである。
   */
  readonly readAppPrefs: () => Promise<AppPrefs>;
  /**
   * アプリ側の設定を部分更新する。例外にはしないが、書き込みに成功したかどうかを返す（増分 8D の
   * 手直し）。書き込めなかった場合、値は反映しない。
   */
  readonly writeAppPrefs: (patch: Partial<AppPrefs>) => Promise<AppPrefsWriteResult>;
  /**
   * 世代を新しい順に返す（増分 8D）。どのファイルの世代を対象にするかは、メインプロセスが「現在の
   * 保存先」「世代から戻した元のファイル」「開こうとして開けなかったファイル」の順で決める。
   * 対象を決められない場合は `basis: 'none'` を返す。`pickSource` が真のときは、
   * メインプロセスのダイアログで利用者に元のファイルを選ばせる。
   * 前に受け取った id はこの呼び出しで無効になる。
   */
  readonly listBackups: (request?: BackupListRequest) => Promise<BackupListing>;
  /**
   * {@link listBackups} が直前に返した id の世代を開く（増分 8D）。
   * それ以外の id は拒否され、`ok: false` / `read-failed` を返す。開いた結果は保存先にしない。
   */
  readonly openBackup: (id: string) => Promise<LoadResponse>;
  /** 一覧の 1 行に含まれる地物数を返す（増分 8D の手直し）。読めない場合は null を返す。 */
  readonly countBackupFeatures: (id: string) => Promise<number | null>;
  /**
   * 「バックアップから開く」の 1 回の操作が終わったことを通知する。
   * 一覧に表示していた世代を間引きの対象外にするのをやめる。
   */
  readonly endBackupChoice: () => Promise<void>;
  /** 現在の保存先の世代数だけを返す。ファイルの中身は読まず、設定の「いまの世代の数」に使う。 */
  readonly countBackups: () => Promise<BackupCount>;
  /** 新規状態にしたことを伝える。メインプロセスは保存先と、世代の一覧の基準を破棄する。 */
  readonly forgetSaveTarget: () => Promise<void>;
}

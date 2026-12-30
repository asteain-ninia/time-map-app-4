// U41: 診断ログのファイル出力先（FR-117 / FR-02、shell 層）。
// レンダラーの {@link DiagnosticLogger} が受け取ったエラーやセッションの記録を、
// ローカル専用（外部送信なし）でアプリの userData 配下に JSONL 形式で 1 行ずつ追記する。
// ファイルは日付単位で切り替え、保持世代数を制限する。
//
// 機能: レンダラーから IPC で届く 1 件（`DiagnosticLogRecord`）を
// `userData/logs/diagnostic-YYYY-MM-DD.jsonl` に 1 行 1 件（JSONL）で追記し、
// 起動時に古い世代（既定 7 世代より前）を削除する。すべてローカルで完結し外部送信しない（FR-02）。
// 書き込みと削除は可能な範囲で実行し、失敗しても例外を投げない。
// ログ処理でアプリを止めないための設計であり、log.ts の LogSink 契約と同じ方針である。
//
// メインプロセスはレンダラーを信頼しない（Codex MED-1/MED-2）。
// 不具合や侵害で `appendLog` が巨大なメッセージで連打されてもディスクを使い切らないよう、
// メインプロセス側で次の 3 段階の上限を強制する。
// - 1. フィールド正規化（`normalizeDiagnosticLogRecord`）: `unknown` を受け取り、
//   既知のキーだけを取り出す。未知のキーは除外する。文字列はプリミティブ値から変換して文字数上限
//   （message 4096、context の各値 1024、level 32）に収め、`recordedAtMs` は有限数かどうかを
//   検証する。
// - 2. 1 行のバイト上限（`capDiagnosticLogLine`）: JSONL 1 行を 16KB 以下にする。
//   超過分は message から切り詰め、`truncated: true` フラグを付ける。
// - 3. 1 日ファイルのバイト上限: 既定 10MB。上限に達する追記ではその行と打ち切りを示す印の行 1 行を
//   書き込んで終了し、それ以降の追記は記録せずに破棄する。印の行はちょうど 1 回だけ書く。
//
// 教訓 5.41「検証不能になった範囲は別手段で補う」の適用: ファイル I/O はアダプターに分離し、
// モックで単体テストして補う。物理ファイルシステムは {@link DiagnosticLogFs} ポートとして注入
// 分離し、ファイル名生成・正規化・行と世代の選別を純粋関数として Vitest で
// 単体テストできるようにする。`nodeDiagnosticLogFs` が本番用の `node:fs/promises` 実装である。
//
// 教訓 5.15「タイムスタンプはコンテキスト上の時刻を参照する」の適用: 日付切り替えの基準時刻は
// 注入する時計関数（`now`）から取得し、実時刻の取得元を一元化する（既定は `Date`）。

import {
  appendFile as fsAppendFile,
  mkdir as fsMkdir,
  readdir as fsReaddir,
  rm as fsRm,
  stat as fsStat,
} from 'node:fs/promises';
import { join } from 'node:path';

import type { DiagnosticLogRecord, DiagnosticLogRecordContext } from '../ipc/contract';

/** 診断ログファイルのファイル名の接頭辞。 */
export const DIAGNOSTIC_LOG_PREFIX = 'diagnostic-';
/** 診断ログファイルの拡張子。1 行 1 件の JSON 形式である。 */
export const DIAGNOSTIC_LOG_EXT = '.jsonl';
/** 日ごとのログファイルを保持する世代数の既定値。これより古いファイルは起動時に削除する。 */
export const DEFAULT_DIAGNOSTIC_LOG_GENERATIONS = 7;

// --- メインプロセスで強制する書き込み量の上限（Codex MED-1/MED-2） ----------

/** 正規化処理で `level` に適用する文字数の上限。短い重要度識別子を想定する。 */
export const MAX_LOG_LEVEL_CHARS = 32;
/** 正規化処理で `message` に適用する文字数の上限（およそ 4KB）。 */
export const MAX_LOG_MESSAGE_CHARS = 4096;
/** 正規化処理で `context` の各値に適用する文字数の上限（およそ 1KB）。 */
export const MAX_LOG_CONTEXT_VALUE_CHARS = 1024;
/** JSONL 1 行あたりのバイト数の上限。上限を超える行は切り詰め、`truncated` フラグを付ける。 */
export const MAX_LOG_LINE_BYTES = 16 * 1024;
/** 1 日分のログファイルのバイト数上限の既定値。上限を超えた追記は記録せずに破棄する。 */
export const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024;
/** 1 日分のログファイルが上限に達したときに 1 回だけ追記する印の行のメッセージ。 */
export const DIAGNOSTIC_LOG_FILE_CAP_MESSAGE =
  // eslint-disable-next-line no-restricted-syntax -- 診断ログのファイルにだけ書く印の行（画面には出さない）
  '診断ログが1日あたりの上限サイズに達したため、以降の記録を停止します';

/**
 * 診断ログが必要とする最小限のファイルシステムポート。実ディスクを使わずに追記・削除の手順を単体
 * テストできるよう注入する（教訓 5.41）。すべての操作は非同期であり、本番では `node:fs/promises` を
 * 使う `nodeDiagnosticLogFs` を渡す。
 */
export interface DiagnosticLogFs {
  /** `path` に `text` を追記する。ファイルが存在しない場合は作成する。 */
  appendFile: (path: string, text: string) => Promise<void>;
  /** `dir` が存在するように作成する。再帰的に作成し、すでに存在する場合は何もしない。 */
  mkdir: (dir: string) => Promise<void>;
  /** `dir` 内の項目一覧を返す。 */
  readdir: (dir: string) => Promise<string[]>;
  /** `path` を削除する。可能な範囲で実行し、存在しなくても例外を投げないこと。 */
  remove: (path: string) => Promise<void>;
  /** `path` のサイズをバイト単位で返す。ファイルが存在しない場合は必ず 0 を返すこと。 */
  fileSize: (path: string) => Promise<number>;
}

/**
 * `node:fs/promises` を使う本番用のファイルシステムポート。`appendFile` は UTF-8 で書き込む。
 * `mkdir` は再帰的に作成するため、初回書き込み時にログ用ディレクトリが作られる。
 * `remove` は `force` を指定しているため、削除済みのファイルを指定しても例外を投げない。
 * `fileSize` はファイルやディレクトリが存在しない場合に 0 を返す。
 * その日のファイルがまだ作られていない状態として扱うためである。
 */
export const nodeDiagnosticLogFs: DiagnosticLogFs = {
  appendFile: async (path, text) => {
    await fsAppendFile(path, text, 'utf8');
  },
  mkdir: async (dir) => {
    await fsMkdir(dir, { recursive: true });
  },
  readdir: (dir) => fsReaddir(dir),
  remove: async (path) => {
    await fsRm(path, { force: true });
  },
  fileSize: async (path) => {
    try {
      return (await fsStat(path)).size;
    } catch {
      // ENOENT（ファイルまたはディレクトリが無い状態）は、その日のファイルがまだ
      // 作られていないことを表す。
      return 0;
    }
  },
};

/** 追記・削除の手順に必要な外部依存をまとめて注入するための型（教訓 5.41）。 */
export interface DiagnosticLogEnv {
  /** 注入されるファイルシステムポート。 */
  readonly fs: DiagnosticLogFs;
  /** ログファイルの保存ディレクトリ。本番では `app.getPath('userData')/logs` を使う。 */
  readonly dir: string;
  /** 日付ごとのファイル名に使う実時刻の取得関数。既定値は `Date` である（教訓 5.15）。 */
  readonly now?: () => Date;
  /** 古いファイルを削除するときに残す日ごとの世代数。既定値は 7 である。 */
  readonly keepGenerations?: number;
  /**
   * 1 日分のログファイルのバイト数上限。既定値は {@link MAX_LOG_FILE_BYTES} で、
   * テスト時に差し替えるためにある。
   */
  readonly maxFileBytes?: number;
}

// --- 純粋関数（ファイルシステムなしで単体テスト可能） -----------------------

/**
 * `date` に対応する日付ごとのファイル名 `diagnostic-YYYY-MM-DD.jsonl` を返す。
 * 切り替えの境目を利用者の 1 日と一致させるため、ローカル時刻の年月日を使う。
 */
export function diagnosticLogFileName(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${DIAGNOSTIC_LOG_PREFIX}${year}-${month}-${day}${DIAGNOSTIC_LOG_EXT}`;
}

/** 記録 1 件を末尾改行付きの JSONL 1 行にシリアライズする。 */
export function formatDiagnosticLogLine(record: DiagnosticLogRecord): string {
  return `${JSON.stringify(record)}\n`;
}

/** 文字列の UTF-8 バイト長を返す。上限は文字数ではなくバイト数で判定する。 */
function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * プリミティブ値を文字列に変換する。オブジェクトや関数など非プリミティブ値は `undefined` を返す。
 */
function coercePrimitiveString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/**
 * 信頼できない入力値を正規化し、正しい形式の {@link DiagnosticLogRecord} を生成する。レンダラーは
 * 信頼しないため、メインプロセス側で正規化を必ず行う（Codex MED-2）。トップレベルと `context`
 * のどちらも既知のキーだけを取り出し、未知のキーは除外する。文字列はプリミティブ値から
 * 変換したうえで公開している文字数上限まで切り詰める。`recordedAtMs` は有限数のみ許可し、それ以外は
 * 0 にする。レンダラーが付けた `truncated` フラグも除外する。このフラグを付けられるのは
 * メインプロセスの {@link capDiagnosticLogLine} だけである。戻り値は新しく作った
 * プレーンオブジェクトであるため、レンダラーからの値が未検証のまま保存されることはない。
 */
export function normalizeDiagnosticLogRecord(input: unknown): DiagnosticLogRecord {
  const raw: Record<string, unknown> =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const level = (coercePrimitiveString(raw['level']) ?? 'unknown').slice(0, MAX_LOG_LEVEL_CHARS);
  const message = (coercePrimitiveString(raw['message']) ?? '').slice(0, MAX_LOG_MESSAGE_CHARS);
  const rawTime = raw['recordedAtMs'];
  const recordedAtMs = typeof rawTime === 'number' && Number.isFinite(rawTime) ? rawTime : 0;
  const rawContext: Record<string, unknown> =
    typeof raw['context'] === 'object' && raw['context'] !== null
      ? (raw['context'] as Record<string, unknown>)
      : {};
  const contextTime = coercePrimitiveString(rawContext['contextTime'])?.slice(
    0,
    MAX_LOG_CONTEXT_VALUE_CHARS,
  );
  const summary = coercePrimitiveString(rawContext['summary'])?.slice(
    0,
    MAX_LOG_CONTEXT_VALUE_CHARS,
  );
  const cause = coercePrimitiveString(rawContext['cause'])?.slice(0, MAX_LOG_CONTEXT_VALUE_CHARS);
  const context: DiagnosticLogRecordContext = {
    ...(contextTime !== undefined ? { contextTime } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(cause !== undefined ? { cause } : {}),
  };
  return { level, message, recordedAtMs, context };
}

/**
 * 記録 1 件を {@link MAX_LOG_LINE_BYTES} バイト以下の JSONL 1 行に変換する（Codex MED-1）。
 * 上限に収まる行はフラグを付けずにそのまま返す。文字数の正規化後でも JSON エスケープで 1
 * 文字あたりのバイト数が増えるため、上限を超える場合がある。
 * その場合は `message` を半分ずつ削り、それでも超えるなら `context` を空にし、
 * 最後に `level` を上限長に切り詰める。同時に `truncated: true` を付け、読む側が一部欠損した
 * 記録だと判別できるようにする。
 */
export function capDiagnosticLogLine(record: DiagnosticLogRecord): string {
  const plain = formatDiagnosticLogLine(record);
  if (utf8ByteLength(plain) <= MAX_LOG_LINE_BYTES) return plain;
  let message = record.message;
  let context = record.context;
  let level = record.level;
  for (;;) {
    const line = formatDiagnosticLogLine({
      level,
      message,
      recordedAtMs: record.recordedAtMs,
      context,
      truncated: true,
    });
    if (utf8ByteLength(line) <= MAX_LOG_LINE_BYTES) return line;
    // 最も大きくなりやすい `message` を最初に半分ずつ削る。
    // 文字数制限済みの `context` だけでまだ上限を超える場合は、まるごと破棄する。
    // 最後に異常に長い `level` を切り詰める。これらを済ませれば残る構造は数百バイト程度になるため、
    // ループは必ず上限未満で終了する。
    if (message.length > 0) {
      message = message.slice(0, Math.floor(message.length / 2));
    } else if (Object.keys(context).length > 0) {
      context = {};
    } else if (level.length > MAX_LOG_LEVEL_CHARS) {
      level = level.slice(0, MAX_LOG_LEVEL_CHARS);
    } else {
      // 空の `message` と `context`、短い `level`、有限数だけの最小構造であり、
      // 上限を超えることはない。ループが止まらなくなるのを防ぐため、防御的にそのまま返す。
      return line;
    }
  }
}

const LOG_NAME_RE = /^diagnostic-(\d{4})-(\d{2})-(\d{2})\.jsonl$/;

/**
 * 診断ログファイル名から並べ替え可能な `YYYY-MM-DD` 形式の日付キーを抽出する。
 * 診断ログファイルでない名前には `undefined` を返す。ディレクトリ内の無関係なファイルを削除対象から
 * 外すための判定である（backup.ts のバックアップ以外を無視する処理と同じ方針）。
 */
export function diagnosticLogDateKey(name: string): string | undefined {
  const match = LOG_NAME_RE.exec(name);
  return match === null ? undefined : `${match[1]}-${match[2]}-${match[3]}`;
}

/**
 * ディレクトリ内のファイル名一覧から、新しい順に最大 `keep` 世代を残し、それより古い削除対象の診断
 * ログファイル名を返す。ログ以外のファイルは無視する。`keep <= 0` の場合はすべて削除対象にする。
 */
export function selectDiagnosticLogsToDelete(names: readonly string[], keep: number): string[] {
  const logs = names
    .map((name) => ({ name, key: diagnosticLogDateKey(name) }))
    .filter((entry): entry is { name: string; key: string } => entry.key !== undefined)
    // 新しい順に並べる。日付キーの降順とし、同日の場合はファイル名で順序を決める。
    .sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : a.name < b.name ? 1 : -1));
  if (keep <= 0) return logs.map((entry) => entry.name);
  return logs.slice(keep).map((entry) => entry.name);
}

// --- 副作用のある処理（可能な範囲で実行し、例外を投げない） -----------------

/**
 * 今日の診断ログファイルに記録 1 件を追記する（FR-117）。入力は IPC 境界を越えた信頼できない
 * `unknown` 値として扱う。正規化（既知キーと文字数上限、MED-2）と 1 行のバイト上限処理（MED-1）を
 * 通してから追記する。その日のファイルがすでに上限サイズに達している場合は、追記せずに破棄する。
 * 追記すると上限を超える場合は、印の行を 1 行あわせて書き込み、ファイル自体が途中で打ち
 * 切られたことを記録する。書き込みは可能な範囲で実行し、失敗しても例外を投げない。ログ処理で
 * アプリを落とさないためである（log.ts の LogSink 契約と同じ方針）。
 */
export async function appendDiagnosticLog(env: DiagnosticLogEnv, record: unknown): Promise<void> {
  try {
    const now = env.now ?? (() => new Date());
    const cap = env.maxFileBytes ?? MAX_LOG_FILE_BYTES;
    const path = join(env.dir, diagnosticLogFileName(now()));
    const line = capDiagnosticLogLine(normalizeDiagnosticLogRecord(record));
    const size = await env.fs.fileSize(path);
    // 1 日分の上限に達しているため記録せずに破棄する。上限を超えた時点の追記で印の行を 1 回
    // 書いてあるので、読む側は打ち切りを判別できる（MED-1）。
    if (size >= cap) return;
    await env.fs.mkdir(env.dir);
    if (size + utf8ByteLength(line) >= cap) {
      // この行で上限に達するため、この行と印の行をあわせて追記する。以降の追記は上の `size >= cap`
      // の判定で破棄されるため、フラグを持たなくても印の行は 1 日のファイルあたりちょうど 1 回だけ
      // 書かれる。
      const marker = formatDiagnosticLogLine({
        level: 'info',
        message: DIAGNOSTIC_LOG_FILE_CAP_MESSAGE,
        recordedAtMs: now().getTime(),
        context: {},
        truncated: true,
      });
      await env.fs.appendFile(path, line + marker);
      return;
    }
    await env.fs.appendFile(path, line);
  } catch {
    // ローカルへの保存失敗は外部に出さない（FR-117）。エラーを記録する処理自身がアプリを
    // 落としてはならないため、意図的に例外を握りつぶす（教訓 5.41 / log.ts の LogSink 契約）。
  }
}

/**
 * 起動時に古い診断ログの世代を削除する。その日の予定ファイルを含め、新しい順に最大
 * `keepGenerations`（既定 7）件を残す（Codex LOW-3）。起動時の削除は、セッション開始の記録で今日の
 * ファイルが作られる前に実行されるため、ファイルがまだ存在しなくても今日の予定ファイル名を
 * 保持件数に含める。そうしないと、既存の 7 世代に今日の新規ファイルが加わり一時的に 8 世代になる。
 * 時計のずれで未来の日付のファイルが上位に来ても、使用中の今日のファイル自体は削除しない。
 * ディレクトリが存在しない場合や一覧取得の失敗は例外を投げずに終了し、起動を止めない。
 * 個々のファイルの削除に失敗しても、ほかの古いファイルの削除は続ける。
 */
export async function pruneDiagnosticLogs(env: DiagnosticLogEnv): Promise<void> {
  try {
    const keep = env.keepGenerations ?? DEFAULT_DIAGNOSTIC_LOG_GENERATIONS;
    const now = env.now ?? (() => new Date());
    let names: string[];
    try {
      names = await env.fs.readdir(env.dir);
    } catch {
      // 初回インストール直後など、ログ用ディレクトリがまだ存在しないため削除対象はない。
      return;
    }
    // 今日のファイルの枠を確保する（LOW-3）。削除後の追記で世代上限を超えないよう、
    // 今日の予定ファイル名も保持件数に含める。
    const todayName = diagnosticLogFileName(now());
    const withToday = names.includes(todayName) ? names : [...names, todayName];
    for (const name of selectDiagnosticLogsToDelete(withToday, keep)) {
      // 使用中の今日のファイルは削除しない。時計の巻き戻しで未来の日付のファイルが新しい順の上位に
      // 来た場合への防御である。
      if (name === todayName) continue;
      try {
        await env.fs.remove(join(env.dir, name));
      } catch {
        // B1305: ほかのアプリが開いているなど、この 1 件を消せなくても残りを整理する。
      }
    }
  } catch {
    // 起動時の整理は可能な範囲で実行し、起動を止めたり異常終了させたりしない（FR-117）。
  }
}

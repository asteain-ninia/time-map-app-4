// 診断ログをファイルに書く。レンダラーとメインプロセスの記録を、アプリの userData の下の
// `logs/diagnostic-YYYY-MM-DD.jsonl` に 1 行 1 件で追記する。外部には送信しない。
//
// 書き込みと削除に失敗しても例外を投げない。ログの処理でアプリを止めないためである。
//
// メインプロセスはレンダラーを信頼しない。不具合や侵害で巨大なメッセージが連打されても
// ディスクを使い切らないよう、項目ごとの文字数・1 行のバイト数・1 日のファイルのバイト数の
// 3 段階で上限を設ける。

import {
  appendFile as fsAppendFile,
  mkdir as fsMkdir,
  readdir as fsReaddir,
  rm as fsRm,
  stat as fsStat,
} from 'node:fs/promises';
import { join } from 'node:path';

import type { DiagnosticLogRecord, DiagnosticLogRecordContext } from '../ipc/contract';

export const DIAGNOSTIC_LOG_PREFIX = 'diagnostic-';
/** 診断ログファイルの拡張子。1 行 1 件の JSON。 */
export const DIAGNOSTIC_LOG_EXT = '.jsonl';
/** 残す日ごとのファイルの数の既定値。 */
export const DEFAULT_DIAGNOSTIC_LOG_GENERATIONS = 7;

/** `level` の文字数の上限。 */
export const MAX_LOG_LEVEL_CHARS = 32;
/** `message` の文字数の上限。 */
export const MAX_LOG_MESSAGE_CHARS = 4096;
/** `context` の各値の文字数の上限。 */
export const MAX_LOG_CONTEXT_VALUE_CHARS = 1024;
/** 1 行のバイト数の上限。 */
export const MAX_LOG_LINE_BYTES = 16 * 1024;
/** 1 日のファイルのバイト数の上限の既定値。 */
export const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024;
/** 1 日のファイルが上限に達したときに書く、打ち切りの印の行の文。 */
export const DIAGNOSTIC_LOG_FILE_CAP_MESSAGE =
  // eslint-disable-next-line no-restricted-syntax -- 診断ログのファイルにだけ書く印の行（画面には出さない）
  '診断ログが1日あたりの上限サイズに達したため、以降の記録を停止します';

/** 診断ログが使うファイル操作。実ディスクを使わずに単体テストできるよう、外から渡す。 */
export interface DiagnosticLogFs {
  /** `path` に `text` を追記する。ファイルが無ければ作る。 */
  appendFile: (path: string, text: string) => Promise<void>;
  /** `dir` を親ごと作る。もうあれば何もしない。 */
  mkdir: (dir: string) => Promise<void>;
  readdir: (dir: string) => Promise<string[]>;
  /** `path` を削除する。無くても例外を投げないこと。 */
  remove: (path: string) => Promise<void>;
  /** `path` のバイト数を返す。ファイルが無ければ 0 を返すこと。 */
  fileSize: (path: string) => Promise<number>;
}

/** `node:fs/promises` を使う本番用の実装。 */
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
      // その日のファイルがまだ作られていない。
      return 0;
    }
  },
};

export interface DiagnosticLogEnv {
  readonly fs: DiagnosticLogFs;
  /** ログファイルを置くフォルダ。 */
  readonly dir: string;
  /** ファイル名の日付と、印の行の時刻に使う実時刻。省略時は `Date`。 */
  readonly now?: () => Date;
  /** 残す日ごとのファイルの数。省略時は {@link DEFAULT_DIAGNOSTIC_LOG_GENERATIONS}。 */
  readonly keepGenerations?: number;
  /** 1 日のファイルのバイト数の上限。省略時は {@link MAX_LOG_FILE_BYTES}。 */
  readonly maxFileBytes?: number;
}

/**
 * `date` の日のファイル名。切り替えの境目を利用者の 1 日と一致させるため、ローカル時刻の年月日を
 * 使う。
 */
export function diagnosticLogFileName(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${DIAGNOSTIC_LOG_PREFIX}${year}-${month}-${day}${DIAGNOSTIC_LOG_EXT}`;
}

export function formatDiagnosticLogLine(record: DiagnosticLogRecord): string {
  return `${JSON.stringify(record)}\n`;
}

function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** 文字列・数値・真偽値を文字列にする。ほかの値は `undefined`。 */
function coercePrimitiveString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/**
 * レンダラーから届いた信頼できない値を、正しい形の記録に作り直す。既知のキーだけを取り出し、
 * 文字列は上限の文字数で切る。`recordedAtMs` が有限数でなければ 0 にする。
 *
 * `truncated` も受け取らない。付けてよいのはメインプロセスだけである。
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
 * 記録を {@link MAX_LOG_LINE_BYTES} バイト以下の 1 行にする。文字数を制限した後でも、JSON の
 * エスケープと UTF-8 でバイト数が増えて上限を超えることがある。
 *
 * 超える場合は `message` を半分ずつ削り、次に `context` を空にし、最後に `level` を切る。
 * 欠けた記録だと読む側に分かるよう、`truncated: true` を付ける。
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
    if (message.length > 0) {
      message = message.slice(0, Math.floor(message.length / 2));
    } else if (Object.keys(context).length > 0) {
      context = {};
    } else if (level.length > MAX_LOG_LEVEL_CHARS) {
      level = level.slice(0, MAX_LOG_LEVEL_CHARS);
    } else {
      // これ以上削るものが無い。この形が上限を超えることはないが、無限ループを防ぐために返す。
      return line;
    }
  }
}

const LOG_NAME_RE = /^diagnostic-(\d{4})-(\d{2})-(\d{2})\.jsonl$/;

/**
 * 診断ログのファイル名から、並べ替えに使う日付 `YYYY-MM-DD` を取り出す。診断ログでない名前には
 * `undefined` を返し、同じフォルダの無関係なファイルを削除の対象から外す。
 */
export function diagnosticLogDateKey(name: string): string | undefined {
  const match = LOG_NAME_RE.exec(name);
  return match === null ? undefined : `${match[1]}-${match[2]}-${match[3]}`;
}

/**
 * 新しい順に `keep` 件を残し、それより古い診断ログのファイル名を返す。`keep` が 0 以下なら
 * 全部を返す。
 */
export function selectDiagnosticLogsToDelete(names: readonly string[], keep: number): string[] {
  const logs = names
    .map((name) => ({ name, key: diagnosticLogDateKey(name) }))
    .filter((entry): entry is { name: string; key: string } => entry.key !== undefined)
    .sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : a.name < b.name ? 1 : -1));
  if (keep <= 0) return logs.map((entry) => entry.name);
  return logs.slice(keep).map((entry) => entry.name);
}

/** 今日の診断ログに記録を 1 件追記する。その日のファイルが上限に達していれば、書かずに捨てる。 */
export async function appendDiagnosticLog(env: DiagnosticLogEnv, record: unknown): Promise<void> {
  try {
    const now = env.now ?? (() => new Date());
    const cap = env.maxFileBytes ?? MAX_LOG_FILE_BYTES;
    const path = join(env.dir, diagnosticLogFileName(now()));
    const line = capDiagnosticLogLine(normalizeDiagnosticLogRecord(record));
    const size = await env.fs.fileSize(path);
    if (size >= cap) return;
    await env.fs.mkdir(env.dir);
    if (size + utf8ByteLength(line) >= cap) {
      // この行で上限に達するので、打ち切りの印の行も一緒に書く。次からは上の `size >= cap` で
      // 捨てるので、印を書いたかどうかを覚えておく必要は無い。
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
    // エラーを記録する処理がアプリを落とさないよう、失敗を無視する。
  }
}

/** 起動時に古い診断ログを削除し、今日の分を含めて新しい順に `keepGenerations` 件を残す。 */
export async function pruneDiagnosticLogs(env: DiagnosticLogEnv): Promise<void> {
  try {
    const keep = env.keepGenerations ?? DEFAULT_DIAGNOSTIC_LOG_GENERATIONS;
    const now = env.now ?? (() => new Date());
    let names: string[];
    try {
      names = await env.fs.readdir(env.dir);
    } catch {
      // 初めての起動などで、フォルダがまだ無い。
      return;
    }
    // 起動時の削除は、今日のファイルが作られる前に動くことがある。今日の分も件数に含めないと、
    // 後で作られたときに 1 件多く残る。
    const todayName = diagnosticLogFileName(now());
    const withToday = names.includes(todayName) ? names : [...names, todayName];
    for (const name of selectDiagnosticLogsToDelete(withToday, keep)) {
      // 時計のずれで未来の日付のファイルが上位を占めても、使用中の今日のファイルは削除しない。
      if (name === todayName) continue;
      try {
        await env.fs.remove(join(env.dir, name));
      } catch {
        // ほかのアプリが開いているなど、この 1 件を消せなくても残りを整理する。
      }
    }
  } catch {
    // 整理に失敗しても起動を止めない。
  }
}

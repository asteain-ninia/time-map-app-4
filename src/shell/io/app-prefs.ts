// アプリ全体の設定のファイル（userData の `app-prefs.json`）を読み書きする。プロジェクトとは別に、
// この PC のアプリに付く設定を置く。
//
// 壊れていても起動できるよう、読めない中身は既定値にする。ファイルの操作は {@link AppPrefsFs} で
// 渡すので、単体テストで確かめられる。

import { randomUUID } from 'node:crypto';
import { mkdir as fsMkdir, readFile as fsReadFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  isValidRenderFps,
  isValidSidebarListHeight,
  isValidSnapDistancePx,
  isValidUndoStackSize,
  isValidVertexMarkerCap,
} from '../../domain/persistence/settings-constraints';

import { atomicWrite, nodeFsOps, type FsOps } from './atomic';
import { SHELL_IO_STRINGS } from './strings';
import { knownWriteFailureReason } from './write-failure';

import {
  AUTO_SAVE_INTERVAL_MINUTES_RANGE,
  BACKUP_GENERATIONS_RANGE,
  DEFAULT_APP_PREFS,
  type AppPrefs,
} from '../ipc/contract';

/** userData 直下に置く設定ファイルの名前。 */
export const APP_PREFS_FILE = 'app-prefs.json';

/** 読み書きに必要な最小限のファイルシステム操作。単体テストで差し替えられるよう注入する。 */
export interface AppPrefsFs {
  /** ファイルを読む。無ければ、`code` が `ENOENT` のエラーになる。 */
  readFile: (path: string) => Promise<string>;
  /** 指定したミリ秒だけ待つ（読めなかったときに読み直すまでの間）。 */
  wait: (ms: number) => Promise<void>;
  /**
   * 書き込みに使う操作。プロジェクトの保存と同じ `atomicWrite` で書く。`fs.writeFile` は開いた
   * 時点で中身を空にするので、途中で失敗するとファイルが壊れる。世代数が既定に戻り、
   * 次の保存で古い世代がまとめて消える。
   */
  atomic: FsOps;
  /** 一時ファイルの名前が他のファイルと衝突しないようにするための識別子。 */
  token: () => string;
  /** 保存先のディレクトリを作成する。 */
  mkdir: (dir: string) => Promise<void>;
}

/** 本番の {@link AppPrefsFs}。 */
export const nodeAppPrefsFs: AppPrefsFs = {
  readFile: (path) => fsReadFile(path, 'utf8'),
  wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  atomic: nodeFsOps,
  token: () => randomUUID(),
  mkdir: async (dir) => {
    await fsMkdir(dir, { recursive: true });
  },
};

/** ファイルの置き場所と、ファイルの操作。 */
export interface AppPrefsEnv {
  readonly fs: AppPrefsFs;
  readonly userDataDir: string;
}

/** 設定ファイルの絶対パス。 */
export function appPrefsPath(userDataDir: string): string {
  return join(userDataDir, APP_PREFS_FILE);
}

/**
 * 読んだ文字列を設定に変換する。未知の項目は破棄し、足りない項目は既定値にする。手で書き換えた
 * ファイルでも起動できるようにするため。
 */
export function parseAppPrefs(text: string): AppPrefs {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return DEFAULT_APP_PREFS;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return DEFAULT_APP_PREFS;
  }
  const record = value as Record<string, unknown>;
  return {
    showFirstRunGuide: booleanOr(record['showFirstRunGuide'], DEFAULT_APP_PREFS.showFirstRunGuide),
    autoSaveIntervalMinutes: integerInRange(
      record['autoSaveIntervalMinutes'],
      AUTO_SAVE_INTERVAL_MINUTES_RANGE,
      DEFAULT_APP_PREFS.autoSaveIntervalMinutes,
    ),
    backupGenerations: integerInRange(
      record['backupGenerations'],
      BACKUP_GENERATIONS_RANGE,
      DEFAULT_APP_PREFS.backupGenerations,
    ),
    ...appSettingsOf(record, DEFAULT_APP_PREFS),
  };
}

/** 真偽値であればその値を返し、そうでなければ既定値を返す。 */
function booleanOr(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback;
}

/** 数値かつ `valid` を満たせばその値を返し、そうでなければ既定値を返す。 */
function numberOr(raw: unknown, valid: (n: number) => boolean, fallback: number): number {
  return typeof raw === 'number' && valid(raw) ? raw : fallback;
}

/** 設定画面の「アプリ全体設定」タブにある項目（1-3）と、右サイドバーの境界の位置。 */
type AppSettingsPrefs = Pick<
  AppPrefs,
  'snapDistancePx' | 'renderFps' | 'vertexMarkerCap' | 'undoStackSize' | 'showConflictGuide' | 'fitNamesToArea'
  | 'sidebarListHeight'
>;

/**
 * 値から「アプリ全体設定」の項目を取り出す。正しくない項目は `base` の値にする（読むときは
 * 既定値、書くときは今の値）。値の範囲は、保存ファイルを読むときと同じ `settings-constraints` で
 * 決める。
 */
function appSettingsOf(record: Readonly<Record<string, unknown>>, base: AppSettingsPrefs): AppSettingsPrefs {
  return {
    snapDistancePx: numberOr(record['snapDistancePx'], isValidSnapDistancePx, base.snapDistancePx),
    renderFps: numberOr(record['renderFps'], isValidRenderFps, base.renderFps),
    vertexMarkerCap: numberOr(record['vertexMarkerCap'], isValidVertexMarkerCap, base.vertexMarkerCap),
    undoStackSize: numberOr(record['undoStackSize'], isValidUndoStackSize, base.undoStackSize),
    showConflictGuide: booleanOr(record['showConflictGuide'], base.showConflictGuide),
    fitNamesToArea: booleanOr(record['fitNamesToArea'], base.fitNamesToArea),
    sidebarListHeight:
      record['sidebarListHeight'] === null
        ? null
        : typeof record['sidebarListHeight'] === 'number' && isValidSidebarListHeight(record['sidebarListHeight'])
          ? record['sidebarListHeight']
          : base.sidebarListHeight,
  };
}

/**
 * 範囲の中の整数ならその値、そうでなければ既定値。手で書き換えたファイルの「0 分ごとに
 * 保存」のような値を、そのまま使わない。
 */
function integerInRange(
  raw: unknown,
  range: { readonly min: number; readonly max: number },
  fallback: number,
): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return fallback;
  if (raw < range.min || raw > range.max) return fallback;
  return raw;
}

/** 変更を今の設定に合わせる。範囲の外の値は、今の値のままにする。 */
export function mergeAppPrefs(current: AppPrefs, patch: Partial<AppPrefs>): AppPrefs {
  return {
    showFirstRunGuide:
      typeof patch.showFirstRunGuide === 'boolean'
        ? patch.showFirstRunGuide
        : current.showFirstRunGuide,
    autoSaveIntervalMinutes: integerInRange(
      patch.autoSaveIntervalMinutes,
      AUTO_SAVE_INTERVAL_MINUTES_RANGE,
      current.autoSaveIntervalMinutes,
    ),
    backupGenerations: integerInRange(
      patch.backupGenerations,
      BACKUP_GENERATIONS_RANGE,
      current.backupGenerations,
    ),
    ...appSettingsOf(patch as Readonly<Record<string, unknown>>, current),
  };
}

/** ファイルが読めなかったときに、読み直すまで待つ時間（ミリ秒）。この回数だけ読み直す。 */
const READ_RETRY_WAITS_MS = [100, 300] as const;

/**
 * 設定を読む。ファイルが無いか、壊れていれば既定値にする。ほかのアプリが使っていて読めなければ、
 * 少し待って読み直し、だめなら例外を投げる。
 *
 * 読めないことを「無い」と同じに扱うと、書くときにほかの項目が既定値で上書きされ、次の保存で古い
 * 世代が消える。
 */
export async function readAppPrefs(env: AppPrefsEnv): Promise<AppPrefs> {
  const path = appPrefsPath(env.userDataDir);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return parseAppPrefs(await env.fs.readFile(path));
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'ENOENT') return DEFAULT_APP_PREFS;
      const waitMs = READ_RETRY_WAITS_MS[attempt];
      if (waitMs === undefined) throw error;
      await env.fs.wait(waitMs);
    }
  }
}

/**
 * {@link writeAppPrefs} の結果。失敗なら元のエラーを返す。画面の文と診断ログは、呼び出し側が
 * 作る。
 */
export type AppPrefsFileWriteResult =
  | { readonly ok: true; readonly prefs: AppPrefs }
  /** `prefs` は、いまディスクにある値。ファイルを読めず、分からなければ null。 */
  | { readonly ok: false; readonly prefs: AppPrefs | null; readonly error: unknown };

/**
 * 変更を合わせて書き込む。例外は投げない。
 *
 * 書けなければ `ok: false` と、今ファイルにある値を返す。成功したように見せると、
 * 次の起動で世代数が既定に戻り、古い世代がまとめて消える。今の値を読めないときも、書かずに
 * `ok: false` を返す。
 */
export async function writeAppPrefs(
  env: AppPrefsEnv,
  patch: Partial<AppPrefs>,
): Promise<AppPrefsFileWriteResult> {
  let current: AppPrefs;
  try {
    current = await readAppPrefs(env);
  } catch (error) {
    return { ok: false, prefs: null, error };
  }
  const next = mergeAppPrefs(current, patch);
  const path = appPrefsPath(env.userDataDir);
  try {
    await env.fs.mkdir(dirname(path));
    // 途中で失敗しても、前のファイルが残る。
    const written = await atomicWrite(
      env.fs.atomic,
      path,
      new TextEncoder().encode(`${JSON.stringify(next, null, 2)}\n`),
      env.fs.token(),
    );
    if (!written.ok) return { ok: false, prefs: current, error: written.error };
  } catch (error) {
    return { ok: false, prefs: current, error };
  }
  return { ok: true, prefs: next };
}

/** 終了前にアプリ全体設定の書き込みを待つ上限。未保存確認の応答は制限しない。 */
export const APP_PREFS_QUIT_WAIT_MS = 2_000;

/**
 * 設定の書き込みを 1 件ずつ順番に行う関数を作る。読み込み・反映・書き込みを行うため、同時に動くと
 * 後の処理が先の変更を上書きして消してしまう。前の書き込みが失敗しても、次の書き込みは実行する。
 */
export interface SerialAppPrefsWriter {
  (patch: Partial<AppPrefs>): Promise<AppPrefsFileWriteResult>;
  readonly hasPending: () => boolean;
  /** 待っている間に来た書き込みも、同じ上限の中で待つ。偽は時間切れで、書き込みの失敗ではない。 */
  readonly waitForIdle: () => Promise<boolean>;
}

export function serialAppPrefsWriter(env: AppPrefsEnv): SerialAppPrefsWriter {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  const write = (patch: Partial<AppPrefs>): Promise<AppPrefsFileWriteResult> => {
    pending += 1;
    const run = tail.then(() => writeAppPrefs(env, patch));
    // 前の書き込みが例外でも列を止めず、未完了の数からは必ず外す。
    const settled = (): void => { pending -= 1; };
    tail = run.then(settled, settled);
    return run;
  };
  const waitForIdle = async (): Promise<boolean> => {
    if (pending === 0) return true;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve(false);
      }, APP_PREFS_QUIT_WAIT_MS);
    });
    try {
      const drain = async (): Promise<boolean> => {
        while (!timedOut) {
          const observed = tail;
          await observed;
          if (timedOut) return false;
          if (observed === tail) return true;
        }
        return false;
      };
      return await Promise.race([drain(), timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  return Object.assign(write, { hasPending: () => pending > 0, waitForIdle });
}

/** 設定を書き込めなかったときの、画面表示用のエラーメッセージを作成する。 */
export function appPrefsWriteFailedMessage(error: unknown): string {
  const reason = knownWriteFailureReason(error);
  return SHELL_IO_STRINGS.prefsWriteFailed(reason === undefined ? '' : SHELL_IO_STRINGS.prefsWriteFailedDetail(reason));
}

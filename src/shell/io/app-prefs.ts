// U15: アプリ側の設定ファイル（userData の `app-prefs.json` 1 ファイル）を扱う。
// 増分 6 の手直し（司令塔の決定 (2)、2026-09-07）による。
//
// 理由: 初回起動のガイドの「今後表示しない」は、プロジェクトの設定（保存ファイルの
// `uiSettings`）にしか保存されていなかった。起動直後は新規プロジェクトの状態なので、
// その設定がどこにも保存されず、選択しても次の起動で再表示されていた。
// この PC のこのアプリに属する設定は、プロジェクトとは別の場所に保存する必要がある。
//
// 書き込み先は userData の中だけとする（FR-02 オフライン・ローカルのみ）。
// 内容は小さな JSON ファイル 1 つとし、破損していた場合は既定値に戻す。
// 設定ファイルの破損によってアプリが起動できなくなるのを避けるためである。
//
// 物理ファイルシステムは {@link AppPrefsFs} として注入により分離し、併合と解釈は純粋関数として
// 単体テストできるようにする（教訓 5.41）。

import { randomUUID } from 'node:crypto';
import { mkdir as fsMkdir, readFile as fsReadFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  isValidRenderFps,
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
  /** ファイルを読み込む。存在しない場合は、`code` が `ENOENT` のエラーで reject する。 */
  readFile: (path: string) => Promise<string>;
  /** 指定したミリ秒だけ待つ（読めなかったときに読み直すまでの間）。 */
  wait: (ms: number) => Promise<void>;
  /**
   * 書き込みに使うファイルシステム操作。一時ファイルへの書き込み、fsync、名前変更の順で処理する。
   * プロジェクトの保存と同じ `atomicWrite` を用いる。増分 8D の再手直しで変更した。
   * 以前は `fs.writeFile` で直接書き込んでいたが、`writeFile` はファイルを開いた時点で内容を
   * 空にするため、容量切れ・電源断・強制終了などで途中失敗するとファイルが破損し、
   * 次の起動で世代数が既定値の 10 に戻り、次の保存で古い世代が利用者に確認せずにまとめて
   * 削除されていた。一時ファイルの名前変更であれば、途中で失敗しても前のファイルがそのまま残る。
   */
  atomic: FsOps;
  /** 一時ファイルの名前が他のファイルと衝突しないようにするための識別子。 */
  token: () => string;
  /** 保存先のディレクトリを作成する。 */
  mkdir: (dir: string) => Promise<void>;
}

/** 本番環境用の {@link AppPrefsFs} 実装。 */
export const nodeAppPrefsFs: AppPrefsFs = {
  readFile: (path) => fsReadFile(path, 'utf8'),
  wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  atomic: nodeFsOps,
  token: () => randomUUID(),
  mkdir: async (dir) => {
    await fsMkdir(dir, { recursive: true });
  },
};

/** 保存先（`userData` ディレクトリ）とファイルシステム操作をまとめた環境オブジェクト。 */
export interface AppPrefsEnv {
  readonly fs: AppPrefsFs;
  readonly userDataDir: string;
}

/** 設定ファイルの絶対パス。 */
export function appPrefsPath(userDataDir: string): string {
  return join(userDataDir, APP_PREFS_FILE);
}

/**
 * 読み込んだ文字列を設定として解釈する。未知の項目は破棄し、欠けている項目は既定値で補う。
 * 古い版と新しい版のファイルが混在しても、起動が止まらないようにするためである。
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
      raiseToGenerationsFloor(record['backupGenerations']),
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

/** 設定画面の「アプリ全体設定」タブにある 5 項目（1-3）。 */
type AppSettingsPrefs = Pick<
  AppPrefs,
  'snapDistancePx' | 'renderFps' | 'vertexMarkerCap' | 'undoStackSize' | 'showConflictGuide'
>;

/**
 * 「アプリ全体設定」の 5 項目を読み込んだ値または部分更新から取り出す。
 * 不正な値の場合は `base` の値を使う。読み込み時は既定値、併合時は現在の値になる。
 * 値の範囲の検証には保存ファイルの読み込みと同じ `settings-constraints` を参照し、設定画面、
 * 保存ファイル、この設定ファイルの間で規則が食い違わないようにする。
 */
function appSettingsOf(record: Readonly<Record<string, unknown>>, base: AppSettingsPrefs): AppSettingsPrefs {
  return {
    snapDistancePx: numberOr(record['snapDistancePx'], isValidSnapDistancePx, base.snapDistancePx),
    renderFps: numberOr(record['renderFps'], isValidRenderFps, base.renderFps),
    vertexMarkerCap: numberOr(record['vertexMarkerCap'], isValidVertexMarkerCap, base.vertexMarkerCap),
    undoStackSize: numberOr(record['undoStackSize'], isValidUndoStackSize, base.undoStackSize),
    showConflictGuide: booleanOr(record['showConflictGuide'], base.showConflictGuide),
  };
}

/**
 * 下限を 2 に引き上げる前のファイルには 1 が保存されている可能性がある（増分 8D の手直し）。
 * 1 は 2 として解釈する。既定値の 10 に戻すと、利用者が減らしたかった世代数が意図せず 5
 * 倍になるためである。0 以下、小数、文字列などの不正な値は従来どおり既定値に戻すため、
 * ここでは変換しない。
 */
function raiseToGenerationsFloor(raw: unknown): unknown {
  return typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw < BACKUP_GENERATIONS_RANGE.min
    ? BACKUP_GENERATIONS_RANGE.min
    : raw;
}

/**
 * 範囲内の整数であればその値を返し、そうでなければ既定値を返す（増分 8D）。
 * 設定ファイルは手動で編集される可能性があるため、0 分（毎ティック保存）や 1 億世代といった値を
 * メインプロセスへそのまま渡さない。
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

/**
 * 部分更新を現在の設定に併合する純粋関数。範囲外の値は現在の値のままにする。
 * 設定画面が先に拒否するため、ここに範囲外の値が渡るのは不正な呼び出しだけだが、
 * メインプロセスの入り口としてそのまま信用しない。
 */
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
 * 設定ファイルの値を読む。存在しない場合と破損している場合は既定値とする。ほかのアプリ（ウイルス対策や
 * 同期のソフトなど）が使っていて読めない場合は、少し待って読み直し、それでも読めなければ例外を投げる。
 * 値が分からないことを「ファイルが無い」と同じに扱うと、書き込みがほかの項目を既定値で消す（B963）。
 */
async function readStoredPrefs(env: AppPrefsEnv): Promise<AppPrefs> {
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
 * 設定ファイルを読み込む。ファイルが存在しない場合、破損している場合、読み直しても読めない場合は、
 * いずれも例外を投げず既定値を返す。
 */
export async function readAppPrefs(env: AppPrefsEnv): Promise<AppPrefs> {
  try {
    return await readStoredPrefs(env);
  } catch {
    return DEFAULT_APP_PREFS;
  }
}

/** {@link writeAppPrefs} の結果。失敗のときは元のエラーを返し、画面の文と診断ログは呼び出し側が作る。 */
export type AppPrefsFileWriteResult =
  | { readonly ok: true; readonly prefs: AppPrefs }
  /** `prefs` は、いまディスクにある値。ファイルを読めず、分からなければ null。 */
  | { readonly ok: false; readonly prefs: AppPrefs | null; readonly error: unknown };

/**
 * 部分更新を併合して設定ファイルに書き込む。例外は投げず、書き込みの成否を返す（増分 8D の
 * 手直し）。
 *
 * 以前は書き込みに失敗しても併合後の値を返していた。「最悪でも初回ガイドが再表示されるだけ」という
 * 前提だったためである。8D で自動保存の間隔と世代数をここに追加したことで、
 * この前提が成り立たなくなった。画面には「適用しました」と表示され、その起動中は新しい世代数が
 * 有効になるものの、再起動すると既定値に戻り、次の保存でバックアップ世代がまとめて削除されていた。
 * 書き込みに失敗した場合は `ok: false` と、現在ディスク上にある値を返す。いまの値を読めない場合も、
 * 書き込まずに `ok: false` を返す（B963）。
 */
export async function writeAppPrefs(
  env: AppPrefsEnv,
  patch: Partial<AppPrefs>,
): Promise<AppPrefsFileWriteResult> {
  let current: AppPrefs;
  try {
    current = await readStoredPrefs(env);
  } catch (error) {
    return { ok: false, prefs: null, error };
  }
  const next = mergeAppPrefs(current, patch);
  const path = appPrefsPath(env.userDataDir);
  try {
    await env.fs.mkdir(dirname(path));
    // 一時ファイルに書き込み、fsync してから名前を変更する。途中で失敗しても前のファイルが残る。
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
 * 書き込みを 1 件ずつ順番に実行する関数（1-3）。`writeAppPrefs` は読み込み、併合、
 * 書き込みの順で処理するため、2 件を同時に実行すると、後からの書き込みが先の変更を含まずに
 * 上書きして消してしまう。設定画面の［保存］はアプリ全体設定と「保存とバックアップ」を連続して
 * 書き込み、初回ガイドも別に書き込むため、メインプロセスの入り口でこの関数を通して直列化する。
 * 前の書き込みが失敗しても次の書き込みは実行する。
 */
export interface SerialAppPrefsWriter {
  (patch: Partial<AppPrefs>): Promise<AppPrefsFileWriteResult>;
  readonly hasPending: () => boolean;
  /** 待機中に受けた書き込みも同じ上限内で待つ。false は時間切れ（書き込み成功の判定ではない）。 */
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

// アプリ全体設定を、設定ファイル（userData の `app-prefs.json`）とストアの間でやり取りする。
// 読み書きはここだけで行う。
// - 起動したら 1 度読み、ストアへ入れる（`SessionStoreActions.hydrateAppSettings`）。
//   利用者の変更ではないので、書き戻さない。
// - 利用者が変えたら、変えたものだけを書く。書けなければ理由を知らせ、ストアを設定ファイルの値へ
//   戻す。
//
// 初回のガイドの「今後表示しない」（`showFirstRunGuide`）も、ここを通る。

import type { StoreApi } from 'zustand/vanilla';

import type { AppPrefs, AppPrefsWriteResult } from '../../shell/ipc/contract';
import type { SessionStore } from '../state/store';
import { SETTINGS_SCOPE, type AppSettingKey, type AppSettings } from '../state/settings';

import { BACKUP_SETTINGS_STRINGS } from './strings';

/** 使う 2 つの関数。 */
export interface AppSettingsPrefsPort {
  readonly readAppPrefs: () => Promise<AppPrefs>;
  readonly writeAppPrefs: (patch: Partial<AppPrefs>) => Promise<AppPrefsWriteResult>;
}

/** アプリ側の設定から、店のアプリ全体設定を取り出す。 */
export function appSettingsFromPrefs(prefs: AppPrefs): AppSettings {
  return {
    snapDistancePx: prefs.snapDistancePx,
    renderFps: prefs.renderFps,
    vertexMarkerCap: prefs.vertexMarkerCap,
    undoStackSize: prefs.undoStackSize,
    showConflictGuide: prefs.showConflictGuide,
    showFirstRunGuide: prefs.showFirstRunGuide,
    fitNamesToArea: prefs.fitNamesToArea,
    sidebarListHeight: prefs.sidebarListHeight,
  };
}

/** アプリ全体設定を、設定ファイルの形式に変換する。自動保存の間隔と世代の数は含めない。 */
export function appPrefsPatchOf(settings: AppSettings): Pick<AppPrefs, AppSettingKey> {
  return {
    snapDistancePx: settings.snapDistancePx,
    renderFps: settings.renderFps,
    vertexMarkerCap: settings.vertexMarkerCap,
    undoStackSize: settings.undoStackSize,
    showConflictGuide: settings.showConflictGuide,
    showFirstRunGuide: settings.showFirstRunGuide,
    fitNamesToArea: settings.fitNamesToArea,
    sidebarListHeight: settings.sidebarListHeight,
  };
}

/** 購読の停止と、終了許可時に未送信の設定を主プロセスの直列キューへ送るためのインタフェース。 */
export interface AppSettingsSync {
  (): void;
  readonly flushPendingWrites: () => void;
}

/**
 * 読み書きを始める。返す関数で止める。
 *
 * @param onWriteFailed 書けなかったときに、理由を受け取る（状態行に出す）。
 */
export function startAppSettingsSync<S>(
  store: StoreApi<SessionStore<S>>,
  port: AppSettingsPrefsPort,
  onWriteFailed: (message: string) => void,
): AppSettingsSync {
  let alive = true;
  const initial = store.getState().appSettings;
  // 読み終わる前に利用者が変えたもの。読み終えても、これはストアの値を残す。
  const changedBeforeRead = new Set<AppSettingKey>();
  let read = false;
  // 設定ファイルにあると確かめた最後の値。書き込みが例外で終わったら、ここへ戻す。
  let onDisk: AppSettings | null = null;
  // 利用者が変更した項目のうち、まだ書き込んでいないもの。すべて書き込むと、読み込み完了前の
  // 変更によって、触っていない項目まで既定値で上書きされる。
  const pending = new Set<AppSettingKey>();
  // 書き込みは 1 本ずつ順に（主プロセスも順に並べるが、こちらでも追い越させない）。
  let tail: Promise<void> = Promise.resolve();
  // 終了時に未送信分を先に主プロセスへ送ったとき、古い予約が後発の変更を先取りしないようにする。
  let writeGeneration = 0;

  /**
   * 書き込めなかった項目を、設定ファイルの値へ戻す。ただし、書き込み待ちの間に利用者が再び
   * 変更していたら、その値を残す。戻すと、続く書き込みで古い値を書いてしまう。
   */
  const restore = (keys: readonly AppSettingKey[], patch: Partial<AppPrefs>): void => {
    const current = store.getState().appSettings;
    const untouched = keys.filter((k) => current[k] === patch[k]);
    if (!read) {
      // ディスクの値はこれから読む。ストアの値を残す印だけを外し、読み終えたときに戻す。
      for (const k of untouched) changedBeforeRead.delete(k);
      return;
    }
    const disk = onDisk;
    if (disk === null || untouched.length === 0) return;
    store.getState().hydrateAppSettings({
      ...current,
      ...Object.fromEntries(untouched.map((k) => [k, disk[k]])),
    });
  };

  const takePending = (): { readonly keys: readonly AppSettingKey[]; readonly patch: Partial<AppPrefs> } | null => {
    if (!alive || pending.size === 0) return null;
    const keys = [...pending];
    pending.clear();
    const all = appPrefsPatchOf(store.getState().appSettings);
    return { keys, patch: Object.fromEntries(keys.map((k) => [k, all[k]])) };
  };
  type Batch = NonNullable<ReturnType<typeof takePending>>;
  type WriteOutcome = { readonly result: AppPrefsWriteResult } | { readonly error: unknown };

  // 呼び出した時点で IPC を送る。応答を待つ前に例外を受け止め、未処理の reject にしない。
  const send = async (patch: Partial<AppPrefs>): Promise<WriteOutcome> => {
    try {
      return { result: await port.writeAppPrefs(patch) };
    } catch (error) {
      return { error };
    }
  };
  const settle = async ({ keys, patch }: Batch, response: Promise<WriteOutcome>): Promise<void> => {
    const outcome = await response;
    if (!alive) return;
    if ('error' in outcome) {
      restore(keys, patch);
      onWriteFailed(BACKUP_SETTINGS_STRINGS.writeFailed);
      return;
    }
    const { result } = outcome;
    if (result.prefs !== null) onDisk = appSettingsFromPrefs(result.prefs);
    if (result.ok) return;
    restore(keys, patch);
    onWriteFailed(result.message);
  };
  const write = (): void => {
    const generation = writeGeneration;
    tail = tail.then(async () => {
      if (generation !== writeGeneration) return;
      const batch = takePending();
      if (batch !== null) await settle(batch, send(batch.patch));
    });
  };

  // 終了してよいと決まった直後に、まだ送っていない分を送る。メインプロセスは受け取った順に書く。
  // 待つと、その間の新しい変更を見落とす。
  const flushPendingWrites = (): void => {
    const batch = takePending();
    if (batch === null) return;
    writeGeneration += 1;
    const response = send(batch.patch);
    tail = tail.then(() => settle(batch, response));
  };

  const unsubscribe = store.subscribe((state, prev) => {
    if (!alive) return;
    const change = state.lastSettingsChange;
    if (change === prev.lastSettingsChange || change === null) return;
    if (change.scope !== SETTINGS_SCOPE.App) return;
    const key = change.key as AppSettingKey;
    if (!read) changedBeforeRead.add(key);
    pending.add(key);
    write();
  });

  /** 読み終えた（読めなかった）ときにストアへ反映する。読み終わる前に変えたキーはストアの値を残す。 */
  const finishRead = (fromDisk: AppSettings): void => {
    read = true;
    const disk = onDisk ?? fromDisk; // 先に終わった書き込みの答えのほうが新しい。
    onDisk = disk;
    const current = store.getState().appSettings;
    store.getState().hydrateAppSettings({
      ...disk,
      ...Object.fromEntries([...changedBeforeRead].map((k) => [k, current[k]])),
    });
  };

  void port
    .readAppPrefs()
    .then((prefs) => {
      if (alive) finishRead(appSettingsFromPrefs(prefs));
    })
    .catch(() => {
      // 読めないときは既定値が返るので、ここへ来るのは、呼び出しそのものが壊れたときだけ。
      // 読み終えたことにして動かす。そうしないと、ガイドがずっと出ない。
      if (alive) finishRead(initial);
    });

  const stop = (): void => {
    alive = false;
    unsubscribe();
  };
  return Object.assign(stop, { flushPendingWrites });
}

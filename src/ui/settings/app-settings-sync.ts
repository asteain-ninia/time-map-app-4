// UI layer (settings): アプリ全体設定を、アプリ側の設定ファイル（userData の `app-prefs.json`）と
// 店のあいだで行き来させる（バグ狩り 2026-11-08-3 の 1-3）。
//
// **なぜ要るのか**: 設定の「アプリ全体設定」のタブ（吸着の距離・描画の頻度・頂点の印の上限・取り消しの
// 上限・使い方の表示 2 つ）は、画面の説明では「どのプロジェクトでも共通」で、要件でも FR-110
// 「アプリ全体に適用される設定」なのに、プロジェクトのファイル（`ui.app`）にしか入っていなかった。
// だから新規・別のファイル・起動し直しで黙って既定へ戻り、変えただけでプロジェクトに未保存の印が
// 付いた。置き場をアプリ側の設定ファイルへ移し、ここが唯一の読み書きの口になる:
//   - 起動したら 1 度読み、店へ丸ごと入れる（{@link SessionStoreActions.hydrateAppSettings}。
//     利用者の変更ではないので書き戻さない）。
//   - 利用者が変えたら（店の `lastSettingsChange` がアプリ全体の鍵）、変えた鍵だけを書く（丸ごと書くと、読み終わる前の変更が、触っていない鍵のディスクの値を既定で消す）。
//     書けなかったら理由を知らせ、店はディスクにある値へ戻す（書けなかった値を効かせない ――
//     「保存とバックアップ」と同じ決まり。`docs/ui-redesign/README.md` の裁定一覧 B-3）。
//
// 初回起動のガイドの「今後表示しない」も同じ鍵（`showFirstRunGuide`）なので、ここを通る
// （以前は `FirstRunGuide.tsx` が自分で読み書きしていた。§5.44 の写しを 1 つにした）。
//
// React も Electron も使わない（店と口だけ）。合成ルートが起動のときに 1 度呼ぶ。

import type { StoreApi } from 'zustand/vanilla';

import type { AppPrefs, AppPrefsWriteResult } from '../../shell/ipc/contract';
import type { SessionStore } from '../state/store';
import { SETTINGS_SCOPE, type AppSettingKey, type AppSettings } from '../state/settings';

import { BACKUP_SETTINGS_STRINGS } from './strings';

/** この口が使う `window.timeMapApi` の 2 つ（単体テストは偽物を渡す）。 */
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

/** ストアのアプリ全体設定を、アプリ側の設定への部分更新データに変換する（自動保存の間隔・世代数には触らない）。 */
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

/** 購読の停止口と、終了許可時に未送信の設定を主の直列の列へ送る口。 */
export interface AppSettingsSync {
  (): void;
  readonly flushPendingWrites: () => void;
}

/**
 * 読み書きを始める。返す関数で止める（止めたあとは書かない）。
 *
 * @param onWriteFailed 書けなかったときに理由（日本語）を受け取る。合成ルートは状態行へ出す。
 */
export function startAppSettingsSync<S>(
  store: StoreApi<SessionStore<S>>,
  port: AppSettingsPrefsPort,
  onWriteFailed: (message: string) => void,
): AppSettingsSync {
  let alive = true;
  const initial = store.getState().appSettings;
  // 読み終わる前に利用者が変えたキー（読み終えたら、このキーだけストアの値を残し、残りは読んだ
  // 値にする）。
  const changedBeforeRead = new Set<AppSettingKey>();
  let read = false;
  // 最後に確認できたディスク上の値。書き込みが例外で終わったとき（応答に値が無い）に、ここへ戻す。
  let onDisk: AppSettings | null = null;
  // まだ書き込んでいない、利用者が変えたキー。**書くのは変えたキーだけ**。6 項目を丸ごと書くと、読み
  // 終わる前の変更が、触っていないキー（「今後表示しない」など）をディスクの値からストアの既定値へ書き
  // 戻して消してしまう。
  const pending = new Set<AppSettingKey>();
  // 書き込みは 1 本ずつ順に（主プロセスも順に並べるが、こちらでも追い越させない）。
  let tail: Promise<void> = Promise.resolve();
  // 終了で未送信分を先に主へ送ったとき、古い予約は後発の変更を先取りしない。
  let writeGeneration = 0;

  /**
   * 書き込みに失敗した値は反映しない。書こうとしたキーのストアの値を、ディスク上の値へ戻す。ただし応答を
   * 待つ間に利用者が同じキーをまた変えていた場合（ストアの値が書こうとした値と違う場合）は、その新しい
   * 値を残す。続く書き込みがそれを書くためで、戻すと新しい値まで消し、続く書き込みもディスク上の値を
   * 書いてしまう（GPT の審査）。
   */
  const restore = (keys: readonly AppSettingKey[], patch: Partial<AppPrefs>): void => {
    const current = store.getState().appSettings;
    const untouched = keys.filter((k) => current[k] === patch[k]);
    if (!read) {
      // ディスクの値はこれから読む。店の値を残す印だけを外し、読み終えたときに戻す。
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

  // 呼んだ時点で IPC を送る。応答を待つ前に例外を受け止め、未処理の棄却にしない。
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

  // 未保存確認が許可した直後に、前の応答待ちでまだ送っていないキーを主へ送る。主は受け取った順に
  // 書くので、先の書き込みを追い越さない。応答の反映もこちらの列で順序を保つ。確認後にさらに
  // 待って、新しい編集中の変更を見落とす時間は作らない。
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

  /** 読み終えた（読めなかった）ときに店へ入れる。読み終わる前に変えた鍵は店の値を残す。 */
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
      // メインプロセスの API は読めなければ既定値を返すので、ここへ来るのは API そのものが
      // 壊れたときだけ。初期値に利用者の変更を重ねて動作させ、読み込み完了のフラグを立てる（ガイドが
      // 永久に表示されない状態を防ぐ）。
      if (alive) finishRead(initial);
    });

  const stop = (): void => {
    alive = false;
    unsubscribe();
  };
  return Object.assign(stop, { flushPendingWrites });
}

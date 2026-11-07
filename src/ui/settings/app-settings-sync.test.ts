// バグ狩り 2026-11-08-3 の 1-3: アプリ全体設定（吸着の距離・描画の頻度・頂点の印の上限・取り消しの
// 上限・重なりの板と起動時の使い方）は、プロジェクトのファイルではなく、この PC のアプリ側の設定
// （userData の `app-prefs.json`）に置く。起動したら読んで店へ入れ、利用者が変えたら書く。
// ここは店と口だけで見る（React も Electron も使わない）。

import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_APP_PREFS,
  type AppPrefs,
  type AppPrefsWriteResult,
} from '../../shell/ipc/contract';
import { DEFAULT_HISTORY_LIMIT } from '../../domain/command/history';
import { createSessionStore } from '../state/store';
import { DEFAULT_APP_SETTINGS } from '../state/settings';

import {
  appPrefsPatchOf,
  appSettingsFromPrefs,
  startAppSettingsSync,
  type AppSettingsPrefsPort,
} from './app-settings-sync';

interface TestDomain {
  readonly tag: string;
}

function makeStore() {
  return createSessionStore<TestDomain>({ initialDomain: { tag: 'd' } });
}

/** 記憶の中の口。`read` は渡した値を返し、`write` は併合して覚える。 */
function memoryPort(initial: AppPrefs, options: { readonly failWrite?: boolean } = {}) {
  let disk: AppPrefs = initial;
  const writes: Partial<AppPrefs>[] = [];
  let releaseRead: (() => void) | null = null;
  const readGate = new Promise<void>((done) => {
    releaseRead = done;
  });
  const port: AppSettingsPrefsPort = {
    readAppPrefs: async () => {
      await readGate;
      return disk;
    },
    writeAppPrefs: async (patch): Promise<AppPrefsWriteResult> => {
      writes.push(patch);
      if (options.failWrite === true) return { ok: false, prefs: disk, message: '書けませんでした' };
      disk = { ...disk, ...patch };
      return { ok: true, prefs: disk };
    },
  };
  return {
    port,
    writes,
    disk: () => disk,
    releaseRead: () => releaseRead?.(),
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe('既定（1-3）', () => {
  it('店の既定とアプリ側の設定の既定は同じ値（単一の真実源）', () => {
    expect(appSettingsFromPrefs(DEFAULT_APP_PREFS)).toEqual(DEFAULT_APP_SETTINGS);
    expect(DEFAULT_APP_PREFS.undoStackSize).toBe(DEFAULT_HISTORY_LIMIT);
  });

  it('書く中身はアプリ全体設定の 6 項目だけ（自動保存の間隔・世代数には触らない）', () => {
    const patch = appPrefsPatchOf({ ...DEFAULT_APP_SETTINGS, snapDistancePx: 12 });
    expect(Object.keys(patch).sort()).toEqual(
      ['renderFps', 'showConflictGuide', 'showFirstRunGuide', 'snapDistancePx', 'undoStackSize', 'vertexMarkerCap'].sort(),
    );
    expect(patch.snapDistancePx).toBe(12);
  });
});

describe('起動したら読んで店へ入れる（1-3）', () => {
  it('読んだ値が店に入り、プロジェクトは未保存にならず、利用者の変更としても数えない', async () => {
    const store = makeStore();
    const mem = memoryPort({ ...DEFAULT_APP_PREFS, snapDistancePx: 12, vertexMarkerCap: 3000, undoStackSize: 7 });
    const stop = startAppSettingsSync(store, mem.port, () => {});
    expect(store.getState().appSettingsHydrated).toBe(false);
    mem.releaseRead();
    await flush();
    const s = store.getState();
    expect(s.appSettings).toMatchObject({ snapDistancePx: 12, vertexMarkerCap: 3000, undoStackSize: 7 });
    expect(s.appSettingsHydrated).toBe(true);
    expect(s.projectDirty).toBe(false);
    expect(s.lastSettingsChange).toBeNull();
    expect(mem.writes).toEqual([]); // 読んだだけで書き戻さない
    stop();
  });

  it('読み終わる前に利用者が変えた値は、読んだ値で上書きしない', async () => {
    const store = makeStore();
    const mem = memoryPort({ ...DEFAULT_APP_PREFS, snapDistancePx: 12 });
    const stop = startAppSettingsSync(store, mem.port, () => {});
    store.getState().updateAppSetting('snapDistancePx', 33);
    mem.releaseRead();
    await flush();
    expect(store.getState().appSettings.snapDistancePx).toBe(33);
    expect(mem.disk().snapDistancePx).toBe(33);
    stop();
  });
});

describe('読み終わる前の変更が、触っていない鍵を既定で上書きしない（1-3）', () => {
  it('「今後表示しない」を押してあるディスクで、読み終わる前に吸着の距離だけ変えても、使い方は出さないまま', async () => {
    const store = makeStore();
    const mem = memoryPort({ ...DEFAULT_APP_PREFS, showFirstRunGuide: false, undoStackSize: 7 });
    const stop = startAppSettingsSync(store, mem.port, () => {});
    store.getState().updateAppSetting('snapDistancePx', 33);
    await flush();
    mem.releaseRead();
    await flush();
    expect(mem.disk()).toMatchObject({ snapDistancePx: 33, showFirstRunGuide: false, undoStackSize: 7 });
    expect(store.getState().appSettings).toMatchObject({
      snapDistancePx: 33,
      showFirstRunGuide: false,
      undoStackSize: 7,
    });
    stop();
  });

  it('書くのは変えた鍵だけ', async () => {
    const store = makeStore();
    const mem = memoryPort(DEFAULT_APP_PREFS);
    const stop = startAppSettingsSync(store, mem.port, () => {});
    mem.releaseRead();
    await flush();
    store.getState().updateAppSetting('vertexMarkerCap', 3000);
    await flush();
    expect(mem.writes).toEqual([{ vertexMarkerCap: 3000 }]);
    stop();
  });
});

describe('利用者が変えたら書く（1-3）', () => {
  it('変えた値を書き、プロジェクトは未保存にならない', async () => {
    const store = makeStore();
    const mem = memoryPort(DEFAULT_APP_PREFS);
    const stop = startAppSettingsSync(store, mem.port, () => {});
    mem.releaseRead();
    await flush();
    store.getState().updateAppSetting('snapDistancePx', 12);
    store.getState().updateAppSetting('undoStackSize', 7);
    await flush();
    expect(mem.disk()).toMatchObject({ snapDistancePx: 12, undoStackSize: 7 });
    expect(store.getState().projectDirty).toBe(false);
    stop();
  });

  it('プロジェクトの読み込み・新規ではアプリ全体設定は変わらず、書きもしない', async () => {
    const store = makeStore();
    const mem = memoryPort({ ...DEFAULT_APP_PREFS, snapDistancePx: 12 });
    const stop = startAppSettingsSync(store, mem.port, () => {});
    mem.releaseRead();
    await flush();
    const writesBefore = mem.writes.length;
    store.getState().reflectLoadedProject({ tag: 'other' }, {});
    await flush();
    expect(store.getState().appSettings.snapDistancePx).toBe(12);
    expect(mem.writes.length).toBe(writesBefore);
    stop();
  });

  it('書けなかったら理由を知らせ、店はディスクにある値へ戻す（書けなかった値を効かせない）', async () => {
    const store = makeStore();
    const mem = memoryPort(DEFAULT_APP_PREFS, { failWrite: true });
    const failed = vi.fn();
    const stop = startAppSettingsSync(store, mem.port, failed);
    mem.releaseRead();
    await flush();
    store.getState().updateAppSetting('snapDistancePx', 12);
    await flush();
    expect(failed).toHaveBeenCalledWith('書けませんでした');
    expect(store.getState().appSettings.snapDistancePx).toBe(50);
    stop();
  });

  it('止めたあとは書かない', async () => {
    const store = makeStore();
    const mem = memoryPort(DEFAULT_APP_PREFS);
    const stop = startAppSettingsSync(store, mem.port, () => {});
    mem.releaseRead();
    await flush();
    stop();
    store.getState().updateAppSetting('snapDistancePx', 12);
    await flush();
    expect(mem.writes).toEqual([]);
  });
});

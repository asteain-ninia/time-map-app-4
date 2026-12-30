// バグ狩り 2026-11-08-3 の 1-3: アプリ全体設定（吸着の距離・描画の頻度・頂点の印の上限・取り消しの
// 上限・重なりの板と起動時の使い方）は、プロジェクトのファイルではなく、この PC のアプリ側の設定
// （userData の `app-prefs.json`）に置く。起動したら読み込んでストアへ入れ、利用者が変えたら
// 保存する。ここはストアと口だけで検証する（React も Electron も使わない）。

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

  it('書く中身はアプリ全体設定の 7 項目だけ（自動保存の間隔・世代数には触らない）', () => {
    const patch = appPrefsPatchOf({ ...DEFAULT_APP_SETTINGS, snapDistancePx: 12 });
    expect(Object.keys(patch).sort()).toEqual(
      ['fitNamesToArea', 'renderFps', 'showConflictGuide', 'showFirstRunGuide', 'sidebarListHeight', 'snapDistancePx', 'undoStackSize', 'vertexMarkerCap'].sort(),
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
    let disk: AppPrefs = { ...DEFAULT_APP_PREFS, snapDistancePx: 12 };
    const release = { read: (): void => undefined, write: (): void => undefined };
    // 読み取りは変える前の値を返し、書き込みはその間、答えを返さない。
    const port: AppSettingsPrefsPort = {
      readAppPrefs: () => {
        const atStart = disk;
        return new Promise((done) => { release.read = () => done(atStart); });
      },
      writeAppPrefs: (patch) =>
        new Promise((done) => {
          release.write = () => {
            disk = { ...disk, ...patch };
            done({ ok: true, prefs: disk });
          };
        }),
    };
    const stop = startAppSettingsSync(store, port, () => {});
    store.getState().updateAppSetting('snapDistancePx', 33);
    await flush();
    release.read();
    await flush();
    expect(store.getState().appSettingsHydrated).toBe(true);
    expect(store.getState().appSettings.snapDistancePx).toBe(33);
    release.write();
    await flush();
    expect(store.getState().appSettings.snapDistancePx).toBe(33);
    expect(disk.snapDistancePx).toBe(33);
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

it('B1059: 境界の既定への復帰はアプリ設定だけに書き、失敗時は元の位置に戻す', async () => {
  for (const failWrite of [false, true]) {
    const store = makeStore();
    const initial = { ...DEFAULT_APP_PREFS, sidebarListHeight: 320, renderFps: 30 };
    const mem = memoryPort(initial, { failWrite });
    const stop = startAppSettingsSync(store, mem.port, () => {});
    mem.releaseRead();
    await flush();
    const domain = store.getState().domain;
    store.getState().updateAppSetting('sidebarListHeight', null);
    await flush();
    expect(mem.writes).toEqual([{ sidebarListHeight: null }]);
    expect(mem.disk()).toEqual({ ...initial, sidebarListHeight: failWrite ? 320 : null });
    expect(store.getState().appSettings.sidebarListHeight).toBe(failWrite ? 320 : null);
    expect(store.getState().domain).toBe(domain);
    expect(store.getState().projectDirty).toBe(false);
    stop();
  }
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

// GPT の審査（1-3 の手直し）: 先の書き込みが失敗したとき、応答を待つ間に同じ項目を再び変更していた
// 場合、その新しい値までストアからディスクの値へ戻し、続く書き込みでもディスクの値を書き
// 込んでいた。
describe('書けなかった値を戻すのは、そのあと変えていない項目だけ（1-3）', () => {
  it('ディスク 50、12 を書く応答待ちに 33 へ変え、12 だけ失敗 → 店もディスクも 33', async () => {
    const store = makeStore();
    let disk: AppPrefs = DEFAULT_APP_PREFS;
    const writes: Partial<AppPrefs>[] = [];
    const gate: { release: () => void } = { release: () => undefined };
    const port: AppSettingsPrefsPort = {
      readAppPrefs: async () => disk,
      writeAppPrefs: async (patch) => {
        writes.push(patch);
        if (writes.length === 1) {
          await new Promise<void>((done) => {
            gate.release = done;
          });
          return { ok: false, prefs: disk, message: '書けませんでした' };
        }
        disk = { ...disk, ...patch };
        return { ok: true, prefs: disk };
      },
    };
    const failed = vi.fn();
    const stop = startAppSettingsSync(store, port, failed);
    await flush();
    store.getState().updateAppSetting('snapDistancePx', 12);
    await flush();
    store.getState().updateAppSetting('snapDistancePx', 33);
    await flush();
    gate.release();
    await flush();
    await flush();
    expect(failed).toHaveBeenCalledWith('書けませんでした');
    expect(store.getState().appSettings.snapDistancePx).toBe(33);
    expect(writes).toEqual([{ snapDistancePx: 12 }, { snapDistancePx: 33 }]);
    expect(disk.snapDistancePx).toBe(33);
    stop();
  });
});

// B963: 設定ファイルが読めず、ディスクの値が分からないまま断られたら、前に読んだ値へ戻す。
it('ディスクの値が分からない失敗では、前に読んだ値へ戻す（B963）', async () => {
  const store = makeStore();
  const failed = vi.fn();
  const stop = startAppSettingsSync(store, {
    readAppPrefs: async () => ({ ...DEFAULT_APP_PREFS, snapDistancePx: 20 }),
    writeAppPrefs: async () => ({ ok: false, prefs: null, message: '書けませんでした' }),
  }, failed);
  await flush();
  store.getState().updateAppSetting('snapDistancePx', 33);
  await flush();
  await flush();
  expect(failed).toHaveBeenCalledWith('書けませんでした');
  expect(store.getState().appSettings.snapDistancePx).toBe(20);
  stop();
});

// B607: 書き込みの口が答えを返さず例外で終わっても、書けなかった値を効かせない。
describe('書き込みが例外で終わったときも、店はディスクにある値へ戻る（B607）', () => {
  /** 書き込みのたびに `outcomes` を順に使う口。`throw` は何も書かずに例外で終わる。 */
  function throwingPort(initial: AppPrefs, outcomes: ('ok' | 'throw')[], readFails = false) {
    let disk = initial;
    const gates = { read: (): void => undefined, write: (): void => undefined };
    const readGate = new Promise<void>((done) => { gates.read = done; });
    const writeGate = new Promise<void>((done) => { gates.write = done; });
    const port: AppSettingsPrefsPort = {
      readAppPrefs: async () => {
        const atStart = disk; // 読んだ値の応答だけが遅れる（後の書き込みは入らない）。
        await readGate;
        if (readFails) throw new Error('読めない');
        return atStart;
      },
      writeAppPrefs: async (patch) => {
        await writeGate;
        if (outcomes.shift() === 'throw') throw new Error('口が壊れた');
        disk = { ...disk, ...patch };
        return { ok: true, prefs: disk };
      },
    };
    return { port, disk: () => disk, releaseRead: () => gates.read(), releaseWrite: () => gates.write() };
  }
  const settle = async (): Promise<void> => {
    await flush();
    await flush();
  };

  it('読み終える前に書けた値があれば、遅れて届いた古い読み取りの値ではなく、書けた値へ戻す', async () => {
    const store = makeStore();
    const mem = throwingPort({ ...DEFAULT_APP_PREFS, snapDistancePx: 50 }, ['ok', 'throw']);
    const stop = startAppSettingsSync(store, mem.port, vi.fn());
    mem.releaseWrite();
    store.getState().updateAppSetting('snapDistancePx', 33);
    await settle();
    store.getState().updateAppSetting('snapDistancePx', 12);
    await settle();
    mem.releaseRead();
    await settle();
    expect(mem.disk().snapDistancePx).toBe(33);
    expect(store.getState().appSettings.snapDistancePx).toBe(33);
    stop();
  });

  it('先に書けた値へ戻し、書けなかったことを知らせる（例外の英語の文は出さない。B916）', async () => {
    const store = makeStore();
    const mem = throwingPort({ ...DEFAULT_APP_PREFS, snapDistancePx: 20, undoStackSize: 7 }, ['ok', 'throw']);
    const failed = vi.fn();
    const stop = startAppSettingsSync(store, mem.port, failed);
    mem.releaseRead();
    mem.releaseWrite();
    await settle();
    store.getState().updateAppSetting('snapDistancePx', 33);
    await settle();
    store.getState().updateAppSetting('snapDistancePx', 12);
    await settle();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0]?.[0]).toBe('設定をファイルに書き込めませんでした。値は変更していません。');
    expect(mem.disk().snapDistancePx).toBe(33);
    expect(store.getState().appSettings).toMatchObject({ snapDistancePx: 33, undoStackSize: 7 });
    stop();
  });

  it('応答を待つ間に変えた新しい値は残り、続けて書く', async () => {
    const store = makeStore();
    const mem = throwingPort(DEFAULT_APP_PREFS, ['throw', 'ok']);
    const stop = startAppSettingsSync(store, mem.port, () => {});
    mem.releaseRead();
    await settle();
    store.getState().updateAppSetting('snapDistancePx', 12);
    await settle();
    store.getState().updateAppSetting('snapDistancePx', 33);
    mem.releaseWrite();
    await settle();
    expect(store.getState().appSettings.snapDistancePx).toBe(33);
    expect(mem.disk().snapDistancePx).toBe(33);
    stop();
  });

  it.each([
    ['読めたらディスクの値', false, 20],
    ['読めなければ始めの値', true, DEFAULT_APP_SETTINGS.snapDistancePx],
  ])('読み終わる前の書き込みが例外で終わったら、%sになり、それまで読み終えた扱いにしない', async (_name, readFails, expected) => {
    const store = makeStore();
    const mem = throwingPort({ ...DEFAULT_APP_PREFS, snapDistancePx: 20 }, ['throw'], readFails);
    const stop = startAppSettingsSync(store, mem.port, () => {});
    store.getState().updateAppSetting('snapDistancePx', 12);
    mem.releaseWrite();
    await settle();
    expect(store.getState().appSettingsHydrated).toBe(false);
    mem.releaseRead();
    await settle();
    expect(store.getState().appSettings.snapDistancePx).toBe(expected);
    expect(store.getState().appSettingsHydrated).toBe(true);
    stop();
  });
});

describe('終了許可時の未送信分の発送', () => {
  it('先の失敗と終了許可後に残った変更を追い越さず、各応答を頼んだ順に反映する', async () => {
    const store = makeStore();
    let disk: AppPrefs = DEFAULT_APP_PREFS;
    const writes: Partial<AppPrefs>[] = [];
    const releases: ((ok: boolean) => void)[] = [];
    const sync = startAppSettingsSync(store, {
      readAppPrefs: async () => disk,
      writeAppPrefs: patch => {
        writes.push(patch);
        return new Promise<AppPrefsWriteResult>(resolve => {
          releases.push(ok => {
            if (ok) disk = { ...disk, ...patch };
            resolve(ok ? { ok, prefs: disk } : { ok, prefs: disk, message: '失敗' });
          });
        });
      },
    }, vi.fn());
    const tick = async () => { await flush(); await flush(); await flush(); };
    await tick();
    store.getState().updateAppSetting('snapDistancePx', 12);
    await tick();
    store.getState().updateAppSetting('snapDistancePx', 33);
    store.getState().updateAppSetting('showFirstRunGuide', false);
    expect(writes).toEqual([{ snapDistancePx: 12 }]);

    sync.flushPendingWrites();
    sync.flushPendingWrites(); // 重複の終了要求でも同じ鍵を送り直さない。
    expect(writes).toEqual([{ snapDistancePx: 12 }, { snapDistancePx: 33, showFirstRunGuide: false }]);

    // 終了が中断された場合の後発の編集。先の応答を反映するまでこの鍵は送らない。
    store.getState().updateAppSetting('snapDistancePx', 40);
    releases.shift()!(false);
    await tick();
    expect(store.getState().appSettings.snapDistancePx).toBe(40);
    expect(writes).toHaveLength(2);
    releases.shift()!(true);
    await tick();
    expect(writes).toEqual([{ snapDistancePx: 12 }, { snapDistancePx: 33, showFirstRunGuide: false }, { snapDistancePx: 40 }]);
    releases.shift()!(true);
    await tick();
    expect(disk).toMatchObject({ snapDistancePx: 40, showFirstRunGuide: false });
    expect(store.getState().appSettings).toMatchObject({ snapDistancePx: 40, showFirstRunGuide: false });
    sync();
  });
});

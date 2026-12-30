// アプリ側の設定ファイル（userData の JSON 1 枚）の読み書きを固定する。
//
// **守りたいのは「壊れていても起動を止めない」こと**（増分 6 の手直し / 決定 (2)）。
// 初回はファイルが無いのがふつうで、それは異常ではない。壊れた JSON や手で書き換えた値も
// 既定へ倒す ―― 覚え書き 1 つのためにアプリが起動しないのは割に合わない。

import { describe, expect, it } from 'vitest';

import {
  AUTO_SAVE_INTERVAL_MINUTES_RANGE,
  BACKUP_GENERATIONS_RANGE,
  DEFAULT_APP_PREFS,
} from '../ipc/contract';
import { DEFAULT_AUTO_SAVE_INTERVAL_MS } from './autosave';
import { DEFAULT_MAX_GENERATIONS } from './backup';

import {
  APP_PREFS_FILE,
  appPrefsPath,
  mergeAppPrefs,
  parseAppPrefs,
  readAppPrefs,
  serialAppPrefsWriter,
  writeAppPrefs,
  type AppPrefsEnv,
  type AppPrefsFs,
} from './app-prefs';

/**
 * メモリ上の fs（注入して物理ディスクに触れない）。書き込みは本物と同じ手順（一時ファイルを開く →
 * 書く → fsync → 閉じる → 名前の付け替え）で、`failWriteAfter` を渡すと、一時ファイルへその
 * 文字数だけ書いたところで失敗する（容量切れ・電源断の再現）。
 */
function memoryFs(
  initial: Record<string, string> = {},
  failWriteAfter?: number,
): AppPrefsFs & {
  readonly files: Map<string, string>;
} {
  const files = new Map(Object.entries(initial));
  const decoder = new TextDecoder();
  let seq = 0;
  return {
    files,
    readFile: async (path) => {
      const text = files.get(path);
      if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      return text;
    },
    wait: async () => {},
    atomic: {
      open: async (path) => {
        files.set(path, ''); // 'w' で開く ＝ 中身を空にする（本物の writeFile と同じ）
        return path;
      },
      write: async (handle, data) => {
        const text = decoder.decode(data);
        if (failWriteAfter !== undefined) {
          files.set(handle as string, text.slice(0, failWriteAfter));
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        }
        files.set(handle as string, text);
      },
      fsync: async () => {},
      close: async () => {},
      rename: async (from, to) => {
        const text = files.get(from);
        if (text === undefined) throw new Error(`ENOENT: ${from}`);
        files.set(to, text);
        files.delete(from);
      },
      unlink: async (path) => {
        files.delete(path);
      },
    },
    token: () => `t${String(++seq)}`,
    mkdir: async () => {},
  };
}

const DIR = '/userData';
const PATH = appPrefsPath(DIR);

describe('置き場', () => {
  it('userData の直下の 1 枚', () => {
    expect(PATH.endsWith(APP_PREFS_FILE)).toBe(true);
  });
});

describe('解釈（壊れていても既定へ倒す）', () => {
  it('素直な JSON はそのまま読む', () => {
    expect(parseAppPrefs('{"showFirstRunGuide":false}')).toEqual({
      ...DEFAULT_APP_PREFS,
      showFirstRunGuide: false,
    });
  });

  it('壊れた JSON・配列・null は既定', () => {
    for (const text of ['', '{', '[]', 'null', '3']) {
      expect(parseAppPrefs(text), text).toEqual(DEFAULT_APP_PREFS);
    }
  });

  it('知らない鍵は捨て、欠けた鍵は既定で埋める', () => {
    expect(parseAppPrefs('{"unknown":1}')).toEqual(DEFAULT_APP_PREFS);
    expect(parseAppPrefs('{"showFirstRunGuide":"no"}')).toEqual(DEFAULT_APP_PREFS);
  });
});

describe('併合', () => {
  it('渡された鍵だけを差し替える', () => {
    expect(mergeAppPrefs(DEFAULT_APP_PREFS, {})).toEqual(DEFAULT_APP_PREFS);
    expect(mergeAppPrefs(DEFAULT_APP_PREFS, { showFirstRunGuide: false })).toEqual({
      ...DEFAULT_APP_PREFS,
      showFirstRunGuide: false,
    });
    expect(
      mergeAppPrefs(DEFAULT_APP_PREFS, { autoSaveIntervalMinutes: 10, backupGenerations: 20 }),
    ).toEqual({ ...DEFAULT_APP_PREFS, autoSaveIntervalMinutes: 10, backupGenerations: 20 });
  });

  it('範囲外・整数でない値は今の値のまま（主プロセスの入口として信用しない）', () => {
    const current = { ...DEFAULT_APP_PREFS, autoSaveIntervalMinutes: 7, backupGenerations: 3 };
    for (const bad of [0, -1, 1.5, Number.NaN, AUTO_SAVE_INTERVAL_MINUTES_RANGE.max + 1]) {
      expect(mergeAppPrefs(current, { autoSaveIntervalMinutes: bad }).autoSaveIntervalMinutes).toBe(7);
    }
    for (const bad of [0, 1, 2.5, BACKUP_GENERATIONS_RANGE.max + 1]) {
      expect(mergeAppPrefs(current, { backupGenerations: bad }).backupGenerations).toBe(3);
    }
  });
});

describe('自動保存の間隔と世代数（増分 8D）', () => {
  it('既定は FR-108 の 5 分・10 世代で、主プロセスの既定と同じ値', () => {
    expect(DEFAULT_APP_PREFS.autoSaveIntervalMinutes * 60 * 1000).toBe(DEFAULT_AUTO_SAVE_INTERVAL_MS);
    expect(DEFAULT_APP_PREFS.backupGenerations).toBe(DEFAULT_MAX_GENERATIONS);
  });

  it('範囲内の整数だけを読む（手で書き換えたファイルの 0 分・1 億世代は既定へ倒す）', () => {
    expect(parseAppPrefs('{"autoSaveIntervalMinutes":10,"backupGenerations":20}')).toEqual({
      ...DEFAULT_APP_PREFS,
      autoSaveIntervalMinutes: 10,
      backupGenerations: 20,
    });
    expect(parseAppPrefs('{"autoSaveIntervalMinutes":0,"backupGenerations":100000000}')).toEqual(
      DEFAULT_APP_PREFS,
    );
    expect(parseAppPrefs('{"autoSaveIntervalMinutes":"10","backupGenerations":2.5}')).toEqual(
      DEFAULT_APP_PREFS,
    );
  });

  it('世代数の下限は 2。下限より小さい値は、ほかの範囲外の値と同じく既定で読む', () => {
    expect(BACKUP_GENERATIONS_RANGE.min).toBe(2);
    expect(parseAppPrefs('{"backupGenerations":2}').backupGenerations).toBe(2);
    expect(parseAppPrefs('{"backupGenerations":1}').backupGenerations).toBe(DEFAULT_APP_PREFS.backupGenerations);
    expect(parseAppPrefs('{"backupGenerations":0}').backupGenerations).toBe(DEFAULT_APP_PREFS.backupGenerations);
  });
});

describe('読み書き（失敗を例外にしない）', () => {
  it('ファイルが無ければ既定', async () => {
    const env: AppPrefsEnv = { fs: memoryFs(), userDataDir: DIR };
    await expect(readAppPrefs(env)).resolves.toEqual(DEFAULT_APP_PREFS);
  });

  it('書いたものを読み戻せる', async () => {
    const env: AppPrefsEnv = { fs: memoryFs(), userDataDir: DIR };
    await expect(writeAppPrefs(env, { showFirstRunGuide: false })).resolves.toEqual({
      ok: true,
      prefs: { ...DEFAULT_APP_PREFS, showFirstRunGuide: false },
    });
    await expect(readAppPrefs(env)).resolves.toEqual({
      ...DEFAULT_APP_PREFS,
      showFirstRunGuide: false,
    });
  });

  it('書けなくても投げないが、失敗と理由と「いまディスクにある値」を返す（増分 8D の手直し）', async () => {
    const fs = memoryFs();
    const env: AppPrefsEnv = {
      fs: {
        ...fs,
        atomic: {
          ...fs.atomic,
          open: async () => {
            throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
          },
        },
      },
      userDataDir: DIR,
    };
    const result = await writeAppPrefs(env, { showFirstRunGuide: false, backupGenerations: 50 });
    expect(result.ok).toBe(false);
    // 返す値は書こうとした値ではなく、いま効いている（ディスクの）値。
    expect(result.prefs).toEqual(DEFAULT_APP_PREFS);
    if (!result.ok) expect(result.error).toMatchObject({ code: 'EACCES', message: 'EACCES: permission denied' });
    // 覚え書きは残らない。
    await expect(readAppPrefs(env)).resolves.toEqual(DEFAULT_APP_PREFS);
  });

  it('書く途中で失敗しても前の設定ファイルは壊れない（一時ファイル → 名前の付け替え。増分 8D の再手直し）', async () => {
    // 世代数 50 を書けている状態。
    const ok = memoryFs();
    const env: AppPrefsEnv = { fs: ok, userDataDir: DIR };
    expect((await writeAppPrefs(env, { backupGenerations: 50 })).ok).toBe(true);
    const before = ok.files.get(PATH);

    // 次の書き込み（間隔だけ）が途中で失敗する（数文字だけ書いて ENOSPC）。
    const failing: AppPrefsEnv = { fs: { ...memoryFs(Object.fromEntries(ok.files), 6) }, userDataDir: DIR };
    const result = await writeAppPrefs(failing, { autoSaveIntervalMinutes: 30 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ code: 'ENOSPC' });
    // 設定ファイルは書く前のまま（「値は変えていません」のとおり）。読み直しても世代数は 50 で、
    // 既定の 10 へは戻らない（戻ると次の保存で古い世代が確認なしに消える）。
    const fsAfter = failing.fs as ReturnType<typeof memoryFs>;
    expect(fsAfter.files.get(PATH)).toBe(before);
    await expect(readAppPrefs(failing)).resolves.toMatchObject({ backupGenerations: 50 });
    // 書きかけの一時ファイルも残さない。
    expect([...fsAfter.files.keys()]).toEqual([PATH]);
  });

  it('読めない（権限が無い）ときは、既定と区別できるように例外を投げる（B963）', async () => {
    const env: AppPrefsEnv = {
      fs: {
        ...memoryFs(),
        readFile: async () => {
          throw new Error('EACCES');
        },
      },
      userDataDir: DIR,
    };
    await expect(readAppPrefs(env)).rejects.toThrow('EACCES');
  });
});

// B963: 「読めない」を「ファイルが無い」と同じに扱うと、変えた 1 項目に既定値を重ねて書き、ほかの項目が消える。
describe('設定ファイルが読めないときは、既定値で上書きしない（B963）', () => {
  const STORED = JSON.stringify({ ...DEFAULT_APP_PREFS, backupGenerations: 50, snapDistancePx: 12 });

  /** 始めの `failures` 回だけ `code` で読めない fs。書き込みはできる。 */
  function lockedFs(code: string, failures: number): ReturnType<typeof memoryFs> & { readonly waits: number[] } {
    const fs = memoryFs({ [PATH]: STORED });
    const waits: number[] = [];
    let left = failures;
    return {
      ...fs,
      waits,
      wait: async (ms) => { waits.push(ms); },
      readFile: async (path) => {
        if (left > 0) {
          left -= 1;
          throw Object.assign(new Error(`${code}: ${path}`), { code });
        }
        return fs.readFile(path);
      },
    };
  }

  it.each(['EBUSY', 'EPERM', 'EACCES'])('%s で読めないままなら、書かずに失敗を返す', async (code) => {
    const fs = lockedFs(code, Number.POSITIVE_INFINITY);
    const result = await writeAppPrefs({ fs, userDataDir: DIR }, { autoSaveIntervalMinutes: 30 });
    expect(fs.files.get(PATH)).toBe(STORED);
    expect(result).toMatchObject({ ok: false, prefs: null, error: { code } });
  });

  it('少し置いて読めたら、ほかの項目を残して書く', async () => {
    const fs = lockedFs('EBUSY', 1);
    const result = await writeAppPrefs({ fs, userDataDir: DIR }, { autoSaveIntervalMinutes: 30 });
    expect(result.ok).toBe(true);
    expect(fs.waits).toHaveLength(1);
    expect(parseAppPrefs(fs.files.get(PATH)!)).toMatchObject({
      autoSaveIntervalMinutes: 30, backupGenerations: 50, snapDistancePx: 12,
    });
  });

  it('読むだけのときも、少し置いて読み直す', async () => {
    const fs = lockedFs('EBUSY', 1);
    await expect(readAppPrefs({ fs, userDataDir: DIR })).resolves.toMatchObject({ backupGenerations: 50 });
  });

  it('ファイルが無い・壊れているときは、待たずに既定値へ重ねて書く', async () => {
    for (const files of [{}, { [PATH]: '{"backupGen' }]) {
      const waits: number[] = [];
      const fs = { ...memoryFs(files), wait: async (ms: number) => { waits.push(ms); } };
      await expect(writeAppPrefs({ fs, userDataDir: DIR }, { snapDistancePx: 12 })).resolves.toEqual({
        ok: true, prefs: { ...DEFAULT_APP_PREFS, snapDistancePx: 12 },
      });
      expect(waits).toEqual([]);
    }
  });
});

// バグ狩り 2026-11-08-3 の 1-3: アプリ全体設定（吸着の距離・描画の頻度・頂点の印の上限・取り消しの
// 上限・重なりのパネルの使い方）がプロジェクトファイルに含まれていたため、新規作成・別ファイルの
// 読み込み・再起動で意図せず変わっていた。保存先をこのファイルへ移す。
describe('アプリ全体設定（1-3）', () => {
  it('既定は FR-110 / FR-74 / FR-118 の既定（50px・60FPS・2000・100・使い方を出す）', () => {
    expect(DEFAULT_APP_PREFS).toMatchObject({
      snapDistancePx: 50,
      renderFps: 60,
      vertexMarkerCap: 2000,
      undoStackSize: 100,
      showConflictGuide: true,
      fitNamesToArea: true,
    });
  });

  it('右サイドバーの境界の位置（B979）: 正の整数だけを読み、ほかは「動かしていない」とみなす', () => {
    expect(parseAppPrefs('{"sidebarListHeight":320}').sidebarListHeight).toBe(320);
    for (const bad of ['0', '-5', '12.5', '"320"', '1e9', 'null']) {
      expect(parseAppPrefs(`{"sidebarListHeight":${bad}}`).sidebarListHeight, bad).toBeNull();
    }
    const moved = mergeAppPrefs(DEFAULT_APP_PREFS, { sidebarListHeight: 320 });
    expect(moved.sidebarListHeight).toBe(320);
    // ほかの設定を書いても消えない。
    expect(mergeAppPrefs(moved, { renderFps: 30 }).sidebarListHeight).toBe(320);
  });

  it('B1059: 明示したnullは保存先の境界を既定に戻し、省略と不正値は旧位置を保つ', () => {
    const moved = mergeAppPrefs(DEFAULT_APP_PREFS, { sidebarListHeight: 320 });
    expect(mergeAppPrefs(moved, { sidebarListHeight: null }).sidebarListHeight).toBeNull();
    expect(mergeAppPrefs(moved, { sidebarListHeight: -5 }).sidebarListHeight).toBe(320);
    expect(mergeAppPrefs(moved, { renderFps: 30 }).sidebarListHeight).toBe(320);
  });

  it('書いた値を読み戻せる', () => {
    const text = JSON.stringify({
      snapDistancePx: 12,
      renderFps: 30,
      vertexMarkerCap: 3000,
      undoStackSize: 7,
      showConflictGuide: false,
      fitNamesToArea: false,
    });
    expect(parseAppPrefs(text)).toEqual({
      ...DEFAULT_APP_PREFS,
      snapDistancePx: 12,
      renderFps: 30,
      vertexMarkerCap: 3000,
      undoStackSize: 7,
      showConflictGuide: false,
      fitNamesToArea: false,
    });
  });

  it('範囲外・型違いは読むときは既定、併合では今の値のまま（保存ファイルの読み込みと同じ規則）', () => {
    const broken = JSON.stringify({
      snapDistancePx: -1,
      renderFps: 0,
      vertexMarkerCap: 1.5,
      undoStackSize: 0,
      showConflictGuide: 'no',
      fitNamesToArea: 'no',
    });
    expect(parseAppPrefs(broken)).toEqual(DEFAULT_APP_PREFS);
    const current = { ...DEFAULT_APP_PREFS, snapDistancePx: 12, renderFps: 30, vertexMarkerCap: 3000, undoStackSize: 7 };
    expect(
      mergeAppPrefs(current, { snapDistancePx: Number.NaN, renderFps: 61, vertexMarkerCap: -1, undoStackSize: 2.5 }),
    ).toEqual(current);
    expect(mergeAppPrefs(current, { snapDistancePx: 0, renderFps: 1, vertexMarkerCap: 0, undoStackSize: 1 })).toEqual({
      ...current,
      snapDistancePx: 0,
      renderFps: 1,
      vertexMarkerCap: 0,
      undoStackSize: 1,
    });
  });

  it('同時に頼まれた書き込みは順に書く（設定の板の［保存］が、アプリ全体設定と保存とバックアップを続けて書く）', async () => {
    const fs = memoryFs();
    const env: AppPrefsEnv = { fs, userDataDir: DIR };
    const write = serialAppPrefsWriter(env);
    const [a, b] = await Promise.all([
      write({ snapDistancePx: 12 }),
      write({ autoSaveIntervalMinutes: 9 }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(await readAppPrefs(env)).toEqual({
      ...DEFAULT_APP_PREFS,
      snapDistancePx: 12,
      autoSaveIntervalMinutes: 9,
    });
  });
});

describe('終了時の直列書き込みの列', () => {
  it('待機を始めた後で新しい書き込みを受けても先の書き込みを追い越さず、両方を待つ', async () => {
    const fs = memoryFs();
    const gates: (() => void)[] = [];
    const rename = fs.atomic.rename;
    const env: AppPrefsEnv = {
      fs: {
        ...fs,
        atomic: {
          ...fs.atomic,
          rename: async (from, to) => {
            await new Promise<void>(resolve => gates.push(resolve));
            await rename(from, to);
          },
        },
      },
      userDataDir: DIR,
    };
    const write = serialAppPrefsWriter(env);
    expect(write.hasPending()).toBe(false);
    const first = write({ snapDistancePx: 33 });
    expect(write.hasPending()).toBe(true);
    // fsの各段階はすべてPromiseなので、renameまではマイクロタスクだけを進める。
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    expect(gates).toHaveLength(1);
    let idle: boolean | undefined;
    const drained = write.waitForIdle().then(v => { idle = v; });
    const second = write({ showFirstRunGuide: false });
    gates.shift()!();
    expect((await first).ok).toBe(true);
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    expect(gates).toHaveLength(1);
    expect(idle).toBeUndefined();
    expect((await readAppPrefs(env)).showFirstRunGuide).toBe(true);
    gates.shift()!();
    expect((await second).ok).toBe(true);
    await drained;
    expect(idle).toBe(true);
    expect(write.hasPending()).toBe(false);
    expect(await readAppPrefs(env)).toMatchObject({ snapDistancePx: 33, showFirstRunGuide: false });
  });
});

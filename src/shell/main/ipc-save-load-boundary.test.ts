// 保存要求の形の判定と、保存・読み込みの大きさの上限ちょうどを固定する。
// 条件を反転・等号を外す変更を1つずつ試す検査（変異検査）で、既存の検査が
// 落とせなかった所だけを足したもの。本体の動きは変えていない。
// 上限ちょうどを受け付けるのは、読み込み側が「上限を超えたら断る」ためで、
// 保存できたのに開けない形を作らないための対称性。

import { describe, expect, it, vi } from 'vitest';

import { MAX_BASE_MAP_IMAGE_BYTES } from '../../domain/basemap/index';
import { serialize } from '../../domain/persistence/serialize';
import { richValidProject } from '../../domain/persistence/fixtures';
import { DEFAULT_APP_PREFS, type SaveRequest } from '../ipc/contract';
import { buildTmap, MAX_TMAP_BYTES } from '../io/tmap';
import {
  handleLoadDropped,
  handleOpenImage,
  handleWriteAppPrefs,
  validateSaveRequest,
  type IpcDeps,
} from './ipc-handlers';
import { SHELL_MAIN_STRINGS } from './strings';

function makeSaveReq(baseMapImage: Uint8Array): SaveRequest {
  return { manifest: serialize(richValidProject()), baseMapImage };
}

describe('保存要求の形', () => {
  it('オブジェクトでない保存要求は、例外ではなく形式不正として断る', () => {
    for (const bad of [null, undefined, 42, 'save']) {
      expect(validateSaveRequest(bad as unknown as SaveRequest)).toEqual({
        ok: false,
        message: SHELL_MAIN_STRINGS.saveRequestInvalid,
      });
    }
  });
});

describe('保存の大きさの上限ちょうど', () => {
  it('背景地図がエントリ上限ちょうどなら通る', () => {
    const manifestBytes = Buffer.byteLength(
      JSON.stringify(serialize(richValidProject())),
      'utf8',
    );
    const req = makeSaveReq(new Uint8Array(manifestBytes));
    expect(
      validateSaveRequest(req, { maxEntryBytes: manifestBytes, maxTotalBytes: 1_000_000 }).ok,
    ).toBe(true);
  });

  it('マニフェストがエントリ上限ちょうどなら通る', () => {
    const req = makeSaveReq(new Uint8Array(0));
    const manifestBytes = Buffer.byteLength(JSON.stringify(req.manifest), 'utf8');
    expect(
      validateSaveRequest(req, { maxEntryBytes: manifestBytes, maxTotalBytes: 1_000_000 }).ok,
    ).toBe(true);
  });

  it('合計が合計上限ちょうどなら通る', () => {
    const req = makeSaveReq(new Uint8Array(60));
    const manifestBytes = Buffer.byteLength(JSON.stringify(req.manifest), 'utf8');
    expect(
      validateSaveRequest(req, { maxEntryBytes: 100_000, maxTotalBytes: manifestBytes + 60 }).ok,
    ).toBe(true);
  });
});

describe('読み込みの大きさの上限ちょうど', () => {
  it('大きさが上限ちょうどのファイルは、読む前に断らずに読み込む', async () => {
    const bytes = buildTmap({
      manifest: serialize(richValidProject()),
      baseMapImage: new Uint8Array([1, 2, 3]),
    });
    const readFile = vi.fn(async () => bytes);
    const deps = {
      readFile: { readFile, statSize: vi.fn(async () => MAX_TMAP_BYTES) },
      saveEnv: {
        splitPath: (full: string) => ({
          dir: full.slice(0, full.lastIndexOf('/')),
          name: full.slice(full.lastIndexOf('/') + 1),
        }),
        joinPath: (dir: string, name: string) => `${dir}/${name}`,
      },
      sourceCandidate: { get: () => undefined, set: () => {} },
      pendingLoadPath: { get: () => undefined, set: () => {} },
      newLoadToken: () => 'tok-1',
    } as unknown as IpcDeps;
    const res = await handleLoadDropped(deps, '/d/w.gimoza');
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
  });
});

describe('背景地図画像の大きさの上限ちょうど', () => {
  it('読み込んだ実物が上限ちょうどなら、そのまま返す（超えたときだけ断る）', async () => {
    const bytes = new Uint8Array(MAX_BASE_MAP_IMAGE_BYTES);
    const deps = {
      dialog: { showOpenImageDialog: vi.fn(async () => '/d/pic.png') },
      readFile: {
        // 読む前の大きさ判定は小さい値で通し、読んだ実物の長さの判定を見る
        // （ファイルが判定と読み込みの間に育った形）。
        statSize: vi.fn(async () => 1024),
        readFile: vi.fn(async () => bytes),
      },
    } as unknown as IpcDeps;
    const result = await handleOpenImage(deps);
    expect(result.ok && result.bytes.length).toBe(MAX_BASE_MAP_IMAGE_BYTES);
  });
});

describe('自動保存の設定をその場で効かせる条件', () => {
  it('間隔だけ・世代数だけを書いても、それぞれ自動保存へ効かせる', async () => {
    for (const patch of [{ autoSaveIntervalMinutes: 10 }, { backupGenerations: 20 }]) {
      const applyAutoSaveConfig = vi.fn();
      const prefs = { ...DEFAULT_APP_PREFS, ...patch };
      const deps = {
        writeAppPrefs: vi.fn(async () => ({ ok: true as const, prefs })),
        applyAutoSaveConfig,
      } as unknown as IpcDeps;
      const result = await handleWriteAppPrefs(deps, patch);
      expect(result.ok).toBe(true);
      expect(applyAutoSaveConfig).toHaveBeenCalledWith({
        intervalMs: prefs.autoSaveIntervalMinutes * 60 * 1000,
        maxGenerations: prefs.backupGenerations,
      });
    }
  });
});

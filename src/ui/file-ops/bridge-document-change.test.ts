// B197（横断レビュー 2026-11-21 の指摘 2）: 保存は **頼まれた時点の文書** だけを書く。
//
// 保存の前の確認の板の答えを待つ間や、前の保存の後ろに並んでいる間に、別のファイルを開く・新規にすると、
// 以前はそのまま進んで、いま開いている（確認していない）ファイルへ、いまの中身を書いていた。
// `buildFileCommandPorts` は頼まれた時点の文書の番号を控え、板の前と後で比べ、違えば何も書かずにやめる。
// 画面の通し（FileOpsController.test.tsx の「B197」）とは別に、ここで判定そのものを固定する。

import { describe, expect, it, vi } from 'vitest';

import { serialize } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import type { SaveResponse } from '../../shell/ipc/contract';
import { buildFileCommandPorts, type FileOpsHost, type PreSaveGateResult } from './bridge';
import { SAVE_OUTCOME } from './file-commands';
import { buildEmptyProject } from './save-context';

function makeHost(opts: { gate?: () => Promise<PreSaveGateResult>; save?: () => Promise<SaveResponse> } = {}) {
  let documentGeneration = 0;
  const api = {
    save: vi.fn(opts.save ?? (async (): Promise<SaveResponse> => ({ ok: true, path: 'a.gimoza' }))),
    saveAs: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: 'new.gimoza' })),
  };
  const preSaveGate = vi.fn(opts.gate ?? (async (): Promise<PreSaveGateResult> => ({ kind: 'proceed' })));
  const onSaved = vi.fn();
  const host = {
    api,
    buildSaveRequest: () => ({ manifest: serialize(buildEmptyProject()), baseMapImage: new Uint8Array() }),
    needsSaveAs: () => false,
    documentGeneration: () => documentGeneration,
    loadCommitSettled: () => Promise.resolve(),
    preSaveGate,
    onSaved,
    isDirty: () => true,
    promptUnsaved: async () => 'discard' as const,
    promptRepair: async () => null,
    reflectProject: () => undefined,
    notify: () => undefined,
    saveWithOverwriteConfirm: async () => ({ kind: SAVE_OUTCOME.Cancelled }),
    calendar: getCalendar('gregorian'),
  } as unknown as FileOpsHost;
  return {
    host,
    api,
    preSaveGate,
    onSaved,
    swapDocument: () => {
      documentGeneration += 1;
    },
  };
}

/** 外から答えを渡せる約束。 */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('B197: 保存は頼まれた時点の文書だけを書く', () => {
  it('板の答えを待つ間に文書が差し替わったら、［このまま保存する］でも書かずにやめる（保存）', async () => {
    const answer = deferred<PreSaveGateResult>();
    const { host, api, onSaved, swapDocument } = makeHost({ gate: () => answer.promise });
    const outcome = buildFileCommandPorts(host).save();
    await Promise.resolve();
    swapDocument();
    answer.resolve({ kind: 'proceed' });
    expect(await outcome).toEqual({ kind: SAVE_OUTCOME.DocumentChanged });
    expect(api.save).not.toHaveBeenCalled();
    expect(api.saveAs).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('名前を付けて保存でも同じ（いまの文書を新しい名前で書かない）', async () => {
    const answer = deferred<PreSaveGateResult>();
    const { host, api, swapDocument } = makeHost({ gate: () => answer.promise });
    const outcome = buildFileCommandPorts(host).saveAs();
    await Promise.resolve();
    swapDocument();
    answer.resolve({ kind: 'proceed' });
    expect(await outcome).toEqual({ kind: SAVE_OUTCOME.DocumentChanged });
    expect(api.saveAs).not.toHaveBeenCalled();
  });

  it('前の保存の後ろに並んでいる間に差し替わったら、板も出さずにやめる（前の文書の食い違いを聞かない）', async () => {
    const first = deferred<SaveResponse>();
    let calls = 0;
    const { host, api, preSaveGate, swapDocument } = makeHost({
      save: () => {
        calls += 1;
        return calls === 1 ? first.promise : Promise.resolve({ ok: true, path: 'a.gimoza' });
      },
    });
    const ports = buildFileCommandPorts(host);
    const a = ports.save();
    const queued = ports.autoSave();
    await vi.waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    swapDocument();
    first.resolve({ ok: true, path: 'a.gimoza' });
    expect((await a).kind).toBe(SAVE_OUTCOME.Saved);
    expect(await queued).toEqual({ kind: SAVE_OUTCOME.DocumentChanged });
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(preSaveGate).toHaveBeenCalledTimes(1);
  });

  it('文書が変わらなければ、板のあといつもどおり書く（対照）', async () => {
    const answer = deferred<PreSaveGateResult>();
    const { host, api } = makeHost({ gate: () => answer.promise });
    const outcome = buildFileCommandPorts(host).save();
    await Promise.resolve();
    answer.resolve({ kind: 'proceed' });
    expect((await outcome).kind).toBe(SAVE_OUTCOME.Saved);
    expect(api.save).toHaveBeenCalledTimes(1);
  });
});

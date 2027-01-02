// B197: 保存は **頼まれた時点の文書** だけを書く。
//
// 保存の前の確認の板の答えを待つ間や、前の保存の後ろに並んでいる間に、別のファイルを開く・新規にした場合に
// そのまま進むと、いま開いている（確認していない）ファイルへ、いまの中身を書いてしまう。
// `buildFileCommandPorts` は頼まれた時点の文書の番号を控え、板の前と後で比べ、違えば何も書かずにやめる。
// 画面の通し（FileOpsController.test.tsx の「B197」）とは別に、ここで判定そのものを固定する。

import { describe, expect, it, vi } from 'vitest';

import { serialize } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import type { SaveResponse } from '../../shell/ipc/contract';
import { buildFileCommandPorts, type FileOpsHost, type PreSaveGateResult } from './bridge';
import { SAVE_OUTCOME } from './file-commands';
import { buildEmptyProject } from './save-context';
import { OVERWRITE_STRINGS } from './strings';

function makeHost(opts: { gate?: () => Promise<PreSaveGateResult>; save?: () => Promise<SaveResponse> } = {}) {
  let documentGeneration = 0;
  const api = {
    save: vi.fn(opts.save ?? (async (): Promise<SaveResponse> => ({ ok: true, path: 'a.gimoza' }))),
    saveAs: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: 'new.gimoza' })),
  };
  const preSaveGate = vi.fn(opts.gate ?? (async (): Promise<PreSaveGateResult> => ({ kind: 'proceed' })));
  const onSaved = vi.fn();
  const logSaveException = vi.fn();
  const host = {
    logSaveException,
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
    logSaveException,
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
    const { host, api, onSaved, swapDocument, preSaveGate } = makeHost({ gate: () => answer.promise });
    const outcome = buildFileCommandPorts(host).save();
    // 確認画面が出る（preSaveGate が呼ばれる）まで待ってから差し替える。確認画面の「後」の比較を
    // 確かめる。
    await vi.waitFor(() => expect(preSaveGate).toHaveBeenCalledTimes(1));
    swapDocument();
    answer.resolve({ kind: 'proceed' });
    expect(await outcome).toEqual({ kind: SAVE_OUTCOME.DocumentChanged });
    expect(api.save).not.toHaveBeenCalled();
    expect(api.saveAs).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('名前を付けて保存でも同じ（いまの文書を新しい名前で書かない）', async () => {
    const answer = deferred<PreSaveGateResult>();
    const { host, api, swapDocument, preSaveGate } = makeHost({ gate: () => answer.promise });
    const outcome = buildFileCommandPorts(host).saveAs();
    // 確認画面が出る（preSaveGate が呼ばれる）まで待ってから差し替える。確認画面の「後」の比較を
    // 確かめる。
    await vi.waitFor(() => expect(preSaveGate).toHaveBeenCalledTimes(1));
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
    const { host, api, preSaveGate } = makeHost({ gate: () => answer.promise });
    const outcome = buildFileCommandPorts(host).save();
    await vi.waitFor(() => expect(preSaveGate).toHaveBeenCalledTimes(1));
    answer.resolve({ kind: 'proceed' });
    expect((await outcome).kind).toBe(SAVE_OUTCOME.Saved);
    expect(api.save).toHaveBeenCalledTimes(1);
  });
});

describe('保存の途中で例外になっても、知らせを出せる結末で返す', () => {
  it('主プロセスへの頼みが例外で返ったら WriteFailed になり、次の保存も走る', async () => {
    let calls = 0;
    const error = new Error('dialog unavailable');
    const { host, api, onSaved, logSaveException } = makeHost({
      save: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(error)
          : Promise.resolve({ ok: true, path: 'a.gimoza' } as SaveResponse);
      },
    });
    const ports = buildFileCommandPorts(host);
    const failed = await ports.save();
    expect(failed.kind).toBe(SAVE_OUTCOME.WriteFailed);
    if (failed.kind === SAVE_OUTCOME.WriteFailed) {
      // 例外の文は OS や Electron の英語なので、画面へ出す文に入れない（FR-115）。
      expect(failed.message).toBe(OVERWRITE_STRINGS.failedUnknownReason);
    }
    expect(onSaved).not.toHaveBeenCalled();
    // 元の文は画面に出ないので、診断ログに残す。
    expect(logSaveException.mock.calls).toEqual([[error]]);
    expect((await ports.save()).kind).toBe(SAVE_OUTCOME.Saved);
    expect(api.save).toHaveBeenCalledTimes(2);
  });
});

// B206 の GPT 審査より: ティックの時点では確認済みの保存先があっても、キューで待機している間（開いた
// ファイルの保存先の確定応答を待つ間）に保存先が取り下げられることがある。その場合、自動保存は保存
// ダイアログを開かない。
describe('自動保存は、書く直前に保存先が無ければ書かない', () => {
  it('確定の返事を待つ間に保存先が外れたら、名前を付けて保存へ落ちずにやめる', async () => {
    const commit = deferred<void>();
    let needsSaveAs = false;
    const { host, api } = makeHost();
    const live = { ...host, needsSaveAs: () => needsSaveAs, loadCommitSettled: () => commit.promise } as FileOpsHost;
    const outcome = buildFileCommandPorts(live).autoSave();
    needsSaveAs = true; // 確定に失敗して取り下げた
    commit.resolve();
    expect(await outcome).toEqual({ kind: SAVE_OUTCOME.Cancelled });
    expect(api.saveAs).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
  });

  it('手動の保存は今までどおり名前を付けて保存へ落ちる（対照）', async () => {
    const { host, api } = makeHost();
    const live = { ...host, needsSaveAs: () => true } as FileOpsHost;
    expect((await buildFileCommandPorts(live).save()).kind).toBe(SAVE_OUTCOME.Saved);
    expect(api.saveAs).toHaveBeenCalledTimes(1);
  });
});

import { describe, expect, it, vi } from 'vitest';

import {
  GUARD_ACTION,
  UNSAVED_CHOICE,
  decideAfterSave,
  decideUnsavedGuard,
  runUnsavedGuard,
  type UnsavedChoice,
  type UnsavedGuardPorts,
} from './unsaved-guard';

describe('decideUnsavedGuard (FR-107 pure branch, 受け入れ基準 7)', () => {
  it('not dirty → Proceed without consulting the choice (受け入れ基準 2 末項)', () => {
    expect(decideUnsavedGuard(false)).toBe(GUARD_ACTION.Proceed);
    expect(decideUnsavedGuard(false, UNSAVED_CHOICE.Cancel)).toBe(GUARD_ACTION.Proceed);
  });

  it('dirty + no choice yet → Abort (safe placeholder until the dialog answers)', () => {
    expect(decideUnsavedGuard(true)).toBe(GUARD_ACTION.Abort);
  });

  it('dirty + キャンセル → Abort (keep current state)', () => {
    expect(decideUnsavedGuard(true, UNSAVED_CHOICE.Cancel)).toBe(GUARD_ACTION.Abort);
  });

  it('dirty + 保存せず続行 → Proceed (discard)', () => {
    expect(decideUnsavedGuard(true, UNSAVED_CHOICE.Discard)).toBe(GUARD_ACTION.Proceed);
  });

  it('dirty + 保存 → SaveThenDecide', () => {
    expect(decideUnsavedGuard(true, UNSAVED_CHOICE.Save)).toBe(GUARD_ACTION.SaveThenDecide);
  });
});

describe('decideAfterSave (保存成功時のみ続行, 注意点「保存失敗時の保護」)', () => {
  it('save succeeded → Proceed', () => {
    expect(decideAfterSave(true)).toBe(GUARD_ACTION.Proceed);
  });
  it('save failed / cancelled → Abort (protect unsaved data)', () => {
    expect(decideAfterSave(false)).toBe(GUARD_ACTION.Abort);
  });
});

function ports(over: Partial<UnsavedGuardPorts>): UnsavedGuardPorts {
  return {
    isDirty: () => true,
    promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Cancel),
    save: () => Promise.resolve(true),
    settleSaves: () => Promise.resolve(),
    ...over,
  };
}

describe('runUnsavedGuard (the single async runner — 教訓 5.6 全経路同一ガード)', () => {
  it('not dirty → proceeds without showing a dialog', async () => {
    const promptUnsaved = vi.fn(() => Promise.resolve(UNSAVED_CHOICE.Cancel));
    const ok = await runUnsavedGuard(ports({ isDirty: () => false, promptUnsaved }));
    expect(ok).toBe(true);
    expect(promptUnsaved).not.toHaveBeenCalled();
  });

  it('dirty + キャンセル → aborts, never saves', async () => {
    const save = vi.fn(() => Promise.resolve(true));
    const ok = await runUnsavedGuard(
      ports({ promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Cancel), save }),
    );
    expect(ok).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it('dirty + 保存せず続行 → proceeds without saving', async () => {
    const save = vi.fn(() => Promise.resolve(true));
    const ok = await runUnsavedGuard(
      ports({ promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Discard), save }),
    );
    expect(ok).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it('dirty + 保存 + save success → proceeds', async () => {
    let dirty = true;
    const ok = await runUnsavedGuard(
      ports({
        isDirty: () => dirty,
        promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Save),
        save: () => {
          dirty = false;
          return Promise.resolve(true);
        },
      }),
    );
    expect(ok).toBe(true);
  });

  // B202 (a): 書き込み中（0.4〜1 秒）に行われた編集は、保存処理が完了しても未保存のまま残る。以前は
  // 保存の成功だけを見て先へ進んでいたため、その編集は開く・新規・閉じるの操作で確認されずに
  // 消えていた。
  it('dirty + 保存 + save success でも、書いている間の編集で未保存なら、もう一度聞く', async () => {
    const promptUnsaved = vi
      .fn<() => Promise<UnsavedChoice>>()
      .mockResolvedValueOnce(UNSAVED_CHOICE.Save)
      .mockResolvedValueOnce(UNSAVED_CHOICE.Cancel);
    const ok = await runUnsavedGuard(
      // 保存は書けたが、印は立ったまま（書いている間に編集が入った）。
      ports({ isDirty: () => true, promptUnsaved, save: () => Promise.resolve(true) }),
    );
    expect(promptUnsaved).toHaveBeenCalledTimes(2);
    expect(ok).toBe(false);
  });

  it('聞き直しで［保存せずに続行］を選べば進む', async () => {
    const promptUnsaved = vi
      .fn<() => Promise<UnsavedChoice>>()
      .mockResolvedValueOnce(UNSAVED_CHOICE.Save)
      .mockResolvedValueOnce(UNSAVED_CHOICE.Discard);
    const ok = await runUnsavedGuard(
      ports({ isDirty: () => true, promptUnsaved, save: () => Promise.resolve(true) }),
    );
    expect(ok).toBe(true);
  });

  // B202 (b): 印は、実行中の保存が終わってから読み取る。書き込み中は、印がディスク上の状態を
  // 反映していない。
  it('走っている保存が終わるまで待ってから印を読む', async () => {
    const order: string[] = [];
    let release!: () => void;
    const settled = new Promise<void>((r) => {
      release = r;
    });
    const run = runUnsavedGuard(
      ports({
        settleSaves: async () => {
          order.push('settle:start');
          await settled;
          order.push('settle:end');
        },
        isDirty: () => {
          order.push('isDirty');
          return false;
        },
      }),
    );
    await Promise.resolve();
    expect(order).toEqual(['settle:start']);
    release();
    expect(await run).toBe(true);
    expect(order).toEqual(['settle:start', 'settle:end', 'isDirty']);
  });

  it('dirty + 保存 + save failure → aborts (unsaved data protected)', async () => {
    const ok = await runUnsavedGuard(
      ports({ promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Save), save: () => Promise.resolve(false) }),
    );
    expect(ok).toBe(false);
  });
});

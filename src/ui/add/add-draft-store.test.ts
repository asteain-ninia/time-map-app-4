// AddDraftStore の直接検査（M16）。ツールは再描画のたびに入力待ちを渡すので、「中身が同じなら
// 通知しない」判定の各項目が単独で変わったときに通知されることと、省略と既定値（空文字・null・偽）
// が同じ扱いになることを保証する。項目を 1 つでも比較から漏らすと、その項目だけが変わったときに
// 素性欄が古い入力待ちを表示し続ける。

import { describe, expect, it, vi } from 'vitest';
import { ADD_TOOL_KIND } from '../../domain/add/index';
import type { FeatureId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';
import {
  AddDraftStore,
  initialFieldsOf,
  typedFieldsOf,
  type AddDraftPrompt,
} from './add-draft-store';

const candidates: AddDraftPrompt['parentCandidates'] = [];
const onChooseParent = vi.fn();
const onSave = vi.fn();
const onCancel = vi.fn();
const onDirtyChange = vi.fn();

function prompt(overrides: Partial<AddDraftPrompt> = {}): AddDraftPrompt {
  return {
    tool: ADD_TOOL_KIND.Face,
    parentCandidates: candidates,
    defaultParentId: null,
    currentTime: timePointYear(1200),
    onChooseParent,
    onSave,
    onCancel,
    onDirtyChange,
    ...overrides,
  };
}

describe('AddDraftStore.set（中身が同じなら通知しない）', () => {
  it('同じ中身の新しい物・同じ年の別の時点・省略と既定値では通知せず、保持する物も替えない', () => {
    const store = new AddDraftStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const first = prompt();
    store.set(first);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(first);

    store.set(prompt());
    store.set(prompt({ currentTime: timePointYear(1200) }));
    store.set(prompt({ initialName: '', initialKindLabel: '' }));
    store.set(prompt({ busyLabel: null, busy: false }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get()).toBe(first);
  });

  it.each([
    ['道具の種類', { tool: ADD_TOOL_KIND.Line }],
    ['見ている年', { currentTime: timePointYear(1201) }],
    ['既定の上位領域', { defaultParentId: 'parent-1' as FeatureId }],
    ['持ち越した名前', { initialName: '新しい国' }],
    ['持ち越した種別', { initialKindLabel: '王国' }],
    ['上位領域の候補', { parentCandidates: [] }],
    ['上位領域を選ぶ口', { onChooseParent: vi.fn() }],
    ['保存の口', { onSave: vi.fn() }],
    ['やめる口', { onCancel: vi.fn() }],
    ['保存中の文', { busyLabel: '保存しています' }],
    ['保存中かどうか', { busy: true }],
    ['打ちかけの知らせの口', { onDirtyChange: vi.fn() }],
    // 上位領域の欄を出すかどうか。省略（道具の種類で決める）から明示的に偽へ変わるのは、分割・
    // 穴あけの新しい地物が同じ入力待ちを引き継ぐときに起きる。
    ['上位領域の欄を出すかどうか', { showParent: false }],
  ] as const)('%sだけが変わったら通知し、保持する物を替える', (_label, overrides) => {
    const store = new AddDraftStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set(prompt());
    const next = prompt(overrides);
    store.set(next);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(next);
    expect(store.get()).toBe(next);
  });

  it('入力待ちでない状態への移り変わりは 1 回だけ通知し、購読をやめた後は呼ばれない', () => {
    const store = new AddDraftStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.set(null);
    expect(listener).not.toHaveBeenCalled();

    store.set(prompt());
    store.set(null);
    store.set(null);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(null);
    expect(store.get()).toBeNull();

    unsubscribe();
    store.set(prompt());
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('AddDraftStore の打ちかけの同一性（readReplacementFields）', () => {
  it('入力待ちでなければ null、待っている間は同じ物、欄が変われば別の物になる', () => {
    const store = new AddDraftStore();
    expect(store.readReplacementFields()).toBeNull();

    store.set(prompt());
    const before = store.readReplacementFields();
    expect(before).not.toBeNull();
    expect(store.readReplacementFields()).toBe(before);

    store.fieldsChanged(' ガンマ ');
    expect(store.typedName()).toBe('ガンマ');
    const after = store.readReplacementFields();
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);

    store.set(null);
    expect(store.readReplacementFields()).toBeNull();
  });
});

describe('持ち越す名前・種別（typedFieldsOf / initialFieldsOf）', () => {
  it('保存に渡された値から名前と種別を取り、種別が無ければ空文字にする', () => {
    expect(
      typedFieldsOf({
        attributes: { name: '新しい国' },
        kindLabel: '王国',
      } as Parameters<typeof typedFieldsOf>[0]),
    ).toEqual({ name: '新しい国', kindLabel: '王国' });
    expect(
      typedFieldsOf({
        attributes: { name: '新しい国' },
      } as Parameters<typeof typedFieldsOf>[0]),
    ).toEqual({ name: '新しい国', kindLabel: '' });
  });

  it('持ち越しが無ければ欄は空、あれば最初の中身になる', () => {
    expect(initialFieldsOf(null)).toEqual({});
    expect(initialFieldsOf({ name: '新しい国', kindLabel: '王国' })).toEqual({
      initialName: '新しい国',
      initialKindLabel: '王国',
    });
  });
});

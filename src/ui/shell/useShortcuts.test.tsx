// U20 — useShortcuts suspension contract (bughunt3).
//
// The global window-keydown shortcut dispatcher MUST stand down when something else
// owns the keyboard (a modal is open, or an Add/Knife tool is mid-drawing). The hook
// already has a `suspended` option; these tests lock that contract: while suspended
// it dispatches NOTHING and never preventDefaults, and it re-arms the moment the flag
// clears. This is the single mechanism that fixes BOTH H1 (undo through a modal) and
// H2 (Ctrl+Z double-fire during drawing) — proven robust against listener order
// because the global listener never runs at all while suspended (no reliance on
// stopImmediatePropagation in a later-registered handler).

/// <reference types="@testing-library/jest-dom" />

import { fireEvent } from '@testing-library/react';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useShortcuts } from './useShortcuts';
import { CommandRegistry, COMMAND_ID, type CommandId } from './commands';
import { buildDefaultKeymap } from './default-keymap';
import { EDIT_MODE } from '../state/session';

function makeRegistry(): { registry: CommandRegistry; run: ReturnType<typeof vi.fn> } {
  const registry = new CommandRegistry();
  const run = vi.fn();
  registry.register(COMMAND_ID.EditUndo, { run });
  return { registry, run };
}

function makeEditRegistry(): {
  registry: CommandRegistry;
  undo: ReturnType<typeof vi.fn>;
  redo: ReturnType<typeof vi.fn>;
  del: ReturnType<typeof vi.fn>;
} {
  const registry = new CommandRegistry();
  const undo = vi.fn();
  const redo = vi.fn();
  const del = vi.fn();
  registry.register(COMMAND_ID.EditUndo, { run: undo });
  registry.register(COMMAND_ID.EditRedo, { run: redo });
  registry.register(COMMAND_ID.EditDelete, { run: del });
  return { registry, undo, redo, del };
}

describe('useShortcuts suspension (bughunt3 — single source for H1/H2)', () => {
  it('dispatches Ctrl+Z (EditUndo) when NOT suspended and editable', () => {
    const { registry, run } = makeRegistry();
    renderHook(() =>
      useShortcuts({ keymap: buildDefaultKeymap(), registry, mode: EDIT_MODE.Edit }),
    );
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('dispatches NOTHING while suspended (modal open / tool drawing)', () => {
    const { registry, run } = makeRegistry();
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry,
        mode: EDIT_MODE.Edit,
        suspended: true,
      }),
    );
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(run).not.toHaveBeenCalled();
  });

  it('does NOT preventDefault a bound chord while suspended (event passes through)', () => {
    const { registry } = makeRegistry();
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry,
        mode: EDIT_MODE.Edit,
        suspended: true,
      }),
    );
    const ev = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('re-arms when suspended flips back to false', () => {
    const { registry, run } = makeRegistry();
    const keymap = buildDefaultKeymap();
    const { rerender } = renderHook(
      ({ suspended }: { suspended: boolean }) =>
        useShortcuts({ keymap, registry, mode: EDIT_MODE.Edit, suspended }),
      { initialProps: { suspended: true } },
    );
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(run).not.toHaveBeenCalled();

    rerender({ suspended: false });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('useShortcuts focus guard (バグハント第10波 #1 Delete / #4 Ctrl+Z through text input)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function mountFocused(
    el: HTMLElement,
  ): { registry: CommandRegistry; undo: ReturnType<typeof vi.fn>; redo: ReturnType<typeof vi.fn>; del: ReturnType<typeof vi.fn> } {
    const parts = makeEditRegistry();
    document.body.appendChild(el);
    el.focus();
    renderHook(() =>
      useShortcuts({ keymap: buildDefaultKeymap(), registry: parts.registry, mode: EDIT_MODE.Edit }),
    );
    return parts;
  }

  it('does NOT dispatch EditDelete when a text <input> is focused (#1: anchors survive)', () => {
    const input = document.createElement('input');
    input.type = 'text';
    const { del } = mountFocused(input);
    fireEvent.keyDown(input, { key: 'Delete' });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(del).not.toHaveBeenCalled();
  });

  it('does NOT preventDefault Delete on a focused input (native edit passes through)', () => {
    const input = document.createElement('input');
    input.type = 'number';
    mountFocused(input);
    const ev = new KeyboardEvent('keydown', { key: 'Delete', cancelable: true, bubbles: true });
    input.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('does NOT dispatch EditUndo / EditRedo when a text <input> is focused (#4)', () => {
    const input = document.createElement('input');
    input.type = 'text';
    const { undo, redo } = mountFocused(input);
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'y', ctrlKey: true });
    expect(undo).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();
  });

  it('does NOT preventDefault Ctrl+Z on a focused input (native undo passes through)', () => {
    const input = document.createElement('input');
    input.type = 'text';
    mountFocused(input);
    const ev = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    input.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('does NOT dispatch when a <textarea> is focused', () => {
    const ta = document.createElement('textarea');
    const { undo, del } = mountFocused(ta);
    fireEvent.keyDown(ta, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(ta, { key: 'Delete' });
    expect(undo).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it('does NOT dispatch when a contenteditable element is focused', () => {
    const div = document.createElement('div');
    div.setAttribute('contenteditable', 'true');
    div.tabIndex = 0;
    const { undo, del } = mountFocused(div);
    fireEvent.keyDown(div, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(div, { key: 'Delete' });
    expect(undo).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  // --- 打ちかけの無い欄では、決めた少数の打鍵だけ通す（2026-09-06、2 回目の手直し）---
  //
  // 素性欄の Enter は「保存して次へ」なので、送ったあとの焦点は **次の地物の名前欄**に
  // 入ったままである。そこで Ctrl+Z を押しても「焦点が入力欄にある」というだけで止まり、
  // **押しても何も起きなかった**（実測）。220 件を順に片付ける流れの中で「取り消したければ
  // 焦点を外してから」と言うのは、作業の背骨（設計書 §E.1 の V5）を折る。
  it('打ちかけの無い欄（data-pristine="true"）では Ctrl+Z が大域へ通る', () => {
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pristine', 'true');
    const { undo, redo } = mountFocused(input);
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'y', ctrlKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).toHaveBeenCalledTimes(1);
  });

  it('道具が戻す点を持っている間は、打ちかけの無い欄でも Ctrl+Z・Ctrl+Y を大域へ通さない（B405）', () => {
    // 点を打っている間、Ctrl+Z は道具の点を 1 つ戻す決まり。関係の無い欄に焦点があると
    // 道具は受けないので、大域へ通すと直前に確定した別の操作が取り消されてしまう。
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pristine', 'true');
    const parts = makeEditRegistry();
    document.body.appendChild(input);
    input.focus();
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry: parts.registry,
        mode: EDIT_MODE.Edit,
        editablePassthroughBlocked: new Set([COMMAND_ID.EditUndo, COMMAND_ID.EditRedo]),
      }),
    );
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'y', ctrlKey: true });
    expect(parts.undo).not.toHaveBeenCalled();
    expect(parts.redo).not.toHaveBeenCalled();
  });

  it('止める集合が後から付いても追従し、保存は止めない（B405）', () => {
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pristine', 'true');
    const registry = new CommandRegistry();
    const undo = vi.fn();
    const anchor = vi.fn();
    const save = vi.fn();
    registry.register(COMMAND_ID.EditUndo, { run: undo });
    registry.register(COMMAND_ID.EditCreateAnchorHere, { run: anchor });
    registry.register(COMMAND_ID.FileSave, { run: save });
    document.body.appendChild(input);
    input.focus();
    const { rerender } = renderHook(
      ({ blocked }: { blocked?: ReadonlySet<CommandId> }) =>
        useShortcuts({
          keymap: buildDefaultKeymap(),
          registry,
          mode: EDIT_MODE.Edit,
          ...(blocked ? { editablePassthroughBlocked: blocked } : {}),
        }),
      { initialProps: {} as { blocked?: ReadonlySet<CommandId> } },
    );
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    rerender({ blocked: new Set([COMMAND_ID.EditUndo, COMMAND_ID.EditCreateAnchorHere]) });
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'k', ctrlKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(anchor).not.toHaveBeenCalled();
    // 保存は欄の中でも通す決まりのまま（止める集合に入れても効かせない）。
    fireEvent.keyDown(input, { key: 's', ctrlKey: true });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('打ちかけがある欄（data-pristine="false"）では、いまも止める', () => {
    // 打った文字の取り消しが地物の取り消しに化けるのが、この guard を作った理由
    // （バグハント第 10 波 #4）である。名乗りが偽なら従来どおり止める。
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pristine', 'false');
    const { undo } = mountFocused(input);
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(undo).not.toHaveBeenCalled();
  });

  it('打ちかけの無い欄でも、削除（Delete）は通さない（取り返しがつかない側）', () => {
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pristine', 'true');
    const { del } = mountFocused(input);
    fireEvent.keyDown(input, { key: 'Delete' });
    expect(del).not.toHaveBeenCalled();
  });

  it('STILL dispatches from a non-editable focused element (button — no regression)', () => {
    const button = document.createElement('button');
    const { del } = mountFocused(button);
    fireEvent.keyDown(button, { key: 'Delete' });
    expect(del).toHaveBeenCalledTimes(1);
  });

  it('つまみ（range）に焦点があるあいだは大域の打鍵を通さない（増分 5 の手直し A4）', () => {
    // 設計書 §D.4 が明示していたのに実装から落ちていた（GPT #6）。つまみは矢印・
    // Home / End を自分で使う control で、深さ・不透明度・経度シフトを触っている
    // つもりで背後の地物が消えるのは事故である。**「文字を編集できるか」とは別の問い**
    // なので、述語も別にしてある（`blocksGlobalShortcuts`）。
    const slider = document.createElement('input');
    slider.type = 'range';
    const { del } = mountFocused(slider);
    fireEvent.keyDown(slider, { key: 'Delete' });
    expect(del).not.toHaveBeenCalled();
  });

  it('つまみからは Escape で抜けられる（出口を必ず 1 つ残す）', () => {
    const slider = document.createElement('input');
    slider.type = 'range';
    mountFocused(slider);
    slider.focus();
    expect(document.activeElement).toBe(slider);
    fireEvent.keyDown(slider, { key: 'Escape' });
    expect(document.activeElement).not.toBe(slider);
  });

  // B404: 時間軸の目盛りの行を押すと焦点が range に残り、Ctrl+Z・Delete・
  // 年送りなどが黙って効かなかった。時間軸のつまみだけ名乗って通す。
  it('大域の打鍵を通す名乗りのあるつまみ（時間軸）では Ctrl+Z・Delete が通る（B404）', () => {
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.setAttribute('data-global-shortcuts', 'true');
    const { undo, del } = mountFocused(slider);
    fireEvent.keyDown(slider, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(slider, { key: 'Delete' });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledTimes(1);
  });

  it('名乗りのあるつまみでも Escape は焦点を外す（選択解除へ渡さない。B404）', () => {
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.setAttribute('data-global-shortcuts', 'true');
    mountFocused(slider);
    slider.focus();
    expect(document.activeElement).toBe(slider);
    fireEvent.keyDown(slider, { key: 'Escape' });
    expect(document.activeElement).not.toBe(slider);
  });
});

// --- 増分 3 の手直し D4（GPT #10）: 文字を打っている最中でも保存だけは通す -------
//
// 焦点が名前欄にあるあいだ、シェルの割り振りは原則として何もしない（native の文字編集を
// 邪魔しないため）。ところが **保存だけは例外**にしないと、「形を描く → 名前を打つ →
// 保存」という流れの途中でだけ Ctrl+S が死ぬ。文字編集が使う打鍵とは重ならない。

describe('useShortcuts: 文字を打っている最中でも保存は通す（D4 / GPT #10）', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function mountWithSave(): { save: ReturnType<typeof vi.fn>; undo: ReturnType<typeof vi.fn>; input: HTMLInputElement } {
    const registry = new CommandRegistry();
    const save = vi.fn();
    const undo = vi.fn();
    registry.register(COMMAND_ID.FileSave, { run: save });
    registry.register(COMMAND_ID.EditUndo, { run: undo });
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    renderHook(() =>
      useShortcuts({ keymap: buildDefaultKeymap(), registry, mode: EDIT_MODE.Edit }),
    );
    return { save, undo, input };
  }

  it('名前欄に焦点があっても Ctrl+S はプロジェクト保存へ届く', () => {
    const { save, input } = mountWithSave();
    fireEvent.keyDown(input, { key: 's', ctrlKey: true });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('保存以外は今までどおり通さない（native の文字編集を邪魔しない）', () => {
    const { undo, input } = mountWithSave();
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(undo).not.toHaveBeenCalled();
  });

  it('道具が鍵盤を持って止めているあいだは、通す集合に入っているときだけ届く', () => {
    const registry = new CommandRegistry();
    const save = vi.fn();
    registry.register(COMMAND_ID.FileSave, { run: save });
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    const { rerender } = renderHook(
      ({ allowed }: { allowed: ReadonlySet<typeof COMMAND_ID.FileSave> | undefined }) =>
        useShortcuts({
          keymap: buildDefaultKeymap(),
          registry,
          mode: EDIT_MODE.Edit,
          suspended: true,
          ...(allowed === undefined ? {} : { alwaysAllowed: allowed }),
        }),
      { initialProps: { allowed: undefined as ReadonlySet<typeof COMMAND_ID.FileSave> | undefined } },
    );
    fireEvent.keyDown(input, { key: 's', ctrlKey: true });
    expect(save).not.toHaveBeenCalled();

    rerender({ allowed: new Set([COMMAND_ID.FileSave]) });
    fireEvent.keyDown(input, { key: 's', ctrlKey: true });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('B64: 止めている間に通す取り消しは、押しっぱなしの続きでは走らない', () => {
    const registry = new CommandRegistry();
    const undo = vi.fn();
    registry.register(COMMAND_ID.EditUndo, { run: undo });
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry,
        mode: EDIT_MODE.Edit,
        suspended: true,
        alwaysAllowed: new Set([COMMAND_ID.EditUndo]),
      }),
    );
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, repeat: true });
    expect(undo).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
  });
});

describe('止めている間の断り（B141）', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function mountRefusal(): ReturnType<typeof vi.fn> {
    const onSuspendedRefusal = vi.fn();
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry: new CommandRegistry(),
        mode: EDIT_MODE.Edit,
        suspended: true,
        onSuspendedRefusal,
      }),
    );
    return onSuspendedRefusal;
  }

  it('地図に焦点があるときの U は、止めた理由を呼び出し側へ渡す', () => {
    const refusal = mountRefusal();
    fireEvent.keyDown(document.body, { key: 'u' });
    expect(refusal).toHaveBeenCalledWith(COMMAND_ID.ToolsSurvey, expect.objectContaining({ key: expect.any(String) }));
  });

  it('地図の外に焦点があるときの U は、止めていなくても効かないので断らない', () => {
    const refusal = mountRefusal();
    const list = document.createElement('button');
    document.body.appendChild(list);
    list.focus();
    fireEvent.keyDown(list, { key: 'u' });
    expect(refusal).not.toHaveBeenCalled();
  });

  it('ほかの部品が既に受けた打鍵（defaultPrevented）は断らない（一覧の F2 で改名を始めたときなど）', () => {
    // 一覧の行は F2 を自分で受けて改名欄を開き、preventDefault だけして window まで流す。
    // 断りの経路へ渡すと、改名欄が開いたのに「道具の作業中なので使えません」と出ていた。
    const refusal = mountRefusal();
    const row = document.createElement('div');
    row.tabIndex = 0;
    row.addEventListener('keydown', (e) => {
      if (e.key === 'F2') e.preventDefault();
    });
    document.body.appendChild(row);
    row.focus();
    fireEvent.keyDown(row, { key: 'F2' });
    expect(refusal).not.toHaveBeenCalled();
    // 受けていない打鍵は今までどおり断る。
    fireEvent.keyDown(row, { key: 'Delete' });
    expect(refusal).toHaveBeenCalledWith(COMMAND_ID.EditDelete, expect.objectContaining({ key: expect.any(String) }));
  });

  it('断りの文が出た Ctrl+Z は既定の動きも止める（別の欄の文字の取り消しを防ぐ）', () => {
    const onSuspendedRefusal = vi.fn(() => true);
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry: new CommandRegistry(),
        mode: EDIT_MODE.Edit,
        suspended: true,
        onSuspendedRefusal,
      }),
    );
    const ev = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(ev);
    expect(onSuspendedRefusal).toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('道具が自分で受ける Ctrl+Z（断りの文が出ない）は既定の動きを止めない', () => {
    const onSuspendedRefusal = vi.fn(() => false);
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry: new CommandRegistry(),
        mode: EDIT_MODE.Edit,
        suspended: true,
        onSuspendedRefusal,
      }),
    );
    const ev = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('断りの文が出た Ctrl+Z の押しっぱなしでも、既定の動きは止め続ける（年の欄だけ戻らない）', () => {
    const onSuspendedRefusal = vi.fn(() => true);
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry: new CommandRegistry(),
        mode: EDIT_MODE.Edit,
        suspended: true,
        onSuspendedRefusal,
      }),
    );
    const first = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    const repeat = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(repeat);
    // 断りの文は書き直さないが、文字の取り消しは繰り返しでも止める。
    expect(onSuspendedRefusal).toHaveBeenCalledTimes(1);
    expect(repeat.defaultPrevented).toBe(true);
  });

  it('道具が受ける Ctrl+Z の押しっぱなしでは既定の動きを止めない', () => {
    const onSuspendedRefusal = vi.fn(() => false);
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry: new CommandRegistry(),
        mode: EDIT_MODE.Edit,
        suspended: true,
        onSuspendedRefusal,
      }),
    );
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    const repeat = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(repeat);
    expect(repeat.defaultPrevented).toBe(false);
  });

  it('押しっぱなしの繰り返しでは断りを書き直さない', () => {
    const refusal = mountRefusal();
    fireEvent.keyDown(window, { key: 'Delete', repeat: true });
    expect(refusal).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(refusal).toHaveBeenCalledWith(COMMAND_ID.EditDelete, expect.objectContaining({ key: expect.any(String) }));
  });
});

// B404 の残り: 時間軸以外のつまみに焦点がある間、割り当てのある打鍵は
// 止まるのが決まりだが、理由が出なかった。文字の欄と違い、つまみは
// Delete や Ctrl+Z を自分で受けないので、黙ると「押しても何も起きない」になる。
describe('つまみに焦点がある間の断り（B404 の残り）', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function mountSlider(options?: { suspended?: boolean }): {
    slider: HTMLInputElement;
    del: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    onSliderRefusal: ReturnType<typeof vi.fn>;
    onSuspendedRefusal: ReturnType<typeof vi.fn>;
  } {
    const registry = new CommandRegistry();
    const del = vi.fn();
    const save = vi.fn();
    registry.register(COMMAND_ID.EditDelete, { run: del });
    registry.register(COMMAND_ID.FileSave, { run: save });
    const onSliderRefusal = vi.fn();
    const onSuspendedRefusal = vi.fn();
    const slider = document.createElement('input');
    slider.type = 'range';
    document.body.appendChild(slider);
    slider.focus();
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry,
        mode: EDIT_MODE.Edit,
        ...(options?.suspended === true ? { suspended: true } : {}),
        onSliderRefusal,
        onSuspendedRefusal,
      }),
    );
    return { slider, del, save, onSliderRefusal, onSuspendedRefusal };
  }

  it('つまみで Delete を押すと、実行せずに理由を呼び出し側へ渡す', () => {
    const { slider, del, onSliderRefusal } = mountSlider();
    fireEvent.keyDown(slider, { key: 'Delete' });
    expect(del).not.toHaveBeenCalled();
    expect(onSliderRefusal).toHaveBeenCalledWith(
      COMMAND_ID.EditDelete,
      expect.objectContaining({ key: 'Delete' }),
    );
  });

  it('文字の欄では断らない（打鍵は欄の文字編集が受けている）', () => {
    const registry = new CommandRegistry();
    const onSliderRefusal = vi.fn();
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    input.focus();
    renderHook(() =>
      useShortcuts({
        keymap: buildDefaultKeymap(),
        registry,
        mode: EDIT_MODE.Edit,
        onSliderRefusal,
      }),
    );
    fireEvent.keyDown(input, { key: 'Delete' });
    expect(onSliderRefusal).not.toHaveBeenCalled();
  });

  it('割り当ての無い打鍵・押しっぱなしの繰り返しでは断らない', () => {
    const { slider, onSliderRefusal } = mountSlider();
    fireEvent.keyDown(slider, { key: 'q' });
    fireEvent.keyDown(slider, { key: 'Delete', repeat: true });
    expect(onSliderRefusal).not.toHaveBeenCalled();
  });

  it('地図に焦点があるときだけ効く打鍵（U）は、つまみでも断らない', () => {
    // 焦点を外しても地図に焦点が無ければ効かないので、「つまみのせい」と言うと理由が違う。
    const { slider, onSliderRefusal } = mountSlider();
    fireEvent.keyDown(slider, { key: 'u' });
    expect(onSliderRefusal).not.toHaveBeenCalled();
  });

  it('つまみでも保存（Ctrl+S）は通し、断らない', () => {
    const { slider, save, onSliderRefusal } = mountSlider();
    fireEvent.keyDown(slider, { key: 's', ctrlKey: true });
    expect(save).toHaveBeenCalledTimes(1);
    expect(onSliderRefusal).not.toHaveBeenCalled();
  });

  it('板・ダイアログ・道具が止めている間は、そちらの理由を渡す（つまみの理由にしない）', () => {
    // 表示・深さのつまみは板の中、設定のつまみはダイアログの中にある。
    // 止めている外側の理由が次の一手（板を閉じる・確認に答える）を決める。
    const { slider, del, onSliderRefusal, onSuspendedRefusal } = mountSlider({ suspended: true });
    fireEvent.keyDown(slider, { key: 'Delete' });
    expect(del).not.toHaveBeenCalled();
    expect(onSliderRefusal).not.toHaveBeenCalled();
    expect(onSuspendedRefusal).toHaveBeenCalledWith(
      COMMAND_ID.EditDelete,
      expect.objectContaining({ key: 'Delete' }),
    );
  });

  it('止めている間のつまみで Ctrl+S を押しても、黙らずに外側の理由を渡す', () => {
    const { slider, save, onSuspendedRefusal } = mountSlider({ suspended: true });
    fireEvent.keyDown(slider, { key: 's', ctrlKey: true });
    expect(save).not.toHaveBeenCalled();
    expect(onSuspendedRefusal).toHaveBeenCalledWith(
      COMMAND_ID.FileSave,
      expect.objectContaining({ key: 's' }),
    );
  });
});

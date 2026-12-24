// U23 — 追加を確定したあとに出る「新規の姿」の素性欄（設計書 §C.2 の 27 / G-8）。
//
// **この 1 本が守っているもの**: 形を描き終えて素性欄が出た瞬間、**名前の欄に入力の
// 焦点が当たっている**こと（`AddPropertyForm.tsx` の名前欄に付いている `autoFocus`）。
//
// これは飾りではなく、追加の作業の流れの要である。追加は「形を描く → 名前を打つ →
// 保存」で 1 件なので、焦点が当たっていないと **毎回まず名前の欄を押しに行く**ことになり、
// 1 件ごとに操作が 1 つ増える。実データは 775 件あり、その分がそのまま積み上がる。
//
// `autoFocus` は 1 語なので、整理や書き換えのついでに黙って落ちやすい。落ちても画面は
// 何ごともなく出るし、他のどの検査も緑のままなので、**気づけるのはここだけ**にしておく。

/// <reference types="@testing-library/jest-dom" />

import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { DECORATIVE_OPEN_END_YEAR } from '../../domain/attributes';

import { ADD_TOOL_KIND } from '../../domain/add/index';
import { timePointYear } from '../../domain/time/time-point';

import { AddDraftForm, AddPropertyForm, addPromptToFormProps } from './AddPropertyForm';
import { AddDraftStore } from './add-draft-store';

describe('AddPropertyForm（出たらすぐ名前を打ち始められる）', () => {
  it('素性欄が出た直後、名前の欄に焦点が当たっていて、そのまま打てる', async () => {
    const user = userEvent.setup();
    render(
      <AddPropertyForm
        showParent={false}
        parentCandidates={[]}
        defaultParentId={null}
        currentTime={timePointYear(1200)}
        onChooseParent={vi.fn()}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const name = screen.getByTestId('add-name');
    // 実際に焦点が当たっているところを見る（属性が書いてあることではなく）。
    expect(document.activeElement).toBe(name);

    // どこも押さずに打った文字が、そのまま名前の欄に入る＝これが守りたい流れ。
    await user.keyboard('バアカ・アルラーク国');
    expect(name).toHaveValue('バアカ・アルラーク国');
  });

  it('相手の欄を打って消した後は、未入力の欄も文字履歴ありと名乗る（B393）', async () => {
    // どちらもまだ打っていない間は名乗りが無く、Ctrl+Z はメニューの「元に戻す」と
    // 同じく大域へ通る（所有者の答え 2026-12-23「イ」）。片方を打って消すと、その
    // 欄の文字履歴が残るので、もう片方の未入力の欄でも大域へ通してはいけない。
    const user = userEvent.setup();
    render(
      <AddPropertyForm
        showParent={false}
        parentCandidates={[]}
        defaultParentId={null}
        currentTime={timePointYear(1200)}
        onChooseParent={vi.fn()}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const name = screen.getByTestId('add-name');
    const kind = screen.getByTestId('add-kind-label');
    expect(name).not.toHaveAttribute('data-text-history');
    expect(kind).not.toHaveAttribute('data-text-history');
    await user.type(kind, '国');
    await user.clear(kind);
    expect(kind).toHaveAttribute('data-text-history', 'native');
    expect(name).toHaveAttribute('data-text-history', 'blocked');
  });
});

// バグ狩り 2026-11-08-4 の 1-5: 設定の「新規面の自動配色を既定で有効にする」を外しても、新しい面は
// 自動の配色のまま（色の既定が固定だった）。FR-109「新規面の自動配色既定値」。
describe('AddPropertyForm（新規面の自動配色の既定を設定から読む。4 回目の 1-5）', () => {
  function saveWith(
    autoColorDefault: (() => boolean) | undefined,
    applyAutoColorDefault?: boolean,
  ): boolean {
    const onSave = vi.fn();
    render(
      <AddPropertyForm
        showParent={false}
        parentCandidates={[]}
        defaultParentId={null}
        currentTime={timePointYear(1200)}
        onChooseParent={vi.fn()}
        onSave={onSave}
        onCancel={vi.fn()}
        {...(autoColorDefault !== undefined ? { autoColorDefault } : {})}
        {...(applyAutoColorDefault !== undefined ? { applyAutoColorDefault } : {})}
      />,
    );
    screen.getByTestId('add-save').click();
    expect(onSave).toHaveBeenCalledTimes(1);
    const props = onSave.mock.calls[0]![0] as { color: { autoColorEnabled: boolean } };
    return props.color.autoColorEnabled;
  }

  it('既定が「有効」なら、新しい面は自動配色を許可して生まれる', () => {
    expect(saveWith(() => true)).toBe(true);
  });

  it('既定を外したら、新しい面は自動配色を外した（手の色の）状態で生まれる', () => {
    expect(saveWith(() => false)).toBe(false);
  });

  it('設定を渡されない器（従来）は自動配色を許可して生まれる', () => {
    expect(saveWith(undefined)).toBe(true);
  });

  // B182: 設定は新規「面」の既定。線・点は自動配色の対象ではないので、設定を
  // 外しても「自動配色を許可」で生まれる（applyAutoColorDefault が偽の形）。
  it('既定を効かせない新規地物（線・点）は、設定を外しても許可で生まれる', () => {
    expect(saveWith(() => false, false)).toBe(true);
  });

  // 道具の種類から決まること。分割・穴あけの新しい片は面で、上位領域を聞かない
  // 形（showParent が偽）でも設定が効く。
  it('addPromptToFormProps は面だけに既定を効かせる', () => {
    const prompt = (tool: (typeof ADD_TOOL_KIND)[keyof typeof ADD_TOOL_KIND], showParent?: boolean) =>
      addPromptToFormProps({
        tool,
        parentCandidates: [],
        defaultParentId: null,
        currentTime: timePointYear(1200),
        ...(showParent !== undefined ? { showParent } : {}),
        onChooseParent: vi.fn(),
        onSave: vi.fn(),
        onCancel: vi.fn(),
      });
    expect(prompt(ADD_TOOL_KIND.Face).applyAutoColorDefault).toBe(true);
    expect(prompt(ADD_TOOL_KIND.Face, false).applyAutoColorDefault).toBe(true);
    expect(prompt(ADD_TOOL_KIND.Line).applyAutoColorDefault).toBe(false);
    expect(prompt(ADD_TOOL_KIND.Point).applyAutoColorDefault).toBe(false);
  });
});

// バグ狩り 2026-11-08-5 の 1-3: 画面で描いた面の「詳しい属性」の終了年が描いた年のままで、「続く」
// （500年 → 継続中）と食い違った。終わりの無い地物として作るので、飾りの終了年は「継続中」の値にする。
describe('AddPropertyForm（飾りの終了年は「継続中」。5 回目の 1-3）', () => {
  it('保存した属性の開始年はいま見ている年、終了年は継続中の値で、見ている年ではない', () => {
    const onSave = vi.fn();
    render(
      <AddPropertyForm
        showParent={false}
        parentCandidates={[]}
        defaultParentId={null}
        currentTime={timePointYear(500)}
        onChooseParent={vi.fn()}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    screen.getByTestId('add-save').click();
    expect(onSave).toHaveBeenCalledTimes(1);
    const props = onSave.mock.calls[0]![0] as { attributes: { startYear: number; endYear: number } };
    expect(props.attributes.startYear).toBe(500);
    expect(props.attributes.endYear).toBe(DECORATIVE_OPEN_END_YEAR);
    expect(props.attributes.endYear).not.toBe(500);
  });
});

// B415: 右の欄に打ちかけたまま形を確定して名前の入力へ進むと、右の欄の部品が
// 外れて打ちかけが聞かれずに消えていた。名前の入力の間は右の欄を外さず隠すだけにし、
// やめて戻れば打ちかけがそのまま残ることを固定する。
describe('AddDraftForm（名前の入力の間も右の欄を外さない。B415）', () => {
  it('入力待ちの間は右の欄が見えなくなるだけで、戻れば打ちかけが残っている', async () => {
    const user = userEvent.setup();
    const store = new AddDraftStore();
    function RightPanel(): JSX.Element {
      const [value, setValue] = useState('元の名前');
      return (
        <input
          data-testid="right-panel-name"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      );
    }
    render(
      <AddDraftForm store={store}>
        <RightPanel />
      </AddDraftForm>,
    );
    const field = screen.getByTestId('right-panel-name');
    await user.clear(field);
    await user.type(field, '打ちかけの名前');
    expect(field).toHaveValue('打ちかけの名前');

    act(() => {
      store.set({
        tool: 'face',
        showParent: false,
        parentCandidates: [],
        defaultParentId: null,
        currentTime: timePointYear(1200),
        onChooseParent: vi.fn(),
        onSave: vi.fn(),
        onCancel: vi.fn(),
      });
    });
    // 新しい地物の名前の入力が出て、右の欄は見えない。ただし外れてはいない。
    expect(screen.getByTestId('add-name')).toBeVisible();
    expect(field).not.toBeVisible();
    expect(screen.getByTestId('right-panel-name')).toBe(field);
    expect(field).toHaveValue('打ちかけの名前');

    act(() => store.set(null));
    expect(screen.queryByTestId('add-name')).toBeNull();
    expect(field).toBeVisible();
    expect(screen.getByTestId('right-panel-name')).toBe(field);
    expect(field).toHaveValue('打ちかけの名前');
  });

  // 名前の入力の間に右の欄で「捨てる前に聞く」確認が立つと、隠れた器の中で
  // 開いてボタンに届かなかった。確認が開いている間だけ見え方を入れ替え、
  // 名前の入力側も外さず隠すだけにして、打ちかけを両方とも残す。
  it('右の欄を見せると名前の入力が隠れるだけで、戻せば打ちかけが両方残っている', async () => {
    const user = userEvent.setup();
    const store = new AddDraftStore();
    function RightPanel(): JSX.Element {
      const [value, setValue] = useState('元の名前');
      return (
        <input
          data-testid="right-panel-name"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      );
    }
    const view = (revealChildren: boolean): JSX.Element => (
      <AddDraftForm store={store} revealChildren={revealChildren}>
        <RightPanel />
      </AddDraftForm>
    );
    const { rerender } = render(view(false));
    const field = screen.getByTestId('right-panel-name');
    await user.clear(field);
    await user.type(field, '右の欄の打ちかけ');

    act(() => {
      store.set({
        tool: 'face',
        showParent: false,
        parentCandidates: [],
        defaultParentId: null,
        currentTime: timePointYear(1200),
        onChooseParent: vi.fn(),
        onSave: vi.fn(),
        onCancel: vi.fn(),
      });
    });
    const addName = screen.getByTestId('add-name');
    const addKind = screen.getByTestId('add-kind-label');
    await user.type(addName, '新しい名前');
    await user.type(addKind, '新しい種別');
    expect(addName).toBeVisible();
    expect(field).not.toBeVisible();

    rerender(view(true));
    expect(field).toBeVisible();
    expect(screen.getByTestId('right-panel-name')).toBe(field);
    expect(field).toHaveValue('右の欄の打ちかけ');
    expect(addName).not.toBeVisible();
    expect(screen.getByTestId('add-name')).toBe(addName);
    expect(addName).toHaveValue('新しい名前');
    expect(addKind).not.toBeVisible();
    expect(addKind).toHaveValue('新しい種別');

    rerender(view(false));
    expect(addName).toBeVisible();
    expect(screen.getByTestId('add-name')).toBe(addName);
    expect(addName).toHaveValue('新しい名前');
    expect(addKind).toBeVisible();
    expect(addKind).toHaveValue('新しい種別');
    expect(field).not.toBeVisible();
    expect(screen.getByTestId('right-panel-name')).toBe(field);
    expect(field).toHaveValue('右の欄の打ちかけ');
  });
});

describe('AddPropertyForm（B362: その年に存在しない集約地物の候補）', () => {
  it('候補に「この年は存在しません」の添え書きを付けて選べる', async () => {
    const onChooseParent = vi.fn();
    render(
      <AddPropertyForm
        showParent
        parentCandidates={[
          { featureId: 'a' as never, displayName: 'エー' },
          { featureId: 'gone' as never, displayName: '消えた国', absent: true },
        ]}
        defaultParentId={null}
        currentTime={timePointYear(1200)}
        onChooseParent={onChooseParent}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const select = screen.getByTestId('add-parent') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      '最上位（上位領域を持たない）',
      'エー',
      '消えた国（この年は存在しません）',
    ]);
    await userEvent.setup().selectOptions(select, 'gone');
    expect(onChooseParent).toHaveBeenCalledWith('gone');
  });
});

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

import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { DECORATIVE_OPEN_END_YEAR } from '../../domain/attributes';

import { ADD_TOOL_KIND } from '../../domain/add/index';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';

import { buildDefaultKeymap } from '../shell/default-keymap';
import { COMMAND_ID, CommandRegistry } from '../shell/commands';
import { useShortcuts } from '../shell/useShortcuts';
import { EDIT_MODE } from '../state/session';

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

  it('相手の欄を打って消した後は、未入力の欄の Ctrl+Z も地図の取り消しへ通さない（B393）', async () => {
    // どちらもまだ入力していない間は、Ctrl+Z はメニューの「元に戻す」と同じく地図の操作を取り消す
    // （所有者の答え 2026-12-23「イ」）。片方に入力した文字の履歴が残ったら、もう片方からも
    // 通さない。
    const user = userEvent.setup();
    const mapUndo = vi.fn();
    const registry = new CommandRegistry();
    registry.register(COMMAND_ID.EditUndo, { run: mapUndo });
    const keymap = buildDefaultKeymap();
    function Host(): JSX.Element {
      useShortcuts({ keymap, registry, mode: EDIT_MODE.Edit });
      return (
        <AddPropertyForm
          showParent={false}
          parentCandidates={[]}
          defaultParentId={null}
          currentTime={timePointYear(1200)}
          onChooseParent={vi.fn()}
          onSave={vi.fn()}
          onCancel={vi.fn()}
        />
      );
    }
    render(<Host />);
    const name = screen.getByTestId('add-name');
    const kind = screen.getByTestId('add-kind-label');
    fireEvent.keyDown(kind, { key: 'z', ctrlKey: true });
    expect(mapUndo).toHaveBeenCalledTimes(1);

    await user.type(kind, '国');
    fireEvent.keyDown(name, { key: 'z', ctrlKey: true });
    await user.clear(kind);
    fireEvent.keyDown(name, { key: 'z', ctrlKey: true });
    expect(mapUndo).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(kind, { key: 'z', ctrlKey: true });
    expect(kind).toHaveValue('国');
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

  // B182: 設定は新規「面」の既定。線・点は自動配色の対象ではないので、設定を外しても「自動配色を
  // 許可」で作成される（applyAutoColorDefault が偽の場合）。
  it('既定を効かせない新規地物（線・点）は、設定を外しても許可で生まれる', () => {
    expect(saveWith(() => false, false)).toBe(true);
  });

  // ツールの種類から決まること。分割・穴あけの新しい片は面で、上位領域を尋ねない場合（showParent が
  // 偽）でも設定が効く。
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

// B415: 右の欄に入力途中のまま形を確定して名前の入力へ進むと、右の欄の部品が外れて入力途中の内容が
// 確認なしに消えていた。名前の入力の間は右の欄を外さず隠すだけにし、中止して戻れば入力途中の
// 内容がそのまま残ることを保証する。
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
});

describe('AddPropertyForm（B362: その年に存在しない集約地物の候補）', () => {
  it.each([
    ['年ちょうど', timePointYear(1200), 'この年'],
    ['月日つき', timePointYearMonthDay(1200, 7, 1), '1200年7月1日'],
  ])('候補に「この年は存在しません」の添え書きを付けて選べる: %s', async (_label, at, thisTime) => {
    const onChooseParent = vi.fn();
    render(
      <AddPropertyForm
        showParent
        parentCandidates={[
          { featureId: 'a' as never, displayName: 'エー' },
          { featureId: 'gone' as never, displayName: '消えた国', absent: true },
        ]}
        defaultParentId={null}
        currentTime={at}
        onChooseParent={onChooseParent}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const select = screen.getByTestId('add-parent') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      '最上位（上位領域を持たない）',
      'エー',
      `消えた国（${thisTime}は存在しません）`,
    ]);
    await userEvent.setup().selectOptions(select, 'gone');
    expect(onChooseParent).toHaveBeenCalledWith('gone');
  });
});

describe('AddPropertyForm（B893: 上位領域の候補への添え書き）', () => {
  it('紀元前の終了日・不在・継続中を言い分け、地物の番号のまま選択する', async () => {
    const onChooseParent = vi.fn();
    const parentEndAt = vi.fn((id: string) => id === 'finite' ? { at: timePointYearMonthDay(-200, 4, 1), withChildren: false } : null);
    const at = timePointYear(-300);
    render(
      <AddPropertyForm
        showParent
        parentCandidates={[
          { featureId: 'finite' as never, displayName: '古国' },
          { featureId: 'absent' as never, displayName: '不在国', absent: true },
          { featureId: 'open' as never, displayName: '継続国' },
        ]}
        defaultParentId={null}
        currentTime={at}
        parentEndAt={parentEndAt}
        onChooseParent={onChooseParent}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const select = screen.getByTestId('add-parent') as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent, o.disabled])).toEqual([
      ['', '最上位（上位領域を持たない）', false],
      ['finite', '古国（現在の記録では紀元前200年4月1日で終了）', false],
      ['absent', '不在国（この年は存在しません）', false],
      ['open', '継続国', false],
    ]);
    expect(parentEndAt.mock.calls.map(([id]) => id)).toEqual(['finite', 'open']);
    const user = userEvent.setup();
    await user.selectOptions(select, 'finite');
    expect(onChooseParent).toHaveBeenLastCalledWith('finite');
    expect(select).toHaveAttribute('title', '古国（現在の記録では紀元前200年4月1日で終了）');
    await user.selectOptions(select, 'absent');
    expect(onChooseParent).toHaveBeenLastCalledWith('absent');
    expect(select).toHaveAttribute('title', '不在国（この年は存在しません）');
  });

  it('上位領域を尋ねない追加（点・線・分割・穴あけ）では終了時点の問い合わせを行わない', () => {
    const parentEndAt = vi.fn();
    render(
      <AddPropertyForm
        showParent={false}
        parentCandidates={[{ featureId: 'finite' as never, displayName: '古国' }]}
        defaultParentId={null}
        currentTime={timePointYear(1000)}
        parentEndAt={parentEndAt}
        onChooseParent={vi.fn()}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('add-parent')).toBeNull();
    expect(parentEndAt).not.toHaveBeenCalled();
  });
});

// 確認画面の外（背後を覆う層）を押しても、Esc と Tab が画面に届き続けることの検査。`user-event`
// は、ブラウザと同じく、押した場所にフォーカスを受け取れる要素がなければフォーカスを外す。

import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { BasemapAspectDialog } from '../file-ops/BasemapAspectDialog';
import { BasemapAspectPromptStore, basemapAspectQuestion } from '../file-ops/basemap-aspect';
import { buildEmptyProject } from '../file-ops/index';
import { HelpToolsController } from '../help-tools/HelpToolsController';
import { BulkKindLabelDialog } from '../property/BulkKindLabelDialog';
import { SettingsDialog } from '../settings/SettingsDialog';
import { COMMAND_ID, CommandRegistry } from '../shell/commands';
import { DISCARD_REASON, DraftDiscardConfirm } from '../shell/DraftDiscardConfirm';
import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';
import { createSessionStore } from '../state/store';

const noop = (): void => {};

const aspectStore = (): BasemapAspectPromptStore => {
  const store = new BasemapAspectPromptStore();
  void store.ask(basemapAspectQuestion({ widthPx: 300, heightPx: 200 })!);
  return store;
};

const SCREENS = [
  {
    name: '影響の確認',
    backdrop: 'x-backdrop',
    dialog: 'x',
    button: 'x-cancel',
    element: (
      <ImpactConfirmDialog
        testIdPrefix="x" title="題" groups={[]} confirmLabel="実行" cancelLabel="やめる" onConfirm={noop} onCancel={noop}
      />
    ),
  },
  {
    name: '種別の一括設定',
    backdrop: 'bulk-kind-backdrop',
    dialog: 'bulk-kind-dialog',
    button: 'bulk-kind-cancel',
    element: <BulkKindLabelDialog count={2} onConfirm={noop} onCancel={noop} />,
  },
  {
    name: '作成中の形を破棄する確認',
    backdrop: 't-confirm-backdrop',
    dialog: 't-confirm',
    button: 't-no',
    element: (
      <DraftDiscardConfirm idPrefix="t" reason={DISCARD_REASON.Tool} vertexCount={3} onKeep={noop} onDiscard={noop} />
    ),
  },
  {
    name: '背景地図の縦横比',
    backdrop: 'basemap-aspect-backdrop',
    dialog: 'basemap-aspect-dialog',
    button: 'basemap-aspect-cancel',
    element: <BasemapAspectDialog store={aspectStore()} onModalChange={undefined} />,
  },
];

describe('確認の画面の外を押す', () => {
  it.each(SCREENS)('$name: フォーカスは押す前の部品に残る', async ({ element, backdrop, button }) => {
    render(element);
    screen.getByTestId(button).focus();
    await userEvent.click(screen.getByTestId(backdrop));
    expect(document.activeElement).toBe(screen.getByTestId(button));
  });

  it.each(SCREENS)('$name: フォーカスが画面の外にあれば、画面へ戻る', async ({ element, backdrop, dialog }) => {
    render(element);
    (document.activeElement as HTMLElement).blur();
    await userEvent.click(screen.getByTestId(backdrop));
    expect(document.activeElement).toBe(screen.getByTestId(dialog));
  });

  // B1561: 設定・ヘルプは背景を押すと閉じるので、押したまま外へずらして離すと画面は
  // 開いたままになる。そのときフォーカスだけ本文へ落ちると Esc が届かなくなる。
  // 押した時点（離す前）でフォーカスが画面の中に残ることを見る。
  it('設定: 背後を押したままでもフォーカスは画面の中に残り、Esc で閉じる', async () => {
    const onClose = vi.fn();
    const store = createSessionStore<{ tag: string }>({ initialDomain: { tag: 'd' } });
    const s = store.getState();
    render(
      <SettingsDialog
        store={{
          projectSettings: s.projectSettings,
          appSettings: s.appSettings,
          projectLoadNonce: s.projectLoadNonce,
          updateProjectSetting: s.updateProjectSetting,
          setProjectTimelineRangeYears: s.setProjectTimelineRangeYears,
          updateAppSetting: s.updateAppSetting,
        }}
        canEdit
        onClose={onClose}
      />,
    );
    screen.getByTestId('settings-tab-project').focus();
    await userEvent.pointer({ keys: '[MouseLeft>]', target: screen.getByTestId('settings-backdrop') });
    expect(document.activeElement).toBe(screen.getByTestId('settings-tab-project'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.pointer({ keys: '[/MouseLeft]', target: screen.getByTestId('settings-dialog') });
  });

  it('ヘルプ: 背後を押したままでもフォーカスは画面の中に残り、Esc で閉じる', async () => {
    const store = createSessionStore({ initialDomain: buildEmptyProject() });
    const registry = new CommandRegistry();
    render(<HelpToolsController store={store} registry={registry} />);
    act(() => {
      registry.dispatch(COMMAND_ID.HelpAbout);
    });
    screen.getByTestId('about-panel-close').focus();
    await userEvent.pointer({ keys: '[MouseLeft>]', target: screen.getByTestId('about-panel-backdrop') });
    expect(document.activeElement).toBe(screen.getByTestId('about-panel-close'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByTestId('about-panel')).not.toBeInTheDocument();
  });

  it('外を押した後の Esc で閉じる', async () => {
    const onCancel = vi.fn();
    render(<BulkKindLabelDialog count={2} onConfirm={noop} onCancel={onCancel} />);
    await userEvent.click(screen.getByTestId('bulk-kind-backdrop'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { buildEmptyProject } from './file-ops/save-context';
import {
  chooseContextMenu,
  mountApp,
  openLedgerRowMenu,
  runLabeledMenuCommand,
  withName,
  type AppBench,
} from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { readRailObservation } from './e2e/rail-observation';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** 国 P は 1000 年と 1200 年に歴史の錨を持つ。州 a は 1000 年から、州 b は 1100 年から P の下位領域。 */
function world() {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 0, 20, 10, 10, 'P');
  return {
    ...buildEmptyProject(),
    histories: [
      history('P', [
        { year: 1000, features: [withName(aggregate('P'), '国')], vertices: [] },
        { year: 1200, features: [withName(aggregate('P'), '新しい国')], vertices: [] },
      ]),
      history('a', [{ year: 1000, features: [withName(a.feature, '州 a')], vertices: a.vertices }]),
      history('b', [{ year: 1100, features: [withName(b.feature, '州 b')], vertices: b.vertices }]),
    ],
  };
}

function years(app: AppBench, id: string): number[] | undefined {
  return app.store.getState().domain.histories
    .find((h) => h.featureId === fid(id))?.series.entries.map((e) => e.start.year);
}

describe('B1548 開始年変更の保存確認は書類の差し替えで閉じる', () => {
  it('影響の確認を開いたまま別の書類へ差し替えたら、前の書類の影響は出続けない', async () => {
    const app = await mountApp(latestStore, world());
    await app.moveTo(1000);
    await app.click('mode-view');
    act(() => app.store.getState().setActiveFeature(fid('P')));
    await app.flush();
    act(() => {
      fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-P-0-year'), { target: { value: '1050' } });
    });
    await app.click('save-button');
    expect(app.has('interval-save-impact')).toBe(true);
    expect(app.text('interval-save-impact')).toContain('州 a');

    const next = buildEmptyProject();
    act(() => app.store.getState().reflectLoadedProject(next, {}));
    await app.flush();
    expect(app.store.getState().domain).toBe(next);
    expect(app.has('interval-save-impact')).toBe(false);
  });
});

describe('B1549 削除確認の承認は、元に戻す・やり直し以外で記録が変わっても古い影響で通らない', () => {
  it('地物削除: 確認中に錨が増えたら、古い件数への承認では削除しない', async () => {
    const a = leafTile('a', 0, 0, 20, 20);
    const b = leafTile('b', 30, 0, 20, 20);
    const app = await mountApp(latestStore, {
      ...buildEmptyProject(),
      histories: [
        history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
      ],
    });
    await app.moveTo(1150);
    await app.click('mode-view');
    await app.click('sidebar-tab-list');
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();

    await openLedgerRowMenu(app, 'a');
    await chooseContextMenu(app, CONTEXT_MENU_ITEM_MESSAGES.delete);
    expect(app.has('delete-impact')).toBe(true);
    expect(app.text('delete-impact')).toContain('歴史の錨 1 件');

    // 元に戻す・やり直しではない確定で、消える錨が 1 件から 2 件へ増える。
    await runLabeledMenuCommand(app, 'edit', COMMAND_ID.EditCreateAnchorHere);
    expect(years(app, 'a')).toEqual([1000, 1150]);
    const after = app.store.getState().domain;
    expect(app.text('delete-impact')).toContain('歴史の錨 1 件');

    await app.click('delete-impact-confirm');
    expect(app.store.getState().domain).toBe(after);
    expect(years(app, 'a')).toEqual([1000, 1150]);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    expect(app.has('delete-impact')).toBe(false);

    // 現在の件数を示した確認を開き直したときだけ削除できる。
    await openLedgerRowMenu(app, 'a');
    await chooseContextMenu(app, CONTEXT_MENU_ITEM_MESSAGES.delete);
    expect(app.text('delete-impact')).toContain('歴史の錨 2 件');
    await app.click('delete-impact-confirm');
    expect(years(app, 'a')).toBeUndefined();
    expect(years(app, 'b')).toBeDefined();
  });

  it.each(['sidebar', 'rail'] as const)(
    '錨削除（%s）: 確認中に途中の錨が増えたら、古い影響への承認では削除しない',
    async (route) => {
      const app = await mountApp(latestStore, world());
      // 一覧側は 1000 年で開く。1150 年で開いて途中の錨を作ると、存続期間の欄が新しい錨の
      // ものに作り直されて確認自体が消える（対象2の疑い1）ため、承認の検査に届かない。
      await app.moveTo(route === 'sidebar' ? 1000 : 1150);
      await app.click('mode-view');
      act(() => app.store.getState().setActiveFeature(fid('P')));
      await app.flush();

      if (route === 'sidebar') {
        await app.click('anchor-interval-delete-anchor-P-0');
      } else {
        const lane = screen.getByTestId('anchor-lane');
        const marks = readRailObservation()!.getAnchorMarkPositions();
        fireEvent.contextMenu(lane, { clientX: lane.getBoundingClientRect().left + marks[0]! });
        await app.flush();
        const item = document.querySelector<HTMLButtonElement>('[data-rail-item="deleteAnchor"]');
        expect(item).not.toBeNull();
        fireEvent.click(item!);
        await app.flush();
      }
      expect(app.has('anchor-delete-impact')).toBe(true);
      expect(app.text('anchor-delete-impact')).toContain('1000年から1200年まで');

      // 元に戻す・やり直しではない記録の差し替えで、1000 年錨の効く範囲が 1150 年までに縮む。
      if (route === 'rail') {
        await runLabeledMenuCommand(app, 'edit', COMMAND_ID.EditCreateAnchorHere);
      } else {
        const changed = world();
        changed.histories[0] = history('P', [
          { year: 1000, features: [withName(aggregate('P'), '国')], vertices: [] },
          { year: 1150, features: [withName(aggregate('P'), '国')], vertices: [] },
          { year: 1200, features: [withName(aggregate('P'), '新しい国')], vertices: [] },
        ]);
        act(() => app.store.setState({ domain: changed }));
        await app.flush();
      }
      expect(years(app, 'P')).toEqual([1000, 1150, 1200]);
      const after = app.store.getState().domain;
      expect(app.text('anchor-delete-impact')).toContain('1000年から1200年まで');

      await app.click('anchor-delete-impact-confirm');
      expect(app.store.getState().domain).toBe(after);
      expect(years(app, 'P')).toEqual([1000, 1150, 1200]);
      expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
      expect(app.has('anchor-delete-impact')).toBe(false);
    },
  );
});

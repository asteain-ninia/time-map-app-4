// ツールの描きかけと右サイドバーの入力が両方あるときの確認の順番と、保存が拒否された画面での
// 描きかけの扱い。ツールの確認が先で、［続ける］なら点も入力も残る。［破棄する］の後に、まだ
// 必要なときだけ右サイドバーの確認を出す。2 つの確認は重ならない。実際の App で確認する（差し
// 替えるのは店の控えだけ）。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCoordinate } from '../domain/coordinate';
import { history, leafTile } from '../domain/deletion/fixtures';
import { asFeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench, runMenuCommand, propertyNameInput } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { DRAFT_DISCARD_STRINGS, STATUS_STRINGS } from './shell/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TYPED = '編集中';
let requestClose: (() => Promise<boolean>) | undefined;

async function mount(project: DomainProject): Promise<AppBench> {
  const app = await mountApp(latestStore, project, (bench) => {
    Object.assign(bench.api, { onCloseRequest: (run: () => Promise<boolean>) => {
      requestClose = run;
      return () => {};
    } });
  });
  await app.moveTo(1500);
  await app.click('mode-view');
  return app;
}

/** 離れた 2 つの面「エー」「ビー」。 */
function twoFaces(): DomainProject {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 60, 0, 20, 20);
  return { ...buildEmptyProject(), histories: [
    history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
    history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
  ] };
}

const modals = (): number => document.querySelectorAll('[aria-modal="true"]').length;
const phase = (): string | null => screen.queryByTestId('add-tool')?.getAttribute('data-phase') ?? null;

async function addFace(app: AppBench, x: number): Promise<void> {
  await app.click('tool-add.area');
  for (const [i, j] of [[0, 0], [10, 0], [10, 10], [0, 10]] as const) await app.tap('add-input-layer', x + i, 40 + j);
  await app.click('add-complete');
  await app.click('add-save');
  await waitFor(() => expect(phase()).toBe('idle'));
  await app.click('tool-edit.select');
}

/** 面を追加して最後の 1 つを元に戻し、「エー」の名前を打ち替える（保存しない）。 */
async function withTypedName(faces: readonly number[] = [-60, 100]): Promise<AppBench> {
  const app = await mount(twoFaces());
  // 2 つ目の追加をやり直すと、周りの面の自動配色も変わる。
  for (const x of faces) await addFace(app, x);
  await runMenuCommand(app, 'edit', COMMAND_ID.EditUndo);
  act(() => app.store.getState().setActiveFeature(asFeatureId('a')));
  await app.flush();
  act(() => { fireEvent.change(propertyNameInput(), { target: { value: TYPED } }); });
  await app.flush();
  return app;
}

interface Drawing {
  readonly board: string;
  readonly draw: (app: AppBench) => Promise<void>;
  readonly redo: (app: AppBench) => Promise<void>;
  readonly kept: (app: AppBench) => void;
}

const redoFromName = (app: AppBench) => app.key('y', { ctrlKey: true, code: 'KeyY' });
const drawFace = async (app: AppBench) => {
  await app.click('tool-add.area');
  for (const [x, y] of [[-40, -40], [-20, -40], [-20, -25]] as const) await app.tap('add-input-layer', x, y);
};
const drawKnife = async (app: AppBench) => {
  await app.click('tool-edit.knife');
  for (const [x, y] of [[10, 25], [10, -5]] as const) await app.tap('knife-input-layer', x, y);
};

/** 点を置く操作を終え、名前の入力へ進んだ形から確定履歴のやり直しを呼ぶ。 */
async function closeFace(app: AppBench, byEnter = false): Promise<void> {
  if (byEnter) await app.key('Enter', { code: 'Enter' });
  else await app.click('add-complete');
  expect(phase()).toBe('propertyForm');
  expect(screen.getByTestId('add-name')).toHaveValue('');
  act(() => screen.getByTestId('add-name').focus());
}
function expectHeldFace(app: AppBench): void {
  expect(phase()).toBe('propertyForm');
  expect(screen.getByTestId('add-name')).toHaveValue('');
  expect(app.text('add-vertex-count')).toBe('3');
}

describe('点を置く途中は編集メニューのやり直しを止める', () => {
  it.each([
    { name: '面の追加', draw: drawFace, count: 'add-vertex-count', points: '3' },
    { name: '分割', draw: drawKnife, count: 'knife-point-count', points: '2' },
  ])('$name: 押せない理由を示し、確認を出さずに点と右欄入力を残す', async ({ draw, count, points }) => {
    const app = await withTypedName();
    await draw(app);
    const before = app.store.getState().domain;
    const selection = app.store.getState().selection;
    expect(app.text('app-can-redo')).toBe('1');
    expect(app.text(count)).toBe(points);
    await app.click('menu-edit');
    const item = screen.getByTestId('menu-items-edit').querySelector<HTMLButtonElement>(
      `[data-command="${COMMAND_ID.EditRedo}"]`,
    )!;
    expect(item).toBeDisabled();
    expect(item).toHaveAttribute('aria-disabled', 'true');
    // 文も、状態行の断りと同じものになっている。
    expect(item.closest('[title]')).toHaveAttribute('title', expect.stringContaining(STATUS_STRINGS.redoWhileDrawing));
    act(() => { fireEvent.click(item); });
    await app.flush();
    expect(modals()).toBe(0);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.has('knife-draft-discard-confirm')).toBe(false);
    await app.key('Escape');
    expect(modals()).toBe(0);
    expect(app.text(count)).toBe(points);
    expect(propertyNameInput()).toHaveValue(TYPED);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().selection).toEqual(selection);
    expect(app.text('app-can-redo')).toBe('1');
  });
});

const DRAWINGS: Record<string, Drawing> = {
  '面を Enter で閉じた空の名前の欄・Ctrl+Y': {
    board: 'add-draft-discard',
    draw: async (app) => {
      await drawFace(app);
      await closeFace(app, true);
    },
    redo: redoFromName,
    kept: expectHeldFace,
  },
  '面を完了ボタンで閉じた空の名前の欄・Ctrl+Y': {
    board: 'add-draft-discard',
    draw: async (app) => {
      await drawFace(app);
      await closeFace(app);
    },
    redo: redoFromName,
    kept: expectHeldFace,
  },
  '分割を確定して引き継ぐ面を選んだ空の名前の欄・Ctrl+Y': {
    board: 'knife-draft-discard',
    draw: async (app) => {
      await drawKnife(app);
      await app.click('knife-confirm-cut');
      await screen.findByTestId('knife-confirm-inheritor');
      await app.click('knife-confirm-inheritor');
      expect(screen.getByTestId('knife-tool')).toHaveAttribute('data-flow', 'entering-properties');
      expect(screen.getByTestId('add-name')).toHaveValue('');
      act(() => screen.getByTestId('add-name').focus());
    },
    redo: redoFromName,
    kept: () => {
      expect(screen.getByTestId('knife-tool')).toHaveAttribute('data-flow', 'entering-properties');
      expect(screen.getByTestId('add-name')).toHaveValue('');
    },
  },
};

describe('やり直しで選択が動いたとき、道具の確認が先に 1 枚だけ出る', () => {
  it.each(Object.entries(DRAWINGS).flatMap(([name, c]) =>
    (['button', 'escape'] as const).map((answer) => [name, answer, c] as const)))(
    '%s: ［続ける］なら点も右サイドバーの入力も残り、右サイドバーの確認は出ない（%s）', async (_name, answer, c) => {
      const app = await withTypedName();
      await c.draw(app);
      await c.redo(app);
      expect(app.has(`${c.board}-confirm`)).toBe(true);
      expect(app.has('draft-discard-confirm')).toBe(false);
      expect(modals()).toBe(1);

      if (answer === 'button') await app.click(`${c.board}-no`);
      else await app.key('Escape');
      expect(modals()).toBe(0);
      expect(app.store.getState().activeFeature).toBe(asFeatureId('a'));
      expect(propertyNameInput()).toHaveValue(TYPED);
      c.kept(app);
    });

  it.each(Object.entries(DRAWINGS))(
    '%s: ［破棄する］の後に右サイドバーの確認が出て、［元の場所に戻る］で入力へ戻れる', async (_name, c) => {
      const app = await withTypedName();
      await c.draw(app);
      await c.redo(app);
      await app.click(`${c.board}-yes`);
      expect(app.has(`${c.board}-confirm`)).toBe(false);
      expect(app.has('draft-discard-confirm')).toBe(true);
      expect(modals()).toBe(1);

      await app.click('draft-discard-confirm-cancel');
      expect(modals()).toBe(0);
      expect(app.store.getState().activeFeature).toBe(asFeatureId('a'));
      expect(propertyNameInput()).toHaveValue(TYPED);
    });

  // 1 つだけ追加した面をやり直すと、「エー」の 1500 年に自動配色の新しい歴史の錨ができる。
  it('［続ける］の後、残せない終了の入力があれば右サイドバーの確認が出て先に言い、無ければ聞かない', async () => {
    const endField = (): HTMLInputElement | null =>
      document.querySelector<HTMLInputElement>('[data-testid^="anchor-interval-end-"][data-testid$="-year"]');
    const app = await withTypedName([-60]);
    await drawFace(app);
    await closeFace(app);
    await redoFromName(app);
    await app.click('add-draft-discard-no');
    expect(modals()).toBe(0);
    expect(propertyNameInput()).toHaveValue(TYPED);
    cleanup();

    const again = await withTypedName([-60]);
    act(() => { fireEvent.click(document.querySelector('[data-testid^="anchor-interval-end-"][data-testid$="-specify"]')!); });
    act(() => { fireEvent.change(endField()!, { target: { value: '1800' } }); });
    await again.flush();
    await drawFace(again);
    await closeFace(again);
    await redoFromName(again);
    await again.click('add-draft-discard-no');
    expect(again.text('draft-discard-confirm')).toContain(
      PROPERTY_STRINGS.draftDiscardIntervalLost([PROPERTY_STRINGS.intervalEndTitle]));
    expect(modals()).toBe(1);
    await again.click('draft-discard-confirm-cancel');
    expect(modals()).toBe(0);
    expect(propertyNameInput()).toHaveValue(TYPED);
    expect(endField()).toBeDisabled();
    expect(endField()?.value).toBe('');
    expectHeldFace(again);
  });

  it('道具の確認の上に終了の確認が出ても、上から順に答えられ、点も入力も残る', async () => {
    const app = await withTypedName();
    await drawFace(app);
    await closeFace(app);
    await redoFromName(app);
    let closed: boolean | undefined;
    act(() => { void requestClose!().then((result) => { closed = result; }); });
    await app.flush();
    expect(app.has('unsaved-cancel')).toBe(true);
    await app.click('unsaved-cancel');
    expect(closed).toBe(false);
    await app.click('add-draft-discard-no');
    expect(modals()).toBe(0);
    expectHeldFace(app);
    expect(propertyNameInput()).toHaveValue(TYPED);
  });
});

/** 「エー」の角に吸着させた面が、角の動く 2000 年に自分と交わって断られる所まで進める。 */
async function toRejected(): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 20, 20);
  const moved = a.vertices.map((v, i) => (i === 2 ? { ...v, coordinate: createCoordinate(20, 60) } : v));
  const app = await mount({ ...buildEmptyProject(), histories: [history('a', [
    { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
    { year: 2000, features: [withName(a.feature, 'エー')], vertices: moved },
  ])] });
  await app.click('tool-add.area');
  for (const [x, y] of [[20, 20], [30, 40], [45, 40], [45, 25]] as const) await app.tap('add-input-layer', x, y);
  await app.click('add-complete');
  fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい面' } });
  act(() => screen.getByTestId('add-save').focus());
  await app.click('add-save');
  await waitFor(() => expect(phase()).toBe('rejected'));
  return app;
}

/** 断られた画面のまま、［戻って編集］で点と名前が戻る。 */
async function expectStillHeld(app: AppBench): Promise<void> {
  expect(phase()).toBe('rejected');
  await app.click('add-rejected-back');
  expect(app.text('add-vertex-count')).toBe('4');
  await app.click('add-complete');
  expect(screen.getByTestId('add-name')).toHaveValue('新しい面');
}

describe('追加の保存が断られた画面も、ほかの描きかけと同じく捨てる前に聞く', () => {
  const leaving: readonly (readonly [string, (app: AppBench) => Promise<void>])[] = [
    ['道具を「選択」へ替える', (app) => app.click('tool-edit.select')],
    ['線の追加へ替える', (app) => app.click('tool-add.line')],
    ['鍵を「読むだけ」にする', (app) => app.click('mode-view')],
    ['編集メニューの［選択を解除］', (app) => runMenuCommand(app, 'edit', COMMAND_ID.EditDeselect)],
    ['年を動かす', (app) => app.moveTo(1600)],
  ];

  it.each(leaving)('%s: ［続ける］なら何も失わず、［破棄する］なら捨てたものを言う', async (_name, leave) => {
    const app = await toRejected();
    await leave(app);
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await app.click('add-draft-discard-no');
    expect(phase()).toBe('rejected');

    await leave(app);
    await app.click('add-draft-discard-yes');
    expect(phase()).not.toBe('rejected');
    expect(app.text('statusbar-result')).toContain(DRAFT_DISCARD_STRINGS.discardedShapeAndTyped);
  });

  it.each(leaving)('%s: ［続ける］の後に［戻って編集］で点と名前が戻る', async (_name, leave) => {
    const app = await toRejected();
    await leave(app);
    await app.click('add-draft-discard-no');
    await expectStillHeld(app);
  });

  it('窓を閉じる・新規の前に聞き、取りやめれば何も失わない', async () => {
    const app = await toRejected();
    let closed: boolean | undefined;
    act(() => { void requestClose!().then((result) => { closed = result; }); });
    await app.flush();
    expect(closed).toBeUndefined();
    await app.click('unsaved-cancel');
    expect(closed).toBe(false);

    await runMenuCommand(app, 'file', COMMAND_ID.FileNew);
    await app.click('unsaved-cancel');
    await expectStillHeld(app);
  });

  it('Esc は［戻って編集］と同じで、確認を出さず点を打つ局面へ戻る。名前も残る', async () => {
    const app = await toRejected();
    await app.key('Escape');
    expect(phase()).toBe('drawing');
    expect(modals()).toBe(0);
    expect(app.text('add-vertex-count')).toBe('4');
    await app.click('add-complete');
    expect(screen.getByTestId('add-name')).toHaveValue('新しい面');
  });
});

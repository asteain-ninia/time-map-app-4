// 道具の描きかけと右サイドバーの入力が両方あるときの確認の順と、保存が断られた画面の描きかけの扱い。
// 道具の確認が先で、［続ける］なら点も入力も残る。［捨てる］の後に、まだ要るときだけ
// 右サイドバーの確認を出す。2 枚は重ならない。実際の App で見る（差し替えるのは店の控えだけ）。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createCoordinate } from '../domain/coordinate';
import { history, leafTile } from '../domain/deletion/fixtures';
import { asFeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { DRAFT_DISCARD_STRINGS } from './shell/strings';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TYPED = '編集中';
let requestClose: (() => Promise<boolean>) | undefined;

async function mount(project: DomainProject): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project, (bench) => {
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

async function runCommand(app: AppBench, menu: string, command: string): Promise<void> {
  await app.click(`menu-${menu}`);
  const item = screen.getByTestId(`menu-items-${menu}`).querySelector(`[data-command="${command}"]`);
  if (item === null) throw new Error(`${command} が無い`);
  act(() => { fireEvent.click(item); });
  await app.flush();
}

/** 右サイドバーの名前の欄（追加の道具の名前の欄は別）。 */
function nameInput(): HTMLElement {
  const found = screen.getAllByLabelText(PROPERTY_STRINGS.nameLabel)
    .find((element) => element.getAttribute('data-testid') !== 'add-name');
  if (found === undefined) throw new Error('右サイドバーに名前の欄が無い');
  return found;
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
  await runCommand(app, 'edit', COMMAND_ID.EditUndo);
  act(() => app.store.getState().setActiveFeature(asFeatureId('a')));
  await app.flush();
  act(() => { fireEvent.change(nameInput(), { target: { value: TYPED } }); });
  await app.flush();
  return app;
}

interface Drawing {
  readonly board: string;
  readonly draw: (app: AppBench) => Promise<void>;
  readonly redo: (app: AppBench) => Promise<void>;
  readonly kept: (app: AppBench) => void;
}

const redoFromMenu = (app: AppBench) => runCommand(app, 'edit', COMMAND_ID.EditRedo);
const drawFace = async (app: AppBench) => {
  await app.click('tool-add.area');
  for (const [x, y] of [[-40, -40], [-20, -40], [-20, -25]] as const) await app.tap('add-input-layer', x, y);
};

const DRAWINGS: Record<string, Drawing> = {
  '面の点を打つ途中・メニューのやり直し': {
    board: 'add-draft-discard',
    draw: drawFace,
    redo: redoFromMenu,
    kept: (app) => {
      expect(phase()).toBe('drawing');
      expect(app.text('add-vertex-count')).toBe('3');
    },
  },
  '面の空の名前の欄・Ctrl+Y': {
    board: 'add-draft-discard',
    draw: async (app) => {
      await drawFace(app);
      await app.click('add-complete');
      act(() => screen.getByTestId('add-name').focus());
    },
    redo: (app) => app.key('y', { ctrlKey: true, code: 'KeyY' }),
    kept: (app) => {
      expect(phase()).toBe('propertyForm');
      expect(app.has('add-name')).toBe(true);
    },
  },
  '分割の線を引く途中・メニューのやり直し': {
    board: 'knife-draft-discard',
    draw: async (app) => {
      await app.click('tool-edit.knife');
      for (const [x, y] of [[5, 10], [10, 25], [10, -5]] as const) await app.tap('knife-input-layer', x, y);
    },
    redo: redoFromMenu,
    kept: (app) => { expect(app.text('knife-point-count')).toBe('2'); },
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
      expect(nameInput()).toHaveValue(TYPED);
      c.kept(app);
    });

  it.each(Object.entries(DRAWINGS))(
    '%s: ［捨てる］の後に右サイドバーの確認が出て、［元の場所へ戻る］で入力へ戻れる', async (_name, c) => {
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
      expect(nameInput()).toHaveValue(TYPED);
    });

  // 1 つだけ追加した面をやり直すと、「エー」の 1500 年に自動配色の新しい歴史の錨ができる。
  it('［続ける］の後、入力した終了は残り、残せない開始があるときだけ右サイドバーの確認が出て先に言う', async () => {
    const field = (part: string): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(`[data-testid^="anchor-interval-${part}-"][data-testid$="-year"]`)!;
    const typeEnd = async (app: AppBench): Promise<void> => {
      act(() => { fireEvent.click(document.querySelector('[data-testid^="anchor-interval-end-"][data-testid$="-specify"]')!); });
      act(() => { fireEvent.change(field('end'), { target: { value: '1800' } }); });
      await app.flush();
    };
    const app = await withTypedName([-60]);
    await typeEnd(app);
    await drawFace(app);
    await redoFromMenu(app);
    await app.click('add-draft-discard-no');
    expect(modals()).toBe(0);
    expect(nameInput()).toHaveValue(TYPED);
    expect([field('start').value, field('end').value]).toEqual(['1500', '1800']);
    cleanup();

    const again = await withTypedName([-60]);
    await typeEnd(again);
    act(() => { fireEvent.change(field('start'), { target: { value: '900' } }); });
    await drawFace(again);
    await redoFromMenu(again);
    await again.click('add-draft-discard-no');
    expect(again.text('draft-discard-confirm')).toContain(
      PROPERTY_STRINGS.draftDiscardIntervalLost([PROPERTY_STRINGS.intervalStartTitle]));
    expect(modals()).toBe(1);
    await again.click('draft-discard-confirm-cancel');
    expect(modals()).toBe(0);
    expect(nameInput()).toHaveValue(TYPED);
    expect(field('end').value).toBe('1800');
    expect(again.text('add-vertex-count')).toBe('3');
  });

  it('道具の確認の上に終了の確認が出ても、上から順に答えられ、点も入力も残る', async () => {
    const app = await withTypedName();
    await drawFace(app);
    await redoFromMenu(app);
    let closed: boolean | undefined;
    act(() => { void requestClose!().then((result) => { closed = result; }); });
    await app.flush();
    expect(app.has('unsaved-cancel')).toBe(true);
    await app.click('unsaved-cancel');
    expect(closed).toBe(false);
    await app.click('add-draft-discard-no');
    expect(modals()).toBe(0);
    expect(app.text('add-vertex-count')).toBe('3');
    expect(nameInput()).toHaveValue(TYPED);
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

/** 断られた画面のまま、［戻って直す］で点と名前が戻る。 */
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
    ['編集メニューの［選択を外す］', (app) => runCommand(app, 'edit', COMMAND_ID.EditDeselect)],
    ['年を動かす', (app) => app.moveTo(1600)],
  ];

  it.each(leaving)('%s: ［続ける］なら何も失わず、［捨てる］なら捨てたものを言う', async (_name, leave) => {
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

  it.each(leaving)('%s: ［続ける］の後に［戻って直す］で点と名前が戻る', async (_name, leave) => {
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

    await runCommand(app, 'file', COMMAND_ID.FileNew);
    await app.click('unsaved-cancel');
    await expectStillHeld(app);
  });

  it('Esc は［戻って直す］と同じで、確認を出さず点を打つ局面へ戻る。名前も残る', async () => {
    const app = await toRejected();
    await app.key('Escape');
    expect(phase()).toBe('drawing');
    expect(modals()).toBe(0);
    expect(app.text('add-vertex-count')).toBe('4');
    await app.click('add-complete');
    expect(screen.getByTestId('add-name')).toHaveValue('新しい面');
  });
});

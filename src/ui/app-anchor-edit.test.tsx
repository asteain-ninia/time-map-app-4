// 「ほかの錨から項目を写す」（錨編集）を、画面の入口（右サイドバー・時間軸の右クリック・コマンド）から確定・元に
// 戻す・保存して開き直す所まで確かめる。書き換え内容のルールは `consistency-binding.anchor-edit.test.tsx` で
// 確認する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createColorInfo } from '../domain/attributes';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { withColor } from '../domain/feature';
import { serialize, type DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import { ANCHOR_EDIT_STRINGS } from './property/anchor-edit-strings';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { MENU_ITEM_LABELS } from './shell/strings';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** a は 1000 年「甲」、1300 年「乙」で角が 1 つ動き、1500 年「丙」。b は 1300 年から a の元の角の所に居る。 */
function world(neighbour = false): DomainProject {
  const a = leafTile('a', 0, 0, 20, 20);
  const small = leafTile('a', 0, 0, 10, 20);
  const b = leafTile('b', 12, 0, 20, 20);
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [
        { year: 1000, features: [withName(a.feature, '甲')], vertices: a.vertices },
        { year: 1300, features: [withName(small.feature, '乙')], vertices: small.vertices },
        { year: 1500, features: [withName(small.feature, '丙')], vertices: small.vertices },
      ]),
      ...(neighbour ? [history('b', [{ year: 1300, features: [withName(b.feature, 'ビー')], vertices: b.vertices }])] : []),
    ],
  };
}

async function start(project: DomainProject, year = 1300): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as never, project);
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  return app;
}

/** その年の a の「名前 一番東の経度」。 */
function at(app: AppBench, year: number, root = app.store.getState().domain): string {
  const f = featureByIdAt(root, timePointYear(year), fid('a'));
  if (f?.kind !== 'leaf') return '居ない';
  const store = verticesAt(root, timePointYear(year));
  const east = Math.max(...f.shape.rings[0]!.vertexIds.map((v) => getVertex(store, v)!.coordinate.lon));
  return `${f.attributes.name} ${String(east)}`;
}

const all = (app: AppBench): string[] => [1000, 1300, 1500].map((year) => at(app, year));

const undo = async (app: AppBench): Promise<void> => {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
};

const OPEN = 'anchor-edit-open-anchor-a-1';

async function openRail(app: AppBench, index: number): Promise<HTMLButtonElement> {
  const { readRailObservation } = await import('./e2e/rail-observation');
  const lane = screen.getByTestId('anchor-lane');
  const marks = readRailObservation()!.getAnchorMarkPositions();
  act(() => { fireEvent.contextMenu(lane, { clientX: lane.getBoundingClientRect().left + marks[index]! }); });
  await app.flush();
  return document.querySelector<HTMLButtonElement>('[data-rail-item="editAnchorItems"]')!;
}

describe('ほかの錨から項目を写す', () => {
  it('唯一の州に最上位の所属を写すと、国の記録も削除されることを確定前に知らせる（B1152）', async () => {
    const a = leafTile('a', 0, 0, 20, 20);
    const app = await start({
      ...buildEmptyProject(),
      histories: [
        history('a', [
          { year: 1000, features: [a.feature], vertices: a.vertices },
          { year: 1300, features: [{ ...a.feature, parentId: fid('p') }], vertices: a.vertices },
          { year: 1500, features: [a.feature], vertices: a.vertices },
        ]),
        history('p', [{ year: 1300, end: 1500, features: [withName(aggregate('p'), '王国')], vertices: [] }]),
      ],
    });
    const before = app.store.getState().domain;
    const warning = PROPERTY_STRINGS.endHereImpactCascadedWhole('王国');
    await app.click(OPEN);
    expect(app.text('anchor-edit')).not.toContain(warning);
    await app.click('anchor-edit-parent-older');
    expect(app.text('anchor-edit')).toContain(warning);
    await app.click('anchor-edit-parent-keep');
    expect(app.text('anchor-edit')).not.toContain(warning);
    expect(app.store.getState().domain).toBe(before);
    await app.click('anchor-edit-parent-newer');
    expect(app.text('anchor-edit')).toContain(warning);
    await app.click('anchor-edit-confirm');
    expect(app.store.getState().domain.histories.map((h) => h.featureId)).toEqual([fid('a')]);
    await undo(app);
    expect(app.store.getState().domain).toEqual(before);
  });

  it('州が離れた期間だけ国が存在しないときは、再び存在する年を知らせる（B1152）', async () => {
    const a = leafTile('a', 0, 0, 20, 20, 'p');
    const b = leafTile('b', 30, 0, 10, 10, 'p');
    const app = await start({
      ...buildEmptyProject(),
      histories: [
        history('a', [
          { year: 1000, features: [leafTile('a', 0, 0, 20, 20).feature], vertices: a.vertices },
          { year: 1300, features: [a.feature], vertices: a.vertices },
          { year: 1500, features: [withName(a.feature, '州')], vertices: a.vertices },
        ]),
        history('b', [{ year: 1000, end: 1300, features: [b.feature], vertices: b.vertices }]),
        history('p', [{ year: 1000, features: [withName(aggregate('p'), '王国')], vertices: [] }]),
      ],
    });
    await app.click(OPEN);
    await app.click('anchor-edit-parent-older');
    expect(app.text('anchor-edit')).toContain(PROPERTY_STRINGS.endHereImpactCascaded('王国', '1300年'));
    expect(app.text('anchor-edit')).toContain(PROPERTY_STRINGS.endHereImpactCascadedReturns('王国', '1500年'));
    await app.click('anchor-edit-confirm');
    const after = app.store.getState().domain;
    expect([1299, 1300, 1499, 1500].map((year) => featureByIdAt(after, timePointYear(year), fid('p')) !== undefined))
      .toEqual([true, false, false, true]);
  });

  it('右サイドバーのボタンは、「存続期間を編集」を閉じたままでも、歴史の錨の一覧を開けば見える', async () => {
    const app = await start(world());
    (screen.getByTestId('anchor-section') as HTMLDetailsElement).open = true;
    expect((screen.getByTestId('anchor-interval-anchor-a-1') as HTMLDetailsElement).open).toBe(false);
    expect(screen.getByTestId(OPEN)).toBeVisible();
    expect(app.has('anchor-edit')).toBe(false);
  });

  it('右サイドバーから形だけを 1 つ古い錨から写すと、名前は残り、ほかの錨は変わらない。元に戻す 1 回で戻る', async () => {
    const app = await start(world());
    expect(all(app)).toEqual(['甲 20', '乙 10', '丙 10']);
    await app.click(OPEN);
    // 種別は 3 本とも空なので選べない。形は 1 つ新しい錨と同じなので、古いほうだけ選べる。
    expect(screen.getByTestId('anchor-edit-kindLabel-older')).toBeDisabled();
    expect(screen.getByTestId('anchor-edit-shape-newer')).toBeDisabled();
    expect(screen.getByTestId('anchor-edit-confirm')).toBeDisabled();
    await app.click('anchor-edit-shape-older');
    await app.click('anchor-edit-confirm');
    expect(app.has('anchor-edit')).toBe(false);
    expect(all(app)).toEqual(['甲 20', '乙 20', '丙 10']);
    expect(app.text('statusbar-result')).toContain(ANCHOR_EDIT_STRINGS.done('1300年', '形'));

    // 保存して開き直しても同じ。
    const saved = serialize(app.store.getState().domain);
    await undo(app);
    expect(all(app)).toEqual(['甲 20', '乙 10', '丙 10']);
    app.api.next = async () => ({ ok: true, path: '/tmp/x.gimoza', manifest: saved, baseMapImage: new Uint8Array() });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    expect(all(app)).toEqual(['甲 20', '乙 20', '丙 10']);
  });

  it('通常表示色が同じでも、写す選択表示色と不透明度を確定する前に見比べられる（B1151）', async () => {
    const a = leafTile('a', 0, 0, 20, 20);
    const older = createColorInfo(false, '#101010', '#ababab', '#333333', 'older-legacy-theme', 1, 0.75);
    const target = { ...older, paletteTheme: 'current-legacy-theme', selectedColor: '#202020', selectedOpacity: 0.5 };
    const app = await start({
      ...buildEmptyProject(),
      histories: [history('a', [
        { year: 1000, features: [withColor(a.feature, older)], vertices: a.vertices },
        { year: 1300, features: [withColor(a.feature, target)], vertices: a.vertices },
      ])],
    });
    await app.click(OPEN);
    const row = screen.getByTestId('anchor-edit-row-color');
    expect(row).not.toHaveTextContent(older.paletteTheme);
    expect(row).not.toHaveTextContent(target.paletteTheme);
    const cells = row.querySelectorAll('td');
    for (const [index, color] of [target, older].entries()) {
      expect(cells[index]).toHaveTextContent(color.selectedColor);
      expect(cells[index]).toHaveTextContent(String(color.selectedOpacity));
    }
    await app.click('anchor-edit-color-older');
    await app.click('anchor-edit-confirm');
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1300), fid('a'))!.color).toEqual(older);
  });

  it('自動配色の色を手動の色の歴史の錨へ写すと、隣と違う色ならその色のままになる', async () => {
    const paint = (auto: boolean, fill: string) => createColorInfo(auto, fill, fill, '#333333');
    const a = leafTile('a', 0, 0, 20, 20);
    const app = await start({
      ...buildEmptyProject(),
      histories: [history('a', [
        { year: 1000, features: [withColor(a.feature, paint(true, '#59a14f'))], vertices: a.vertices },
        { year: 1300, features: [withColor(a.feature, paint(false, '#cc0000'))], vertices: a.vertices },
      ])],
    });
    await app.click(OPEN);
    await app.click('anchor-edit-color-older');
    await app.click('anchor-edit-confirm');
    const color = featureByIdAt(app.store.getState().domain, timePointYear(1300), fid('a'))!.color;
    expect([color.autoColorEnabled, color.fillColor]).toEqual([true, '#59a14f']);
  });

  it('名前を 1 つ新しい錨から写す。［キャンセル］では何も変わらない', async () => {
    const app = await start(world());
    const before = app.store.getState().domain;
    await app.click(OPEN);
    await app.click('anchor-edit-name-newer');
    // 画面の外を押しても、フォーカスは画面の中に残る（Esc と Tab が届く）。
    await userEvent.click(screen.getByTestId('anchor-edit-backdrop'));
    expect(screen.getByTestId('anchor-edit').contains(document.activeElement)).toBe(true);
    await app.click('anchor-edit-cancel');
    expect(app.store.getState().domain).toBe(before);
    await app.click(OPEN);
    // 前に選んだ項目は残らない。
    expect(screen.getByTestId('anchor-edit-name-keep')).toBeChecked();
    await app.click('anchor-edit-name-newer');
    await app.click('anchor-edit-confirm');
    expect(all(app)).toEqual(['甲 20', '丙 10', '丙 10']);
  });

  it('時間軸の右クリックでは、その錨の年へ移動してから開く', async () => {
    const app = await start(world(), 1000);
    const item = await openRail(app, 2);
    expect(item.disabled).toBe(false);
    act(() => item.click());
    await app.flush();
    expect(app.store.getState().currentTime.year).toBe(1500);
    await app.click('anchor-edit-name-older');
    await app.click('anchor-edit-confirm');
    expect(all(app)).toEqual(['甲 20', '乙 10', '乙 10']);
  });

  it('写した形が隣と重なれば重なりの解決で止まり、解決して確定した文にも、写した項目が付く', async () => {
    const app = await start(world(true));
    await app.click(OPEN);
    await app.click('anchor-edit-shape-older');
    await app.click('anchor-edit-confirm');
    expect(app.has('conflict-dialog')).toBe(true);
    expect(all(app)).toEqual(['甲 20', '乙 10', '丙 10']);
    for (const row of document.querySelectorAll('[data-testid^="conflict-row-"][data-state]')) {
      act(() => { fireEvent.click(row.querySelectorAll('input[data-testid^="policy-"]')[0]!); });
      await app.flush();
    }
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
    expect(all(app)).toEqual(['甲 20', '乙 20', '丙 10']);
    expect(app.text('statusbar-result')).toContain(ANCHOR_EDIT_STRINGS.doneSentence('1300年', '形'));
    await undo(app);
    expect(all(app)).toEqual(['甲 20', '乙 10', '丙 10']);
  });

  it('共有を解除した角は、隣の角を新しい年で動かして戻した後に形を写しても、別々のまま（B841）', async () => {
    const a = leafTile('a', 0, 0, 20, 20);
    const b = leafTile('b', 20, 0, 20, 20, undefined, [a]);
    const app = await start({
      ...buildEmptyProject(),
      histories: [
        history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
        history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      ],
    }, 1000);
    const select = async (id: string): Promise<void> => {
      act(() => app.store.getState().setActiveFeature(fid(id)));
      await app.flush();
    };
    /** その年に a と b が共有する頂点の座標。 */
    const shared = (year: number): string[] => {
      const root = app.store.getState().domain;
      const cited = (id: string) => {
        const f = featureByIdAt(root, timePointYear(year), fid(id));
        return f?.kind === 'leaf' ? f.shape.rings[0]!.vertexIds : [];
      };
      const store = verticesAt(root, timePointYear(year));
      return cited('a').filter((v) => cited('b').includes(v)).map((v) => {
        const { lon, lat } = getVertex(store, v)!.coordinate;
        return `${String(lon)},${String(lat)}`;
      });
    };
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer', 20, 0);
    await app.rightClick('map-input-layer', 20, 0);
    act(() => document.querySelector<HTMLButtonElement>('[data-item-kind="unshare"]')!.click());
    await app.flush();
    expect(shared(1000)).toEqual(['20,20']);
    await app.moveTo(1300);
    await app.drag([20, 0], [5, 0]);
    // 動かして戻すと、b の角の番号は 1300 年から替わる。
    await select('b');
    await app.drag([20, 0], [30, -15]);
    await app.drag([30, -15], [20, 0]);
    await select('a');
    const open = document.querySelectorAll<HTMLElement>('[data-testid^="anchor-edit-open-"]');
    await app.click(open[open.length - 1]!.dataset['testid']!);
    await app.click('anchor-edit-shape-older');
    await app.click('anchor-edit-confirm');
    expect(app.text('statusbar-result')).toContain(ANCHOR_EDIT_STRINGS.done('1300年', '形'));
    expect([shared(1000), shared(1300)]).toEqual([['20,20'], ['20,20']]);
  });

  it('右サイドバーに未確定の変更があれば、破棄してよいかを確認してから写す', async () => {
    const app = await start(world());
    act(() => {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '入力中' } });
    });
    await app.flush();
    const before = app.store.getState().domain;
    await app.click(OPEN);
    await app.click('anchor-edit-shape-older');
    await app.click('anchor-edit-confirm');
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-confirm');
    expect(all(app)).toEqual(['甲 20', '乙 20', '丙 10']);
    expect(app.has('draft-discard-confirm')).toBe(false);
  });

  it('歴史の錨が 1 つしか無い地物では、ボタンは出ず、メニューは理由つきで押せない', async () => {
    const only = leafTile('a', 0, 0, 20, 20);
    const app = await start({
      ...buildEmptyProject(),
      histories: [history('a', [{ year: 1000, features: [withName(only.feature, '甲')], vertices: only.vertices }])],
    });
    expect(app.has('anchor-edit-open-anchor-a-0')).toBe(false);
    const row = await openRail(app, 0);
    expect(row.disabled).toBe(true);
    expect(row.title).toBe(ANCHOR_EDIT_STRINGS.refusedSoleAnchor);
  });

  it('編集メニューから、表示中の年に効いている錨を開く。閲覧のみでは押せない', async () => {
    const app = await start(world(), 1400);
    const item = async (): Promise<HTMLElement> => {
      await app.click('menu-edit');
      return screen.getByRole('menuitem', { name: new RegExp(MENU_ITEM_LABELS[COMMAND_ID.EditAnchorItems]) });
    };
    const enabled = await item();
    act(() => { fireEvent.click(enabled); });
    await app.flush();
    expect(app.text('anchor-edit')).toContain(ANCHOR_EDIT_STRINGS.targetHeading('1300年'));
    await app.click('anchor-edit-cancel');
    await app.click('mode-view');
    expect(app.has(OPEN)).toBe(false);
    expect(await item()).toBeDisabled();
  });
});

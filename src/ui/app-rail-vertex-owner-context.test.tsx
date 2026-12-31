// #787: 頂点だけを選んだ時間軸の右クリックは、帯の地物と同じ対象を使う。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence';
import { CAL } from '../domain/persistence/fixtures';
import { asVertexId } from '../domain/ids';
import { timePointYear } from '../domain/time/time-point';

import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import { DEFERRED_INTENT_CHANGED } from './shell/strings';
import { RAIL_STRINGS } from './timeline/rail-strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

type Route = 'feature' | 'vertex' | 'shared';
const routes = ['feature', 'vertex', 'shared'] as const;
const a = leafTile('a', 0, 0, 20, 20);
const b = leafTile('b', 20, 0, 20, 20, undefined, [a]);
const named = (tile: typeof a, name: string, id = tile.feature.id) => ({
  features: [{ ...withName(tile.feature, name), id, color: { ...tile.feature.color, autoColorEnabled: false } }],
  vertices: tile.vertices,
});
function world(changedShape = false): DomainProject {
  const olderB = changedShape ? leafTile('old-b', 40, 0, 20, 20) : b;
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, ...named(a, '甲旧') }, { year: 1200, ...named(a, '甲新') }]),
      history('b', [
        { year: 1000, ...named(olderB, '乙旧', fid('b')) },
        { year: 1500, ...named(b, '乙新') },
      ]),
    ],
  };
}

async function editing(root: DomainProject, year: number): Promise<AppBench> {
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  const app = await mountApp(latestStore, root);
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}

async function select(app: AppBench, route: Route): Promise<string> {
  if (route === 'feature') {
    act(() => app.store.getState().setActiveFeature(fid('a')));
  } else {
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer', route === 'shared' ? 20 : 0, 0);
    const selection = app.store.getState().selection;
    expect(selection.activeFeature).toBeNull();
    expect(selection.vertexOwner).toBe('a');
    expect([...selection.vertexIds]).toEqual([route === 'shared' ? 'v-a-1' : 'v-a-0']);
    if (route === 'shared') {
      // 先に選んでから隠す。選択が持つ owner は a のまま、見えている帯の持ち主は b。
      act(() => app.store.getState().setFeatureHidden(fid('a'), true));
    }
  }
  await app.flush();
  const id = route === 'shared' ? 'b' : 'a';
  expect(readRailObservation()!.getAnchorLaneStats().featureId).toBe(id);
  return id;
}

const entries = (app: AppBench, id: string) =>
  app.store.getState().domain.histories.find((h) => h.featureId === fid(id))!.series.entries;
const years = (app: AppBench, id: string) => entries(app, id).map((e) => e.start.year);
const nameAt = (app: AppBench, id: string, year: number) =>
  featureByIdAt(app.store.getState().domain, timePointYear(year), fid(id))?.attributes.name;

type Action = 'deleteAnchor' | 'endAtAnchor' | 'editAnchorItems' | 'changeAnchorStart';
async function menu(app: AppBench, index: number, action: Action): Promise<HTMLButtonElement> {
  const lane = screen.getByTestId('anchor-lane');
  const marks = readRailObservation()!.getAnchorMarkPositions();
  expect(marks[index]).toBeDefined();
  act(() => fireEvent.contextMenu(lane, { clientX: lane.getBoundingClientRect().left + marks[index]!, clientY: 10 }));
  await app.flush();
  const context = screen.getByTestId('context-menu');
  expect(context).toHaveAttribute('data-rail-target', 'anchor');
  return context.querySelector<HTMLButtonElement>(`[data-rail-item="${action}"]`)!;
}

async function choose(app: AppBench, item: HTMLButtonElement): Promise<void> {
  expect(item).toBeEnabled();
  act(() => fireEvent.click(item));
  await app.flush();
}

function firstName(id: string): string { return id === 'a' ? '甲旧' : '乙旧'; }
function otherId(id: string): string { return id === 'a' ? 'b' : 'a'; }

describe('頂点だけを選んだ時間軸の右クリック', () => {
  it.each(routes)('%s: 錨を消す対象は帯の地物。取りやめと確定', async (route) => {
    const app = await editing(world(), 1600);
    const id = await select(app, route);
    const before = app.store.getState().domain;
    const other = entries(app, otherId(id));
    await choose(app, await menu(app, 1, 'deleteAnchor'));
    expect(app.has('anchor-delete-impact')).toBe(true);
    expect(app.store.getState().currentTime.year).toBe(1600);
    await app.click('anchor-delete-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
    await choose(app, await menu(app, 1, 'deleteAnchor'));
    await app.click('anchor-delete-impact-confirm');
    expect(years(app, id)).toEqual([1000]);
    expect(nameAt(app, id, 1600)).toBe(firstName(id));
    expect(entries(app, otherId(id))).toEqual(other);
    expect(app.store.getState().currentTime.year).toBe(1600);
  });

  it.each(routes)('%s: 右クリックした錨の年に帯の地物を終了する', async (route) => {
    const app = await editing(world(), 1600);
    const id = await select(app, route);
    const other = entries(app, otherId(id));
    const year = id === 'a' ? 1200 : 1500;
    const item = await menu(app, 1, 'endAtAnchor');
    expect(item.textContent).toBe(PROPERTY_STRINGS.endHereLabel(`${year}年`));
    await choose(app, item);
    if (app.has('end-here-impact')) await app.click('end-here-impact-confirm');
    expect(nameAt(app, id, year - 1)).toBe(firstName(id));
    expect(nameAt(app, id, year)).toBeUndefined();
    expect(entries(app, otherId(id))).toEqual(other);
    expect(app.store.getState().currentTime.year).toBe(1600);
  });

  it.each(routes)('%s: 最初の錨で終了できない理由も帯の地物から引く', async (route) => {
    const app = await editing(world(), 1600);
    await select(app, route);
    const before = app.store.getState().domain;
    const item = await menu(app, 0, 'endAtAnchor');
    expect(item).toBeDisabled();
    expect(item.title).toBe(RAIL_STRINGS.menuReasonEndAtRunStart);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().currentTime.year).toBe(1600);
  });

  it.each(routes)('%s: 写す対象は右クリックした地物と錨で、年移動だけではない', async (route) => {
    const app = await editing(world(), 1100);
    const id = await select(app, route);
    const before = app.store.getState().domain;
    const other = entries(app, otherId(id));
    const year = id === 'a' ? 1200 : 1500;
    await choose(app, await menu(app, 1, 'editAnchorItems'));
    expect(app.store.getState().currentTime.year).toBe(year);
    expect(app.has('anchor-edit')).toBe(true);
    expect(app.text('anchor-edit-row-name')).toContain(firstName(id));
    await app.click('anchor-edit-cancel');
    expect(app.store.getState().domain).toBe(before);
    await choose(app, await menu(app, 1, 'editAnchorItems'));
    await app.click('anchor-edit-name-older');
    await app.click('anchor-edit-confirm');
    expect(nameAt(app, id, year)).toBe(firstName(id));
    expect(entries(app, otherId(id))).toEqual(other);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
  });

  it('共有角から過去の錨へ移ると選び直されても、写す対象は移動前の帯の地物', async () => {
    const app = await editing(world(true), 1600);
    const id = await select(app, 'shared');
    const other = entries(app, otherId(id));
    await choose(app, await menu(app, 0, 'editAnchorItems'));
    expect(app.store.getState().currentTime.year).toBe(1000);
    expect(app.has('anchor-edit')).toBe(true);
    expect(app.text('anchor-edit-row-name')).toContain('乙新');
    await app.click('anchor-edit-name-newer');
    await app.click('anchor-edit-confirm');
    expect(nameAt(app, id, 1000)).toBe('乙新');
    expect(entries(app, otherId(id))).toEqual(other);
  });

  it.each(['feature', 'vertex'] as const)('%s: 削除を断る錨で確認を開かず理由を出す', async (route) => {
    // B259/B914: 900 年と 1200 年は州を持つ国、1000 年は州の無い面。
    const province = leafTile('s', 0, 0, 20, 10, 'P');
    const face = leafTile('P', 0, 0, 18, 10);
    const app = await editing({
      ...buildEmptyProject(),
      histories: [
        history('P', [
          { year: 900, features: [withName(aggregate('P'), '国')], vertices: [] },
          { year: 1000, ...named(face, '国') },
          { year: 1200, features: [withName(aggregate('P'), '国')], vertices: [] },
        ]),
        history('s', [
          { year: 900, end: 1000, ...named(province, '州') },
          { year: 1200, ...named(province, '州') },
        ]),
      ],
    }, 1100);
    if (route === 'feature') act(() => app.store.getState().setActiveFeature(fid('P')));
    else {
      await app.click('tool-edit.vertex');
      await app.tap('map-input-layer', 0, 0);
      expect(app.store.getState().selection.activeFeature).toBeNull();
      expect(app.store.getState().selection.vertexOwner).toBe('P');
    }
    await app.flush();
    expect(readRailObservation()!.getAnchorLaneStats().featureId).toBe('P');
    const before = app.store.getState().domain;
    await choose(app, await menu(app, 1, 'deleteAnchor'));
    expect(app.has('anchor-delete-impact')).toBe(false);
    expect(app.text('statusbar-result')).toContain('歴史の錨を削除できません');
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.intervalExtendedShapeDiffers('1000年'));
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().currentTime.year).toBe(1100);
  });
});

describe('時間軸の開始年編集', () => {
  it.each(['feature', 'vertex', 'shared', 'shared-changing'] as const)('%s: 移動後も元の帯の開始年欄を開く', async (route) => {
    const app = await editing(world(route === 'shared-changing'), 1600);
    const id = await select(app, route === 'shared-changing' ? 'shared' : route);
    const before = app.store.getState().domain;
    const item = await menu(app, 0, 'changeAnchorStart');
    await choose(app, item);
    expect(app.store.getState().currentTime.year).toBe(1000);
    const input = screen.getByTestId(`anchor-interval-start-anchor-${id}-0-year`);
    expect(input).toHaveFocus();
    expect(app.store.getState().domain).toBe(before);
    const other = entries(app, otherId(id));
    act(() => fireEvent.change(input, { target: { value: '950' } }));
    await app.click('save-button');
    expect(years(app, id)).toEqual([950, id === 'a' ? 1200 : 1500]);
    expect(entries(app, otherId(id))).toEqual(other);
  });

  it.each([false, true])('共有角が移動先で無い場合の右欄入力確認（破棄する=%s）', async (discard) => {
    const app = await editing(world(true), 1600);
    const id = await select(app, 'shared');
    const before = app.store.getState().domain;
    const selection = app.store.getState().selection;
    const nameInput = () => document.querySelector<HTMLInputElement>(`[data-testid="property-panel"] [aria-label="${PROPERTY_STRINGS.nameLabel}"]`)!;
    act(() => fireEvent.change(nameInput(), { target: { value: '乙の未保存入力' } }));
    await choose(app, await menu(app, 0, 'changeAnchorStart'));
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().currentTime.year).toBe(1000);
    expect(app.store.getState().selection.activeFeature).toBeNull();
    expect(app.has('anchor-interval-start-anchor-b-0-year')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    await app.click(discard ? 'draft-discard-confirm-confirm' : 'draft-discard-confirm-cancel');
    if (discard) {
      expect(app.store.getState().currentTime.year).toBe(1000);
      expect(app.store.getState().selection.activeFeature).toBe(id);
      expect(screen.getByTestId('anchor-interval-start-anchor-b-0-year')).toHaveFocus();
      expect(nameInput().value).toBe('乙旧');
    } else {
      expect(app.store.getState().currentTime.year).toBe(1600);
      expect(app.store.getState().selection).toEqual(selection);
      expect(nameInput().value).toBe('乙の未保存入力');
      expect(app.has('anchor-interval-start-anchor-b-0-year')).toBe(false);
      // 取りやめた操作が後から復活しない。
      act(() => fireEvent.change(nameInput(), { target: { value: '乙新' } }));
      await app.flush();
      await app.moveTo(1000);
      expect(app.has('anchor-interval-start-anchor-b-0-year')).toBe(false);
    }
    expect(app.store.getState().domain).toBe(before);
  });

  it('確認中に別の頂点だけの選択へ変わっても、その新しい選択を上書きしない', async () => {
    const c = leafTile('c', 70, 0, 10, 10);
    const project = world(true);
    const app = await editing({
      ...project,
      histories: [...project.histories, history('c', [{ year: 1000, ...named(c, '丙') }])],
    }, 1600);
    await select(app, 'shared');
    const before = app.store.getState().domain;
    const name = document.querySelector<HTMLInputElement>(`[data-testid="property-panel"] [aria-label="${PROPERTY_STRINGS.nameLabel}"]`)!;
    act(() => fireEvent.change(name, { target: { value: '未保存入力' } }));
    await choose(app, await menu(app, 0, 'changeAnchorStart'));
    expect(app.has('draft-discard-confirm')).toBe(true);
    // 通常は確認が地図を覆う。外から選択が変わる場合も、古い要求で別の選択を奪わない。
    act(() => app.store.getState().replaceVertexSelection(fid('c'), [asVertexId('v-c-0')]));
    await app.flush();
    const newer = app.store.getState().selection;
    expect(newer.activeFeature).toBeNull();
    expect(newer.vertexOwner).toBe('c');
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().selection).toEqual(newer);
    expect(app.store.getState().currentTime.year).toBe(1000);
    expect(app.has('anchor-interval-start-anchor-b-0-year')).toBe(false);
    expect(app.text('statusbar-result')).toContain(DEFERRED_INTENT_CHANGED);
    expect(app.store.getState().domain).toBe(before);
  });

  it('移動先で帯の地物が表示条件に隠れると、選び直さず理由を出す', async () => {
    const oldB = leafTile('old-b', 40, 0, 20, 20, 'P');
    const app = await editing({
      ...buildEmptyProject(),
      histories: [
        history('a', [{ year: 1000, ...named(a, '甲旧') }, { year: 1200, ...named(a, '甲新') }]),
        history('b', [
          { year: 1000, ...named(oldB, '乙旧', fid('b')) },
          { year: 1500, ...named(b, '乙新') },
        ]),
        history('P', [{ year: 1000, end: 1500, features: [withName(aggregate('P'), '国')], vertices: [] }]),
      ],
    }, 1600);
    act(() => app.store.getState().setFilterDepthThreshold(0));
    await app.flush();
    await select(app, 'shared');
    const before = app.store.getState().domain;
    await choose(app, await menu(app, 0, 'changeAnchorStart'));
    expect(app.store.getState().currentTime.year).toBe(1000);
    expect(app.store.getState().selection.activeFeature).toBeNull();
    expect(app.has('anchor-interval-start-anchor-b-0-year')).toBe(false);
    expect(app.text('statusbar-result')).toContain(RAIL_STRINGS.menuReasonStartTargetUnavailable);
    expect(app.store.getState().domain).toBe(before);
  });
});

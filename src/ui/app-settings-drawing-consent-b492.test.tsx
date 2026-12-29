// B492: 設定でタイムラインの範囲を狭めて、いま見ている年が範囲の外へ出るとき、ツールに破棄の確認が必要な
// 描きかけがあれば、設定を保存する前に確認する（所有者の裁定 2026-12-23）。［設定に戻る］を選ぶと設定は変わらず、
// 描きかけも残る。実際の App で確認する。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes } from '../domain/attributes';
import { history, leafTile } from '../domain/deletion/fixtures';
import { withAttributes } from '../domain/feature';
import type { DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { PROJECT_FIELD_STRINGS, SETTINGS_STRINGS } from './settings/strings';
import { DRAFT_DISCARD_STRINGS } from './shell/strings';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 1000 年から在る面「A国」を 1 つ持つ書類を開き、1500 年で鍵を開ける。 */
async function mount(): Promise<AppBench> {
  const tile = leafTile('A', 0, 0, 20, 20);
  const project: DomainProject = { ...buildEmptyProject(), histories: [
    history('A', [{ year: 1000, features: [withAttributes(tile.feature, createBasicAttributes('A国', 1000, 3000))],
      vertices: tile.vertices }]),
  ] };
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  await app.moveTo(1500);
  await app.click('mode-view');
  return app;
}

/** 設定を開き、タイムライン最大年を打って［保存］を押す。 */
async function saveMaxYear(app: AppBench, year: number): Promise<void> {
  await app.click('menu-tools');
  const command = screen.getByTestId('menu-items-tools').querySelector('[data-command="tools.settings"]');
  expect(command).not.toBeNull();
  act(() => {
    fireEvent.click(command!);
  });
  await app.flush();
  await app.click('settings-tab-project');
  act(() => {
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear), { target: { value: String(year) } });
  });
  await app.click('settings-save');
}

/** 面の道具で、A国から離れた所に点を打つ。 */
async function drawFacePoints(app: AppBench, count: number): Promise<void> {
  await app.click('tool-add.area');
  const points = [[40, 40], [60, 40], [60, 60], [40, 60]] as const;
  for (const [x, y] of points.slice(0, count)) await app.tap('add-input-layer', x, y);
  expect(app.text('add-vertex-count')).toBe(String(count));
}

const maxYear = (app: AppBench): number => app.store.getState().projectSettings.timelineMaxYear;

describe('B492: 描きかけを捨てることになる設定の保存は、保存する前に聞く', () => {
  it('確定できる描きかけがあると、保存の前に聞く。［設定に戻る］なら設定も年も描きかけも変わらない', async () => {
    const app = await mount();
    await drawFacePoints(app, 3);
    await saveMaxYear(app, 1100);
    expect(app.has('settings-drawing-consent')).toBe(true);
    expect(app.text('settings-drawing-consent')).toContain(SETTINGS_STRINGS.drawingConsentBody);
    // まだ何も確定していない。
    expect(maxYear(app)).toBe(10000);
    expect(app.store.getState().currentTime.year).toBe(1500);
    expect(app.text('add-vertex-count')).toBe('3');
    expect(screen.getByTestId('settings-save')).toBeDisabled();

    await app.click('settings-drawing-keep');
    expect(app.has('settings-drawing-consent')).toBe(false);
    // 設定のダイアログは開いたままで、打った値も残る。
    expect(app.has('settings-dialog')).toBe(true);
    expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear)).toHaveValue(1100);
    expect(maxYear(app)).toBe(10000);
    expect(app.store.getState().currentTime.year).toBe(1500);
    expect(app.text('add-vertex-count')).toBe('3');
  });

  it('聞いている間の Esc は［設定に戻る］と同じ（設定のダイアログは閉じない）', async () => {
    const app = await mount();
    await drawFacePoints(app, 3);
    await saveMaxYear(app, 1100);
    expect(app.has('settings-drawing-consent')).toBe(true);
    await app.key('Escape');
    expect(app.has('settings-drawing-consent')).toBe(false);
    expect(app.has('settings-dialog')).toBe(true);
    expect(maxYear(app)).toBe(10000);
    expect(app.text('add-vertex-count')).toBe('3');
  });

  it('［作成中の形を破棄して設定を保存］なら設定を確定し、年が範囲へ寄り、捨てたことを今までどおり言う', async () => {
    const app = await mount();
    await drawFacePoints(app, 3);
    await saveMaxYear(app, 1100);
    await app.click('settings-drawing-discard');
    expect(app.has('settings-dialog')).toBe(false);
    expect(maxYear(app)).toBe(1100);
    expect(app.store.getState().currentTime.year).toBe(1100);
    expect(app.text('add-vertex-count')).toBe('0');
    expect(app.text('statusbar-result')).toContain(DRAFT_DISCARD_STRINGS.discarded(3));
  });

  it('分ける道具の描きかけでも同じに聞く（描きかけの有無は 4 つの道具で同じ 1 つの口）', async () => {
    const app = await mount();
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 15, 5);
    await app.tap('knife-input-layer', 14, 11);
    await app.tap('knife-input-layer', 14, -1);
    expect(app.text('knife-point-count')).toBe('2');
    await saveMaxYear(app, 1100);
    expect(app.has('settings-drawing-consent')).toBe(true);
    await app.click('settings-drawing-keep');
    expect(maxYear(app)).toBe(10000);
    expect(app.text('knife-point-count')).toBe('2');
  });

  it('聞かない: 年が範囲の中に残る保存は、描きかけがあってもそのまま確定し、描きかけも残る', async () => {
    const app = await mount();
    await drawFacePoints(app, 3);
    await saveMaxYear(app, 2000);
    expect(app.has('settings-drawing-consent')).toBe(false);
    expect(app.has('settings-dialog')).toBe(false);
    expect(maxYear(app)).toBe(2000);
    expect(app.text('add-vertex-count')).toBe('3');
  });

  it('聞かない: 確定できる点数に届かない描きかけは、今までどおり聞かずに捨てて言う', async () => {
    const app = await mount();
    await drawFacePoints(app, 2);
    await saveMaxYear(app, 1100);
    expect(app.has('settings-drawing-consent')).toBe(false);
    expect(app.has('settings-dialog')).toBe(false);
    expect(maxYear(app)).toBe(1100);
    expect(app.store.getState().currentTime.year).toBe(1100);
    expect(app.text('statusbar-result')).toContain(DRAFT_DISCARD_STRINGS.discarded(2));
  });

  it('設定の変更を「元に戻す」で範囲が狭まる道: 点を打っている間は届かない（Ctrl+Z は最後の点を戻す）', async () => {
    const app = await mount();
    await app.moveTo(500);
    await saveMaxYear(app, 1000);
    await saveMaxYear(app, 3000);
    await app.moveTo(2000);
    await drawFacePoints(app, 3);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.text('add-vertex-count')).toBe('2');
    expect(maxYear(app)).toBe(3000);
    expect(app.store.getState().currentTime.year).toBe(2000);
  });

  it('設定の変更を「元に戻す」で範囲が狭まる道: 名前を入れる段からは届き、今までどおり聞かずに捨てて言う', async () => {
    const app = await mount();
    await app.moveTo(500);
    await saveMaxYear(app, 1000);
    await saveMaxYear(app, 3000);
    await app.moveTo(2000);
    await drawFacePoints(app, 3);
    await app.click('add-complete');
    expect(app.has('add-property-form')).toBe(true);
    // 名前の欄は何も打っていないので、Ctrl+Z は記録の「元に戻す」へ通る。
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(maxYear(app)).toBe(1000);
    expect(app.store.getState().currentTime.year).toBe(1000);
    expect(app.has('settings-drawing-consent')).toBe(false);
    expect(app.has('add-property-form')).toBe(false);
    expect(app.text('statusbar-result')).toContain(DRAFT_DISCARD_STRINGS.discardedShape);
  });

  it('設定の変更を「やり直す」で範囲が狭まる道: 点を打っている間は断られ、名前を入れる段からは届いて捨てて言う', async () => {
    const app = await mount();
    await app.moveTo(500);
    await saveMaxYear(app, 1000);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(maxYear(app)).toBe(10000);
    await app.moveTo(2000);
    await drawFacePoints(app, 3);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(maxYear(app)).toBe(10000);
    expect(app.text('add-vertex-count')).toBe('3');
    await app.click('add-complete');
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(maxYear(app)).toBe(1000);
    expect(app.store.getState().currentTime.year).toBe(1000);
    expect(app.has('settings-drawing-consent')).toBe(false);
    expect(app.has('add-property-form')).toBe(false);
    expect(app.text('statusbar-result')).toContain(DRAFT_DISCARD_STRINGS.discardedShape);
  });

  it('聞かない: 描きかけが無ければ、年が範囲の外へ出る保存もそのまま確定する', async () => {
    const app = await mount();
    await saveMaxYear(app, 1100);
    expect(app.has('settings-drawing-consent')).toBe(false);
    expect(app.has('settings-dialog')).toBe(false);
    expect(maxYear(app)).toBe(1100);
  });
});

describe('第247 G1: 拒否される設定は描きかけを捨てる確認より先に断る',()=>{
  it('年の範囲を狭めても別の入力が不正なら、描きかけを捨てる確認は出さない',async()=>{
    const app=await mount();
    await drawFacePoints(app,3);
    await app.click('menu-tools');
    const command=screen.getByTestId('menu-items-tools').querySelector('[data-command="tools.settings"]');
    act(()=>fireEvent.click(command!));
    await app.flush();
    await app.click('settings-tab-project');
    act(()=>{
      fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear),{target:{value:'1100'}});
      fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm),{target:{value:'0'}});
    });
    await app.click('settings-save');
    expect(app.has('settings-drawing-consent')).toBe(false);
    expect(app.has('settings-errors')).toBe(true);
    expect(maxYear(app)).toBe(10000);
    expect(app.text('add-vertex-count')).toBe('3');
    // 値を直したときは通常の確認に進み、そこで戻ることもできる。
    act(()=>fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm),{target:{value:'40075'}}));
    await app.click('settings-save');
    expect(app.has('settings-drawing-consent')).toBe(true);
    await app.click('settings-drawing-keep');
    expect(app.text('add-vertex-count')).toBe('3');
    expect(maxYear(app)).toBe(10000);
  });
  it.each([-9999999,9999999])('範囲外の最大年 %i は理由を出し、描きかけを保つ',async year=>{
    const app=await mount();
    await drawFacePoints(app,3);
    await saveMaxYear(app,year);
    expect(app.has('settings-drawing-consent')).toBe(false);
    expect(app.has('settings-errors')).toBe(true);
    expect(maxYear(app)).toBe(10000);
    expect(app.store.getState().currentTime.year).toBe(1500);
    expect(app.text('add-vertex-count')).toBe('3');
    expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear)).toHaveValue(year);
  });
});

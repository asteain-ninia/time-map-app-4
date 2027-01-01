import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid } from '../domain/deletion/fixtures';
import { hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { mountApp, typeInto, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function material(neighbor: boolean) {
  const face = [[-47.1291474,36.5405169],[-42.2896748,36.8573346],[-42.5229148,43.7062084],[-47.6425401,43.5181772]] as const;
  const needle = [[-42.5229149,43.7062083],[-48.5997446,43.5902342],[-48.5997445,43.5902342]] as const;
  const land = (id: string, points: readonly (readonly [number, number])[], ids: string[]) =>
    hist(id, [{ year: 1000, features: [leafOf(id, ids)], vertices: verts(points.map(([x,y],i) => [ids[i]!,x,y])) }]);
  const north = land('U', [face[3],face[2],[-44,47]], ['p3','p2','u']);
  const d = land('D', [[0,0],[10,0],[10,10],[0,10]], ['d0','s0','s1','d1']);
  const e = land('E', [[10,0],[20,0],[20,10],[10,10]], ['s0','e0','e1','s1']);
  return project([land('T',face,['p0','p1','p2','p3']),land('N',needle,['n0','n1','n2']),...(neighbor ? [north] : []),d,e]);
}
async function marks(app: AppBench, ids: string[]) {
  act(() => app.store.getState().setFeatureMarks(ids.map(fid)));
  await app.flush();
}
async function setup(neighbor = true) {
  const app = await mountApp(latestStore, material(neighbor));
  if (app.has('repair-dialog')) await app.click('repair-apply');
  await app.moveTo(1000);
  await app.click('mode-view');
  await app.click('sidebar-tab-list');
  await marks(app, ['T','N']);
  await app.click('tool-edit.merge');
  await app.click('merge-confirm');
  expect(app.has('merge-options-dialog')).toBe(true);
  return app;
}
async function names(app: AppBench) {
  await app.click('merge-parent-create');
  await typeInto(app,'merge-parent-create-name','新しい親');
  await app.click('merge-property-new');
  await typeInto(app,'merge-property-new-name','結合後の未保存名');
}
async function refuse(app: AppBench) {
  const before = app.store.getState().domain;
  const undo = app.text('app-can-undo');
  await app.click('merge-options-confirm');
  await app.flush();
  expect(app.store.getState().domain).toBe(before);
  expect(app.text('app-can-undo')).toBe(undo);
  expect(app.text('merge-message')).toContain('結合できません（不正な形状）');
  expect(app.has('merge-options-dialog')).toBe(false);
}
function expectNames() {
  expect(screen.getByTestId('merge-parent-create')).toBeChecked();
  expect(screen.getByTestId('merge-parent-create-name')).toHaveValue('新しい親');
  expect(screen.getByTestId('merge-property-new')).toBeChecked();
  expect(screen.getByTestId('merge-property-new-name')).toHaveValue('結合後の未保存名');
}
describe('B1321 結合が断られたあと、選択を入れ直す', () => {
  it('実際の不正形状で拒否、2つの新規名と選択を続けて取り直せる', async () => {
    const app = await setup();
    await names(app);
    await refuse(app);
    await app.click('merge-confirm');
    expectNames();
    await refuse(app);
    await app.click('merge-confirm');
    expectNames();
    // 自分でダイアログをキャンセルしたら保持は終わる。
    await app.click('merge-options-cancel');
    await app.click('merge-confirm');
    expect(screen.getByTestId('merge-parent-none')).toBeChecked();
    expect(screen.getByTestId('merge-property-inherit')).toBeChecked();
  });
  it('B1334 新規上位領域の種別と所属先を保持し、所属先が新しい結合対象になれば選び直す', async () => {
    const app = await setup();
    await names(app);
    await typeInto(app, 'merge-parent-create-kind', '連邦');
    await app.click('merge-create-terminal-under');
    await app.click('merge-create-terminal-pick-item-D');
    await refuse(app);
    await app.click('merge-confirm');
    expectNames();
    expect(screen.getByTestId('merge-parent-create-kind')).toHaveValue('連邦');
    expect(screen.getByTestId('merge-create-terminal-under')).toBeChecked();
    expect(screen.getByTestId('merge-create-terminal-pick-item-D')).toHaveAttribute('aria-selected', 'true');
    await refuse(app);
    await marks(app, ['D','E']);
    await app.click('merge-confirm');
    expectNames();
    expect(screen.getByTestId('merge-parent-create-kind')).toHaveValue('連邦');
    expect(screen.getByTestId('merge-create-terminal-pick-item-D')).toBeDisabled();
    expect(screen.getByTestId('merge-options-refusal')).toBeVisible();
    expect(screen.getByTestId('merge-options-confirm')).toBeDisabled();
    await app.click('merge-create-terminal-top');
    expect(screen.getByTestId('merge-options-confirm')).not.toBeDisabled();
    expect(app.has('merge-options-refusal')).toBe(false);
    await app.click('merge-options-confirm');
    expect(app.has('merge-options-dialog')).toBe(false);
  });
  it('継承する対象を外したときは継承元だけを取り直し、新しい親の名前は消さない', async () => {
    const app = await setup();
    await app.click('merge-parent-create');
    await typeInto(app,'merge-parent-create-name','新しい親');
    fireEvent.change(screen.getByTestId('merge-property-inherit-pick'), { target: { value: 'N' } });
    await refuse(app);
    await app.click('merge-confirm');
    expect(screen.getByTestId('merge-property-inherit-pick')).toHaveValue('N');
    // ダイアログ確認後に再度断られてから、印で対象を差し替える。
    await refuse(app);
    await marks(app, ['T','U']);
    await app.click('merge-confirm');
    expect(screen.getByTestId('merge-parent-create-name')).toHaveValue('新しい親');
    expect(screen.getByTestId('merge-property-inherit-pick')).not.toHaveValue('N');
    expect(['T','U']).toContain((screen.getByTestId('merge-property-inherit-pick') as HTMLSelectElement).value);
  });
  it.each(['merge-cancel','tool-edit.knife'])('拒否のあと %s で切り替えると以前の選択は残さない', async (action) => {
    const app = await setup();
    await names(app);
    await refuse(app);
    await app.click(action);
    await app.click('tool-edit.merge');
    await app.click('merge-confirm');
    expect(screen.getByTestId('merge-parent-none')).toBeChecked();
    expect(screen.getByTestId('merge-property-inherit')).toBeChecked();
  });
  it('すべての対象を替えても新規名は保持、成功後の別の結合には持ち越さない', async () => {
    const app = await setup();
    await names(app);
    await refuse(app);
    await marks(app, ['D','E']);
    await app.click('merge-confirm');
    expectNames();
    const before = app.store.getState().domain;
    await app.click('merge-options-confirm');
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.has('merge-options-dialog')).toBe(false);
    await marks(app, ['T','U']);
    await app.click('merge-confirm');
    expect(screen.getByTestId('merge-parent-none')).toBeChecked();
    expect(screen.getByTestId('merge-property-inherit')).toBeChecked();
  });
  it('北の隣接地物が無い対照では同じ結合が確定する', async () => {
    const app = await setup(false);
    await app.click('merge-property-new');
    await typeInto(app,'merge-property-new-name','結合後の未保存名');
    const before = app.store.getState().domain;
    await app.click('merge-options-confirm');
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.text('app-can-undo')).toBe('1');
    expect(app.has('merge-options-dialog')).toBe(false);
  });
});

// 第70: 止まったカーソルの Ctrl、確定拒否後、格子のプレビューを、押した結果と一致させる。実際の App
// の画面座標、吸着・入力層、オプションバーの表示を通す。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes } from '../domain/attributes';
import { history, leafTile } from '../domain/deletion/fixtures';
import { withAttributes } from '../domain/feature';
import type { DomainProject } from '../domain/persistence';
import { ADD_STRINGS } from './add/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { featuresAt, verticesAt } from './live-lookup';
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); harness.stores.length = 0; });

const message = (app: AppBench) => app.text('option-bar-next-step');
const count = (app: AppBench) => Number(app.text('add-vertex-count'));
const refusal = ADD_STRINGS.snapAlreadyUsed;

function screenPoint(lon: number, lat: number) {
  const hook = (window as unknown as { __E2E__: {
    screenToWorld(x: number, y: number): { lon: number; lat: number };
  } }).__E2E__;
  const a = hook.screenToWorld(0, 0), x = hook.screenToWorld(100, 0), y = hook.screenToWorld(0, 100);
  return {
    clientX: (lon - a.lon) * 100 / (x.lon - a.lon),
    clientY: (lat - a.lat) * 100 / (y.lat - a.lat),
  };
}

async function at(app: AppBench, clientX: number, clientY: number, action: 'hover' | 'click', ctrlKey = false) {
  const layer = screen.getByTestId('add-input-layer');
  const event = { clientX, clientY, ctrlKey, pointerId: 1 };
  if (action === 'hover') {
    act(() => fireEvent.pointerMove(layer, event));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  } else {
    act(() => fireEvent.pointerDown(layer, { ...event, button: 0, buttons: 1 }));
    act(() => fireEvent.pointerUp(layer, { ...event, button: 0, buttons: 0 }));
    await app.flush();
  }
}

async function atWorld(app: AppBench, lon: number, lat: number, action: 'hover' | 'click', ctrl = false) {
  const { clientX, clientY } = screenPoint(lon, lat);
  await at(app, clientX, clientY, action, ctrl);
}

async function mount() {
  const piece = leafTile('A', 0, 0, 20, 20);
  const name = 'A国';
  const feature = withAttributes(piece.feature, createBasicAttributes(name, 1000, 3000));
  const root = { ...buildEmptyProject(), histories: [history('A', [{ year: 1000, features: [feature], vertices: piece.vertices }])] };
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('tool-add.area');
  return { app, name, piece };
}


async function ctrlKey(app: AppBench, down: boolean) {
  const event = { key: 'Control', code: 'ControlLeft', ctrlKey: down };
  act(() => down ? fireEvent.keyDown(window, event) : fireEvent.keyUp(window, event));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  await app.flush();
}

it('カーソルを止めたままCtrlを押すと使用済み頂点の断りが外れ、置ける', async () => {
  const { app } = await mount();
  await atWorld(app, 0, 0, 'click');
  await atWorld(app, -2, -2, 'hover');
  expect(message(app)).toBe(refusal);
  await ctrlKey(app, true);
  const beforeClick = message(app);
  await atWorld(app, -2, -2, 'click', true);
  expect(count(app)).toBe(2);
  expect(beforeClick).not.toBe(refusal);
});

it('カーソルを止めたままCtrlを離すと使用済み頂点の断りが戻り、置けない', async () => {
  const { app } = await mount();
  await atWorld(app, 0, 0, 'click');
  await ctrlKey(app, true);
  await atWorld(app, -2, -2, 'hover', true);
  expect(message(app)).not.toBe(refusal);
  await ctrlKey(app, false);
  const beforeClick = message(app);
  await atWorld(app, -2, -2, 'click');
  expect(count(app)).toBe(1);
  expect(message(app)).toBe(refusal);
  expect(beforeClick).toBe(refusal);
});

it('確定拒否の文は移動だけでは残り、点を置けた後は次の予告に戻る', async () => {
  const { app } = await mount();
  for (const lon of [0, -10, -20]) await atWorld(app, lon, 0, 'click');
  await app.click('add-complete');
  const refused = message(app);
  expect(refused).toContain('面積がありません');
  await atWorld(app, -21, -10, 'hover');
  expect(message(app)).toBe(refused);
  await atWorld(app, -21, -10, 'click');
  expect(count(app)).toBe(4);
  expect(message(app)).not.toBe(refused);
  await atWorld(app, -2, -2, 'hover');
  const beforeClick = message(app);
  await atWorld(app, -2, -2, 'click');
  expect(count(app)).toBe(4);
  expect(message(app)).toBe(refusal);
  expect(beforeClick).toBe(refusal);
});

it('格子へ寄せた後は境界なので、内側拒否を予告せず実際に置ける', async () => {
  const { app } = await mount();
  expect(app.store.getState().domain.settings.gridSpacingDeg).toBe(10);
  await atWorld(app, -20, 10, 'click');
  await app.click('option-snap-button');
  await app.click('add-grid-snap');
  expect(screen.getByTestId('add-grid-snap')).toBeChecked();
  await app.click('option-snap-button');
  await atWorld(app, 2, 10, 'hover');
  const beforeClick = message(app);
  await atWorld(app, 2, 10, 'click');
  expect(count(app)).toBe(2);
  expect(beforeClick).not.toContain('内側');
  // 格子がONでも寄せた先が内側なら断る。Ctrlは格子を切らない。
  await atWorld(app, 7, 10, 'hover', true);
  const denied = message(app);
  expect(denied).toContain('内側');
  await atWorld(app, 7, 10, 'click', true);
  expect(count(app)).toBe(2);
  expect(message(app)).toBe(denied);
  await atWorld(app, -20, -10, 'click');
  await app.click('add-complete');
  expect(app.has('add-property-form')).toBe(true);
  fireEvent.change(screen.getByTestId('add-name'), { target: { value: '格子の面' } });
  await app.click('add-save');
  await waitFor(() => expect(app.has('add-property-form')).toBe(false));
  const state = app.store.getState();
  const feature = featuresAt(state.domain,state.currentTime).find((f)=>f.attributes.name==='格子の面');
  expect(feature?.kind).toBe('leaf');
  if (feature?.kind !== 'leaf') throw new Error('保存された面が無い');
  const bodies=verticesAt(state.domain,state.currentTime).byId;
  const points=feature.shape.rings.flatMap((r)=>r.vertexIds.map((id)=>bodies.get(id)?.coordinate));
  expect(points).toContainEqual({lon:0,lat:10});
  expect(points).not.toContainEqual({lon:2,lat:10});
});

async function settlePreview(app: AppBench) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  await app.flush();
}

async function toggleSetting(app: AppBench, id: 'snap-enabled' | 'snap-vertex' | 'add-grid-snap') {
  await app.click('option-snap-button');
  await app.click(id);
  await app.click('option-snap-button');
  await settlePreview(app);
}

it('キーの設定変更でも、地図にいるカーソルの予告が新しい設定と一致する', async () => {
  const { app } = await mount();
  await atWorld(app, 0, 0, 'click');
  await atWorld(app, -2, -2, 'hover');
  expect(message(app)).toBe(refusal);
  await toggleSetting(app, 'snap-vertex');
  expect(message(app)).not.toBe(refusal);
  await toggleSetting(app, 'snap-vertex');
  expect(message(app)).toBe(refusal);
  await atWorld(app, 2, 10, 'hover');
  expect(message(app)).toContain('内側');
  await toggleSetting(app, 'add-grid-snap');
  expect(message(app)).not.toContain('内側');
  await atWorld(app, 2, 10, 'click');
  expect(count(app)).toBe(2);
});

it('leaveの直前の移動とCtrlの予約を捨て、地図外で古い予告を戻さない', async () => {
  const { app } = await mount();
  await atWorld(app, 0, 0, 'click');
  await atWorld(app, -2, -2, 'hover');
  expect(message(app)).toBe(refusal);
  const layer = screen.getByTestId('add-input-layer');
  act(() => {
    fireEvent.pointerMove(layer, { ...screenPoint(-2, -2), pointerId: 1, ctrlKey: true });
    fireEvent.keyUp(window, { key: 'Control', ctrlKey: false });
    fireEvent.pointerLeave(layer);
  });
  await settlePreview(app);
  expect(message(app)).not.toBe(refusal);
  await ctrlKey(app, true);
  await ctrlKey(app, false);
  expect(message(app)).not.toBe(refusal);
  await atWorld(app, -2, -2, 'hover');
  expect(message(app)).toBe(refusal);
});

it('同じフレームに移動→Ctrl押す→離すが来ても最後の状態で予告する', async () => {
  const { app } = await mount();
  await atWorld(app, 0, 0, 'click');
  const layer = screen.getByTestId('add-input-layer');
  act(() => {
    fireEvent.pointerMove(layer, { ...screenPoint(-2, -2), pointerId: 1, ctrlKey: true });
    fireEvent.keyUp(window, { key: 'Control', ctrlKey: false });
  });
  await settlePreview(app);
  expect(message(app)).toBe(refusal);
  act(() => {
    fireEvent.pointerMove(layer, { ...screenPoint(-2, -2), pointerId: 1, ctrlKey: false });
    fireEvent.keyDown(window, { key: 'Control', ctrlKey: true });
  });
  await settlePreview(app);
  expect(message(app)).not.toBe(refusal);
  await atWorld(app, -2, -2, 'click', true);
  expect(count(app)).toBe(2);
});

it('固定seedの連続操作で、確定拒否の文以外の予告と実際の配置を比較する', async () => {
  const { app } = await mount();
  let seed = 0xc31a730e;
  const next = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const points = [[-2,-2], [2,10], [10,10], [-20,10], [22,0], [-20,-20], [0,0], [20,10], [0,20]] as const;
  const seen = new Set<string>();
  let ctrl = false;
  let accepted = 0, refused = 0, comparisons = 0, confirmedRefusals = 0;
  const rejection = (s: string) => s === refusal || s === ADD_STRINGS.outsideWorldRefused ||
    s.includes('配置できません');
  // それぞれの配置前には必ず移動し、その後にキー・設定・取り消しを混ぜる。確定の拒否は「次の場所の
  // 予告」ではないため、点を置いて寿命を終えるまで別枠で扱う。
  for (let i = 0; i < 12; i++) {
    if (app.has('add-cancel')) await app.click('add-cancel');
    ctrl = false; await ctrlKey(app, false);
    for (const lon of [0,-10,-20]) await atWorld(app, lon, 0, 'click');
    await app.click('add-complete');
    const sticky = message(app);
    expect(sticky).toContain('面積がありません');
    confirmedRefusals++;
    await atWorld(app, -30, -10, 'hover');
    expect(message(app)).toBe(sticky);
    await atWorld(app, -30, -10, 'click');
    expect(message(app)).not.toBe(sticky);
    for (let j = 0; j < 6; j++) {
      const [lon,lat] = points[next(points.length)]!;
      await atWorld(app, lon, lat, 'hover', ctrl);
      const op = next(7);
      if (op === 0 || op === 1) {
        ctrl = !ctrl; await ctrlKey(app, ctrl); seen.add('ctrl');
      } else if (op === 2 || op === 3 || op === 4) {
        const option = (['snap-enabled','snap-vertex','add-grid-snap'] as const)[op-2]!;
        // 頂点の設定は全体がOFFなら押せない。代わりに全体をON/OFFする。
        const id = option === 'snap-vertex' && !app.store.getState().snapSettings.enabled ? 'snap-enabled' : option;
        await toggleSetting(app,id); seen.add(id);
      } else if (op === 5 && count(app) > 1) {
        await app.click('add-undo'); seen.add('undo');
        await settlePreview(app);
      } else seen.add('move');
      const predicted = message(app), before = count(app);
      await atWorld(app, lon, lat, 'click', ctrl);
      const after = count(app);
      if (after === before) {
        refused++;
        expect(predicted, `seed step ${i}:${j}, ${lon},${lat}, ${ctrl}`).toBe(message(app));
        expect(rejection(predicted)).toBe(true);
      } else {
        accepted++;
        expect(after).toBe(before + 1);
        expect(rejection(predicted), `seed step ${i}:${j}, ${lon},${lat}, ${ctrl}: ${predicted}`).toBe(false);
      }
      comparisons++;
    }
    // 次の確定拒否用の材料は吸着ON・格子OFFに戻してから作り直す。
    if (!app.store.getState().snapSettings.enabled) await toggleSetting(app,'snap-enabled');
    if (!app.store.getState().snapSettings.vertex) await toggleSetting(app,'snap-vertex');
    await app.click('option-snap-button');
    if ((screen.getByTestId('add-grid-snap') as HTMLInputElement).checked) await app.click('add-grid-snap');
    await app.click('option-snap-button');
  }
  console.log('seed 0xc31a730e', { comparisons, accepted, refused, confirmedRefusals, operations: [...seen].sort() });
  expect(comparisons).toBe(72);
  expect(confirmedRefusals).toBe(12);
  expect(accepted).toBeGreaterThan(0);
  expect(refused).toBeGreaterThan(0);
  expect([...seen].sort()).toEqual(['add-grid-snap','ctrl','move','snap-enabled','snap-vertex','undo']);
}, 60000);

it('カーソルを止めたまま点を戻しても、残った使用済み頂点を誤って予告しない', async () => {
  const { app } = await mount();
  await atWorld(app, 0, 0, 'click');
  await atWorld(app, -20, -10, 'click');
  await atWorld(app, -2, -2, 'hover');
  expect(message(app)).toBe(refusal);
  await app.click('add-undo'); // マウスは移動せず、キーボードで同じ操作をした場合と同じ
  await settlePreview(app);
  expect(count(app)).toBe(1);
  const predicted = message(app);
  await atWorld(app, -2, -2, 'click');
  expect(count(app)).toBe(1);
  expect(message(app)).toBe(refusal);
  expect(predicted).toBe(refusal);
});

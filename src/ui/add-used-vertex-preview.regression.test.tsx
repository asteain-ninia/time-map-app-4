// 第67: 同じ共有頂点をもう一度使えないとき、押す前の案内と実際の断りを一致させる。
// 本物の App の画面座標、吸着・入力層、オプションバーの表示を通す。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes } from '../domain/attributes';
import { history, leafTile } from '../domain/deletion/fixtures';
import { withAttributes } from '../domain/feature';
import { checkConsistency, type DomainProject } from '../domain/persistence';
import { lineFeature } from '../domain/persistence/fixtures';
import { getCalendar } from '../domain/time/calendar';
import { ADD_STRINGS } from './add/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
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
const preview = (name: string) => ADD_STRINGS.snapPreview(name);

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

async function mount(kind: 'area' | 'line' = 'area') {
  const piece = kind === 'area' ? leafTile('A', 0, 0, 20, 20) : lineFeature('A', '甲線');
  const name = kind === 'area' ? 'A国' : '甲線';
  const feature = withAttributes(piece.feature, createBasicAttributes(name, 1000, 3000));
  const root = { ...buildEmptyProject(), histories: [history('A', [{ year: 1000, features: [feature], vertices: piece.vertices }])] };
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click(`tool-add.${kind}`);
  return { app, name, piece };
}

describe('吸着の予告を置けるかどうかに合わせる', () => {
  it('面: 使用前は通常の予告、使用後は既存の断り。別の頂点は従来どおり', async () => {
    const { app, name } = await mount();
    await atWorld(app, -2, 0, 'hover');
    expect(message(app)).toBe(preview(name));
    await atWorld(app, -2, 0, 'click');
    expect(count(app)).toBe(1);

    await atWorld(app, -2, -2, 'hover');
    expect(message(app)).toBe(refusal); // 旧実装では「頂点に合わせます」になる
    await atWorld(app, -2, -2, 'click');
    expect(message(app)).toBe(refusal);
    expect(count(app)).toBe(1);

    await atWorld(app, 22, 0, 'hover');
    expect(message(app)).toBe(preview(name)); // まだ使っていない別の頂点
    await atWorld(app, 22, 0, 'click');
    expect(count(app)).toBe(2);
    await atWorld(app, -2, -2, 'hover');
    expect(message(app)).toBe(refusal); // 直前でない頂点でも踏む
    await atWorld(app, -2, -2, 'click');
    expect(count(app)).toBe(2);
    await atWorld(app, -20, -20, 'hover');
    expect(message(app)).not.toBe(refusal); // 離れれば、古い断りは残さない
  });

  it.each(['snapDisabled', 'vertexDisabled', 'ctrl', 'outside'] as const)(
    '%s: 使用済み頂点でも吸着が効かない位置・設定なら断る予告にせず、実際にも置ける',
    async (which) => {
      const { app, name } = await mount();
      const p = screenPoint(0, 0);
      expect(app.store.getState().snapSettings.tolerancePx).toBe(12);
      await at(app, p.clientX, p.clientY, 'click');
      expect(count(app)).toBe(1);
      // 既定半径の直内11.9pxと直外12.1px。倍率の度数上限はこの材料では16px超なので12が効く。
      await at(app, p.clientX - 11.9, p.clientY, 'hover');
      expect(message(app)).toBe(refusal);
      await at(app, p.clientX - 11.9, p.clientY, 'click');
      expect(count(app)).toBe(1);
      expect(message(app)).toBe(refusal);

      if (which === 'snapDisabled' || which === 'vertexDisabled') {
        act(() => app.store.getState().setSnapSettings(which === 'snapDisabled' ? { enabled: false } : { vertex: false }));
        await app.flush();
      }
      const x = p.clientX - (which === 'outside' ? 12.1 : 11.9);
      const ctrl = which === 'ctrl';
      await at(app, x, p.clientY, 'hover', ctrl);
      expect(message(app)).not.toBe(refusal);
      expect(message(app)).not.toBe(preview(name));
      await at(app, x, p.clientY, 'click', ctrl);
      expect(count(app)).toBe(2);
      expect(message(app)).not.toBe(refusal);
    },
  );

  it('線: 直前の頂点の再使用だけを断る。始点へも途中の頂点へも戻れて、共有するのは 1 回目だけ', async () => {
    const { app, name, piece } = await mount('line');
    const [first, second] = piece.vertices;
    expect(first).toBeDefined(); expect(second).toBeDefined();
    const a = first!.coordinate, b = second!.coordinate;
    await atWorld(app, a.lon, a.lat, 'click');
    expect(count(app)).toBe(1);
    await atWorld(app, a.lon, a.lat, 'hover');
    expect(message(app)).toBe(refusal);
    await atWorld(app, a.lon, a.lat, 'click');
    expect(count(app)).toBe(1);

    await atWorld(app, b.lon, b.lat, 'hover');
    expect(message(app)).toBe(preview(name));
    await atWorld(app, b.lon, b.lat, 'click');
    expect(count(app)).toBe(2);
    await atWorld(app, b.lon, b.lat, 'hover');
    expect(message(app)).toBe(refusal);
    await atWorld(app, b.lon, b.lat, 'click');
    expect(count(app)).toBe(2);

    await atWorld(app, a.lon, a.lat, 'hover');
    expect(message(app)).toBe(preview(name));
    await atWorld(app, a.lon, a.lat, 'click');
    expect(count(app)).toBe(3);
    expect(message(app)).not.toBe(refusal);

    // 途中の頂点をもう一度通る（往復する航路）。
    await atWorld(app, b.lon, b.lat, 'hover');
    expect(message(app)).toBe(preview(name));
    await atWorld(app, b.lon, b.lat, 'click');
    expect(count(app)).toBe(4);
    await app.click('add-complete');
    expect(app.has('add-property-form')).toBe(true);
    await app.click('add-save');
    const { domain, selection } = app.store.getState();
    const added = domain.histories.find((h) => h.featureId === selection.activeFeature)!.series.entries[0]!.anchor.snapshot;
    const line = added.features[0]!;
    if (line.kind !== 'line') throw new Error(line.kind);
    // 1 本の線の 2 か所は同じ共有頂点を使わない（FR-32）。位置は同じ。
    expect(line.vertexIds.slice(0, 2)).toEqual([first!.id, second!.id]);
    expect(new Set(line.vertexIds).size).toBe(4);
    expect(line.vertexIds.map((id) => added.vertices.byId.get(id)!.coordinate)).toEqual([a, b, a, b]);
    expect(checkConsistency(domain, getCalendar('gregorian'))).toEqual({ ok: true, inconsistencies: [] });
  });

  it('確定を断った文はカーソルだけでは消えない。クリックの断りと離れたときの寿命も従来どおり', async () => {
    const { app } = await mount();
    await atWorld(app, 0, 0, 'click');
    await atWorld(app, -10, 0, 'click');
    await atWorld(app, -20, 0, 'click');
    expect(count(app)).toBe(3);
    await app.click('add-complete');
    expect(app.has('add-property-form')).toBe(false);
    const previous = message(app);
    expect(previous).toContain('面積がありません');
    // 確定を断った理由は保持されるので、ここではそもそも吸着の予告を出さない。
    await atWorld(app, -2, -2, 'hover');
    expect(message(app)).toBe(previous);
    await atWorld(app, -2, -2, 'click');
    expect(message(app)).toBe(refusal);
    expect(count(app)).toBe(3);
    await atWorld(app, -21, -10, 'hover');
    expect(message(app)).not.toBe(refusal);
  });
});

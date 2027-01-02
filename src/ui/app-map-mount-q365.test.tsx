import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { installBenchApi, stubAppCanvas } from './fixtures-app-bench';

const events = vi.hoisted(() => [] as string[]);
// 実際のマウント処理をラップし、呼び出し順を記録する。地図・入力・購読・解除の中身は差し替えない。
vi.mock('./map/mount/observation', async (load) => {
  const actual = await load<typeof import('./map/mount/observation')>();
  return { ...actual, createMountObservation: (opts: Parameters<typeof actual.createMountObservation>[0]) => {
    events.push('observation');
    const mounted = actual.createMountObservation(opts);
    return { ...mounted, dispose: () => { events.push('observation.dispose'); mounted.dispose(); } };
  } };
});
vi.mock('./map/mount/render', async (load) => {
  const actual = await load<typeof import('./map/mount/render')>();
  return { ...actual, createMountRender: (opts: Parameters<typeof actual.createMountRender>[0]) => {
    events.push('render');
    const mounted = actual.createMountRender(opts);
    return {
      ...mounted,
      startRedrawScheduling: () => { events.push('redraw'); mounted.startRedrawScheduling(); },
      dispose: () => { events.push('render.dispose'); mounted.dispose(); },
    };
  } };
});
vi.mock('./map/mount/hit-test', async (load) => {
  const actual = await load<typeof import('./map/mount/hit-test')>();
  return { ...actual, createMountHitTest: (opts: Parameters<typeof actual.createMountHitTest>[0]) => {
    events.push('hitTest');
    return actual.createMountHitTest(opts);
  } };
});
vi.mock('./map/mount/input', async (load) => {
  const actual = await load<typeof import('./map/mount/input')>();
  return { ...actual, createMountInput: (opts: Parameters<typeof actual.createMountInput>[0]) => {
    events.push('input');
    const mounted = actual.createMountInput(opts);
    return { ...mounted, dispose: () => { events.push('input.dispose'); mounted.dispose(); } };
  } };
});

const setup = ['observation', 'render', 'hitTest', 'input', 'redraw'];
const teardown = ['input.dispose', 'render.dispose', 'observation.dispose'];
afterEach(() => { cleanup(); vi.restoreAllMocks(); events.length = 0; });

describe('第365: 地図のマウントと後始末', () => {
  it.each([false, true])('StrictMode=%s: 組み立て順と解除順を守り、地図の観測を二重に残さない', async (strict) => {
    stubAppCanvas();
    installBenchApi();
    const tree = strict ? <StrictMode><App /></StrictMode> : <App />;
    const view = render(tree);
    // StrictMode の開発時は setup、cleanup、setup が連続する。
    const expected = strict ? [...setup, ...teardown, ...setup] : setup;
    await waitFor(() => expect(events).toEqual(expected));
    const mount = screen.getByTestId('map-canvas-mount');
    expect(mount).toHaveAttribute('data-mount-id', strict ? '2' : '1');
    expect(mount.querySelectorAll('canvas')).toHaveLength(1);
    const host = window as unknown as { __E2E__?: Record<string, unknown> };
    expect(typeof host.__E2E__?.screenToWorld).toBe('function');
    const hook = host.__E2E__?.screenToWorld;
    // 通常の再描画はマウントを追加しない。
    view.rerender(strict ? <StrictMode><App /></StrictMode> : <App />);
    await act(async () => { await Promise.resolve(); });
    expect(events).toEqual(expected);
    expect(host.__E2E__?.screenToWorld).toBe(hook);
    expect(mount.querySelectorAll('canvas')).toHaveLength(1);

    view.unmount();
    expect(events).toEqual([...expected, ...teardown]);
    expect(mount.querySelectorAll('canvas')).toHaveLength(0);
    expect(host.__E2E__?.screenToWorld).toBeUndefined();
  });
});

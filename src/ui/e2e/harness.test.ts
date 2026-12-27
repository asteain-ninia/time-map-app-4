// renderer 側の E2E 操作用インターフェースの登録管理: preload のブリッジが無ければ何も登録されない
// （本番での露出ゼロ）、あれば登録・解除が mount/unmount と対応する（教訓 5.2 全経路で破棄）。

import { describe, expect, it, vi } from 'vitest';

import { E2E_HARNESS_BRIDGE_KEY } from '../../shell/ipc/e2e-harness';
import {
  E2E_GLOBAL,
  isE2eHarnessEnabled,
  registerE2eHarnessAction,
  registerE2eObservation,
  type LoadProjectOutcome,
} from './harness';

const loader = async (): Promise<LoadProjectOutcome> => 'loaded';

function hostWithBridge(): Record<string, unknown> {
  return { [E2E_HARNESS_BRIDGE_KEY]: { harness: true } };
}

describe('ブリッジが無いとき（本番ビルド相当）', () => {
  it('有効判定は false', () => {
    expect(isE2eHarnessEnabled({})).toBe(false);
  });

  it('登録しても window に何も生えず、解除も何もしない', () => {
    const host: Record<string, unknown> = {};
    const off = registerE2eHarnessAction(host, 'loadProject', loader);
    expect(host).not.toHaveProperty(E2E_GLOBAL);
    off();
    expect(host).not.toHaveProperty(E2E_GLOBAL);
  });
});

describe('ブリッジがあるとき（E2E_TEST=1 で起動）', () => {
  it('有効判定は true', () => {
    expect(isE2eHarnessEnabled(hostWithBridge())).toBe(true);
  });

  it('登録すると window.__E2E__ に操作が生え、解除するとグローバルごと消える', () => {
    const host = hostWithBridge();
    const off = registerE2eHarnessAction(host, 'loadProject', loader);
    const live = host[E2E_GLOBAL] as { loadProject?: unknown };
    expect(live.loadProject).toBe(loader);
    off();
    expect(host).not.toHaveProperty(E2E_GLOBAL);
  });

  it('解除は自分が登録した関数がまだ載っているときだけ外す（後から置き換わった登録を消さない）', () => {
    const host = hostWithBridge();
    const first = vi.fn(async (): Promise<LoadProjectOutcome> => 'not-loaded');
    const second = vi.fn(async (): Promise<LoadProjectOutcome> => 'loaded');
    const offFirst = registerE2eHarnessAction(host, 'loadProject', first);
    registerE2eHarnessAction(host, 'loadProject', second);
    offFirst();
    const live = host[E2E_GLOBAL] as { loadProject?: unknown };
    expect(live.loadProject).toBe(second);
  });

  it('観測と操作が同居し、片方の解除でもう片方は残る（B5）', () => {
    const host = hostWithBridge();
    const observe = (): string => 'active';
    const offObserve = registerE2eObservation(host, 'getActiveFeature', observe);
    const offAction = registerE2eHarnessAction(host, 'loadProject', loader);
    const live = host[E2E_GLOBAL] as Record<string, unknown>;
    expect(live['getActiveFeature']).toBe(observe);
    expect(live['loadProject']).toBe(loader);
    offObserve();
    expect(host[E2E_GLOBAL]).toEqual({ loadProject: loader });
    offAction();
    expect(host).not.toHaveProperty(E2E_GLOBAL);
  });

  it('観測はブリッジが無くても登録できる（常設）', () => {
    const host: Record<string, unknown> = {};
    const observe = (): string => 'active';
    const off = registerE2eObservation(host, 'getActiveFeature', observe);
    expect(host[E2E_GLOBAL]).toEqual({ getActiveFeature: observe });
    off();
    expect(host).not.toHaveProperty(E2E_GLOBAL);
  });

  it('二重解除は安全（2 回目は no-op）', () => {
    const host = hostWithBridge();
    const off = registerE2eHarnessAction(host, 'loadProject', loader);
    off();
    expect(() => off()).not.toThrow();
    expect(host).not.toHaveProperty(E2E_GLOBAL);
  });
});

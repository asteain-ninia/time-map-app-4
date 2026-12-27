// B897: 開いたファイルのベースマップ画像が壊れていて同梱の地図に替わった場合、開いた際に 1 回だけ状態行で通知する。
// 実際の App → ファイル操作 → 地図の描画 → 状態行を通す。復号（createImageBitmap）は jsdom に無いため、モックを
// 使う。
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { PRESET_BASEMAP_ID } from '../../domain/basemap/index';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { history } from '../../domain/deletion/fixtures';
import { createLeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex } from '../../domain/vertex';
import type { SaveRequest } from '../../shell/ipc/contract';
import { loadedResponse, mountApp, type AppBench } from '../fixtures-app-bench';
import type { SessionStore } from '../state/store';

import { buildEmptyProject } from './save-context';
import { REPAIR_STRINGS } from './strings';

const stores = vi.hoisted((): unknown[] => []);
vi.mock('../state/store', async (importActual) => {
  const actual = await importActual<typeof import('../state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      stores.push(store);
      return store;
    },
  };
});

const decode = vi.fn(async (): Promise<unknown> => ({ width: 2, height: 1 }));
beforeEach(() => {
  decode.mockReset().mockResolvedValue({ width: 2, height: 1 });
  vi.stubGlobal('createImageBitmap', decode);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  stores.length = 0;
});

/** PNG の先頭（大きさの検査は通る）。中身は復号の偽物が決める。 */
function pngHeader(): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, 4096);
  new DataView(b.buffer).setUint32(20, 2048);
  return b;
}
const NOT_IMAGE = (): Uint8Array => new Uint8Array([1, 2, 3, 4]);

/** 自分と交わる輪を 1 つ持つ面（開いたあとに「壊れた領土リング」と知らせる形）。 */
function brokenRingHistory(): DomainProject['histories'][number] {
  const vertices = [[40, 0], [60, 0], [60, 2], [60, 19], [60, 18], [60, 20], [40, 20]].map(([lon, lat], i) =>
    createVertex(asVertexId(`x${String(i)}`), { lon: lon!, lat: lat! }));
  const feature = createLeafFeature(
    asFeatureId('X'),
    createBasicAttributes('傷のある面', 0, 1),
    createColorInfo(true, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId('r-x'), vertices.map((v) => v.id))]),
  );
  return history('X', [{ year: 0, features: [feature], vertices }]);
}

function project(source = 'maps/mine.png', brokenRing = false): DomainProject {
  const empty = buildEmptyProject();
  const histories = brokenRing ? [brokenRingHistory()] : [];
  return { ...empty, histories, baseMap: { ...empty.baseMap, source } };
}
const openWith = async (app: AppBench, p: DomainProject, bytes: Uint8Array): Promise<void> => {
  app.api.next = async () => ({ ...loadedResponse(p), baseMapImage: bytes }) as never;
  await app.key('o', { ctrlKey: true, code: 'KeyO' });
  await app.flush();
};
const mount = (save?: (req: SaveRequest) => Promise<{ ok: true; path: string }>): Promise<AppBench> =>
  mountApp(() => stores.at(-1) as StoreApi<SessionStore<DomainProject>>, buildEmptyProject(), (bench) => {
    if (save !== undefined) Object.assign(bench.api, { save, saveAs: save });
  });
const notices = (app: AppBench): number =>
  app.text('statusbar-result').split(REPAIR_STRINGS.baseMapUnusable).length - 1;

it.each(['画像ではない', '復号できない'] as const)('%s画像のファイルを開くと 1 回だけ知らせる', async (how) => {
  const app = await mount();
  if (how === '復号できない') decode.mockRejectedValue(new Error('broken'));
  await openWith(app, project(), how === '画像ではない' ? NOT_IMAGE() : pngHeader());
  expect(notices(app)).toBe(1);
  // 閉じたあとに地図を描き直しても、もう出ない。
  await app.click('statusbar-result-dismiss');
  await app.moveTo(1200);
  expect(notices(app)).toBe(0);
});

it('読める画像・同梱の地図・画像の無いファイルでは知らせない', async () => {
  const app = await mount();
  await openWith(app, project(), pngHeader());
  expect(decode).toHaveBeenCalled();
  expect(notices(app)).toBe(0);
  await openWith(app, project(PRESET_BASEMAP_ID), NOT_IMAGE());
  expect(notices(app)).toBe(0);
  await openWith(app, project(), new Uint8Array());
  expect(notices(app)).toBe(0);
});

it('開いたときのほかの知らせを消さず、その後ろへ続ける', async () => {
  const app = await mount();
  await openWith(app, project('maps/mine.png', true), NOT_IMAGE());
  expect(app.text('statusbar-result')).toContain(
    `${REPAIR_STRINGS.brokenTerritoryRings(1)}${REPAIR_STRINGS.baseMapUnusable}`,
  );
});

it('復号が終わる前に別のファイルを開いたら、前のファイルの分は知らせない', async () => {
  const app = await mount();
  let fail: (e: Error) => void = () => {};
  decode.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await openWith(app, project(), pngHeader());
  await openWith(app, project(PRESET_BASEMAP_ID), new Uint8Array());
  fail(new Error('broken'));
  await app.flush();
  expect(notices(app)).toBe(0);
});

it('壊れた画像のファイルを開いて保存すると、元の画像のバイト列をそのまま書く', async () => {
  const sent: SaveRequest[] = [];
  const app = await mount(async (req) => {
    sent.push(req);
    return { ok: true, path: '/tmp/bench.gimoza' };
  });
  const bytes = NOT_IMAGE();
  await openWith(app, project(), bytes);
  await app.key('s', { ctrlKey: true, shiftKey: true, code: 'KeyS' });
  await app.flush();
  expect(sent).toHaveLength(1);
  expect(sent[0]!.baseMapImage).toEqual(NOT_IMAGE());
});

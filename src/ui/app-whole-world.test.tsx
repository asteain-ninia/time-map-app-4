// 世界の全部を土地に持つ面（B660）を、App の画面から作って編集する。結合・元に戻す・保存と開き直し・選択・［穴・飛び
// 地］・［ほかの錨から項目を写す］を通し、確定のたびに不整合の検査を確認する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid } from '../domain/deletion/fixtures';
import { FEATURE_KIND, referencedVertexIds } from '../domain/feature';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { hist, project } from './fixtures-vanish-shape';
import { box, circle, face, N, oneYear, S, type Face, type RingSpec } from './fixtures-world-circling';
import { featuresAt } from './live-lookup';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const WHOLE: RingSpec = { at: [], side: N };
const SEA = box(20, 0, 60, 30);
type Point = readonly [number, number];

async function open(root: DomainProject, year = 1000): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(year);
  await app.click('mode-view'); // 開いた直後は閲覧のみなので、編集モードにする。
  return app;
}
const domainOf = (app: AppBench): DomainProject => app.store.getState().domain;
/** その年の面ごとの「外周の側と頂点の数、穴の頂点の数」。 */
const shapesAt = (app: AppBench, year = 1000): string[] =>
  featuresAt(domainOf(app), timePointYear(year)).map((f) => (f.kind !== FEATURE_KIND.Leaf ? '集約' : f.shape.rings
    .map((r) => `${r.kind === 'hole' ? '穴' : '土地'}${r.circlingSide ?? ''}${String(r.vertexIds.length)}`).join(' ')));
function expectClean(app: AppBench): void {
  const checked = checkConsistency(domainOf(app), getCalendar('gregorian'));
  expect(checked.inconsistencies).toEqual([]);
  expect(checked.notices ?? []).toEqual([]);
}
/** 元に戻すと `start`、やり直すと今の記録になり、保存して開き直しても同じ。 */
async function expectKept(app: AppBench, start: DomainProject): Promise<void> {
  expectClean(app);
  const after = serialize(domainOf(app));
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(domainOf(app))).toEqual(serialize(start));
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(serialize(domainOf(app))).toEqual(after);
  await app.click('tool-edit.select');
  const edited = domainOf(app);
  await app.open(edited);
  await app.click('unsaved-discard');
  expect(domainOf(app)).not.toBe(edited);
  expect(app.has('repair-dialog')).toBe(false);
  expect(serialize(domainOf(app))).toEqual(after);
}
async function draw(app: AppBench, target: Point, points: readonly Point[]): Promise<void> {
  await app.click('tool-edit.ring');
  for (const [lon, lat] of [target, ...points]) await app.tap('ring-edit-input-layer', lon, lat);
}
async function deleteRingAt(app: AppBench, point: Point): Promise<void> {
  await app.click('tool-edit.ring');
  await app.click('ring-edit-submode');
  for (const [lon, lat] of [[0, -40], point] as const) await app.tap('ring-edit-input-layer', lon, lat);
  if (app.has('ring-delete-impact-confirm')) await app.click('ring-delete-impact-confirm');
}
const twoYears = (older: Face, newer: Face): DomainProject => project([hist('A', [
  { year: 1000, end: 1500, features: [older.feature], vertices: older.vertices },
  { year: 1500, features: [newer.feature], vertices: newer.vertices },
])]);

it('北側と南側の 2 つの国を結合すると世界の全部になり、どこをクリックしても選択できる', async () => {
  const app = await open(project([oneYear(face('A', circle(20, N))), oneYear(face('B', circle(20, S)))]));
  const start = domainOf(app);
  await app.click('tool-edit.merge');
  await app.tap('merge-input-layer', 10, 50);
  await app.tap('merge-input-layer', 10, -20);
  await app.click('merge-confirm');
  await app.click('merge-property-new');
  act(() => { fireEvent.change(screen.getByTestId('merge-property-new-name'), { target: { value: '全土' } }); });
  await app.flush();
  await app.click('merge-options-confirm');
  expect(shapesAt(app)).toEqual(['土地north0']);
  await expectKept(app, start);

  await app.moveTo(1000);
  const merged = featuresAt(domainOf(app), timePointYear(1000))[0]!.id;
  await app.click('tool-edit.select');
  for (const [lon, lat] of [[0, 90], [0, -90], [180, 0], [-180, 45], [30, 20]] as const) {
    act(() => app.store.getState().setActiveFeature(null));
    await app.tap('map-input-layer', lon, lat);
    expect(app.text('app-active-feature'), `${String(lon)},${String(lat)}`).toBe(merged);
  }
});

describe('［穴・飛び地］', () => {
  it('普通の穴を追加し、削除すると、世界の全部に戻る', async () => {
    const app = await open(project([oneYear(face('A', WHOLE))]));
    const start = domainOf(app);
    await draw(app, [0, -40], [[-50, -30], [-30, -30], [-40, -10]]);
    await app.click('ring-edit-confirm');
    expect(shapesAt(app)).toEqual(['土地north0 穴3']);
    await expectKept(app, start);

    const withHole = domainOf(app);
    await app.moveTo(1000);
    await app.click('mode-view');
    await deleteRingAt(app, [-40, -25]);
    expect(shapesAt(app)).toEqual(['土地north0']);
    await expectKept(app, withHole);
  });

  it.each([
    ['世界の全部', [], [10, 60], '土地south1'],
    ['世界の全部（南）', [], [10, -60], '土地north1'],
    ['海が穴だけの国', [SEA], [10, 60], '穴4 土地south1'],
  ] as const)('%sに一周の穴を追加すると、その線が外周になる', async (_, seas, at, expected) => {
    const app = await open(project([oneYear(face('A', WHOLE, seas))]));
    const start = domainOf(app);
    await draw(app, [0, -40], [at]);
    await app.click('ring-edit-circle-world');
    await app.click('ring-edit-confirm');
    expect(shapesAt(app)).toEqual([expected]);
    await expectKept(app, start);
  });

  it('2 本目の一周の穴を反対の極の側に追加し、削除できる', async () => {
    const app = await open(project([oneYear(face('A', WHOLE))]));
    const addCircle = async (at: Point): Promise<void> => {
      await draw(app, [0, -40], [at]);
      await app.click('ring-edit-circle-world');
      await app.click('ring-edit-confirm');
    };
    await addCircle([10, 60]);
    await app.click('tool-edit.select');
    const start = domainOf(app);
    await addCircle([10, -60]);
    expect(shapesAt(app)).toEqual(['土地south1 穴south1']);
    await expectKept(app, start);

    const both = domainOf(app);
    await app.moveTo(1000);
    await app.click('mode-view');
    await deleteRingAt(app, [0, -80]);
    expect(shapesAt(app)).toEqual(['土地south1']);
    await expectKept(app, both);
  });

  it('一周の穴を追加した後、その中に面を追加できる', async () => {
    const app = await open(project([oneYear(face('A', WHOLE))]));
    await draw(app, [0, -40], [[10, 60]]);
    await app.click('ring-edit-circle-world');
    await app.click('ring-edit-confirm');
    const start = domainOf(app);

    // 一周の線での分割と穴あけを断る文が案内する手順。
    await app.click('tool-add.area');
    await app.tap('add-input-layer', 10, 60);
    await app.click('add-circle-world');
    await app.click('add-complete');
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '北' } });
    await app.click('add-save');
    expect(shapesAt(app).sort()).toEqual(['土地north1', '土地south1']);
    const [a, b] = featuresAt(domainOf(app), timePointYear(1000));
    expect(referencedVertexIds(a!)).toEqual(referencedVertexIds(b!));
    await expectKept(app, start);
  });

  it('海の中に飛び地を追加できる', async () => {
    const app = await open(project([oneYear(face('A', WHOLE, [SEA]))]));
    const start = domainOf(app);
    await draw(app, [0, -40], [[30, 10], [50, 10], [40, 20]]);
    await app.click('ring-edit-confirm');
    expect(shapesAt(app)).toEqual(['土地north0 穴4 土地3']);
    await expectKept(app, start);
  });

  it('外周を削除すると、国が無くなる', async () => {
    const app = await open(project([oneYear(face('A', WHOLE))]));
    const start = domainOf(app);
    await deleteRingAt(app, [0, -60]);
    expect(shapesAt(app)).toEqual([]);
    await expectKept(app, start);
  });
});

describe('［分割］', () => {
  it.each([
    ['世界の全部を、閉じた線', [], [[-20, 0], [20, 0], [20, 30], [-20, 30]], true, ['土地4', '土地north0 穴4']],
    ['海の岸から岸への線', [SEA], [[30, 10], [40, -40], [50, 10]], false, ['土地3', '土地north0 穴7']],
  ] as const)('%sで分けられる', async (_, seas, line, close, expected) => {
    const app = await open(project([oneYear(face('A', WHOLE, [...seas]))]));
    const start = domainOf(app);
    await app.click('tool-edit.knife');
    for (const [lon, lat] of [[0, -60], ...line] as const) await app.tap('knife-input-layer', lon, lat);
    if (close) await app.tap('knife-input-layer', line[0][0], line[0][1]);
    await app.click('knife-confirm-cut');
    await screen.findByTestId('knife-confirm-inheritor');
    await app.click('knife-confirm-inheritor');
    await screen.findByTestId('add-name');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい国' } }); });
    await app.click('add-save');
    await waitFor(() => expect(app.has('add-name')).toBe(false));
    expect(shapesAt(app).sort()).toEqual([...expected].sort());
    await expectKept(app, start);
  });
});

describe('頂点を Delete キーで削除する', () => {
  const TRIANGLE: RingSpec = { at: [[20, 0], [60, 0], [40, 30]] };
  it.each([
    ['四角の海の角を削除すると、海は三角になる', [SEA], [20, 0], '土地north0 穴3'],
    ['三角の海の角を削除すると、海が無くなり、世界の全部に戻る', [TRIANGLE], [20, 0], '土地north0'],
  ] as const)('%s', async (_, seas, corner, expected) => {
    const whole = face('A', WHOLE, [...seas]);
    const app = await open(twoYears(whole, whole));
    const start = domainOf(app);
    act(() => app.store.getState().setActiveFeature(fid('A')));
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer', corner[0], corner[1]);
    await app.key('Delete', { code: 'Delete' });
    await app.click('vertex-delete-impact-confirm');
    expect([shapesAt(app), shapesAt(app, 1500)]).toEqual([[expected], [expected]]);
    await expectKept(app, start);
  });
});

it('海の角を動かしても、外周の無い国のままである', async () => {
  const app = await open(project([oneYear(face('A', WHOLE, [SEA]))]));
  const start = domainOf(app);
  act(() => app.store.getState().setActiveFeature(fid('A')));
  await app.click('tool-edit.vertex');
  await app.drag([20, 0], [10, -10]);
  expect(domainOf(app)).not.toBe(start);
  expect(shapesAt(app)).toEqual(['土地north0 穴4']);
  await expectKept(app, start);
});

it.each([
  ['世界の全部', face('A', WHOLE), face('A', WHOLE, [SEA]), '土地north0'],
  ['海が穴だけの形', face('A', WHOLE, [SEA]), face('A', circle(20, N)), '土地north0 穴4'],
] as const)('［ほかの錨から項目を写す］で、%sを写せる', async (_, older, newer, expected) => {
  const app = await open(twoYears(older, newer), 1500);
  const start = domainOf(app);
  act(() => app.store.getState().setActiveFeature(fid('A')));
  await app.flush();
  await app.click(`anchor-edit-open-${start.histories[0]!.series.entries[1]!.anchor.id}`);
  await app.click('anchor-edit-shape-older');
  await app.click('anchor-edit-confirm');
  expect(shapesAt(app, 1500)).toEqual([expected]);
  await expectKept(app, start);
});

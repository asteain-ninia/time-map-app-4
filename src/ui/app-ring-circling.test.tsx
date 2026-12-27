// 世界を一周する輪郭（FR-07）を持つ国に、［穴・飛び地］で輪を追加・削除する。App のツールを画面の入口から操作し、
// 確定・元に戻す・やり直し・不整合の検査まで確認する。
import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { withAutoColorEnabled } from '../domain/attributes';
import { fid } from '../domain/deletion/fixtures';
import { FEATURE_KIND, withLeafShape } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing, POLE_SIDE, type Ring } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featureByIdAt } from './live-lookup';
import { RING_EDIT_STRINGS, RING_REJECT_MESSAGES } from './ring-edit/strings';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Point = readonly [number, number];
const { North } = POLE_SIDE;

/** 北緯 30 度から北極までの国 A。`hole` なら、北緯 70 度から北極までの一周の穴を持つ。記録の年は `years`。 */
function capRoot(hole: boolean, years: readonly number[] = [1000]): DomainProject {
  const rings: Ring[] = [createTerritoryRing(asRingId('T'), ['a0', 'a1', 'a2'].map(asVertexId), undefined, North)];
  if (hole) rings.push(createHoleRing(asRingId('H'), [asVertexId('h')], asRingId('T'), North));
  const base = leafOf('A', ['a0', 'a1', 'a2']);
  const feature = withLeafShape({ ...base, color: withAutoColorEnabled(base.color, false) }, createShape(rings));
  const vertices = verts([['a0', -120, 30], ['a1', 0, 30], ['a2', 120, 30], ...(hole ? [['h', 0, 70] as const] : [])]);
  return project([hist('A', years.map((year, i) => ({
    year, ...(years[i + 1] === undefined ? {} : { end: years[i + 1]! }), features: [feature], vertices,
  })))]);
}

async function open(root: DomainProject, year = 1000): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(year);
  await app.click('mode-view'); // 開いた直後は閲覧のみなので、編集モードにする。
  await app.click('tool-edit.ring');
  return app;
}
const tap = async (app: AppBench, points: readonly Point[]): Promise<void> => {
  for (const [lon, lat] of points) await app.tap('ring-edit-input-layer', lon, lat);
};
const domainOf = (app: AppBench): DomainProject => app.store.getState().domain;
const saved = (root: DomainProject): string => JSON.stringify(serialize(root));
const ringsAt = (root: DomainProject, year = 1000): readonly Ring[] => {
  const feature = featureByIdAt(root, timePointYear(year), fid('A'));
  return feature?.kind === FEATURE_KIND.Leaf ? feature.shape.rings : [];
};
function expectClean(root: DomainProject): void {
  const checked = checkConsistency(root, getCalendar('gregorian'));
  expect(checked.inconsistencies).toEqual([]);
  expect(checked.notices ?? []).toEqual([]);
}
async function expectUndoable(app: AppBench, start: DomainProject): Promise<void> {
  const after = saved(domainOf(app));
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(saved(domainOf(app))).toBe(saved(start));
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(saved(domainOf(app))).toBe(after);
}

const refusalOf = {
  'hole-leaves-outer': RING_EDIT_STRINGS.breakReasons['hole-leaves-outer'] + RING_EDIT_STRINGS.breakRemedy,
  'holes-cross': RING_EDIT_STRINGS.breakReasons['holes-cross'] + RING_EDIT_STRINGS.breakRemedy,
  'enclaves-cross': RING_EDIT_STRINGS.breakReasons['enclaves-cross'] + RING_EDIT_STRINGS.breakRemedy,
};

describe('一周の国に穴・飛び地を追加する', () => {
  it('国をクリックして選び、一周する線を描くと、一周の穴になる', async () => {
    const app = await open(capRoot(false));
    const start = domainOf(app);
    await tap(app, [[10, 50]]);
    expect(app.text('ring-edit-guide')).toBe(RING_EDIT_STRINGS.guideDrawRing);
    await tap(app, [[-150, 60], [-60, 55], [30, 62], [100, 58], [-150, 60]]);
    // 最初の点へ戻る操作は、点を足さずに輪を閉じる。
    expect(app.text('ring-edit-vertex-count')).toBe('4');
    expect(app.text('ring-edit-guide')).toBe(RING_EDIT_STRINGS.guideDrawRingCircling(true, North));
    expect(app.has('ring-edit-flip-circling-side')).toBe(false);
    await app.click('ring-edit-confirm');
    expect(ringsAt(domainOf(app))).toHaveLength(2);
    expect(ringsAt(domainOf(app))[1]).toMatchObject({ kind: 'hole', circlingSide: North });
    expectClean(domainOf(app));
    await expectUndoable(app, start);
  });

  it('点 1 個で［一周の輪郭にする］を押すと、緯度の円の穴になる。より新しい年の歴史の錨は変わらない', async () => {
    const app = await open(capRoot(false, [1000, 1500]));
    const [, newer] = domainOf(app).histories[0]!.series.entries;
    await tap(app, [[10, 50], [20, 70]]);
    await app.click('ring-edit-circle-world');
    await app.click('ring-edit-confirm');
    expect(ringsAt(domainOf(app))[1]).toMatchObject({ kind: 'hole', circlingSide: North });
    expect(ringsAt(domainOf(app), 1500)).toHaveLength(1);
    expect(domainOf(app).histories[0]!.series.entries[1]!.anchor.snapshot).toEqual(newer!.anchor.snapshot);
    expect(app.text('statusbar-result')).toContain('1500年');
    expectClean(domainOf(app));
  });

  it('一周の穴の中に一周の飛び地、国の外に南極側の一周の飛び地を追加できる', async () => {
    const app = await open(capRoot(true));
    await tap(app, [[10, 50], [20, 80]]);
    await app.click('ring-edit-circle-world');
    expect(app.has('ring-edit-flip-circling-side')).toBe(false);
    await app.click('ring-edit-confirm');
    expect(ringsAt(domainOf(app))[2]).toMatchObject({ kind: 'territory', parentRingId: 'H', circlingSide: North });

    await tap(app, [[10, 50], [20, -60]]);
    await app.click('ring-edit-circle-world');
    expect(app.text('ring-edit-guide')).toContain('南極側が土地');
    await app.click('ring-edit-flip-circling-side');
    expect(app.text('ring-edit-guide')).toContain('北極側が土地');
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).toBe(refusalOf['enclaves-cross']);
    await app.click('ring-edit-flip-circling-side');
    await app.click('ring-edit-confirm');
    expect(ringsAt(domainOf(app))).toHaveLength(4);
    expectClean(domainOf(app));
  });

  it('外周からはみ出す一周の穴と、ほかの穴と重なる穴は、普通の穴と同じ言い方で断る', async () => {
    const app = await open(capRoot(true));
    const start = domainOf(app);
    const confirmed = async (points: readonly Point[]): Promise<string> => {
      await tap(app, points);
      await app.click('ring-edit-confirm');
      const message = app.text('ring-edit-message');
      await app.click('ring-edit-cancel');
      await app.click('tool-edit.ring');
      return message;
    };
    // 普通の穴: 南の外周の外まで描く。
    expect(await confirmed([[10, 50], [10, 40], [20, 40], [15, 0]])).toBe(refusalOf['hole-leaves-outer']);
    // 一周の穴: 途中で外周の外へ出る形と、北緯 70 度の一周の穴を含む形。
    expect(await confirmed([[10, 50], [-120, 50], [0, 10], [120, 50]])).toBe(refusalOf['hole-leaves-outer']);
    expect(await confirmed([[10, 50], [-120, 50], [0, 55], [120, 50]])).toBe(refusalOf['holes-cross']);
    expect(domainOf(app)).toBe(start);
  });

  it('普通の穴と普通の飛び地も追加できる', async () => {
    const app = await open(capRoot(false));
    await tap(app, [[10, 50], [0, 50], [20, 50], [10, 60]]);
    await app.click('ring-edit-confirm');
    await tap(app, [[-50, 50], [0, 0], [20, 0], [10, 20]]);
    await app.click('ring-edit-confirm');
    expect(ringsAt(domainOf(app)).map((r) => [r.kind, r.circlingSide])).toEqual([
      ['territory', North], ['hole', undefined], ['territory', undefined],
    ]);
    expectClean(domainOf(app));
  });

  it('隣の面の頂点へ吸着した一周の飛び地は、その頂点を共有して確定する', async () => {
    const root = capRoot(false);
    const app = await open({
      ...root,
      histories: [...root.histories, hist('B', [{
        year: 1000, features: [leafOf('B', ['b0', 'b1', 'b2'])], vertices: verts([['b0', 0, -40], ['b1', 40, -40], ['b2', 20, -10]]),
      }])],
    });
    await tap(app, [[10, 50], [1, -41], [41, -41], [160, -50], [-100, -50]]);
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).toBe('');
    const added = ringsAt(domainOf(app))[1]!;
    expect(added).toMatchObject({ kind: 'territory', circlingSide: POLE_SIDE.South });
    expect(added.vertexIds.slice(0, 2)).toEqual(['b0', 'b1']);
    expectClean(domainOf(app));
  });

  it('経度の同じ 2 点では一周の輪郭にせず、理由を出す', async () => {
    const app = await open(capRoot(false));
    await tap(app, [[10, 50], [20, 60], [20, 75]]);
    await app.click('ring-edit-circle-world');
    expect(app.text('ring-edit-message')).toBe(RING_REJECT_MESSAGES['same-longitude']);
    expect(app.has('ring-edit-circle-world')).toBe(true);
  });
});

it('一周の穴を削除すると、元の形に戻る', async () => {
  const app = await open(capRoot(true));
  await app.click('ring-edit-submode');
  // 穴の中は国ではないので、クリックしても対象に選べない。
  await tap(app, [[10, 80]]);
  expect(app.text('ring-edit-message')).toBe(RING_EDIT_STRINGS.faceNotFound);
  await tap(app, [[10, 50], [10, 80]]);
  await app.click('ring-delete-impact-confirm');
  expect(ringsAt(domainOf(app)).map((r) => r.id)).toEqual(['T']);
  expectClean(domainOf(app));
});

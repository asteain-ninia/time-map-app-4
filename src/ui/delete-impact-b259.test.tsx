// B259: すべての年からの削除の確認で、記録の所属ではなく画面で実在する下位領域を数える。
import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { resolveAt } from '../domain/anchor-series';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { existingSliceAt } from '../domain/hierarchy/existence';
import { effectiveParentId } from '../domain/hierarchy/effective-parent';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../domain/persistence/fixtures';
import type { DomainProject } from '../domain/persistence/serialize';
import { timePointYear as Y } from '../domain/time/time-point';
import { forecastDeleteForRoot } from './delete-forecast';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { caseOne, caseTwo, type FixtureEdits } from './fixtures-delete-impact-b259';
import { createAnchorIntervalCommandForRoot } from './consistency-interval-binding';
import { createDeleteFeatureCommandForRoot } from './delete-feature-command';
import { buildChangeStartIntent, buildEndHereIntent } from './property/interval-edit';
import { PROPERTY_STRINGS } from './property/messages';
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const rootOf = (histories: DomainProject['histories']): DomainProject =>
  ({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP });

const liveEdits: FixtureEdits = {
  endAt: (root, id, at) => {
    const r = resolveAt(root.histories.find((h) => h.featureId === fid(id))!.series, Y(at), CAL);
    if (r.kind !== 'present') throw new Error('endAt absent');
    const cmd = createAnchorIntervalCommandForRoot(root, buildEndHereIntent(fid(id), r.entry.anchor.id, Y(at)));
    if (!cmd.ok) throw new Error(JSON.stringify(cmd.reason));
    return cmd.command.execute(root).state;
  },
  shiftStart: (root, id, from, to) => {
    const r = resolveAt(root.histories.find((h) => h.featureId === fid(id))!.series, Y(from), CAL);
    if (r.kind !== 'present') throw new Error('shiftStart absent');
    const cmd = createAnchorIntervalCommandForRoot(root, buildChangeStartIntent(fid(id), r.entry.anchor.id, Y(to)));
    if (!cmd.ok) throw new Error(JSON.stringify(cmd.reason));
    return cmd.command.execute(root).state;
  },
  deleteAll: (root, id) => {
    const cmd = createDeleteFeatureCommandForRoot(root, fid(id));
    if (cmd === null) throw new Error('delete absent');
    return cmd.execute(root).state;
  },
};

function actualChildren(root: DomainProject, parent: string, year: number): string[] {
  const features = existingSliceAt(root.histories, Y(year), CAL).features;
  const present = new Set(features.map((f) => f.id));
  return features.filter((f) => effectiveParentId(f, present) === fid(parent)).map((f) => String(f.id));
}

function rawParent(root: DomainProject, child: string, year: number): string | undefined {
  const h = root.histories.find((x) => x.featureId === fid(child))!;
  const r = resolveAt(h.series, Y(year), CAL);
  return r.kind === 'present' ? r.entry.anchor.snapshot.features.find((f) => f.id === fid(child))?.parentId : undefined;
}

async function openDelete(root: DomainProject, target: string, year: number): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid(target)));
  await app.flush();
  const before = app.store.getState().domain;
  await app.key('Delete', { code: 'Delete' });
  expect(app.has('delete-impact')).toBe(true);
  expect(app.store.getState().domain).toBe(before);
  return app;
}

describe('B259: 実在しない下位領域を削除の確認で数えない', () => {
  it.each([1400, 1500])('Pの終了と同じ年以後の %s 年へcの所属錨を動かしたら、昇格の行は0件なので出ない', async (newStart) => {
    const { initial, result: root } = caseOne(newStart, liveEdits);
    const nativeMaterial = caseOne(newStart).result;
    expect(rawParent(nativeMaterial, 'c', newStart)).toBe('P');
    for (const year of [1100, 1300, 1500]) expect(actualChildren(nativeMaterial, 'P', year)).toEqual(actualChildren(root, 'P', year));
    expect(actualChildren(initial, 'P', 1300)).toEqual(['c']);
    expect(rawParent(root, 'c', newStart)).toBe('P');
    for (const year of [1100, 1300, 1500]) expect(actualChildren(root, 'P', year)).toEqual([]);
    const impact = forecastDeleteForRoot(root, fid('P')).impact;
    const app = await openDelete(root, 'P', 1100);
    expect(app.has('delete-impact-referenced')).toBe(false);
    expect(impact.promotedChildIds).toEqual([]);
    await app.click('delete-impact-cancel');
    expect(app.store.getState().selection.activeFeature).toBe(fid('P'));
  });

  it('Uの下で一度も存在しなくなったQは数えず、現に所属するrだけを数える', async () => {
    const { initial, result: root } = caseTwo(liveEdits);
    const nativeMaterial = caseTwo().result;
    expect(rawParent(nativeMaterial, 'Q', 1500)).toBe('U');
    for (const year of [1300, 1500]) expect(actualChildren(nativeMaterial, 'U', year)).toEqual(actualChildren(root, 'U', year));
    expect(actualChildren(initial, 'U', 1500)).toEqual(['Q', 'r']);
    expect(rawParent(root, 'Q', 1500)).toBe('U');
    expect(actualChildren(root, 'U', 1300)).toEqual(['r']);
    expect(actualChildren(root, 'U', 1500)).toEqual(['r']);
    const impact = forecastDeleteForRoot(root, fid('U')).impact;
    const app = await openDelete(root, 'U', 1500);
    expect(app.text('delete-impact-referenced')).toContain(PROPERTY_STRINGS.impactPromoted(1, '州r'));
    expect(app.text('delete-impact-referenced')).not.toContain('国Q');
    expect(impact.promotedChildIds).toEqual([fid('r')]);
    await app.click('delete-impact-confirm');
    expect(actualChildren(app.store.getState().domain, 'U', 1500)).toEqual([]);
    expect(actualChildren(app.store.getState().domain, 'Q', 1300)).toEqual(['a']);
  });

  it('直轄領と一部の年だけ所属する州は、今の年に所属していなくても従来の順で数える', async () => {
    const d = leafTile('d', 0, 0, 10, 10, 'P');
    if (d.feature.kind !== 'leaf') throw new Error('leaf fixture');
    const c = leafTile('c', 10, 0, 10, 10, 'P', [d]);
    const cTop = leafTile('c', 10, 0, 10, 10, undefined, [d]);
    const root = rootOf([
      history('P', [
        { year: 1000, features: [withName(aggregate('P', ['d']), '国P')], vertices: [] },
        { year: 1200, features: [withName(aggregate('P', ['c', 'd']), '国P')], vertices: [] },
        { year: 1400, features: [withName(aggregate('P', ['d']), '国P')], vertices: [] },
      ]),
      history('c', [
        { year: 1200, features: [withName(c.feature, '州c')], vertices: c.vertices },
        { year: 1400, features: [withName(cTop.feature, '州c')], vertices: cTop.vertices },
      ]),
      history('d', [{ year: 1000, features: [withName({ ...d.feature, directDomain: true }, '直轄領d')], vertices: d.vertices }]),
    ]);
    expect(actualChildren(root, 'P', 1300)).toEqual(['c', 'd']);
    expect(actualChildren(root, 'P', 1500)).toEqual(['d']);
    const { impact } = forecastDeleteForRoot(root, fid('P'));
    expect(impact.promotedChildIds).toEqual([fid('c'), fid('d')]);
    const app = await openDelete(root, 'P', 1500);
    expect(app.text('delete-impact-referenced')).toContain(PROPERTY_STRINGS.impactPromoted(2, '州c・直轄領d'));
    await app.click('delete-impact-confirm');
    const features = existingSliceAt(app.store.getState().domain.histories, Y(1300), CAL).features;
    expect(features.map((f) => [f.id, f.parentId])).toEqual([['c', undefined], ['d', undefined]]);
    const direct = features.find((f) => f.id === fid('d'));
    expect(direct?.kind === 'leaf' && direct.directDomain === true).toBe(false);
  });

});

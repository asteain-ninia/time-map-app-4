import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { createLeafFeature, type Feature } from '../domain/feature';
import { checkConsistency, serialize, type DomainProject, type FeatureHistory } from '../domain/persistence/index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../domain/persistence/fixtures';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import type { Vertex } from '../domain/vertex';
import { mountApp } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';
import { PROPERTY_STRINGS } from './property/messages';
import { formatTimePoint } from './timeline/time-display';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const id = fid('F');
const name = (f: Feature, n: string) => ({ ...f, attributes: { ...f.attributes, name: n } });
function own(idText: string, cases: ReadonlyArray<readonly [TimePoint, Feature, readonly Vertex[]]>): FeatureHistory {
  return { featureId: fid(idText), series: { entries: cases.map(([start, feature, verts], n) => ({
    anchor: anchorOf(`a-${idText}-${String(n)}`, [feature], verts), start, end: null,
  })) } };
}
const text = (p: DomainProject) => JSON.stringify(serialize(p));

it.each(['mixed-year', 'mixed-day', 'ordinary-day'] as const)('B266 actual End Here %s', async (scenario) => {
  const precise = scenario !== 'mixed-year';
  const mixed = scenario !== 'ordinary-day';
  const at = (year: number) => precise ? timePointYearMonthDay(year, 5, 14) : timePointYear(year);
  const target = leafTile('F', 20, 20, 10, 10, 'D');
  const d = leafTile('D', 10, 10, 10, 10, 'F');
  const c = leafTile('C', 40, 40, 10, 10, 'D');
  if (d.feature.kind !== 'leaf') throw new Error('fixture');
  const direct = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape, {
    parentId: id, directDomain: true,
  });
  const world: DomainProject = {
    histories: [
      mixed ? own('F', [[at(1000), name(aggregate('F', ['D']), '地物 F'), []], [at(2000), name(target.feature, '地物 F'), target.vertices]])
        : own('F', [[at(1000), name(target.feature, '地物 F'), target.vertices]]),
      mixed ? own('D', [[at(1000), name(direct, '地物 D'), d.vertices], [at(2000), name(aggregate('D', ['F']), '地物 D'), []], [at(2500), name(aggregate('D', ['F', 'C']), '地物 D'), []]])
        : own('D', [[at(1000), name(aggregate('D', ['F']), '地物 D'), []], [at(2500), name(aggregate('D', ['F', 'C']), '地物 D'), []]]),
      own('C', [[at(2500), c.feature, c.vertices]]),
    ],
    settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
  };
  expect(checkConsistency(world, CAL).inconsistencies).toEqual([]);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world);
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(1500);
  act(() => app.store.getState().setCurrentTime(at(1500), TIME_CHANGE_SOURCE.NumericJump));
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(id));
  await app.flush();
  const before = app.store.getState().domain;
  const dAt = (p: DomainProject, y: number) => featureByIdAt(p, at(y), fid('D'));
  expect(dAt(before, 1500)?.kind).toBe(mixed ? 'leaf' : 'aggregate');
  expect(dAt(before, 2000)?.kind).toBe('aggregate');
  await app.click('end-here');
  expect(app.has('end-here-impact')).toBe(true);
  const preview = app.text('end-here-impact-cascaded');
  const aggregateEnd = formatTimePoint(at(mixed ? 2000 : 1500));
  expect.soft(preview).toContain(PROPERTY_STRINGS.endHereImpactCascaded('地物 D', aggregateEnd));
  expect(preview).toContain(PROPERTY_STRINGS.endHereImpactCascadedReturns('地物 D', formatTimePoint(at(2500))));
  expect(text(app.store.getState().domain)).toBe(text(before));
  await app.click('end-here-impact-confirm');
  const after = app.store.getState().domain;
  const status = screen.getByTestId('statusbar-result').textContent;
  expect.soft(status).toContain(PROPERTY_STRINGS.endHereDoneCascaded('地物 D', aggregateEnd));
  expect(status).toContain(PROPERTY_STRINGS.endHereDoneCascadedReturns('地物 D', formatTimePoint(at(2500))));
  expect(dAt(after, 1499)?.kind).toBe(mixed ? 'leaf' : 'aggregate');
  for (const year of [1500, 1999, 2000, 2499]) expect(dAt(after, year)).toBeUndefined();
  expect(dAt(after, 2500)?.kind).toBe('aggregate');
  expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(text(app.store.getState().domain)).toBe(text(before));
});

it('B266: 集約地物が一緒に終わる 2 区間の間に、末端地物として現れる年を保つ', async () => {
  const f = leafTile('F', 20, 20, 10, 10, 'D');
  const fTop = leafTile('F', 20, 20, 10, 10);
  const dLeaf = leafTile('D', 10, 10, 10, 10);
  const c = leafTile('C', 40, 40, 10, 10, 'D');
  const y = timePointYear;
  const dName = '地物 D';
  const dAgg = name(aggregate('D', ['F']), dName);
  const world: DomainProject = {
    histories: [
      own('F', [[y(1000), f.feature, f.vertices], [y(2000), fTop.feature, fTop.vertices], [y(2100), f.feature, f.vertices]]),
      own('D', [
        [y(1000), dAgg, []], [y(2000), name(dLeaf.feature, dName), dLeaf.vertices],
        [y(2100), dAgg, []], [y(2500), name(aggregate('D', ['F', 'C']), dName), []],
      ]),
      own('C', [[y(2500), c.feature, c.vertices]]),
    ],
    settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
  };
  expect(checkConsistency(world, CAL).inconsistencies).toEqual([]);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world);
  await app.moveTo(1500);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(id));
  await app.flush();
  await app.click('end-here');
  const preview = app.text('end-here-impact-cascaded');
  const previewClauses = [
    PROPERTY_STRINGS.endHereImpactCascaded(dName, formatTimePoint(y(1500))),
    PROPERTY_STRINGS.endHereImpactCascadedReturnsAsLeaf(dName, formatTimePoint(y(2000))),
    PROPERTY_STRINGS.endHereImpactCascaded(dName, formatTimePoint(y(2100))),
    PROPERTY_STRINGS.endHereImpactCascadedReturns(dName, formatTimePoint(y(2500))),
  ];
  expect(preview).toContain(previewClauses.join(''));
  await app.click('end-here-impact-confirm');
  const after = app.store.getState().domain;
  const kind = (year: number) => featureByIdAt(after, y(year), fid('D'))?.kind;
  expect([1499, 1500, 1999, 2000, 2099, 2100, 2499, 2500].map(kind)).toEqual([
    'aggregate', undefined, undefined, 'leaf', 'leaf', undefined, undefined, 'aggregate',
  ]);
  expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  const done = app.text('statusbar-result');
  expect(done).toContain([
    PROPERTY_STRINGS.endHereDoneCascaded(dName, formatTimePoint(y(1500))),
    PROPERTY_STRINGS.endHereDoneCascaded(dName, formatTimePoint(y(2100))),
    PROPERTY_STRINGS.endHereDoneCascadedReturnsAsLeaf(dName, formatTimePoint(y(2000))),
    PROPERTY_STRINGS.endHereDoneCascadedReturns(dName, formatTimePoint(y(2500))),
  ].join(''));
});

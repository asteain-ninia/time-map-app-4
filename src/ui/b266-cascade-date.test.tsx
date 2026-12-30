import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { createLeafFeature, type Feature } from '../domain/feature';
import { checkConsistency, serialize, type DomainProject, type FeatureHistory } from '../domain/persistence/index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import type { Vertex } from '../domain/vertex';
import { mountApp } from './fixtures-app-bench';
import { existingFeaturesAt, featureByIdAt } from './live-lookup';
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
      mixed ? own('F', [[at(1000), name(aggregate('F'), '地物 F'), []], [at(2000), name(target.feature, '地物 F'), target.vertices]])
        : own('F', [[at(1000), name(target.feature, '地物 F'), target.vertices]]),
      mixed ? own('D', [[at(1000), name(direct, '地物 D'), d.vertices], [at(2000), name(aggregate('D'), '地物 D'), []], [at(2500), name(aggregate('D'), '地物 D'), []]])
        : own('D', [[at(1000), name(aggregate('D'), '地物 D'), []], [at(2500), name(aggregate('D'), '地物 D'), []]]),
      own('C', [[at(2500), c.feature, c.vertices]]),
    ],
    settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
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
  const dAt = (p: DomainProject, y: number) => existingFeaturesAt(p, at(y)).find(f => f.id === fid('D'));
  expect(dAt(before, 1500)?.kind).toBe(mixed ? 'leaf' : 'aggregate');
  expect(dAt(before, 2000)?.kind).toBe('aggregate');
  await app.click('end-here');
  expect(app.has('end-here-impact')).toBe(true);
  const aggregateEnd = formatTimePoint(at(1500));
  if (mixed) {
    // F は 2000 年の歴史の錨から再び存在するので、2000 年からの D は下位領域を失わない。
    expect(app.text('end-here-impact-ends')).toContain(PROPERTY_STRINGS.endHereImpactReappears(formatTimePoint(at(2000))));
    expect(app.has('end-here-impact-cascaded')).toBe(false);
  } else {
    const preview = app.text('end-here-impact-cascaded');
    expect.soft(preview).toContain(PROPERTY_STRINGS.endHereImpactCascaded('地物 D', aggregateEnd));
    expect(preview).toContain(PROPERTY_STRINGS.endHereImpactCascadedReturns('地物 D', formatTimePoint(at(2500))));
  }
  expect(text(app.store.getState().domain)).toBe(text(before));
  await app.click('end-here-impact-confirm');
  const after = app.store.getState().domain;
  const status = screen.getByTestId('statusbar-result').textContent;
  if (mixed) {
    expect(status).not.toContain('地物 D');
  } else {
    expect.soft(status).toContain(PROPERTY_STRINGS.endHereDoneCascaded('地物 D', aggregateEnd));
    expect(status).toContain(PROPERTY_STRINGS.endHereDoneCascadedReturns('地物 D', formatTimePoint(at(2500))));
  }
  expect(dAt(after, 1499)?.kind).toBe(mixed ? 'leaf' : 'aggregate');
  // F の直轄領だった D は、F が終わった年から、F が再び存在する 2000 年の前まで、最上位の地物として残る。
  for (const year of [1500, 1999]) expect([dAt(after, year)?.kind, dAt(after, year)?.parentId]).toEqual([mixed ? 'leaf' : undefined, undefined]);
  for (const year of [2000, 2499]) expect(dAt(after, year)?.kind).toBe(mixed ? 'aggregate' : undefined);
  expect(dAt(after, 2500)?.kind).toBe('aggregate');
  expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(text(app.store.getState().domain)).toBe(text(before));
});

it('B266: 一緒に終わる集約地物が、末端地物として再び現れる年を言い、その後の集約地物の年は変わらない', async () => {
  const f = leafTile('F', 20, 20, 10, 10, 'D');
  const fTop = leafTile('F', 20, 20, 10, 10);
  const dLeaf = leafTile('D', 10, 10, 10, 10);
  const c = leafTile('C', 40, 40, 10, 10, 'D');
  const y = timePointYear;
  const dName = '地物 D';
  const dAgg = name(aggregate('D'), dName);
  const world: DomainProject = {
    histories: [
      own('F', [[y(1000), f.feature, f.vertices], [y(2000), fTop.feature, fTop.vertices], [y(2100), f.feature, f.vertices]]),
      own('D', [
        [y(1000), dAgg, []], [y(2000), name(dLeaf.feature, dName), dLeaf.vertices],
        [y(2100), dAgg, []], [y(2500), name(aggregate('D'), dName), []],
      ]),
      own('C', [[y(2500), c.feature, c.vertices]]),
    ],
    settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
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
  ];
  expect(preview).toBe(PROPERTY_STRINGS.endHereImpactHeadingCascaded + previewClauses.join(''));
  await app.click('end-here-impact-confirm');
  const after = app.store.getState().domain;
  const kind = (year: number) => featureByIdAt(after, y(year), fid('D'))?.kind;
  expect([1499, 1500, 1999, 2000, 2099, 2100, 2499, 2500].map(kind)).toEqual([
    'aggregate', undefined, undefined, 'leaf', 'leaf', 'aggregate', 'aggregate', 'aggregate',
  ]);
  expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  const done = app.text('statusbar-result');
  expect(done).toContain([
    PROPERTY_STRINGS.endHereDoneCascaded(dName, formatTimePoint(y(1500))),
    PROPERTY_STRINGS.endHereDoneCascadedReturnsAsLeaf(dName, formatTimePoint(y(2000))),
  ].join(''));
});

it.each((['last-as-aggregate', 'last-as-direct-domain', 'empty-record-in-gap'] as const)
  .flatMap(scenario => [true, false].map(withState => ({ scenario, withState }))))(
  'B266 review: もともと居ない年を挟んでも、次に存在する年を 1 回だけ言う ($scenario、州あり $withState)', async ({ scenario, withState }) => {
    const returns = scenario !== 'last-as-aggregate';
    const emptyRecord = scenario === 'empty-record-in-gap';
    const y = (year: number) => emptyRecord ? timePointYearMonthDay(year, 6, 17) : timePointYear(year);
    const f = leafTile('F', 20, 20, 10, 10, 'D');
    const fTop = leafTile('F', 20, 20, 10, 10);
    const d = leafTile('D', 10, 10, 10, 10);
    const state = leafTile('S', -40, 10, 10, 10, 'F');
    const h = leafTile('H', 40, 40, 10, 10, 'G');
    const dLeaf = d.feature;
    if (dLeaf.kind !== 'leaf') throw new Error('fixture');
    const asDirect = (parent: string) =>
      createLeafFeature(dLeaf.id, dLeaf.attributes, dLeaf.color, dLeaf.shape, {
        parentId: fid(parent), directDomain: true, directDomainNamedByUser: true,
      });
    const dName = '地物 D';
    const dAggregate = name(aggregate('D'), dName);
    const dSeries = own('D', [
      [y(1000), dAggregate, []],
      ...(emptyRecord ? [[y(2000), name(aggregate('D'), dName), []] as const] : []),
      [y(3000), name(asDirect('F'), dName), d.vertices], [y(4000), dAggregate, []],
      ...(returns ? [[y(5000), name(asDirect('G'), dName), d.vertices] as const] : []),
    ]);
    const world: DomainProject = {
      histories: [
        own('F', [
          [y(1000), f.feature, f.vertices], [y(2000), fTop.feature, fTop.vertices],
          [y(3000), aggregate('F'), []], [y(4000), f.feature, f.vertices],
          ...(returns ? [[y(5000), fTop.feature, fTop.vertices] as const] : []),
        ]),
        // D が直轄領として地図に戻る 3000 年は、F に州もある。
        ...(withState ? [{ featureId: fid('S'), series: { entries: [{
          anchor: anchorOf('a-S', [state.feature], state.vertices), start: y(3000), end: y(4000),
        }] } }] : []),
        { ...dSeries, series: { entries: dSeries.series.entries.map((entry, i) => i === 0 ? { ...entry, end: y(2000) } : entry) } },
        ...(returns ? [own('G', [[y(5000), aggregate('G'), []]]), own('H', [[y(5000), h.feature, h.vertices]])] : []),
      ],
      settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    expect(checkConsistency(world, CAL).inconsistencies).toEqual([]);
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world);
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(1333);
    act(() => app.store.getState().setCurrentTime(y(1333), TIME_CHANGE_SOURCE.NumericJump));
    await app.click('mode-view');
    act(() => app.store.getState().setActiveFeature(id));
    await app.flush();
    const before = app.store.getState().domain;
    const dAt = (p: DomainProject, year: number) => featureByIdAt(p, y(year), fid('D'));
    expect([1000, 2000, 3000, 4000, 5000].map(year => dAt(before, year)?.kind)).toEqual([
      'aggregate', undefined, withState ? 'leaf' : undefined, 'aggregate', returns ? 'leaf' : 'aggregate',
    ]);
    await app.click('end-here');
    const endDate = formatTimePoint(y(1333));
    // F に州が無ければ、3000 年の形は F として見え、D 自身は 4000 年から戻る。
    expect(existingFeaturesAt(before, y(3000)).find(f => f.id === fid('D'))).toMatchObject({
      directDomain: true, parentId: id, attributes: { name: dName },
    });
    const returnDate = formatTimePoint(y(withState ? 3000 : 4000));
    expect.soft(app.text('end-here-impact-cascaded')).toBe(
      PROPERTY_STRINGS.endHereImpactHeadingCascaded + PROPERTY_STRINGS.endHereImpactCascaded(dName, endDate) +
      (withState ? PROPERTY_STRINGS.endHereImpactCascadedReturnsAsLeaf : PROPERTY_STRINGS.endHereImpactCascadedReturns)(dName, returnDate),
    );
    expect(text(app.store.getState().domain)).toBe(text(before));
    await app.click('end-here-impact-confirm');
    const after = app.store.getState().domain;
    const status = app.text('statusbar-result');
    expect.soft(status).toContain(
      PROPERTY_STRINGS.endHereDoneCascaded(dName, endDate) +
      (withState ? PROPERTY_STRINGS.endHereDoneCascadedReturnsAsLeaf : PROPERTY_STRINGS.endHereDoneCascadedReturns)(dName, returnDate),
    );
    expect.soft(status).not.toContain(PROPERTY_STRINGS.endHereDoneCascaded(dName, formatTimePoint(y(4000))));
    expect([1332, 1333, 1999, 2000, 3000, 4000, 4999, 5000].map(year => dAt(after, year)?.kind)).toEqual([
      'aggregate', undefined, undefined, undefined, withState ? 'leaf' : undefined, 'aggregate', 'aggregate', returns ? 'leaf' : 'aggregate',
    ]);
    expect(existingFeaturesAt(after, y(3000)).find(f => f.id === fid('D'))).toMatchObject({
      directDomain: true, parentId: id, attributes: { name: dName },
    });
    expect(after.histories.find(h => h.featureId === fid('D'))?.series.entries.map(entry => entry.start.year)).toEqual(
      // 下位領域や上位領域が存在しなくなっても記録は切らず、歴史の錨も増えない（その年に存在しないことは上で
      // 確認済み）。
      [1000, ...(emptyRecord ? [2000] : []), 3000, 4000, ...(returns ? [5000] : [])],
    );
    if (returns) expect(dAt(after, 5000)?.parentId).toBe(fid('G'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(text(app.store.getState().domain)).toBe(text(before));
  },
);

import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import maglev from '../../manual/samples/26-maglev/sample.json';
import { buildSampleProject } from '../../manual/tools/build';
import { parseSampleDefinition } from '../../manual/tools/definition';
import { checkSampleTopology } from '../../manual/tools/topology';
import { FEATURE_KIND, type LineFeature } from '../domain/feature';
import { checkConsistency, projectsEqual, type DomainProject } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { ADD_STRINGS } from './add/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featuresAt, verticesAt } from './live-lookup';
import { EDIT_PLAN_STRINGS } from './property/edit-plan-strings';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './property/messages';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from './shell/command-result-strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { vi.restoreAllMocks(); });

type At = readonly [number, number];
const [NAGOYA, NARA, OSAKA]: At[] = [[136.882492, 35.170776], [135.804718, 34.685001], [135.502228, 34.69389]];
/** 品川〜名古屋の線を押す所（山梨と長野の間の辺の中点。実験線からも駅からも離れている）。 */
const ON_NAGOYA_LINE: At = [(138.563889 + 137.853073) / 2, (35.602055 + 35.520889) / 2];
const TOKYO_NAGOYA = '中央新幹線 品川〜名古屋';
const NAGOYA_OSAKA = '中央新幹線 名古屋〜大阪';

const rootOf = (app: AppBench): DomainProject => app.store.getState().domain;
const historyOf = (root: DomainProject, name: string) =>
  root.histories.filter((h) => h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.attributes.name === name)));
const anchorsOf = (app: AppBench, name: string) => historyOf(rootOf(app), name).flatMap((h) =>
  h.series.entries.map((e) => [e.start.year, e.end?.year ?? null, e.anchor.snapshot.features[0]!.detailDocument ?? '']));
const lineAt = (app: AppBench, year: number, name: string): LineFeature | undefined =>
  featuresAt(rootOf(app), timePointYear(year)).find((f): f is LineFeature => f.kind === FEATURE_KIND.Line && f.attributes.name === name);
function sharedPoints(app: AppBench, year: number): At[] {
  const [a, b] = [lineAt(app, year, TOKYO_NAGOYA)!, lineAt(app, year, NAGOYA_OSAKA)!];
  const byId = verticesAt(rootOf(app), timePointYear(year)).byId;
  return a.vertexIds.filter((v) => b.vertexIds.includes(v)).map((v) => [byId.get(v)!.coordinate.lon, byId.get(v)!.coordinate.lat]);
}

async function start(year: number) {
  const app = await mountApp(latestStore, buildSampleProject(parseSampleDefinition(maglev), {}).project);
  await app.click('mode-view');
  await app.moveTo(year);
  const type = async (testId: string, value: string): Promise<void> => {
    act(() => { fireEvent.change(screen.getByTestId(testId), { target: { value } }); });
    await app.flush();
  };
  const startField = () => document.querySelector<HTMLElement>('[data-testid^="anchor-interval-start-"][data-testid$="-year"]')!.dataset['testid']!;
  const appendMemo = (text: string) => type('detail-doc-textarea', `${screen.getByTestId<HTMLTextAreaElement>('detail-doc-textarea').value}\n${text}`);
  const save = async (label: string): Promise<void> => {
    expect(app.text('save-button')).toBe(label);
    await app.click('save-button');
    expect(app.has('save-message') ? app.text('save-message') : '').toBe('');
  };
  const moveStart = async (to: number, label: string = EDIT_PLAN_STRINGS.saveLabelPlain): Promise<void> => {
    await type(startField(), String(to));
    await save(label);
  };
  const undo = async (key: 'z' | 'y'): Promise<void> => {
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key(key, { ctrlKey: true, code: `Key${key.toUpperCase()}` });
  };
  return { app, type, startField, appendMemo, save, moveStart, undo };
}

async function zoomTo(app: AppBench, at: At, pxPerDeg: number): Promise<void> {
  const hook = (window as unknown as { readonly __E2E__: { readonly screenToWorld: (x: number, y: number) => { readonly lon: number; readonly lat: number } } }).__E2E__;
  const scale = () => 100 / (hook.screenToWorld(100, 0).lon - hook.screenToWorld(0, 0).lon);
  for (let i = 0; i < 80 && scale() < pxPerDeg; i += 1) {
    const origin = hook.screenToWorld(0, 0);
    act(() => { fireEvent.wheel(screen.getByTestId('map-input-layer'), { deltaY: -120, clientX: (at[0] - origin.lon) * scale(), clientY: (origin.lat - at[1]) * scale() }); });
    await app.flush();
  }
  expect(scale()).toBeGreaterThanOrEqual(pxPerDeg);
}

it('見本 26: 予定が変わるたびに開始年を変更しても、歴史の錨は 1 件のままで、区間は名古屋の頂点を共有する', async () => {
  const { app, type, appendMemo, save, moveStart } = await start(2025);
  const others = () => rootOf(app).histories.filter((h) => !historyOf(rootOf(app), TOKYO_NAGOYA).includes(h) && !historyOf(rootOf(app), NAGOYA_OSAKA).includes(h));
  const untouched = others();
  await zoomTo(app, [137.6, 35.2], 130);
  await app.tap('map-input-layer', ...ON_NAGOYA_LINE);
  expect(app.text('app-active-feature')).toBe('chuo-nagoya');

  let memo = maglev.features.find((f) => f.id === 'chuo-nagoya')!.memo!;
  await appendMemo('ア');
  await save(EDIT_PLAN_STRINGS.saveLabelOverwrite('2025年'));
  await moveStart(2027);
  memo += '\nア';
  expect(anchorsOf(app, TOKYO_NAGOYA)).toEqual([[2027, null, memo]]);
  expect([2025, 2026, 2027].map((y) => lineAt(app, y, TOKYO_NAGOYA) !== undefined)).toEqual([false, false, true]);
  expect(app.text('app-active-feature')).toBe('chuo-nagoya');
  expect(app.has('property-absent')).toBe(true);

  await app.moveTo(2045);
  await app.key('Escape');
  await app.click('tool-add.line');
  await app.hover('add-input-layer', ...NAGOYA!);
  expect(app.text('option-bar-next-step')).toContain(ADD_STRINGS.snapPreview(TOKYO_NAGOYA));
  for (const p of [NAGOYA, NARA, OSAKA]) await app.tap('add-input-layer', ...p!);
  await app.click('add-complete');
  await type('add-name', NAGOYA_OSAKA);
  await app.click('add-save');
  await app.click('tool-edit.select');
  expect(sharedPoints(app, 2045)).toEqual([NAGOYA]);

  await type('detail-doc-textarea', 'イ');
  await moveStart(2037, EDIT_PLAN_STRINGS.saveLabelOverwrite('2045年'));
  expect(anchorsOf(app, NAGOYA_OSAKA)).toEqual([[2037, null, 'イ']]);
  expect([2036, 2037].map((y) => lineAt(app, y, NAGOYA_OSAKA) !== undefined)).toEqual([false, true]);

  await app.moveTo(2027);
  await app.key('Escape');
  await app.tap('map-input-layer', ...ON_NAGOYA_LINE);
  for (const [from, to] of [[2027, 2034], [2034, 2035]] as const) {
    await app.moveTo(from);
    await appendMemo(String(to));
    if (to === 2035) act(() => { fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel, { exact: true }), { target: { value: '未定' } }); });
    await app.flush();
    await save(EDIT_PLAN_STRINGS.saveLabelOverwrite(`${String(from)}年`));
    expect(app.text('statusbar-result')).toContain(RESULT_STRINGS.done(to === 2035 ? COMMAND_LABEL_TEXT.edit : COMMAND_LABEL_TEXT.editNote));
    await moveStart(to);
    expect(app.text('statusbar-result')).toContain(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.interval));
    memo += `\n${String(to)}`;
  }
  expect(anchorsOf(app, TOKYO_NAGOYA)).toEqual([[2035, null, memo]]);
  expect(lineAt(app, 2035, TOKYO_NAGOYA)?.kindLabel).toBe('未定');
  expect([2025, 2027, 2034, 2035, 2060].map((y) => lineAt(app, y, TOKYO_NAGOYA) !== undefined)).toEqual([false, false, false, true, true]);
  expect(sharedPoints(app, 2037)).toEqual([NAGOYA]);
  expect(others()).toEqual(untouched);
  expect(checkConsistency(rootOf(app), getCalendar('gregorian')).inconsistencies).toEqual([]);
  expect(checkSampleTopology(rootOf(app))).toEqual([]);
}, 60_000);

it('見本 26: 開始年の変更は 1 回で元に戻せて、やり直せる', async () => {
  const { app, moveStart, undo } = await start(2025);
  await app.tap('map-input-layer', ...ON_NAGOYA_LINE);
  const before = rootOf(app);
  await moveStart(2027);
  const after = rootOf(app);
  expect(projectsEqual(after, before)).toBe(false);
  await undo('z');
  expect(projectsEqual(rootOf(app), before)).toBe(true);
  await undo('y');
  expect(projectsEqual(rootOf(app), after)).toBe(true);
}, 60_000);

it('見本 26: 開始年より新しい年を表示して作業メモを保存すると錨が増え、開始年はその錨をまたげない', async () => {
  const { app, type, appendMemo, save, startField } = await start(2030);
  await app.tap('map-input-layer', ...ON_NAGOYA_LINE);
  await appendMemo('ア');
  await save(EDIT_PLAN_STRINGS.saveLabelNewAnchor('2030年'));
  expect(anchorsOf(app, TOKYO_NAGOYA).map(([from]) => from)).toEqual([2025, 2030]);
  await app.moveTo(2025);
  await app.click('anchor-row-a-chuo-nagoya-2025');
  await type(startField(), '2034');
  await app.click('save-button');
  expect(app.text('property-panel')).toContain(PROPERTY_TEXT.intervalStartCrossesNewer('2030年'));
  expect(anchorsOf(app, TOKYO_NAGOYA).map(([from]) => from)).toEqual([2025, 2030]);
}, 60_000);

it('見本 26: 作業メモの変更と、開始年を表示中の年より新しい年へ動かす変更は、一緒には保存できない', async () => {
  const { app, type, appendMemo, startField } = await start(2025);
  await app.tap('map-input-layer', ...ON_NAGOYA_LINE);
  const before = rootOf(app);
  await appendMemo('ア');
  await type(startField(), '2027');
  await app.click('save-button');
  expect(app.text('save-message')).toContain(PROPERTY_STRINGS.saveStartPassesYear('2025年'));
  expect(projectsEqual(rootOf(app), before)).toBe(true);
}, 60_000);

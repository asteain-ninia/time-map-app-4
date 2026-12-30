// B469: 所属変更の確認画面が、確定時に実際に起きる存在・種類の変化を表示する。実際の App で予告内容を読み、確定した
// 記録と比較する。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { setEndWithChildren } from '../domain/anchor-series';
import { withParentId, type Feature } from '../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CAL = getCalendar('gregorian');
type History = DomainProject['histories'][number];
const X = leafTile('x', 0, 0, 10, 10);
const Y = leafTile('y', 10, 0, 10, 10, undefined, [X]);
const C = leafTile('c', 40, 0, 10, 10);
const P = leafTile('p', 60, 0, 10, 10);
const NONE = undefined;

const leafRecords = (
  tile: ReturnType<typeof leafTile>,
  name: string,
  records: readonly (readonly [year: number, end: number | undefined, parent?: string])[],
): History =>
  history(String(tile.feature.id), records.map(([year, end, parent]) => ({
    year,
    ...(end === undefined ? {} : { end }),
    features: [withName(withParentId(tile.feature, parent === undefined ? undefined : fid(parent)), name)],
    vertices: tile.vertices,
  })));
const aggregateRecords = (
  id: string,
  name: string,
  records: readonly (readonly [year: number, end: number | undefined, parent?: string])[],
): History =>
  history(id, records.map(([year, end, parent]) => ({
    year,
    ...(end === undefined ? {} : { end }),
    features: [withName(aggregate(id, parent), name)] satisfies Feature[],
    vertices: [],
  })));

/** 1200 年で、`marks` を移す地物にして所属変更のダイアログを開く。一覧で `expanded` の下位領域を順に開いてから選ぶ。 */
async function open(histories: readonly History[], marks: readonly string[], ...expanded: readonly string[]): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [...histories],
  });
  await app.moveTo(1200);
  await app.click('mode-view');
  for (const id of expanded) await app.click(`ledger-expand-${id}`);
  for (const id of marks) await app.click(`ledger-mark-${id}`);
  await app.click('tool-edit.reparent');
  await app.click('reparent-confirm');
  return app;
}
const under = (app: AppBench): Promise<void> => app.click('reparent-parent-existing-pick-item-p');
async function create(app: AppBench, place?: 'p'): Promise<void> {
  await app.click('reparent-parent-create');
  act(() => {
    fireEvent.change(screen.getByTestId('reparent-parent-create-name'), { target: { value: '新国' } });
  });
  if (place === undefined) return;
  await app.click('reparent-create-terminal-under');
  await app.click(`reparent-create-terminal-pick-item-${place}`);
}
/** 試しが済んだ予告の行。 */
async function preview(): Promise<string[]> {
  await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  return Array.from(screen.getByTestId('reparent-preview').querySelectorAll('li'), (e) => e.textContent ?? '');
}
async function confirm(app: AppBench): Promise<DomainProject> {
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('reparent-options-dialog'), app.text('reparent-options-message')).toBe(false));
  return app.store.getState().domain;
}
/** 名前 `name` の地物が存在する期間（年）。 */
function periods(root: DomainProject, name: string): (readonly [number, number | null])[] {
  const owner = root.histories.find((h) =>
    h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === h.featureId && f.attributes.name === name)));
  if (owner === undefined) throw new Error(`${name} の記録が無い`);
  return existenceIntervals(existenceIndexOf(root.histories, CAL), owner.featureId)
    .map((iv) => [iv.start.year, iv.end?.year ?? null] as const);
}
const nameAndKind = (root: DomainProject, year: number): string[] =>
  featuresAt(root, timePointYear(year)).map((f) => `${f.attributes.name}:${f.kind}`);

describe('B576: 所属変更の確認は、国と連邦がどの年にも存在しなくなることを言う', () => {
  it.each([
    ['記録も無くなるなら、1 つの文でまとめて言い、ほかの文では繰り返さない', undefined,
      '集約地物「国・連邦」は下位領域がすべてなくなるため、どの年にも存在しなくなり、記録も同時に削除されます。', []],
    ['より古い年に存在していれば、その年から存在しなくなるとだけ言う', 1000,
      '「国・連邦」は下位領域をすべて失うため、この年から存在しなくなります。', [[1000, 1200]]],
  ] as const)('%s', async (_title, older, line, left) => {
    const app = await open([
      leafRecords(X, '甲', [...(older === undefined ? [] : [[older, 1200, 'p'] as const]), [1200, NONE, 'p']]),
      aggregateRecords('p', '国', [[older ?? 1200, NONE, 'q']]),
      aggregateRecords('q', '連邦', [[older ?? 1200, NONE]]),
    ], ['x'], 'q', 'p');
    await app.click('reparent-parent-none');
    const said = (await preview()).filter((text) => /国|連邦/.test(text));
    expect(said).toEqual([line]);
    const after = await confirm(app);
    const names = new Set(after.histories.flatMap((h) => h.series.entries.flatMap((e) => e.anchor.snapshot.features.map((f) => f.attributes.name))));
    for (const name of ['国', '連邦']) {
      if (left.length === 0) expect(names.has(name)).toBe(false);
      else expect(periods(after, name)).toEqual(left);
    }
  });
});

describe('B469: 所属変更の確認は、確定で実際に起きる存在・種類の変化を言う', () => {
  it('存在しない行き先の、さらに上位の存在しない集約地物も、存在し始めると言う', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, NONE]]),
      leafRecords(C, '丙', [[1000, 1100, 'p']]),
      aggregateRecords('p', '国', [[1000, 1100, 'q'], [1100, NONE, 'q']]),
      aggregateRecords('q', '連邦', [[1000, NONE]]),
    ], ['x']);
    await app.click('reparent-parent-existing-pick-expand-q');
    await under(app);
    const lines = await preview();
    for (const name of ['国', '連邦']) {
      expect(lines).toContain(`「${name}」は下位領域を持たないため、この年は存在しません。確定すると、この年から存在するようになります。`);
    }
    const after = await confirm(app);
    for (const name of ['国', '連邦']) expect(periods(after, name)).toEqual([[1000, 1100], [1200, null]]);
  });

  it('存在し始めた行き先が、移す地物の所属が戻る年に再び存在しなくなると言う', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, 1500], [1500, NONE, 'r']]),
      aggregateRecords('r', '別', [[1500, NONE]]),
      leafRecords(C, '丙', [[1000, 1100, 'p']]),
      aggregateRecords('p', '国', [[1000, 1100], [1100, NONE]]),
    ], ['x']);
    await under(app);
    expect(await preview()).toContain('「国」は、1500年から再び存在しなくなります。');
    expect(periods(await confirm(app), '国')).toEqual([[1000, 1100], [1200, 1500]]);
  });

  it('下位領域がなくなって存在しなくなるはずだった置き場が、その年からも存在すると言う', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, NONE]]),
      leafRecords(C, '丙', [[1000, 2000, 'p']]),
      aggregateRecords('p', '国', [[1000, 2000], [2000, NONE]]),
    ], ['x']);
    await create(app, 'p');
    expect(await preview()).toContain('「国」は、確定すると、2000年以降も存在し続けます。');
    expect(periods(await confirm(app), '国')).toEqual([[1000, null]]);
  });

  it('新しい上位領域の置き場が後の年に終わるなら、既存から選ぶときと同じく言う', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, NONE]]),
      leafRecords(C, '丙', [[1000, 2000, 'p']]),
      aggregateRecords('p', '国', [[1000, 2000]]),
    ], ['x']);
    await create(app, 'p');
    expect((await preview()).some((line) => line.startsWith('上位領域「国」は2000年で終了して存在しなくなるため'))).toBe(true);
    const after = await confirm(app);
    expect(periods(after, '国')).toEqual([[1000, 2000]]);
    expect(periods(after, '新国')).toEqual([[1200, null]]);
  });

  it.each([
    ['国が下位領域ごと終わる', [aggregateRecords('p', '国', [[1000, 2000], [2300, NONE]])], 0, '（2300年から再び存在します）', [[1000, 2000], [2300, null]]],
    ['連邦が下位領域ごと終わり、国も一緒に終わる', [
      aggregateRecords('q', '連邦', [[1000, 2000]]), aggregateRecords('p', '国', [[1000, NONE, 'q']]),
    ], 0, '', [[1000, 2000]]],
  ] as const)('%sとき、移した地物も同じ年に終わると言い、最上位になるとは言わない', async (_title, parents, marked, returns, left) => {
    const app = await open([
      leafRecords(X, '甲', [[1000, NONE]]),
      leafRecords(C, '丙', [[1000, NONE, 'p']]),
      ...parents.map((h, i) => i === marked ? { ...h, series: setEndWithChildren(h.series, timePointYear(2000), true, CAL) } : h),
    ], ['x']);
    if (parents.length > 1) await app.click('reparent-parent-existing-pick-expand-q');
    await under(app);
    const lines = await preview();
    expect(lines).toContain(`下位領域 1 件（甲）は、2000年で終了します${returns}`);
    expect(lines.filter((line) => line.includes('最上位になります'))).toEqual([]);
    expect(periods(await confirm(app), '甲')).toEqual(left);
  });

  it('新しい上位領域が途中だけ存在しなくなるなら言う', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, 1500, 'm'], [2000, NONE, 'm']]),
      aggregateRecords('m', '群', [[1000, 1500], [1500, 2000], [2000, NONE]]),
    ], ['m']);
    await create(app);
    await app.click('reparent-absence-carry');
    expect(await preview()).toContain(
      '新しく作成する上位領域は、下位領域がなくなる1500年から存在しなくなり、2000年から再び存在します。',
    );
    expect(periods(await confirm(app), '新国')).toEqual([[1200, 1500], [2000, null]]);
  });

  it('行き先が後の年の記録で末端地物から集約地物に変わるなら言う', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, NONE]]),
      leafRecords(C, '丙', [[1000, 1500, 'p']]),
      history('p', [
        { year: 1000, end: 1500, features: [withName(aggregate('p'), '国')], vertices: [] },
        { year: 1500, features: [withName(P.feature, '国')], vertices: P.vertices },
      ]),
    ], ['x']);
    await under(app);
    expect(await preview()).toContain('「国」は、より新しい記録（1500年）で、形を持たない集約地物に変更されます。');
    expect(nameAndKind(await confirm(app), 1500)).toEqual(expect.arrayContaining(['国:aggregate', '国 直轄領:leaf']));
  });

  it('末端地物の配下へ移すとき、残りの領域が生じるかを言い切る', async () => {
    const app = await open([leafRecords(X, '甲', [[1000, NONE]]), leafRecords(P, '国', [[1000, NONE]])], ['x']);
    await under(app);
    const lines = await preview();
    expect(lines).toContain('「国」は形を持たない集約地物に変更されます。残りの領域は新しい直轄領になり、名前は「国 直轄領」になります。');
    expect(lines.join('')).not.toContain('生じる場合');
    expect(nameAndKind(await confirm(app), 1200)).toEqual(expect.arrayContaining(['国:aggregate', '国 直轄領:leaf']));
  });

  it('直轄領を最上位へ移すと、元の上位領域の領域が減ると言い、その年の下位領域から外れる', async () => {
    const app = await open([
      history('x', [{ year: 1000, features: [{ ...withName(withParentId(X.feature, fid('p')), '国 直轄領'), directDomain: true }], vertices: X.vertices }]),
      leafRecords(C, '丙', [[1000, NONE, 'p']]),
      aggregateRecords('p', '国', [[1000, NONE]]),
    ], ['x'], 'p');
    await app.click('reparent-parent-none');
    const lines = await preview();
    expect(lines).toContain('直轄領を移動するため、元の上位領域の領域が減ります。');
    expect(lines.join('')).not.toContain('存在しなくなります');
    const after = featuresAt(await confirm(app), timePointYear(1200));
    expect(after.map((f) => `${String(f.id)}/${String(f.parentId)}`).sort()).toEqual(['c/p', 'p/undefined', 'x/undefined']);
  });

  it('2 件とも最上位へ移すと、件数と、下位領域がなくなる元の上位領域が存在しなくなることを言う', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, NONE, 'p']]),
      leafRecords(Y, '乙', [[1000, NONE, 'p']]),
      aggregateRecords('p', '国', [[1000, NONE]]),
    ], ['x', 'y'], 'p');
    await app.click('reparent-parent-none');
    const lines = await preview();
    expect(lines).toContain('2 件をどこにも所属しない状態（最上位）にします。');
    expect(lines).toContain('「国」は下位領域をすべて失うため、この年から存在しなくなります。');
    expect(app.text('reparent-detach-confirm')).toContain('選択した地物はどの上位領域にも所属しなくなります。');
    const after = await confirm(app);
    expect(periods(after, '国')).toEqual([[1000, 1200]]);
    expect(featuresAt(after, timePointYear(1200)).map((f) => f.parentId)).toEqual([undefined, undefined]);
  });

  it.each([
    { label: '全部の年が消える', third: '乙', years: null },
    { label: '1700 年だけ残る', third: '新乙', years: '1700年' },
  ])('確定でまとめられて消える記録の年は、変更後の所属を適用する年として言わない: $label', async ({ third, years }) => {
    const app = await open([
      history('y', [
        { year: 1000, end: 1500, features: [withName(Y.feature, '乙')], vertices: Y.vertices },
        { year: 1500, end: 1700, features: [withName(Y.feature, '乙')], vertices: Y.vertices },
        { year: 1700, features: [withName(Y.feature, third)], vertices: Y.vertices },
      ]),
      leafRecords(C, '丙', [[1000, NONE, 'p']]),
      aggregateRecords('p', '国', [[1000, NONE]]),
    ], ['y']);
    await under(app);
    const lines = await preview();
    expect(lines).toContain('「乙」から1500年の記録を削除します。');
    expect(lines.filter((line) => line.includes('変更後の所属を適用します'))).toEqual(
      years === null ? [] : [`移動する地物の、より新しい記録（${years}）でも、同様に変更後の所属を適用します。`],
    );
    const after = await confirm(app);
    const starts = after.histories.find((h) => h.featureId === fid('y'))?.series.entries.map((e) => e.start.year);
    expect(starts).toEqual(years === null ? [1000, 1200] : [1000, 1200, 1700]);
    expect(featuresAt(after, timePointYear(1800)).find((f) => f.id === fid('y'))?.parentId).toBe(fid('p'));
  });

  it('移す地物が 1 件も無ければ、所属しなくなるとは言わない', async () => {
    const app = await open([
      history('x', [{ year: 1000, features: [{ ...withName(X.feature, '甲'), topLevelByUser: true }], vertices: X.vertices }]),
    ], ['x']);
    await app.click('reparent-parent-none');
    expect(app.text('reparent-preview')).toContain('「甲」はすでに最上位の地物です。');
    expect(app.has('reparent-detach-confirm')).toBe(false);
  });

  it.each([
    { label: 'もともと最上位の地物だけなら言わない', records: [[1000, NONE]], marks: ['x'], said: false },
    { label: '所属のある地物が 1 件でもあれば言う', records: [[1000, NONE]], marks: ['x', 'c'], said: true },
    { label: 'この年だけ最上位の地物でも、より新しい年の所属が外れるなら言う', records: [[1000, NONE, 'late']], marks: ['x'], said: true },
    { label: 'より新しい年の記録にある所属が残るなら言わない', records: [[1000, 1500], [1500, NONE, 'late']], marks: ['x'], said: false, kept: 'late' },
  ] as const)('B469: 所属しなくなることは、所属が外れるときだけ言う: $label', async ({ records, marks, said, ...rest }) => {
    const app = await open([
      leafRecords(X, '甲', records),
      leafRecords(C, '丙', [[1000, NONE, 'p']]),
      leafRecords(Y, '乙', [[1000, NONE, 'late']]),
      aggregateRecords('p', '国', [[1000, NONE]]),
      aggregateRecords('late', '新しい国', [[1500, NONE]]),
    ], marks, ...(marks.length > 1 ? ['p'] : []));
    await app.click('reparent-parent-none');
    await preview();
    expect(app.has('reparent-detach-confirm')).toBe(said);
    const after = await confirm(app);
    const parentAt = (year: number, id: string): unknown =>
      featuresAt(after, timePointYear(year)).find((f) => f.id === fid(id))?.parentId;
    for (const id of marks) {
      expect(parentAt(1200, id)).toBeUndefined();
      expect(parentAt(1700, id)).toBe('kept' in rest ? rest.kept : undefined);
    }
  });

  it('オプションバーの対象欄は、ダイアログで選んでいる行き先を言う', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, NONE]]),
      leafRecords(C, '丙', [[1000, NONE, 'p']]),
      aggregateRecords('p', '国', [[1000, NONE]]),
    ], ['x']);
    const target = (): string => app.text('option-bar-target');
    expect(target()).toContain('甲（末端地物） → 上位領域: ?');
    await under(app);
    expect(target()).toContain('甲（末端地物） → 上位領域: 国');
    await app.click('reparent-parent-create');
    expect(target()).toContain('甲（末端地物） → 上位領域: 新しい上位領域');
    await create(app);
    expect(target()).toContain('甲（末端地物） → 上位領域: 新国');
    await app.click('reparent-parent-none');
    expect(target()).toContain('甲（末端地物） → 上位領域: 最上位（所属なし）');
  });

  it('移す地物の所属が置き場の終わりより前に戻るなら、置き場が終わるとは言わない', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, 1500], [1500, NONE, 'r']]),
      aggregateRecords('r', '別', [[1500, NONE]]),
      leafRecords(C, '丙', [[1000, 2000, 'p']]),
      aggregateRecords('p', '国', [[1000, 2000]]),
    ], ['x']);
    await create(app, 'p');
    const lines = await preview();
    expect(lines).toContain('新しく作成する上位領域は、下位領域がなくなる1500年で終了します。');
    expect(lines.join('')).not.toContain('上位領域「国」は');
    const after = await confirm(app);
    expect(periods(after, '新国')).toEqual([[1200, 1500]]);
    expect(periods(after, '国')).toEqual([[1000, 2000]]);
  });

  it('移す地物ごとに所属の変わる範囲が違えば、どの地物の話かを言う', async () => {
    const app = await open([
      leafRecords(X, '甲', [[1000, 1500], [1500, NONE, 'r']]),
      aggregateRecords('r', '別', [[1500, NONE]]),
      history('y', [
        { year: 1000, end: 1500, features: [withName(Y.feature, '乙')], vertices: Y.vertices },
        { year: 1500, features: [withName(Y.feature, '新乙')], vertices: Y.vertices },
      ]),
      leafRecords(C, '丙', [[1000, NONE, 'p']]),
      aggregateRecords('p', '国', [[1000, NONE]]),
    ], ['x', 'y']);
    await under(app);
    const lines = await preview();
    expect(lines).toContain('「甲」は、1500年の記録以降は、既存の所属を維持します。');
    expect(lines).toContain('「乙」の、より新しい記録（1500年）でも、同様に変更後の所属を適用します。');
    expect(lines.join('')).not.toContain('「乙」から1500年の記録を削除');
    const later = featuresAt(await confirm(app), timePointYear(1600));
    expect(later.find((f) => f.id === fid('x'))?.parentId).toBe(fid('r'));
    expect(later.find((f) => f.id === fid('y'))?.parentId).toBe(fid('p'));
  });
});

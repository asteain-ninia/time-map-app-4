// 結合の確認の画面の、存在しない期間の後の扱いの選択（B389・B558）。実際の App で画面を操作し、初めの選択・予告・確定した記録・
// 元に戻す・開き直し・重なりの解決をやめたときの持ち越しを確かめる。
//
// 選択ごとの確定した記録の中身は `merge/merge-absence-choice.test.tsx` が見る。
//
//   npx vitest run src/ui/app-merge-absence-choice.test.tsx

import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import { manifestToProject, parseManifest, PARSE_OUTCOME, projectsEqual, serialize, type DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';
import type { Vertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featuresAt } from './live-lookup';
import { MERGE_OPTIONS_STRINGS } from './merge/strings';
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

type Drawn = { readonly feature: Feature; readonly vertices: readonly Vertex[] };
const NAMES: Record<string, string> = { K: '王国', k: '本州', U: '連合', e: '東州', n: '新州', F: '甲', c: '隣国', L: '島' };
function rec(id: string, ...entries: readonly (readonly [number, number | undefined, Drawn | null])[]): DomainProject['histories'][number] {
  return history(id, entries.map(([year, end, drawn]) => ({
    year,
    ...(end === undefined ? {} : { end }),
    features: drawn === null ? [] : [withName(drawn.feature, NAMES[id] ?? id)],
    vertices: drawn === null ? [] : [...drawn.vertices],
  })));
}
const agg = (id: string): Drawn => ({ feature: aggregate(id), vertices: [] });
const tile = (id: string, column: number, parent?: string): Drawn => leafTile(id, column * 10, 0, 10, 10, parent);
const project = (...histories: DomainProject['histories']): DomainProject => ({ ...buildEmptyProject(), histories });

const kingdom = [rec('K', [500, undefined, agg('K')]), rec('k', [500, undefined, tile('k', 0, 'K')])] as const;
/** 連合は、1200 年に終わる東州と、1500 年に始まる新州を持つ。`gap` が偽なら、東州は 1500 年まで続く。 */
const union = (gap = true) => project(
  ...kingdom,
  rec('U', [500, undefined, agg('U')]),
  rec('e', [500, gap ? 1200 : 1500, tile('e', 1, 'U')]),
  rec('n', [1500, undefined, tile('n', 2, 'U')]),
);

/** `marks` を 1000 年に結合する確認の画面を開く。 */
async function open(world: DomainProject, ...marks: readonly string[]): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world);
  if (app.has('repair-dialog')) await app.click('repair-apply');
  await app.moveTo(1000);
  await app.click('mode-view');
  for (const id of marks) await app.click(`ledger-mark-${id}`);
  await app.click('tool-edit.merge');
  await app.click('merge-confirm');
  expect(app.has('merge-options-dialog')).toBe(true);
  return app;
}
async function confirm(app: AppBench): Promise<DomainProject> {
  await app.click('merge-options-confirm');
  await waitFor(() => expect(app.has('merge-options-dialog')).toBe(false));
  return app.store.getState().domain;
}
/** その年に存在する地物の「名前<上位領域の名前」（並べ替え済み）。 */
function standing(root: DomainProject, year: number): string[] {
  const features = featuresAt(root, timePointYear(year));
  const nameOf = new Map(features.map((f) => [f.id, f.attributes.name] as const));
  return features
    .map((f) => `${f.attributes.name}<${(f.parentId === undefined ? undefined : nameOf.get(f.parentId)) ?? ''}`)
    .sort();
}
const inherited = (): string[] => screen.queryAllByTestId('merge-inherited-line').map((e) => e.textContent ?? '');

describe('B389: 途中で存在しない期間のある国を結合する確認の画面', () => {
  it('初めの選択は「元の地物として存在する」。1500 年に連合が新州を持って再び存在し、予告もそう言う', async () => {
    const before = union();
    const app = await open(before, 'K', 'U');
    expect(app.text('merge-absence-crossing')).toContain(
      '「連合」は1200年から存在しなくなり、1500年から再び存在します。その年からの扱いを選択してください。',
    );
    expect(screen.getByTestId('merge-absence-stop')).toBeChecked();
    expect(screen.getByTestId('merge-absence-carry')).not.toBeChecked();
    expect(inherited()).toContain(MERGE_OPTIONS_STRINGS.inheritedTargetReturns('連合', '1500年'));

    const opened = app.store.getState().domain;
    const after = await confirm(app);
    expect(standing(after, 1100)).toEqual(['本州<王国', '東州<王国', '王国<']);
    expect(standing(after, 1500)).toEqual(['新州<連合', '本州<王国', '王国<', '連合<'].sort());

    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(after))));
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('開き直せない');
    expect(projectsEqual(manifestToProject(parsed.manifest), after)).toBe(true);

    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(projectsEqual(app.store.getState().domain, opened)).toBe(true);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(projectsEqual(app.store.getState().domain, after)).toBe(true);
  });

  it('「結合後の地物に含める」を選ぶと、新州は結合した国の州になり、連合が再び存在するとは言わない', async () => {
    const app = await open(union(), 'K', 'U');
    await app.click('merge-absence-carry');
    expect(screen.getByTestId('merge-absence-carry')).toBeChecked();
    expect(inherited().join()).not.toContain('再び存在します');
    expect(standing(await confirm(app), 1500)).toEqual(['新州<王国', '本州<王国', '王国<']);
  });

  it('存在しない期間が無ければ、選択を出さない', async () => {
    const app = await open(union(false), 'K', 'U');
    expect(app.has('merge-absence-crossing')).toBe(false);
    expect(standing(await confirm(app), 1500)).toEqual(['新州<王国', '本州<王国', '王国<']);
  });

  it('［選び直す］で閉じて開き直すと、初めの選択に戻る', async () => {
    const app = await open(union(), 'K', 'U');
    await app.click('merge-absence-carry');
    await app.click('merge-options-cancel');
    await app.click('merge-confirm');
    expect(screen.getByTestId('merge-absence-stop')).toBeChecked();
  });

  it('重なりの解決をやめて開き直すと、前に選んだ扱いのまま', async () => {
    const c = tile('c', 2);
    const wide = leafTile('c', 15, 0, 15, 10);
    const app = await open(project(
      rec('F', [500, undefined, tile('F', 0)]),
      rec('U', [500, undefined, tile('U', 1)], [1100, undefined, agg('U')]),
      rec('e', [1100, 1200, tile('e', 1, 'U')]),
      rec('n', [1500, undefined, tile('n', 3, 'U')]),
      rec('c', [500, 1050, c], [1050, 1080, wide], [1080, undefined, c]),
    ), 'F', 'U');
    await app.click('merge-absence-carry');
    await app.click('merge-options-confirm');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    await app.key('Escape');
    expect(app.has('conflict-dialog')).toBe(false);
    await app.click('merge-confirm');
    expect(screen.getByTestId('merge-absence-carry')).toBeChecked();
  });
});

describe('B558: 国と 1 枚の面の結合で、面が形を失って再び存在するとき', () => {
  const world = (): DomainProject => project(
    ...kingdom,
    rec('L', [500, undefined, tile('L', 1)], [1200, undefined, null], [1500, undefined, tile('L', 1)]),
  );
  it.each([
    ['merge-absence-stop', '島<'],
    ['merge-absence-carry', '島<王国'],
  ])('%s を選ぶと、1500 年は %s', async (choice, island) => {
    const app = await open(world(), 'K', 'L');
    expect(app.text('merge-absence-crossing')).toContain('「島」は1200年から存在しなくなり、1500年から再び存在します。');
    expect(screen.getByTestId('merge-absence-stop')).toBeChecked();
    await app.click(choice);
    expect(inherited().some((line) => line.includes('「島」は1500年の記録から再び存在します'))).toBe(choice === 'merge-absence-stop');
    expect(standing(await confirm(app), 1500)).toContain(island);
  });
});

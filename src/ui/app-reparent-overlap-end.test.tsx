// B1069: 所属変更が重なりの解決で止まるときも、残す地物の選び方で変わらない終わる年は、確認の画面に表示する。実際の App で
// 予告を読み、どちらの地物を残しても、確定した記録と合うことを確かめる。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setEndWithChildren } from '../domain/anchor-series';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { withParentId } from '../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { REPARENT_STRINGS } from './reparent/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => {
  vi.restoreAllMocks();
});

const CAL = getCalendar('gregorian');
type History = DomainProject['histories'][number];
type Tile = ReturnType<typeof leafTile>;

/** 面の記録。`shapes` は、年ごとの形。 */
const leaf = (name: string, parent: string | undefined, shapes: readonly (readonly [year: number, tile: Tile, end?: number])[]): History =>
  history(String(shapes[0]![1].feature.id), shapes.map(([year, tile, end]) => ({
    year,
    ...(end === undefined ? {} : { end }),
    features: [withName(withParentId(tile.feature, parent === undefined ? undefined : fid(parent)), name)],
    vertices: tile.vertices,
  })));
/** 集約地物の記録。`end` を渡すと、その年に下位領域ごと終わる。 */
const group = (id: string, name: string, parent?: string, end?: number): History => {
  const made = history(id, [{
    year: 1000, ...(end === undefined ? {} : { end }), features: [withName(aggregate(id, parent), name)], vertices: [],
  }]);
  return end === undefined ? made : { ...made, series: setEndWithChildren(made.series, timePointYear(end), true, CAL) };
};

const X = leafTile('x', 0, 0, 10, 10);
/** 1500 年に下位領域ごと終わる連合の「甲」と、2000 年に下位領域ごと終わる「国」。 */
const BASE = [
  leaf('甲州', 'k', [[1000, X]]),
  group('k', '甲', 'g'),
  group('g', '連合', undefined, 1500),
  leaf('丙', 'p', [[1000, leafTile('c', 40, 0, 10, 10)]]),
  group('p', '国', undefined, 2000),
];
const OVER_ALL = leafTile('o', 0, 0, 10, 10);
const OVER_EAST = leafTile('o', 5, -5, 10, 20);

const GOES_ON = '「甲」は、確定すると、1500年以降も存在し続けます。';
const ENDS = '「甲」は、2000年から再び存在しなくなります。';

/** 1200 年に `marks` を「国」へ移す確認の画面を開き、試しの済んだ予告の行を返す。 */
async function preview(histories: readonly History[], marks: readonly string[]): Promise<{ app: AppBench; lines: string[] }> {
  const app = await mountApp(latestStore, { ...buildEmptyProject(), histories: [...histories] });
  await app.moveTo(1200);
  await app.click('mode-view');
  if (app.has('ledger-expand-g')) await app.click('ledger-expand-g');
  for (const id of marks) await app.click(`ledger-mark-${id}`);
  await app.click('tool-edit.reparent');
  await app.click('reparent-confirm');
  await app.click('reparent-parent-existing-pick-item-p');
  await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  return { app, lines: Array.from(screen.getByTestId('reparent-preview').querySelectorAll('li'), (e) => e.textContent ?? '') };
}

/** 重なりの解決で `keep` を残して確定し、地物の存在する期間（年）を引く関数を返す。 */
async function resolveKeeping(app: AppBench, keep: string): Promise<(id: string) => (readonly [number, number | null])[]> {
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
  act(() => {
    fireEvent.click(document.querySelector(`[data-testid="conflict-dialog"] [data-testid^="policy-"][data-testid$="-${keep}"]`)!);
  });
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-rejection')).toBe(false));
  const index = existenceIndexOf(app.store.getState().domain.histories, CAL);
  return (id) => existenceIntervals(index, fid(id)).map((iv) => [iv.start.year, iv.end?.year ?? null] as const);
}

const endLines = (lines: readonly string[]): string[] => lines.filter((line) => /年(から再び存在しなくなります|で終了します|以降も存在し続けます)/.test(line));

describe('B1069: 重なりの解決に進む所属変更の確認に、終わる年を表示する', () => {
  it.each([
    { label: '一部だけ重なる', others: [leaf('外', undefined, [[1600, OVER_EAST]])] },
    { label: '重ならない下位領域がほかにある', others: [
      leaf('外', undefined, [[1600, OVER_ALL]]), leaf('乙州', 'k', [[1000, leafTile('y', 20, 0, 10, 10)]]),
    ] },
  ])('どちらを残しても移した国が移動先と同じ年に終わるなら、表示する: $label', async ({ others }) => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([...BASE, ...others], ['k']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([GOES_ON, ENDS]);
      expect((await resolveKeeping(app, keep))('k')).toEqual([[1000, 2000]]);
      cleanup();
    }
  });

  it.each([1500, 1600])('途中の年だけ全部覆われるなら、続けて存在するとは言わず、終わる年は表示する: %i 年から', async (from) => {
    for (const [keep, periods] of [['x', [[1000, 2000]]], ['o', [[1000, from], [1700, 2000]]]] as const) {
      const { app, lines } = await preview([...BASE, leaf('外', undefined, [[from, OVER_ALL, 1700]])], ['k']);
      expect(endLines(lines)).toEqual([ENDS]);
      expect((await resolveKeeping(app, keep))('k')).toEqual(periods);
      cleanup();
    }
  });

  it.each([
    { label: '全部覆われる', shapes: [[1600, OVER_ALL]], endsAt: 1600 },
    // どちらの年の形にも覆われない所があるが、1600 年に削った角が相手の頂点に付いて動き、1750 年に全部覆われる。
    {
      label: '相手の形が途中で変わる',
      shapes: [[1600, leafTile('o', 5, 5, 10, 5)], [1750, leafTile('o', 0, 0, 10, 7.5)]],
      endsAt: 1750,
    },
  ] as const)('残す地物によって終わる年が変わりうるなら、表示しない: $label', async ({ shapes, endsAt }) => {
    for (const [keep, end] of [['x', 2000], ['o', endsAt]] as const) {
      const { app, lines } = await preview([...BASE, leaf('外', undefined, shapes)], ['k']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([]);
      expect((await resolveKeeping(app, keep))('k')[0]).toEqual([1000, end]);
      cleanup();
    }
  });

  it('重ならない地物を一緒に移すなら、その地物の終わる年は表示する', async () => {
    const { app, lines } = await preview([
      ...BASE, leaf('外', undefined, [[1600, OVER_ALL]]), leaf('丁', undefined, [[1000, leafTile('d', 20, 0, 10, 10)]]),
    ], ['k', 'd']);
    expect(endLines(lines)).toEqual(['下位領域 1 件（丁）は、2000年で終了します']);
    const periods = await resolveKeeping(app, 'o');
    expect(periods('d')).toEqual([[1000, 2000]]);
    expect(periods('k')).toEqual([[1000, 1600]]);
  });
});

it('B1076: 残した面が移動先の国より新しい年に終わっても、削った州は、国が終わった後の年に現れない', async () => {
  const { app } = await preview([...BASE, leaf('外', undefined, [[1600, OVER_ALL, 2100]])], ['k']);
  const periods = await resolveKeeping(app, 'o');
  expect([periods('x'), periods('k'), periods('p')]).toEqual([[[1000, 1600]], [[1000, 1600]], [[1000, 2000]]]);
});

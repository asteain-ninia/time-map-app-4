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
const MAY_CHANGE = '残す地物の選び方によって、終わる年が変わることがあります。';
const expectMayChange = (lines: readonly string[], show: boolean): void => {
  expect(lines.filter((line) => line === MAY_CHANGE)).toHaveLength(show ? 1 : 0);
};

/** 1200 年に `marks` を「国」へ移す確認の画面を開き、試しの済んだ予告の行を返す。 */
async function preview(histories: readonly History[], marks: readonly string[]): Promise<{ app: AppBench; lines: string[] }> {
  const app = await mountApp(latestStore, { ...buildEmptyProject(), histories: [...histories] });
  await app.moveTo(1200);
  await app.click('mode-view');
  if (app.has('ledger-expand-g')) await app.click('ledger-expand-g');
  if (marks.includes('x') && app.has('ledger-expand-k')) await app.click('ledger-expand-k');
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
    { label: '一部だけ重なる', others: [leaf('外', undefined, [[1600, OVER_EAST]])], childMayEnd: false },
    { label: '重ならない下位領域がほかにある', others: [
      leaf('外', undefined, [[1600, OVER_ALL]]), leaf('乙州', 'k', [[1000, leafTile('y', 20, 0, 10, 10)]]),
    ], childMayEnd: true },
  ])('どちらを残しても移した国が移動先と同じ年に終わるなら、表示する: $label', async ({ others, childMayEnd }) => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([...BASE, ...others], ['k']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([GOES_ON, ENDS]);
      // 国の終わりは同じでも、その下の甲州だけが終わる年は変わり得る（第322）。
      expectMayChange(lines, childMayEnd);
      const periods = await resolveKeeping(app, keep);
      expect(periods('k')).toEqual([[1000, 2000]]);
      expect(periods('x')).toEqual([[1000, childMayEnd && keep === 'o' ? 1600 : 2000]]);
      cleanup();
    }
  });

  it.each([1500, 1600])('途中の年だけ全部覆われるなら、続けて存在するとは言わず、終わる年は表示する: %i 年から', async (from) => {
    for (const [keep, periods] of [['x', [[1000, 2000]]], ['o', [[1000, from], [1700, 2000]]]] as const) {
      const { app, lines } = await preview([...BASE, leaf('外', undefined, [[from, OVER_ALL, 1700]])], ['k']);
      expect(endLines(lines)).toEqual([ENDS]);
      expectMayChange(lines, true);
      const actual = await resolveKeeping(app, keep);
      expect(actual('k')).toEqual(periods);
      expect(actual('x')).toEqual(periods);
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
  ] as const)('残す地物によって終わる年が変わりうるなら、年を断定せず可能性を知らせる: $label', async ({ shapes, endsAt }) => {
    for (const [keep, end] of [['x', 2000], ['o', endsAt]] as const) {
      const { app, lines } = await preview([...BASE, leaf('外', undefined, shapes)], ['k']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([]);
      expectMayChange(lines, true);
      expect((await resolveKeeping(app, keep))('k')[0]).toEqual([1000, end]);
      cleanup();
    }
  });

  it('一つの行が甲州を外から全面被覆するなら、二つの確定に異なる終わりがある', async () => {
    const cover = leafTile('o', -2, -1, 14, 12);
    for (const [keep, end] of [['x', 2000], ['o', 1625]] as const) {
      const { app, lines } = await preview([...BASE, leaf('外', undefined, [[1625, cover]])], ['k']);
      expect(endLines(lines)).toEqual([]);
      expectMayChange(lines, true);
      expect((await resolveKeeping(app, keep))('k')).toEqual([[1000, end]]);
      cleanup();
    }
  });

  it('二つの行の残す側が合わせて甲州を覆う場合も、選び方で終わりが異なる', async () => {
    const left = leafTile('left', 0, 0, 5, 10);
    const right = leafTile('right', 5, 0, 5, 10, undefined, [left]);
    for (const keepX of [true, false]) {
      const { app, lines } = await preview([...BASE, leaf('左', undefined, [[1600, left]]), leaf('右', undefined, [[1700, right]])], ['k']);
      expect(endLines(lines)).toEqual([]);
      expectMayChange(lines, true);
      await app.click('reparent-options-confirm');
      await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
      const inputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')];
      expect(new Set(inputs.map((input) => input.name)).size).toBe(2);
      act(() => {
        for (const input of inputs) if ((input.dataset.testid?.endsWith('-x') ?? false) === keepX) fireEvent.click(input);
      });
      await app.click('conflict-apply');
      await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-rejection')).toBe(false));
      const index = existenceIndexOf(app.store.getState().domain.histories, CAL);
      expect(existenceIntervals(index, fid('k')).map((iv) => [iv.start.year, iv.end?.year ?? null])).toEqual([[1000, keepX ? 2000 : 1700]]);
      cleanup();
    }
  });

  it('相手の形が途中で変わり、年を言い切れないが実際にはどちらでも同じ年に終わる', async () => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([...BASE, leaf('外', undefined, [[1600, OVER_EAST], [1750, leafTile('o', 6, -5, 10, 20)]])], ['k']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([]);
      // 結果を断定せず、既存の確認では終わりを言えない理由を知らせる。
      expectMayChange(lines, true);
      expect((await resolveKeeping(app, keep))('k')).toEqual([[1000, 2000]]);
      cleanup();
    }
  });

  // 1600 年に甲州が消えていて、そこへ丁が移動する。所属変更で甲州が復活するまでは重ならない材料。
  const laterOverlap = leaf('丁', undefined, [[1000, leafTile('d', 20, 0, 10, 10)], [1600, leafTile('d', 0, 0, 10, 10)]]);

  it('もともと終わる年を持たない末端地物を移すと、その終わりが保証できない場合にも知らせる', async () => {
    for (const [keep, end] of [['d', 2000], ['x', 1600]] as const) {
      const { app, lines } = await preview([...BASE, laterOverlap], ['x', 'd']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([]);
      expectMayChange(lines, true);
      expect((await resolveKeeping(app, keep))('d')).toEqual([[1000, end]]);
      cleanup();
    }
  });

  it('終わる年は同じでも、戻る年を保証できず終了の行を省くときは可能性を知らせる', async () => {
    const p = history('p', [
      { year: 1000, end: 2000, features: [withName(aggregate('p'), '国')], vertices: [] },
      { year: 2200, features: [withName(aggregate('p'), '国')], vertices: [] },
    ]);
    const returning = { ...p, series: setEndWithChildren(p.series, timePointYear(2000), true, CAL) };
    const histories = [
      ...BASE.filter((h) => h.featureId !== fid('p')), returning,
      leaf('丁', undefined, [[1000, leafTile('d', 20, 0, 10, 10)], [2200, leafTile('d', 0, 0, 10, 10)]]),
    ];
    for (const keep of ['d', 'x']) {
      const { app, lines } = await preview(histories, ['x', 'd']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([]);
      expectMayChange(lines, true);
      const periods = await resolveKeeping(app, keep);
      expect(periods('d')).toEqual(keep === 'd' ? [[1000, 2000], [2200, null]] : [[1000, 2000]]);
      cleanup();
    }
  });

  it('終わる年の予告を省く地物が複数いても、可能性の知らせは1行だけ', async () => {
    const { app, lines } = await preview([...BASE, laterOverlap], ['k', 'd']);
    expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
    expect(endLines(lines)).toEqual([]);
    expectMayChange(lines, true);
    const periods = await resolveKeeping(app, 'x');
    expect(periods('k')).toEqual([[1000, 2000]]);
    expect(periods('d')).toEqual([[1000, 1600]]);
  });

  it('甲州だけが一部重なるなら、無関係な丁も確定する年を出し、可能性の知らせは出さない', async () => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([
        ...BASE, leaf('丁', undefined, [[1000, leafTile('d', 20, 0, 10, 10)]]),
        leaf('外', undefined, [[1600, OVER_EAST]]),
      ], ['k', 'd']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([GOES_ON, ENDS, '下位領域 1 件（丁）は、2000年で終了します']);
      expectMayChange(lines, false);
      const periods = await resolveKeeping(app, keep);
      expect(periods('k')).toEqual([[1000, 2000]]);
      expect(periods('d')).toEqual([[1000, 2000]]);
      cleanup();
    }
  });

  it('重なりの解決に進まない移動では、可能性ではなく終わる年を表示する', async () => {
    const { app, lines } = await preview(BASE, ['k']);
    expect(lines).not.toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
    expect(lines).toContain(ENDS);
    expectMayChange(lines, false);
    await app.click('reparent-options-confirm');
    expect(app.has('conflict-dialog')).toBe(false);
    const index = existenceIndexOf(app.store.getState().domain.histories, CAL);
    expect(existenceIntervals(index, fid('k')).map((iv) => [iv.start.year, iv.end?.year ?? null])).toEqual([[1000, 2000]]);
  });

  it('重ならない地物を一緒に移すなら、その地物の終わる年は表示する', async () => {
    const { app, lines } = await preview([
      ...BASE, leaf('外', undefined, [[1600, OVER_ALL]]), leaf('丁', undefined, [[1000, leafTile('d', 20, 0, 10, 10)]]),
    ], ['k', 'd']);
    expect(endLines(lines)).toEqual(['下位領域 1 件（丁）は、2000年で終了します']);
    expectMayChange(lines, true);
    const periods = await resolveKeeping(app, 'o');
    expect(periods('d')).toEqual([[1000, 2000]]);
    expect(periods('k')).toEqual([[1000, 1600]]);
  });
});

describe('B1069: 移動先に終わる年がない場合', () => {
  // 1500 年に下位領域ごと終わる連合から「甲」を離し、終わりのない国へ移す。
  const forever = [...BASE.filter((h) => h.featureId !== fid('p')), group('p', '国')];

  it.each([
    { label: '全面を覆う相手を残すと終了する', others: [leaf('外', undefined, [[1600, OVER_ALL]])], end: 1600, childEnd: 1600, warning: true },
    { label: '一部だけ重なる', others: [leaf('外', undefined, [[1600, OVER_EAST]])], end: null, childEnd: null, warning: false },
    { label: 'ほかの州が残る', others: [
      leaf('外', undefined, [[1600, OVER_ALL]]), leaf('乙州', 'k', [[1000, leafTile('y', 20, 0, 10, 10)]]),
    ], end: null, childEnd: 1600, warning: true },
  ])('$label', async ({ others, end, childEnd, warning }) => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([...forever, ...others], ['k']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([]);
      expectMayChange(lines, warning);
      const periods = await resolveKeeping(app, keep);
      expect(periods('k')).toEqual([[1000, keep === 'x' ? null : end]]);
      expect(periods('x')).toEqual([[1000, keep === 'x' ? null : childEnd]]);
      expect(periods('p')).toEqual([[1000, null]]);
      cleanup();
    }
  });

  it('途中だけ全面を覆うと一度終わって戻る選び方もあるため、可能性を知らせる', async () => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([...forever, leaf('外', undefined, [[1600, OVER_ALL, 1700]])], ['k']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      expect(endLines(lines)).toEqual([]);
      expectMayChange(lines, true);
      const periods = await resolveKeeping(app, keep);
      expect(periods('k')).toEqual(keep === 'x' ? [[1000, null]] : [[1000, 1600], [1700, null]]);
      cleanup();
    }
  });

  it('重なり中に最後の別の州が終わる年も見落とさない', async () => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([
        ...forever, leaf('外', undefined, [[1600, OVER_ALL]]),
        leaf('乙州', 'k', [[1000, leafTile('y', 20, 0, 10, 10), 1700]]),
      ], ['k']);
      expect(endLines(lines)).toEqual([]);
      expectMayChange(lines, true);
      const periods = await resolveKeeping(app, keep);
      expect(periods('k')).toEqual([[1000, keep === 'x' ? null : 1700]]);
      cleanup();
    }
  });

  it('別の年から始まる複数の重なりが合わせて州を覆う場合も知らせる', async () => {
    const left = leafTile('left', 0, 0, 5, 10);
    const right = leafTile('right', 5, 0, 5, 10, undefined, [left]);
    const { app, lines } = await preview([
      ...forever, leaf('左', undefined, [[1600, left]]), leaf('右', undefined, [[1700, right]]),
    ], ['k']);
    expect(endLines(lines)).toEqual([]);
    expectMayChange(lines, true);
    await app.click('reparent-options-confirm');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    const inputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')];
    expect(new Set(inputs.map(input => input.name)).size).toBe(2);
    act(() => {
      for (const input of inputs) if (!input.dataset.testid?.endsWith('-x')) fireEvent.click(input);
    });
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-rejection')).toBe(false));
    const index = existenceIndexOf(app.store.getState().domain.histories, CAL);
    expect(existenceIntervals(index, fid('k')).map(iv => [iv.start.year, iv.end?.year ?? null])).toEqual([[1000, 1700]]);
  });

  it('解決が要らなければ、終わらず続けて存在すると知らせる', async () => {
    const { app, lines } = await preview(forever, ['k']);
    expect(lines).not.toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
    expect(endLines(lines)).toEqual([GOES_ON]);
    expectMayChange(lines, false);
    await app.click('reparent-options-confirm');
    expect(app.has('conflict-dialog')).toBe(false);
    const index = existenceIndexOf(app.store.getState().domain.histories, CAL);
    expect(existenceIntervals(index, fid('k')).map(iv => [iv.start.year, iv.end?.year ?? null])).toEqual([[1000, null]]);
  });
});

it('B1076: 残した面が移動先の国より新しい年に終わっても、削った州は、国が終わった後の年に現れない', async () => {
  const { app } = await preview([...BASE, leaf('外', undefined, [[1600, OVER_ALL, 2100]])], ['k']);
  const periods = await resolveKeeping(app, 'o');
  expect([periods('x'), periods('k'), periods('p')]).toEqual([[[1000, 1600]], [[1000, 1600]], [[1000, 2000]]]);
});

describe('第322: 移した末端地物の終わる年も知らせる（B1069）', () => {
  const forever = [...BASE.filter((h) => h.featureId !== fid('p')), group('p', '国')];

  it('移した甲州そのものが、残す側によって終わる年が異なる', async () => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([...forever, leaf('外', undefined, [[1600, OVER_ALL]])], ['x']);
      expect(lines).toContain(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
      const periods = await resolveKeeping(app, keep);
      expect(periods('x')).toEqual([[1000, keep === 'x' ? null : 1600]]);
      expectMayChange(lines, true);
      cleanup();
    }
  });

  it('甲に乙州が残るなら甲の終わりは同じでも、甲州だけの終わる年が異なる', async () => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([
        ...forever, leaf('乙州', 'k', [[1000, leafTile('y', 20, 0, 10, 10)]]),
        leaf('外', undefined, [[1600, OVER_ALL]]),
      ], ['k']);
      const periods = await resolveKeeping(app, keep);
      expect(periods('k')).toEqual([[1000, null]]);
      expect(periods('x')).toEqual([[1000, keep === 'x' ? null : 1600]]);
      expect(periods('y')).toEqual([[1000, null]]);
      expectMayChange(lines, true);
      cleanup();
    }
  });

  it('一緒に移す丁の終わりが1600年か1700年かに変わる', async () => {
    const d = leaf('丁', undefined, [[1000, leafTile('d', 20, 0, 10, 10)], [1600, leafTile('d', 0, 0, 10, 10), 1700]]);
    for (const keep of ['x', 'd']) {
      const { app, lines } = await preview([...forever, d], ['x', 'd']);
      const periods = await resolveKeeping(app, keep);
      expect(periods('d')).toEqual([[1000, keep === 'x' ? 1600 : 1700]]);
      expectMayChange(lines, true);
      cleanup();
    }
  });

  it('移した甲州と相手が一部だけ重なるなら、どちらを残しても終わらず知らせは出さない', async () => {
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([...forever, leaf('外', undefined, [[1600, OVER_EAST]])], ['x']);
      const periods = await resolveKeeping(app, keep);
      expect(periods('x')).toEqual([[1000, null]]);
      expectMayChange(lines, false);
      cleanup();
    }
  });

  it('移していない外の面だけが全部覆われるなら、甲州の終わりは変わらず知らせは出さない', async () => {
    const inner = leafTile('o', 2, 2, 4, 4);
    for (const keep of ['x', 'o']) {
      const { app, lines } = await preview([...forever, leaf('外', undefined, [[1600, inner]])], ['x']);
      const periods = await resolveKeeping(app, keep);
      expect(periods('x')).toEqual([[1000, null]]);
      expect(periods('o')).toEqual(keep === 'x' ? [] : [[1600, null]]);
      expectMayChange(lines, false);
      cleanup();
    }
  });

});

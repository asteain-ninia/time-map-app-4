// B538: 歴史の錨の行を選んでいても、同じ年の中の月日の移動で効く記録が替わるなら、捨てる前に聞く。
// App を丸ごと描いて、錨の一覧・現在時点・右サイドバーを画面と同じ配線で見る。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import type { AnchorEntry } from '../domain/anchor-series';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject, FeatureHistory } from '../domain/persistence/index';
import { timePointYear, timePointYearMonth, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';
import { formatTimePoint } from './timeline/time-display';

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

const TYPED = '入力中の名前';
const JULY_1 = timePointYearMonthDay(1200, 7, 1);
const JULY_15 = timePointYearMonthDay(1200, 7, 15);

/** a は 1000 年から「旧名」、1200 年 7 月 15 日から「新名」。 */
function renamedInJuly(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  const recorded = history('a', [
    { year: 1000, features: [withName(a.feature, '旧名')], vertices: a.vertices },
    { year: 1200, features: [withName(a.feature, '新名')], vertices: a.vertices },
  ]);
  const entries = recorded.series.entries.map((entry, i) => (i === 1 ? { ...entry, start: JULY_15 } : entry));
  return { ...buildEmptyProject(), histories: [{ ...recorded, series: { entries } }] };
}

/**
 * 集約地物 a の下に集約地物 mid、その下に child がある。child が 1200 年 7 月 15 日に終わって mid の下位領域が
 * 無くなり、a も存在しなくなる。a の歴史の錨は 1 本のままで、その日には区切れない。
 */
function lastGrandchildEndsInJuly(): DomainProject {
  const child = leafTile('child', 0, 0, 10, 10, 'mid');
  const at = (h: FeatureHistory, change: (entry: AnchorEntry, i: number) => AnchorEntry): FeatureHistory => ({
    ...h,
    series: { entries: h.series.entries.map(change) },
  });
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, features: [withName(aggregate('a', ['mid']), '旧名')], vertices: [] }]),
      at(
        history('mid', [
          { year: 1000, features: [aggregate('mid', ['child'], 'a')], vertices: [] },
          { year: 1200, features: [aggregate('mid', [], 'a')], vertices: [] },
        ]),
        (entry, i) => (i === 1 ? { ...entry, start: JULY_15 } : entry),
      ),
      at(history('child', [{ year: 1000, features: [child.feature], vertices: child.vertices }]), (entry) => ({
        ...entry,
        end: JULY_15,
      })),
    ],
  };
}

async function moveTo(app: AppBench, time: TimePoint): Promise<void> {
  act(() => app.store.getState().setCurrentTime(time, TIME_CHANGE_SOURCE.NumericJump));
  await app.flush();
}

const nameInput = (): HTMLInputElement => screen.getByLabelText(PROPERTY_STRINGS.nameLabel);

/** a を選び（`row` なら 1000 年の歴史の錨の行も押し）、`time` へ移って名前を打つ。 */
async function typedAt(project: DomainProject, time: TimePoint, row = true): Promise<AppBench> {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    project,
  );
  await app.moveTo(1000);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  if (row) await app.click('anchor-row-anchor-a-0');
  await moveTo(app, time);
  act(() => {
    fireEvent.change(nameInput(), { target: { value: TYPED } });
  });
  return app;
}

describe('B538: 歴史の錨の行を選んだ後の、同じ年の中の移動', () => {
  it.each([
    ['1200 年から 7 月 15 日へ', timePointYear(1200), JULY_15, '新名'],
    ['7 月 15 日から 7 月 1 日へ', JULY_15, JULY_1, '旧名'],
  ])('%s移ると、入力を捨てる前に聞く', async (_label, from, to, confirmed) => {
    const app = await typedAt(renamedInJuly(), from);
    await moveTo(app, to);
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    expect(nameInput()).toHaveValue(TYPED);

    // 戻れば続きが打て、もう一度移って捨てれば移った先の名前になる。
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime).toEqual(from);
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect(nameInput()).toHaveValue(TYPED);

    await moveTo(app, to);
    await app.click('draft-discard-confirm-confirm');
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect(nameInput()).toHaveValue(confirmed);
  });

  it.each([true, false])('歴史の錨は同じでも、集約地物が存在しなくなる月日へ移るなら聞く（行を選ぶ: %s）', async (row) => {
    const app = await typedAt(lastGrandchildEndsInJuly(), JULY_1, row);
    await moveTo(app, JULY_15);
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime).toEqual(JULY_1);
    expect(nameInput()).toHaveValue(TYPED);
  });

  it('効いている歴史の錨が替わらない移動では、聞かずに入力を残し、保存先は移った先の時点になる', async () => {
    const app = await typedAt(renamedInJuly(), JULY_1);
    expect(screen.getByTestId('save-button')).toHaveTextContent('1200年7月1日に錨を作成して保存');
    await moveTo(app, timePointYear(1200));
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect(nameInput()).toHaveValue(TYPED);
    expect(screen.getByTestId('save-button')).toHaveTextContent('1200年に錨を作成して保存');
  });

  it('年の頭へ戻ると効いている歴史の錨が替わるときは、聞く', async () => {
    const app = await typedAt(renamedInJuly(), timePointYearMonthDay(1200, 7, 20));
    await moveTo(app, timePointYear(1200));
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    expect(nameInput()).toHaveValue(TYPED);
  });

  it('行を選んだまま保存して歴史の錨が増えても、保存した内容について聞かない', async () => {
    const app = await typedAt(renamedInJuly(), timePointYear(1100));
    await app.click('save-button');
    const saved = app.store.getState().domain.histories.find((h) => h.featureId === fid('a'));
    expect(saved?.series.entries).toHaveLength(3);
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect(nameInput()).toHaveValue(TYPED);
  });
});

describe('同じ歴史の錨の中で月日を動かしてから入力したときの、［元の場所に戻る］', () => {
  const FEBRUARY = timePointYearMonth(1100, 2);

  /** a を 1100 年で選び、`stops` の順に移ってから名前を打つ。 */
  async function typedAfter(stops: readonly TimePoint[], row = false): Promise<AppBench> {
    const project = renamedInJuly();
    const a = leafTile('a', 0, 0, 10, 10);
    const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
      ...project,
      histories: [
        ...project.histories,
        history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      ],
    });
    await app.moveTo(1100);
    await app.click('mode-view');
    await app.click('feature-list-item-a');
    if (row) await app.click('anchor-row-anchor-a-0');
    for (const stop of stops) await moveTo(app, stop);
    act(() => {
      fireEvent.change(nameInput(), { target: { value: TYPED } });
    });
    return app;
  }

  it.each([
    ['2 月へ移ってから', [FEBRUARY], false],
    ['行を選び、2 月へ移ってから', [timePointYear(1100), FEBRUARY], true],
    ['3 月 5 日と 2 月へ移ってから', [timePointYearMonthDay(1100, 3, 5), FEBRUARY], false],
    ['2 月へ移り、年の頭へ戻ってから', [FEBRUARY, timePointYear(1100)], false],
  ] as const)('%s入力すると、その時点を言い、そこへ戻って保存できる', async (_label, stops, row) => {
    const at = stops.at(-1)!;
    const app = await typedAfter(stops, row);
    await app.click('feature-list-item-b');
    expect(app.text('draft-discard-confirm')).toContain(PROPERTY_STRINGS.draftOrigin('旧名', formatTimePoint(at)));

    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime).toEqual(at);
    expect(app.store.getState().activeFeature).toBe(fid('a'));
    expect(nameInput()).toHaveValue(TYPED);

    await app.click('save-button');
    const saved = app.store.getState().domain.histories.find((h) => h.featureId === fid('a'))!;
    expect(saved.series.entries[1]!.start).toEqual(at);
  });

  it('入力を始めた後に同じ歴史の錨の中で動いても、入力を始めた時点へ戻る', async () => {
    const app = await typedAfter([FEBRUARY]);
    await moveTo(app, timePointYearMonth(1100, 5));
    expect(nameInput()).toHaveValue(TYPED);
    await app.click('feature-list-item-b');
    expect(app.text('draft-discard-confirm')).toContain('1100年2月');
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime).toEqual(FEBRUARY);
    expect(nameInput()).toHaveValue(TYPED);
  });
});

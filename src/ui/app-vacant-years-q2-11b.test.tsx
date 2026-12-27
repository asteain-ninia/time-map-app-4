// 問 2 の段 Q2-11b: 下位領域が全部終わった上位領域の、右サイドバーと時間軸の見せ方（所有者の答え 2026-12-11。
// `docs/ui-redesign/README.md` の「欄は空のまま」の行）。
//
// 記録は手で組まず、App を丸ごと描いて画面の操作（［○年で終了する］と終了年の欄）で作る。上位領域の
// 歴史の錨の本数・id は期待に書かない。

import { act, cleanup, fireEvent, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND } from '../domain/feature';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { normalize } from '../domain/time/normalized';
import { timePointYear } from '../domain/time/time-point';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';
import { viewFromTimePoints } from './time/timebar';
import { useAnchorLane } from './timeline/useAnchorLane';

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

const calendar = getCalendar('gregorian');
const y = timePointYear;
const day = (year: number): number => normalize(y(year), calendar) as number;
const FEDERATION = fid('N');

/** 州 A・州 B と、その上位領域の連邦 N。どれも `year` 年から続く。 */
function federation(year: number): DomainProject {
  const a = leafTile('A', 0, 0, 8, 8, 'N');
  const b = leafTile('B', 8, 0, 8, 8, 'N');
  return {
    ...buildEmptyProject(),
    histories: [
      history('A', [{ year, features: [withName(a.feature, '州 A')], vertices: a.vertices }]),
      history('B', [{ year, features: [withName(b.feature, '州 B')], vertices: b.vertices }]),
      history('N', [{ year, features: [withName(aggregate('N'), '連邦')], vertices: [] }]),
    ],
  };
}

async function openForEdit(project: DomainProject): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  act(() => app.store.getState().setMode('edit'));
  await app.flush();
  return app;
}

async function select(app: AppBench, id: string): Promise<void> {
  act(() => app.store.getState().setActiveFeature(fid(id)));
  await app.flush();
}

/** 1500 年で、州を順に［1500年で終了する］。 */
async function endStates(app: AppBench, ids: readonly string[]): Promise<void> {
  await app.moveTo(1500);
  for (const id of ids) {
    await select(app, id);
    await app.click('end-here');
    if (app.has('end-here-impact-confirm')) await app.click('end-here-impact-confirm');
  }
}

/** 時間軸に渡る帯と印（帯は canvas に描くので、画面と同じ hook から読む）。 */
function railOf(app: AppBench) {
  const view = viewFromTimePoints(y(0), y(10000), 1000, calendar);
  const { result, unmount } = renderHook(() =>
    useAnchorLane(app.store, view, calendar, y(0), () => app.store.getState().domain),
  );
  const { source, onlyOrigin } = result.current;
  unmount();
  return {
    bands: source.runs.map((r) => [r.startDay, r.endDay]),
    marks: [...source.starts],
    onlyOrigin,
  };
}

/** 編集している歴史の錨の、終了の欄の部品。 */
function endField(part: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[data-testid^="anchor-interval-end-"]')].find((el) =>
    el.dataset['testid']?.endsWith(part),
  );
  if (found === undefined) throw new Error(`終了の欄に ${part} が無い`);
  return found;
}

describe('下位領域が全部終わった上位領域の見せ方（問 2 の段 Q2-11b）', () => {
  it('1 件目の終了で、自動配色が 2 件目に同じ年の歴史の錨を作っても、2 件目を同じ年に終了できる（B971）', async () => {
    const app = await openForEdit(federation(1000));
    const yearsOfB = () => app.store.getState().domain.histories.find((h) => h.featureId === fid('B'))!
      .series.entries.map((e) => [e.start.year, e.end?.year ?? null]);
    await endStates(app, ['A']);
    expect(yearsOfB()).toEqual([[1000, null], [1500, null]]);
    await endStates(app, ['B']);
    expect(yearsOfB()).toEqual([[1000, 1500]]);
  });

  it('存続期間の行は読み取った年、終了年の欄は空のまま。時間軸の帯は存在しない年を切り、歴史の錨の印は残る', async () => {
    const app = await openForEdit(federation(1000));
    await endStates(app, ['A', 'B']);

    await app.moveTo(1400);
    await select(app, 'N');
    expect(app.text('existence-value')).toBe('1000年 → 1500年');
    expect(endField('-year')).toHaveValue(null);
    expect(endField('-open')).toHaveTextContent(PROPERTY_STRINGS.openEndLabel);

    const recorded = app.store
      .getState()
      .domain.histories.find((h) => h.featureId === FEDERATION)!
      .series.entries;
    const rail = railOf(app);
    expect(rail.bands).toEqual([[day(1000), day(1500)]]);
    expect(rail.marks).toEqual(recorded.map((e) => normalize(e.start, calendar) as number));

    // 存在しない年でも、終了年の欄は空のまま。
    await app.moveTo(1600);
    expect(app.text('end-here-state')).toBe(
      PROPERTY_STRINGS.derivedEndedState(PROPERTY_STRINGS.derivedAbsenceCause('no-children', false), '1500年'),
    );
    expect(endField('-year')).toHaveValue(null);
  });

  it('下位領域が 1 つ残っていれば、存続期間の行も帯も続く', async () => {
    const app = await openForEdit(federation(1000));
    await endStates(app, ['A']);
    await app.moveTo(1400);
    await select(app, 'N');
    expect(app.text('existence-value')).toBe('1000年 → 継続中');
    expect(railOf(app).bands).toEqual([[day(1000), null]]);
  });

  it('存在しない年で終了年に 1800 年を入力すると、1500〜1800 年は 1 枚の面として続き、行と帯も 1800 年までになる', async () => {
    const app = await openForEdit(federation(1000));
    await endStates(app, ['A', 'B']);
    await app.moveTo(1600);
    await select(app, 'N');
    act(() => {
      fireEvent.click(endField('-specify'));
    });
    act(() => {
      fireEvent.change(endField('-year'), { target: { value: '1800' } });
    });
    await app.click('save-button');

    const root = app.store.getState().domain;
    expect(featureByIdAt(root, y(1400), FEDERATION)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(featureByIdAt(root, y(1600), FEDERATION)?.kind).toBe(FEATURE_KIND.Leaf);
    expect(featureByIdAt(root, y(1900), FEDERATION)).toBeUndefined();
    expect(app.text('existence-value')).toBe('1000年 → 1800年');
    expect(railOf(app).bands).toEqual([[day(1000), day(1800)]]);
    expect(screen.getByTestId('statusbar-result')).toHaveTextContent(
      PROPERTY_STRINGS.intervalLeafPeriodPreceding('1500年', '1800年'),
    );
  });

  it('存在する年（1400 年）で選んで終了年に 1800 年を入力しても、1500〜1800 年は 1 枚の面として続く', async () => {
    const app = await openForEdit(federation(1000));
    await endStates(app, ['A', 'B']);
    await app.moveTo(1400);
    await select(app, 'N');
    act(() => {
      fireEvent.click(endField('-specify'));
    });
    act(() => {
      fireEvent.change(endField('-year'), { target: { value: '1800' } });
    });
    await app.click('save-button');

    const root = app.store.getState().domain;
    expect(featureByIdAt(root, y(1400), FEDERATION)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(featureByIdAt(root, y(1600), FEDERATION)?.kind).toBe(FEATURE_KIND.Leaf);
    expect(featureByIdAt(root, y(1900), FEDERATION)).toBeUndefined();
    expect(railOf(app).bands).toEqual([[day(1000), day(1800)]]);
  });
});

describe('時間軸の左端から始まる歴史の錨が 1 つだけの上位領域', () => {
  /** 連合 U ＞ 国 N ＞ 州 A。U と N の記録は 0 年から、州 A は `start` 年から。U の歴史の錨は 0 年の 1 つだけ。 */
  const union = (start: number): DomainProject => {
    const a = leafTile('A', 0, 0, 8, 8, 'N');
    return {
      ...buildEmptyProject(),
      histories: [
        history('A', [{ year: start, features: [withName(a.feature, '州 A')], vertices: a.vertices }]),
        history('N', [
          ...(start > 0 ? [{ year: 0, features: [withName(aggregate('N', 'U'), '国')], vertices: [] }] : []),
          { year: start, features: [withName(aggregate('N', 'U'), '国')], vertices: [] },
        ]),
        history('U', [{ year: 0, features: [withName(aggregate('U'), '連合')], vertices: [] }]),
      ],
    };
  };

  it('下位領域が 500 年から存在するなら帯は 500 年から始まり、帯の始まりを隠す案内の文を出さない', async () => {
    const app = await openForEdit(union(500));
    await app.moveTo(600);
    await select(app, 'U');
    expect(railOf(app).bands).toEqual([[day(500), null]]);
    expect(railOf(app).onlyOrigin).toBe(false);
    expect(app.has('anchor-lane-empty')).toBe(false);
  });

  it('左端の年からずっと存在するなら、今までどおり案内の文を出す', async () => {
    const app = await openForEdit(union(0));
    await app.moveTo(600);
    await select(app, 'U');
    expect(railOf(app).bands).toEqual([[day(0), null]]);
    expect(app.has('anchor-lane-empty')).toBe(true);
  });
});

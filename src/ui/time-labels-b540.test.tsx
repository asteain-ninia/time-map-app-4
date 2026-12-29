// @vitest-environment jsdom
// B540: 画面の文が、月日の付いた時点と紀元前の年を正しく言う（追加・分割・穴あけの年代、頂点の移動を引き継いだ知らせ、
// 全部の年から削除する確認）。月日の無い年の文は「1200年」のまま。
import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';

import { mountApp, type AppBench } from './fixtures-app-bench';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 面情報 1 つだけの書類。`starts` の時点ごとに記録を持ち、`narrowed` 番目の記録だけ東の側が短い。 */
function world(starts: readonly TimePoint[], narrowed?: number): DomainProject {
  const tile = leafTile('a', 0, 0, 10, 10);
  const narrow = leafTile('a', 0, 0, 9, 10);
  return {
    histories: [
      {
        featureId: fid('a'),
        series: {
          entries: starts.map((start, i) => ({
            anchor: anchorOf(
              `a-${String(i)}`,
              [{ ...(i === narrowed ? narrow : tile).feature, attributes: { ...tile.feature.attributes, name: `名前${String(i)}` } }],
              (i === narrowed ? narrow : tile).vertices,
            ),
            start,
            end: null,
          })),
        },
      },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

async function openAt(starts: readonly TimePoint[], at: TimePoint, narrowed?: number): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world(starts, narrowed));
  act(() => app.store.getState().setProjectTimelineRangeYears(-1000, 10000));
  act(() => app.store.getState().setCurrentTime(at, TIME_CHANGE_SOURCE.NumericJump));
  await app.flush();
  await app.click('mode-view');
  return app;
}

const Y = timePointYear;
const JULY_15 = timePointYearMonthDay(1200, 7, 15);

const CASES: readonly (readonly [string, TimePoint])[] = [
  ['1200年', Y(1200)],
  ['1200年7月15日', JULY_15],
  ['紀元前50年', Y(-50)],
];

describe('追加・分割・穴あけの、記録する年と年代の文（B540）', () => {
  it.each(CASES)('追加: %s', async (label, at) => {
    const app = await openAt([Y(-500)], at);
    await app.click('tool-add.area');
    expect(app.text('add-record-year')).toBe(`記録する年: ${label}`);
    for (const [lon, lat] of [[-60, -10], [-50, -10], [-50, 0]] as const) await app.tap('add-input-layer', lon, lat);
    await app.click('add-complete');
    expect(app.text('add-era')).toBe(`年代: ${label}（表示中の年から存在する地物として記録します）`);
  });

  async function split(app: AppBench): Promise<void> {
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 5, 5);
    await app.tap('knife-input-layer', 5, -5);
    await app.tap('knife-input-layer', 6, 15);
    await app.click('knife-confirm-cut');
    for (let i = 0; i < 20 && !app.has('knife-confirm-inheritor'); i += 1) await app.flush();
    await app.click('knife-confirm-inheritor');
    await app.flush();
  }

  async function drill(app: AppBench): Promise<void> {
    await app.click('tool-edit.drill');
    await app.tap('drill-input-layer', 5, 5);
    for (const [lon, lat] of [[3, 3], [7, 3], [7, 7]] as const) await app.tap('drill-input-layer', lon, lat);
    await app.click('drill-confirm');
    await app.flush();
  }

  for (const [tool, enter] of [['分割', split], ['穴あけ', drill]] as const) {
    it.each(CASES)(`${tool}: %s`, async (label, at) => {
      const app = await openAt([Y(-500)], at);
      await enter(app);
      expect(app.text('add-era')).toBe(`年代: ${label}（表示中の年から存在する地物として記録します）`);
      expect(app.text('add-property-form')).not.toContain('終了');
    });

    it(`${tool}の保存前に、改名の日で終了することを知らせる（B254）`, async () => {
      const app = await openAt([Y(-500), JULY_15], Y(1000));
      await enter(app);
      expect(app.text('add-form-body')).toContain('新しい地物は1200年7月15日で終了');
      expect(app.text('add-form-body')).not.toContain('もっと早く終了することがあります');
    });

    it(`${tool}の保存前に、途中の年の形が違えば、もっと早く終わりうることも知らせる（B254）`, async () => {
      const app = await openAt([Y(-500), Y(1100), JULY_15], Y(1000), 1);
      await enter(app);
      expect(app.text('add-form-body')).toMatch(/新しい地物は1200年7月15日で終了.*もっと早く終了することがあります/);
    });
  }
});

describe('頂点の移動を後の記録へも反映した知らせ（B540）', () => {
  it.each([
    ['1100年', '1200年', Y(1100), Y(1200)],
    ['1200年7月1日', '1200年7月15日', timePointYearMonthDay(1200, 7, 1), JULY_15],
    ['紀元前50年', '紀元前20年', Y(-50), Y(-20)],
  ] as const)('%s に動かすと、%s からの記録にも反映したと言う', async (fromLabel, toLabel, from, to) => {
    const app = await openAt([Y(-500), to], from);
    await app.click('feature-list-item-a');
    await app.click('tool-edit.vertex');
    await app.drag([0, 0], [-3, -3]);
    expect(app.text('statusbar-result')).toContain(
      `${fromLabel}の頂点の移動を、${toLabel}以降の記録 1 件にも反映しました`,
    );
  });
});

it('全部の年から削除する確認は、記録の始まりを月日まで言い、紀元前も同じ書き方で言う（B540）', async () => {
  const app = await openAt([Y(-50), Y(1200), JULY_15], Y(1300));
  await app.click('feature-list-item-a');
  act(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: 'Delete' });
  });
  await app.flush();
  expect(app.text('delete-impact')).toContain('3 件（紀元前50年 / 1200年 / 1200年7月15日）');
});

// 「この年に終わったことにする」の入口から画面の一番下の行までを、App を丸ごと描いて通す（B234）。
// 部品を組み直した単体（`property/interval-edit.test.ts` の pressEndHere）では、App の配線
// （素性欄のボタン → 入口の有無確認 → 影響の板 → 打ちかけの確認 → 確定 → 状態行）が外れても通る。
// 影響の確認が打ちかけ（素性欄）の確認より先なのは B385 の決まり。打ちかけは影響の板の間も
// 残り、板を承認した後に捨てるかどうかを聞かれる（聞かれずに消えることはない）。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { detectRecordsOutsideOwnSeries, type DomainProject } from '../domain/persistence/index';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../domain/persistence/fixtures';
import { timePointYear } from '../domain/time/time-point';

import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';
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

/**
 * 州 A の自分の系列は 100〜150 年と 200 年からで、150〜200 年の記録は国 P の歴史の錨の中にある
 * （開く前のファイルの形。開く流れが地物ごとの歴史の錨へ揃える）。170 年に A を終わらせると、
 * 下位領域を失う P も一緒に終わる。
 */
function lodgedFile(): DomainProject {
  const top = leafTile('a', 0, 0, 10, 10);
  const child = leafTile('a', 0, 0, 10, 10, 'P', [top]);
  const own = (start: number, end: number | null) => ({
    anchor: anchorOf(`anchor-a-${String(start)}`, [withName(top.feature, '州A')], top.vertices),
    start: timePointYear(start),
    end: end === null ? null : timePointYear(end),
  });
  return {
    histories: [
      { featureId: fid('a'), series: { entries: [own(100, 150), own(200, null)] } },
      {
        featureId: fid('P'),
        series: {
          entries: [
            {
              anchor: anchorOf(
                'anchor-P-150',
                [withName(aggregate('P', ['a']), '国P'), withName(child.feature, '州A')],
                child.vertices,
              ),
              start: timePointYear(150),
              end: timePointYear(200),
            },
          ],
        },
      },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

async function openAt170(): Promise<AppBench> {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    lodgedFile(),
  );
  expect(app.has('repair-dialog')).toBe(false);
  // 開く流れで揃い、170 年の A は自分の系列から引ける。
  expect(detectRecordsOutsideOwnSeries(app.store.getState().domain.histories)).toEqual([]);
  await app.moveTo(170);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  expect(featureByIdAt(app.store.getState().domain, timePointYear(170), fid('a'))?.parentId).toBe(fid('P'));
  return app;
}

async function draftName(app: AppBench): Promise<void> {
  act(() => {
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '編集中' } });
  });
  await app.flush();
}

const statusText = (): string => screen.getByTestId('statusbar-result').textContent ?? '';

describe('B234: 「終わったことにする」の入口から状態行まで（App の配線）', () => {
  it('影響の板の後に打ちかけを捨てる確認に答えると終わり、状態行が言う', async () => {
    const app = await openAt170();
    await draftName(app);
    const before = app.store.getState().domain;

    await app.click('end-here');
    // B385: 影響の確認が打ちかけの確認より先。入口の有無確認を通り、下位領域を失う
    // 国 P の影響の板が出る。打ちかけは板の間も残り、答えるまでは何も終わらない。
    expect(app.has('end-here-impact')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    expect(app.store.getState().domain).toBe(before);

    await app.click('end-here-impact-confirm');
    // 板を承認してから、打ちかけを捨てるかどうかを聞かれる。答えるまでは終わらない。
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().domain).toBe(before);

    await app.click('draft-discard-confirm-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(169), fid('a'))?.parentId).toBe(fid('P'));
    expect(featureByIdAt(after, timePointYear(170), fid('a'))).toBeUndefined();
    expect(featureByIdAt(after, timePointYear(250), fid('a'))).toBeUndefined();
    expect(featureByIdAt(after, timePointYear(170), fid('P'))).toBeUndefined();
    expect(statusText()).toContain(
      PROPERTY_STRINGS.endHereDone('州A', formatTimePoint(timePointYear(170))),
    );
    expect(statusText()).not.toContain(
      PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(timePointYear(170))),
    );
  });

  it('打ちかけを残すと答えれば終わらず、打ちかけも残る', async () => {
    const app = await openAt170();
    await draftName(app);
    const before = app.store.getState().domain;

    await app.click('end-here');
    // B385: 影響の板が先で、承認後に打ちかけの確認が出る。
    expect(app.has('end-here-impact')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(false);
    await app.click('end-here-impact-confirm');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-cancel');

    expect(app.has('end-here-impact')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  });

  it('打ちかけが無ければ確認を挟まず影響の板へ進み、状態行が言う', async () => {
    const app = await openAt170();

    await app.click('end-here');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.has('end-here-impact')).toBe(true);

    await app.click('end-here-impact-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(170), fid('a'))).toBeUndefined();
    expect(statusText()).toContain(
      PROPERTY_STRINGS.endHereDone('州A', formatTimePoint(timePointYear(170))),
    );
  });
});

// 「この年で終了する」の入口から画面の一番下の行までを、App 全体を描画して通す（B234）。部品を組み
// 直した単体テスト（`property/interval-edit.test.ts` の pressEndHere）では、App の配線（素性欄のボタン
// → 入口の有無確認 → 影響のパネル → 入力中の内容の確認 → 確定 → 状態行）が外れても通る。影響の
// 確認が入力中の内容（素性欄）の確認より先なのは B385 の決まり。入力中の内容は影響のパネルが出ている
// 間も残り、承認した後に破棄するかどうか確認される（確認なしに消えることはない）。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { detectRecordsOutsideOwnSeries, type DomainProject } from '../domain/persistence/index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, lineFeature, pointFeature } from '../domain/persistence/fixtures';
import { planEnding } from '../domain/affiliation/interval-edit';
import { createCoordinate } from '../domain/coordinate';
import { createVertex, type Vertex } from '../domain/vertex';
import { timePointYear } from '../domain/time/time-point';

import { readRailObservation } from './e2e/rail-observation';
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
 * 州 A 自身の履歴は 100〜150 年と 200 年からで、150〜200 年の記録は国 P の歴史の錨の中にある（開く
 * 前のファイルの形式で、開く処理が地物ごとの歴史の錨に揃える）。170 年に A を終わらせると、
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
                [withName(aggregate('P'), '国P'), withName(child.feature, '州A')],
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
    uiSettings: DEFAULT_UI_SETTINGS,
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
    // B385: 影響の確認が編集途中の確認より優先される。入口の条件チェックを通過すると、下位領域を
    // 失う国 P の影響確認画面が表示される。編集途中の状態はその画面が出ている間も保持され、
    // 回答するまで処理は終了しない。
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
    // 200 年の歴史の錨は残り、その年から再び存在する。
    expect(featureByIdAt(after, timePointYear(199), fid('a'))).toBeUndefined();
    expect(featureByIdAt(after, timePointYear(250), fid('a'))).toBeDefined();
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

/**
 * 面情報 A は 1500 年に「後の A」へ改名して、1000 年から続く国 B（下位領域は州 E）の下に入る。`extra` なら、州 C が B の
 * 下位領域として 1500 年に始まる。
 */
function laterChildFile(extra: boolean): DomainProject {
  const aTop = leafTile('a', 0, 0, 10, 10);
  const aIn = leafTile('a', 0, 0, 10, 10, 'b');
  const c = leafTile('c', 30, 0, 10, 10, 'b');
  const e = leafTile('e', 10, 0, 10, 10, 'b', [aTop]);
  const rec = (id: string, start: number, feature: Parameters<typeof withName>[0], name: string, vertices: typeof aTop.vertices) => ({
    anchor: anchorOf(`anchor-${id}-${String(start)}`, [withName(feature, name)], vertices),
    start: timePointYear(start),
    end: null,
  });
  return {
    histories: [
      { featureId: fid('a'), series: { entries: [rec('a', 1000, aTop.feature, '国 A', aTop.vertices), rec('a', 1500, aIn.feature, '後の A', aIn.vertices)] } },
      { featureId: fid('b'), series: { entries: [rec('b', 1000, aggregate('b'), '国 B', [])] } },
      { featureId: fid('e'), series: { entries: [rec('e', 1000, e.feature, '州 E', e.vertices)] } },
      ...(extra ? [{ featureId: fid('c'), series: { entries: [rec('c', 1500, c.feature, '州 C', c.vertices)] } }] : []),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('B191: より新しい年に下位領域になる地物の名前を、押す前に言う', () => {
  it.each([[false], [true]])('1200 年に終わらせる（1500 年に始まる州 C も居る: %s）', async (extra) => {
    const app = await mountApp(
      () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
      laterChildFile(extra),
    );
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(1200);
    await app.click('mode-view');
    act(() => app.store.getState().setActiveFeature(fid('b')));
    await app.flush();
    const before = app.store.getState().domain;

    await app.click('end-here');
    expect(app.has('end-here-impact')).toBe(true);
    expect(app.store.getState().domain).toBe(before);
    // 名前は、B の下位領域になる年の名前。
    expect(app.text('end-here-impact-later-children')).toBe(
      PROPERTY_STRINGS.endHereImpactHeadingLaterChildren +
        PROPERTY_STRINGS.endHereImpactLaterChildren('1500年', extra ? 2 : 1, extra ? '後の A・州 C' : '後の A'),
    );

    await app.click('end-here-impact-confirm');
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYear(1500), fid('b'))).toBeUndefined();
    expect(featureByIdAt(after, timePointYear(1500), fid('a'))).toBeDefined();
    expect(statusText()).not.toContain('再び存在します');
  });
});

// B672・B675: より新しい年に自分自身の歴史の錨だけがある（親も子もいない）場合を、
// ファイルを開くところから実際の素性欄のボタン・確認・取り消しまで通す。
type LeafKind = 'face' | 'line' | 'point';
function futureRecordsFile(kind: LeafKind, scenario: 'later' | 'none' | 'gap' | 'later-gap'): DomainProject {
  const point = pointFeature('a', 'エー', 0, 10);
  const source = kind === 'face' ? leafTile('a', 0, 0, 10, 10) :
    kind === 'line' ? lineFeature('a', 'エー') : { feature: point.feature, vertices: [point.vertex] };
  const movedVertices: Vertex[] = source.vertices.map((v, i) =>
    i === source.vertices.length - 1
      ? createVertex(v.id, createCoordinate(v.coordinate.lon, v.coordinate.lat + 4))
      : v,
  );
  const rec = (year: number, end: number | null, name: string, vertices: readonly Vertex[]) => ({
    anchor: anchorOf(`anchor-a-${String(year)}`, [withName(source.feature, name)], vertices),
    start: timePointYear(year),
    end: end === null ? null : timePointYear(end),
  });
  const later = scenario === 'later' || scenario === 'later-gap';
  const gap = scenario === 'gap' || scenario === 'later-gap';
  return {
    histories: [{
      featureId: fid('a'),
      series: { entries: [
        rec(1000, later ? 1200 : gap ? 1500 : null, 'エー', source.vertices),
        ...(later ? [
          rec(1200, 1400, 'エー二', source.vertices),
          rec(1400, gap ? 1500 : null, 'エー二', movedVertices),
        ] : []),
        ...(gap ? [rec(1800, null, '再来', movedVertices)] : []),
      ] },
    }],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

async function openFutureRecords(kind: LeafKind, scenario: Parameters<typeof futureRecordsFile>[1]): Promise<AppBench> {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    futureRecordsFile(kind, scenario),
  );
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(1100);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  expect(app.has('end-here')).toBe(true);
  return app;
}

function recordYears(app: AppBench): number[] {
  return app.store.getState().domain.histories.find((h) => h.featureId === fid('a'))!.series.entries.map((e) => e.start.year);
}

it('時間軸の歴史の錨の右クリックで 1200 年に終了させても、途切れずに続く 1400 年からの歴史の錨は残る（B971）', async () => {
  const app = await openFutureRecords('face', 'later');
  expect(recordYears(app)).toEqual([1000, 1200, 1400]);
  const before = app.store.getState().domain;
  const view = readRailObservation()!.getRailView();
  const clientX = ((1200 - view.minYear) / (view.maxYear - view.minYear)) * view.pixelLength;
  act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX, clientY: 10 }); });
  const item = screen.getByTestId('context-menu').querySelector<HTMLElement>('[data-rail-item="endAtAnchor"]')!;
  expect(item.textContent).toContain('1200年');
  act(() => { fireEvent.click(item); });
  await app.flush();
  await app.click('end-here-impact-confirm');
  expect(recordYears(app)).toEqual([1000, 1400]);
  const after = app.store.getState().domain;
  expect([1199, 1200, 1399, 1400, 2000].map((year) => featureByIdAt(after, timePointYear(year), fid('a')) !== undefined))
    .toEqual([true, false, false, true, true]);
  expect(after.histories[0]!.series.entries[1]!.anchor).toEqual(before.histories[0]!.series.entries[2]!.anchor);
});

// 国 P は終了年 1800 を書いて延ばしてある（1500〜1800 年は 1 枚の面）。過去の州・将来の面の有無を変える。
describe('国の存続期間を延ばした期間の歴史の錨を、終了・削除する（B259・B1054）', () => {
  async function openExtended(width: number, other: 'past-child' | 'none' | 'future-face' = 'past-child'): Promise<AppBench> {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const face = leafTile('P', 0, 0, width, 10);
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
      histories: [
        ...(other === 'past-child' ? [{ featureId: fid('a'), series: { entries: [
          { anchor: anchorOf('anchor-a-1000', [withName(a.feature, '州A')], a.vertices), start: timePointYear(1000), end: timePointYear(1500) },
        ] } }] : []),
        { featureId: fid('P'), series: { entries: [
          { anchor: anchorOf('anchor-P-1000', [withName(aggregate('P'), '国P')], []), start: timePointYear(1000), end: timePointYear(1500) },
          { anchor: anchorOf('anchor-P-1500', [withName(face.feature, '国P')], face.vertices), start: timePointYear(1500), end: timePointYear(1800) },
          ...(other === 'future-face' ? [{ anchor: anchorOf('anchor-P-1900', [withName(face.feature, '再建した国P')], face.vertices), start: timePointYear(1900), end: null }] : []),
        ] } },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    });
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(1500);
    await app.click('mode-view');
    act(() => app.store.getState().setActiveFeature(fid('P')));
    await app.flush();
    return app;
  }
  const exists = (app: AppBench, year: number) => featureByIdAt(app.store.getState().domain, timePointYear(year), fid('P')) !== undefined;

  it.each(['none', 'past-child', 'future-face'] as const)('B1054: 国を終了する前の予告が、確定で残る記録と一致する (%s)', async (other) => {
    const app = await openExtended(12, other);
    const before = app.store.getState().domain;
    expect(exists(app, 1499)).toBe(other === 'past-child');
    expect(exists(app, 1500)).toBe(true);
    await app.click('end-here');
    const warning = app.text('end-here-impact-ends');
    await app.click('end-here-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
    await app.click('end-here');
    await app.click('end-here-impact-confirm');
    expect(app.store.getState().domain.histories.find((h) => h.featureId === fid('P'))?.series.entries.map((e) => e.start.year))
      .toEqual(other === 'none' ? undefined : other === 'past-child' ? [1000] : [1000, 1900]);
    expect(warning.includes(PROPERTY_STRINGS.impactTitle('国P'))).toBe(other === 'none');
    expect(warning.includes('より古い記録は残ります')).toBe(other !== 'none');
    expect(warning.includes(PROPERTY_STRINGS.endHereImpactReappears('1900年'))).toBe(other === 'future-face');
  });

  it('確認の画面が 1500 年から存在しなくなると言い、確定すると存在しない', async () => {
    const app = await openExtended(10);
    await app.click('anchor-interval-summary-anchor-P-1500');
    await app.click('anchor-interval-delete-anchor-P-1500');
    expect(app.text('anchor-delete-impact')).toContain('下位領域が存在しない');
    await app.click('anchor-delete-impact-confirm');
    expect([1499, 1500, 1799].map((year) => exists(app, year))).toEqual([true, false, false]);
  });

  it('形を直してあれば、確認の画面を開かずに理由を言い、［1500年で終了する］は形の変更が無くなると言う', async () => {
    const app = await openExtended(12);
    const before = app.store.getState().domain;
    await app.click('anchor-interval-summary-anchor-P-1500');
    await app.click('anchor-interval-delete-anchor-P-1500');
    expect(app.has('anchor-delete-impact')).toBe(false);
    expect(document.body.textContent).toContain(PROPERTY_STRINGS.intervalExtendedShapeDiffers('1500年'));
    expect(app.store.getState().domain).toBe(before);
    await app.click('end-here');
    expect(app.text('end-here-impact-ends')).toContain('1500年の歴史の錨は削除されます（形の変更）');
    await app.click('end-here-impact-confirm');
    expect([1499, 1500, 1799].map((year) => exists(app, year))).toEqual([true, false, false]);
  });
});

describe('B672・B675: より新しい年の歴史の錨が残ることを、終了する前に確認する', () => {
  const reappears = (year: number) => PROPERTY_STRINGS.endHereImpactReappears(formatTimePoint(timePointYear(year)));
  const reappearsDone = (year: number) => PROPERTY_STRINGS.endHereDoneReappears(formatTimePoint(timePointYear(year)));

  it.each<LeafKind>(['face', 'line', 'point'])('%s: 1200 年から再び存在すると言い、取消と承認・Undo/Redoを選べる', async (kind) => {
    const app = await openFutureRecords(kind, 'later');
    const before = app.store.getState().domain;
    expect(recordYears(app)).toEqual([1000, 1200, 1400]);
    expect(planEnding(before.histories, fid('a'), timePointYear(1100), CAL)).toMatchObject({
      reappearsAt: timePointYear(1200), promoted: [], releasedDirectDomains: [], cascaded: [], laterChildren: [],
    });
    await app.click('end-here');
    expect(app.has('end-here-impact')).toBe(true);
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('end-here-impact-ends')).toContain(reappears(1200));
    for (const group of ['promoted', 'cascaded', 'later-children']) {
      expect(app.has(`end-here-impact-${group}`)).toBe(false);
    }
    await app.click('end-here-impact-cancel');
    expect(app.has('end-here-impact')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().selection.activeFeature).toBe(fid('a'));
    await app.click('end-here');
    await app.click('end-here-impact-confirm');
    expect(app.has('end-here-impact')).toBe(false);
    const after = app.store.getState().domain;
    const nameAt = (year: number) => featureByIdAt(after, timePointYear(year), fid('a'))?.attributes.name;
    expect(recordYears(app)).toEqual([1000, 1200, 1400]);
    expect([1099, 1100, 1199, 1200, 1400].map(nameAt)).toEqual(['エー', undefined, undefined, 'エー二', 'エー二']);
    expect(app.store.getState().selection.activeFeature).toBe(fid('a'));
    expect(statusText()).toContain(reappearsDone(1200));
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain.histories).toEqual(before.histories);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(app.store.getState().domain.histories).toEqual(after.histories);
  });

  it('再び存在する年の確認を先に出し、どちらの取消でも入力を残す（B385）', async () => {
    const app = await openFutureRecords('face', 'later');
    await draftName(app);
    const before = app.store.getState().domain;
    await app.click('end-here');
    expect(app.has('end-here-impact')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    await app.click('end-here-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    await app.click('end-here');
    await app.click('end-here-impact-confirm');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().domain).toBe(before);
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    expect(recordYears(app)).toEqual([1000, 1200, 1400]);
  });

  it('歴史の錨の始まる年ちょうどで終了すると、その歴史の錨の名前と形の変化が無くなると言い、削除する', async () => {
    const app = await openFutureRecords('face', 'later');
    const before = app.store.getState().domain;
    await app.moveTo(1200);
    await app.click('end-here');
    expect(app.text('end-here-impact-ends')).toContain('1200年の歴史の錨は削除されます（名前の変更: エー → エー二）');
    expect(app.text('end-here-impact-ends')).toContain(reappears(1400));
    await app.click('end-here-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
    await app.moveTo(1400);
    await app.click('end-here');
    expect(app.text('end-here-impact-ends')).toContain('1400年の歴史の錨は削除されます（形の変更）');
    await app.click('end-here-impact-confirm');
    expect(recordYears(app)).toEqual([1000, 1200]);
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1400), fid('a'))).toBeUndefined();
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain.histories).toEqual(before.histories);
  });

  it.each([
    ['作業メモ', { detailDocument: '1200年に遷都した' }, '作業メモの変更'],
    ['種別ラベル', { kindLabel: '王国' }, '種別の変更: （なし） → 王国'],
    ['参照名', { referenceName: '旧王国' }, '参照名の変更: （なし） → 旧王国'],
    ['上位領域', { parentId: fid('P') }, '上位領域の変更: なし → 国P'],
    ['最上位の指定', { topLevelByUser: true as const }, '上位領域の指定: 最上位'],
  ])('削除する歴史の錨の%sの変化も、終了と歴史の錨の削除の確認で言う', async (_, change, line) => {
    const tile = leafTile('a', 0, 0, 10, 10);
    const other = leafTile('b', 20, 0, 10, 10, 'P');
    const rec = (id: string, year: number, feature: Parameters<typeof withName>[0], name: string, vertices: typeof tile.vertices) => ({
      anchor: anchorOf(`anchor-${id}-${String(year)}`, [withName(feature, name)], vertices), start: timePointYear(year), end: null,
    });
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
      histories: [
        { featureId: fid('a'), series: { entries: [
          rec('a', 1000, tile.feature, '州A', tile.vertices), rec('a', 1200, { ...tile.feature, ...change }, '州A', tile.vertices),
        ] } },
        { featureId: fid('b'), series: { entries: [rec('b', 1000, other.feature, '州B', other.vertices)] } },
        { featureId: fid('P'), series: { entries: [rec('P', 1000, aggregate('P'), '国P', [])] } },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    });
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(1200);
    await app.click('mode-view');
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    await app.click('end-here');
    expect(app.text('end-here-impact-ends')).toContain(`1200年の歴史の錨は削除されます（${line}）`);
    await app.click('end-here-impact-cancel');
    await app.click('anchor-interval-summary-anchor-a-1200');
    await app.click('anchor-interval-delete-anchor-a-1200');
    expect(app.text('anchor-delete-impact-gone')).toContain(`1200年から始まる、この地物の状態の記録が 1 件削除されます（${line}）`);
  });

  it('形を無くした後に再び現れた年では、終了できない', async () => {
    const tile = leafTile('a', 0, 0, 10, 10);
    const rec = (year: number, name: string | null) => ({
      anchor: anchorOf(`anchor-a-${String(year)}`, name === null ? [] : [withName(tile.feature, name)], name === null ? [] : tile.vertices),
      start: timePointYear(year), end: null,
    });
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
      histories: [{ featureId: fid('a'), series: { entries: [rec(1000, '王国'), rec(1100, null), rec(1200, '新王国')] } }],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    });
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(1200);
    await app.click('mode-view');
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    expect(planEnding(app.store.getState().domain.histories, fid('a'), timePointYear(1200), CAL)).toBeNull();
    expect(screen.getByTestId('end-here')).toBeDisabled();
    await app.moveTo(1300);
    expect(screen.getByTestId('end-here')).toBeEnabled();
  });

  it('同じ内容の錨の年で終了するときも、再び存在する年の確認で削除される錨を知らせる（B1153）', async () => {
    const app = await openFutureRecords('face', 'later');
    await app.click('create-anchor-here');
    const before = app.store.getState().domain;
    expect(recordYears(app)).toEqual([1000, 1100, 1200, 1400]);
    await app.click('end-here');
    const lines = app.text('end-here-impact-ends');
    expect(lines).toContain(reappears(1200));
    // 同じ画面で錨の削除を否定しないことも、文言で固定する。
    expect(lines).toContain('1100年の歴史の錨は削除されます');
    expect(lines).not.toContain('削除ではありません');
    await app.click('end-here-impact-confirm');
    const after = app.store.getState().domain;
    expect(recordYears(app)).toEqual([1000, 1200, 1400]);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toEqual(before);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(app.store.getState().domain).toEqual(after);
  });

  it('［この年に歴史の錨を作成］で作ったばかりの歴史の錨の年でも、確認を増やさずに終了できる', async () => {
    const app = await openFutureRecords('face', 'none');
    await app.click('create-anchor-here');
    expect(recordYears(app)).toEqual([1000, 1100]);
    await app.click('end-here');
    expect(app.has('end-here-impact')).toBe(false);
    expect(recordYears(app)).toEqual([1000]);
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1100), fid('a'))).toBeUndefined();
  });

  it('より新しい年の歴史の錨が無ければ確認を増やさない', async () => {
    const app = await openFutureRecords('face', 'none');
    await app.click('end-here');
    expect(app.has('end-here-impact')).toBe(false);
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1100), fid('a'))).toBeUndefined();
    expect(recordYears(app)).toEqual([1000]);
    expect(statusText()).not.toContain('再び存在します');
  });

  it.each([['gap', 1800, [1000, 1800]], ['later-gap', 1200, [1000, 1200, 1400, 1800]]] as const)(
    '存在しない期間の後に戻る記録があっても、最初に戻る年を言う（%s）', async (scenario, year, years) => {
      const app = await openFutureRecords('face', scenario);
      await app.click('end-here');
      expect(app.text('end-here-impact-ends')).toContain(reappears(year));
      await app.click('end-here-impact-confirm');
      expect(recordYears(app)).toEqual(years);
      expect(featureByIdAt(app.store.getState().domain, timePointYear(1800), fid('a'))?.attributes.name).toBe('再来');
    },
  );
});

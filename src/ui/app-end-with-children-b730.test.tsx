// B730: 国を終了するとき、下位領域を残すか、同じ年に終わらせるかを、終了の確認で選ぶ。App を丸ごと描き、画面の入口から
// 地図・一覧・記録までを通す。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { AreaFeature } from '../domain/feature';
import type { DomainProject, FeatureHistory } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';

import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { reopen } from './fixtures-vanish-shape';
import { featureByIdAt, featuresAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 自動配色を切る（ほかの地物の塗り直しを混ぜず、記録の戻りを見る）。 */
const plain = <F extends AreaFeature>(f: F, name: string): F => ({ ...withName(f, name), color: { ...f.color, autoColorEnabled: false } });
const tile = (id: string, name: string, x: number, parent?: string) => {
  const { feature, vertices } = leafTile(id, x, 0, 10, 10, parent);
  return { features: [plain(feature, name)], vertices };
};
/**
 * 国 N（1000 年から。`back` があれば 1900 年にも歴史の錨）の下に州 a と、1700 年に国 M へ移る州 c と、直轄領 d。M の下に州 m。
 * `federated` なら N は連合 F の下。
 */
function world({ federated = false, back = false, more = [] as readonly FeatureHistory[] } = {}): DomainProject {
  const nation = plain(aggregate('N', federated ? 'F' : undefined), '国');
  const d = tile('d', '国 直轄領', 40, 'N');
  return {
    ...buildEmptyProject(),
    histories: [
      history('N', [
        { year: 1000, features: [nation], vertices: [] },
        ...(back ? [{ year: 1900, features: [plain(nation, '新しい国')], vertices: [] }] : []),
      ]),
      history('M', [{ year: 1000, features: [plain(aggregate('M'), '隣の国')], vertices: [] }]),
      ...(federated ? [history('F', [{ year: 1000, features: [plain(aggregate('F'), '連合')], vertices: [] }])] : []),
      history('a', [{ year: 1000, ...tile('a', '州 a', 0, 'N') }]),
      history('c', [{ year: 1000, ...tile('c', '州 c', 20, 'N') }, { year: 1700, ...tile('c', '州 c', 20, 'M') }]),
      history('d', [{ year: 1000, features: d.features.map((f) => ({ ...f, directDomain: true })), vertices: d.vertices }]),
      history('m', [{ year: 1000, ...tile('m', '州 m', 60, 'M') }]),
      ...more,
    ],
  };
}

async function opened(project: DomainProject, year = 1500, selected = 'N'): Promise<AppBench> {
  const app = await mountApp(latestStore, project);
  expect(app.has('repair-dialog')).toBe(false);
  await app.click('mode-view');
  await select(app, selected, year);
  return app;
}
async function select(app: AppBench, id: string, year: number): Promise<void> {
  await app.moveTo(year);
  act(() => app.store.getState().setActiveFeature(fid(id)));
  await app.flush();
}
const linesOf = (id: string): (string | null)[] =>
  Array.from(screen.queryByTestId(id)?.querySelectorAll('li') ?? [], (e) => e.textContent);
const root = (app: AppBench): DomainProject => app.store.getState().domain;
const idsAt = (app: AppBench, year: number): string[] => featuresAt(root(app), timePointYear(year)).map((f) => String(f.id)).sort();
const parentAt = (app: AppBench, id: string, year: number) => featureByIdAt(root(app), timePointYear(year), fid(id))?.parentId;
const checked = (id: string): boolean => screen.getByTestId<HTMLInputElement>(id).checked;
const status = (): string => screen.getByTestId('statusbar-result').textContent ?? '';
const typeEnd = (anchor: string, year: string): void => {
  act(() => { fireEvent.change(screen.getByTestId(`anchor-interval-end-${anchor}-year`), { target: { value: year } }); });
};

/** 表示中の年の一覧の検索で、名前が見つかるか。 */
async function found(app: AppBench, name: string): Promise<boolean> {
  act(() => { fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value: name } }); });
  await app.flush();
  const hit = app.has('feature-list-item-a') || app.has('ledger-row-a');
  act(() => { fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value: '' } }); });
  await app.flush();
  return hit;
}
/** ［1500年で終了する］から、下位領域も終わらせる。 */
async function endTogether(app: AppBench): Promise<void> {
  await app.click('end-here');
  await app.click('end-here-impact-choice-together');
  await app.click('end-here-impact-confirm');
}

describe('［○年で終了する］', () => {
  it('初めは下位領域を残すほうで、選ぶと予告が替わる。取りやめれば何も変わらない', async () => {
    const app = await opened(world());
    const before = root(app);
    await app.click('end-here');
    expect(checked('end-here-impact-choice-keep')).toBe(true);
    expect(linesOf('end-here-impact-promoted')).toEqual([
      '下位領域 2 件（州 a・州 c）は、この年から最上位になります', '直轄領「国 直轄領」は、この年から最上位の地物として残ります',
    ]);
    expect(linesOf('end-here-impact-cascaded')).toEqual([]);
    await app.click('end-here-impact-choice-together');
    expect(linesOf('end-here-impact-promoted')).toEqual([]);
    expect(linesOf('end-here-impact-cascaded')).toEqual([
      '下位領域 1 件（州 a）は、1500年で終了します', '下位領域 1 件（州 c）は、1500年で終了します（1700年から再び存在します）',
      '直轄領「国 直轄領」は、1500年で終了します',
    ]);
    await app.click('end-here-impact-cancel');
    expect(root(app)).toBe(before);
    // 選ばずに終了すると、州と直轄領は残る。
    await app.click('end-here');
    await app.click('end-here-impact-confirm');
    expect(idsAt(app, 1500)).toEqual(['M', 'a', 'c', 'd', 'm']);
  });

  it('州と直轄領が、地図・一覧から消える。別の国へ移った州は、その年から居る。取り消しは 1 回', async () => {
    const app = await opened(world());
    const before = root(app);
    await endTogether(app);
    expect(status()).toContain('下位領域 2 件も同時に終了しました。');
    expect([1499, 1500, 1699, 1700].map((year) => idsAt(app, year))).toEqual([
      ['M', 'N', 'a', 'c', 'd', 'm'], ['M', 'm'], ['M', 'm'], ['M', 'c', 'm'],
    ]);
    expect(parentAt(app, 'c', 1700)).toBe(fid('M'));
    await app.click('sidebar-tab-list');
    expect(app.has('feature-list-item-a')).toBe(false);
    expect(await found(app, '州 a')).toBe(false);
    await app.moveTo(1499);
    expect(app.has('feature-list-item-N')).toBe(true);
    expect(await found(app, '州 a')).toBe(true);
    expect(reopen(root(app)).histories).toEqual(root(app).histories);
    await app.key('z', { ctrlKey: true });
    expect(root(app).histories).toEqual(before.histories);
  });

  it('時間軸の歴史の錨の右クリックでも、同じ選択が出る', async () => {
    const app = await opened(world({ back: true }), 1200);
    const view = readRailObservation()!.getRailView();
    const clientX = ((1900 - view.minYear) / (view.maxYear - view.minYear)) * view.pixelLength;
    act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX, clientY: 10 }); });
    act(() => { fireEvent.click(screen.getByTestId('context-menu').querySelector('[data-rail-item="endAtAnchor"]')!); });
    await app.flush();
    await app.click('end-here-impact-choice-together');
    await app.click('end-here-impact-confirm');
    expect([1899, 1900].map((year) => idsAt(app, year))).toEqual([['M', 'N', 'a', 'c', 'd', 'm'], ['M', 'c', 'm']]);
  });

  it('国がより新しい年に戻ると、州も国の下に戻る', async () => {
    const app = await opened(world({ back: true, federated: true }), 1500);
    await endTogether(app);
    expect([1500, 1899, 1900].map((year) => idsAt(app, year).includes('a'))).toEqual([false, false, true]);
    expect([parentAt(app, 'a', 1900), parentAt(app, 'N', 1900)]).toEqual([fid('N'), fid('F')]);
  });

  it('国と一緒に終了した州が改名の年から最上位で戻ることを予告する（B1431）', async () => {
    const app = await opened(world({ back: true, more: [history('b', [
      { year: 1000, ...tile('b', '旧州', 80, 'N') },
      { year: 1700, ...tile('b', '新州', 80, 'N') },
    ])] }));
    const before = root(app);
    await app.click('end-here');
    await app.click('end-here-impact-choice-together');
    const lines = linesOf('end-here-impact-later-children');
    await app.click('end-here-impact-confirm');
    expect(idsAt(app, 1699)).not.toContain('b');
    expect(idsAt(app, 1700)).toEqual(['M', 'b', 'c', 'm']);
    expect(parentAt(app, 'b', 1900)).toBe(fid('N'));
    await app.key('z', { ctrlKey: true });
    expect(root(app)).toEqual(before);
    expect(lines).toEqual([
      PROPERTY_STRINGS.endHereImpactLaterChildren('1700年', 1, '新州'),
      PROPERTY_STRINGS.endHereImpactLaterChildrenReturn(1, '1900年'),
    ]);
  });

  it.each(['end-here', 'interval-save'])('%s で連合と一緒に終了した国より古い年に州が最上位で戻る期間を示す（B1432）', async (via) => {
    const app = await opened(world({ federated: true, back: true, more: [history('b', [
      { year: 1000, ...tile('b', '旧州', 80, 'N') },
      { year: 1700, ...tile('b', '新州', 80, 'N') },
    ])] }), via === 'end-here' ? 1500 : 1200, 'F');
    const before = root(app);
    if (via === 'end-here') {
      await app.click('end-here');
    } else {
      await app.click('anchor-interval-end-anchor-F-0-specify');
      typeEnd('anchor-F-0', '1500');
      await app.click('save-button');
    }
    expect(linesOf(`${via}-impact-promoted`).join('')).not.toContain('新州');
    await app.click(`${via}-impact-choice-together`);
    const lines = linesOf(`${via}-impact-promoted`);
    await app.click(`${via}-impact-confirm`);
    expect(idsAt(app, 1699)).not.toContain('b');
    expect(idsAt(app, 1700)).toEqual(['M', 'b', 'c', 'm']);
    expect(idsAt(app, 1900)).toContain('N');
    expect(parentAt(app, 'b', 1900)).toBe(fid('N'));
    await app.key('z', { ctrlKey: true });
    expect(root(app)).toEqual(before);
    expect(lines).toContain(PROPERTY_STRINGS.promotedDescendants('国', 1, '新州', '1700年から1900年まで'));
  });

  it('連合を下位領域ごと終わらせると、国とその州も終わる', async () => {
    const app = await opened(world({ back: true, federated: true }), 1500, 'F');
    await app.click('end-here');
    await app.click('end-here-impact-choice-together');
    expect(linesOf('end-here-impact-cascaded').join(' ')).toContain('国');
    expect(linesOf('end-here-impact-cascaded').join(' ')).not.toContain('下位領域がなくなるため');
    await app.click('end-here-impact-confirm');
    expect(idsAt(app, 1500)).toEqual(['M', 'm']);
    // 国だけが 1900 年に戻ると、州も国の下に戻る。
    expect(idsAt(app, 1900)).toEqual(['M', 'N', 'a', 'c', 'd', 'm']);
    expect(parentAt(app, 'a', 1900)).toBe(fid('N'));
  });
});

describe('［存続期間を編集］', () => {
  it('終了年を書いて保存すると同じ選択が出る。終了年を外すと元の記録に戻る', async () => {
    const app = await opened(world(), 1200);
    const before = root(app);
    await app.click('anchor-interval-end-anchor-N-0-specify');
    typeEnd('anchor-N-0', '1500');
    await app.click('save-button');
    expect(checked('interval-save-impact-choice-keep')).toBe(true);
    expect(linesOf('interval-save-impact-promoted')).toEqual([
      '下位領域 1 件（州 a）は、1500年以降、この地物の下位領域から外れて最上位になります',
      '下位領域 1 件（州 c）は、1500年から1700年まで、この地物の下位領域から外れて最上位になります',
      '直轄領「国 直轄領」は、1500年から最上位の地物として残ります',
    ]);
    await app.click('interval-save-impact-choice-together');
    expect(linesOf('interval-save-impact-promoted')).toEqual([]);
    expect(linesOf('interval-save-impact-cascaded')).toHaveLength(3);
    await app.click('interval-save-impact-confirm');
    expect(idsAt(app, 1500)).toEqual(['M', 'm']);

    await app.click('anchor-interval-end-anchor-N-0-clear');
    await app.click('save-button');
    await app.click('anchor-unend-impact-confirm');
    expect(root(app).histories).toEqual(before.histories);
  });

  it('終了年を変えずに、選んだ状態で開いて外せる。同じほうを選べば何も変わらない', async () => {
    const app = await opened(world());
    await endTogether(app);
    await select(app, 'N', 1200);
    const ended = root(app);
    await app.click('anchor-interval-end-children-anchor-N-0');
    expect(checked('interval-save-impact-choice-together')).toBe(true);
    expect(linesOf('interval-save-impact-cascaded')).toHaveLength(3);
    await app.click('interval-save-impact-confirm');
    expect(root(app)).toBe(ended);
    await app.click('anchor-interval-end-children-anchor-N-0');
    await app.click('interval-save-impact-choice-keep');
    expect(linesOf('interval-save-impact-promoted')).toHaveLength(3);
    await app.click('interval-save-impact-confirm');
    expect(idsAt(app, 1500)).toEqual(['M', 'a', 'c', 'd', 'm']);
    await app.key('z', { ctrlKey: true });
    expect(root(app).histories).toEqual(ended.histories);
  });

  it('終了年を古くするときも選んだ状態で出る。終わる年に下位領域が居なければ出ない', async () => {
    const app = await opened(world());
    await endTogether(app);
    await select(app, 'N', 1200);
    typeEnd('anchor-N-0', '1400');
    await app.click('save-button');
    expect(checked('interval-save-impact-choice-together')).toBe(true);
    await app.click('interval-save-impact-confirm');
    expect([1399, 1400].map((year) => idsAt(app, year).includes('a'))).toEqual([true, false]);
  });

  it('外して州が戻る年に、後から描いた面と重なるなら、競合の解決の画面に出す', async () => {
    const { features, vertices } = tile('z', '後の面', 5);
    const app = await opened(world(), 1500);
    await endTogether(app);
    await app.open({ ...root(app), histories: [...root(app).histories, history('z', [{ year: 1600, features, vertices }])] });
    await app.click('unsaved-discard');
    expect(featureByIdAt(root(app), timePointYear(1600), fid('z'))).toBeDefined();
    expect(app.has('repair-dialog')).toBe(false);
    await app.click('mode-view');
    await select(app, 'N', 1200);
    const before = root(app);
    await app.click('anchor-interval-end-children-anchor-N-0');
    await app.click('interval-save-impact-choice-keep');
    await app.click('interval-save-impact-confirm');
    expect(app.has('conflict-dialog')).toBe(true);
    expect(root(app)).toBe(before);
    await app.click('conflict-cancel');
    expect(root(app)).toBe(before);
  });
});

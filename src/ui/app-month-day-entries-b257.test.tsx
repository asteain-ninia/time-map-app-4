// B257: 月日つきの時点を見て編集すると、どの入口からでもその日の歴史の錨になる。App 全体を描画し、画面と同じ構成で
// 確認する。

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { MENU_ITEM_KIND } from '../domain/context-menu/items';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import {
  checkConsistency,
  manifestToProject,
  projectsEqual,
  serialize,
  type DomainProject,
} from '../domain/persistence/index';
import { asVertexId } from '../domain/ids';
import { getCalendar } from '../domain/time/calendar';
import { compare } from '../domain/time/normalized';
import {
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
  type TimePoint,
} from '../domain/time/time-point';
import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { toPersistedUiSettings } from './file-ops/ui-settings-bridge';
import { mountApp, withName, type AppBench, moveToTime, openLedgerRowMenu } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { existingFeatureByIdAt } from './live-lookup';
import { EDIT_PLAN_STRINGS } from './property/edit-plan-strings';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './property/messages';
import { SIDEBAR_CONTENT_STRINGS } from './shell/strings';
import { DEFAULT_PROJECT_SETTINGS } from './state/settings';
import { formatThisTime, formatTimePoint } from './timeline/time-display';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  vi.restoreAllMocks();
});

const CAL = getCalendar('gregorian');
const JULY_1 = timePointYearMonthDay(1200, 7, 1);

/** 離れた面 a・b と、州 c・d を持つ国 p、州 e だけを持つ国 q。どれも紀元前 400 年から続く。 */
function world(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
  const c = leafTile('c', 0, 30, 10, 10, 'p');
  const d = leafTile('d', 10, 30, 10, 10, 'p', [c]);
  const e = leafTile('e', 0, 50, 10, 10, 'q');
  const year = -400;
  return {
    ...buildEmptyProject(),
    uiSettings: toPersistedUiSettings({ ...DEFAULT_PROJECT_SETTINGS, timelineMinYear: -500 }),
    histories: [
      history('a', [{ year, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
      history('b', [{ year, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      history('p', [{ year, features: [withName(aggregate('p'), 'ピー')], vertices: [] }]),
      history('c', [{ year, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
      history('d', [{ year, features: [withName(d.feature, 'ディー')], vertices: d.vertices }]),
      history('q', [{ year, features: [withName(aggregate('q'), 'キュー')], vertices: [] }]),
      history('e', [{ year, features: [withName(e.feature, 'イー')], vertices: e.vertices }]),
    ],
  };
}

async function editingAt(
  time: TimePoint,
  selected: string | null = 'a',
  project: DomainProject = world(),
): Promise<AppBench> {
  const app = await mountApp(latestStore, project);
  await app.click('mode-view');
  await moveToTime(app, time);
  if (selected !== null) act(() => app.store.getState().setActiveFeature(fid(selected)));
  await app.flush();
  return app;
}

/** その地物の歴史の錨の始まり（画面の書き方）。 */
const startsOf = (app: AppBench, id: string): readonly string[] =>
  app.store.getState().domain.histories.find((h) => h.featureId === fid(id))!
    .series.entries.map((e) => formatTimePoint(e.start));

function typeInto(el: HTMLElement, value: string): void {
  act(() => {
    fireEvent.change(el, { target: { value } });
  });
}

async function chooseFromRow(app: AppBench, id: string, text: string): Promise<void> {
  await openLedgerRowMenu(app, id);
  const item = screen.getAllByTestId('context-menu-item').find((el) => el.textContent?.includes(text));
  if (item === undefined) throw new Error(`「${text}」の項目が無い`);
  act(() => {
    fireEvent.click(item);
  });
  await app.flush();
}

/** 入口ごとの操作。`a` の、いま見ている時点の記録を変える。 */
const ENTRIES: Readonly<Record<string, (app: AppBench) => Promise<void>>> = {
  '右サイドバーの［保存］': async (app) => {
    typeInto(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), '新しい名前');
    await app.click('save-button');
  },
  'Ctrl+K': async (app) => {
    await app.key('k', { ctrlKey: true, code: 'KeyK' });
  },
  '右サイドバーの［○に錨を作成］': async (app) => {
    await app.click('create-anchor-here');
  },
  '一覧の右クリックの歴史の錨の作成': async (app) => {
    await chooseFromRow(app, 'a', '歴史の錨を作成');
  },
  '種別ラベルを一括設定': async (app) => {
    await app.click('ledger-mark-a');
    await chooseFromRow(app, 'a', CONTEXT_MENU_ITEM_MESSAGES.bulkKindLabel);
    typeInto(screen.getByTestId('bulk-kind-input'), '州');
    await app.click('bulk-kind-confirm');
    await waitFor(() => expect(app.has('bulk-kind-dialog')).toBe(false));
  },
  '一覧のその場の改名': async (app) => {
    act(() => {
      fireEvent.doubleClick(screen.getByTestId('feature-list-item-a'));
    });
    await app.flush();
    const input = screen.getByTestId('ledger-name-input-a');
    typeInto(input, '一覧で改名');
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await app.flush();
  },
};

/** 記録が整っていて、書いて読んでも変わらない。 */
function expectSound(root: DomainProject): void {
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  expect(projectsEqual(manifestToProject(serialize(root)), root)).toBe(true);
}

const POINTS: readonly (readonly [string, TimePoint])[] = [
  ['1200年7月1日', JULY_1],
  ['うるう日 1204年2月29日', timePointYearMonthDay(1204, 2, 29)],
  ['紀元前44年3月15日', timePointYearMonthDay(-44, 3, 15)],
  ['月まで 1200年7月', timePointYearMonth(1200, 7)],
];

describe('B257: 月日つきの時点の歴史の錨を作る入口', () => {
  for (const [entry, run] of Object.entries(ENTRIES)) {
    it.each(POINTS)(`${entry}: %s`, async (_label, at) => {
      const app = await editingAt(at);
      const before = app.store.getState().domain;
      await run(app);
      expect(startsOf(app, 'a')).toEqual(['紀元前400年', formatTimePoint(at)]);
      const after = app.store.getState().domain;
      expectSound(after);

      act(() => app.store.getState().setActiveFeature(null));
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      expect(projectsEqual(app.store.getState().domain, before)).toBe(true);
      await app.key('y', { ctrlKey: true, code: 'KeyY' });
      expect(projectsEqual(app.store.getState().domain, after)).toBe(true);
    });

    it(`${entry}: 年ちょうど（1月1日と書いた時点）は、年だけの歴史の錨になる`, async () => {
      const app = await editingAt(timePointYearMonthDay(1200, 1, 1));
      await run(app);
      expect(startsOf(app, 'a')).toEqual(['紀元前400年', '1200年']);
    });
  }

  // 「1200年7月」と「1200年7月1日」は同じ時点。書き方が違っても 2 本目を作らない。
  it.each(['右サイドバーの［保存］', '種別ラベルを一括設定', '一覧のその場の改名'])(
    '%s: 同じ日の歴史の錨が既にあれば、それを変える',
    async (entry) => {
      const app = await editingAt(timePointYearMonth(1200, 7));
      await app.key('k', { ctrlKey: true, code: 'KeyK' });
      expect(startsOf(app, 'a')).toEqual(['紀元前400年', '1200年7月']);
      await moveToTime(app, JULY_1);
      const before = app.store.getState().domain;
      await ENTRIES[entry]!(app);
      expect(app.store.getState().domain).not.toBe(before);
      expect(startsOf(app, 'a')).toEqual(['紀元前400年', '1200年7月']);
      expectSound(app.store.getState().domain);
    },
  );

  it('同じ年の 1 月 1 日と 7 月 1 日に、別々の歴史の錨を並べられる', async () => {
    const app = await editingAt(timePointYear(1200));
    await app.key('k', { ctrlKey: true, code: 'KeyK' });
    await moveToTime(app, JULY_1);
    await ENTRIES['右サイドバーの［保存］']!(app);
    expect(startsOf(app, 'a')).toEqual(['紀元前400年', '1200年', '1200年7月1日']);
    const names = app.store.getState().domain.histories.find((h) => h.featureId === fid('a'))!
      .series.entries.map((e) => e.anchor.snapshot.features[0]!.attributes.name);
    expect(names).toEqual(['エー', 'エー', '新しい名前']);
    expectSound(app.store.getState().domain);
  });

  it('同じ日の歴史の錨があるときの Ctrl+K は、その日にあると言って増やさない', async () => {
    const app = await editingAt(JULY_1);
    await app.key('k', { ctrlKey: true, code: 'KeyK' });
    const before = app.store.getState().domain;
    await app.key('k', { ctrlKey: true, code: 'KeyK' });
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('statusbar-result')).toContain('1200年7月1日にはすでに歴史の錨があります。');
  });

  it('B1430: 表示中の 7 月 1 日に開始を移して改名すると、移した歴史の錨への上書きを予告する', async () => {
    const app = await editingAt(JULY_1);
    const before = app.store.getState().domain;
    const start = 'anchor-interval-start-anchor-a-0';
    typeInto(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), '新しい名前');
    typeInto(screen.getByTestId(`${start}-year`), '1200');
    await app.click(`${start}-month-toggle`);
    typeInto(screen.getByTestId(`${start}-month`), '6');
    expect(app.text('save-button')).toBe(EDIT_PLAN_STRINGS.saveLabelNewAnchor(formatTimePoint(JULY_1)));
    typeInto(screen.getByTestId(`${start}-month`), '7');
    const button = app.text('save-button');
    const badge = app.text('edit-time-badge-note');
    await app.click('save-button');
    expect(startsOf(app, 'a')).toEqual([formatTimePoint(timePointYearMonth(1200, 7))]);
    expect(existingFeatureByIdAt(app.store.getState().domain, JULY_1, fid('a'))?.attributes.name).toBe('新しい名前');
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(projectsEqual(app.store.getState().domain, before)).toBe(true);
    expect(button).toBe(EDIT_PLAN_STRINGS.saveLabelOverwrite(formatTimePoint(JULY_1)));
    expect(badge).toBe(EDIT_PLAN_STRINGS.noteOverwrite(formatTimePoint(JULY_1)));
  });

  it('名前と終了年を一緒に保存しても、その日の歴史の錨になる', async () => {
    const app = await editingAt(JULY_1);
    typeInto(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), '新しい名前');
    await app.click('anchor-interval-end-anchor-a-0-specify');
    typeInto(screen.getByTestId('anchor-interval-end-anchor-a-0-year'), '1300');
    await app.click('save-button');
    expect(startsOf(app, 'a')).toEqual(['紀元前400年', '1200年7月1日']);
    expectSound(app.store.getState().domain);
  });
});

describe('B257: 月日つきの時点を受けていた入口は、その日の記録を作る', () => {
  const changedAt = (app: AppBench, id: string): boolean =>
    app.store.getState().domain.histories.find((h) => h.featureId === fid(id))!
      .series.entries.some((e) => compare(e.start, JULY_1, CAL) === 0);

  it('地物の追加', async () => {
    const app = await editingAt(JULY_1, null);
    const before = new Set(app.store.getState().domain.histories.map((h) => h.featureId));
    await app.click('tool-add.point');
    await app.tap('add-input-layer', 40, 20);
    await app.click('add-complete');
    typeInto(screen.getByTestId('add-name'), '新しい点');
    await app.click('add-save');
    const added = app.store.getState().domain.histories.filter((h) => !before.has(h.featureId));
    expect(added.map((h) => h.series.entries.map((e) => formatTimePoint(e.start)))).toEqual([['1200年7月1日']]);
    expectSound(app.store.getState().domain);
  });

  it('頂点の移動', async () => {
    const app = await editingAt(JULY_1);
    await app.click('tool-edit.vertex');
    await app.drag([0, 0], [-3, -3]);
    expect(changedAt(app, 'a')).toBe(true);
    expectSound(app.store.getState().domain);
  });

  it('結合', async () => {
    const app = await editingAt(JULY_1, null);
    await app.click('tool-edit.merge');
    await app.tap('merge-input-layer', 5, 5);
    await app.tap('merge-input-layer', 15, 5);
    await app.click('merge-confirm');
    await app.click('merge-options-confirm');
    await waitFor(() => expect(app.has('merge-options-dialog')).toBe(false));
    const { histories } = app.store.getState().domain;
    expect(histories.flatMap((h) => h.series.entries.map((e) => formatTimePoint(e.start)))).toContain('1200年7月1日');
    expectSound(app.store.getState().domain);
  });

  it('所属の変更', async () => {
    const app = await editingAt(JULY_1, null);
    act(() => app.store.getState().setGlobalDepth(1));
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', 5, 35);
    await app.click('reparent-confirm');
    await app.click('reparent-parent-none');
    await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    await app.click('reparent-options-confirm');
    await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
    expect(changedAt(app, 'c')).toBe(true);
    expectSound(app.store.getState().domain);
  });

  it('この時点での終了', async () => {
    const app = await editingAt(JULY_1);
    await app.click('end-here');
    const entries = app.store.getState().domain.histories.find((h) => h.featureId === fid('a'))!.series.entries;
    expect(entries.map((e) => (e.end === null ? null : formatTimePoint(e.end)))).toEqual(['1200年7月1日']);
    expectSound(app.store.getState().domain);
  });
});

/** 1200 年 1 月 1 日と 7 月 1 日の両方に `a` の歴史の錨がある画面を、`time` で見る。 */
async function withBothAnchors(time: TimePoint): Promise<AppBench> {
  const app = await editingAt(timePointYear(1200));
  await app.key('k', { ctrlKey: true, code: 'KeyK' });
  await moveToTime(app, JULY_1);
  await app.key('k', { ctrlKey: true, code: 'KeyK' });
  await moveToTime(app, time);
  return app;
}

const menuItem = (kind: string): HTMLElement =>
  screen.getAllByTestId('context-menu-item').find((el) => el.dataset.itemKind === kind)!;

describe('B257: 同じ年に歴史の錨が並んでも、どちらのことか分かる', () => {
  it.each([
    ['年ちょうど', timePointYear(1200), 'この年に歴史の錨を作成しました'],
    ['月日つき', JULY_1, '1200年7月1日に歴史の錨を作成しました'],
  ])('［保存］で歴史の錨が増えた知らせ: %s', async (_label, at, text) => {
    const app = await editingAt(at);
    await ENTRIES['右サイドバーの［保存］']!(app);
    expect(app.text('statusbar-result')).toContain(text);
  });

  it.each([
    ['年ちょうど', timePointYear(1100), 'この年に歴史の錨を作成', 'この年で終了する'],
    ['月日つき', timePointYearMonthDay(1200, 8, 1), '1200年8月1日に歴史の錨を作成', '1200年8月1日で終了する'],
  ])('右クリックの項目の名前: %s', async (_label, at, create, end) => {
    const app = await withBothAnchors(at);
    await openLedgerRowMenu(app, 'a');
    expect(menuItem(MENU_ITEM_KIND.CreateAnchorHere)).toHaveTextContent(create);
    expect(menuItem(MENU_ITEM_KIND.EndHere)).toHaveTextContent(end);
  });

  it.each([
    ['年ちょうど', timePointYear(1200), 'この年にはすでに歴史の錨があります。'],
    ['月日つき', JULY_1, '1200年7月1日にはすでに歴史の錨があります。'],
  ])('右クリックで作成できない理由: %s', async (_label, at, reason) => {
    const app = await withBothAnchors(at);
    await openLedgerRowMenu(app, 'a');
    expect(menuItem(MENU_ITEM_KIND.CreateAnchorHere)).toBeDisabled();
    expect(menuItem(MENU_ITEM_KIND.CreateAnchorHere).title).toContain(reason);
  });

  it('歴史の錨の一覧・保存ボタン・時間軸の読み取りが、月日まで言う', async () => {
    const app = await withBothAnchors(JULY_1);
    const times = [...document.querySelectorAll('.anchor-list__time')].map((el) => el.textContent);
    expect(times).toEqual(expect.arrayContaining(['1200年', '1200年7月1日']));
    expect(app.text('save-button')).toBe('1200年7月1日の錨を上書き保存');
    expect(app.text('timeline-current')).toBe('1200年7月1日');
  });

  it('時間軸で 2 本が重なる所を押すと、月日で見分けられる一覧が出て、押した方の日へ移る', async () => {
    const app = await withBothAnchors(timePointYear(1500));
    const lane = screen.getByTestId('anchor-lane');
    // 重なった列は 1 本ずつの印の位置に載らないので、1200 年の位置を表示範囲から求める。
    const { minYear, maxYear, pixelLength } = readRailObservation()!.getRailView();
    const x = ((1200.5 - minYear) / (maxYear - minYear)) * pixelLength;
    act(() => {
      fireEvent.pointerDown(lane, { button: 0, clientX: x });
    });
    const rows = [...screen.getByTestId('anchor-bundle').querySelectorAll('li button')];
    expect(rows.map((el) => el.textContent)).toEqual(['1200年', '1200年7月1日']);
    act(() => {
      fireEvent.click(rows[1]!);
    });
    await app.flush();
    expect(app.text('timeline-current')).toBe('1200年7月1日');
    expect(app.text('statusbar-result')).toContain('1200年7月1日へ移動しました。');
  });

  it.each([
    ['年ちょうど', timePointYear(1200), 'この年からは、1 つ古い記録の状態が継続します'],
    ['月日つき', JULY_1, '1200年7月1日からは、1 つ古い記録の状態が継続します'],
  ])('歴史の錨を削除する前の確認: %s', async (_label, at, line) => {
    const app = await withBothAnchors(at);
    const id = app.store.getState().domain.histories.find((h) => h.featureId === fid('a'))!
      .series.entries.find((e) => compare(e.start, at, CAL) === 0)!.anchor.id;
    await app.click(`anchor-row-${id}`);
    await app.click(`anchor-interval-delete-${id}`);
    expect(document.body.textContent).toContain(line);
  });

  it('地物が存在しない時点の時間軸の知らせは、月日を言う', async () => {
    const app = await editingAt(JULY_1);
    await app.click('end-here');
    expect(app.text('rail-edit-time-note')).toBe('1200年7月1日には存在しません（終了しています）');
    await moveToTime(app, timePointYear(1300));
    expect(app.text('rail-edit-time-note')).toBe('この年には存在しません（終了しています）');
  });

  it.each([
    ['年ちょうど', timePointYear(1200), 'この年からこの地物は存在しなくなります'],
    ['月日つき', JULY_1, '1200年7月1日からこの地物は存在しなくなります'],
  ])('頂点の削除で地物が存在しなくなる前の確認: %s', async (_label, at, line) => {
    const app = await editingAt(at);
    await app.click('tool-edit.vertex');
    act(() => app.store.getState().replaceVertexSelection(fid('a'), [asVertexId('v-a-0'), asVertexId('v-a-3')]));
    await app.key('Delete', { code: 'Delete' });
    expect(app.text('vertex-delete-impact')).toContain(line);
  });
});

describe('確定した時点を指す文は、年の途中なら月日まで言う', () => {
  // 1 月 1 日と書いた時点は、年ちょうどと同じ言い方にする。
  const CASES: readonly (readonly [string, TimePoint, string])[] = [
    ['年ちょうど', timePointYear(1200), 'この年'],
    ['1月1日と書いた時点', timePointYearMonthDay(1200, 1, 1), 'この年'],
    ['月日つき', JULY_1, '1200年7月1日'],
  ];
  const bodyText = (): string => document.body.textContent ?? '';

  /** 地図で `point` の地物を選び、所属変更のダイアログを開く。 */
  async function openReparent(app: AppBench, point: readonly [number, number]): Promise<void> {
    act(() => app.store.getState().setGlobalDepth(1));
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', point[0], point[1]);
    await app.click('reparent-confirm');
  }
  /** 1300 年に初めて下位領域ができる集約地物 r（アール）を足す。それより古い年には、記録はあっても存在しない。 */
  function withAbsentAggregate(): DomainProject {
    const f = leafTile('f', 30, 50, 10, 10, 'r');
    const base = world();
    return {
      ...base,
      histories: [
        ...base.histories,
        history('r', [
          { year: -400, features: [withName(aggregate('r'), 'アール')], vertices: [] },
          { year: 1300, features: [withName(aggregate('r'), 'アール')], vertices: [] },
        ]),
        history('f', [{ year: 1300, features: [withName(f.feature, 'エフ')], vertices: f.vertices }]),
      ],
    };
  }
  async function openMerge(app: AppBench, points: readonly (readonly [number, number])[]): Promise<void> {
    act(() => app.store.getState().setGlobalDepth(1));
    await app.click('tool-edit.merge');
    for (const [x, y] of points) await app.tap('merge-input-layer', x, y);
    await app.click('merge-confirm');
  }

  it.each(CASES)('終了のボタンの説明: %s', async (_label, at, words) => {
    await editingAt(at);
    expect(screen.getByTestId('end-here').title).toBe(
      `${words}からこの地物が存在しない状態にします（削除ではありません。Ctrl+Z 1 回で元に戻せます）。`,
    );
  });

  it.each(CASES)('集約地物を終了する前の確認: %s', async (_label, at, words) => {
    const app = await editingAt(at, 'p');
    await app.click('end-here');
    expect(bodyText()).toContain(`下位領域 2 件（シー・ディー）は、${words}から最上位になります`);
  });

  it.each(CASES)('所属変更で上位領域が存在しなくなる予告: %s', async (_label, at, words) => {
    const app = await editingAt(at, null);
    await openReparent(app, [5, 55]);
    await app.click('reparent-parent-none');
    expect(app.text('reparent-preview')).toContain(
      `「キュー」は下位領域をすべて失うため、${words}から存在しなくなります。`,
    );
  });

  it.each(CASES)('所属変更で、存在しない集約地物を行き先に選ぶ: %s', async (_label, at, words) => {
    const app = await editingAt(at, null, withAbsentAggregate());
    await openReparent(app, [5, 5]);
    await app.click('reparent-parent-existing');
    expect(app.text('reparent-parent-existing-pick-absent-r')).toBe(`この地物は、${words}には存在しません`);
    await app.click('reparent-parent-existing-pick-item-r');
    const line = `「アール」は下位領域を持たないため、${words}は存在しません。確定すると、${words}から存在するようになります。`;
    expect(app.text('reparent-preview')).toContain(line);
    // 確定を試した後の予告も同じ文を出す。
    await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    expect(app.text('reparent-preview')).toContain(line);
  });

  it.each(CASES)('結合で上位領域が存在しなくなる予告: %s', async (_label, at, words) => {
    const app = await editingAt(at, null);
    await openMerge(app, [[5, 35], [15, 35]]);
    expect(app.text('merge-options-dialog')).toContain(
      `「ピー」は下位領域をすべて失うため、${words}から存在しなくなります。`,
    );
  });

  it.each(CASES)('結合で、存在しない集約地物を置き場に選ぶ: %s', async (_label, at, words) => {
    const app = await editingAt(at, null, withAbsentAggregate());
    await openMerge(app, [[5, 5], [15, 5]]);
    await app.click('merge-parent-existing');
    const pick = screen.getByTestId('merge-parent-existing-pick');
    expect(pick).toHaveTextContent(`アール（この地物は、${words}には存在しません）`);
    typeInto(pick, 'r');
    expect(app.text('merge-parent-absent-notice')).toBe(
      `「アール」は下位領域を持たないため、${words}は存在しません。確定すると、${words}から存在するようになります。`,
    );
  });

  it.each([
    ['年ちょうど', timePointYear(1200), '結合した年'],
    ['1月1日と書いた時点', timePointYearMonthDay(1200, 1, 1), '結合した年'],
    ['月日つき', JULY_1, '1200年7月1日'],
  ])('結合で終了する地物の、より新しい年の歴史の錨の説明: %s', async (_label, at, words) => {
    const app = await editingAt(timePointYear(1500));
    await ENTRIES['右サイドバーの［保存］']!(app);
    await moveToTime(app, at);
    await openMerge(app, [[5, 5], [15, 5]]);
    expect(app.text('merge-later-anchors-ending')).toBe(
      `一覧の地物は、${words}で終了します。その下位領域は、この結合で一覧の地物が存在しなくなる期間だけ、結合後の地物を上位領域にします。より新しい年に加わる下位領域も同じです。`,
    );
  });

  it.each(CASES)('頂点の削除で上位領域が存在しなくなる前の確認: %s', async (_label, at, words) => {
    const app = await editingAt(at, 'e');
    await app.click('tool-edit.vertex');
    act(() => app.store.getState().replaceVertexSelection(fid('e'), [asVertexId('v-e-0'), asVertexId('v-e-3')]));
    await app.key('Delete', { code: 'Delete' });
    expect(app.text('vertex-delete-impact')).toContain(
      `「キュー」は下位領域をすべて失うため、${words}から存在しなくなります。`,
    );
  });

  it.each([
    ['年ちょうど', timePointYear(1200), 'この年', '1200年'],
    ['1月1日と書いた時点', timePointYearMonthDay(1200, 1, 1), 'この年', '1200年1月1日'],
    ['月日つき', JULY_1, '1200年7月1日', '1200年7月1日'],
  ])('値を変えていないときの保存の案内: %s', async (_label, at, words, label) => {
    const app = await editingAt(at);
    const note = `値が変更されていません。${words}に歴史の錨だけを作成する場合は、［${label}に錨を作成］を押してください。`;
    // 1 行に収まる短い文を出し、全文は title にある（B779）。
    expect(app.text('save-no-change-note')).toBe('値が変更されていません。錨だけは作成できます。');
    expect(screen.getByTestId('save-no-change-note').title).toBe(note);
  });

  it.each(CASES)('保存できない時点を言う予備の文: %s', (_label, at, words) => {
    expect(PROPERTY_TEXT.saveFailedNotThisTime(formatThisTime(at))).toBe(`${words}には保存できません。`);
    expect(SIDEBAR_CONTENT_STRINGS.quickEditNotSavable(formatThisTime(at))).toBe(`${words}には保存できません。`);
  });

  it.each(CASES)('値を変えずに作った歴史の錨の行: %s', async (_label, at, words) => {
    const app = await editingAt(at);
    await app.key('k', { ctrlKey: true, code: 'KeyK' });
    expect(bodyText()).toContain(`${words}から同じ状態が継続することを記録しました`);
  });

  it.each(CASES)('1 枚の面が下位領域を得た歴史の錨を削除できない理由: %s', async (_label, at, words) => {
    const app = await editingAt(at, null);
    await openReparent(app, [5, 35]);
    await app.click('reparent-parent-existing-pick-item-a');
    await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    await app.click('reparent-options-confirm');
    await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
    await app.click('tool-edit.select');
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    const id = app.store.getState().domain.histories.find((h) => h.featureId === fid('a'))!
      .series.entries.find((e) => compare(e.start, at, CAL) === 0)!.anchor.id;
    await app.click(`anchor-row-${id}`);
    await app.click(`anchor-interval-delete-${id}`);
    expect(bodyText()).toContain(
      `${words}の歴史の錨は、削除しても同じ内容で作り直されるため、削除できません。`,
    );
  });

  it('B587: 再生成される国の錨でも、名前が変わる削除は断らず、国境の色も保つ', async () => {
    const at = JULY_1;
    const app = await editingAt(at, null);
    await openReparent(app, [5, 35]);
    await app.click('reparent-parent-existing-pick-item-a');
    await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    await app.click('reparent-options-confirm');
    await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
    await app.click('tool-edit.select');
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    typeInto(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), '別の名前');
    await app.click('save-button');
    const before = app.store.getState().domain;
    const id = before.histories.find((h) => h.featureId === fid('a'))!
      .series.entries.find((e) => compare(e.start, at, CAL) === 0)!.anchor.id;
    expect(existingFeatureByIdAt(before, at, fid('a'))?.attributes.name).toBe('別の名前');
    await app.click(`anchor-row-${id}`);
    await app.click(`anchor-interval-delete-${id}`);
    expect(app.has('anchor-delete-impact')).toBe(true);
    await app.click('anchor-delete-impact-confirm');
    const after = app.store.getState().domain;
    expect(existingFeatureByIdAt(after, at, fid('a'))?.attributes.name).toBe('エー');
    expect(existingFeatureByIdAt(after, at, fid('p'))).toBeDefined();
    expect(existingFeatureByIdAt(after, at, fid('a'))?.color.fillColor)
      .not.toBe(existingFeatureByIdAt(after, at, fid('p'))?.color.fillColor);
    expectSound(after);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toEqual(before);
  });

  it.each(CASES)('存在しない地物を選んでいるときの「上位・下位領域のみ表示」: %s', async (_label, at, words) => {
    const app = await editingAt(at);
    await app.click('end-here');
    expect(app.text('depth-focus-apply')).toBe(`選択中の地物は${words}に存在しません`);
    expect(screen.getByTestId('depth-focus-apply').title).toBe(
      `選択中の地物は${words}に存在しないため、上位領域と下位領域のみの表示はできません。地物が存在する年へ移動してください`,
    );
  });
});

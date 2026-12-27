// マニュアルの「操作」の章（manual/site/operations.json）を、書いてある言葉だけを頼りに App の画面で実行する。
// 押す物は手順の文の［］の名前で画面から探し、結果は手順の文の「」の知らせが画面に出ることで確かめる。文と画面のどちらかだけを
// 変えると落ちる。始まりの状態（年と、地図に見えている範囲）だけは、検査の側で作る。
//
//   npx vitest run src/ui/app-manual-operations.test.tsx --maxWorkers=2
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { eachInOwnSeries, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { readSourceText } from '../test-support/read-source-text';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import { field, named, screenText, squash } from './fixtures-manual-reader';
import { featuresAt } from './live-lookup';
import type { SessionStore } from './state/store';
import { RAIL_STRINGS } from './timeline/rail-strings';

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
const originalScroll = Element.prototype.scrollIntoView;
beforeEach(() => { Element.prototype.scrollIntoView = () => {}; });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = originalScroll;
});

interface Section {
  readonly id: string;
  readonly lead: readonly string[];
  readonly steps?: readonly { readonly label: string; readonly text: string }[];
  readonly notes?: readonly string[];
}
const { sections } = JSON.parse(readSourceText('manual/site/operations.json')) as { sections: Section[] };

/** 練習用のファイル（チェコ・スロバキア・ハンガリー。1900 年から続く）の代わり。形は押しやすい四角。 */
function practice(): DomainProject {
  const tile = (id: string, name: string, west: number, south: number) => {
    const t = leafTile(id, west, south, 40, 40);
    return history(id, [{ year: 1900, features: [{ ...t.feature, attributes: { ...t.feature.attributes, name }, kindLabel: '国' }], vertices: t.vertices }]);
  };
  return {
    ...buildEmptyProject(),
    histories: eachInOwnSeries(
      [tile('czech', 'チェコ', 0, 20), tile('slovakia', 'スロバキア', 60, 20), tile('hungary', 'ハンガリー', 60, -40)],
      getCalendar('gregorian'),
    ),
  };
}

const JUMP = RAIL_STRINGS.jumpFieldTitle;
/** 時間軸の年の入力欄。 */
const yearField = (): HTMLElement => screen.getByLabelText(RAIL_STRINGS.jumpFieldYearLabel(JUMP));

type Point = readonly [number, number];
/** 1 つの節を上から順に読む人。`read` で次の手順へ進み、手順の文に無い名前は押せない。 */
async function reader(id: string, year = 1950) {
  const section = sections.find((s) => s.id === id)!;
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, practice());
  await app.moveTo(year);
  let text = '';
  let at = -1;
  const inText = (words: string, mark: 'button' | 'message' | 'typed' | 'key'): void => {
    const want = { button: `［${words}］`, message: `「${words}」`, typed: `「${words}」`, key: words }[mark];
    expect(text).toContain(want);
  };
  const press = async (words: string, within?: ParentNode): Promise<void> => {
    inText(words, 'button');
    const target = named(words, within);
    act(() => { target.focus(); });
    act(() => { fireEvent.click(target); });
    await app.flush();
  };
  return {
    app,
    press,
    /** 次の手順（`n` 番目の注意点・説明を読むときは `other`）。 */
    read: (label: string): void => {
      at += 1;
      expect(section.steps?.[at]?.label).toBe(label);
      text = section.steps![at]!.text;
    },
    other: (part: string): void => { text = [...section.lead, ...(section.notes ?? [])].find((p) => p.includes(part))!; },
    type: async (name: string, value: string): Promise<void> => {
      inText(name, 'button');
      inText(value, 'typed');
      act(() => { fireEvent.change(field(name), { target: { value } }); });
      await app.flush();
    },
    jump: async (to: string): Promise<void> => {
      inText(to, 'typed');
      act(() => { fireEvent.change(yearField(), { target: { value: to } }); });
      await press('ジャンプ');
    },
    key: async (words: string, key: string, init: KeyboardEventInit = {}): Promise<void> => {
      inText(words, 'key');
      await app.key(key, init);
    },
    tap: async (points: readonly Point[]): Promise<void> => {
      const layer = ['add-input-layer', 'ring-edit-input-layer', 'map-input-layer'].find((l) => app.has(l))!;
      for (const [lon, lat] of points) await app.tap(layer, lon, lat);
    },
    /** 手順の文の「」の文が画面に出ている。 */
    sees: (message: string): void => { inText(message, 'message'); expect(screenText()).toContain(message); },
    /** 手順の文の［］の名前が画面にある（押さない）。 */
    shows: (words: string): void => { inText(words, 'button'); expect(screenText()).toContain(words); },
    names: (y: number): string[] =>
      featuresAt(app.store.getState().domain, timePointYear(y)).map((f) => f.attributes.name).sort(),
    status: (): string => app.text('statusbar-result'),
    finished: (): void => { expect(at).toBe(section.steps!.length - 1); },
  };
}

const anchorYears = (project: DomainProject, id: string): number[] =>
  project.histories.find((h) => h.featureId === id)!.series.entries.map((e) => e.start.year);

describe('マニュアルの操作の章を、書いてあるとおりに実行する', () => {
  it('面・線・点を描く', async () => {
    const r = await reader('draw');
    r.read('始まりの姿');
    r.read('鍵を開ける'); await r.press('🔒 閲覧のみ'); r.shows('🔓 編集可能');
    r.read('面の道具'); await r.press('▱ 面'); r.shows('▱ 面を描く');
    r.read('面の頂点を打つ');
    const area: Point[] = [[-60, 0], [-40, 0], [-30, 20], [-40, 40], [-60, 40]];
    const hints: string[] = [];
    for (const p of area) { await r.tap([p]); hints.push(r.app.text('option-bar-next-step')); }
    r.read('閉じて確定'); await r.press('閉じて確定'); r.shows('新しい地物');
    r.read('面の名前を打つ'); await r.type('名前', 'オーストリア'); await r.type('種別', '国');
    r.shows('最上位（上位領域を持たない）');
    r.read('面を保存'); await r.press('保存');
    expect(screenText()).toContain('オーストリア');
    expect(r.app.text('app-active-feature')).not.toBe('');
    r.read('線の道具'); await r.press('╱ 線'); await r.tap([[-50, 10], [20, 40], [80, 50]]);
    r.read('線を確定'); await r.press('線を確定'); await r.type('名前', '琥珀の道'); await r.type('種別', '街道'); await r.press('保存');
    r.read('点の道具'); await r.press('· 点'); await r.tap([[20, 40]]);
    r.read('点を確定'); await r.press('点を確定'); await r.type('名前', 'プラハ'); await r.type('種別', '都市'); await r.press('保存');
    r.read('選びを外す'); await r.key('Esc キー', 'Escape');
    expect(r.app.text('app-active-feature')).toBe('');
    r.finished();
    expect(r.names(1950)).toHaveLength(6);
    expect(r.names(1949)).toHaveLength(3);
  });

  it('面の内側には、すべての頂点を配置するときだけ配置できる', async () => {
    const r = await reader('draw');
    await r.app.click('mode-view');
    await r.app.click('tool-add.area');
    await r.tap([[-80, 60], [20, 40]]);
    expect(r.app.text('add-vertex-count')).toBe('1');
    await r.app.key('Escape');
    if (!r.app.has('add-input-layer')) await r.app.click('tool-add.area');
    await r.tap([[70, 30], [90, 30], [90, 50]]);
    expect(r.app.text('add-vertex-count')).toBe('3');
    r.other('上位領域');
    act(() => { fireEvent.click(named('閉じて確定')); });
    await r.app.flush();
    const parent = [...screen.getByTestId('add-property-form').querySelectorAll('select')].map((s) => s.selectedOptions[0]?.textContent);
    expect(parent).toEqual(['スロバキア']);
  });

  it('吸着', async () => {
    const r = await reader('snap');
    r.read('始まりの姿');
    r.read('鍵を開ける'); await r.press('🔒 閲覧のみ');
    r.read('面の道具'); await r.press('▱ 面');
    r.read('吸着の設定を開く'); await r.press('吸着');
    for (const w of ['吸着する', '頂点']) expect(field(w)).toBeChecked();
    r.shows('許容範囲');
    expect(screen.getByTestId('snap-tolerance')).toHaveValue(12);
    r.read('吸着の設定を閉じる'); await r.press('吸着');
    r.read('境の頂点に乗せて、合わせる先を見る');
    await r.app.hover('add-input-layer', 0, 20); r.sees('「チェコ」の頂点に合わせます');
    r.read('境の頂点を順に押す'); await r.tap([[0.5, 20.5], [40, 20]]);
    r.read('南の空いた陸を押す'); await r.tap([[40, -20], [0, -20]]);
    r.read('閉じて確定'); await r.press('閉じて確定'); r.shows('新しい地物');
    r.read('名前と種別を打つ'); await r.type('名前', '南の州'); await r.type('種別', '州');
    r.read('保存'); await r.press('保存');
    expect(r.status()).toContain('地物を追加しました（既存の頂点 2 個を共有し、境界を接続しました）');
    r.read('頂点の道具'); await r.press('◇ 頂点');
    r.read('共有した頂点を引いて動かす'); await r.app.drag([40, 20], [40, 5]);
    expect(r.status()).toContain('頂点の移動を実行しました');
    expect(featuresAt(r.app.store.getState().domain, timePointYear(1950))).toHaveLength(4);
    r.read('選びを外す'); await r.key('Esc キー', 'Escape');
    expect(r.app.text('app-active-feature')).toBe('');
    r.finished();
  });

  it('頂点の追加・移動・削除', async () => {
    const r = await reader('vertex');
    r.read('始まりの姿');
    r.read('鍵を開ける'); await r.press('🔒 閲覧のみ');
    r.read('地図でチェコを選ぶ'); await r.tap([[20, 40]]);
    r.read('頂点の道具'); await r.press('◇ 頂点');
    r.read('頂点を引いて動かす'); await r.app.drag([0, 20], [-20, 20]);
    expect(r.status()).toContain('頂点の移動を実行しました');
    expect(anchorYears(r.app.store.getState().domain, 'czech')).toEqual([1900, 1950]);
    r.read('辺の中点を引いて頂点を足す'); await r.app.drag([10, 20], [10, 0]);
    expect(r.status()).toContain('頂点の追加を実行しました');
    r.read('消す頂点を押して選ぶ'); await r.tap([[40, 60]]);
    r.read('Delete キーで頂点を削除'); await r.key('Delete キー', 'Delete');
    expect(screenText()).toContain('頂点 1 個を削除します');
    r.read('この頂点を削除'); await r.press('この頂点を削除');
    expect(r.status()).toContain('頂点の削除を実行しました');
    r.read('選びを外す'); await r.key('Esc キー', 'Escape');
    expect(r.app.text('app-active-feature')).toBe('');
    r.finished();
    r.other('Ctrl+Z');
    for (const undone of ['削除', '追加', '移動']) {
      await r.app.key('z', { ctrlKey: true, code: 'KeyZ' });
      expect(r.status()).toContain(`元に戻しました: チェコの頂点の${undone}`);
    }
  });

  it('地物の削除', async () => {
    const r = await reader('delete');
    r.read('始まりの姿');
    r.read('鍵を開ける'); await r.press('🔒 閲覧のみ');
    r.read('地図でスロバキアを選ぶ'); await r.tap([[80, 40]]);
    r.read('Delete キー'); await r.key('Delete キー', 'Delete');
    const impact = screenText();
    for (const part of ['「スロバキア」をすべての年から削除します', '歴史の錨 1 件（1900年）', 'この地物のみが使用していた頂点 4 個', 'Ctrl+Z 1 回で元に戻せます']) expect(impact).toContain(part);
    r.read('確認の板で削除を確かめる'); await r.press('影響を反映して削除');
    expect(r.names(1950)).not.toContain('スロバキア');
    r.read('1920 年へ'); await r.jump('1920');
    expect(r.names(1920)).not.toContain('スロバキア');
    r.finished();
  });

  it('歴史の錨', async () => {
    const r = await reader('anchor');
    r.read('始まりの姿');
    r.read('鍵を開ける'); await r.press('🔒 閲覧のみ');
    r.read('地図でハンガリーを選ぶ'); await r.tap([[80, -20]]);
    r.read('1949 年へ'); await r.jump('1949');
    r.read('名前を打ち替える'); await r.type('名前', 'ハンガリー人民共和国'); r.shows('1949年に錨を作成して保存');
    r.read('1949年に錨を作成して保存'); await r.press('1949年に錨を作成して保存');
    expect(anchorYears(r.app.store.getState().domain, 'hungary')).toEqual([1900, 1949]);
    r.read('前の歴史の錨へ'); await r.press('◀錨'); r.sees('この状態は1949年まで続きます。');
    expect(r.app.text('timeline-current')).toBe('1900年');
    r.read('次の歴史の錨へ'); await r.press('錨▶');
    expect(r.app.text('timeline-current')).toBe('1949年');
    r.read('選びを外す'); await r.key('Esc キー', 'Escape');
    expect(r.app.text('app-active-feature')).toBe('');
    r.finished();
  });

  it('錨編集', async () => {
    const r = await reader('anchor-edit');
    // 例のとおりに、1949 年に名前だけの錨を作成し、1900 年で飛び地を追加する。
    await r.app.click('mode-view');
    await r.tap([[80, -20]]);
    await r.app.moveTo(1949);
    act(() => { fireEvent.change(field('名前'), { target: { value: 'ハンガリー人民共和国' } }); });
    act(() => { fireEvent.click(named('1949年に錨を作成して保存')); });
    await r.app.flush();
    await r.app.moveTo(1900);
    r.other('描き忘れた飛び地');
    await r.press('◎ 穴・飛び地');
    await r.tap([[80, -20], [-40, -40], [-20, -40], [-20, -20]]);
    await r.app.click('ring-edit-confirm');
    expect(r.status()).toContain('反映するには、その歴史の錨で［ほかの錨から項目を写す］を使用します。');
    await r.app.key('Escape'); await r.app.key('Escape'); await r.app.key('Escape');
    r.other('手順 1');
    expect(r.app.text('app-active-feature')).toBe('');
    await r.tap([[80, -20]]);
    await r.press('歴史の錨', screen.getByTestId('property-panel'));
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid^="anchor-row-"]')];
    const row = rows.find((e) => e.textContent!.includes('1949年'))!;
    act(() => { fireEvent.click(row); });
    await r.app.flush();
    expect(r.app.text('timeline-current')).toBe('1949年');
    r.shows('編集対象');
    r.other('手順 2'); await r.press('ほかの錨から項目を写す');
    expect(r.app.text('anchor-edit')).toContain('「ハンガリー人民共和国」の1949年の歴史の錨に項目を写します');
    const dialog = r.app.text('anchor-edit');
    expect(dialog).toContain('頂点 7 個・飛び地 1 個写す');
    expect(dialog).toContain('写す項目が選ばれていません');
    r.other('手順 3'); r.shows('形'); r.shows('写す'); r.shows('そのまま');
    await r.app.click('anchor-edit-shape-older');
    r.other('手順 4'); await r.press('選んだ項目を写す');
    r.sees('1949年の歴史の錨に形を写しました');
    await r.app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(r.status()).toContain('元に戻しました');
    r.other('ほかの 2 か所'); await r.press('編集');
    await r.press('歴史の錨にほかの錨の項目を写す');
    expect(r.app.has('anchor-edit')).toBe(true);
  });

  it('新規作成', async () => {
    const r = await reader('new');
    r.read('始まりの姿');
    r.read('ファイルのメニュー'); await r.press('ファイル'); await r.press('新規作成');
    r.read('白紙になった'); r.shows('（新規・未保存）');
    r.read('全体'); await r.press('全体');
    expect(r.app.store.getState().camera).toMatchObject({ centerLon: 0, centerLat: 0 });
    r.read('鍵を開ける'); await r.press('🔒 閲覧のみ');
    r.read('ツールのメニュー'); await r.press('ツール'); await r.press('設定');
    r.read('プロジェクト名を打つ'); await r.type('プロジェクト名', '練習の世界'); r.shows('時間軸の最小年'); r.shows('時間軸の最大年');
    r.read('設定を保存'); await r.press('保存', screen.getByTestId('settings-dialog'));
    expect(r.app.has('settings-dialog')).toBe(false);
    expect(r.app.text('app-identity')).toContain('練習の世界');
    r.finished();
  });

  it('保存', async () => {
    const r = await reader('save');
    r.read('始まりの姿');
    r.read('鍵を開ける'); await r.press('🔒 閲覧のみ');
    r.read('地図でチェコを選ぶ'); await r.tap([[20, 40]]);
    r.read('種別を打ち替える'); await r.type('種別', '共和国'); await r.press('1950年に錨を作成して保存');
    r.read('未保存の印'); expect(r.app.has('app-identity-dirty')).toBe(true);
    r.read('Ctrl+S で上書き保存'); await r.key('Ctrl+S', 's', { ctrlKey: true, code: 'KeyS' }); r.shows('上書き保存の確認');
    expect(screenText()).toContain('bench.gimoza');
    r.read('上書き保存する'); await r.press('上書き保存する');
    expect(r.status()).toContain('保存しました（bench.gimoza）'); expect(r.app.has('app-identity-dirty')).toBe(false);
    r.read('選びを外す'); await r.key('Esc キー', 'Escape'); expect(r.app.text('app-active-feature')).toBe('');
    r.read('名前を付けて保存'); await r.press('ファイル'); await r.press('名前を付けて保存');
    expect(r.status()).toContain('保存しました');
    r.finished();
  });

  it('より新しい歴史の錨があるとき、頂点の移動と名前の変更がその錨にも反映される', async () => {
    const r = await reader('vertex', 1960);
    await r.app.click('mode-view');
    await r.tap([[20, 40]]);
    await r.app.key('k', { ctrlKey: true, code: 'KeyK' });
    await r.app.moveTo(1950);
    await r.app.click('tool-edit.vertex');
    await r.app.drag([0, 20], [-20, 20]);
    r.other('1950 年より新しい歴史の錨'); r.sees('1950年の頂点の移動を、1960年以降の記録 1 件にも反映しました');
    cleanup();
    const s = await reader('anchor', 1960);
    await s.app.click('mode-view');
    await s.tap([[80, -20]]);
    await s.app.key('k', { ctrlKey: true, code: 'KeyK' });
    await s.app.moveTo(1949);
    act(() => { fireEvent.change(field('名前'), { target: { value: 'ハンガリー人民共和国' } }); });
    s.other('編集した年より新しい歴史の錨'); s.sees('（1960年の記録にも同じ値を反映します）');
  });

  it('月日を指定して、1 日だけ存在した国と、半年ごとに名前が変わる土地を記録する', async () => {
    const r = await reader('anchor');
    r.other('月日を指定した');
    const goTo = async (year: string, month: string, day: string): Promise<void> => {
      if (!r.app.has('rail-ymd-button')) await r.press('≫');
      if (!r.app.has('rail-ymd-panel')) await r.app.click('rail-ymd-button');
      act(() => { fireEvent.change(yearField(), { target: { value: year } }); });
      for (const [unit, value] of [['月', month], ['日', day]] as const) {
        const unset = screen.getByLabelText(unit === '月' ? RAIL_STRINGS.jumpFieldMonthUnsetLabel(JUMP) : RAIL_STRINGS.jumpFieldDayUnsetLabel(JUMP));
        if (unset.textContent === '未指定') act(() => { fireEvent.click(unset); });
        act(() => { fireEvent.change(screen.getByLabelText(unit === '月' ? RAIL_STRINGS.jumpFieldMonthLabel(JUMP) : RAIL_STRINGS.jumpFieldDayLabel(JUMP)), { target: { value } }); });
      }
      await r.press('ジャンプ');
      expect(r.app.text('timeline-current')).toBe(`${year}年${month}月${day}日`);
    };
    r.shows('≫');
    await r.app.click('mode-view');
    await goTo('1939', '3', '15');
    await r.app.click('tool-add.area');
    await r.tap([[-60, 0], [-40, 0], [-50, 20]]);
    await r.app.click('add-complete');
    act(() => { fireEvent.change(field('名前'), { target: { value: 'カルパト・ウクライナ' } }); });
    await r.app.click('add-save');
    await r.app.click('tool-edit.select');
    await goTo('1939', '3', '16');
    act(() => { fireEvent.click(named('1939年3月16日で終了する')); });
    await r.app.flush();
    const periods = (name: string): unknown[] => r.app.store.getState().domain.histories.flatMap((h) => h.series.entries)
      .filter((e) => e.anchor.snapshot.features.some((f) => f.attributes.name === name)).map((e) => [e.start, e.end].map((p) => p === null ? null : [p.year, 'month' in p ? p.month : 0, 'day' in p ? p.day : 0]));
    expect(periods('カルパト・ウクライナ')).toEqual([[[1939, 3, 15], [1939, 3, 16]]]);
    await r.app.key('Escape');
    await r.tap([[80, 40]]);
    for (const [month, day, name] of [['2', '1', '甲の土地'], ['8', '1', '乙の土地']] as const) {
      await goTo('1940', month, day);
      act(() => { fireEvent.change(field('名前'), { target: { value: name } }); });
      await r.app.click('save-button');
    }
    expect([...periods('甲の土地'), ...periods('乙の土地')].map((p) => (p as unknown[])[0])).toEqual([[1940, 2, 1], [1940, 8, 1]]);
  });

  it('キーボードと右クリックでの操作', async () => {
    const r = await reader('keyboard');
    const focused = (): string => squash(document.activeElement?.textContent);
    r.other('ショートカット一覧'); await r.press('ヘルプ'); await r.press('ショートカット一覧');
    const list = screenText();
    for (const key of ['F10', 'Shift+]', 'Shift+[', 'Ctrl+L']) expect(list).toContain(key);
    act(() => { fireEvent.click(named('閉じる')); });
    await r.app.flush();

    r.other('F10 キーを押すと');
    const home = document.querySelector<HTMLElement>('input[aria-label="地物一覧を名前・種別で絞り込み"]')!;
    act(() => { home.focus(); });
    await r.key('F10 キー', 'F10');
    expect(focused()).toBe('ファイル');
    await r.key('下矢印キー', 'ArrowDown');
    expect(focused()).toContain('新規作成');
    await r.key('左右の矢印キー', 'ArrowRight');
    expect(focused()).not.toContain('新規作成');
    await r.key('F10 キー', 'F10');
    expect(document.activeElement).toBe(home);
    await r.key('F10 キー', 'F10');
    await r.key('下矢印キー', 'ArrowDown');
    await r.key('Esc キー', 'Escape');
    expect(focused()).toBe('ファイル');
    await r.key('Esc キー', 'Escape');
    expect(document.activeElement).toBe(home);

    r.other('Tab キーを押すと');
    const list2 = screen.getByTestId('ledger-scroller');
    act(() => { list2.focus(); });
    await r.key('上下の矢印キー', 'ArrowDown');
    expect(r.app.text('app-active-feature')).not.toBe('');
    await r.key('Shift+F10 キー', 'F10', { shiftKey: true });
    // 閲覧のみなので、編集する項目は無い。
    expect(r.app.text('context-menu')).toContain(CONTEXT_MENU_ITEM_MESSAGES.hideFeature);
    expect(r.app.text('context-menu')).not.toContain(CONTEXT_MENU_ITEM_MESSAGES.editProperties);
    await r.app.key('Escape');
    act(() => (document.activeElement as HTMLElement | null)?.blur());

    r.other('F キーを押すと');
    await r.key('Ctrl+L キー', 'l', { ctrlKey: true, code: 'KeyL' }); r.shows('🔓 編集可能');
    act(() => { fireEvent.click(named('全体')); });
    const { centerLon } = r.app.store.getState().camera;
    await r.key('F キー', 'f');
    expect(r.app.store.getState().camera.centerLon).not.toBe(centerLon);
    const depth = (): number => r.app.store.getState().displayControl.globalDepth;
    await r.key('Shift+[ キー', '{', { shiftKey: true, code: 'BracketLeft' });
    expect(depth()).toBe(0);
    const grid = r.app.store.getState().gridVisibleOverride;
    await r.key('G キー', 'g');
    expect(r.app.store.getState().gridVisibleOverride).not.toBe(grid);
    await r.app.key('Escape');

    r.other('右クリックすると、その地物が選択され');
    const menuAt = async (layer: string, lon: number, lat: number): Promise<string> => {
      await r.app.rightClick(layer, lon, lat);
      const menu = r.app.text('context-menu');
      await r.app.key('Escape');
      return menu;
    };
    act(() => { fireEvent.click(named('全体')); });
    expect(await menuAt('map-input-layer', 80, 40)).toContain(CONTEXT_MENU_ITEM_MESSAGES.editProperties);
    expect(r.app.text('app-active-feature')).toBe('slovakia');
    r.other('空いている場所を右クリック');
    expect(await menuAt('map-input-layer', -60, 0)).not.toContain(CONTEXT_MENU_ITEM_MESSAGES.editProperties);
    expect(r.app.text('app-active-feature')).toBe('slovakia');
    r.other('図形を描いている途中で右クリック');
    await r.app.click('tool-add.area');
    await r.tap([[-60, 0], [-40, 0], [-50, 20]]);
    const drawing = await menuAt('add-input-layer', -100, 0);
    for (const item of ['閉じて確定', 'キャンセル']) expect(drawing).toContain(item);
  });

  it('「自分で試すとき」のとおりに、年・深さ・位置を合わせる', async () => {
    const page = new DOMParser().parseFromString(readSourceText('manual/site/pages/intro.html'), 'text/html');
    const text = squash(page.querySelector('#try')?.textContent);
    const r = await reader('draw', 1950);
    const press = async (words: string): Promise<void> => {
      expect(text).toContain(`［${words}］`);
      act(() => { fireEvent.click(named(words)); });
      await r.app.flush();
    };
    act(() => { fireEvent.change(yearField(), { target: { value: '1920' } }); });
    await press('ジャンプ');
    expect(r.app.text('timeline-current')).toBe('1920年');
    await press('深さ');
    await press('＋');
    await press('−');
    expect(r.app.store.getState().displayControl.globalDepth).toBe(0);
    await press('深さ');
    await r.app.click('feature-list-item-hungary');
    expect(r.app.text('app-active-feature')).toBe('hungary');
    await r.app.key('Escape');
    expect(r.app.text('app-active-feature')).toBe('');
    await press('🔒 閲覧のみ');
    expect(screenText()).toContain('🔓 編集可能');
  });
});

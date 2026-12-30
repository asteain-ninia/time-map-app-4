// B29: 右サイドバーの存続期間（始まり・終わり・終わりを外す）は、名前などと一緒に［保存］で確定する。App
// 全体を描画して、保存・取り消し・破棄する前の確認・重なりの解決・歴史の錨の削除を実際の画面と同じ接続で
// 確認する。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createColorInfo } from '../domain/attributes';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS, PROPERTY_TEXT, STYLE_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';
import { CONSISTENCY_BINDING_TEXT } from './strings';

const captured = vi.hoisted(() => ({
  stores: [] as unknown[],
  close: null as null | (() => Promise<boolean>),
}));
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

const NEW_NAME = '改名したビー';
const START = 'anchor-interval-start-anchor-b-0';
const END = 'anchor-interval-end-anchor-b-0';

/** b は 1000〜1200 年。c は 1300 年から b の場所まで広がるので、b の終わりを 1300 年より後にすると重なる。 */
function world(): DomainProject {
  const b = leafTile('b', 10, 0, 10, 10);
  const c = leafTile('c', 20, 0, 10, 10, undefined, [b]);
  const wide = leafTile('c', 12, 0, 18, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      history('b', [{ year: 1000, end: 1200, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      history('c', [
        { year: 1000, features: [withName(c.feature, 'シー')], vertices: c.vertices },
        { year: 1300, features: [withName(wide.feature, 'シー')], vertices: wide.vertices },
      ]),
    ],
  };
}

/** `own` と、b と共有する頂点を 1300 年に動かした c。b が 1300 年にも居ると位置が食い違う。 */
function diverging(own: DomainProject['histories'][number]): DomainProject {
  const b = leafTile('b', 10, 0, 10, 10);
  const c = leafTile('c', 20, 0, 10, 10, undefined, [b]);
  const shared = b.vertices.find((v) => c.vertices.some((w) => w.id === v.id))!;
  const moved = c.vertices.map((v) =>
    v.id === shared.id ? { ...v, coordinate: { ...v.coordinate, lon: v.coordinate.lon + 2 } } : v,
  );
  return {
    ...buildEmptyProject(),
    histories: [
      own,
      history('c', [
        { year: 1000, features: [withName(c.feature, 'シー')], vertices: c.vertices },
        { year: 1300, features: [withName(c.feature, 'シー')], vertices: moved },
      ]),
    ],
  };
}

/** b の歴史の錨が 2 本ある。 */
function twoAnchors(): DomainProject {
  const b = leafTile('b', 10, 0, 10, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      history('b', [
        { year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices },
        { year: 1100, features: [withName(b.feature, 'ビー改')], vertices: b.vertices },
      ]),
    ],
  };
}

async function editing(project: DomainProject, year: number): Promise<AppBench> {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    project,
    ({ api }) => {
      Object.assign(api, {
        onCloseRequest: (run: () => Promise<boolean>) => {
          captured.close = run;
          return () => {};
        },
      });
    },
  );
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('b')));
  await app.flush();
  return app;
}

const type = (testId: string, value: string): void => {
  act(() => {
    fireEvent.change(screen.getByTestId(testId), { target: { value } });
  });
};
const typeName = (): void => {
  act(() => {
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: NEW_NAME } });
  });
};
const valueOf = (testId: string): string => (screen.getByTestId(testId) as HTMLInputElement).value;
const nameValue = (): string => (screen.getByLabelText(PROPERTY_STRINGS.nameLabel) as HTMLInputElement).value;
const nameAt = (app: AppBench, year: number): string | undefined =>
  featureByIdAt(app.store.getState().domain, timePointYear(year), fid('b'))?.attributes.name;

/** 入力が残っていて、記録と取り消しの手数が変わっていないこと。 */
function expectKept(app: AppBench, before: DomainProject, end: string): void {
  expect(app.store.getState().domain).toBe(before);
  expect(app.text('app-can-undo')).toBe('0');
  expect(nameValue()).toBe(NEW_NAME);
  expect(valueOf(`${END}-year`)).toBe(end);
}

describe('B29: 名前などと存続期間を 1 回の［保存］で確定する', () => {
  // 表示している年に歴史の錨がある場合（上書き）と無い場合（新規作成）の両方。作成した後に、保存した
  // 内容について「捨てますか」と確認が出ないことも確かめる。
  it.each([
    ['上書きになる年', 1000],
    ['新しく歴史の錨を作る年', 1100],
  ])('%s: 開始・終了・名前を両方変えて保存すると、元に戻す 1 回で全部戻る', async (_case, year) => {
    const app = await editing(world(), year);
    const before = app.store.getState().domain;
    typeName();
    type(`${START}-year`, '900');
    type(`${END}-year`, '1250');
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('save-effect-interval')).toContain('900年');
    expect(app.text('save-effect-interval')).toContain('1250年');

    await app.click('save-button');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.text('app-can-undo')).toBe('1');
    expect(nameAt(app, 950)).toBe(year === 1000 ? NEW_NAME : 'ビー');
    expect(nameAt(app, 1240)).toBe(NEW_NAME);
    expect(nameAt(app, 1250)).toBeUndefined();
    // もう未確定の入力は無いので、別の地物を選んでも聞かない。
    act(() => app.store.getState().setActiveFeature(fid('c')));
    await app.flush();
    expect(app.has('draft-discard-confirm')).toBe(false);

    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toEqual(before);
    expect(app.text('app-can-undo')).toBe('0');
  });

  // 1300 年の開始は、終わりを延ばした後の保存なので、その時点の隣り合いは変わらない。保存の前の記録と比べて
  // 合わせると、c が 1300 年に塗り直される。
  it.each([
    ['そのまま確定する', false],
    ['重なりの解決を通る', true],
  ])('終わりを延ばして開始を動かしても、自動配色は 1 つずつ保存したのと同じになる: %s', async (_case, overlaps) => {
    const b = leafTile('b', 10, 0, 10, 10);
    const c = leafTile('c', 20, 0, 10, 10, undefined, [b]);
    const wide = leafTile('c', 12, 0, 18, 10);
    const app = await editing({
      ...buildEmptyProject(),
      histories: [
        history('b', [{ year: 1000, end: 1200, features: [b.feature], vertices: b.vertices }]),
        history('c', [
          { year: 1000, features: [c.feature], vertices: c.vertices },
          ...(overlaps ? [{ year: 1400, features: [wide.feature], vertices: wide.vertices }] : []),
        ]),
      ],
    }, 1100);
    type(`${END}-year`, '1500');
    type(`${START}-year`, '1300');
    await app.click('save-button');
    expect(app.has('conflict-dialog')).toBe(overlaps);
    if (overlaps) {
      act(() => {
        fireEvent.click(document.querySelector('[data-testid^="policy-"]')!);
      });
      await app.click('conflict-apply');
      await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
    }
    const [own, neighbour] = app.store.getState().domain.histories;
    expect(own!.series.entries[0]!.start.year).toBe(1300);
    expect(neighbour!.series.entries.map((e) => e.start.year)).not.toContain(1300);
  });

  // d は b の隣に 1000 年まで居て、b と同じ自動の色。b の開始を 900 年へ動かすと、b の自動の色が変わる。
  it.each([
    ['そのまま確定する', false],
    ['重なりの解決を通る', true],
  ])('「自動配色を許可」を切って開始も変えると、切ったときに見えていた色が手動の色として残る: %s', async (_case, overlaps) => {
    const seen = '#4e79a7';
    const tile = (id: string, x: number, width: number, near: readonly ReturnType<typeof leafTile>[] = []) => {
      const { feature, vertices } = leafTile(id, x, 0, width, 10, undefined, near);
      return { features: [{ ...feature, color: createColorInfo(true, seen, '#405060', '#708090') }], vertices };
    };
    const b = leafTile('b', 10, 0, 10, 10);
    const app = await editing({
      ...buildEmptyProject(),
      histories: [
        history('b', [{ year: 1000, end: 1150, ...tile('b', 10, 10) }]),
        history('d', [{ year: 800, end: 1000, ...tile('d', 0, 10, [b]) }]),
        ...(overlaps ? [history('c', [{ year: 1200, ...tile('c', 12, 18) }])] : []),
      ],
    }, 1100);
    const fill = (): string => (screen.getByLabelText(STYLE_STRINGS.fillColorLabel) as HTMLInputElement).value;
    act(() => {
      fireEvent.click(screen.getByLabelText(STYLE_STRINGS.autoColorLabel));
    });
    expect(fill()).toBe(seen);
    type(`${START}-year`, '900');
    if (overlaps) type(`${END}-year`, '1300');
    await app.click('save-button');
    expect(app.has('conflict-dialog')).toBe(overlaps);
    if (overlaps) {
      act(() => {
        fireEvent.click(document.querySelector('[data-testid^="policy-"]')!);
      });
      await app.click('conflict-apply');
      await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
    }
    const colorAt = (year: number) => featureByIdAt(app.store.getState().domain, timePointYear(year), fid('b'))!.color;
    expect(colorAt(950).autoColorEnabled).toBe(true);
    expect(colorAt(950).fillColor).not.toBe(seen);
    expect(colorAt(1100)).toMatchObject({ autoColorEnabled: false, fillColor: seen });
    expect(fill()).toBe(seen);
    expect(app.text('app-can-undo')).toBe('1');
  });

  it('終了を延ばしたせいで食い違うときは、開始も一緒に変えていても、開始の移動のせいとは言わない', async () => {
    const b = leafTile('b', 10, 0, 10, 10);
    const app = await editing(diverging(
      history('b', [{ year: 1000, end: 1200, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
    ), 1100);
    type(`${START}-year`, '1050');
    type(`${END}-year`, '1400');
    await app.click('save-button');
    expect(app.text('save-message')).toContain(CONSISTENCY_BINDING_TEXT.intervalVertexDivergence('ビー', 'シー', '1300年'));
  });

  it('終了を延ばしてから開始を新しい年へ動かし、前の記録の形が続いて食い違うときは、開始の移動の文を言う', async () => {
    const b = leafTile('b', 10, 0, 10, 10);
    const app = await editing(diverging(history('b', [
      { year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices },
      { year: 1100, end: 1200, features: [withName(b.feature, 'ビー改')], vertices: b.vertices },
    ])), 1150);
    type('anchor-interval-start-anchor-b-1-year', '1350');
    type('anchor-interval-end-anchor-b-1-year', '1400');
    await app.click('save-button');
    expect(app.text('save-message')).toContain(
      CONSISTENCY_BINDING_TEXT.startMovePreviousShapeDivergence('ビー', null, 'シー', '1300年', '1350年', '1100年'),
    );
  });

  it('確定の手続きが断ったら、理由を言い、名前も存続期間も入力を残す', async () => {
    // b の終わりを延ばすと、隣が動かした共有頂点と食い違う（B131）。
    const b = leafTile('b', 10, 0, 10, 10);
    const c = leafTile('c', 20, 0, 10, 10, undefined, [b]);
    const shared = b.vertices.filter((v) => c.vertices.some((w) => w.id === v.id));
    expect(shared).toHaveLength(2);
    const movedC = c.vertices.map((v) =>
      v.id === shared[0]!.id ? { ...v, coordinate: { ...v.coordinate, lon: v.coordinate.lon + 2 } } : v);
    const app = await editing({
      ...buildEmptyProject(),
      histories: [
        history('b', [{ year: 1000, end: 1200, features: [b.feature], vertices: b.vertices }]),
        history('c', [
          { year: 1000, features: [c.feature], vertices: c.vertices },
          { year: 1300, features: [c.feature], vertices: movedC },
        ]),
      ],
    }, 1100);
    const before = app.store.getState().domain;
    typeName();
    type(`${END}-year`, '1400');
    await app.click('save-button');
    expect(app.text('save-message')).not.toBe('');
    expectKept(app, before, '1400');
  });

  it('新しい存続期間では見ている年に地物が存在しなくなるとき、名前と一緒の保存は断る。存続期間だけなら保存できる', async () => {
    const app = await editing(world(), 1100);
    const before = app.store.getState().domain;
    typeName();
    type(`${END}-year`, '1050');
    await app.click('save-button');
    expect(app.text('save-message')).toContain('1100年');
    expectKept(app, before, '1050');
    act(() => {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: 'ビー' } });
    });
    await app.click('save-button');
    expect(nameAt(app, 1040)).toBe('ビー');
    expect(nameAt(app, 1100)).toBeUndefined();
    expect(app.has('draft-discard-confirm')).toBe(false);
  });

});

/** またぐ移動を断る文（頭の「存続期間を変更できません: 」まで）。 */
const crossesOlder = (year: string): string =>
  `${PROPERTY_STRINGS.intervalEditFailedPrefix}${PROPERTY_TEXT.intervalStartCrossesOlder(year)}`;
const crossesNewer = (year: string): string =>
  `${PROPERTY_STRINGS.intervalEditFailedPrefix}${PROPERTY_TEXT.intervalStartCrossesNewer(year)}`;

describe('B29: 名前と一緒でも、開始はほかの歴史の錨をまたげない', () => {
  // 名前と一緒に終了も変えると、断りは欄の読み取りでなく確定の側（editRecordSteps）が出す。
  it.each([
    ['名前と開始', false, 1150], ['名前と開始と終了', true, 1150], ['名前と開始（開始年を見ている）', false, 1100],
    ['名前と開始と終了（開始年を見ている）', true, 1100],
  ])('%s: ぶつかる歴史の錨の年を言って全部断り、入力を残す。またがない年に直せば全部が 1 回で入る', async (_case, withEnd, at) => {
    const b = leafTile('b', 10, 0, 10, 10);
    const app = await editing({
      ...buildEmptyProject(),
      histories: [history('b', [1000, 1100, 1300].map((year) => (
        { year, features: [withName(b.feature, `ビー${String(year)}`)], vertices: b.vertices })))],
    }, at);
    const before = app.store.getState().domain;
    const start = 'anchor-interval-start-anchor-b-1-year';
    const end = 'anchor-interval-end-anchor-b-1-year';
    typeName();
    if (withEnd) {
      await app.click('anchor-interval-end-anchor-b-1-specify');
      type(end, '1250');
    }
    const cases = [
      ['1000', crossesOlder('1000年')], ['900', crossesOlder('1000年')],
      // 終了より新しい開始は、終了の欄の断りが先（1300 年より新しい年は、終了を変えないときだけ
      // 確認する）。
      ...(withEnd ? [] : [['1300', crossesNewer('1300年')], ['1400', crossesNewer('1300年')]] as const),
    ] as const;
    for (const [year, message] of cases) {
      type(start, year);
      await app.click('save-button');
      expect(app.text('save-message')).toContain(message);
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(app.store.getState().domain).toBe(before);
      expect(app.text('app-can-undo')).toBe('0');
      expect(nameValue()).toBe(NEW_NAME);
      expect(valueOf(start)).toBe(year);
      if (withEnd) expect(valueOf(end)).toBe('1250');
    }
    type(start, '1050');
    await app.click('save-button');
    expect(nameAt(app, 1040)).toBe('ビー1000');
    expect(nameAt(app, 1150)).toBe(NEW_NAME);
    expect(nameAt(app, 1260)).toBe(withEnd ? undefined : NEW_NAME);
    expect(app.text('app-can-undo')).toBe('1');
  });
});

describe('B29: 選んだ歴史の錨と、見ている年に効いている歴史の錨が別のとき', () => {
  /** `anchor` の行を選んでから `year` へ移り、名前と開始を打つ。 */
  const armed = async (anchor: string, year: number, start: string): Promise<AppBench> => {
    const app = await editing(twoAnchors(), 1150);
    await app.click(`anchor-row-${anchor}`);
    await app.moveTo(year);
    typeName();
    type(`anchor-interval-start-${anchor}-year`, start);
    return app;
  };
  const restoreName = (name: string): void => {
    act(() => {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: name } });
    });
  };

  // [選ぶ歴史の錨, その開始, 見ている年, 打つ開始, 見ている年の名前]
  it.each([
    ['古い方を選んで新しい方の年を見ている', 'anchor-b-0', 1000, 1100, '1050', 'ビー改'],
    ['新しい方を選んで古い方が効く年を見ている', 'anchor-b-1', 1100, 1050, '1050', 'ビー'],
  ])('%s: 一緒の保存は断り、入力を残す。片方を戻せば、もう片方を保存できる', async (
    _case, anchor, anchorYear, year, start, shown,
  ) => {
    const app = await armed(anchor, year, start);
    const before = app.store.getState().domain;
    await app.click('save-button');
    expect(app.text('save-message')).toContain(
      PROPERTY_STRINGS.saveTouchesOtherAnchor(`${String(year)}年`, `${String(anchorYear)}年`),
    );
    expect(app.store.getState().domain).toBe(before);
    expect(nameValue()).toBe(NEW_NAME);
    expect(valueOf(`anchor-interval-start-${anchor}-year`)).toBe(start);

    // 開始を戻せば、名前だけを見ている年に保存できる。
    type(`anchor-interval-start-${anchor}-year`, String(anchorYear));
    await app.click('save-button');
    expect(nameAt(app, year)).toBe(NEW_NAME);
    expect(app.text('app-can-undo')).toBe('1');
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toEqual(before);
    cleanup();

    // 名前を戻せば、存続期間だけを保存できる。
    const again = await armed(anchor, year, start);
    restoreName(shown);
    await again.click('save-button');
    const entries = again.store.getState().domain.histories[0]!.series.entries;
    expect(entries.find((e) => e.anchor.id === anchor)?.start.year).toBe(Number(start));
  });

  it('開始を見ている年より新しい年へ動かすと、名前は 1 つ古い歴史の錨の側へ入るので、一緒の保存は断る', async () => {
    const app = await editing(twoAnchors(), 1150);
    const before = app.store.getState().domain;
    typeName();
    type('anchor-interval-start-anchor-b-1-year', '1200');
    await app.click('save-button');
    expect(app.text('save-message')).toContain(PROPERTY_STRINGS.saveStartPassesYear('1150年'));
    expect(app.store.getState().domain).toBe(before);
    expect(nameValue()).toBe(NEW_NAME);
    restoreName('ビー改');
    await app.click('save-button');
    expect(nameAt(app, 1190)).toBe('ビー');
    expect(nameAt(app, 1200)).toBe('ビー改');
  });

  it('歴史の錨の始まる年を見ていて開始をより新しい年へ動かすときも、一緒の保存は断る', async () => {
    const start = '1200';
    const app = await editing(twoAnchors(), 1100);
    const before = app.store.getState().domain;
    typeName();
    type('anchor-interval-start-anchor-b-1-year', start);
    await app.click('save-button');
    expect(app.text('save-message')).toContain(PROPERTY_STRINGS.saveStartPassesYear('1100年'));
    expect(app.store.getState().domain).toBe(before);
    expect(nameValue()).toBe(NEW_NAME);
    expect(valueOf('anchor-interval-start-anchor-b-1-year')).toBe(start);
  });

  it('歴史の錨の始まる年を見ていて、開始も終了もその年以前にすると、名前が見ている年に入らないので断る', async () => {
    const app = await editing(twoAnchors(), 1100);
    const before = app.store.getState().domain;
    typeName();
    type('anchor-interval-start-anchor-b-1-year', '1050');
    if (!app.has('anchor-interval-end-anchor-b-1-year')) await app.click('anchor-interval-end-anchor-b-1-specify');
    type('anchor-interval-end-anchor-b-1-year', '1100');
    await app.click('save-button');
    expect(app.text('save-message')).toContain(PROPERTY_STRINGS.intervalLeavesSaveYear('1100年'));
    expect(app.text('save-message')).toContain('どちらか一方の入力を元の値に戻すと、もう一方を保存できます。');
    expect(app.text('save-message')).not.toContain(PROPERTY_STRINGS.intervalEditFailedPrefix);
    expect(app.store.getState().domain).toBe(before);
    expect(nameValue()).toBe(NEW_NAME);

    // 名前を戻せば、存続期間だけを保存できる。
    restoreName('ビー改');
    await app.click('save-button');
    const entry = app.store.getState().domain.histories[0]!.series.entries.find((e) => e.anchor.id === 'anchor-b-1');
    expect([entry?.start.year, entry?.end?.year]).toEqual([1050, 1100]);
  });

  it('その断りの後で存続期間を戻せば、名前だけを保存できる', async () => {
    const app = await editing(twoAnchors(), 1100);
    typeName();
    type('anchor-interval-start-anchor-b-1-year', '1050');
    if (!app.has('anchor-interval-end-anchor-b-1-year')) await app.click('anchor-interval-end-anchor-b-1-specify');
    type('anchor-interval-end-anchor-b-1-year', '1100');
    await app.click('save-button');
    type('anchor-interval-start-anchor-b-1-year', '1100');
    await app.click('anchor-interval-end-anchor-b-1-clear');
    await app.click('save-button');
    expect(nameAt(app, 1100)).toBe(NEW_NAME);
  });

  it('存続期間だけでも断られるなら、片方ずつ保存できるとは言わず、その理由を言う', async () => {
    // b の終わりを延ばすと c と重なる頂点の位置が食い違う。
    const b = leafTile('b', 10, 0, 10, 10);
    const app = await editing(diverging(history('b', [
      { year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices },
      { year: 1100, end: 1200, features: [withName(b.feature, 'ビー改')], vertices: b.vertices },
    ])), 1150);
    const before = app.store.getState().domain;
    typeName();
    type('anchor-interval-start-anchor-b-1-year', '1200');
    type('anchor-interval-end-anchor-b-1-year', '1400');
    await app.click('save-button');
    expect(app.text('save-message')).toContain('共有頂点の位置が一致しなくなる');
    expect(app.text('save-message')).not.toContain('もう一方を保存できます');
    expect(app.store.getState().domain).toBe(before);
    cleanup();

    // 組み立ての段で断られる形（終わりが次の歴史の錨の終わりを越える）。
    const again = await editing({
      ...buildEmptyProject(),
      histories: [history('b', [{ year: 1000 }, { year: 1100, end: 1200 }, { year: 1300, end: 1500 }].map((spec) => ({
        ...spec, features: [withName(b.feature, `ビー${String(spec.year)}`)], vertices: b.vertices,
      })))],
    }, 1150);
    typeName();
    type('anchor-interval-start-anchor-b-1-year', '1050');
    type('anchor-interval-end-anchor-b-1-year', '1600');
    await again.click('save-button');
    expect(again.text('save-message')).toContain(PROPERTY_TEXT.intervalEndBeyondNextEnd);
    cleanup();

    // 選んでいる歴史の錨と、見ている年に適用される歴史の錨が別でも、またぐ開始であればその理由を
    // 表示する。
    const crossing = await editing(diverging(history('b', [
      { year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices },
      { year: 1100, end: 1200, features: [withName(b.feature, 'ビー改')], vertices: b.vertices },
    ])), 1150);
    await crossing.click('anchor-row-anchor-b-1');
    await crossing.moveTo(1050);
    typeName();
    type('anchor-interval-start-anchor-b-1-year', '1000');
    type('anchor-interval-end-anchor-b-1-year', '1400');
    await crossing.click('save-button');
    expect(crossing.text('save-message')).toContain(crossesOlder('1000年'));
  });

  it.each([
    ['見ている年が、開始を動かす歴史の錨の開始年', 1, '1050'],
    ['見ている年に効いているのとは別の歴史の錨を選んでいる', 0, '1050'],
  ])('開始と終了を一緒に変えて終了が断られるなら、片方ずつ保存できるとは言わない: %s', async (_case, index, start) => {
    const b = leafTile('b', 10, 0, 10, 10);
    const app = await editing({
      ...buildEmptyProject(),
      histories: [history('b', [{ year: 1000 }, { year: 1100 }, { year: 1300, end: 1500 }].map((spec) => ({
        ...spec, features: [withName(b.feature, `ビー${String(spec.year)}`)], vertices: b.vertices,
      })))],
    }, 1050);
    const anchor = `anchor-b-${String(index)}`;
    await app.click(`anchor-row-${anchor}`);
    await app.moveTo(1100);
    const before = app.store.getState().domain;
    typeName();
    type(`anchor-interval-start-${anchor}-year`, start);
    await app.click(`anchor-interval-end-${anchor}-specify`);
    type(`anchor-interval-end-${anchor}-year`, '1600');
    await app.click('save-button');
    expect(app.text('save-message')).toContain(
      `${PROPERTY_STRINGS.intervalEditFailedPrefix}${PROPERTY_TEXT.intervalEndBeyondNextEnd}`,
    );
    expect(app.text('save-message')).not.toContain('もう一方を保存できます');
    expect(app.store.getState().domain).toBe(before);
    expect(nameValue()).toBe(NEW_NAME);
    expect(valueOf(`anchor-interval-end-${anchor}-year`)).toBe('1600');
  });

});

describe('B29: 途切れずに続く歴史の錨の開始を動かす', () => {
  const b = leafTile('b', 10, 0, 10, 10);
  const run = (firstEnd: number | null, names: readonly [string, string]): DomainProject => ({
    ...buildEmptyProject(),
    histories: [history('b', [
      { year: 1000, ...(firstEnd === null ? {} : { end: firstEnd }), features: [withName(b.feature, names[0])], vertices: b.vertices },
      { year: 1500, end: 2000, features: [withName(b.feature, names[1])], vertices: b.vertices },
    ])],
  });
  const spans = (app: AppBench): string =>
    app.store.getState().domain.histories[0]!.series.entries
      .map((e) => `${String(e.start.year)}〜${String(e.end?.year ?? '')}${e.anchor.snapshot.features[0]!.attributes.name}`).join(' ');

  it.each([
    ['終わりが書いてある', 1500, '1000〜1600A'],
    ['終わりが書いてない', null, '1000〜A'],
  ])('1 つ古い歴史の錨に%s: 開始だけでも終了と一緒でも同じ結果になり、［保存］の横の行は結果の期間を言う', async (_case, firstEnd, older) => {
    const start = 'anchor-interval-start-anchor-b-1';
    const app = await editing(run(firstEnd, ['A', 'B']), 1700);
    type(`${start}-year`, '2000');
    expect(app.text(`${start}-error`)).toContain(PROPERTY_TEXT.intervalStartNotBeforeEnd('2000年'));
    type(`${start}-year`, '1000');
    expect(app.text(`${start}-error`)).toContain(PROPERTY_TEXT.intervalStartCrossesOlder('1000年'));
    type(`${start}-year`, '1600');
    expect(app.text('save-effect-interval')).toBe(PROPERTY_STRINGS.saveIntervalEffect('1500年 → 2000年', '1600年 → 2000年'));
    await app.click('save-button');
    expect(spans(app)).toBe(`${older} 1600〜2000B`);
    cleanup();

    const both = await editing(run(firstEnd, ['A', 'B']), 1700);
    type(`${start}-year`, '1600');
    type('anchor-interval-end-anchor-b-1-year', '1800');
    await both.click('save-button');
    expect(spans(both)).toBe(`${older} 1600〜1800B`);
  });

  it('続きの途中の歴史の錨の終わりを［継続中にする］でも効く期間は変わらないので、行を出さない', async () => {
    const app = await editing(run(1500, ['A', 'B']), 1200);
    await app.click(`${END}-clear`);
    expect(app.has('save-effect-interval')).toBe(false);
  });

  it.each([
    ['存続期間だけ', false],
    ['名前と一緒', true],
  ])('その終わりを%s［保存］すると、確認を出さずに次の歴史の錨の年を言って断り、記録も「元に戻す」も増えない（B571）', async (_case, withNewName) => {
    const app = await editing(run(1500, ['A', 'B']), 1200);
    const before = app.store.getState().domain;
    await app.click(`${END}-clear`);
    if (withNewName) typeName();
    await app.click('save-button');
    expect(document.body.textContent).toContain(PROPERTY_TEXT.intervalEndLeavesPeriodUnchanged('1500年'));
    expect([app.has('anchor-unend-impact'), app.has('interval-save-impact')]).toEqual([false, false]);
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('app-can-undo')).toBe('0');
    // 入力は消えずに残る。
    if (withNewName) expect(nameValue()).toBe(NEW_NAME);
  });
});

describe('B29: 重なりの解決', () => {
  it('開始と終了を一緒に動かしても、動かした先の自動配色は、重なりを解いた後の形で合わせる', async () => {
    const b = leafTile('b', 10, 0, 10, 10);
    const c = leafTile('c', 12, 0, 18, 10);
    const app = await editing({
      ...buildEmptyProject(),
      histories: [
        history('b', [{ year: 1100, features: [b.feature], vertices: b.vertices }]),
        history('c', [{ year: 900, end: 1100, features: [c.feature], vertices: c.vertices }]),
      ],
    }, 1120);
    const before = app.store.getState().domain;
    type(`${START}-year`, '1000');
    await app.click(`${END}-specify`);
    type(`${END}-year`, '1150');
    await app.click('save-button');
    act(() => {
      fireEvent.click(document.querySelector('[data-testid^="policy-"]')!);
    });
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
    const after = app.store.getState().domain;
    const colorOf = (id: string): string | undefined => featureByIdAt(after, timePointYear(1000), fid(id))?.color.fillColor;
    expect(colorOf('b')).toBeDefined();
    expect(colorOf('b')).not.toBe(colorOf('c'));
    expect(app.text('app-can-undo')).toBe('1');
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toEqual(before);
  });

  it('B587: 国の下位領域の重なりを解いてから、国境に色を合わせる', async () => {
    const b = leafTile('b', 10, 0, 10, 10);
    const c = leafTile('c', 12, 0, 18, 10, 'P');
    const app = await editing({
      ...buildEmptyProject(),
      histories: [
        history('b', [{ year: 1100, features: [b.feature], vertices: b.vertices }]),
        history('P', [{ year: 900, end: 1100, features: [aggregate('P')], vertices: [] }]),
        history('c', [{ year: 900, end: 1100, features: [c.feature], vertices: c.vertices }]),
      ],
    }, 1120);
    const before = app.store.getState().domain;
    type(`${START}-year`, '1000');
    await app.click(`${END}-specify`);
    type(`${END}-year`, '1150');
    await app.click('save-button');
    expect(app.has('conflict-dialog')).toBe(true);
    act(() => { fireEvent.click(document.querySelector('[data-testid^="policy-"]')!); });
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
    const after = app.store.getState().domain;
    const colorOf = (id: string): string | undefined => featureByIdAt(after, timePointYear(1000), fid(id))?.color.fillColor;
    expect(colorOf('b')).toBeDefined();
    expect(colorOf('P')).toBeDefined();
    expect(colorOf('b')).not.toBe(colorOf('P'));
    expect(app.text('app-can-undo')).toBe('1');
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toEqual(before);
  });

  it('［キャンセル］で入力が残り、もう一度［保存］して適用すると確定して、元に戻す 1 回で戻る', async () => {
    const app = await editing(world(), 1100);
    const before = app.store.getState().domain;
    typeName();
    type(`${END}-year`, '1400');
    await app.click('save-button');
    expect(app.has('conflict-dialog')).toBe(true);
    await app.click('conflict-cancel');
    expectKept(app, before, '1400');
    // まだ未確定なので、別の地物を選べば聞かれる。
    act(() => app.store.getState().setActiveFeature(fid('c')));
    await app.flush();
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-cancel');
    expectKept(app, before, '1400');

    await app.click('save-button');
    act(() => {
      fireEvent.click(document.querySelector('[data-testid^="policy-"]')!);
    });
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.text('statusbar-result')).toMatch(/^基本情報の変更を実行しました。この年に歴史の錨を作成しました。改名したビーとシーの重なりを解消しました/);
    expect(nameAt(app, 1350)).toBe(NEW_NAME);
    expect(app.text('app-can-undo')).toBe('1');
    act(() => app.store.getState().setActiveFeature(fid('c')));
    await app.flush();
    expect(app.has('draft-discard-confirm')).toBe(false);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toEqual(before);
  });
});

describe('B29: 存続期間だけの未確定の入力を、捨てる前に聞く', () => {
  const armed = async (): Promise<AppBench> => {
    const app = await editing(world(), 1100);
    type(`${END}-year`, '1250');
    return app;
  };

  it.each([
    ['別の地物を選ぶ', async (app: AppBench) => {
      act(() => app.store.getState().setActiveFeature(fid('c')));
      await app.flush();
    }],
    ['年を動かす', (app: AppBench) => app.moveTo(1150)],
    ['鍵を「読むだけ」にする', (app: AppBench) => app.click('mode-view')],
  ] as const)('%s: 戻れば入力が残る', async (_name, act_) => {
    const app = await armed();
    await act_(app);
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-cancel');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(valueOf(`${END}-year`)).toBe('1250');
  });

  it('窓を閉じる・ファイルを開く: 聞いて、やめれば入力が残る', async () => {
    const app = await armed();
    let closed: boolean | undefined;
    act(() => { void captured.close!().then((v) => { closed = v; }); });
    await app.flush();
    expect(app.has('unsaved-dialog')).toBe(true);
    await app.click('unsaved-cancel');
    expect(closed).toBe(false);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.open(twoAnchors());
    expect(app.has('unsaved-dialog')).toBe(true);
    await app.click('unsaved-cancel');
    expect(valueOf(`${END}-year`)).toBe('1250');
  });
});

describe('B29: 歴史の錨の削除は、確認の後に確定する', () => {
  const armDelete = async (): Promise<AppBench> => {
    const app = await editing(twoAnchors(), 1150);
    await app.click('anchor-interval-delete-anchor-b-1');
    expect(app.has('anchor-delete-impact')).toBe(true);
    return app;
  };

  it('［キャンセル］なら何も変わらず、確定すれば消える', async () => {
    const app = await armDelete();
    const before = app.store.getState().domain;
    await app.click('anchor-delete-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
    await app.click('anchor-interval-delete-anchor-b-1');
    await app.click('anchor-delete-impact-confirm');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameAt(app, 1150)).toBe('ビー');
  });

  it('消す歴史の錨の存続期間に未確定の入力があれば、続けて聞く。戻れば記録も入力も残る', async () => {
    const app = await editing(twoAnchors(), 1150);
    const before = app.store.getState().domain;
    type('anchor-interval-start-anchor-b-1-year', '1120');
    await app.click('anchor-interval-delete-anchor-b-1');
    await app.click('anchor-delete-impact-confirm');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(valueOf('anchor-interval-start-anchor-b-1-year')).toBe('1120');

    await app.click('anchor-interval-delete-anchor-b-1');
    await app.click('anchor-delete-impact-confirm');
    await app.click('draft-discard-confirm-confirm');
    expect(nameAt(app, 1150)).toBe('ビー');
    expect(app.has('draft-discard-confirm')).toBe(false);
  });

  it('捨てると答えた後の削除が重なりの解決で止まったら、取りやめれば入力が残り、適用すればもう聞かない', async () => {
    // b は 1000 年に広く、1100 年から狭い。c は 1100 年から、b の空けた所に居る。1100 年の錨を消すと重なる。
    const wide = leafTile('b', 10, 0, 20, 10);
    const narrow = leafTile('b', 10, 0, 10, 10);
    const c = leafTile('c', 22, 0, 8, 10);
    const app = await editing({
      ...buildEmptyProject(),
      histories: [
        history('b', [
          { year: 1000, features: [withName(wide.feature, 'ビー')], vertices: wide.vertices },
          { year: 1100, features: [withName(narrow.feature, 'ビー改')], vertices: narrow.vertices },
        ]),
        history('c', [{ year: 1100, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
      ],
    }, 1150);
    const before = app.store.getState().domain;
    const dropAndDelete = async (): Promise<void> => {
      await app.click('anchor-interval-delete-anchor-b-1');
      await app.click('anchor-delete-impact-confirm');
      await app.click('draft-discard-confirm-confirm');
      expect(app.has('conflict-dialog')).toBe(true);
    };
    typeName();
    type('anchor-interval-start-anchor-b-1-year', '1120');
    await dropAndDelete();
    await app.click('conflict-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(valueOf('anchor-interval-start-anchor-b-1-year')).toBe('1120');
    expect(nameValue()).toBe(NEW_NAME);

    await dropAndDelete();
    act(() => {
      fireEvent.click(document.querySelector('[data-testid^="policy-"]')!);
    });
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameValue()).toBe('ビー');
    expect(app.text('app-can-undo')).toBe('1');
  });
});

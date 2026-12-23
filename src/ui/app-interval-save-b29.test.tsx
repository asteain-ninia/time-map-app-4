// B29: 右サイドバーの存続期間（始まり・終わり・終わりを外す）は、名前などと一緒に［保存］で確定する。
// App を丸ごと描いて、保存・取り消し・捨てる前の確認・重なりの解決・歴史の錨の削除を画面と同じ配線で見る。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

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
  // 見ている年に歴史の錨がある（上書き）・無い（新しく作る）の両方。作った後に、保存した内容について
  // 「捨てますか」と聞かないことも見る。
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
    }
    const [own, neighbour] = app.store.getState().domain.histories;
    expect(own!.series.entries[0]!.start.year).toBe(1300);
    expect(neighbour!.series.entries.map((e) => e.start.year)).not.toContain(1300);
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

  it('承認しても名前の保存が必ず断られる形は、置き換えの確認を出さずに断る', async () => {
    const app = await editing(twoAnchors(), 1050);
    const before = app.store.getState().domain;
    typeName();
    type(`${START}-year`, '1100');
    await app.click('save-button');
    expect(app.has('anchor-replace-impact')).toBe(false);
    expect(app.text('save-message')).toContain('1050年');
    expect(app.store.getState().domain).toBe(before);
    expect(nameValue()).toBe(NEW_NAME);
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
    ['古い方を選んで新しい方の年を見ている', 'anchor-b-0', 1000, 1100, '1100', 'ビー改'],
    ['新しい方を選んで古い方が効く年を見ている', 'anchor-b-1', 1100, 1050, '1050', 'ビー'],
  ])('%s: 一緒の保存は確認を出さずに断り、入力を残す。片方を戻せば、もう片方を保存できる', async (
    _case, anchor, anchorYear, year, start, shown,
  ) => {
    const app = await armed(anchor, year, start);
    const before = app.store.getState().domain;
    await app.click('save-button');
    expect(app.has('anchor-replace-impact')).toBe(false);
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

    // 名前を戻せば、存続期間だけを保存できる（置き換えになるなら、ここで確認が出る）。
    const again = await armed(anchor, year, start);
    restoreName(shown);
    await again.click('save-button');
    if (again.has('anchor-replace-impact')) await again.click('anchor-replace-impact-confirm');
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

  it('開始を隣の歴史の錨より古い年へ動かしても、見ている年に別の歴史の錨が効くので、一緒の保存は断る', async () => {
    const app = await editing(twoAnchors(), 1150);
    const before = app.store.getState().domain;
    typeName();
    type('anchor-interval-start-anchor-b-1-year', '900');
    await app.click('save-button');
    expect(app.text('save-message')).toContain(PROPERTY_STRINGS.saveStartPassesYear('1150年'));
    expect(app.store.getState().domain).toBe(before);
    expect(nameValue()).toBe(NEW_NAME);
    expect(valueOf('anchor-interval-start-anchor-b-1-year')).toBe('900');
  });

  it('見ている年を越えた先で置き換えになる開始も、置き換えの確認を出さずに断る', async () => {
    const world = twoAnchors();
    const own = leafTile('b', 10, 0, 10, 10);
    const app = await editing({
      ...world,
      histories: [
        history('b', [1000, 1100, 1300].map((year) => ({ year, features: [own.feature], vertices: own.vertices }))),
        ...world.histories.slice(1),
      ],
    }, 1150);
    const before = app.store.getState().domain;
    typeName();
    type('anchor-interval-start-anchor-b-1-year', '1300');
    await app.click('save-button');
    expect(app.has('anchor-replace-impact')).toBe(false);
    expect(app.text('save-message')).toContain(PROPERTY_STRINGS.saveStartPassesYear('1150年'));
    expect(app.store.getState().domain).toBe(before);
    expect(nameValue()).toBe(NEW_NAME);
  });
});

describe('B29: 重なりの解決', () => {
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
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.text('statusbar-result')).toMatch(/^この年に錨を作りました。改名したビーとシーの重なりを解消しました/);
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
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(nameValue()).toBe('ビー');
    expect(app.text('app-can-undo')).toBe('1');
  });
});

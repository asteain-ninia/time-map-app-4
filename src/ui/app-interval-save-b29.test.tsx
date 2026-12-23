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
});

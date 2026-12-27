// 画面の小さい不具合: 歴史の錨の一覧の Delete（B911）・年ごとに名前の違う直轄領の確認（B912）・歴史の錨の削除と保存の
// 断りの区別（B914）・一覧で名前を直している間の最初の案内（B915）。App を丸ごと描いて画面の操作から確かめる。
//
//   npx vitest run src/ui/app-small-ui-b911.test.tsx

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, type Feature } from '../domain/feature';
import type { DomainProject } from '../domain/persistence/index';
import { DEFAULT_APP_PREFS } from '../shell/ipc/contract';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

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

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function mount(project: DomainProject, select: string, year: number, guide = false): Promise<AppBench> {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    project,
    (bench) => {
      if (guide) Object.assign(bench.api, { readAppPrefs: async () => ({ ...DEFAULT_APP_PREFS, showFirstRunGuide: true }) });
    },
  );
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid(select)));
  await app.flush();
  return app;
}

/** 1000 年からの面 a。1200 年に名前が変わる。 */
function renamedArea(): DomainProject {
  const a = leafTile('a', 0, 0, 40, 40);
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [
        { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
        { year: 1200, features: [withName(a.feature, '新しいエー')], vertices: a.vertices },
      ]),
    ],
  };
}

describe('B911: 歴史の錨の一覧の中では、Delete で地物の削除を開かない', () => {
  it('一覧でも、一覧の下の［この錨を削除］でも開かず、記録も変わらない。一覧の外では今までどおり開く', async () => {
    const app = await mount(renamedArea(), 'a', 1000);
    const before = app.store.getState().domain;
    for (const testId of ['anchor-list', 'anchor-interval-delete-anchor-a-0']) {
      act(() => screen.getByTestId(testId).focus());
      expect(screen.getByTestId(testId)).toHaveFocus();
      await app.key('Delete');
      expect(app.has('delete-impact')).toBe(false);
      expect(app.has('anchor-delete-impact')).toBe(false);
      expect(screen.getByText(PROPERTY_STRINGS.anchorDeleteKeyHint)).toBeInTheDocument();
    }
    expect(app.store.getState().domain).toBe(before);
    act(() => (document.activeElement as HTMLElement).blur());
    await app.key('Delete');
    expect(app.has('delete-impact')).toBe(true);
  });

  it('歴史の錨の削除の確認の中で Delete を押しても、一覧の知らせを出さない', async () => {
    const app = await mount(renamedArea(), 'a', 1000);
    await app.click('anchor-interval-delete-anchor-a-0');
    expect(app.has('anchor-delete-impact')).toBe(true);
    expect(screen.getByRole('alertdialog')).toContainElement(document.activeElement as HTMLElement);
    await app.key('Delete');
    expect(app.has('anchor-delete-impact')).toBe(true);
    expect(screen.queryByText(PROPERTY_STRINGS.anchorDeleteKeyHint)).toBeNull();
  });
});

/** 国 P は 900 年に 1 枚の面、1000 年から州 s と直轄領 d を持つ。d は 1100 年に名前が変わる。 */
function renamedDirectDomain(): DomainProject {
  const face = leafTile('P', 0, 0, 20, 10);
  const state = leafTile('s', 0, 0, 10, 10, 'P');
  const rest = leafTile('d', 10, 0, 10, 10, undefined, [state]);
  if (rest.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  const { id, attributes, color, shape } = rest.feature;
  const domain: Feature = createLeafFeature(id, attributes, color, shape, {
    parentId: fid('P'), directDomain: true, directDomainNamedByUser: true,
  });
  return {
    ...buildEmptyProject(),
    histories: [
      history('P', [
        { year: 900, features: [withName(face.feature, '国')], vertices: face.vertices },
        { year: 1000, features: [withName(aggregate('P'), '国')], vertices: [] },
      ]),
      history('s', [{ year: 1000, features: [withName(state.feature, '州')], vertices: state.vertices }]),
      history('d', [
        { year: 1000, features: [withName(domain, '御料地')], vertices: rest.vertices },
        { year: 1100, features: [withName(domain, '王領')], vertices: rest.vertices },
      ]),
    ],
  };
}

describe('B912: 直轄領の名前が年によって違うとき、どの年の名前も言う', () => {
  it('「この年で終了する」で直轄領がどの年にも存在しなくなるとき', async () => {
    const app = await mount(renamedDirectDomain(), 'P', 950);
    await app.click('end-here');
    const items = screen.getByTestId('end-here-impact-direct-domain-inputs').querySelectorAll('li');
    expect(Array.from(items, (e) => e.textContent)).toEqual([
      '直轄領「御料地」（1000年から1100年まで）・「王領」（1100年以降）はどの年にも存在しなくなるため、設定した名前も削除されます',
    ]);
  });
});

describe('B914: 歴史の錨の削除の断りは、保存の断りと頭の言葉で見分けられる', () => {
  it('削除の断りは「存続期間を変更できません」と言わない', async () => {
    // 国 P は 900 年と 1200 年からが州を持つ集約地物、1000 年から 1200 年までが州の無い面。面の歴史の錨を削除すると、
    // 900 年の集約地物の記録が州の無い年まで続くので断られる。
    const s = leafTile('s', 0, 0, 20, 10, 'P');
    const face = leafTile('P', 0, 0, 20, 10);
    const app = await mount({
      ...buildEmptyProject(),
      histories: [
        history('P', [
          { year: 900, features: [withName(aggregate('P'), '国')], vertices: [] },
          { year: 1000, features: [withName(face.feature, '国')], vertices: face.vertices },
          { year: 1200, features: [withName(aggregate('P'), '国')], vertices: [] },
        ]),
        history('s', [
          { year: 900, end: 1000, features: [withName(s.feature, '州')], vertices: s.vertices },
          { year: 1200, features: [withName(s.feature, '州')], vertices: s.vertices },
        ]),
      ],
    }, 'P', 1000);
    await app.click('anchor-interval-delete-anchor-P-1');
    if (app.has('anchor-delete-impact-confirm')) await app.click('anchor-delete-impact-confirm');
    const said = app.text('save-message');
    expect(said).toContain(PROPERTY_STRINGS.intervalAggregateWithoutChildren('1000年', 'その年'));
    expect(said).toMatch(/^歴史の錨を削除できません: /);
  });
});

describe('B915: 一覧で名前を直している間は、最初の案内を出さない', () => {
  it('欄が開いている間に選択が外れても出さず、欄を閉じるとまた出す', async () => {
    const app = await mount(renamedArea(), 'a', 1000, true);
    await app.click('sidebar-tab-list');
    await app.key('F2');
    const input = document.querySelector<HTMLInputElement>('[data-testid^="ledger-edit-name"], [data-testid^="ledger-name-input"]')
      ?? (document.activeElement as HTMLInputElement);
    expect(input.tagName).toBe('INPUT');
    // 地物を選んでいる間は、それだけで案内を出さない（B599）。ここでは欄だけが理由になる形を作る。
    act(() => app.store.getState().setActiveFeature(null));
    await app.flush();
    expect(input.isConnected).toBe(true);
    expect(app.has('first-run-guide')).toBe(false);
    act(() => { fireEvent.keyDown(input, { key: 'Escape' }); });
    await app.flush();
    expect(app.has('first-run-guide')).toBe(true);
  });
});

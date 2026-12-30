// B1000: 直轄領に自動配色が付けた色は、存続期間の編集と歴史の錨の作成・削除の前後で上位領域の色が同じ年なら、変えない。
// App を丸ごと描いて、確定の後の自動配色も画面と同じ配線で通す。
//
//   npx vitest run src/ui/app-direct-domain-auto-color-b1000.test.tsx

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createColorInfo } from '../domain/attributes';
import { deriveSelectedColor } from '../domain/coloring/color-math';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import type { DomainProject } from '../domain/persistence/index';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { STYLE_STRINGS } from './property/messages';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const RED = '#e15759';
const GREEN = '#59a14f';
const BLUE = '#4e79a7';
const PURPLE = '#b07aa1';
const paint = <F extends Feature>(f: F, fill: string, name: string): F => ({
  ...withName(f, name),
  color: createColorInfo(true, fill, deriveSelectedColor(fill), '#708090'),
});

type Row = readonly [year: number, fill: string, end?: number | undefined, name?: string];
// 国 P の下に州 H と直轄領 D がある。H は P の 1 つの色と同じ赤なので、D が赤になると色が重複する。
// 最上位の面 W は、国が終わって D と H が最上位になる年に隣り合う。
const IDS = { P: 'P', H: 'H', D: 'D', W: 'W' };

/** `manual` なら、国の色は右サイドバーで変えられる手動の色。 */
function world(country: readonly Row[], domain: readonly Row[], marks: { readonly directDomainColorByUser?: true } = {}, manual = false,
  ids = IDS, adjacent = true): DomainProject {
  const H = leafTile(ids.H, 0, 0, 10, 10, ids.P);
  const D = leafTile(ids.D, adjacent ? 10 : 50, 0, 10, 10, ids.P, [H]);
  const W = leafTile(ids.W, 20, 0, 10, 10, undefined, [D]);
  const rows = (specs: readonly Row[], make: (fill: string, name: string) => Feature, fallback: string, vertices: typeof D.vertices) =>
    specs.map(([year, fill, end, name]) => ({
      year, ...(end === undefined ? {} : { end }), features: [make(fill, name ?? fallback)], vertices,
    }));
  return {
    ...buildEmptyProject(),
    histories: [
      history(ids.P, rows(country, (fill, name) => ({
        ...paint(aggregate(ids.P), fill, name), ...(manual ? { color: createColorInfo(false, fill, '#405060', '#708090') } : {}),
      }), 'ピー', [])),
      history(ids.H, [{ year: 1000, features: [paint(H.feature, RED, 'エイチ')], vertices: H.vertices }]),
      history(ids.W, [{ year: 1000, features: [paint(W.feature, RED, 'ダブリュー')], vertices: W.vertices }]),
      history(ids.D, rows(domain, (fill, name) => ({ ...paint(D.feature, fill, name), directDomain: true as const, ...marks }), 'ピー 直轄領', D.vertices)),
    ],
  };
}

async function editing(project: DomainProject, id: string, year: number): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid(id)));
  await app.flush();
  return app;
}

/** 歴史の錨 `index` 番の開始年・終了年を入力して保存する。 */
async function setYear(app: AppBench, side: 'start' | 'end', owner: string, index: number, year: number): Promise<void> {
  act(() => {
    fireEvent.change(screen.getByTestId(`anchor-interval-${side}-anchor-${owner}-${String(index)}-year`), { target: { value: String(year) } });
  });
  await app.click('save-button');
  for (const id of ['interval-save-impact-confirm', 'anchor-unend-impact-confirm']) if (app.has(id)) await app.click(id);
}
async function deleteAnchor(app: AppBench, id: string, index: number): Promise<void> {
  await app.click(`anchor-interval-summary-anchor-${id}-${String(index)}`);
  await app.click(`anchor-interval-delete-anchor-${id}-${String(index)}`);
  if (app.has('anchor-delete-impact')) await app.click('anchor-delete-impact-confirm');
}

/** 右サイドバーで通常表示色を変えて保存する。 */
async function setFill(app: AppBench, fill: string): Promise<void> {
  act(() => {
    fireEvent.change(screen.getByLabelText(STYLE_STRINGS.fillColorLabel), { target: { value: fill } });
  });
  await app.click('save-button');
}

/** 直轄領 D の記録の [年, 色, 名前]。 */
const records = (project: DomainProject) =>
  project.histories.find((h) => h.featureId === fid('D'))!.series.entries.map((e) => {
    const f = e.anchor.snapshot.features[0]!;
    return [e.start.year, f.color.fillColor, f.attributes.name];
  });

const N = 'ピー 直轄領';
const TWO: readonly Row[] = [[1000, GREEN], [1200, RED]];
interface Case {
  readonly name: string;
  readonly project: DomainProject;
  readonly at: readonly [id: string, year: number];
  readonly act: (app: AppBench) => Promise<void>;
  readonly want: readonly (readonly [number, string, string])[];
}
const CASES: readonly Case[] = [
  {
    name: '国の開始年をより新しい年へ動かす',
    project: world([[1000, RED]], [[1000, BLUE]]),
    at: ['P', 1300], act: (app) => setYear(app, 'start', 'P', 0, 1200), want: [[1000, BLUE, N]],
  },
  {
    name: '国の開始年をより古い年へ動かす',
    project: world([[1200, RED]], [[1000, BLUE]]),
    at: ['P', 1300], act: (app) => setYear(app, 'start', 'P', 0, 1100), want: [[1000, BLUE, N]],
  },
  {
    name: '国の終了年を動かす',
    project: world([[1000, GREEN], [1200, RED, 1700]], [[1000, BLUE]]),
    at: ['P', 1300], act: (app) => setYear(app, 'end', 'P', 1, 1800), want: [[1000, BLUE, N]],
  },
  {
    name: '直轄領の開始年を、国の色が違う年へ動かす',
    project: world(TWO, [[1200, BLUE]]),
    at: ['D', 1300], act: (app) => setYear(app, 'start', 'D', 0, 1100), want: [[1100, GREEN, N], [1200, BLUE, N]],
  },
  {
    name: '動かした年の国の色が隣と同じなら、自動配色が塗り直すのはその年だけで、前からあった年の色は残る',
    project: world([[1000, RED], [1200, GREEN]], [[1200, PURPLE]]),
    at: ['D', 1300], act: (app) => setYear(app, 'start', 'D', 0, 1100), want: [[1100, BLUE, N], [1200, PURPLE, N]],
  },
  {
    name: '直轄領の開始年を、国の色が変わる年より新しい年へ動かす',
    project: world(TWO, [[1000, BLUE]]),
    at: ['D', 1500], act: (app) => setYear(app, 'start', 'D', 0, 1400), want: [[1400, BLUE, N]],
  },
  {
    name: '直轄領の開始年を、国より古い年へ動かす',
    project: world([[1000, RED]], [[1400, BLUE]]),
    at: ['D', 1400], act: (app) => setYear(app, 'start', 'D', 0, 900), want: [[900, BLUE, N], [1000, BLUE, N]],
  },
  {
    name: '直轄領の終了年を動かす',
    project: world(TWO, [[1000, BLUE, 1500]]),
    at: ['D', 1300], act: (app) => setYear(app, 'end', 'D', 0, 1600), want: [[1000, BLUE, N]],
  },
  {
    name: '直轄領に歴史の錨を作る',
    project: world(TWO, [[1000, BLUE]]),
    at: ['D', 1100], act: (app) => app.click('create-anchor-here'), want: [[1000, BLUE, N], [1100, BLUE, N]],
  },
  {
    name: '国に歴史の錨を作る',
    project: world(TWO, [[1000, BLUE]]),
    at: ['P', 1300], act: (app) => app.click('create-anchor-here'), want: [[1000, BLUE, N]],
  },
  {
    name: '直轄領の歴史の錨を削除する',
    project: world([[1000, GREEN], [1200, RED]], [[1000, BLUE], [1100, BLUE]]),
    at: ['D', 1100], act: (app) => deleteAnchor(app, 'D', 1), want: [[1000, BLUE, N]],
  },
  {
    name: '国の改名の歴史の錨を削除する（名前は国に付いて行く）',
    project: world([[1000, RED], [1200, RED, undefined, 'キュー']], [[1000, BLUE], [1200, BLUE, undefined, 'キュー 直轄領']]),
    at: ['P', 1200], act: (app) => deleteAnchor(app, 'P', 1), want: [[1000, BLUE, N]],
  },
  {
    name: '国の色が変わる歴史の錨を削除すると、直轄領もその年から国の色になる',
    project: world(TWO, [[1000, GREEN], [1200, BLUE]]),
    at: ['P', 1200], act: (app) => deleteAnchor(app, 'P', 1), want: [[1000, GREEN, N]],
  },
  {
    name: '国の色を、1 つ古い期間の色と同じ色に変えると、直轄領もその年から国の色になる',
    project: world([[1000, GREEN], [1200, PURPLE]], [[1000, BLUE]], {}, true),
    at: ['P', 1200], act: (app) => setFill(app, GREEN), want: [[1000, BLUE, N], [1200, GREEN, N]],
  },
  {
    name: '国の 3 つ目の期間の色を、2 つ目の色と同じ色に変えると、変えた年からだけ国の色になる',
    project: world([[1000, RED], [1200, GREEN], [1400, PURPLE]], [[1000, BLUE]], {}, true),
    at: ['P', 1400], act: (app) => setFill(app, GREEN), want: [[1000, BLUE, N], [1400, GREEN, N]],
  },
  {
    name: '利用者が直した色は、国の色が違う年へ動かしても変えない',
    project: world(TWO, [[1200, BLUE]], { directDomainColorByUser: true }),
    at: ['D', 1300], act: (app) => setYear(app, 'start', 'D', 0, 1100), want: [[1100, BLUE, N]],
  },
];

describe('B1000: 国の色が変わらない年は、直轄領の自動配色の色を残す', () => {
  it('直轄領の歴史の錨を削除した後で国の色を変えても、その年から国の色になる', async () => {
    const app = await editing(world([[1000, GREEN], [1200, PURPLE]], [[1000, BLUE], [1200, BLUE]], {}, true), 'D', 1200);
    await deleteAnchor(app, 'D', 1);
    expect(records(app.store.getState().domain)).toEqual([[1000, BLUE, N]]);
    act(() => app.store.getState().setActiveFeature(fid('P')));
    await app.flush();
    await setFill(app, GREEN);
    expect(records(app.store.getState().domain)).toEqual([[1000, BLUE, N], [1200, GREEN, N]]);
  });

  it.each(CASES)('$name', async ({ project, at: [id, year], act: run, want }) => {
    const app = await editing(project, id, year);
    const before = app.store.getState().domain;
    await run(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.text('app-can-undo')).toBe('1');
    expect(records(app.store.getState().domain)).toEqual(want);

    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toEqual(before);
  });
});

const fillsOf = (root: DomainProject, id: string) =>
  root.histories.find((h) => h.featureId === fid(id))!.series.entries.map((e) =>
    [e.start.year, e.anchor.snapshot.features[0]!.color.fillColor]);
const historyOf = (root: DomainProject, id: string) => root.histories.find((h) => h.featureId === fid(id));

describe('B1000/B587: 新しく存在する直轄領が国の色を使う期間だけの配色', () => {
  it.each([IDS, { P: 'A', H: 'B', D: 'C', W: 'Z' }])('国の番号順にかかわらず、国・直轄領の1100年だけ塗り直す ($P)', async (ids) => {
    const app = await editing(world([[1000, RED], [1200, GREEN]], [[1200, PURPLE]], {}, false, ids), ids.D, 1300);
    const before = app.store.getState().domain;
    await setYear(app,'start',ids.D,0,1100);
    const after = app.store.getState().domain;
    expect(fillsOf(after,ids.P)).toEqual([[1000,RED],[1100,BLUE],[1200,GREEN]]);
    expect(fillsOf(after,ids.D)).toEqual([[1100,BLUE],[1200,PURPLE]]);
    // 色の衝突を国の側だけで解いたので、もとの州・隣国に後の年まで続く色の錨は作らない。
    for (const id of [ids.H,ids.W]) expect(historyOf(after,id)).toBe(historyOf(before,id));
    expect(historyOf(after,ids.P)?.series.entries[2]).toBe(historyOf(before,ids.P)?.series.entries[1]);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z',{ctrlKey:true,code:'KeyZ'});
    expect(app.store.getState().domain).toBe(before);
    await app.key('y',{ctrlKey:true,code:'KeyY'});
    expect(app.store.getState().domain).toBe(after);
  });

  it('国の手動色は優先しない。直轄領の以前の錨も保つ', async () => {
    const app = await editing(world([[1000, RED], [1200, GREEN]], [[1200, PURPLE]], {}, true),'D',1300);
    const before=app.store.getState().domain;
    await setYear(app,'start','D',0,1100);
    const after=app.store.getState().domain;
    expect(historyOf(after,'P')).toBe(historyOf(before,'P'));
    expect(fillsOf(after,'D')).toEqual([[1100,RED],[1200,PURPLE]]);
  });

  it('国の色が元の直轄領の錨の年にも続くときは、国を塗って以前の色を上書きしない', async () => {
    const app=await editing(world([[1000,RED]],[[1200,PURPLE]]),'D',1300);
    const before=app.store.getState().domain;
    await setYear(app,'start','D',0,1100);
    const after=app.store.getState().domain;
    expect(historyOf(after,'P')).toBe(historyOf(before,'P'));
    expect(fillsOf(after,'D')).toEqual([[1100,PURPLE]]);
    expect(fillsOf(after,'H')[0]).toEqual([1000,RED]);
    expect(fillsOf(after,'W')[0]).toEqual([1000,RED]);
  });

  it('直轄領が元の国色を引き継いでいても、書き込みが元の存在の年を越える国は対象にしない', async () => {
    const app=await editing(world([[1000,RED]],[[1200,RED]]),'D',1300);
    const before=app.store.getState().domain;
    await setYear(app,'start','D',0,1100);
    const after=app.store.getState().domain;
    expect(historyOf(after,'P')).toBe(historyOf(before,'P'));
    expect(fillsOf(after,'D')).toEqual([[1100,RED]]);
    expect(fillsOf(after,'H')[0]).toEqual([1000,RED]);
    expect(fillsOf(after,'W')[0]).toEqual([1000,RED]);
  });

  it('国の後の錨があっても、直轄領の既存の別の色を写しただけなら国を優先しない', async () => {
    const app=await editing(world([[1000,RED],[1200,RED,undefined,'キュー']],[[1200,PURPLE]]),'D',1300);
    const before=app.store.getState().domain;
    await setYear(app,'start','D',0,1100);
    const after=app.store.getState().domain;
    expect(historyOf(after,'P')).toBe(historyOf(before,'P'));
    expect(fillsOf(after,'D').every(([,fill])=>fill===PURPLE)).toBe(true);
  });

  it('直轄領が国境を作らないなら、国に色の錨を増やさない', async () => {
    const app=await editing(world([[1000,RED],[1200,GREEN]],[[1200,PURPLE]],{},false,IDS,false),'D',1300);
    const before=app.store.getState().domain;
    await setYear(app,'start','D',0,1100);
    const after=app.store.getState().domain;
    expect(historyOf(after,'P')).toBe(historyOf(before,'P'));
    expect(fillsOf(after,'D')).toEqual([[1100,RED],[1200,PURPLE]]);
  });

  it('利用者が色の印を付けた直轄領のために、国の色を決め直さない', async () => {
    const app=await editing(world([[1000,RED],[1200,GREEN]],[[1200,PURPLE]],{directDomainColorByUser:true}),'D',1300);
    const before=app.store.getState().domain;
    await setYear(app,'start','D',0,1100);
    const after=app.store.getState().domain;
    expect(historyOf(after,'P')).toBe(historyOf(before,'P'));
    expect(fillsOf(after,'D')).toEqual([[1100,PURPLE]]);
  });
});

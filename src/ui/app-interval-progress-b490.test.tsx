// B490: 存続期間の編集（右サイドバーの［保存］・「この年に終わったことにする」・歴史の錨の削除）の確定の計算は、長ければ
// 区切って進む。結果があとから届いても、記録・画面に残る入力・文は、止まらずに計算したときと同じになる。取りやめと
// 断りでは、右サイドバーの未確定変更が残り、もう一度そのまま確定できる。
// 重なりの解決で止まる道は `app-tools-conflict-cancel-b491.test.tsx` の「存続期間の編集」が見る。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { PROCESS_STATUS, type ProcessResult, type ProcessSteps } from '../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { asRingId, asVertexId } from '../domain/ids';
import { serialize, type DomainProject } from '../domain/persistence/index';

import { createLiveIntervalBinding } from './consistency-interval-binding';
import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { buildSetEndIntent } from './property/index';
import { PROPERTY_STRINGS } from './property/messages';
import type { StepRunnerOptions } from './shell/process-progress';
import { PROCESS_PROGRESS_STRINGS } from './shell/strings';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({
  stores: [] as unknown[],
  /** 真の間は、計算が区切りごとに `queued` へ続きを積んで止まる。 */
  sliced: false,
  queued: [] as (() => void)[],
  time: 0,
}));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});
vi.mock('./shell/process-progress', async (importActual) => {
  const actual = await importActual<typeof import('./shell/process-progress')>();
  return { ...actual, runProcessSteps: <T,>(steps: ProcessSteps<T>, options: StepRunnerOptions<T>) =>
    actual.runProcessSteps(steps, harness.sliced
      ? { ...options, now: () => { harness.time += 130; return harness.time; },
        schedule: (run) => { harness.queued.push(run); } }
      : options) };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  harness.sliced = false;
  harness.queued.length = 0;
  vi.restoreAllMocks();
});

const B = leafTile('b', 10, 0, 10, 10);

/** b は 1000 年と 1100 年に歴史の錨を持ち、1300 年で終わる。c は隣の面。 */
function twoAnchors(): DomainProject {
  const c = leafTile('c', 20, 0, 10, 10, undefined, [B]);
  return { ...buildEmptyProject(), histories: [
    history('b', [
      { year: 1000, features: [withName(B.feature, 'ビー')], vertices: B.vertices },
      { year: 1100, end: 1300, features: [withName(B.feature, 'ビー改')], vertices: B.vertices },
    ]),
    history('c', [{ year: 1000, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
  ] };
}

/** b は 1080 年で一度終わり、1100 年に再び現れて 1200 年にも歴史の錨を持つ。 */
const gapped = (): DomainProject => ({ ...buildEmptyProject(), histories: [history('b', [
  { year: 1000, end: 1080, features: [withName(B.feature, 'ビー')], vertices: B.vertices },
  { year: 1100, features: [withName(B.feature, 'ビー改')], vertices: B.vertices },
  { year: 1200, features: [withName(B.feature, 'ビー新')], vertices: B.vertices },
])] });

/** b の上位領域ピーは 1200 年で終わり、b は 1300 年まで残る。b の終わりを外す前に、上位領域が居ないことを確認される。 */
function parentAbsent(): DomainProject {
  const b = leafTile('b', 10, 0, 10, 10, 'p');
  const c = leafTile('c', 20, 0, 10, 10, 'p', [b]);
  return { ...buildEmptyProject(), histories: [
    history('p', [{ year: 1000, end: 1200, features: [withName(aggregate('p', ['b', 'c']), 'ピー')], vertices: [] }]),
    history('b', [{ year: 1000, end: 1300, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
    history('c', [{ year: 1000, end: 1200, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
  ] };
}

/** c が 1400 年に、b と共有する頂点を動かす。b の終わりを 1400 年より後へ延ばすと位置が食い違い、断られる。 */
function diverging(): DomainProject {
  const root = twoAnchors();
  const c = leafTile('c', 20, 0, 10, 10, undefined, [B]);
  const shared = B.vertices.find((v) => c.vertices.some((w) => w.id === v.id))!;
  const moved = c.vertices.map((v) => (v.id === shared.id
    ? { ...v, coordinate: { ...v.coordinate, lon: v.coordinate.lon + 2 } } : v));
  return { ...root, histories: [root.histories[0]!, history('c', [
    { year: 1000, features: [withName(c.feature, 'シー')], vertices: c.vertices },
    { year: 1400, features: [withName(c.feature, 'シー')], vertices: moved },
  ])] };
}

async function mount(project: DomainProject, year = 1150): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  if (app.has('repair-dialog')) await app.click('repair-apply');
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('b')));
  await app.flush();
  return app;
}

const type = (element: HTMLElement, value: string): void => {
  act(() => { fireEvent.change(element, { target: { value } }); });
};
const typeName = (value = '新しい名前'): void => type(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), value);

/** 終わりの年を入れる。 */
async function typeEnd(app: AppBench, anchor: string, year: string): Promise<void> {
  if (!app.has(`anchor-interval-end-${anchor}-year`)) await app.click(`anchor-interval-end-${anchor}-specify`);
  type(screen.getByTestId(`anchor-interval-end-${anchor}-year`), year);
}

/** 時間軸の `index` 番目の歴史の錨の印を右クリックし、項目を選ぶ。 */
async function railItem(app: AppBench, index: number, item: string): Promise<void> {
  const marks = readRailObservation()!.getAnchorMarkPositions();
  act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: marks[index]! }); });
  await app.flush();
  act(() => { fireEvent.click(document.querySelector(`[data-rail-item="${item}"]`)!); });
  await app.flush();
}

interface Case {
  readonly world: () => DomainProject;
  /** 見ている年（既定は 1150 年）。 */
  readonly year?: number;
  /** 右サイドバーへの入力。取りやめた後は残っているので、やり直すときは行わない。 */
  readonly input?: (app: AppBench) => Promise<void>;
  /** 確定の計算を始める操作（確認に答えるまで）。 */
  readonly run: (app: AppBench) => Promise<void>;
}

const save = (app: AppBench): Promise<void> => app.click('save-button');

const COMMITS: readonly (readonly [string, Case])[] = [
  ['［保存］: 存続期間だけ', { world: twoAnchors, input: (app) => typeEnd(app, 'anchor-b-1', '1250'), run: save }],
  ['［保存］: 開始年だけ', {
    world: twoAnchors,
    input: async () => { type(screen.getByTestId('anchor-interval-start-anchor-b-1-year'), '1120'); },
    run: save,
  }],
  ['［保存］: 名前と一緒', {
    world: twoAnchors,
    input: async (app) => {
      typeName();
      await typeEnd(app, 'anchor-b-1', '1250');
    },
    run: save,
  }],
  ['［保存］: 延ばす前の確認に答えた後', {
    world: parentAbsent,
    input: async (app) => {
      typeName();
      await app.click('anchor-interval-end-anchor-b-0-clear');
    },
    run: async (app) => {
      await save(app);
      await app.click('anchor-unend-impact-confirm');
    },
  }],
  ['「この年に終わったことにする」', { world: twoAnchors, run: (app) => app.click('end-here') }],
  ['「この年に終わったことにする」: 入力を捨てると答えた後', {
    world: twoAnchors,
    input: async () => { typeName(); },
    run: async (app) => {
      await app.click('end-here');
      await app.click('draft-discard-confirm-confirm');
    },
  }],
  // 1050 年を見たまま 1200 年で終わらせるので、右サイドバーの編集対象も確定済みの内容も変わらない。
  ['「この年に終わったことにする」: 時間軸の別の年で、入力を捨てると答えた後', {
    world: gapped,
    year: 1050,
    input: async () => { typeName(); },
    run: async (app) => {
      await railItem(app, 2, 'endAtAnchor');
      await app.click('draft-discard-confirm-confirm');
    },
  }],
  ['歴史の錨の削除: 右サイドバー', {
    world: twoAnchors,
    run: async (app) => {
      await app.click('anchor-interval-delete-anchor-b-1');
      await app.click('anchor-delete-impact-confirm');
    },
  }],
  ['歴史の錨の削除: 時間軸', {
    world: twoAnchors,
    run: async (app) => {
      await railItem(app, 1, 'deleteAnchor');
      await app.click('anchor-delete-impact-confirm');
    },
  }],
];

const REFUSALS: readonly (readonly [string, Case])[] = [
  ['［保存］: 存続期間だけ', { world: diverging, input: (app) => typeEnd(app, 'anchor-b-1', '1500'), run: save }],
  // 名前とは一緒に保存できない形なので、存続期間だけの計算を始め、その断りを言う。
  ['［保存］: 名前と一緒にはできず、存続期間だけでも断られる', {
    world: diverging,
    input: async (app) => {
      typeName();
      type(screen.getByTestId('anchor-interval-start-anchor-b-1-year'), '1200');
      await typeEnd(app, 'anchor-b-1', '1500');
    },
    run: save,
  }],
];

/** 残った計算を最後まで回し、回した区切りの数を返す。 */
async function drain(app: AppBench): Promise<number> {
  let slices = 0;
  for (; harness.queued.length > 0 && slices < 200; slices += 1) {
    act(() => harness.queued.shift()!());
    await app.flush();
  }
  expect(harness.queued).toHaveLength(0);
  return slices;
}

/** 右サイドバーに残っている入力の全部。 */
const inputs = (): unknown[] =>
  [...screen.getByTestId('sidebar-panel-properties').querySelectorAll('input, textarea, select')]
    .map((el) => (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')
      ? el.checked : (el as HTMLInputElement).value));

/** 記録・取り消しの枠・文・入力。確定で採番した番号は毎回違うので、出てきた順の番号に置き換える。 */
function outcome(app: AppBench): unknown {
  const minted = new Map<string, string>();
  const text = JSON.stringify(serialize(app.store.getState().domain)).replace(/\b[a-z]+-[0-9a-z]{6,}-\d+/g, (id) => {
    if (!minted.has(id)) minted.set(id, `#${String(minted.size)}`);
    return minted.get(id)!;
  });
  return {
    record: JSON.parse(text) as unknown,
    undo: app.text('app-can-undo'),
    status: app.text('statusbar-result'),
    message: app.text('save-message'),
    row: document.querySelector('[data-testid^="anchor-interval-message-"]')?.textContent ?? '',
    selected: app.store.getState().selection.activeFeature,
    asking: app.has('draft-discard-confirm'),
    inputs: app.has('sidebar-panel-properties') ? inputs() : [],
  };
}

/** 入力してから確定の計算を始め、最初の区切りで返す。 */
async function calculating(c: Case): Promise<{ readonly app: AppBench; readonly before: DomainProject; readonly typed: unknown[] }> {
  const app = await mount(c.world(), c.year);
  await c.input?.(app);
  const before = app.store.getState().domain;
  const typed = inputs();
  harness.sliced = true;
  await c.run(app);
  expect(app.has('edit-process')).toBe(true);
  expect(app.store.getState().domain).toBe(before);
  return { app, before, typed };
}

/** 止まらずに計算したときの結果。 */
async function whole(c: Case): Promise<unknown> {
  const app = await mount(c.world(), c.year);
  await c.input?.(app);
  await c.run(app);
  const out = outcome(app);
  cleanup();
  return out;
}

describe('B490: 存続期間の編集の計算を区切って進める', () => {
  it.each(COMMITS)('%s: 区切って進めても、記録・文・残る入力は、止まらずに計算したときと同じ', async (_n, c) => {
    const expected = await whole(c);
    expect(expected).toMatchObject({ undo: '1' });
    const { app } = await calculating(c);
    expect(await drain(app)).toBeGreaterThan(2);
    expect(app.has('edit-process')).toBe(false);
    expect(outcome(app)).toEqual(expected);
  });

  it.each(COMMITS)('%s: 取りやめると記録されず入力が残り、もう一度そのまま確定できる', async (_n, c) => {
    const expected = await whole(c);
    const { app, before, typed } = await calculating(c);
    await app.click('edit-process-cancel');
    const untouched = (): void => {
      expect(app.has('edit-process')).toBe(false);
      expect(app.store.getState().domain).toBe(before);
      expect(app.text('app-can-undo')).toBe('0');
      expect(app.text('statusbar-result')).toContain(PROCESS_PROGRESS_STRINGS.cancelledEdit);
      expect(app.store.getState().selection.activeFeature).toBe(fid('b'));
      expect(inputs()).toEqual(typed);
    };
    untouched();
    await drain(app);
    untouched();
    harness.sliced = false;
    await c.run(app);
    expect(outcome(app)).toEqual(expected);
  });

  it.each(COMMITS)('%s: 計算の間に記録が変わったら、記録せず、やり直すよう言う', async (_n, c) => {
    const { app, before, typed } = await calculating(c);
    // 画面が操作を止めているので手では変えられない。ほかの口から変わった形を、店を直接書き換えて起こす。
    const changed = { ...before };
    act(() => app.store.setState({ domain: changed }));
    await app.flush();
    await drain(app);
    expect(app.has('edit-process')).toBe(false);
    expect(app.store.getState().domain).toBe(changed);
    expect(app.text('app-can-undo')).toBe('0');
    expect(app.text('statusbar-result')).toContain(PROCESS_PROGRESS_STRINGS.staleEdit);
    expect(inputs()).toEqual(typed);
  });

  it.each(REFUSALS)('%s: 計算の後の断りも、止まらずに計算したときと同じ所で言い、入力が残る', async (_n, c) => {
    const expected = await whole(c);
    expect(expected).toMatchObject({ undo: '0', message: expect.stringContaining('共有している頂点の位置が食い違う') as string });
    const { app, before, typed } = await calculating(c);
    await drain(app);
    expect(app.store.getState().domain).toBe(before);
    expect(outcome(app)).toEqual(expected);
    expect(inputs()).toEqual(typed);
  });

  it('延ばした期間にある歴史の錨が多いほど、計算の区切りも多い', () => {
    const slices = (later: number): number => {
      const c = leafTile('c', 20, 0, 10, 10, undefined, [B]);
      const root: DomainProject = { ...buildEmptyProject(), histories: [
        history('b', [{ year: 1000, end: 1100, features: [B.feature], vertices: B.vertices }]),
        history('c', Array.from({ length: later }, (_, i) =>
          ({ year: 1200 + i, features: [c.feature], vertices: c.vertices }))),
      ] };
      let minted = 0;
      const binding = createLiveIntervalBinding({
        getRoot: () => root,
        nextVertexId: () => asVertexId(`v${String((minted += 1))}`),
        nextRingId: () => asRingId(`r${String((minted += 1))}`),
      });
      const prepared = binding.prepare([buildSetEndIntent(fid('b'), root.histories[0]!.series.entries[0]!.anchor.id, null)]);
      if (!prepared.ok) throw new Error('組み立てが断った');
      harness.sliced = true;
      let result: ProcessResult<DomainProject> | undefined;
      binding.startProcessWithProgress(prepared.proposal, {
        isCurrent: () => true, onProgress: () => {}, onFinished: (r) => { result = r; },
      });
      let count = 0;
      for (; harness.queued.length > 0; count += 1) harness.queued.shift()!();
      expect(result?.status).toBe(PROCESS_STATUS.Committed);
      return count;
    };
    expect(slices(80)).toBeGreaterThan(slices(20));
  });
});

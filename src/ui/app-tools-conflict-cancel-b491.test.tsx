// B491 の残り: 分割・穴あけ・結合・所属変更で重なりの解決の画面が出たとき、［キャンセル］か Esc で閉じたら確定を
// 押す前の状態へ戻る（所有者の裁定。追加は `app-add-conflict-cancel-b491.test.tsx`）。分割と穴あけは点を打っている
// 途中に、結合と所属変更は対象を選択したまま戻り、もう一度進むと以前入力した名前や選択が残っている。［適用］の
// 計算が進んでいる間に閉じても同じで、残った計算は記録に入らない（B490。輪郭のツールと、描きかけを持たない面・
// 頂点の移動・頂点の削除・存続期間の編集も確認する。これらは操作前の状態へ戻る）。実際の App と確定の手続きで
// 確認する（差し替えるのはストアの控えと、B490 で計算を区切るための時計と描画の予約だけ）。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { ProcessSteps } from '../domain/consistency';
import { createCoordinate } from '../domain/coordinate';
import { asRingId, asVertexId } from '../domain/ids';
import { serialize, type DomainProject } from '../domain/persistence';
import { checkConsistency } from '../domain/persistence/consistency';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { RESOLVED_STRINGS } from './conflict/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench, typeInto } from './fixtures-app-bench';
import { KNIFE_TOOL_TEXT } from './knife/strings';
import { pressRaw, runScheduled, settleOutsideAct } from './fixtures-raw-input';
import { latestStore } from './fixtures-store-capture';
import type { StepRunnerOptions } from './shell/process-progress';
import { readProjectDrawing } from './shell/project-drawing';
import { PROCESS_PROGRESS_STRINGS } from './shell/strings';

const harness = vi.hoisted(() => ({
  /** 真の間は、計算が区切りごとに `queued` へ続きを積んで止まる。 */
  sliced: false,
  queued: [] as (() => void)[],
  time: 0,
  close: null as null | (() => Promise<boolean>),
}));
vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

vi.mock('./shell/process-progress', async (importActual) => {
  const actual = await importActual<typeof import('./shell/process-progress')>();
  return { ...actual, runProcessSteps: <T,>(steps: ProcessSteps<T>, options: StepRunnerOptions<T>) =>
    actual.runProcessSteps(steps, harness.sliced
      ? { ...options, now: () => { harness.time += 130; return harness.time; },
        schedule: (run) => { harness.queued.push(run); } }
      : options) };
});

// 画面全体を描画して計算を何十回も進めるので、PC の負荷が高いと 1 件が既定の 5 秒を超える。タイムアウトすると後続の
// テストも続けて失敗する。

afterEach(() => {
  cleanup();
  harness.sliced = false;
  harness.queued.length = 0;
  vi.restoreAllMocks();
});

/** t は 2000 年に西半分（0〜15 度）へ縮む。西側を切り離す・くり抜くと、新しい地物が 2000 年の t と重なる。 */
function shrinkingWorld(): DomainProject {
  const t = leafTile('t', 0, 0, 30, 20);
  const small = leafTile('t', 0, 0, 15, 20);
  const far = leafTile('far', 60, 40, 30, 20);
  return { ...buildEmptyProject(), histories: [
    history('t', [
      { year: 1000, features: [t.feature], vertices: t.vertices },
      { year: 2000, features: [small.feature], vertices: small.vertices },
    ]),
    history('far', [{ year: 1000, features: [far.feature], vertices: far.vertices }]),
  ] };
}

/**
 * c は 1300 年から b の場所まで広がり、b と重なっている（開くときの修復で「重なりを残す」）。a と b の合体は、できた
 * 国が 1300 年から c と重なる。a と d の合体は重ならない。`bEnds` が真なら、b は 1200 年で終わり、c と重ならない
 * （b の終わりを外すと 1300 年から重なる）。
 */
function mergeWorld(bEnds = false): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
  const c = leafTile('c', 20, 0, 10, 10, undefined, [b]);
  const wide = leafTile('c', 12, 0, 18, 10);
  const d = leafTile('d', -10, 0, 10, 10, undefined, [a]);
  const far = leafTile('far', 60, 40, 10, 10);
  return { ...buildEmptyProject(), histories: [
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, ...(bEnds ? { end: 1200 } : {}), features: [b.feature], vertices: b.vertices }]),
    history('c', [
      { year: 1000, features: [c.feature], vertices: c.vertices },
      { year: 1300, features: [wide.feature], vertices: wide.vertices },
    ]),
    history('d', [{ year: 1000, features: [d.feature], vertices: d.vertices }]),
    history('far', [{ year: 1000, features: [far.feature], vertices: far.vertices }]),
  ] };
}

/**
 * y は p の東の端に重なっている（開くときの修復で「重なりを残す」）。西隣の x を p の下へ移すと、p の土地が新しい
 * 直轄領になって y と重なる。far の下へ移すなら重ならない。
 */
function reparentWorld(): DomainProject {
  const p = leafTile('p', 0, 0, 40, 40);
  const x = leafTile('x', -10, 0, 10, 40, undefined, [p]);
  const y = leafTile('y', 30, 0, 10, 40, undefined, [p]);
  const far = leafTile('far', 60, 40, 10, 10);
  return { ...buildEmptyProject(), histories: [p, x, y, far].map((tile) =>
    history(String(tile.feature.id), [{ year: 1150, features: [tile.feature], vertices: tile.vertices }])) };
}

async function mount(world: DomainProject): Promise<AppBench> {
  const app = await mountApp(latestStore, world, ({ api }) => {
    Object.assign(api, { onCloseRequest: (run: () => Promise<boolean>) => {
      harness.close = run;
      return () => {};
    } });
  }, { waitForCommit: false });
  if (app.has('repair-dialog')) await app.click('repair-apply');
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(1150);
  await app.click('mode-view');
  return app;
}

const value = (testId: string): string => (screen.getByTestId(testId) as HTMLInputElement).value;
const checked = (testId: string): boolean => (screen.getByTestId(testId) as HTMLInputElement).checked;
const flow = (testId: string): string | null => screen.queryByTestId(testId)?.getAttribute('data-flow') ?? null;

interface ToolCase {
  readonly tool: string;
  readonly world: () => DomainProject;
  /** 道具を構えて、確定を押せる所まで進める（重なる形）。 */
  readonly draw: (app: AppBench) => Promise<void>;
  /** 確定を押して、名前や行き先を入れる所まで進める。 */
  readonly open: (app: AppBench) => Promise<void>;
  readonly fill: (app: AppBench) => Promise<void>;
  readonly commit: string;
  /** 入れた中身の今の状態。`filled` か `empty` と比べる。 */
  readonly entered: () => Record<string, string | boolean>;
  readonly filled: Record<string, string | boolean>;
  readonly empty: Record<string, string | boolean>;
  /** 確定を押す前の、打った点・選んだ対象。 */
  readonly draft: (app: AppBench) => Record<string, string | null>;
  readonly drawn: Record<string, string | null>;
  readonly cancelledText: string;
  /** 重ならない形へ直す。 */
  readonly mend: (app: AppBench) => Promise<void>;
  /** 描きかけ・対象を手放して、重ならない別の相手でもう一度進める。 */
  readonly another: (app: AppBench) => Promise<void>;
  readonly hasDiscardConfirm: string | null;
}

const PROPERTIES = {
  fill: async (app: AppBench) => {
    await typeInto(app, 'add-name', '新しい片');
    await typeInto(app, 'add-kind-label', '州');
  },
  commit: 'add-save',
  entered: () => ({ name: value('add-name'), kind: value('add-kind-label') }),
  filled: { name: '新しい片', kind: '州' },
  empty: { name: '', kind: '' },
  cancelledText: RESOLVED_STRINGS.cancelledBackToDrawing,
};

const TOOLS: Record<'分割' | '穴あけ' | '結合' | '所属変更', ToolCase> = {
  分割: {
    ...PROPERTIES,
    tool: 'edit.knife',
    world: shrinkingWorld,
    draw: async (app) => {
      await app.click('tool-edit.knife');
      await app.tap('knife-input-layer', 5, 10);
      await app.tap('knife-input-layer', 10, 25);
      await app.tap('knife-input-layer', 10, -5);
    },
    open: async (app) => {
      await app.click('knife-confirm-cut');
      await waitFor(() => expect(app.has('knife-confirm-inheritor')).toBe(true));
      await app.click('knife-confirm-inheritor');
    },
    draft: (app) => ({ flow: flow('knife-tool'), points: app.text('knife-point-count') }),
    drawn: { flow: 'drawing-cut', points: '2' },
    mend: async (app) => {
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      await app.tap('knife-input-layer', 20, 25);
      await app.tap('knife-input-layer', 20, -5);
    },
    another: async (app) => {
      await app.tap('knife-input-layer', 65, 50);
      await app.tap('knife-input-layer', 70, 65);
      await app.tap('knife-input-layer', 70, 35);
    },
    hasDiscardConfirm: 'knife-draft-discard',
  },
  穴あけ: {
    ...PROPERTIES,
    tool: 'edit.drill',
    world: shrinkingWorld,
    draw: async (app) => {
      await app.click('tool-edit.drill');
      await app.tap('drill-input-layer', 5, 10);
      for (const [x, y] of [[3, 5], [9, 5], [6, 12]] as const) await app.tap('drill-input-layer', x, y);
    },
    open: (app) => app.click('drill-confirm'),
    draft: (app) => ({ flow: flow('drill-tool'), points: app.text('drill-vertex-count') }),
    drawn: { flow: 'drawing-region', points: '3' },
    mend: async (app) => {
      for (let i = 0; i < 3; i += 1) await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      for (const [x, y] of [[20, 5], [26, 5], [23, 12]] as const) await app.tap('drill-input-layer', x, y);
    },
    another: async (app) => {
      await app.tap('drill-input-layer', 65, 50);
      for (const [x, y] of [[65, 45], [75, 45], [70, 55]] as const) await app.tap('drill-input-layer', x, y);
    },
    hasDiscardConfirm: 'drill-draft-discard',
  },
  結合: {
    tool: 'edit.merge',
    world: () => mergeWorld(),
    draw: async (app) => {
      await app.click('tool-edit.merge');
      await app.tap('merge-input-layer', 5, 5);
      await app.tap('merge-input-layer', 15, 5);
    },
    open: (app) => app.click('merge-confirm'),
    fill: async (app) => {
      await app.click('merge-parent-create');
      await typeInto(app, 'merge-parent-create-name', '連合');
      await app.click('merge-property-new');
      await typeInto(app, 'merge-property-new-name', '合わせた国');
    },
    commit: 'merge-options-confirm',
    entered: () => ({
      create: checked('merge-parent-create'),
      parent: app0('merge-parent-create-name'),
      fresh: checked('merge-property-new'),
      name: app0('merge-property-new-name'),
    }),
    filled: { create: true, parent: '連合', fresh: true, name: '合わせた国' },
    empty: { create: false, parent: '', fresh: false, name: '' },
    draft: (app) => ({ flow: flow('merge-tool'), targets: app.text('merge-target-count') }),
    drawn: { flow: 'selecting', targets: '2' },
    cancelledText: RESOLVED_STRINGS.cancelledBackToTool,
    mend: async (app) => {
      await app.tap('merge-input-layer', 15, 5);
      await app.tap('merge-input-layer', -5, 5);
    },
    another: async (app) => {
      await app.tap('merge-input-layer', 5, 5);
      await app.tap('merge-input-layer', -5, 5);
    },
    hasDiscardConfirm: null,
  },
  所属変更: {
    tool: 'edit.reparent',
    world: reparentWorld,
    draw: async (app) => {
      await app.click('tool-edit.reparent');
      await app.tap('reparent-input-layer', -5, 5);
      await app.tap('reparent-input-layer', 5, 5);
    },
    open: (app) => app.click('reparent-confirm'),
    fill: (app) => typeInto(app, 'reparent-direct-domain-name', '残りの土地'),
    commit: 'reparent-options-confirm',
    entered: () => ({ existing: checked('reparent-parent-existing'), rest: app0('reparent-direct-domain-name') }),
    filled: { existing: true, rest: '残りの土地' },
    empty: { existing: true, rest: '' },
    draft: (app) => ({ flow: flow('reparent-tool'), target: app.text('reparent-target'), parent: app.text('reparent-parent') }),
    drawn: { flow: 'pick-parent', target: 'x', parent: 'p' },
    cancelledText: RESOLVED_STRINGS.cancelledBackToTool,
    mend: (app) => app.tap('reparent-input-layer', 65, 45),
    another: async (app) => {
      await app.tap('reparent-input-layer', -5, 5);
      await app.tap('reparent-input-layer', 65, 45);
    },
    hasDiscardConfirm: null,
  },
};

/** 欄が出ていなければ空と読む。 */
function app0(testId: string): string {
  return screen.queryByTestId(testId) === null ? '' : value(testId);
}

const ALL = Object.entries(TOOLS);
const CLOSERS = [
  ['［キャンセル］', (app: AppBench) => app.click('conflict-cancel')],
  ['Esc', (app: AppBench) => app.key('Escape')],
] as const;
const ALL_CLOSERS = ALL.flatMap(([name, c]) => CLOSERS.map(([label, close]) => [name, label, c, close] as const));

async function commit(app: AppBench, c: ToolCase): Promise<void> {
  // 所属変更は、記録の予告の試しが終わるまで確定を押せない（B466）。
  await waitFor(() => expect(screen.getByTestId(c.commit)).not.toBeDisabled());
  await app.click(c.commit);
  await app.flush();
}

async function toConflict(c: ToolCase): Promise<AppBench> {
  const app = await mount(c.world());
  await c.draw(app);
  expect(c.draft(app)).toEqual(c.drawn);
  await c.open(app);
  await c.fill(app);
  expect(c.entered()).toEqual(c.filled);
  await commit(app, c);
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
  return app;
}

/** 重なりは 1 件だけの世界。先の地物を残す側を選んで［適用］を押す。 */
async function pressApply(app: AppBench): Promise<void> {
  const choices = document.querySelectorAll('[data-testid="conflict-dialog"] input[data-testid^="policy-"]');
  expect(choices).toHaveLength(2);
  act(() => { fireEvent.click(choices[0]!); });
  await app.flush();
  await app.click('conflict-apply');
}

async function applyConflict(app: AppBench): Promise<void> {
  await pressApply(app);
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
}

describe('B590: 重なりを解決して確定した後は、同じツールへ戻っても対象は未選択から始まる', () => {
  it.each(ALL.filter(([name]) => name !== '穴あけ'))('%s: 確定した地物は選択されているが、対象にはならない', async (_name, c) => {
    const app = await toConflict(c);
    await applyConflict(app);
    const { activeTool, selection } = app.store.getState();
    expect(activeTool).toBe(c.tool);
    expect(selection.activeFeature).not.toBeNull();
    const cleared = {
      'edit.knife': { flow: 'selecting-target', points: '0' },
      'edit.merge': { flow: 'selecting', targets: '0' },
      'edit.reparent': { flow: 'pick-target', target: '', parent: '' },
    }[c.tool as 'edit.knife' | 'edit.merge' | 'edit.reparent'];
    expect(c.draft(app)).toEqual(cleared);
  });
});

/** 入れ替わった書類で同じツールを有効にし、別の 1 件を進めて、欄が空なのを確認する。 */
async function again(app: AppBench, c: ToolCase): Promise<void> {
  await app.moveTo(1150);
  if (app.store.getState().mode === 'view') await app.click('mode-view');
  await app.click(`tool-${c.tool}`);
  expect(c.draft(app)).not.toEqual(c.drawn);
  await c.another(app);
  await c.open(app);
  expect(c.entered()).toEqual(c.empty);
}

/**
 * 押しっぱなしの Enter の繰り返し 1 回。止められなければ、フォーカスがあるボタンが押される（ブラウザの既定の
 * 動作）。
 */
async function heldEnter(app: AppBench): Promise<void> {
  const at = document.activeElement ?? document.body;
  let allowed = true;
  act(() => { allowed = fireEvent.keyDown(at, { key: 'Enter', code: 'Enter', repeat: true }); });
  if (allowed && at instanceof HTMLButtonElement && at.isConnected) act(() => { fireEvent.click(at); });
  await app.flush();
}

describe('B491: 重なりの解決の画面を閉じたら、確定を押す前へ戻る', () => {
  it.each(ALL_CLOSERS)('%s・%s: 打った点・選んだ対象が残り、記録も道具も変わらず、何が残ったかを言う', async (_n, _l, c, close) => {
    const app = await toConflict(c);
    const before = app.store.getState().domain;
    const undo = app.text('app-can-undo');
    await close(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('app-can-undo')).toBe(undo);
    expect(app.store.getState().activeTool).toBe(c.tool);
    expect(c.draft(app)).toEqual(c.drawn);
    expect(app.has('add-property-form')).toBe(false);
    expect(app.text('statusbar-result')).toContain(c.cancelledText);
  });

  it.each(ALL_CLOSERS)('%s・%s: もう一度進むと、前に入れた名前・選択が入っている', async (_n, _l, c, close) => {
    const app = await toConflict(c);
    await close(app);
    await c.open(app);
    expect(c.entered()).toEqual(c.filled);
  });

  it.each(ALL)('%s: 止まる・やめるを 3 回繰り返しても崩れず、適用すれば 1 手で記録され、道具は構え直される', async (_n, c) => {
    const app = await toConflict(c);
    const before = app.store.getState().domain;
    for (let round = 0; round < 3; round += 1) {
      await CLOSERS[round % 2]![1](app);
      expect(c.draft(app)).toEqual(c.drawn);
      await c.open(app);
      expect(c.entered()).toEqual(c.filled);
      await commit(app, c);
      await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    }
    await applyConflict(app);
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.store.getState().activeTool).toBe(c.tool);
    expect(c.draft(app)).not.toEqual(c.drawn);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before);
  });

  it.each(ALL)('%s: 戻ってから重ならない形へ直すと、普通に確定できる', async (_n, c) => {
    const app = await toConflict(c);
    const before = app.store.getState().domain;
    await app.click('conflict-cancel');
    await c.mend(app);
    await c.open(app);
    if (c.commit === 'add-save') await c.fill(app);
    await commit(app, c);
    await waitFor(() => expect(app.store.getState().domain).not.toBe(before));
    expect(app.has('conflict-dialog')).toBe(false);
  });

  it.each(ALL)('%s: Esc を押しっぱなしにして閉じても、戻った描きかけ・対象は残る', async (_n, c) => {
    const app = await toConflict(c);
    await app.key('Escape');
    for (let i = 0; i < 5; i += 1) await app.key('Escape', { repeat: true });
    expect(app.store.getState().activeTool).toBe(c.tool);
    expect(c.draft(app)).toEqual(c.drawn);
    if (c.hasDiscardConfirm !== null) expect(app.has(`${c.hasDiscardConfirm}-confirm`)).toBe(false);
    // 離して押し直した Esc は、今までどおり 1 段戻る（描きかけなら確認する、対象なら選択を
    // 解除する）。
    await app.key('Escape');
    if (c.hasDiscardConfirm !== null) expect(app.has(`${c.hasDiscardConfirm}-confirm`)).toBe(true);
    else expect(c.draft(app)).not.toEqual(c.drawn);
  });

  it.each(ALL)('%s: ［キャンセル］で Enter を押しっぱなしにしても、確定へ進まない', async (_n, c) => {
    const app = await toConflict(c);
    act(() => { screen.getByTestId('conflict-cancel').focus(); });
    await app.click('conflict-cancel');
    for (let i = 0; i < 5; i += 1) await heldEnter(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.has('merge-options-dialog') || app.has('reparent-options-dialog')).toBe(false);
    expect(c.draft(app)).toEqual(c.drawn);
  });

  it.each(ALL)('%s: 戻った後に道具を替えて戻ると、前の名前・選択は入らない', async (_n, c) => {
    const app = await toConflict(c);
    await app.click('conflict-cancel');
    await app.click('tool-edit.select');
    if (c.hasDiscardConfirm !== null) {
      // 普通の描きかけとして、道具を替える前に聞く。［続ける］なら点が残る。
      expect(app.has(`${c.hasDiscardConfirm}-confirm`)).toBe(true);
      await app.click(`${c.hasDiscardConfirm}-no`);
      expect(c.draft(app)).toEqual(c.drawn);
      await app.click('tool-edit.select');
      await app.click(`${c.hasDiscardConfirm}-yes`);
    }
    expect(app.store.getState().activeTool).toBe('edit.select');
    // `another` は対象を地図で選ぶところから始まるので、選択を外しておく（B590）。
    act(() => app.store.getState().setActiveFeature(null));
    await app.flush();
    await app.click(`tool-${c.tool}`);
    await c.another(app);
    await c.open(app);
    expect(c.entered()).toEqual(c.empty);
  });

  it.each(ALL)('%s: 適用で確定した後の次の 1 件に、前の名前・選択は入らない', async (_n, c) => {
    const app = await toConflict(c);
    await app.click('conflict-cancel');
    await c.open(app);
    await commit(app, c);
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    await applyConflict(app);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    await app.moveTo(1150);
    await c.another(app);
    await c.open(app);
    expect(c.entered()).toEqual(c.empty);
  });

  it.each(ALL)('%s: 画面が出ている間に書類が入れ替わると、画面も描きかけも前の名前・選択も残らない', async (_n, c) => {
    const app = await toConflict(c);
    // 画面が出ている間は開く操作が効かないため、入れ替えはストアのメソッドで起こす（先に要求した読み込みが
    // 後から届く状況）。
    act(() => app.store.getState().reflectLoadedProject(c.world(), {}));
    await app.flush();
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().activeTool).toBeNull();
    expect(readProjectDrawing(app.store)).toBeNull();
    await again(app, c);
  });

  it.each(ALL)('%s: 戻った後に書類を開くと、描きかけも前の名前・選択も残らない', async (_n, c) => {
    const app = await toConflict(c);
    await app.drop(c.world());
    expect(app.has('conflict-dialog')).toBe(true);
    await app.click('conflict-cancel');
    await app.drop(c.world());
    if (c.hasDiscardConfirm !== null) {
      expect(app.has('unsaved-dialog')).toBe(true);
      await app.click('unsaved-discard');
    }
    if (app.has('repair-dialog')) await app.click('repair-apply');
    expect(app.store.getState().activeTool).toBeNull();
    expect(readProjectDrawing(app.store)).toBeNull();
    await again(app, c);
  });

  it.each(ALL.filter(([, c]) => c.hasDiscardConfirm !== null))('%s: 戻った描きかけは終了の確認に数え、年を動かすと聞く', async (_n, c) => {
    const app = await toConflict(c);
    await app.click('conflict-cancel');
    expect(readProjectDrawing(app.store)).not.toBeNull();
    await app.moveTo(1160);
    expect(app.has(`${c.hasDiscardConfirm!}-confirm`)).toBe(true);
    await app.click(`${c.hasDiscardConfirm!}-no`);
    expect(app.store.getState().currentTime.year).toBe(1150);
    expect(c.draft(app)).toEqual(c.drawn);
    await app.moveTo(1160);
    await app.click(`${c.hasDiscardConfirm!}-yes`);
    expect(app.store.getState().currentTime.year).toBe(1160);
    // 対象は選択したまま。別の線を引いても、破棄した線に付けた名前は入らない。
    expect(c.draft(app)['points']).toBe('0');
    await c.mend(app);
    await c.open(app);
    expect(c.entered()).toEqual(c.empty);
  });
});

describe('B491: 道具ごとの戻り方', () => {
  it('分割: 最後の点を戻し、点を足して確定し直せる', async () => {
    const c = TOOLS.分割;
    const app = await toConflict(c);
    const before = app.store.getState().domain;
    await app.click('conflict-cancel');
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.text('knife-point-count')).toBe('1');
    expect(app.store.getState().domain).toBe(before);
    await app.tap('knife-input-layer', 12, -5);
    expect(app.text('knife-point-count')).toBe('2');
    await c.open(app);
    expect(c.entered()).toEqual(c.filled);
  });

  it('B581: 分割の重なりを解決して確定しても、形が変わったとは言わない', async () => {
    const app = await toConflict(TOOLS.分割);
    const before = app.store.getState().domain;
    const choice = document.querySelector('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')!;
    act(() => { fireEvent.click(choice); });
    await app.flush();
    await settleOutsideAct(() => screen.getByTestId('conflict-apply').click(), 300);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.text('option-bar-next-step')).not.toBe(KNIFE_TOOL_TEXT.targetShapeChanged);
  });

  it('穴あけ: 最後の点を戻し、点を足して確定し直せる', async () => {
    const c = TOOLS.穴あけ;
    const app = await toConflict(c);
    await app.click('conflict-cancel');
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.text('drill-vertex-count')).toBe('2');
    await app.tap('drill-input-layer', 6, 15);
    expect(app.text('drill-vertex-count')).toBe('3');
    await c.open(app);
    expect(c.entered()).toEqual(c.filled);
  });

  it.each(['分割', '穴あけ'] as const)('%s: 点を全部戻して引き直したら、前の名前は入れない', async (name) => {
    const c = TOOLS[name];
    const app = await toConflict(c);
    await app.click('conflict-cancel');
    await c.mend(app);
    await c.open(app);
    expect(c.entered()).toEqual(c.empty);
  });

  it('結合: 引き継ぎ元と既にある上位領域の選択も戻る', async () => {
    const c = TOOLS.結合;
    const app = await mount(c.world());
    await c.draw(app);
    await c.open(app);
    await app.click('merge-parent-existing');
    await typeInto(app, 'merge-parent-existing-pick', 'far');
    await typeInto(app, 'merge-property-inherit-pick', 'b');
    await commit(app, c);
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    await app.click('conflict-cancel');
    await c.open(app);
    expect(checked('merge-parent-existing')).toBe(true);
    expect(value('merge-parent-existing-pick')).toBe('far');
    expect(value('merge-property-inherit-pick')).toBe('b');
    await app.click('merge-options-cancel');
    // 引き継ぎ元に選んだ b を対象から外すと、引き継ぎ元は残った対象の先頭になる。
    await app.tap('merge-input-layer', 15, 5);
    await app.tap('merge-input-layer', -5, 5);
    await c.open(app);
    expect(value('merge-property-inherit-pick')).toBe('a');
    expect(value('merge-parent-existing-pick')).toBe('far');
    await app.click('merge-options-cancel');
    // 置き場に選んだ far を対象に加えると、もう候補にないので「最上位（なし）」に戻る。
    await app.tap('merge-input-layer', 65, 45);
    await c.open(app);
    expect(checked('merge-parent-none')).toBe(true);
  });

  it('結合: 一覧の印から来た対象も残り、画面が出ている間の Esc の繰り返しで印も対象も消えない', async () => {
    const c = TOOLS.結合;
    const app = await mount(c.world());
    act(() => app.store.getState().setFeatureMarks([fid('a'), fid('b')]));
    await app.click('tool-edit.merge');
    await c.open(app);
    await commit(app, c);
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    await app.key('Escape');
    for (let i = 0; i < 5; i += 1) await app.key('Escape', { repeat: true });
    expect(app.store.getState().activeTool).toBe('edit.merge');
    expect(c.draft(app)).toEqual(c.drawn);
    expect(app.store.getState().ledger.marked).toHaveLength(2);
  });

  it('所属変更: 一覧の印から来た対象も、押しっぱなしの Esc で道具ごと消えない', async () => {
    const c = TOOLS.所属変更;
    const app = await mount(c.world());
    act(() => app.store.getState().setFeatureMarks([fid('x')]));
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', 5, 5);
    await c.open(app);
    await commit(app, c);
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    await app.key('Escape');
    for (let i = 0; i < 5; i += 1) await app.key('Escape', { repeat: true });
    expect(app.store.getState().activeTool).toBe('edit.reparent');
    expect(c.draft(app)).toEqual(c.drawn);
  });

  it('所属変更: 新しく作る上位領域の名前・種別・置き場も戻る。別の枝で開き直したら、その枝で開く', async () => {
    const c = TOOLS.所属変更;
    const app = await mount(c.world());
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', -5, 5);
    await app.click('reparent-create-parent');
    await typeInto(app, 'reparent-parent-create-name', '辺境');
    await typeInto(app, 'reparent-parent-create-kind', '総督府');
    await app.click('reparent-create-terminal-under');
    await app.click('reparent-create-terminal-pick-item-p');
    await commit(app, c);
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    await app.click('conflict-cancel');
    expect(app.text('reparent-target')).toBe('x');
    await app.click('reparent-confirm');
    expect(checked('reparent-parent-create')).toBe(true);
    expect(value('reparent-parent-create-name')).toBe('辺境');
    expect(value('reparent-parent-create-kind')).toBe('総督府');
    expect(checked('reparent-create-terminal-under')).toBe(true);
    // 何も選び直さずに確定すれば、同じ重なりで止まる（置き場も戻っている）。
    await commit(app, c);
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    await app.click('conflict-cancel');
    await app.click('reparent-confirm-none');
    expect(checked('reparent-parent-none')).toBe(true);
    await app.click('reparent-options-cancel');
    // 地図で行き先を選び直したら、既存から選ぶ枝で、その行き先が入る。
    await app.tap('reparent-input-layer', 65, 45);
    await app.click('reparent-confirm');
    expect(checked('reparent-parent-existing')).toBe(true);
  });
});

/** 重なりの解決で止まる所まで進める手順と、確定を押す前の姿。 */
interface PausedCase {
  readonly tool: string;
  readonly stop: () => Promise<AppBench>;
  /** 取りやめた後、もう一度重なりの解決まで進める。 */
  readonly again: (app: AppBench) => Promise<void>;
  readonly draft: (app: AppBench) => Record<string, string | null>;
  readonly drawn: Record<string, string | null>;
  readonly cancelledText: string;
}

async function reopen(app: AppBench, confirm: () => Promise<void>): Promise<void> {
  await confirm();
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
}

/** `far` は重なりと関わらない面。計算途中の取り消しを確認するテストで、先に 1 手動かす。 */
function worldOf(...tiles: readonly ReturnType<typeof leafTile>[]): DomainProject {
  return { ...buildEmptyProject(), histories: [...tiles, leafTile('far', 60, 40, 10, 10)].map((tile) =>
    history(String(tile.feature.id), [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])) };
}

/** a の上の辺に切れ込み（先は (10,8)）があり、b がその切れ込みに立っている。切れ込みの先を消すと重なる。 */
function notchedWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 20, 20);
  if (a.feature.kind !== 'leaf') throw new Error('末端地物のはず');
  const notch = createVertex(asVertexId('v-a-notch'), createCoordinate(10, 8));
  const [bottomLeft, bottomRight, topRight, topLeft] = a.vertices.map((v) => v.id);
  const ring = createTerritoryRing(asRingId('r-a'), [bottomLeft!, bottomRight!, topRight!, notch.id, topLeft!]);
  return worldOf(
    { feature: { ...a.feature, shape: createShape([ring]) }, vertices: [...a.vertices, notch] },
    leafTile('b', 8, 14, 4, 20),
  );
}

/** 描きかけを持たない操作の手順。`arm` は対象を選んでツールを有効にする所まで。 */
interface EditCase extends PausedCase {
  readonly world: () => DomainProject;
  readonly arm: (app: AppBench) => Promise<void>;
  /** 構えた後の操作だけ（重なりの解決の画面は待たない）。 */
  readonly run: (app: AppBench) => Promise<void>;
}

/** 描きかけを持たない操作。確定を押す前の状態は、選択している地物と頂点。 */
function editCase(
  tool: string,
  world: () => DomainProject,
  selected: { readonly feature: string; readonly vertices?: readonly string[] },
  run: (app: AppBench) => Promise<void>,
): EditCase {
  const vertices = selected.vertices ?? [];
  const arm = async (app: AppBench): Promise<void> => {
    act(() => app.store.getState().setActiveFeature(fid(selected.feature)));
    await app.flush();
    if (app.store.getState().activeTool !== tool) await app.click(`tool-${tool}`);
    if (vertices.length > 0) {
      act(() => app.store.getState().replaceVertexSelection(fid(selected.feature), vertices.map(asVertexId)));
      await app.flush();
    }
  };
  return {
    tool,
    world,
    arm,
    run,
    stop: async () => {
      const app = await mount(world());
      await arm(app);
      await reopen(app, () => run(app));
      return app;
    },
    again: (app) => reopen(app, () => run(app)),
    draft: (app) => {
      const { selection } = app.store.getState();
      return { feature: selection.activeFeature, vertices: [...selection.vertexIds].join(',') };
    },
    drawn: { feature: selected.feature, vertices: vertices.join(',') },
    cancelledText: RESOLVED_STRINGS.cancelled,
  };
}

const EDITS: readonly (readonly [string, EditCase])[] = [
  ['面の移動', editCase('edit.move', () => worldOf(leafTile('a', 0, 0, 10, 10), leafTile('b', 30, 0, 10, 10)),
    { feature: 'a' }, (app) => app.drag([5, 5], [30, 8]))],
  // 角を b の上を通して引く。通り道は b に触れないが、引かれた辺が b を横切る。
  ['頂点の移動', editCase('edit.vertex', () => worldOf(leafTile('a', 0, 0, 10, 10), leafTile('b', 20, -5, 6, 16)),
    { feature: 'a', vertices: ['v-a-2'] }, (app) => app.drag([10, 10], [45, 25]))],
  ['頂点の削除', editCase('edit.vertex', notchedWorld, { feature: 'a', vertices: ['v-a-notch'] }, async (app) => {
    await app.key('Delete', { code: 'Delete' });
    await app.click('vertex-delete-impact-confirm');
  })],
  ['存続期間の編集', editCase('edit.select', () => mergeWorld(true), { feature: 'b' },
    async (app) => {
      // やめた後は「継続中」の入力が残っているので、もう一度［保存］を押すだけでよい（B29）。
      if (!app.has('anchor-interval-end-anchor-b-0-open')) await app.click('anchor-interval-end-anchor-b-0-clear');
      await app.click('save-button');
    })],
];

/** 輪郭のツールの手順。`arm` は確定を押す手前まで進め、`run` は最後の 1 押しだけを行う。 */
function ringCase(
  world: () => DomainProject,
  arm: (app: AppBench) => Promise<void>,
  run: (app: AppBench) => Promise<void>,
  drawn: { readonly flow: string; readonly points: string },
): EditCase {
  return {
    tool: 'edit.ring',
    world,
    arm,
    run,
    stop: async () => {
      const app = await mount(world());
      await arm(app);
      await reopen(app, () => run(app));
      return app;
    },
    again: (app) => reopen(app, () => run(app)),
    draft: (app) => ({ flow: flow('ring-edit-tool'), points: app.text('ring-edit-vertex-count') }),
    drawn,
    cancelledText: RESOLVED_STRINGS.cancelledBackToTool,
  };
}

/** a の穴の中に b が立っている。穴を消すと重なる。 */
function holedWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 30, 30);
  if (a.feature.kind !== 'leaf') throw new Error('末端地物のはず');
  const hole = ([[8, 8], [8, 22], [22, 22], [22, 8]] as const).map(([lon, lat], i) =>
    createVertex(asVertexId(`v-a-hole-${String(i)}`), createCoordinate(lon, lat)));
  const outer = a.feature.shape.rings[0]!;
  const shape = createShape([outer, createHoleRing(asRingId('r-a-hole'), hole.map((v) => v.id), outer.id)]);
  return worldOf({ feature: { ...a.feature, shape }, vertices: [...a.vertices, ...hole] }, leafTile('b', 12, 12, 6, 6));
}

const RINGS: readonly (readonly [string, EditCase])[] = [
  // a の飛び地として、b を横切る帯を描く。
  ['飛び地の追加', ringCase(() => worldOf(leafTile('a', 0, 0, 10, 10), leafTile('b', 30, 0, 10, 10)), async (app) => {
    await app.click('tool-edit.ring');
    await app.tap('ring-edit-input-layer', 5, 5);
    for (const [x, y] of [[25, 3], [45, 3], [45, 7], [25, 7]] as const) await app.tap('ring-edit-input-layer', x, y);
  }, (app) => app.click('ring-edit-confirm'), { flow: 'drafting', points: '4' })],
  ['穴の削除', ringCase(holedWorld, async (app) => {
    await app.click('tool-edit.ring');
    await app.click('ring-edit-submode');
    await app.tap('ring-edit-input-layer', 4, 4);
  }, async (app) => {
    await app.tap('ring-edit-input-layer', 10, 10);
    await app.click('ring-delete-impact-confirm');
  }, { flow: 'deleting', points: '0' })],
];

/** 最初の計算を、画面に譲りながら進める操作。 */
const YIELDING = [...EDITS, ...RINGS];

const PAUSED: readonly (readonly [string, PausedCase])[] = [
  ...ALL.map(([name, c]) => [name, {
    tool: c.tool,
    stop: () => toConflict(c),
    again: async (app: AppBench) => {
      await c.open(app);
      await reopen(app, () => commit(app, c));
    },
    draft: c.draft,
    drawn: c.drawn,
    cancelledText: c.cancelledText,
  }] as const),
  ...RINGS,
  ...EDITS,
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

/** 区切って進む計算を始め、`slices` 回だけ続きを回した所で返す。 */
async function applySliced(app: AppBench, slices: number): Promise<void> {
  harness.sliced = true;
  await pressApply(app);
  for (let i = 0; i < slices; i += 1) {
    act(() => harness.queued.shift()!());
    await app.flush();
  }
  expect(app.has('conflict-progress')).toBe(true);
}

/** 記録の全部（頂点の座標を含む）。確定で採番した番号は毎回違うので、出てきた順の番号に置き換える。 */
function recorded(app: AppBench): unknown {
  const minted = new Map<string, string>();
  const text = JSON.stringify(serialize(app.store.getState().domain)).replace(/\b[fvr]-[0-9a-z]{6,}-\d+/g, (id) => {
    if (!minted.has(id)) minted.set(id, `${id[0]!}#${String(minted.size)}`);
    return minted.get(id)!;
  });
  return JSON.parse(text) as unknown;
}

describe('B490: ［適用］の計算が進んでいる間も取りやめられる', () => {
  it.each(PAUSED.flatMap(([name, c]) => CLOSERS.map(([label, close]) => [name, label, c, close] as const)))(
    '%s・%s: 確定を押す前へ戻り、残りの計算が回っても記録も取り消しの枠も増えない',
    async (_n, _l, c, close) => {
      const app = await c.stop();
      const before = app.store.getState().domain;
      await applySliced(app, 1);
      await close(app);
      const backToDraft = (): void => {
        expect(app.has('conflict-dialog')).toBe(false);
        expect(app.store.getState().domain).toBe(before);
        expect(app.text('app-can-undo')).toBe('0');
        expect(app.store.getState().activeTool).toBe(c.tool);
        expect(c.draft(app)).toEqual(c.drawn);
        expect(app.text('statusbar-result')).toContain(c.cancelledText);
      };
      backToDraft();
      expect(harness.queued).toHaveLength(1);
      await drain(app);
      backToDraft();
    },
  );

  it.each(PAUSED)('%s: 区切って進めた結果は、止まらずに計算した結果と同じ', async (_n, c) => {
    const whole = await c.stop();
    await applyConflict(whole);
    const expected = recorded(whole);
    cleanup();
    const app = await c.stop();
    await applySliced(app, 0);
    expect(await drain(app)).toBeGreaterThan(2);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(recorded(app)).toEqual(expected);
  });

  it.each(PAUSED)('%s: 最後の区切りの手前で取りやめ、すぐ確定し直すと、1 手だけ記録される', async (_n, c) => {
    const counted = await c.stop();
    await applySliced(counted, 0);
    const slices = await drain(counted);
    cleanup();
    harness.sliced = false;
    const app = await c.stop();
    const before = app.store.getState().domain;
    await applySliced(app, slices - 1);
    await app.click('conflict-cancel');
    // 前の計算の続きは残したまま、確定し直して適用する。区切るのは［適用］の計算だけ。
    harness.sliced = false;
    await c.again(app);
    harness.sliced = true;
    await pressApply(app);
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.text('app-can-undo')).toBe('1');
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before);
  });
});

describe('B490: 描きかけを持たない操作の計算が進んでいる間の、ほかの操作', () => {
  /** 先に far を 1 手動かしてから、重なりの解決の計算を途中まで進める。 */
  async function halfway(c: EditCase): Promise<{
    readonly app: AppBench;
    readonly before: DomainProject;
    /** 計算の続きを終え、取り消し 2 回で最初まで戻れることから、1 手分だけ記録されたことを確認する。 */
    readonly finishAsOneStep: () => Promise<void>;
  }> {
    const app = await mount(c.world());
    const first = app.store.getState().domain;
    act(() => app.store.getState().setActiveFeature(fid('far')));
    await app.flush();
    await app.click('tool-edit.move');
    await app.drag([65, 45], [80, 50]);
    await c.arm(app);
    await c.again(app);
    const before = app.store.getState().domain;
    expect(before).not.toBe(first);
    await applySliced(app, 1);
    return { app, before, finishAsOneStep: async () => {
      await drain(app);
      expect(app.has('conflict-dialog')).toBe(false);
      expect(app.store.getState().domain).not.toBe(before);
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      expect(app.store.getState().domain).toBe(before);
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      expect(app.store.getState().domain).toBe(first);
      expect(app.text('app-can-undo')).toBe('0');
    } };
  }

  it.each(EDITS)('%s: 取り消し・削除・道具・もう一度の適用・ファイルを落とす操作は効かず、1 手だけ記録される', async (_n, c) => {
    const { app, before, finishAsOneStep } = await halfway(c);
    const { projectLoadNonce } = app.store.getState();
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    await app.key('Delete', { code: 'Delete' });
    await app.key('v', { code: 'KeyV' });
    await app.click('conflict-apply');
    await app.drop(c.world());
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().projectLoadNonce).toBe(projectLoadNonce);
    expect(app.store.getState().activeTool).toBe(c.tool);
    expect(app.has('conflict-progress')).toBe(true);
    await finishAsOneStep();
  });

  it.each(EDITS)('%s: 終了を頼むと、止まっている変更があると聞き、やめれば計算の続きが 1 手で記録される', async (_n, c) => {
    const { app, before, finishAsOneStep } = await halfway(c);
    let closed: boolean | undefined;
    act(() => { void harness.close!().then((v) => { closed = v; }); });
    await app.flush();
    expect(app.text('unsaved-body')).toContain('重なりの解決待ちの変更');
    await app.click('unsaved-cancel');
    expect(closed).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    await finishAsOneStep();
  });

  it.each(EDITS)('%s: 年が動いたら結果を記録せず、やり直しを言う', async (_n, c) => {
    const { app, before } = await halfway(c);
    // 画面に覆われていて手動では操作できないため、先に始まった移動が後から届く状況をストアの
    // メソッドで起こす。
    await app.moveTo(1160);
    await drain(app);
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('conflict-dialog')).toContain(PROCESS_PROGRESS_STRINGS.staleResolve);
  });

  it.each(EDITS)('%s: 書類が入れ替わったら、画面が閉じ、残りの計算は新しい書類に触らない', async (_n, c) => {
    const { app } = await halfway(c);
    act(() => app.store.getState().reflectLoadedProject(c.world(), {}));
    await app.flush();
    expect(app.has('conflict-dialog')).toBe(false);
    const loaded = app.store.getState().domain;
    await drain(app);
    expect(app.store.getState().domain).toBe(loaded);
    expect(app.text('app-can-undo')).toBe('0');
  });
});

describe('B490: 重なりの解決の画面が出る前の計算', () => {
  /** far を 1 手動かしてから操作を行い、最初の計算の途中で返す。 */
  async function calculating(c: EditCase): Promise<{ readonly app: AppBench; readonly before: DomainProject }> {
    const app = await mount(c.world());
    act(() => app.store.getState().setActiveFeature(fid('far')));
    await app.flush();
    await app.click('tool-edit.move');
    await app.drag([65, 45], [80, 50]);
    await c.arm(app);
    const before = app.store.getState().domain;
    harness.sliced = true;
    await c.run(app);
    expect(app.has('edit-process')).toBe(true);
    expect(app.has('conflict-dialog')).toBe(false);
    return { app, before };
  }

  it.each(YIELDING)('%s: 計算中の取り消し・削除・道具は効かず、ファイルを落とすと先に聞き、計算が終われば解決の画面が出る', async (_n, c) => {
    const { app, before } = await calculating(c);
    const { projectLoadNonce } = app.store.getState();
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.text('statusbar-result')).toContain(PROCESS_PROGRESS_STRINGS.busyEdit);
    await app.key('Delete', { code: 'Delete' });
    await app.key('v', { code: 'KeyV' });
    // 離した直後の次の引きも始まらない。
    await app.drag([85, 55], [95, 60]);
    // ファイルを落とすと、失うものを先に聞く。やめれば計算は続く。
    await app.drop(c.world());
    expect(app.text('unsaved-body')).toContain('計算が終わっていない変更');
    await app.click('unsaved-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().projectLoadNonce).toBe(projectLoadNonce);
    expect(app.store.getState().activeTool).toBe(c.tool);
    expect(c.draft(app)).toEqual(c.drawn);
    expect(app.has('edit-process')).toBe(true);
    await drain(app);
    expect(app.has('edit-process')).toBe(false);
    expect(app.has('conflict-dialog')).toBe(true);
  });

  it.each(YIELDING)('%s: 計算中にファイルを落として破棄を選ぶと、計算を捨ててそのファイルが開く', async (_n, c) => {
    const { app } = await calculating(c);
    const { projectLoadNonce } = app.store.getState();
    await app.drop(c.world());
    await app.click('unsaved-discard');
    expect(app.store.getState().projectLoadNonce).toBe(projectLoadNonce + 1);
    expect(app.has('edit-process')).toBe(false);
    expect(app.text('statusbar-result')).toContain(PROCESS_PROGRESS_STRINGS.staleEdit);
    const loaded = app.store.getState().domain;
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().domain).toBe(loaded);
  });

  it.each(YIELDING)('%s: Esc で取りやめると操作の前へ戻り、残りの計算が回っても何も出ない。やり直すと 1 手で記録される', async (_n, c) => {
    const { app, before } = await calculating(c);
    await app.key('Escape');
    const untouched = (): void => {
      expect(app.has('edit-process')).toBe(false);
      expect(app.has('conflict-dialog')).toBe(false);
      expect(app.store.getState().domain).toBe(before);
      expect(app.store.getState().activeTool).toBe(c.tool);
      expect(c.draft(app)).toEqual(c.drawn);
      expect(app.text('app-can-undo')).toBe('1');
    };
    untouched();
    expect(app.text('statusbar-result')).toContain(PROCESS_PROGRESS_STRINGS.cancelledEdit);
    await drain(app);
    untouched();
    harness.sliced = false;
    await c.again(app);
    await applyConflict(app);
    expect(app.store.getState().domain).not.toBe(before);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before);
  });

  it.each(YIELDING)('%s: 終了を頼むと、計算の終わっていない変更があると聞く。聞いている間に終わった計算は、やめてから進む', async (_n, c) => {
    const { app, before } = await calculating(c);
    let closed: boolean | undefined;
    act(() => { void harness.close!().then((v) => { closed = v; }); });
    await app.flush();
    await drain(app);
    expect(app.text('unsaved-body')).toContain('計算が終わっていない変更');
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    await app.click('unsaved-cancel');
    expect(closed).toBe(false);
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
  });

  it('終了の確認の間に計算が終わっても、破棄を選べばそのまま終了する', async () => {
    const { app } = await calculating(EDITS[0]![1]);
    let closed: boolean | undefined;
    act(() => { void harness.close!().then((v) => { closed = v; }); });
    await app.flush();
    await drain(app);
    await app.click('unsaved-discard');
    expect(closed).toBe(true);
  });

  it.each(YIELDING)('%s: 年が動く・書類が入れ替わると、古い結果で画面を開かず、やり直すよう言う', async (_n, c) => {
    for (const change of ['年', '書類'] as const) {
      const { app } = await calculating(c);
      act(() => {
        if (change === '年') app.store.setState({ currentTime: timePointYear(1160) });
        else app.store.getState().reflectLoadedProject(c.world(), {});
      });
      await app.flush();
      expect(app.has('edit-process')).toBe(false);
      expect(app.text('statusbar-result')).toContain(PROCESS_PROGRESS_STRINGS.staleEdit);
      const after = app.store.getState().domain;
      await drain(app);
      expect(app.has('conflict-dialog')).toBe(false);
      expect(app.store.getState().domain).toBe(after);
      cleanup();
      harness.sliced = false;
    }
  });
});

/** 結果が出た実行の直後、React が次の実行で描く前に入力が届く形（`fixtures-raw-input.ts`）。 */
describe('B490: 計算が終わった実行の直後に届いた入力', () => {
  const ESC = { key: 'Escape', code: 'Escape' };
  const UNDO = { key: 'z', code: 'KeyZ', ctrlKey: true };

  it.each(YIELDING)(
    '%s: 重なりで止まった直後の Ctrl+Z は 1 手前を戻さず、終了を頼むと聞き、［適用］した記録は整っている',
    async (_n, c) => {
      const app = await mount(c.world());
      act(() => app.store.getState().setActiveFeature(fid('far')));
      await app.flush();
      await app.click('tool-edit.move');
      await app.drag([65, 45], [80, 50]);
      await c.arm(app);
      const before = app.store.getState().domain;
      harness.sliced = true;
      await c.run(app);
      runScheduled(harness.queued);
      pressRaw(UNDO);
      expect(app.store.getState().domain).toBe(before);
      expect(app.has('conflict-dialog')).toBe(true);
      void harness.close!();
      await app.flush();
      expect(app.text('unsaved-body')).toContain(c.drawn.flow === 'drafting' ? '作成中の形' : '重なりの解決待ちの変更');
      await app.click('unsaved-cancel');
      harness.sliced = false;
      await applyConflict(app);
      const { domain } = app.store.getState();
      expect(checkConsistency(domain, getCalendar('gregorian')).inconsistencies).toEqual([]);
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      expect(app.store.getState().domain).toBe(before);
    },
  );

  it.each(PAUSED)('%s: ［適用］が確定した直後の Esc で、記録したのに「やめた」と言わない', async (_n, c) => {
    const app = await c.stop();
    const before = app.store.getState().domain;
    await applySliced(app, 0);
    runScheduled(harness.queued);
    pressRaw(ESC);
    await app.flush();
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.text('statusbar-result')).not.toContain(c.cancelledText);
    expect(app.text('app-can-undo')).toBe('1');
  });
});

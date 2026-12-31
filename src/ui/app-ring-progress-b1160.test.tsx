// B1160: 穴と飛び地の追加・削除の確定の計算は、長ければ画面に譲りながら進む。結果が後から届いても、記録・知らせ・
// ツールの状態は、止まらずに計算したときと同じになる。重なりで止まる経路は `app-tools-conflict-cancel-b491.test.tsx`。
import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ProcessSteps } from '../domain/consistency/index';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { serialize, type DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { pressRaw, runScheduled } from './fixtures-raw-input';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt } from './live-lookup';
import type { StepRunnerOptions } from './shell/process-progress';
import { PROCESS_PROGRESS_STRINGS } from './shell/strings';

const harness = vi.hoisted(() => ({
  /** 真の間は、計算が区切りごとに `queued` へ続きを積んで止まる。 */
  sliced: false,
  queued: [] as (() => void)[],
  time: 0,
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
      // 遅い機械でも途中で譲らないように、時計を止める。
      : { ...options, now: () => 0 }) };
});

afterEach(() => {
  cleanup();
  harness.sliced = false;
  harness.queued.length = 0;
  vi.restoreAllMocks();
});

type Points = readonly (readonly [number, number])[];
const LAYER = 'ring-edit-input-layer';
const HOLE: Points = [[10, 10], [20, 10], [20, 20], [10, 20]];
/** 隣の b の西の辺に接する飛び地。 */
const ENCLAVE: Points = [[50, 10], [60, 10], [60, 20], [50, 20]];
const NEXT_HOLE: Points = [[24, 24], [28, 24], [28, 28], [24, 28]];

/** a は 1300 年にも歴史の錨を持つ。b は離れた隣の面。 */
function world(): DomainProject {
  const a = leafTile('a', 0, 0, 40, 40);
  const b = leafTile('b', 60, 0, 20, 40);
  return { ...buildEmptyProject(), histories: [
    history('a', [1000, 1300].map((year) => ({ year, features: [a.feature], vertices: a.vertices }))),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
  ] };
}

const flow = (): string | null =>
  document.querySelector('[data-testid="ring-edit-tool"]')!.getAttribute('data-flow');
const rings = (app: AppBench): number => {
  const a = featureByIdAt(app.store.getState().domain, timePointYear(1150), fid('a'));
  return a?.kind === 'leaf' ? a.shape.rings.length : -1;
};

async function draw(app: AppBench, points: Points): Promise<void> {
  await app.tap(LAYER, 5, 35);
  for (const [lon, lat] of points) await app.tap(LAYER, lon, lat);
}

interface Case {
  /** 最後の 1 押しの手前まで。 */
  readonly arm: (app: AppBench) => Promise<void>;
  readonly run: (app: AppBench) => Promise<void>;
  /** 確定の後の輪の数。 */
  readonly rings: number;
  readonly armed: { readonly flow: string; readonly points: string };
}

const add = (points: Points): Case => ({
  arm: (app) => draw(app, points),
  run: (app) => app.click('ring-edit-confirm'),
  rings: 2,
  armed: { flow: 'drafting', points: '4' },
});
const CASES: readonly (readonly [string, Case])[] = [
  ['穴の追加', add(HOLE)],
  ['飛び地の追加', add(ENCLAVE)],
  ['穴の削除', {
    arm: async (app) => {
      await draw(app, HOLE);
      await app.click('ring-edit-confirm');
      await app.click('ring-edit-submode');
      await app.tap(LAYER, 5, 35);
    },
    run: async (app) => {
      await app.tap(LAYER, 15, 15);
      await app.click('ring-delete-impact-confirm');
    },
    rings: 1,
    armed: { flow: 'deleting', points: '0' },
  }],
];

async function armed(c: Case): Promise<AppBench> {
  const app = await mountApp(latestStore, world(), undefined, { waitForCommit: false });
  if (app.has('repair-dialog')) await app.click('repair-apply');
  await app.moveTo(1150);
  await app.click('mode-view');
  await app.click('tool-edit.ring');
  await c.arm(app);
  return app;
}

/** 計算を始め、最初の区切りで返す。 */
async function calculating(c: Case): Promise<{ readonly app: AppBench; readonly before: DomainProject; readonly undo: string }> {
  const app = await armed(c);
  const before = app.store.getState().domain;
  const undo = app.text('app-can-undo');
  harness.sliced = true;
  await c.run(app);
  expect(app.has('edit-process')).toBe(true);
  expect(app.store.getState().domain).toBe(before);
  return { app, before, undo };
}

const tool = (app: AppBench): unknown => ({ flow: flow(), points: app.text('ring-edit-vertex-count') });

/** 記録・取り消しの数・知らせ・ツールの状態。採番した番号は毎回違うので、出てきた順の番号に置き換える。 */
function outcome(app: AppBench): unknown {
  const minted = new Map<string, string>();
  const record = JSON.stringify(serialize(app.store.getState().domain)).replace(/\b[a-z]+-[0-9a-z]{6,}-\d+/g, (id) => {
    if (!minted.has(id)) minted.set(id, `#${String(minted.size)}`);
    return minted.get(id)!;
  });
  const { activeTool, selection } = app.store.getState();
  return {
    record: JSON.parse(record) as unknown,
    undo: app.text('app-can-undo'),
    status: app.text('statusbar-result'),
    activeTool,
    selected: selection.activeFeature,
    tool: tool(app),
  };
}

async function drain(app: AppBench): Promise<number> {
  let slices = 0;
  for (; harness.queued.length > 0 && slices < 200; slices += 1) {
    act(() => harness.queued.shift()!());
    await app.flush();
  }
  expect(harness.queued).toHaveLength(0);
  return slices;
}

describe('B1160: 穴と飛び地の確定の計算を区切って進める', () => {
  it.each(CASES)('%s: 記録・知らせ・ツールの状態は止まらずに計算したときと同じで、続けて次の輪を確定できる', async (_n, c) => {
    const whole = await armed(c);
    await c.run(whole);
    const expected = outcome(whole);
    expect(rings(whole)).toBe(c.rings);
    cleanup();

    const { app, before, undo } = await calculating(c);
    expect(await drain(app)).toBeGreaterThan(2);
    expect(app.has('edit-process')).toBe(false);
    expect(outcome(app)).toEqual(expected);
    expect(tool(app)).toEqual({ flow: 'selecting-target', points: '0' });
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('app-can-undo')).toBe(undo);

    if (c.armed.flow === 'deleting') await app.click('ring-edit-submode');
    await draw(app, NEXT_HOLE);
    await app.click('ring-edit-confirm');
    await drain(app);
    expect(rings(app)).toBe((c.armed.flow === 'deleting' ? 2 : 1) + 1);
  });

  it.each(CASES)('%s: 取りやめると記録せず、描いた輪と対象が残り、そのまま確定し直せる', async (_n, c) => {
    const { app, before, undo } = await calculating(c);
    await app.click('edit-process-cancel');
    const untouched = (): void => {
      expect(app.store.getState().domain).toBe(before);
      expect(app.text('app-can-undo')).toBe(undo);
      expect(tool(app)).toEqual(c.armed);
      expect(app.text('statusbar-result')).toContain(PROCESS_PROGRESS_STRINGS.cancelledEdit);
    };
    untouched();
    await drain(app);
    untouched();
    harness.sliced = false;
    await c.run(app);
    expect(rings(app)).toBe(c.rings);
  });

  it.each(CASES)('%s: 計算の間に選択か記録が変わったら、記録せず、やり直すよう言う', async (_n, c) => {
    for (const change of ['選択', '記録'] as const) {
      const { app, before } = await calculating(c);
      // 計算中は画面から変えられないので、ほかの経路からの変化をストアで起こす。
      const after = change === '記録' ? { ...before } : before;
      act(() => {
        if (change === '記録') app.store.setState({ domain: after });
        else app.store.getState().setActiveFeature(fid('b'));
      });
      await app.flush();
      await drain(app);
      expect(app.has('edit-process')).toBe(false);
      expect(app.store.getState().domain).toBe(after);
      expect(app.text('statusbar-result')).toContain(PROCESS_PROGRESS_STRINGS.staleEdit);
      cleanup();
      harness.sliced = false;
    }
  });

  it.each(CASES)('%s: 計算中は、年の移動・保存・地図の押下を受け付けない', async (_n, c) => {
    const { app, before } = await calculating(c);
    const save = vi.spyOn(app.api.api, 'save');
    const saveAs = vi.spyOn(app.api.api, 'saveAs');
    await app.moveTo(1200);
    // 描いた輪を捨てるかを聞かない。聞くと、捨てた輪を、後から届いた結果が記録する。
    expect(app.has('ring-edit-draft-discard-confirm')).toBe(false);
    await app.key('s', { ctrlKey: true, code: 'KeyS' });
    await app.tap(LAYER, 30, 30);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1150));
    expect(save).not.toHaveBeenCalled();
    expect(saveAs).not.toHaveBeenCalled();
    expect(tool(app)).toEqual(c.armed);
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('statusbar-result')).toContain(PROCESS_PROGRESS_STRINGS.busyEdit);
    await drain(app);
    expect(rings(app)).toBe(c.rings);
  });

  it.each(CASES.slice(0, 2))('%s: 計算が終わった直後の Enter で、同じ輪をもう一度確定しない', async (_n, c) => {
    const { app, before } = await calculating(c);
    runScheduled(harness.queued);
    pressRaw({ key: 'Enter', code: 'Enter' });
    await app.flush();
    await drain(app);
    expect(rings(app)).toBe(c.rings);
    expect(tool(app)).toEqual({ flow: 'selecting-target', points: '0' });
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before);
  });
});

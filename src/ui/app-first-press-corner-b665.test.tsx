// B665: 世界を一周した線の最初の点を押した後に、続けて点を置く形。押した所が角になるかは、置いた点の並び全体で決まる。面の追加と、
// 穴・飛び地の追加で、クリックから保存までを通し、描いた範囲と確定した土地が同じであることを確かめる。
//
//   npx vitest run src/ui/app-first-press-corner-b665.test.tsx
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectsEqual, type DomainProject } from '../domain/persistence/index';
import { sameWorldLand, subtractWorldLand } from '../domain/world-ring/world-land';
import { circlingRing, ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { Y, issues, preSave, project, reopen } from './fixtures-vanish-shape';
import { box, face, landAt, N, oneYear, S, type Face, type LonLat } from './fixtures-world-circling';
import { featuresAt } from './live-lookup';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

interface Shape {
  /** 世界を一周する線。左の端から右へ描く。この後に、最初の点を押す。 */
  readonly line: readonly LonLat[];
  /** 最初の点を押した後に置く点。 */
  readonly more: readonly LonLat[];
  /** 描いた範囲の輪郭。経度は続いている。`circles` なら、南極までの一周の輪郭。 */
  readonly outline: readonly LonLat[];
  readonly circles?: true;
}
const LINE: LonLat[] = [[-180, -60], [-90, -70], [0, -58], [90, -68]];
const FLAT: LonLat[] = [[-180, -50], [-90, -50], [0, -50], [90, -50]];
const SHORT: LonLat[] = [[-170, -50], [-60, -50], [60, -50]];
const SHAPES: Record<string, Shape> = {
  '帯': {
    line: FLAT, more: [[180, -30], [90, -30], [0, -30], [-90, -30], [-180, -30]],
    outline: [...FLAT, [180, -50], [180, -30], [90, -30], [0, -30], [-90, -30], [-180, -30]],
  },
  '極まで届く形': { line: LINE, more: [[180, -90], [-180, -90]], outline: [...LINE, [180, -60], [180, -90], [-180, -90]] },
  '最後の点と同じ経度から折り返す帯': {
    line: SHORT, more: [[60, -30], [-60, -30], [-170, -30]],
    outline: [...SHORT, [190, -50], [60, -30], [-60, -30], [-170, -30]],
  },
  '最後の点の手前から折り返す形': {
    line: SHORT, more: [[50, -20], [-60, -30], [-170, -30]],
    outline: [...SHORT, [190, -50], [50, -20], [-60, -30], [-170, -30]],
  },
  '左右の端に 1 点だけで触れる形': {
    line: [[-180, -40], ...FLAT.slice(1)], more: [[90, -20], [0, -20], [-90, -20]],
    outline: [[-180, -40], ...FLAT.slice(1), [180, -40], [90, -20], [0, -20], [-90, -20]],
  },
  '最後の点と最初の点の間から折り返す形': {
    line: [[-180, -40], ...FLAT.slice(1)], more: [[100, -20], [0, -20], [-90, -20]],
    outline: [[-180, -40], ...FLAT.slice(1), [180, -40], [100, -20], [0, -20], [-90, -20]],
  },
  '間に戻ってから極まで下ろす形': {
    line: LINE, more: [[170, -75], [180, -80], [180, -90]],
    outline: [...LINE, [180, -60], [170, -75], [180, -80], [180, -90], [-180, -90]],
  },
  '海岸線に点を足した形': { line: SHORT, more: [[120, -40]], outline: [...SHORT, [120, -40]], circles: true },
  '最後の点の真上で止めた海岸線': { line: SHORT, more: [[60, -40]], outline: [...SHORT, [60, -40]], circles: true },
  '最初の点より先で止めた海岸線': { line: LINE, more: [[-150, -80]], outline: [...LINE, [210, -80]], circles: true },
};
const TURNS: readonly (readonly [string, number, number])[] = [
  ['そのまま', 1, 1], ['東西を逆に描く', -1, 1], ['上下を逆に描く', 1, -1], ['東西も上下も逆に描く', -1, -1],
];
const CASES = Object.entries(SHAPES).flatMap(([name, shape]) => TURNS.map(([turn, ew, ns]) => {
  const turned = (points: readonly LonLat[]): LonLat[] => points.map(([lon, lat]) => [lon * ew, lat * ns]);
  const line = turned(shape.line);
  const outline = turned(shape.outline).map(([lon, lat]) => ({ lon, lat }));
  const land: WorldArea = [{ outer: shape.circles ? circlingRing(outline, ns > 0 ? S : N) : ordinaryRing(outline), holes: [] }];
  const pressed: LonLat = [line[0]![0] + 360 * ew, line[0]![1]];
  return [`${name}・${turn}`, [...line, pressed, ...turned(shape.more)], land] as const;
}));

const open = async (faces: readonly Face[]): Promise<AppBench> => {
  const app = await mountApp(() => harness.stores.at(-1) as never, project(faces.map(oneYear)));
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
};
const root = (app: AppBench): DomainProject => app.store.getState().domain;
function expectSound(app: AppBench): void {
  expect(issues(root(app))).toEqual([]);
  expect(preSave(reopen(root(app)))).toEqual([]);
  expect(projectsEqual(reopen(root(app)), root(app))).toBe(true);
}
async function drawRing(app: AppBench, target: LonLat, points: readonly LonLat[]): Promise<void> {
  await app.click('tool-edit.ring');
  for (const [lon, lat] of [target, ...points]) await app.tap('ring-edit-input-layer', lon, lat);
  await app.click('ring-edit-confirm');
}

describe('最初の点を押した後に続けて描いた形は、描いたとおりの範囲で確定する（B665）', () => {
  it.each(CASES)('面: %s', async (_, points, land) => {
    const app = await open([]);
    await app.click('tool-add.area');
    for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
    await app.key('Enter', { code: 'Enter' });
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国' } }); });
    await app.click('add-save');
    const [added] = featuresAt(root(app), Y(1000));
    expect(sameWorldLand(landAt(root(app), String(added!.id))!, land)).toBe(true);
    expectSound(app);
  });

  it.each(CASES)('飛び地: %s', async (_, points, land) => {
    const app = await open([face('A', box(0, -5, 10, 5))]);
    const before = landAt(root(app), 'A')!;
    await drawRing(app, [3, 2], points);
    expect(sameWorldLand(landAt(root(app), 'A')!, [...before, ...land])).toBe(true);
    expectSound(app);
  });

  it.each(CASES)('穴: %s', async (_, points, land) => {
    const app = await open([face('A', { at: [], side: N })]);
    const before = landAt(root(app), 'A')!;
    await drawRing(app, [3, 2], points);
    const cut = subtractWorldLand(before, land);
    expect(cut.kind === 'ok' && sameWorldLand(landAt(root(app), 'A')!, cut.area)).toBe(true);
    expectSound(app);
  });

  it.each(CASES.filter(([name]) => !name.includes('海岸線')))('穴あけの範囲: %s', async (_, points, land) => {
    const app = await open([face('A', { at: [], side: N })]);
    const before = landAt(root(app), 'A')!;
    await app.click('tool-edit.drill');
    for (const [lon, lat] of [[3, 2] as LonLat, ...points]) await app.tap('drill-input-layer', lon, lat);
    await app.click('drill-confirm');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '穴の国' } }); });
    await app.click('add-save');
    const cut = subtractWorldLand(before, land);
    expect(cut.kind === 'ok' && sameWorldLand(landAt(root(app), 'A')!, cut.area)).toBe(true);
    expectSound(app);
  });

  it.each(['面', '飛び地', '穴'])('%s: 押した所が角になって輪郭が自分と交わる形は、断って何も変えない', async (kind) => {
    const app = await open(kind === '面' ? [] : [face('A', kind === '穴' ? { at: [], side: N } : box(0, -5, 10, 5))]);
    const before = root(app);
    const points: LonLat[] = [...LINE, [180, -60], [140, -62], [180, -90]];
    if (kind === '面') {
      await app.click('tool-add.area');
      for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
      await app.key('Enter', { code: 'Enter' });
      expect(app.has('add-name')).toBe(false);
    } else {
      await drawRing(app, [3, 2], points);
      expect(app.text('ring-edit-message')).not.toBe('');
    }
    expect(root(app)).toBe(before);
  });
});

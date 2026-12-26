// マニュアルの「世界を一周する土地」のページ（manual/site/pages/world-circling.html）を、書いてある言葉だけを頼りに App の
// 画面で実行する。押す物は、読んでいる節の文にある［］の名前で画面から探す。文と画面のどちらかだけを変えると落ちる。
//
//   npx vitest run src/ui/app-manual-world-circling.test.tsx --maxWorkers=2
import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { FEATURE_KIND, referencedVertexIds } from '../domain/feature';
import { checkConsistency, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { readSourceText } from '../test-support/read-source-text';
import { mountApp } from './fixtures-app-bench';
import { field, named, screenText } from './fixtures-manual-reader';
import { project } from './fixtures-vanish-shape';
import { box, circle, face, N, oneYear, S, type Face, type LonLat, type RingSpec } from './fixtures-world-circling';
import { featuresAt } from './live-lookup';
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
const originalScroll = Element.prototype.scrollIntoView;
beforeEach(() => { Element.prototype.scrollIntoView = () => {}; });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = originalScroll;
});

const doc = new DOMParser().parseFromString(readSourceText('manual/site/pages/world-circling.html'), 'text/html');
const LAYERS = ['add', 'ring-edit', 'knife', 'merge', 'drill', 'map'].map((l) => `${l}-input-layer`);

/** 国 `faces` のある地図を編集できる状態で開き、見出し `heading` の節を読む人。節の文に無い名前は押せない。 */
async function reader(heading: string, faces: readonly Face[] = []) {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project(faces.map(oneYear)));
  await app.moveTo(1000);
  await app.click('mode-view');
  const part = [...doc.querySelectorAll('h2, h3')].find((h) => h.textContent === heading)!.parentElement!;
  const text = part.textContent!;
  const flush = async (work: () => void): Promise<void> => { act(work); await app.flush(); };
  const r = {
    app,
    press: async (...names: string[]): Promise<void> => {
      for (const name of names) {
        expect(text).toContain(`［${name}］`);
        const target = named(name);
        await flush(() => { fireEvent.click(target); });
      }
    },
    tap: async (...points: LonLat[]): Promise<void> => {
      const layer = LAYERS.find((l) => app.has(l))!;
      for (const [lon, lat] of points) await app.tap(layer, lon, lat);
    },
    type: async (name: string, value: string): Promise<void> => {
      expect(text).toContain(`［${name}］`);
      await flush(() => { fireEvent.change(field(name), { target: { value } }); });
    },
    sees: (words: string): void => { expect(text).toContain(words); expect(screenText()).toContain(words); },
    lands: (): string[] => featuresAt(app.store.getState().domain, timePointYear(1000)).map((f) => (f.kind !== FEATURE_KIND.Leaf
      ? `${f.attributes.name}: 集約`
      : `${f.attributes.name}: ${f.shape.rings.map((ring) => `${ring.kind === 'hole' ? '穴' : '土地'}${ring.circlingSide ?? ''}${String(ring.vertexIds.length)}`).join(' ')}`)).sort(),
    clean: (): void => { expect(checkConsistency(app.store.getState().domain, getCalendar('gregorian')).inconsistencies).toEqual([]); },
  };
  return r;
}
/** 南極大陸のような海岸線（頂点 8 個）。 */
const COAST: LonLat[] = [[-160, -65], [-115, -70], [-70, -62], [-25, -72], [20, -66], [65, -64], [110, -65], [155, -68]];
const country = (name: string, outer: RingSpec, seas: readonly RingSpec[] = []): Face => {
  const f = face(name, outer, seas);
  return { ...f, feature: { ...f.feature, attributes: { ...f.feature.attributes, name } } };
};
const countryA = (outer: RingSpec, seas: readonly RingSpec[] = []): Face => country('国 A', outer, seas);
const SEA = box(20, 0, 60, 30);

describe('マニュアルの「世界を一周する土地」を、書いてあるとおりに実行する', () => {
  it.each([['東へ', COAST], ['西へ', [...COAST].reverse()]])('極を含む土地を作成する（%s進む）', async (_, coast) => {
    const r = await reader('極を含む土地を作成する');
    await r.press('▱ 面');
    await r.tap(...coast);
    r.sees('一周（南極側が土地）');
    const count = r.app.text('add-vertex-count');
    await r.tap(coast[0]!);
    expect(r.app.text('add-vertex-count')).toBe(count);
    await r.press('閉じて確定');
    await r.type('名前', '国 A');
    await r.press('保存');
    expect(r.lands()).toEqual(['国 A: 土地south8']);
    r.sees('一周（南極側が土地）');
    r.clean();
  });

  it('頂点 1 個で作成し、反対側にする', async () => {
    const r = await reader('頂点 1 個か 2 個で作成する');
    await r.press('▱ 面');
    await r.tap([30, 70]);
    await r.press('一周の輪郭にする', '閉じて確定');
    await r.type('名前', '国 A');
    await r.press('保存');
    expect(r.lands()).toEqual(['国 A: 土地north1']);
    cleanup();
    const s = await reader('土地の側を反対にする');
    await s.app.click('tool-add.area');
    await s.tap([30, 70], [100, 60]);
    await s.app.click('add-circle-world');
    await s.press('反対側にする');
    expect(screenText()).toContain('一周（南極側が土地）');
    await s.press('反対側にする');
    await s.press('閉じて確定');
    await s.app.click('add-save');
    expect(screenText()).toContain('一周（北極側が土地）');
    await s.press('反対側にする');
    expect(screenText()).toContain('一周（南極側が土地）');
    s.clean();
  });

  it('両極まで届く面は狭いほうが土地になり、反対にできる', async () => {
    const r = await reader('土地の側を反対にする');
    await r.app.click('tool-add.area');
    await r.tap([-20, 95], [-20, 0], [0, -95], [40, 0]);
    r.sees('両極まで（狭いほうが土地）');
    await r.press('反対側にする');
    expect(screenText()).not.toContain('狭いほうが土地');
  });

  it('極まで届く国境線を描く', async () => {
    const r = await reader('極まで届く国境線を描く', [countryA({ at: COAST, side: S })]);
    await r.press('▱ 面');
    await r.tap([20, -66], [65, -64], [110, -65], [0, -95]);
    await r.press('閉じて確定');
    await r.type('名前', '国 B');
    expect(field('上位領域')).toHaveDisplayValue('国 A');
    const parent = field('上位領域') as HTMLSelectElement;
    const top = [...parent.options].find((o) => o.textContent === '最上位（上位領域を持たない）')!;
    act(() => { fireEvent.change(parent, { target: { value: top.value } }); });
    await r.press('保存');
    r.sees('重なりの解決');
    const winner = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((e) => e.closest('label')?.textContent?.includes('国 B'))!;
    act(() => { fireEvent.click(winner); });
    await r.press('適用');
    expect(r.lands().map((l) => l.split(':')[0])).toEqual(['国 A', '国 B']);
    r.clean();
  });

  it('帯状の土地を作成し、穴を削除する', async () => {
    const r = await reader('帯状に世界を一周する地物の作り方', [countryA(circle(-20, S))]);
    await r.press('◎ 穴・飛び地');
    await r.tap([0, -30], [-150, -60], [-80, -62], [0, -60], [60, -62], [130, -60]);
    r.sees('一周（南極側が穴）');
    await r.press('リングを確定');
    expect(r.lands()).toEqual(['国 A: 土地south3 穴south5']);
    r.sees('一周・穴 1 つ');
    // 確定した後も［◎ 穴・飛び地］は選択されたままである。
    await r.press('穴・飛び地を削除');
    await r.tap([0, -30], [0, -80]);
    await r.press('この穴・飛び地を削除');
    expect(r.lands()).toEqual(['国 A: 土地south3']);
    r.clean();
  });

  it('世界の全部を 1 つの国にする', async () => {
    const r = await reader('世界の全部を 1 つの国にする');
    await r.press('▱ 面');
    await r.tap([30, 0]);
    await r.press('一周の輪郭にする');
    r.sees('一周（北極側が土地）');
    await r.press('閉じて確定'); await r.type('名前', '国 A'); await r.press('保存');
    // 保存した後も［▱ 面］は選択されたままなので、続けてクリックする。
    expect(r.app.has('add-input-layer')).toBe(true);
    await r.tap([30, 0]);
    await r.press('一周の輪郭にする', '反対側にする');
    r.sees('一周（南極側が土地）');
    await r.press('閉じて確定'); await r.type('名前', '国 B'); await r.press('保存');
    await r.press('∪ 結合');
    await r.tap([30, 40], [30, -40]);
    await r.press('結合を確定');
    await r.press('結合を実行');
    r.sees('なし（世界の全部が土地）');
    r.clean();
  });

  it('海を追加して、削除する', async () => {
    const r = await reader('海を追加する', [countryA({ at: [], side: N })]);
    await r.press('◎ 穴・飛び地');
    await r.tap([0, -40], ...SEA.at);
    await r.press('リングを確定');
    expect(r.lands()).toEqual(['国 A: 土地north0 穴4']);
    await r.tap([0, -40], [10, 60]);
    await r.press('一周の輪郭にする');
    r.sees('一周（北極側が穴）');
    await r.press('反対側にする');
    expect(screenText()).toContain('一周（南極側が穴）');
    await r.press('反対側にする', 'リングを確定');
    r.clean();
  });

  it.each([
    ['囲んだ海', { at: [], side: N } as const, [SEA], [0, -40], [40, 20], 'この穴・飛び地を削除'],
    ['一周する海岸線の外の海', circle(20, N), [], [0, 50], [0, -40], 'この海を削除'],
  ] as const)('海を削除する（%s）', async (_, outer, seas, land, sea, button) => {
    const r = await reader('海を削除する', [countryA(outer, seas)]);
    await r.press('◎ 穴・飛び地', '穴・飛び地を削除');
    await r.tap(land, sea);
    await r.press(button);
    expect(r.lands()).toEqual(['国 A: 土地north0']);
    r.clean();
  });

  it('土地のほうをクリックすると国を削除する確認が開き、［キャンセル］で戻る', async () => {
    const r = await reader('海を削除する', [countryA(circle(20, N))]);
    await r.press('◎ 穴・飛び地', '穴・飛び地を削除');
    await r.tap([0, 50], [0, 60]);
    await r.press('キャンセル');
    expect(r.lands()).toEqual(['国 A: 土地north3']);
  });

  it.each([
    ['一部を切り抜いて分割する', { at: [], side: N } as const, [[-20, 0], [20, 0], [20, 30], [-20, 30], [-20, 0]]],
    ['分割', circle(20, N), [[-20, 0], [0, 60], [20, 0]]],
    ['分割', circle(20, N), [[-150, 50], [-30, 55], [90, 50], [-150, 50]]],
    ['分割', circle(20, N), [[-20, 0], [0, 95], [150, 0]]],
  ] as const)('%s', async (heading, outer, line) => {
    const r = await reader(heading, [countryA(outer)]);
    await r.press('✂ 分割');
    await r.tap([10, 70], ...line);
    await r.press('分断線を確定');
    await vi.waitFor(() => named('引き継ぎ先を確定'));
    await r.press('引き継ぎ先を確定');
    await vi.waitFor(() => field('名前'));
    await r.type('名前', '国 B');
    await r.press('保存');
    await vi.waitFor(() => { expect(r.lands().map((l) => l.split(':')[0])).toEqual(['国 A', '国 B']); });
    r.clean();
  });

  it('頂点 1 個の面に、辺の中点をドラッグして頂点を追加する', async () => {
    const r = await reader('頂点の編集', [countryA({ at: [[0, 40]], side: N })]);
    await r.press('◇ 頂点');
    await r.tap([60, 60]);
    await r.app.drag([180, 40], [170, 20]);
    expect(Number(/\d+$/.exec(r.lands()[0]!)![0])).toBeGreaterThan(1);
    r.clean();
  });

  it('州を追加すると直轄領ができる。世界を一周する州では上位領域を選ぶ', async () => {
    const r = await reader('州の追加と直轄領', [countryA(circle(20, N))]);
    await r.press('▱ 面');
    await r.tap([-20, 40], [20, 40], [0, 60]);
    await r.press('閉じて確定');
    expect(field('上位領域')).toHaveDisplayValue('国 A');
    await r.press('保存');
    expect(r.lands().some((l) => l.startsWith('国 A 直轄領'))).toBe(true);
    r.clean();
    cleanup();
    const s = await reader('州の追加と直轄領', [countryA(circle(20, N))]);
    await s.press('▱ 面');
    await s.tap([0, 60]);
    await s.app.click('add-circle-world');
    await s.press('閉じて確定');
    expect(field('上位領域')).toHaveDisplayValue('最上位（上位領域を持たない）');
  });

  it('海岸をまたぐ範囲で穴あけをする', async () => {
    const r = await reader('穴あけ', [countryA(circle(20, N))]);
    await r.press('⊙ 穴あけ');
    await r.tap([10, 70], [-20, 0], [20, 0], [20, 50], [-20, 50]);
    await r.press('穴あけを確定');
    await vi.waitFor(() => field('名前'));
    await r.type('名前', '州');
    await r.press('保存');
    await vi.waitFor(() => { expect(r.lands()).toHaveLength(2); });
    r.clean();
  });

  it('地図の端まで下ろした面を変換する', async () => {
    const r = await reader('地図の端まで下ろした面を変換する',
      [countryA({ at: [[-180, -60], [-90, -65], [0, -62], [90, -66], [180, -60], [180, -90], [-180, -90]] })]);
    await r.tap([10, -80]);
    r.sees('ふつうの輪郭');
    await r.press('一周の輪郭に変換');
    r.sees('一周（南極側が土地）');
    expect(r.lands()).toEqual(['国 A: 土地south4']);
    r.clean();
  });

  it('頂点 2 個でも一周の輪郭にできる', async () => {
    const r = await reader('頂点 1 個か 2 個で作成する');
    await r.press('▱ 面');
    await r.tap([30, 70], [120, 60]);
    await r.press('一周の輪郭にする', '閉じて確定', '保存');
    expect(r.lands()).toEqual([expect.stringContaining('土地north2')]);
    r.clean();
  });

  it('反対にした土地がほかの面情報と重なると、重なりの解決の画面が開く', async () => {
    const r = await reader('土地の側を反対にする', [countryA(circle(20, N)), country('国 C', box(-20, -40, 20, -10))]);
    await r.tap([10, 60]);
    await r.press('反対側にする');
    await vi.waitFor(() => { r.sees('重なりの解決'); });
  });

  it('穴の側に、頂点を共有する別の国を作成する', async () => {
    const r = await reader('帯状に世界を一周する地物の作り方',
      [countryA(circle(-20, S), [{ at: [[-120, -60], [0, -62], [120, -60]], side: S }])]);
    await r.press('▱ 面');
    await r.tap([-120, -60], [0, -62], [120, -60]);
    await r.app.click('add-complete');
    await r.app.click('add-save');
    const [a, b] = featuresAt(r.app.store.getState().domain, timePointYear(1000)).map((f) => new Set<string>(referencedVertexIds(f)));
    expect([...b!].filter((id) => a!.has(id))).toHaveLength(3);
    r.clean();
  });

  it('海にほかの国があるときに海を削除すると、重なりの解決の画面が開く', async () => {
    const r = await reader('海を削除する', [countryA(circle(20, N)), country('国 C', box(-20, -40, 20, -10))]);
    await r.press('◎ 穴・飛び地', '穴・飛び地を削除');
    await r.tap([0, 50], [-90, -40]);
    await r.press('この海を削除');
    await vi.waitFor(() => { r.sees('重なりの解決'); });
  });

  it('東西の両端で接する 2 つの国を結合すると、世界を一周する 1 つの面になる', async () => {
    const r = await reader('結合', [
      countryA({ at: [[-180, -30], [-90, -30], [0, -30], [0, 30], [-90, 30], [-180, 30]] }),
      country('国 C', { at: [[0, -30], [90, -30], [-180, -30], [-180, 30], [90, 30], [0, 30]] }),
    ]);
    await r.press('∪ 結合');
    await r.tap([-90, 0], [90, 0]);
    await r.press('結合を確定', '結合を実行');
    await vi.waitFor(() => { expect(r.lands(), r.app.text('statusbar-result')).toHaveLength(1); });
    expect(r.lands()[0]).toMatch(/(north|south)/);
    r.clean();
  });

  it('世界を一周する穴がある面は、穴を通って海へ出る 1 本の分断線で分割する', async () => {
    const r = await reader('分割', [countryA(circle(20, N), [circle(70, N)])]);
    await r.press('✂ 分割');
    await r.tap([10, 50], [-20, 0], [-20, 80], [60, 80], [60, 0]);
    await r.press('分断線を確定');
    await vi.waitFor(() => named('引き継ぎ先を確定'));
    await r.press('引き継ぎ先を確定');
    await vi.waitFor(() => field('名前'));
    await r.type('名前', '国 B');
    await r.press('保存');
    await vi.waitFor(() => { expect(r.lands()).toHaveLength(2); });
    r.clean();
  });
});

describe('マニュアルの「できないこと」は、画面でも断られ、次にすることが分かる', () => {
  const next = (): string => document.querySelector('[data-testid="option-bar-next-step"]')?.textContent ?? '';
  const drawn = async (...points: LonLat[]) => {
    const r = await reader('できないこと');
    await r.app.click('tool-add.area');
    await r.tap(...points);
    return r;
  };

  it('輪郭が自分と交わる形は、［1 つ戻す］で直せる', async () => {
    const r = await drawn([-20, 0], [20, 30], [20, 0], [-20, 30]);
    await r.app.click('add-complete');
    expect(next()).toContain('自己交差');
    await r.press('1 つ戻す', '1 つ戻す');
    await r.tap([20, 0], [20, 30]);
    expect(r.app.has('add-complete')).toBe(true);
  });

  it('極に頂点があると一周の表示にならず、極の頂点まで戻して置き直すと一周になる', async () => {
    const r = await drawn([-120, -60], [-60, -89], [0, -60], [60, -60], [120, -60], [180, -60]);
    expect(screenText()).not.toContain('一周（南極側が土地）');
    await r.press('1 つ戻す', '1 つ戻す', '1 つ戻す', '1 つ戻す', '1 つ戻す');
    await r.tap([-60, -80], [0, -60], [60, -60], [120, -60], [180, -60]);
    r.sees('一周（南極側が土地）');
  });

  it('経度が同じ 2 個の頂点では一周の輪郭にできない', async () => {
    const r = await drawn([0, 0], [0, 30]);
    await r.app.click('add-circle-world');
    expect(next()).toContain('経度が同じ');
    await r.press('1 つ戻す');
    await r.tap([60, 30]);
    await r.app.click('add-circle-world');
    expect(screenText()).toContain('一周（北極側が土地）');
  });

  it('両側が同じ広さの、北極から南極まで届く面は、頂点をずらすよう案内する', async () => {
    const r = await drawn([-90, 95], [-90, 0], [90, -95], [90, 0]);
    await r.app.click('add-complete');
    expect(r.app.has('add-name')).toBe(false);
    expect(next()).toContain('頂点を少しずら');
    await r.press('1 つ戻す');
    await r.tap([70, 0]);
    await r.app.click('add-complete');
    expect(r.app.has('add-name')).toBe(true);
  });

  const cut = async (tool: string, confirm: string, outer: RingSpec, ...points: LonLat[]): Promise<string> => {
    const r = await reader('できないこと', [countryA(outer)]);
    await r.app.click(tool);
    await r.tap(...points);
    act(() => { fireEvent.click(named(confirm)); });
    await vi.waitFor(() => { expect(next()).toContain('ません'); });
    expect(r.lands()).toHaveLength(1);
    return next();
  };
  const AROUND: LonLat[] = [[-150, 50], [-30, 55], [90, 50], [-150, 50]];

  it('世界を一周する範囲の穴あけは、分割を案内する', async () => {
    expect(await cut('tool-edit.drill', '穴あけを確定', circle(20, N), [10, 70], ...AROUND)).toContain('分割');
  });

  it('一周する輪郭が無い国は、世界を一周する線で分割できない', async () => {
    const said = await cut('tool-edit.knife', '分断線を確定', box(-60, 0, 60, 60), [10, 30], ...AROUND);
    expect(said).toContain('面の外から外まで');
    expect(said).not.toContain('途中に頂点を配置');
  });

  it('極で終わる線では分割できない', async () => {
    expect(await cut('tool-edit.knife', '分断線を確定', circle(20, N), [10, 70], [0, 0], [0, 95])).toContain('極を通り');
  });

  it('穴がある面には、右サイドバーに［反対側にする］を表示しない', async () => {
    const r = await reader('できないこと', [countryA(circle(20, N), [box(0, 40, 30, 55)])]);
    await r.tap([-60, 70]);
    expect(r.app.text('property-panel')).toContain('輪郭一周（北極側が土地）');
    expect(() => named('反対側にする')).toThrow();
  });
});

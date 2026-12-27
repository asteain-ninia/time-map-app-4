// B764: 下位領域ができた年の歴史の錨を削除しても、下位領域は残るので集約地物のままである。確認は「1 つ前の記録の状態が
// 継続します（形・…）」と言わず、確定した後の地物と合う文を出す。実際の App で確認を読み、確定した記録と比べる。
//
//   npx vitest run src/ui/app-anchor-delete-aggregate-b764.test.tsx

import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND, withKindLabel, type Feature } from '../domain/feature';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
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

const look = (feature: Feature, name: string, kind: string): Feature => withKindLabel(withName(feature, name), kind);

/** 国 L は 1000 年に連合 U の下の 1 枚の面で、1100 年に改名し、1200 年から最上位の集約地物（州 a・b）。 */
async function opened(year: number): Promise<AppBench> {
  const whole = leafTile('L', 0, 0, 20, 10, 'U');
  const a = leafTile('a', 0, 0, 10, 10, 'L', [whole]);
  const b = leafTile('b', 10, 0, 10, 10, 'L', [whole, a]);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [
      history('U', [{ year: 1000, features: [withName(aggregate('U'), '連合')], vertices: [] }]),
      history('L', [
        { year: 1000, features: [look(whole.feature, '旧国', '県')], vertices: whole.vertices },
        { year: 1100, features: [look(whole.feature, '途中の国', '県')], vertices: whole.vertices },
        { year: 1200, features: [look(aggregate('L'), '新国', '国')], vertices: [] },
      ]),
      history('a', [{ year: 1200, features: [withName(a.feature, '州 a')], vertices: a.vertices }]),
      history('b', [{ year: 1200, features: [withName(b.feature, '州 b')], vertices: b.vertices }]),
    ],
  });
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('L')));
  await app.flush();
  return app;
}
const at = (app: AppBench, year: number): Feature => featureByIdAt(app.store.getState().domain, timePointYear(year), fid('L'))!;
const lines = (): (string | null)[] =>
  Array.from(screen.getByTestId('anchor-delete-impact-gone').querySelectorAll('li'), (e) => e.textContent);

describe('歴史の錨の削除の確認で、集約地物の状態の言い方（B764）', () => {
  it('下位領域ができた年の歴史の錨なら、集約地物のままで、名前・種別が 1 つ前の値になると言う', async () => {
    const app = await opened(1200);
    await app.click('anchor-interval-delete-anchor-L-2');
    expect(lines()).toEqual([
      '1200年から始まる、この地物の状態の記録が 1 件削除されます（名前の変更: 途中の国 → 新国／種別の変更: 県 → 国／上位領域の変更: 連合 → なし）',
      'この年からも下位領域を持つ集約地物のままで、名前・種別・上位領域は 1 つ古い記録の内容になります（土地の外形は下位領域から決まります）',
    ]);
    await app.click('anchor-delete-impact-confirm');
    const after = at(app, 1200);
    expect([after.kind, after.attributes.name, after.kindLabel, after.parentId]).toEqual([FEATURE_KIND.Aggregate, '途中の国', '県', fid('U')]);
  });

  it('1 枚の面のままの地物なら、今までどおり、1 つ前の記録の状態が継続すると言う', async () => {
    const app = await opened(1100);
    await app.click('anchor-interval-delete-anchor-L-1');
    expect(lines()).toContain('この年からは、1 つ前の記録の状態が継続します（形・名前・種別・上位領域）');
    await app.click('anchor-delete-impact-confirm');
    expect([at(app, 1100).kind, at(app, 1100).attributes.name]).toEqual([FEATURE_KIND.Leaf, '旧国']);
  });
});

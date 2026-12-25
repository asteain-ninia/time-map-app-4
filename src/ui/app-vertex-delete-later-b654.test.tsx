// B654: 形が残る頂点の削除が、同じ地物のより新しい年の歴史の錨にも効くことを、画面の入口から確かめる
// （右サイドバーの保存で改名し、地図で頂点を押して Delete キーで削除する）。決まりは技術方針 §6.22。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';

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

/** 1000 年からの四角 (0,0)(20,0)(20,20)(0,20)。 */
function world(): DomainProject {
  const a = leafTile('a', 0, 0, 20, 20);
  return {
    ...buildEmptyProject(),
    histories: [history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }])],
  };
}

async function start(): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as never, world());
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
}

/** その年の地物 a の「名前 座標の並び」。 */
function shapeAt(app: AppBench, year: number): string {
  const root = app.store.getState().domain;
  const f = featureByIdAt(root, timePointYear(year), fid('a'));
  if (f?.kind !== 'leaf') return '居ない';
  const store = verticesAt(root, timePointYear(year));
  const points = f.shape.rings[0]!.vertexIds.map((v) => {
    const c = getVertex(store, v)!.coordinate;
    return `${String(c.lon)},${String(c.lat)}`;
  });
  return `${f.attributes.name} ${points.join(' ')}`;
}

async function renameAt(app: AppBench, year: number, name: string): Promise<void> {
  await app.moveTo(year);
  await app.click('feature-list-item-a');
  act(() => {
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: name } });
  });
  await app.flush();
  await app.click('save-button');
}

/** 「頂点」のツールで、地図の頂点を押して選び、Delete キーで削除して確認を通す。 */
async function deleteVertexAt(app: AppBench, year: number, lon: number, lat: number): Promise<void> {
  await app.moveTo(year);
  if (app.text('app-active-tool') !== 'edit.vertex') await app.click('tool-edit.vertex');
  await app.tap('map-input-layer', lon, lat);
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('Delete', { code: 'Delete' });
  await app.click('vertex-delete-impact-confirm');
}

const undo = async (app: AppBench): Promise<void> => {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
};

describe('頂点の削除は、より新しい年の歴史の錨にも効く（B654）', () => {
  it('1300 年に改名した後、1100 年で角を削除すると、1300 年からも角が無い。元に戻す 1 回で両方の年が戻る', async () => {
    const app = await start();
    await renameAt(app, 1300, '後の名');
    expect(shapeAt(app, 1300)).toBe('後の名 0,0 20,0 20,20 0,20');

    await deleteVertexAt(app, 1100, 20, 20);
    expect(shapeAt(app, 1000)).toBe('エー 0,0 20,0 20,20 0,20');
    expect(shapeAt(app, 1100)).toBe('エー 0,0 20,0 0,20');
    expect(shapeAt(app, 1299)).toBe('エー 0,0 20,0 0,20');
    expect(shapeAt(app, 1300)).toBe('後の名 0,0 20,0 0,20');

    await undo(app);
    expect(shapeAt(app, 1100)).toBe('エー 0,0 20,0 20,20 0,20');
    expect(shapeAt(app, 1300)).toBe('後の名 0,0 20,0 20,20 0,20');
  });

  it('1300 年に改名 → 1100 年で辺に頂点を追加して引く → 同じ年にその頂点を削除すると、1300 年にも出っ張りが残らない', async () => {
    const app = await start();
    await renameAt(app, 1300, '後の名');
    await app.moveTo(1100);
    await app.click('tool-edit.vertex');
    await app.drag([10, 0], [10, -4]);
    expect(shapeAt(app, 1300)).toBe('後の名 0,0 10,-4 20,0 20,20 0,20');

    await deleteVertexAt(app, 1100, 10, -4);
    expect(shapeAt(app, 1100)).toBe('エー 0,0 20,0 20,20 0,20');
    expect(shapeAt(app, 1300)).toBe('後の名 0,0 20,0 20,20 0,20');
  });
});

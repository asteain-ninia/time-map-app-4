// B654: 形が残る頂点の削除が、同じ地物のより新しい年の歴史の錨にも反映されることを、画面の操作から
// 確かめる（右サイドバーの保存で改名し、地図で頂点を押して Delete キーで削除する）。決まりは技術方針
// §6.22。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLeafFeature, type Feature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, getVertex, type Vertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { loadedResponse, mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import { APP_STRINGS } from './shell/strings';
import { formatTimePoint } from './timeline/time-display';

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

async function start(project: DomainProject = world()): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as never, project);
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

/** 状態行に出る、より新しい年の記録にも反映した知らせ。 */
const carriedNotice = (from: number, to: number, count: number): string =>
  APP_STRINGS.vertexDeleteCarriedForward(formatTimePoint(timePointYear(from)), formatTimePoint(timePointYear(to)), count);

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
    // 頂点の移動と同じ形で、どの年まで反映したかを状態行に表示する。
    expect(app.text('statusbar-result')).toContain(carriedNotice(1100, 1300, 1));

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
    expect(app.text('statusbar-result')).toContain(carriedNotice(1100, 1300, 1));
  });

  it('1500 年にドラッグして移動した角は、1100 年にその角を削除しても、1500 年から移動した位置に残る', async () => {
    const app = await start();
    await renameAt(app, 1300, '後の名');
    await app.moveTo(1500);
    await app.click('tool-edit.vertex');
    await app.drag([20, 20], [24, 24]);
    expect(shapeAt(app, 1500)).toBe('後の名 0,0 20,0 24,24 0,20');

    await deleteVertexAt(app, 1100, 20, 20);
    expect(shapeAt(app, 1100)).toBe('エー 0,0 20,0 0,20');
    expect(shapeAt(app, 1300)).toBe('後の名 0,0 20,0 0,20');
    expect(shapeAt(app, 1500)).toBe('後の名 0,0 20,0 24,24 0,20');
    expect(app.text('statusbar-result')).toContain(carriedNotice(1100, 1300, 1));
  });

  it('より新しい年の歴史の錨が無ければ、今までどおりの結果の文だけを表示する', async () => {
    const app = await start();
    await deleteVertexAt(app, 1100, 20, 20);
    expect(shapeAt(app, 1100)).toBe('エー 0,0 20,0 0,20');
    // 反映した年を言う文は出ない（結果の文は年を含まない）。
    expect(app.text('statusbar-result')).not.toBe('');
    expect(app.text('statusbar-result')).not.toContain(formatTimePoint(timePointYear(1100)));
  });

  it('より新しい年にだけ居る隣と重なる削除は、重なりの解決で止まり、解決して確定した文にも同じ知らせが付く', async () => {
    // a の角 d は a の内側へ入り込んでいる。a から d を削除すると、1300 年から居る b の出っ張り（q・d・p の三角）を覆う。
    const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
    const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), { lon, lat });
    const leaf = (id: string, name: string, ring: readonly string[]): Feature =>
      createLeafFeature(
        asFeatureId(id),
        createBasicAttributes(name, 0, 1),
        COLOR,
        createShape([createTerritoryRing(asRingId(`r-${id}`), ring.map(asVertexId))]),
      );
    const q = v('q', 10, 0);
    const d = v('d', 9, 5);
    const p = v('p', 10, 10);
    const aVertices = [v('a0', 0, 0), q, d, p, v('a3', 0, 10)];
    const a = leaf('a', 'エー', ['a0', 'q', 'd', 'p', 'a3']);
    const b = leaf('b', 'ビー', ['q', 'b1', 'b2', 'p', 'd']);
    const app = await start({
      ...buildEmptyProject(),
      histories: [
        history('a', [
          { year: 1000, features: [a], vertices: aVertices },
          { year: 1300, features: [withName(a, '後の名')], vertices: aVertices },
        ]),
        history('b', [{ year: 1300, features: [b], vertices: [q, v('b1', 20, 0), v('b2', 20, 10), p, d] }]),
      ],
    });
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(1100);
    await app.click('feature-list-item-a');
    await app.click('tool-edit.vertex');
    act(() => app.store.getState().replaceVertexSelection(fid('a'), [asVertexId('d')]));
    await app.flush();
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('Delete', { code: 'Delete' });
    await app.click('vertex-delete-impact-confirm');

    // 重なりの全部の行で、編集した a を残す側に選んで［適用］を押す。
    expect(app.has('conflict-dialog')).toBe(true);
    for (const row of document.querySelectorAll('[data-testid^="conflict-row-"][data-state]')) {
      act(() => { fireEvent.click(row.querySelectorAll('input[data-testid^="policy-"]')[0]!); });
      await app.flush();
    }
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));

    expect(shapeAt(app, 1100)).toBe('エー 0,0 10,0 10,10 0,10');
    expect(shapeAt(app, 1300)).toBe('後の名 0,0 10,0 10,10 0,10');
    expect(app.text('statusbar-result')).toContain(
      APP_STRINGS.vertexDeleteCarriedForwardSentence(formatTimePoint(timePointYear(1100)), formatTimePoint(timePointYear(1300)), 1),
    );
  });

  it('重なりを解決してどの年の形も元に戻った削除では、より新しい年に反映したと表示しない（B580）', async () => {
    // b は a の穴をちょうど埋め、角を a と共有する。穴の角を 1 つ削除すると a が b の上へ広がり、b を残すと元に戻る。
    const COLOR = createColorInfo(false, '#102030', '#405060', '#708090');
    const outer = ['o0', 'o1', 'o2', 'o3'];
    const inner = ['h0', 'h1', 'h2', 'h3'];
    const vertices = [[0, 0], [30, 0], [30, 30], [0, 30], [10, 10], [20, 10], [20, 20], [10, 20]]
      .map(([lon, lat], i) => createVertex(asVertexId([...outer, ...inner][i]!), { lon: lon!, lat: lat! }));
    const ring = createTerritoryRing(asRingId('r-a'), outer.map(asVertexId));
    const a = createLeafFeature(asFeatureId('a'), createBasicAttributes('エー', 0, 1), COLOR,
      createShape([ring, createHoleRing(asRingId('r-h'), inner.map(asVertexId), ring.id)]));
    const b = createLeafFeature(asFeatureId('b'), createBasicAttributes('ビー', 0, 1), COLOR,
      createShape([createTerritoryRing(asRingId('r-b'), inner.map(asVertexId))]));
    const app = await start({
      ...buildEmptyProject(),
      histories: [
        history('a', [
          { year: 1000, features: [a], vertices },
          { year: 1300, features: [withName(a, '後の名')], vertices },
        ]),
        history('b', [{ year: 1000, features: [b], vertices: vertices.slice(4) }]),
      ],
    });
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(1150);
    await app.click('feature-list-item-a');
    await app.click('tool-edit.vertex');
    act(() => app.store.getState().replaceVertexSelection(fid('a'), [asVertexId('h0')]));
    await app.flush();
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('Delete', { code: 'Delete' });
    await app.click('vertex-delete-impact-confirm');
    expect(app.has('conflict-dialog')).toBe(true);
    for (const row of document.querySelectorAll('[data-testid^="conflict-row-"][data-state]')) {
      act(() => { fireEvent.click(row.querySelectorAll('input[data-testid^="policy-"]')[1]!); });
      await app.flush();
    }
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
    const holeAt = (year: number): number => {
      const f = featureByIdAt(app.store.getState().domain, timePointYear(year), fid('a'));
      return f?.kind === 'leaf' ? new Set(f.shape.rings[1]?.vertexIds).size : -1;
    };
    expect([1150, 1300].map(holeAt)).toEqual([4, 4]);
    expect(app.text('statusbar-result')).not.toContain(carriedNotice(1150, 1300, 1));
    expect(app.text('statusbar-result')).not.toBe('');
  });
});

describe('飛び地がなくなる頂点の削除は、より新しい年に描き直してある飛び地を残す（B670）', () => {
  /**
   * 四角 (0,0)〜(20,20) と、飛び地 (40,0)〜(50,10)。1200 年は名前だけが違う。1300 年に、飛び地へ頂点 (45,-8) を
   * 追加してある。1500 年は、飛び地が 1000 年の写しのままである。
   */
  function islandWorld(): DomainProject {
    const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), { lon, lat });
    const outer = [v('o0', 0, 0), v('o1', 20, 0), v('o2', 20, 20), v('o3', 0, 20)];
    const island = [v('e0', 40, 0), v('e1', 50, 0), v('e2', 50, 10), v('e3', 40, 10)];
    const extra = v('x', 45, -8);
    const leaf = (name: string, ring: readonly Vertex[]): Feature =>
      createLeafFeature(
        fid('a'),
        createBasicAttributes(name, 0, 1),
        createColorInfo(true, '#102030', '#405060', '#708090'),
        createShape([
          createTerritoryRing(asRingId('r-out'), outer.map((p) => p.id)),
          createTerritoryRing(asRingId('r-e'), ring.map((p) => p.id)),
        ]),
      );
    return {
      ...buildEmptyProject(),
      histories: [
        history('a', [
          { year: 1000, features: [leaf('エー', island)], vertices: [...outer, ...island] },
          { year: 1200, features: [leaf('後の名', island)], vertices: [...outer, ...island] },
          { year: 1300, features: [leaf('後の名', [island[0]!, extra, ...island.slice(1)])], vertices: [...outer, ...island, extra] },
          { year: 1500, features: [leaf('後の名', island)], vertices: [...outer, ...island] },
        ]),
      ],
    };
  }

  /** その年の飛び地の頂点の数（無ければ 0）。 */
  const islandSize = (root: DomainProject, year: number): number => {
    const f = featureByIdAt(root, timePointYear(year), fid('a'));
    return f?.kind === 'leaf' ? (f.shape.rings[1]?.vertexIds.length ?? 0) : -1;
  };
  const sizes = (app: AppBench): readonly number[] =>
    [1100, 1150, 1200, 1300, 1500].map((year) => islandSize(app.store.getState().domain, year));

  it('1150 年に飛び地の 4 頂点をまとめて削除すると、写しのままの 1200 年からもなくなり、描き直した 1300 年から先は変わらない。保存して開き直しても同じで、元に戻す 1 回で戻る', async () => {
    const savedManifests: unknown[] = [];
    const app = await mountApp(() => harness.stores.at(-1) as never, islandWorld(), (bench) => {
      const capture = async ({ manifest }: { readonly manifest: unknown }) => {
        savedManifests.push(manifest);
        return { ok: true as const, path: '/tmp/bench.gimoza' };
      };
      Object.assign(bench.api, { save: capture, saveAs: capture });
    });
    await app.moveTo(1150);
    await app.click('mode-view');
    expect(sizes(app)).toEqual([4, 4, 4, 5, 4]);

    const deleteIsland = async (): Promise<void> => {
      await app.click('feature-list-item-a');
      if (app.text('app-active-tool') !== 'edit.vertex') await app.click('tool-edit.vertex');
      act(() => app.store.getState().replaceVertexSelection(fid('a'), ['e0', 'e1', 'e2', 'e3'].map(asVertexId)));
      await app.flush();
      act(() => (document.activeElement as HTMLElement | null)?.blur());
      await app.key('Delete', { code: 'Delete' });
      await app.click('vertex-delete-impact-confirm');
    };
    await deleteIsland();
    expect(sizes(app)).toEqual([4, 0, 0, 5, 4]);
    expect(app.text('statusbar-result')).toContain(carriedNotice(1150, 1200, 1));

    await undo(app);
    expect(sizes(app)).toEqual([4, 4, 4, 5, 4]);
    await deleteIsland();
    const after = app.store.getState().domain;
    expect(sizes(app)).toEqual([4, 0, 0, 5, 4]);
    expect(checkConsistency(after, getCalendar('gregorian')).inconsistencies).toEqual([]);

    // 保存して開き直す。保存の前の確認も、開くときの修復の確認も出ない。
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('s', { ctrlKey: true, code: 'KeyS' });
    await waitFor(() => expect(app.has('overwrite-confirm') || app.has('pre-save-confirm') || savedManifests.length === 1).toBe(true));
    if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
    expect(app.has('pre-save-confirm')).toBe(false);
    await waitFor(() => expect(savedManifests).toHaveLength(1));
    app.api.next = async () => ({ ...loadedResponse(after), manifest: savedManifests[0] as never });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await waitFor(() => expect(app.store.getState().domain).not.toBe(after));
    expect(app.has('repair-dialog')).toBe(false);
    expect(sizes(app)).toEqual([4, 0, 0, 5, 4]);
    expect(JSON.stringify(serialize(app.store.getState().domain))).toBe(JSON.stringify(serialize(after)));
  });
});

import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createCoordinate } from '../domain/coordinate';
import { referencedVertexIds } from '../domain/feature';
import { pointInPolygon, POINT_LOCATION } from '../domain/geometry/index';
import { checkConsistency, serialize } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { locateInWorldArea } from '../domain/world-ring/world-ring';
import { sameWorldLand, worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { Canvas2DMapRenderer } from '../render/canvas2d-renderer';
import { DEFAULT_KNIFE_STYLE } from '../render/knife-batch';
import type { RenderBatch } from '../render/map-renderer';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import type { SaveRequest, SaveResponse } from '../shell/ipc/contract';
import { clickWhenEnabled, mountApp, runLabeledMenuCommand, typeInto } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { F, hist, project, Y } from './fixtures-vanish-shape';
import { box, face, landAt, oneYear, type LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';
import { COMMAND_ID } from './shell/commands';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => vi.restoreAllMocks());

const valley = face('A', { at: [[0,0], [30,0], [30,30], [21,30], [21,9], [9,9], [9,30], [0,30]] });
const neighbour = face('C', box(-12, 0, 0, 30));
const at = 1100;
const future = 1400;
const path = '/tmp/b1336.gimoza';
const samples: readonly LonLat[] = [[4,24], [15,4], [25,24]];

it.each([0,1,2])('B1336: 引き継ぎ選択 %i で地図予告・共有境・より新しい年・保存を確かめる', async (choice) => {
  let batch: RenderBatch | undefined;
  const draw = Canvas2DMapRenderer.prototype.drawBatch;
  vi.spyOn(Canvas2DMapRenderer.prototype, 'drawBatch').mockImplementation(function (this: Canvas2DMapRenderer, next) {
    batch = next;
    draw.call(this, next);
  });
  const saved: Uint8Array[] = [];
  const start = project([
    hist('A', [{ year: 1000, end: future, features: [valley.feature], vertices: valley.vertices }, { year: future, features: [{ ...valley.feature, attributes: { ...valley.feature.attributes, name: '未来の谷国' } }], vertices: valley.vertices }]),
    oneYear(neighbour),
  ]);
  const app = await mountApp(latestStore, start, ({ api }) => {
    const save = async (request: SaveRequest): Promise<SaveResponse> => {
      saved.push(buildTmap(request));
      return { ok: true, path };
    };
    Object.assign(api, { save, saveAs: save });
  });
  const root = () => app.store.getState().domain;
  const stamp = () => serialize(root());
  await app.moveTo(at);
  await app.click('mode-view');
  const before = stamp();
  await app.click('tool-edit.knife');
  await app.tap('knife-input-layer', 15, 4);
  await app.tap('knife-input-layer', -16, 15);
  await app.tap('knife-input-layer', 45, 15);
  await clickWhenEnabled(app, 'knife-confirm-cut');
  await screen.findByTestId('knife-confirm-inheritor');
  expect(screen.getAllByTestId(/^knife-choose-/)).toHaveLength(3);

  // 一度別の片を選び、選び直したときプレビューが確定内容に合わせて組み直されることを確かめる。
  const previewFor = (selected: number) => {
    const shapes = (batch?.primitives ?? []).filter(p => p.kind === 'shape' && p.stroke === DEFAULT_KNIFE_STYLE.pieceStroke);
    expect(shapes).toHaveLength(2);
    const own = shapes.find(p => p.kind === 'shape' && p.fill === DEFAULT_KNIFE_STYLE.inheritFill);
    const made = shapes.find(p => p.kind === 'shape' && p.fill === DEFAULT_KNIFE_STYLE.newFill);
    if (own?.kind !== 'shape' || made?.kind !== 'shape') throw Error('missing preview');
    const contains = (shape: typeof own, p: LonLat) => shape.pieces.some(poly =>
      pointInPolygon(createCoordinate(...p), poly) === POINT_LOCATION.Inside);
    const keep = samples.map(p => contains(own,p));
    expect(keep.filter(Boolean)).toHaveLength(1);
    expect(samples.map(p => contains(made,p))).toEqual(keep.map(k => !k));
    expect(made.pieces).toHaveLength(keep[1] ? 2 : 1);
    // SVG の輪も同じく、接する土地は1本の輪、離れた土地は2本。番号札は3枚のまま。
    const newPath = screen.getByTestId(selected === 0 ? 'knife-preview-1' : 'knife-preview-0');
    expect((newPath.getAttribute('d')?.match(/M/g) ?? [])).toHaveLength(keep[1] ? 2 : 1);
    expect(screen.getAllByTestId(/^knife-piece-tag-/)).toHaveLength(3);
    return keep;
  };
  const other = (choice + 1) % 3;
  await app.click(`knife-choose-${other}`);
  let otherKeep: boolean[] = [];
  await waitFor(() => { otherKeep = previewFor(other); });
  await app.click(`knife-choose-${choice}`);
  let keep: boolean[] = [];
  await waitFor(() => { keep = previewFor(choice); expect(keep).not.toEqual(otherKeep); });
  expect(app.text('knife-inherit-sentence')).toContain('残りの 2 つはまとまって 1 つの新しい地物になります。');
  await clickWhenEnabled(app, 'knife-confirm-inheritor');
  await screen.findByTestId('add-name');
  const otherNumbers = [1,2,3].filter(n => n !== choice + 1).join('・');
  expect(app.text('add-form-note')).toContain(`地図の番号 ${otherNumbers} を合わせた 1 つの新しい地物の名前と種別です。`);
  expect(app.text('option-bar-next-step')).toContain('分かれた 2 つが 1 つの新しい地物になります。');
  await typeInto(app, 'add-name', '新しい国');
  await clickWhenEnabled(app, 'add-save');
  await waitFor(() => expect(app.has('add-name')).toBe(false));

  const after = stamp();
  const live = featuresAt(root(), Y(at));
  expect(live).toHaveLength(3);
  const made = live.filter(f => f.attributes.name === '新しい国');
  expect(made).toHaveLength(1);
  const id = String(made[0]!.id);
  const [oldLand, newLand] = [landAt(root(), 'A', at)!, landAt(root(), id, at)!];
  expect(newLand).toHaveLength(keep[1] ? 2 : 1);
  expect(sameWorldLand([...oldLand,...newLand], landAt(start, 'A', at)!)).toBe(true);
  expect(worldOverlapDeg2(oldLand, newLand)).toBe(0);
  expect(samples.map(p => locateInWorldArea(createCoordinate(...p), oldLand) === POINT_LOCATION.Inside)).toEqual(keep);
  expect(sameWorldLand(landAt(root(), 'C', at)!, landAt(start, 'C', at)!)).toBe(true);
  // 隣との同じ辺の両端と、その途中にできた切り口は、座標だけでなく頂点の番号も共有する。
  const c = live.find(f => f.id === F('C'))!;
  const neighbourIds = referencedVertexIds(c);
  const dividedIds = new Set(live.filter(f => f.id !== F('C')).flatMap(referencedVertexIds));
  const vertices = verticesAt(root(), Y(at)).byId;
  for (const lat of [0,15,30]) {
    const shared = [...neighbourIds].filter(vid => {
      const v = vertices.get(vid)?.coordinate;
      return v?.lon === 0 && v.lat === lat && dividedIds.has(vid);
    });
    expect(shared).toHaveLength(1);
  }
  // FR-44: より新しい年に同じ形の歴史の錨があれば、その年から新しい地物を残さない。
  expect(featuresAt(root(), Y(future)).map(f => String(f.id)).sort()).toEqual(['A','C']);
  expect(sameWorldLand(landAt(root(),'A',future)!, landAt(start,'A',future)!)).toBe(true);
  const later = (manifest: typeof before) => manifest.histories.find(h => h.featureId === 'A')!.entries.at(-1)!;
  expect(later(after).anchor.id).toBe(later(before).anchor.id);
  expect([later(after).start,later(after).end]).toEqual([later(before).start,later(before).end]);
  const laterFeature = featuresAt(root(), Y(future)).find(f => f.id === F('A'))!;
  expect(laterFeature.attributes.name).toBe('未来の谷国');
  // B278 の既存規則どおり、形・歴史の錨は引き継ぎ、隣との共有を保つ切り口だけが一直線の辺に残る。
  const laterVertices = verticesAt(root(), Y(future)).byId;
  expect(referencedVertexIds(laterFeature).map(vid => laterVertices.get(vid)?.coordinate)).toEqual([
    ...valley.vertices.map(v => v.coordinate), createCoordinate(0,15),
  ]);
  const laterNeighbour = featuresAt(root(), Y(future)).find(f => f.id === F('C'))!;
  const common = referencedVertexIds(laterFeature).filter(vid => referencedVertexIds(laterNeighbour).includes(vid));
  expect(common.map(vid => laterVertices.get(vid)?.coordinate.lat).sort((a,b) => (a ?? 0)-(b ?? 0))).toEqual([0,15,30]);
  expect(after.histories.find(h => h.featureId === id)!.entries.at(-1)?.end).toEqual(later(before).start);
  expect(checkConsistency(root(), getCalendar('gregorian')).inconsistencies).toEqual([]);

  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(stamp()).toEqual(before);
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(stamp()).toEqual(after);
  await app.click('tool-edit.select');
  await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileSaveAs);
  await waitFor(() => expect(saved).toHaveLength(1));
  const loaded = loadTmapBytes(path, saved[0]!);
  if (!loaded.ok) throw Error(loaded.reason);
  expect(loaded.manifest.histories).toEqual(after.histories);
  const previous = root();
  app.api.next = async () => loaded;
  await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileOpen);
  await waitFor(() => expect(root()).not.toBe(previous));
  expect(app.has('repair-dialog')).toBe(false);
  expect(stamp()).toEqual(loaded.manifest);
}, 60_000);

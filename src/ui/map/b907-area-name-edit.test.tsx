// B907: 画面の編集を確定したあとは、名前の索引が古い土地のまま残らない。
import { expect, it } from 'vitest';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency';
import { asRingId, asVertexId } from '../../domain/ids';
import { POINT_LOCATION } from '../../domain/geometry/predicates';
import { createVertex } from '../../domain/vertex';
import { locateInWorldArea } from '../../domain/world-ring/world-ring';
import type { EvaluatedArea } from '../../render/feature-layer';
import { inScreen, reselectHarness } from '../../render/fixtures-name-reselect';
import { NAME_LAYOUT, type PlacedName } from '../../render/name-placement';
import { createLiveShapeEditBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { project, Y } from '../fixtures-vanish-shape';
import { box, circle, face, type Face, N, oneYear } from '../fixtures-world-circling';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { buildCommittedFeatures } from './committed-features';

const year = Y(1000);
const display = { globalDepth: 0, focus: { originId: null, depth: 0, emphasize: false } };
const nameAt = (lat: number): PlacedName => ({
  layout: NAME_LAYOUT.Level, at: { lon: 0, lat }, fontDeg: 4,
  glyphs: [{ text: 'A', x: -0.5, y: 0, angle: 0, mirrored: false }, { text: '国', x: 0.5, y: 0, angle: 0, mirrored: false }],
  extent: { left: -1.1, right: 1.1, top: -0.55, bottom: 0.55 },
});

function drawing(root: DomainRoot, lon: number, lat: number, name: PlacedName) {
  const f = buildCommittedFeatures(root, year, null, display).find((one): one is EvaluatedArea => one.kind === 'area')!;
  expect(f).toBeDefined();
  const camera = { centerLon: lon, centerLat: lat, zoom: 40 };
  const viewport = { widthCss: 400, heightCss: 320, devicePixelRatio: 1 };
  const h = reselectHarness({ wholes: () => name });
  h.frame([f], camera, { viewport });
  const [label] = h.pass(5000);
  if (label === undefined) throw new Error('名前が無い');
  expect(label.uncapped).not.toBe(name);
  expect(inScreen(label, camera, viewport)).toBe(true);
  return { f, label };
}

function move(root: DomainRoot, material: Face, change: (lon: number, lat: number) => readonly [number, number]) {
  let next = 0;
  const result = createLiveShapeEditBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`B907-v${next++}`),
    nextRingId: () => asRingId(`B907-r${next++}`),
  }, UI_COMMAND_LABEL.VertexMove).startProcess(createEditProposal(material.feature.id, year, {
    feature: material.feature,
    vertices: material.vertices.map(({ id, coordinate }) => {
      const [lon,lat] = change(coordinate.lon, coordinate.lat);
      return createVertex(id, { lon,lat });
    }),
  }));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`頂点を移動できない: ${result.status}`);
  return result;
}

it('普通の輪の右辺を内側に移して取り消す・やり直す', () => {
  const material = face('A',box(-30,-30,30,30));
  const root = project([oneYear(material)]);
  const global = nameAt(0);
  const before = drawing(root,25,0,global);
  expect(drawing(root,25.1,0,global).f.shape[0]![0]).toBe(before.f.shape[0]![0]);
  const changed = move(root,material,(lon,lat)=>[lon===30?24:lon,lat]);
  const after = drawing(changed.state,25,0,global);
  expect(after.f.shape[0]![0]).not.toBe(before.f.shape[0]![0]);
  expect(after.label.name.at.lon + 0.5 * after.label.fontPx / 40).toBeLessThan(24);
  expect(Math.max(...before.f.shape[0]![0]!.map((p)=>p.lon))).toBe(30);
  const undone = changed.command.undo(changed.state).state;
  expect(drawing(undone,25,0,global).label).toEqual(before.label);
  expect(drawing(changed.command.redo(undone).state,25,0,global).label).toEqual(after.label);
});

it('一周する輪の岸を北へ動かして取り消す・やり直す', () => {
  const material = face('A',circle(40,N));
  const root = project([oneYear(material)]);
  const global = nameAt(65);
  const before = drawing(root,180,60,global);
  expect(drawing(root,180.1,60,global).f.world).toBe(before.f.world);
  const changed = move(root,material,(lon)=>[lon,62]);
  const after = drawing(changed.state,180,60,global);
  expect(after.f.world).not.toBe(before.f.world);
  expect(after.f.shape[0]![0]).not.toBe(before.f.shape[0]![0]);
  expect(after.label.fontPx).toBeLessThan(before.label.fontPx);
  expect(after.label.name.at.lat - 0.55 * after.label.fontPx / 40).toBeGreaterThan(62);
  expect(locateInWorldArea(after.label.name.at,after.f.world!)).toBe(POINT_LOCATION.Inside);
  const undone = changed.command.undo(changed.state).state;
  expect(drawing(undone,180,60,global).label).toEqual(before.label);
  expect(drawing(changed.command.redo(undone).state,180,60,global).label).toEqual(after.label);
});

import { writeFileSync } from 'node:fs';
import { createAnchor, createAnchorSnapshot } from '../src/domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../src/domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { FULL_WORLD_META, PRESET_BASEMAP_ID } from '../src/domain/basemap/preset';
import { createLeafFeature } from '../src/domain/feature';
import { quantizeCoordinate } from '../src/domain/geometry/quantize';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { serialize, type DomainProject } from '../src/domain/persistence';
import { createShape, createTerritoryRing, createHoleRing, type Ring } from '../src/domain/ring';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear } from '../src/domain/time/time-point';
import { createVertex, createVertexStore } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { DEFAULT_UI_SETTINGS } from '../src/domain/persistence/fixtures';
// B227 第109: 共有する曲境の角が多い材料。既存ファイルを上書きしない。
const mode = process.argv.find(a => a.startsWith('--mode='))?.slice(7) ?? 'rough';
if (!['wave', 'rough', 'rough-touch'].includes(mode)) throw Error('mode: wave / rough / rough-touch');
const path = process.argv.find(a => a.startsWith('--out='))?.slice(6);
if (path === undefined) throw Error('out');
const calendar = getCalendar('gregorian');
const style = createColorInfo(false, '#102030', '#405060', '#708090');
const histories = Array.from({ length: 861 }, (_, i) => {
  const id = asFeatureId('face-' + i), x = -175 + (i % 31) * 10, y = -70 + Math.floor(i / 31) * 5;
  const steps = Array.from({ length: 65 }, (_, k) => k / 65);
  const points = [...steps.map(t => ({ lon: x + 10 * t, lat: y })), ...steps.map(t => ({ lon: x + 10, lat: y + 5 * t })), ...steps.map(t => ({ lon: x + 10 - 10 * t, lat: y + 5 })), ...steps.map(t => ({ lon: x, lat: y + 5 - 5 * t }))];
  const warp = (pt: { lon: number; lat: number ;}) => quantizeCoordinate(mode === 'wave' ? { lon: pt.lon + .35 * Math.sin(pt.lat * .31), lat: pt.lat + .2 * Math.sin(pt.lon * .37) } : { lon: pt.lon + .23 * Math.sin(pt.lat * .91) + .035 * Math.sin(pt.lat * 3.17), lat: pt.lat + .22 * Math.sin(pt.lon * .79) + .037 * Math.sin(pt.lon * 2.81) });
  const vs = points.map(warp).map(p => createVertex(asVertexId('v-' + p.lon + ',' + p.lat), p));
  const rid = asRingId(id + '-outer'), rings: Ring[] = [createTerritoryRing(rid, vs.map(v => v.id))];
  if (i < 365) {
    const addHole = (ps: readonly { lon: number; lat: number }[], suffix: string) => {
      const hole = ps.map(warp).map(p => {
        const vertexId = asVertexId('v-' + p.lon + ',' + p.lat);
        const existing = vs.find(v => v.id === vertexId);
        if (existing !== undefined) return existing;
        const next = createVertex(vertexId, p);
        vs.push(next);
        return next;
      });
      rings.push(createHoleRing(asRingId(id + '-hole-' + suffix), hole.map(v => v.id), rid));
    };
    // 第110: 実材で見つかった外周接触13面・穴同士接触5面を模した、角の多い曲境。
    if (mode === 'rough-touch' && i < 13) {
      addHole([{ lon: x, lat: y }, { lon: x + 3, lat: y + 1 }, { lon: x + 2, lat: y + 2 }], 'outer-touch');
    } else if (mode === 'rough-touch' && i < 18) {
      addHole([{ lon: x + 5, lat: y + 2.5 }, { lon: x + 3, lat: y + 2 }, { lon: x + 3, lat: y + 3 }], 'left');
      addHole([{ lon: x + 5, lat: y + 2.5 }, { lon: x + 7, lat: y + 2 }, { lon: x + 7, lat: y + 3 }], 'right');
    } else {
      const hole = [{ lon: x + 3, lat: y + 1 }, { lon: x + 3, lat: y + 3 }, { lon: x + 7, lat: y + 3 }, { lon: x + 7, lat: y + 1 }].map(warp).map((p, j) => createVertex(asVertexId(id + '-hole-' + j), p));
      vs.push(...hole);
      rings.push(createHoleRing(asRingId(id + '-hole'), hole.map(v => v.id), rid));
    }
  }
  const f = createLeafFeature(id, createBasicAttributes(id, 0, 1), style, createShape(rings));
  const anchor = createAnchor(asAnchorId(id + '-anchor'), createAnchorSnapshot([f], createVertexStore(vs)));
  return { featureId: id, series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], calendar) };
});
const project: DomainProject = { histories, settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true }, baseMap: { source: PRESET_BASEMAP_ID, meta: FULL_WORLD_META }, uiSettings: DEFAULT_UI_SETTINGS };
writeFileSync(path, buildTmap({ manifest: serialize(project), baseMapImage: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=', 'base64') }), { flag: 'wx' });

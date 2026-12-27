// B227: ファイルを開く際の修復検査を同じ材料・同じ起点で測る（Electron の画面時間ではない）。
// npx vite-node scripts/measure-consistency-load.ts --mode=wavy --repeats=5
// npx vite-node scripts/measure-consistency-load.ts --file=path/to/COPY.gimoza --repeats=5
// 指定した実ファイルには一切書き込まない。結果は件数・報告全体のハッシュ・各処理の時間だけ。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createAnchor, createAnchorSnapshot } from '../src/domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../src/domain/anchor-series';
import { createBasicAttributes, createColorInfo, withName } from '../src/domain/attributes';
import { FULL_WORLD_META, PRESET_BASEMAP_ID } from '../src/domain/basemap/preset';
import { createLeafFeature, withAttributes } from '../src/domain/feature';
import { quantizeCoordinate } from '../src/domain/geometry/quantize';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { checkRepairConsistency, isParsed, manifestToProject, parseManifest, serialize, type DomainProject } from '../src/domain/persistence';
import { distinctAnchorTimes } from '../src/domain/persistence/consistency';
import { autoRepairOnLoad } from '../src/domain/persistence/repair';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear } from '../src/domain/time/time-point';
import { createVertex, createVertexStore } from '../src/domain/vertex';
import { buildTmap, readTmap } from '../src/shell/io/tmap';
import { DEFAULT_UI_SETTINGS } from '../src/domain/persistence/fixtures';

const MODES = ['isolated','shared','rename','wavy','wavy-rename'] as const;
type Mode = (typeof MODES)[number];
const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
function synthetic(mode: Mode): DomainProject {
  const rename = mode === 'rename' || mode === 'wavy-rename';
  const curved = mode === 'wavy' || mode === 'wavy-rename';
  const isolated = mode === 'isolated';
  const segments = rename ? 21 : 24;
  const histories = Array.from({ length: 689 }, (_, i) => {
    const id = asFeatureId(`tile-${String(i)}`);
    const x = -175 + (i % 31) * 10, y = -65 + Math.floor(i / 31) * 5;
    const w = isolated ? 9 : 10, h = isolated ? 4 : 5;
    const steps = Array.from({ length: segments }, (_, j) => j / segments);
    const coords = [
      ...steps.map(t => ({ lon: x + w*t, lat:y })),
      ...steps.map(t => ({ lon: x+w, lat:y+h*t })),
      ...steps.map(t => ({ lon: x+w-w*t, lat:y+h })),
      ...steps.map(t => ({ lon: x, lat:y+h-h*t })),
    ].map(c => quantizeCoordinate(curved
      ? { lon: c.lon + .35*Math.sin(c.lat*.31), lat: c.lat + .2*Math.sin(c.lon*.37) }
      : c));
    const vertices = coords.map(c => createVertex(
      asVertexId(`${isolated ? id : 'v'}-${String(c.lon)},${String(c.lat)}`),c,
    ));
    const feature = createLeafFeature(
      id, createBasicAttributes(`Tile ${String(i)}`,0,1), COLOR,
      createShape([createTerritoryRing(asRingId(`${id}-ring`),vertices.map(v=>v.id))]),
    );
    const split = 1 + i % 43;
    const entry = (suffix: string, f: typeof feature, start: number, end: number | null) => createAnchorEntry(
      createAnchor(asAnchorId(id+suffix),createAnchorSnapshot([f],createVertexStore(vertices))),
      timePointYear(start),end===null?null:timePointYear(end),
    );
    return {
      featureId:id,
      series:normalizeSeries(rename && i<86 ? [
        entry('-a',feature,0,split),
        entry('-b',withAttributes(feature,withName(feature.attributes,`Renamed ${String(i)}`)),split,null),
      ] : [entry('-a',feature,0,null)],CAL),
    };
  });
  return {
    histories,
    settings: { calendarId:'gregorian', gridSpacingDeg:10, snapDistancePx:50, autoColorDefault:true },
    baseMap: { source:PRESET_BASEMAP_ID, meta:FULL_WORLD_META },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

const getArg = (name: string): string | undefined => process.argv.find(a=>a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const repeats = Number(getArg('repeats') ?? '5');
if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 100) throw new Error('repeats は1〜100の整数');
const file = getArg('file');
const mode = MODES.find(m=>m===(getArg('mode') ?? 'wavy'));
if (file === undefined && mode === undefined) throw new Error('mode が不明です');
// ZIP の背景地図は時間の比較対象ではない。合成材は固定の1px PNGを使う（実ファイルはそのまま読む）。
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=','base64');
const bytes = file===undefined ? buildTmap({manifest:serialize(synthetic(mode!)),baseMapImage:image}) : readFileSync(file);
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function load() {
  const start = performance.now();
  const zip = readTmap(bytes);
  const afterZip = performance.now();
  if (!zip.ok) throw new Error(`ZIP: ${zip.reason}`);
  const parsed = parseManifest(zip.contents.manifest);
  const afterParse = performance.now();
  if (!isParsed(parsed)) throw new Error('parseManifest: 読み込み失敗');
  const project = manifestToProject(parsed.manifest);
  const afterManifest = performance.now();
  const calendar = getCalendar(project.settings.calendarId);
  const auto = autoRepairOnLoad(project,calendar);
  const afterAuto = performance.now();
  const report = checkRepairConsistency(auto.project,calendar);
  const afterCheck = performance.now();
  const entries = auto.project.histories.flatMap(h=>h.series.entries);
  return {
    zip:afterZip-start, parse:afterParse-afterZip, manifest:afterManifest-afterParse,
    auto:afterAuto-afterManifest, consistency:afterCheck-afterAuto, total:afterCheck-start,
    series:auto.project.histories.length, anchors:entries.length,
    features:entries.reduce((n,e)=>n+e.anchor.snapshot.features.length,0),
    vertices:entries.reduce((n,e)=>n+e.anchor.snapshot.vertices.byId.size,0),
    slices:distinctAnchorTimes(auto.project.histories,calendar).length,
    report:hash(report), rows:report.inconsistencies.length,
    moved:auto.createdCount+auto.mergedCount,
  };
}
const first = load(), runs = Array.from({length:repeats},load);
if (runs.some(r=>r.report!==first.report)) throw new Error('同じ入力で報告が変わりました');
const median=(values: number[]): number => {
  const a=[...values].sort((x,y)=>x-y), i=Math.floor(a.length/2);
  return a.length%2===0?(a[i-1]!+a[i]!)/2:a[i]!;
};
console.log(JSON.stringify({
  source:file===undefined?mode:'file', byteCount:bytes.length,
  first, runs, medianMs:Object.fromEntries(
    (['zip','parse','manifest','auto','consistency','total'] as const).map(k=>[k,median(runs.map(r=>r[k]))])),
},null,2));

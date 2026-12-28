// B323: 実データは使わず、隣接する面の頂点の項目数を実データ近くまで増やす。実行: npx vite-node
// scripts/measure-ring-flaw-notices.ts。同じ入力で B324 までの検査と B323 も含む検査を交互に
// 計測する。実機や元の実データとの絶対時間比較ではない。ファイルの読み書きもない。
import { createAnchor, createAnchorSnapshot } from '../src/domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../src/domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { PRESET_BASEMAP_ID, FULL_WORLD_META } from '../src/domain/basemap/preset';
import { createLeafFeature } from '../src/domain/feature';
import { quantizeCoordinate } from '../src/domain/geometry/quantize';
import { firstRingFlaw, ringFlaws } from '../src/domain/geometry/ring-flaws';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { checkConsistency, checkRepairConsistency, detectUnsharedSeamInconsistencies, detectBrokenTerritoryRings } from '../src/domain/persistence';
import type { DomainProject } from '../src/domain/persistence';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear } from '../src/domain/time/time-point';
import { createVertex, createVertexStore } from '../src/domain/vertex';
import { DEFAULT_UI_SETTINGS } from '../src/domain/persistence/fixtures';

const CAL = getCalendar('gregorian');
const STYLE = createColorInfo(true, '#102030', '#405060', '#708090');

function build(count: number, anchors: number, segments: number): DomainProject {
  const histories = Array.from({ length: count }, (_, i) => {
    const id = `tile-${i}`, x = -175 + (i % 31) * 10, y = -75 + Math.floor(i / 31) * 5;
    const steps = Array.from({ length: segments }, (_, j) => j / segments);
    const coords = [
      ...steps.map(t => ({ lon: x + 10 * t, lat: y })),
      ...steps.map(t => ({ lon: x + 10, lat: y + 5 * t })),
      ...steps.map(t => ({ lon: x + 10 - 10 * t, lat: y + 5 })),
      ...steps.map(t => ({ lon: x, lat: y + 5 - 5 * t })),
    ].map(quantizeCoordinate);
    // T字を1か所と、同じ座標を別idにする角を1か所だけ混ぜる。
    if (i === 200) coords.splice(segments + 2, 1);
    const vertices = coords.map((c, j) =>
      createVertex(asVertexId(`${i === 300 && j === 0 ? 'separate' : 'v'}-${c.lon},${c.lat}`), c));
    const feature = createLeafFeature(
      asFeatureId(id), createBasicAttributes(`Tile ${i}`, 0, 1), STYLE,
      createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map(v => v.id))]),
    );
    return {
      featureId: feature.id,
      series: normalizeSeries(Array.from({ length: anchors }, (_, j) => createAnchorEntry(
        createAnchor(asAnchorId(`${id}-${j}`), createAnchorSnapshot([feature], createVertexStore(vertices))),
        timePointYear(j * 100), j + 1 === anchors ? null : timePointYear((j + 1) * 100),
      )), CAL),
    };
  });
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: PRESET_BASEMAP_ID, meta: FULL_WORLD_META },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function measure<T>(f: () => T): { ms: number; result: T } {
  const t = performance.now();
  const result = f();
  return { ms: performance.now() - t, result };
}
function summary(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1), values };
}


for (const [count, anchors, segments] of [[775,1,21],[689,3,8]] as const) {
  const project = build(count, anchors, segments);
  // B324の公開された検査を組み合わせる。時間の断面を二度集めるので、旧版の絶対時間ではない。
  const oldPass = () => {
    const report = checkRepairConsistency(project,CAL);
    return {...report,notices:detectUnsharedSeamInconsistencies(project.histories,CAL)};
  };
  const full = () => checkConsistency(project,CAL);
  const firstBase = measure(oldPass), firstFull = measure(full);
  const expected = firstFull.result;
  if (JSON.stringify(firstBase.result) !== JSON.stringify(expected) ||
      detectBrokenTerritoryRings(project.histories,CAL).length !== 0) throw new Error('正常な材料が傷と見なされた');
  const baseMs:number[] = [], fullMs:number[] = [], ringMs:number[] = [];
  for (let i=0;i<7;i++) {
    const runBase = () => baseMs.push(measure(oldPass).ms);
    const runFull = () => {
      const got = measure(full);
      if (JSON.stringify(got.result) !== JSON.stringify(expected)) throw new Error('報告が変わりました');
      fullMs.push(got.ms);
    };
    if (i%2===0) {runBase();runFull();} else {runFull();runBase();}
    const rings = measure(()=>detectBrokenTerritoryRings(project.histories,CAL));
    if(rings.result.length!==0) throw new Error('傷の検出結果が変わりました');
    ringMs.push(rings.ms);
  }
  console.log(JSON.stringify({
    features:count,anchors,segments,
    vertices:project.histories.flatMap(h=>h.series.entries).reduce((n,e)=>n+e.anchor.snapshot.vertices.byId.size,0),
    seamNotices:expected.notices?.length ?? 0,
    firstMs:{base:firstBase.ms,full:firstFull.ms},
    baseMs:summary(baseMs),fullMs:summary(fullMs),ringOnlyMs:summary(ringMs),
  }));
}

// 交差が極端に多い古い輪。既定では安全な通知のみを対象とし、全組を測り直す場合は引数で指定する。
const starN = 3001;
const star = Array.from({length:starN},(_,i)=>{
  const a=2*Math.PI*((i*1500)%starN)/starN;
  return {lon:20*Math.cos(a),lat:20*Math.sin(a)};
});
const starFirst=measure(()=>firstRingFlaw(star));
if(starFirst.result!=='self-cross') throw new Error('交差の多い輪の知らせが変わりました');
console.log(JSON.stringify({
  vertices:starN,first:starFirst,
  ...(process.argv.includes('--count-pathological') ? {all:measure(()=>ringFlaws(star))}:{}),
}));

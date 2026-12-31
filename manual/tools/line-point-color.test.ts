import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { deriveSelectedColor } from '../../src/domain/coloring/color-math';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize } from '../../src/domain/persistence/index';

import { buildSampleProject, LINE_POINT_FILL_COLOR, LINE_POINT_SELECTED_COLOR } from './build';
import { ciede2000, ciede2000Lab, contrastRatio, type Lab } from './color-difference';
import { parseSampleDefinition } from './definition';

/** 線と点の色が、下絵のどの色とも少なくともこれだけ離れること（CIEDE2000）。 */
const MIN_DELTA_E00 = 25;

/** 下絵の様式の正本から、海と第一〜第五分高面の 6 色を読む（写しを持たない）。 */
function basemapColors(): { name: string; color: string }[] {
  const path = join(dirname(fileURLToPath(import.meta.url)), '..', 'basemap', 'style.json');
  const style = JSON.parse(readFileSync(path, 'utf8')) as {
    sea: { name: string; color: string };
    bands: { name: string; color: string }[];
  };
  return [style.sea, ...style.bands].map(({ name, color }) => ({ name, color }));
}

describe('色の差の計算', () => {
  // Sharma・Wu・Dalal（2005）の CIEDE2000 の試験データ（組の番号は原表のもの）。
  const sharma: [number, Lab, Lab, number][] = [
    [1, [50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [7, [50, 0, 0], [50, -1, 2], 2.3669],
    [12, [50, 2.5, 0], [50, 3.1736, 0.5854], 1.0],
    [17, [50, 2.5, 0], [73, 25, -18], 27.1492],
    [18, [50, 2.5, 0], [61, -5, 29], 22.8977],
    [19, [50, 2.5, 0], [56, -27, -3], 31.903],
    [20, [50, 2.5, 0], [58, 24, 15], 19.4535],
    [25, [60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [33, [2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
  ];
  it.each(sharma)('試験データの組 %i', (_n, a, b, expected) => {
    expect(ciede2000Lab(a, b)).toBeCloseTo(expected, 4);
    expect(ciede2000Lab(b, a)).toBeCloseTo(expected, 4);
  });

  it('同じ色は差 0、白と黒のコントラスト比は 21', () => {
    expect(ciede2000('#556fb5', '#556fb5')).toBe(0);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 6);
  });
});

describe('線情報と点情報の色', () => {
  it('下絵の 6 色のどれとも CIEDE2000 で 25 以上離れる（選んでいる間の色も）', () => {
    const colors = basemapColors();
    expect(colors).toHaveLength(6);
    for (const { name, color } of colors) {
      expect(ciede2000(LINE_POINT_FILL_COLOR, color), `${name} ${color}`).toBeGreaterThanOrEqual(MIN_DELTA_E00);
      expect(ciede2000(LINE_POINT_SELECTED_COLOR, color), `選択中 ${name} ${color}`).toBeGreaterThanOrEqual(MIN_DELTA_E00);
    }
  });

  it('選んでいる間の色は、選ぶ前の色と CIEDE2000 で 25 以上離れる', () => {
    expect(ciede2000(LINE_POINT_FILL_COLOR, LINE_POINT_SELECTED_COLOR)).toBeGreaterThanOrEqual(MIN_DELTA_E00);
  });

  it('しきい値は見分けられない色を断る（パレットの 1 色目と海、アプリの規則で導いた選択中の色と元の色）', () => {
    expect(ciede2000('#4e79a7', '#556fb5')).toBeLessThan(MIN_DELTA_E00);
    expect(ciede2000(LINE_POINT_FILL_COLOR, deriveSelectedColor(LINE_POINT_FILL_COLOR))).toBeLessThan(MIN_DELTA_E00);
  });

  it('生成器は線と点をこの色で作る', () => {
    const d = parseSampleDefinition({
      id: 't',
      title: 't',
      projectName: 't',
      timeline: { min: 1900, max: 2000 },
      sources: {},
      features: [
        { kind: 'point', id: 'p', name: 'p', from: 1950, at: [10, 10] },
        { kind: 'line', id: 'l', name: 'l', from: 1950, path: [[0, 0], [10, 10]] },
      ],
    });
    const { project } = buildSampleProject(d, {});
    const colorOf = (id: string) => project.histories.find((h) => h.featureId === id)!.series.entries[0]!.anchor.snapshot.features[0]!.color;
    for (const id of ['p', 'l']) {
      expect(colorOf(id).fillColor).toBe(LINE_POINT_FILL_COLOR);
      expect(colorOf(id).selectedColor).toBe(LINE_POINT_SELECTED_COLOR);
      expect('autoColorEnabled' in colorOf(id)).toBe(false);
    }
  });

  it.each(['08-japan-capitals','25-roman-road','26-maglev'])('%s: 既存の定義から点線の旧許可を持たない見本を作って開き直せる',sample=>{
    const file=join(dirname(fileURLToPath(import.meta.url)),'..','samples',sample,'sample.json');
    const d=parseSampleDefinition(JSON.parse(readFileSync(file,'utf8')));
    expect(Object.keys(d.sources)).toHaveLength(0); // 外部の資料を必要としない見本。
    const {project}=buildSampleProject(d,{});
    const manifest=serialize(project);
    const features=manifest.histories.flatMap(h=>h.entries.flatMap(e=>e.anchor.snapshot.features));
    const pointLine=features.filter(f=>f.kind==='point'||f.kind==='line');
    expect(pointLine.length).toBeGreaterThan(0);
    for(const feature of pointLine) {
      expect('autoColorEnabled' in feature.color).toBe(false);
      expect(feature.color.fillColor).toBe(LINE_POINT_FILL_COLOR);
      expect(feature.color.selectedColor).toBe(LINE_POINT_SELECTED_COLOR);
    }
    const parsed=parseManifest(manifest);
    expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
    if(parsed.outcome!==PARSE_OUTCOME.Ok)throw new Error('生成した見本を開けない');
    expect(serialize(manifestToProject(parsed.manifest))).toEqual(manifest);
  });
});

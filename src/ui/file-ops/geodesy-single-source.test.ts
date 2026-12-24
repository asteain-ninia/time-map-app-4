// 測地の値（赤道長・扁平率）の置き場は、保存ファイルの `ui.project` の 1 か所だけ（現状.md の B326）。
//
// 以前は `settings.project.geo` にも同じ値の写しがあり、新規作成の既定が 2 か所で違い、E2E の観測
// （leafReport）だけが写しの方で面積を測っていた。ここでは **生のマニフェスト** を読み込みの境界
// （`parseManifest`）へ通して確かめる ―― 実データの生成器がまだ `settings.project.geo` を書くので、
// 読むときに捨てること（壊れた値でも開けること）も同じ場所で守る。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import { createLeafFeature } from '../../domain/feature';
import { multiPolygonAreaKm2 } from '../../domain/geo/geodesy';
import { createGeoParams } from '../../domain/geo/geo-params';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import {
  PARSE_OUTCOME,
  manifestToProject,
  parseManifest,
  serialize,
  type DomainProject,
} from '../../domain/persistence/index';
import { FLATTENING_MAX, FLATTENING_MIN } from '../../domain/persistence/settings-constraints';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex } from '../../domain/vertex';
import { leafReport } from '../e2e/leaf-report';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';

import { buildEmptyProject } from './save-context';

const GEODESY_KEYS: ReadonlySet<string> = new Set(['geo', 'equatorKm', 'equatorLengthKm', 'flattening']);

/** 生のマニフェストの中で測地の値を持つ鍵を、場所 → 値の表にして全部挙げる。 */
function geodesyValues(value: unknown, path = ''): Record<string, unknown> {
  if (value === null || typeof value !== 'object') return {};
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const here = path === '' ? key : `${path}.${key}`;
    if (GEODESY_KEYS.has(key)) out[here] = child;
    else Object.assign(out, geodesyValues(child, here));
  }
  return out;
}

/** 書き換えて読み込みの境界へ渡すための、生のマニフェストの形。 */
interface RawManifest {
  settings: { project: Record<string, unknown> };
  ui?: { project: Record<string, unknown> };
}

const SQUARE_ID = 'sq';
const AT = timePointYear(1000);

/** 新規作成の土台に、経度 0〜10・緯度 0〜10 の四角を 1 つ足したプロジェクト。 */
function projectWithSquare(): DomainProject {
  const corners: readonly (readonly [number, number])[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`${SQUARE_ID}-${i}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(SQUARE_ID),
    createBasicAttributes('四角', 0, 0),
    createColorInfo(true, '#112233', '#ffb300', '#0d47a1'),
    createShape([createTerritoryRing(asRingId(`r-${SQUARE_ID}`), vertices.map((v) => v.id))]),
    { kindLabel: '国' },
  );
  return applyAddProposal(buildEmptyProject(), {
    featureId: feature.id,
    anchorTime: AT,
    snapshot: { feature, vertices, sharedCandidateIds: new Map() },
  });
}

function rawManifestOf(project: DomainProject): RawManifest {
  return structuredClone(serialize(project)) as unknown as RawManifest;
}

/** 生のマニフェストを、アプリの読み込みと同じ境界を通してプロジェクトにする。 */
function load(raw: RawManifest): DomainProject {
  const parsed = parseManifest(raw);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) {
    throw new Error(`読み込めない: ${JSON.stringify(parsed)}`);
  }
  return manifestToProject(parsed.manifest);
}

/** 四角を、赤道長と扁平率を名指しして測った面積（km²）。 */
function squareAreaKm2(project: DomainProject, equatorLengthKm: number, flattening: number): number {
  const entry = project.histories[0]!.series.entries[0]!;
  const feature = entry.anchor.snapshot.features[0]!;
  if (feature.kind !== 'leaf') throw new Error('四角が面でない');
  const shape = resolveLeafShape(feature.shape, entry.anchor.snapshot.vertices);
  if (shape === undefined) throw new Error('四角の形が引けない');
  return multiPolygonAreaKm2(shape, createGeoParams(equatorLengthKm, flattening));
}

describe('測地の値の置き場は ui.project の 1 か所だけ（B326）', () => {
  it('新規作成のファイルが測地の値を持つのは ui.project だけで、値は設定の既定', () => {
    expect(geodesyValues(serialize(buildEmptyProject()))).toEqual({
      'ui.project.equatorLengthKm': DEFAULT_PROJECT_SETTINGS.equatorLengthKm,
      'ui.project.flattening': DEFAULT_PROJECT_SETTINGS.flattening,
    });
  });

  it('settings.project.geo が ui.project と違う値でも、E2E の観測の面積は ui.project の値で測る', () => {
    const raw = rawManifestOf(projectWithSquare());
    raw.settings.project['geo'] = { equatorKm: 20000, flattening: 0.5 };
    raw.ui!.project['equatorLengthKm'] = 30000;
    raw.ui!.project['flattening'] = 0.1;

    const project = load(raw);
    const report = leafReport(project, AT, { ids: [SQUARE_ID] });

    expect(report.entries[0]!.areaKm2).toBe(squareAreaKm2(project, 30000, 0.1));
    expect(report.entries[0]!.areaKm2).not.toBe(squareAreaKm2(project, 20000, 0.5));
  });

  it('ui の無いファイルは設定の既定で測る（settings.project.geo から値を移さない）', () => {
    const raw = rawManifestOf(projectWithSquare());
    raw.settings.project['geo'] = { equatorKm: 20000, flattening: 0.5 };
    delete raw.ui;

    const project = load(raw);
    const report = leafReport(project, AT, { ids: [SQUARE_ID] });

    expect(report.entries[0]!.areaKm2).toBe(
      squareAreaKm2(project, DEFAULT_PROJECT_SETTINGS.equatorLengthKm, DEFAULT_PROJECT_SETTINGS.flattening),
    );
  });

  it.each([
    ['実データの生成器が書く形', { equatorKm: 42035, flattening: 0 }],
    ['赤道長が 0', { equatorKm: 0, flattening: 0 }],
    ['扁平率が 1', { equatorKm: 40075, flattening: 1 }],
    ['数でない', 'x'],
    ['null', null],
  ])('settings.project.geo（%s）は読むときに捨てて開き、保存し直すと書かない', (_label, geo) => {
    const raw = rawManifestOf(projectWithSquare());
    raw.settings.project['geo'] = geo;
    raw.ui!.project['equatorLengthKm'] = 30000;
    raw.ui!.project['flattening'] = 0.1;

    expect(geodesyValues(serialize(load(raw)))).toEqual({
      'ui.project.equatorLengthKm': 30000,
      'ui.project.flattening': 0.1,
    });
  });

  it('有効な範囲の測地の値は、保存と読み直しの往復で変わらない', () => {
    fc.assert(
      fc.property(
        fc.double({ min: Number.MIN_VALUE, max: 1e9, noNaN: true }),
        fc.double({ min: FLATTENING_MIN, max: FLATTENING_MAX, noNaN: true }),
        (equatorLengthKm, flattening) => {
          const raw = rawManifestOf(buildEmptyProject());
          raw.ui!.project['equatorLengthKm'] = equatorLengthKm;
          raw.ui!.project['flattening'] = flattening;

          expect(geodesyValues(serialize(load(raw)))).toEqual({
            'ui.project.equatorLengthKm': equatorLengthKm,
            'ui.project.flattening': flattening,
          });
        },
      ),
      { seed: 32601, numRuns: 200 },
    );
  });
});

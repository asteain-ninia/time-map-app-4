// 見本の形を読む部品。録画の準備（`prepare`）と検査（`verify`）で使う。

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from '@playwright/test';

import { maxDeviationM, segmentsCross, type LonLat } from '../../manual/tools/thin';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../../src/domain/feature';
import { createGeoParams } from '../../src/domain/geo/geo-params';
import type { DomainProject } from '../../src/domain/persistence/index';
import type { RING_KIND } from '../../src/domain/ring';
import { shapeAreaKm2 } from '../../src/domain/world-ring/recorded-shape';
import { readSourceText } from '../../src/test-support/read-source-text';
import { verticesAt } from '../../src/ui/live-lookup';
import type { WorldPos } from '../helpers';
import { featuresAtTime } from './sample';
import { toTimePoint, whenText, type When } from './when';

const samplesDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'manual', 'samples');

/** `manual/samples/<id>/` の JSON（打つ点など）を読む。型は呼び手が付ける。 */
export function readSampleJson(sampleId: string, fileName: string): unknown {
  return JSON.parse(readSourceText(join(samplesDir, sampleId, fileName)));
}

export const asWorld = (p: LonLat): WorldPos => ({ lon: p[0], lat: p[1] });
export const asLonLat = (p: WorldPos): LonLat => [p.lon, p.lat];

/** その年の、その名前の地物（1 つに決まること）。 */
export function featureNamed(project: DomainProject, at: When, name: string): Feature {
  const found = featuresAtTime(project, at).filter((f) => f.attributes.name === name);
  expect(found, `${whenText(at)}の ${name}`).toHaveLength(1);
  return found[0]!;
}

function leafOf(feature: Feature): LeafFeature {
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(feature.id)} が面ではない`);
  return feature;
}

/** 面の輪の座標。`kind` を渡すと、その種類の輪だけ。 */
export function ringsOf(project: DomainProject, at: When, feature: Feature, kind?: (typeof RING_KIND)[keyof typeof RING_KIND]): LonLat[][] {
  const store = verticesAt(project, toTimePoint(at)).byId;
  return leafOf(feature)
    .shape.rings.filter((r) => kind === undefined || r.kind === kind)
    .map((r) =>
      r.vertexIds.map((id): LonLat => {
        const c = store.get(id)?.coordinate;
        if (c === undefined) throw new Error(`頂点 ${String(id)} が無い`);
        return [c.lon, c.lat];
      }),
    );
}

/** 面の地球上の面積（km²。アプリの面積の欄と同じ関数・同じ設定の楕円体を使用）。 */
export function areaKm2(project: DomainProject, at: When, feature: Feature): number {
  const settings = project.uiSettings.project;
  if (settings === undefined) throw new Error('設定が無い');
  const store = verticesAt(project, toTimePoint(at)).byId;
  return shapeAreaKm2(leafOf(feature).shape, (id) => store.get(id)?.coordinate, createGeoParams(settings.equatorLengthKm, settings.flattening));
}

/** 点が輪の内側か（偶奇の規則）。 */
export function insideRing(p: LonLat, ring: readonly LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** 線分 a-b が横切る、輪の辺の数。 */
export function crossedEdgeCount(a: LonLat, b: LonLat, rings: readonly (readonly LonLat[])[]): number {
  return rings.reduce((n, ring) => n + ring.filter((p, i) => segmentsCross(a, b, p, ring[(i + 1) % ring.length]!)).length, 0);
}

/** 線分 a-b と、いちばん近い輪の頂点の距離（m）。 */
export function nearestVertexM(a: LonLat, b: LonLat, rings: readonly (readonly LonLat[])[]): number {
  return Math.min(...rings.flat().map((q) => maxDeviationM([q], [a, b], false)));
}

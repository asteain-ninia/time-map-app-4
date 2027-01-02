// B420: 隣り合う頂点が同じ位置にある線情報を、修復の行に入れず、通知だけの行として報告する。
import { expect, it } from 'vitest';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { history } from '../deletion/fixtures';
import { createLineFeature } from '../feature';
import { asFeatureId, asVertexId } from '../ids';
import { timePointYear } from '../time/time-point';
import { createVertex } from '../vertex';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { checkConsistency, checkRepairConsistency, type DomainProject } from './index';
import { checkBeforeSave } from './pre-save';

type Points = readonly (readonly [id: string, lon: number, lat: number])[];
function record(year: number, points: Points) {
  const feature = createLineFeature(asFeatureId('L'), createBasicAttributes('航路', 0, 1),
    pointLineColorOf(createColorInfo(true, '#102030', '#405060', '#708090')), points.map(([id]) => asVertexId(id)));
  const vertices = [...new Map(points.map(([id, lon, lat]) => [id, createVertex(asVertexId(id), { lon, lat })])).values()];
  return { year, features: [feature], vertices };
}
const project = (...records: ReturnType<typeof record>[]): DomainProject =>
  ({ histories: [history('L', records)], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS });
const FINE: Points = [['a', 0, 0], ['b', 10, 0], ['c', 20, 0]];

it.each([
  ['別の頂点が同じ位置にある', [['a', 0, 0], ['b', 10, 0], ['c', 10, 0]]],
  ['同じ頂点が続く', [['a', 0, 0], ['b', 10, 0], ['b', 10, 0]]],
  ['日付変更線の両側の表し方で同じ位置', [['a', 0, 0], ['b', 180, 0], ['c', -180, 0]]],
] as const)('%s 線は、最初の年で 1 件だけ知らせる', (_name, points) => {
  const p = project(record(0, FINE), record(100, points), record(200, points));
  expect(checkConsistency(p, CAL)).toEqual({ ok: true, inconsistencies: [], notices: [{
    kind: 'line-zero-length-edge', featureIds: ['L'], featureNames: ['航路'], atTime: timePointYear(100),
  }] });
  expect(checkRepairConsistency(p, CAL)).toEqual({ ok: true, inconsistencies: [] });
  expect(checkBeforeSave(p, CAL)).toEqual([]);
});

it.each([
  ['自分と交わる', [['a', 0, 0], ['b', 20, 0], ['c', 20, 20], ['d', 10, 20], ['e', 10, -10]]],
  ['始点へ戻って閉じる', [['a', 0, 0], ['b', 20, 0], ['c', 20, 20], ['d', 0, 0]]],
  ['来た道を戻る', [['a', 0, 0], ['b', 20, 0], ['c', 0, 0]]],
  ['1 目盛りだけ離れている', [['a', 0, 0], ['b', 0.0000001, 0]]],
] as const)('%s 線は知らせない', (_name, points) => {
  expect(checkConsistency(project(record(0, points)), CAL)).toEqual({ ok: true, inconsistencies: [] });
});

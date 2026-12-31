// 保存する値の型が、地物を作る関数の値と合うことを確かめる。実行はせず、`tsc` の誤りで分かる。

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLineFeature, createPointFeature, type LineFeature } from '../feature';
import { asFeatureId, asVertexId } from '../ids';
import type {
  PersistedBasicAttributes,
  PersistedColorInfo,
  PersistedCoordinate,
  PersistedFeature,
  PersistedVertex,
} from './schema';
import { serialize } from './serialize';
import { richValidProject } from './fixtures';

const coord = createCoordinate(10, 20);
const pCoord: PersistedCoordinate = { lon: coord.lon, lat: coord.lat };
void pCoord;

const attrs = createBasicAttributes('x', -100, 100);
const pAttrs: PersistedBasicAttributes = {
  name: attrs.name,
  startYear: attrs.startYear,
  endYear: attrs.endYear,
};
void pAttrs;

const color = createColorInfo(true, '#000', '#111', '#222');
const pColor: PersistedColorInfo = {
  autoColorEnabled: color.autoColorEnabled,
  fillColor: color.fillColor,
  fillOpacity: color.fillOpacity,
  selectedColor: color.selectedColor,
  selectedOpacity: color.selectedOpacity,
  borderColor: color.borderColor,
};
void pColor;

const point = createPointFeature(
  asFeatureId('f'),
  attrs,
  pointLineColorOf(color),
  asVertexId('v'),
);
void point;

// 境界色は、点と線には書けない。
// @ts-expect-error FR-97: 面の色は、境界色を持つので点に使えない。
void createPointFeature(asFeatureId('f'), attrs, color, asVertexId('v'));
// @ts-expect-error FR-97: 保存する点の色も、境界色を持てない。
const impossiblePointColor: PersistedFeature = { kind: 'point', id: 'f', attributes: pAttrs, color: { ...pointLineColorOf(color), borderColor: '#222' }, vertexId: 'v' };
void impossiblePointColor;

const documented = createPointFeature(asFeatureId('g'), attrs, pointLineColorOf(color), asVertexId('v'), {
  detailDocument: '# 文書',
});
const pDocumented: PersistedFeature = {
  kind: documented.kind,
  id: documented.id as string,
  attributes: pAttrs,
  color: pColor,
  vertexId: 'v',
  ...(documented.detailDocument === undefined
    ? {}
    : { detailDocument: documented.detailDocument }),
};
void pDocumented;

const manifest = serialize(richValidProject());
const firstHistory = manifest.histories[0];
if (firstHistory !== undefined) {
  const firstEntry = firstHistory.entries[0];
  if (firstEntry !== undefined) {
    const f: PersistedFeature | undefined = firstEntry.anchor.snapshot.features[0];
    void f;
    const v: PersistedVertex | undefined = firstEntry.anchor.snapshot.vertices[0];
    void v;
  }
}

// 点だけの欄は、線と面には書けない。
const withAppearance: PersistedFeature = {
  ...pDocumented, pointIcon: 'star', pointSize: 'large',
};
void withAppearance;
const line = createLineFeature(asFeatureId('line'), attrs, pointLineColorOf(color), [asVertexId('v'), asVertexId('w')]);
// @ts-expect-error B890: points alone have icons.
const impossibleLine: LineFeature = { ...line, pointIcon: 'circle' };
void impossibleLine;
// @ts-expect-error B890: the persisted line cannot hold the point's size.
const impossiblePersistedLine: PersistedFeature = { kind: 'line', id: 'line', attributes: pAttrs, color: pColor, vertexIds: ['v', 'w'], pointSize: 'medium' };
void impossiblePersistedLine;

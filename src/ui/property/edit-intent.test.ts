// U32: edit-intent + no-op guard tests (FR-97 / FR-84, 教訓 5.24 / 5.15).

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createAggregateFeature, createPointFeature, withKindLabel, withReferenceName } from '../../domain/feature';
import { asFeatureId, asVertexId } from '../../domain/ids';
import { timePointYearMonthDay } from '../../domain/time/time-point';

import {
  buildEditIntent,
  featureWithEditValues,
  isNoOpEdit,
  propertyValuesEqual,
  sameTextValues,
  rebasePropertyValues,
  valuesFromFeature,
} from './edit-intent';

const color = createColorInfo(true, '#111111', '#222222', '#333333');
const feature = createPointFeature(
  asFeatureId('F'),
  createBasicAttributes('織田領', 1560, 1582),
  pointLineColorOf(color),
  asVertexId('v'),
);

const area = createAggregateFeature(asFeatureId('P'), createBasicAttributes('織田領', 1560, 1582), color);

describe('edit-intent (教訓 5.24 / 5.15)', () => {
  it('rebasePropertyValues は、変えた項目だけを残し、ほかは新しい確定値に合わせる', () => {
    const from = valuesFromFeature(area);
    const to = { ...from, name: '織田', fillColor: '#444444', borderColor: '#555555', kindLabel: '国' };
    const draft = { ...from, name: '入力中', fillOpacity: 0.5, borderColor: '#666666' };
    expect(rebasePropertyValues(draft, from, to)).toEqual({
      ...to, name: '入力中', fillOpacity: 0.5, borderColor: '#666666',
    });
    expect(rebasePropertyValues(from, from, to)).toEqual(to);
  });

  it('B1123: 種別・参照名の前後だけの空白は保存されず、再基準化で古い値を復活させない', () => {
    const from = { ...valuesFromFeature(feature), kindLabel: '州', referenceName: '出典' };
    const draft = { ...from, kindLabel: ' 州 ', referenceName: '出典　' };
    expect(propertyValuesEqual(from, draft)).toBe(true);
    expect(sameTextValues(from, draft)).toBe(false); // 文字の履歴では生の文字を比べる。
    const to = { ...from, kindLabel: '国', referenceName: '新しい出典' };
    expect(rebasePropertyValues({ ...draft, name: '入力' }, from, to)).toEqual({ ...to, name: '入力' });
    expect(propertyValuesEqual(from, { ...from, name: from.name + ' ' })).toBe(false);
    expect(propertyValuesEqual(from, { ...from, detailDocument: ' ' })).toBe(false);
    expect(propertyValuesEqual(from, { ...from, kindLabel: '' })).toBe(false);
    expect(propertyValuesEqual(from, { ...from, referenceName: '別の出典' })).toBe(false);
  });

  it('valuesFromFeature projects every basic + style field of a point', () => {
    const v = valuesFromFeature(feature);
    // B586: 点には自動配色の許可が無い。面の許可は引き続き編集の対象。
    expect('autoColorEnabled' in v).toBe(false);
    expect(valuesFromFeature(area).autoColorEnabled).toBe(true);
    expect(v).toEqual({
      name: '織田領',
      // 種別ラベル・参照名・作業メモも **保存の対象** である（増分 2 / 設計書 §C.6 /
      // FR-98）。付いていない状態は **空文字** で表す（ドメイン側では absent）。
      // 唯一の空の形にしておかないと、no-op 判定が undefined と '' で食い違う。
      kindLabel: '',
      referenceName: '',
      detailDocument: '',
      fillColor: '#111111',
      // 透過度（アルファ）は錨に保存するスタイル属性 (U33 spec 行23-26 / AC1・AC5)。明示指定がない
      // 面は既定値（不透明=1）になる。valuesFromFeature はこれも反映する。
      fillOpacity: 1,
      selectedColor: '#222222',
      selectedOpacity: 1,
      // B890: 欠落したアイコンと大きさは既定値を右欄に反映する。
      pointIcon: 'circle',
      pointSize: 'medium',
    });
  });

  it('isNoOpEdit is true when values equal the feature (no ghost undo, 教訓 5.24)', () => {
    expect(isNoOpEdit(feature, valuesFromFeature(feature))).toBe(true);
  });

  it('isNoOpEdit is false when any field changed', () => {
    const changed = { ...valuesFromFeature(feature), name: '羽柴領' };
    expect(isNoOpEdit(feature, changed)).toBe(false);
  });

  it('isNoOpEdit is false when only the参照名 changed (FR-98 も保存の対象)', () => {
    const changed = { ...valuesFromFeature(feature), referenceName: '出界百科: 織田領' };
    expect(isNoOpEdit(feature, changed)).toBe(false);
  });

  it('isNoOpEdit: 空白だけ・前後の空白は種別と参照名の正規化を通して比べる（幽霊の取り消しを作らない）', () => {
    // 付いていない種別・参照名に空白だけを打っても、保存すると同じ地物になる。
    expect(isNoOpEdit(feature, { ...valuesFromFeature(feature), kindLabel: '   ' })).toBe(true);
    expect(isNoOpEdit(feature, { ...valuesFromFeature(feature), referenceName: '  ' })).toBe(true);
    const labelled = withReferenceName(withKindLabel(feature, '州'), '出界百科: 織田領');
    expect(isNoOpEdit(labelled, { ...valuesFromFeature(labelled), kindLabel: ' 州 ' })).toBe(true);
    expect(isNoOpEdit(labelled, { ...valuesFromFeature(labelled), referenceName: ' 出界百科: 織田領 ' })).toBe(true);
    expect(isNoOpEdit(labelled, { ...valuesFromFeature(labelled), kindLabel: '' })).toBe(false);
  });

  it('isNoOpEdit is false when a color field changed', () => {
    const changed = { ...valuesFromFeature(feature), fillColor: '#ffffff' };
    expect(isNoOpEdit(feature, changed)).toBe(false);
  });

  it('境界色を保存するのは面情報だけ（FR-97）', () => {
    const border = { borderColor: '#abcdef' };
    expect(valuesFromFeature(area).borderColor).toBe('#333333');
    expect(isNoOpEdit(area, { ...valuesFromFeature(area), ...border })).toBe(false);
    expect(featureWithEditValues(area, { ...valuesFromFeature(area), ...border }).color).toEqual({ ...color, ...border });
    expect(isNoOpEdit(feature, { ...valuesFromFeature(feature), ...border })).toBe(true);
    expect(featureWithEditValues(feature, { ...valuesFromFeature(feature), ...border, fillColor: '#444444' }).color)
      .toEqual({ ...feature.color, fillColor: '#444444' });
  });

  it('isNoOpEdit is false when an opacity changed (U33 AC1・AC5: 透過度 is a saved style attribute)', () => {
    expect(isNoOpEdit(feature, { ...valuesFromFeature(feature), fillOpacity: 0.5 })).toBe(false);
    expect(isNoOpEdit(feature, { ...valuesFromFeature(feature), selectedOpacity: 0.25 })).toBe(
      false,
    );
  });

  it('buildEditIntent uses the passed edit time (context上の時刻, never a clock)', () => {
    const editTime = timePointYearMonthDay(1573, 8, 15);
    const intent = buildEditIntent(feature, editTime, valuesFromFeature(feature));
    expect(intent.featureId).toBe(feature.id);
    expect(intent.editTime).toBe(editTime);
  });
});

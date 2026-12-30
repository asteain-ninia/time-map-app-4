import { describe, expect, it } from 'vitest';
import { ANCHOR_EDIT_STRINGS } from './anchor-edit-strings';
import { POINT_APPEARANCE_STRINGS } from './point-appearance-strings';
import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { withPointAppearance, type PointFeature } from '../../domain/feature';
import { asAnchorId } from '../../domain/ids';
import { POINT_ICON, POINT_SIZE } from '../../domain/point-appearance';
import { pointFeature } from '../../domain/persistence/fixtures';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';
import { ANCHOR_CHANGE, changesBetween, userChangesBetween } from './anchor-diff';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { COMMAND_LABEL_TEXT } from '../shell/command-result-strings';
import { propertyEditLabel } from './edit-label';
import { featureWithEditValues, isNoOpEdit, rebasePropertyValues, valuesFromFeature } from './edit-intent';

const { feature, vertex } = pointFeature('p', '城', 4, 5);
const entry = (f: PointFeature, year: number) => createAnchorEntry(
  createAnchor(asAnchorId(String(year)), createAnchorSnapshot([f], createVertexStore([vertex]))), timePointYear(year), null);
const names = { before: () => '', after: () => '' };
describe('点の見た目の下書き・錨の差分', () => {
  it('錨編集と素性欄のアイコン・大きさの文言が一致する', () => {
    expect([ANCHOR_EDIT_STRINGS.items.pointIcon, ANCHOR_EDIT_STRINGS.items.pointSize]).toEqual(
      [POINT_APPEARANCE_STRINGS.pointIconLabel, POINT_APPEARANCE_STRINGS.pointSizeLabel],
    );
  });

  it('既定の読取は変更なし、アイコン・大きさはそれぞれ実入力になり、下書きを他項目の確定に重ねても失わない', () => {
    const base = valuesFromFeature(feature);
    const explicit = { ...feature, pointIcon: POINT_ICON.Circle, pointSize: POINT_SIZE.Medium };
    expect(isNoOpEdit(explicit, base)).toBe(true);
    expect(isNoOpEdit(feature, { ...base, pointIcon: POINT_ICON.Star })).toBe(false);
    expect(isNoOpEdit(feature, { ...base, pointSize: POINT_SIZE.Small })).toBe(false);
    const newer = withPointAppearance(feature, POINT_ICON.Circle, POINT_SIZE.Large);
    const rebased = rebasePropertyValues({ ...base, pointIcon: POINT_ICON.Star }, base, valuesFromFeature(newer));
    expect(rebased).toMatchObject({ pointIcon: POINT_ICON.Star, pointSize: POINT_SIZE.Large });
    expect(featureWithEditValues(newer, rebased)).toEqual(withPointAppearance(feature, POINT_ICON.Star, POINT_SIZE.Large));
    expect(propertyEditLabel(feature, newer)).toBe(UI_COMMAND_LABEL.EditPointAppearance);
    expect(COMMAND_LABEL_TEXT.editPointAppearance).toBe('点情報の見た目の変更');
  });

  it('旧点の自動配色印が真でも、利用者の見た目変更は終了・削除前の喪失確認の対象になる', () => {
    expect(feature.color.autoColorEnabled).toBe(true);
    const baseline = entry(feature, 1000);
    for (const f of [
      withPointAppearance(feature, POINT_ICON.Triangle, POINT_SIZE.Medium),
      withPointAppearance(feature, POINT_ICON.Circle, POINT_SIZE.Large),
    ]) {
      const edited = entry(f, 1100);
      expect(changesBetween(baseline, edited, feature.id).map(c => c.kind)).toEqual([ANCHOR_CHANGE.Style]);
      expect(userChangesBetween(baseline, edited, feature.id, names, () => false).map(c => c.kind)).toEqual([ANCHOR_CHANGE.Style]);
    }
    const explicit = entry({ ...feature, pointIcon: POINT_ICON.Circle, pointSize: POINT_SIZE.Medium }, 1100);
    expect(changesBetween(baseline, explicit, feature.id)).toEqual([]);
    expect(userChangesBetween(baseline, explicit, feature.id, names, () => false)).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createLeafFeature, withAttributes, withKindLabel } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { COMMAND_LABEL_TEXT } from '../shell/command-result-strings';

import { propertyEditLabel } from './edit-label';

describe('propertyEditLabel（1-11）', () => {
  const before = createLeafFeature(
    asFeatureId('f'),
    createBasicAttributes('もとの国', 0, 9999),
    createColorInfo(true, '#111111', '#222222', '#333333'),
    createShape([createTerritoryRing(asRingId('r'), [asVertexId('a'), asVertexId('b'), asVertexId('c')])]),
  );
  it('名前だけを変えたら「名前の変更」（錨の言葉で言わない）', () => {
    const after = withAttributes(before, createBasicAttributes('あたらしい国', 0, 9999));
    const label = propertyEditLabel(before, after);
    expect(label).toBe(UI_COMMAND_LABEL.EditName);
    expect(COMMAND_LABEL_TEXT.editName).toBe('名前の変更');
    expect(COMMAND_LABEL_TEXT.editName).not.toContain('錨');
  });
  it('種別だけを変えたら「種別の変更」', () => {
    expect(propertyEditLabel(before, withKindLabel(before, '州'))).toBe(UI_COMMAND_LABEL.EditKind);
  });
  it('2 種類以上を変えたら「基本情報の変更」', () => {
    const after = withKindLabel(
      withAttributes(before, createBasicAttributes('別の国', 0, 9999)),
      '州',
    );
    expect(propertyEditLabel(before, after)).toBe(UI_COMMAND_LABEL.Edit);
  });
  it('何も変えなければ「基本情報の変更」', () => {
    expect(propertyEditLabel(before, before)).toBe(UI_COMMAND_LABEL.Edit);
  });
});

// B142: 名前のない地物を文へ差し込むと、カギ括弧の中が空になる（「「」を全部の年から消します」）。
// 名前を「」で囲む文のうち、空の名前が届く経路のあるものを、ここで 1 か所にまとめて固定する。
// 呼び方は素性欄の見出しと同じ「名前のない地物」（`PROPERTY_STRINGS.unnamedFeature`）。

import { describe, expect, it } from 'vitest';

import { REPARENT_STRINGS } from '../reparent/strings';
import { FEATURE_NAME_TEXT } from '../strings';

import { PROPERTY_STRINGS } from './messages';

const EMPTY_SENTENCES: ReadonlyArray<readonly [string, string]> = [
  ['impactTitle', PROPERTY_STRINGS.impactTitle('')],
  ['endHereImpactTitle', PROPERTY_STRINGS.endHereImpactTitle('', '1500年')],
  ['endHereDone', PROPERTY_STRINGS.endHereDone('', '1500年')],
  ['endHereNoOwnSeries', PROPERTY_STRINGS.endHereNoOwnSeries('')],
  ['endHereImpactCascaded', PROPERTY_STRINGS.endHereImpactCascaded('', '1500年')],
  ['endHereImpactCascadedWhole', PROPERTY_STRINGS.endHereImpactCascadedWhole('')],
  ['endHereImpactLaterAffiliation', PROPERTY_STRINGS.endHereImpactLaterAffiliation('', '1500年')],
  ['directDomainNotice', REPARENT_STRINGS.directDomainNotice('')],
  ['previewDirectDomain', REPARENT_STRINGS.previewDirectDomain('', '直轄領')],
];

describe('名前のない地物を差し込む文（B142）', () => {
  it.each(EMPTY_SENTENCES)('%s は名前が空でもカギ括弧の中を空にしない', (_key, sentence) => {
    expect(sentence).not.toContain('「」');
    expect(sentence).toMatch(/名前のない(地物|集約地物)/);
  });

  it('名前があれば今までどおりカギ括弧で囲む', () => {
    expect(PROPERTY_STRINGS.impactTitle('南ケナ州')).toBe('「南ケナ州」を全部の年から消します');
    expect(PROPERTY_STRINGS.endHereImpactCascaded('北州', '1500年')).toBe(
      '集約地物「北州」は下位領域を全て失うので、1500年から終わります',
    );
  });

  it('素性欄の見出しの呼び方と同じ語を使う', () => {
    expect(FEATURE_NAME_TEXT.unnamedFeature).toBe(PROPERTY_STRINGS.unnamedFeature);
    expect(PROPERTY_STRINGS.endHereImpactCascaded('', '1500年')).toBe(
      '名前のない集約地物は下位領域を全て失うので、1500年から終わります',
    );
  });
});

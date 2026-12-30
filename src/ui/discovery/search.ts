// 表示中の地物を、名前・説明・属性値で検索する（FR-113）。
//
// いまは画面から呼ばれていない（`docs/現状.md` B48）。説明や属性値でも絞り込めるようにするときの
// 材料として残している。

import type { FeatureId } from '../../domain/ids';

import type { FeatureKindAxis } from './axes';

/**
 * 検索の対象 1 件。現在時刻で表示されている地物だけから作り、`description` には
 * `toSearchableText` を通した作業メモを入れる。
 */
export interface SearchableFeature {
  readonly id: FeatureId;
  readonly kind: FeatureKindAxis;
  readonly name: string;
  /** 説明 — 整えた作業メモ (FR-98 / FR-116). */
  readonly description: string;
  /** 属性値 (種別ラベル FR-40 / 年代 FR-97 ほか) を文字列化した検索対象。 */
  readonly attributes: readonly string[];
}

export const MATCH_FIELD = {
  Name: 'name',
  Description: 'description',
  Attribute: 'attribute',
} as const;

export type MatchField = (typeof MATCH_FIELD)[keyof typeof MATCH_FIELD];

export interface SearchHit {
  readonly featureId: FeatureId;
  readonly name: string;
  readonly matchedFields: readonly MatchField[];
}

/** 検索の結果。`query` は正規化した後の語。 */
export interface SearchResult {
  readonly query: string;
  readonly hits: readonly SearchHit[];
}

/** 大文字・小文字と全角・半角の違いを無視する。 */
function fold(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

/** `normalizedQuery` は `validateSearchQuery` を通した語。 */
export function searchFeatures(
  corpus: readonly SearchableFeature[],
  normalizedQuery: string,
): SearchResult {
  const needle = fold(normalizedQuery);
  const hits: SearchHit[] = [];

  for (const f of corpus) {
    const matchedFields: MatchField[] = [];
    if (fold(f.name).includes(needle)) matchedFields.push(MATCH_FIELD.Name);
    if (fold(f.description).includes(needle)) {
      matchedFields.push(MATCH_FIELD.Description);
    }
    if (f.attributes.some((a) => fold(a).includes(needle))) {
      matchedFields.push(MATCH_FIELD.Attribute);
    }
    if (matchedFields.length > 0) {
      hits.push({ featureId: f.id, name: f.name, matchedFields });
    }
  }

  return { query: normalizedQuery, hits };
}

/** いまの対象に無くなった地物を、結果から除く。 */
export function reevaluateResult(
  previous: SearchResult,
  corpus: readonly SearchableFeature[],
): SearchResult {
  const present = new Set<FeatureId>(corpus.map((f) => f.id));
  return {
    query: previous.query,
    hits: previous.hits.filter((h) => present.has(h.featureId)),
  };
}

export function highlightIds(result: SearchResult): Set<FeatureId> {
  return new Set(result.hits.map((h) => h.featureId));
}

export const JUMP_OUTCOME = {
  /** 現在時刻に存在する。移動して選択する。 */
  Selectable: 'selectable',
  /** 現在時刻には歴史の錨が無い。移動だけして、選択せず案内を出す。 */
  PresentNoSelect: 'presentNoSelect',
  /** 対象から外れた。移動せず案内を出す。 */
  Gone: 'gone',
} as const;

export type JumpOutcome = (typeof JUMP_OUTCOME)[keyof typeof JUMP_OUTCOME];

/** 検索結果へ移動するときに、何をするか決める。 */
export function evaluateJump(
  featureId: FeatureId,
  corpus: readonly SearchableFeature[],
  selectableAtTime: boolean,
): JumpOutcome {
  const inCorpus = corpus.some((f) => f.id === featureId);
  if (!inCorpus) return JUMP_OUTCOME.Gone;
  return selectableAtTime ? JUMP_OUTCOME.Selectable : JUMP_OUTCOME.PresentNoSelect;
}

// id の型。中身は文字列だが、種類ごとに別の型にして、取り違えを型の検査で止める。

declare const VertexIdBrand: unique symbol;
declare const FeatureIdBrand: unique symbol;
declare const RingIdBrand: unique symbol;
declare const AnchorIdBrand: unique symbol;

export type VertexId = string & { readonly [VertexIdBrand]: 'VertexId' };

export type FeatureId = string & { readonly [FeatureIdBrand]: 'FeatureId' };

export type RingId = string & { readonly [RingIdBrand]: 'RingId' };

export type AnchorId = string & { readonly [AnchorIdBrand]: 'AnchorId' };

/** すべての種類の id。 */
export type DomainId =
  | VertexId
  | FeatureId
  | RingId
  | AnchorId;

/**
 * 形を持つ地物を作るツール（穴あけ・分割・結合）の採番。1 回の呼び出しで 1 つ返す。
 * テストで結果が決まるように、呼び出し側が渡す。
 */
export interface ShapeToolIdPorts {
  readonly nextFeatureId: () => FeatureId;
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
}

export function asVertexId(raw: string): VertexId {
  return raw as VertexId;
}

export function asFeatureId(raw: string): FeatureId {
  return raw as FeatureId;
}

export function asRingId(raw: string): RingId {
  return raw as RingId;
}

export function asAnchorId(raw: string): AnchorId {
  return raw as AnchorId;
}

/** 文字列に戻す。 */
export function idToString(id: DomainId): string {
  return id;
}

/**
 * 文字列の組を、1 つのキーにする。id や名前には区切り文字も入りうるので、つなぐだけだと別の組が
 * 同じキーになる。
 */
export function stringTupleKey(parts: readonly (string | number | null)[]): string {
  return JSON.stringify(parts);
}

/** 2 つの文字列の並びが、順序も含めて同じか。 */
export function sameStringList<T extends string>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

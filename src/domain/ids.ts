// Nominal (branded) ID types for the domain.
//
// Each ID is a `string` carrying a unique phantom brand. Branded types are
// structurally distinct from a bare `string` and from one another, so the
// compiler rejects passing a VertexId where a FeatureId is expected, or a
// raw string where any ID is expected. This makes ID mix-ups a compile-time
// error (lesson 5.19: branch/identity values go through type definitions,
// not bare strings).
//
// The brand lives only in the type system (`declare const ... unique symbol`)
// and has no runtime footprint: at runtime every ID is just a string, which
// keeps the model trivially mappable to/from plain data (lesson 5.20 / 5.31).

declare const VertexIdBrand: unique symbol;
declare const FeatureIdBrand: unique symbol;
declare const RingIdBrand: unique symbol;
declare const AnchorIdBrand: unique symbol;
declare const SharedVertexGroupIdBrand: unique symbol;

/** Identifies a vertex value object within the vertex store. */
export type VertexId = string & { readonly [VertexIdBrand]: 'VertexId' };

/** Identifies a feature (point / line / leaf / aggregate). */
export type FeatureId = string & { readonly [FeatureIdBrand]: 'FeatureId' };

/** Identifies a ring (territory / hole). */
export type RingId = string & { readonly [RingIdBrand]: 'RingId' };

/** Identifies a history anchor (full-state snapshot). */
export type AnchorId = string & { readonly [AnchorIdBrand]: 'AnchorId' };

/** Identifies a group of vertices that are intended to be shared/merged. */
export type SharedVertexGroupId = string & {
  readonly [SharedVertexGroupIdBrand]: 'SharedVertexGroupId';
};

/** Union of every branded ID kind defined in the domain. */
export type DomainId =
  | VertexId
  | FeatureId
  | RingId
  | AnchorId
  | SharedVertexGroupId;

/**
 * 形を持つ地物を新しく組む道具（穴あけ・分割・合体）の採番の口。地物・頂点・輪の id を 1 つずつ出す。
 * 呼び出し側が注入するので、提案の組み立ては隠れた状態を持たず、試験で結果が決まる（教訓 5.20 / 5.37）。
 * 追加の道具の口（`add/proposal.ts` の `AddIdPorts`）は、点と線に輪が要らないので輪の口を別に任意で受ける。
 */
export interface ShapeToolIdPorts {
  readonly nextFeatureId: () => FeatureId;
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
}

// --- Constructors -----------------------------------------------------------
//
// Construction goes through explicit factories rather than `as` casts spread
// across the codebase, so the (single) place that mints branded IDs is auditable.
// Callers that already hold a validated raw string (e.g. when rehydrating from
// persisted plain data) use these to re-attach the brand.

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

/** Strip the brand back to a plain string (for serialization / logging). */
export function idToString(id: DomainId): string {
  return id;
}

// --- Comparison -------------------------------------------------------------

/**
 * 文字列の組を、境目が 1 通りに決まる鍵にする。id や名前は任意の文字列を許す（区切りに使う
 * 文字も入りうる）ので、区切りでつなぐだけだと ('a', 'b|c') と ('a|b', 'c') が同じ鍵になり、
 * 別の組を同じものと取り違える（B308）。JSON の列にすれば要素の境目が保たれる。
 */
export function stringTupleKey(parts: readonly (string | number | null)[]): string {
  return JSON.stringify(parts);
}

/** 2 つの文字列の列（id の列・色の列など）が、順序も込みで同じか（同じ配列なら近道で真）。 */
export function sameStringList<T extends string>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

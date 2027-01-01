// `test-lesson-rules.mjs` の型。

export declare const DEV_DEPENDENCY_FILES: readonly string[];
export declare const CORE_MODULES: readonly string[];
export declare const RAW_TEXT_READ_FILES: readonly string[];
export declare const RAW_TEXT_READ_EXEMPT_FILES: readonly string[];
export declare function rawTextReadRestrictedSyntax(): readonly { selector: string; message: string }[];
export declare const RING_NESTING_OWNER_FILE: string;
export declare function ringNestingRestrictedSyntax(): readonly { selector: string; message: string }[];
export declare const RING_RELATION_OWNER_FILE: string;
export declare function ringRelationRestrictedSyntax(): readonly { selector: string; message: string }[];
export declare function reactWheelRestrictedSyntax(): readonly { selector: string; message: string }[];
export declare function loadingStyleRestrictedSyntax(): readonly { selector: string; message: string }[];
export declare const POINT_CONTAINMENT_PREDICATES: readonly string[];
export declare const FIRST_VERTEX_PROBE_NOTE: string;
export declare const RAW_PARENT_ID_READ_FILES: Readonly<Record<string, string>>;
export declare const PAST_EDIT_WRITE: string;
export declare const PAST_EDIT_WRITE_FILES: Readonly<Record<string, { readonly calls: number; readonly why: string }>>;
export declare const NEW_HISTORY_ANCHOR: string;
export declare const NEW_HISTORY_ANCHOR_FILES: Readonly<Record<string, { readonly calls: number; readonly why: string }>>;
export declare const SECONDARY_MARK_SETTER: string;
export declare const SECONDARY_MARK_FIELD: string;
export declare const SECONDARY_MARK_WRITE_FILES: Readonly<Record<string, string>>;
export declare const RECORD_PRESENCE_READS: readonly string[];
export declare const RECORD_PRESENCE_READ_FILES: Readonly<Record<string, string>>;
export declare const RAW_RESOLVE_AT_FILES: Readonly<Record<string, string>>;
export declare const RAW_RESOLVE_AT_WRAPPERS: readonly string[];
export declare const UNFOLDED_COORDINATE_COMPARE_FILES: Readonly<Record<string, string>>;
export declare const UNFOLDED_COORDINATE_COMPARES: readonly string[];
export declare const VERTEX_DELETE_BINDING_WIRING: {
  readonly file: string;
  readonly variable: string;
  readonly factory: string;
  readonly forbidden: readonly string[];
};
export declare const SCAN_TEST_FILE_PATTERN: RegExp;
export declare const SCAN_FIXTURE_FILE_PATTERN: RegExp;
export declare const TEXT_QUERY_NAME_PATTERN: RegExp;
export declare const TEXT_LOCK_NOTE: string;
export declare const CAST_NOTE: string;
export declare const VIOLATION_LIMITS: {
  readonly textQueryLiterals: number;
  readonly domainLiteralCasts: number;
};
export declare const SNAPSHOT_PATH_TEMPLATE: string;
export declare const SNAPSHOT_FILES: Readonly<Record<string, readonly string[]>>;
export declare const SYNTHETIC_LOAD_LIMIT_MS: number;

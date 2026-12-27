// U14 — serialize (domain state → plain manifest value) and deserialize
// (plain manifest value → domain state), with a guaranteed round-trip identity.
//
// 教訓5.20 / 5.31: persistence keeps PLAIN data; on restore we rebuild fresh
// domain instances recursively, and we NEVER re-mint ids — the stored id is
// restored as-is (the domain id factories `asXxxId` merely re-attach the brand
// to an already-valid string, with no runtime footprint). serialize and
// deserialize are mirror images and are kept in ONE change unit with the schema
// and the consistency checks (教訓5.31). Where the domain and persisted shapes are
// the same (UI settings, base map, bundles), both directions share one copy
// function; split it again if the shapes ever diverge.
//
// Branding note: the persisted layer holds plain strings; the domain layer holds
// branded ids. deserialize re-attaches brands via the U03 `asXxxId` factories
// (the single auditable place ids are minted/rehydrated). serialize strips them
// via `idToString` (a no-op at runtime). No `as`-cast scatter.
//
// This is the domain-state shape this unit round-trips: a project is a set of
// per-feature anchor SERIES (U09) plus settings and a base-map reference. Each
// series' anchors hold full-state snapshots (features + vertex store, U03).
//
// Pure & framework-free.

import { createAnchor, createAnchorSnapshot, type Anchor } from '../anchor';
import {
  createAnchorEntry,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import {
  basicAttributesEqual,
  colorInfoEqual,
  createBasicAttributes,
  createColorInfo,
  type BasicAttributes,
  type ColorInfo,
} from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  type Feature,
} from '../feature';
import {
  asAnchorId,
  asFeatureId,
  asRingId,
  asVertexId,
  idToString,
  sameStringList,
  type FeatureId,
  type VertexId,
} from '../ids';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  type Ring,
  type Shape,
} from '../ring';
import type { TimePoint } from '../time/time-point';
import type { SnapMark } from '../snap-mark';
import type { FeatureOrigin } from '../feature-origin';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';
import {
  SCHEMA_VERSION,
  toTimePoint,
  type Manifest,
  type PersistedAnchor,
  type PersistedAnchorEntry,
  type PersistedAnchorSnapshot,
  type PersistedBasicAttributes,
  type PersistedBundle,
  type PersistedColorInfo,
  type PersistedCoordinate,
  type PersistedFeature,
  type PersistedFeatureHistory,
  type PersistedRing,
  type PersistedSettings,
  type PersistedShape,
  type PersistedSnapMark,
  type PersistedTimePoint,
  type PersistedUiSettings,
  type PersistedVertex,
} from './schema';

// --- the in-memory domain project this unit round-trips ---------------------

/**
 * Settings as held in the domain (project + app scopes, FR-109 / FR-110).
 *
 * 測地の値（赤道長・扁平率）はここに無い。置き場は {@link UiSettings} の `project` の 1 か所だけ
 * （現状.md の B326）。
 */
export interface ProjectSettings {
  readonly calendarId: 'gregorian';
  readonly gridSpacingDeg: number;
  readonly snapDistancePx: number;
  readonly autoColorDefault: boolean;
}

/**
 * The PROJECT UI-settings surface as it round-trips through persistence (FR-109).
 * This is the plain, layering-safe SHAPE the domain persists; the UI's
 * `ProjectSettings` (ui/state/settings.ts) is assignable to/from it by structural
 * typing, so the UI bridge can write the live store slice here on save and hydrate
 * the store from it on load (二重真実源 を解消する単一の永続化先). Structurally
 * identical to {@link PersistedUiSettings}; re-exported under a domain name so callers
 * depend on the domain layer, not the Zod inference.
 *
 * アプリ全体設定（FR-110。旧 `app`）はここに入らない（バグ狩り 2026-11-08-3 の 1-3）。置き場は
 * アプリ側の設定ファイル（`shell/io/app-prefs.ts`）。
 */
export type UiSettings = PersistedUiSettings;

/** Base-map reference (source path/id + equirectangular meta). */
export interface BaseMapReference {
  readonly source: string;
  readonly meta: {
    readonly lonWest: number;
    readonly lonEast: number;
    readonly latNorth: number;
    readonly latSouth: number;
  };
}

/** One feature's history: its stable id plus its anchor series (U09). */
export interface FeatureHistory {
  readonly featureId: FeatureId;
  readonly series: AnchorSeries;
}

/** 共有解除で変わった角の選択上の対応。所有者以外の形・選択には使わない。 */
export interface SelectionRename {
  readonly ownerFeatureId: FeatureId;
  readonly at: TimePoint;
  readonly from: VertexId;
  readonly to: VertexId;
}

/**
 * The complete in-memory domain project state this unit persists and restores.
 * It is the deserialize output and the serialize input — round-trip equality is
 * defined over this whole structure.
 */
export interface DomainProject {
  readonly histories: readonly FeatureHistory[];
  readonly settings: ProjectSettings;
  readonly baseMap: BaseMapReference;
  /**
   * The FULL UI session-settings surface (FR-109 / FR-110), when present. The U16
   * store is the live truth for these; on save the file-ops bridge copies the
   * store slice in here so `serialize` persists it, and on load it hydrates the
   * store from it. Optional: a project built without it (or loaded from a
   * pre-`ui` manifest) simply has the store keep its defaults — the same as a new
   * project. Carried as PLAIN data so the domain layer never imports UI types.
   */
  readonly uiSettings?: UiSettings;
  /**
   * 作業のまとまり（増分 4 の手直し D / 司令塔の決定 (1)）。**保存の直前に画面側が畳み込む**。セッション中の真実源はストアで、
   * 読み込みはこの節をストアへ移し、開いている記録には残さない。無ければ節そのものを書かない。
   */
  readonly bundles?: readonly PersistedBundle[];
  /**
   * 吸着の書き置き（B213。`domain/snap-mark.ts`）。年の昇順。吸着の確定が足し、後追いが読む。無ければ節そのものを
   * 書かない（吸着し直していない）。
   */
  readonly snapMarks?: readonly SnapMark[];
  /** 共有解除の選択用。吸着の後追い・形の付け替えには使わない。 */
  readonly selectionRenames?: readonly SelectionRename[];
  /** 分割・穴あけ・合体（結合）でできた地物の元（`domain/feature-origin.ts`）。無ければ節そのものを書かない。 */
  readonly origins?: readonly FeatureOrigin[];
  /**
   * 記録から無くなり、作業リストにだけ残った地物の番号（`persistence/retired-ids.ts`）。採番が避けるためだけに持つ。**保存しない**
   * （ファイルに残るのは作業リストの番号だけで、開くときに作り直す）ので、記録の同一性（{@link projectsEqual}）にも入れない。
   */
  readonly retiredFeatureIds?: readonly FeatureId[];
}

// ============================================================================
// serialize: domain → plain manifest value
// ============================================================================

function serializeCoordinate(c: WorldCoordinate): PersistedCoordinate {
  return { lon: c.lon, lat: c.lat };
}

function serializeVertex(v: Vertex): PersistedVertex {
  return { id: idToString(v.id), coordinate: serializeCoordinate(v.coordinate) };
}

function serializeAttributes(a: BasicAttributes): PersistedBasicAttributes {
  return { name: a.name, startYear: a.startYear, endYear: a.endYear };
}

function serializeColor(c: ColorInfo): PersistedColorInfo {
  return {
    autoColorEnabled: c.autoColorEnabled,
    fillColor: c.fillColor,
    // Always written: the domain fields are always present (createColorInfo
    // defaults them), so persistence carries 透過度（アルファ）+ 使用パレット as
    // part of the anchor style state (FR-100 / U33 spec 行23-26 / AC1).
    fillOpacity: c.fillOpacity,
    selectedColor: c.selectedColor,
    selectedOpacity: c.selectedOpacity,
    borderColor: c.borderColor,
    paletteTheme: c.paletteTheme,
  };
}

function serializeRing(ring: Ring): PersistedRing {
  // exactOptionalPropertyTypes: only attach the optional keys when present.
  const circling = ring.circlingSide === undefined ? {} : { circlingSide: ring.circlingSide };
  const id = idToString(ring.id);
  const vertexIds = ring.vertexIds.map(idToString);
  if (ring.kind === 'territory') {
    return {
      kind: 'territory',
      id,
      vertexIds,
      ...(ring.parentRingId === undefined ? {} : { parentRingId: idToString(ring.parentRingId) }),
      ...circling,
    };
  }
  return { kind: 'hole', id, vertexIds, parentRingId: idToString(ring.parentRingId), ...circling };
}

function serializeShape(shape: Shape): PersistedShape {
  return { rings: shape.rings.map(serializeRing) };
}

/** Serialize the common (kindLabel / parentId / detailDocument / referenceName) optionals onto a plain object. */
function serializeCommon(feature: Feature): {
  id: string;
  attributes: PersistedBasicAttributes;
  color: PersistedColorInfo;
  kindLabel?: string;
  parentId?: string;
  detailDocument?: string;
  referenceName?: string;
  directDomain?: true;
  directDomainNamedByUser?: true;
  directDomainColorByUser?: true;
  topLevelByUser?: true;
} {
  // exactOptionalPropertyTypes: attach each optional key only when present — an
  // absent optional is OMITTED from the manifest, never written as `undefined`.
  const out: {
    id: string;
    attributes: PersistedBasicAttributes;
    color: PersistedColorInfo;
    kindLabel?: string;
    parentId?: string;
    detailDocument?: string;
    referenceName?: string;
    directDomain?: true;
    directDomainNamedByUser?: true;
    directDomainColorByUser?: true;
    topLevelByUser?: true;
  } = {
    id: idToString(feature.id),
    attributes: serializeAttributes(feature.attributes),
    color: serializeColor(feature.color),
  };
  if (feature.kindLabel !== undefined) out.kindLabel = feature.kindLabel;
  if (feature.parentId !== undefined) out.parentId = idToString(feature.parentId);
  // 作業メモ (FR-98): written verbatim when present. The domain never carries ''
  // (constructors / withDetailDocument normalize it to absent), so serialize has
  // no normalization of its own — one canonical empty form everywhere.
  if (feature.detailDocument !== undefined) out.detailDocument = feature.detailDocument;
  // 参照名 (FR-98): 同じ規律（ドメインが '' を持たないので、あれば書くだけ）。
  if (feature.referenceName !== undefined) out.referenceName = feature.referenceName;
  // 分け残し（直轄領）の印: 立っているときだけ書く（印なしは鍵ごと書かない）。
  if (feature.directDomain === true) out.directDomain = true;
  // 利用者が直轄領に名前を付けた印（B303）: 同じ規律。
  if (feature.directDomainNamedByUser === true) out.directDomainNamedByUser = true;
  // 利用者が直轄領の色を直した印: 同じ規律。
  if (feature.directDomainColorByUser === true) out.directDomainColorByUser = true;
  // 利用者が所属変更で最上位にした印: 同じ規律（立っているときだけ書く）。
  if (feature.topLevelByUser === true) out.topLevelByUser = true;
  return out;
}

function serializeFeature(feature: Feature): PersistedFeature {
  const common = serializeCommon(feature);
  switch (feature.kind) {
    case 'point':
      return { kind: 'point', ...common, vertexId: idToString(feature.vertexId) };
    case 'line':
      return { kind: 'line', ...common, vertexIds: feature.vertexIds.map(idToString) };
    case 'leaf':
      return { kind: 'leaf', ...common, shape: serializeShape(feature.shape) };
    case 'aggregate':
      return { kind: 'aggregate', ...common };
  }
}

function serializeTimePoint(tp: TimePoint): PersistedTimePoint {
  switch (tp.granularity) {
    case 'year':
      return { granularity: 'year', year: tp.year };
    case 'yearMonth':
      return { granularity: 'yearMonth', year: tp.year, month: tp.month };
    case 'yearMonthDay':
      return { granularity: 'yearMonthDay', year: tp.year, month: tp.month, day: tp.day };
  }
}

function serializeVertexStore(store: VertexStore): PersistedVertex[] {
  return [...store.byId.values()].map(serializeVertex);
}

function serializeSnapshot(snapshot: {
  readonly features: readonly Feature[];
  readonly vertices: VertexStore;
}): PersistedAnchorSnapshot {
  return {
    features: snapshot.features.map(serializeFeature),
    vertices: serializeVertexStore(snapshot.vertices),
  };
}

function serializeAnchor(anchor: Anchor): PersistedAnchor {
  return { id: idToString(anchor.id), snapshot: serializeSnapshot(anchor.snapshot) };
}

function serializeEntry(entry: AnchorEntry): PersistedAnchorEntry {
  return {
    anchor: serializeAnchor(entry.anchor),
    start: serializeTimePoint(entry.start),
    end: entry.end === null ? null : serializeTimePoint(entry.end),
  };
}

function serializeHistory(history: FeatureHistory): PersistedFeatureHistory {
  return {
    featureId: idToString(history.featureId),
    entries: history.series.entries.map(serializeEntry),
  };
}

function serializeSettings(settings: ProjectSettings): PersistedSettings {
  return {
    project: {
      calendarId: settings.calendarId,
      gridSpacingDeg: settings.gridSpacingDeg,
      snapDistancePx: settings.snapDistancePx,
    },
    app: {
      autoColorDefault: settings.autoColorDefault,
    },
  };
}

/**
 * Copy the UI settings surface into fresh objects (and a fresh palette array), so
 * neither the manifest nor the restored project aliases the other side's value
 * (教訓 5.20 新規インスタンス). The domain and persisted shapes are the same type
 * ({@link UiSettings}), so save and load share this one copy.
 */
function cloneUiSettings(ui: UiSettings): UiSettings {
  return {
    project: { ...ui.project, customPalette: [...ui.project.customPalette] },
  };
}

/**
 * Copy the base-map reference field by field (save and load share it: the domain
 * and persisted shapes are structurally the same). Named fields, not a spread, so
 * no stray key can leak into the manifest.
 */
function cloneBaseMap(baseMap: BaseMapReference): BaseMapReference {
  return {
    source: baseMap.source,
    meta: {
      lonWest: baseMap.meta.lonWest,
      lonEast: baseMap.meta.lonEast,
      latNorth: baseMap.meta.latNorth,
      latSouth: baseMap.meta.latSouth,
    },
  };
}

/**
 * Serialize a complete domain project to a plain manifest value (FR-103). The
 * result is a JSON-safe object carrying the current `version`; it is exactly the
 * shape {@link Manifest} (and the schema) describes, so feeding it back through
 * the parse boundary validates and `deserialize` restores the original state.
 */
export function serialize(project: DomainProject): Manifest {
  const base = {
    version: SCHEMA_VERSION,
    histories: project.histories.map(serializeHistory),
    settings: serializeSettings(project.settings),
    baseMap: cloneBaseMap(project.baseMap),
  };
  // exactOptionalPropertyTypes: only attach `ui` when the project carries the
  // full UI settings, so a project without them serializes to a pre-`ui` manifest
  // (round-trips back to no uiSettings) rather than writing `ui: undefined`.
  const withUi =
    project.uiSettings === undefined
      ? base
      : { ...base, ui: cloneUiSettings(project.uiSettings) };
  // 束の節も同じ規律（無ければ書かない ＝ 既存のファイルと同じ形になる）。値は
  // 平坦なデータなので、写しを作って manifest がストアの値を指さないようにする。
  const withBundles =
    project.bundles === undefined || project.bundles.length === 0
      ? withUi
      : { ...withUi, bundles: project.bundles.map(serializeBundle) };
  const withMarks = project.snapMarks === undefined || project.snapMarks.length === 0
    ? withBundles
    : { ...withBundles, snapMarks: project.snapMarks.map(serializeSnapMark) };
  const withOrigins = project.origins === undefined || project.origins.length === 0
    ? withMarks
    : { ...withMarks, origins: project.origins.map((o) => ({
      featureId: idToString(o.featureId), kind: o.kind,
      sources: o.sources.map((s) => ({ id: idToString(s.id), name: s.name })),
    })) };
  return project.selectionRenames === undefined || project.selectionRenames.length === 0
    ? withOrigins
    : { ...withOrigins, selectionRenames: project.selectionRenames.map(m => ({
      ownerFeatureId: idToString(m.ownerFeatureId), at: serializeTimePoint(m.at),
      from: idToString(m.from), to: idToString(m.to),
    })) };
}

function serializeSnapMark(m: SnapMark): PersistedSnapMark {
  return {
    at: serializeTimePoint(m.at),
    from: idToString(m.from),
    to: idToString(m.to),
    ...(m.trackedBefore === undefined ? {} : { trackedBefore: m.trackedBefore && serializeTimePoint(m.trackedBefore) }),
    ...(m.undoesSnap ? { undoesSnap: true as const } : {}),
  };
}

function serializeBundle(b: PersistedBundle): PersistedBundle {
  return {
    presetId: b.presetId,
    label: b.label,
    kind: b.kind,
    expression: b.expression,
    cursor: b.cursor,
    createdAt: b.createdAt,
    members: b.members.map((m) => ({
      featureId: m.featureId,
      baselineName: m.baselineName,
      baselineKindLabel: m.baselineKindLabel,
    })),
  };
}

// ============================================================================
// deserialize: plain manifest value → domain (fresh instances, ids preserved)
// ============================================================================

function deserializeCoordinate(c: PersistedCoordinate): WorldCoordinate {
  return createCoordinate(c.lon, c.lat);
}

function deserializeVertex(v: PersistedVertex): Vertex {
  return createVertex(asVertexId(v.id), deserializeCoordinate(v.coordinate));
}

function deserializeAttributes(a: PersistedBasicAttributes): BasicAttributes {
  return createBasicAttributes(a.name, a.startYear, a.endYear);
}

function deserializeColor(c: PersistedColorInfo): ColorInfo {
  // paletteTheme / fillOpacity / selectedOpacity are optional in older manifests;
  // createColorInfo supplies their defaults (既定パレットテーマ FR-109 /
  // DEFAULT_OPACITY U33) when a key is absent, so an older project restores to the
  // same fully-opaque, default-themed look it had before these were persisted.
  // Passing `undefined` for an absent optional re-selects the factory default
  // (single source of the 既定値 rule, 教訓 5.30).
  return createColorInfo(
    c.autoColorEnabled,
    c.fillColor,
    c.selectedColor,
    c.borderColor,
    c.paletteTheme,
    c.fillOpacity,
    c.selectedOpacity,
  );
}

function deserializeRing(ring: PersistedRing): Ring {
  if (ring.kind === 'territory') {
    return createTerritoryRing(
      asRingId(ring.id),
      ring.vertexIds.map(asVertexId),
      ring.parentRingId === undefined ? undefined : asRingId(ring.parentRingId),
      ring.circlingSide,
    );
  }
  return createHoleRing(
    asRingId(ring.id),
    ring.vertexIds.map(asVertexId),
    asRingId(ring.parentRingId),
    ring.circlingSide,
  );
}

function deserializeShape(shape: PersistedShape): Shape {
  return createShape(shape.rings.map(deserializeRing));
}

/** Rebuild the optional (kindLabel / parentId / detailDocument / referenceName) common fields for a feature. */
function deserializeOptional(feature: PersistedFeature): {
  kindLabel?: string;
  parentId?: FeatureId;
  detailDocument?: string;
  referenceName?: string;
  directDomain?: true;
  directDomainNamedByUser?: true;
  directDomainColorByUser?: true;
  topLevelByUser?: true;
} {
  const out: {
    kindLabel?: string;
    parentId?: FeatureId;
    detailDocument?: string;
    referenceName?: string;
    directDomain?: true;
    directDomainNamedByUser?: true;
    directDomainColorByUser?: true;
    topLevelByUser?: true;
  } = {};
  if (feature.kindLabel !== undefined) out.kindLabel = feature.kindLabel;
  if (feature.parentId !== undefined) out.parentId = asFeatureId(feature.parentId);
  // 作業メモ (FR-98): passed through to the domain constructors, whose shared
  // buildCommon normalizes a legacy/hand-crafted '' to ABSENT (canonical empty
  // form) — so a manifest carrying `detailDocument: ''` loads identically to one
  // without the key, and present-'' vs absent can never diverge in featuresEqual.
  if (feature.detailDocument !== undefined) out.detailDocument = feature.detailDocument;
  // 参照名 (FR-98): 同じく buildCommon が '' を absent へ揃える。
  if (feature.referenceName !== undefined) out.referenceName = feature.referenceName;
  // 分け残し（直轄領）の印。集約に書かれていても createAggregateFeature が落とす。
  if (feature.directDomain === true) out.directDomain = true;
  // 利用者が直轄領に名前を付けた印。直轄領の印と一緒でなければ buildCommon が落とす。
  if (feature.directDomainNamedByUser === true) out.directDomainNamedByUser = true;
  // 利用者が直轄領の色を直した印。直轄領の印と一緒でなければ buildCommon が落とす。
  if (feature.directDomainColorByUser === true) out.directDomainColorByUser = true;
  // 利用者が所属変更で最上位にした印。上位領域と一緒に書かれていても buildCommon が落とす。
  if (feature.topLevelByUser === true) out.topLevelByUser = true;
  return out;
}

function deserializeFeature(feature: PersistedFeature): Feature {
  const id = asFeatureId(feature.id);
  const attributes = deserializeAttributes(feature.attributes);
  const color = deserializeColor(feature.color);
  const optional = deserializeOptional(feature);
  switch (feature.kind) {
    case 'point':
      return createPointFeature(id, attributes, color, asVertexId(feature.vertexId), optional);
    case 'line':
      return createLineFeature(id, attributes, color, feature.vertexIds.map(asVertexId), optional);
    case 'leaf':
      return createLeafFeature(id, attributes, color, deserializeShape(feature.shape), optional);
    case 'aggregate':
      return createAggregateFeature(id, attributes, color, optional);
  }
}

function deserializeSnapshot(snapshot: PersistedAnchorSnapshot): {
  features: Feature[];
  vertices: VertexStore;
} {
  return {
    features: snapshot.features.map(deserializeFeature),
    vertices: createVertexStore(snapshot.vertices.map(deserializeVertex)),
  };
}

function deserializeAnchor(anchor: PersistedAnchor): Anchor {
  const snap = deserializeSnapshot(anchor.snapshot);
  return createAnchor(asAnchorId(anchor.id), createAnchorSnapshot(snap.features, snap.vertices));
}

function deserializeEntry(entry: PersistedAnchorEntry): AnchorEntry {
  return createAnchorEntry(
    deserializeAnchor(entry.anchor),
    toTimePoint(entry.start),
    entry.end === null ? null : toTimePoint(entry.end),
  );
}

function deserializeHistory(history: PersistedFeatureHistory): FeatureHistory {
  // Restore the entries exactly as stored (ids preserved, 教訓5.20). We do NOT
  // re-normalize here: the series was valid when saved, and re-ordering on load
  // would let read & write disagree. Consistency / repair is the SEPARATE stage.
  return {
    featureId: asFeatureId(history.featureId),
    series: { entries: history.entries.map(deserializeEntry) },
  };
}

function deserializeSettings(settings: PersistedSettings): ProjectSettings {
  return {
    calendarId: settings.project.calendarId,
    gridSpacingDeg: settings.project.gridSpacingDeg,
    snapDistancePx: settings.project.snapDistancePx,
    autoColorDefault: settings.app.autoColorDefault,
  };
}

/**
 * Deserialize a validated manifest into a fresh domain project (教訓5.20: new
 * instances rebuilt recursively, stored ids restored, never re-minted). The
 * input MUST already have passed the parse boundary (it is a typed Manifest), so
 * this function never re-validates structure — that is the boundary's job.
 */
export function deserialize(manifest: Manifest): DomainProject {
  const base = {
    histories: manifest.histories.map(deserializeHistory),
    settings: deserializeSettings(manifest.settings),
    baseMap: cloneBaseMap(manifest.baseMap),
  };
  // exactOptionalPropertyTypes: only attach uiSettings when the manifest carried
  // a `ui` block, so a pre-`ui` manifest restores to a project WITHOUT uiSettings
  // (the load path then leaves the store at its defaults).
  const withUi =
    manifest.ui === undefined
      ? base
      : { ...base, uiSettings: cloneUiSettings(manifest.ui) };
  const withBundles =
    manifest.bundles === undefined
      ? withUi
      : { ...withUi, bundles: manifest.bundles.map(serializeBundle) };
  const withMarks = manifest.snapMarks === undefined
    ? withBundles
    : { ...withBundles, snapMarks: manifest.snapMarks.map(deserializeSnapMark) };
  const withOrigins = manifest.origins === undefined || manifest.origins.length === 0
    ? withMarks
    : { ...withMarks, origins: manifest.origins.map((o) => ({
      featureId: asFeatureId(o.featureId), kind: o.kind,
      sources: o.sources.map((s) => ({ id: asFeatureId(s.id), name: s.name })),
    })) };
  return manifest.selectionRenames === undefined || manifest.selectionRenames.length === 0
    ? withOrigins
    : { ...withOrigins, selectionRenames: manifest.selectionRenames.map(m => ({
      ownerFeatureId: asFeatureId(m.ownerFeatureId), at: toTimePoint(m.at),
      from: asVertexId(m.from), to: asVertexId(m.to),
    })) };
}

function deserializeSnapMark(m: PersistedSnapMark): SnapMark {
  return {
    at: toTimePoint(m.at),
    from: asVertexId(m.from),
    to: asVertexId(m.to),
    ...(m.trackedBefore === undefined ? {} : { trackedBefore: m.trackedBefore && toTimePoint(m.trackedBefore) }),
    ...(m.undoesSnap ? { undoesSnap: true as const } : {}),
  };
}

/**
 * Public reconstruction entry: turn an ALREADY-VALIDATED {@link Manifest} (the
 * `parseManifest` Ok payload, or a U15 load result that main has Zod-validated)
 * into a fresh {@link DomainProject}. This is the sanctioned way for a UI bridge
 * to obtain the domain project from a load result WITHOUT importing the raw
 * `deserialize` (which the lint boundary forbids outside this module, R8): the
 * input here is a typed `Manifest`, so the Zod boundary has already run and this
 * is a pure reconstruction, not a re-validation hole. Identical behaviour to
 * {@link deserialize}; exposed under a name the boundary rule allows.
 */
export function manifestToProject(manifest: Manifest): DomainProject {
  return deserialize(manifest);
}

// ============================================================================
// round-trip equality (for tests / callers; structural value equality)
// ============================================================================

function timePointsEqual(a: TimePoint, b: TimePoint): boolean {
  if (a.granularity !== b.granularity) return false;
  if (a.year !== b.year) return false;
  if (a.granularity === 'year') return true;
  if (b.granularity === 'year') return false;
  if (a.month !== b.month) return false;
  if (a.granularity === 'yearMonth') return true;
  if (b.granularity === 'yearMonth') return false;
  return a.day === (b as { day: number }).day;
}

function endsEqual(a: TimePoint | null, b: TimePoint | null): boolean {
  if (a === null || b === null) return a === b;
  return timePointsEqual(a, b);
}

function ringsEqualById(a: Ring, b: Ring): boolean {
  if (a.kind !== b.kind) return false;
  if (a.id !== b.id) return false;
  if (a.circlingSide !== b.circlingSide) return false;
  if (!sameStringList(a.vertexIds, b.vertexIds)) return false;
  return a.parentRingId === b.parentRingId;
}

function shapesEqual(a: Shape, b: Shape): boolean {
  if (a.rings.length !== b.rings.length) return false;
  for (let i = 0; i < a.rings.length; i += 1) {
    const ra = a.rings[i];
    const rb = b.rings[i];
    if (ra === undefined || rb === undefined) return false;
    if (!ringsEqualById(ra, rb)) return false;
  }
  return true;
}

/** 地物の記録の値を比べる。参照する頂点の座標は呼び出し側で比べる。 */
export function featuresEqual(a: Feature, b: Feature): boolean {
  if (a.kind !== b.kind) return false;
  if (a.id !== b.id) return false;
  if (!basicAttributesEqual(a.attributes, b.attributes)) return false;
  if (!colorInfoEqual(a.color, b.color)) return false;
  if (a.kindLabel !== b.kindLabel) return false;
  if (a.parentId !== b.parentId) return false;
  // 作業メモ・参照名 (FR-98): without these the round-trip identity criterion (受け入れ
  // 基準7) would be blind to a dropped/altered memo or name. '' never occurs (the
  // domain normalizes it to absent), so strict === is the whole rule.
  if (a.detailDocument !== b.detailDocument) return false;
  if (a.referenceName !== b.referenceName) return false;
  // 分け残しの印も往復の同一性に入れる（落としても気づけない形にしない）。
  if (a.directDomain !== b.directDomain) return false;
  if (a.directDomainNamedByUser !== b.directDomainNamedByUser) return false;
  if (a.directDomainColorByUser !== b.directDomainColorByUser) return false;
  // 利用者が最上位にした印も同じ（落としても気づけない形にしない）。
  if (a.topLevelByUser !== b.topLevelByUser) return false;
  switch (a.kind) {
    case 'point':
      return a.vertexId === (b as typeof a).vertexId;
    case 'line':
      return sameStringList(a.vertexIds, (b as typeof a).vertexIds);
    case 'leaf':
      return shapesEqual(a.shape, (b as typeof a).shape);
    case 'aggregate':
      return true;
  }
}

function vertexStoresEqual(a: VertexStore, b: VertexStore): boolean {
  if (a.byId.size !== b.byId.size) return false;
  for (const [id, va] of a.byId) {
    const vb = b.byId.get(id);
    if (vb === undefined) return false;
    if (va.id !== vb.id) return false;
    if (va.coordinate.lon !== vb.coordinate.lon) return false;
    if (va.coordinate.lat !== vb.coordinate.lat) return false;
  }
  return true;
}

function snapshotsEqual(
  a: { features: readonly Feature[]; vertices: VertexStore },
  b: { features: readonly Feature[]; vertices: VertexStore },
): boolean {
  if (a.features.length !== b.features.length) return false;
  for (let i = 0; i < a.features.length; i += 1) {
    const fa = a.features[i];
    const fb = b.features[i];
    if (fa === undefined || fb === undefined) return false;
    if (!featuresEqual(fa, fb)) return false;
  }
  return vertexStoresEqual(a.vertices, b.vertices);
}

function entriesEqual(a: AnchorEntry, b: AnchorEntry): boolean {
  if (a.anchor.id !== b.anchor.id) return false;
  if (!timePointsEqual(a.start, b.start)) return false;
  if (!endsEqual(a.end, b.end)) return false;
  return snapshotsEqual(a.anchor.snapshot, b.anchor.snapshot);
}

function historiesEqual(a: FeatureHistory, b: FeatureHistory): boolean {
  if (a.featureId !== b.featureId) return false;
  if (a.series.entries.length !== b.series.entries.length) return false;
  for (let i = 0; i < a.series.entries.length; i += 1) {
    const ea = a.series.entries[i];
    const eb = b.series.entries[i];
    if (ea === undefined || eb === undefined) return false;
    if (!entriesEqual(ea, eb)) return false;
  }
  return true;
}

function settingsEqual(a: ProjectSettings, b: ProjectSettings): boolean {
  return (
    a.calendarId === b.calendarId &&
    a.gridSpacingDeg === b.gridSpacingDeg &&
    a.snapDistancePx === b.snapDistancePx &&
    a.autoColorDefault === b.autoColorDefault
  );
}

/** Structural equality of the full UI settings surface (present-or-absent aware). */
function uiSettingsEqual(a: UiSettings | undefined, b: UiSettings | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const pa = a.project;
  const pb = b.project;
  if (
    pa.projectName !== pb.projectName ||
    pa.projectDescription !== pb.projectDescription ||
    pa.equatorLengthKm !== pb.equatorLengthKm ||
    pa.flattening !== pb.flattening ||
    pa.timelineMinYear !== pb.timelineMinYear ||
    pa.timelineMaxYear !== pb.timelineMaxYear ||
    // FR-13: compare the optional grid-visibility flag too (absent==absent equal),
    // so projectsEqual is not blind to a gridVisible difference (sibling of gridOpacity).
    pa.gridVisible !== pb.gridVisible ||
    pa.gridSpacingDeg !== pb.gridSpacingDeg ||
    pa.gridColor !== pb.gridColor ||
    pa.gridOpacity !== pb.gridOpacity ||
    pa.baseMapId !== pb.baseMapId ||
    pa.areaLabelOccupancyThreshold !== pb.areaLabelOccupancyThreshold ||
    pa.newAreaAutoColorDefault !== pb.newAreaAutoColorDefault ||
    pa.defaultPaletteTheme !== pb.defaultPaletteTheme ||
    pa.zoomMin !== pb.zoomMin ||
    pa.zoomMax !== pb.zoomMax
  ) {
    return false;
  }
  if (!sameStringList(pa.customPalette, pb.customPalette)) return false;
  // アプリ全体設定（旧 `ui.app`）はプロジェクトの中身ではない（1-3。アプリ側の設定ファイルにある）。
  return true;
}

function baseMapsEqual(a: BaseMapReference, b: BaseMapReference): boolean {
  return (
    a.source === b.source &&
    a.meta.lonWest === b.meta.lonWest &&
    a.meta.lonEast === b.meta.lonEast &&
    a.meta.latNorth === b.meta.latNorth &&
    a.meta.latSouth === b.meta.latSouth
  );
}

/**
 * Structural value-equality of two domain projects, used to assert the round
 * trip serialize→deserialize is the identity (教訓5.31 受け入れ基準7). Compares
 * every persisted element (ids, coordinates, attributes, color, shape rings,
 * anchor entries with start/end, settings, base-map ref).
 */
export function projectsEqual(a: DomainProject, b: DomainProject): boolean {
  if (a.histories.length !== b.histories.length) return false;
  for (let i = 0; i < a.histories.length; i += 1) {
    const ha = a.histories[i];
    const hb = b.histories[i];
    if (ha === undefined || hb === undefined) return false;
    if (!historiesEqual(ha, hb)) return false;
  }
  return (
    settingsEqual(a.settings, b.settings) &&
    baseMapsEqual(a.baseMap, b.baseMap) &&
    uiSettingsEqual(a.uiSettings, b.uiSettings) &&
    snapMarksEqual(a.snapMarks ?? [], b.snapMarks ?? []) &&
    selectionRenamesEqual(a.selectionRenames ?? [], b.selectionRenames ?? []) &&
    originsEqual(a.origins ?? [], b.origins ?? [])
  );
}

function snapMarksEqual(a: readonly SnapMark[], b: readonly SnapMark[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((m, i) => {
    const n = b[i]!;
    if (!m.trackedBefore || !n.trackedBefore) {
      if (m.trackedBefore !== n.trackedBefore) return false;
    } else if (!timePointsEqual(m.trackedBefore, n.trackedBefore)) return false;
    return m.from === n.from && m.to === n.to && m.undoesSnap === n.undoesSnap && timePointsEqual(m.at, n.at);
  });
}

function originsEqual(a: readonly FeatureOrigin[], b: readonly FeatureOrigin[]): boolean {
  return a.length === b.length && a.every((o, i) => {
    const n = b[i]!;
    return o.featureId === n.featureId && o.kind === n.kind && o.sources.length === n.sources.length &&
      o.sources.every((s, k) => s.id === n.sources[k]!.id && s.name === n.sources[k]!.name);
  });
}

function selectionRenamesEqual(a: readonly SelectionRename[], b: readonly SelectionRename[]): boolean {
  return a.length === b.length && a.every((m, i) => {
    const n = b[i]!;
    return m.ownerFeatureId === n.ownerFeatureId && m.from === n.from &&
      m.to === n.to && timePointsEqual(m.at, n.at);
  });
}

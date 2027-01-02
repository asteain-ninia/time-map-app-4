// プロジェクトと、保存する値（{@link Manifest}）との変換。保存して読み込むと、
// 元と同じプロジェクトになる。id は付け直さない。どちらの向きも、新しいオブジェクトを作る。

import { createAnchor, createAnchorSnapshot, type Anchor } from '../anchor';
import {
  createAnchorEntry,
  endMarked,
  endsWithChildren,
  withEntrySecondary,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import {
  basicAttributesEqual,
  colorInfoEqual,
  createBasicAttributes,
  createColorInfo,
  pointLineColorOf,
  type BasicAttributes,
  type ColorInfo,
} from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { quantizeScalar } from '../geometry/quantize';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  type Feature,
  type AreaFeature,
  type OptionalCommonFields,
  type OptionalAreaFields,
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
import type { TimePoint, TimeValue } from '../time/time-point';
import type { SnapMark } from '../snap-mark';
import type { FeatureOrigin } from '../feature-origin';
import { pointAppearanceEqual, pointAppearanceFields } from '../point-appearance';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';
import {
  SCHEMA_VERSION,
  toTimePoint,
  type Manifest,
  type PersistedAnchor,
  type PersistedAnchorEntry,
  type PersistedAnchorSnapshot,
  type PersistedBasicAttributes,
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

/** プロジェクトとアプリの設定。赤道長と扁平率は {@link UiSettings} にある。 */
export interface ProjectSettings {
  readonly calendarId: 'gregorian';
  readonly gridSpacingDeg: number;
  readonly snapDistancePx: number;
  readonly autoColorDefault: boolean;
}

/**
 * 設定画面で変えるプロジェクト設定の保存形式。スキーマから型を導く。
 * アプリ全体の設定は、アプリの設定ファイル（`shell/io/app-prefs.ts`）にある。
 */
export type UiSettings = PersistedUiSettings;

/** 背景地図の参照と、画像を貼る範囲。 */
export interface BaseMapReference {
  readonly source: string;
  readonly meta: {
    readonly lonWest: number;
    readonly lonEast: number;
    readonly latNorth: number;
    readonly latSouth: number;
  };
}

/** 地物 1 つの歴史。 */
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

/** 保存するプロジェクトの全部。 */
export interface DomainProject {
  readonly histories: readonly FeatureHistory[];
  readonly settings: ProjectSettings;
  readonly baseMap: BaseMapReference;
  /**
   * 設定画面の設定。編集中の正しい値は画面側にあり、保存のときにここへ写し、読み込みのときに
   * 画面側へ戻す。
   */
  readonly uiSettings: UiSettings;
  /** 吸着の記録（`domain/snap-mark.ts`）。古い順。無ければ書かない。 */
  readonly snapMarks?: readonly SnapMark[];
  /** 共有解除の選択用。吸着の後追い・形の付け替えには使わない。 */
  readonly selectionRenames?: readonly SelectionRename[];
  /** 分割・穴あけ・結合でできた地物の、元の地物（`domain/feature-origin.ts`）。無ければ書かない。 */
  readonly origins?: readonly FeatureOrigin[];
}

/**
 * 読み込みの目盛りの検査を通る値に直す。普通の座標は 1 回で決まる。とても大きい値では、
 * 丸めた結果をもう一度丸めると変わることがあるので、変わらなくなるまで繰り返す。
 */
function persistedScalar(value: number): number {
  let next = quantizeScalar(value);
  while (!Object.is(value, next)) {
    value = next;
    next = quantizeScalar(value);
  }
  return value;
}

function serializeCoordinate(c: WorldCoordinate): PersistedCoordinate {
  return { lon: persistedScalar(c.lon), lat: persistedScalar(c.lat) };
}

function serializeVertex(v: Vertex): PersistedVertex {
  return { id: idToString(v.id), coordinate: serializeCoordinate(v.coordinate) };
}

function serializeAttributes(a: BasicAttributes): PersistedBasicAttributes {
  return { name: a.name, startYear: a.startYear, endYear: a.endYear };
}

function serializeColor(c: ColorInfo): PersistedColorInfo {
  return { autoColorEnabled: c.autoColorEnabled, ...pointLineColorOf(c), borderColor: c.borderColor };
}

function serializeRing(ring: Ring): PersistedRing {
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

/** 地物の種類によらない欄。`color` は、種類によって境界色の有無が違うため呼び出し側が作る。 */
function serializeCommon<C>(feature: Feature, color: C): {
  id: string;
  attributes: PersistedBasicAttributes;
  color: C;
  kindLabel?: string;
  detailDocument?: string;
  referenceName?: string;
} {
  // 値の無い欄は、欄ごと書かない。
  return {
    id: idToString(feature.id),
    attributes: serializeAttributes(feature.attributes),
    color,
    ...(feature.kindLabel !== undefined ? { kindLabel: feature.kindLabel } : {}),
    ...(feature.detailDocument !== undefined ? { detailDocument: feature.detailDocument } : {}),
    ...(feature.referenceName !== undefined ? { referenceName: feature.referenceName } : {}),
  };
}

/** 面情報の、省略できる欄。印は、付いているときだけ書く。 */
function serializeAreaCommon(feature: AreaFeature): ReturnType<typeof serializeCommon<PersistedColorInfo>> & {
  parentId?: string;
  directDomain?: true;
  directDomainNamedByUser?: true;
  directDomainColorByUser?: true;
  topLevelByUser?: true;
} {
  return {
    ...serializeCommon(feature, serializeColor(feature.color)),
    ...(feature.parentId !== undefined ? { parentId: idToString(feature.parentId) } : {}),
    ...(feature.directDomain === true ? { directDomain: true as const } : {}),
    ...(feature.directDomainNamedByUser === true ? { directDomainNamedByUser: true as const } : {}),
    ...(feature.directDomainColorByUser === true ? { directDomainColorByUser: true as const } : {}),
    ...(feature.topLevelByUser === true ? { topLevelByUser: true as const } : {}),
  };
}

function serializeFeature(feature: Feature): PersistedFeature {
  switch (feature.kind) {
    case 'point':
      return { kind: 'point', ...serializeCommon(feature, pointLineColorOf(feature.color)), vertexId: idToString(feature.vertexId), ...pointAppearanceFields(feature) };
    case 'line':
      return { kind: 'line', ...serializeCommon(feature, pointLineColorOf(feature.color)), vertexIds: feature.vertexIds.map(idToString) };
    case 'leaf':
      return { kind: 'leaf', ...serializeAreaCommon(feature), shape: serializeShape(feature.shape) };
    case 'aggregate':
      return { kind: 'aggregate', ...serializeAreaCommon(feature) };
  }
}

function serializeTimePoint(tp: TimeValue): PersistedTimePoint {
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
    ...(endsWithChildren(entry.end) ? { endsWithChildren: true as const } : {}),
    ...(entry.secondary ? { secondary: true as const } : {}),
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

/** 設定を写す。元の値と、オブジェクトを共有しない。 */
function cloneUiSettings(ui: UiSettings): UiSettings {
  return {
    project: { ...ui.project, customPalette: [...ui.project.customPalette] },
  };
}

/** 背景地図の参照を写す。余分な欄が入らないよう、欄を 1 つずつ書く。 */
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

/** プロジェクトを、保存する値に直す。 */
export function serialize(project: DomainProject): Manifest {
  const base = {
    version: SCHEMA_VERSION,
    histories: project.histories.map(serializeHistory),
    settings: serializeSettings(project.settings),
    baseMap: cloneBaseMap(project.baseMap),
    ui: cloneUiSettings(project.uiSettings),
  };
  const withMarks = project.snapMarks === undefined || project.snapMarks.length === 0
    ? base
    : { ...base, snapMarks: project.snapMarks.map(serializeSnapMark) };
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
  return createColorInfo(
    c.autoColorEnabled,
    c.fillColor,
    c.selectedColor,
    c.borderColor,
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

/** 地物の種類によらない、省略できる欄を読み込む。空文字列は、地物を作る関数が「無し」に直す。 */
function deserializeOptional(feature: PersistedFeature): OptionalCommonFields {
  return {
    ...(feature.kindLabel !== undefined ? { kindLabel: feature.kindLabel } : {}),
    ...(feature.detailDocument !== undefined ? { detailDocument: feature.detailDocument } : {}),
    ...(feature.referenceName !== undefined ? { referenceName: feature.referenceName } : {}),
  };
}

/** 面情報の、省略できる欄を読み込む。組み合わせの正しくない印は、地物を作る関数が除外する。 */
function deserializeAreaOptional(feature: Extract<PersistedFeature, { kind: 'leaf' | 'aggregate' }>): OptionalAreaFields {
  return {
    ...deserializeOptional(feature),
    ...(feature.parentId !== undefined ? { parentId: asFeatureId(feature.parentId) } : {}),
    ...(feature.directDomain === true ? { directDomain: true as const } : {}),
    ...(feature.directDomainNamedByUser === true ? { directDomainNamedByUser: true as const } : {}),
    ...(feature.directDomainColorByUser === true ? { directDomainColorByUser: true as const } : {}),
    ...(feature.topLevelByUser === true ? { topLevelByUser: true as const } : {}),
  };
}

function deserializeFeature(feature: PersistedFeature): Feature {
  const id = asFeatureId(feature.id);
  const attributes = deserializeAttributes(feature.attributes);
  switch (feature.kind) {
    case 'point':
      return createPointFeature(id, attributes, pointLineColorOf(feature.color), asVertexId(feature.vertexId), {
        ...deserializeOptional(feature),
        ...(feature.pointIcon === undefined ? {} : { pointIcon: feature.pointIcon }),
        ...(feature.pointSize === undefined ? {} : { pointSize: feature.pointSize }),
      });
    case 'line':
      return createLineFeature(id, attributes, pointLineColorOf(feature.color), feature.vertexIds.map(asVertexId), deserializeOptional(feature));
    case 'leaf':
      return createLeafFeature(id, attributes, deserializeColor(feature.color), deserializeShape(feature.shape), deserializeAreaOptional(feature));
    case 'aggregate':
      return createAggregateFeature(id, attributes, deserializeColor(feature.color), deserializeAreaOptional(feature));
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
  const read = createAnchorEntry(
    deserializeAnchor(entry.anchor),
    toTimePoint(entry.start),
    entry.end === null ? null : endMarked(toTimePoint(entry.end), entry.endsWithChildren === true),
  );
  // 印の無い記録は歴史の錨。
  return withEntrySecondary(read, entry.secondary === true);
}

function deserializeHistory(history: PersistedFeatureHistory): FeatureHistory {
  // 並べ直さず、保存されたとおりに戻す。誤りの修正は修復処理で行う。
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

/** 確かめた後の値から、プロジェクトを作る。形の検査はしない。 */
export function deserialize(manifest: Manifest): DomainProject {
  const base = {
    histories: manifest.histories.map(deserializeHistory),
    settings: deserializeSettings(manifest.settings),
    baseMap: cloneBaseMap(manifest.baseMap),
    uiSettings: cloneUiSettings(manifest.ui),
  };
  const withMarks = manifest.snapMarks === undefined
    ? base
    : { ...base, snapMarks: manifest.snapMarks.map(deserializeSnapMark) };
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
 * {@link deserialize} と同じ。ほかのフォルダからは、こちらを使う。`deserialize` を
 * 直接読み込むことは、検査していない値を渡さないよう lint が禁じている。
 */
export function manifestToProject(manifest: Manifest): DomainProject {
  return deserialize(manifest);
}

function timePointsEqual(a: TimeValue, b: TimeValue): boolean {
  if (a.granularity !== b.granularity) return false;
  if (a.year !== b.year) return false;
  if (a.granularity === 'year') return true;
  if (b.granularity === 'year') return false;
  if (a.month !== b.month) return false;
  if (a.granularity === 'yearMonth') return true;
  if (b.granularity === 'yearMonth') return false;
  return a.day === (b as { day: number }).day;
}

function endsEqual(a: TimeValue | null, b: TimeValue | null): boolean {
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
  if (a.detailDocument !== b.detailDocument) return false;
  if (a.referenceName !== b.referenceName) return false;
  // 分け残しの印も保存・復元の同一性確認に含める（欠落しても気づけない状態にしない）。
  if (a.directDomain !== b.directDomain) return false;
  if (a.directDomainNamedByUser !== b.directDomainNamedByUser) return false;
  if (a.directDomainColorByUser !== b.directDomainColorByUser) return false;
  // 利用者が最上位にした印も同じ（落としても気づけない形にしない）。
  if (a.topLevelByUser !== b.topLevelByUser) return false;
  switch (a.kind) {
    case 'point':
      return b.kind === 'point' && a.vertexId === b.vertexId && pointAppearanceEqual(a, b);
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

export function snapshotsEqual(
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
  if (!endsEqual(a.end, b.end) || endsWithChildren(a.end) !== endsWithChildren(b.end)) return false;
  if (a.secondary !== b.secondary) return false;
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

/** 設定画面の設定が同じか。 */
function uiSettingsEqual(a: UiSettings, b: UiSettings): boolean {
  const pa = a.project;
  const pb = b.project;
  if (
    pa.projectName !== pb.projectName ||
    pa.projectDescription !== pb.projectDescription ||
    pa.equatorLengthKm !== pb.equatorLengthKm ||
    pa.flattening !== pb.flattening ||
    pa.timelineMinYear !== pb.timelineMinYear ||
    pa.timelineMaxYear !== pb.timelineMaxYear ||
    pa.gridVisible !== pb.gridVisible ||
    pa.gridSpacingDeg !== pb.gridSpacingDeg ||
    pa.gridColor !== pb.gridColor ||
    pa.gridOpacity !== pb.gridOpacity ||
    pa.gridEmphasisColor !== pb.gridEmphasisColor ||
    pa.gridEmphasisOpacity !== pb.gridEmphasisOpacity ||
    pa.baseMapId !== pb.baseMapId ||
    pa.areaLabelOccupancyThreshold !== pb.areaLabelOccupancyThreshold ||
    pa.newAreaAutoColorDefault !== pb.newAreaAutoColorDefault ||
    pa.zoomMin !== pb.zoomMin ||
    pa.zoomMax !== pb.zoomMax
  ) {
    return false;
  }
  if (!sameStringList(pa.customPalette, pb.customPalette)) return false;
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

/** 2 つのプロジェクトの中身が、すべて同じか。 */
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

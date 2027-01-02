// seed は各定数で固定し、src/test-setup.ts の全体 seed に依らない。
//
// 検査の本体は time-anchor-history-undo-redo.property.test.ts と time-anchor-history-undo-redo-N.property.test.ts に割ってある。
// vitest はファイル単位でしか並列に分配しないので、1 本に詰めると全件の待ち時間がその 1 本で決まる。
// ここには各ファイルが共有する生成器・補助だけを置く。

import { fcSeed } from '../../test-setup';
import { expect } from '../../test-support/fast-expect';
import fc from 'fast-check';
import { createAnchor, type Anchor, type AnchorSnapshot } from '../anchor';
import { changeStart, createAnchorEntry, deleteAnchor, effectiveEnd, normalizeSeries, resolveAt, setEnd, validateSeries, withEntryEnd, endTime, type AnchorEntry, type AnchorSeries, type SeriesResult } from '../anchor-series';
import { applyPastEdit } from '../anchor-series';
import { makeAnchor } from '../anchor-series.arbitraries';
import { type Command, type CommandOutcome } from '../command/command';
import { createCommandResult } from '../command/result';
import { canRedo, canUndo, execute, redo, undo, withLimit, type History } from '../command/history';
import { createCompositeCommand } from '../command/command';
import { getCalendar } from '../time/calendar';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { timePointYear, timePointYearMonth, timePointYearMonthDay, type TimePoint, type TimeValue } from '../time/time-point';
import { compare } from '../time/normalized';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createVertex, createVertexStore } from '../vertex';
import { createHoleRing, createShape, createTerritoryRing, type Ring, type Shape } from '../ring';
import { validateAlternation } from '../ring-hierarchy';
import { createAnchorSnapshot } from '../anchor';

export const cal = getCalendar('gregorian');

export const SEED = fcSeed(4001);
export const NUM_RUNS = 500;

// --- invariant checks -------------------------------------------------------

/** All of INV-1, INV-2, INV-3, INV-5 via the single source of truth. */
export function expectAllInvariants(s: AnchorSeries): void {
  expect(s.entries.length).toBeGreaterThanOrEqual(1); // INV-5
  const v = validateSeries(s, cal);
  if (!v.ok) {
    throw new Error(
      `series invariants violated: ${JSON.stringify(v.violations)} | series=${JSON.stringify(serializeSeries(s))}`,
    );
  }
}

export function isFiniteNumber(n: number): boolean {
  return Number.isFinite(n);
}

export function expectNoBadNumbers(s: AnchorSeries): void {
  for (const e of s.entries) {
    checkTimePointFinite(e.start);
    if (e.end !== null) checkTimePointFinite(e.end);
    for (const v of e.anchor.snapshot.vertices.byId.values()) {
      expect(isFiniteNumber(v.coordinate.lon)).toBe(true);
      expect(isFiniteNumber(v.coordinate.lat)).toBe(true);
    }
    for (const f of e.anchor.snapshot.features) {
      expect(isFiniteNumber(f.attributes.startYear)).toBe(true);
      expect(isFiniteNumber(f.attributes.endYear)).toBe(true);
    }
  }
}

export function checkTimePointFinite(t: TimeValue): void {
  expect(isFiniteNumber(t.year)).toBe(true);
  if (t.granularity === 'yearMonth' || t.granularity === 'yearMonthDay') {
    expect(isFiniteNumber(t.month)).toBe(true);
  }
  if (t.granularity === 'yearMonthDay') {
    expect(isFiniteNumber(t.day)).toBe(true);
  }
}

export function expectForestValid(s: AnchorSeries): void {
  for (const e of s.entries) {
    const ids = new Set<string>(e.anchor.snapshot.features.map((f) => f.id));
    for (const f of e.anchor.snapshot.features) {
      if (f.parentId !== undefined) {
        expect(ids.has(f.parentId)).toBe(true);
        expect(f.parentId).not.toBe(f.id);
      }
    }
  }
}

export function expectSelectionValid(s: AnchorSeries): void {
  const ids = new Set(s.entries.map((e) => e.anchor.id));
  for (const e of s.entries) {
    const r = resolveAt(s, e.start, cal);
    expect(r.kind).toBe('present');
    if (r.kind === 'present') {
      expect(ids.has(r.entry.anchor.id)).toBe(true);
    }
  }
}

// --- save / load (JSON round-trip) ------------------------------------------

export interface SerializedEntry {
  readonly anchorId: string;
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly features: readonly Feature[];
  readonly vertices: ReadonlyArray<{
    readonly id: string;
    readonly lon: number;
    readonly lat: number;
  }>;
}

export interface SerializedSeries {
  readonly entries: readonly SerializedEntry[];
}

export function serializeSeries(s: AnchorSeries): SerializedSeries {
  return {
    entries: s.entries.map((e) => ({
      anchorId: e.anchor.id,
      start: e.start,
      end: endTime(e.end),
      features: e.anchor.snapshot.features,
      vertices: [...e.anchor.snapshot.vertices.byId.values()].map((v) => ({
        id: v.id,
        lon: v.coordinate.lon,
        lat: v.coordinate.lat,
      })),
    })),
  };
}

export function deserializeSeries(data: SerializedSeries): AnchorSeries {
  const entries: AnchorEntry[] = data.entries.map((se) => {
    const byId = new Map(
      se.vertices.map((v) => [
        v.id as never,
        { id: v.id as never, coordinate: { lon: v.lon, lat: v.lat } },
      ]),
    );
    const snapshot: AnchorSnapshot = {
      features: se.features,
      vertices: { byId },
    };
    const anchor: Anchor = createAnchor(asAnchorId(se.anchorId), snapshot);
    return createAnchorEntry(anchor, se.start, se.end);
  });
  // 再正規化しない。再整列すると保存の不具合を隠す。
  return { entries };
}

export function expectSaveLoadIdentity(s: AnchorSeries): void {
  const saved = JSON.stringify(serializeSeries(s));
  const reloaded = deserializeSeries(JSON.parse(saved) as SerializedSeries);
  expect(serializeSeries(reloaded)).toEqual(serializeSeries(s));
}

// --- comparable view of a series (ignores object identity) ------------------

export function viewSeries(s: AnchorSeries): unknown {
  return serializeSeries(s);
}

/**
 * {@link viewSeries} で、終了年を「実際に有効な終了年」として読み取った形式。次の錨の開始年で終了する錨は、
 * その年を終了年として書いてあっても書いていなくても同じ記録なので、同じものとして扱う（`changeStart`
 * はどちらで書いてあるかを区別しない）。
 */
export function readSeries(s: AnchorSeries): unknown {
  return viewSeries({ entries: s.entries.map((e, i) => withEntryEnd(e, effectiveEnd(s.entries, i, cal))) });
}

// --- reversible command wrapping an anchor-series operation ------------------
//
// Lesson 5.20: undo/redo 用の前後の系列を実行時に値として捕捉し、再導出に依らない。

export function makeSeriesCommand(
  label: string,
  before: AnchorSeries,
  after: AnchorSeries,
): Command<AnchorSeries> {
  const result = createCommandResult({});
  const toAfter = (): CommandOutcome<AnchorSeries> => ({ state: after, result });
  const toBefore = (): CommandOutcome<AnchorSeries> => ({ state: before, result });
  return {
    label,
    execute: toAfter,
    undo: toBefore,
    redo: toAfter,
  };
}

// --- abstract edit operations generated by fast-check -----------------------

export type EditOp =
  | { readonly kind: 'changeStart'; readonly target: number; readonly year: number }
  | { readonly kind: 'setEnd'; readonly target: number; readonly end: number | null }
  | { readonly kind: 'delete'; readonly target: number }
  | { readonly kind: 'pastEdit'; readonly year: number; readonly seed: number };

export const editOpArb: fc.Arbitrary<EditOp> = fc.oneof(
  fc.record({
    kind: fc.constant('changeStart' as const),
    target: fc.nat(),
    year: fc.integer({ min: -600, max: 600 }),
  }),
  fc.record({
    kind: fc.constant('setEnd' as const),
    target: fc.nat(),
    end: fc.option(fc.integer({ min: -600, max: 600 }), { nil: null }),
  }),
  fc.record({ kind: fc.constant('delete' as const), target: fc.nat() }),
  fc.record({
    kind: fc.constant('pastEdit' as const),
    year: fc.integer({ min: -600, max: 600 }),
    seed: fc.integer({ min: 0, max: 100000 }),
  }),
);

/**
 * 成功して系列が実際に変わった場合だけ新しい系列を返す。却下・無変化では
 * undefined を返し、履歴に空の項目を作らない。
 */
export function applyEdit(s: AnchorSeries, op: EditOp): AnchorSeries | undefined {
  const idAt = (i: number) => s.entries[i % s.entries.length]!.anchor.id;

  let next: AnchorSeries | undefined;
  if (op.kind === 'changeStart') {
    const r: SeriesResult = changeStart(s, idAt(op.target), timePointYear(op.year), cal);
    next = r.ok ? r.series : undefined;
  } else if (op.kind === 'setEnd') {
    const r: SeriesResult = setEnd(
      s,
      idAt(op.target),
      op.end === null ? null : timePointYear(op.end),
      cal,
    );
    next = r.ok ? r.series : undefined;
  } else if (op.kind === 'delete') {
    const r: SeriesResult = deleteAnchor(s, idAt(op.target), cal);
    next = r.ok ? r.series : undefined;
  } else {
    next = applyPastEdit(
      s,
      timePointYear(op.year),
      () => makeAnchor(op.seed, `-pe-${op.seed}`),
      cal, 'userEdit',
    );
  }
  if (next === undefined) return undefined;
  if (JSON.stringify(viewSeries(next)) === JSON.stringify(viewSeries(s))) {
    return undefined;
  }
  return next;
}

// --- the model-based driver -------------------------------------------------

export interface HistoryAction {
  readonly t: 'edit' | 'undo' | 'redo';
  readonly op?: EditOp;
}

export const actionArb: fc.Arbitrary<HistoryAction> = fc.oneof(
  editOpArb.map((op) => ({ t: 'edit' as const, op })),
  fc.constant({ t: 'undo' as const }),
  fc.constant({ t: 'redo' as const }),
);

export function assertStepInvariants(s: AnchorSeries): void {
  expectAllInvariants(s);
  expectNoBadNumbers(s);
  expectForestValid(s);
  expectSelectionValid(s);
  expectSaveLoadIdentity(s);
}

// seed 4002: 4001 とは別の seed で、changeStart の往復・全 undo・undo 後の redo を確認する。隣の
// 錨を壊す移動は元に戻せないため、往復の前提から外す。

export const SEED_4002 = fcSeed(4002);
export const NUM_RUNS_4002 = 600;

/**
 * 対象以外の錨が開始・終了とも変わっていないか。changeStart が隣を縮めたり
 * 落としたりすると、その移動は仕様上元に戻せないため、その検出に使う。
 */
export function nonTargetEntriesEqual(
  a: AnchorSeries,
  b: AnchorSeries,
  excludeId: string,
): boolean {
  const key = (s: AnchorSeries) =>
    JSON.stringify(
      s.entries
        .filter((e) => e.anchor.id !== excludeId)
        .map((e) => ({ id: e.anchor.id, start: e.start, end: e.end })),
    );
  return key(a) === key(b);
}

// seed 24002: 小さい上限（1..4）で履歴を切り捨てながら、参照モデルと突き合わせる。上限が大きいと
// undo スタックが切り捨てられず、FR-74（上限到達時は最古の操作から破棄する）が一度も
// 実行されないため、上限を小さくして常に切り捨てが起きるようにする。withLimit による遡及的な切り
// 捨てもモデルと突き合わせる。複合コマンド（FR-73/FR-94）は、連続した編集を 1 回の undo 単位として
// 扱う。

export const SEED_24002 = fcSeed(24002);
export const NUM_RUNS_24002 = 500;

// --- reference model of a bounded dual-stack history ------------------------
//
// 製品の History とは独立に、系列の表示形の値だけで execute/undo/redo/withLimit を
// 写す。食い違えば実バグになる。上限を超えた分は最古の組から切り捨てる。

export interface ModelEntry {
  readonly before: unknown; // viewSeries(before)
  readonly after: unknown; //  viewSeries(after)
}

export interface Model {
  readonly current: unknown; // viewSeries(currentState)
  readonly undo: readonly ModelEntry[]; // oldest -> newest applied
  readonly redo: readonly ModelEntry[]; // newest-undone at the END (top)
  readonly limit: number;
}

export function modelExecute(m: Model, before: unknown, after: unknown): Model {
  const undo = [...m.undo, { before, after }];
  // FR-74: trim oldest undo entries past the limit.
  const trimmed = undo.length > m.limit ? undo.slice(undo.length - m.limit) : undo;
  return { current: after, undo: trimmed, redo: [], limit: m.limit };
}

export function modelUndo(m: Model): Model {
  const top = m.undo[m.undo.length - 1];
  if (top === undefined) return m;
  return {
    current: top.before,
    undo: m.undo.slice(0, -1),
    redo: [...m.redo, top],
    limit: m.limit,
  };
}

export function modelRedo(m: Model): Model {
  const top = m.redo[m.redo.length - 1];
  if (top === undefined) return m;
  const undo = [...m.undo, top];
  const trimmed = undo.length > m.limit ? undo.slice(undo.length - m.limit) : undo;
  return {
    current: top.after,
    undo: trimmed,
    redo: m.redo.slice(0, -1),
    limit: m.limit,
  };
}

export function modelWithLimit(m: Model, limit: number): Model {
  const clamped = Math.max(1, Math.floor(limit));
  const undo =
    m.undo.length > clamped ? m.undo.slice(m.undo.length - clamped) : m.undo;
  return { ...m, limit: clamped, undo };
}

export function expectHistoryMatchesModel(h: History<AnchorSeries>, m: Model): void {
  expect(viewSeries(h.state)).toEqual(m.current);
  expect(h.undoStack.length).toBe(m.undo.length);
  expect(h.redoStack.length).toBe(m.redo.length);
  expect(canUndo(h)).toBe(m.undo.length > 0);
  expect(canRedo(h)).toBe(m.redo.length > 0);
  expect(h.limit).toBe(m.limit);
}

export type BoundedAction =
  | { readonly t: 'edit'; readonly op: EditOp }
  | { readonly t: 'undo' }
  | { readonly t: 'redo' }
  | { readonly t: 'setLimit'; readonly limit: number };

export const boundedActionArb: fc.Arbitrary<BoundedAction> = fc.oneof(
  editOpArb.map((op) => ({ t: 'edit' as const, op })),
  editOpArb.map((op) => ({ t: 'edit' as const, op })), // Keep edits frequent.
  fc.constant({ t: 'undo' as const }),
  fc.constant({ t: 'undo' as const }), // weight undo/redo higher to drain stacks
  fc.constant({ t: 'redo' as const }),
  fc.constant({ t: 'redo' as const }),
  fc.record({ t: fc.constant('setLimit' as const), limit: fc.integer({ min: 1, max: 5 }) }),
);

// seed 4004: 輪と階層を持つ rich なスナップショットで undo/redo と保存・読込を検証する。点だけの
// スナップショットでは、輪・子への参照・親の輪へのつながり・頂点 id が欠落したり並び
// 替わったりしても検出できない。錨の系列は中身を解釈しないためである。

export const SEED_4004 = fcSeed(4004);
export const NUM_RUNS_4004 = 400;

// --- rich snapshot generator (real factories; 教訓 5.39) --------------------

/**
 * 輪の階層構造: 領地 1–2 個に、任意で穴、穴に任意で飛び地を持たせる。実際の U06 の生成関数で
 * 作るため、構造は生成時点から正しい。座標は仮の値であり、確認するのは構造だけである。
 */
export function ringForestArb(tag: string): fc.Arbitrary<Shape> {
  return fc
    .array(
      fc.record({
        hole: fc.boolean(),
        enclave: fc.boolean(),
      }),
      { minLength: 1, maxLength: 2 },
    )
    .map((plans) => {
      const rings: Ring[] = [];
      let n = 0;
      const rid = () => asRingId(`${tag}-r${n++}`);
      const vids = (id: string) => [
        asVertexId(`${id}-a`),
        asVertexId(`${id}-b`),
        asVertexId(`${id}-c`),
      ];
      for (const plan of plans) {
        const tId = rid();
        rings.push(createTerritoryRing(tId, vids(tId)));
        if (plan.hole) {
          const hId = rid();
          rings.push(createHoleRing(hId, vids(hId), tId));
          if (plan.enclave) {
            const eId = rid();
            rings.push(createTerritoryRing(eId, vids(eId), hId));
          }
        }
      }
      return createShape(rings);
    });
}

export function richSnapshotArb(idTag: string): fc.Arbitrary<AnchorSnapshot> {
  return fc
    .tuple(
      ringForestArb(idTag),
      fc.integer({ min: -90, max: 90 }),
      fc.integer({ min: -180, max: 180 }),
    )
    .map(([shape, lat, lon]) => {
      const attrs = createBasicAttributes(`name-${idTag}`, lat, lon);
      const color = createColorInfo(true, '#102030', '#405060', '#708090');
      const leafId = asFeatureId(`${idTag}-leaf`);
      const aggId = asFeatureId(`${idTag}-agg`);
      const leaf = createLeafFeature(leafId, attrs, color, shape, { parentId: aggId });
      const agg = createAggregateFeature(aggId, attrs, color);
      // One vertex per ring-vertex id so every ring reference resolves.
      const verts = shape.rings.flatMap((r) =>
        r.vertexIds.map((vid, i) =>
          createVertex(vid, createCoordinate((lon + i) % 180, (lat + i) % 90)),
        ),
      );
      return createAnchorSnapshot([leaf, agg], createVertexStore(verts));
    });
}

export function richAnchorSeriesArb(): fc.Arbitrary<AnchorSeries> {
  return fc
    .uniqueArray(fc.integer({ min: -300, max: 300 }), {
      minLength: 1,
      maxLength: 5,
    })
    .chain((years) => {
      const sorted = [...years].sort((a, b) => a - b);
      return fc
        .tuple(...sorted.map((y) => richSnapshotArb(`y${y}`)))
        .map((snaps) => {
          const entries: AnchorEntry[] = sorted.map((y, i) => {
            const anchor = createAnchor(asAnchorId(`a-${y}`), snaps[i]!);
            return createAnchorEntry(anchor, timePointYear(y), null);
          });
          return normalizeSeries(entries, cal);
        });
    });
}

// --- rich-snapshot invariant checks ----------------------------------------

export function expectRingHierarchyValid(s: AnchorSeries): void {
  for (const e of s.entries) {
    for (const f of e.anchor.snapshot.features) {
      if (f.kind !== 'leaf') continue;
      const shape = f.shape;
      const res = validateAlternation(shape);
      if (!res.valid) {
        throw new Error(
          `ring alternation violated in leaf ${f.id}: ${JSON.stringify(res.violations)}`,
        );
      }
      const ringIds = new Set(shape.rings.map((r) => r.id));
      for (const r of shape.rings) {
        if (r.parentRingId !== undefined) {
          expect(ringIds.has(r.parentRingId)).toBe(true);
          expect(r.parentRingId).not.toBe(r.id);
        }
      }
    }
  }
}

export function expectAggregateForestValid(s: AnchorSeries): void {
  for (const e of s.entries) {
    const features = e.anchor.snapshot.features;
    const featureIds = new Set<string>(features.map((f) => f.id));
    for (const f of features) {
      if (f.parentId !== undefined) {
        expect(featureIds.has(f.parentId)).toBe(true);
        expect(f.parentId).not.toBe(f.id);
      }
    }
  }
}

// --- full-fidelity save / load (rings + vertices) ----------------

/**
 * 地物の全体（輪・親の輪・親）を保存→JSON→読込でそのまま往復させる。輪が欠落したり
 * 親へのつながりが切れたりすれば、構造の不一致として現れる。
 */
export function expectRichSaveLoadIdentity(s: AnchorSeries): void {
  const toPlain = (series: AnchorSeries) =>
    series.entries.map((e) => ({
      anchorId: e.anchor.id,
      start: e.start,
      end: e.end,
      features: e.anchor.snapshot.features,
      vertices: [...e.anchor.snapshot.vertices.byId.entries()].map(
        ([id, v]) => ({ id, lon: v.coordinate.lon, lat: v.coordinate.lat }),
      ),
    }));
  const plain = toPlain(s);
  const reloaded = JSON.parse(JSON.stringify(plain)) as typeof plain;
  // 再正規化しない（保存した形をそのまま再現する）。
  const rebuilt: AnchorSeries = {
    entries: reloaded.map((pe) => {
      const verts = pe.vertices.map((pv) =>
        createVertex(asVertexId(pv.id), createCoordinate(pv.lon, pv.lat)),
      );
      const snapshot = createAnchorSnapshot(
        pe.features as readonly Feature[],
        createVertexStore(verts),
      );
      return createAnchorEntry(
        createAnchor(asAnchorId(pe.anchorId), snapshot),
        pe.start,
        pe.end,
      );
    }),
  };
  expect(toPlain(rebuilt)).toEqual(plain);
  expectRingHierarchyValid(rebuilt);
  expectAggregateForestValid(rebuilt);
}

export function assertRichStepInvariants(s: AnchorSeries): void {
  expectAllInvariants(s);
  expectNoBadNumbers(s);
  expectRingHierarchyValid(s);
  expectAggregateForestValid(s);
  expectSelectionValid(s);
  expectRichSaveLoadIdentity(s);
}

/** rich な系列への編集。pastEdit では rich なスナップショットを入れるので、
 * 入った錨も rich な形を保つ。 */
export function applyRichEdit(s: AnchorSeries, op: EditOp): AnchorSeries | undefined {
  const idAt = (i: number) => s.entries[i % s.entries.length]!.anchor.id;
  let next: AnchorSeries | undefined;
  if (op.kind === 'changeStart') {
    const r = changeStart(s, idAt(op.target), timePointYear(op.year), cal);
    next = r.ok ? r.series : undefined;
  } else if (op.kind === 'setEnd') {
    const r = setEnd(
      s,
      idAt(op.target),
      op.end === null ? null : timePointYear(op.end),
      cal,
    );
    next = r.ok ? r.series : undefined;
  } else if (op.kind === 'delete') {
    const r = deleteAnchor(s, idAt(op.target), cal);
    next = r.ok ? r.series : undefined;
  } else {
    const tag = `pe${op.seed}`;
    const leafId = asFeatureId(`${tag}-leaf`);
    const aggId = asFeatureId(`${tag}-agg`);
    const attrs = createBasicAttributes(tag, op.seed % 90, op.seed % 180);
    const color = createColorInfo(true, '#111', '#222', '#333');
    const tRid = asRingId(`${tag}-t`);
    const hRid = asRingId(`${tag}-h`);
    const tV = [asVertexId(`${tag}-ta`), asVertexId(`${tag}-tb`), asVertexId(`${tag}-tc`)];
    const hV = [asVertexId(`${tag}-ha`), asVertexId(`${tag}-hb`), asVertexId(`${tag}-hc`)];
    const shape = createShape([
      createTerritoryRing(tRid, tV),
      createHoleRing(hRid, hV, tRid),
    ]);
    const leaf = createLeafFeature(leafId, attrs, color, shape, { parentId: aggId });
    const agg = createAggregateFeature(aggId, attrs, color);
    const verts = [...tV, ...hV].map((vid, i) =>
      createVertex(vid, createCoordinate((op.seed + i) % 180, (op.seed + i) % 90)),
    );
    const snap = createAnchorSnapshot([leaf, agg], createVertexStore(verts));
    next = applyPastEdit(
      s,
      timePointYear(op.year),
      () => createAnchor(asAnchorId(`${tag}-anchor`), snap),
      cal, 'userEdit',
    );
  }
  if (next === undefined) return undefined;
  if (JSON.stringify(viewSeries(next)) === JSON.stringify(viewSeries(s))) {
    return undefined;
  }
  return next;
}

// seed 24001: 年・年月・年月日の混ざった時刻で錨の開始と終了を作る。年だけの時刻はその年の1月1
// 日として比較されるため、同じ年の中で順序が付く場合や、隣を1日だけ越える場合が作れない。日単位の
// 比較で順序・重複・はみ出しの短縮を確認する。錨の開始以外への resolveAt と、undo 後の新しい編集で
// redo が破棄されること（FR-74）も確認する。

export const SEED_24001 = fcSeed(24001);
export const NUM_RUNS_24001 = 500;

/**
 * 暦上有効な時刻だけを作る。年は狭い範囲（-30..30）にして同じ年に錨が入りやすくし、日は 1..28
 * にして、どの月でも（2月でも）有効になるようにする。
 */
export const mixedTimePointArb: fc.Arbitrary<TimePoint> = fc.oneof(
  fc.record({ year: fc.integer({ min: -30, max: 30 }) }).map((r) => timePointYear(r.year)),
  fc
    .record({
      year: fc.integer({ min: -30, max: 30 }),
      month: fc.integer({ min: 1, max: 12 }),
    })
    .map((r) => timePointYearMonth(r.year, r.month)),
  fc
    .record({
      year: fc.integer({ min: -30, max: 30 }),
      month: fc.integer({ min: 1, max: 12 }),
      day: fc.integer({ min: 1, max: 28 }),
    })
    .map((r) => timePointYearMonthDay(r.year, r.month, r.day)),
);

/**
 * 開始の粒度が混ざった系列。重ならない時刻を日単位の比較で並べ、一部には次の開始と同じ終了を
 * 付ける。最後に normalizeSeries を通すので、同じ年が重なっても正しくなる。
 */
export function mixedAnchorSeriesArb(): fc.Arbitrary<AnchorSeries> {
  return fc
    .uniqueArray(mixedTimePointArb, {
      minLength: 1,
      maxLength: 6,
      comparator: (a, b) => compareMixedForUnique(a, b),
    })
    .chain((points) => {
      const sorted = [...points].sort((a, b) => compareTP(a, b));
      const endChoice = fc.array(fc.boolean(), {
        minLength: sorted.length,
        maxLength: sorted.length,
      });
      return endChoice.map((wantEnd) => {
        const entries: AnchorEntry[] = sorted.map((start, i) => {
          const anchor = makeAnchor(i + 1, `-mx${i}`);
          const next = sorted[i + 1];
          // 終了は次の開始と同じにする（INV-2 の境界）。次が無い錨は開いたまま。
          const end = wantEnd[i] && next !== undefined ? next : null;
          return createAnchorEntry(anchor, start, end);
        });
        return normalizeSeries(entries, cal);
      });
    });
}

/** 生成した時刻の重複除去用。暦の上で同じ日になる時刻を除かないと、
 * normalizeSeries で潰れて系列が縮む。 */
export function compareMixedForUnique(a: TimePoint, b: TimePoint): boolean {
  return compareTP(a, b) === 0;
}

export function compareTP(a: TimePoint, b: TimePoint): number {
  return compare(a, b, cal);
}

export const probeTimeArb: fc.Arbitrary<TimePoint> = mixedTimePointArb;

/**
 * 任意の探査時刻に対する resolveAt の結果は、absent か、実在する錨への present のどちらかである。
 * present の場合、区間は探査時刻を含み（開始は含み、終了は含まない）、開始が探査時刻以下で最も
 * 大きい錨でなければならない。
 */
export function expectProbeSelectionValid(s: AnchorSeries, probe: TimePoint): void {
  const ids = new Set(s.entries.map((e) => e.anchor.id));
  const r = resolveAt(s, probe, cal);
  if (r.kind === 'present') {
    expect(ids.has(r.entry.anchor.id)).toBe(true);
    expect(compare(r.entry.start, probe, cal)).toBeLessThanOrEqual(0);
    if (r.entry.end !== null) {
      expect(compare(probe, r.entry.end, cal)).toBeLessThan(0);
    }
    for (const e of s.entries) {
      if (compare(e.start, probe, cal) <= 0) {
        expect(compare(e.start, r.entry.start, cal)).toBeLessThanOrEqual(0);
      }
    }
  }
}

export type MixedEditOp =
  | { readonly kind: 'changeStart'; readonly target: number; readonly start: TimePoint }
  | { readonly kind: 'setEnd'; readonly target: number; readonly end: TimePoint | null }
  | { readonly kind: 'delete'; readonly target: number }
  | { readonly kind: 'pastEdit'; readonly at: TimePoint; readonly seed: number };

export const mixedEditOpArb: fc.Arbitrary<MixedEditOp> = fc.oneof(
  fc.record({
    kind: fc.constant('changeStart' as const),
    target: fc.nat(),
    start: mixedTimePointArb,
  }),
  fc.record({
    kind: fc.constant('setEnd' as const),
    target: fc.nat(),
    end: fc.option(mixedTimePointArb, { nil: null }),
  }),
  fc.record({ kind: fc.constant('delete' as const), target: fc.nat() }),
  fc.record({
    kind: fc.constant('pastEdit' as const),
    at: mixedTimePointArb,
    seed: fc.integer({ min: 0, max: 100000 }),
  }),
);

export function applyMixedEdit(s: AnchorSeries, op: MixedEditOp): AnchorSeries | undefined {
  const idAt = (i: number) => s.entries[i % s.entries.length]!.anchor.id;
  let next: AnchorSeries | undefined;
  if (op.kind === 'changeStart') {
    const r = changeStart(s, idAt(op.target), op.start, cal);
    next = r.ok ? r.series : undefined;
  } else if (op.kind === 'setEnd') {
    const r = setEnd(s, idAt(op.target), op.end, cal);
    next = r.ok ? r.series : undefined;
  } else if (op.kind === 'delete') {
    const r = deleteAnchor(s, idAt(op.target), cal);
    next = r.ok ? r.series : undefined;
  } else {
    next = applyPastEdit(s, op.at, () => makeAnchor(op.seed, `-mpe-${op.seed}`), cal, 'userEdit');
  }
  if (next === undefined) return undefined;
  if (JSON.stringify(viewSeries(next)) === JSON.stringify(viewSeries(s))) {
    return undefined;
  }
  return next;
}

export interface MixedAction {
  readonly t: 'edit' | 'undo' | 'redo';
  readonly op?: MixedEditOp;
}

export const mixedActionArb: fc.Arbitrary<MixedAction> = fc.oneof(
  mixedEditOpArb.map((op) => ({ t: 'edit' as const, op })),
  fc.constant({ t: 'undo' as const }),
  fc.constant({ t: 'redo' as const }),
);

// seed 24003: applyPastEdit の置き換え側を実行させるため、既にある錨の開始ちょうどを指定する。
// 指定しないと、広い範囲から引いた年が既存の開始と重なることはまず無く、置き換え側（個数・開始・
// 終了を変えず中身だけ替える処理）が通らない。冪等性・削除後の再出現なし・削除の
// 順序によらないことも、ここで確認する。

export const SEED_24003 = fcSeed(24003);
export const NUM_RUNS_24003 = 500;

export function seriesViewEqual(a: AnchorSeries, b: AnchorSeries): boolean {
  return JSON.stringify(viewSeries(a)) === JSON.stringify(viewSeries(b));
}

/** The serialized snapshot of one entry (features + vertices), for "only the
 * snapshot changed" comparisons that ignore start/end. */
export function entrySnapshotView(e: AnchorEntry): unknown {
  return {
    features: e.anchor.snapshot.features,
    vertices: [...e.anchor.snapshot.vertices.byId.values()].map((v) => ({
      id: v.id,
      lon: v.coordinate.lon,
      lat: v.coordinate.lat,
    })),
  };
}

// seed 24004: 2つの系列を1つの履歴に載せる。実物では文書全体が1つの状態値として1本の undo/redo
// スタックを通る（FR-73）ため、片方だけでは、共有した構造の取り違えや複合状態の片側だけの復元は
// 検出できない。入れた錨を消すと元に戻ること、undo/redo だけの往復で記録した状態の列の同じ位置に
// 戻ること、withLimit を広げてから縮めても redo スタックが残ることも確認する。

export const SEED_24004 = fcSeed(24004);
export const NUM_RUNS_24004 = 500;

// --- multi-feature (pair) history state -------------------------------------
//
// 履歴の状態は独立な2系列の組。組全体の前後を1つのコマンドに包むので、undo/redo は
// 両半分をそのまま戻さなければならない。

export interface SeriesPair {
  readonly a: AnchorSeries;
  readonly b: AnchorSeries;
}

export function makePairCommand(
  label: string,
  before: SeriesPair,
  after: SeriesPair,
): Command<SeriesPair> {
  const result = createCommandResult({});
  const toAfter = (): CommandOutcome<SeriesPair> => ({ state: after, result });
  const toBefore = (): CommandOutcome<SeriesPair> => ({ state: before, result });
  return { label, execute: toAfter, undo: toBefore, redo: toAfter };
}

export function viewPair(p: SeriesPair): unknown {
  return { a: viewSeries(p.a), b: viewSeries(p.b) };
}

export function assertPairInvariants(p: SeriesPair): void {
  assertStepInvariants(p.a);
  assertStepInvariants(p.b);
}

export interface PairAction {
  readonly t: 'edit' | 'undo' | 'redo';
  readonly which?: 'a' | 'b';
  readonly op?: EditOp;
}

export const pairActionArb: fc.Arbitrary<PairAction> = fc.oneof(
  fc.record({
    t: fc.constant('edit' as const),
    which: fc.constantFrom('a' as const, 'b' as const),
    op: editOpArb,
  }),
  fc.constant({ t: 'undo' as const }),
  fc.constant({ t: 'redo' as const }),
);

// seed 34002: 粒度の混ざった編集を、小さい上限で切り捨てる履歴に通し、参照モデルと突き合わせる。
// 粒度の混ざった編集だけ、あるいは切り捨てだけでは、切り捨てられた undo 単位が年未満の開始・終了の
// 変更を持っていた場合の不具合を検出できない。複合コマンドの分岐（FR-73/FR-74）と、changeStart を3
// 回たどって戻すことも確認する。戻す前提は、途中で隣が壊れていないこと。

export const SEED_34002 = fcSeed(34002);
export const NUM_RUNS_34002 = 700;

export type MixedBoundedAction =
  | { readonly t: 'edit'; readonly op: MixedEditOp }
  | { readonly t: 'undo' }
  | { readonly t: 'redo' }
  | { readonly t: 'setLimit'; readonly limit: number };

export const mixedBoundedActionArb: fc.Arbitrary<MixedBoundedAction> = fc.oneof(
  mixedEditOpArb.map((op) => ({ t: 'edit' as const, op })),
  mixedEditOpArb.map((op) => ({ t: 'edit' as const, op })),
  fc.constant({ t: 'undo' as const }),
  fc.constant({ t: 'undo' as const }), // weight drain ops higher to churn stacks
  fc.constant({ t: 'redo' as const }),
  fc.constant({ t: 'redo' as const }),
  fc.record({ t: fc.constant('setLimit' as const), limit: fc.integer({ min: 1, max: 6 }) }),
);

// seed 34003: fc.commands による状態を持つコマンド列で、rich なスナップショットを小さい上限（1..3）
// の履歴に通し、参照モデルと突き合わせる。fc.array を使った手動の列生成と違い、依存し合うコマンド
// 列を縮小できる。切り捨てで輪・子・親へのつながりが落ちれば、モデルとの食い違いと構造の検査の
// 両方に現れる。錨の開始以外への探査も毎回確認する。複合コマンド（FR-73/FR-94）はモデルでは1
// ステップとして扱う。

export const SEED_34003 = fcSeed(34003);
export const NUM_RUNS_34003 = 500;

export interface RichSut {
  history: History<AnchorSeries>;
}

// fc.commands mutates a model object in-place; we keep the reference Model and a
// fixed probe time inside it so commands can reconcile against both.
export interface RichModelState {
  model: Model;
  readonly probe: TimePoint;
}

export type RichFcCommand = fc.Command<RichModelState, RichSut>;

export function reconcile(m: RichModelState, sut: RichSut): void {
  expectHistoryMatchesModel(sut.history, m.model);
  assertRichStepInvariants(sut.history.state);
  expectProbeSelectionValid(sut.history.state, m.probe);
}

export class RichEditCommand implements RichFcCommand {
  constructor(private readonly op: EditOp) {}
  check(): boolean {
    return true; // an edit is always attempted; a no-op simply pushes nothing.
  }
  run(m: RichModelState, sut: RichSut): void {
    const before = sut.history.state;
    const after = applyRichEdit(before, this.op);
    if (after === undefined) {
      reconcile(m, sut);
      return;
    }
    sut.history = execute(
      sut.history,
      makeSeriesCommand(this.op.kind, before, after),
    ).history;
    m.model = modelExecute(m.model, viewSeries(before), viewSeries(after));
    reconcile(m, sut);
  }
  toString(): string {
    return `richEdit(${JSON.stringify(this.op)})`;
  }
}

export class RichCompositeCommand implements RichFcCommand {
  constructor(private readonly ops: readonly EditOp[]) {}
  check(): boolean {
    return true;
  }
  run(m: RichModelState, sut: RichSut): void {
    const subCommands: Command<AnchorSeries>[] = [];
    let cursor = sut.history.state;
    const before = cursor;
    for (const op of this.ops) {
      const after = applyRichEdit(cursor, op);
      if (after === undefined) continue;
      subCommands.push(makeSeriesCommand(op.kind, cursor, after));
      cursor = after;
    }
    if (subCommands.length === 0) {
      reconcile(m, sut);
      return;
    }
    const postChain = cursor;
    const composite = createCompositeCommand('bughunt/rich-edit-chain', subCommands);
    sut.history = execute(sut.history, composite).history;
    // A composite is exactly ONE model step: before -> post-chain.
    m.model = modelExecute(m.model, viewSeries(before), viewSeries(postChain));
    expect(viewSeries(sut.history.state)).toEqual(viewSeries(postChain));
    reconcile(m, sut);
  }
  toString(): string {
    return `richComposite(${this.ops.length} ops)`;
  }
}

export class UndoCommand implements RichFcCommand {
  check(): boolean {
    return true; // undo on an empty stack is a defined no-op.
  }
  run(m: RichModelState, sut: RichSut): void {
    sut.history = undo(sut.history).history;
    m.model = modelUndo(m.model);
    reconcile(m, sut);
  }
  toString(): string {
    return 'undo';
  }
}

export class RedoCommand implements RichFcCommand {
  check(): boolean {
    return true; // redo on an empty stack is a defined no-op.
  }
  run(m: RichModelState, sut: RichSut): void {
    sut.history = redo(sut.history).history;
    m.model = modelRedo(m.model);
    reconcile(m, sut);
  }
  toString(): string {
    return 'redo';
  }
}

export class SetLimitCommand implements RichFcCommand {
  constructor(private readonly limit: number) {}
  check(): boolean {
    return true;
  }
  run(m: RichModelState, sut: RichSut): void {
    sut.history = withLimit(sut.history, this.limit);
    m.model = modelWithLimit(m.model, this.limit);
    reconcile(m, sut);
  }
  toString(): string {
    return `setLimit(${this.limit})`;
  }
}

export const richCommandsArb: fc.Arbitrary<Iterable<RichFcCommand>> = fc.commands(
  [
    editOpArb.map((op): RichFcCommand => new RichEditCommand(op)),
    editOpArb.map((op): RichFcCommand => new RichEditCommand(op)),
    fc
      .array(editOpArb, { minLength: 1, maxLength: 4 })
      .map((ops): RichFcCommand => new RichCompositeCommand(ops)),
    fc.constant(new UndoCommand() as RichFcCommand),
    fc.constant(new UndoCommand() as RichFcCommand), // weight undo to drain stacks
    fc.constant(new RedoCommand() as RichFcCommand),
    fc.constant(new RedoCommand() as RichFcCommand),
    fc
      .integer({ min: 1, max: 4 })
      .map((n): RichFcCommand => new SetLimitCommand(n)),
  ],
  { maxCommands: 40 },
);

// seed 34004: fc.commands で、粒度の混ざった編集を小さい上限（1..3）の履歴に通し、参照モデルと突き
// 合わせる。状態を持つコマンド列・粒度の混在・切り捨て・モデルの4つがそろうのはここだけである。錨の
// 開始以外への探査も、切り捨てのある履歴で毎回確認する。終了を付けて外す往復と、削除後の
// 再出現なしも、粒度の混ざった時刻で確認する。

export const SEED_34004 = fcSeed(34004);
export const NUM_RUNS_34004 = 600;

export interface MixedSut {
  history: History<AnchorSeries>;
}

export interface MixedModelState {
  model: Model;
  readonly probe: TimePoint;
}

export type MixedFcCommand = fc.Command<MixedModelState, MixedSut>;

export function reconcileMixed(m: MixedModelState, sut: MixedSut): void {
  expectHistoryMatchesModel(sut.history, m.model);
  assertStepInvariants(sut.history.state);
  expectProbeSelectionValid(sut.history.state, m.probe);
}

export class MixedEditCommand implements MixedFcCommand {
  constructor(private readonly op: MixedEditOp) {}
  check(): boolean {
    return true;
  }
  run(m: MixedModelState, sut: MixedSut): void {
    const before = sut.history.state;
    const after = applyMixedEdit(before, this.op);
    if (after === undefined) {
      reconcileMixed(m, sut);
      return;
    }
    sut.history = execute(
      sut.history,
      makeSeriesCommand(this.op.kind, before, after),
    ).history;
    m.model = modelExecute(m.model, viewSeries(before), viewSeries(after));
    reconcileMixed(m, sut);
  }
  toString(): string {
    return `mixedEdit(${JSON.stringify(this.op)})`;
  }
}

export class MixedCompositeCommand implements MixedFcCommand {
  constructor(private readonly ops: readonly MixedEditOp[]) {}
  check(): boolean {
    return true;
  }
  run(m: MixedModelState, sut: MixedSut): void {
    const subCommands: Command<AnchorSeries>[] = [];
    let cursor = sut.history.state;
    const before = cursor;
    for (const op of this.ops) {
      const after = applyMixedEdit(cursor, op);
      if (after === undefined) continue;
      subCommands.push(makeSeriesCommand(op.kind, cursor, after));
      cursor = after;
    }
    if (subCommands.length === 0) {
      reconcileMixed(m, sut);
      return;
    }
    const postChain = cursor;
    const composite = createCompositeCommand('bughunt/mixed-edit-chain', subCommands);
    sut.history = execute(sut.history, composite).history;
    m.model = modelExecute(m.model, viewSeries(before), viewSeries(postChain));
    expect(viewSeries(sut.history.state)).toEqual(viewSeries(postChain));
    reconcileMixed(m, sut);
  }
  toString(): string {
    return `mixedComposite(${this.ops.length} ops)`;
  }
}

export class MixedUndoCommand implements MixedFcCommand {
  check(): boolean {
    return true;
  }
  run(m: MixedModelState, sut: MixedSut): void {
    sut.history = undo(sut.history).history;
    m.model = modelUndo(m.model);
    reconcileMixed(m, sut);
  }
  toString(): string {
    return 'undo';
  }
}

export class MixedRedoCommand implements MixedFcCommand {
  check(): boolean {
    return true;
  }
  run(m: MixedModelState, sut: MixedSut): void {
    sut.history = redo(sut.history).history;
    m.model = modelRedo(m.model);
    reconcileMixed(m, sut);
  }
  toString(): string {
    return 'redo';
  }
}

export class MixedSetLimitCommand implements MixedFcCommand {
  constructor(private readonly limit: number) {}
  check(): boolean {
    return true;
  }
  run(m: MixedModelState, sut: MixedSut): void {
    sut.history = withLimit(sut.history, this.limit);
    m.model = modelWithLimit(m.model, this.limit);
    reconcileMixed(m, sut);
  }
  toString(): string {
    return `setLimit(${this.limit})`;
  }
}

export const mixedCommandsArb: fc.Arbitrary<Iterable<MixedFcCommand>> = fc.commands(
  [
    mixedEditOpArb.map((op): MixedFcCommand => new MixedEditCommand(op)),
    mixedEditOpArb.map((op): MixedFcCommand => new MixedEditCommand(op)),
    fc
      .array(mixedEditOpArb, { minLength: 1, maxLength: 4 })
      .map((ops): MixedFcCommand => new MixedCompositeCommand(ops)),
    fc.constant(new MixedUndoCommand() as MixedFcCommand),
    fc.constant(new MixedUndoCommand() as MixedFcCommand), // weight drain ops higher
    fc.constant(new MixedRedoCommand() as MixedFcCommand),
    fc.constant(new MixedRedoCommand() as MixedFcCommand),
    fc.integer({ min: 1, max: 4 }).map((n): MixedFcCommand => new MixedSetLimitCommand(n)),
  ],
  { maxCommands: 44 },
);

// seed 44001: rich なスナップショットと粒度の混ざった編集を、fc.commands で小さい上限の履歴に通す。
// rich だけ、あるいは粒度の混在だけでは、年未満の開始を持つ錨で輪や子が落ちる不具合を検出できない。
// 保存→読込の照合を途中に挟み、その前後でも編集と undo/redo が続くことを確認する。changeStart の
// 往復も、隣が壊れていない場合に限って確認する。

export const SEED_44001 = fcSeed(44001);
export const NUM_RUNS_44001 = 600;

export function richMixedAnchorSeriesArb(): fc.Arbitrary<AnchorSeries> {
  return fc
    .uniqueArray(mixedTimePointArb, {
      minLength: 1,
      maxLength: 5,
      comparator: (a, b) => compareMixedForUnique(a, b),
    })
    .chain((points) => {
      const sorted = [...points].sort((a, b) => compareTP(a, b));
      return fc
        .tuple(...sorted.map((_, i) => richSnapshotArb(`rm${i}`)))
        .map((snaps) => {
          const entries: AnchorEntry[] = sorted.map((start, i) => {
            const anchor = createAnchor(asAnchorId(`a-rm${i}`), snaps[i]!);
            return createAnchorEntry(anchor, start, null);
          });
          return normalizeSeries(entries, cal);
        });
    });
}

export function applyRichMixedEdit(s: AnchorSeries, op: MixedEditOp): AnchorSeries | undefined {
  const idAt = (i: number) => s.entries[i % s.entries.length]!.anchor.id;
  let next: AnchorSeries | undefined;
  if (op.kind === 'changeStart') {
    const r = changeStart(s, idAt(op.target), op.start, cal);
    next = r.ok ? r.series : undefined;
  } else if (op.kind === 'setEnd') {
    const r = setEnd(s, idAt(op.target), op.end, cal);
    next = r.ok ? r.series : undefined;
  } else if (op.kind === 'delete') {
    const r = deleteAnchor(s, idAt(op.target), cal);
    next = r.ok ? r.series : undefined;
  } else {
    const tag = `rmpe${op.seed}`;
    const leafId = asFeatureId(`${tag}-leaf`);
    const aggId = asFeatureId(`${tag}-agg`);
    const attrs = createBasicAttributes(tag, op.seed % 90, op.seed % 180);
    const color = createColorInfo(true, '#0a0b0c', '#1a1b1c', '#2a2b2c');
    const tRid = asRingId(`${tag}-t`);
    const hRid = asRingId(`${tag}-h`);
    const tV = [asVertexId(`${tag}-ta`), asVertexId(`${tag}-tb`), asVertexId(`${tag}-tc`)];
    const hV = [asVertexId(`${tag}-ha`), asVertexId(`${tag}-hb`), asVertexId(`${tag}-hc`)];
    const shape = createShape([
      createTerritoryRing(tRid, tV),
      createHoleRing(hRid, hV, tRid),
    ]);
    const leaf = createLeafFeature(leafId, attrs, color, shape, { parentId: aggId });
    const agg = createAggregateFeature(aggId, attrs, color);
    const verts = [...tV, ...hV].map((vid, i) =>
      createVertex(vid, createCoordinate((op.seed + i) % 180, (op.seed + i) % 90)),
    );
    const snap = createAnchorSnapshot([leaf, agg], createVertexStore(verts));
    next = applyPastEdit(
      s,
      op.at,
      () => createAnchor(asAnchorId(`${tag}-anchor`), snap),
      cal, 'userEdit',
    );
  }
  if (next === undefined) return undefined;
  if (JSON.stringify(viewSeries(next)) === JSON.stringify(viewSeries(s))) {
    return undefined;
  }
  return next;
}

/** rich な系列全体を再正規化せずに保存→JSON→読込する。輪・親の輪・子・親・頂点まで
 * そのまま戻らなければならない。 */
export function checkpointReload(s: AnchorSeries): AnchorSeries {
  const toPlain = (series: AnchorSeries) =>
    series.entries.map((e) => ({
      anchorId: e.anchor.id,
      start: e.start,
      end: e.end,
      features: e.anchor.snapshot.features,
      vertices: [...e.anchor.snapshot.vertices.byId.entries()].map(([id, v]) => ({
        id,
        lon: v.coordinate.lon,
        lat: v.coordinate.lat,
      })),
    }));
  const reloaded = JSON.parse(JSON.stringify(toPlain(s))) as ReturnType<typeof toPlain>;
  return {
    entries: reloaded.map((pe) => {
      const verts = pe.vertices.map((pv) =>
        createVertex(asVertexId(pv.id), createCoordinate(pv.lon, pv.lat)),
      );
      const snapshot = createAnchorSnapshot(
        pe.features as readonly Feature[],
        createVertexStore(verts),
      );
      return createAnchorEntry(
        createAnchor(asAnchorId(pe.anchorId), snapshot),
        pe.start,
        pe.end,
      );
    }),
  };
}

// --- the stateful "real" system: bounded rich+mixed history -----------------

export interface RichMixedSut {
  history: History<AnchorSeries>;
}

export interface RichMixedModelState {
  model: Model;
  readonly probe: TimePoint;
}

export type RichMixedFcCommand = fc.Command<RichMixedModelState, RichMixedSut>;

export function reconcileRichMixed(m: RichMixedModelState, sut: RichMixedSut): void {
  expectHistoryMatchesModel(sut.history, m.model);
  assertRichStepInvariants(sut.history.state);
  expectProbeSelectionValid(sut.history.state, m.probe);
}

export class RichMixedEditCommand implements RichMixedFcCommand {
  constructor(private readonly op: MixedEditOp) {}
  check(): boolean {
    return true;
  }
  run(m: RichMixedModelState, sut: RichMixedSut): void {
    const before = sut.history.state;
    const after = applyRichMixedEdit(before, this.op);
    if (after === undefined) {
      reconcileRichMixed(m, sut);
      return;
    }
    sut.history = execute(
      sut.history,
      makeSeriesCommand(this.op.kind, before, after),
    ).history;
    m.model = modelExecute(m.model, viewSeries(before), viewSeries(after));
    reconcileRichMixed(m, sut);
  }
  toString(): string {
    return `richMixedEdit(${JSON.stringify(this.op)})`;
  }
}

export class RichMixedCompositeCommand implements RichMixedFcCommand {
  constructor(private readonly ops: readonly MixedEditOp[]) {}
  check(): boolean {
    return true;
  }
  run(m: RichMixedModelState, sut: RichMixedSut): void {
    const subCommands: Command<AnchorSeries>[] = [];
    let cursor = sut.history.state;
    const before = cursor;
    for (const op of this.ops) {
      const after = applyRichMixedEdit(cursor, op);
      if (after === undefined) continue;
      subCommands.push(makeSeriesCommand(op.kind, cursor, after));
      cursor = after;
    }
    if (subCommands.length === 0) {
      reconcileRichMixed(m, sut);
      return;
    }
    const postChain = cursor;
    const composite = createCompositeCommand('bughunt/rich-mixed-edit-chain', subCommands);
    sut.history = execute(sut.history, composite).history;
    m.model = modelExecute(m.model, viewSeries(before), viewSeries(postChain));
    expect(viewSeries(sut.history.state)).toEqual(viewSeries(postChain));
    reconcileRichMixed(m, sut);
  }
  toString(): string {
    return `richMixedComposite(${this.ops.length} ops)`;
  }
}

export class CheckpointCommand implements RichMixedFcCommand {
  check(): boolean {
    return true;
  }
  run(m: RichMixedModelState, sut: RichMixedSut): void {
    const before = sut.history.state;
    const reloaded = checkpointReload(before);
    // 保存→読込の照合だけ行い、編集コマンドは実行しない。
    expect(viewSeries(reloaded)).toEqual(viewSeries(before));
    reconcileRichMixed(m, sut);
  }
  toString(): string {
    return 'checkpoint';
  }
}

export class RichMixedUndoCommand implements RichMixedFcCommand {
  check(): boolean {
    return true;
  }
  run(m: RichMixedModelState, sut: RichMixedSut): void {
    sut.history = undo(sut.history).history;
    m.model = modelUndo(m.model);
    reconcileRichMixed(m, sut);
  }
  toString(): string {
    return 'undo';
  }
}

export class RichMixedRedoCommand implements RichMixedFcCommand {
  check(): boolean {
    return true;
  }
  run(m: RichMixedModelState, sut: RichMixedSut): void {
    sut.history = redo(sut.history).history;
    m.model = modelRedo(m.model);
    reconcileRichMixed(m, sut);
  }
  toString(): string {
    return 'redo';
  }
}

export class RichMixedSetLimitCommand implements RichMixedFcCommand {
  constructor(private readonly limit: number) {}
  check(): boolean {
    return true;
  }
  run(m: RichMixedModelState, sut: RichMixedSut): void {
    sut.history = withLimit(sut.history, this.limit);
    m.model = modelWithLimit(m.model, this.limit);
    reconcileRichMixed(m, sut);
  }
  toString(): string {
    return `setLimit(${this.limit})`;
  }
}

export const richMixedCommandsArb: fc.Arbitrary<Iterable<RichMixedFcCommand>> = fc.commands(
  [
    mixedEditOpArb.map((op): RichMixedFcCommand => new RichMixedEditCommand(op)),
    mixedEditOpArb.map((op): RichMixedFcCommand => new RichMixedEditCommand(op)),
    fc
      .array(mixedEditOpArb, { minLength: 1, maxLength: 4 })
      .map((ops): RichMixedFcCommand => new RichMixedCompositeCommand(ops)),
    fc.constant(new CheckpointCommand() as RichMixedFcCommand),
    fc.constant(new RichMixedUndoCommand() as RichMixedFcCommand),
    fc.constant(new RichMixedUndoCommand() as RichMixedFcCommand), // weight drains
    fc.constant(new RichMixedRedoCommand() as RichMixedFcCommand),
    fc.constant(new RichMixedRedoCommand() as RichMixedFcCommand),
    fc.integer({ min: 1, max: 4 }).map((n): RichMixedFcCommand => new RichMixedSetLimitCommand(n)),
  ],
  { maxCommands: 44 },
);

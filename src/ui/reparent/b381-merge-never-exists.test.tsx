// B381: 結合によって後の年の下位領域を失った国に、以前から空だった錨だけを残さない。
// 途中だけ空の錨は現行の所属変更では作らなくなった（B271）が、ほかの年には存在する国の
// 記録としては正しく開ける。真正の読み込み・結合の板・取り消し・保存も同じ App で通す。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import { applyAffiliationProposal, toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { applyMergeProposal } from '../../domain/editing/apply-merge-proposal';
import { FEATURE_KIND } from '../../domain/feature';
import { existingSliceAt, existenceIndexOf, existenceIntervals, sliceVertexStore } from '../../domain/hierarchy/existence';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { propertyInherit } from '../../domain/merge/decision';
import { buildMergeProposal, MERGE_STATUS, toMergeEditProposal } from '../../domain/merge/proposal';
import { neverExistingRecords } from '../../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../../domain/persistence/fixtures';
import { checkConsistency, manifestToProject, PARSE_OUTCOME, parseManifest, projectsEqual, serialize, type DomainProject } from '../../domain/persistence/index';
import { collectRawIds, effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';

import { createLiveAffiliationBinding, createLiveMergeBinding } from '../consistency-binding';
import { loadedResponse, mountApp } from '../fixtures-app-bench';
import { COMMAND_ID } from '../shell/commands';
import type { SessionStore } from '../state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('../state/store', async (importActual) => {
  const actual = await importActual<typeof import('../state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const Y = timePointYear;
const day = (d: number): TimePoint => timePointYearMonthDay(1100, 10, d);

/** 隣り合う六つの面を A B C / D E F の順に並べる。 */
function grid(): DomainProject {
  const tiles: ReturnType<typeof leafTile>[] = [];
  for (const [i, id] of [...'ABCDEF'].entries()) {
    tiles.push(leafTile(id, (i % 3) * 10, i < 3 ? 10 : 0, 10, 10, undefined, tiles));
  }
  return {
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    histories: tiles.map((t) => history(String(t.feature.id), [{ year: 0, features: [t.feature], vertices: t.vertices }])),
  };
}

function ports() {
  let n = 0;
  const next = (prefix: string): string => `${prefix}-${String((n += 1))}`;
  return {
    nextFeatureId: () => fid(next('merge-new-f')),
    nextVertexId: () => asVertexId(next('new-v')),
    nextRingId: () => asRingId(next('new-r')),
  };
}

function worldAt(root: DomainProject, at: TimePoint, live: boolean) {
  if (!live) return effectiveStateAt(root, at, CAL);
  const slice = existingSliceAt(root.histories, at, CAL);
  return { features: slice.features, store: sliceVertexStore(slice) };
}

function move(root: DomainProject, at: TimePoint, targets: readonly string[], decision: ParentDecision, live: boolean): DomainProject {
  const { features, store } = worldAt(root, at, live);
  const built = buildAffiliationProposalForTargets(features, targets.map(fid), decision, {
    idState: createIdGeneratorState(0, 1000),
    now: () => 1,
    vertexStore: store,
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error('所属変更の提案が断られた');
  const edit = toAffiliationEditProposal(built.proposal, at);
  if (!live) return applyAffiliationProposal(root, edit, CAL);
  const result = createLiveAffiliationBinding({ getRoot: () => root, ...ports() }).startProcess(edit);
  expect(result.status).toBe(PROCESS_STATUS.Committed);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error('所属変更が確定しなかった');
  return result.state;
}

/** 現状.md の B381 の残りの手の列。どの手も整合性を壊さない。 */
function prepare(live: boolean) {
  let root = grid();
  root = move(root, day(18), ['E'], parentExisting(fid('B')), live);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  root = move(root, day(17), ['A', 'E'], parentCreate({ name: 'N' }, parentNone), live);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  const n = root.histories.find((h) =>
    h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.attributes.name === 'N')),
  )!.featureId;
  root = move(root, day(19), ['D'], parentExisting(n), live);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  root = move(root, day(17), ['A'], parentExisting(fid('F')), live);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  return { root, n };
}

function merge(root: DomainProject, live: boolean): DomainProject {
  const at = Y(500);
  const { features, store } = worldAt(root, at, live);
  const ids = ports();
  const built = buildMergeProposal({
    features,
    vertices: store,
    targetIds: [fid('D'), fid('E')],
    parentDecision: parentExisting(fid('F')),
    propertyDecision: propertyInherit(fid('D')),
    ids,
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error('結合の提案が断られた');
  const proposal = toMergeEditProposal(built.proposal, at);
  if (!live) return applyMergeProposal(root, proposal, CAL);
  const result = createLiveMergeBinding({ getRoot: () => root, ...ids }).startProcess(proposal);
  expect(result.status).toBe(PROCESS_STATUS.Committed);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error('結合が確定しなかった');
  return result.state;
}

/** 17日にE、19日以降にDを束ねるNの、18〜19日だけ子の居ない錨。以前の B381 の形。 */
function withGapShell(root: DomainProject, n: FeatureId): DomainProject {
  const h = root.histories.find((history) => history.featureId === n)!;
  const self = h.series.entries[0]!.anchor.snapshot.features[0]!;
  if (self.kind !== FEATURE_KIND.Aggregate) throw new Error('集約地物でない');
  const shell = createAnchorEntry(
    createAnchor(asAnchorId('N-empty-18'), createAnchorSnapshot([{ ...self, childIds: [] }], createVertexStore([]))),
    day(18),
    day(19),
  );
  return {
    ...root,
    histories: root.histories.map((history) =>
      history === h ? { ...h, series: { entries: [h.series.entries[0]!, shell, ...h.series.entries.slice(1)] } } : history,
    ),
  };
}

function reopened(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('保存形式の読み込みが失敗した');
  const after = manifestToProject(parsed.manifest);
  expect(projectsEqual(root, after)).toBe(true);
  return after;
}

function expectGone(root: DomainProject, n: FeatureId): void {
  expect(root.histories.some((h) => h.featureId === n)).toBe(false);
  expect(neverExistingRecords(root.histories, CAL).map((r) => r.featureId)).not.toContain(n);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
}

describe('B381 結合の後、どの年にも存在しない上位領域を残さない', () => {
  it.each([false, true])('B271後は元の手の列で18日の空の錨が生まれない（確定の束ね %s）', (live) => {
    const { root, n } = prepare(live);
    expect(root.histories.find((h) => h.featureId === n)?.series.entries.map((e) => e.start)).toEqual([day(17), day(19)]);
    expectGone(merge(root, live), n);
  });

  it.each([false, true])('途中だけ空の錨を持つ正しく開ける記録から結合できる（確定の束ね %s）', (live) => {
    const { root, n } = prepare(live);
    const before = reopened(withGapShell(root, n));
    expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
    const after = merge(before, live);
    expectGone(after, n);
    expectGone(reopened(after), n);
  });

  it('Appで真正の読み込み、結合の板、Undo/Redo、保存し直して開くまで通す', async () => {
    const { root, n } = prepare(true);
    const saved: ReturnType<typeof serialize>[] = [];
    const app = await mountApp(
      () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
      withGapShell(root, n),
      (bench) => {
        const capture = async ({ manifest }: Parameters<typeof bench.api.save>[0]) => {
          saved.push(manifest);
          return { ok: true, path: '/tmp/bench.gimoza' } as const;
        };
        Object.assign(bench.api, { save: capture, saveAs: capture });
      },
    );
    expect(app.has('repair-dialog')).toBe(false);
    await app.moveTo(500);
    await app.click('mode-view');
    const before = app.store.getState().domain;
    expect(before.histories.find((h) => h.featureId === n)?.series.entries).toHaveLength(3);
    await app.click('tool-edit.merge');
    await app.tap('merge-input-layer', 5, 5);
    await app.tap('merge-input-layer', 15, 5);
    expect(app.text('merge-target-count')).toBe('2');
    await app.click('merge-confirm');
    expect(app.has('merge-options-dialog')).toBe(true);
    await app.click('merge-parent-existing');
    const select = screen.getByTestId('merge-parent-existing-pick');
    act(() => { fireEvent.change(select, { target: { value: 'F' } }); });
    await app.flush();
    expect(select).toHaveValue('F');
    await app.click('merge-options-confirm');
    expect(app.has('merge-options-dialog')).toBe(false);
    const after = app.store.getState().domain;
    expect(after).not.toBe(before);
    expectGone(after, n);
    await app.key('z', { ctrlKey: true });
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    await app.key('y', { ctrlKey: true });
    expect(serialize(app.store.getState().domain)).toEqual(serialize(after));
    await app.click('menu-file');
    const saveItem = screen.getByTestId('menu-items-file').querySelector(`[data-command="${COMMAND_ID.FileSave}"]`);
    expect(saveItem).not.toBeNull();
    act(() => { fireEvent.click(saveItem!); });
    await app.flush();
    await waitFor(() => expect(app.has('overwrite-confirm') || app.has('pre-save-dialog') || saved.length > 0).toBe(true));
    expect(app.has('pre-save-dialog')).toBe(false);
    if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
    await waitFor(() => expect(saved).toHaveLength(1));
    const manifest = saved[0]!;
    const parsed = parseManifest(JSON.parse(JSON.stringify(manifest)) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('保存した記録を組み立てられない');
    const written = manifestToProject(parsed.manifest);
    // 画面の表示設定は保存の直前に畳み込まれる。記録・形・設定はそれ以外同じ。
    expect(projectsEqual(written, { ...after, ...(written.uiSettings === undefined ? {} : { uiSettings: written.uiSettings }) })).toBe(true);
    app.api.next = async () => ({ ...loadedResponse(after), manifest });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await waitFor(() => expect(app.has('repair-dialog') || app.store.getState().domain !== after).toBe(true));
    expect(app.has('repair-dialog')).toBe(false);
    const loaded = app.store.getState().domain;
    expectGone(loaded, n);
    expect(projectsEqual(loaded, written)).toBe(true);
  });
});

describe('B381 結合の後始末はこれまでの形を守る', () => {
  it('時間的飛び地の後に戻る子が後の年に居る国は消さない（競合を解く前の記録）', () => {
    const { root, n } = prepare(false);
    // D・E は合体した 500 年より後の 501 年に一度終わり、次の歴史の錨（N の下へ入る日）から戻る。
    const base = withGapShell(root, n);
    const gapped: DomainProject = {
      ...base,
      histories: base.histories.map((h) =>
        h.featureId === fid('D') || h.featureId === fid('E')
          ? { ...h, series: { entries: h.series.entries.map((e, i) => (i === 0 ? { ...e, end: Y(501) } : e)) } }
          : h,
      ),
    };
    const after = merge(gapped, false);
    expect(after.histories.some((h) => h.featureId === n)).toBe(true);
    expect(existenceIntervals(existenceIndexOf(after.histories, CAL), n)).toHaveLength(2);
    expect(neverExistingRecords(after.histories, CAL).map((r) => r.featureId)).not.toContain(n);
  });

  it('後の年に結合の対象でない下位領域が残るなら、国を消さない', () => {
    const { root, n } = prepare(true);
    const base = withGapShell(root, n);
    const z = leafTile('Z', 100, 40, 5, 5, String(n));
    const zHistory = {
      featureId: fid('Z'),
      series: {
        entries: [createAnchorEntry(
          createAnchor(asAnchorId('Z-later'), createAnchorSnapshot([z.feature], createVertexStore(z.vertices))),
          day(19), null,
        )],
      },
    };
    const histories = base.histories.map((h) => h.featureId !== n ? h : {
      ...h,
      series: {
        entries: h.series.entries.map((e) => e.start.granularity !== 'yearMonthDay' || e.start.day !== 19 ? e : ({
          ...e,
          anchor: {
            ...e.anchor,
            snapshot: createAnchorSnapshot(e.anchor.snapshot.features.map((feature) =>
              feature.kind === FEATURE_KIND.Aggregate
                ? { ...feature, childIds: [...feature.childIds, fid('Z')] }
                : feature,
            ), e.anchor.snapshot.vertices),
          },
        })),
      },
    });
    const input = { ...base, histories: [...histories, zHistory] };
    expect(checkConsistency(input, CAL).inconsistencies).toEqual([]);
    const after = merge(input, true);
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
    expect(existenceIntervals(existenceIndexOf(after.histories, CAL), n)).toEqual([{ start: day(19), end: null }]);
    expect(existingSliceAt(after.histories, day(19), CAL).features.find((f) => f.id === fid('Z'))?.parentId).toBe(n);
  });

  it('結合とは無関係の、前からどの年にも存在しない国の記録は消さない', () => {
    const { root, n } = prepare(false);
    const old = history('U', [{ year: 0, end: 100, features: [aggregate('U', [])], vertices: [] }]);
    const base = withGapShell(root, n);
    const input = { ...base, histories: [...base.histories, old] };
    expect(neverExistingRecords(input.histories, CAL).map((r) => r.featureId)).toEqual([fid('U')]);
    const after = merge(input, false);
    expect(after.histories.find((h) => h.featureId === fid('U'))).toBe(old);
    expect(neverExistingRecords(after.histories, CAL).map((r) => r.featureId)).toEqual([fid('U')]);
    expect(after.histories.some((h) => h.featureId === n)).toBe(false);
  });

  it('別の年に国を指していた普通の面は、参照だけを外して残す', () => {
    const { root, n } = prepare(false);
    const z = leafTile('Z', 100, 40, 5, 5, String(n));
    const ref = history('Z', [{ year: 0, end: 100, features: [z.feature], vertices: z.vertices }]);
    const base = withGapShell(root, n);
    const input = { ...base, histories: [...base.histories, ref] };
    expect(checkConsistency(input, CAL).inconsistencies).toEqual([]);
    expect(existingSliceAt(input.histories, Y(50), CAL).features.map((f) => f.id)).toContain(fid('Z'));
    const after = merge(input, true);
    expectGone(after, n);
    const visible = existingSliceAt(after.histories, Y(50), CAL).features.find((f) => f.id === fid('Z'));
    expect(visible?.parentId).toBeUndefined();
    expect(visible?.kind).toBe(FEATURE_KIND.Leaf);
    expect(visible).toEqual(leafTile('Z', 100, 40, 5, 5).feature);
  });

  it('国が存在しなかった年の直轄領の記録を、普通の面に変えてしまわない', () => {
    const { root, n } = prepare(false);
    const z = leafTile('Z', 100, 40, 5, 5);
    if (z.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
    const hidden = { ...z.feature, parentId: n, directDomain: true as const };
    const a = createAnchorEntry(
      createAnchor(asAnchorId('Z-hidden'), createAnchorSnapshot([hidden], createVertexStore(z.vertices))),
      day(16), day(17),
    );
    const b = createAnchorEntry(
      createAnchor(asAnchorId('Z-ordinary'), createAnchorSnapshot([z.feature], createVertexStore(z.vertices))),
      day(17), null,
    );
    const zHistory = { featureId: fid('Z'), series: { entries: [a, b] } };
    const base = withGapShell(root, n);
    const input = { ...base, histories: [...base.histories, zHistory] };
    expect(checkConsistency(input, CAL).inconsistencies).toEqual([]);
    expect(existingSliceAt(input.histories, day(16), CAL).features.map((f) => f.id)).not.toContain(fid('Z'));
    const after = merge(input, false);
    expect(after.histories.some((h) => h.featureId === n)).toBe(true);
    expect(after.histories.find((h) => h.featureId === fid('Z'))).toBe(zHistory);
    expect(existingSliceAt(after.histories, day(16), CAL).features.map((f) => f.id)).not.toContain(fid('Z'));
    expect(existingSliceAt(after.histories, day(19), CAL).features.map((f) => f.id)).toContain(fid('Z'));
  });
});

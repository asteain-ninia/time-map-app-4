// 分割・穴あけ・合体（結合）でできた地物の元の記録（B731。`domain/feature-origin.ts`）。画面と同じ束ねで確定し、右サイドバーに
// 出す文で確かめる。
//
//   npx vitest run src/ui/feature-origin.test.tsx

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { createBasicAttributes } from '../domain/attributes';
import { PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { DRILL_STATUS, toEditProposal as toDrillEdit } from '../domain/drill/index';
import type { LeafFeature } from '../domain/feature';
import { originEventsOf } from '../domain/feature-origin';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import {
  createClosedKnifeLine,
  createInheritanceChoiceAt,
  createOpenKnifeLine,
  prepareSplit,
  toEditProposal as toSplitEdit,
} from '../domain/knife/index';
import { checkConsistency } from '../domain/persistence/consistency';
import { PARSE_OUTCOME, type DomainProject, type FeatureHistory } from '../domain/persistence/index';
import { manifestToProject, projectsEqual, serialize } from '../domain/persistence/serialize';
import { collectRawIds } from '../domain/project-ids';
import { createVertexStore } from '../domain/vertex';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import { applyToEnd } from '../test-support/apply-to-end';

import { createLiveDrillBinding, createLiveKnifeBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createDeleteFeatureCommandForRoot } from './delete-feature-command';
import { openCommand } from './file-ops/file-commands';
import { UNSAVED_CHOICE } from './file-ops/unsaved-guard';
import { F, VanishApp, Y, calendar, preSave, project, reopen } from './fixtures-vanish-shape';
import { circle, face, N, oneYear, type LonLat } from './fixtures-world-circling';
import { featureByIdAt, verticesAt } from './live-lookup';
import { box, commitMerge, endAt, hist, merge, move, tryMerge } from './merge/fixtures-merge-result-series';
import { OriginRow } from './property/OriginRow';
import { ORIGIN_STRINGS } from './property/origin-strings';
import { originText } from './property/origin-text';
import { drillOnScreen, splitOnScreen } from '../test-support/screen-proposals';

const lines = (root: DomainProject, id: string): string[] => originEventsOf(root, F(id), calendar).map(originText);

type Committed = Extract<ProcessResult<DomainRoot>, { status: typeof PROCESS_STATUS.Committed }>;
function committed(result: ProcessResult<DomainRoot>): Committed {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
  return result;
}
/** 新しい地物の番号は `prefix`1・`prefix`2…。 */
function portsOf(root: DomainRoot, prefix: string) {
  let f = 0, n = 0;
  return {
    nextFeatureId: () => asFeatureId(`${prefix}${String((f += 1))}`),
    nextVertexId: () => asVertexId(`v-${prefix}-${String((n += 1))}`),
    nextRingId: () => asRingId(`r-${prefix}-${String((n += 1))}`),
    getRoot: () => root,
  };
}
const at = (points: readonly LonLat[]) => points.map(([lon, lat]) => createCoordinate(lon, lat));
const targetAt = (root: DomainRoot, id: string, year: number) => ({
  target: featureByIdAt(root, Y(year), F(id)) as LeafFeature,
  store: verticesAt(root, Y(year)),
});

/**
 * `id` を線で分割する。最初の片が元の地物のまま続き、残りが新しい地物になる。重なりは `keep` の側を残して解決する。
 */
function split(root: DomainRoot, id: string, year: number, points: readonly LonLat[], prefix: string, closed = false, keep = id) {
  const { target, store } = targetAt(root, id, year);
  const ids = portsOf(root, prefix);
  const proposal = splitOnScreen(root, Y(year), {
    target,
    store: store.byId,
    result: prepareSplit(target, store, (closed ? createClosedKnifeLine : createOpenKnifeLine)(at(points))).result!,
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: createBasicAttributes(prefix, 0, 9999), color: target.color },
    ids,
  });
  const edit = toSplitEdit(proposal, Y(year));
  const binding = createLiveKnifeBinding(ids);
  const first = binding.startProcess(edit);
  if (first.status !== PROCESS_STATUS.ConflictsPending) return { ...committed(first), conflicted: false };
  return {
    ...committed(applyToEnd(binding, edit)(first.conflicts.map(({ id: conflictId, a, b }) => ({
      conflictId,
      priorityFeatureId: F(keep),
      adjustFeatureId: a.featureId === F(keep) ? b.featureId : a.featureId,
    })))),
    conflicted: true,
  };
}
function drill(root: DomainRoot, id: string, year: number, region: readonly LonLat[], prefix: string): DomainRoot {
  const { target, store } = targetAt(root, id, year);
  const ids = portsOf(root, prefix);
  const drilled = drillOnScreen(root, {
    target, store, region: at(region), editBaseTime: Y(year),
    newProperties: { attributes: createBasicAttributes(prefix, 0, 9999), color: target.color }, ids,
  });
  if (drilled.status === DRILL_STATUS.Rejected) throw new Error(drilled.reason);
  return committed(createLiveDrillBinding(ids).startProcess(toDrillEdit(drilled.proposal, Y(year)))).state;
}
const removed = (root: DomainRoot, id: string): DomainRoot =>
  createDeleteFeatureCommandForRoot(root, F(id))!.execute(root).state;
/** `id` の全部の年の名前を変える。 */
const renamed = (root: DomainRoot, id: string, name: string, from = 0): DomainRoot => ({
  ...root,
  histories: root.histories.map((h): FeatureHistory => (h.featureId !== F(id) ? h : {
    ...h,
    series: { entries: h.series.entries.map((e) => (e.start.year < from ? e : { ...e, anchor: { ...e.anchor, snapshot: { ...e.anchor.snapshot,
      features: e.anchor.snapshot.features.map((f) => ({ ...f, attributes: { ...f.attributes, name } })) } } })) },
  })),
});

/** 四角の国。名前は番号と違うものにする（番号と同じ名前は「名前が無い」と読まれる）。 */
const country = (id: string, x: number) => box(id, x, 10, 0, '', `${id}国`);
const CUT: readonly LonLat[] = [[5, -5], [5, 15]];
const land = (...drawn: ReturnType<typeof country>[]): DomainRoot =>
  project(drawn.map((d) => hist(String(d.feature.id), [[1000, d]])));

describe('できた地物の元の記録', () => {
  it('分割: できた側と元の側の両方から読める', () => {
    const { state } = split(land(country('A', 0)), 'A', 1500, CUT, 'B');
    expect(lines(state, 'B1')).toEqual(['1500年に「A国」から分割']);
    expect(lines(state, 'A')).toEqual(['1500年に分割して「B」を作成']);
  });

  it('3 つ以上に分けた分割は、元の側も新しい 1 地物だけを記録する（B1336）', () => {
    const { state } = split(land(country('A', 0)), 'A', 1500, [[3, -5], [3, 15], [6, 15], [6, -5]], 'B');
    expect(lines(state, 'A')).toEqual(['1500年に分割して「B」を作成']);
    expect(lines(state, 'B1')).toEqual(['1500年に「A国」から分割']);
    expect(lines(state, 'B2')).toEqual([]);
    expect(state.origins).toHaveLength(1);
    expect(featureByIdAt(state, Y(1500), F('B2'))).toBeUndefined();
  });

  it('穴あけと合体（結合）', () => {
    const drilled = drill(land(country('A', 0), country('C', 10)), 'A', 1500, [[2, 2], [4, 2], [4, 4], [2, 4]], 'V');
    expect(lines(drilled, 'V1')).toEqual(['1500年に「A国」に穴をあけて作成']);
    expect(lines(drilled, 'A')).toEqual(['1500年に穴をあけて「V」を作成']);
    const merged = merge(drilled, 1600, ['A', 'C', 'V1']);
    expect(lines(merged, 'RES1')).toEqual(['1600年に「A国」、「C国」、「V」を結合']);
    expect(lines(merged, 'A')).toEqual(['1500年に穴をあけて「V」を作成', '1600年に結合して「RES」を作成']);
    expect(lines(merged, 'C')).toEqual(['1600年に結合して「RES」を作成']);
  });

  it('できた地物をさらに分けたときは、直接の元だけを読む', () => {
    const once = split(land(country('A', 0)), 'A', 1500, CUT, 'B').state;
    const twice = split(once, 'B1', 1700, [[-5, 5], [15, 5]], 'C').state;
    expect(lines(twice, 'C1')).toEqual(['1700年に「B」から分割']);
    expect(lines(twice, 'B1')).toEqual(['1500年に「A国」から分割', '1700年に分割して「C」を作成']);
    expect(lines(twice, 'A')).toEqual(['1500年に分割して「B」を作成']);
  });

  it('保存して開き直しても残る。できた地物をすべての年から削除すると、元の側の行も消える', () => {
    const { state } = split(land(country('A', 0)), 'A', 1500, CUT, 'B');
    const again = reopen(state);
    expect(projectsEqual(state, again)).toBe(true);
    expect(lines(again, 'B1')).toHaveLength(1);
    expect(lines(again, 'B1')).toEqual(lines(state, 'B1'));
    expect(lines(reopen(removed(state, 'B1')), 'A')).toEqual([]);
  });

  it('書いた .gimoza を画面の開く流れで開き、下位領域の記録を自動で移しても残る', async () => {
    const { state } = split(land(country('A', 0), country('C', 10)), 'A', 1500, CUT, 'B');
    // C の記録を A の歴史の錨の中へ置く。開くときに C の系列へ移される（自動の修復を通る）。
    const c = state.histories.find((h) => h.featureId === F('C'))!.series.entries[0]!.anchor.snapshot;
    const withC = (h: FeatureHistory): FeatureHistory => ({
      ...h,
      series: { entries: h.series.entries.map((e) => {
        const { features, vertices } = e.anchor.snapshot;
        const snapshot = {
          features: [...features, ...c.features],
          vertices: createVertexStore([...vertices.byId.values(), ...c.vertices.byId.values()]),
        };
        return { ...e, anchor: { ...e.anchor, snapshot } };
      }) },
    });
    const file: DomainProject = {
      ...state,
      histories: state.histories.filter((h) => h.featureId !== F('C')).map((h) => (h.featureId === F('A') ? withC(h) : h)),
    };
    const loaded = loadTmapBytes('x.gimoza', buildTmap({ manifest: serialize(file), baseMapImage: new Uint8Array([1]) }));
    if (!loaded.ok) throw new Error(loaded.reason);
    const opened = { ok: true, path: 'x.gimoza', parse: { outcome: PARSE_OUTCOME.Ok, manifest: loaded.manifest } } as const;
    const reflectProject = vi.fn();
    const reportOwnSeriesMoved = vi.fn();
    const unused = () => Promise.reject(new Error('使わない'));
    await openCommand({
      guard: { isDirty: () => false, promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Cancel), save: () => Promise.resolve(true), settleSaves: () => Promise.resolve() },
      save: unused, saveAs: unused, autoSave: unused, savePending: () => false,
      load: () => Promise.resolve(opened), loadDropped: unused, listBackups: unused, openBackup: unused, endBackupChoice: () => {},
      toProject: (parse) => manifestToProject(parse.manifest),
      checkConsistency, calendar, promptRepair: unused, reflectProject, notify: () => {}, reportOwnSeriesMoved,
    });
    expect(reportOwnSeriesMoved).toHaveBeenCalledOnce();
    const after = reflectProject.mock.calls[0]![0] as DomainProject;
    expect(lines(after, 'B1')).toEqual(['1500年に「A国」から分割']);
  });

  it('対象の 1 つから名前を引き継ぐ合体でも、できた地物は新しい番号で、合体した年から読む', () => {
    const { state } = committed(tryMerge(land(country('A', 0), country('C', 10)), 1500, ['A', 'C'], 'RES', undefined, 'A'));
    expect(state.origins).toEqual([expect.objectContaining({ featureId: F('RES1') })]);
    expect(lines(state, 'RES1')).toEqual(['1500年に「A国」と「C国」を結合']);
    expect(lines(state, 'A')).toEqual(['1500年に結合して「A国」を作成']);
  });

  it('元に戻すと消え、やり直すと戻る（分割・合体）', () => {
    const before = land(country('A', 0), country('C', 10));
    for (const { command, state } of [split(before, 'A', 1500, CUT, 'B'), commitMerge(before, 1500, ['A', 'C'])]) {
      expect(state.origins).toHaveLength(1);
      const undone = command.undo(state).state;
      expect(undone.origins).toBeUndefined();
      expect(projectsEqual(undone, before)).toBe(true);
      expect(command.redo(undone).state.origins).toEqual(state.origins);
    }
  });

  it('元の地物をすべての年から削除しても、確定した時点の名前で読め、保存もできる。番号は別の地物に使い回さない', () => {
    const { state } = split(land(country('A', 0)), 'A', 1500, CUT, 'B');
    const gone = reopen(removed(state, 'A'));
    expect(gone.histories.map((h) => String(h.featureId))).toEqual(['B1']);
    expect(lines(gone, 'B1')).toEqual(['1500年に「A国」から分割']);
    expect(preSave(gone)).toEqual([]);
    expect(collectRawIds(gone).has('A')).toBe(true);
  });

  it('元の地物の名前は、分けた年の記録から読む（後から直した名前は出し、より新しい年の改名は出さない）', () => {
    const { state } = split(land(country('A', 0)), 'A', 1500, CUT, 'B');
    expect(lines(renamed(state, 'A', '東国'), 'B1')).toEqual(['1500年に「東国」から分割']);
    expect(lines(renamed(state, 'A', '新しい名前', 1500), 'B1')).toEqual(['1500年に「A国」から分割']);
    expect(lines(renamed(state, 'A', ''), 'B1')).toEqual(['1500年に名前のない地物から分割']);
  });

  it('その年に始まった地物を結合して、どの年にも残らないときも、名前を読める', () => {
    const merged = merge(land(country('A', 0), country('C', 10)), 1000, ['A', 'C']);
    expect(merged.histories.map((h) => String(h.featureId))).toEqual(['RES1']);
    expect(lines(merged, 'RES1')).toEqual(['1000年に「A国」と「C国」を結合']);
  });

  it('できた地物の開始年を動かす・最初の錨を削除すると、読む年は開始年に付いて行く', () => {
    const app = new VanishApp(split(land(country('A', 0)), 'A', 1500, CUT, 'B').state);
    expect(app.changeStart('B1', 1500, 1600)).toBe('committed');
    expect(lines(app.root, 'B1')).toEqual(['1600年に「A国」から分割']);
    expect(lines(app.root, 'A')).toEqual(['1600年に分割して「B」を作成']);
    app.root = move(app.root, 'B1', 1800, [[[0, 0], [-2, 0]]]);
    expect(app.deleteAnchor('B1', 1600)).toBe('committed');
    expect(lines(app.root, 'B1')).toEqual(['1800年に「A国」から分割']);
  });

  it('重なりの解決を通った分割にも残る。読むだけで、元の地物の終了年は動かない', () => {
    // 1800 年の A は西の角が違うので、新しい片と重なる。
    const before = move(land(country('A', 0)), 'A', 1800, [[[0, 0], [-2, 0]]]);
    for (const keep of ['A', 'B1']) {
      const { state, conflicted } = split(before, 'A', 1500, CUT, 'B', false, keep);
      expect(conflicted).toBe(true);
      expect(lines(state, 'B1')).toEqual(['1500年に「A国」から分割']);
    }
    const ended = endAt(split(land(country('A', 0)), 'A', 1500, CUT, 'B').state, 'A', 1900);
    expect(ended.histories.find((h) => h.featureId === F('B1'))!.series.entries.map((e) => e.end)).toEqual([null]);
  });

  it('世界を一周する土地の分割・穴あけ・合体', () => {
    const cap = project([oneYear(face('A', circle(60, N)))]);
    const ISLAND: readonly LonLat[] = [[10, 65], [30, 65], [30, 75], [10, 75]];
    expect(lines(split(cap, 'A', 1500, ISLAND, 'B', true).state, 'B1')).toEqual(['1500年に「Aの名」から分割']);
    expect(lines(drill(cap, 'A', 1500, ISLAND, 'V'), 'V1')).toEqual(['1500年に「Aの名」に穴をあけて作成']);
    const whole = split(cap, 'A', 1500, ISLAND, 'B', true).state;
    expect(lines(merge(whole, 1600, ['A', 'B1']), 'RES1')).toEqual(['1600年に「Aの名」と「B」を結合']);
  });

  it('記録の並びによらず、年の古い順に読む', () => {
    const once = split(land(country('A', 0)), 'A', 1500, CUT, 'B').state;
    const twice = split(once, 'A', 1700, [[-5, 5], [15, 5]], 'D').state;
    const expected = ['1500年に分割して「B」を作成', '1700年に分割して「D」を作成'];
    expect(lines(twice, 'A')).toEqual(expected);
    expect(lines({ ...twice, origins: [...twice.origins!].reverse() }, 'A')).toEqual(expected);
  });
});

describe('右サイドバーの「分割・結合」の行', () => {
  it('無ければ行ごと出さず、4 行目からは畳む', () => {
    const { rerender } = render(<OriginRow lines={[]} />);
    expect(screen.queryByTestId('origin-row')).toBeNull();
    rerender(<OriginRow lines={['1', '2', '3']} />);
    expect(screen.queryByTestId('origin-more')).toBeNull();
    rerender(<OriginRow lines={['1', '2', '3', '4', '5']} />);
    const more = screen.getByTestId<HTMLDetailsElement>('origin-more');
    expect(more.open).toBe(false);
    fireEvent.click(screen.getByText(ORIGIN_STRINGS.more('2')));
    expect(screen.getAllByTestId('origin-line').map((l) => l.textContent)).toEqual(['1', '2', '3', '4', '5']);
  });
});

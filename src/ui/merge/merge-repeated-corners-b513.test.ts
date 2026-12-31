// B513: 別々の番号で接する角のうち一方だけが後の年に動く。画面と同じ合体の確定を繰り返す。
import { describe, expect, it } from 'vitest';

import { asFeatureId, asVertexId } from '../../domain/ids';
import { projectsEqual, type DomainProject } from '../../domain/persistence/index';
import { createLiveExistenceResolver } from '../live-existence';
import { TOOL_ID } from '../shell/tools';
import { EDIT_MODE } from '../state/session';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { box, commitMerge, endAt, hist, insertVertex, merge, move, problems, project, timeOf, vertexAt } from './fixtures-merge-result-series';

function storeAt(root: DomainProject, year: number) {
  const store: ReturnType<typeof createSessionStore<DomainProject>> = createSessionStore<DomainProject>({
    initialDomain: root,
    initial: { currentTime: timeOf(year), mode: EDIT_MODE.Edit, activeTool: TOOL_ID.EditVertex },
    existence: createLiveExistenceResolver(() => store.getState().domain),
    existenceForDomain: (domain) => createLiveExistenceResolver(() => domain),
  });
  return store;
}

describe('B513: 別の番号で接する面の合体を重ねる', () => {
  for (const [moving, to] of [['A', 9], ['B', 11]] as const) {
    for (const reverse of [false, true]) {
      for (const second of [1867, 1870, 1890]) {
        it(`${moving} の角が動く、主体の順を${reverse ? '逆にする' : '保つ'}、2 回目は ${String(second)} 年`, () => {
          const start = project([
            hist('A', [[1800, box('A', 0)], [1880, box('A', 0, 10, 0, '', 'A 改')]]),
            hist('B', [[1800, box('B', 10, 10, 0, 'b')]]),
            hist('K', [[1800, box('K', 20, 10, 0, 'b')]]),
            hist('J', [[1800, box('J', 30, 10, 0, 'b')]]),
          ]);
          expect(vertexAt(start, 'A', 1850, 10, 0)).not.toBe(vertexAt(start, 'B', 1850, 10, 0));
          const order = (a: string, b: string) => reverse ? [b, a] : [a, b];
          const before = move(start, moving, 1900, [[[10, 0], [to, 0]]]);
          // 動いた主体の後の錨は、元の角の番号をもう引かない。
          expect(vertexAt(before, moving, 1900, 10, 0)).toBeUndefined();
          expect(vertexAt(before, moving, 1900, to, 0)).toBeDefined();
          expect(vertexAt(before, moving === 'A' ? 'B' : 'A', 1900, 10, 0)).toBeDefined();

          const p = commitMerge(before, 1867, order('A', 'B'), 'P');
          const undoP = p.command.undo(p.state).state;
          expect(projectsEqual(undoP, before)).toBe(true);
          const redoP = p.command.redo(undoP).state;
          expect(projectsEqual(redoP, p.state)).toBe(true);
          const q = commitMerge(redoP, second, order('P1', 'K'), 'Q');
          const undoQ = q.command.undo(q.state).state;
          expect(projectsEqual(undoQ, p.state)).toBe(true);
          const redoQ = q.command.redo(undoQ).state;
          expect(projectsEqual(redoQ, q.state)).toBe(true);
          const r = commitMerge(redoQ, second + 1, order('Q1', 'J'), 'R');
          const undoR = r.command.undo(r.state).state;
          expect(projectsEqual(undoR, q.state)).toBe(true);
          const redoR = r.command.redo(undoR).state;
          expect(projectsEqual(redoR, r.state)).toBe(true);

          for (const [state, result, at] of [[redoP, 'P1', 1867], [redoQ, 'Q1', second], [redoR, 'R1', second + 1]] as const) {
            expect(vertexAt(state, result, at, 10, 0)).toBeDefined();
            const old = vertexAt(state, result, 1899, 10, 0);
            const stayed = vertexAt(state, result, 1900, 10, 0);
            const moved = vertexAt(state, result, 1900, to, 0);
            expect(old).toBeDefined();
            expect(stayed).toBeDefined();
            expect(moved).toBeDefined();
            expect(moved).not.toBe(stayed);
            expect(vertexAt(state, result, 1899, to, 0)).toBeUndefined();
            expect(problems(state)).toEqual([]);

            const store = storeAt(state, 1899);
            store.getState().replaceVertexSelection(asFeatureId(result), [asVertexId(old!)]);
            // 年だけ動かすと、動く側に選択を奪われない。逆向きの年移動でも戻る。
            store.getState().setCurrentTime(timeOf(1900), TIME_CHANGE_SOURCE.NumericJump);
            expect([...store.getState().selection.vertexIds]).toEqual([asVertexId(stayed!)]);
            store.getState().setCurrentTime(timeOf(1899), TIME_CHANGE_SOURCE.NumericJump);
            expect([...store.getState().selection.vertexIds]).toEqual([asVertexId(old!)]);
            expect(projectsEqual(store.getState().domain, state)).toBe(true);
          }
        });
      }
    }
  }
});

describe('B546: 番号の付け替えを変えるときに保つべき反対順の対照', () => {
  for (const who of ['A', 'B'] as const) {
    it(`${who} の角だけが動く形でも、B を先に結合したとき共有辺へ足した頂点が残る`, () => {
      const initial = project([
        hist('A', [[1800, box('A', 0)]]),
        hist('B', [[1800, box('B', 10, 10, 0, 'b')]]),
        hist('S', [[1800, box('S', 10, 10, -10, 'b')]]),
        hist('K', [[1800, box('K', 20, 10, 0, 'b')]]),
      ]);
      const moved = move(initial, who, 1900, [[[10, 0], [who === 'A' ? 9 : 11, 0]]]);
      const root = who === 'A' ? endAt(moved, 'A', 1890) : moved;
      const joined = merge(root, 1867, ['B', 'A'], 'P');
      const inserted = insertVertex(joined, 'B', 1850, [10, 0], [20, 0], [15, 0]);
      const same = vertexAt(inserted, 'B', 1850, 15, 0);
      expect(same).toBeDefined();
      expect(vertexAt(inserted, 'S', 1850, 15, 0)).toBe(same);
      const repeated = merge(inserted, 1870, ['P1', 'K'], 'Q');
      for (const year of [1867, 1870, 1889, 1890, 1900, 1950]) {
        expect(vertexAt(inserted, 'P1', year, 15, 0)).toBe(same);
        expect(vertexAt(inserted, 'S', year, 15, 0)).toBe(same);
        expect(vertexAt(repeated, year < 1870 ? 'P1' : 'Q1', year, 15, 0)).toBe(same);
        expect(vertexAt(repeated, 'S', year, 15, 0)).toBe(same);
      }
      expect(problems(repeated)).toEqual([]);
    });
  }
});

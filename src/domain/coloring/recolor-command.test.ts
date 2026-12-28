// U33 recolor-command adapter tests (FR-94 / U33 受け入れ基準1・6 / 教訓 5.6 / 5.20
// / 5.23): a structural change and its auto-recolor are ONE undo unit, the recolor
// fires by RESULT STATE (adjacency change) not call path, and undo reverts color
// AND structure atomically — 配色だけが別アンドゥ単位にならない.

import { describe, expect, it } from 'vitest';

import {
  type Command,
  type CommandOutcome,
  defineCommandKind,
  isCompositeCommand,
} from '../command/command';
import { createCommandResult } from '../command/result';
import {
  type ColorInfo,
  createColorInfo,
} from '../attributes';
import { asFeatureId, type FeatureId } from '../ids';

import { buildAdjacencyGraph } from './adjacency';
import { DEFAULT_BASE_COLORS, DEFAULT_PALETTE, createPalette } from './palette';
import {
  type AdjacencyTransition,
  type FeatureColorPort,
  type PaletteTransition,
  composeWithRecolor,
} from './recolor-command';

// --- a tiny concrete state to exercise the real composite/command machinery ---

interface TestState {
  // feature id (string) -> its color info + a structural marker.
  readonly colors: ReadonlyMap<string, ColorInfo>;
  readonly autoEnabled: ReadonlyMap<string, boolean>;
  /** A structural marker so we can prove the structural step also reverts. */
  readonly structureTag: string;
}

const port: FeatureColorPort<TestState> = {
  colorOf: (s, id) => s.colors.get(id as unknown as string) ?? null,
  withColor: (s, id, color) => {
    const colors = new Map(s.colors);
    colors.set(id as unknown as string, color);
    return { ...s, colors };
  },
  autoColorEnabledById: (s) => {
    const m = new Map<FeatureId, boolean>();
    for (const [k, v] of s.autoEnabled) m.set(asFeatureId(k), v);
    return m;
  },
};

const A = asFeatureId('A');
const B = asFeatureId('B');

/** No palette change between before/after (the common structural-commit case). */
const samePalette: PaletteTransition = { previous: DEFAULT_PALETTE, current: DEFAULT_PALETTE };

function manualColor(): ColorInfo {
  // auto-color ON but a clearly non-plan starting color, so a recolor changes it.
  return createColorInfo(true, '#000000', '#000000', '#000000');
}

function baselineState(): TestState {
  return {
    colors: new Map<string, ColorInfo>([
      ['A', manualColor()],
      ['B', manualColor()],
    ]),
    autoEnabled: new Map<string, boolean>([
      ['A', true],
      ['B', true],
    ]),
    structureTag: 'before',
  };
}

const STRUCT_KIND = defineCommandKind('test-structural');

/** A fake structural command that just flips the structure marker. */
function structuralCommand(): Command<TestState> {
  const apply = (s: TestState): CommandOutcome<TestState> => ({
    state: { ...s, structureTag: 'after' },
    result: createCommandResult({ survived: [A, B] }),
  });
  const revert = (s: TestState): CommandOutcome<TestState> => ({
    state: { ...s, structureTag: 'before' },
    result: createCommandResult({ survived: [A, B] }),
  });
  return { kind: STRUCT_KIND, label: '構造変更', execute: apply, redo: apply, undo: revert };
}

// A become-adjacent transition: before A,B isolated; after they share a boundary.
const adjacent: AdjacencyTransition = {
  previous: buildAdjacencyGraph([A, B], []),
  current: buildAdjacencyGraph([A, B], [{ a: A, b: B }]),
};

// An unchanged transition: same isolated graph before and after.
const unchanged: AdjacencyTransition = {
  previous: buildAdjacencyGraph([A, B], []),
  current: buildAdjacencyGraph([A, B], []),
};

describe('composeWithRecolor — single undo unit (FR-94 / AC6)', () => {
  it('wraps structure + recolor into one composite when adjacency changed', () => {
    const cmd = composeWithRecolor(
      structuralCommand(),
      baselineState(),
      adjacent,
      samePalette,
      port,
    );
    expect(isCompositeCommand(cmd)).toBe(true);
  });

  it('execute applies BOTH structure and the recolor; undo reverts BOTH atomically', () => {
    const base = baselineState();
    const cmd = composeWithRecolor(structuralCommand(), base, adjacent, samePalette, port);

    const afterExec = cmd.execute(base);
    // structure applied
    expect(afterExec.state.structureTag).toBe('after');
    // recolor applied: adjacent A,B must NOT share a fill color (four-color回避).
    const fillA = afterExec.state.colors.get('A')!.fillColor;
    const fillB = afterExec.state.colors.get('B')!.fillColor;
    expect(fillA).not.toBe(fillB);
    // and they changed from the manual starting color
    expect(fillA).not.toBe('#000000');

    // undo reverts color AND structure in the SAME unit (配色だけが別単位でない).
    const afterUndo = cmd.undo(afterExec.state);
    expect(afterUndo.state.structureTag).toBe('before');
    expect(afterUndo.state.colors.get('A')!.fillColor).toBe('#000000');
    expect(afterUndo.state.colors.get('B')!.fillColor).toBe('#000000');
  });

  it('redo re-applies the SAME colors (deterministic replay, 教訓 5.20)', () => {
    const base = baselineState();
    const cmd = composeWithRecolor(structuralCommand(), base, adjacent, samePalette, port);
    const exec = cmd.execute(base);
    const undo = cmd.undo(exec.state);
    const redo = cmd.redo(undo.state);
    expect(redo.state.structureTag).toBe('after');
    expect(redo.state.colors.get('A')!.fillColor).toBe(exec.state.colors.get('A')!.fillColor);
    expect(redo.state.colors.get('B')!.fillColor).toBe(exec.state.colors.get('B')!.fillColor);
  });

  it('B478: undo と redo は配色を伴う確定前後の根そのものを返し、通知も対称', () => {
    const base = baselineState();
    const structural = structuralCommand();
    const created = asFeatureId('created');
    const deleted = asFeatureId('deleted');
    const structuralForward = createCommandResult({created:[created],deleted:[deleted],survived:[A]});
    const structuralBackward = createCommandResult({created:[deleted],deleted:[created],survived:[A]});
    const withIdChanges: Command<TestState> = {
      ...structural,
      execute: (state) => ({state:structural.execute(state).state,result:structuralForward}),
      redo: (state) => ({state:structural.redo(state).state,result:structuralForward}),
      undo: (state) => ({state:structural.undo(state).state,result:structuralBackward}),
    };
    const cmd = composeWithRecolor(withIdChanges, base, adjacent, samePalette, port);
    const exec = cmd.execute(base);
    expect(isCompositeCommand(cmd)).toBe(true);
    expect(cmd.label).toBe(structural.label);
    expect(exec.result.created).toEqual(new Set([created]));
    expect(exec.result.deleted).toEqual(new Set([deleted]));
    expect(exec.result.survived).toEqual(new Set([A,B]));
    const undo = cmd.undo(exec.state);
    expect(undo.state).toBe(base);
    expect(undo.result.created).toEqual(exec.result.deleted);
    expect(undo.result.deleted).toEqual(exec.result.created);
    expect(undo.result.survived).toEqual(exec.result.survived);
    expect(undo.result.touched).toEqual(exec.result.touched);
    const redo = cmd.redo(undo.state);
    expect(redo.state).toBe(exec.state);
    expect(redo.result).toEqual(exec.result);
  });

  it('the composite touched set covers the recolored features (教訓 5.23)', () => {
    const base = baselineState();
    const cmd = composeWithRecolor(structuralCommand(), base, adjacent, samePalette, port);
    const exec = cmd.execute(base);
    expect(exec.result.touched.has(A)).toBe(true);
    expect(exec.result.touched.has(B)).toBe(true);
  });
});

describe('composeWithRecolor — result-state trigger (教訓 5.6 / 5.25)', () => {
  it('does NOT add a recolor unit when adjacency is unchanged', () => {
    const cmd = composeWithRecolor(
      structuralCommand(),
      baselineState(),
      unchanged,
      samePalette,
      port,
    );
    // No adjacency change → returned structural command unwrapped (no composite).
    expect(isCompositeCommand(cmd)).toBe(false);
  });

  it('an unchanged-adjacency command leaves colors untouched on execute', () => {
    const base = baselineState();
    const cmd = composeWithRecolor(structuralCommand(), base, unchanged, samePalette, port);
    const exec = cmd.execute(base);
    expect(exec.state.colors.get('A')!.fillColor).toBe('#000000');
    expect(exec.state.colors.get('B')!.fillColor).toBe('#000000');
  });

  it('does not recolor when no feature is an auto-color target', () => {
    const base: TestState = {
      ...baselineState(),
      autoEnabled: new Map<string, boolean>([
        ['A', false],
        ['B', false],
      ]),
    };
    const cmd = composeWithRecolor(structuralCommand(), base, adjacent, samePalette, port);
    // Adjacency changed but nothing is colorable → single structural unit.
    expect(isCompositeCommand(cmd)).toBe(false);
  });

  // 塗り直すかどうかは、確定前後の隣接関係だけで決まる（どの操作による変更かは見ない。教訓 5.6）。境界の
  // 成立は上の「wraps structure + recolor into one composite when adjacency changed」で検証している。
  describe('隣り合いが変われば、どの変わり方でも塗り直しを足す', () => {
    const C = asFeatureId('C');
    // 元の色はパレットに無い色にする（パレットの色だと「ぶつからない色は保つ」が働いて、塗り直す色が無くなる）。
    const threeFaces = (): TestState => ({
      colors: new Map<string, ColorInfo>([
        ['A', manualColor()],
        ['B', manualColor()],
        ['C', manualColor()],
      ]),
      autoEnabled: new Map<string, boolean>([
        ['A', true],
        ['B', true],
        ['C', true],
      ]),
      structureTag: 'before',
    });

    it.each<[string, AdjacencyTransition]>([
      [
        '共有境界の解消',
        { previous: buildAdjacencyGraph([A, B], [{ a: A, b: B }]), current: buildAdjacencyGraph([A, B], []) },
      ],
      [
        '分割（新しい面と、その面との境ができる）',
        { previous: buildAdjacencyGraph([A], []), current: buildAdjacencyGraph([A, B], [{ a: A, b: B }]) },
      ],
      [
        '結合（面が 1 つ減る）',
        {
          previous: buildAdjacencyGraph([A, B, C], [{ a: A, b: B }, { a: B, b: C }]),
          current: buildAdjacencyGraph([A, B], [{ a: A, b: B }]),
        },
      ],
    ])('%s', (_name, transition) => {
      const base = threeFaces();
      const cmd = composeWithRecolor(structuralCommand(), base, transition, samePalette, port);
      expect(isCompositeCommand(cmd)).toBe(true);
      // 取り消すと、色も構造も元に戻る（塗り直しだけが別の単位にならない）。
      const exec = cmd.execute(base);
      expect(exec.state.colors.get('A')!.fillColor).not.toBe('#000000');
      expect(cmd.undo(exec.state).state).toEqual(base);
    });

    it('隣り合いが同じなら、辺を渡す順が違っても塗り直しを足さない（頂点の移動・年の移動）', () => {
      const transition: AdjacencyTransition = {
        previous: buildAdjacencyGraph([A, B, C], [{ a: A, b: B }, { a: B, b: C }]),
        current: buildAdjacencyGraph([A, B, C], [{ a: B, b: C }, { a: A, b: B }]),
      };
      const structural = structuralCommand();
      expect(composeWithRecolor(structural, threeFaces(), transition, samePalette, port)).toBe(structural);
    });
  });
});

describe('composeWithRecolor — manual neighbour is a fixed-colour constraint (Codex HIGH #1)', () => {
  it('an auto feature avoids a MANUAL neighbour whose fill IS a palette colour', () => {
    // A=auto (first in id order → would greedily take index 0 = palette[0]); B is
    // MANUAL with fillColor === palette[0]. Without pinning, A and B would share
    // that colour despite being adjacent. With pinning, A skips it.
    const base: TestState = {
      colors: new Map<string, ColorInfo>([
        ['A', createColorInfo(true, '#000000', '#000000', '#000000')], // auto, non-plan start
        ['B', createColorInfo(false, DEFAULT_BASE_COLORS[0]!, DEFAULT_BASE_COLORS[0]!, '#000000')],
      ]),
      autoEnabled: new Map<string, boolean>([
        ['A', true],
        ['B', false], // manual: a fixed-colour pin, not recoloured
      ]),
      structureTag: 'before',
    };
    const cmd = composeWithRecolor(structuralCommand(), base, adjacent, samePalette, port);
    const exec = cmd.execute(base);
    const fillA = exec.state.colors.get('A')!.fillColor;
    expect(fillA).not.toBe(DEFAULT_BASE_COLORS[0]); // did NOT collide with manual B
    expect(fillA).toBe(DEFAULT_BASE_COLORS[1]); // took the next palette colour instead
    expect(exec.state.colors.get('B')!.fillColor).toBe(DEFAULT_BASE_COLORS[0]); // B untouched
  });
});

describe('composeWithRecolor — FR-100 type changes fire despite unchanged adjacency (Codex HIGH #2)', () => {
  const isolatedAB: AdjacencyTransition = {
    previous: buildAdjacencyGraph([A, B], []),
    current: buildAdjacencyGraph([A, B], []),
  };

  /** A structural command that toggles A's auto-color OFF→ON (geometry unchanged). */
  function enableAutoOnA(): Command<TestState> {
    const apply = (s: TestState): CommandOutcome<TestState> => ({
      state: {
        ...s,
        autoEnabled: new Map<string, boolean>([...s.autoEnabled, ['A', true]]),
        structureTag: 'after',
      },
      result: createCommandResult({ survived: [A] }),
    });
    const revert = (s: TestState): CommandOutcome<TestState> => ({
      state: {
        ...s,
        autoEnabled: new Map<string, boolean>([...s.autoEnabled, ['A', false]]),
        structureTag: 'before',
      },
      result: createCommandResult({ survived: [A] }),
    });
    return { kind: STRUCT_KIND, label: 'auto ON', execute: apply, redo: apply, undo: revert };
  }

  it('recolors on auto-color OFF→ON even when adjacency is unchanged (FR-100 即再配色)', () => {
    const base: TestState = {
      colors: new Map<string, ColorInfo>([['A', createColorInfo(false, '#000000', '#000000', '#000000')]]),
      autoEnabled: new Map<string, boolean>([['A', false]]),
      structureTag: 'before',
    };
    const single: AdjacencyTransition = {
      previous: buildAdjacencyGraph([A], []),
      current: buildAdjacencyGraph([A], []),
    };
    const cmd = composeWithRecolor(enableAutoOnA(), base, single, samePalette, port);
    expect(isCompositeCommand(cmd)).toBe(true); // OFF→ON fired a recolor
    const exec = cmd.execute(base);
    expect(exec.state.colors.get('A')!.autoColorEnabled).toBe(true);
    expect(exec.state.colors.get('A')!.fillColor).toBe(DEFAULT_BASE_COLORS[0]); // now auto-coloured
  });

  it('recolors on a palette change while ON even when adjacency is unchanged (FR-109)', () => {
    const base = baselineState(); // A,B auto ON at #000000, isolated
    const otherPalette = createPalette('ocean', ['#111111', '#222222', '#333333']);
    const palettes: PaletteTransition = { previous: DEFAULT_PALETTE, current: otherPalette };
    const cmd = composeWithRecolor(structuralCommand(), base, isolatedAB, palettes, port);
    expect(isCompositeCommand(cmd)).toBe(true); // palette change fired a recolor
    const exec = cmd.execute(base);
    // A,B isolated → both index 0 in the NEW palette → its first colour.
    expect(exec.state.colors.get('A')!.fillColor).toBe('#111111');
    expect(exec.state.colors.get('B')!.fillColor).toBe('#111111');
  });

  it('does NOT recolor a pure time-move (adjacency, targets, palette, pins all equal)', () => {
    const base = baselineState();
    const cmd = composeWithRecolor(structuralCommand(), base, isolatedAB, samePalette, port);
    expect(isCompositeCommand(cmd)).toBe(false); // nothing relevant changed (教訓 5.25)
  });
});

// バグ狩り 2026-11-08-4 の 1-6: 自動配色の面が並ぶ状態で 1 つを手動で塗ったり削除したりすると、
// 色がぶつかっていない面まで塗り直されていた（空いた色から順に詰め直していた）。FR-101「塗り直しは
// 共有境界の成立・解消、分割、結合のときだけ」を守りつつ、塗り直すときも **ぶつかる面だけ**
// 変更する。
describe('composeWithRecolor — 色がぶつかっていない面は塗り直さない（4 回目の 1-6）', () => {
  const IDS = ['A', 'B', 'C', 'D'].map((k) => asFeatureId(k));
  const [a, b, c, d] = IDS as [FeatureId, FeatureId, FeatureId, FeatureId];
  /** 四隅を共有する 4 つの面 = どれもどれとも隣り合う。 */
  const edges = [
    { a, b },
    { a, b: c },
    { a, b: d },
    { a: b, b: c },
    { a: b, b: d },
    { a: c, b: d },
  ];
  const full: AdjacencyTransition = {
    previous: buildAdjacencyGraph(IDS, edges),
    current: buildAdjacencyGraph(IDS, edges),
  };

  /** 描いた直後の姿: 4 面とも自動配色で、色は順に基準色の 0〜3 番。 */
  function fourAuto(): TestState {
    const colors = new Map<string, ColorInfo>();
    DEFAULT_BASE_COLORS.slice(0, 4).forEach((fill, i) => {
      colors.set(['A', 'B', 'C', 'D'][i]!, createColorInfo(true, fill, fill, '#000000'));
    });
    return {
      colors,
      autoEnabled: new Map([['A', true], ['B', true], ['C', true], ['D', true]]),
      structureTag: 'before',
    };
  }

  it('B を手で塗っても（B の新しい色はほかの面と同じでない）、A・C・D の色は変わらない', () => {
    const base = fourAuto();
    const paintB: Command<TestState> = {
      kind: STRUCT_KIND,
      label: '手で塗る',
      execute: (s) => ({
        state: {
          ...s,
          colors: new Map(s.colors).set('B', createColorInfo(false, '#123456', '#123456', '#000000')),
          autoEnabled: new Map(s.autoEnabled).set('B', false),
        },
        result: createCommandResult({ survived: [b] }),
      }),
      redo: (s) => paintB.execute(s),
      undo: () => ({ state: base, result: createCommandResult({ survived: [b] }) }),
    };
    const cmd = composeWithRecolor(paintB, base, full, samePalette, port);
    const after = cmd.execute(base).state;
    for (const id of ['A', 'C', 'D']) {
      expect(after.colors.get(id)!.fillColor, `${id} は触らない`).toBe(base.colors.get(id)!.fillColor);
    }
    expect(after.colors.get('B')!.fillColor).toBe('#123456');
  });

  it('B を手で塗った色が C の色と同じなら、ぶつかる C だけが変わる', () => {
    const base = fourAuto();
    const sameAsC = DEFAULT_BASE_COLORS[2]!;
    const paintB: Command<TestState> = {
      kind: STRUCT_KIND,
      label: '手で塗る',
      execute: (s) => ({
        state: {
          ...s,
          colors: new Map(s.colors).set('B', createColorInfo(false, sameAsC, sameAsC, '#000000')),
          autoEnabled: new Map(s.autoEnabled).set('B', false),
        },
        result: createCommandResult({ survived: [b] }),
      }),
      redo: (s) => paintB.execute(s),
      undo: () => ({ state: base, result: createCommandResult({ survived: [b] }) }),
    };
    const after = composeWithRecolor(paintB, base, full, samePalette, port).execute(base).state;
    expect(after.colors.get('A')!.fillColor).toBe(base.colors.get('A')!.fillColor);
    expect(after.colors.get('D')!.fillColor).toBe(base.colors.get('D')!.fillColor);
    expect(after.colors.get('C')!.fillColor).not.toBe(sameAsC); // ぶつかるので C だけ変える
  });

  it('B を消しても（隣り合いが減るだけ）、残った面の色は変わらない', () => {
    const base = fourAuto();
    const remove: Command<TestState> = {
      kind: STRUCT_KIND,
      label: '消す',
      execute: (s) => {
        const colors = new Map(s.colors);
        colors.delete('B');
        const autoEnabled = new Map(s.autoEnabled);
        autoEnabled.delete('B');
        return { state: { ...s, colors, autoEnabled }, result: createCommandResult({ survived: [a, c, d] }) };
      },
      redo: (s) => remove.execute(s),
      undo: () => ({ state: base, result: createCommandResult({ survived: [a, b, c, d] }) }),
    };
    const rest = [a, c, d];
    const transition: AdjacencyTransition = {
      previous: full.previous,
      current: buildAdjacencyGraph(rest, [{ a, b: c }, { a, b: d }, { a: c, b: d }]),
    };
    const after = composeWithRecolor(remove, base, transition, samePalette, port).execute(base).state;
    for (const id of ['A', 'C', 'D']) {
      expect(after.colors.get(id)!.fillColor, `${id} は触らない`).toBe(base.colors.get(id)!.fillColor);
    }
  });

  it('パレットが変わるときは、従来どおり全部を新しいパレットで塗り直す（FR-109）', () => {
    const base = fourAuto();
    const other = createPalette('ocean', ['#111111', '#222222', '#333333', '#444444']);
    const cmd = composeWithRecolor(structuralCommand(), base, full, { previous: DEFAULT_PALETTE, current: other }, port);
    const after = cmd.execute(base).state;
    expect(after.colors.get('A')!.fillColor).toBe('#111111');
    expect(after.colors.get('D')!.fillColor).toBe('#444444');
  });

  it('基準色を区切りの字でつなぐと同じになるだけの、別のパレットへ変えても、全部を新しいパレットで塗り直す', () => {
    const base = fourAuto();
    const [c0, c1, c2, c3] = DEFAULT_BASE_COLORS as [string, string, string, string];
    const previous = createPalette('ocean', [c0, `${c1},${c2}`, c3]);
    const current = createPalette('ocean', [`${c0},${c1}`, c2, c3]);
    const after = composeWithRecolor(structuralCommand(), base, full, { previous, current }, port).execute(base).state;
    const repainted = composeWithRecolor(structuralCommand(), base, full, { previous: DEFAULT_PALETTE, current }, port).execute(base).state;
    expect([...after.colors]).toEqual([...repainted.colors]);
  });

  it('テーマ名に改行と JSON の切れ端が入っていても、別のパレットへの変更を見落とさない（B177）', () => {
    const base = fourAuto();
    const previous = createPalette('ocean"\n["#111111"]', ['#222222', '#333333', '#444444', '#555555']);
    const current = createPalette('ocean', ['#111111', '#222222', '#333333', '#444444']);
    const after = composeWithRecolor(structuralCommand(), base, full, { previous, current }, port).execute(base).state;
    expect(after.colors.get('A')!.fillColor).toBe('#111111');
  });
});

describe('composeWithRecolor — まとめて書ける口はまとめて書く（4 回目のバグ狩りの 1-2）', () => {
  /** 1 件ずつの口と、同じ書き方をまとめて行う口。呼ばれた数を数える。 */
  function countingBatchPort(): {
    readonly port: FeatureColorPort<TestState>;
    readonly calls: { single: number; batch: number; written: number };
  } {
    const calls = { single: 0, batch: 0, written: 0 };
    const batchPort: FeatureColorPort<TestState> = {
      ...port,
      withColor: (s, id, c) => {
        calls.single += 1;
        return port.withColor(s, id, c);
      },
      withColors: (s, writes) => {
        calls.batch += 1;
        calls.written += writes.length;
        let next = s;
        for (const w of writes) next = port.withColor(next, w.id, w.color);
        return next;
      },
    };
    return { port: batchPort, calls };
  }

  it('組み立て時に1度だけまとめて書き、確定・取り消し・やり直しでは書き直さない', () => {
    const base = baselineState();
    const { port: batchPort, calls } = countingBatchPort();
    const cmd = composeWithRecolor(structuralCommand(), base, adjacent, samePalette, batchPort);
    calls.single = 0;
    const exec = cmd.execute(base);
    const undo = cmd.undo(exec.state);
    cmd.redo(undo.state);
    expect(calls.batch).toBe(1);
    expect(calls.written).toBe(2); // A・B の 2 件 × 1 回
    expect(calls.single).toBe(0);
  });

  it('まとめて書いた状態は、1 件ずつ書く口と同じ', () => {
    const base = baselineState();
    const { port: batchPort } = countingBatchPort();
    const viaBatch = composeWithRecolor(structuralCommand(), base, adjacent, samePalette, batchPort);
    const viaSingle = composeWithRecolor(structuralCommand(), base, adjacent, samePalette, port);
    const e1 = viaBatch.execute(base);
    const e2 = viaSingle.execute(base);
    expect(e1.state).toEqual(e2.state);
    expect(viaBatch.undo(e1.state).state).toEqual(viaSingle.undo(e2.state).state);
    expect(viaBatch.redo(e1.state).state).toEqual(viaSingle.redo(e2.state).state);
  });
});

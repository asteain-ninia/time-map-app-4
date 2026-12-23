// U33 recolor-binding tests (FR-100 / FR-101 / 教訓 5.6 / 5.20): the store/App-
// INDEPENDENT wiring that turns a committed structural Command<DomainRoot> into
// "structure + auto-recolor as ONE undo unit". Driven purely as a unit (no store,
// no App): the commit anchor time and roots are passed in.
//
// These fix the integration must-includes:
//   (palette)   paletteFromRoot reads uiSettings.project (NOT root.settings) with a
//               DEFAULT_PALETTE fallback when uiSettings is absent (critique HIGH).
//   (withColor) the port spreads {...root} so uiSettings/settings/baseMap survive a
//               recolor write, writes from the anchor time (T-1 untouched), and is a
//               safe no-op when the feature is not effective (not-found branch).
//   (short-cut) an all-manual project never builds an adjacency graph (spy = perf
//               gate); an unchanged-adjacency commit adds no recolor unit.
//   (determinism) same operation + same palette → identical colours; undo restores
//               the baseline; redo replays the same colours (no re-mint).

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, type AnchorSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo, type ColorInfo } from '../../domain/attributes';
import {
  isCompositeCommand,
  defineCommandKind,
  type Command,
} from '../../domain/command/command';
import { createCommandResult } from '../../domain/command/result';
import { composeWithRecolor, DEFAULT_BASE_COLORS, DEFAULT_PALETTE } from '../../domain/coloring';
import * as adjacencyModule from '../../domain/coloring/adjacency-from-features';
import {
  createLeafFeature,
  createAggregateFeature,
  withParentId,
  createLineFeature,
  type Feature,
  type LeafFeature,
} from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type {
  DomainProject,
  FeatureHistory,
  ProjectSettings,
  UiSettings,
} from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, type TimePoint } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type VertexStore } from '../../domain/vertex';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';

import { clearLiveLookupCache, featureByIdAt, featuresAt } from '../live-lookup';
import {
  domainRootColorPort,
  maybeComposeAutoRecolor,
  paletteFromRoot,
} from './recolor-binding';

const T = timePointYear(200);
const T_MINUS = timePointYear(100);
const calendar = getCalendar('gregorian');

const SETTINGS: ProjectSettings = {
  calendarId: 'gregorian',
  gridSpacingDeg: 10,
  snapDistancePx: 50,
  autoColorDefault: true,
};
const BASEMAP = {
  source: 's',
  meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
};

function uiSettingsWith(theme: string, palette: string[]): UiSettings {
  return {
    project: { ...DEFAULT_PROJECT_SETTINGS, defaultPaletteTheme: theme, customPalette: palette },
  };
}

function rootWith(histories: FeatureHistory[], uiSettings?: UiSettings): DomainProject {
  return uiSettings === undefined
    ? { histories, settings: SETTINGS, baseMap: BASEMAP }
    : { histories, settings: SETTINGS, baseMap: BASEMAP, uiSettings };
}

/** ColorInfo with fill == selected == `fill` so a recolor is observable on either. */
function color(auto: boolean, fill: string): ColorInfo {
  return createColorInfo(auto, fill, fill, '#0d0d0d');
}

function storeOf(vids: string[]): VertexStore {
  return createVertexStore(vids.map((v, i) => createVertex(asVertexId(v), { lon: i, lat: 0 })));
}

function leafFeature(id: string, vids: string[], c: ColorInfo): LeafFeature {
  const ring = createTerritoryRing(asRingId(`r-${id}`), vids.map((v) => asVertexId(v)));
  return createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 0), c, createShape([ring]));
}

/** One feature in its own single-anchor history at time `T`. */
function historyAt(feature: Feature, vids: string[], time: TimePoint = T): FeatureHistory {
  const anchor = createAnchor(
    asAnchorId(`${feature.id}@a`),
    createAnchorSnapshot([feature], storeOf(vids)),
  );
  return { featureId: feature.id, series: { entries: [createAnchorEntry(anchor, time, null)] } };
}

/** A whole-state-swap structural command (mirrors the live makeCommand shape). */
function swapCommand(baseline: DomainProject, finalState: DomainProject): Command<DomainProject> {
  const result = createCommandResult({ survived: [] });
  const swapTo = (state: DomainProject): { state: DomainProject; result: typeof result } => {
    void state;
    return { state: finalState, result };
  };
  return {
    kind: defineCommandKind('test-swap'),
    label: 'swap',
    execute: swapTo,
    redo: swapTo,
    undo: (state: DomainProject) => {
      void state;
      return { state: baseline, result };
    },
  };
}

function fillOf(root: DomainProject, id: string, time: TimePoint = T): string {
  return featureByIdAt(root, time, asFeatureId(id))!.color.fillColor;
}

beforeEach(() => {
  clearLiveLookupCache();
});

// ---------------------------------------------------------------------------
// paletteFromRoot — palette source (critique HIGH)
// ---------------------------------------------------------------------------

describe('paletteFromRoot — reads uiSettings.project, not root.settings (critique HIGH)', () => {
  it('falls back to DEFAULT_PALETTE when uiSettings is absent (new / pre-ui project)', () => {
    const root = rootWith([]);
    expect(paletteFromRoot(root)).toEqual(DEFAULT_PALETTE);
  });

  it('uses the uiSettings.project custom palette + theme when present', () => {
    const root = rootWith([], uiSettingsWith('ocean', ['#112244', '#334466']));
    const palette = paletteFromRoot(root);
    expect(palette.theme).toBe('ocean');
    expect(palette.baseColors).toEqual(['#112244', '#334466']);
  });

  it('falls back to the default base colours when the custom palette is empty', () => {
    const root = rootWith([], uiSettingsWith('ocean', []));
    const palette = paletteFromRoot(root);
    expect(palette.theme).toBe('ocean');
    expect(palette.baseColors).toEqual(DEFAULT_BASE_COLORS);
  });
});

// ---------------------------------------------------------------------------
// domainRootColorPort — the FeatureColorPort<DomainRoot> adapter
// ---------------------------------------------------------------------------

describe('domainRootColorPort — colorOf / autoColorEnabledById', () => {
  it('reads the feature colour effective at the anchor time', () => {
    const root = rootWith([historyAt(leafFeature('A', ['a1', 'a2', 'a3'], color(true, '#abcdef')), ['a1', 'a2', 'a3'])]);
    const port = domainRootColorPort(T, calendar);
    expect(port.colorOf(root, asFeatureId('A'))?.fillColor).toBe('#abcdef');
    expect(port.colorOf(root, asFeatureId('missing'))).toBeNull();
  });

  it('maps only LEAF features to their auto-color flag', () => {
    const leafOn = historyAt(leafFeature('A', ['a1', 'a2', 'a3'], color(true, '#111111')), ['a1', 'a2', 'a3']);
    const leafOff = historyAt(leafFeature('B', ['b1', 'b2', 'b3'], color(false, '#222222')), ['b1', 'b2', 'b3']);
    const line = historyAt(
      createLineFeature(asFeatureId('N'), createBasicAttributes('N', 0, 0), color(true, '#333333'), [
        asVertexId('n1'),
        asVertexId('n2'),
      ]),
      ['n1', 'n2'],
    );
    const root = rootWith([leafOn, leafOff, line]);
    const enabled = domainRootColorPort(T, calendar).autoColorEnabledById(root);
    expect(enabled.get(asFeatureId('A'))).toBe(true);
    expect(enabled.get(asFeatureId('B'))).toBe(false);
    expect(enabled.has(asFeatureId('N'))).toBe(false); // non-leaf excluded
  });
});

describe('domainRootColorPort.withColor — preserves the whole root (critique MED)', () => {
  it('keeps uiSettings / settings / baseMap and actually writes the colour at T', () => {
    const ui = uiSettingsWith('ocean', ['#112244']);
    const root = rootWith(
      [historyAt(leafFeature('A', ['a1', 'a2', 'a3'], color(true, '#000000')), ['a1', 'a2', 'a3'])],
      ui,
    );
    const next = domainRootColorPort(T, calendar).withColor(root, asFeatureId('A'), color(true, '#ff8800'));
    // uiSettings survives (would be silently dropped by a { histories, settings,
    // baseMap } literal — the precedent the critique warns about).
    expect(next.uiSettings).toBe(root.uiSettings);
    expect(next.settings).toBe(root.settings);
    expect(next.baseMap).toBe(root.baseMap);
    // and the colour is genuinely written at T.
    expect(fillOf(next, 'A')).toBe('#ff8800');
  });

  it('is a lossless no-op when the feature is not effective at T (not-found branch)', () => {
    const ui = uiSettingsWith('ocean', ['#112244']);
    const root = rootWith(
      [historyAt(leafFeature('A', ['a1', 'a2', 'a3'], color(true, '#000000')), ['a1', 'a2', 'a3'])],
      ui,
    );
    const next = domainRootColorPort(T, calendar).withColor(root, asFeatureId('ghost'), color(true, '#ff0000'));
    expect(next).toBe(root); // unchanged; uiSettings intact by identity
  });

  it('writes FROM the anchor time only — an earlier anchor keeps its colour', () => {
    // A two-anchor history: T-100 (blue) then T (green). A recolor at T must not
    // pollute the T-100 slot (in-place effective rewrite would; from-T does not).
    const featOld = leafFeature('A', ['a1', 'a2', 'a3'], color(true, '#0000ff'));
    const featNew = leafFeature('A', ['a1', 'a2', 'a3'], color(true, '#00ff00'));
    const eOld = createAnchorEntry(
      createAnchor(asAnchorId('A@old'), createAnchorSnapshot([featOld], storeOf(['a1', 'a2', 'a3']))),
      T_MINUS,
      null,
    );
    const eNew = createAnchorEntry(
      createAnchor(asAnchorId('A@new'), createAnchorSnapshot([featNew], storeOf(['a1', 'a2', 'a3']))),
      T,
      null,
    );
    const series: AnchorSeries = { entries: [eOld, eNew] };
    const root = rootWith([{ featureId: asFeatureId('A'), series }]);

    const next = domainRootColorPort(T, calendar).withColor(root, asFeatureId('A'), color(true, '#ffff00'));
    expect(fillOf(next, 'A', T)).toBe('#ffff00'); // T updated
    expect(fillOf(next, 'A', T_MINUS)).toBe('#0000ff'); // T-100 untouched
  });
});

// ---------------------------------------------------------------------------
// maybeComposeAutoRecolor — the funnel wrapper
// ---------------------------------------------------------------------------

/** baseline: A,B disjoint (no shared vertex). final: A,B share s1,s2. */
function adjacencyChangeRoots(autoA: boolean, autoB: boolean): {
  baseline: DomainProject;
  finalState: DomainProject;
} {
  const baseline = rootWith([
    historyAt(leafFeature('A', ['a1', 'a2', 'a3', 'a4'], color(autoA, '#000000')), ['a1', 'a2', 'a3', 'a4']),
    historyAt(leafFeature('B', ['b1', 'b2', 'b3', 'b4'], color(autoB, '#000000')), ['b1', 'b2', 'b3', 'b4']),
  ]);
  const finalState = rootWith([
    historyAt(leafFeature('A', ['a1', 's1', 's2', 'a4'], color(autoA, '#000000')), ['a1', 's1', 's2', 'a4']),
    historyAt(leafFeature('B', ['s1', 'b2', 'b3', 's2'], color(autoB, '#000000')), ['s1', 'b2', 'b3', 's2']),
  ]);
  return { baseline, finalState };
}

describe('maybeComposeAutoRecolor — composite on adjacency change (FR-94)', () => {
  it('wraps into a single composite and colours adjacent auto features distinctly', () => {
    const { baseline, finalState } = adjacencyChangeRoots(true, true);
    const cmd = maybeComposeAutoRecolor(swapCommand(baseline, finalState), baseline, T);
    expect(isCompositeCommand(cmd)).toBe(true);

    const exec = cmd.execute(baseline);
    expect(fillOf(exec.state, 'A')).not.toBe(fillOf(exec.state, 'B')); // four-color 回避
    expect(fillOf(exec.state, 'A')).not.toBe('#000000'); // changed from manual start
  });

  it('undo restores the baseline atomically; redo replays identical colours (教訓 5.20)', () => {
    const { baseline, finalState } = adjacencyChangeRoots(true, true);
    const cmd = maybeComposeAutoRecolor(swapCommand(baseline, finalState), baseline, T);
    const exec = cmd.execute(baseline);
    const undo = cmd.undo(exec.state);
    expect(undo.state).toBe(baseline); // colour + structure reverted in ONE unit
    const redo = cmd.redo(undo.state);
    expect(fillOf(redo.state, 'A')).toBe(fillOf(exec.state, 'A'));
    expect(fillOf(redo.state, 'B')).toBe(fillOf(exec.state, 'B'));
  });

  it('is deterministic: the same operation + palette yields the same colours', () => {
    const { baseline, finalState } = adjacencyChangeRoots(true, true);
    const a = maybeComposeAutoRecolor(swapCommand(baseline, finalState), baseline, T).execute(baseline);
    const b = maybeComposeAutoRecolor(swapCommand(baseline, finalState), baseline, T).execute(baseline);
    expect(fillOf(a.state, 'A')).toBe(fillOf(b.state, 'A'));
    expect(fillOf(a.state, 'B')).toBe(fillOf(b.state, 'B'));
  });

  it('leaves a manual (auto=false) neighbour untouched (不干渉)', () => {
    const { baseline, finalState } = adjacencyChangeRoots(true, false); // A auto, B manual
    const cmd = maybeComposeAutoRecolor(swapCommand(baseline, finalState), baseline, T);
    expect(isCompositeCommand(cmd)).toBe(true); // A is a target
    const exec = cmd.execute(baseline);
    expect(fillOf(exec.state, 'A')).not.toBe('#000000'); // A recoloured
    expect(fillOf(exec.state, 'B')).toBe('#000000'); // B manual, unchanged
    expect(featureByIdAt(exec.state, T, asFeatureId('B'))!.color.autoColorEnabled).toBe(false);
  });
});

describe('maybeComposeAutoRecolor — short-circuit + trigger (教訓 5.6 / perf gate)', () => {
  it('does NOT build any adjacency graph when no auto-color target exists (722 all-manual)', () => {
    const { baseline, finalState } = adjacencyChangeRoots(false, false); // all manual
    const spy = vi.spyOn(adjacencyModule, 'buildAdjacencyFromLeaves');
    try {
      const structural = swapCommand(baseline, finalState);
      const cmd = maybeComposeAutoRecolor(structural, baseline, T);
      expect(spy).not.toHaveBeenCalled(); // perf gate: graph never built
      expect(cmd).toBe(structural); // returned unwrapped (reference identity)
      expect(isCompositeCommand(cmd)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('DOES build the adjacency graph when an auto-color target exists (spy interception control)', () => {
    const { baseline, finalState } = adjacencyChangeRoots(true, true);
    const spy = vi.spyOn(adjacencyModule, 'buildAdjacencyFromLeaves');
    try {
      maybeComposeAutoRecolor(swapCommand(baseline, finalState), baseline, T);
      // 後グラフだけを構築する。1回の呼び出しで直前の0回のテストが有効であることを確かめる。
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('adds NO recolor unit when adjacency is unchanged even with an auto target', () => {
    // Same geometry before/after (an edit that does not change shared boundaries):
    // the before/after signatures match → no recolor → structural only.
    const before = rootWith([
      historyAt(leafFeature('A', ['a1', 's1', 's2', 'a4'], color(true, '#000000')), ['a1', 's1', 's2', 'a4']),
      historyAt(leafFeature('B', ['s1', 'b2', 'b3', 's2'], color(true, '#000000')), ['s1', 'b2', 'b3', 's2']),
    ]);
    const after = rootWith([
      historyAt(leafFeature('A', ['a1', 's1', 's2', 'a4'], color(true, '#000000')), ['a1', 's1', 's2', 'a4']),
      historyAt(leafFeature('B', ['s1', 'b2', 'b3', 's2'], color(true, '#000000')), ['s1', 'b2', 'b3', 's2']),
    ]);
    const structural = swapCommand(before, after);
    const spy = vi.spyOn(adjacencyModule, 'buildAdjacencyFromLeaves');
    try {
      const cmd = maybeComposeAutoRecolor(structural, before, T);
      expect(cmd).toBe(structural);
      expect(isCompositeCommand(cmd)).toBe(false);
      // B177: 隣り合いの入力が等しい確定では前グラフを組み直さない（2回→1回）。
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('maybeComposeAutoRecolor — 前グラフの短絡（B177）', () => {
  it('節点が同じで共有頂点の引用が変わっても、前グラフを組まない', () => {
    const { baseline, finalState } = adjacencyChangeRoots(true, true);
    const spy = vi.spyOn(adjacencyModule, 'buildAdjacencyFromLeaves');
    try {
      const cmd = maybeComposeAutoRecolor(swapCommand(baseline, finalState), baseline, T);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(isCompositeCommand(cmd)).toBe(true);
      const next = cmd.execute(baseline).state;
      expect(fillOf(next, 'A')).not.toBe(fillOf(next, 'B'));
      expect(cmd.undo(next).state).toBe(baseline);
      expect(cmd.redo(baseline).state).toEqual(next);
    } finally { spy.mockRestore(); }
  });
  it('共有頂点の引用が変わっても隣り合いが同じなら配色し直さず、前グラフを組まない', () => {
    const { finalState: baseline } = adjacencyChangeRoots(true, true);
    const after = rootWith([
      historyAt(leafFeature('A', ['a1', 's1', 's3', 'a4'], color(true, '#000000')), ['a1', 's1', 's3', 'a4']),
      historyAt(leafFeature('B', ['s1', 'b2', 'b3', 's2'], color(true, '#000000')), ['s1', 'b2', 'b3', 's2']),
    ]);
    const structural = swapCommand(baseline, after);
    const spy = vi.spyOn(adjacencyModule, 'buildAdjacencyFromLeaves');
    try {
      expect(maybeComposeAutoRecolor(structural, baseline, T)).toBe(structural);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { spy.mockRestore(); }
  });

  it('末端の集合を変えずに所属変更して層が変わる確定でも前グラフを組まない', () => {
    const a = leafFeature('A', ['s1','a2','a3'], color(true,'#000000'));
    const b = leafFeature('B', ['s1','b2','b3'], color(true,'#000000'));
    const c = withParentId(leafFeature('C', ['c1','c2','c3'], color(true,'#000000')), asFeatureId('G'));
    const parent = (ids: string[]) => createAggregateFeature(asFeatureId('G'), createBasicAttributes('G',0,0),color(false,'#111111'),ids.map(asFeatureId));
    const baseline = rootWith([historyAt(a,['s1','a2','a3']),historyAt(b,['s1','b2','b3']),historyAt(c,['c1','c2','c3']),historyAt(parent(['C']),[])]);
    const after = rootWith([historyAt(withParentId(a,asFeatureId('G')),['s1','a2','a3']),historyAt(b,['s1','b2','b3']),historyAt(c,['c1','c2','c3']),historyAt(parent(['A','C']),[])]);
    const spy = vi.spyOn(adjacencyModule, 'buildAdjacencyFromLeaves');
    try {
      const cmd = maybeComposeAutoRecolor(swapCommand(baseline,after),baseline,T);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(isCompositeCommand(cmd)).toBe(true);
      const next=cmd.execute(baseline).state;
      expect(fillOf(next,'A')).toBe(fillOf(next,'B'));
      expect(cmd.undo(next).state).toBe(baseline);
    } finally { spy.mockRestore(); }
  });

  it('引用が変わっても隣り合いが等しいとき、隣の手動色の変更を見落とさない', () => {
    const before = rootWith([
      historyAt(leafFeature('A',['s1','s2','a'],color(true,DEFAULT_BASE_COLORS[0]!)),['s1','s2','a']),
      historyAt(leafFeature('B',['s1','s2','b'],color(false,'#000000')),['s1','s2','b']),
    ]);
    const after = rootWith([
      historyAt(leafFeature('A',['s1','a2','a'],color(true,DEFAULT_BASE_COLORS[0]!)),['s1','a2','a']),
      historyAt(leafFeature('B',['s1','s2','b'],color(false,DEFAULT_BASE_COLORS[0]!)),['s1','s2','b']),
    ]);
    const cmd=maybeComposeAutoRecolor(swapCommand(before,after),before,T);
    expect(isCompositeCommand(cmd)).toBe(true);
    const next=cmd.execute(before).state;
    expect(fillOf(next,'A')).not.toBe(fillOf(next,'B'));
    expect(fillOf(next,'B')).toBe(DEFAULT_BASE_COLORS[0]);
    expect(cmd.undo(next).state).toBe(before);
  });

  it('100通りの確定・取り消し・やり直しが、前後の全グラフを構築した場合と同じ', () => {
    let seed = 238;
    const rnd = () => (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
    for(let round=0; round<100; round++) {
      const ids = Array.from({length:7},(_,n)=>`f${String(n)}`);
      const make = (id:string) => {
        const refs=Array.from({length:4},()=>`v${String(Math.floor(rnd()*16))}`);
        const enabled=rnd()<0.6;
        return historyAt(leafFeature(id,refs,color(enabled,DEFAULT_BASE_COLORS[Math.floor(rnd()*DEFAULT_BASE_COLORS.length)]!)),refs);
      };
      const original=ids.map(make);
      const baseline=rootWith(original);
      const after=rootWith(original.map((h,i)=>rnd()<0.4?make(ids[i]!):h));
      const structural=swapCommand(baseline,after);
      const full=composeWithRecolor(structural,baseline,{
        previous:adjacencyModule.buildAdjacencyFromLeaves(featuresAt(baseline,T)),
        current:adjacencyModule.buildAdjacencyFromLeaves(featuresAt(after,T)),
      },{previous:paletteFromRoot(baseline),current:paletteFromRoot(after)},domainRootColorPort(T,calendar));
      const delta=maybeComposeAutoRecolor(structural,baseline,T);
      const ref=full.execute(baseline), actual=delta.execute(baseline);
      expect(actual,`case ${String(round)}`).toEqual(ref);
      expect(delta.undo(actual.state)).toEqual(full.undo(ref.state));
      expect(delta.redo(baseline)).toEqual(full.redo(baseline));
    }
  });

  it('末端の集合が変わる確定（削除）では前グラフを組まない', () => {
    const baseline = rootWith([
      historyAt(leafFeature('A', ['a1', 'a2', 'a3'], color(true, '#000000')), ['a1', 'a2', 'a3']),
      historyAt(leafFeature('B', ['b1', 'b2', 'b3'], color(true, '#000000')), ['b1', 'b2', 'b3']),
    ]);
    const postRoot = rootWith([
      historyAt(leafFeature('A', ['a1', 'a2', 'a3'], color(true, '#000000')), ['a1', 'a2', 'a3']),
    ]);
    const spy = vi.spyOn(adjacencyModule, 'buildAdjacencyFromLeaves');
    try {
      const cmd = maybeComposeAutoRecolor(swapCommand(baseline, postRoot), baseline, T);
      expect(spy).toHaveBeenCalledTimes(1); // 後グラフだけ
      expect(isCompositeCommand(cmd)).toBe(true); // 節点が減れば発火は従来どおり
    } finally {
      spy.mockRestore();
    }
  });

  it('パレット変更で発火が確定する確定では、辺が変わっても前グラフを組まない', () => {
    const { baseline, finalState } = adjacencyChangeRoots(true, true);
    const withPalette = { ...finalState, uiSettings: uiSettingsWith('ocean', ['#111111', '#222222']) };
    const spy = vi.spyOn(adjacencyModule, 'buildAdjacencyFromLeaves');
    try {
      const cmd = maybeComposeAutoRecolor(swapCommand(baseline, withPalette), baseline, T);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(isCompositeCommand(cmd)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('maybeComposeAutoRecolor — FR-100 type changes fire (Codex HIGH #2)', () => {
  const VIDS = ['a1', 'a2', 'a3'];

  it('recolors when a property edit turns auto-color OFF→ON with unchanged geometry (FR-100)', () => {
    const baseline = rootWith([
      historyAt(leafFeature('A', VIDS, color(false, '#123456')), VIDS), // manual
    ]);
    const postRoot = rootWith([
      historyAt(leafFeature('A', VIDS, color(true, '#123456')), VIDS), // auto ON, same geometry
    ]);
    const cmd = maybeComposeAutoRecolor(swapCommand(baseline, postRoot), baseline, T);
    expect(isCompositeCommand(cmd)).toBe(true); // 即再配色 despite identical adjacency
    const a = featureByIdAt(cmd.execute(baseline).state, T, asFeatureId('A'))!;
    expect(a.color.autoColorEnabled).toBe(true);
    expect(a.color.fillColor).toBe(DEFAULT_BASE_COLORS[0]); // isolated → palette[0]
  });

  it('recolors when the palette changes while auto-color is ON (FR-109)', () => {
    const baseline = rootWith(
      [historyAt(leafFeature('A', VIDS, color(true, DEFAULT_BASE_COLORS[0]!)), VIDS)],
      uiSettingsWith('default', []), // → DEFAULT palette
    );
    const postRoot = rootWith(
      [historyAt(leafFeature('A', VIDS, color(true, DEFAULT_BASE_COLORS[0]!)), VIDS)],
      uiSettingsWith('ocean', ['#111111', '#222222']), // different base colours
    );
    const cmd = maybeComposeAutoRecolor(swapCommand(baseline, postRoot), baseline, T);
    expect(isCompositeCommand(cmd)).toBe(true); // palette change re-resolves the auto colour
    expect(fillOf(cmd.execute(baseline).state, 'A')).toBe('#111111'); // NEW palette index 0
  });

  it('an auto feature avoids a MANUAL neighbour whose fill is a palette colour (FR-101)', () => {
    // A auto (starts #000000); B manual with fill == palette[0]. A precedes B in id
    // order → would greedily take palette[0] and collide. baseline non-adjacent.
    const baseline = rootWith([
      historyAt(leafFeature('A', ['a1', 'a2', 'a3', 'a4'], color(true, '#000000')), ['a1', 'a2', 'a3', 'a4']),
      historyAt(leafFeature('B', ['b1', 'b2', 'b3', 'b4'], color(false, DEFAULT_BASE_COLORS[0]!)), ['b1', 'b2', 'b3', 'b4']),
    ]);
    const postRoot = rootWith([
      historyAt(leafFeature('A', ['a1', 's1', 's2', 'a4'], color(true, '#000000')), ['a1', 's1', 's2', 'a4']),
      historyAt(leafFeature('B', ['s1', 'b2', 'b3', 's2'], color(false, DEFAULT_BASE_COLORS[0]!)), ['s1', 'b2', 'b3', 's2']),
    ]);
    const cmd = maybeComposeAutoRecolor(swapCommand(baseline, postRoot), baseline, T);
    expect(isCompositeCommand(cmd)).toBe(true);
    const exec = cmd.execute(baseline);
    expect(fillOf(exec.state, 'A')).not.toBe(DEFAULT_BASE_COLORS[0]); // avoids manual B's colour
    expect(fillOf(exec.state, 'B')).toBe(DEFAULT_BASE_COLORS[0]); // B manual, untouched
  });
});

// ---------------------------------------------------------------------------
// domainRootColorPort.withColors — まとめ書き（4 回目のバグ狩りの 1-2）
// ---------------------------------------------------------------------------

describe('domainRootColorPort.withColors — 1 件ずつ withColor を重ねたのと同じ根', () => {
  /** A（T に錨）・B（T-100 と T に錨）・C（T-100 だけ。T には居ない）・D と E（T-100 の錨がそれぞれ自分の歴史にある）。 */
  function mixedRoot(): DomainProject {
    const featB0 = leafFeature('B', ['b1', 'b2', 'b3'], color(true, '#0000ff'));
    const eB0 = createAnchorEntry(
      createAnchor(asAnchorId('B@old'), createAnchorSnapshot([featB0], storeOf(['b1', 'b2', 'b3']))),
      T_MINUS,
      null,
    );
    const eB1 = createAnchorEntry(
      createAnchor(asAnchorId('B@new'), createAnchorSnapshot([featB0], storeOf(['b1', 'b2', 'b3']))),
      T,
      null,
    );
    const featC = leafFeature('C', ['c1', 'c2', 'c3'], color(true, '#00ffff'));
    const eC = createAnchorEntry(
      createAnchor(asAnchorId('C@old'), createAnchorSnapshot([featC], storeOf(['c1', 'c2', 'c3']))),
      T_MINUS,
      T,
    );
    const featD = leafFeature('D', ['d1', 'd2', 'd3'], color(true, '#111111'));
    const eD = createAnchorEntry(
      createAnchor(asAnchorId('D@a'), createAnchorSnapshot([featD], storeOf(['d1', 'd2', 'd3']))),
      T_MINUS,
      null,
    );
    const featE = leafFeature('E', ['e1', 'e2', 'e3'], color(true, '#222222'));
    const eE = createAnchorEntry(
      createAnchor(asAnchorId('E@a'), createAnchorSnapshot([featE], storeOf(['e1', 'e2', 'e3']))),
      T_MINUS,
      null,
    );
    return rootWith(
      [
        historyAt(leafFeature('A', ['a1', 'a2', 'a3'], color(true, '#000000')), ['a1', 'a2', 'a3']),
        { featureId: asFeatureId('B'), series: { entries: [eB0, eB1] } },
        { featureId: asFeatureId('C'), series: { entries: [eC] } },
        { featureId: asFeatureId('D'), series: { entries: [eD] } },
        { featureId: asFeatureId('E'), series: { entries: [eE] } },
      ],
      uiSettingsWith('ocean', ['#112244']),
    );
  }

  const writes = ['A', 'B', 'C', 'D', 'E', 'ghost'].map((id, i) => ({
    id: asFeatureId(id),
    color: color(true, `#ff000${String(i)}`),
  }));

  it('居ない地物（C・ghost）は書かず、ほかは 1 件ずつと同じ形で書く', () => {
    const root = mixedRoot();
    const port = domainRootColorPort(T, calendar);
    let sequential = root;
    for (const w of writes) sequential = port.withColor(sequential, w.id, w.color);
    const batched = domainRootColorPort(T, calendar).withColors!(root, writes);
    expect(batched).toEqual(sequential);
    expect(batched.uiSettings).toBe(root.uiSettings);
    expect(fillOf(batched, 'E')).toBe('#ff0004');
    expect(fillOf(batched, 'B', T_MINUS)).toBe('#0000ff'); // 前の錨は書かない
  });

  it('全部が居なければ、同じ根をそのまま返す', () => {
    const root = mixedRoot();
    const next = domainRootColorPort(T, calendar).withColors!(root, [
      { id: asFeatureId('C'), color: color(true, '#123456') },
      { id: asFeatureId('ghost'), color: color(true, '#123456') },
    ]);
    expect(next).toBe(root);
  });

  it('colorOf は featureByIdAt と同じ地物の色を読む（同じ id が 2 つあれば先のもの）', () => {
    const first = historyAt(leafFeature('X', ['x1', 'x2', 'x3'], color(true, '#aaaaaa')), ['x1', 'x2', 'x3']);
    const second = historyAt(leafFeature('X', ['x1', 'x2', 'x3'], color(true, '#bbbbbb')), ['x1', 'x2', 'x3']);
    const root = rootWith([first, second]);
    const port = domainRootColorPort(T, calendar);
    expect(port.colorOf(root, asFeatureId('X'))?.fillColor).toBe(
      featureByIdAt(root, T, asFeatureId('X'))?.color.fillColor,
    );
    expect(port.colorOf(root, asFeatureId('X'))?.fillColor).toBe('#aaaaaa');
  });
});

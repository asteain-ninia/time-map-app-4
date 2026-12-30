// B587: 国の下位領域の共有頂点が、国どうしの自動配色にも効くことを、実際の確定口を通して見る。
import { describe, expect, it } from 'vitest';

import { parentNone, parentExisting } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createColorInfo, createBasicAttributes } from '../../domain/attributes';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../../domain/consistency';
import { aggregate } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { withColor, type LeafFeature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId as fid, asRingId, asVertexId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { executeSplit } from '../../domain/knife/split-geometry';
import { toEditProposal, createInheritanceChoiceAt } from '../../domain/knife/proposal';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { serialize, type DomainProject } from '../../domain/persistence';
import { splitOnScreen } from '../../test-support/screen-proposals';
import { createLiveAddBinding, createLiveAffiliationBinding, createLiveKnifeBinding } from '../consistency-binding';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import { buildEndHereIntent } from '../property/interval-edit';
import { buildSyntheticNestedProject, SYNTHETIC_NEST_PARENT_ID, SYNTHETIC_NEST_OUTSIDER_ID } from '../e2e/synthetic-project';
import { existingFeatureByIdAt, existingFeaturesAt, featuresAt, verticesAt } from '../live-lookup';
import { box, hist, project, problems, tryMerge, timeOf, recordAt, type Drawn } from '../merge/fixtures-merge-result-series';
import { maybeComposeAutoRecolor, paletteFromRoot } from './recolor-binding';

const at = timeOf(1200);
const palette = paletteFromRoot(project([])).baseColors;
const col = (i: number, auto = true) => createColorInfo(auto, palette[i]!, palette[i]!, '#111111');
const tint = (drawn: Drawn, i: number, auto = true, parent?: string, dd = false, ownColor = false): Drawn => ({
  ...drawn,
  feature: {
    ...withColor(drawn.feature, col(i, auto)),
    ...(parent === undefined ? {} : { parentId: fid(parent) }),
    ...(dd ? { directDomain: true as const } : {}),
    ...(ownColor ? { directDomainColorByUser: true as const } : {}),
  },
});
const country = (id: string, i: number, auto = true): Drawn => ({ feature: withColor(aggregate(id), col(i, auto)), vertices: [] });
const countryP = (auto = false) => [
  hist('P', [[1000, country('P', 0, auto)]]),
  hist('D', [[1000, tint(box('D', 0), 0, auto, 'P', true)]]),
  hist('U', [[1000, tint(box('U', 0, 10, 20), 2, true, 'P')]]),
];
function idPorts() {
  let n = 0;
  return {
    nextFeatureId: () => fid('New'+String(n++)),
    nextVertexId: () => asVertexId('nv'+String(n++)),
    nextRingId: () => asRingId('nr'+String(n++)),
  };
}
const fill = (root: DomainProject, id: string, year = 1200) => existingFeatureByIdAt(root, timeOf(year), fid(id))?.color.fillColor;

function accept(before: DomainProject, result: ProcessResult<DomainProject>): DomainProject {
  expect(problems(before)).toEqual([]);
  expect(result.status).toBe(PROCESS_STATUS.Committed);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
  const cmd = maybeComposeAutoRecolor(result.command, before, at);
  const executed = cmd.execute(before);
  const out = executed.state;
  const uncolored = result.command.execute(before).state;
  for (const h of out.histories) if (h !== uncolored.histories.find((old) => old.featureId === h.featureId)) {
    expect(executed.result.touched.has(h.featureId)).toBe(true);
  }
  expect(problems(out)).toEqual([]);
  expect(cmd.undo(out).state).toEqual(before);
  expect(cmd.undo(out).result.touched).toEqual(executed.result.touched);
  expect(cmd.redo(before).state).toEqual(out);
  return out;
}

function add(before: DomainProject, q: Drawn): DomainProject {
  const binding = createLiveAddBinding({ getRoot: () => before, ...idPorts() });
  return accept(before, binding.startProcess(createEditProposal(q.feature.id, at, {
    feature: q.feature, vertices: q.vertices, sharedCandidateIds: new Map(),
  })));
}

describe('B587: 実際の確定の国どうしの塗り分け', () => {
  it('追加した国と、それに接する下位領域を持つ国とが違う色になる', () => {
    const before = project(countryP(true));
    const after = add(before, tint(box('Q', 10), 0));
    expect(fill(after, 'P')).not.toBe(fill(after, 'Q'));
    expect(fill(after, 'D')).toBe(fill(after, 'P'));
    expect(fill(after, 'P', 1199)).toBe(fill(before, 'P', 1199));
  });

  it('追加先が手動色なら自動の国が色を変え、直轄領の同じ区間だけが付いて行く', () => {
    const before = project([
      hist('P', [[1000, country('P', 0)], [1400, country('P', 2)]]),
      hist('D', [[1000, tint(box('D', 0), 0, true, 'P', true)], [1400, tint(box('D', 0), 2, true, 'P', true)]]),
      hist('E', [[1000, tint(box('E', 80), 3, false, 'P', true, true)]]),
      hist('U', [[1000, tint(box('U', 0, 10, 20), 2, true, 'P')]]),
    ]);
    const after = add(before, tint(box('Q', 10), 0, false));
    expect(fill(after, 'Q')).toBe(palette[0]);
    expect(fill(after, 'P')).not.toBe(fill(after, 'Q'));
    expect(fill(after, 'D')).toBe(fill(after, 'P'));
    expect(fill(after, 'P', 1199)).toBe(fill(before, 'P', 1199));
    expect(fill(after, 'D', 1199)).toBe(fill(before, 'D', 1199));
    expect(recordAt(after, 'P', 1400)?.entry).toEqual(recordAt(before, 'P', 1400)?.entry);
    expect(recordAt(after, 'D', 1400)?.entry).toEqual(recordAt(before, 'D', 1400)?.entry);
    expect(serialize(after).histories.find((h) => h.featureId === 'E')).toEqual(serialize(before).histories.find((h) => h.featureId === 'E'));
  });

  it('直轄領だけの国は表示の番号と実記録の番号が異なっていても両方の色が揃う', () => {
    const before = project(countryP(true).filter((h) => h.featureId !== fid('U')));
    expect(featuresAt(before, at).some((f) => f.id === fid('D'))).toBe(false);
    const after = add(before, tint(box('Q', 10), 0, false));
    expect(fill(after, 'P')).not.toBe(fill(after, 'Q'));
    expect(fill(after, 'D')).toBe(fill(after, 'P'));
    expect(fill(after, 'D', 1199)).toBe(fill(before, 'D', 1199));
  });

  it('隣り合う国の両方の色を利用者が選んだなら、同じ色でもどちらも書き換えない', () => {
    const before = project(countryP());
    const after = add(before, tint(box('Q', 10), 0, false));
    expect(fill(after, 'P')).toBe(palette[0]);
    expect(fill(after, 'Q')).toBe(palette[0]);
    expect(fill(after, 'D')).toBe(palette[0]);
  });

  it('手動色の国と結合で生まれた国は、国の下位領域を介して塗り分ける', () => {
    const before = project([...countryP(), hist('Q', [[1000, tint(box('Q', 10), 1)]]), hist('R', [[1000, tint(box('R', 20), 2)]])]);
    const after = accept(before, tryMerge(before, 1200, ['Q', 'R'], 'RES', parentNone, 'Q'));
    const merged = existingFeaturesAt(after, at).find((f) => String(f.id).startsWith('RES'))!;
    expect(merged.color.fillColor).not.toBe(fill(after, 'P'));
    expect(fill(after, 'P')).toBe(palette[0]);
  });

  it('他国へ飛び地として所属変更した土地は、その国の色が接する国の色と違う', () => {
    const before = project([...countryP(), hist('Q', [[1000, tint(box('Q', 10), 1)]]), hist('N', [[1000, tint(box('N', 60), 0)]])]);
    const built = buildAffiliationProposalForTargets(featuresAt(before, at), [fid('Q')], parentExisting(fid('N')), {
      idState: createIdGeneratorState(0, 0), now: () => 1, vertexStore: verticesAt(before, at), reservedIds: collectRawIds(before),
    });
    if (built.status !== 'proposal') throw new Error(built.status);
    const outcome = createLiveAffiliationBinding({ getRoot: () => before, ...idPorts() }).startProcess(toAffiliationEditProposal(built.proposal, at));
    const after = accept(before, outcome);
    expect(fill(after, 'N')).not.toBe(fill(after, 'P'));
    expect(fill(after, 'P')).toBe(palette[0]);
  });

  it('分割で国の隣に生まれる部分も塗り分ける', () => {
    const before = project([...countryP(), hist('Q', [[1000, tint(box('Q', 10, 20), 1)]])]);
    const target = featuresAt(before, at).find((f) => f.id === fid('Q')) as LeafFeature;
    const store = verticesAt(before, at);
    const split = executeSplit(target, store, createOpenKnifeLine([{ lon: 20, lat: -5 }, { lon: 20, lat: 15 }]))!;
    const inherit = split.pieces!.findIndex(({ area }) => area.flat(2).some((p) => p.lon > 20));
    const ids = idPorts();
    const proposal = splitOnScreen(before, at, { target, store: store.byId, result: split, choice: createInheritanceChoiceAt(inherit),
      nonInherited: { attributes: createBasicAttributes('new', 0, 9999), color: col(0) }, ids });
    const after = accept(before, createLiveKnifeBinding({ getRoot: () => before, ...ids }).startProcess(toEditProposal(proposal, at)));
    const born = existingFeaturesAt(after, at).find((f) => String(f.id).startsWith('New'))!;
    expect(born.color.fillColor).not.toBe(fill(after, 'P'));
    expect(fill(after, 'P')).toBe(palette[0]);
  });
});

// inc7-fix2 A-1 と同じ材料・確定の入口。新しい国境の色を合わせるためだけに元の国へ後の錨を作ると、
// その国を終了してもその錨で再び存在し始めてしまう。
it('B587: 新しい国境では所属変更で錨ができた国の色を優先し、元の国は後の色錨で再出現しない', () => {
  const before = buildSyntheticNestedProject(project([]), 3, [1000]);
  const moveAt = timeOf(1700);
  const p = SYNTHETIC_NEST_PARENT_ID;
  const q = SYNTHETIC_NEST_OUTSIDER_ID;
  const child = fid('syn-nest-child-0');
  const built = buildAffiliationProposalForTargets(featuresAt(before, moveAt), [child], parentExisting(fid(q)), {
    idState: createIdGeneratorState(0, 0), now: () => 1, vertexStore: verticesAt(before, moveAt), reservedIds: collectRawIds(before),
  });
  if (built.status !== 'proposal') throw new Error(built.status);
  const moved = createLiveAffiliationBinding({ getRoot: () => before, ...idPorts() })
    .startProcess(toAffiliationEditProposal(built.proposal, moveAt));
  if (moved.status !== PROCESS_STATUS.Committed) throw new Error(moved.status);
  const colored = maybeComposeAutoRecolor(moved.command, before, moveAt);
  const after = colored.execute(before).state;
  expect(fill(after, p, 1700)).toBe(fill(before, p, 1700));
  expect(fill(after, q, 1700)).not.toBe(fill(after, p, 1700));
  expect(after.histories.find((h) => h.featureId === fid(p))).toBe(before.histories.find((h) => h.featureId === fid(p)));
  expect(colored.undo(after).state).toEqual(before);
  expect(colored.redo(before).state).toEqual(after);
  const parent = after.histories.find((h) => h.featureId === fid(p))!;
  expect(parent.series.entries.map((e) => e.start.year)).toEqual([1000]);
  const ended = createLiveIntervalBinding({ getRoot: () => after }).start(
    buildEndHereIntent(fid(p), parent.series.entries[0]!.anchor.id, timeOf(1500)),
  );
  if (!ended.ok || ended.result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(ended));
  const command = maybeComposeAutoRecolor(ended.result.command, after, ended.recolorAt);
  const final = command.execute(after).state;
  expect(fill(final, p, 1499)).toBeDefined();
  expect(fill(final, p, 1500)).toBeUndefined();
  expect(fill(final, p, 1700)).toBeUndefined();
  expect(problems(final)).toEqual([]);
  expect(command.undo(final).state).toEqual(after);
  expect(command.redo(after).state).toEqual(final);
});

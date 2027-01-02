// B587: 国の下位領域の共有頂点が、国どうしの自動配色にも効くことを、実際の確定処理を通して
// 確認する。
import { describe, expect, it } from 'vitest';

import { parentCreate, parentExisting, parentNone } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createColorInfo, createBasicAttributes } from '../../domain/attributes';
import { deriveSelectedColor } from '../../domain/coloring/color-math';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../../domain/consistency';
import { aggregate } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { FEATURE_KIND, withColor, type LeafFeature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId as fid, asRingId, asVertexId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { prepareSplit } from '../../domain/knife/split-geometry';
import { toEditProposal, createInheritanceChoiceAt } from '../../domain/knife/proposal';
import { collectRawIds } from '../../domain/project-ids';
import { serialize, type DomainProject } from '../../domain/persistence';
import { splitOnScreen } from '../../test-support/screen-proposals';
import { createLiveAddBinding, createLiveAffiliationBinding, createLiveKnifeBinding } from '../consistency-binding';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import { buildEndHereIntent } from '../property/interval-edit';
import { buildSyntheticNestedProject, SYNTHETIC_NEST_PARENT_ID, SYNTHETIC_NEST_OUTSIDER_ID } from '../e2e/synthetic-project';
import { existingFeatureByIdAt, existingFeaturesAt, featuresAt, verticesAt } from '../live-lookup';
import { area, box, hist, project, problems, tryMerge, timeOf, recordAt, type Drawn } from '../merge/fixtures-merge-result-series';
import { startMove } from '../reparent/fixtures-commit-move';
import { maybeComposeAutoRecolor, paletteFromRoot } from './recolor-binding';

const at = timeOf(1200);
const palette = paletteFromRoot(project([])).baseColors;
// 選択色も自動配色が決める色にする。違うと、色を保つ面にも選択色だけを書き直した歴史の錨ができる。
const col = (i: number, auto = true) => createColorInfo(auto, palette[i]!, deriveSelectedColor(palette[i]!), '#111111');
const tint = (drawn: Drawn, i: number, auto = true, parent?: string, dd = false, ownColor = false): Drawn => ({
  ...drawn,
  feature: {
    ...withColor(drawn.feature, col(i, auto)),
    ...(parent === undefined ? {} : { parentId: fid(parent) }),
    ...(dd ? { directDomain: true as const } : {}),
    ...(ownColor ? { directDomainColorByUser: true as const } : {}),
  },
});
const country = (id: string, i: number, auto = true, parent?: string): Drawn => ({ feature: withColor(aggregate(id, parent), col(i, auto)), vertices: [] });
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
    const split = prepareSplit(target, store, createOpenKnifeLine([{ lon: 20, lat: -5 }, { lon: 20, lat: 15 }])).result!;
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

/** 全部の歴史の錨の色（「地物@歴史の錨の始まりの年」ごと）。 */
function recordedColors(root: DomainProject): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const h of root.histories) for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) {
    out.set(`${f.id}@${String(e.start.year)}`, `${f.color.fillColor}/${f.color.selectedColor}/${String(f.color.autoColorEnabled)}`);
  }
  return out;
}
/** 確定で色が変わった記録と、増えた・消えた記録（「地物@歴史の錨の始まりの年」）。 */
function colorRecordChanges(before: DomainProject, after: DomainProject): readonly string[] {
  const [was, now] = [recordedColors(before), recordedColors(after)];
  return [...new Set([...was.keys(), ...now.keys()])].filter((key) => was.get(key) !== now.get(key)).sort();
}

describe('B1285: 同じ上位領域の中の国どうしも塗り分ける', () => {
  /** 上位領域 `parent` の中の国。直轄領 `id+'d'`（x から幅 10）と、その北の州 `id+'s'` を持つ。 */
  const nation = (id: string, i: number, parent: string | undefined, x: number, auto = true) => [
    hist(id, [[1000, country(id, i, auto, parent)]]),
    hist(id + 'd', [[1000, tint(box(id + 'd', x), i, auto, id, true)]]),
    hist(id + 's', [[1000, tint(box(id + 's', x, 10, 10), 2, true, id)]]),
  ];
  const union = (id: string, i: number, parent?: string) => hist(id, [[1000, country(id, i, true, parent)]]);

  it.each([
    ['連合の中', [union('U', 3)], 'U'],
    ['連合の中の連合の中', [union('W', 4), union('U', 3, 'W')], 'U'],
  ] as const)('%sの国に州を追加して隣の国と接したら、どちらかの国の色が変わり、直轄領が付いて行く', (_name, unions, parent) => {
    const before = project([...unions, ...nation('N1', 0, parent, 0), ...nation('N2', 0, parent, 20)]);
    const after = add(before, tint(box('Q', 10), 1, true, 'N2'));
    expect(fill(after, 'N1')).not.toBe(fill(after, 'N2'));
    expect(fill(after, 'N1d')).toBe(fill(after, 'N1'));
    expect(fill(after, 'N2d')).toBe(fill(after, 'N2'));
    // 色を書くのは、色を変えた国とその直轄領の、確定した年の歴史の錨だけ。
    const changed = fill(after, 'N1') === palette[0] ? 'N2' : 'N1';
    expect(colorRecordChanges(before, after)).toEqual(['Q@1200', `${changed}@1200`, `${changed}d@1200`].sort());
  });

  it('所属変更で連合の中に新しい国を 2 つ作ると、違う色になる', () => {
    const base = project([
      union('U', 3),
      hist('a', [[1000, tint(box('a', 0), 0, true, 'U')]]),
      hist('b', [[1000, tint(box('b', 10), 1, true, 'U')]]),
      hist('c', [[1000, tint(box('c', 20), 2, true, 'U')]]),
    ]);
    const above = parentExisting(fid('U'));
    const first = accept(base, startMove(base, at, [fid('a')], parentCreate({ name: '東国' }, above)));
    const second = accept(first, startMove(first, at, [fid('b')], parentCreate({ name: '西国' }, above)));
    const created = existingFeaturesAt(second, at).filter((f) => f.kind === FEATURE_KIND.Aggregate && f.id !== fid('U'));
    expect(created.map((f) => f.parentId)).toEqual([fid('U'), fid('U')]);
    expect(created[0]!.color.fillColor).not.toBe(created[1]!.color.fillColor);
    // 西国は、連合の中で接する州 c とも違う色になる。
    const west = created.find((f) => f.attributes.name === '西国')!;
    expect(west.color.fillColor).not.toBe(fill(second, 'c'));
  });

  it('上位領域が違う国どうしは、接していても比べない', () => {
    const before = project([union('U1', 3), union('U2', 4), ...nation('N1', 0, 'U1', 0), ...nation('N2', 0, 'U2', 20)]);
    const after = add(before, tint(box('Q', 10), 1, true, 'N2'));
    expect(colorRecordChanges(before, after)).toEqual(['Q@1200']);
  });

  it('連合の中で国と州が並ぶときも、追加した州が国と違う色になる', () => {
    const before = project([union('U', 3), ...nation('N1', 0, 'U', 0)]);
    const after = add(before, tint(box('S', 10), 0, true, 'U'));
    expect(fill(after, 'S')).not.toBe(fill(after, 'N1'));
    expect(colorRecordChanges(before, after)).toEqual(['S@1200']);
  });

  it('連合の中の、直轄領だけの国の間に追加した州は、両側の国と違う色になる', () => {
    const only = (id: string, x: number) => nation(id, 0, 'U', x).filter((h) => h.featureId !== fid(id + 's'));
    const before = project([union('U', 3), ...only('N1', 0), ...only('N2', 20)]);
    expect(featuresAt(before, at).some((f) => f.id === fid('N1d'))).toBe(false);
    const after = add(before, tint(box('S', 10), 0, true, 'U'));
    expect(fill(after, 'S')).not.toBe(palette[0]);
    expect(colorRecordChanges(before, after)).toEqual(['S@1200']);
  });

  it('連合の直轄領と接した国は、連合と違う色になる', () => {
    const before = project([union('U', 0), hist('Ud', [[1000, tint(box('Ud', 20), 0, true, 'U', true)]]), ...nation('N1', 0, 'U', 0)]);
    const after = add(before, tint(box('Q', 10), 1, true, 'N1'));
    expect(fill(after, 'N1')).not.toBe(fill(after, 'U'));
    expect(fill(after, 'Ud')).toBe(fill(after, 'U'));
    expect(fill(after, 'N1d')).toBe(fill(after, 'N1'));
  });

  it('利用者が色を選んだ国は変えず、自動配色の国の色を変える。どちらも選んだ色なら変えない', () => {
    const mixed = project([union('U', 3), ...nation('N1', 0, 'U', 0, false), ...nation('N2', 0, 'U', 20)]);
    const changed = add(mixed, tint(box('Q', 10), 1, true, 'N2'));
    expect(fill(changed, 'N1')).toBe(palette[0]);
    expect(fill(changed, 'N1d')).toBe(palette[0]);
    expect(fill(changed, 'N2')).not.toBe(palette[0]);
    expect(fill(changed, 'N2d')).toBe(fill(changed, 'N2'));
    expect(colorRecordChanges(mixed, changed)).toEqual(['N2@1200', 'N2d@1200', 'Q@1200']);
    const manual = project([union('U', 3), ...nation('N1', 0, 'U', 0, false), ...nation('N2', 0, 'U', 20, false)]);
    const kept = add(manual, tint(box('Q', 10), 1, true, 'N2'));
    expect(colorRecordChanges(manual, kept)).toEqual(['Q@1200']);
  });

  it('前から同じ色で並んでいる国は、関係の無い確定で塗り直さない', () => {
    const before = project([
      union('U', 3), ...nation('N1', 0, 'U', 0), ...nation('N2', 0, 'U', 10),
      hist('Z', [[1000, tint(box('Z', 60), 0)]]),
    ]);
    const after = add(before, tint(box('Y', 70), 0));
    expect(fill(after, 'Y')).not.toBe(fill(after, 'Z'));
    expect(colorRecordChanges(before, after)).toEqual(['Y@1200']);
  });

  it('日付変更線をまたいで接する国も塗り分ける', () => {
    const east = area('N1d', [[['e170_0', 170, 0], ['m180_0', 180, 0], ['m180_10', 180, 10], ['e170_10', 170, 10]]]);
    const west = area('Q', [[['m180_0', 180, 0], ['w170_0', -170, 0], ['w170_10', -170, 10], ['m180_10', 180, 10]]]);
    const before = project([
      union('U', 3),
      hist('N1', [[1000, country('N1', 0, true, 'U')]]),
      hist('N1d', [[1000, tint(east, 0, true, 'N1', true)]]),
      hist('N1s', [[1000, tint(box('N1s', 160, 10, 10), 2, true, 'N1')]]),
      ...nation('N2', 0, 'U', -150),
    ]);
    const after = add(before, tint(west, 1, true, 'N2'));
    expect(fill(after, 'N1')).not.toBe(fill(after, 'N2'));
  });

  it('連合に後の年から加わる国の色も、追加した州の色が効く期間の隣として避ける', () => {
    // N3 は 1300 年に連合 U へ加わる。それまでは最上位で、U の色とだけ比べる。
    const before = project([
      union('U', 3), ...nation('N1', 0, 'U', 0),
      hist('N3', [[1000, country('N3', 1)], [1300, country('N3', 1, true, 'U')]]),
      hist('N3d', [[1000, tint(box('N3d', 20), 1, true, 'N3', true)]]),
      hist('N3s', [[1000, tint(box('N3s', 20, 10, 10), 2, true, 'N3')]]),
    ]);
    const after = add(before, tint(box('S', 10), 0, true, 'U'));
    expect(fill(after, 'S')).not.toBe(fill(after, 'N1'));
    expect(fill(after, 'S')).not.toBe(fill(after, 'N3', 1300));
    expect(fill(after, 'N3', 1300)).toBe(palette[1]);
  });
});

// inc7-fix2 A-1 と同じ材料・確定の入口。新しい国境の色を合わせるためだけに元の国へより新しい年の
// 歴史の錨を作ると、その国を終了してもその歴史の錨で再び存在し始めてしまう。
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

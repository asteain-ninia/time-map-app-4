// B303（所有者の答え 2026-12-11。問 8）: 上位領域が後の年に改名したとき、直轄領の名前も付いて行く（「P 直轄領」→
// 「後の P 直轄領」）。利用者が自分で付けた直轄領の名前（ダイアログで付けた・右の欄で直した）は守る。直轄領の作り方
// （所属変更・合体・面情報を描く）と、直轄領ができた後で上位領域を改名する順番のどちらでも同じ決まりにする。
//
//   npx vitest run src/ui/reparent/b303-direct-domain-name.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, resolveAt, withEntrySnapshot } from '../../domain/anchor-series';
import { parentExisting } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo, withName, type ColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../../domain/consistency/index';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import {
  createAggregateFeature,
  createLeafFeature,
  isDirectDomainLeaf,
  withAttributes,
  withColor,
  type Feature,
} from '../../domain/feature';
import { settleParentAfterAdd } from '../../domain/editing/settle-after-add';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding, createLiveEditBinding } from '../consistency-binding';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import type { DomainRoot } from '../consistency-context';
import { ANCHOR_INTERVAL_OP } from '../property/contracts';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number) => timePointYear(y);
const P = asFeatureId('P');
const C1 = asFeatureId('C1');

const V: readonly Vertex[] = (
  [
    ['p0', 0, 0], ['p1', 100, 0], ['p2', 100, 100], ['p3', 0, 100],
    ['c0', 100, 10], ['c1', 120, 10], ['c2', 120, 20], ['c3', 100, 20],
  ] as const
).map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));

const leaf = (id: string, name: string, ring: readonly string[], optional: { parentId?: FeatureId; directDomain?: true } = {}) =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 0),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), ring.map(asVertexId))]),
    optional,
  );

function history(owner: string, entries: ReadonlyArray<{ readonly year: number; readonly feature: Feature }>): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: entries.map((e) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
            features: [e.feature],
            vertices: createVertexStore(V),
          }),
          Y(e.year),
        ),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function featuresAt(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

const issues = (root: DomainProject): string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('開き直せない');
  return manifestToProject(parsed.manifest);
}

const ddName = (root: DomainProject, year: number): string | undefined =>
  featuresAt(root, year).find((f) => isDirectDomainLeaf(f) && f.parentId === P)?.attributes.name;

function committed(result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

/** 画面と同じ道で、`year` に C1 を P の下へ移す（`name` はダイアログで付けた直轄領の名前）。 */
function reparent(root: DomainProject, year: number, name?: string): DomainRoot {
  const r = buildAffiliationProposalForTargets(featuresAt(root, year), [C1], parentExisting(P), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: createVertexStore(V),
    ...(name === undefined ? {} : { directDomainNameOverride: name }),
  });
  if (r.status !== 'proposal') throw new Error('提案が断られた');
  return committed(createLiveAffiliationBinding({ getRoot: () => root }).startProcess(toAffiliationEditProposal(r.proposal, Y(year))));
}

/** 右の欄で、`year` の地物 `id` の名前を `name` に変えて保存する。 */
function renameAt(root: DomainRoot, id: FeatureId, year: number, name: string): ProcessResult<DomainRoot> {
  const f = featuresAt(root, year).find((x) => x.id === id);
  if (f === undefined) throw new Error('居ない');
  return createLiveEditBinding({ getRoot: () => root }).startProcess(
    createEditProposal(id, Y(year), { feature: withAttributes(f, withName(f.attributes, name)), vertices: [] }),
  );
}

const ddIdOf = (root: DomainProject, year: number): FeatureId =>
  featuresAt(root, year).find((f) => isDirectDomainLeaf(f) && f.parentId === P)!.id;

const PLAIN = project([
  history('P', [{ year: 0, feature: leaf('P', 'P', ['p0', 'p1', 'p2', 'p3']) }]),
  history('C1', [{ year: 0, feature: leaf('C1', 'C1', ['c0', 'c1', 'c2', 'c3']) }]),
]);
// P は 3500 年に「後の P」へ改名している。
const RENAMED_LATER = project([
  history('P', [
    { year: 0, feature: leaf('P', 'P', ['p0', 'p1', 'p2', 'p3']) },
    { year: 3500, feature: leaf('P', '後の P', ['p0', 'p1', 'p2', 'p3']) },
  ]),
  history('C1', [{ year: 0, feature: leaf('C1', 'C1', ['c0', 'c1', 'c2', 'c3']) }]),
]);

describe('B303: 直轄領の名前は、上位領域の後の年の改名に付いて行く', () => {
  it('改名の後で所属変更して直轄領を作る: 改名の年から「後の P 直轄領」', () => {
    const s = reparent(RENAMED_LATER, 1000);
    expect(ddName(s, 2000)).toBe('P 直轄領');
    expect(ddName(s, 3600)).toBe('後の P 直轄領');
    expect(issues(s)).toEqual([]);
    expect(ddName(reopen(s), 3600)).toBe('後の P 直轄領');
  });

  it('改名の後で所属変更し、ダイアログで名前を付けた: 付けた名前のまま', () => {
    const s = reparent(RENAMED_LATER, 1000, 'P の本領');
    expect(ddName(s, 2000)).toBe('P の本領');
    expect(ddName(s, 3600)).toBe('P の本領');
  });

  it('直轄領を作った後で上位領域を改名する: 改名の年から付いて行き、取り消し 1 回で戻る', () => {
    const s = reparent(PLAIN, 1000);
    const result = renameAt(s, P, 3500, '後の P');
    const renamed = committed(result);
    expect(ddName(renamed, 2000)).toBe('P 直轄領');
    expect(ddName(renamed, 3600)).toBe('後の P 直轄領');
    expect(issues(renamed)).toEqual([]);
    expect(ddName(reopen(renamed), 3600)).toBe('後の P 直轄領');
    if (result.status !== PROCESS_STATUS.Committed) throw new Error('確定しない');
    const undone = result.command.undo(renamed).state;
    expect(ddName(undone, 3600)).toBe('P 直轄領');
  });

  it('作った後に右の欄で直轄領の名前を直していれば、上位領域を改名しても直した名前のまま', () => {
    const s = reparent(PLAIN, 1000);
    const named = committed(renameAt(s, ddIdOf(s, 1000), 1000, '王領'));
    const renamed = committed(renameAt(named, P, 3500, '後の P'));
    expect(ddName(renamed, 2000)).toBe('王領');
    expect(ddName(renamed, 3600)).toBe('王領');
    expect(ddName(reopen(renamed), 3600)).toBe('王領');
  });

  it('右の欄で直轄領の名前を既定の名前に戻すと、また付いて行く', () => {
    const s = reparent(PLAIN, 1000);
    const named = committed(renameAt(s, ddIdOf(s, 1000), 1000, '王領'));
    const back = committed(renameAt(named, ddIdOf(named, 1000), 1000, 'P 直轄領'));
    const renamed = committed(renameAt(back, P, 3500, '後の P'));
    expect(ddName(renamed, 3600)).toBe('後の P 直轄領');
  });

  it('面情報を描いてできた直轄領（追加の後始末）も同じ: 改名の年から付いて行く', () => {
    // C1 を P の中（(10,10)-(20,20)）に描いたことにして、追加の後始末を当てる。
    const inner = [
      ['i0', 10, 10], ['i1', 20, 10], ['i2', 20, 20], ['i3', 10, 20],
    ].map(([id, lon, lat]) => createVertex(asVertexId(id as string), { lon: lon as number, lat: lat as number }));
    const child = createLeafFeature(
      C1,
      createBasicAttributes('C1', 0, 0),
      COLOR,
      createShape([createTerritoryRing(asRingId('r-C1'), inner.map((v) => v.id))]),
      { parentId: P },
    );
    const root = project([
      RENAMED_LATER.histories[0]!,
      {
        featureId: C1,
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('a-C1-1000'), { features: [child], vertices: createVertexStore(inner) }),
              Y(1000),
            ),
          ],
        },
      },
    ]);
    const settled = settleParentAfterAdd(root, C1, Y(1000), calendar);
    expect(ddName(settled, 2000)).toBe('P 直轄領');
    expect(ddName(settled, 3600)).toBe('後の P 直轄領');
  });

  it('右の欄で直した名前は、後ろの記録へ引き継いだ記録でも守る', () => {
    // 州があって直轄領を選べる国。D は 0 年と 2000 年（形の違う記録）に既定の名前の記録を持つ。
    const D = asFeatureId('D');
    const d = (ring: readonly string[]) => leaf('D', 'P 直轄領', ring, { parentId: P, directDomain: true });
    const root = project([
      {
        featureId: P,
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('a-P-0'), {
                features: [createAggregateFeature(P, createBasicAttributes('P', 0, 0), COLOR)],
                vertices: createVertexStore([]),
              }),
              Y(0),
            ),
          ],
        },
      },
      history('C1', [{ year: 0, feature: leaf('C1', '州', ['c0', 'c1', 'c2', 'c3'], { parentId: P }) }]),
      history('D', [
        { year: 0, feature: d(['p0', 'p1', 'p2', 'p3']) },
        { year: 2000, feature: d(['p0', 'p1', 'c0', 'p2', 'p3']) },
      ]),
    ]);
    expect(issues(root)).toEqual([]);
    const named = committed(renameAt(root, D, 0, '王領'));
    expect(ddName(named, 2500)).toBe('王領');
    const renamed = committed(renameAt(named, P, 3500, '後の P'));
    expect(ddName(renamed, 1000)).toBe('王領');
    expect(ddName(renamed, 3600)).toBe('王領');
  });

  it('上位領域の改名の歴史の錨を削除すると、直轄領の名前も元に戻る', () => {
    const s0 = reparent(RENAMED_LATER, 1000);
    expect(ddName(s0, 3600)).toBe('後の P 直轄領');
    const anchorId = s0.histories.find((h) => h.featureId === P)!.series.entries.find((e) => e.start.year === 3500)!.anchor.id;
    const started = createLiveIntervalBinding({ getRoot: () => s0 }).start({
      featureId: P,
      anchorId,
      op: ANCHOR_INTERVAL_OP.Delete,
    });
    if (!started.ok) throw new Error(JSON.stringify(started.reason));
    const after = committed(started.result);
    expect(ddName(after, 3600)).toBe('P 直轄領');
    expect(issues(after)).toEqual([]);
  });

  it('直轄領の側の、名前を揃えるために割れた歴史の錨を削除しても、名前は上位領域の名前のまま（記録が変わらなければ断る）', () => {
    const renamed = committed(renameAt(reparent(PLAIN, 1000), P, 3500, '後の P'));
    const ddId = ddIdOf(renamed, 3600);
    const entry = renamed.histories.find((h) => h.featureId === ddId)!.series.entries.find((e) => e.start.year === 3500);
    if (entry === undefined) throw new Error('直轄領に 3500 年の歴史の錨が無い');
    const started = createLiveIntervalBinding({ getRoot: () => renamed }).start({
      featureId: ddId,
      anchorId: entry.anchor.id,
      op: ANCHOR_INTERVAL_OP.Delete,
    });
    if (started.ok) {
      expect(ddName(committed(started.result), 3600)).toBe('後の P 直轄領');
    } else {
      expect(started.reason.code).toBe('deleteChangesNothing');
    }
  });

  it('印を持ったまま別の上位領域の下へ移った直轄領（B254 の形）は、移った先の上位領域を改名すると、その名前に付いて行く', () => {
    // 現在の挙動を固定する（決定待ち）。D は P の直轄領として作成したあと、2000 年から Q の下に印を持ったまま
    // 存在する。
    const D = asFeatureId('D');
    const Q = asFeatureId('Q');
    const dd = (parentId: FeatureId) => leaf('D', 'P 直轄領', ['p0', 'p1', 'p2', 'p3'], { parentId, directDomain: true });
    const aggregate = (id: FeatureId, name: string) =>
      createAggregateFeature(id, createBasicAttributes(name, 0, 0), COLOR);
    const own = (id: FeatureId, entries: ReadonlyArray<readonly [number, Feature]>): FeatureHistory => ({
      featureId: id,
      series: {
        entries: entries.map(([year, f]) =>
          createAnchorEntry(
            createAnchor(asAnchorId(`a-${String(id)}-${String(year)}`), { features: [f], vertices: createVertexStore(V) }),
            Y(year),
          ),
        ),
      },
    });
    const root = project([
      own(P, [[0, aggregate(P, 'P')], [2000, aggregate(P, 'P')]]),
      own(C1, [[0, leaf('C1', 'C1', ['c0', 'c1', 'c2', 'c3'], { parentId: P })]]),
      own(Q, [[0, leaf('Q', 'Q', ['c0', 'c1', 'c2', 'c3'])], [2000, aggregate(Q, 'Q')]]),
      own(D, [[0, dd(P)], [2000, dd(Q)]]),
    ]);
    const renamed = committed(renameAt(root, Q, 2500, '後の Q'));
    expect(featuresAt(renamed, 2600).find((f) => f.id === D)?.attributes.name).toBe('後の Q 直轄領');
    // Q の下に居る記録は、改名の前の年も「Q 直轄領」になる（Q の直轄領として名前を揃える）。
    expect(featuresAt(renamed, 2100).find((f) => f.id === D)?.attributes.name).toBe('Q 直轄領');
    expect(featuresAt(renamed, 1000).find((f) => f.id === D)?.attributes.name).toBe('P 直轄領');
  });

  it('ダイアログで既定の名前と同じ文字を入れたときは、付けなかったときと同じく上位領域の改名に付いて行く', () => {
    const s0 = reparent(PLAIN, 1000, 'P 直轄領');
    const renamed = committed(renameAt(s0, P, 3500, '後の P'));
    expect(ddName(renamed, 3600)).toBe('後の P 直轄領');
  });

  it('右の欄で直轄領を既定の名前に戻すと、上位領域が後の年に改名済みでも、その年から付いて行く（審査の低い指摘 1）', () => {
    const s0 = reparent(RENAMED_LATER, 1000, '王領');
    expect(ddName(s0, 3600)).toBe('王領');
    const back = committed(renameAt(s0, ddIdOf(s0, 1000), 1000, 'P 直轄領'));
    expect(ddName(back, 2000)).toBe('P 直轄領');
    expect(ddName(back, 3600)).toBe('後の P 直轄領');
  });

  it('上位領域を先に改名してから直轄領に名前を付けても、付けた年から先の全部の年でその名前（審査の低い指摘 2）', () => {
    const s0 = reparent(RENAMED_LATER, 1000);
    expect(ddName(s0, 3600)).toBe('後の P 直轄領');
    const named = committed(renameAt(s0, ddIdOf(s0, 1000), 1000, '王領'));
    expect(ddName(named, 2000)).toBe('王領');
    expect(ddName(named, 3600)).toBe('王領');
  });

  it('上位領域が後の年に改名済みのとき、ダイアログで既定と同じ文字を入れても、空欄と同じく改名の年から付いて行く（審査の低い指摘 3）', () => {
    const s0 = reparent(RENAMED_LATER, 1000, 'P 直轄領');
    expect(ddName(s0, 3600)).toBe('後の P 直轄領');
  });
});

describe('直轄領の色は、上位領域の色に付いて行く（所有者の答え 2026-12-11）', () => {
  const RED = createColorInfo(false, '#aa0000', '#bb0000', '#cc0000');
  const BLUE = createColorInfo(false, '#0000aa', '#0000bb', '#0000cc');
  const ddColor = (root: DomainProject, year: number): ColorInfo | undefined =>
    featuresAt(root, year).find((f) => isDirectDomainLeaf(f) && f.parentId === P)?.color;
  function recolorAt(root: DomainRoot, id: FeatureId, year: number, color: ColorInfo): DomainRoot {
    const f = featuresAt(root, year).find((x) => x.id === id)!;
    return committed(
      createLiveEditBinding({ getRoot: () => root }).startProcess(
        createEditProposal(id, Y(year), { feature: withColor(f, color), vertices: [] }),
      ),
    );
  }

  it('直轄領を作った後で上位領域の色を変えると、その年から直轄領の色も変わる', () => {
    const s0 = reparent(PLAIN, 1000);
    const recolored = recolorAt(s0, P, 3500, RED);
    expect(ddColor(recolored, 2000)).toEqual(COLOR);
    expect(ddColor(recolored, 3600)).toEqual(RED);
    expect(issues(recolored)).toEqual([]);
    expect(ddColor(reopen(recolored), 3600)).toEqual(RED);
  });

  it('右の欄で直轄領の色を直していれば、上位領域の色を変えても直した色のまま。上位領域と同じ色に戻すと、また付いて行く', () => {
    const s0 = reparent(PLAIN, 1000);
    const dd = ddIdOf(s0, 1000);
    const own = recolorAt(s0, dd, 1000, BLUE);
    const recolored = recolorAt(own, P, 3500, RED);
    expect(ddColor(recolored, 3600)).toEqual(BLUE);
    expect(ddColor(reopen(recolored), 3600)).toEqual(BLUE);
    const back = recolorAt(own, dd, 1000, COLOR);
    expect(ddColor(recolorAt(back, P, 3500, RED), 3600)).toEqual(RED);
  });

  it('自動の塗り分けが付けた色は、上位領域の改名・直轄領の名前の直しでは変わらず、上位領域の色を変えた年から付いて行く（所有者の答え 2026-12-13）', () => {
    // 自動の塗り分けは「利用者が色を直した」印を立てずに、直轄領の色だけを書く。
    const s0 = reparent(PLAIN, 1000);
    const dd = ddIdOf(s0, 1000);
    const auto: DomainRoot = {
      ...s0,
      histories: s0.histories.map((h) =>
        h.featureId !== dd
          ? h
          : {
              ...h,
              series: {
                entries: h.series.entries.map((e) =>
                  withEntrySnapshot(
                    e,
                    createAnchorSnapshot(
                      e.anchor.snapshot.features.map((f) => (f.id === dd ? withColor(f, BLUE) : f)),
                      e.anchor.snapshot.vertices,
                    ),
                  ),
                ),
              },
            },
      ),
    };
    const renamed = committed(renameAt(auto, P, 2000, '王国'));
    expect([ddName(renamed, 2100), ddColor(renamed, 1500), ddColor(renamed, 2100)]).toEqual(['王国 直轄領', BLUE, BLUE]);
    const again = committed(renameAt(renamed, P, 2000, '帝国'));
    expect([ddName(again, 2100), ddColor(again, 2100)]).toEqual(['帝国 直轄領', BLUE]);
    expect(ddColor(committed(renameAt(auto, dd, 1000, '王領')), 1500)).toEqual(BLUE);
    const recolored = recolorAt(renamed, P, 3500, RED);
    expect([ddColor(recolored, 2100), ddColor(recolored, 3600)]).toEqual([BLUE, RED]);
    const earlier = recolorAt(renamed, P, 1500, RED);
    expect([ddColor(earlier, 1200), ddColor(earlier, 1600), ddColor(earlier, 2100)]).toEqual([BLUE, RED, RED]);
    expect(issues(recolored)).toEqual([]);
  });

  describe('自動配色を許可した直轄領の許可を外し、通常表示色を上位領域と同じ色に戻す（B539）', () => {
    // 自動配色が付けた色。選択表示色も自動配色が書く。
    const AUTO = createColorInfo(true, '#f28e2b', '#ffbc7a', RED.borderColor);
    const colored = (selectedColor: string): ColorInfo =>
      createColorInfo(false, RED.fillColor, selectedColor, RED.borderColor);
    /** 上位領域が赤で、直轄領が自動配色の記録（許可を入れた保存で印が立っている）。 */
    const autoColored = (): { readonly root: DomainRoot; readonly dd: FeatureId } => {
      const red = recolorAt(reparent(PLAIN, 1000), P, 1000, RED);
      const dd = ddIdOf(red, 1000);
      return { root: recolorAt(red, dd, 1000, AUTO), dd };
    };

    it('自動配色が残した選択表示色が違っていても、戻した後は上位領域の色に付いて行く', () => {
      const { root, dd } = autoColored();
      const back = recolorAt(root, dd, 1000, colored(AUTO.selectedColor));
      expect(ddColor(back, 1000)).toEqual(RED);
      expect(ddColor(recolorAt(back, P, 1000, BLUE), 1000)).toEqual(BLUE);
    });

    it('同じ保存で選択表示色も自分で直したなら、直した色を守る', () => {
      const { root, dd } = autoColored();
      const own = colored('#123456');
      const saved = recolorAt(root, dd, 1000, own);
      expect(ddColor(recolorAt(saved, P, 1000, BLUE), 1000)).toEqual(own);
    });

    it('前の保存で直した選択表示色は、通常表示色だけを上位領域と同じ色に戻しても守る', () => {
      const { root, dd } = autoColored();
      const violet = recolorAt(root, dd, 1000, createColorInfo(false, '#00ff00', '#123456', RED.borderColor));
      const saved = recolorAt(violet, dd, 1000, colored('#123456'));
      expect(ddColor(recolorAt(saved, P, 1000, BLUE), 1000)).toEqual(colored('#123456'));
    });
  });

  it('直轄領の名前を直しても、色は上位領域に付いて行く（名前と色の印は別）', () => {
    const s0 = reparent(PLAIN, 1000);
    const named = committed(renameAt(s0, ddIdOf(s0, 1000), 1000, '王領'));
    const recolored = recolorAt(named, P, 3500, RED);
    expect(ddName(recolored, 3600)).toBe('王領');
    expect(ddColor(recolored, 3600)).toEqual(RED);
  });
});

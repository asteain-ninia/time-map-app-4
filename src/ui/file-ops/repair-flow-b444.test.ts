import { describe, expect, it } from 'vitest';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { withLeafShape } from '../../domain/feature';
import { RING_VIOLATION } from '../../domain/ring-hierarchy';
import { detectRecordsOutsideOwnSeries } from '../../domain/persistence/consistency';
import { asRingId } from '../../domain/ids';
import { createShape, createHoleRing, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, type Vertex } from '../../domain/vertex';
import { lineFeature, CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { applyRepairWithReport, checkConsistency, INCONSISTENCY, REPAIR_OPTION, type DomainProject } from '../../domain/persistence/index';
import { applyChosenRepairs, buildRepairRows, defaultRepairChoices, REPAIR_OUTCOME, stillDetected } from './repair-flow';

const start = timePointYear(1000);
const a = lineFeature('a','A');
const b = lineFeature('b','B');
const shared = a.vertices[0]!.id;
const lineB = { ...b.feature, vertexIds: [shared, b.vertices[1]!.id] };
const bBodies = [createVertex(shared, {lon: 1, lat: 0}), b.vertices[1]!];
const history = (owner: string, name: string, feature: Feature, vertices: readonly Vertex[]): DomainProject['histories'][number] =>
  ({ featureId: fid(owner), series: { entries: [{ start, end: null, anchor: anchorOf(name,[feature],vertices) }] } });

describe('B444: 再検査で残る不整合の中身', () => {
  it('孤立した系列の写しが消えても同じ共有頂点の座標の食い違いが残れば直す', () => {
    const raw: DomainProject = { histories: [
      history('a','a-own',a.feature,a.vertices),
      history('orphan','a-copy',a.feature,a.vertices),
      history('b','b-own',lineB,bBodies),
    ], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    const report=checkConsistency(raw,CAL);
    const orphan=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.OrphanHistory)!;
    const row=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.VertexCoordinateDivergence)!;
    expect(row.featureIds).toEqual([fid('a'),fid('a'),fid('b')]);
    const interim=applyRepairWithReport(raw,orphan,REPAIR_OPTION.MaterializeOrphanHistory,CAL).project;
    const remaining=checkConsistency(interim,CAL).inconsistencies.find(i=>i.kind===INCONSISTENCY.VertexCoordinateDivergence)!;
    expect(remaining.featureIds).toEqual([fid('a'),fid('b')]);
    expect(remaining.detail).toBe(row.detail);
    const rows=buildRepairRows(report,{project:raw,calendar:CAL});
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if(result.outcome!==REPAIR_OUTCOME.Applied) throw new Error(result.outcome);
    expect(checkConsistency(result.project,CAL).inconsistencies).toEqual([]);
    expect(result.project.histories.map(h=>h.featureId)).toEqual([fid('a'),fid('b')]);
  });

  it('消えた写し側だけが違い、本物の共有頂点が一致する時は追加の修復をしない', () => {
    const raw: DomainProject = { histories:[
      history('a','a-own',a.feature,a.vertices),
      history('orphan','a-copy',a.feature,[createVertex(shared,{lon:1,lat:0}),a.vertices[1]!]),
      history('b','b-own',lineB,[a.vertices[0]!,b.vertices[1]!]),
    ],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    const report=checkConsistency(raw,CAL);
    expect(report.inconsistencies.some(i=>i.kind===INCONSISTENCY.VertexCoordinateDivergence)).toBe(true);
    const rows=buildRepairRows(report,{project:raw,calendar:CAL});
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if(result.outcome!==REPAIR_OUTCOME.Applied) throw new Error(result.outcome);
    expect(result.project.histories.map(h=>h.featureId)).toEqual([fid('a'),fid('b')]);
    expect(result.project.histories[0]!.series.entries[0]!.anchor.snapshot.vertices.byId.get(shared)?.coordinate)
      .toEqual(a.vertices[0]!.coordinate);
  });

  it('欠けた頂点の記述の並びが変わっても同じ地物の欠けが残る行は飛ばさない', () => {
    const firstMissing = a.vertices[0]!.id, secondMissing=a.vertices[1]!.id;
    const raw: DomainProject = { histories:[
      history('orphan','copy',a.feature,[]),
      history('a','own',a.feature,[]),
      history('b','independent',b.feature,b.vertices),
    ], settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    const report=checkConsistency(raw,CAL);
    const orphan=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.OrphanHistory)!;
    const missing=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.MissingVertexReference)!;
    expect(missing.detail).toBe(`missing:${firstMissing},${secondMissing}`);
    // 同じ2つの頂点を逆順で記す旧報告。実際の修復で写しが整理された後は検出順が正順になる。
    const original={...missing,detail:`missing:${secondMissing},${firstMissing}`};
    const rows=buildRepairRows({ok:false,inconsistencies:[orphan,original]},{project:raw,calendar:CAL});
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if(result.outcome!==REPAIR_OUTCOME.Applied)throw new Error(result.outcome);
    expect(result.project.histories.map(h=>h.featureId)).toEqual([fid('b')]);
  });

  it('欠けがすべて別の頂点の問題に置き換わった行は勝手に除外せず聞き直す', () => {
    const raw: DomainProject = { histories:[
      history('orphan','copy',a.feature,[a.vertices[0]!]),
      history('a','own',a.feature,[a.vertices[0]!]),
    ], settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    const report=checkConsistency(raw,CAL);
    const orphan=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.OrphanHistory)!;
    const missing=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.MissingVertexReference)!;
    expect(missing.missingVertexIds).toEqual([a.vertices[1]!.id]);
    // 古い行の欠けた点は別。地物が同じというだけでは除外の同一性にならない。
    const original={...missing,detail:`missing:${a.vertices[0]!.id}`,missingVertexIds:[a.vertices[0]!.id]};
    const rows=buildRepairRows({ok:false,inconsistencies:[orphan,original]},{project:raw,calendar:CAL});
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Unresolved);
    if(result.outcome!==REPAIR_OUTCOME.Unresolved)throw new Error(result.outcome);
    expect(result.project.histories.map(h=>h.featureId)).toEqual([fid('a')]);
    expect(result.remaining.inconsistencies.some(i=>i.kind===INCONSISTENCY.MissingVertexReference)).toBe(true);
  });

  it.each([false,true])('輪の違反の並びだけ変わったか別の違反かで、除外を使うか分ける (%s)', (unrelated) => {
    const outer=leafTile('L',0,0,10,10), inner=leafTile('inner',2,2,2,2), another=leafTile('other',5,5,2,2);
    if(outer.feature.kind!=='leaf')throw new Error('leaf');
    const ring=outer.feature.shape.rings[0]!;
    const nested=createTerritoryRing(asRingId('nested'),inner.vertices.map(v=>v.id),ring.id);
    const hole=createHoleRing(asRingId('hole'),another.vertices.map(v=>v.id),asRingId('not-there'));
    const leaf=withLeafShape(outer.feature,createShape([ring,nested,hole]));
    const vertices=[...outer.vertices,...inner.vertices,...another.vertices];
    const raw:DomainProject={histories:[
      history('orphan','copy',leaf,vertices),history('L','own',leaf,vertices),
    ],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS};
    const report=checkConsistency(raw,CAL);
    const orphan=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.OrphanHistory)!;
    const invalid=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.RingHierarchyInvalid)!;
    expect(invalid.ringViolations?.length).toBeGreaterThan(1);
    const old=unrelated
      ? {...invalid,ringViolations:[{...invalid.ringViolations![0]!,ringId:asRingId('unrelated')}]}
      : {...invalid,detail:invalid.ringViolations![1]!.kind,ringViolations:[...invalid.ringViolations!].reverse()};
    const rows=buildRepairRows({ok:false,inconsistencies:[orphan,old]},{project:raw,calendar:CAL});
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(unrelated?REPAIR_OUTCOME.Unresolved:REPAIR_OUTCOME.Applied);
    if(result.outcome===REPAIR_OUTCOME.Incomplete)throw new Error(result.outcome);
    expect(result.project.histories.map(h=>h.featureId)).toEqual(unrelated?[fid('L')]:[]);
  });

  it.each([RING_VIOLATION.SiblingsOverlap,RING_VIOLATION.EnclavesOverlap])('重なった輪の組の前後だけが逆の行も同じ違反として修復する (%s)', kind => {
    const outer=leafTile('L',0,0,10,10), first=leafTile('first',2,2,4,4), second=leafTile('second',4,4,4,4);
    if(outer.feature.kind!=='leaf') throw new Error('leaf expected');
    const root=outer.feature.shape.rings[0]!;
    const rings=kind===RING_VIOLATION.SiblingsOverlap
      ? [root,createHoleRing(asRingId('one'),first.vertices.map(v=>v.id),root.id),
        createHoleRing(asRingId('two'),second.vertices.map(v=>v.id),root.id)]
      : [createTerritoryRing(asRingId('one'),first.vertices.map(v=>v.id)),
        createTerritoryRing(asRingId('two'),second.vertices.map(v=>v.id))];
    const leaf=withLeafShape(outer.feature,createShape(rings));
    const vertices=[...outer.vertices,...first.vertices,...second.vertices];
    const raw:DomainProject={histories:[history('orphan','copy',leaf,vertices),history('L','own',leaf,vertices)],
      settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS};
    const report=checkConsistency(raw,CAL);
    const orphan=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.OrphanHistory)!;
    const invalid=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.RingHierarchyInvalid)!;
    const violation=invalid.ringViolations!.find(v=>v.kind===kind)!;
    expect(violation.relatedRingId).toBeDefined();
    const reversed={...violation,ringId:violation.relatedRingId!,relatedRingId:violation.ringId};
    const old={...invalid,ringViolations:[reversed]};
    const rows=buildRepairRows({ok:false,inconsistencies:[orphan,old]},{project:raw,calendar:CAL});
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if(result.outcome!==REPAIR_OUTCOME.Applied) throw new Error(result.outcome);
    expect(result.project.histories).toEqual([]);
  });

  it('重複した歴史の行は置き場・年ごとの行より先に修復し、再照合に届かない', () => {
    const mixed = {featureId:fid('a'),series:{entries:[{start,end:null,
      anchor:anchorOf('mixed',[a.feature,b.feature],[...a.vertices,...b.vertices])}]}};
    const raw:DomainProject={histories:[mixed,
      history('a','duplicate',a.feature,a.vertices),history('b','own',b.feature,b.vertices),
      history('orphan','copy',a.feature,a.vertices)],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS};
    const report=checkConsistency(raw,CAL);
    const rows=buildRepairRows(report,{project:raw,calendar:CAL});
    const kinds=rows.map(r=>r.inconsistency.kind);
    const duplicate=kinds.indexOf(INCONSISTENCY.DuplicateOwnerHistory);
    const placement=kinds.indexOf(INCONSISTENCY.RecordOutsideOwnSeries);
    expect(duplicate).toBeGreaterThanOrEqual(0);
    expect(placement).toBeGreaterThan(duplicate);
    expect(rows.slice(0,duplicate+1).every(r=>r.inconsistency.atTime===undefined)).toBe(true);
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if(result.outcome!==REPAIR_OUTCOME.Applied) throw new Error(result.outcome);
    expect(checkConsistency(result.project,CAL).inconsistencies).toEqual([]);
    expect(result.project.histories.map(h=>h.featureId)).toEqual([fid('a'),fid('b')]);
  });

  it('置き場の行は写しの数・順序ではなく系列の持ち主で決める', () => {
    const c=lineFeature('c','C');
    const ownerWith = (owner: string, features: readonly Feature[]) => ({
      featureId:fid(owner),series:{entries:[{start,end:null,anchor:anchorOf(owner,features,[...a.vertices,...b.vertices,...c.vertices])}]},
    });
    const original=detectRecordsOutsideOwnSeries([ownerWith('a',[a.feature,b.feature,c.feature])])[0]!;
    const remaining=detectRecordsOutsideOwnSeries([ownerWith('a',[a.feature,c.feature])])[0]!;
    const other=detectRecordsOutsideOwnSeries([ownerWith('c',[c.feature,a.feature])])[0]!;
    expect(original.featureIds).toEqual([fid('a'),fid('b'),fid('c')]);
    expect(remaining.featureIds).toEqual([fid('a'),fid('c')]);
    expect(stillDetected(original,[remaining])).toBe(true);
    // 集合が同じでも持ち主が違えば別の行。
    expect(stillDetected(remaining,[other])).toBe(false);
  });

  it('孤立した写し由来の頂点の食い違いが解けたら、別の頂点の食い違いで代用しない', () => {
    const second=a.vertices[1]!.id;
    const lineBoth={...b.feature,vertexIds:[shared,second]};
    const raw:DomainProject={histories:[
      history('a','own',a.feature,a.vertices),
      history('orphan','copy',a.feature,[createVertex(shared,{lon:1,lat:0}),a.vertices[1]!]),
      history('b','own',lineBoth,[a.vertices[0]!,createVertex(second,{lon:12,lat:1})]),
    ],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS};
    const report=checkConsistency(raw,CAL);
    const orphan=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.OrphanHistory)!;
    const divergences=report.inconsistencies.filter(i=>i.kind===INCONSISTENCY.VertexCoordinateDivergence);
    const resolved=divergences.find(i=>i.detail===`vertex:${shared}`)!;
    const remaining=divergences.find(i=>i.detail===`vertex:${second}`)!;
    expect(resolved).toBeDefined();expect(remaining).toBeDefined();
    const interim=applyRepairWithReport(raw,orphan,REPAIR_OPTION.MaterializeOrphanHistory,CAL).project;
    const after=checkConsistency(interim,CAL).inconsistencies.filter(i=>i.kind===INCONSISTENCY.VertexCoordinateDivergence);
    expect(after.map(i=>i.detail)).toEqual([remaining.detail]);
    const rows=buildRepairRows({ok:false,inconsistencies:[orphan,resolved]},{project:raw,calendar:CAL});
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Unresolved);
    if(result.outcome!==REPAIR_OUTCOME.Unresolved) throw new Error(result.outcome);
    expect(result.remaining.inconsistencies.filter(i=>i.kind===INCONSISTENCY.VertexCoordinateDivergence).map(i=>i.detail))
      .toEqual([remaining.detail]);
  });

  it('孤立した写し側だけが欠け、本物に欠けがないなら本物を除外しない', () => {
    const raw: DomainProject={ histories:[
      history('orphan','bad-copy',a.feature,[]),
      history('a','own',a.feature,a.vertices),
      history('b','independent',b.feature,b.vertices),
    ], settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    const report=checkConsistency(raw,CAL);
    const rows=buildRepairRows(report,{project:raw,calendar:CAL});
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if(result.outcome!==REPAIR_OUTCOME.Applied)throw new Error(result.outcome);
    expect(result.project.histories.map(h=>h.featureId)).toEqual([fid('a'),fid('b')]);
  });
});

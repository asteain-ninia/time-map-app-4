import { describe, expect, it } from 'vitest';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { withLeafShape } from '../../domain/feature';
import { asRingId } from '../../domain/ids';
import { createShape, createHoleRing, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, type Vertex } from '../../domain/vertex';
import { lineFeature, CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../../domain/persistence/fixtures';
import { applyRepairWithReport, checkConsistency, INCONSISTENCY, REPAIR_OPTION, type DomainProject } from '../../domain/persistence/index';
import { applyChosenRepairs, buildRepairRows, defaultRepairChoices, REPAIR_OUTCOME } from './repair-flow';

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
    ], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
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
    ],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP };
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
    ], settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP };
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
    ], settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP };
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
    ],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP};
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

  it('孤立した写し側だけが欠け、本物に欠けがないなら本物を除外しない', () => {
    const raw: DomainProject={ histories:[
      history('orphan','bad-copy',a.feature,[]),
      history('a','own',a.feature,a.vertices),
      history('b','independent',b.feature,b.vertices),
    ], settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP };
    const report=checkConsistency(raw,CAL);
    const rows=buildRepairRows(report,{project:raw,calendar:CAL});
    const result=applyChosenRepairs(raw,rows,defaultRepairChoices(rows),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if(result.outcome!==REPAIR_OUTCOME.Applied)throw new Error(result.outcome);
    expect(result.project.histories.map(h=>h.featureId)).toEqual([fid('a'),fid('b')]);
  });
});

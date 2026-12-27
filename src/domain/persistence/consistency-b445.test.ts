import { describe, expect, it } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createAggregateFeature, createLeafFeature, withParentId } from '../feature';
import { asFeatureId } from '../ids';
import { createVertexStore } from '../vertex';
import { checkConsistency, checkHierarchyOverTime, INCONSISTENCY, NEVER_EXISTS_DETAIL } from './consistency';
import { applyRepairWithReport, REPAIR_OPTION } from './repair';
import { checkBeforeSave, PRE_SAVE_PROBLEM } from './pre-save';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory, squareLeaf } from './fixtures';
import type { DomainProject } from './serialize';

const id = asFeatureId;
const color=createColorInfo(true,'#101010','#202020','#303030');
const child = squareLeaf('C','子',0,0);
const guest = squareLeaf('X','写し',30,0);
const parent = createAggregateFeature(id('P'),createBasicAttributes('親',0,1),color);
const empty = createVertexStore([]);
const dangling = (project: DomainProject) => checkConsistency(project,CAL).inconsistencies.filter(i=>i.detail==='dangling-parent');

describe('B445: 孤立した歴史と本物の上位領域が同じ持ち主番号の時の診断', () => {
  it('先の孤立した歴史を取り除けば本物の親が残る時は余分な所属の行を出さない', () => {
    const raw: DomainProject={ settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[
      singleAnchorHistory('P',[guest.feature],createVertexStore(guest.vertices)),
      singleAnchorHistory('P',[parent],empty),
      singleAnchorHistory('C',[withParentId(child.feature,id('P'))],createVertexStore(child.vertices)),
    ], uiSettings: DEFAULT_UI_SETTINGS };
    const rows=checkConsistency(raw,CAL).inconsistencies;
    expect(rows.filter(i=>i.kind===INCONSISTENCY.OrphanHistory)).toHaveLength(1);
    expect(rows.filter(i=>i.kind===INCONSISTENCY.DuplicateOwnerHistory)).toHaveLength(1);
    expect(dangling(raw)).toEqual([]);
    expect(checkHierarchyOverTime(raw.histories,CAL).filter(i=>i.detail==='dangling-parent')).toEqual([]);
    const orphan=rows.find(i=>i.kind===INCONSISTENCY.OrphanHistory)!;
    for(const option of [REPAIR_OPTION.MaterializeOrphanHistory,REPAIR_OPTION.DropOrphanHistory]){
      const repaired=applyRepairWithReport(raw,orphan,option,CAL).project;
      expect(checkConsistency(repaired,CAL).inconsistencies).toEqual([]);
      const c=repaired.histories.find(h=>h.featureId===id('C'))!.series.entries[0]!.anchor.snapshot.features[0]!;
      expect(c.parentId).toBe(id('P'));
    }
  });

  it('同じ形で直轄領の診断も余分に増やさず、修復後の親に所属したまま残る', () => {
    if(child.feature.kind!=='leaf') throw new Error('leaf expected');
    const direct=createLeafFeature(child.feature.id,child.feature.attributes,child.feature.color,child.feature.shape,
      {parentId:id('P'),directDomain:true});
    const raw:DomainProject={settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[
      singleAnchorHistory('P',[guest.feature],createVertexStore(guest.vertices)),
      singleAnchorHistory('P',[parent],empty),
      singleAnchorHistory('C',[direct],createVertexStore(child.vertices)),
    ], uiSettings: DEFAULT_UI_SETTINGS};
    const report=checkConsistency(raw,CAL);
    expect(report.inconsistencies.some(i=>i.detail==='dangling-parent' || i.detail===NEVER_EXISTS_DETAIL.DirectDomain)).toBe(false);
    expect(checkBeforeSave(raw,CAL).some(p=>p.kind===PRE_SAVE_PROBLEM.NeverExists && p.featureId===id('C'))).toBe(false);
    const orphan=report.inconsistencies.find(i=>i.kind===INCONSISTENCY.OrphanHistory)!;
    const repaired=applyRepairWithReport(raw,orphan,REPAIR_OPTION.MaterializeOrphanHistory,CAL).project;
    expect(checkConsistency(repaired,CAL).inconsistencies).toEqual([]);
    expect(repaired.histories.find(h=>h.featureId===id('C'))!.series.entries[0]!.anchor.snapshot.features[0])
      .toMatchObject({parentId:id('P'),directDomain:true});
  });

  it('持ち主の居る先の歴史が残るB361では、後の重複の中だけにいる別の親は依然として壊れた参照', () => {
    const a=squareLeaf('A','先',40,0);
    const raw:DomainProject={settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[
      singleAnchorHistory('A',[a.feature],createVertexStore(a.vertices)),
      singleAnchorHistory('A',[a.feature,parent],createVertexStore(a.vertices)),
      singleAnchorHistory('C',[withParentId(child.feature,id('P'))],createVertexStore(child.vertices)),
    ], uiSettings: DEFAULT_UI_SETTINGS};
    expect(dangling(raw).map(i=>i.featureIds)).toContainEqual([id('C')]);
  });

  it('本物の系列が写しも抱える複合破損では、置き場を揃えるまで親の診断を省かない', () => {
    const raw:DomainProject={settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[
      singleAnchorHistory('P',[guest.feature],createVertexStore(guest.vertices)),
      singleAnchorHistory('P',[parent,withParentId(child.feature,id('P'))],createVertexStore(child.vertices)),
      singleAnchorHistory('C',[withParentId(child.feature,id('P'))],createVertexStore(child.vertices)),
    ], uiSettings: DEFAULT_UI_SETTINGS};
    expect(dangling(raw).map(i=>i.featureIds)).toContainEqual([id('C')]);
  });

  it('孤立した系列、写しを抱える本物、きれいな本物の順でも最後の本物だけを数えない', () => {
    const raw: DomainProject = {settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[
      singleAnchorHistory('P',[guest.feature],createVertexStore(guest.vertices)),
      singleAnchorHistory('P',[parent,withParentId(child.feature,id('P'))],createVertexStore(child.vertices)),
      singleAnchorHistory('P',[parent],empty),
      singleAnchorHistory('C',[withParentId(child.feature,id('P'))],createVertexStore(child.vertices)),
    ], uiSettings: DEFAULT_UI_SETTINGS};
    expect(dangling(raw).map(i=>i.featureIds)).toContainEqual([id('C')]);
    expect(checkHierarchyOverTime(raw.histories,CAL).filter(i=>i.detail==='dangling-parent').map(i=>i.featureIds))
      .toContainEqual([id('C')]);
    // 先に残る本物がきれいなら、同じ3系列でも親は数える。
    const cleanFirst={...raw,histories:[raw.histories[0]!,raw.histories[2]!,raw.histories[1]!,raw.histories[3]!]};
    expect(dangling(cleanFirst)).toEqual([]);
  });

  it('孤立した歴史だけで本物の上位領域が無ければ壊れた参照を出す', () => {
    const raw:DomainProject={settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[
      singleAnchorHistory('P',[guest.feature],createVertexStore(guest.vertices)),
      singleAnchorHistory('C',[withParentId(child.feature,id('P'))],createVertexStore(child.vertices)),
    ], uiSettings: DEFAULT_UI_SETTINGS};
    expect(dangling(raw).map(i=>i.featureIds)).toContainEqual([id('C')]);
  });
});

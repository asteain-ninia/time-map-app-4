import { describe,expect,it } from 'vitest';
import { parentNone } from '../../domain/affiliation/decision';
import { AFFILIATION_STATUS,buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { PROCESS_STATUS } from '../../domain/consistency';
import { createIdGeneratorState } from '../../domain/id-generator';
import { B191_ABSENT_YEAR,B191_CHILD,B191_PARENT,B191_RETURNED_YEAR,b191Root } from '../../domain/hierarchy/fixtures-b191';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { createLiveAffiliationBinding } from '../consistency-binding';
import { featuresAt,verticesAt } from '../live-lookup';
import { fid,history,leafTile } from '../../domain/deletion/fixtures';
import { withName } from '../../domain/attributes';
import { asAnchorId } from '../../domain/ids';
import type { DomainProject,FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear,timePointYearMonthDay } from '../../domain/time/time-point';
import { buildEmptyProject } from '../file-ops/save-context';
import { affiliationRecordChanges, affiliationRecordPreview } from './fixtures-record-preview';
import { REPARENT_STRINGS } from './strings';

const calendar=getCalendar('gregorian');
const a=leafTile('a',0,0,10,10), b=leafTile('b',20,0,10,10);
const root=(histories: readonly FeatureHistory[]): DomainProject=>({...buildEmptyProject(),histories});
const one=history('a',[{year:1000,features:[a.feature],vertices:a.vertices}]);
const two=history('a',[{year:1000,features:[a.feature],vertices:a.vertices},{year:1200,features:[a.feature],vertices:a.vertices}]);

describe('B466: 確定前後の記録の同一性と文',()=>{
  it('同じ根の記録は増えるとも減るとも言わない',()=>{
    expect(affiliationRecordPreview(root([one]),root([one]),calendar)).toEqual([REPARENT_STRINGS.previewRecordsUnchanged]);
  });
  it('同じ持ち主・同じ時点なら錨IDが変わっても新しい記録の年ではない',()=>{
    const e=one.series.entries[0]!;
    const next={...one,series:{entries:[{...e,anchor:{...e.anchor,id:asAnchorId('different')}}]}};
    expect(affiliationRecordChanges(root([one]),root([next]),calendar)?.map(c=>c.kind)).toEqual(['changed']);
    expect(affiliationRecordPreview(root([one]),root([next]),calendar)).toEqual(['「leaf-a」の1000年の記録を直します。']);
    const precision={...one,series:{entries:[{...e,start:timePointYearMonthDay(1000,1,1)}]}};
    expect(affiliationRecordChanges(root([one]),root([precision]),calendar)?.map(c=>c.kind)).toEqual(['changed']);
  });
  it('増える年と、なくなる年をそれぞれ区別する',()=>{
    expect(affiliationRecordChanges(root([one]),root([two]),calendar)?.map(c=>[c.kind,c.at.year])).toContainEqual(['added',1200]);
    // 所有者裁定 2026-12-23: 記録を、の読点は入れない。新設と除去の文を固定する。
    expect(affiliationRecordPreview(root([one]),root([two]),calendar)).toContain('1200年の記録を「leaf-a」に新しく作ります。');
    expect(affiliationRecordPreview(root([two]),root([one]),calendar)).toContain('1200年の記録を「leaf-a」から取り除きます。');
    expect(affiliationRecordChanges(root([two]),root([one]),calendar)?.map(c=>[c.kind,c.at.year])).toContainEqual(['removed',1200]);
    expect(affiliationRecordChanges(root([one]),root([]),calendar)?.map(c=>[c.kind,c.owner,c.at.year])).toEqual([['removed',fid('a'),1000]]);
  });
  it('名前だけ変わる記録は新設・除去・別の内容変更と混同しない',()=>{
    const e=one.series.entries[0]!;
    const f=e.anchor.snapshot.features[0]!;
    const next={...one,series:{entries:[{...e,anchor:{...e.anchor,snapshot:{...e.anchor.snapshot,features:[{...f,attributes:withName(f.attributes,'新名')}]}}}]}};
    const changes=affiliationRecordChanges(root([one]),root([next]),calendar);
    expect(changes?.map(c=>[c.kind,c.oldName,c.name])).toEqual([['renamed',f.attributes.name,'新名']]);
    expect(affiliationRecordPreview(root([one]),root([next]),calendar)).toEqual([
      REPARENT_STRINGS.previewRecordRename('1000年',f.attributes.name,'新名'),
    ]);
  });
  it('別の地物で同年の記録が新しく生まれても既存の地物には増えない',()=>{
    const newB=history('b',[{year:1000,features:[b.feature],vertices:b.vertices}]);
    expect(affiliationRecordChanges(root([one]),root([one,newB]),calendar)?.map(c=>[c.kind,c.owner])).toEqual([['added',fid('b')]]);
  });
  it('Q25: 持ち主の並びと改名の有無によらず古い年から表示する',()=>{
    const oldA=history('a',[{year:2000,features:[a.feature],vertices:a.vertices}]);
    const newA=history('a',[{year:2000,features:[{...a.feature,attributes:withName(a.feature.attributes,'改名')}],vertices:a.vertices}]);
    const addedB=history('b',[{year:1000,features:[b.feature],vertices:b.vertices},{year:1500,features:[b.feature],vertices:b.vertices}]);
    const lines=affiliationRecordPreview(root([oldA]),root([newA,addedB]),calendar)!;
    expect(lines.map(line=>line.slice(0,5))).toEqual(['1000年','1500年','2000年']);
  });
  it('曖昧な重複系列・同時点錨は新設か変更かを断定しない',()=>{
    expect(affiliationRecordPreview(root([one,one]),root([one]),calendar)).toBeNull();
    const duplicate={...one,series:{entries:[...one.series.entries,...one.series.entries]}};
    expect(affiliationRecordPreview(root([duplicate]),root([one]),calendar)).toBeNull();
  });
});

it.each([B191_ABSENT_YEAR,B191_RETURNED_YEAR])('B191/B466: P が存在するかに依らず試した錨の差を取る (%i)',year=>{
  const before=b191Root(), at=timePointYear(year);
  const built=buildAffiliationProposalForTargets(featuresAt(before,at),[B191_CHILD],parentNone,{
    idState:createIdGeneratorState(), now:()=>1, reservedIds:collectRawIds(before),vertexStore:verticesAt(before,at),
  });
  if(built.status===AFFILIATION_STATUS.Rejected) throw new Error(built.message);
  const result=createLiveAffiliationBinding({getRoot:()=>before}).startProcess(toAffiliationEditProposal(built.proposal,at));
  if(result.status!==PROCESS_STATUS.Committed) throw new Error(result.status);
  const changes=affiliationRecordChanges(before,result.state,calendar);
  expect(changes).not.toBeNull();
  expect(changes?.some(c=>c.owner===B191_CHILD)).toBe(true);
  if(year===B191_ABSENT_YEAR) expect(changes?.some(c=>c.owner===B191_PARENT && c.kind==='added' && c.at.year===year)).toBe(false);
  const preview=affiliationRecordPreview(before,result.state,calendar);
  expect(preview).not.toBeNull();
  expect(preview?.some(line=>line.includes(String(year)))).toBe(true);
});

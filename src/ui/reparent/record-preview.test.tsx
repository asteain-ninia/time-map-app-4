import { describe,expect,it } from 'vitest';
import { parentExisting,parentNone } from '../../domain/affiliation/decision';
import { AFFILIATION_STATUS,buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { PROCESS_STATUS } from '../../domain/consistency';
import { createIdGeneratorState } from '../../domain/id-generator';
import { B191_ABSENT_YEAR,B191_CHILD,B191_PARENT,B191_RETURNED_YEAR,b191Root } from '../../domain/hierarchy/fixtures-b191';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { createLiveAffiliationBinding } from '../consistency-binding';
import { featuresAt,verticesAt } from '../live-lookup';
import { aggregate,fid,history,leafTile } from '../../domain/deletion/fixtures';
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
    expect(affiliationRecordPreview(root([one]),root([next]),calendar)).toEqual(['「leaf-a」の1000年の記録を変更します。']);
    const precision={...one,series:{entries:[{...e,start:timePointYearMonthDay(1000,1,1)}]}};
    expect(affiliationRecordChanges(root([one]),root([precision]),calendar)?.map(c=>c.kind)).toEqual(['changed']);
  });
  it('増える年と、なくなる年をそれぞれ区別する',()=>{
    expect(affiliationRecordChanges(root([one]),root([two]),calendar)?.map(c=>[c.kind,c.at.year])).toContainEqual(['added',1200]);
    // 所有者裁定 2026-12-23: 記録を、の読点は入れない。新設と除去の文を固定する。
    expect(affiliationRecordPreview(root([one]),root([two]),calendar)).toContain('「leaf-a」に1200年の記録を作成します。');
    expect(affiliationRecordPreview(root([two]),root([one]),calendar)).toContain('「leaf-a」から1200年の記録を削除します。');
    expect(affiliationRecordChanges(root([two]),root([one]),calendar)?.map(c=>[c.kind,c.at.year])).toContainEqual(['removed',1200]);
    expect(affiliationRecordChanges(root([one]),root([]),calendar)?.map(c=>[c.kind,c.owner,c.at.year])).toEqual([['removed',fid('a'),1000]]);
  });
  it('B466: 終わりのある記録を途中で分けても前半の中身が同じなら古い年を直すとは言わない',()=>{
    const prior=history('a',[{year:0,end:3400,features:[a.feature],vertices:a.vertices}]);
    const next=history('a',[
      {year:0,end:3200,features:[a.feature],vertices:a.vertices},
      {year:3200,end:3400,features:[{...a.feature,attributes:withName(a.feature.attributes,'新しい姿')}],vertices:a.vertices},
    ]);
    expect(affiliationRecordChanges(root([prior]),root([next]),calendar)?.map(c=>[c.kind,c.at.year])).toEqual([['added',3200]]);
    expect(affiliationRecordPreview(root([prior]),root([next]),calendar)).toEqual(['「新しい姿」に3200年の記録を作成します。']);
    // 実在する期間を短くする、後半に空白ができる、前半の内容も変わる場合は古い年の変更を残す。
    const shorter=history('a',[{year:0,end:3200,features:[a.feature],vertices:a.vertices}]);
    const gap=history('a',[
      {year:0,end:3100,features:[a.feature],vertices:a.vertices},
      {year:3200,end:3400,features:[a.feature],vertices:a.vertices},
    ]);
    const altered=history('a',[
      {year:0,end:3200,features:[{...a.feature,kindLabel:'別種'}],vertices:a.vertices},
      {year:3200,end:3400,features:[a.feature],vertices:a.vertices},
    ]);
    for(const after of [shorter,gap,altered]){
      expect(affiliationRecordChanges(root([prior]),root([after]),calendar)?.map(c=>[c.kind,c.at.year])).toContainEqual(['changed',0]);
    }
    // 終わりの表記そのものの変更を、分割が無いのに黙って除かない。
    const entry=prior.series.entries[0]!;
    const precision={...prior,series:{entries:[{...entry,end:timePointYearMonthDay(3400,1,1)}]}};
    expect(affiliationRecordChanges(root([prior]),root([precision]),calendar)?.map(c=>[c.kind,c.at.year])).toEqual([['changed',0]]);
  });
  it('B466: 連続する複数の新しい錨、実効の終わり、集約が存在しなくなる反例',()=>{
    const seq=(ends:readonly {year:number;end?:number}[])=>history('a',ends.map(spec=>({...spec,features:[a.feature],vertices:a.vertices})));
    const prior=seq([{year:0},{year:3400}]);
    const next=seq([{year:0,end:3000},{year:3000,end:3200},{year:3200},{year:3400}]);
    // もとの3400年の錨は別のIDにせず保つ。
    const after={...next,series:{entries:[...next.series.entries.slice(0,3),prior.series.entries[1]!]}};
    expect(affiliationRecordChanges(root([prior]),root([after]),calendar)?.map(c=>[c.kind,c.at.year])).toEqual([['added',3000],['added',3200]]);
    const child=leafTile('child',0,0,10,10,'parent');
    const children=history('child',[{year:0,end:3400,features:[child.feature],vertices:child.vertices}]);
    const parent=aggregate('parent',['child']);
    const oldParent=history('parent',[{year:0,end:3400,features:[parent],vertices:[]}]);
    const newParent=history('parent',[
      {year:0,end:3200,features:[parent],vertices:[]},
      {year:3200,end:3400,features:[aggregate('parent',[])],vertices:[]},
    ]);
    const detached=leafTile('child',0,0,10,10);
    const moved=history('child',[
      {year:0,end:3200,features:[child.feature],vertices:child.vertices},
      {year:3200,end:3400,features:[detached.feature],vertices:detached.vertices},
    ]);
    // 記録の区間がつながっていても、後半に下位領域が居なければ集約地物の実在は短くなる。
    expect(affiliationRecordChanges(root([oldParent,children]),root([newParent,moved]),calendar)?.map(c=>[c.kind,c.owner,c.at.year])).toContainEqual(['changed',fid('parent'),0]);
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
    expect(lines.map(line=>line.match(/\d+年/)?.[0])).toEqual(['1000年','1500年','2000年']);
  });
  it('曖昧な重複系列・同時点錨は新設か変更かを断定しない',()=>{
    expect(affiliationRecordPreview(root([one,one]),root([one]),calendar)).toBeNull();
    const duplicate={...one,series:{entries:[...one.series.entries,...one.series.entries]}};
    expect(affiliationRecordPreview(root([duplicate]),root([one]),calendar)).toBeNull();
  });
});

it('B466/H1: 実際の所属変更で終わる国の前半が無変更なら0年の行を出さない',()=>{
  const x=leafTile('x',0,0,10,10,'origin'),y=leafTile('y',20,0,10,10,'origin');
  const z=leafTile('z',40,0,10,10,'destination');
  const before=root([
    history('origin',[{year:0,end:3400,features:[aggregate('origin',['x','y'])],vertices:[]}]),
    history('destination',[{year:0,features:[aggregate('destination',['z'])],vertices:[]}]),
    history('x',[{year:0,features:[x.feature],vertices:x.vertices}]),
    history('y',[{year:0,features:[y.feature],vertices:y.vertices}]),
    history('z',[{year:0,features:[z.feature],vertices:z.vertices}]),
  ]);
  const at=timePointYear(3200), built=buildAffiliationProposalForTargets(featuresAt(before,at),[fid('x')],parentExisting(fid('destination')),{
    idState:createIdGeneratorState(),now:()=>1,reservedIds:collectRawIds(before),vertexStore:verticesAt(before,at),
  });
  if(built.status===AFFILIATION_STATUS.Rejected)throw new Error(built.message);
  const result=createLiveAffiliationBinding({getRoot:()=>before}).startProcess(toAffiliationEditProposal(built.proposal,at));
  if(result.status!==PROCESS_STATUS.Committed)throw new Error(result.status);
  const changes=affiliationRecordChanges(before,result.state,calendar);
  expect(changes).not.toBeNull();
  expect(changes?.some(c=>c.owner===fid('origin')&&c.at.year===0)).toBe(false);
  expect(changes?.some(c=>c.owner===fid('origin')&&c.at.year===3200)).toBe(true);
  expect(featuresAt(result.state,timePointYear(3400)).find(f=>f.id===fid('x'))?.parentId).toBe(fid('destination'));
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

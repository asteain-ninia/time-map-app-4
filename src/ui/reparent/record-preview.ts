// B466: 記録の予告は確定の試しの前後から作る。表示断面から錨の数を推測しない。
// Q25: 構造と自動配色の差分を一度採り、名前の変更では表示だけを作り直す。
import type { AnchorEntry } from '../../domain/anchor-series';
import { FEATURE_KIND, featureDisplayName, isDirectDomainLeaf, withDirectDomainNamedByUser, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import { featuresEqual, type DomainProject, type FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { normalize, type Normalized } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { verticesEqual } from '../../domain/vertex';
import { defaultDirectDomainName } from '../../domain/promotion/direct-domain';
import { parentLookAt } from '../../domain/promotion/direct-domain-follow';
import { directDomainTemplateAt } from '../../domain/promotion/materialize-over-time';
import type { ParentDecision } from '../../domain/affiliation/decision';
import { formatTimePoint } from '../timeline/time-display';
import { REPARENT_STRINGS } from './strings';
import { PREVIEW_AGGREGATE_NAME, PREVIEW_DIRECT_DOMAIN_NAME, type ReparentCommitOptions, type RecordPreviewPresentation } from './preview-decision';
import { maybeComposeAutoRecolor } from '../coloring/recolor-binding';
import type { ReparentPreviewTrial } from './useReparentTool';

type ChangeKind = 'added' | 'removed' | 'changed' | 'renamed';
interface Change {
  readonly kind: ChangeKind;
  readonly owner: FeatureId;
  readonly name: string;
  readonly oldName?: string;
  readonly at: TimePoint;
  readonly recolor?: boolean;
}
interface Delta {
  readonly owner:FeatureId;
  readonly at:TimePoint;
  readonly kind:'added'|'removed'|'paired';
  readonly oldFeature?:Feature | undefined;
  readonly newFeature?:Feature | undefined;
  readonly otherChanged:boolean;
}
interface DisplayLook {
  readonly name:string;
  readonly named:boolean;
}
type DisplayLookOf=(feature:Feature|undefined,owner:FeatureId,at:TimePoint)=>DisplayLook;

function ownerRecord(entry: AnchorEntry, owner: FeatureId): Feature | undefined {
  return entry.anchor.snapshot.features.find(f => f.id === owner);
}

function sameTime(a: TimePoint | null, b: TimePoint | null, calendar: Calendar): boolean {
  if (a === null || b === null) return a === b;
  return a.granularity === b.granularity && normalize(a,calendar) === normalize(b,calendar);
}

function sameVertices(a: AnchorEntry,b: AnchorEntry): boolean {
  const x=a.anchor.snapshot.vertices.byId, y=b.anchor.snapshot.vertices.byId;
  if (x===y) return true;
  if (x.size!==y.size) return false;
  for (const [id,v] of x) {
    const next=y.get(id);
    if (next===undefined || !verticesEqual(v,next)) return false;
  }
  return true;
}

function sameEntryOtherThanOwnerName(a: AnchorEntry,b: AnchorEntry,calendar: Calendar, owner: FeatureId): boolean {
  if (a===b) return true;
  if (a.anchor.id!==b.anchor.id || !sameTime(a.start,b.start,calendar) || !sameTime(a.end,b.end,calendar)) return false;
  const x=a.anchor.snapshot.features,y=b.anchor.snapshot.features;
  return x.length===y.length && x.every((f,i)=>{
    const next=y[i]!;
    const comparable=f.id!==owner || next.id!==owner ? next :
      withDirectDomainNamedByUser({...next,attributes:{...next.attributes,name:f.attributes.name}},f.directDomainNamedByUser===true);
    return featuresEqual(f,comparable);
  }) && sameVertices(a,b);
}

function byTime(history: FeatureHistory | undefined, calendar: Calendar): Map<Normalized,AnchorEntry> | null {
  const index=new Map<Normalized,AnchorEntry>();
  for(const entry of history?.series.entries ?? []) {
    const key=normalize(entry.start,calendar);
    if(index.has(key)) return null;
    index.set(key,entry);
  }
  return index;
}

function historiesOf(root: DomainProject): Map<FeatureId,FeatureHistory> | null {
  const result=new Map<FeatureId,FeatureHistory>();
  for(const h of root.histories) {
    if(result.has(h.featureId)) return null;
    result.set(h.featureId,h);
  }
  return result;
}

/** 同じ持ち主・暦上同じ始まりを対にする。名前と印以外の比較は一度だけ行う。 */
function collectDeltas(before: DomainProject, after: DomainProject, calendar: Calendar): readonly Delta[] | null {
  const left=historiesOf(before),right=historiesOf(after);
  if(left===null || right===null) return null;
  const result: Delta[]=[];
  for(const owner of new Set([...left.keys(),...right.keys()])) {
    const prior=left.get(owner),next=right.get(owner);
    if(prior===next) continue;
    const a=byTime(prior,calendar),b=byTime(next,calendar);
    if(a===null || b===null) return null;
    for(const key of [...new Set([...a.keys(),...b.keys()])].sort((x,y)=>x-y)) {
      const old=a.get(key),now=b.get(key);
      if(old===now) continue;
      const oldFeature=old===undefined ? undefined : ownerRecord(old,owner);
      const newFeature=now===undefined ? undefined : ownerRecord(now,owner);
      if(old===undefined && now!==undefined)result.push({kind:'added',owner,at:now.start,newFeature,otherChanged:true});
      else if(now===undefined && old!==undefined)result.push({kind:'removed',owner,at:old.start,oldFeature,otherChanged:true});
      else if(old!==undefined && now!==undefined){
        const otherChanged=!sameEntryOtherThanOwnerName(old,now,calendar,owner);
        result.push({kind:'paired',owner,at:now.start,oldFeature,newFeature,otherChanged});
      }
    }
  }
  return result;
}

function actualLook(feature:Feature|undefined,owner:FeatureId):DisplayLook {
  return {name:feature===undefined?String(owner):featureDisplayName(feature),named:feature?.directDomainNamedByUser===true};
}

function classify(deltas:readonly Delta[], look:DisplayLookOf=actualLook, recolor=false):readonly Change[] {
  const result:Change[]=[];
  for(const d of deltas){
    const old=look(d.oldFeature,d.owner,d.at),now=look(d.newFeature,d.owner,d.at);
    const common={owner:d.owner,at:d.at,...(recolor?{recolor:true}:{})};
    if(d.kind==='added')result.push({...common,kind:'added',name:now.name});
    else if(d.kind==='removed')result.push({...common,kind:'removed',name:old.name});
    else {
      if(d.oldFeature!==undefined&&d.newFeature!==undefined&&old.name!==now.name)
        result.push({...common,kind:'renamed',oldName:old.name,name:now.name});
      if(d.otherChanged||old.named!==now.named)result.push({...common,kind:'changed',name:d.newFeature===undefined?old.name:now.name});
    }
  }
  return result;
}

export function affiliationRecordChanges(before:DomainProject,after:DomainProject,calendar:Calendar):readonly Change[]|null {
  const deltas=collectDeltas(before,after,calendar);
  return deltas===null?null:classify(deltas);
}

/** 日付の順に、構造の変更と配色で増えた・変わった記録を分けて並べる。 */
function formatChanges(changes:readonly Change[],calendar:Calendar):readonly string[] {
  if(changes.length===0)return [REPARENT_STRINGS.previewRecordsUnchanged];
  const ordered=[...changes].sort((a,b)=>normalize(a.at,calendar)-normalize(b.at,calendar));
  const groups=new Map<string,{kind:ChangeKind;at:string;names:string[];oldName?:string;recolor:boolean}>();
  for(const change of ordered){
    const year=formatTimePoint(change.at),recolor=change.recolor===true;
    const key=JSON.stringify([change.kind,year,recolor,change.kind==='renamed'?change.owner:null,change.oldName]);
    const held=groups.get(key);
    if(held===undefined)groups.set(key,{kind:change.kind,at:year,names:[change.name],recolor,
      ...(change.oldName===undefined?{}:{oldName:change.oldName})});
    else held.names.push(change.name);
  }
  return [...groups.values()].map(({kind,at,names,oldName,recolor})=>{
    const line=kind==='added'?REPARENT_STRINGS.previewRecordsAdded(at,names)
      :kind==='removed'?REPARENT_STRINGS.previewRecordsRemoved(at,names)
      :kind==='changed'?REPARENT_STRINGS.previewRecordsChanged(at,names)
      :REPARENT_STRINGS.previewRecordRename(at,oldName??names[0]!,names[0]!);
    return recolor?REPARENT_STRINGS.previewRecolorRecord(line):line;
  });
}

export function affiliationRecordPreview(before: DomainProject, after: DomainProject, calendar: Calendar): readonly string[] | null {
  const changes=affiliationRecordChanges(before,after,calendar);
  return changes===null?null:formatChanges(changes,calendar);
}

/** 本番の色の塗り直しまで通す。試した命令は履歴に入れない。表示関数は差分だけを保持し、
 * 入力された名前を差し替える際には錨を試さない（仮名のID/記録だけを対象にする）。 */
export function affiliationRecordPresentation(
  before:DomainProject,trial:ReparentPreviewTrial<DomainProject>,calendar:Calendar,
):RecordPreviewPresentation|null{
  const structural=trial.result.state,at=trial.proposal.anchorTime;
  const recolored=maybeComposeAutoRecolor(trial.result.command,before,at).execute(before).state;
  const first=collectDeltas(before,structural,calendar),second=collectDeltas(structural,recolored,calendar);
  if(first===null || second===null)return null;
  // 利用者の既存の名前が仮名と一致するまれな入力で、既存の地物を別の名へ置き換えない。
  if(before.histories.some(h=>h.series.entries.some(e=>e.anchor.snapshot.features.some(f=>
    f.attributes.name===PREVIEW_DIRECT_DOMAIN_NAME))))return null;
  const created=new Set(trial.proposal.snapshot.createdIds);
  const byId=new Map(trial.proposal.snapshot.nextFeatures.map(f=>[f.id,f]));
  const createdChain:FeatureId[]=[];
  let parent=byId.get(trial.proposal.snapshot.targetIds[0]!)?.parentId;
  while(parent!==undefined && created.has(parent) && byId.get(parent)?.kind===FEATURE_KIND.Aggregate&&!createdChain.includes(parent)){
    createdChain.push(parent);parent=byId.get(parent)?.parentId;
  }
  // 仮の直轄領の名は、実際にこの確定で名前が付く区間だけに現れる。
  // 空欄の場合の型は作り替えと同じ直前の記録から引き、印が無ければその年の上位領域名。
  const roles=new Map<string,{defaultLook:DisplayLook;givenDefault:string;followingName:string}>();
  const roleKey=(owner:FeatureId,t:TimePoint)=>JSON.stringify([owner,normalize(t,calendar)]);
  for(const d of [...first,...second]){
    const feature=d.newFeature??d.oldFeature;
    if(feature===undefined || !isDirectDomainLeaf(feature)||feature.parentId===undefined||
       feature.attributes.name!==PREVIEW_DIRECT_DOMAIN_NAME)continue;
    const parentName=parentLookAt(structural.histories,feature.parentId,d.at,calendar)?.name??'';
    const followingName=defaultDirectDomainName(parentName);
    const parentAtStart=parentLookAt(structural.histories,feature.parentId,at,calendar)?.name??'';
    const template=directDomainTemplateAt(before.histories.find(h=>h.featureId===d.owner),d.owner,feature.parentId,d.at,calendar);
    const defaultLook=template?.directDomainNamedByUser===true
      ? {name:featureDisplayName(template),named:true}:{name:followingName,named:false};
    roles.set(roleKey(d.owner,d.at),{defaultLook,givenDefault:defaultDirectDomainName(parentAtStart),followingName});
  }
  return (decision:ParentDecision,options:ReparentCommitOptions)=>{
    const names=new Map<FeatureId,string>();
    let current=decision;
    for(const id of createdChain){
      if(current.kind!=='create')break;
      names.set(id,current.spec.name);current=current.above;
    }
    const look:DisplayLookOf=(feature,owner,t)=>{
      if(feature===undefined)return actualLook(feature,owner);
      const fresh=names.get(owner);
      if(fresh!==undefined&&feature.attributes.name===PREVIEW_AGGREGATE_NAME)return {name:featureDisplayName({...feature,attributes:{...feature.attributes,name:fresh}}),named:false};
      const role=roles.get(roleKey(owner,t));
      if(role!==undefined&&feature.attributes.name===PREVIEW_DIRECT_DOMAIN_NAME){
        const name=options.directDomainNameOverride;
        if(name===undefined||name==='')return role.defaultLook;
        return name===role.givenDefault?{name:role.followingName,named:false}:
          {name:featureDisplayName({...feature,attributes:{...feature.attributes,name}}),named:true};
      }
      return actualLook(feature,owner);
    };
    return formatChanges([...classify(first,look),...classify(second,look,true)],calendar);
  };
}

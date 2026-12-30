// 記録の比較と文への変換。所属変更と配色の確定前後を同じ基準で比べる。
import { effectiveEnd, type AnchorEntry } from '../../domain/anchor-series';
import { featureDisplayName, withDirectDomainNamedByUser, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import { existenceDiff, existenceIndexOf } from '../../domain/hierarchy/existence';
import { featuresEqual, type DomainProject, type FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { normalize, type Normalized } from '../../domain/time/normalized';
import type { TimePoint, TimeValue } from '../../domain/time/time-point';
import { verticesEqual } from '../../domain/vertex';
import { formatTimePoint } from '../timeline/time-display';
import { REPARENT_STRINGS } from './strings';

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
export interface DisplayLook {
  readonly name:string;
  readonly named:boolean;
}
export type DisplayLookOf=(feature:Feature|undefined,owner:FeatureId,at:TimePoint)=>DisplayLook;

function ownerRecord(entry: AnchorEntry, owner: FeatureId): Feature | undefined {
  return entry.anchor.snapshot.features.find(f => f.id === owner);
}

function sameTime(a: TimeValue | null, b: TimeValue | null, calendar: Calendar): boolean {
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

function sameEntryOtherThanOwnerName(a: AnchorEntry,b: AnchorEntry,calendar: Calendar, owner: FeatureId, ignoreEnd = false): boolean {
  if (a===b) return true;
  if (a.anchor.id!==b.anchor.id || !sameTime(a.start,b.start,calendar) || (!ignoreEnd && !sameTime(a.end,b.end,calendar))) return false;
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

/** 前半の終わりを縮めて新しい錨で同じ区間を隙間なく分けただけか。元からある次の錨を
 * 使って穴を埋めたとはみなさない。実効の終わりまでの新設錨をたどる。 */
function splitOnlyEnd(old: AnchorEntry, now: AnchorEntry, prior: FeatureHistory, next: FeatureHistory,
  left: ReadonlyMap<Normalized,AnchorEntry>, right: ReadonlyMap<Normalized,AnchorEntry>, calendar: Calendar): boolean {
  if (now.end===null || sameTime(old.end,now.end,calendar)) return false;
  const oldEnd=effectiveEnd(prior.series.entries,prior.series.entries.indexOf(old),calendar);
  const finish=oldEnd===null?null:normalize(oldEnd,calendar);
  let cut: Normalized | null=normalize(now.end,calendar);
  if(cut<=normalize(now.start,calendar) || (finish!==null && cut>=finish)) return false;
  if(effectiveEnd(next.series.entries,next.series.entries.indexOf(now),calendar)!==now.end) return false;
  while(cut!==null && cut!==finish){
    const added=right.get(cut);
    if(added===undefined || left.has(cut))return false;
    const end=effectiveEnd(next.series.entries,next.series.entries.indexOf(added),calendar);
    const n=end===null?null:normalize(end,calendar);
    if(n!==null && (n<=cut || (finish!==null && n>finish))) return false;
    if(n===null && finish!==null)return false;
    cut=n;
  }
  return cut===finish;
}

/** 同じ持ち主・暦上同じ始まりを対にする。名前と印以外の比較は一度だけ行う。 */
export function collectDeltas(before: DomainProject, after: DomainProject, calendar: Calendar): readonly Delta[] | null {
  const left=historiesOf(before),right=historiesOf(after);
  if(left===null || right===null) return null;
  const result: Delta[]=[];
  // 終わりの変化だけを候補にしたときに限り、集約地物も含む実在の区間を調べる。
  let oldIndex: ReturnType<typeof existenceIndexOf> | undefined;
  let newIndex: ReturnType<typeof existenceIndexOf> | undefined;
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
        let otherChanged=!sameEntryOtherThanOwnerName(old,now,calendar,owner);
        if(otherChanged && prior!==undefined && next!==undefined &&
           splitOnlyEnd(old,now,prior,next,a,b,calendar) &&
           sameEntryOtherThanOwnerName(old,now,calendar,owner,true)){
          oldIndex??=existenceIndexOf(before.histories,calendar);
          newIndex??=existenceIndexOf(after.histories,calendar);
          otherChanged=existenceDiff(oldIndex,newIndex,[owner]).length!==0;
        }
        result.push({kind:'paired',owner,at:now.start,oldFeature,newFeature,otherChanged});
      }
    }
  }
  return result;
}

export function actualLook(feature:Feature|undefined,owner:FeatureId):DisplayLook {
  return {name:feature===undefined?String(owner):featureDisplayName(feature),named:feature?.directDomainNamedByUser===true};
}

export function classify(deltas:readonly Delta[], look:DisplayLookOf=actualLook, recolor=false):readonly Change[] {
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

/** 日付の順に、構造の変更と配色で増えた・変わった記録を分けて並べる。 */
export function formatChanges(changes:readonly Change[],calendar:Calendar):readonly string[] {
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

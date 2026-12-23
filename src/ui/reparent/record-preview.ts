// B466: 記録の予告は確定の試しの前後から作る。地物の「いまの存在」と、系列に実在する
// 錨は別のもの。表示断面から錨の数を推測しない。
import type { AnchorEntry } from '../../domain/anchor-series';
import { featureDisplayName, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import { featuresEqual, type DomainProject, type FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { normalize, type Normalized } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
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
}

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

function sameEntry(a: AnchorEntry,b: AnchorEntry,calendar: Calendar, owner: FeatureId, ignoreName: boolean): boolean {
  if (a===b) return true;
  if (a.anchor.id!==b.anchor.id || !sameTime(a.start,b.start,calendar) || !sameTime(a.end,b.end,calendar)) return false;
  const x=a.anchor.snapshot.features,y=b.anchor.snapshot.features;
  return x.length===y.length && x.every((f,i)=>{
    const next=y[i]!;
    return featuresEqual(f, ignoreName && f.id===owner ? {...next,attributes:{...next.attributes,name:f.attributes.name}} : next);
  }) && sameVertices(a,b);
}

function byTime(history: FeatureHistory | undefined, calendar: Calendar): Map<Normalized,AnchorEntry> | null {
  const index=new Map<Normalized,AnchorEntry>();
  for(const entry of history?.series.entries ?? []) {
    const key=normalize(entry.start,calendar);
    // 壊れた重複錨では1対1に対応する証拠が無い。変化を断定しない。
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

/** 同じ持ち主・暦上同じ始まりは、錨の番号が置き替わっても新しい年の記録とは数えない。 */
export function affiliationRecordChanges(before: DomainProject, after: DomainProject, calendar: Calendar): readonly Change[] | null {
  const left=historiesOf(before),right=historiesOf(after);
  if(left===null || right===null) return null;
  const result: Change[]=[];
  for(const owner of new Set([...left.keys(),...right.keys()])) {
    const prior=left.get(owner),next=right.get(owner);
    if(prior===next) continue;
    const a=byTime(prior,calendar),b=byTime(next,calendar);
    if(a===null || b===null) return null;
    for(const key of [...new Set([...a.keys(),...b.keys()])].sort((x,y)=>x-y)) {
      const old=a.get(key),now=b.get(key);
      const oldFeature=old===undefined ? undefined : ownerRecord(old,owner);
      const newFeature=now===undefined ? undefined : ownerRecord(now,owner);
      const oldName=oldFeature===undefined ? String(owner) : featureDisplayName(oldFeature);
      const name=newFeature===undefined ? oldName : featureDisplayName(newFeature);
      if(old===undefined && now!==undefined) result.push({kind:'added',owner,name,at:now.start});
      else if(now===undefined && old!==undefined) result.push({kind:'removed',owner,name:oldName,at:old.start});
      else if(old!==undefined && now!==undefined && !sameEntry(old,now,calendar,owner,false)) {
        if (oldFeature!==undefined && newFeature!==undefined && oldName!==name) {
          result.push({kind:'renamed',owner,oldName,name,at:now.start});
          if(sameEntry(old,now,calendar,owner,true)) continue;
        }
        result.push({kind:'changed',owner,name,at:now.start});
      }
    }
  }
  return result;
}

/** 何件がどこに生まれる、減る、変化するか。実際の年ごとに地物をまとめ、長い一覧は件数を残す。 */
export function affiliationRecordPreview(before: DomainProject, after: DomainProject, calendar: Calendar): readonly string[] | null {
  const changes=affiliationRecordChanges(before,after,calendar);
  if(changes===null) return null;
  if(changes.length===0) return [REPARENT_STRINGS.previewRecordsUnchanged];
  const groups=new Map<string,{kind: ChangeKind; at: string; names: string[]}>();
  const lines:string[]=[];
  for(const change of changes) {
    const year=formatTimePoint(change.at);
    if(change.kind==='renamed') {
      lines.push(REPARENT_STRINGS.previewRecordRename(year, change.oldName ?? change.name,change.name));
      continue;
    }
    const key=JSON.stringify([change.kind,year]);
    const group=groups.get(key);
    if(group===undefined) groups.set(key,{kind:change.kind,at:year,names:[change.name]});
    else group.names.push(change.name);
  }
  for(const {kind,at,names} of groups.values()) {
    if(kind==='added') lines.push(REPARENT_STRINGS.previewRecordsAdded(at,names));
    else if(kind==='removed') lines.push(REPARENT_STRINGS.previewRecordsRemoved(at,names));
    else if(kind==='changed') lines.push(REPARENT_STRINGS.previewRecordsChanged(at,names));
  }
  return lines;
}

// B466: 記録の予告は本番の試しの前後の差から作る。表示断面から錨の数を推測しない。
import { FEATURE_KIND, featureDisplayName, isDirectDomainLeaf } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { normalize } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { defaultDirectDomainName } from '../../domain/promotion/direct-domain';
import { parentLookAt } from '../../domain/promotion/direct-domain-follow';
import { directDomainTemplateAt } from '../../domain/promotion/materialize-over-time';
import type { ParentDecision } from '../../domain/affiliation/decision';
import { aggregatesGoneBetween } from '../../domain/affiliation/interval-edit';
import { PREVIEW_AGGREGATE_NAME, PREVIEW_DIRECT_DOMAIN_NAME, type ReparentCommitOptions, type RecordPreviewPresentation } from './preview-decision';
import { maybeComposeAutoRecolor } from '../coloring/recolor-binding';
import { reparentOutcome } from './outcome-preview';
import type { ReparentPreviewTrial } from './useReparentTool';
import { actualLook, classify, collectDeltas, formatChanges, type DisplayLook, type DisplayLookOf } from './record-deltas';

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
  // どの年にも存在しなくなり、記録も無くなる集約地物は、ダイアログの別の文が言う（`carry-notice.ts` の `nowhereLines`）。
  const vanished=new Set(aggregatesGoneBetween(before.histories,structural.histories,null,calendar)
    .flatMap(c=>c.whole ? [c.featureId] : []));
  const records=(decision:ParentDecision,options:ReparentCommitOptions)=>{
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
    const structuralChanges = classify(first,look).filter(c=>c.kind!=='removed' || !vanished.has(c.owner));
    const added = new Set(structuralChanges.filter(c=>c.kind==='added').map(c=>roleKey(c.owner,c.at)));
    // 新設された錨の色がその確定の配色で変わっても、一つの記録を二度数えない。
    const colorChanges = classify(second,look,true)
      .filter(c=>c.kind!=='changed' || !added.has(roleKey(c.owner,c.at)));
    return formatChanges([...structuralChanges,...colorChanges],calendar);
  };
  return {records,outcome:reparentOutcome(before,trial,calendar)};
}

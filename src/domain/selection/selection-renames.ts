// B465: 選択用の書き置きの後始末。吸着の書き置き（B213）には触れない。
import { referencedVertexIds } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import type { DomainProject } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { normalize } from '../time/normalized';

/** 同じ根を返せるときは返す。形・頂点の体・吸着には変更を加えない。
 * - 全期間のどの錨にも記録がない持ち主（Undo は別の根を丸ごと保持する）。
 * - 同じ所有者・境・元先の重複。
 * - 同じ年の共有解除を元の番号への吸着で打ち消し、その新番号がどの錨にも残らず、
 *   その番号とつながる書き置きがこの解除と逆の吸着だけのとき。
 *   ほかの番号への連鎖、記録を残した年の解除、開始年を変えた形は捨てない。
 *   吸着の印は残すので消えた番号も B213 の採番からは守られる。
 */
export function pruneSelectionRenames(root: DomainProject): DomainProject {
  const renames=root.selectionRenames;
  if(renames===undefined || renames.length===0) return root;
  const calendar=getCalendar(root.settings.calendarId);
  const key=(m:typeof renames[number])=>JSON.stringify([m.ownerFeatureId,normalize(m.at,calendar),m.from,m.to]);
  const seen=new Set<string>(), owners=new Set<FeatureId>();
  const unique=renames.filter(m=>{
    const k=key(m);
    if(seen.has(k)) return false;
    seen.add(k);owners.add(m.ownerFeatureId);return true;
  });
  const presentOwners=new Set<FeatureId>();
  const presentIds=new Set<VertexId>();
  const possible=new Set(unique.map(m=>m.to));
  // 古い形式の他の系列の錨にある記録も読む。選択の元先を持つ体、引用はすべて守る。
  for(const history of root.histories) for(const entry of history.series.entries){
    for(const feature of entry.anchor.snapshot.features){
      if(owners.has(feature.id))presentOwners.add(feature.id);
      for(const id of referencedVertexIds(feature)) if(possible.has(id))presentIds.add(id);
    }
    for(const id of entry.anchor.snapshot.vertices.byId.keys()) if(possible.has(id))presentIds.add(id);
  }
  // 解除で生まれた番号の別の来歴が無いことを確認する。複数の持ち主・日付をまたぐ記録は保つ。
  const live=unique.filter(m=>presentOwners.has(m.ownerFeatureId));
  const renameUse=new Map<VertexId,number>();
  const snapUse=new Map<VertexId,NonNullable<DomainProject['snapMarks']>[number][]>();
  for(const m of live)for(const id of [m.from,m.to])renameUse.set(id,(renameUse.get(id)??0)+1);
  for(const m of root.snapMarks??[])for(const id of new Set([m.from,m.to])){
    const list=snapUse.get(id);if(list===undefined)snapUse.set(id,[m]);else list.push(m);
  }
  const kept=live.filter(m=>{
    if(presentIds.has(m.to)||renameUse.get(m.to)!==1)return true;
    const use=snapUse.get(m.to);
    if(use?.length!==1)return true;
    const snap=use[0]!;
    return !(snap.trackedBefore===undefined && snap.from===m.to && snap.to===m.from &&
      normalize(snap.at,calendar)===normalize(m.at,calendar));
  });
  return kept.length===renames.length?root:{...root,selectionRenames:kept};
}

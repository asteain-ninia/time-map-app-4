// B465: 選択用の頂点番号変更の記録を整理する。吸着の記録（B213）には触れない。
import { referencedVertexIds } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import type { DomainProject } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { normalize } from '../time/normalized';

/**
 * 変更が不要なときは同じルートオブジェクトを返す。形状・頂点本体・吸着の記録は変更しない。
 * 削除対象は次のとおりである。
 *
 * - 全期間のどの歴史の錨にも記録がない所有地物。元に戻す操作は別のルートを丸ごと保持する。
 * - 所有者・境界・元番号・先番号がすべて同じ重複記録。
 * - 同じ年の共有解除が元の番号への吸着で打ち消されており、その新番号がどの歴史の錨にも残らず、
 *   その番号に関わる記録がこの解除と逆方向の吸着だけであるもの。
 *   別の番号への連鎖、記録を残した年の解除、開始年を変えた記録は残す。
 *   吸着の印は残るため、消えた番号も B213 の採番からは守られる。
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
  // 古い形式の別系列の歴史の錨にある記録も走査する。選択の元番号または先番号を持つ頂点本体と
  // 参照はすべて保護する。
  for(const history of root.histories) for(const entry of history.series.entries){
    for(const feature of entry.anchor.snapshot.features){
      if(owners.has(feature.id))presentOwners.add(feature.id);
      for(const id of referencedVertexIds(feature)) if(possible.has(id))presentIds.add(id);
    }
    for(const id of entry.anchor.snapshot.vertices.byId.keys()) if(possible.has(id))presentIds.add(id);
  }
  // 共有解除で生まれた番号に別の来歴がないことを確認する。
  // 複数の所有地物や日付をまたぐ記録は保持する。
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

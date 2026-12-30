// 選択用の頂点番号変更の記録を整理する。吸着の記録には触れない。
import { referencedVertexIds } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import type { DomainProject } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { normalize } from '../time/normalized';

/**
 * 頂点の番号の付け替えの記録から、もう要らないものを消す。形と頂点は変えない。変更が無ければ同じ
 * 参照を返す。
 *
 * - 持ち主の記録がどの歴史の錨にも無いもの
 * - 持ち主・境界・元の番号・先の番号がすべて同じ、重複した記録
 * - 同じ年の共有解除が元の番号への吸着で打ち消され、新しい番号がどの歴史の錨にも残らず、
 *   その番号に関わる記録がこの解除と逆向きの吸着だけのもの。別の番号へ続くもの、記録を残した年の
 *   解除、開始年を変えた記録は残す。吸着の印は残るので、消えた番号が使い回されることはない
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
  // ほかの地物の歴史の錨も調べる。先の番号を持つ頂点と、その参照があるかを見る。
  for(const history of root.histories) for(const entry of history.series.entries){
    for(const feature of entry.anchor.snapshot.features){
      if(owners.has(feature.id))presentOwners.add(feature.id);
      for(const id of referencedVertexIds(feature)) if(possible.has(id))presentIds.add(id);
    }
    for(const id of entry.anchor.snapshot.vertices.byId.keys()) if(possible.has(id))presentIds.add(id);
  }
  // 共有解除で生まれた番号に別の来歴が無いことを確かめる。持ち主が複数のものと、日付をまたぐ記録は
  // 残す。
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

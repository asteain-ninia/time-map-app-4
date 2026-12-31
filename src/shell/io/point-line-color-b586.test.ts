// B586: 点と線に自動配色の許可を持たせない保存形式。旧形式を読み替えず、面は変えない。
import { describe, expect, it } from 'vitest';

import { richValidProject } from '../../domain/persistence/fixtures';
import { manifestToProject, serialize } from '../../domain/persistence/index';
import { buildTmap } from './tmap';
import { loadTmapBytes } from './load';

const recordList = (root: ReturnType<typeof serialize>) =>
  root.histories.flatMap(h=>h.entries.flatMap(e=>e.anchor.snapshot.features));
const baseImage = new Uint8Array([7, 11, 13, 17]);
const open = (manifest: unknown) =>
  loadTmapBytes('/tmp/q317-point-line.gimoza', buildTmap({manifest, baseMapImage:baseImage}));

describe('B586: 実ZIPに記録する色',()=>{
  it('点・線だけ許可と境界色を含めず、通常色・選択色・透明度を面の値とともに往復する',()=>{
    const project=richValidProject(), manifest=serialize(project);
    for(const f of recordList(manifest)){
      const area=f.kind==='leaf' || f.kind==='aggregate';
      expect(Object.keys(f.color).sort()).toEqual(
        (area?['autoColorEnabled','borderColor','fillColor','fillOpacity','selectedColor','selectedOpacity']
          : ['fillColor','fillOpacity','selectedColor','selectedOpacity']).sort()
      );
    }
    const loaded=open(manifest);
    expect(loaded.ok).toBe(true);
    if(!loaded.ok)throw new Error('書いた記録を開けない');
    expect(loaded.baseMapImage).toEqual(baseImage);
    expect(serialize(manifestToProject(loaded.manifest))).toEqual(manifest);
  });
  it.each(['point','line'] as const)('%s: 旧記録の許可欄は true でも false でも読み替えずに断る',kind=>{
    for(const autoColorEnabled of [true,false]){
      const manifest=serialize(richValidProject());
      const f=recordList(manifest).find(f=>f.kind===kind);
      if(f===undefined)throw new Error('材料に地物がない');
      Object.assign(f.color,{autoColorEnabled});
      expect(open(manifest)).toMatchObject({ok:false,reason:'invalid'});
    }
  });
  it.each(['leaf','aggregate'] as const)('%s: 面の許可欄を省くと従来どおり断る',kind=>{
    const manifest=serialize(richValidProject());
    const f=recordList(manifest).find(f=>f.kind===kind);
    if(f===undefined)throw new Error('材料に地物がない');
    Reflect.deleteProperty(f.color,'autoColorEnabled');
    expect(open(manifest)).toMatchObject({ok:false,reason:'invalid'});
  });
});

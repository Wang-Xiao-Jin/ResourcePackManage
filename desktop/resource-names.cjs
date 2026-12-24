const {textLimit}=require('./resource-sources.cjs');
const {parseLangFile,legacyTextureNames}=require('./version-rules.cjs');

const localePath=/^(?:assets\/([^/]+)\/lang|texts|lang)\/([a-z]{2,3}(?:_[a-z0-9]{2,8}){1,3})\.(json|lang)$/i;
const fallbackNames={
  grass_block:['草方块'],grass_block_top:['草方块顶部'],grass_block_side:['草方块侧面'],
  grass_block_side_overlay:['草方块侧面叠加'],dirt:['泥土'],stone:['石头']
};
const legacyByName=Object.fromEntries(Object.entries(legacyTextureNames).map(([kind,names])=>
  [kind,new Map(Object.entries(names).map(([legacy,current])=>[current,legacy]))]));
const identifier=value=>value.replace(/([a-z])([A-Z])/g,'$1_$2').toLowerCase()
  .replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'');

const isMapping=key=>/^assets\/[^/]+\/particles\/[^/]+\.json$|^textures\/(?:terrain|item)_texture\.json$/.test(key);
async function readOwners(resources,read,templateOnly=false){
  const owners=new Map();
  function owner(path,category,id){
    if(!resources.has(path))return;
    if(!owners.has(path))owners.set(path,[]);
    owners.get(path).push({category,id});
  }
  for(const key of resources){
    if(!isMapping(key))continue;
    const particle=/^assets\/([^/]+)\/particles\/([^/]+)\.json$/.exec(key);
    if(particle){
      const textures=(await read(key,templateOnly))?.textures;
      if(Array.isArray(textures))for(const ref of textures){
        if(typeof ref!=='string')continue;
        const [namespace,name]=ref.includes(':')?ref.split(':'):['minecraft',ref];
        if(namespace===particle[1])owner(`assets/${namespace}/textures/particle/${name}.png`,'block',particle[2]);
      }
    }
    if(key==='textures/terrain_texture.json'||key==='textures/item_texture.json'){
      const data=(await read(key,templateOnly))?.texture_data;
      for(const [id,entry] of Object.entries(data??{})){
        for(const ref of [entry?.textures].flat()){
          const path=typeof ref==='string'?ref:ref?.path;
          if(typeof path==='string')owner(path.endsWith('.png')?path:path+'.png',key==='textures/item_texture.json'?'item':'block',id);
        }
      }
    }
  }
  return owners;
}

function sourceVersion(source){
  const ref=source?.languageRef??source?.ref;
  if(ref?.edition==='bedrock')return 'bedrock';
  if(ref?.gameVersion&&ref.gameVersion!=='unknown')return ref.gameVersion;
}
async function readLocaleFiles(layer,diagnostics){
  const files=[];
  for(const key of layer.languageKeys??layer.keys){
    const match=localePath.exec(key);
    if(!match)continue;
    try{
      const bytes=await layer.read(key,textLimit);
      if(!bytes)continue;
      const text=String(bytes).replace(/^\uFEFF/,'');
      const values=match[3].toLowerCase()==='lang'?parseLangFile(text):JSON.parse(text);
      if(values&&typeof values==='object'&&!Array.isArray(values))files.push([match[1]??'minecraft',match[2].toLowerCase(),values]);
    }catch(error){diagnostics.push({file:key,message:error.message});}
  }
  return files;
}
function merge(dictionaries,files){
  for(const [namespace,lang,values] of files){
    if(!dictionaries.has(namespace))dictionaries.set(namespace,new Map());
    const dictionary=dictionaries.get(namespace);
    for(const [key,value] of Object.entries(values)){
      if(typeof value!=='string'||!/^(block|tile|item|entity)\./.test(key))continue;
      if(!dictionary.has(key))dictionary.set(key,{});
      dictionary.get(key)[lang]=value.split(/\t*##/,1)[0].trim();
    }
  }
}
function fromSnapshots(snapshots){
  const dictionaries=new Map();
  merge(dictionaries,Object.entries(snapshots??{}).map(([lang,snapshot])=>['minecraft',lang,snapshot.template]));
  return dictionaries;
}

async function readLanguages({project,template,variant,languages,sourceLanguages,diagnostics,keys,read}){
  const resources=new Set(keys),owners=await readOwners(resources,read);
  const layers=template?.languageLayers??(template?[template]:[]);
  const primary=variant?.edition==='bedrock'?'bedrock':variant?.targetGameVersion??sourceVersion(layers[0]);
  const versions=new Set([primary]),packs=[];
  for(const layer of [...layers].reverse()){
    const version=sourceVersion(layer);
    if(version)versions.add(version);
    packs.push({version,files:await readLocaleFiles(layer,diagnostics)});
  }
  const local=await readLocaleFiles(project,diagnostics);
  const customMapping=project.keys.some(isMapping);
  const separate=template&&(local.length||customMapping||versions.size>1&&project.keys.length||
    project.keys.some(key=>/^assets\/[^/]+\/(?:items|blockstates)\//.test(key)));
  const templateKeys=separate?new Set(template.keys):resources;
  const templateOwners=separate&&customMapping?await readOwners(templateKeys,read,true):owners;
  const templates=new Map(),effective=new Map();
  for(const version of versions){
    const snapshots=version===primary?languages:sourceLanguages?.get(version);
    const dictionaries=fromSnapshots(snapshots);
    for(const pack of packs)if(!pack.version||pack.version===version)merge(dictionaries,pack.files);
    if(separate)templates.set(version,compileNames(dictionaries,templateKeys,templateOwners));
    merge(dictionaries,local);
    effective.set(version,compileNames(dictionaries,resources,owners));
  }
  const projectKeys=versions.size>1?new Set(project.keys):null;
  const versionFor=key=>versions.size>1?sourceVersion(template?.languageSource?.(key))??primary:primary;
  return {
    effective:key=>effective.get(projectKeys?.has(key)?primary:versionFor(key))(key),
    templateNames:separate?key=>templates.get(versionFor(key))(key):undefined
  };
}

function legacyIds(id,english){
  const ids=new Set([id]);
  if(english){
    const label=identifier(english);
    ids.add(label);
    ids.add(label.replace(/_wood_(stairs|planks|slab)$/,'_$1'));
  }
  const wood=/^(wood_slab|wood|log|leaves|sapling|door|boat)_(.+)$/.exec(id);
  if(!wood)return ids;
  const material=wood[2]==='big_oak'?'dark_oak':wood[2];
  const part=wood[1]==='wood'?'planks':wood[1]==='wood_slab'?'slab':wood[1];
  ids.add(part+'_'+wood[2]);
  ids.add(part+'_'+material);
  ids.add(material+'_'+part);
  if(part==='slab')ids.add(material+'_double_slab');
  if(part==='boat')ids.add('boat_'+material.replaceAll('_',''));
  if(part==='sapling'&&material==='dark_oak')ids.add('sapling_roofed_oak');
  if(part==='door'&&material==='oak'){ids.add('wooden_door');ids.add('door_wood');}
  return ids;
}
function translationNames(namespace,dictionary){
  const names=new Map();
  for(const [key,values] of dictionary){
    const [prefix,...parts]=key.split('.');
    const kind=prefix==='tile'?'block':prefix;
    const old=parts.at(-1)==='name'&&(parts[0]!==namespace||parts.length>2);
    if(old)parts.pop();
    if(parts[0]===namespace)parts.shift();
    const id=identifier(parts.join('_'));
    if(!id)continue;
    const ids=old?legacyIds(id,values.en_us):[id];
    const categories=[kind];
    if(old&&kind==='item'&&id.startsWith('door_'))categories.push('block');
    if(old&&kind==='item'&&id.startsWith('boat_'))categories.push('entity');
    const translations=[key,...Object.values(values)];
    for(const category of categories)for(const name of ids){
      if(!name)continue;
      const index=category+':'+name;
      if(!names.has(index))names.set(index,{translationKey:key,zhHans:values.zh_cn,en:values.en_us,aliases:new Set()});
      const record=names.get(index);
      for(const translation of translations)record.aliases.add(translation);
    }
  }
  return names;
}

// Browsing accepts loose aliases. File rewrites require a unique identifier on both sides.
const legacyBlocks=new Map([
  ['grass','grass_block'],['tallgrass_grass','short_grass'],['tallgrass_fern','fern'],
  ['stonebrick','cobblestone'],['stone_stone','stone'],['stairs_wood','oak_stairs'],
  ['fence','oak_fence'],['fence_gate','oak_fence_gate'],['web','cobweb'],['brick','bricks']
]);
const materials=new Map([['cloth','wool'],['stained_glass','stained_glass'],['stained_glass_pane','stained_glass_pane'],
  ['stained_hardened_clay','terracotta'],['concrete','concrete'],['concrete_powder','concrete_powder'],['carpet','carpet']]);
function translationIdentity(key){
  const modern=/^(block|item|entity)\.minecraft\.([a-z0-9_]+)$/.exec(key);
  if(modern)return modern[1]+':'+(modern[1]==='block'&&modern[2]==='grass'?'short_grass':modern[2]);
  const legacy=/^(tile|item|entity)\.(.+)\.name$/.exec(key);
  if(!legacy)return;
  let kind=legacy[1]==='tile'?'block':legacy[1],id=identifier(legacy[2]);
  const [group,variant]=legacy[2].split('.').map(identifier);
  if(kind==='block'){
    const rock=/^stone_(granite|diorite|andesite)(_smooth)?$/.exec(id);
    const wood=/^(wood_slab|wood|log|leaves|sapling)_(.+)$/.exec(id);
    if(legacyBlocks.has(id))id=legacyBlocks.get(id);
    else if(rock)id=(rock[2]?'polished_':'')+rock[1];
    else if(wood)id=(wood[2]==='big_oak'?'dark_oak':wood[2])+'_'+(wood[1]==='wood'?'planks':wood[1]==='wood_slab'?'slab':wood[1]);
    else if(variant&&materials.has(group))id=(variant==='silver'?'light_gray':variant)+'_'+materials.get(group);
    else if(id.startsWith('stairs_wood_'))id=id.slice('stairs_wood_'.length)+'_stairs';
  }else if(kind==='item'){
    const equipment=/^(sword|pickaxe|hatchet|hoe|shovel|helmet|chestplate|leggings|boots)_(wood|leather|stone|iron|gold|diamond)$/.exec(id);
    if(equipment){
      const material=equipment[2]==='wood'?'wooden':equipment[2]==='gold'?'golden':equipment[2];
      id=material+'_'+(equipment[1]==='hatchet'?'axe':equipment[1]);
    }else if(id.startsWith('door_')){
      id=id.slice(5)+'_door';
      kind='block';
    }else if(id.startsWith('boat_'))id=id.slice(5)+'_boat';
    else if(id==='apple_gold')id='golden_apple';
  }
  return kind+':'+id;
}
function translationLinks(from,to){
  const original=fromSnapshots(from).get('minecraft')??new Map();
  const target=fromSnapshots(to).get('minecraft')??new Map();
  const targetFiles=Object.values(to??{}).map(snapshot=>snapshot.template);
  function index(dictionary){
    const names=new Map();
    for(const key of dictionary.keys()){
      const name=translationIdentity(key);
      if(name)names.set(name,names.has(name)?null:key);
    }
    return names;
  }
  const sourceIndex=index(original),targetIndex=index(target);
  return key=>{
    if(targetFiles.some(file=>Object.hasOwn(file,key)))return key;
    const name=translationIdentity(key);
    if(!name||sourceIndex.get(name)!==key)return;
    const other=targetIndex.get(name);
    if(other&&!original.has(other))return other;
  };
}

// A normal JSON parse would silently keep the last occurrence of a duplicate translation.
function languageEntries(bytes,path){
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),entries=new Map();
  const add=(key,value)=>entries.set(key,entries.has(key)?null:value);
  if(/\.json$/i.test(path)){
    const object=JSON.parse(text);
    if(!object||Array.isArray(object)||typeof object!=='object'||Object.values(object).some(value=>typeof value!=='string'))
      throw new TypeError('Invalid translation dictionary');
    for(const [,token,colon] of text.matchAll(/("(?:\\.|[^"\\])*")\s*(:?)/g)){
      if(!colon)continue;
      const key=JSON.parse(token);
      add(key,object[key]);
    }
    return entries;
  }
  for(const line of text.split(/\r\n|\r|\n/)){
    if(!line.trim()||line.trimStart().startsWith('#'))continue;
    const separator=line.indexOf('=');
    if(separator<1)throw new TypeError('Invalid translation line');
    const value=line.slice(separator+1);
    add(line.slice(0,separator),path.startsWith('texts/')?value.replace(/\s*##.*$/,''):value);
  }
  return entries;
}
function samePlaceholders(value,target){
  const tokens=text=>(text.match(/%(?:\d+\$)?[\d.]*[A-Za-z%]|%\d+|\{\d+\}/g)??[]).join('\n');
  return tokens(value)===tokens(target);
}

function indexTranslations(dictionaries){
  const byNamespace=new Map();
  for(const [namespace,dictionary] of dictionaries)byNamespace.set(namespace,translationNames(namespace,dictionary));
  return byNamespace;
}
async function archiveLabels(reader,languages){
  const dictionaries=fromSnapshots(languages);
  const layers=reader.languageLayers??[reader];
  for(const layer of [...layers].reverse())merge(dictionaries,await readLocaleFiles(layer,[]));
  const byNamespace=indexTranslations(dictionaries);
  return (kind,id,namespace='minecraft')=>{
    const dictionary=byNamespace.get(namespace),name=identifier(id.replace(/^minecraft:/,''));
    const match=dictionary?.get(kind+':'+name)??(kind==='entity'?null:dictionary?.get((kind==='block'?'item:':'block:')+name));
    if(!match)return {};
    return {translationKey:match.translationKey,...(match.zhHans&&{zhHans:match.zhHans}),...(match.en&&{label:match.en})};
  };
}
function compileNames(dictionaries,resources,owners){
  const byNamespace=indexTranslations(dictionaries);
  return key=>{
    const match=/(?:^|\/)assets\/([^/]+)\/(.+)/.exec(key);
    const namespace=match?.[1]??'minecraft',path=match?.[2]??key;
    const parts=path.split('/'),name=parts.pop().replace(/\.mcmeta$/i,'').replace(/\.(?:geo\.)?[^.]+$/,'');
    const kind=parts.includes('item')||parts.includes('items')?'item':
      parts.includes('entity')||parts.includes('entities')?'entity':
      parts.some(part=>['block','blocks','blockstates','particles'].includes(part))?'block':null;
    const aliases=new Set(),dictionary=byNamespace.get(namespace);
    const addName=(id,category)=>{
      const values=dictionary?.get(category+':'+id)?.aliases;
      if(values)for(const value of values)aliases.add(value);
      return !!values;
    };
    for(const {id,category} of owners.get(key)??[])addName(identifier(id),category);
    const candidates=new Set([name]);
    if(parts.length>2&&parts[0]==='textures'&&['entity','gui'].includes(parts[1])){
      const groups=parts.slice(2).map(folder=>folder.replace(/s$/,'')).reverse();
      const group=groups.join('_');
      const compound=name+'_'+group;
      if(parts[1]==='gui'){
        addName(compound,'block');
        addName(group+'_'+name,'block');
      }else{
        if(!addName(compound,'entity')&&!addName(compound,'block'))addName(compound,'item');
        candidates.add(compound);
        candidates.add(group+'_'+name);
        candidates.add(parts.at(-1));
      }
    }
    if(!kind)return [...aliases];
    if(namespace==='minecraft'){
      const names=legacyTextureNames[kind];
      const renamed=names&&Object.hasOwn(names,name)?names[name]:legacyByName[kind]?.get(name);
      if(renamed){candidates.add(renamed);aliases.add(renamed);}
      if(Object.hasOwn(fallbackNames,name))for(const value of fallbackNames[name])aliases.add(value);
    }
    const lookup=id=>addName(id,kind)||kind==='item'&&addName(id,'block');
    let ids=[...candidates].map(identifier);
    while(ids.length&&!ids.some(lookup)){
      // A door half or log end shares its owner's name. A different ingredient or material does not.
      ids=ids.flatMap(id=>{
        if(parts[0]==='models'){
          const folder=kind==='item'?'items':'blockstates';
          for(let end=id.lastIndexOf('_');end>0;end=id.lastIndexOf('_',end-1)){
            const owner=id.slice(0,end);
            if(resources.has(`assets/${namespace}/${folder}/${owner}.json`))return [owner];
          }
        }
        const base=id.replace(/_(?:top|bottom|side|front|back|left|right|upper|lower|end|inner|outer|on|off|open|closed|inventory|post|wall|north|south|east|west|horizontal|vertical|overlay|powered|stage\d+|\d+)$/,'');
        return base===id?[]:[base];
      });
    }
    return [...aliases];
  };
}

module.exports={readLanguages,archiveLabels,translationLinks,languageEntries,samePlaceholders};

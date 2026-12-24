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

module.exports={readLanguages,archiveLabels};

const {t,localizedError}=require('./locales.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const Zip=require('adm-zip');
const {resources,resolveDir}=require('./project.cjs');
const {convertible,packFields}=require('./official.cjs');
const {resolveVersionFormat,normalizeFormatTuple,compareFormat,versionFeatures,serializeLangFile,overlayDirectory}=require('./version-rules.cjs');
const sources={flatten:'https://minecraft.wiki/w/Java_Edition_1.13/Resource_pack_changes',items:'https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-4',metadata:'https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-9'};
const {translationLinks,languageEntries,samePlaceholders}=require('./resource-names.cjs');
const textureNames=require('./version-rules.cjs').legacyTextureNames;
const oldTextures=Object.fromEntries(Object.entries(textureNames).map(([kind,names])=>
  [kind,new Map(Object.entries(names).map(([old,current])=>[current,old]))]));
function pairFeatures(source,target,from,to){
  if(source===target||![source,target].every((id,index)=>{
    const client=index?to:from;
    return (convertible.includes(id)||client.gameVersion===id)&&normalizeFormatTuple(client.format)?.[0]>0;
  }))throw localizedError('conversion.error.unsupportedPair');
  return [versionFeatures(from.format),versionFeatures(to.format)];
}
function textureDestination(path,before,after,to){
  if(to.keys.has(path))return path;
  const match=/^assets\/minecraft\/textures\/(blocks?|items?)\/([^/]+)\.png$/.exec(path);
  if(!match)return;
  const kind=match[1].startsWith('block')?'block':'item';
  let name=match[2];
  if(before.flattenedTextures!==after.flattenedTextures){
    if(after.flattenedTextures){
      const normalized=name.replace(/_(?:big|roofed)_oak(?=_top$|$)/,'_dark_oak');
      if(Object.hasOwn(textureNames[kind],normalized))name=textureNames[kind][normalized];
    }else name=oldTextures[kind].get(name)??name;
  }
  if(before.major<84&&after.major>=84&&name==='broken_elytra')name='elytra_broken';
  if(before.major>=84&&after.major<84&&name==='elytra_broken')name='broken_elytra';
  const prefix='assets/minecraft/textures/'+kind+(after.flattenedTextures?'/':'s/');
  const choices=[name];
  if(!after.flattenedTextures&&name.includes('_dark_oak')){
    choices.push(name.replace('_dark_oak',name.startsWith('sapling_')?'_roofed_oak':'_big_oak'));
  }
  const matches=choices.map(base=>prefix+base+'.png').filter(key=>to.keys.has(key));
  if(matches.length===1)return matches[0];
}
function convertLanguage(key,bytes,before,after,link,languages,report){
  const entries=languageEntries(bytes,key);
  const locale=key.split('/').pop().split('.')[0].toLowerCase();
  const changes=[],uncertain=[],translated=Object.create(null);
  for(const [id,value] of entries){
    if(value===null||after.langFormat==='lang'&&(!id||id.startsWith('#')||/[=\r\n]/.test(id)||/[\r\n]/.test(value)))
      throw localizedError('mcLang.invalid');
    const next=link?link(id):id;
    const target=link&&next?(languages?.[locale]?.template[next]??languages?.en_us?.template[next]):undefined;
    const reason=!next?'missing-mapping':next!==id&&entries.has(next)?'ambiguous-mapping':
      typeof target==='string'&&!samePlaceholders(value,target)?'language-value-incompatible':null;
    if(reason){
      uncertain.push({key:id,reason,candidate:next??null});
      translated[id]=value;
    }else{
      translated[next]=value;
      if(id!==next)changes.push([id,next]);
    }
  }
  if(uncertain.length)report.review.push([key,t('conversion.report.translationReview'),uncertain]);
  if(changes.length)report.translationChanges.push({path:key,changes});
  if(before.langFormat===after.langFormat&&!changes.length)return bytes;
  return Buffer.from(after.langFormat==='lang'?serializeLangFile(translated):JSON.stringify(translated,null,2)+'\n');
}
function convertModelTextures(key,bytes,move,originalKeys,report){
  const model=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(!isObject(model?.textures))return bytes;
  const edits=[];
  for(const [slot,ref] of Object.entries(model.textures)){
    if(typeof ref!=='string'||ref.startsWith('#'))continue;
    const match=/^(?:minecraft:)?([a-z0-9_./-]+)$/.exec(ref);
    if(!match)continue;
    const original='assets/minecraft/textures/'+match[1]+'.png';
    const destination=move(original);
    if(!destination&&originalKeys.has(original))report.review.push([key,t('conversion.report.textureReference'),{slot,reference:ref}]);
    if(!destination||destination===original)continue;
    const next=(ref.includes(':')?'minecraft:':'')+destination.slice('assets/minecraft/textures/'.length,-4);
    model.textures[slot]=next;
    edits.push([slot,ref,next]);
  }
  if(!edits.length)return bytes;
  report.changed.push([key,t('conversion.report.modelTextures'),edits]);
  return Buffer.from(JSON.stringify(model,null,2)+'\n');
}
async function buildConversion(root,source,target,from,to,input){
  const [before,after]=pairFeatures(source,target,from,to);
  input??=await resources(root);
  const report={source,target,sourceFormat:from.format,targetFormat:to.format,status:t('conversion.report.pendingQa'),
    sources,changed:[],translationChanges:[],review:[]};
  const zip=new Zip(),occupied=new Set(input.keys.map(key=>key.toLowerCase())),planned=new Map();
  const languages=new Set(),imageOf=key=>key.replace(/\.png\.mcmeta$/,'.png');
  const imageTarget=key=>from.keys.has(key)?textureDestination(key,before,after,to):undefined;
  for(const key of input.keys){
    const equipment=/^(assets\/[^/]+\/)(models\/equipment|equipment)\/(.+\.json)$/.exec(key);
    if(equipment&&before.equipmentDir===equipment[2]&&after.equipmentDir&&before.equipmentDir!==after.equipmentDir){
      planned.set(key,equipment[1]+after.equipmentDir+'/'+equipment[3]);
      continue;
    }
    const lang=/^(assets\/[^/]+\/lang\/)([^/]+)\.(lang|json)$/i.exec(key);
    if(lang&&lang[3].toLowerCase()===before.langFormat){
      const code=lang[2].toLowerCase();
      const name=after.legacyMixedCaseLang?code.replace(/_([^_]+)$/,(_,region)=>'_'+region.toUpperCase()):code;
      const next=lang[1]+name+'.'+after.langFormat;
      if(next!==key)planned.set(key,next);
      languages.add(key);
      continue;
    }
    const image=imageOf(key);
    if(!image.endsWith('.png'))continue;
    const next=imageTarget(image);
    if(next&&next!==image)planned.set(key,next+key.slice(image.length));
  }
  const counts=new Map();
  for(const key of input.keys){
    const dest=(planned.get(key)??key).toLowerCase();
    counts.set(dest,(counts.get(dest)??0)+1);
  }
  const blocked=new Set();
  for(const key of input.keys){
    const path=(planned.get(key)??key).toLowerCase();
    const moving=key.toLowerCase()!==path;
    if(counts.get(path)>1||moving&&(occupied.has(path)||
      path.endsWith('.png')&&occupied.has(path+'.mcmeta')||path.endsWith('.png.mcmeta')&&occupied.has(imageOf(path))))blocked.add(imageOf(key));
  }
  const move=path=>blocked.has(path)?undefined:imageTarget(path);
  let link;
  for(const key of input.keys){
    let name=key,bytes=await input.read(key);
    const image=imageOf(key);
    if(key==='pack.mcmeta'){
      const meta=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
      const expected=packFields(from.format);
      if(Object.entries(expected).some(([field,value])=>JSON.stringify(meta.pack[field])!==JSON.stringify(value)))
        report.review.push([key,t('conversion.report.sourceFormatMismatch')]);
      for(const field of formatFields)delete meta.pack[field];
      Object.assign(meta.pack,packFields(to.format));
      if(meta.overlays||meta.filter)report.review.push([key,t('conversion.report.overlaysOrFilters')]);
      if(!versionFeatures(resolveVersionFormat(target)?target:to.format).jsonTextDescription&&typeof meta.pack.description!=='string'){
        const description=meta.pack.description;
        if(isObject(description)&&Object.keys(description).length===1&&typeof description.text==='string')meta.pack.description=description.text;
        else report.review.push([key,t('conversion.report.description')]);
      }
      bytes=Buffer.from(JSON.stringify(meta,null,2));
      report.changed.push([key,t('conversion.report.metadataUpdated'),sources.metadata]);
    }else if(blocked.has(image)){
      report.review.push([key,t('conversion.report.pathCollision'),planned.get(key)??key]);
    }else if(languages.has(key)){
      const vanilla=key.startsWith('assets/minecraft/');
      if(vanilla)link??=translationLinks(from.languages,to.languages);
      try{
        bytes=convertLanguage(key,bytes,before,after,vanilla?link:null,to.languages,report);
        name=planned.get(key)??key;
      }catch{
        report.review.push([key,t('conversion.report.invalidLanguage'),planned.get(key)??key]);
      }
    }else if(planned.has(key))name=planned.get(key);
    else if(/^assets\/[^/]+\/models\/(?:block|item)\/.+\.json$/.test(key)){
      try{bytes=convertModelTextures(key,bytes,move,from.keys,report);}
      catch{report.review.push([key,t('conversion.report.unverifiedRule')]);}
      if(!to.keys.has(key)||before.clientItemsAndEquipment!==after.clientItemsAndEquipment&&key.includes('/models/item/'))
        report.review.push([key,t('conversion.report.modelStructure')]);
    }else if(key!=='pack.png'&&!(image.endsWith('.png')&&to.keys.has(image)&&from.keys.has(image))){
      report.review.push([key,t('conversion.report.unverifiedRule')]);
    }
    if(name!==key)report.changed.push([key,name,...(before.flattenedTextures!==after.flattenedTextures?[sources.flatten]:[]),
      ...(name.includes('elytra')||key.includes('/equipment/')?[sources.items]:[])]);
    zip.addFile(name,bytes);
  }
  return {zip,report,occupied};
}
const overlayMinimum=18,modernMinimum=65;
const formatFields=['pack_format','supported_formats','min_format','max_format'];
const isRootAsset=key=>key.startsWith('assets/');
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const hasFormat=(range,format)=>compareFormat(range[0],format)<=0&&compareFormat(format,range[1])<=0;
const rejectRange=()=>{throw localizedError('conversion.error.overlayRange');};
function formatRange(min,max){
  const lower=normalizeFormatTuple(min),upper=normalizeFormatTuple(max,true);
  if(!lower||!upper||compareFormat(lower,upper)>0)rejectRange();
  return [lower,upper];
}
function legacyRange(value){
  const bounds=Array.isArray(value)?value:isObject(value)?[value.min_inclusive,value.max_inclusive]:[value,value];
  if(bounds.length!==2||!bounds.every(Number.isInteger))rejectRange();
  return formatRange(...bounds);
}
function declaredRange(value,legacyKey,defaultFormat,requireModern){
  const legacy=value[legacyKey]===undefined?null:legacyRange(value[legacyKey]);
  if(value.min_format===undefined&&value.max_format===undefined){
    if(requireModern)rejectRange();
    return legacy??legacyRange(defaultFormat);
  }
  const range=formatRange(value.min_format,value.max_format);
  if(legacy&&!(legacyKey==='formats'&&range[0][0]>=modernMinimum&&legacy[0][0]>=modernMinimum)&&(range[0][0]>=modernMinimum||legacy[0][0]!==range[0][0]||
    Math.min(legacy[1][0],modernMinimum-1)!==Math.min(range[1][0],modernMinimum-1)))rejectRange();
  return range;
}
function encodeRange(range,modern,legacyKey){
  const [min,max]=range,fields={};
  if(modern)Object.assign(fields,{min_format:min,max_format:max});
  if(min[0]<modernMinimum)fields[legacyKey]=[min[0],Math.min(max[0],modernMinimum-1)];
  return fields;
}
async function buildOverlayConversion(root,source,target,from,to){
  pairFeatures(source,target,from,to);
  const sourceFormat=normalizeFormatTuple(from.format),targetFormat=normalizeFormatTuple(to.format);
  if(!sourceFormat||!targetFormat||compareFormat(sourceFormat,targetFormat)===0)rejectRange();
  const ascending=compareFormat(sourceFormat,targetFormat)<0;
  const [low,high]=ascending?[sourceFormat,targetFormat]:[targetFormat,sourceFormat];
  if(high[0]<overlayMinimum)throw localizedError('conversion.error.overlayUnsupported');
  const input=await resources(root);
  const original=new Map();
  for(const key of input.keys)original.set(key,await input.read(key));
  const meta=JSON.parse(original.get('pack.mcmeta')?.toString('utf8').replace(/^\uFEFF/,'')??'null');
  if(!isObject(meta?.pack)||meta.overlays!==undefined&&(!isObject(meta.overlays)||!Array.isArray(meta.overlays.entries)))rejectRange();
  const sourceRange=declaredRange(meta.pack,'supported_formats',meta.pack.pack_format,sourceFormat[0]>=modernMinimum);
  if(!hasFormat(sourceRange,sourceFormat))rejectRange();
  const packRange=[
    compareFormat(sourceRange[0],low)<0?sourceRange[0]:low,
    compareFormat(sourceRange[1],high)>0?sourceRange[1]:high
  ];
  const modern=packRange[1][0]>=modernMinimum;
  const metadata={...meta.pack};
  for(const field of formatFields)delete metadata[field];
  Object.assign(metadata,encodeRange(packRange,modern,'supported_formats'));
  if(packRange[0][0]<modernMinimum){
    const previous=meta.pack.pack_format;
    if(previous!==undefined&&(!Number.isInteger(previous)||!hasFormat(sourceRange,previous)))rejectRange();
    const legacyRoot=packRange[0][0]<overlayMinimum?packRange[0][0]:previous??packRange[0][0];
    if(previous!==undefined&&previous<overlayMinimum&&previous!==legacyRoot)rejectRange();
    metadata.pack_format=legacyRoot;
    if(packRange[1][0]<overlayMinimum)delete metadata.supported_formats;
  }
  const existing=meta.overlays?.entries??[];
  const directories=new Set([...original.keys()].map(key=>key.split('/')[0].toLowerCase()));
  const existingRanges=[];
  const entries=existing.map(entry=>{
    if(!isObject(entry)||!overlayDirectory(entry.directory))rejectRange();
    directories.add(entry.directory.toLowerCase());
    const range=declaredRange(entry,'formats',undefined,sourceFormat[0]>=modernMinimum);
    existingRanges.push([entry.directory,range]);
    if(!modern&&(entry.min_format!==undefined||entry.max_format!==undefined))rejectRange();
    const result={...entry};
    if(modern){
      if(range[0][0]>=modernMinimum)delete result.formats;
      Object.assign(result,encodeRange(range,true,'formats'));
      if(range[0][0]<modernMinimum&&entry.formats!==undefined)result.formats=entry.formats;
    }
    return result;
  });
  const converted=await buildConversion(root,source,target,from,to,{
    keys:[...original.keys()].filter(key=>isRootAsset(key)||key==='pack.mcmeta'||key==='pack.png'),
    read:key=>original.get(key)
  });
  const oldAssets=new Map([...original].filter(([key])=>isRootAsset(key)));
  const newAssets=new Map(converted.zip.getEntries().filter(entry=>isRootAsset(entry.entryName)).map(entry=>[entry.entryName,entry.getData()]));
  const [baseAssets,highAssets]=ascending?[oldAssets,newAssets]:[newAssets,oldAssets];
  const highRange=ascending?formatRange(high,high):sourceRange;
  const delta=[...highAssets].filter(([key,bytes])=>!baseAssets.get(key)?.equals(bytes));
  const removed=[...baseAssets.keys()].filter(key=>!highAssets.has(key));
  if(!ascending&&(delta.length||removed.length)&&(highRange[0][0]<overlayMinimum||hasFormat(highRange,low)))rejectRange();
  for(const [name,range] of existingRanges){
    if(compareFormat(range[0],highRange[1])>0||compareFormat(range[1],highRange[0])<0)continue;
    if(delta.some(([key,bytes])=>{
      const existingBytes=original.get(`${name}/${key}`);
      return existingBytes&&!existingBytes.equals(bytes);
    }))rejectRange();
  }
  let directory=`rpm_overlay_${high.join('_')}`;
  while(directories.has(directory))directory+='_';
  if(delta.length)entries.unshift({directory,...encodeRange(highRange,modern,'formats')});
  if(modern&&entries.some(entry=>normalizeFormatTuple(entry.min_format)[0]<modernMinimum)){
    for(const entry of entries)entry.formats??=[normalizeFormatTuple(entry.min_format)[0],normalizeFormatTuple(entry.max_format,true)[0]];
  }
  const zip=new Zip();
  for(const [key,bytes] of original)if(key!=='pack.mcmeta'&&!isRootAsset(key))zip.addFile(key,bytes);
  for(const [key,bytes] of baseAssets)zip.addFile(key,bytes);
  for(const [key,bytes] of delta)zip.addFile(`${directory}/${key}`,bytes);
  meta.pack=metadata;
  if(meta.overlays||entries.length)meta.overlays={...meta.overlays,entries};
  zip.addFile('pack.mcmeta',Buffer.from(JSON.stringify(meta,null,2)));
  const {report}=converted;
  report.mode='overlay';
  report.overlay=delta.length?directory:null;
  for(const key of removed)report.review.push([key,t('conversion.report.overlayCannotRemove')]);
  return {zip,report,occupied:new Set(zip.getEntries().map(entry=>entry.entryName.toLowerCase()))};
}
async function convert(root,source,target,from,to,destination,mode){const actualRoot=await fs.realpath(root),parent=await fs.realpath(path.dirname(destination));const rel=path.relative(actualRoot,parent);if(!(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||rel===await resolveDir(actualRoot,'output')))throw localizedError('conversion.error.outputOnly');const build=mode==='overlay'?buildOverlayConversion:buildConversion;const {zip,report,occupied}=await build(root,source,target,from,to);let reportName='工作台转换报告.json';while(occupied.has(reportName.toLowerCase()))reportName='_'+reportName;zip.addFile(reportName,Buffer.from(JSON.stringify(report,null,2)));const bytes=await zip.toBufferPromise();const handle=await fs.open(destination,'wx');try{await handle.writeFile(bytes);}catch(error){await handle.close();await fs.unlink(destination);throw error;}await handle.close();return {destination,review:report.review.length};}
async function previewJavaBedrockConversion(request,dependencies){
  return require('./java-bedrock-conversion.cjs').previewJavaBedrockConversion(request,dependencies);
}
async function exportJavaBedrockConversion(request){
  return require('./java-bedrock-conversion.cjs').exportJavaBedrockConversion(request);
}
function resolveJavaBedrockPreviewResource(request){
  return require('./java-bedrock-conversion.cjs').resolveJavaBedrockPreviewResource(request);
}
module.exports={convert,buildConversion,buildOverlayConversion,previewJavaBedrockConversion,exportJavaBedrockConversion,resolveJavaBedrockPreviewResource};

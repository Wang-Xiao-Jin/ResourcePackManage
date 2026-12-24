const {t,localizedError}=require('./locales.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const Zip = require('adm-zip');
const {assetKey,extractAssets}=require('./client-assets.cjs');
const {archiveSource,templateKey,textLimit}=require('./resource-sources.cjs');
const {sourceRef,coverage}=require('./source-catalog.cjs');

const manifestUrl = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const bmclapiManifestUrl = 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json';
const javaMirrorRewrite = (url, mirror) => {
  if (mirror !== 'bmclapi' || typeof url !== 'string') return url;
  return url
    .replace(/^https:\/\/piston-meta\.mojang\.com/i, 'https://bmclapi2.bangbang93.com')
    .replace(/^https:\/\/piston-data\.mojang\.com/i, 'https://bmclapi2.bangbang93.com')
    .replace(/^https:\/\/launchermeta\.mojang\.com/i, 'https://bmclapi2.bangbang93.com')
    .replace(/^https:\/\/launcher\.mojang\.com/i, 'https://bmclapi2.bangbang93.com')
    .replace(/^https:\/\/resources\.download\.minecraft\.net/i, 'https://bmclapi2.bangbang93.com/assets');
};
const {profiles}=require('./version-rules.cjs');
const compatibleVersion='compatible';
const baseRelease=id=>typeof id==='string'?/^(\d+(?:\.\d+){1,3})(?=$|[-_+ ])/u.exec(id)?.[1]:undefined;
function resourcePackRelease(id){
  const normalized=baseRelease(id);
  if(!normalized||normalized!==id)return false;
  const [major,minor,patch=0]=normalized.split('.').map(Number);
  return major>1||major===1&&(minor>6||minor===6&&patch>=1);
}
function sourceReferenceVersion(sourcePath){
  const match=/(?:^|[\\/])versions[\\/]([^\\/]+)[\\/]resourcepacks(?:[\\/]|$)/i.exec(sourcePath);
  const version=baseRelease(match?.[1]);
  return resourcePackRelease(version)?version:undefined;
}
async function resolveCreationVersion(input,{importing=false,releaseCatalog}){
  if(typeof input!=='string'||/[<>:"/\\|?*\x00-\x1f]/.test(input)||/[. ]$/.test(input)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(input))throw localizedError('official.error.invalidVersion');
  const version=baseRelease(input);
  if(version&&!resourcePackRelease(version))throw localizedError('official.error.beforeResourcePacks');
  if(version&&Object.hasOwn(profiles,version))return {version,format:profiles[version]};
  if(version){
    let releases;
    try{releases=await releaseCatalog.releases();}catch(error){if(!importing)throw error;}
    if(releases?.ids.includes(version)){
      const format=importing?undefined:readClient(await releaseCatalog.client(version),version).format;
      return {version,format};
    }
  }
  if(importing)return {version:compatibleVersion,format:undefined};
  throw localizedError('official.error.invalidVersion');
}
const convertible=Object.freeze(Object.keys(profiles).reverse());
function packFields(format) {
  if (Array.isArray(format) && format.length===2 && format.every(value=>Number.isInteger(value)&&value>=0)) return {min_format:format,max_format:format};
  if (Number.isInteger(format)&&format>0) return {pack_format:format};
  throw localizedError('official.error.unknownFormat');
}
function readClient(file,id) {
  const zip=new Zip(file), info=zip.readAsText('version.json');
  const version=info?JSON.parse(info):null;
  if(version?.id && version.id!==id) throw localizedError('official.error.versionMismatch');
  const packed=version?.pack_version;
  let format=packed?.resource_major!==undefined?[packed.resource_major,packed.resource_minor]:packed?.resource??profiles[id];
  if(!format && /^1\.(6|7|8)(\.|$)/.test(id)) format=1;
  if(!format && /^1\.(9|10)(\.|$)/.test(id)) format=2;
  if(!format && /^1\.(11|12)(\.|$)/.test(id)) format=3;
  if(!format && /^1\.(13|14)(\.|$)/.test(id)) format=4;
  return {format,keys:new Set(zip.getEntries().filter(entry=>!entry.isDirectory&&entry.entryName.startsWith('assets/')).map(entry=>entry.entryName))};
}
function catalog(directory,fetcher,onLanguageChange) {
  let manifest,offline=false;
  async function write(name,bytes){await fs.mkdir(directory,{recursive:true});const file=path.join(directory,name),temp=file+'.'+randomUUID();try{await fs.writeFile(temp,bytes,{flag:'wx'});await fs.rename(temp,file);}finally{await fs.rm(temp,{force:true});}return file;}
  async function remote(url,timeout){const response=await fetcher(url,{signal:AbortSignal.timeout(timeout)});if(!response.ok)throw localizedError('official.error.officialHttp',{status:response.status});return Buffer.from(await response.arrayBuffer());}
  async function remoteWithFallback(url,timeout,valid){
    const candidates=settings.source==='auto'
      ?[javaMirrorRewrite(url,'bmclapi'),url]
      :settings.source==='bmclapi'
        ?[javaMirrorRewrite(url,'bmclapi'),url]
        :[url];
    let lastError;
    for(const candidate of [...new Set(candidates)]){
      try{
        const data=await remote(candidate,timeout);
        if(!valid(data))throw localizedError('official.error.invalidDownload');
        return data;
      }catch(error){lastError=error;}
    }
    throw lastError;
  }
  async function releases(refresh=false){
    if(!manifest||refresh){
      try{
        const urls=settings.source==='auto'||settings.source==='bmclapi'?[bmclapiManifestUrl,manifestUrl]:[manifestUrl];
        for(const url of urls){
          try{
            const bytes=await remote(url,12000),parsed=JSON.parse(bytes);
            if(!parsed.versions?.some(entry=>entry.type==='release'&&entry.id===parsed.latest?.release))throw localizedError('official.error.invalidManifest');
            await write('manifest.json',bytes);manifest=parsed;offline=false;break;
          }catch(error){if(url===manifestUrl)throw error;}
        }
      }catch(error){offline=true;if(!manifest){try{manifest=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));}catch{throw error;}}}
    }
    return {ids:manifest.versions.filter(entry=>entry.type==='release').map(entry=>entry.id),latest:manifest.latest.release,offline};
  }
  async function verified(name,url,sha1,size,timeout=180000){
    if(!/^[a-f0-9]{40}$/.test(sha1)||new URL(url).protocol!=='https:')throw localizedError('official.error.invalidFileSpec');
    const valid=data=>(size===undefined||data.length===size)&&createHash('sha1').update(data).digest('hex')===sha1;
    const file=path.join(directory,name);try{const data=await fs.readFile(file);if(valid(data))return file;}catch(error){if(error.code!=='ENOENT')throw error;}
    return write(name,await remoteWithFallback(url,timeout,valid));
  }
  const legacySources=new Map([['官方','official'],['BMCLAPI','bmclapi'],['自定义','custom'],['自动','auto']]);
  const jobs=new Map(),local=new Map();let settings={source:'official',custom:'',bedrockSource:'auto',bedrockCustom:'',neteaseMirror:''},tail=Promise.resolve();
  function checkId(id){if(typeof id!=='string'||!/^[a-z0-9][\w.-]*$/i.test(id)||/[.]$/.test(id))throw localizedError('official.error.invalidVersion');}
  function javaRef(entry,digest=null){
    const channel=entry.type!=='snapshot'?entry.type:/[-_ ](?:pre|pre-release)/i.test(entry.id)?'pre-release':
      /[-_ ]rc|release candidate/i.test(entry.id)?'rc':'snapshot';
    return sourceRef({sourceId:'mojang-java',edition:'java',distribution:'java',gameVersion:entry.id,channel,revision:entry.sha1,digest});
  }
  async function resolveJavaEntry(entry,list,isOffline){
    const ref=javaRef(entry);
    let cached=false,digest=null,keys=[];
    try{
      const spec=await descriptor(entry.id,list,entry);
      const file=await cachedSourceClient(entry.id,spec);
      if(file){keys=[...readClient(file,entry.id).keys];cached=true;digest=spec.sha1;}
    }catch{}
    return {ref:{...ref,digest},downloadable:!isOffline,cached,offlineAvailable:cached,coverage:javaCoverage(ref,keys)};
  }
  async function versions(refresh=false,onBatch=null){
    await ready;
    if(typeof onBatch==='function'&&!manifest){
      try{
        const disk=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));
        if(Array.isArray(disk?.versions)&&disk.versions.length){
          const quick=disk.versions.slice(0,80).map(entry=>{
            const ref=javaRef(entry);
            const cached=hashes.has(entry.id);
            return {ref,downloadable:true,cached,offlineAvailable:cached,coverage:javaCoverage(ref,[])};
          });
          onBatch({edition:'java',done:false,loaded:quick.length,total:disk.versions.length,offline:true,versions:quick});
        }
      }catch{}
    }
    await releases(refresh);
    const list=manifest.versions,total=list.length,all=[];
    const batchSize=40;
    for(let i=0;i<total;i+=batchSize){
      const slice=list.slice(i,i+batchSize);
      const chunk=await Promise.all(slice.map(entry=>resolveJavaEntry(entry,manifest,offline)));
      all.push(...chunk);
      if(typeof onBatch==='function'){
        onBatch({edition:'java',done:all.length>=total,loaded:all.length,total,offline,versions:chunk});
      }
    }
    return {offline,latest:manifest.latest,versions:all};
  }
  const javaCoverage=(ref,keys)=>coverage(ref,keys,{texture:{edit:true,export:true},text:{edit:true,export:true},
    audio:{export:true},model:{export:true},binary:{export:true}});
  async function verifiedClientFile(file,spec){
    try{const stat=await fs.lstat(file);return stat.isFile()&&stat.size===spec.size&&await digest(file)===spec.sha1;}
    catch(error){if(error.code==='ENOENT')return false;throw error;}
  }
  function legacyClientFile(id){
    if(!/^[a-z0-9][\w. -]*$/i.test(id)||/[. ]$/.test(id)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id))return null;
    return path.join(directory,`${id}.jar`);
  }
  async function cachedSourceClient(id,spec){
    const locked=path.join(directory,`${spec.sha1}.jar`);
    if(await verifiedClientFile(locked,spec))return locked;
    const legacy=legacyClientFile(id);
    return legacy&&await verifiedClientFile(legacy,spec)?legacy:null;
  }
  const lockedJobs=new Map();
  async function localManifest(){
    await ready;
    if(manifest)return manifest;
    try{return JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  async function downloadedRefs(){
    const list=await localManifest();
    if(!list)return [];
    const names=new Set(await fs.readdir(directory)),refs=[];
    for(const entry of list.versions){
      if(!names.has(entry.sha1+'.json'))continue;
      const spec=await descriptor(entry.id,list,entry).catch(()=>null);
      if(spec&&(names.has(spec.sha1+'.jar')||hashes.get(entry.id)===spec.sha1))refs.push(javaRef(entry,spec.sha1));
    }
    return refs;
  }
  async function cachedArchive(ref,localOnly=false){
    if(ref?.sourceId!=='mojang-java'||ref.edition!=='java'||ref.distribution!=='java')return null;
    if(!localOnly&&!manifest)await releases();
    const list=localOnly?await localManifest():manifest;
    const entry=list?.versions.find(item=>item.id===ref.gameVersion&&item.sha1===ref.revision);
    if(!entry||javaRef(entry).channel!==ref.channel)return null;
    const spec=await descriptor(entry.id,localOnly?list:undefined,entry);
    if(ref.digest&&ref.digest!==spec.sha1)return null;
    const file=await cachedSourceClient(entry.id,spec);
    return file?archiveSource(file,{edition:'java',ref:javaRef(entry,spec.sha1)}):null;
  }
  async function downloadSource(input){
    const ref=sourceRef(input);
    if(ref.sourceId!=='mojang-java'||ref.edition!=='java'||ref.distribution!=='java'||!/^[a-f0-9]{40}$/.test(ref.revision))throw new Error('Invalid Java source revision');
    let entry=manifest?.versions.find(item=>item.id===ref.gameVersion&&item.sha1===ref.revision);
    if(!entry){
      await releases().catch(()=>{});
      entry=manifest?.versions.find(item=>item.id===ref.gameVersion&&item.sha1===ref.revision);
    }
    if(!entry)throw localizedError('official.error.notListed');
    if(javaRef(entry).channel!==ref.channel)throw new Error('Java source channel mismatch');
    const spec=await descriptor(ref.gameVersion,undefined,entry);
    if(ref.digest&&ref.digest!==spec.sha1)throw new Error('Java source digest mismatch');
    const name=`${spec.sha1}.jar`;
    if(!lockedJobs.has(spec.sha1)){
      const job=(async()=>{
        return await cachedSourceClient(ref.gameVersion,spec)??verified(name,spec.url,spec.sha1,spec.size);
      })().finally(()=>lockedJobs.delete(spec.sha1));
      lockedJobs.set(spec.sha1,job);
    }
    const file=await lockedJobs.get(spec.sha1),lockedRef=javaRef(entry,spec.sha1);
    const reader=await archiveSource(file,{edition:'java',ref:lockedRef});
    const {issues:languageIssues}=await prepareLanguages(ref.gameVersion,reader,{retry:true});
    return {file,ref:lockedRef,keys:reader.keys,coverage:javaCoverage(lockedRef,reader.keys),languageIssues};
  }
  const hashes=new Map(),extractions=new Map();
  async function prepareAssets(id,sha1){
    const known=extractions.get(id);
    if(known?.sha1===sha1)return known.promise;
    if(known)await known.promise.catch(()=>{});
    const root=path.join(directory,'extracted'),target=path.join(root,id),marker='client.json';
    const promise=(async()=>{
      try{const mark=JSON.parse(await fs.readFile(path.join(target,marker),'utf8'));if(mark.version===id&&mark.sha1===sha1)return target;}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
      await fs.mkdir(root,{recursive:true});const temp=await fs.mkdtemp(path.join(root,'.prepare-'));
      try{await extractAssets(path.join(directory,id+'.jar'),temp);await fs.writeFile(path.join(temp,marker),JSON.stringify({version:id,sha1}));await fs.rm(target,{recursive:true,force:true});await fs.rename(temp,target);return target;}finally{await fs.rm(temp,{recursive:true,force:true});}
    })();
    extractions.set(id,{sha1,promise});
    try{return await promise;}catch(error){if(extractions.get(id)?.promise===promise)extractions.delete(id);throw error;}
  }
  async function extractedAssetPath(id,key){
    checkId(id);if(!assetKey(key))return null;await ready;
    const sha1=hashes.get(id);if(!sha1)return null;
    const file=path.join(await prepareAssets(id,sha1),key);
    try{return (await fs.stat(file)).isFile()?file:null;}catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return null;throw error;}
  }
  async function readClientAsset(id,key){
    const file=await extractedAssetPath(id,key);if(file)return fs.readFile(file);
    if(!assetKey(key)||!hashes.has(id))return null;
    return new Zip(path.join(directory,id+'.jar')).readFile(key);
  }
  const assetIndexes=new Map(),assetDescriptors=new Map(),assetTransfers=new Map();
  function shareTransfer(hash,work){
    if(!assetTransfers.has(hash))assetTransfers.set(hash,work().finally(()=>assetTransfers.delete(hash)));
    return assetTransfers.get(hash);
  }
  async function templateAssetIndex(id,download=false,entry){
    await ready;
    entry??=manifest?.versions.find(item=>item.id===id);
    const revision=entry?.sha1??id;
    let spec=assetDescriptors.get(revision);
    if(!spec){
      let list=manifest;
      try{list??=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));}
      catch(error){if(error.code==='ENOENT')return null;throw error;}
      try{({assetIndexSpec:spec}=await versionDescription(id,list,entry));}
      catch(error){if(error.code==='ENOENT'||error.messageKey==='official.error.notListed')return null;throw error;}
      if(!spec||!/^[a-f0-9]{40}$/.test(spec.sha1)||!Number.isSafeInteger(spec.size)||spec.size<1||spec.size>32*1024*1024)return null;
      assetDescriptors.set(revision,spec);
    }
    if(assetIndexes.has(spec.sha1))return assetIndexes.get(spec.sha1);
    const name=`asset-index-${spec.sha1}.json`;
    let bytes;
    try{
      const file=download?await shareTransfer(name,()=>verified(name,spec.url,spec.sha1,spec.size,20000)):path.join(directory,name);
      const stat=await fs.lstat(file);
      if(stat.isSymbolicLink()||!stat.isFile()||stat.size!==spec.size)return null;
      bytes=await fs.readFile(file);
    }catch(error){if(error.code==='ENOENT')return null;throw error;}
    if(bytes.length!==spec.size||createHash('sha1').update(bytes).digest('hex')!==spec.sha1)return null;
    const entries=new Map();
    for(const [name,entry] of Object.entries(JSON.parse(bytes)?.objects??{})){
      const key='assets/'+(/^(?:icons|lang|music|records|sound|sounds)\//.test(name)?'minecraft/':'')+name;
      if(templateKey(key)&&/^[a-f0-9]{40}$/.test(entry?.hash)&&Number.isSafeInteger(entry.size)&&entry.size>=0)entries.set(key,entry);
    }
    assetIndexes.set(spec.sha1,entries);
    if(assetIndexes.size>8)assetIndexes.delete(assetIndexes.keys().next().value);
    return entries;
  }
  async function readIndexedAsset(entry,limit){
    if(limit===0)return Buffer.alloc(0);
    if(entry.size>limit)throw localizedError('resource.error.size',{limit});
    const {hash,size}=entry,relative=`${hash.slice(0,2)}/${hash}`;
    const filename=path.join('asset-objects',relative),file=path.join(directory,filename);
    const valid=bytes=>bytes.length===size&&createHash('sha1').update(bytes).digest('hex')===hash;
    try{
      const stat=await fs.lstat(file);
      if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size===size){
        const bytes=await fs.readFile(file);
        if(valid(bytes))return bytes;
      }
    }catch(error){if(error.code!=='ENOENT')throw error;}
    return shareTransfer(relative,()=>downloadAsset(relative,filename,size,valid));
  }
  async function downloadAsset(relative,filename,size,valid){
    const url=`https://resources.download.minecraft.net/${relative}`;
    const urls=['auto','bmclapi'].includes(settings.source)?[javaMirrorRewrite(url,'bmclapi'),url]:[url];
    let bytes;
    for(const candidate of urls){
      try{
        const response=await fetcher(candidate,{signal:AbortSignal.timeout(20000)});
        if(!response.ok||!response.body)throw localizedError('official.error.downloadHttp',{status:response.status});
        const chunks=[];let total=0;
        for await(const chunk of response.body){
          total+=chunk.length;
          if(total>size)throw localizedError('official.error.downloadSize');
          chunks.push(chunk);
        }
        bytes=Buffer.concat(chunks,total);
        if(!valid(bytes))throw localizedError('official.error.checksumMismatch');
        break;
      }catch(error){if(candidate===url)throw error;}
    }
    await fs.mkdir(path.dirname(path.join(directory,filename)),{recursive:true});
    await write(filename,bytes);
    return bytes;
  }
  let languageCache;
  const languageStates=new Map();
  function languages(){
    return languageCache??=require('./mc-lang.cjs').createMcLang(path.join(directory,'mc-lang'),api,fetcher,(id,lang)=>{
      const state=languageStates.get(id);
      if(state){
        state.issues=state.issues.filter(issue=>issue.lang!==lang);
        if(state.pending){state.changed.add(lang);return;}
      }
      onLanguageChange?.(id,lang);
    });
  }
  function languageStatus(id){
    const state=languageStates.get(id);
    return {pending:!!state?.pending,issues:state?.issues??[]};
  }
  async function installLanguages(id,reader,entry,state){
    const locales=new Map(),service=languages();
    for(const key of reader.languageKeys??reader.keys){
      const match=/^(?:assets\/minecraft\/)?lang\/(en_us|zh_cn)\.(json|lang)$/i.exec(key);
      if(match)locales.set(match[1].toLowerCase(),{key,format:match[2].toLowerCase()});
    }
    const codes=['en_us','zh_cn'];
    const tasks=codes.map(async lang=>{
      const bundled=locales.get(lang);
      if(bundled){
        const {key,format}=bundled;
        return service.install(id,lang,{format,rev:reader.ref.digest+':'+key,source:'client'},()=>reader.read(key,textLimit));
      }
      const assets=await templateAssetIndex(id,true,entry);
      const availableLangs=[],candidates=[];
      for(const [key,item] of assets??[]){
        const match=/^assets\/minecraft\/lang\/([a-z]{2,3}(?:_[a-z0-9]{2,8}){1,3})\.(json|lang)$/i.exec(key);
        if(!match)continue;
        availableLangs.push(match[1].toLowerCase());
        if(match[1].toLowerCase()===lang)candidates.push({item,format:match[2].toLowerCase()});
      }
      const translation=candidates.find(value=>value.format==='json')??candidates[0];
      if(!translation)throw localizedError('mcLang.missing');
      const {item,format}=translation;
      return service.install(id,lang,{format,rev:item.hash,source:settings.source==='bmclapi'?'bmclapi':'official',availableLangs},
        ()=>readIndexedAsset(item,textLimit));
    });
    const results=await Promise.allSettled(tasks);
    for(const [index,result] of results.entries()){
      if(result.status==='rejected')state.issues.push({lang:codes[index],message:result.reason.message});
    }
  }
  async function prepareLanguages(id,reader,{retry=false}={}){
    const list=await localManifest().catch(error=>{
      languageStates.set(id,{issues:[{lang:'zh_cn',message:error.message}]});
      return null;
    });
    const entry=list?.versions.find(item=>item.id===id&&(!reader||item.sha1===reader.ref.revision));
    if(!entry)return {issues:languageStates.get(id)?.issues??[]};
    const previous=languageStates.get(id);
    if(previous?.pending){
      await previous.pending;
      if(previous.revision!==entry.sha1)return prepareLanguages(id,reader,{retry});
      return {issues:previous.issues};
    }
    if(previous?.revision===entry.sha1&&!retry&&(!previous.issues.length||Date.now()-previous.time<60000))return {issues:previous.issues};
    const state={revision:entry.sha1,issues:[],changed:new Set()};
    languageStates.set(id,state);
    state.pending=(async()=>{
      if(!reader&&local.get(id)?.status==='unverified'){
        const spec=await descriptor(id,undefined,entry);
        if(!await verifyLocal(id,spec))throw localizedError('official.error.redownload');
      }
      if(!reader)reader=await cachedArchive(javaRef(entry),true);
      if(!reader){languageStates.delete(id);return;}
      await installLanguages(id,reader,entry,state);
    })().catch(error=>{state.issues.push({lang:'zh_cn',message:error.message});});
    await state.pending;
    state.pending=null;state.time=Date.now();
    if(state.issues.length)state.changed.add('zh_cn');
    for(const lang of state.changed)onLanguageChange?.(id,lang);
    return {issues:state.issues};
  }
  async function templateAssets(id,localArchive){
    if(id===compatibleVersion)return localArchive??null;
    await ready;checkId(id);
    const list=await localManifest(),entry=list?.versions.find(item=>item.id===id);
    const jar=hashes.has(id)?await archiveSource(path.join(directory,id+'.jar')):
      entry?await cachedArchive(javaRef(entry),true).catch(error=>{if(error.code!=='ENOENT')throw error;return null;}):null;
    const assets=await templateAssetIndex(id);
    if(!localArchive&&!jar&&!assets)return null;
    const keys=[...new Set([...(localArchive?.keys??[]),...(jar?.keys??[]),...(assets?.keys()??[])])];
    return {keys,languageRef:{edition:'java',sourceId:'mojang-java',gameVersion:id},
      languageKeys:[...(localArchive?.keys??[]),...(jar?.keys??[])].filter(key=>key.includes('/lang/')),async read(key,limit){
      if(!templateKey(key))return null;
      const bundled=await localArchive?.read(key,limit)??await jar?.read(key,limit);
      return bundled??(assets?.has(key)?await readIndexedAsset(assets.get(key),limit):null);
    }};
  }
  function validateSource(config){
    const source=config.source??'official';
    const custom=typeof config.custom==='string'?config.custom.trim():'';
    if(!['auto','official','bmclapi','custom'].includes(source))throw localizedError('official.error.unknownSource');
    if(custom||source==='custom'){
      const url=new URL(custom);
      if(url.protocol!=='https:'||url.username||url.password||!custom.includes('{'))throw localizedError('official.error.customUrl');
      if(!/\{(version|sha1|path)\}/.test(custom)||/[{}]/.test(custom.replace(/\{(version|sha1|path)\}/g,'')))throw localizedError('official.error.customPlaceholders');
    }
    const bedrockSource=['auto','official','ghfast','ghproxy','custom'].includes(config.bedrockSource)?config.bedrockSource:(settings.bedrockSource??'auto');
    const bedrockCustom=typeof config.bedrockCustom==='string'?config.bedrockCustom.trim():(settings.bedrockCustom??'');
    if(bedrockSource==='custom'||bedrockCustom){
      const bUrl=new URL(bedrockCustom);
      if(bUrl.protocol!=='https:'||bUrl.username||bUrl.password)throw localizedError('official.error.customUrl');
    }
    const neteaseMirror=typeof config.neteaseMirror==='string'?config.neteaseMirror.trim():(settings.neteaseMirror??'');
    if(neteaseMirror){
      const nUrl=new URL(neteaseMirror);
      if(nUrl.protocol!=='https:'||nUrl.username||nUrl.password)throw localizedError('official.error.customUrl');
    }
    return {source,custom,bedrockSource,bedrockCustom,neteaseMirror};
  }
  async function digest(file){const hash=createHash('sha1');for await(const chunk of require('node:fs').createReadStream(file))hash.update(chunk);return hash.digest('hex');}
  async function versionDescription(id,cached,locked){const list=cached||manifest;const entry=locked??list?.versions.find(item=>item.id===id);if(!entry)throw localizedError('official.error.notListed');const name=entry.sha1+'.json';if(!/^[0-9a-f]{40}\.json$/.test(name))throw localizedError('official.error.invalidDescriptorHash');const file=cached?path.join(directory,name):await verified(name,entry.url,entry.sha1);const bytes=await fs.readFile(file);if(createHash('sha1').update(bytes).digest('hex')!==entry.sha1)throw localizedError('official.error.descriptorMismatch');const meta=JSON.parse(bytes);if(meta.id!==id)throw localizedError('official.error.invalidClientSpec');return {clientSpec:meta.downloads?.client,assetIndexSpec:meta.assetIndex};}
  async function descriptor(id,cached,locked){const {clientSpec:spec}=await versionDescription(id,cached,locked);if(!spec||!Number.isSafeInteger(spec.size)||spec.size<=0||!/^[a-f0-9]{40}$/.test(spec.sha1))throw localizedError('official.error.invalidClientSpec');return spec;}
  async function localClient(id){
    await ready;checkId(id);const sha1=hashes.get(id);if(!sha1)return null;
    try{const bytes=await fs.readFile(path.join(directory,id+'.jar'));return createHash('sha1').update(bytes).digest('hex')===sha1?{bytes,sha1}:null;}catch(error){if(error.code==='ENOENT')return null;throw error;}
  }
  async function languageDescription(id){await ready;checkId(id);const {offline}=await releases(true);return {...await versionDescription(id),offline,source:settings.source==='bmclapi'?'bmclapi':'official'};}
  async function verifyLocal(id,spec){const file=path.join(directory,id+'.jar');const stat=await fs.stat(file);const good=await verifiedClientFile(file,spec);if(good)hashes.set(id,spec.sha1);else hashes.delete(id);local.set(id,{id,size:stat.size,status:good?'verified':'verification-failed'});return good;}
  const ready=(async()=>{
    await fs.mkdir(directory,{recursive:true});
    for(const cfg of ['download-source.json','下载源.json']){
      try{
        const saved=JSON.parse(await fs.readFile(path.join(directory,cfg),'utf8'));
        settings=validateSource({...saved,source:legacySources.get(saved.source)??saved.source});break;
      }catch{continue;}
    }
    let cached;
    try{cached=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));}catch{}
    for(const name of await fs.readdir(directory)){
      if(!name.endsWith('.jar'))continue;
      const id=name.slice(0,-4),file=legacyClientFile(id);
      if(!file||/^[a-f0-9]{40}$/.test(id)||!(/^\d[\w.-]*$/.test(id)||cached?.versions?.some(entry=>entry.id===id)))continue;
      try{await verifyLocal(id,await descriptor(id,cached));}
      catch{local.set(id,{id,size:(await fs.stat(file)).size,status:'unverified'});}
    }
  })();
  function enqueue(id,mode='normal',languageSpec=null){
    checkId(id);
    const previous=jobs.get(id);
    if(previous&&['queued','downloading','verifying'].includes(previous.state)){
      if(!languageSpec)previous.prepareAssets=true;
      return previous;
    }
    const controller=new AbortController(),job={id,state:'queued',done:0,total:0,source:'',error:'',controller,prepareAssets:!languageSpec};
    jobs.set(id,job);
    let clientHash;
    const clientReady=tail.then(async()=>{await ready;const signal=controller.signal;signal.throwIfAborted();const config={...settings};job.source=languageSpec?'official':config.source;if(!languageSpec)await releases();const spec=languageSpec??await descriptor(id);clientHash=spec.sha1;signal.throwIfAborted();job.total=spec.size;job.state='verifying';const file=path.join(directory,id+'.jar');
      if(mode!=='force'){let good=false;try{good=await verifyLocal(id,spec);}catch(error){if(error.code!=='ENOENT')throw error;}signal.throwIfAborted();if(good){job.done=spec.size;return file;}if(mode==='verify')throw localizedError('official.error.redownload');}
      const urls=languageSpec||config.source==='official'
        ?[spec.url]
        :config.source==='bmclapi'
          ?[`https://bmclapi2.bangbang93.com/version/${encodeURIComponent(id)}/client`,spec.url]
          :config.source==='auto'
            ?[`https://bmclapi2.bangbang93.com/version/${encodeURIComponent(id)}/client`,spec.url]
            :[config.custom.replaceAll('{version}',encodeURIComponent(id)).replaceAll('{sha1}',spec.sha1).replaceAll('{path}',new URL(spec.url).pathname.slice(1))];
      for(const url of urls){
        job.state='downloading';job.done=0;
        const temp=file+'.'+randomUUID()+'.part',hash=createHash('sha1');
        try{
          const res=await fetcher(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(300000)])});
          if(!res.ok||!res.body)throw localizedError('official.error.downloadHttp',{status:res.status});
          const handle=await fs.open(temp,'wx');
          try{
            for await(const chunk of res.body){
              signal.throwIfAborted();
              job.done+=chunk.length;
              if(job.done>spec.size)throw localizedError('official.error.downloadSize');
              hash.update(chunk);
              await handle.writeFile(chunk);
            }
          }finally{await handle.close();}
          job.state='verifying';signal.throwIfAborted();
          if(job.done!==spec.size||hash.digest('hex')!==spec.sha1)throw localizedError('official.error.checksumMismatch');
          await fs.rename(temp,file);
          local.set(id,{id,size:job.done,status:'verified'});
          return file;
        }catch(error){
          if(signal.aborted||url===urls.at(-1))throw error;
        }finally{await fs.rm(temp,{force:true});}
      }
    }).then(file=>{
      hashes.set(id,clientHash);
      controller.signal.throwIfAborted();
      return file;
    });
    job.clientReady=clientReady;
    tail=clientReady.catch(()=>{});
    job.promise=clientReady.then(async file=>{
      if(job.prepareAssets){
        await prepareAssets(id,clientHash);
        controller.signal.throwIfAborted();
        job.languageIssues=(await prepareLanguages(id,undefined,{retry:true})).issues;
      }
      controller.signal.throwIfAborted();job.state='complete';return file;
    }).catch(error=>{job.state=controller.signal.aborted?'cancelled':'failed';job.error=error.message;throw error;});
    job.promise.catch(()=>{});
    return job;
  }
  async function status(){await ready;return {settings,local:[...local.values()],jobs:[...jobs.values()].map(({promise,clientReady,controller,prepareAssets,...row})=>row)};}
  async function manage(action,id){await ready;checkId(id);const job=jobs.get(id);if(action==='cancel'){if(job){job.controller.abort();if(job.state==='queued')job.state='cancelled';}return;}if(action==='delete'){if(job&&['queued','downloading','verifying'].includes(job.state))throw localizedError('official.error.activeDownload');hashes.delete(id);await extractions.get(id)?.promise.catch(()=>{});await fs.rm(path.join(directory,id+'.jar'),{force:true});await fs.rm(path.join(directory,'extracted',id),{recursive:true,force:true});extractions.delete(id);local.delete(id);jobs.delete(id);return;}if(!['normal','force','verify'].includes(action))throw localizedError('official.error.unknownAction');enqueue(id,action);}
  async function sourceFormat(ref){
    const downloaded=await downloadSource(ref);
    return readClient(downloaded.file,ref.gameVersion).format;
  }
  async function conversionClient(id,ref){
    if(ref&&(ref.sourceId!=='mojang-java'||ref.gameVersion!==id||ref.edition!=='java'))throw localizedError('official.error.versionMismatch');
    if(!ref){
      let entry=(await localManifest())?.versions.find(item=>item.id===id);
      if(!entry){
        await releases(true);
        entry=manifest.versions.find(item=>item.id===id);
      }
      if(!entry)throw localizedError('official.error.notListed');
      ref=javaRef(entry);
    }
    if(ref.channel==='release'&&!resourcePackRelease(id))throw localizedError('official.error.beforeResourcePacks');
    let reader=await cachedArchive(ref,true).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
    if(reader)await prepareLanguages(id,reader);
    else{
      const downloaded=await downloadSource(ref);
      reader=await archiveSource(downloaded.file,{edition:'java',ref:downloaded.ref});
    }
    const {format}=readClient(reader.path,id);
    if(reader.reason||!format)throw localizedError('official.error.unknownFormat');
    return {gameVersion:id,format,reader,keys:new Set(reader.keys)};
  }
  const api={languages,languageStatus,prepareLanguages,releases,versions,downloadedRefs,downloadSource,cachedArchive,sourceFormat,conversionClient,client:id=>enqueue(id).promise,status,manage,readClientAsset,extractedAssetPath,localClient,languageDescription,templateAssets,prepareTemplateAssets:id=>templateAssetIndex(id,true),
    async languageClient(id,spec){
      // The full job can itself be waiting for the English translation currently being refreshed.
      await enqueue(id,'normal',spec).clientReady;
      const result=await localClient(id);
      if(result?.sha1!==spec.sha1)throw localizedError('official.error.checksumMismatch');
      return result;
    },
    async save(config){await ready;const value=validateSource(config);await write('download-source.json',JSON.stringify(value));settings=value;}};
  return api;
}
module.exports={catalog,profiles,convertible,packFields,readClient,resolveCreationVersion,sourceReferenceVersion,compatibleVersion,resourcePackRelease};

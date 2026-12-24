const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {archiveSource,importLimit}=require('./resource-sources.cjs');
const {bedrockResourceKey}=require('./paths.cjs');
const {sourceRef,sameSource,digestBytes,atomicWrite,coverage}=require('./source-catalog.cjs');

const repository='Mojang/bedrock-samples';
const api=`https://api.github.com/repos/${repository}`;
const BEDROCK_MIRRORS={
  ghfast:url=>`https://ghfast.top/${url}`,
  ghproxy:url=>`https://gh-proxy.com/${url}`,
};
function bedrockCatalog(directory,fetcher){
  const manifest=path.join(directory,'catalog.json'),jobs=new Map();
  let rows,offline=false,refreshJob;
  let sourceConfig={source:'auto',custom:''};
  function setSource(cfg){
    if(!cfg)return;
    const source=['auto','official','ghfast','ghproxy','custom'].includes(cfg.source)?cfg.source:'auto';
    const custom=typeof cfg.custom==='string'?cfg.custom.trim():'';
    sourceConfig={source,custom};
  }
  function getSource(){return {...sourceConfig};}
  function archiveUrls(revision){
    const codeload=`https://codeload.github.com/${repository}/zip/${revision}`;
    const archive=`https://github.com/${repository}/archive/${revision}.zip`;
    if(sourceConfig.source==='official')return [codeload];
    if(sourceConfig.source==='ghfast')return [BEDROCK_MIRRORS.ghfast(archive),codeload];
    if(sourceConfig.source==='ghproxy')return [BEDROCK_MIRRORS.ghproxy(archive),codeload];
    if(sourceConfig.source==='custom'&&sourceConfig.custom){
      const c=sourceConfig.custom;
      const customUrl=c.includes('{revision}')?c.replaceAll('{revision}',encodeURIComponent(revision)):`${c.replace(/\/+$/,'')}/${archive}`;
      return [customUrl,codeload];
    }
    return [codeload,BEDROCK_MIRRORS.ghfast(archive),BEDROCK_MIRRORS.ghproxy(archive)];
  }
  async function request(url){
    const response=await fetcher(url,{signal:AbortSignal.timeout(60000)});
    if(!response.ok)throw new Error(`Bedrock samples HTTP ${response.status}`);
    return response;
  }
  async function requestArchive(revision){
    let lastError;
    for(const url of archiveUrls(revision)){
      try{return await request(url);}catch(error){lastError=error;}
    }
    throw lastError??new Error('Bedrock samples download failed');
  }
  async function pages(endpoint,onPage=null){
    const values=[];
    for(let page=1;;page++){
      const batch=await (await request(`${api}/${endpoint}?per_page=100&page=${page}`)).json();
      if(!Array.isArray(batch))throw new Error('Invalid Bedrock samples catalog page');
      values.push(...batch);
      if(typeof onPage==='function')onPage(batch,values.length);
      if(batch.length<100)return values;
    }
  }
  async function refresh(onBatch=null){
    try{
      const [releases,tags]=await Promise.all([pages('releases'),pages('tags',(batch,loaded)=>{
        if(typeof onBatch==='function'&&batch.length){
          const partial=batch.flatMap(tag=>{
            const match=/^v?(\d+(?:\.\d+){1,3})(.*)$/i.exec(tag.name);
            if(!match||!/^[a-f0-9]{40}$/.test(tag.commit?.sha))return [];
            const channel=/preview|beta|test/i.test(match[2])?'preview':'release';
            const ref=sourceRef({sourceId:repository,edition:'bedrock',distribution:'bedrock',gameVersion:match[1],channel,revision:tag.commit.sha});
            return [{tag:tag.name,sampleRelease:null,ref,downloadable:true,cached:false,offlineAvailable:false,cacheState:'missing',reason:null,root:null,roots:[],coverage:coverage(ref,[])}];
          });
          if(partial.length)onBatch({edition:'bedrock',done:false,loaded,total:0,offline:false,versions:partial});
        }
      })]);
      const byTag=new Map(releases.filter(row=>!row.draft).map(row=>[row.tag_name,row]));
      const next=tags.flatMap(tag=>{
        const match=/^v?(\d+(?:\.\d+){1,3})(.*)$/i.exec(tag.name);
        if(!match||!/^[a-f0-9]{40}$/.test(tag.commit?.sha))return [];
        const release=byTag.get(tag.name);
        const channel=release?.prerelease||/preview|beta|test/i.test(match[2])?'preview':'release';
        return [{tag:tag.name,sampleRelease:release?.published_at??null,ref:sourceRef({sourceId:repository,
          edition:'bedrock',distribution:'bedrock',gameVersion:match[1],channel,revision:tag.commit.sha})}];
      });
      if(!next.length)throw new Error('Empty Bedrock samples catalog');
      await atomicWrite(manifest,JSON.stringify(next));rows=next;offline=false;
    }catch(error){
      offline=true;
      if(!rows){try{rows=JSON.parse(await fs.readFile(manifest,'utf8'));}catch{throw error;}}
    }
  }
  async function ensureCatalog(force=false,onBatch=null){
    if(!rows||force){
      refreshJob??=refresh(onBatch).finally(()=>{refreshJob=null;});
      await refreshJob;
    }
  }
  async function versions(force=false,onBatch=null){
    if(typeof onBatch==='function'&&!rows){
      try{
        const disk=JSON.parse(await fs.readFile(manifest,'utf8'));
        if(Array.isArray(disk)&&disk.length){
          const quick=disk.map(row=>({...row,downloadable:true,cached:false,offlineAvailable:false,cacheState:'missing',reason:null,root:null,roots:[],coverage:coverage(row.ref,[])}));
          onBatch({edition:'bedrock',done:false,loaded:quick.length,total:quick.length,offline:true,versions:quick});
        }
      }catch{}
    }
    await ensureCatalog(force,onBatch);
    const total=rows.length,all=[],batchSize=40;
    for(let i=0;i<total;i+=batchSize){
      const slice=rows.slice(i,i+batchSize);
      const chunk=await Promise.all(slice.map(async row=>{
        let invalid=false;
        const source=await cached(row.ref).catch(()=>{invalid=true;return null;});
        const ready=!!source&&!source.reason;
        return {...row,ref:source?.ref??row.ref,downloadable:!offline,cached:ready,offlineAvailable:ready,
          cacheState:invalid?'invalid':ready?'ready':source?.reason==='select-root'?'select-root':source?'invalid':'missing',
          reason:invalid?'invalid-cache':source?.reason??null,root:source?.root??null,roots:source?.roots??[],coverage:source?.coverage??coverage(row.ref,[])};
      }));
      all.push(...chunk);
      if(typeof onBatch==='function'){
        onBatch({edition:'bedrock',done:all.length>=total,loaded:all.length,total,offline,versions:chunk});
      }
    }
    return {offline,versions:all};
  }
  function files(ref){
    if(ref.sourceId!==repository||ref.edition!=='bedrock'||ref.distribution!=='bedrock'||!/^[a-f0-9]{40}$/.test(ref.revision))throw new Error('Invalid Bedrock samples revision');
    const root=path.join(directory,'revisions',ref.revision);
    return {root,stamp:path.join(root,'digest')};
  }
  async function localRows(){
    if(rows)return rows;
    try{return JSON.parse(await fs.readFile(manifest,'utf8'));}
    catch(error){if(error.code==='ENOENT')return [];throw error;}
  }
  async function downloadedRefs(){
    const refs=[];
    for(const {ref} of await localRows()){
      const file=files(ref);
      try{
        const digest=await fs.readFile(file.stamp,'utf8');
        if(!/^[a-f0-9]{64}$/.test(digest))continue;
        await fs.access(path.join(file.root,digest+'.zip'));
        refs.push({...ref,digest});
      }catch(error){if(error.code!=='ENOENT')throw error;}
    }
    return refs;
  }
  async function identity(ref,localOnly=false){
    files(ref);
    if(!localOnly)await ensureCatalog();
    const row=(await localRows()).find(({ref:known})=>sameSource(known,{...ref,digest:known.digest}));
    if(!row)throw new Error('Bedrock samples identity mismatch');
    return row.ref;
  }
  async function cached(ref,root,localOnly=false){
    const verified=await identity(ref,localOnly);
    const file=files(ref);
    let digest;
    try{digest=await fs.readFile(file.stamp,'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}
    if(ref.digest&&ref.digest!==digest)throw new Error('Bedrock samples digest mismatch');
    const options={edition:'bedrock',root,ref:{...verified,digest},verifyEntries:true};
    if(!/^[a-f0-9]{64}$/.test(digest))throw new Error('Invalid Bedrock samples digest');
    const archive=path.join(file.root,`${digest}.zip`);
    const reader=await archiveSource(archive,options);
    if(!reader)throw new Error('Missing Bedrock samples archive');
    if(root!==undefined)return reader;
    const resourceRoot=reader.roots.find(value=>/(?:^|\/)resource_pack$/.test(value));
    return resourceRoot===undefined?reader:archiveSource(archive,{...options,root:resourceRoot});
  }
  async function download(input,root){
    const ref=sourceRef(input),file=files(ref);
    const verified=await identity(ref);
    const existing=await cached(ref,root).catch(()=>null);
    if(existing&&existing.reason!=='no-resources')return existing;
    if(!jobs.has(ref.revision)){
      const job=(async()=>{
        const response=await requestArchive(ref.revision);
        const chunks=[];let size=0;
        for await(const chunk of response.body){
          size+=chunk.length;
          if(size>256*1024*1024)throw new Error('Bedrock samples archive exceeds size limit');
          chunks.push(chunk);
        }
        const bytes=Buffer.concat(chunks),digest=digestBytes(bytes);
        if(ref.digest&&ref.digest!==digest)throw new Error('Bedrock samples digest mismatch');
        const candidate=path.join(file.root,`${digest}.zip`);
        const temp=path.join(file.root,`${randomUUID()}.part`);
        await fs.mkdir(file.root,{recursive:true});
        try{
          await fs.writeFile(temp,bytes,{flag:'wx'});
          const reader=await archiveSource(temp,{edition:'bedrock',ref:{...verified,digest},verifyEntries:true});
          if(!reader?.roots.length)throw new Error('Bedrock samples archive has no resource roots');
          await fs.rename(temp,candidate);
        }finally{await fs.rm(temp,{force:true});}
        await atomicWrite(file.stamp,digest);
      })().finally(()=>jobs.delete(ref.revision));
      jobs.set(ref.revision,job);
    }
    await jobs.get(ref.revision);
    return cached(ref,root);
  }
  return {versions,download,cached,downloadedRefs,setSource,getSource};
}

function neteaseBaseline({neteaseVersion,baseBedrock=null,deltaLayers=[]}){
  if(typeof neteaseVersion!=='string'||!neteaseVersion.trim())throw new TypeError('Missing NetEase version');
  const base=baseBedrock&&sourceRef(baseBedrock);
  if(base&&(base.edition!=='bedrock'||base.channel!=='release'||base.distribution==='netease'))throw new Error('NetEase base must be an international release');
  return {neteaseVersion,baseBedrock:base,deltaLayers:deltaLayers.map(layer=>{
    if(!['full','patch'].includes(layer.kind)||!layer.reader)throw new Error('Invalid NetEase layer');
    const remove=layer.remove??[];
    if(!Array.isArray(remove)||remove.some(key=>typeof key!=='string'||!bedrockResourceKey(key)||key.split('/').some(part=>!part||part==='.'||part==='..'||/[\\:\x00-\x1f]/.test(part))))throw new Error('Invalid NetEase deletion');
    if(layer.reader.reason&&!(layer.reader.reason==='no-resources'&&layer.kind==='patch'&&remove.length&&layer.reader.ref?.digest))
      throw new Error(`NetEase layer unavailable: ${layer.reader.reason}`);
    return {...layer,remove};
  })};
}
function effectiveNetease(baseline,base){
  const {baseBedrock,deltaLayers}=neteaseBaseline(baseline);
  const reason=!baseBedrock?.digest?'unknown-base':!sameSource(baseBedrock,base?.ref)?'base-mismatch':base.reason??null;
  const readers=new Map(),chains=new Map();
  function apply(key,reader,deleted=false){
    if(!chains.has(key))chains.set(key,[]);
    chains.get(key).push({...(reader.locate?.(key)??{ref:reader.ref,path:key}),deleted});
    if(deleted)readers.delete(key);else readers.set(key,reader);
  }
  if(!reason)for(const key of base.keys)apply(key,base);
  for(const {kind,reader,remove,complete} of deltaLayers){
    if(kind==='full'&&complete===true){
      const present=new Set(reader.keys);
      for(const key of readers.keys())if(!present.has(key))apply(key,reader,true);
    }
    for(const key of reader.keys)apply(key,reader);
    for(const key of remove)apply(key,reader,true);
  }
  return {reason,canMerge:!reason,keys:[...readers.keys()],locate:key=>readers.has(key)?chains.get(key).at(-1):null,
    coverageChain:key=>chains.get(key)??[],read:(key,limit)=>readers.get(key)?.read(key,limit)??null};
}
async function resourceDiff(from,to){
  const left=new Set(from.keys),right=new Set(to.keys),changes=[];
  for(const key of [...new Set([...left,...right])].sort()){
    if(!left.has(key))changes.push({key,kind:'added'});
    else if(!right.has(key))changes.push({key,kind:'removed'});
    else if(!(await from.read(key,importLimit)).equals(await to.read(key,importLimit)))changes.push({key,kind:'changed'});
  }
  return changes;
}
async function neteaseDiff(baseline,base,preview){
  const effective=effectiveNetease(baseline,base);
  const validPreview=preview?.ref?.edition==='bedrock'&&preview.ref.channel==='preview';
  let mergeReason=effective.reason,previewReason=validPreview?preview.reason??null:'missing-preview';
  let neteaseToRelease=null,releaseToPreview=null;
  if(!mergeReason){
    try{neteaseToRelease=await resourceDiff(effective,base);}catch{mergeReason='resource-read-failed';}
  }
  if(effective.canMerge&&!previewReason){
    try{releaseToPreview=await resourceDiff(base,preview);}catch{previewReason='resource-read-failed';}
  }
  return {neteaseVersion:baseline.neteaseVersion,baseBedrock:baseline.baseBedrock??null,preview:preview?.ref??null,
    canMerge:!mergeReason,canConvert:!mergeReason&&!previewReason,reason:mergeReason??previewReason,
    keys:effective.keys,origins:Object.fromEntries(effective.keys.map(key=>[key,effective.coverageChain(key)])),
    neteaseToRelease,releaseToPreview};
}
module.exports={bedrockCatalog,neteaseBaseline,effectiveNetease,neteaseDiff};

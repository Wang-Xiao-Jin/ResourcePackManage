const {app,BrowserWindow,dialog,clipboard,nativeTheme,Tray,Menu,nativeImage}=require('electron');
const path=require('node:path');
const fs=require('node:fs/promises');
const fsSync=require('node:fs');
const zlib=require('node:zlib');
const {pathToFileURL}=require('node:url');
const {createLocaleState,builtinMessage,setRuntimeLocale,t,localizedError}=require('./locales.cjs');
const defaultLocale=/^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale)?'zh-CN':'en-US';
const {loadIcons}=require('./icons.cjs');
const {loadThemes}=require('./themes.cjs');
const {loadPalettes}=require('./palettes.cjs');
let _tools,_conversion;
const getTools=()=>_tools||(_tools=require('./tools/index.cjs'));
const getConversion=()=>_conversion||(_conversion=require('./conversion.cjs'));
const silentTest=process.argv.includes('--silent-test')||process.env.WORKBENCH_SILENT_TEST==='1';
const {profilePath,registryPath,cachePath,sourceCachePath,skipCloseGuardAllowed,bedrockResourceKey}=require('./paths.cjs');
const explicitProfile=app.commandLine.getSwitchValue('user-data-dir');
const skipCloseGuard=skipCloseGuardAllowed(process.argv.slice(1),explicitProfile,[app.getPath('userData'),app.getPath('appData')]);
if(app.isPackaged||explicitProfile){
  try{
    const profile=profilePath(path.dirname(process.execPath),explicitProfile,silentTest?undefined:([current,legacy])=>{
      try{return dialog.showMessageBoxSync({type:'question',title:builtinMessage(defaultLocale,'appTitle'),message:defaultLocale==='zh-CN'?'选择要继续使用的数据目录':'Choose the data folder to keep using',buttons:[current,legacy,builtinMessage(defaultLocale,'dialog.cancel')],defaultId:1,cancelId:2,noLink:true});}catch{return undefined;}
    });
    app.setPath('userData',profile);app.setPath('sessionData',profile);
  }catch(error){if(!silentTest)dialog.showErrorBox(builtinMessage(defaultLocale,'startupDataError'),error.message);app.exit(1);throw error;}
}
const startupLogFile=path.join(app.getPath('userData'),'startup.log');
function bootLog(msg){if(silentTest)return;try{fsSync.appendFileSync(startupLogFile,`[${new Date().toISOString()}] pid=${process.pid} ${msg}\n`);}catch{}}
bootLog(`start argv=${JSON.stringify(process.argv.slice(1))}`);
if(!silentTest){
  const gotLock=app.requestSingleInstanceLock();
  if(!gotLock){bootLog('second-instance-exit');app.exit(0);}
}
let _core;
const core=new Proxy({},{get:(_,prop)=>(_core||(_core=require('./project.cjs')))[prop]});
const {catalog,convertible,resolveCreationVersion,sourceReferenceVersion,compatibleVersion,resourcePackRelease}=require('./official.cjs');
const official=catalog(cachePath(app.getPath('userData')),(...args)=>require('electron').net.fetch(...args),languageChanged);
const {bedrockCatalog,neteaseDiff,effectiveNetease}=require('./bedrock-sources.cjs');
const {sameSource,atomicWrite}=require('./source-catalog.cjs');
const bedrock=bedrockCatalog(sourceCachePath(app.getPath('userData'),'bedrock'),(...args)=>require('electron').net.fetch(...args));
void official.status().then(({settings})=>bedrock.setSource({source:settings.bedrockSource,custom:settings.bedrockCustom})).catch(()=>{});
const sourceSummary=({ref,path,reason,root,roots,keys,coverage,locate})=>({ref,path,reason,root,roots,keys,coverage,
  origins:locate?Object.fromEntries(keys.map(key=>[key,locate(key)])):undefined});
const {archiveSource,directorySource,readDirectoryTemplate,resolveTemplateReaders,mixTemplateSources,externalSources,assertExternalDirectory,resourceKind,previewBytes,templateKey,textLimit,mediaLimit,importLimit,modelResourceLimit}=require('./resource-sources.cjs');
const resourceDirectories=externalSources(path.join(app.getPath('userData'),'external-resource-directories.json'));
const getMcLang=official.languages;
const userLocalesDir=path.join(app.getPath('userData'),'locales');
const localeState=createLocaleState(app.getPath('userData'),defaultLocale);
const localeStore=require('./locale-store.cjs').createLocaleStore(app.getPath('userData'),{allowLoopback:process.env.WORKBENCH_ALLOW_LOOPBACK_LOCALE_HTTP==='1'});
const userIconsDir=path.join(app.getPath('userData'),'icons');
const userThemesDir=path.join(app.getPath('userData'),'themes');
const userPalettesDir=path.join(app.getPath('userData'),'palettes');
const workbenches=new Set(),projectOwners=new Map();
function languageChanged(version,lang){
  if(lang!=='zh_cn'&&lang!=='en_us')return;
  for(const win of workbenches){
    if(!win.webContents.isDestroyed())win.webContents.send('mcLang:changed',{version,lang});
  }
}
let activeWindow,tray=null;
let projectWrites=Promise.resolve(),neteaseWrites=Promise.resolve();
let localeSnapshot;
async function refreshLocale(snapshot){
  snapshot??=await localeState.getLocaleSnapshot();
  setRuntimeLocale(snapshot);
  if(tray){destroyTray();setupTray(trayIcon);}
  return localeSnapshot=snapshot;
}
let trayIcon;
let trayTipListener;
function buildWorkbenchIcon(){
  const size=32;
  const raw=Buffer.alloc(size*(1+size*4));
  const setPx=(x,y,r,g,b,a=255)=>{
    if(x<0||y<0||x>=size||y>=size)return;
    const idx=y*(1+size*4)+1+x*4;
    raw[idx]=r;raw[idx+1]=g;raw[idx+2]=b;raw[idx+3]=a;
  };
  for(let y=2;y<30;y++){
    for(let x=2;x<30;x++){
      const edge=x===2||x===29||y===2||y===29;
      if(edge){setPx(x,y,24,42,34);continue;}
      if(y<12){
        const shade=((x+y)%4===0)?14:0;
        setPx(x,y,74+shade,168+shade,82+shade);
      }else if(y<14){
        setPx(x,y,54,126,60);
      }else{
        const grain=((x*3+y*5)%7===0)?-12:((x+y)%5===0?10:0);
        setPx(x,y,134+grain,94+grain,62+grain);
      }
    }
  }
  for(let y=17;y<26;y++)for(let x=17;x<26;x++){
    const border=x===17||x===25||y===17||y===25;
    setPx(x,y,border?255:56,border?255:152,border?255:248);
  }
  const crcTable=new Uint32Array(256);
  for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);crcTable[n]=c>>>0;}
  const chunk=(type,data)=>{
    const len=Buffer.alloc(4);len.writeUInt32BE(data.length,0);
    const t=Buffer.from(type,'ascii');
    let crc=0xffffffff;
    for(const buf of [t,data])for(let i=0;i<buf.length;i++)crc=crcTable[(crc^buf[i])&255]^(crc>>>8);
    const cbuf=Buffer.alloc(4);cbuf.writeUInt32BE((crc^0xffffffff)>>>0,0);
    return Buffer.concat([len,t,data,cbuf]);
  };
  const ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(size,0);ihdr.writeUInt32BE(size,4);ihdr[8]=8;ihdr[9]=6;
  const png=Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',ihdr),
    chunk('IDAT',zlib.deflateSync(raw)),
    chunk('IEND',Buffer.alloc(0)),
  ]);
  return nativeImage.createFromBuffer(png);
}
function focusMainWindow(window=activeWindow){
  if(!window||window.isDestroyed())return;
  if(window.isMinimized())window.restore();
  window.show();
  window.setAlwaysOnTop(true);
  window.focus();
  window.setAlwaysOnTop(false);
}
function destroyTray(){
  trayTipListener=null;
  if(tray&&!tray.isDestroyed())tray.destroy();
  tray=null;
}
function setupTray(icon){
  if(silentTest||tray)return;
  trayIcon=icon;
  tray=new Tray(icon);
  const syncTip=()=>{
    if(!tray||tray.isDestroyed())return;
    const visible=Array.from(workbenches).some(win=>win.isVisible()&&!win.isMinimized());
    tray.setToolTip(localeState.t(visible?'trayForeground':'trayBackground'));
  };
  const menu=Menu.buildFromTemplate([
    {label:localeState.t('trayShow'),click:()=>focusMainWindow()},
    {label:localeState.t('trayHide'),click:()=>{activeWindow?.hide();syncTip();}},
    {type:'separator'},
    {label:localeState.t('trayQuit'),click:()=>app.quit()},
  ]);
  tray.setContextMenu(menu);
  tray.on('click',()=>focusMainWindow());
  tray.on('double-click',()=>focusMainWindow());
  syncTip();
  trayTipListener=syncTip;
}
const initialPath=process.argv.slice(1).find(value=>path.isAbsolute(value)&&(app.isPackaged||path.resolve(value)!==__dirname));
function createWorkbenchWindow(initial,startup){
  const bg=nativeTheme.shouldUseDarkColors?'#14161a':'#f3f5f8';
  const appIcon=buildWorkbenchIcon();
  const window=new BrowserWindow({title:t('appTitle'),icon:appIcon,width:1140,height:780,minWidth:800,minHeight:560,...(silentTest?{x:-10000,y:-10000,show:false,skipTaskbar:true,focusable:false}:{show:true}),backgroundColor:bg,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:!silentTest},paintWhenInitiallyHidden:true});
  if(process.platform!=='darwin'){
    window.removeMenu();
    window.setMenuBarVisibility(false);
  }
  setupTray(appIcon);
  workbenches.add(window);
  activeWindow=window;
  window.on('focus',()=>{activeWindow=window;});
  for(const event of ['show','hide','minimize','restore'])window.on(event,()=>trayTipListener?.());
  const ipcMain=window.webContents.ipc;
  const sourceFiles=new Set(),standaloneSources=new Map();
let allowClose=false;
let closeRequested=false;
let closeListenerReady=false,rendererUnavailable=false;
let confirmationReady=false,confirmationId=0;
const pendingConfirmations=new Map();
function cancelConfirmations(owner){
  for(const [id,pending] of pendingConfirmations){
    if(pending.owner!==owner)continue;
    pendingConfirmations.delete(id);
    pending.resolve(false);
  }
  if(confirmationReady&&!owner.isDestroyed()&&!owner.webContents.isDestroyed()){
    owner.webContents.send('business-confirm-cancel');
  }
}
async function confirmBusiness({title,message,detail,confirmLabel,danger=false}){
  const owner=window;
  if(closeRequested||allowClose||owner?.isDestroyed())return false;
  if(!owner||!confirmationReady||rendererUnavailable||owner.webContents.isDestroyed()){
    const options={type:'question',title,message,detail,buttons:[confirmLabel,t('dialog.cancel')],defaultId:1,cancelId:1,noLink:true};
    const answer=await (owner?dialog.showMessageBox(owner,options):dialog.showMessageBox(options));
    return answer.response===0&&!closeRequested&&!allowClose&&owner===window&&!owner?.isDestroyed();
  }
  const requestId=++confirmationId;
  return new Promise(resolve=>{
    pendingConfirmations.set(requestId,{owner,resolve});
    try{
      owner.webContents.send('business-confirm',{requestId,title,message:[message,detail].filter(Boolean).join('\n\n'),confirmLabel,danger});
    }catch{
      pendingConfirmations.delete(requestId);
      resolve(false);
    }
  });
}
let project,projectVersion,projectKey,location,source,lastError;
function releaseProject(){
  if(projectKey)projectOwners.delete(projectKey);
  projectKey=project=projectVersion=null;
}
async function choose(title,folder,filters=[]){const choice=await dialog.showOpenDialog(window,{title,properties:[folder?'openDirectory':'openFile'],filters});return choice.canceled?null:choice.filePaths[0];}
const registry=registryPath(app.getPath('userData'));
async function projects(){try{return JSON.parse(await fs.readFile(registry,'utf8'));}catch(error){if(error.code==='ENOENT')return [];throw error;}}
const neteaseIndex=path.join(app.getPath('userData'),'netease-sources.json');
async function neteaseSources(){
  try{return JSON.parse(await fs.readFile(neteaseIndex,'utf8'));}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
}
function neteaseRef(record){
  const digest=record.baseBedrock?.digest?require('node:crypto').createHash('sha256').update(JSON.stringify(record)).digest('hex'):null;
  return {sourceId:'netease-configured',edition:'bedrock',distribution:'netease',gameVersion:record.neteaseVersion,
    channel:'release',revision:digest??record.neteaseVersion,digest};
}
async function configuredNetease(ref){
  if(ref?.sourceId!=='netease-configured'||ref.distribution!=='netease'||!ref.digest)return null;
  return (await neteaseSources()).find(item=>sameSource(ref,neteaseRef(item)))??null;
}
async function readNeteaseLayers(record){
  return Promise.all(record.deltaLayers.map(async layer=>{
    const reader=await archiveSource(layer.ref.sourceId,{edition:'bedrock',gameVersion:record.neteaseVersion,root:layer.root});
    if(!reader||reader.reason||!sameSource(reader.ref,layer.ref))throw localizedError('stage4.invalidBaseline');
    return {...layer,reader};
  }));
}
async function neteaseReader(ref){
  const record=await configuredNetease(ref);
  if(!record)return null;
  const [base,layers]=await Promise.all([bedrock.cached(record.baseBedrock,record.baseRoot),readNeteaseLayers(record)]);
  return {...effectiveNetease({...record,deltaLayers:layers},base),ref,name:ref.gameVersion};
}
async function cachedOfficialArchive(ref,root,localOnly=false){
  if(ref?.sourceId==='netease-configured')return neteaseReader(ref);
  if(ref?.sourceId==='Mojang/bedrock-samples')return bedrock.cached(ref,root,localOnly);
  if(ref?.sourceId==='mojang-java')return official.cachedArchive(ref,localOnly);
  return null;
}
async function saveProjects(updated){const temp=registry+'.'+require('node:crypto').randomUUID();await fs.writeFile(temp,JSON.stringify(updated),'utf8');try{await fs.rename(temp,registry);}finally{await fs.rm(temp,{force:true});}}
function updateProjects(change){
  const pending=projectWrites.then(async()=>saveProjects(change(await projects())));
  projectWrites=pending.catch(()=>{});
  return pending;
}
async function enter(root){
  const key=(await fs.realpath(root)).toLowerCase();
  const owner=projectOwners.get(key);
  if(owner&&owner!==window){focusMainWindow(owner);return null;}
  projectOwners.set(key,window);
  try{
    const view=await core.inspect(root);
    const entry={root,name:view.name,version:view.version,versionCount:view.versionIds.length,time:Date.now()};
    await updateProjects(entries=>[entry,...entries.filter(item=>path.resolve(item.root).toLowerCase()!==path.resolve(root).toLowerCase())]);
    if(window.isDestroyed())return null;
    if(projectKey!==key)releaseProject();
    projectKey=key;project=root;projectVersion=view.version;
    const variant=view.variantRefs?.find(item=>item.variantId===view.version);
    if(variant?.edition==='java'&&variant.targetGameVersion!==compatibleVersion)void official.prepareLanguages(variant.targetGameVersion);
    return view;
  }finally{
    if(projectKey!==key&&projectOwners.get(key)===window)projectOwners.delete(key);
  }
}
async function openDirectory(root){
  const names=await core.at(t('project.step.readDirectory'),root,()=>fs.readdir(root));
  if(names.some(name=>name.toLowerCase()===core.manifest))return enter(root);
  const importing=names.some(name=>name==='pack.mcmeta');
  const empty=names.length===0;
  const message=importing?t('main.dialog.importPack'):empty?t('main.dialog.createHere'):t('main.dialog.chooseEmpty');
  if(!await confirmBusiness({title:t('openProject'),message,detail:root,confirmLabel:importing?t('importPack'):t('project.createAction')}))return null;
  const input=importing?await core.sourceInfo(root,'folder'):null;
  source=importing?{path:root,kind:'folder'}:null;location=empty?root:null;
  return {draft:true,importing,name:path.basename(root),location,source:source?.path,description:typeof input?.description==='string'?input.description:JSON.stringify(input?.description)??'',format:input?.format,referenceVersion:importing?sourceReferenceVersion(root):undefined};
}
async function readImportFile(filePath,maxBytes){
  const handle=await fs.open(filePath,'r');
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size>maxBytes)throw localizedError('main.error.importTooLarge');
    const data=Buffer.alloc(stat.size);let offset=0;
    while(offset<data.length){const {bytesRead}=await handle.read(data,offset,data.length-offset,offset);if(!bytesRead)throw localizedError('main.error.importChanged');offset+=bytesRead;}
    return data;
  }finally{await handle.close();}
}
const localTextures=require('./local-textures.cjs').localTextureAccess(()=>localizedError('main.error.authorizeSave'));
const {localTextureExtensions}=require('./local-textures.cjs');
const localTextureFilters=[
  {name:'PNG',extensions:localTextureExtensions.filter(extension=>extension==='png')},
  {name:'Aseprite',extensions:localTextureExtensions.filter(extension=>extension.startsWith('ase')).reverse()},
  {name:'RPM Texture Project',extensions:localTextureExtensions.filter(extension=>extension==='rpmtex')},
];
async function readLocalTexture(file){
  const filePath=await localTextures.requirePath(file);
  const stat=await fs.stat(filePath);
  if(stat.size>128*1024*1024)throw localizedError('main.error.asepritePath');
  const bytes=await fs.readFile(filePath);
  const identity=localTextures.key(filePath);
  if(/\.rpmtex$/i.test(filePath))return {filePath,identity,snapshot:require('./texture-project.cjs').decode(bytes)};
  if(/\.png$/i.test(filePath)){
    require('./tools/codec.cjs').decodePng(bytes,{maxPixels:4096*4096,maxWidth:4096,maxHeight:4096});
    return {filePath,identity,srcUrl:`data:image/png;base64,${bytes.toString('base64')}`};
  }
  return {filePath,identity,...require('./tools/aseprite.cjs').decodeAse(bytes)};
}
async function textureOperation(operation,key,options){
  if(!project)throw localizedError('main.error.noProject');
  const root=project,result=await core.operateTexture(root,key,operation,options);
  return {...result,view:await core.inspect(root)};
}
function templateLocation(root,version){
  const identity=JSON.stringify([path.resolve(root).toLowerCase(),version]);
  const id=require('node:crypto').createHash('sha256').update(identity).digest('hex');
  return path.join(app.getPath('userData'),'template-sources',id+'.json');
}
async function storeTemplate(root,version,file){
  const target=templateLocation(root,version);
  if(!file){await fs.rm(target,{force:true});return;}
  await fs.mkdir(path.dirname(target),{recursive:true});
  const temp=target+'.'+require('node:crypto').randomUUID();
  try{await fs.writeFile(temp,JSON.stringify(file),{flag:'wx'});await fs.rename(temp,target);}
  finally{await fs.rm(temp,{force:true});}
}
async function localTemplateArchive(root,version){
  try{
    const local=JSON.parse(await fs.readFile(templateLocation(root,version),'utf8'));
    const file=typeof local==='string'?local:local?.path;
    if(typeof file==='string'&&path.isAbsolute(file)){
      const source=await archiveSource(file,{root:local?.selectedRoot});
      return {...source,sourceRevision:()=>JSON.stringify([source.ref.revision,source.root])};
    }
  }catch(error){if(error.code!=='ENOENT')throw error;}
  return null;
}
async function resourceTabSettings(root,version){
  const settings=await core.readResourceTabConfig(root,version);
  if(settings.migrated)return settings;
  const imported=[],legacy=[],legacyDirectories=settings.legacyDirectoryMigrated?[]:await resourceDirectories.entries(root);
  try{
    const saved=JSON.parse(await fs.readFile(templateLocation(root,version),'utf8'));
    const file=typeof saved==='string'?saved:saved?.path;
    if(typeof file==='string'&&path.isAbsolute(file)){
      const kind=path.extname(file).toLowerCase()==='.jar'?'jar':'zip';
      const grant=await resourceDirectories.grant(root,file,kind,true);
      const archive=await archiveSource(file,{root:saved?.selectedRoot}).catch(()=>null);
      imported.unshift({id:grant.id,kind,name:archive?.name??grant.name,path:grant.path,
        ...(archive&&!archive.reason?{selectedRoot:archive.root}:{})});
      legacy.push(grant.id);
    }
  }catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
  const sources=imported.filter(source=>!settings.sources.some(item=>item.id===source.id));
  return core.updateTemplateSources(root,version,{upsert:sources,legacy,legacyDirectories});
}
const templateTabSourceId=tab=>`official@${tab.id}`;
async function templateGameVersion(root,version){
  if(!version.startsWith('java-'))return version;
  return (await core.projectVariants(root)).find(item=>item.variantId===version)?.targetGameVersion??version;
}
async function readTemplateSources(root,version,ids,settings,tab){
  settings??=await resourceTabSettings(root,version);
  const configured=settings.tabs??settings.defaults??[];
  const selectedTab=id=>configured.find(item=>item.kind==='template'&&item.officialRef&&item.sourceIds.includes('official')&&templateTabSourceId(item)===id);
  const valid=Array.isArray(ids)&&ids.length<=settings.sources.length+1&&ids.every(id=>id==='official'||selectedTab(id)||settings.sources.some(source=>source.id===id));
  if(!valid)throw localizedError('resource.templateInvalidConfig');
  const explicitId=tab?.officialRef&&templateTabSourceId(tab);
  const result=await resolveTemplateReaders(ids,async id=>{
    const ref=(id==='official'?tab:selectedTab(id))?.officialRef;
    if(ref){
      const source=await cachedOfficialArchive(ref,undefined,true);
      return source&&!source.reason?{...source,notesRevision:JSON.stringify([source.ref,source.root])}:null;
    }
    if(id==='official'){
      if(settings.variantRef?.edition==='bedrock')return bedrockTemplate(settings.variantRef);
      const gameVersion=settings.variantRef?.targetGameVersion??await templateGameVersion(root,version);
      const source=await official.templateAssets(gameVersion);
      return source&&{...source,notesRevision:`official:${gameVersion}`};
    }
    const description=settings.sources.find(item=>item.id===id);
    if(!await resourceDirectories.permits(root,description))throw localizedError('resource.error.sourceGrant');
    if(description.kind==='directory'){
      const directory=await assertExternalDirectory(root,description.path);
      const source=await directorySource(directory);
      return {...source,notesRevision:await core.readTemplateSourceRevision(root,id)??`directory:${id}`};
    }
    const source=await archiveSource(description.path,{root:description.selectedRoot});
    return {...source,notesRevision:JSON.stringify([source.ref.revision,source.root])};
  },id=>settings.sources.find(item=>item.id===id)?.name??t('resource.templateOfficial'));
  return {...result,get source(){
    const ready=result.ready.map(item=>explicitId&&item.id==='official'?{...item,id:explicitId}:item);
    const source=mixTemplateSources(ready);
    const revisions=new Map(ready.map(item=>[item.id,item.source.notesRevision]));
    return {...source,sourceRevision:key=>revisions.get(source.sourceIds[key])};
  }};
}
function missingTemplateTab(config){
  return config.tabs?.find(tab=>tab.kind==='template'&&tab.mode==='missing')??config.defaults[1];
}
async function templateSource(root,version){
  const config=await resourceTabSettings(root,version);
  const tab=missingTemplateTab(config);
  const templates=await readTemplateSources(root,version,tab.sourceIds,config,tab);
  if(templates.ready.length)return templates.source;
  return config.migrated?null:localTemplateArchive(root,version);
}
async function templateImage(root,version,key){
  const source=await templateSource(root,version);
  const bytes=await source?.read(key,mediaLimit);
  return bytes?{bytes,kind:source.sourceIds?.[key]==='official'?'template':'localTemplate'}:null;
}
async function readBedrockVariantSource(ref){
  const reader=ref.sourceId==='netease-configured'?await neteaseReader(ref):
    ref.distribution==='local'?await archiveSource(ref.sourceId,{edition:ref.edition,gameVersion:ref.gameVersion,root:ref.selectedRoot}):
      await bedrock.cached(ref,ref.selectedRoot,true);
  return reader&&!reader.reason&&sameSource(ref,reader.ref)?{...reader,root:reader.root??''}:null;
}
async function bedrockTemplate(variant,diagnostics){
  const resolved=await resolveTemplateReaders(variant.sources.map((_,index)=>index),index=>
    readBedrockVariantSource(variant.sources[index]),index=>variant.sources[index].sourceId);
  diagnostics?.push(...resolved.issues);
  if(!resolved.ready.length)return null;
  const readers=resolved.ready.map(({source})=>({
    id:`bedrock:${JSON.stringify([source.ref.sourceId,source.root,source.ref.revision])}`,source
  }));
  const primary=readers[0].source;
  return {...mixTemplateSources(readers),ref:primary.ref,root:primary.root,notesRevision:JSON.stringify(readers.map(item=>item.id))};
}
async function languageProject(root,manifest){
  const version=manifest.version,ref=manifest.variants?.[version]?.ref;
  const context={root,version,gameVersion:ref?.targetGameVersion??version,edition:ref?.edition};
  if(ref?.edition==='bedrock'){
    context.issues=[];
    context.reader=await bedrockTemplate(ref,context.issues);
  }
  return context;
}
function modelResourceSource(source){
  if(source.startsWith('bedrock:'))return {kind:'bedrock',id:source};
  return {kind:'template',...(source!=='template'&&{id:source})};
}
async function sourceReader(root,version,source){
  if(source?.kind==='bedrock'){
    let identity;
    try{if(source.id?.startsWith('bedrock:'))identity=JSON.parse(source.id.slice('bedrock:'.length));}catch{}
    if(!Array.isArray(identity)||identity.length!==3||identity.some(value=>typeof value!=='string'))
      throw localizedError('resource.error.sourcePath');
    const [id,selectedRoot,revision]=identity;
    const manifest=JSON.parse(await fs.readFile(path.join(root,core.manifest),'utf8'));
    const view=await core.inspect(root,{...manifest,version});
    const variant=view.variantRefs.find(item=>item.variantId===version&&item.edition==='bedrock');
    for(const ref of variant?.sources??[]){
      if(ref.sourceId!==id||ref.revision!==revision||(ref.selectedRoot!==undefined&&ref.selectedRoot!==selectedRoot))continue;
      const reader=await readBedrockVariantSource(ref);
      if(reader?.root!==selectedRoot)continue;
      return Object.assign((key,limit)=>{
        if(!bedrockResourceKey(key))throw localizedError('resource.error.sourcePath');
        return reader.read(key,limit);
      },{revision:()=>revision});
    }
    throw localizedError('resource.error.templateUnavailable');
  }
  if(source?.kind==='external')return (key,limit,optional)=>resourceDirectories.read(root,source.id,key,limit,optional);
  if(source?.kind==='template'){
    let selected;
    if(source.id){
      const settings=await resourceTabSettings(root,version);
      const record=settings.sources.find(item=>item.id===source.id);
      if(record?.kind==='directory'){
        if(!await resourceDirectories.permits(root,record))throw localizedError('resource.error.sourceGrant');
        const directory=await assertExternalDirectory(root,record.path);
        const revision=await core.readTemplateSourceRevision(root,source.id)??`directory:${source.id}`;
        return Object.assign((key,limit)=>readDirectoryTemplate(directory,key,limit),{revision:()=>revision});
      }
      selected=(await readTemplateSources(root,version,[source.id],settings)).ready[0]?.source;
    }else selected=await templateSource(root,version);
    if(!selected)throw localizedError('resource.error.templateUnavailable');
    return Object.assign((key,limit)=>{
      if(!templateKey(key)&&!((selected.ref?.edition==='bedrock'||selected.locate?.(key)?.ref?.edition==='bedrock')&&bedrockResourceKey(key)))
        throw localizedError('resource.error.sourcePath');
      return selected.read(key,limit);
    },{revision:key=>selected.sourceRevision?.(key)??selected.notesRevision});
  }
  throw localizedError('resource.error.sourcePath');
}
function resizeResourceThumbnail(bytes){
  if(bytes.length<24||bytes.readUInt32BE(0)!==0x89504e47||bytes.readUInt32BE(4)!==0x0d0a1a0a)return null;
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if(!width||!height||width*height>16*1024*1024)return null;
  const image=nativeImage.createFromBuffer(bytes);
  if(image.isEmpty())return null;
  const scale=Math.min(1,96/Math.max(width,height));
  const thumbnail=scale===1?image:image.resize({width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale)),quality:'good'});
  return thumbnail.toPNG();
}
async function withTextureIdentity(identity,version,action){
  const root=project;
  const matches=()=>root&&identity===root&&project===root&&projectVersion===version;
  if(!matches())throw localizedError('project.contextChanged');
  const manifest=JSON.parse(await fs.readFile(path.join(root,core.manifest),'utf8'));
  if(manifest?.version!==version||!matches())throw localizedError('project.contextChanged');
  return action(root,manifest);
}
const {normalizeProjectNotes,normalizeResourceRef,rebindProjectMarker,locateProjectRef}=require('./project-notes.cjs');
function applyProjectNotesChange(data,change,acceptTarget){
  const target=()=>{
    const ref=normalizeResourceRef(change.target);
    if(!ref||ref.missing||!acceptTarget(ref))throw localizedError('projectNotes.invalidTarget');
    return ref;
  };
  const note=data.notes.find(entry=>entry.id===change?.id);
  const marker=data.markers.find(entry=>entry.id===change?.id);
  switch(change?.kind){
    case 'saveNote': {
      if(typeof change.body!=='string'||!change.body.trim()||(change.id&&!note))break;
      const updatedAt=new Date().toISOString();
      if(note){note.body=change.body;note.updatedAt=updatedAt;}
      else data.notes.push({id:require('node:crypto').randomUUID(),body:change.body,targets:change.target?[target()]:[],createdAt:updatedAt,updatedAt});
      return data;
    }
    case 'deleteNote':
      if(!note)break;
      data.notes=data.notes.filter(entry=>entry!==note);
      for(const item of data.markers)if(item.noteId===note.id)delete item.noteId;
      return data;
    case 'markerStatus':
      if(!marker||!['open','resolved','dismissed'].includes(change.status))break;
      marker.status=change.status;
      return data;
    case 'rebindMarker':
      if(!marker||!['sourceRef','targetRef'].includes(change.side))break;
      return rebindProjectMarker(data,marker.id,change.side,target());
  }
  throw localizedError('projectNotes.invalidChange');
}
function packNotesTarget(root,manifest,ref){
  return (ref.projectId===manifest.projectId||ref.projectId===root)&&(ref.scope==='family'||ref.variantId===manifest.version||
    (manifest.schema===2&&Object.hasOwn(manifest.variants,ref.variantId)));
}
async function locatePackFamily(root,manifest,ref){
  const versions=[manifest.version,...Object.keys(manifest.variants??{}).filter(id=>id!==manifest.version)];
  const family=require('./models/entity-presets.cjs').listEntityTemplateCatalog().find(item=>item.familyId===ref.familyId);
  for(const variantId of versions){
    if(manifest.schema!==2)break;
    const {models}=await core.readCreator(root,variantId);
    const matching=models.filter(model=>model.template?.familyId===ref.familyId);
    if(!matching.length)continue;
    const {files}=await core.resources(root,{...manifest,version:variantId},true);
    for(const entry of matching){
      const resourceKey=[entry.model,...Object.values(entry.slots??{}).map(slot=>slot.png)].find(key=>files.has(key));
      if(resourceKey)return {variantId,resourceKey,model:true};
    }
  }
  if(!family)return null;
  for(const variantId of versions){
    const variant=manifest.variants?.[variantId]?.ref;
    const edition=variant?.edition??'java',gameVersion=variant?.targetGameVersion??variantId;
    const candidates=family.editions[edition]??[];
    const exact=candidates.find(item=>item.sourceRef?.gameVersion===gameVersion);
    const target=exact??candidates.find(item=>!item.sourceRef?.gameVersion);
    if(target&&!target.missingGeometry)return {variantId,presetId:target.presetId};
    if(target){
      const {files}=await core.resources(root,{...manifest,version:variantId},true);
      const resourceKey=target.originalVariants?.map(item=>item.texturePath).find(key=>files.has(key));
      if(resourceKey)return {variantId,resourceKey};
    }
  }
  return null;
}
async function writeTextureMeta(root,key,text){
  if(!root||typeof key!=='string'||!/\.png$/i.test(key))throw localizedError('main.error.pngPath');
  const file=(await core.locateTexture(root,key,true))+'.mcmeta';
  if(text==null||typeof text==='string'){if(text==null||!text.trim())await fs.rm(file,{force:true});else await fs.writeFile(file,text);return true;}
  const {frameDurationsMs}=text;if(!Array.isArray(frameDurationsMs)||!frameDurationsMs.length||frameDurationsMs.length>65535)throw localizedError('main.error.frameDurations');
  const previous=await fs.readFile(file,'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  const {jsonText,warnings}=require('./tools/mcmeta.cjs').mergeAnimationMcmeta(previous,frameDurationsMs);
  if(jsonText.trim()==='{}')await fs.rm(file,{force:true});else await fs.writeFile(file,jsonText);
  return {ok:true,warnings,jsonText};
}
const directoryPlans=new Map();
const directoryImageSelections=new Map();
const directoryImageExtensions=['png','jpg','jpeg','webp','bmp','gif'];
function nativeDirectoryPng(image){
  if(image.isEmpty())throw localizedError('resource.directoryImageInvalid');
  const {width,height}=image.getSize();
  core.checkDirectoryImageSize(width,height);
  return image.toPNG();
}
async function convertDirectoryImage(bytes,extension){
  if(extension==='png')return bytes;
  if(extension==='bmp'||extension==='gif'){
    const {decodeBmp,decodeGif,encodePng}=require('./tools/codec.cjs');
    if(extension==='bmp'){
      if(bytes.length<54)throw localizedError('resource.directoryImageInvalid');
      const width=bytes.readInt32LE(18),height=Math.abs(bytes.readInt32LE(22)),depth=bytes.readUInt16LE(28),start=bytes.readUInt32LE(10);
      core.checkDirectoryImageSize(width,height);
      if(![24,32].includes(depth)||bytes.readUInt32LE(30)!==0||start<54||start+Math.ceil(width*depth/32)*4*height>bytes.length){
        throw localizedError('resource.directoryImageInvalid');
      }
      const frame=decodeBmp(bytes);
      return encodePng(width,height,frame.data);
    }
    const {frames:[frame]}=decodeGif(bytes,{firstFrameOnly:true,maxWidth:4096,maxHeight:4096});
    if(!frame)throw localizedError('resource.directoryImageInvalid');
    return encodePng(frame.width,frame.height,frame.data);
  }
  if(extension==='webp'){
    if(bytes.length<25||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WEBP'){
      throw localizedError('resource.directoryImageInvalid');
    }
    const marker=bytes.toString('ascii',12,16);
    if(marker==='VP8X'&&bytes.length>=30)core.checkDirectoryImageSize(bytes.readUIntLE(24,3)+1,bytes.readUIntLE(27,3)+1);
    else if(marker==='VP8L'&&bytes[20]===0x2f){
      const size=bytes.readUInt32LE(21);
      core.checkDirectoryImageSize((size&0x3fff)+1,((size>>>14)&0x3fff)+1);
    }else if(marker==='VP8 '&&bytes.length>=30&&bytes.readUIntBE(23,3)===0x9d012a){
      core.checkDirectoryImageSize(bytes.readUInt16LE(26)&0x3fff,bytes.readUInt16LE(28)&0x3fff);
    }else throw localizedError('resource.directoryImageInvalid');
    const decoder=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    try{
      await decoder.loadURL('about:blank');
      const data=await decoder.webContents.executeJavaScript(`(async()=>{
        const bytes=Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}),character=>character.charCodeAt(0));
        const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/webp'}));
        try{
          if(bitmap.width>4096||bitmap.height>4096)return null;
          const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
          canvas.getContext('2d').drawImage(bitmap,0,0);
          const png=await canvas.convertToBlob({type:'image/png'});
          return png.arrayBuffer();
        }finally{bitmap.close();}
      })()`);
      if(!data)throw localizedError('resource.directoryImageSize');
      return Buffer.from(data);
    }finally{if(!decoder.isDestroyed())decoder.destroy();}
  }
  return nativeDirectoryPng(nativeImage.createFromBuffer(bytes));
}
function directoryRecord(store,ctx,id){
  const record=store.get(id);
  return record&&record.root===ctx?.root&&record.version===ctx?.version?record:null;
}
let stage4RuleHost,stage4RuleWatcher,stage4RuleReloadTimer,stage4RuleRetryTimer,stage4RuleWatchError;
const resourceGraphs=require('./resource-graph.cjs').createResourceGraphCache();
let resourceRuleDiagnostics=[];
function rulePluginHost(){
  const userData=app.getPath('userData');
  stage4RuleHost??=require('./rule-plugins.cjs').createRulePluginHost(userData);
  if(stage4RuleWatcher||stage4RuleRetryTimer)return stage4RuleHost;
  const root=path.join(userData,'plugins');
  function failed(error){
    clearTimeout(stage4RuleReloadTimer);
    const changed=stage4RuleWatchError?.message!==error.message;
    stage4RuleWatchError={file:root,message:error.message};
    bootLog(`plugin-watch: ${error.message}`);
    stage4RuleRetryTimer=setTimeout(()=>{
      stage4RuleRetryTimer=undefined;
      rulePluginHost();
    },1000).unref();
    if(changed)rulePluginNotify(false);
  }
  try{
    fsSync.mkdirSync(root,{recursive:true});
    const watcher=fsSync.watch(root,{recursive:true,persistent:false},()=>{
      clearTimeout(stage4RuleReloadTimer);
      stage4RuleReloadTimer=setTimeout(reloadRulePlugins,200);
    });
    stage4RuleWatcher=watcher;
    watcher.on('error',error=>{
      if(stage4RuleWatcher!==watcher)return;
      stage4RuleWatcher=undefined;
      watcher.close();
      failed(error);
    });
    if(stage4RuleWatchError){
      stage4RuleWatchError=undefined;
      reloadRulePlugins();
    }
  }catch(error){
    failed(error);
  }
  return stage4RuleHost;
}
function reloadRulePlugins(){
  try{return rulePluginUpdate(rulePluginHost().reload());}
  catch(error){return rulePluginUpdate({ok:false,errors:[{message:error.message}]});}
}
function rulePluginUpdate(result){
  resourceRuleDiagnostics=result.errors??[];
  return rulePluginNotify(result.ok);
}
function rulePluginNotify(ok){
  resourceGraphs.invalidate();
  const update={ok:ok&&!stage4RuleWatchError,errors:[...resourceRuleDiagnostics,...(stage4RuleWatchError?[stage4RuleWatchError]:[])]};
  if(window&&!window.isDestroyed())window.webContents.send('stage4:rules:changed',update);
  return update;
}
async function graphLanguages(version,diagnostics){
  if(!version||version==='unknown'||version===compatibleVersion)return;
  const languages={};
  try{
    const {pending,issues}=official.languageStatus(version);
    for(const lang of ['zh_cn','en_us']){
      const snapshot=await getMcLang().readTemplate(version,lang);
      if(snapshot)languages[lang]=snapshot;
      const issue=issues.find(item=>item.lang===lang);
      if(issue)diagnostics.push({file:version+' · '+lang,message:snapshot?t('mcLang.offline'):issue.message});
      if(!snapshot&&pending&&lang==='zh_cn')diagnostics.push({file:version,message:t('mcLang.preparing')});
    }
  }catch(error){diagnostics.push({file:version,message:error.message});}
  return languages;
}
async function queryResourceGraph(ctx,request,method){
  if(ctx?.browseId){
    const source=standaloneSources.get(ctx.browseId);
    if(!source)throw localizedError('resource.error.sourcePath');
    const {reader}=source,variantId=ctx.browseId,diagnostics=[];
    const languages=reader.ref?.edition==='java'?await graphLanguages(reader.ref.gameVersion,diagnostics):undefined;
    const graph=await resourceGraphs.get(variantId,{variantId,project:{keys:[]},template:reader,languages,diagnostics,
      variant:{edition:reader.ref?.edition??'java',targetGameVersion:reader.ref?.gameVersion??''},
      families:require('./models/entity-presets.cjs').listEntityTemplateCatalog(),
      staticOnly:method==='search'&&request?.mode==='default',snapshot:rulePluginHost().snapshot()});
    return graph[method]({...request,variantId});
  }
  return withTextureIdentity(ctx?.root,ctx?.version,async(root,manifest)=>{
    const variantId=request?.variantId??ctx.version;
    if(variantId!==ctx.version&&(!manifest.variants||!Object.hasOwn(manifest.variants,variantId)))throw localizedError('project.contextChanged');
    const selected={...manifest,version:variantId};
    const view=await core.inspect(root,selected);
    const variant=view.variantRefs.find(item=>item.variantId===variantId);
    let sourceVariant=variant;
    const diagnostics=[];
    const template=await (async()=>{
      const settings=ctx.templateTabId||variantId!==ctx.version?
        await core.readResourceTabConfig(root,variantId,true):null;
      const requestedTab=variantId===ctx.version&&ctx.templateTabId&&
        (settings.tabs??settings.defaults).find(item=>item.kind==='template'&&item.id===ctx.templateTabId);
      if(variant.edition==='bedrock'&&!requestedTab)return bedrockTemplate(variant,diagnostics);
      if(settings){
        const tab=requestedTab||missingTemplateTab(settings);
        const result=await readTemplateSources(root,variantId,tab.sourceIds,settings,tab);
        diagnostics.push(...result.issues);
        return result.ready.length||settings.migrated?result.source:localTemplateArchive(root,variantId);
      }
      return templateSource(root,variantId);
    })().catch(error=>{diagnostics.push({message:error.message});return null;});
    const host=rulePluginHost();
    const layers=template?.languageLayers??(template?[template]:[]);
    const refs=layers.map(layer=>layer.languageRef??layer.ref).filter(ref=>ref?.gameVersion&&ref.gameVersion!=='unknown');
    const primary=refs.find(ref=>ref.distribution!=='local')??refs[0];
    if(ctx.templateTabId&&primary)sourceVariant={...variant,edition:primary.edition,targetGameVersion:primary.gameVersion};
    const languages=sourceVariant.edition==='java'?await graphLanguages(sourceVariant.targetGameVersion,diagnostics):undefined;
    const sourceLanguages=new Map();
    for(const {edition,gameVersion} of refs){
      if(edition!=='java'||sourceLanguages.has(gameVersion))continue;
      if(sourceVariant.edition==='java'&&sourceVariant.targetGameVersion===gameVersion)continue;
      sourceLanguages.set(gameVersion,await graphLanguages(gameVersion,diagnostics));
    }
    const graph=await resourceGraphs.get(root,{variantId,variant:sourceVariant,languages,sourceLanguages,sourceIds:ctx.templateTabId?[ctx.templateTabId]:undefined,project:await core.resources(root,selected,true),
      entries:view.entries,template,drawn:await core.listDrawnTextures(root,variantId),
      notes:await core.readProjectNotes(root),projectId:view.projectId??root,
      creator:manifest.schema===2?(await core.readCreator(root,variantId)).models:[],
      families:require('./models/entity-presets.cjs').listEntityTemplateCatalog(),
      staticOnly:method==='search'&&request?.mode==='default',
      snapshot:host.snapshot(),diagnostics:[...resourceRuleDiagnostics,...(stage4RuleWatchError?[stage4RuleWatchError]:[]),...diagnostics]});
    return withTextureIdentity(root,ctx.version,()=>graph[method]({...request,variantId}));
  });
}
let stage4PackSource,stage4PackSourceId,stage4PackBaseline,stage4ModelSource,stage4PackPlan,stage4ModelRequest,stage4ModelSession;
const stage4Pack=()=>require('./java-bedrock-conversion.cjs');
let stage4SourceIds=Promise.resolve();
function stage4SourceId(location){
  const file=path.join(app.getPath('userData'),'stage4-source-ids.json');
  const operation=stage4SourceIds.then(async()=>{
    let links=[];
    try{links=JSON.parse(await fs.readFile(file,'utf8'));}
    catch(error){if(error.code!=='ENOENT')throw error;}
    const known=new Map(links);
    const id=stage4Pack().localSourceId(location,known);
    if(known.size!==links.length)await require('./source-catalog.cjs').atomicWrite(file,JSON.stringify([...known]));
    return id;
  });
  stage4SourceIds=operation.catch(()=>{});
  return operation;
}
const isStage4Draft=value=>value?.schema===1&&['java','bedrock','netease'].includes(value.target)&&
  (value.sourceEdition===undefined||['java','bedrock'].includes(value.sourceEdition))&&
  typeof value.targetVersion==='string'&&typeof value.draft?.id==='string'&&
  /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value.draft.id);
async function validateStage4PackDestination(destination){
  const directory=stage4PackSource&&(await fs.lstat(stage4PackSource)).isDirectory()?stage4PackSource:null;
  await stage4Pack().validateExportDestination(destination,project,directory);
}
const stage4NeteaseLayers=[];
async function conversionClient(version,ref){
  const client=await official.conversionClient(version,ref);
  client.languages=await graphLanguages(version,[]);
  return client;
}
async function conversionPair(view,target,ref){
  const active=view.variantRefs.find(item=>item.variantId===view.version);
  if(active.edition!=='java'||active.targetGameVersion===compatibleVersion||active.targetGameVersion===target)
    throw localizedError('conversion.error.unsupportedPair');
  const from=await conversionClient(active.targetGameVersion,active.sources.find(item=>item.sourceId==='mojang-java'));
  const to=await conversionClient(target,ref);
  await unchanged(view.root,view.version);
  return {from,to};
}
async function pickStage4Bedrock(title,gameVersion,root,ref){
  const picked=await choose(t(title),false,[{name:'Bedrock Pack',extensions:['zip','mcpack']}]);
  if(!picked)return null;
  const reader=await archiveSource(picked,{edition:'bedrock',gameVersion,root,ref});
  if(!reader||reader.reason&&reader.reason!=='no-resources')throw localizedError('stage4.invalidBaseline');
  return reader;
}
async function readStage4File(file,limit){
  if(!file)return null;
  const handle=await fs.open(file,'r');
  try{
    const info=await handle.stat();
    if(!info.isFile()||info.size>limit)throw localizedError('project.error.importSize');
    const bytes=Buffer.alloc(info.size);
    const {bytesRead}=await handle.read(bytes,0,bytes.length,0);
    return bytes.subarray(0,bytesRead).toString('utf8').replace(/^\uFEFF/,'');
  }finally{await handle.close();}
}
async function stage4Save(title,defaultPath,extensions){
  const result=await dialog.showSaveDialog(window,{title:t(title),defaultPath,filters:[{name:extensions.join(' / ').toUpperCase(),extensions}]});
  return result.canceled?null:result.filePath;
}
const actions={
  'stage4:rules:list':()=>rulePluginHost().list(),
  'stage4:rules:read':(pluginId,file)=>rulePluginHost().read(pluginId,file),
  'stage4:rules:reload':()=>reloadRulePlugins(),
  'stage4:rules:enabled':(pluginId,enabled)=>rulePluginUpdate(rulePluginHost().setEnabled(pluginId,enabled)),
  'stage4:rules:edit':(pluginId,file,changes,expected)=>{
    return rulePluginUpdate(rulePluginHost().edit(pluginId,file,changes,expected));
  },
  'stage4:rules:trial':(pluginId,kind,ruleId,input,draft)=>rulePluginHost().trial(pluginId,kind,ruleId,input,draft),
  async 'stage4:pack:pick'(directory){
    const picked=await choose(t('stage4.pickPack'),directory,[{name:'ZIP / JAR / MCPACK',extensions:['zip','jar','mcpack']}]);
    if(!picked)return null;
    const source=await fs.realpath(picked);
    const key=await stage4SourceId(source);
    stage4PackSource=source;
    stage4PackSourceId=key;
    const extension=path.extname(source).toLowerCase();
    const edition=directory?(await fs.readdir(source)).includes('manifest.json')?'bedrock':'java':
      extension==='.mcpack'?'bedrock':extension==='.jar'?'java':undefined;
    return {name:path.basename(source),key,edition};
  },
  async 'stage4:pack:baseline'(target,targetVersion,baseVersion,root,targetRef,baseRef){
    stage4PackPlan=null;
    stage4PackBaseline=null;
    if(target==='java'){
      const client=await conversionClient(targetVersion,targetRef);
      stage4PackBaseline={target,targetVersion,reader:client.reader,client};
      return {name:'Java · '+targetVersion+' · '+[client.format].flat().join('.')};
    }
    let reader,configuredLayers;
    const catalogRef=target==='netease'?(baseRef??(targetRef?.sourceId==='Mojang/bedrock-samples'?targetRef:undefined)):targetRef;
    if(targetRef?.sourceId==='netease-configured'&&targetRef.digest&&target==='netease'&&targetRef.gameVersion===targetVersion){
      const record=await configuredNetease(targetRef);
      if(!record)throw localizedError('graph.configureNetease');
      const selectedBase=catalogRef?.sourceId==='Mojang/bedrock-samples'&&catalogRef.gameVersion===baseVersion?catalogRef:record.baseBedrock;
      const selectedRoot=root??(selectedBase===record.baseBedrock?record.baseRoot:undefined);
      [reader,configuredLayers]=await Promise.all([
        bedrock.cached(selectedBase,selectedRoot).then(source=>source??bedrock.download(selectedBase,selectedRoot)),
        readNeteaseLayers(record).then(layers=>layers.map(layer=>({...layer,id:require('node:crypto').randomUUID(),targetVersion}))),
      ]);
    }else if(catalogRef?.sourceId==='Mojang/bedrock-samples'&&catalogRef.gameVersion===(target==='netease'?baseVersion:targetVersion)){
      reader=await bedrock.cached(catalogRef,root);
      if(!reader)reader=await bedrock.download(catalogRef,root);
    }else{
      reader=await pickStage4Bedrock('stage4.pickBaseline',target==='netease'?baseVersion:targetVersion,root,
        target==='netease'?{channel:'release'}:undefined);
    }
    if(!reader)return null;
    if(reader.reason||(target==='netease'&&reader.ref.channel!=='release'))throw localizedError('stage4.invalidBaseline');
    if(configuredLayers)stage4NeteaseLayers.push(...configuredLayers);
    stage4PackBaseline={target,targetVersion,reader};
    return {name:reader.name,layers:configuredLayers?.map(layer=>({id:layer.id,name:layer.reader.name})),
      baseVersion:configuredLayers?reader.ref.gameVersion:undefined};
  },
  async 'stage4:pack:layer'(targetVersion,kind,complete,root,remove){
    if(!['full','patch'].includes(kind)||!Array.isArray(remove))throw localizedError('stage4.invalidBaseline');
    const reader=await pickStage4Bedrock('stage4.pickLayer',targetVersion,root,{distribution:'netease'});
    if(!reader)return null;
    if(reader.reason&&(kind!=='patch'||!remove.length))throw localizedError('stage4.invalidBaseline');
    const id=require('node:crypto').randomUUID();
    if(stage4NeteaseLayers.length>=32)stage4NeteaseLayers.shift();
    stage4NeteaseLayers.push({id,targetVersion,kind,complete,remove,reader});
    return {id,name:reader.name};
  },
  async 'stage4:pack:preview'(request){
    stage4PackPlan=null;
    const {source,sourceEdition,sourceDistribution,target,targetVersion,resourceKeys,draft,overrides,sourceVersion,sourceRoot,layerIds}=request;
    if(source==='file'&&!stage4PackSource||source!=='file'&&(source!=='variant'||!project))
      throw localizedError('stage4.selectSource');
    const identity=source==='file'?{sourcePath:stage4PackSource,sourceId:stage4PackSourceId,sourceEdition,sourceDistribution,sourceVersion,sourceRoot}:{root:project,variants:request.variants};
    const host=rulePluginHost();
    const reload=host.reload();
    if(!reload.ok)return {ruleReload:{errors:reload.errors,snapshotId:reload.snapshot.id}};
    const targetReader=stage4PackBaseline?.target===target&&stage4PackBaseline?.targetVersion===targetVersion?
      stage4PackBaseline.reader:undefined;
    if(!targetReader)throw localizedError('stage4.baselineRequired');
    const layers=Array.isArray(layerIds)?layerIds.map(id=>stage4NeteaseLayers.find(layer=>layer.id===id&&layer.targetVersion===targetVersion)):[];
    if(target==='netease'&&(!layers.length||layers.some(layer=>!layer)))throw localizedError('stage4.layerRequired');
    const baseline=target==='netease'?{baseBedrock:targetReader,
      neteaseBaseline:{neteaseVersion:targetVersion,baseBedrock:targetReader.ref,deltaLayers:layers}}:{targetReader};
    if(target==='java'){
      const to=stage4PackBaseline.client;
      baseline.targetFormat=to.format;
      baseline.targetLanguages=to.languages;
      baseline.convertJava=async(input,version)=>{
        if(!version||version===compatibleVersion)throw localizedError('stage4.selectSourceVersion');
        const from=await conversionClient(version);
        return getConversion().buildConversion(null,version,targetVersion,from,to,input);
      };
    }
    stage4PackPlan=await require('./java-bedrock-conversion.cjs').previewJavaBedrockConversion(
      {...identity,target,targetVersion,resourceKeys,draft,overrides},{snapshot:reload.snapshot,...baseline});
    return stage4PackPlan;
  },
  async 'stage4:pack:openDraft'(){
    const file=await choose(t('stage4.reopenDraft'),false,[{name:'JSON',extensions:['json']}]);
    if(!file)return null;
    const value=JSON.parse(await readStage4File(file,4*1024*1024));
    if(!isStage4Draft(value))
      throw localizedError('stage4.invalidDraft');
    return value;
  },
  async 'stage4:pack:saveDraft'(value){
    const destination=await stage4Save('stage4.saveDraft','conversion-draft.json',['json']);
    if(!destination)return null;
    await validateStage4PackDestination(destination);
    if(!isStage4Draft(value))throw localizedError('stage4.invalidDraft');
    const bytes=stage4Pack().portableJson(value);
    try{await stage4Pack().writeNew(destination,bytes);}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      const handle=await fs.open(destination,'r+');
      try{
        const info=await handle.stat();
        const entry=await fs.lstat(destination);
        if(!entry.isFile()||info.nlink!==1||info.ino!==entry.ino||info.dev!==entry.dev||info.size>4*1024*1024||
            !isStage4Draft(JSON.parse(await handle.readFile('utf8'))))throw localizedError('stage4.invalidDraft');
        await handle.write(bytes,0,bytes.length,0);
        await handle.truncate(bytes.length);
      }finally{await handle.close();}
    }
    return destination;
  },
  async 'stage4:pack:export'(id,confirmed){
    if(stage4PackPlan?.planId!==id)throw localizedError('stage4.previewRequired');
    if(!stage4PackPlan.report.payloadCount)throw localizedError('stage4.reason.empty-payload');
    const extensions=stage4PackPlan.report.target==='java'?['zip']:['mcpack','zip'];
    const destination=await stage4Save('stage4.exportPack',path.basename(stage4PackPlan.draft.packName)+'.'+extensions[0],extensions);
    if(!destination)return null;
    return require('./java-bedrock-conversion.cjs').exportJavaBedrockConversion({planId:id,destination,confirmed});
  },
  async 'stage4:pack:report'(id){
    if(stage4PackPlan?.planId!==id)throw localizedError('stage4.previewRequired');
    const destination=await stage4Save('stage4.exportReport','conversion-report.json',['json']);
    if(!destination)return null;
    await stage4Pack().exportJavaBedrockReport(id,destination);
    return destination;
  },
  async 'stage4:model:pick'(){
    const selected=await choose(t('stage4.pickModel'),false,[{name:'JSON / Blockbench',extensions:['json','bbmodel']}]);
    if(!selected)return null;
    stage4ModelSource=await modelAuthorization.grant(selected,false);
    if(!stage4ModelSource)throw localizedError('model.error.invalidPath');
    if(stage4ModelSession)await getModelService()('close',stage4ModelSession);
    stage4ModelSession=null;
    stage4ModelRequest=null;
    return {name:path.basename(stage4ModelSource)};
  },
  async 'stage4:model:preview'({sourceFormat,targetFormat,targetVersion,multiSlot,geometryId}){
    if(!stage4ModelSource)throw localizedError('stage4.selectSource');
    stage4ModelRequest=null;
    const input=await readStage4File(stage4ModelSource,64*1024*1024);
    const detected=require('./models/model-conversion.cjs').detectModelFormat(JSON.parse(input),stage4ModelSource);
    const format=sourceFormat||detected||undefined,service=getModelService();
    if(stage4ModelSession)await service('close',stage4ModelSession);
    stage4ModelSession=null;
    if(format){
      const opened=await modelAuthorization.invoke(service,'open',{mode:'file',filePath:stage4ModelSource,formatHint:format,geometryId});
      if(!opened.ok)throw localizedError(opened.messageKey,opened.vars);
      if(!opened.value)throw localizedError('stage4.selectSource');
      stage4ModelSession={sessionId:opened.value.sessionId,expectedRev:opened.value.rev};
    }
    const request={...stage4ModelSession,...(!format&&{input}),sourceFormat:format,targetFormat,targetVersion,multiSlot,geometryId};
    const result=await modelAuthorization.invoke(service,'previewModelConversion',request);
    if(!result.ok)throw localizedError(result.messageKey,result.vars);
    if(result.value.outputs.length)stage4ModelRequest=request;
    const {outputs,...report}=result.value;
    return {...report,outputs:outputs.map(output=>({slot:output.slot,textureSlots:output.textureSlots}))};
  },
  async 'stage4:model:export'(confirmLossy){
    if(!stage4ModelRequest)throw localizedError('stage4.previewRequired');
    const result=await modelAuthorization.invoke(getModelService(),'exportModelConversion',{...stage4ModelRequest,confirmLossy});
    if(!result.ok)throw localizedError(result.messageKey,result.vars);
    return result.value.paths;
  },
  async 'source:catalog'({edition='java',refresh=false,requestId=null}={}){
    const emit=requestId?(payload)=>{
      try{if(window&&!window.isDestroyed())window.webContents.send('source:catalog-chunk',{requestId,...payload});}catch{}
    }:null;
    if(edition==='java')return official.versions(refresh,emit);
    if(edition==='bedrock')return bedrock.versions(refresh,emit);
    if(edition==='netease'){
      const configured=await neteaseSources();
      const variants=await Promise.all((await projects()).map(({root})=>core.projectVariants(root).catch(()=>[])));
      const known=new Map();
      const add=(ref,record)=>{
        const key=JSON.stringify([ref.sourceId,ref.edition,ref.distribution,ref.gameVersion,ref.channel,ref.revision,ref.digest??null]);
        const base=record?.baseBedrock?.gameVersion;
        const label=[ref.gameVersion,base,ref.digest?.slice(0,12)??(ref.revision!==ref.gameVersion?ref.revision:null)].filter(Boolean).join(' · ');
        if(!known.has(key))known.set(key,{key,label,ref});
      };
      for(const record of configured)add(neteaseRef(record),record);
      for(const variant of variants.flat()){
        for(const ref of variant.sources.filter(source=>source.distribution==='netease'))add(ref);
      }
      return {versions:await Promise.all([...known.values()].map(async row=>{
        const reader=await neteaseReader(row.ref).catch(()=>null);
        return {...row,cached:Boolean(reader&&!reader.reason),downloadable:false};
      }))};
    }
    if(edition==='cem'){
      const {revision}=await getCemProvider().onlineIndex(refresh);
      return {versions:[{ref:{sourceId:'cem-template-loader',edition:'java',distribution:'cem',channel:'catalog',
        gameVersion:'unknown',revision,digest:null},cached:true,root:''}]};
    }
    throw new Error('Unknown source edition');
  },
  async 'source:download'({ref,root}){
    if(ref.edition==='java')return official.downloadSource(ref);
    if(ref.distribution==='netease')throw localizedError('graph.configureNetease');
    return sourceSummary(await bedrock.download(ref,root));
  },
  'source:releaseBrowse'(id){standaloneSources.delete(id);},
  'source:downloaded'(edition){
    return edition==='java'?official.downloadedRefs():bedrock.downloadedRefs();
  },
  async 'source:browse'({kind,ref,root,sourceId}){
    let reader;
    if(kind==='official')reader=await cachedOfficialArchive(ref,root,true);
    else if(kind==='root'){
      const previous=standaloneSources.get(sourceId)?.reader;
      if(!previous?.roots?.includes(root))throw localizedError('resource.templateInvalidConfig');
      reader=previous.ref.distribution==='local'
        ?await archiveSource(previous.path,{root,edition:previous.ref.edition})
        :await cachedOfficialArchive(previous.ref,root,true);
    }else{
      const directory=kind==='directory';
      const file=await choose(t('main.dialog.openPack'),directory,[{name:'ZIP / JAR',extensions:['zip','jar','mcpack']}]);
      if(!file)return null;
      reader=directory?await directorySource(file):await archiveSource(file);
      if(!directory&&!reader.roots.length)reader=await archiveSource(file,{edition:'bedrock'});
    }
    if(!reader||!reader.keys.length&&reader.reason!=='select-root')throw localizedError('resource.error.templateEmpty');
    const id=require('node:crypto').randomUUID();
    standaloneSources.set(id,{reader,keys:new Set(reader.keys)});
    if(reader.ref?.sourceId==='mojang-java')void official.prepareLanguages(reader.ref.gameVersion,reader);
    return {id,name:reader.ref?.distribution==='local'?reader.name:reader.ref?.gameVersion||reader.name,keys:reader.keys,roots:reader.roots,root:reader.root,gameVersion:reader.ref?.gameVersion};
  },
  async 'source:browsePreview'(id,key,model=false){
    const source=standaloneSources.get(id);
    if(!source?.keys.has(key))throw localizedError('resource.error.sourcePath');
    if(model){
      const preview=require('./models/index.cjs').createModelService({
        userData:app.getPath('userData'),
        readCreator:()=>({models:[]}),
        readPack:(_root,_version,path)=>source.keys.has(path)?source.reader.read(path,
          resourceKind(path)==='texture'?mediaLimit:modelResourceLimit(path)):null
      });
      return preview('previewPackModel',{key,source:id});
    }
    const kind=resourceKind(key);
    if(kind==='binary')return {kind};
    const bytes=await source.reader.read(key,kind==='text'?textLimit:mediaLimit);
    if(!bytes)throw localizedError('project.error.missingResource',{path:key});
    return previewBytes(key,bytes);
  },
  async 'source:pickArchive'({edition='java',gameVersion}={}){
    const file=await choose(t('main.dialog.openPack'),false,[{name:'ZIP / JAR',extensions:['zip','jar','mcpack']}]);
    if(!file)return null;
    const reader=await archiveSource(file,{edition,gameVersion});
    sourceFiles.add(reader.path);
    return sourceSummary(reader);
  },
  async 'source:archive'({ref,root}){
    if(ref?.sourceId==='netease-configured'){
      const reader=await neteaseReader(ref);
      return reader?sourceSummary(reader):null;
    }
    if(ref?.sourceId==='mojang-java'){
      const reader=await official.cachedArchive(ref);
      return reader?sourceSummary(reader):null;
    }
    if(ref?.sourceId==='Mojang/bedrock-samples'){
      const reader=await bedrock.cached(ref,root);
      return reader?sourceSummary(reader):null;
    }
    if(!sourceFiles.has(ref.sourceId))throw new Error('Archive selection required');
    const reader=await archiveSource(ref.sourceId,{edition:ref.edition,gameVersion:ref.gameVersion,root});
    if(!sameSource(ref,reader?.ref))throw new Error('Local archive revision changed');
    return sourceSummary(reader);
  },
  async 'creator:texture-template-pick'(){
    const file=await choose(t('projectNotes.templateSource'),false,[{name:'ZIP / JAR',extensions:['zip','jar','mcpack']}]);
    if(!file)return null;
    const reader=await archiveSource(file);
    sourceFiles.add(reader.path);
    return {ref:reader.ref,sourceKey:path.basename(reader.path),roots:reader.roots,root:reader.root,keys:reader.keys.filter(key=>/\.png$/i.test(key))};
  },
  async 'creator:texture-template-read'(ref,root,key){
    if(!sourceFiles.has(ref?.sourceId))throw localizedError('projectNotes.invalidTarget');
    const reader=await archiveSource(ref.sourceId,{root});
    if(!sameSource(ref,reader.ref)||typeof key!=='string'||!/\.png$/i.test(key))throw localizedError('projectNotes.invalidTarget');
    const bytes=await reader.read(key,mediaLimit);
    if(!bytes)throw localizedError('projectNotes.missing');
    return `data:image/png;base64,${bytes.toString('base64')}`;
  },
  async 'source:neteaseDiff'({neteaseVersion,neteaseSource,baseBedrock,baseRoot,preview,previewRoot,deltaLayers=[]}){
    async function local(ref,root){
      if(!sourceFiles.has(ref.sourceId))throw new Error('Archive selection required');
      const reader=await archiveSource(ref.sourceId,{edition:'bedrock',gameVersion:ref.gameVersion,root});
      if(!reader||!sameSource(reader.ref,{...ref,channel:'local'}))throw new Error('Local archive revision changed');
      return reader;
    }
    async function international(ref,root){
      if(!ref)return null;
      if(ref.distribution==='local'){
        const reader=await local(ref,root);
        return {...reader,ref,locate:key=>reader.locate(key)?{...reader.locate(key),ref}:null};
      }
      return bedrock.cached(ref,root);
    }
    const saved=neteaseSource?await configuredNetease(neteaseSource):null;
    if(neteaseSource&&!saved)throw localizedError('graph.configureNetease');
    if(saved){
      neteaseVersion=saved.neteaseVersion;
      baseBedrock??=saved.baseBedrock;
      if(sameSource(baseBedrock,saved.baseBedrock))baseRoot??=saved.baseRoot;
    }
    const [base,target,savedLayers,layers]=await Promise.all([
      international(baseBedrock,baseRoot).catch(()=>null),international(preview,previewRoot).catch(()=>null),
      saved?readNeteaseLayers(saved):[],
      Promise.all(deltaLayers.map(async layer=>({...layer,reader:await local(layer.ref,layer.root)})))]);
    return neteaseDiff({neteaseVersion,baseBedrock:base?.ref??baseBedrock,deltaLayers:[...savedLayers,...layers]},base,target);
  },
  async 'source:neteaseVersions'({neteaseVersion,baseBedrock,refresh=false}){
    const catalog=await bedrock.versions(refresh);
    return {neteaseVersion,baseBedrock:baseBedrock??null,offline:catalog.offline,
      releases:catalog.versions.filter(row=>row.ref.channel==='release'),
      previews:catalog.versions.filter(row=>row.ref.channel==='preview')};
  },
  async 'source:saveNetease'({neteaseVersion,baseBedrock,baseRoot,deltaLayers=[]}){
    if(typeof neteaseVersion!=='string'||!neteaseVersion.trim()||!deltaLayers.length)
      throw localizedError('graph.configureNetease');
    neteaseVersion=neteaseVersion.trim();
    const base=await bedrock.cached(baseBedrock,baseRoot);
    if(!base||base.reason||base.ref.channel!=='release')throw localizedError('stage4.invalidBaseline');
    const layers=await Promise.all(deltaLayers.map(async layer=>{
      if(!sourceFiles.has(layer.ref?.sourceId))throw localizedError('stage4.invalidBaseline');
      const reader=await archiveSource(layer.ref.sourceId,{edition:'bedrock',gameVersion:neteaseVersion,root:layer.root});
      if(reader.reason||!sameSource(reader.ref,layer.ref))throw localizedError('stage4.invalidBaseline');
      return {ref:reader.ref,root:reader.root,kind:'patch'};
    }));
    const operation=neteaseWrites.then(async()=>{
      const records=await neteaseSources();
      const record={neteaseVersion,baseBedrock:base.ref,baseRoot:base.root,deltaLayers:layers};
      const ref=neteaseRef(record);
      await atomicWrite(neteaseIndex,JSON.stringify([...records.filter(item=>!sameSource(ref,neteaseRef(item))),record]));
      return ref;
    });
    neteaseWrites=operation.catch(()=>{});
    return operation;
  },
  async 'source:addVariant'({variant,root:sourceRoot}){
    const root=project;
    const sources=await Promise.all(variant.sources.map(async (ref,index)=>{
      if(!ref.digest)throw new Error('Select a locked source');
      const selectedRoot=(Array.isArray(sourceRoot)?sourceRoot[index]:sourceRoot)??ref.selectedRoot;
      const reader=ref.sourceId==='netease-configured'?await neteaseReader(ref):ref.distribution==='local'&&sourceFiles.has(ref.sourceId)?
        await archiveSource(ref.sourceId,{edition:ref.edition,gameVersion:ref.gameVersion,root:selectedRoot}):
        await bedrock.cached(ref,selectedRoot);
      if(!reader||reader.reason||!sameSource(ref,reader.ref))throw new Error('Source revision or root unavailable');
      return {id:index,source:reader};
    }));
    if(root!==project)throw localizedError('main.error.contextRetry');
    await core.addSourceVariant(root,{...variant,sources:sources.map(({source})=>({...source.ref,selectedRoot:source.root}))},
      mixTemplateSources(sources));
    return enter(root);
  },
  'project:notes-read':ctx=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.readProjectNotes(root)),
  'creator:notes-normalize':data=>normalizeProjectNotes(data),
  'creator:texture-notes-change':(data,change)=>applyProjectNotesChange(normalizeProjectNotes(data),change,ref=>
    ref.projectId==='standalone-texture'&&ref.variantId==='default'&&ref.resourceKey==='texture'),
  'project:notes-write':(ctx,change)=>withTextureIdentity(ctx?.root,ctx?.version,(root,manifest)=>
    core.saveProjectNotes(root,data=>applyProjectNotesChange(data,change,ref=>packNotesTarget(root,manifest,ref)))),
  'project:notes-locate':(ctx,ref,region,includeOutput=false)=>withTextureIdentity(ctx?.root,ctx?.version,async(root,manifest)=>{
    const result=locateProjectRef(ref,region);
    if(!result)return null;
    if(!packNotesTarget(root,manifest,result.ref)){
      const target=result.ref;
      const {markers}=await core.readProjectNotes(root);
      const stored=markers.some(({targetRef})=>['projectId','variantId','sourceRevision','resourceKey','partId','boneId','faceId','slotId']
        .every(field=>targetRef[field]===target[field]));
      if(!stored)return null;
      const draftId=target.projectId,resourceKey=target.resourceKey;
      const kind=/\.png$/i.test(resourceKey)?'texture':/\.geo\.json$/i.test(resourceKey)?'model':null;
      const {variantId,sourceRevision}=target;
      const output=kind&&getConversion().resolveJavaBedrockPreviewResource({draftId,resourceKey,variantId,sourceRevision});
      if(!output)return {...result,missing:true};
      const conversion={kind,draftId,resourceKey,variantId,sourceRevision,side:output.side};
      if(includeOutput===true){
        if(kind==='texture')conversion.srcUrl=`data:image/png;base64,${Buffer.from(output.bytes).toString('base64')}`;
        else{
          const {parseGeoModel}=require('./models/geo-model.cjs');
          const name=path.posix.basename(resourceKey),{ir}=parseGeoModel(Buffer.from(output.bytes),{format:'bedrock',name,
            geometryId:target.partId?.startsWith('geometry.')?target.partId:undefined});
          conversion.model={sessionId:'',rev:'',title:name,mode:'file',projectRoot:null,packVersion:null,modelPath:null,
            ir,entry:{id:resourceKey,name,format:'bedrock',slots:{}},slotSurfaces:[],diagnostics:[]};
        }
      }
      return {...result,missing:false,conversion};
    }
    if(result.missing)return result;
    if(result.ref.scope==='family'){
      const destination=await locatePackFamily(root,manifest,result.ref);
      return {...result,missing:!destination,destination};
    }
    const {resourceKey:key,sourceId,variantId}=result.ref;
    let available;
    if(sourceId&&sourceId!=='pack'){
      try{
        const settings=await core.readResourceTabConfig(root,variantId,true);
        if(sourceId.startsWith('bedrock:')){
          const read=await sourceReader(root,variantId,{kind:'bedrock',id:sourceId});
          available=read.revision(key)===result.ref.sourceRevision&&await read(key,mediaLimit)!=null;
        }else if(sourceId==='template'&&variantId===ctx.version){
          const source=await templateSource(root,variantId);
          available=source?.keys.includes(key)&&source.sourceRevision(key)===result.ref.sourceRevision;
        }else{
          const tab=sourceId==='template'?missingTemplateTab(settings):undefined;
          const {source}=await readTemplateSources(root,variantId,tab?.sourceIds??[sourceId],settings,tab);
          available=source.keys.includes(key)&&source.sourceRevision(key)===result.ref.sourceRevision;
        }
      }catch(error){
        if(!['resource.templateInvalidConfig','resource.error.templateUnavailable','resource.error.sourceGrant','resource.error.sourcePath'].includes(error.messageKey)&&error.code!=='ENOENT')throw error;
        available=false;
      }
    }else{
      available=variantId===ctx.version?
        await core.locateResource(root,variantId,key).then(()=>true,error=>{
          if(error.messageKey==='project.error.missingResource'||error.code==='ENOENT')return false;
          throw error;
        }):(await core.resources(root,{...manifest,version:variantId},true)).files.has(key);
      if(!available&&/\.png$/i.test(key))
        available=(await core.listTextureProjects(root,variantId)).includes(key);
    }
    return {...result,missing:!available};
  }),
  async 'project:texture-project-list'(){if(!project)throw localizedError('main.error.noProject');const root=project;return core.listTextureProjects(root,(await core.inspect(root)).version);},
  async 'project:texture-project-read'(version,key){if(!project)throw localizedError('main.error.noProject');return core.readTextureProject(project,version,key);},
  async 'project:texture-project-save'(version,key,snapshot,identity){return withTextureIdentity(identity,version,root=>core.saveTextureProject(root,version,key,snapshot));},
  async 'project:texture-project-export'(version,key,options,identity){return withTextureIdentity(identity,version,async root=>{if(typeof options?.revision!=='string')throw localizedError('main.error.missingRevision');const result=await core.exportTextureProject(root,version,key,options);return result.conflict?result:{...result,view:await core.inspect(root)};});},
  'keybindings:load'(){return require('./keybindings.cjs').loadKeybindings(app.getPath('userData'));},
  'keybindings:save'(overrides){return require('./keybindings.cjs').saveKeybindings(app.getPath('userData'),overrides);},
  'keybindings:reset'(){return require('./keybindings.cjs').resetKeybindings(app.getPath('userData'));},
  async 'keybindings:openDir'(){
    const directory=app.getPath('userData');await fs.mkdir(directory,{recursive:true});
    if(process.env.WORKBENCH_SILENT_TEST!=='1'&&!process.argv.includes('--silent-test')){
      const error=await require('electron').shell.openPath(directory);if(error)throw new Error(error);
    }
    return directory;
  },
  async 'ase:open'(){
    const codec=require('./tools/aseprite.cjs');
    const picked=await dialog.showOpenDialog(window,{properties:['openFile'],filters:[{name:'Aseprite',extensions:['ase','aseprite']}]});
    if(picked.canceled)return null;
    const filePath=picked.filePaths[0],result=codec.decodeAse(await readImportFile(filePath,codec.LIMITS.maxFileBytes));
    return {filePath,...result};
  },
  async 'local:open'(scope){
    if(scope==='extensions')return localTextureExtensions;
    if(scope==='creator'){
      const picked=await dialog.showOpenDialog(window,{properties:['openFile'],filters:[
        {name:t('creator.hub.openExisting'),extensions:[...localTextureExtensions,'json','bbmodel']},
      ]});
      if(picked.canceled)return null;
      const file=picked.filePaths[0];
      if(/^model\.project\.json$/i.test(path.basename(file)))
        return {kind:'project',path:await modelAuthorization.grant(path.dirname(file),true)};
      if(/\.(json|bbmodel)$/i.test(file))
        return {kind:'model',path:await modelAuthorization.grant(file,false)};
      return {kind:'texture',texture:await readLocalTexture(await localTextures.authorize(file))};
    }
    const picked=await dialog.showOpenDialog(window,{properties:['openFile','multiSelections'],filters:localTextureFilters});
    return picked.canceled?[]:Promise.all(picked.filePaths.map(async file=>readLocalTexture(await localTextures.authorize(file))));
  },
  async 'local:pick-save'(defaultPath,format){
    if(!['ase','png','either','rpmtex'].includes(format))throw localizedError('main.error.authorizeSave');
    const imageFilters=localTextureFilters.slice(0,2);
    const filters=format==='either'?(/\.png$/i.test(defaultPath)?imageFilters:imageFilters.reverse()):
      [localTextureFilters[{png:0,ase:1,rpmtex:2}[format]]];
    const picked=await dialog.showSaveDialog(window,{defaultPath,filters});
    if(picked.canceled)return null;
    if((format==='ase'&&!/\.(ase|aseprite)$/i.test(picked.filePath))||(format==='png'&&!/\.png$/i.test(picked.filePath))
      ||(format==='rpmtex'&&!/\.rpmtex$/i.test(picked.filePath))||(format==='either'&&!/\.(png|ase|aseprite)$/i.test(picked.filePath)))
      throw localizedError('main.error.authorizeSave');
    const filePath=await localTextures.authorize(picked.filePath);
    return {filePath,identity:localTextures.key(filePath)};
  },
  async 'local:save'(file,payload){
    const filePath=await localTextures.requirePath(file);
    const flattened=/\.png$/i.test(filePath);
    let bytes;
    if(flattened){
      const match=/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(payload?.png??''));
      if(!match||match[1].length>128*1024*1024)throw localizedError('main.error.pngData');
      bytes=Buffer.from(match[1],'base64');
      const codec=require('./tools/codec.cjs'),image=codec.decodePng(bytes,{maxPixels:4096*4096,maxWidth:4096,maxHeight:4096});
      bytes=codec.encodePng(image.width,image.height,image.data);
    }else if(/\.rpmtex$/i.test(filePath))bytes=require('./texture-project.cjs').encode(payload?.snapshot);
    else bytes=require('./tools/aseprite.cjs').encodeAse(payload?.ase);
    await localTextures.write(filePath,bytes);
    return {filePath,identity:localTextures.key(filePath)};
  },
  async 'spritesheet:import'(options){
    const codec=require('./tools/aseprite.cjs');
    const picked=await dialog.showOpenDialog(window,{properties:['openFile'],filters:[{name:'PNG',extensions:['png']}]});
    if(picked.canceled)return null;
    const filePath=picked.filePaths[0];return {filePath,...codec.importSpriteSheet(await readImportFile(filePath,codec.LIMITS.maxFileBytes),options)};
  },
  async 'spritesheet:export'(frames,width,height,options){
    const picked=await dialog.showSaveDialog(window,{filters:[{name:'PNG',extensions:['png']}]});if(picked.canceled)return null;
    if(!/\.png$/i.test(picked.filePath))throw localizedError('main.error.pngSavePath');
    await fs.writeFile(picked.filePath,require('./tools/aseprite.cjs').exportSpriteSheet(frames,width,height,options));return {filePath:picked.filePath};
  },
  async 'mcmeta:read'(key,frameCount){
    if(typeof key!=='string'||!/\.png$/i.test(key))throw localizedError('main.error.pngPath');
    const text=await actions.readTextureMeta(key);
    return frameCount===undefined?text:require('./tools/mcmeta.cjs').parseAnimationMcmeta(text,frameCount);
  },
  async 'mcmeta:write'(key,text,identity,version){
    if(identity!==undefined)return withTextureIdentity(identity,version,root=>writeTextureMeta(root,key,text));
    return writeTextureMeta(project,key,text);
  },
  async locales(useSnapshot){return useSnapshot===true&&localeSnapshot?localeSnapshot:refreshLocale();},
  async 'locale:set-active'(code,migration){return refreshLocale(await localeState.setActive(code,{migration:migration===true}));},
  'locale:catalog'(online){return localeStore.catalog(online===true);},
  async 'locale:install'(code){const result=await localeStore.install(code);await refreshLocale();return result;},
  async 'locale:remove'(code){const result=await localeStore.remove(code);await refreshLocale();return result;},
  'locale:set-source'(source){return localeStore.setSource(source);},
  async openLocalesDir(){await fs.mkdir(userLocalesDir,{recursive:true});const error=await require('electron').shell.openPath(userLocalesDir);if(error)throw new Error(error);return userLocalesDir;},
  icons(){return loadIcons(userIconsDir);},
  async openIconsDir(){await fs.mkdir(userIconsDir,{recursive:true});const error=await require('electron').shell.openPath(userIconsDir);if(error)throw new Error(error);return userIconsDir;},
  themes(){return loadThemes(userThemesDir);},
  async openThemesDir(){await fs.mkdir(userThemesDir,{recursive:true});const error=await require('electron').shell.openPath(userThemesDir);if(error)throw new Error(error);return userThemesDir;},
  palettes(){return loadPalettes(userPalettesDir);},
  async openPalettesDir(){await fs.mkdir(userPalettesDir,{recursive:true});const error=await require('electron').shell.openPath(userPalettesDir);if(error)throw new Error(error);return userPalettesDir;},
  async importGplPalette(){
    const picked=await dialog.showOpenDialog({title:t('main.dialog.pickPalette'),properties:['openFile'],filters:[{name:'GIMP Palette',extensions:['gpl']}]});
    if(picked.canceled||!picked.filePaths[0])return null;
    await getTools().importGplPalette(picked.filePaths[0],userPalettesDir);
    return loadPalettes(userPalettesDir);
  },
  async savePaletteCard(name,hexA,hexB,steps){
    await getTools().savePaletteCard(name,hexA,hexB,steps,userPalettesDir);
    return loadPalettes(userPalettesDir);
  },
  async saveCustomPalette(name,colors){
    const cleanName=String(name||t('editor.palette.custom')).trim()||t('editor.palette.custom');
    const slug=cleanName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g,'_').slice(0,48)||'custom_palette';
    const list=Array.isArray(colors)?colors.filter(c=>typeof c==='string'&&/^#[0-9a-fA-F]{6}$/.test(c)):[];
    if(!list.length)throw localizedError('main.error.emptyPalette');
    await fs.mkdir(userPalettesDir,{recursive:true});
    const file=path.join(userPalettesDir,`${slug}.json`);
    await fs.writeFile(file,JSON.stringify({id:slug,name:cleanName,colors:list},null,2),'utf8');
    return loadPalettes(userPalettesDir);
  },
  async exportSlices(slices){
    const picked=await dialog.showOpenDialog({title:t('main.dialog.sliceDestination'),properties:['openDirectory','createDirectory']});
    if(picked.canceled||!picked.filePaths[0])return null;
    return getTools().exportSlices(picked.filePaths[0],slices||[]);
  },
  async pickToolDirectory(defaultPath){
    const picked=await dialog.showOpenDialog({title:t('tool.selectDirectory'),defaultPath:defaultPath||project||undefined,properties:['openDirectory']});
    return picked.canceled?null:picked.filePaths[0];
  },
  toolPreview(toolId,payload){return getTools().toolPreview(toolId,payload);},
  async toolProjectImpact(targetDir){
    if(!project||!targetDir)return false;
    const [root,target]=await Promise.all([fs.realpath(project),fs.realpath(targetDir)]);
    const relative=path.relative(root,target);
    return !relative||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith(`..${path.sep}`));
  },
  async toolExecute(toolId,payload){
    const root=project,affected=await actions.toolProjectImpact(payload?.targetDir);
    const result=await getTools().toolExecute(toolId,payload);
    let view=null;
    if(affected&&root===project)view=await core.inspect(root).catch(()=>null);
    return {...result,view};
  },
  toolCancel(jobId){return getTools().toolCancel(jobId);},
  async migrate(){const root=project;if(!await confirmBusiness({title:t('main.dialog.migrateAction'),message:t('main.dialog.migrate'),detail:t('main.dialog.migrateDetail'),confirmLabel:t('main.dialog.migrateAction')}))return null;if(project!==root)return null;await core.migrate(root);return enter(root);},
  async switchVersion(id){await core.switchVersion(project,id);return enter(project);},
  async addVersion(id,mode,ref){
    const root=project,current=await core.inspect(root);
    if(current.legacy||current.variantRefs.some(item=>item.edition==='java'&&item.targetGameVersion===id&&
      (!ref||!item.sources.length||item.sources.some(source=>sameSource({...source,digest:null},{...ref,digest:null})&&
        (!source.digest||!ref.digest||source.digest===ref.digest)))))
      throw localizedError('project.error.versionUnavailable');
    const experimental=ref?.edition==='java'&&ref.gameVersion===id&&ref.channel!=='release';
    if(typeof id!=='string'||(!experimental&&!/^\d+(?:\.\d+){1,3}$/.test(id)))throw localizedError('main.error.chooseOfficial');
    let format,converted;
    if(mode==='convert'){
      const {from,to}=await conversionPair(current,id,ref);
      converted=await getConversion().buildConversion(root,from.gameVersion,id,from,to);
      ref=to.reader.ref;
    }else{
      if(experimental)format=await official.sourceFormat(ref);
      else ({format}=await resolveCreationVersion(id,{releaseCatalog:official}));
    }
    await unchanged(root,current.version);
    let variantId=id,suffix=2;
    if(current.versionIds.includes(variantId))variantId=`java-${id}`;
    while(current.versionIds.includes(variantId))variantId=`java-${id}-${suffix++}`;
    await core.addVersion(root,variantId,format,converted,{targetGameVersion:id,source:ref});
    return enter(root);
  },
  async verifyOutput(){const root=project,view=await core.inspect(root);if(view.legacy)throw localizedError('main.error.migrationRequired');const outDir=await core.resolveDir(root,'output');const result=await dialog.showOpenDialog(window,{title:t('main.dialog.pickVerified',{version:view.version}),defaultPath:path.join(root,outDir),properties:['openFile'],filters:[{name:t('main.dialog.packFilter'),extensions:['zip']}]});if(result.canceled)return null;const file=await fs.realpath(result.filePaths[0]);if(!await confirmBusiness({title:t('main.dialog.recordQa'),message:t('main.dialog.verifyOutput',{version:view.version}),detail:file,confirmLabel:t('main.dialog.recordQa')}))return null;await unchanged(root,view.version);const sha256=require('node:crypto').createHash('sha256').update(await fs.readFile(file)).digest('hex');await core.log(root,view.version,t('main.log.manualQa'),{file,sha256});return file;},
  async dashboard(){return {version:app.getVersion(),projects:await projects()};},
  'app:releaseNotes'(){return require('./changelog.cjs').readCurrentReleaseNotes(__dirname,app.getVersion());},
  async reopen(root){const item=(await projects()).find(entry=>entry.root===root);if(!item)throw localizedError('main.error.unregistered');return openDirectory(item.root);},
  async initial(){
    if(startup)return {startup};
    if(!initial)return null;
    return enter(path.basename(initial)===core.manifest?path.dirname(initial):initial);
  },
  async newWindow(mode,root){
    if(mode==='reopen'){
      const entry=(await projects()).find(item=>item.root===root);
      if(!entry)throw localizedError('main.error.unregistered');
      const owner=projectOwners.get((await fs.realpath(root)).toLowerCase());
      if(owner)return focusMainWindow(owner);
      createWorkbenchWindow(entry.root);
      return;
    }
    if(!['home','new','import','opening'].includes(mode))throw localizedError('main.error.invalidAction');
    createWorkbenchWindow(null,mode);
  },
  async open(mode){const value=await choose(t('main.dialog.openPack'),mode==='folder',[{name:t('main.dialog.projectFilter'),extensions:['json']}]);if(!value)return null;if(mode==='folder')return openDirectory(value);if(path.basename(value)!==core.manifest)throw localizedError('main.error.selectManifest',{file:core.manifest});return enter(path.dirname(value));},
  reset(){location=null;source=null;},
  closeProject(){releaseProject();},
  async location(){const value=await choose(t('main.dialog.finalDirectory'),true);if(value)location=value;return location;},
  async source(kind){const value=await choose(t('main.dialog.pickImport'),kind==='folder',[{name:t('main.dialog.packFilter'),extensions:['zip']}]);if(!value)return null;const data=await core.sourceInfo(value,kind);source={path:value,kind};return {path:value,count:data.keys.length,format:data.format,description:typeof data.description==='string'?data.description:JSON.stringify(data.description),referenceVersion:sourceReferenceVersion(value)};},
  async releases(){
    const catalog=await official.releases(true),projectIds=catalog.ids.filter(resourcePackRelease);
    return {...catalog,projectIds,convertible:[...new Set([...projectIds,...convertible])]};
  },
  async download(id){await official.manage('normal',id);return id;},
  async downloads(){return official.status();},
  async downloadSource(config){
    await official.save(config);
    const {settings}=await official.status();
    bedrock.setSource({source:settings.bedrockSource,custom:settings.bedrockCustom});
  },
  async 'source:probe'(){
    const fetcher=(...args)=>require('electron').net.fetch(...args);
    const probe=async(id,url)=>{
      const start=Date.now();
      try{
        const res=await fetcher(url,{method:'HEAD',signal:AbortSignal.timeout(5000)});
        return {id,ok:res.ok||res.status===405||res.status===403,status:res.status,ms:Date.now()-start};
      }catch(error){
        return {id,ok:false,status:0,ms:Date.now()-start,error:String(error?.message||error)};
      }
    };
    const results=await Promise.all([
      probe('java-bmclapi','https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json'),
      probe('java-official','https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'),
      probe('bedrock-official','https://api.github.com/repos/Mojang/bedrock-samples'),
      probe('bedrock-ghfast','https://ghfast.top/'),
      probe('bedrock-ghproxy','https://gh-proxy.com/'),
    ]);
    return {results};
  },
  async 'previewCache:get'(keys){
    const dir=path.join(cachePath(app.getPath('userData')),'preview-thumbs');
    const out={};
    if(!Array.isArray(keys)||!keys.length)return out;
    const crypto=require('node:crypto');
    await Promise.all(keys.slice(0,120).map(async key=>{
      if(typeof key!=='string'||!key)return;
      const hash=crypto.createHash('sha256').update(key).digest('hex');
      for(const [ext,mime] of [['webp','image/webp'],['png','image/png']]){
        const file=path.join(dir,`${hash}.${ext}`);
        try{
          const bytes=await fs.readFile(file);
          if(bytes.length>0&&bytes.length<=512*1024){
            out[key]=`data:${mime};base64,${bytes.toString('base64')}`;
            return;
          }
        }catch{}
      }
    }));
    return out;
  },
  async 'previewCache:put'(entries){
    if(!Array.isArray(entries)||!entries.length)return {saved:0};
    const dir=path.join(cachePath(app.getPath('userData')),'preview-thumbs');
    await fs.mkdir(dir,{recursive:true});
    const crypto=require('node:crypto');
    let saved=0;
    await Promise.all(entries.slice(0,64).map(async item=>{
      if(!item||typeof item.key!=='string'||typeof item.dataUrl!=='string')return;
      const match=/^data:image\/(webp|png);base64,([A-Za-z0-9+/=]+)$/.exec(item.dataUrl);
      if(!match)return;
      const bytes=Buffer.from(match[2],'base64');
      if(!bytes.length||bytes.length>512*1024)return;
      const hash=crypto.createHash('sha256').update(item.key).digest('hex');
      const file=path.join(dir,`${hash}.${match[1]}`);
      try{await atomicWrite(file,bytes);saved++;}catch{}
    }));
    return {saved};
  },
  async 'previewCache:clear'(){
    const dir=path.join(cachePath(app.getPath('userData')),'preview-thumbs');
    let removed=0;
    try{
      const files=await fs.readdir(dir);
      removed=files.length;
      await fs.rm(dir,{recursive:true,force:true});
    }catch{}
    return {removed};
  },
  async downloadAction(action,id){if(action==='delete'&&!await confirmBusiness({title:t('main.dialog.deleteCacheAction'),message:t('main.dialog.deleteCache',{version:id}),detail:t('main.dialog.deleteCacheDetail'),confirmLabel:t('main.dialog.deleteCacheAction'),danger:true}))return;await official.manage(action,id);},
  async officialTemplate(){const root=project,{version}=await core.inspect(root);if(version===compatibleVersion)throw localizedError('project.compatibleImport');const file=await official.client(version);await official.prepareTemplateAssets(version).catch(()=>{});return withTextureIdentity(root,version,async()=>{await core.template(root,file);await storeTemplate(root,version,null);return core.inspect(root);});},
  async convert(target,mode,ref){
    const root=project,view=await core.inspect(root);
    if(typeof target!=='string'||!target||/[<>:"/\\|?*\x00-\x1f]/.test(target))throw localizedError('official.error.invalidVersion');
    const file=path.basename(root)+'-'+target+(mode==='overlay'?'-overlay':'')+'.zip';
    const saved=await dialog.showSaveDialog(window,{title:t('main.dialog.saveConversion'),
      defaultPath:view.legacy?file:path.join(root,await core.resolveDir(root,'output'),file),filters:[{name:t('main.dialog.packFilter'),extensions:['zip']}]});
    if(saved.canceled)return null;
    const {from,to}=await conversionPair(view,target,ref);
    const result=await getConversion().convert(root,from.gameVersion,target,from,to,saved.filePath,mode);
    if(!view.legacy&&mode!=='overlay')await core.log(root,view.version,t('main.log.saveConversion'),{target,...result});
    return result;
  },
  async create(input){
    const root=location,importSource=input.importing?source:null;
    if(!root)throw localizedError('main.error.projectFolderRequired');
    if(input.importing&&!importSource)throw localizedError('main.error.importSourceRequired');
    const ref=input.ref;
    let reader,version,format;
    if(importSource&&ref&&ref.edition!=='java')throw localizedError('project.importJavaOnly');
    if(ref?.edition==='java'&&ref.gameVersion!==input.version)throw localizedError('main.error.chooseOfficial');
    if(ref?.edition==='bedrock'&&!importSource){
      reader=ref.distribution==='netease'?await neteaseReader(ref):await bedrock.cached(ref,input.sourceRoot);
      if(!reader||reader.reason)throw localizedError('stage4.baselineRequired');
      version=ref.gameVersion;
    }else if(ref?.edition==='java'&&ref.channel!=='release'){
      version=ref.gameVersion;
      format=await official.sourceFormat(ref);
    }else{
      ({version,format}=await resolveCreationVersion(input.version,{importing:Boolean(importSource),releaseCatalog:official}));
    }
    await core.create({root,name:input.name.trim(),version,format,description:input.description,source:importSource?.path,kind:importSource?.kind,
      variantSource:reader?.ref??ref,sourceRoot:reader?.root});
    return {...await enter(root),compatibleImport:version===compatibleVersion};
  },
  async refresh(){const root=project,view=await core.inspect(root);if(project===root)projectVersion=view.version;return view;},
  async scope(value){await core.configure(project,{scope:value});return core.inspect(project);},
  async createNamespace(ns){if(!project)throw localizedError('main.error.noProject');return core.createNamespace(project,ns);},
  async createTextureFolder(ns,relPath){if(!project)throw localizedError('main.error.noProject');return core.createTextureFolder(project,ns,relPath);},
  async template(selection){
    const root=project,version=projectVersion;
    if(selection&&!sourceFiles.has(selection.ref?.sourceId))throw new Error('Archive selection required');
    const file=selection?.ref.sourceId??await choose(t('main.dialog.pickClient'),false,[{name:t('main.dialog.clientFilter'),extensions:['jar']}]);
    if(!file)return null;
    return withTextureIdentity(root,version,async()=>{
      const reader=await archiveSource(file,{root:selection?.root});
      if(selection&&!sameSource(selection.ref,reader?.ref))throw new Error('Local archive revision changed');
      if(reader?.reason==='select-root'){sourceFiles.add(reader.path);return sourceSummary(reader);}
      await core.template(root,file,reader);
      await storeTemplate(root,version,{path:reader.path,selectedRoot:reader.root});
      return core.inspect(root);
    });
  },
  async thumbnail(key){if(typeof key!=='string'||!/\.png$/i.test(key))throw localizedError('main.error.chooseTexture');return 'data:image/png;base64,'+(await core.readTexture(project,key)).toString('base64');},
  async reference(key){
    const root=project,version=projectVersion;
    if(!root||!version||typeof key!=='string'||!key.endsWith('.png'))return null;
    const configured=version===compatibleVersion||missingTemplateTab(await core.readResourceTabConfig(root,version)).officialRef;
    const bytes=configured?(await templateImage(root,version,key))?.bytes:
      await official.readClientAsset(await templateGameVersion(root,version),key);
    return bytes?'data:image/png;base64,'+bytes.toString('base64'):null;
  },
  'resource:operate':(ctx,op,key,target,rev)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{await core.operateResource(root,ctx.version,op,key,target,rev);return core.inspect(root);}),
  'resource:graph-search':(ctx,request)=>queryResourceGraph(ctx,request,'search'),
  'resource:graph-expand':(ctx,request)=>queryResourceGraph(ctx,request,'expand'),
  'resource:templateIndex':(ctx,tab)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    if(!tab)return core.templateIndex(root,ctx.version,await templateSource(root,ctx.version));
    const settings=await resourceTabSettings(root,ctx.version);
    const configured=(settings.tabs??settings.defaults).find(item=>item.kind==='template'&&item.id===tab.id);
    const {ready,issues,status,sources,source}=await readTemplateSources(root,ctx.version,tab.sourceIds,settings,configured);
    for(const {source:reader} of ready)if(reader.ref?.sourceId==='mojang-java')void official.prepareLanguages(reader.ref.gameVersion,reader);
    return {...await core.templateIndex(root,ctx.version,source,tab.mode,true),available:ready.length>0,issues,status,sources};
  }),
  'resource:templateSettings':(ctx,validate=true,officialRef)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const settings=await resourceTabSettings(root,ctx.version);
    const {issues,status,sources:sourceDiagnostics}=validate?await readTemplateSources(root,ctx.version,['official',...settings.sources.map(source=>source.id)],settings,{officialRef}):{issues:[]};
    return {...settings,issues,status,sourceDiagnostics};
  }),
  'resource:saveTabs':(ctx,tabs)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.saveResourceTabs(root,ctx.version,tabs)),
  'resource:pickTemplateSource':(ctx,kind,id,selectedRoot)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const settings=await resourceTabSettings(root,ctx.version);
    if(id&&!settings.sources.some(source=>source.id===id))throw localizedError('resource.templateInvalidConfig');
    if(!['directory','archive'].includes(kind))throw localizedError('resource.templateInvalidConfig');
    const existing=settings.sources.find(source=>source.id===id);
    if(selectedRoot!==undefined&&(typeof selectedRoot!=='string'||kind!=='archive'||!existing||existing.kind==='directory'||
      !await resourceDirectories.permits(root,existing)))throw localizedError('resource.templateInvalidConfig');
    const picked=selectedRoot!==undefined?existing.path:
      await choose(t('resource.templateSettings'),kind==='directory',[{name:t('resource.templateArchive'),extensions:['zip','jar']}]);
    if(!picked)return null;
    const type=kind==='directory'?'directory':path.extname(picked).toLowerCase()==='.jar'?'jar':'zip';
    if(kind==='archive'&&!/\.(zip|jar)$/i.test(picked))throw localizedError('resource.templateInvalidConfig');
    const source=type==='directory'?await directorySource(await assertExternalDirectory(root,picked)):await archiveSource(picked,{root:selectedRoot});
    if(!source?.keys.length&&source?.reason!=='select-root')throw localizedError('resource.error.templateEmpty');
    const grant=await resourceDirectories.grant(root,picked,type);
    const record={id:id??settings.sources.find(item=>item.kind===type&&item.path===grant.path)?.id??grant.id,kind:type,name:source.name,path:grant.path,
      ...(type!=='directory'&&!source.reason?{selectedRoot:source.root}:{})};
    if(selectedRoot!==undefined&&source.reason)return {...existing,reason:source.reason,roots:source.roots};
    await withTextureIdentity(ctx.root,ctx.version,()=>core.updateTemplateSources(root,ctx.version,{upsert:[record]}));
    return source.reason?{...record,reason:source.reason,roots:source.roots}:record;
  }),
  'resource:removeTemplateSource':(ctx,id)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.updateTemplateSources(root,ctx.version,{remove:[id]})),
  'resource:prepareOfficialTemplate':(ctx,ref)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    if(ref){
      if(ref.sourceId==='mojang-java')await official.downloadSource(ref);
      else if(ref.sourceId==='Mojang/bedrock-samples')await bedrock.download(ref);
      else if(ref.sourceId!=='netease-configured')throw localizedError('resource.templateInvalidConfig');
      const reader=await cachedOfficialArchive(ref);
      if(!reader||reader.reason)throw localizedError('resource.error.templateUnavailable');
      return;
    }
    if(ctx.version===compatibleVersion)throw localizedError('project.compatibleImport');
    const version=await templateGameVersion(root,ctx.version);
    await official.client(version);await official.prepareTemplateAssets(version);
  }),
  'resource:pickDirectory':async(ctx)=>{
    await withTextureIdentity(ctx?.root,ctx?.version,()=>{});
    const picked=await choose(t('resource.pickSourceDirectory'),true);
    return picked?withTextureIdentity(ctx.root,ctx.version,root=>resourceDirectories.grant(root,picked)):null;
  },
  'resource:directory':(ctx,id,relativeDir)=>withTextureIdentity(ctx?.root,ctx?.version,root=>resourceDirectories.list(root,id,relativeDir)),
  'resource:sourcePreview':(ctx,source,key)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    if(typeof key!=='string')throw localizedError('resource.error.sourcePath');
    const read=await sourceReader(root,ctx.version,source),kind=resourceKind(key);
    const bytes=await read(key,kind==='text'?textLimit:kind==='binary'?0:mediaLimit);
    if(!bytes)throw localizedError('project.error.missingResource',{path:key});
    return withTextureIdentity(ctx.root,ctx.version,()=>({...previewBytes(key,bytes),revision:read.revision?.(key)}));
  }),
  'resource:sourceThumbnails':(ctx,source,keys)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    if(!Array.isArray(keys)||keys.length>24)throw localizedError('main.error.thumbnailLimit');
    const read=await sourceReader(root,ctx.version,source),result=Object.create(null);
    for(const key of new Set(keys)){
      if(typeof key!=='string'||!(/\.png$/i.test(key)))continue;
      result[key]=null;
      try{
        const bytes=await read(key,mediaLimit);
        const thumbnail=bytes&&resizeResourceThumbnail(bytes);
        if(thumbnail)result[key]='data:image/png;base64,'+thumbnail.toString('base64');
      }catch(error){
        if(error.messageKey!=='resource.error.size'&&error.code!=='ENOENT'&&error.code!=='ENOTDIR')throw error;
      }
    }
    return withTextureIdentity(ctx.root,ctx.version,()=>result);
  }),
  'resource:importStatus':(ctx,key,options)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.importSourceState(root,ctx.version,key,options)),
  'resource:selectDirectoryImages':(ctx,mode)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const images=[];
    if(mode==='imageLocal'){
      const picked=await dialog.showOpenDialog(window,{title:t('resource.directoryPickImages'),properties:['openFile','multiSelections'],
        filters:[{name:t('resource.directoryImageFilter'),extensions:directoryImageExtensions}]});
      if(picked.canceled||!picked.filePaths.length)return null;
      if(picked.filePaths.length>core.directoryImageLimit)throw localizedError('resource.directoryImageCountLimit',{count:core.directoryImageLimit});
      let total=0;
      for(const file of picked.filePaths){
        const extension=path.extname(file).slice(1).toLowerCase();
        const name=`${path.parse(file).name}.png`;
        if(!directoryImageExtensions.includes(extension))throw localizedError('resource.directoryImageDecode',{name});
        const original=await readImportFile(file,importLimit);
        let bytes,size;
        try{bytes=await convertDirectoryImage(original,extension);size=core.validateDirectoryImage(bytes);}
        catch{throw localizedError('resource.directoryImageDecode',{name});}
        total+=bytes.length;
        if(total>importLimit)throw localizedError('resource.error.size',{limit:importLimit});
        images.push({name,bytes,width:size.width,height:size.height});
      }
    }else if(mode==='imageClipboard'){
      const image=clipboard.readImage();
      if(image.isEmpty())return null;
      const bytes=nativeDirectoryPng(image),{width,height}=core.validateDirectoryImage(bytes);
      images.push({name:'clipboard.png',bytes,width,height});
    }else throw localizedError('resource.error.type');
    return withTextureIdentity(ctx.root,ctx.version,()=>{
      const id=require('node:crypto').randomUUID();
      if(directoryImageSelections.size>=4)directoryImageSelections.delete(directoryImageSelections.keys().next().value);
      directoryImageSelections.set(id,{root,version:ctx.version,mode,images});
      const thumbnail=mode==='imageClipboard'?resizeResourceThumbnail(images[0].bytes):null;
      return {id,images:images.map(({name,width,height})=>({name,width,height})),
        preview:thumbnail?`data:image/png;base64,${thumbnail.toString('base64')}`:null};
    });
  }),
  'resource:releaseDirectoryDraft':(ctx,planId,selectionId)=>{
    if(directoryRecord(directoryPlans,ctx,planId))directoryPlans.delete(planId);
    if(directoryRecord(directoryImageSelections,ctx,selectionId))directoryImageSelections.delete(selectionId);
  },
  'resource:planDirectory':(ctx,input)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const {operation,folder,name,destination,fileMode,width,height,selectionId}=input??{};
    const draft={operation,folder,name,destination,fileMode,width,height};
    let bytes=null;
    if(draft.operation==='addFile'&&draft.fileMode==='import'){
      const selected=await choose(t('resource.directoryImportFile'),false);
      if(!selected)return null;
      bytes=await readImportFile(selected,importLimit);
      draft.name||=path.basename(selected);
    }else if(operation==='addFile'&&['imageLocal','imageClipboard'].includes(fileMode)){
      const selected=directoryRecord(directoryImageSelections,ctx,selectionId);
      if(!selected||selected.mode!==fileMode)throw localizedError('resource.directoryImageSelectionRequired');
      draft.imageNames=selected.images.map(image=>selected.images.length===1&&name?name:image.name);
      bytes=selected.images.map(image=>image.bytes);
    }
    const plan=await withTextureIdentity(ctx.root,ctx.version,()=>core.planDirectory(root,ctx.version,draft));
    const id=require('node:crypto').randomUUID();
    if(directoryPlans.size>=8)directoryPlans.delete(directoryPlans.keys().next().value);
    directoryPlans.set(id,{root,version:ctx.version,draft,signature:plan.signature,bytes});
    return {...plan,id,input:draft};
  }),
  'resource:applyDirectory':(ctx,id,decision)=>withTextureIdentity(ctx?.root,ctx?.version,root=>{
    const plan=directoryPlans.get(id);
    if(!plan||plan.root!==root||plan.version!==ctx.version)throw localizedError('project.contextChanged');
    directoryPlans.delete(id);
    return core.applyDirectory(root,ctx.version,plan.draft,plan.signature,decision,plan.bytes);
  }),
  'resource:importSource':(ctx,source,key,targetKey,options)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    if(typeof key!=='string'||typeof targetKey!=='string')throw localizedError('resource.error.sourcePath');
    const selected=source?.kind==='template'&&!source.id?await templateSource(root,ctx.version):null;
    const sourceId=source?.id??selected?.sourceIds?.[key];
    const record=source?.kind==='external'?(await resourceDirectories.entries(root)).find(item=>item.id===sourceId):
      sourceId&&sourceId!=='official'?(await resourceTabSettings(root,ctx.version)).sources.find(item=>item.id===sourceId):null;
    const sourceDirectory=record?.kind==='directory'?await assertExternalDirectory(root,record.path):undefined;
    const read=selected?selected.read:await sourceReader(root,ctx.version,source);
    const copySidecar=/\.png$/i.test(key)&&/\.png$/i.test(targetKey);
    const {bytes,sidecar}=selected?.readWithSidecar&&copySidecar?await selected.readWithSidecar(key,importLimit):{
      bytes:await read(key,importLimit),sidecar:copySidecar?await read(key+'.mcmeta',textLimit,true):null};
    if(!bytes)throw localizedError('project.error.missingResource',{path:key});
    return withTextureIdentity(ctx.root,ctx.version,()=>core.importSourceResource(root,ctx.version,targetKey,bytes,/\.png$/i.test(targetKey)?sidecar:null,{...options,sourceDirectory}));
  }),
  'resource:readText':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.readText(root,ctx.version,key)),
  'resource:sidecarImage':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.sidecarImage(root,ctx.version,key,asset=>templateImage(root,ctx.version,asset))),
  'resource:validateText':(ctx,key,text)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.validateResourceDraft(root,ctx.version,key,text)),
  'version:rules':()=>({...require('./version-rules.cjs').listVersionProfiles(),convertible}),
  'resource:thumbnails':(ctx,keys,expected)=>withTextureIdentity(ctx?.root,ctx?.version,root=>{
    if(!Array.isArray(keys)||keys.length>32)throw localizedError('main.error.thumbnailLimit');
    return core.readThumbnails(root,ctx.version,keys,resizeResourceThumbnail,expected);
  }),
  'resource:createTemplate':(ctx,kind,targetKey)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.createResourceTemplate(root,ctx.version,kind,targetKey)),
  'pack:getInfo':ctx=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.readPackInfo(root,ctx.version)),
  'pack:listInfoSources':ctx=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const local=await core.packInfoSourceVersions(root);
    const entries=(await projects()).filter(entry=>path.relative(root,entry.root)!=='');
    const other=await Promise.all(entries.map(async entry=>{
      try{return {...await core.packInfoSourceVersions(entry.root),root:entry.root};}catch{return null;}
    }));
    return [{...local,root,versions:local.versions.filter(version=>version!==ctx.version)},...other.filter(Boolean)];
  }),
  'pack:previewInfoSource':(ctx,sourceRoot,version)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const source=sourceRoot===root?root:(await projects()).find(entry=>entry.root===sourceRoot)?.root;
    if(!source)throw localizedError('main.error.unregistered');
    return core.previewPackInfoSource(source,version);
  }),
  'pack:pickInfoSource':(ctx,kind)=>withTextureIdentity(ctx?.root,ctx?.version,async()=>{
    if(kind!=='zip'&&kind!=='folder')throw localizedError('resource.error.type');
    const result=await dialog.showOpenDialog(window,{
      title:t('packInfo.copyFromSource'),properties:[kind==='zip'?'openFile':'openDirectory'],
      ...(kind==='zip'?{filters:[{name:'ZIP',extensions:['zip']}]}:{})
    });
    const selected=result.filePaths[0];
    return result.canceled||!selected?null:core.previewExternalPackInfo(selected,kind);
  }),
  'pack:saveInfo':(ctx,payload,expectedRev,expectedManifest)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const result=await core.savePackInfo(root,ctx.version,payload,expectedRev,expectedManifest??null);
    if(payload?.name){
      try{
        const key=path.resolve(root).toLowerCase();
        await updateProjects(entries=>entries.map(item=>path.resolve(item.root).toLowerCase()===key?{...item,name:result.view.name}:item));
      }catch{return {...result,recentProjectsWarning:true};}
    }
    return result;
  }),
  'pack:getCover':(ctx,revision)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.readPackCover(root,ctx.version,revision)),
  'pack:saveCover':(ctx,dataUrl,resizeTo)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.savePackCover(root,ctx.version,dataUrl,resizeTo)),
  'pack:pickCover':async(ctx,resizeTo)=>{
    const picked=await dialog.showOpenDialog(window,{title:t('openProject'),properties:['openFile'],filters:[{name:'PNG',extensions:['png']}]});
    if(picked.canceled||!picked.filePaths[0])return null;
    const bytes=await readImportFile(picked.filePaths[0],16*1024*1024);
    return withTextureIdentity(ctx?.root,ctx?.version,root=>core.savePackCover(root,ctx.version,bytes,resizeTo));
  },
  'pack:deleteCover':ctx=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.deletePackCover(root,ctx.version)),
  'mcLang:status':(version,lang)=>getMcLang().status(version,lang),
  'mcLang:update':(version,lang,confirm)=>getMcLang().update(version,lang,confirm===true),
  'mcLang:readTemplate':(version,lang)=>getMcLang().readTemplate(version,lang),
  'mcLang:open':(ctx,namespace,lang)=>withTextureIdentity(ctx?.root,ctx?.version,async(root,manifest)=>getMcLang().open(await languageProject(root,manifest),namespace,lang)),
  'mcLang:saveOverrides':(ctx,namespace,lang,changes,templateRev,resourceRev,sharedRev,options)=>withTextureIdentity(ctx?.root,ctx?.version,async(root,manifest)=>getMcLang().saveOverrides(await languageProject(root,manifest),namespace,lang,changes,templateRev,resourceRev,sharedRev,options)),
  'mcLang:exportFull':(ctx,namespace,lang,options)=>withTextureIdentity(ctx?.root,ctx?.version,async(root,manifest)=>{
    const context=await languageProject(root,manifest);
    const {data,format:extension}=await getMcLang().exportFullFile(context,namespace,lang,options);
    const result=await dialog.showSaveDialog(window,{title:t('mcLang.export'),defaultPath:lang+'.'+extension});if(result.canceled||!result.filePath)return false;
    await fs.writeFile(result.filePath,data,{flag:'wx'});return true;
  }),
  'resource:writeText':(ctx,key,text,rev,options)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.writeText(root,ctx.version,key,text,rev,options)),
  'resource:readAudio':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.readAudio(root,ctx.version,key)),
  'resource:locate':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.locateResource(root,ctx.version,key)),
  'resource:preview':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{if(typeof key!=='string'||!/\.png$/i.test(key))throw localizedError('resource.error.type');const file=await core.locateResource(root,ctx.version,key);if((await fs.stat(file)).size>16*1024*1024)return null;return 'data:image/png;base64,'+(await fs.readFile(file)).toString('base64');}),
  'resource:original':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>'data:image/png;base64,'+(await core.readOriginalTexture(root,ctx.version,key)).toString('base64')),
  async createFromReference(key,identity,version){return withTextureIdentity(identity,version,async root=>{
    const created=await core.createFromReference(root,version,key,official.readClientAsset);
    return created?core.inspect(root):null;
  });},
  async referencePath(key){if(!projectVersion||typeof key!=='string'||!key.endsWith('.png'))return null;const file=await official.extractedAssetPath(projectVersion,key);return file?pathToFileURL(file).href:null;},
  async referencePaths(keys){if(!Array.isArray(keys)||keys.length>512)throw localizedError('main.error.thumbnailLimit');return Object.fromEntries(await Promise.all([...new Set(keys)].map(async key=>[key,await actions.referencePath(key)])));},
  async openTexture(key){const file=await core.locateTexture(project,key);const err=await require('electron').shell.openPath(file);if(err)throw new Error(err);return file;},
  async revealTexture(key){const file=await core.locateTexture(project,key);require('electron').shell.showItemInFolder(file);return file;},
  async revealPath(target){const err=await require('electron').shell.openPath(target);if(err)throw new Error(err);return target;},
  async removeRecord(root){const key=path.resolve(root).toLowerCase();await updateProjects(entries=>entries.filter(item=>path.resolve(item.root).toLowerCase()!==key));return projects();},
  async dropSource(filePath){const stat=await fs.stat(filePath);const kind=stat.isDirectory()?'folder':filePath.toLowerCase().endsWith('.zip')?'zip':null;if(!kind)throw localizedError('main.error.unsupportedDrop');const data=await core.sourceInfo(filePath,kind);source={path:filePath,kind};return {path:filePath,format:data.format,keys:data.keys,rawDescription:data.description,count:data.keys.length,description:typeof data.description==='string'?data.description:JSON.stringify(data.description),referenceVersion:sourceReferenceVersion(filePath)};},
  async diagnose(){return core.diagnose(project);},
  async saveTexture(key,dataUrl,identity,version){const write=async(root,expectedVersion)=>{const match=/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl||''));if(!match)throw localizedError('main.error.pngData');await core.saveTexture(root,key,Buffer.from(match[1],'base64'),expectedVersion);return core.inspect(root);};if(identity!==undefined)return withTextureIdentity(identity,version,root=>write(root,version));if(!project)throw localizedError('main.error.noProject');return write(project);},
  async renameTexture(key,name){return textureOperation('rename',key,{name});},
  async moveTexture(key,namespace,directory){return textureOperation('move',key,{namespace,directory});},
  async duplicateTexture(key,reservedPaths,ctx){
    return withTextureIdentity(ctx?.root,ctx?.version,async root=>{
      const result=await core.operateTexture(root,key,'copy',{version:ctx.version,reservedPaths});
      return {...result,view:await core.inspect(root)};
    });
  },
  async deleteTexture(key){return textureOperation('delete',key);},
  async readTextureMeta(key){if(!project)return null;try{const file=await core.locateTexture(project,key);return await fs.readFile(file+'.mcmeta','utf8');}catch{return null;}},
  async saveTextureMeta(key,metaText){if(!project)throw localizedError('main.error.noProject');return writeTextureMeta(project,key,metaText==null?null:String(metaText));},
  finishClose(approved){
    if(!closeRequested||!closeListenerReady)return;
    closeRequested=false;
    if(approved===true){allowClose=true;window?.close();}
  },
  async export(ids){
    const root=project,view=await core.inspect(root);
    const selected=ids===undefined?[view.version]:[...new Set(ids)];
    if(!selected.length||selected.some(id=>!view.versionIds.includes(id)))throw localizedError('project.error.unownedVersion');
    const outDir=view.legacy?'':await core.resolveDir(root,'output');
    const paths=[];
    for(const id of selected){
      const ref=view.variantRefs?.find(variant=>variant.variantId===id);
      const extension=ref?.edition==='bedrock'?'mcpack':'zip';
      const name=`${path.basename(root)}${view.legacy?'':`-${id}`}.${extension}`;
      const saved=await dialog.showSaveDialog(window,{title:t('project.exportAction'),
        defaultPath:view.legacy?name:path.join(root,outDir,name),filters:[{name:t('main.dialog.packFilter'),extensions:[extension]}]});
      if(!saved.canceled)paths.push(await core.exportZip(root,saved.filePath,id));
    }
    return ids===undefined?paths[0]??null:paths;
  },
  copy(displayed){clipboard.writeText(String(displayed));},
  readClipboardPng(){const image=clipboard.readImage();return image.isEmpty()?null:image.toDataURL();},
  writeClipboardPng(dataUrl){
    if(typeof dataUrl!=='string'||!dataUrl.startsWith('data:image/png;base64,')||dataUrl.length>32*1024*1024)throw localizedError('main.error.pngClipboard');
    const image=nativeImage.createFromDataURL(dataUrl);
    if(image.isEmpty())throw localizedError('main.error.readClipboard');
    clipboard.writeImage(image);return true;
  },
};
async function unchanged(root,version){if(project!==root||(await core.inspect(root)).version!==version)throw localizedError('main.error.contextRetry');}
ipcMain.on('before-close-ready',event=>{
  if(!window||window.isDestroyed()||rendererUnavailable||!event.senderFrame||event.senderFrame!==window.webContents.mainFrame||closeListenerReady)return;
  closeListenerReady=true;
  if(closeRequested)window.webContents.send('before-close');
});
ipcMain.on('business-confirm-ready',event=>{
  if(window&&!window.isDestroyed()&&!rendererUnavailable&&event.senderFrame&&event.senderFrame===window.webContents.mainFrame)confirmationReady=true;
});
ipcMain.on('business-confirm-result',(event,result)=>{
  if(!window||window.isDestroyed()||!event.senderFrame||event.senderFrame!==window.webContents.mainFrame||
    !Number.isSafeInteger(result?.requestId)||typeof result.confirmed!=='boolean')return;
  const pending=pendingConfirmations.get(result.requestId);
  if(pending?.owner!==window)return;
  pendingConfirmations.delete(result.requestId);
  pending.resolve(result.confirmed);
});
ipcMain.handle('workbench',async(event,action,...args)=>{
  if(event.senderFrame!==window?.webContents.mainFrame||!Object.hasOwn(actions,action))throw localizedError('main.error.invalidAction');
  try{return {ok:true,value:await actions[action](...args)};}catch(error){const failure=error.diagnostic||{step:action,path:project||location||'',code:error.code||"VALIDATION",message:error.message};lastError=t('main.diagnostic',{time:new Date().toISOString(),step:failure.step,path:failure.path,code:failure.code,message:failure.message});return {ok:false,error:lastError,message:failure.message,code:failure.code,messageKey:error.messageKey,vars:error.vars};}
});
let modelService;
const modelAuthorization=require('./models/model-project.cjs').createModelIpcAuthorization((root,version)=>
  withTextureIdentity(root,version,()=>{}));
let cemProvider;
function getCemProvider(){
  return cemProvider??=require('./models/cem-provider.cjs').createCemProvider(path.join(app.getPath('userData'),'cem-templates'));
}
function getModelService(){
  return modelService??=require('./models/index.cjs').createModelService({
    userData:app.getPath('userData'),
    applyProjectNotesChange,
    readArchiveLanguages:async reader=>{
      if(reader.ref.edition!=='java')return;
      if(reader.ref.sourceId==='mojang-java')await official.prepareLanguages(reader.ref.gameVersion,reader);
      return graphLanguages(reader.ref.gameVersion,[]);
    },
    readArchiveSource:async(ref,root)=>{
      if(['netease-configured','Mojang/bedrock-samples','mojang-java'].includes(ref?.sourceId))return cachedOfficialArchive(ref,root);
      if(ref?.sourceId==='cem-template-loader'&&ref.edition==='java'&&ref.distribution==='cem')return getCemProvider().reader(ref);
      if(!sourceFiles.has(ref?.sourceId))return null;
      const reader=await archiveSource(ref.sourceId,{edition:ref.edition,gameVersion:ref.gameVersion,root});
      return !reader.reason&&sameSource(ref,reader.ref)?reader:null;
    },
    readCreator:(root,version)=>withTextureIdentity(root,version,identity=>core.readCreator(identity,version)),
    readPresetTexture:async(key,presetId)=>{
      const root=project,version=projectVersion;
      const keys=[key];
      if(presetId==='player_wide'&&key.endsWith('/steve.png'))keys.push('assets/minecraft/textures/entity/steve.png');
      if(presetId==='player_slim'&&key.endsWith('/alex.png'))keys.push('assets/minecraft/textures/entity/alex.png');
      const readArchive=async archive=>{
        for(const candidate of keys){
          const bytes=await archive?.read(candidate,mediaLimit);
          if(bytes)return bytes;
        }
        return null;
      };
      if(root&&version){
        for(const candidate of keys){
          try{
            const file=await core.locateResource(root,version,candidate);
            if((await fs.stat(file)).size<=mediaLimit)return await fs.readFile(file);
          }catch(error){
            if(error.messageKey!=='project.error.missingResource'&&error.code!=='ENOENT')throw error;
          }
        }
        const local=await readArchive(await localTemplateArchive(root,version));
        if(local)return local;
      }
      const {local}=await official.status();
      const cached=local.filter(item=>item.status==='verified').map(item=>item.id)
        .sort((left,right)=>right.localeCompare(left,undefined,{numeric:true}));
      for(const id of new Set([...(cached.includes(version)?[version]:[]),...cached])){
        const archive=await archiveSource(path.join(cachePath(app.getPath('userData')),id+'.jar'));
        const bytes=await readArchive(archive);
        if(bytes)return bytes;
      }
      return null;
    },
    readPack:(root,version,key,source,primary)=>withTextureIdentity(root,version,async identity=>{
      const limit=/\.bbmodel$/i.test(key)?importLimit:/\.png$/i.test(key)?mediaLimit:textLimit;
      if(source&&source!=='pack'&&source!=='project'){
        const read=await sourceReader(identity,version,modelResourceSource(source));
        const selected=await read(key,limit,true);
        if(primary||selected||source.startsWith('bedrock:'))return selected;
      }
      try{
        const file=await core.locateResource(identity,version,key);
        if((await fs.stat(file)).size>limit)return null;
        return fs.readFile(file);
      }catch(error){
        if(error.messageKey!=='project.error.missingResource'&&error.code!=='ENOENT')throw error;
      }
      const template=await templateSource(identity,version);
      return template&&templateKey(key)?template.read(key,limit):null;
    }),
    readPackNotesIdentity:(root,version,key,source)=>withTextureIdentity(root,version,async(identity,manifest)=>{
      const read=source&&source!=='pack'&&source!=='project'?
        await sourceReader(identity,version,modelResourceSource(source)):null;
      return {projectId:manifest.projectId,sourceRevision:read?.revision?.(key)??'workspace'};
    }),
    writePackBatch:(root,version,batch,finish)=>withTextureIdentity(root,version,identity=>core.writeCreatorModelBatch(identity,version,batch,finish)),
    pickDirectory:async()=>{
      const result=await dialog.showOpenDialog(window,{properties:['openDirectory']});
      return result.canceled?null:modelAuthorization.grant(result.filePaths[0],true);
    },
    pickFile:async kind=>{
      const result=await dialog.showOpenDialog(window,{properties:['openFile'],filters:[
        kind==='png'?{name:'PNG',extensions:['png']}:{name:'JSON / Blockbench / OptiFine',extensions:['json','bbmodel','jem','jpm']},
      ]});
      return result.canceled?null:kind==='model'?modelAuthorization.grant(result.filePaths[0],false):result.filePaths[0];
    },
    pickSave:async(mode,format,name)=>{
      if(mode==='project'){
        const result=await dialog.showOpenDialog(window,{properties:['openDirectory','createDirectory']});
        return result.canceled?null:modelAuthorization.grant(result.filePaths[0],true);
      }
      const suffix=format==='java'?'.json':format==='bbmodel'?'.bbmodel':'.geo.json';
      const result=await dialog.showSaveDialog(window,{defaultPath:`${path.basename(name)}${suffix}`,filters:[
        format==='bbmodel'?{name:'Blockbench',extensions:['bbmodel']}:{name:'JSON',extensions:['json']},
      ]});
      return result.canceled?null:result.filePath;
    },
  });
}
ipcMain.handle('workbench:models',(event,action,request)=>{
  if(!window||window.isDestroyed()||!event.senderFrame||event.senderFrame!==window.webContents.mainFrame){
    return {ok:false,code:'invalidAction',messageKey:'model.error.invalidAction'};
  }
  return modelAuthorization.invoke(getModelService(),action,request);
});
ipcMain.handle('local-texture-drop',async(event,file)=>{
  if(event.senderFrame!==window?.webContents.mainFrame)throw localizedError('main.error.invalidAction');
  return readLocalTexture(await localTextures.authorize(file));
});
  window.once('ready-to-show',()=>{bootLog('ready-to-show');if(silentTest)window.showInactive();else{window.show();window.focus();}});
  window.webContents.once('did-finish-load',()=>{bootLog('did-finish-load');if(!silentTest&&window&&!window.isVisible()){window.show();window.focus();}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.webContents.on('did-start-navigation',details=>{
    if(!details.isMainFrame||details.isSameDocument)return;
    standaloneSources.clear();
    confirmationReady=false;
    cancelConfirmations(window);
    closeListenerReady=false;
    rendererUnavailable=false;
  });
  function rendererGone(){
    confirmationReady=false;
    cancelConfirmations(window);
    closeListenerReady=false;
    rendererUnavailable=true;
    if(closeRequested&&!window.isDestroyed())window.close();
  }
  window.webContents.on('render-process-gone',rendererGone);
  function requestClose(event){
    cancelConfirmations(window);
    if(allowClose||skipCloseGuard||rendererUnavailable||window.isDestroyed()||window.webContents.isDestroyed())return;
    event.preventDefault();
    if(closeRequested)return;
    closeRequested=true;
    if(!silentTest)focusMainWindow(window);
    if(closeListenerReady)window.webContents.send('before-close');
  }
  window.on('close',requestClose);
  window.on('closed',()=>{
    confirmationReady=false;cancelConfirmations(window);releaseProject();
    clearTimeout(stage4RuleReloadTimer);clearTimeout(stage4RuleRetryTimer);
    stage4RuleWatcher?.close();
    workbenches.delete(window);
    if(activeWindow===window)activeWindow=workbenches.values().next().value;
    trayTipListener?.();
    bootLog('window-closed');
  });
  window.loadFile(path.join(__dirname,'ui/index.html')).catch(error=>{bootLog('loadFile-err: '+error.message);rendererGone();if(!window.isDestroyed())dialog.showErrorBox(t('main.dialog.startupFailure'),error.message);});
}
if(!silentTest){
  app.on('second-instance',()=>{bootLog('second-instance-focus');focusMainWindow();});
}
process.on('uncaughtException',err=>{bootLog('uncaughtException: '+(err&&err.stack||err));});
app.whenReady().then(async()=>{
  Menu.setApplicationMenu(null);
  bootLog('app-ready');
  await refreshLocale().catch(error=>bootLog('locale-init-err: '+error.message));
  createWorkbenchWindow(initialPath);
});
app.on('window-all-closed',()=>{destroyTray();app.quit();});

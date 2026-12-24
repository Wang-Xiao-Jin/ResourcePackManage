type ResourceEntry={key:string;namespace?:string|null;category?:string;overlay?:string|null;icon?:string;kind:'texture'|'text'|'audio'|'binary';size:number;revision:string;capabilities:Record<string,boolean>};
type OverlaySpec={directory:string;formats?:unknown;min_format?:unknown;max_format?:unknown};
type VariantLabelRef={variantId:string;edition:'java'|'bedrock';targetGameVersion:string;distribution?:string;sources?:ModelArchiveSourceRef[]};
type PackView={root:string;projectId?:string;name:string;author?:string;hasCover?:boolean;overlays?:OverlaySpec[];version:string;versionIds:string[];edition?:'java'|'bedrock';distribution?:string;variantRefs?:VariantLabelRef[];legacy:boolean;scope:string;present:string[];missing:string[];template:boolean;namespaces?:string[];folders?:string[];directories?:string[];entries:ResourceEntry[]};
type SourceView={path:string;count:number;format:number|number[];description:string;rawDescription?:unknown;referenceVersion?:string};
type VersionFeatures={major:number;minor:number;lowercasePaths:boolean;flattenedTextures:boolean;langFormat:'json'|'lang';legacyMixedCaseLang:boolean;jsonTextDescription:boolean;hexTextColors:boolean;packFilter:boolean;atlases:boolean;packOverlays:boolean;guiSprites:boolean;postEffect:boolean;clientItemsAndEquipment:boolean;shadowColorComponent:boolean;majorMinorFormat:boolean};
type PackInfoData={name:string;author:string;version:string;legacy:boolean;packMetaRev:string|null;manifestFields:{name:string;author:string|null};packMeta:Record<string,any>;versionFeatures:VersionFeatures};
type PackCoverData={status:'ready';revision:string;dataUrl:string;width:number;height:number;size:number;origin:string}|
  {status:'error';revision?:string;entry:'file'|'directory'|'other'|'unknown';message:string}|{status:'missing'}|{status:'unchanged';revision:string};
interface Window {studio:Record<string,(...args:unknown[])=>Promise<{ok:boolean;value:unknown;error?:string;message?:string}>> & {
  filePath?:(file:File)=>string;
  openDroppedTexture?:(file:File)=>Promise<LocalTexture>|null;
  onBeforeClose?:(callback:()=>Promise<void>)=>void;
  onRulePluginsChanged?:(callback:(result:RuleEditor.Reload)=>void)=>void;
  onLanguageChanged?:(callback:(result:{version:string;lang:string})=>void)=>void;
  onSourceCatalogChunk?:(callback:(chunk:{requestId:string;edition:'java'|'bedrock'|'netease';done:boolean;loaded:number;total:number;offline:boolean;versions:unknown[]})=>void)=>void;
  onBusinessConfirm?:(callback:(options:{title:string;message:string;confirmLabel:string;danger:boolean})=>Promise<boolean>,cancel:()=>void)=>void;
}}
(() => {
const element=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const field=(id:string)=>element<HTMLInputElement>(id);
let noticeTimer=0;const journal:string[]=[];
type UiText=string|(()=>string);
const liveText=new Map<string,()=>string>();
const resolveText=(value:UiText)=>typeof value==='string'?value:value();
function record(message:string){journal.unshift(`${new Date().toLocaleTimeString()}　${message}`);if(journal.length>200)journal.pop();}
const text=(id:string,value:UiText,progress=false)=>{const node=document.getElementById(id);if(!node)return;const label=resolveText(value);node.textContent=label;if(typeof value==='function')liveText.set(id,value);else liveText.delete(id);if(id==='notice'){clearTimeout(noticeTimer);node.classList.toggle('progress',progress);if(label&&!progress){record(label);noticeTimer=window.setTimeout(()=>text(id,''),4500);}}};
const operationNames:Record<string,string>={open:'openProject',reopen:'openProject',create:'project.createAction',download:'project.downloadAction',convert:'project.convertAction',export:'project.exportAction',template:'project.indexTemplate',officialTemplate:'getTemplate',scope:'project.saveScopeAction'};
class WorkbenchError extends Error{
  constructor(message:string,readonly diagnostic:string){super(message);}
}
async function request<T>(action:string,...args:unknown[]):Promise<T>{const key=operationNames[action];if(key)text('notice',()=>t('status.operationRunning',{action:t(key)}),true);const result=await window.studio[action](...args);if(!result.ok)throw new WorkbenchError(result.message||result.error||action,result.error||result.message||action);if(key&&result.value!==null)record(t('status.operationCompleted',{action:t(key)}));return result.value as T;}
let current:PackView|null=null, importing=false, busy=false;
element('open-pack-conversion').onclick=()=>ConversionWizard.openPack(current);
element('open-model-conversion').onclick=()=>ConversionWizard.openModel();
element('open-rule-editor').onclick=()=>RuleEditor.open();
for(const close of Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-stage4-close]'))){
  close.onclick=()=>close.closest('dialog')?.close();
}
let businessConfirmations=new AbortController();
window.studio?.onBusinessConfirm?.(
  options=>EditorCore.confirmChoice({...options,signal:businessConfirmations.signal}),
  ()=>{businessConfirmations.abort();businessConfirmations=new AbortController();}
);
window.studio?.onBeforeClose?.(async()=>{
  let approved=false;
  try{approved=!busy&&await confirmDocumentClose({key:'dialog.unsaved.quit'});}
  finally{await request('finishClose',approved);}
});
const thumbCache=new Map<string,string>();
const thumbnailLimit=600,thumbnailBatchSize=24;
const thumbnailIndex=new WeakMap<PackView,Map<string,string>>();
type ThumbnailJob={id:string;key:string;revision:string;background:boolean;promise:Promise<string>;resolve:(url:string)=>void;reject:(error:unknown)=>void};
const thumbInflight=new Map<string,ThumbnailJob>(),batchPending=new Map<string,ThumbnailJob>();
let batchQueueTimer=0,thumbnailBatchActive=false;
let prewarmToken=0;
function cacheKeyFor(view:PackView|null,key:string):string|undefined{
  const revision=view&&thumbnailIndex.get(view)?.get(key);
  if(view&&revision)return JSON.stringify([view.root,view.version,key,revision]);
}
function getCachedThumb(key:string,view:PackView|null=current):string|undefined{
  const id=cacheKeyFor(view,key);
  if(!id)return;
  const url=thumbCache.get(id);
  if(url){thumbCache.delete(id);thumbCache.set(id,url);}
  return url;
}
function invalidateThumb(key:string,view:Pick<PackView,'root'|'version'>|null=current):void{
  if(current?.root!==view?.root||current?.version!==view?.version)return;
  const id=cacheKeyFor(current,key);
  if(id)thumbCache.delete(id);
}
function scheduleThumbnailBatch():void{
  if(!thumbnailBatchActive&&!batchQueueTimer&&batchPending.size)batchQueueTimer=window.setTimeout(()=>void flushBatchThumbnails(),12);
}
async function flushBatchThumbnails():Promise<void>{
  batchQueueTimer=0;
  const view=current,visible:ThumbnailJob[]=[],background:ThumbnailJob[]=[];
  for(const job of batchPending.values()){
    if(cacheKeyFor(view,job.key)!==job.id){
      batchPending.delete(job.id);
      job.reject(new Error(t('project.contextChanged')));
    }else (job.background?background:visible).push(job);
  }
  const jobs=visible.concat(background).slice(0,thumbnailBatchSize);
  if(!view||!jobs.length)return;
  for(const job of jobs)batchPending.delete(job.id);
  thumbnailBatchActive=true;
  try{
    const expected=Object.fromEntries(jobs.map(job=>[job.key,job.revision]));
    const urls=await request<Record<string,string|null>>('resource:thumbnails',{root:view.root,version:view.version},jobs.map(job=>job.key),expected);
    for(const job of jobs){
      const url=cacheKeyFor(current,job.key)===job.id?urls[job.key]:null;
      if(!url){job.reject(new Error('empty'));continue;}
      thumbCache.set(job.id,url);
      if(thumbCache.size>thumbnailLimit){
        const oldest=thumbCache.keys().next().value;
        if(oldest)thumbCache.delete(oldest);
      }
      job.resolve(url);
    }
  }catch(error){
    for(const job of jobs)job.reject(error);
  }finally{
    thumbnailBatchActive=false;
    scheduleThumbnailBatch();
  }
}
function loadThumbnail(key:string,view:PackView|null=current,background=false):Promise<string>{
  const id=cacheKeyFor(view,key),revision=view&&thumbnailIndex.get(view)?.get(key);
  if(!id||!revision||cacheKeyFor(current,key)!==id)return Promise.reject(new Error('empty'));
  const hit=getCachedThumb(key,view);
  if(hit)return Promise.resolve(hit);
  const pending=thumbInflight.get(id);
  if(pending){
    if(!background)pending.background=false;
    return pending.promise;
  }
  let resolve!:(url:string)=>void,reject!:(error:unknown)=>void;
  const promise=new Promise<string>((accept,fail)=>{resolve=accept;reject=fail;}).finally(()=>{thumbInflight.delete(id);});
  const job={id,key,revision,background,promise,resolve,reject};
  thumbInflight.set(id,job);
  batchPending.set(id,job);
  scheduleThumbnailBatch();
  return promise;
}
function updateBgCacheIndicator(done:number,total:number,active:boolean):void{
  const pill=document.getElementById('bg-cache-pill');
  if(!pill)return;
  if(!active||total<=0){
    pill.hidden=true;
    return;
  }
  pill.hidden=false;
  pill.textContent=t('status.bgPrewarming',{done,total});
}
function startSilentPrewarm(view:PackView):void{
  const token=++prewarmToken;
  const pngKeys=[...(thumbnailIndex.get(view)?.keys()||[])].slice(0,thumbnailLimit);
  const uncached=pngKeys.filter(k=>!getCachedThumb(k,view));
  if(!uncached.length){updateBgCacheIndicator(0,0,false);return;}
  let cursor=0;
  const total=pngKeys.length;
  let doneCount=total-uncached.length;
  const step=async()=>{
    if(token!==prewarmToken||current!==view)return;
    const slice=uncached.slice(cursor,cursor+thumbnailBatchSize);
    cursor+=slice.length;
    if(!slice.length){
      updateBgCacheIndicator(0,0,false);
      return;
    }
    updateBgCacheIndicator(doneCount,total,true);
    await Promise.allSettled(slice.map(key=>loadThumbnail(key,view,true)));
    if(token!==prewarmToken)return;
    doneCount+=slice.length;
    updateBgCacheIndicator(doneCount,total,cursor<uncached.length);
    if(cursor<uncached.length)window.setTimeout(()=>void step(),45);
  };
  window.setTimeout(()=>void step(),120);
}
let currentScreenId='landing';
const workspaceModes={manage:{view:'manage-view',title:'textures',project:false},draw:{view:'draw-workbench',title:'nav.draw',project:false},
  tools:{view:'tools-view',title:'nav.tools',project:false},'format-code':{view:'format-code-view',title:'formatCode.title',project:false},
  'mc-lang':{view:'mc-lang-view',title:'mcLang.title',project:true},'pack-info':{view:'pack-info-view',title:'packInfo.nav',project:true}};
let currentWorkspaceMode:keyof typeof workspaceModes='manage';
function syncStatusHint():void{
  const hintEl=document.getElementById('status-hint');
  if(!hintEl)return;
  let key='status.homeReady';
  if(currentScreenId==='library'){
    if(currentWorkspaceMode==='draw')key='status.editorReady';
    else if(currentWorkspaceMode==='mc-lang')key='status.langReady';
    else if(currentWorkspaceMode==='tools')key='status.toolsReady';
    else if(currentWorkspaceMode==='pack-info')key='status.packInfoReady';
    else if(currentWorkspaceMode==='format-code')key='status.formatCodeReady';
    else key='status.manageReady';
  }
  hintEl.dataset.i18n=key;
  hintEl.textContent=t(key);
}
type Catalog={ids:string[];projectIds:string[];latest:string;offline:boolean;convertible:string[]};
let choices:string[]=[];
type ReleaseProfile={id:string;format:number|number[];features:VersionFeatures};
let builtInVersions:ReleaseProfile[]=[];
const theme=element<HTMLButtonElement>('theme'),menu=element('theme-menu'),systemTheme=matchMedia('(prefers-color-scheme: dark)');
const themeKeys:Record<string,string>={system:'themeSystem',light:'themeLight',dark:'themeDark'};
const themes:Record<string,string>={system:'system',light:'light',dark:'dark'};
const themeName=(id:string)=>themeKeys[id]?t(themeKeys[id]):themes[id]||id;
let themeDefs:Record<string,{base:'light'|'dark';tokens:Record<string,string>}>={};
let appliedThemeKeys:string[]=[];
theme.value=localStorage.getItem('theme')||'system';
function closeTheme(){menu.hidden=true;theme.setAttribute('aria-expanded','false');}
function applyTheme(){
  const chosen=themes[theme.value]?theme.value:'system';
  theme.value=chosen;
  const resolvedId=chosen==='system'?(systemTheme.matches?'dark':'light'):chosen;
  const def=themeDefs[resolvedId];
  const base=def?def.base:(resolvedId==='dark'?'dark':'light');
  document.documentElement.dataset.theme=base;
  document.documentElement.dataset.themeId=resolvedId;
  for(const k of appliedThemeKeys)document.documentElement.style.removeProperty(k);
  appliedThemeKeys=[];
  if(def?.tokens){
    for(const [k,v] of Object.entries(def.tokens)){
      document.documentElement.style.setProperty(k,v);
      appliedThemeKeys.push(k);
    }
  }
  theme.textContent=themeName(chosen)+' ▾';
  menu.replaceChildren(...Object.keys(themes).map(key=>option(themeName(key),key===chosen,()=>{theme.value=key;localStorage.setItem('theme',key);applyTheme();closeTheme();theme.focus();})));
  window.creatorWorkspace?.syncTheme();
}
theme.onclick=()=>{if(!menu.hidden){closeTheme();return;}menu.hidden=false;theme.setAttribute('aria-expanded','true');menu.querySelector<HTMLElement>('[aria-pressed=true]')?.focus();};menu.onkeydown=event=>{const button=event.target as HTMLElement;if(event.key==='Escape'){closeTheme();theme.focus();}if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();((event.key==='ArrowDown'?button.nextElementSibling:button.previousElementSibling) as HTMLElement|null)?.focus();}};document.addEventListener('pointerdown',event=>{if(!theme.parentElement?.contains(event.target as Node))closeTheme();});theme.parentElement?.addEventListener('focusout',event=>{if(event.relatedTarget&&!theme.parentElement?.contains(event.relatedTarget as Node))closeTheme();});systemTheme.addEventListener('change',applyTheme);applyTheme();
type Entry={name:string;root:string;version:string;versions?:number;time:number};let entries:Entry[]=[],all=false;
function drawEntries(){
  const list=element('entries');element('all').setAttribute('aria-pressed',String(all));element('recent').setAttribute('aria-pressed',String(!all));
  const items=all?[...entries].sort((left,right)=>left.name.localeCompare(right.name,'zh-CN')):entries.slice(0,8);
  list.replaceChildren();
  for(const item of items){
    const wrap=document.createElement('div');wrap.className='entry-row';
    const row=document.createElement('button');row.className='entry-main';
    const name=document.createElement('strong'),detail=document.createElement('small');
    name.textContent=item.name;
    const verCount=item.versions&&item.versions>1?t('home.versionCount',{count:item.versions}):'';
    detail.textContent=`Java ${item.version}${verCount} · ${item.root}`;
    row.append(name,detail);row.onclick=()=>void task(async()=>{
      if(current?.root===item.root){showPack(current,false);return;}
      if(current){await request('newWindow','reopen',item.root);return;}
      await openResult('reopen',item.root);
    });
    const ops=document.createElement('div');ops.className='entry-ops';
    const openDir=document.createElement('button');openDir.type='button';openDir.textContent=t('dialog.texture.directory');openDir.title=t('home.openProjectDirectory');
    openDir.onclick=e=>{e.stopPropagation();void task(async()=>{await request('revealPath',item.root);});};
    const remove=document.createElement('button');remove.type='button';remove.textContent=t('home.removeEntry');remove.title=t('home.removeEntryHint');
    remove.onclick=e=>{e.stopPropagation();void task(async()=>{entries=await request<Entry[]>('removeRecord',item.root);drawEntries();text('notice',t('home.entryRemoved'));});};
    ops.append(openDir,remove);wrap.append(row,ops);list.append(wrap);
  }
  if(!items.length){const empty=document.createElement('p');empty.className='empty-hint';empty.textContent=all?t('home.emptyAll'):t('home.emptyRecent');list.append(empty);}
}
async function refreshHomeRecentModels(){
  const sec=document.getElementById('home-recent-models-section');
  const list=document.getElementById('home-recent-models');
  const modelsApi=window.workbench?.models;
  if(!sec||!list||!modelsApi)return;
  try{
    const res=await modelsApi.listModelProjects();
    const items=res.ok?res.value.recentStandalone||[]:[];
    sec.hidden=!items.length;
    list.replaceChildren();
    for(const item of items.slice(0,6)){
      const wrap=document.createElement('div');wrap.className='entry-row';
      const row=document.createElement('button');row.className='entry-main';row.type='button';
      const name=document.createElement('strong'),detail=document.createElement('small');
      name.textContent=item.name;
      detail.textContent=item.path;
      row.append(name,detail);
      row.onclick=()=>{setWorkspaceMode('draw');void window.creatorWorkspace?.openStandalone('open-project',item.path);};
      wrap.append(row);list.append(wrap);
    }
  }catch{sec.hidden=true;}
}
async function dashboard(){const data=await request<{version:string;projects:Entry[]}>('dashboard');entries=data.projects;text('app-version','· '+data.version);drawEntries();void refreshHomeRecentModels();}
element('recent').onclick=()=>{all=false;drawEntries();};element('all').onclick=()=>{all=true;drawEntries();};
const motion=field('motion');motion.checked=localStorage.getItem('motion')!=='off';
function applyMotion(){document.documentElement.dataset.motion=motion.checked?'on':'off';}
applyMotion();motion.onchange=()=>{applyMotion();localStorage.setItem('motion',document.documentElement.dataset.motion!);};
const panel=element<HTMLDialogElement>('panel');
type ReleaseNotes={version:string;date:string|null;summary:string;sections:{title:string;items:string[]}[]};
let releaseRequest=0;
async function showReleaseNotes(){
 const generation=++releaseRequest,notes=element('about-release-notes'),version=element('about-release-version'),date=element<HTMLTimeElement>('about-release-date'),empty=element('about-release-empty');
 notes.replaceChildren();notes.hidden=true;version.hidden=true;date.hidden=true;empty.hidden=true;
 const release=await request<ReleaseNotes|null>('app:releaseNotes').catch(()=>null);
 if(generation!==releaseRequest||!panel.open||!panel.classList.contains('about-dialog'))return;
 if(!release){empty.hidden=false;return;}
 const append=(parent:HTMLElement,tag:string,value:string)=>{
  const entry=document.createElement(tag);entry.textContent=value;parent.append(entry);
 };
 version.textContent=release.version;version.hidden=false;
 date.textContent=release.date??'';date.dateTime=release.date??'';date.hidden=!release.date;
 if(release.summary)append(notes,'p',release.summary);
 for(const section of release.sections){
  if(!section.items.length)continue;
  append(notes,'h4',section.title);
  const list=document.createElement('ul');
  for(const item of section.items)append(list,'li',item);
  notes.append(list);
 }
 notes.scrollTop=0;notes.hidden=false;
}
function showPanel(kind:'logs'|'about'|'downloads'|'check',body?:UiText){
 const logs=kind==='logs',check=kind==='check';text('panel-title',()=>logs?t('nav.runtimeLog'):check?t('dialog.packCheck.title'):t(kind));
 const about=kind==='about';panel.classList.toggle('about-dialog',about);element('about-release').hidden=!about;
 const downloads=kind==='downloads';element('job-list').hidden=!downloads;element('panel-body').hidden=downloads;text('download-message','');text('panel-body',()=>logs?(journal.join('\n\n')||t('dialog.logs.empty')):check?resolveText(body??''):downloads?'':`${t('dialog.about.description',{version:element('app-version').textContent})}\n${t('dialog.about.credit')}`);panel.classList.toggle('drawer',logs||downloads||check);if(!panel.open)panel.showModal();if(downloads)void syncDownloads();
 if(about)void showReleaseNotes();
}
let category='appearance',cachedOnly=false,catalogBusy=false,clientIds:string[]=[];
function setCategory(key:string){category=key;for(const [section,tab] of [['appearance','appearance'],['clients','clients'],['download-settings','sources']]){element(section).hidden=key!==tab;element('nav-'+tab).setAttribute('aria-pressed',String(key===tab));}field('settings-theme').value=theme.value;field('settings-locale').value=window.i18n.locale();window.uiDropdown.sync(element<HTMLSelectElement>('settings-theme'));window.uiDropdown.sync(element<HTMLSelectElement>('settings-locale'));if(key==='clients'){showClients(cachedOnly);if(!clientIds.length&&!cachedOnly)void refreshClients();}}
for(const key of ['appearance','clients','sources'])element('nav-'+key).onclick=()=>setCategory(key);
field('settings-theme').onchange=()=>{theme.value=field('settings-theme').value;localStorage.setItem('theme',theme.value);applyTheme();};
field('settings-locale').onchange=()=>{void window.i18n.setLocale(field('settings-locale').value).catch(error=>text('notice',String(error)));};
element('open-locales-dir').onclick=()=>void request<string>('openLocalesDir').then(path=>text('notice',()=>t('settings.locale.directoryNotice',{path}))).catch(err=>text('notice',String(err)));
element('open-themes-dir').onclick=()=>void request<string>('openThemesDir').then(path=>text('notice',()=>t('settings.themeDirectoryNotice',{path}))).catch(err=>text('notice',String(err)));
element('open-icons-dir').onclick=()=>void request<string>('openIconsDir').then(path=>text('notice',()=>t('settings.iconDirectoryNotice',{path}))).catch(err=>text('notice',String(err)));
type LocalLanguage={code:string;name:string;nativeName:string;source:'builtin'|'manual'|'downloaded';removable:boolean;downloadedSha256?:string};
type LanguageSnapshot=I18nSnapshot&{list:LocalLanguage[]};
type LanguageCatalog={source:{primary:string;mirrors:string[]};list:LocalLanguage[];packs:{code:string;nativeName:string;sha256:string}[]};
function applyLanguages(data:LanguageSnapshot){
  window.i18n.load(data);
  const select=element<HTMLSelectElement>('settings-locale');
  select.replaceChildren(...data.list.map(item=>new Option(item.nativeName||item.name||item.code,item.code)));
  select.value=window.i18n.locale();window.uiDropdown.sync(select);
}
let remoteLanguages:LanguageCatalog['packs']=[],localeBusy=false,languageCatalog:LanguageCatalog|undefined;
async function localeTask(action:()=>Promise<void>){
  if(localeBusy)return;localeBusy=true;
  try{await action();}catch(error){text('locale-status',String(error));}finally{localeBusy=false;}
}
function renderLocaleCatalog(data:LanguageCatalog){
  languageCatalog=data;
  const local=new Map(data.list.map(item=>[item.code,item])),remote=new Map(remoteLanguages.map(item=>[item.code,item]));
  const list=element('locale-catalog');list.replaceChildren();
  for(const code of new Set([...local.keys(),...remote.keys()])){
    const installed=local.get(code),offer=remote.get(code),update=Boolean(offer&&installed?.downloadedSha256&&installed.downloadedSha256!==offer.sha256);
    const row=document.createElement('li'),label=document.createElement('span');
    const state=installed?.source==='manual'?t('settings.locale.manual'):installed?.source==='builtin'?t('settings.locale.builtin'):update?t('settings.locale.updateAvailable'):installed?t('downloaded'):t('settings.locale.notInstalled');
    label.textContent=`${installed?.nativeName??offer?.nativeName??code} · ${code} · ${state}`;row.append(label);
    const add=(operation:'install'|'remove',caption:string)=>{
      const button=document.createElement('button');button.type='button';button.dataset.localeCode=code;button.dataset.localeAction=operation;button.textContent=caption;
      button.onclick=()=>void localeTask(async()=>{
        await request(`locale:${operation}`,code);
        const snapshot=await request<LanguageSnapshot>('locales',true);applyLanguages(snapshot);
        if(operation==='install'&&snapshot.list.some(item=>item.code===code)){await window.i18n.setLocale(code);field('settings-locale').value=code;window.uiDropdown.sync(element<HTMLSelectElement>('settings-locale'));}
        renderLocaleCatalog(await request<LanguageCatalog>('locale:catalog'));
        text('locale-status',operation==='install'?t('settings.locale.installed'):t('settings.locale.removed'));
      });row.append(button);
    };
    if(offer&&(!installed?.downloadedSha256||update))add('install',update?t('settings.locale.update'):t('settings.clients.download'));
    if(installed?.downloadedSha256)add('remove',t('resource.delete'));
    list.append(row);
  }
}
(element('locale-download') as HTMLDetailsElement).ontoggle=()=>{
  if(!(element('locale-download') as HTMLDetailsElement).open)return;
  void localeTask(async()=>{const data=await request<LanguageCatalog>('locale:catalog');field('locale-primary').value=data.source.primary;field('locale-mirrors').value=data.source.mirrors.join('\n');renderLocaleCatalog(data);text('locale-status',data.source.primary?t('settings.locale.checkHint'):t('settings.locale.noSource'));});
};
element('locale-source-save').onclick=()=>void localeTask(async()=>{
  await request('locale:set-source',{primary:field('locale-primary').value,mirrors:field('locale-mirrors').value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean)});
  remoteLanguages=[];const data=await request<LanguageCatalog>('locale:catalog');renderLocaleCatalog(data);text('locale-status',data.source.primary?t('settings.locale.sourceSaved'):t('settings.locale.noSource'));
});
element('locale-check').onclick=()=>void localeTask(async()=>{
  applyLanguages(await request<LanguageSnapshot>('locales'));
  const data=await request<LanguageCatalog>('locale:catalog',true);remoteLanguages=data.packs;renderLocaleCatalog(data);text('locale-status',data.source.primary?t('settings.locale.catalogCount',{count:data.packs.length}):t('settings.locale.noSource'));
});
async function initAssets(){
  const [iconRes,themeRes,localeRes,palRes]=await Promise.allSettled([
    request<{icons:Record<string,string>;userDir:string}>('icons'),
    request<{list:{id:string;name:string;base:'light'|'dark';custom:boolean}[];themes:Record<string,{base:'light'|'dark';tokens:Record<string,string>}>;userDir:string}>('themes'),
    request<LanguageSnapshot>('locales',true),
    request<{list:{id:string;name:string;colors:string[]}[];userDir:string}>('palettes'),
  ]);
  if(iconRes.status==='fulfilled'){
    window.i18n.loadIcons(iconRes.value.icons);
  }
  if(themeRes.status==='fulfilled'){
    const themeData=themeRes.value;
    themeDefs=themeData.themes||{};
    for(const key of Object.keys(themes)){if(key!=='system')delete themes[key];}
    for(const item of themeData.list)themes[item.id]=item.name;
    const select=element<HTMLSelectElement>('settings-theme');
    select.replaceChildren(new Option(t('themeSystem'),'system'),...themeData.list.map(item=>new Option(item.name,item.id)));
    applyTheme();
    select.value=theme.value;
    window.uiDropdown.sync(select);
  }
  if(localeRes.status==='fulfilled'){
    const data=localeRes.value,old=localStorage.getItem('locale');applyLanguages(data);
    if(!data.hasPreference&&old&&data.list.some(item=>item.code===old)){await window.i18n.setLocale(old,true).catch(error=>text('notice',String(error)));field('settings-locale').value=window.i18n.locale();window.uiDropdown.sync(element<HTMLSelectElement>('settings-locale'));}
  }
  if(palRes.status==='fulfilled'){
    window.pixelEditor?.setPalettes(palRes.value.list||[],()=>void request<string>('openPalettesDir').then(path=>text('notice',()=>t('editor.palette.directoryNotice',{path}))).catch(err=>text('notice',String(err))));
  }
}
let contextClosePending=false;
function draftWriteInProgress(){
  return textSaving||languageBusy||packInfoSaving||directorySubmitting||sourceImportSubmitting||
    genericOperationSubmitting||textureOperationSubmitting||templateSettingsSubmitting;
}
async function confirmDocumentClose(message:MessageRef,projectOnly=false){
  if(contextClosePending||draftWriteInProgress())return false;
  const view=current,state=packInfoState,draft=textDocument;
  const textValue=element<HTMLTextAreaElement>('resource-text-input').value;
  const translations=JSON.stringify([...languageDraft]);
  const active=()=>!draftWriteInProgress()&&current?.root===view?.root&&current?.version===view?.version&&
    packInfoState===state&&textDocument===draft&&element<HTMLTextAreaElement>('resource-text-input').value===textValue&&
    JSON.stringify([...languageDraft])===translations;
  contextClosePending=true;
  try{
    if((state&&hasPackInfoDraft(state)||draft&&textValue!==draft.saved||languageDraft.size)&&!await confirmDiscardDraft())return false;
    if(!active())return false;
    const approved=(await window.pixelEditor?.confirmCloseAll(message,false,projectOnly))??true;
    if(!approved||!active())return false;
    const modelApproved=(await window.creatorWorkspace?.confirmCloseAll(projectOnly?{projectRoot:view?.root??null}:undefined))??true;
    return modelApproved&&active();
  }finally{contextClosePending=false;}
}
function clearProjectDrafts(){
  if(textDocument)discardTextDraft();
  if(element<HTMLDialogElement>('mc-lang-edit').open)element<HTMLDialogElement>('mc-lang-edit').close();
  if(piCopyDialog.open)piCopyDialog.close();
  languageDraft.clear();languageIdentity='';languageView=undefined;languagePage=0;
  packInfoState=null;packInfoRoot=null;piBaseline=null;clearPackCopyDraft();
  if(current?.root)(window.creatorWorkspace as {closeProjectDocuments?:(projectRoot?:string|null)=>void}|undefined)?.closeProjectDocuments?.(current.root);
}
function confirmDiscardDraft(){
  return EditorCore.confirmChoice({
    title:t('dialog.unsaved.title'),message:t('resource.discardDraft'),confirmLabel:t('dialog.discardDraft'),danger:true
  });
}
window.i18n.apply();
for(const select of Array.from(document.querySelectorAll<HTMLSelectElement>('select'))){
  if(!select.closest('[hidden],dialog:not([open]),details:not([open])'))window.uiDropdown.enhance(select);
}
document.addEventListener('toggle',event=>{
  const dialog=event.target;
  if(dialog instanceof HTMLDialogElement&&dialog.open&&dialog!==panel)StudioPages.init(dialog);
},true);
void initAssets();
let settingsEdition:VersionEdition='java';
const settingsCatalogRows=new Map<VersionEdition,CatalogSourceRow[]>();
const settingsCatalogOffline=new Map<VersionEdition,boolean>();
const settingsDownloading=new Set<string>();
function syncSettingsEditionUi(){
  for(const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-settings-source-edition]'))){
    btn.setAttribute('aria-pressed',String(btn.dataset.settingsSourceEdition===settingsEdition));
  }
  const channelSelect=element<HTMLSelectElement>('client-channel');
  const prevChannel=channelSelect.value;
  const opts=settingsEdition==='java'?[['',t('creator.template.all')],['release',channelName('release','java')],['snapshot',channelName('snapshot','java')],['pre-release',channelName('pre-release','java')],['rc',channelName('rc','java')]]
    :settingsEdition==='bedrock'?[['',t('creator.template.all')],['release',channelName('release','bedrock')],['preview',channelName('preview','bedrock')]]:[];
  channelSelect.replaceChildren(...opts.map(([v,l])=>new Option(l,v)));
  channelSelect.value=opts.some(([v])=>v===prevChannel)?prevChannel:'';
  channelSelect.hidden=settingsEdition==='netease';
  window.uiDropdown.sync(channelSelect);
  element('client-family').hidden=settingsEdition!=='java';
  element('configure-netease-btn').hidden=settingsEdition!=='netease';
}
async function downloadSettingsCatalogRow(item:CatalogSourceRow){
  const key=catalogId(item.ref,item.key);
  if(settingsDownloading.has(key))return;
  settingsDownloading.add(key);
  drawAvailable();
  try{
    const result=await request<CatalogSourceRow>('source:download',{ref:item.ref});
    if(result.reason)text('settings-download-message',t(`creator.source.${result.reason}`)||result.reason);
    else text('settings-download-message',[`${editionName(settingsEdition)} · ${catalogVersionLabel(item.ref,item)} · ${t('graph.cached')}`,languageWarning(result.languageIssues)].filter(Boolean).join(' · '));
    await loadVersionCatalog(settingsEdition,false);
    await syncDownloads();
    drawAvailable();
    if(cachedOnly)renderCachedVersions(downloads.local);
  }catch(error){
    text('settings-download-message',String(error));
  }finally{
    settingsDownloading.delete(key);
    drawAvailable();
  }
}
let catalogStreamSeq=0;
let activeCatalogRequestId='';
const catalogStreamMap=new Map<string,Map<string,CatalogSourceRow>>();
window.studio?.onSourceCatalogChunk?.(chunk=>{
  if(!chunk||chunk.requestId!==activeCatalogRequestId)return;
  if(chunk.edition!==settingsEdition)return;
  let bucket=catalogStreamMap.get(chunk.requestId);
  if(!bucket){bucket=new Map();catalogStreamMap.set(chunk.requestId,bucket);}
  for(const row of chunk.versions as CatalogSourceRow[]){
    const k=catalogId(row.ref,row.key);
    bucket.set(k,row);
    pickerSources.set(k,row);
  }
  const rows=[...bucket.values()];
  settingsCatalogRows.set(chunk.edition,rows);
  settingsCatalogOffline.set(chunk.edition,chunk.offline);
  if(chunk.done){
    text('client-catalog',()=>t('settings.clients.releaseCount',{source:t(chunk.offline?'settings.clients.offlineCatalog':'settings.clients.officialCatalog'),count:rows.length}));
  }else{
    const progress=chunk.total>0?`${rows.length} / ${chunk.total}`:`${rows.length}`;
    text('client-catalog',()=>`${t('settings.clients.fetching')} (${progress})`);
  }
  drawAvailable();
});
async function refreshClients(forceRefresh=false){
  const targetEdition=settingsEdition;
  const reqId=`cat-${++catalogStreamSeq}`;
  activeCatalogRequestId=reqId;
  catalogStreamMap.clear();
  catalogBusy=true;
  text('client-catalog',()=>t('settings.clients.fetching'));
  try{
    if(targetEdition==='java'){
      const [legacyRes,catRes]=await Promise.allSettled([request<Catalog>('releases'),loadVersionCatalog('java',forceRefresh,reqId)]);
      if(activeCatalogRequestId!==reqId)return;
      if(legacyRes.status==='fulfilled'){
        clientIds=legacyRes.value.ids;
        if(!picker.hidden&&trigger.id==='client-family')renderPicker();
      }
      if(catRes.status==='fulfilled'){
        settingsCatalogRows.set('java',catRes.value.versions);
        settingsCatalogOffline.set('java',catRes.value.offline);
        text('client-catalog',()=>t('settings.clients.releaseCount',{source:t(catRes.value.offline?'settings.clients.offlineCatalog':'settings.clients.officialCatalog'),count:catRes.value.versions.length}));
      }else if(legacyRes.status==='fulfilled'){
        text('client-catalog',()=>t('settings.clients.releaseCount',{source:t(legacyRes.value.offline?'settings.clients.offlineCatalog':'settings.clients.officialCatalog'),count:legacyRes.value.ids.length}));
      }else throw catRes.reason;
    }else{
      const cat=await loadVersionCatalog(targetEdition,forceRefresh,reqId);
      if(activeCatalogRequestId!==reqId)return;
      settingsCatalogRows.set(targetEdition,cat.versions);
      settingsCatalogOffline.set(targetEdition,cat.offline);
      text('client-catalog',()=>targetEdition==='netease'&&!cat.versions.length
        ?t('graph.configureNetease')
        :t('settings.clients.releaseCount',{source:t(cat.offline?'settings.clients.offlineCatalog':'settings.clients.officialCatalog'),count:cat.versions.length}));
    }
    drawAvailable();
  }catch(error){
    if(activeCatalogRequestId===reqId){
      text('client-catalog',String(error));
      drawAvailable();
    }
  }finally{if(activeCatalogRequestId===reqId)catalogBusy=false;}
}
function showClients(cached:boolean){cachedOnly=cached;element('available-tools').hidden=cached;element('available-list').hidden=cached;element('cached-list').hidden=!cached;element('show-available').setAttribute('aria-pressed',String(!cached));element('show-cached').setAttribute('aria-pressed',String(cached));syncSettingsEditionUi();if(cached)void refreshCachedCatalog();else drawAvailable();}
element('show-available').onclick=()=>{showClients(false);if(!settingsCatalogRows.has(settingsEdition))void refreshClients(false);};
element('show-cached').onclick=()=>showClients(true);
element('reload-clients').onclick=()=>void refreshClients(true);
element('configure-netease-btn').onclick=()=>openSourceCenter('netease');
field('client-search').oninput=()=>drawAvailable();
field('client-channel').onchange=()=>drawAvailable();
field('client-family').onchange=()=>drawAvailable();
function drawAvailable(){
  if(category!=='clients'||cachedOnly||currentScreenId!=='settings-screen')return;
  const edition=settingsEdition,family=field('client-family').value,channel=field('client-channel').value,query=field('client-search').value.trim().toLowerCase(),list=element('available-list');
  if(edition==='netease'){
    const rows=(settingsCatalogRows.get('netease')??[]).filter(item=>!query||catalogVersionLabel(item.ref,item).toLowerCase().includes(query));
    if(!rows.length){
      list.replaceChildren();
      const empty=document.createElement('p');empty.className='muted-note';empty.textContent=t('graph.configureNetease');
      const btn=option(t('graph.versionSources'),false,()=>openSourceCenter('netease'));
      list.append(empty,btn);
      return;
    }
    list.replaceChildren(...rows.map(item=>{
      const entry=row(catalogVersionLabel(item.ref,item),item.cached?t('graph.cached'):t('settings.clients.notDownloaded'),[],'',{channel:'netease',label:editionName('netease')});
      appendRowAction(entry,option(t('graph.versionSources'),false,()=>openSourceCenter('netease',item.ref)));
      return entry;
    }));
    return;
  }
  if(edition==='bedrock'){
    const rows=(settingsCatalogRows.get('bedrock')??[]).filter(item=>
      !item.cached&&(!channel||item.ref.channel===channel)&&(!query||catalogVersionLabel(item.ref,item).toLowerCase().includes(query)));
    if(!rows.length){
      list.textContent=settingsCatalogRows.has('bedrock')?t('settings.clients.noMatches'):t('settings.clients.fetching');
      return;
    }
    list.replaceChildren(...rows.map(item=>{
      const key=catalogId(item.ref,item.key),busy=settingsDownloading.has(key);
      const detail=busy?t('settings.clients.downloading'):item.reason?t(`creator.source.${item.reason}`)||item.reason:t('settings.clients.notDownloaded');
      const entry=row(catalogVersionLabel(item.ref,item),detail,[],'',{channel:item.ref.channel,label:channelName(item.ref.channel,'bedrock')});
      const btn=document.createElement('button');btn.type='button';btn.textContent=busy?t('settings.clients.downloading'):t('settings.clients.download');btn.disabled=busy;
      btn.onclick=()=>void downloadSettingsCatalogRow(item);
      appendRowAction(entry,btn);
      return entry;
    }));
    return;
  }
  const downloadedIds=new Set(downloads.local.filter(item=>item.status==='verified').map(item=>item.id));
  const catalogList=settingsCatalogRows.get('java')??[];
  if(catalogList.length){
    const matches=catalogList.filter(item=>{
      const id=item.ref.gameVersion;
      if(item.cached||downloadedIds.has(id))return false;
      if(channel&&item.ref.channel!==channel)return false;
      if(family&&family!==group(id))return false;
      return !query||id.toLowerCase().includes(query);
    });
    list.replaceChildren(...matches.map(item=>{
      const id=item.ref.gameVersion,isRelease=item.ref.channel==='release',badge={channel:item.ref.channel,label:channelName(item.ref.channel,'java')};
      if(isRelease){
        const job=downloads.jobs.find(j=>j.id===id),active=job&&activeJob(job);
        const detail=active?t('settings.clients.progress',{source:downloadState(job.state),done:megabytes(job.done),total:job.total?megabytes(job.total):t('status.unknown'),error:''}):availability(id)||t('settings.clients.notDownloaded');
        const action=active?'cancel':'normal',label=active?t('dialog.cancel'):job?.state==='failed'?t('settings.clients.retry'):t('settings.clients.download');
        return row(id,detail,[[label,action]],id,badge);
      }
      const key=catalogId(item.ref,item.key),busy=settingsDownloading.has(key);
      const detail=busy?t('settings.clients.downloading'):t('settings.clients.notDownloaded');
      const entry=row(id,detail,[],'',badge);
      const btn=document.createElement('button');btn.type='button';btn.textContent=busy?t('settings.clients.downloading'):t('settings.clients.download');btn.disabled=busy;
      btn.onclick=()=>void downloadSettingsCatalogRow(item);
      appendRowAction(entry,btn);
      return entry;
    }));
    if(!matches.length)list.textContent=t('settings.clients.noMatches');
    return;
  }
  const matches=clientIds.filter(id=>!downloadedIds.has(id)&&(!family||family===group(id))&&id.toLowerCase().includes(query));
  list.replaceChildren(...matches.map(id=>{
    const job=downloads.jobs.find(item=>item.id===id),active=job&&activeJob(job);
    const detail=active?t('settings.clients.progress',{source:downloadState(job.state),done:megabytes(job.done),total:job.total?megabytes(job.total):t('status.unknown'),error:''}):availability(id)||t('settings.clients.notDownloaded');
    const action=active?'cancel':'normal',label=active?t('dialog.cancel'):job?.state==='failed'?t('settings.clients.retry'):t('settings.clients.download');
    return row(id,detail,[[label,action]],id,{channel:'release',label:channelName('release','java')});
  }));
  if(!matches.length&&clientIds.length)list.textContent=t('settings.clients.noMatches');
}
type Job={id:string;state:string;done:number;total:number;source:string;error:string;languageIssues?:LanguageIssue[]};type Cached={id:string;size:number;status:string};type Downloads={settings:{source:string;custom:string;bedrockSource?:string;bedrockCustom?:string;neteaseMirror?:string};jobs:Job[];local:Cached[]};
function languageWarning(issues?:LanguageIssue[]){
  return issues?.length?t('mcLang.downloadWarning',{detail:issues.map(item=>item.lang+' · '+item.message).join(' / ')}):'';
}
const downloadState=(code:string)=>({verified:t('settings.clients.verified'),queued:t('settings.clients.queued'),downloading:t('settings.clients.downloading'),verifying:t('settings.clients.verifying'),failed:t('settings.clients.failed'),complete:t('settings.clients.complete'),cancelled:t('settings.clients.cancelled'),unverified:t('settings.clients.unverified'),'verification-failed':t('settings.clients.verificationFailed')} as Record<string,string>)[code]??code;
const downloadSource=(code:string)=>code==='auto'?t('settings.source.autoJava'):code==='official'?t('settings.officialSource'):code==='custom'?t('editor.mirror.custom'):code==='bmclapi'?'BMCLAPI':code;
let downloads:Downloads={settings:{source:'official',custom:'',bedrockSource:'auto',bedrockCustom:'',neteaseMirror:''},jobs:[],local:[]};
const activeJob=(job:Job)=>['queued','downloading','verifying'].includes(job.state),megabytes=(bytes:number)=>(bytes/1048576).toFixed(1)+' MB';
function availability(id:string){if(downloads.local.some(item=>item.id===id&&item.status==='verified'))return '';const job=downloads.jobs.find(item=>item.id===id),local=downloads.local.find(item=>item.id===id);return job?(job.error&&job.state==='failed'?t('settings.clients.failure',{detail:job.error}):downloadState(job.state)):local?downloadState(local.status):t('settings.clients.notDownloaded');}
async function downloadControl(action:string,id:string){try{await request('downloadAction',action,id);await syncDownloads();drawAvailable();}catch(error){text(panel.open?'download-message':'settings-download-message',String(error));}}
function row(title:string,detail:string,commands:[string,string][],id:string,badge?:{channel:string;label:string}){
  const box=document.createElement('div'),head=document.createElement('div'),name=document.createElement('strong'),info=document.createElement('p'),actions=document.createElement('div');
  box.className='download-row';head.className='download-row-head';actions.className='download-row-actions';
  name.textContent=title;name.title=title;head.append(name);
  if(badge){
    box.dataset.channel=badge.channel;
    const tag=document.createElement('span');tag.className='channel-badge';tag.dataset.channel=badge.channel;tag.textContent=badge.label;
    head.append(tag);
  }
  info.textContent=detail;info.title=detail;
  for(const [label,action] of commands){const button=document.createElement('button');button.type='button';button.textContent=label;button.onclick=()=>void downloadControl(action,id);actions.append(button);}
  box.append(head,info,actions);
  return box;
}
function appendRowAction(box:HTMLElement,control:HTMLElement){(box.querySelector('.download-row-actions')??box).append(control);}
function renderDownloads(){
 const {jobs,local}=downloads,active=jobs.filter(activeJob),first=active.find(job=>job.total>0);
 text('download-tray-label',active.length?(first?`${Math.floor(100*first.done/first.total)}%`:String(active.length)):'');
 const jobList=element('job-list');jobList.replaceChildren(...jobs.map(job=>{
   const detail=t('settings.clients.progress',{source:job.source?downloadSource(job.source):t('settings.clients.unassigned'),done:megabytes(job.done),total:job.total?megabytes(job.total):t('status.unknown'),error:job.error}).trimEnd();
   const warning=languageWarning(job.languageIssues);
   const box=row(t('settings.clients.jobTitle',{id:job.id,status:downloadState(job.state)}),[detail,warning].filter(Boolean).join(' · '),activeJob(job)?[[t('dialog.cancel'),'cancel']]:job.state==='complete'&&!warning?[]:[[t('settings.clients.retry'),'normal']],job.id);
   if(activeJob(job)){const bar=document.createElement('progress');if(job.total){bar.max=job.total;bar.value=job.done;}box.append(bar);}return box;
 }));if(!jobs.length)jobList.textContent=t('settings.clients.noJobs');
 renderCachedVersions(local);
 if(!picker.hidden&&releaseMenu?.status)for(const button of Array.from(versions.querySelectorAll<HTMLButtonElement>('button'))){
   if(versionEdition(button.value)==='java')markVersion(button,versionText(button.value));
 }
}
const downloadSourceSelect=element<HTMLSelectElement>('download-source');
const bedrockSourceSelect=element<HTMLSelectElement>('bedrock-download-source');
window.uiDropdown.sync(downloadSourceSelect);
window.uiDropdown.sync(bedrockSourceSelect);
const sourceCode=()=>downloadSourceSelect.value;
const bedrockSourceCode=()=>bedrockSourceSelect.value;
async function syncDownloads(init=false){try{const next=await request<Downloads>('downloads');const changed=JSON.stringify(next)!==JSON.stringify(downloads);downloads=next;if(init){downloadSourceSelect.value=next.settings.source||'official';window.uiDropdown.sync(downloadSourceSelect);field('custom-source').value=next.settings.custom||'';element('custom-label').hidden=downloadSourceSelect.value!=='custom';bedrockSourceSelect.value=next.settings.bedrockSource||'auto';window.uiDropdown.sync(bedrockSourceSelect);field('bedrock-custom-source').value=next.settings.bedrockCustom||'';element('bedrock-custom-label').hidden=bedrockSourceSelect.value!=='custom';field('netease-mirror-source').value=next.settings.neteaseMirror||'';}if(changed||init||!element('job-list').hasChildNodes())renderDownloads();}catch(error){if(panel.open)text('download-message',String(error));if(currentScreenId==='settings-screen')text('settings-download-message',String(error));}}
async function saveDownloadSourceAuto(){try{const code=sourceCode(),custom=field('custom-source').value.trim(),bedrockSource=bedrockSourceCode(),bedrockCustom=field('bedrock-custom-source').value.trim(),neteaseMirror=field('netease-mirror-source').value.trim();if(code==='custom'&&!custom){text('settings-download-message',()=>t('settings.clients.customRequired'));return;}if(bedrockSource==='custom'&&!bedrockCustom){text('settings-download-message',()=>t('settings.clients.customRequired'));return;}await request('downloadSource',{source:code,custom,bedrockSource,bedrockCustom,neteaseMirror});text('settings-download-message',()=>t('settings.clients.sourceChanged',{source:downloadSource(code)}));await syncDownloads();}catch(error){text('settings-download-message',String(error));}}
element('download-tray').onclick=()=>showPanel('downloads');
element('download-source').onchange=()=>{const isCustom=sourceCode()==='custom';element('custom-label').hidden=!isCustom;if(!isCustom)void saveDownloadSourceAuto();else field('custom-source').focus();};
element('bedrock-download-source').onchange=()=>{const isCustom=bedrockSourceCode()==='custom';element('bedrock-custom-label').hidden=!isCustom;if(!isCustom)void saveDownloadSourceAuto();else field('bedrock-custom-source').focus();};
for(const inputId of ['custom-source','bedrock-custom-source','netease-mirror-source']){
  field(inputId).addEventListener('change',()=>{void saveDownloadSourceAuto();});
  field(inputId).addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void saveDownloadSourceAuto();}});
}
element('probe-sources-btn').onclick=async()=>{
  const out=element('source-probe-result');
  out.textContent=t('settings.source.probing');
  try{
    const {results}=await request<{results:{id:string;ok:boolean;ms:number;status:number}[]}>('source:probe');
    const names:Record<string,string>={'java-bmclapi':'BMCLAPI','java-official':'Mojang','bedrock-official':'GitHub','bedrock-ghfast':'ghfast','bedrock-ghproxy':'gh-proxy'};
    out.textContent=results.map(r=>`${names[r.id]??r.id}: ${r.ok?`${r.ms}ms`:'×'}`).join(' · ');
  }catch(error){out.textContent=String(error);}
};
element('clear-preview-cache-btn').onclick=async()=>{
  const out=element('source-probe-result');
  try{
    const res=await request<{removed:number}>('previewCache:clear');
    thumbCache.clear();
    out.textContent=`${t('settings.cache.cleared')} (${res.removed})`;
  }catch(error){out.textContent=String(error);}
};
function markVersion(button:HTMLButtonElement,id:string){const reason=availability(id);button.classList.toggle('uncached',!!reason);button.title=reason||t('settings.clients.verified');let hint=button.querySelector('small');if(!hint){hint=document.createElement('small');button.append(hint);}hint.textContent=reason;}
const settingsLayout=element('settings-layout');
element('settings-screen').append(settingsLayout);
settingsLayout.hidden=false;
let settingsReturn='landing';
element('settings').onclick=()=>{
  if(currentScreenId==='settings-screen'){element('settings-back').click();return;}
  settingsReturn=currentScreenId;
  screen('settings-screen');
  StudioPages.init(settingsLayout,'settings');
  setCategory(category);
  element('settings-back').focus();
  void syncDownloads(true);
};
element('settings-back').onclick=()=>{screen(settingsReturn);element('settings').focus();};
element('logs').onclick=()=>showPanel('logs');element('about').onclick=()=>showPanel('about');element('panel-close').onclick=()=>panel.close();element('error-log').onclick=()=>showPanel('logs');element('dismiss').onclick=()=>{element('problem').hidden=true;};
const picker=element('release-picker'),search=field('release-search'),families=element('families'),versions=element('releases');let trigger=element<HTMLButtonElement>('version');document.body.append(picker);
const releaseModes=element('release-modes'),releaseActions=element('release-actions');
type VersionEdition='java'|'bedrock'|'netease';
type ReleaseMenu={ids:()=>string[];choose:(id:string)=>void;label?:(id:string)=>string;badge?:(id:string)=>string;status?:boolean;local?:Map<string,CatalogSourceRef>;project?:boolean;catalog?:boolean;editions?:VersionEdition[]|(()=>VersionEdition[]);initialEdition?:()=>VersionEdition;chooseFamily?:(family:string)=>void};
const editionOptions:VersionEdition[]=['java','bedrock','netease'];
const editionName=(edition:VersionEdition)=>t(edition==='netease'?'graph.edition.netease':`model.edition.${edition}`);
const channelName=(channel:string,edition:string)=>t(`graph.channel.${channel==='release'&&edition==='bedrock'?'stable':channel==='pre-release'?'pre':channel}`);
const pickerSources=new Map<string,CatalogSourceRow>();
const pickerCatalogs=new Map<VersionEdition,Promise<CatalogSourceRow[]>>();
const cachedCatalogRows=new Map<VersionEdition,CatalogSourceRow[]>();
let pickerEdition:VersionEdition='java';
function catalogId(ref:CatalogSourceRef,key?:string){return ref.edition==='java'?ref.gameVersion:
  `catalog:${key??catalogSourceIdentity(ref)}`;}
function catalogSourceIdentity(ref:CatalogSourceRef){
  if(ref.distribution==='netease')return JSON.stringify([ref.sourceId,ref.edition,ref.distribution,ref.gameVersion,ref.channel,ref.revision,ref.digest??null]);
  return JSON.stringify([ref.edition,ref.distribution,ref.sourceId,ref.gameVersion,ref.channel,ref.revision]);
}
function catalogVersionLabel(ref:CatalogSourceRef,row=pickerSources.get(catalogId(ref))){
  return row?.label??(ref.distribution==='netease'&&ref.digest?`${ref.gameVersion} · ${ref.digest.slice(0,12)}`:ref.gameVersion);
}
function pickerVersionLabel(id:string){
  const row=pickerSources.get(id);
  return row?catalogVersionLabel(row.ref,row):versionText(id);
}
async function loadVersionCatalog(edition:VersionEdition,refresh=false,requestId?:string){
  const result=await request<{versions:CatalogSourceRow[];offline:boolean;latest?:{release:string}}>('source:catalog',{edition,refresh,requestId});
  if(edition==='java'&&result.latest?.release)latest=result.latest.release;
  const versions=edition==='java'?result.versions.filter(row=>['release','snapshot','pre-release','rc'].includes(row.ref.channel)):result.versions;
  for(const row of versions)pickerSources.set(catalogId(row.ref,row.key),row);
  cachedCatalogRows.set(edition,versions.filter(row=>row.cached));
  if(cachedOnly)renderCachedVersions(downloads.local);
  return {...result,versions};
}
async function refreshCachedCatalog(){
  await Promise.allSettled(editionOptions.map(edition=>loadVersionCatalog(edition)));
}
function renderCachedVersions(local:Cached[]){
  const cached=element('cached-list');
  const legacyRows=settingsEdition==='java'?local.map(item=>row(item.id,t('settings.clients.cachedDetail',{size:megabytes(item.size),status:downloadState(item.status)}),[[t('settings.clients.verify'),'verify'],[t('settings.clients.redownload'),'force'],[t('resource.delete'),'delete']],item.id,{channel:'release',label:channelName('release','java')})):[];
  const catalogRows=(cachedCatalogRows.get(settingsEdition)??[]).filter(item=>
    settingsEdition!=='java'||item.ref.channel!=='release'||!local.some(legacy=>legacy.status==='verified'&&legacy.id===item.ref.gameVersion));
  const sourceRows=catalogRows.map(item=>{
    const {ref}=item,edition=sourceEditionOf(ref);
    const entry=row(catalogVersionLabel(ref,item),t('graph.cached'),[],'',
      edition==='netease'?{channel:'netease',label:editionName('netease')}:{channel:ref.channel,label:channelName(ref.channel,ref.edition)});
    if(edition==='netease')appendRowAction(entry,option(t('graph.versionSources'),false,()=>openSourceCenter(edition,ref)));
    return entry;
  });
  cached.replaceChildren(...legacyRows,...sourceRows);
  if(!legacyRows.length&&!sourceRows.length)cached.textContent=settingsEdition==='netease'?t('graph.configureNetease'):t('settings.clients.noCached');
}
const variantPickerId=(id:string)=>`variant:${id}`;
const pickerVariantId=(id:string)=>id.startsWith('variant:')?id.slice('variant:'.length):undefined;
function sourceEditionOf(ref?:{edition?:'java'|'bedrock';distribution?:string}):VersionEdition{
  return ref?.distribution==='netease'?'netease':ref?.edition??'java';
}
function versionCatalog(edition:VersionEdition,refresh=false){
  if(refresh||!pickerCatalogs.has(edition)){
    const pending=loadVersionCatalog(edition,refresh).then(({versions})=>versions)
      .catch(error=>{pickerCatalogs.delete(edition);throw error;});
    pickerCatalogs.set(edition,pending);
  }
  return pickerCatalogs.get(edition)!;
}
function versionEdition(id:string):VersionEdition{
  const variantId=pickerVariantId(id);
  if(variantId!==undefined)return projectVariantEdition(current,variantId);
  return sourceEditionOf(pickerSources.get(id)?.ref);
}
function projectVariantEdition(view:PackView|null|undefined,id:string):VersionEdition{
  const ref=view?.variantRefs?.find(item=>item.variantId===id);
  return sourceEditionOf({edition:ref?.edition??(id===view?.version?view?.edition:undefined),
    distribution:ref?.distribution??ref?.sources?.find(source=>source.distribution==='netease')?.distribution??
      (id===view?.version?view?.distribution:undefined)});
}
function projectVariantForCatalog(view:PackView|null|undefined,id:string){
  if(!view)return undefined;
  const source=pickerSources.get(id)?.ref;
  const edition=sourceEditionOf(source),version=source?.gameVersion??id;
  return view.versionIds.find(variantId=>{
    const ref=view.variantRefs?.find(item=>item.variantId===variantId);
    if(projectVariantEdition(view,variantId)!==edition||(ref?.targetGameVersion??variantId)!==version)return false;
    if(!ref?.sources?.length)return edition==='java';
    return source&&ref.sources.some(candidate=>catalogSourceIdentity(candidate)===catalogSourceIdentity(source)&&
      (!candidate.digest||!source.digest||candidate.digest===source.digest));
  });
}
function versionText(id:string){
  const variantId=pickerVariantId(id);
  return variantId===undefined?pickerSources.get(id)?.ref.gameVersion??id:
    current?.variantRefs?.find(ref=>ref.variantId===variantId)?.targetGameVersion??variantId;
}
function editionVersion(edition:'java'|'bedrock'|undefined,version:string,distribution?:string){
  return [distribution==='netease'?editionName('netease'):edition?editionName(edition):t('status.unknown'),version].join(' · ');
}
function projectVersionLabel(view:PackView,id=view.version){
  const ref=view.variantRefs?.find(item=>item.variantId===id);
  const netease=ref?.sources?.find(source=>source.distribution==='netease');
  const distribution=ref?.distribution??(id===view.version?view.distribution:undefined)??
    netease?.distribution;
  const label=editionVersion(ref?.edition??(id===view.version?view.edition:view.versionIds.includes(id)?undefined:'java'),
    netease?catalogVersionLabel(netease):ref?.targetGameVersion??id,distribution);
  return ref&&ref.targetGameVersion!==id?`${label} (${id})`:label;
}
let releaseMenu:ReleaseMenu|undefined,allProjectVersions=false,pendingVersion='';
let ids:string[]=[],family='',latest='',timer=0,lastPoint={x:0,y:0};
const registryReady=request<{versions:ReleaseProfile[];convertible:string[]}>('version:rules').then(registry=>{
  builtInVersions=registry.versions;
  choices=registry.convertible;
  if(!ids.length)ids=registry.versions.map(profile=>profile.id).reverse();
  targets();
}).catch(error=>text('catalog-status',String(error)));
function group(id:string){const parts=id.split('.');return Number(parts[0])>=26?parts[0]:parts.slice(0,2).join('.');}
function setReleaseButton(button:HTMLButtonElement,id:string,fallback='project.selectVersionMenu'){button.value=id;text(button.id,id?id+' ▾':()=>t(fallback));}
function selected(id:string){setReleaseButton(element<HTMLButtonElement>('version'),id);if(id!==versionText(id))text('version',`${editionName(versionEdition(id))} · ${pickerVersionLabel(id)} ▾`);element('source-format-hint').hidden=true;}
function closePicker(){clearTimeout(timer);picker.hidden=true;trigger.setAttribute('aria-expanded','false');}
function place(){
  if(picker.hidden)return;
  if(!trigger.checkVisibility()){closePicker();return;}
  const rect=trigger.getBoundingClientRect(),margin=8,gap=4;
  const below=innerHeight-rect.bottom-margin-gap,above=rect.top-margin-gap;
  picker.style.maxHeight='320px';
  const up=picker.offsetHeight>below&&above>below;
  picker.style.maxHeight=Math.max(0,Math.min(320,up?above:below))+'px';
  picker.style.left=Math.max(margin,Math.min(rect.left,innerWidth-picker.offsetWidth-margin))+'px';
  picker.style.top=(up?rect.top-picker.offsetHeight-gap:rect.bottom+gap)+'px';
}
function option(label:string,active:boolean,action:()=>void){const button=document.createElement('button');button.type='button';button.textContent=label;button.setAttribute('aria-pressed',String(active));button.onclick=action;return button;}
function releaseMatches(candidates:string[],query:string){return candidates.filter(id=>id.includes(query.trim()));}
function projectReleaseCandidates(owned:string[],catalog:string[],all:boolean){return all?[...new Set([...catalog,...owned])]:owned;}
function conversionReleaseCandidates(convertible:string[],active?:string){return convertible.filter(id=>id!==active);}
function activeJavaVersion(){
  if(!current||current.edition==='bedrock')return;
  return current.variantRefs?.find(ref=>ref.variantId===current?.version)?.targetGameVersion??current.version;
}
function conversionTargets(){
  return conversionReleaseCandidates([...new Set([...choices,...catalogVersionIds()])],activeJavaVersion());
}
function formatReleaseCandidates(profiles:ReleaseProfile[]){return profiles.map(profile=>profile.id).reverse();}
function finishRelease(action:()=>void){closePicker();trigger.focus();action();}
function renderReleaseActions(){
  releaseActions.replaceChildren();
  releaseActions.hidden=!pendingVersion;
  if(!pendingVersion)return;
  const target=pendingVersion,row=pickerSources.get(target),version=versionText(target),add=(mode:string)=>finishRelease(()=>void task(()=>changeProject(async()=>{
    if(row?.ref.edition==='bedrock'){
      const source=await ensureVersionSource(row);
      if(!source)return;
      const prefix=`${row.ref.distribution}-${version}`;
      let variantId=prefix,suffix=2;
      while(current?.versionIds.includes(variantId))variantId=`${prefix}-${suffix++}`;
      showPack(await request<PackView>('source:addVariant',{variant:{variantId,targetGameVersion:version,edition:'bedrock',sources:[source.ref]},root:source.root}));
    }else showPack(await request<PackView>('addVersion',version,mode,row?.ref));
    text('notice',t('project.versionAdded',{version}));
  })));
  const label=document.createElement('strong');label.textContent=pickerVersionLabel(target);
  const blank=option(t('project.createBlankVersion'),false,()=>add('blank'));
  const wizard=current?.edition==='bedrock'||row?.ref.edition==='bedrock';
  const derive=option(t(wizard?'project.previewConversion':'project.deriveVersion'),false,()=>wizard?
    finishRelease(()=>ConversionWizard.openPack(current,row??version)):add('convert'));
  derive.disabled=!current||!wizard&&(activeJavaVersion()==='compatible'||activeJavaVersion()===version);
  if(derive.disabled)derive.title=t('project.deriveVersionUnavailable');
  releaseActions.append(label,blank,derive);
}
function renderPicker(){const menu=releaseMenu;if(!menu)return;
const label=(id:string)=>menu.label?.(id)??menu.local?.get(id)?.gameVersion??pickerVersionLabel(id);
const matches=menu.ids().filter(id=>
  (!menu.catalog||(menu.local?.get(id)?.edition??versionEdition(id))===pickerEdition)&&releaseMatches([label(id)],search.value).length);
const versionGroup=(id:string)=>{const ref=pickerSources.get(id)?.ref??menu.local?.get(id);return menu.catalog&&ref&&pickerEdition!=='netease'?
  channelName(ref.channel,pickerEdition):group(versionText(id));};
const groups=[...new Set(matches.map(versionGroup))];if(!groups.includes(family))family=groups[0]||'';
const right=()=>{versions.replaceChildren(...matches.filter(id=>versionGroup(id)===family).map(id=>{
  const button=option(label(id)+(menu.badge?.(id)??''),id===(pendingVersion||trigger.value),()=>menu.choose(id));
  button.value=id;
  if(menu.local){
    const row=pickerSources.get(id),cached=menu.local.has(id)||row?.cached;
    const hint=document.createElement('small');
    hint.textContent=cached?t('downloaded'):pickerEdition==='java'?availability(id):t(row?.downloadable?'settings.clients.notDownloaded':'graph.unavailable');
    button.classList.toggle('uncached',!cached);button.append(hint);
  }else if(menu.status&&versionEdition(id)==='java')markVersion(button,versionText(id));
  return button;
}));
versions.scrollTop=0;
if(matches.length)return;
const configure=menu.catalog&&pickerEdition==='netease';
versions.textContent=t(configure?'graph.configureNetease':'project.noMatchingVersions');
if(!configure)return;
const button=document.createElement('button');
button.type='button';button.className='primary';button.textContent=t('graph.versionSources');
button.onclick=()=>{closePicker();openSourceCenter('netease');};
versions.append(button);
};
 families.replaceChildren(...groups.map(name=>{const activate=()=>{clearTimeout(timer);family=name;for(const child of Array.from(families.children))child.setAttribute('aria-pressed',String(child.textContent===name));right();};const button=option(name,name===family,activate);button.onpointerenter=event=>{clearTimeout(timer);const edge=versions.getBoundingClientRect(),distance=edge.left-lastPoint.x,progress=distance>0?(event.clientX-lastPoint.x)/distance:0;const safe=progress>0&&progress<=1&&event.clientY>=lastPoint.y+(edge.top-lastPoint.y)*progress&&event.clientY<=lastPoint.y+(edge.bottom-lastPoint.y)*progress;timer=window.setTimeout(activate,safe?350:100);};return button;}));right();place();}
function bindRelease(id:string,menu:ReleaseMenu){
  const button=element<HTMLButtonElement>(id);
  button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-controls',picker.id);button.setAttribute('aria-expanded','false');
  button.onclick=()=>{
    if(!picker.hidden){const same=trigger===button;closePicker();if(same)return;}
    trigger=button;releaseMenu=menu;allProjectVersions=false;pendingVersion='';pickerEdition=menu.initialEdition?.()??versionEdition(button.value);
    const editions=typeof menu.editions==='function'?menu.editions():menu.editions;
    if(editions&&!editions.includes(pickerEdition))pickerEdition=editions[0];
    (button.closest('dialog')??document.body).append(picker);
    picker.hidden=false;trigger.setAttribute('aria-expanded','true');search.value='';family=group(trigger.value);
    const selectedRef=menu.local?.get(trigger.value)??pickerSources.get(trigger.value)?.ref;
    if(menu.catalog&&selectedRef&&pickerEdition!=='netease')family=channelName(selectedRef.channel,pickerEdition);
    renderReleaseModes();renderReleaseActions();renderPicker();
    if(menu.catalog)loadPickerEdition();
    families.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});search.focus({preventScroll:true});
  };
}
function loadPickerEdition(){
  const edition=pickerEdition;
  void versionCatalog(edition).then(()=>{if(!picker.hidden&&pickerEdition===edition)renderPicker();})
    .catch(error=>{
      if(picker.hidden||pickerEdition!==edition)return;
      if(releaseMenu?.ids().some(id=>(releaseMenu?.local?.get(id)?.edition??versionEdition(id))===edition)){
        renderPicker();text('notice',String(error));
      }else versions.textContent=String(error);
    });
}
function renderReleaseModes(){
  releaseModes.hidden=!releaseMenu?.project||!!current?.legacy;
  releaseModes.replaceChildren();
  if(releaseMenu?.chooseFamily){
    releaseModes.hidden=false;
    releaseModes.append(option(t('allFamilies'),!trigger.value,()=>finishRelease(()=>releaseMenu?.chooseFamily?.(''))),
      option(t('project.versionFamilies'),false,()=>finishRelease(()=>releaseMenu?.chooseFamily?.(family))));
    return;
  }
  if(releaseMenu?.catalog){
    const editions=typeof releaseMenu.editions==='function'?releaseMenu.editions():releaseMenu.editions??editionOptions;
    releaseModes.hidden=editions.length===1;
    for(const edition of editions)releaseModes.append(option(editionName(edition),pickerEdition===edition,()=>{
      pickerEdition=edition;family='';pendingVersion='';renderReleaseModes();renderReleaseActions();renderPicker();loadPickerEdition();
    }));
  }
  if(!releaseMenu?.project||current?.legacy)return;
  for(const all of [false,true])releaseModes.append(option(t(all?'project.allVersions':'project.ownedVersions'),all===allProjectVersions,()=>{
    allProjectVersions=all;pendingVersion='';renderReleaseModes();renderReleaseActions();renderPicker();search.focus({preventScroll:true});
    if(all)void loadVersions().catch(error=>text('notice',String(error)));
  }));
}
function catalogVersionIds(){
  return [...new Set([...ids,...[...pickerSources].filter(([id,row])=>
    row.ref.edition!=='java'||row.ref.channel!=='release'||ids.includes(id)).map(([id])=>id)])];
}
bindRelease('version',{catalog:true,editions:()=>importing?['java']:editionOptions,
  ids:()=>catalogVersionIds().filter(id=>!importing||versionEdition(id)==='java'),
  status:true,badge:id=>id===latest?t('project.latestBadge'):'',choose:id=>finishRelease(()=>selected(id))});
function chooseClientFamily(name:string,query=''){
  setReleaseButton(element<HTMLButtonElement>('client-family'),name,'allFamilies');
  field('client-search').value=query;drawAvailable();
}
bindRelease('client-family',{ids:()=>clientIds,status:true,chooseFamily:chooseClientFamily,choose:id=>finishRelease(()=>chooseClientFamily(group(id),id))});
setReleaseButton(element<HTMLButtonElement>('client-family'),'','allFamilies');
bindRelease('convert-target',{catalog:true,ids:conversionTargets,choose:id=>finishRelease(()=>{
  const row=pickerSources.get(id);
  if(row?.ref.edition==='bedrock')ConversionWizard.openPack(current,row);
  else {setReleaseButton(trigger,id);targets();}
})});
bindRelease('current-version',{
  catalog:true,project:true,ids:()=>projectReleaseCandidates((current?.versionIds??[]).map(variantPickerId),
    allProjectVersions?catalogVersionIds().filter(id=>!projectVariantForCatalog(current,id)):[],allProjectVersions),
  label:id=>{const variantId=pickerVariantId(id);return current&&variantId!==undefined?projectVersionLabel(current,variantId):pickerVersionLabel(id);},
  badge:id=>allProjectVersions&&pickerVariantId(id)!==undefined?' · '+t('project.ownedVersions'):'',
  choose:id=>{
    const variantId=pickerVariantId(id)??projectVariantForCatalog(current,id);
    if(variantId!==undefined){finishRelease(()=>{if(variantId!==current?.version)void task(()=>changeProject(async()=>showPack(await request<PackView>('switchVersion',variantId))));});return;}
    pendingVersion=id;renderReleaseActions();
    for(const button of Array.from(versions.querySelectorAll<HTMLButtonElement>('button')))button.setAttribute('aria-pressed',String(button.value===id));
    place();releaseActions.querySelector('button')?.focus();
  },
});
for(const [id,editions] of [
  ['pc-version',editionOptions],['pc-source-version',editionOptions],['pc-base-version',['bedrock']],['mcv-version',editionOptions],
] as [string,VersionEdition[]][]){
  bindRelease(`${id}-picker`,{catalog:true,editions,initialEdition:()=>id==='pc-version'?field('pc-edition').value as VersionEdition:
    id==='pc-source-version'?field('pc-source-edition').value as VersionEdition:editions[0],ids:()=>catalogVersionIds().filter(version=>
    id!=='pc-base-version'||pickerSources.get(version)?.ref.channel==='release'),choose:version=>finishRelease(()=>{
    if(id.startsWith('pc-')){
      ConversionWizard.chooseCatalogVersion(id,versionText(version),versionEdition(version),pickerSources.get(version));
      return;
    }
    if(id==='mcv-version'){
      const format=element<HTMLSelectElement>('mcv-target-format');
      if(format.value==='java'||format.value==='bedrock'){
        format.value=versionEdition(version)==='java'?'java':'bedrock';
        window.uiDropdown.sync(format);
        format.dispatchEvent(new Event('change'));
      }
    }
    const input=field(id);
    input.value=versionText(version);
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('change'));
  })});
}
search.oninput=renderPicker;picker.onpointermove=event=>{lastPoint={x:event.clientX,y:event.clientY};};versions.onpointerenter=()=>clearTimeout(timer);picker.onpointerleave=()=>clearTimeout(timer);
document.addEventListener('pointerdown',event=>{if(!picker.contains(event.target as Node)&&event.target!==trigger)closePicker();});picker.addEventListener('focusout',event=>{if(event.relatedTarget&&!picker.contains(event.relatedTarget as Node))closePicker();});
picker.onkeydown=event=>{const target=event.target as HTMLElement;if(event.key==='Escape'&&!picker.hidden){event.preventDefault();event.stopPropagation();closePicker();trigger.focus();}else if(event.key==='Enter'&&target===search){event.preventDefault();versions.querySelector('button')?.click();}else if(event.key==='ArrowRight'&&families.contains(target)){target.click();versions.querySelector('button')?.focus();}else if(event.key==='ArrowLeft'&&versions.contains(target)){families.querySelector<HTMLElement>('[aria-pressed=true]')?.focus();}else if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();const next=target===search?versions.firstElementChild:event.key==='ArrowDown'?target.nextElementSibling:target.previousElementSibling;if(next instanceof HTMLButtonElement)next.focus();}};
window.addEventListener('resize',place);window.addEventListener('scroll',event=>{if(!(event.target instanceof Node&&picker.contains(event.target)))place();},true);
function targets(){
  const button=element<HTMLButtonElement>('convert-target');
  const available=conversionTargets().filter(id=>versionEdition(id)==='java');
  setReleaseButton(button,available.includes(button.value)?button.value:available[0]??'');
  button.disabled=!current;
  const version=activeJavaVersion(),mode=element<HTMLSelectElement>('conversion-mode');
  const before=builtInVersions.find(entry=>entry.id===version),after=builtInVersions.find(entry=>entry.id===button.value);
  const overlay=mode.querySelector<HTMLOptionElement>('option[value="overlay"]')!;
  overlay.disabled=!!before&&!!after&&(!before.features.packOverlays&&!after.features.packOverlays||JSON.stringify(before.format)===JSON.stringify(after.format));
  mode.disabled=!version||version==='compatible';
  if(overlay.disabled||mode.disabled)mode.value='direct';
  window.uiDropdown.sync(mode);
  element<HTMLButtonElement>('convert').disabled=!current||!available.length||version==='compatible';
}
async function loadVersions(){const data=await request<Catalog>('releases');choices=data.convertible;ids=[...new Set([...data.projectIds,...builtInVersions.map(profile=>profile.id).reverse()])];latest=ids.includes(data.latest)?data.latest:ids[0]??'';if(!picker.hidden)renderPicker();targets();text('catalog-status',()=>t('project.releaseCatalog',{source:t(data.offline?'settings.clients.offlineCatalog':'settings.clients.officialCatalog'),version:latest,suffix:choices.includes(latest)?'':t('project.conversionUnverified')}));}
click('versions',async()=>{await loadVersions();await versionCatalog('java',true);if(!picker.hidden)renderPicker();});
click('download',async()=>{
  const id=field('version').value,row=pickerSources.get(id);
  if(row&&(row.ref.edition!=='java'||row.ref.channel!=='release')){
    text('catalog-status',t('settings.clients.downloading'));
    try{if(await ensureVersionSource(row))text('catalog-status',t('graph.cached'));}
    catch(error){text('catalog-status',String(error));}
    return;
  }
  const queued=await request<string>('download',id);
  text('notice',t('settings.clients.queuedVersion',{version:queued}));await syncDownloads();
});void syncDownloads();window.setInterval(()=>{if(currentScreenId==='settings-screen'||panel.open||downloads.jobs.some(activeJob))void syncDownloads().then(drawAvailable);},1000);
click('convert',async()=>{
  const target=field('convert-target').value,row=pickerSources.get(target);
  if(current?.edition==='bedrock'){ConversionWizard.openPack(current,row??target);return;}
  const result=await request<{destination:string;review:number}|null>('convert',target,field('conversion-mode').value,row?.ref);
  if(result)text('notice',t('project.conversionReview',{count:result.review,path:result.destination}));
});
const draftTitle=()=>importing?t('project.createFromPack'):t('project.createNewPack');
function screen(id:string){currentScreenId=id;if(id!=='library')clearResourcePreview();closePicker();for(const view of ['landing','opening','draft','library','settings-screen','resource-relations'])element(view).hidden=view!==id;
  syncWorkspaceNavigation();
  text('crumb',()=>id==='draft'?draftTitle():id==='library'?t(workspaceModes[currentWorkspaceMode].title):id==='opening'?t('openProject'):id==='settings-screen'?t('settings'):id==='resource-relations'?t('graph.title'):t('home'));syncStatusHint();
  syncDrawingPage();
  if(id==='library'){
    if(current)StudioPages.init(document.querySelector<HTMLElement>('#library .project-head')!);
    initWorkspaceMode(currentWorkspaceMode);
    if(currentWorkspaceMode==='pack-info'&&(packInfoRoot!==current?.root||packInfoState?.version!==current?.version))void loadPackInfoStudio();
  }
  else if(id==='draft')StudioPages.init(element(id));
  window.scrollTo(0,0);}
async function task(work:()=>Promise<void>){if(busy)return;busy=true;document.querySelector('main')!.setAttribute('aria-busy','true');text('notice',()=>t('status.working'),true);element('problem').hidden=true;try{await work();if(element('notice').classList.contains('progress'))text('notice','');}catch(error){const problem=element('problem'),message=error instanceof Error?error.message:String(error),diagnostic=error instanceof WorkbenchError?error.diagnostic:message;record(diagnostic);text('reason',diagnostic);text('error-summary',message);problem.hidden=false;element('retry-location').hidden=element('draft').hidden;text('notice','');problem.focus({preventScroll:true});}finally{busy=false;document.querySelector('main')!.removeAttribute('aria-busy');}}
function click(id:string,work:()=>Promise<void>){element(id).addEventListener('click',()=>void task(work));}
let activeKey='';
function keyNamespace(key:string){return /^(?:[^/]+\/)?assets\/([^/]+)\//.exec(key)?.[1]??'';}
function keyTextureFolder(key:string){return /^assets\/[^/]+\/textures\/(.+)\/[^/]+$/.exec(key)?.[1]??'';}
function syncTileSelection(){
  for(const browser of resourceBrowsers.values())browser.browser.select();
}
let treeCreate:{mode:'ns'|'folder';tab?:WorkbenchDock.Tab;view:PackView;namespace:string;folder:string}|null=null;
function openTreeCreate(mode:'ns'|'folder'){
  if(!current)return;
  const tab=activePackBrowser(),{namespace,folder}=packBrowserLocation(tab);
  treeCreate={mode,tab,view:current,namespace,folder};
  const box=element('tree-create-box'),inp=field('tree-create-input');
  text('tree-create-label',mode==='ns'?t('resource.newNamespaceHint'):t('resource.newFolderUnder',{namespace,folder:folder?folder+'/':''}));
  inp.placeholder=mode==='ns'?t('resource.namespaceExample'):t('resource.folderExample');
  inp.value='';
  box.hidden=false;
  inp.focus();
}
element('ns-add-btn').onclick=()=>openTreeCreate('ns');
element('folder-add-btn').onclick=()=>openTreeCreate('folder');
element('tree-create-cancel').onclick=()=>{element('tree-create-box').hidden=true;};
element('tree-create-ok').onclick=()=>void task(async()=>{
  const target=treeCreate;
  if(!target||!current||current.root!==target.view.root||current.version!==target.view.version)return;
  const raw=field('tree-create-input').value.trim();
  if(!raw)throw new Error(t('resource.nameRequired'));
  if(target.mode==='ns'){
    const updated=await request<PackView>('createNamespace',raw);
    if(current?.root!==target.view.root||current.version!==target.view.version)return;
    if(target.tab){target.tab.state.namespace=raw;target.tab.state.folder=`assets/${raw}`;}
    element('tree-create-box').hidden=true;
    showPack(updated,false);
    text('notice',t('resource.namespaceCreated',{name:raw}));
  }else{
    const {namespace,folder}=target,base=folder?`${folder}/${raw}`:raw;
    const updated=await request<PackView>('createTextureFolder',namespace,base);
    if(current?.root!==target.view.root||current.version!==target.view.version)return;
    if(target.tab){target.tab.state.namespace=namespace;target.tab.state.folder=`assets/${namespace}/textures/${base}`;}
    element('tree-create-box').hidden=true;
    showPack(updated,false);
    text('notice',t('resource.folderCreated',{namespace,folder:base}));
  }
  resourceDock?.save();
});
field('tree-create-input').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();element('tree-create-ok').click();}else if(e.key==='Escape'){element('tree-create-box').hidden=true;}});
let inspectorTemplateSource:ResourceSource|null=null;
async function inspectTexture(key:string,isMissing:boolean,source:ResourceSource|null=null){
  clearResourcePreview();activeKey=key;syncTileSelection();element('inspect-empty').hidden=true;element('inspect-detail').hidden=false;
  const sequence=resourcePreviewSequence;
  inspectorTemplateSource=source;
  text('inspect-name',key.split('/').pop()||key);text('inspect-path',key);text('inspect-namespace',t('resource.namespaceSummary',{name:keyNamespace(key)}));
  for(const id of ['rename','move','duplicate','delete'])element(`inspect-${id}`).hidden=isMissing||Boolean(current?.legacy);
  syncProjectInspector(key);
  const img=element<HTMLImageElement>('inspect-img'),ref=element<HTMLImageElement>('inspect-ref');
  img.removeAttribute('src');ref.removeAttribute('src');
  element<HTMLButtonElement>('inspect-edit').disabled=isMissing;
  element<HTMLButtonElement>('inspect-reveal').disabled=isMissing;
  element('inspect-pixel').hidden=isMissing;
  syncTextureMcmetaButton('inspect-edit-mcmeta',isMissing?null:current,key);
  element('inspect-draft-blank').hidden=!isMissing;
  element('inspect-draft-ref').hidden=!isMissing;
  img.hidden=isMissing;ref.hidden=true;
  const view=current;
  const active=()=>view&&current?.root===view.root&&current.version===view.version&&sequence===resourcePreviewSequence&&activeKey===key;
  if(!isMissing&&view){void request<string|null>('resource:preview',{root:view.root,version:view.version},key).then(data=>{if(data&&active()){img.src=data;img.hidden=false;}}).catch(()=>{});}
  text('inspect-ref-label',()=>t('resource.loadingVanillaRef'));
  element<HTMLButtonElement>('inspect-draft-ref').disabled=!source;
  const reference=source&&view?request<ResourceSourcePreview>('resource:sourcePreview',sourceContext(view),source,key).then(result=>result.dataUrl??null):request<string|null>('reference',key);
  const referenceReady=reference.then(data=>{
    if(!active()||inspectorTemplateSource!==source)return false;
    if(data){ref.src=data;ref.hidden=false;element<HTMLButtonElement>('inspect-draft-ref').disabled=false;text('inspect-ref-label',()=>t('vanillaRef'));}
    else text('inspect-ref-label',()=>t('noVanillaRef'));
    return Boolean(data);
  }).catch(()=>{if(active()&&inspectorTemplateSource===source)text('inspect-ref-label',()=>t('resource.vanillaRefError'));return false;});
  if(view&&isModelPreviewableKey(key))void loadInspectorModelPreview(view,key,source?source.id||source.kind:undefined,sequence);
  return referenceReady;
}
let resourceAudio='',resourceSelection='',resourcePreviewSequence=0;
let inspectorModelMini:{dispose():void}|null=null;
function disposeInspectorModelPreview(){
  if(inspectorModelMini){inspectorModelMini.dispose();inspectorModelMini=null;}
  const card=document.getElementById('inspector-model-card');
  if(card)card.hidden=true;
  const vp=document.getElementById('inspector-model-viewport');
  if(vp)vp.replaceChildren();
  const slots=document.getElementById('inspector-model-slots');
  if(slots)slots.replaceChildren();
}
function isModelPreviewableKey(key:string):boolean{
  const lower=key.toLowerCase();
  if(lower.endsWith('.geo.json'))return true;
  if(lower.endsWith('.bbmodel'))return true;
  if(lower.endsWith('.json')&&/(^|\/)(?:models|blockstates)\//.test(lower))return true;
  if(lower.endsWith('.png')&&/(^|\/)textures\/entity\//.test(lower))return true;
  return false;
}
async function loadInspectorModelPreview(view:PackView|null,key:string,source:string|undefined,sequence:number){
  const modelsApi=window.workbench?.models;
  const cw=window.creatorWorkspace;
  const card=document.getElementById('inspector-model-card');
  const vpHost=document.getElementById('inspector-model-viewport');
  const slotsEl=document.getElementById('inspector-model-slots');
  if(!modelsApi||!cw||!card||!vpHost||!slotsEl)return;
  try{
    const res=view?await modelsApi.previewPackModel({root:view.root,version:view.version,key,source})
      :await request<{ok:boolean;value:OpenedModelPayload}>('source:browsePreview',source,key,true);
    if(!res.ok||current?.root!==view?.root||current?.version!==view?.version||sequence!==resourcePreviewSequence)return;
    const payload=res.value;
    disposeInspectorModelPreview();
    card.hidden=false;
    inspectorModelMini=cw.mountMiniPreview(vpHost,payload);
    const entries=Object.entries(payload.ir.textures||{});
    if(entries.length){
      const title=document.createElement('div');title.className='inspector-model-slots-title';
      title.textContent=t('inspector.linkedTextures');slotsEl.append(title);
      for(const [slot,val] of entries.slice(0,4)){
        const row=document.createElement('div');row.className='inspector-slot-row';
        const nm=document.createElement('span');nm.className='inspector-slot-name';nm.textContent='#'+slot;
        const vl=document.createElement('span');vl.className='inspector-slot-val';vl.textContent=val;
        row.append(nm,vl);slotsEl.append(row);
      }
    }
    const paintBtn=document.getElementById('inspector-open-creator-paint');
    const prevBtn=document.getElementById('inspector-open-creator-preview');
    if(paintBtn)paintBtn.hidden=!view;
    if(prevBtn)prevBtn.hidden=!view;
    if(!view)return;
    if(paintBtn)paintBtn.onclick=()=>{setWorkspaceMode('draw');void cw.openFromPack({root:view.root,version:view.version,key,source,subMode:'paint'});};
    if(prevBtn)prevBtn.onclick=()=>{setWorkspaceMode('draw');void cw.openFromPack({root:view.root,version:view.version,key,source,subMode:'preview'});};
  }catch{}
}
const resourceKinds={texture:'resource.kind.texture',text:'resource.kind.text',audio:'resource.kind.audio',binary:'resource.kind.binary'};
function formatBytesShort(bytes:number):string{
  if(bytes<1024)return `${bytes} B`;
  if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KB`;
  return `${(bytes/(1024*1024)).toFixed(2)} MB`;
}
function clearResourcePreview(){
  resourcePreviewSequence++;resourceSelection='';inspectorTemplateSource=null;element('generic-detail').hidden=true;disposeInspectorModelPreview();
  const audio=element<HTMLAudioElement>('resource-audio');audio.pause();audio.removeAttribute('src');audio.hidden=true;
  const sourceText=element('resource-source-text');sourceText.hidden=true;sourceText.textContent='';
  if(resourceAudio){URL.revokeObjectURL(resourceAudio);resourceAudio='';audio.load();}
}
function textureMcmetaAction(view:PackView,key:string){
  const image=view.entries.find(entry=>entry.key===key);
  if(image?.kind!=='texture'||!(/\.png$/i.test(key)&&(key.startsWith('assets/')||image.overlay)))return null;
  const sidecar=key+'.mcmeta';
  const exists=view.entries.some(entry=>entry.key===sidecar);
  return {sidecar,exists,label:exists?'resource.openTextureMcmeta':'resource.createTextureMcmeta'};
}
function syncTextureMcmetaButton(id:string,view:PackView|null|undefined,key:string){
  const action=view?textureMcmetaAction(view,key):null;
  const button=element<HTMLButtonElement>(id);
  button.hidden=!action;
  if(action){
    if(id==='inspect-edit-mcmeta'){
      button.dataset.i18nTitle=button.dataset.i18nAriaLabel=action.label;
      button.title=t(action.label);button.setAttribute('aria-label',button.title);
    }else text(id,()=>t(action.label));
  }
}
const openingTextureMcmeta=new Set<string>();
async function openTextureMcmeta(view:PackView,key:string){
  const sameView=(other:PackView|null|undefined)=>other?.root===view.root&&other.version===view.version;
  if(!sameView(current)||!current||element<HTMLDialogElement>('resource-text-editor').open)return;
  const action=textureMcmetaAction(current,key);
  if(!action)return;
  const {sidecar,exists}=action;
  if(exists){await editResourceText(current,sidecar);return;}
  const pending=JSON.stringify([view.root,view.version,sidecar]);
  if(openingTextureMcmeta.has(pending))return;
  openingTextureMcmeta.add(pending);
  try{
    const ctx={root:view.root,version:view.version};
    const result=await window.studio['resource:writeText'](ctx,sidecar,'{}\n',undefined,{createIfMissing:true}) as
      {ok:boolean;code?:string;messageKey?:string;error?:string};
    if(!sameView(current))return;
    const conflict=result.code==='EEXIST'||result.code==='resource.error.conflict'||result.messageKey==='resource.error.conflict';
    if(!result.ok&&!conflict)throw new Error(result.error);
    const next=await request<PackView>('refresh');
    if(!sameView(current)||!sameView(next))return;
    if(!next.entries.some(entry=>entry.key===sidecar))throw new Error(result.error??t('resource.error.conflict'));
    showPack(next,false);
    if(resourceSelection===key&&!element('generic-detail').hidden){
      const item=next.entries.find(entry=>entry.key===key);
      if(item)appendResourceActions(element('generic-actions'),next,item);
    }
    await editResourceText(next,sidecar);
  }catch(error){
    if(sameView(current))text('notice',String(error));
  }finally{openingTextureMcmeta.delete(pending);}
}
function resourceActions(view:PackView,item:ResourceEntry){
  const items:Array<[string,()=>void]>=[];
  if(item.kind==='texture'&&item.overlay)items.push(['resource.enlargeComparison',()=>void openResourceCompare(view,item.key,item.overlay)]);
  if(item.capabilities.textEdit)items.push(['resource.editText',()=>void editResourceText(view,item.key)]);
  if(item.capabilities.pixelEdit)items.push(['editInternal',()=>void openPixelEditor(item.key,false,false)]);
  const sidecar=textureMcmetaAction(view,item.key);
  if(sidecar)items.push([sidecar.label,()=>void openTextureMcmeta(view,item.key)]);
  items.push(
    ['revealFile',()=>{void request<string>('resource:locate',view,item.key).then(file=>request('revealPath',file.replace(/[\\/][^\\/]+$/,''))).catch(err=>text('notice',String(err)));}],
    ['copyPath',()=>{void request('copy',item.key).then(()=>text('notice',t('resource.pathCopied'))).catch(err=>text('notice',String(err)));}]
  );
  for(const operation of ['rename','move','duplicate','delete'] as const)if(item.capabilities[operation])items.push([textureActions[operation],()=>void openResourceOperation(view,item,operation)]);
  return items;
}
function appendResourceActions(container:HTMLElement,view:PackView,item:ResourceEntry,menu=false){
  container.replaceChildren();
  for(const [key,action] of resourceActions(view,item)){const button=document.createElement('button');button.type='button';button.textContent=t(key);if(menu)button.setAttribute('role','menuitem');button.onclick=()=>{if(menu)container.hidden=true;action();};container.append(button);}
}
async function showResourceDetail(view:PackView,item:ResourceEntry){
  clearResourcePreview();const sequence=resourcePreviewSequence;resourceSelection=item.key;
  const active=()=>current?.root===view.root&&current.version===view.version&&sequence===resourcePreviewSequence;
  element('inspect-empty').hidden=true;element('inspect-detail').hidden=true;element('generic-detail').hidden=false;
  text('inspect-name',item.key.split('/').at(-1)!);text('generic-path',item.key);text('generic-meta',()=>t('resource.fileSummary',{kind:t(resourceKinds[item.kind]),size:item.size}));text('generic-status','');
  const image=element<HTMLImageElement>('resource-image');image.hidden=true;image.removeAttribute('src');
  appendResourceActions(element('generic-actions'),view,item);
  if(isModelPreviewableKey(item.key))void loadInspectorModelPreview(view,item.key,undefined,sequence);
  try{
    if(item.kind==='texture'){const url=await request<string|null>('resource:preview',{root:view.root,version:view.version},item.key);if(url&&active()){image.src=url;image.hidden=false;}}
    if(item.capabilities.textEdit){
      const result=await request<{text:string}>('resource:readText',{root:view.root,version:view.version},item.key);
      if(!active())return;
      const preview=element('resource-source-text');preview.textContent=result.text;preview.hidden=false;
    }
    if(item.capabilities.audioPreview){const raw=await request<{data:number[]}>('resource:readAudio',view,item.key);if(!active())return;
      resourceAudio=URL.createObjectURL(new Blob([Uint8Array.from(raw.data??raw as unknown as Uint8Array)],{type:'audio/ogg'}));
      const audio=element<HTMLAudioElement>('resource-audio');audio.src=resourceAudio;audio.hidden=false;}
  }catch(error){if(sequence===resourcePreviewSequence)text('generic-status',String(error));}
}
let genericOperationSubmitting=false,genericOperationSession:symbol|undefined;
function lockDialogControls(dialog:HTMLDialogElement){
  const controls=Array.from(dialog.querySelectorAll<HTMLButtonElement|HTMLInputElement|HTMLSelectElement>('button,input,select'))
    .map(control=>({control,disabled:control.disabled}));
  for(const {control} of controls)control.disabled=true;
  return ()=>{for(const {control,disabled} of controls)control.disabled=disabled;};
}
function checkTextureTarget(from:string|null,to:string,approvedKeys:readonly string[]=[]){
  const occupied=window.pixelEditor?.textureTargetOccupant(from,to);
  if(occupied&&!approvedKeys.includes(occupied))throw new Error(t('resource.error.openTextureTarget',{path:occupied}));
}
async function openResourceOperation(view:PackView,item:ResourceEntry,operation:TextureAction){
  if(current?.root!==view.root||current.version!==view.version)return;
  const dialog=element<HTMLDialogElement>('generic-operation'),target=field('generic-target');
  if(dialog.open||genericOperationSubmitting)return;
  const session=genericOperationSession=Symbol();
  const active=()=>dialog.open&&genericOperationSession===session&&current?.root===view.root&&current.version===view.version;
  const dot=item.key.lastIndexOf('.'),index=dot>item.key.lastIndexOf('/')?dot:item.key.length;target.value=operation==='duplicate'?item.key.slice(0,index)+'_copy'+item.key.slice(index):item.key;
  element('generic-target-row').hidden=operation==='delete';
  text('generic-operation-title',()=>t(textureActions[operation]));text('generic-operation-message',()=>operation==='delete'?t('resource.confirmDelete',{path:item.key}):t('resource.noReferenceRewrite'));
  const submit=element<HTMLButtonElement>('generic-operation-save');
  dialog.dataset.variant=operation==='delete'?'choice':'form';
  submit.classList.toggle('danger',operation==='delete');
  submit.classList.toggle('primary',operation!=='delete');
  text('generic-operation-status','');
  submit.onclick=async()=>{
    if(!active()||genericOperationSubmitting)return;
    genericOperationSubmitting=true;
    const unlock=lockDialogControls(dialog);
    try{
      const approval=operation==='delete'?await window.pixelEditor?.approveTextureChanges([item.key]):undefined;
      if(approval===null||!active())return;
      const next=operation==='delete'?undefined:target.value.trim();
      if(next)checkTextureTarget(item.key,next);
      const updated=await request<PackView>('resource:operate',{root:view.root,version:view.version},operation,item.key,next);
      if(!active())return;
      if(approval)await approval.closeAfterWrite([item.key]);
      if(!active())return;
      if((item.kind==='texture'||item.capabilities.projectMode)&&operation!=='duplicate')await window.pixelEditor?.rebindTexture(item.key,next??null);
      if(!active())return;
      dialog.close();reselectResourceEntries(item.key,next??null);clearResourcePreview();resetInspector();showPack(updated,false);
      if(inspectorBrowserId)activateResourceBrowser(resourceDock?.tabs().find(tab=>tab.id===inspectorBrowserId));
    }catch(error){if(active())text('generic-operation-status',String(error));}
    finally{genericOperationSubmitting=false;unlock();}
  };
  dialog.showModal();
  if(operation==='delete')element('generic-operation-cancel').focus();
  else target.focus();
}
let textDocument:{view:PackView;key:string;rev:string;saved:string}|undefined,textSaving=false;
let spriteWorkspace:ReturnType<typeof McmetaWorkspace.create>|undefined,rceSyncingVisual=false;
element('resource-text-fmt-bar').append(
  window.mcFormat.createFormatToolbar(()=>element<HTMLTextAreaElement>('resource-text-input'),{allowHex:true})
);
let rceFmtBarOpen=false;
element('resource-text-fmt-toggle').onclick=()=>{
  rceFmtBarOpen=!rceFmtBarOpen;
  element('resource-text-fmt-bar').hidden=!rceFmtBarOpen;
  element('resource-text-fmt-toggle').setAttribute('aria-pressed',String(rceFmtBarOpen));
};
element('resource-text-copy-path').onclick=()=>{
  if(!textDocument)return;
  void request('copy',textDocument.key).then(()=>text('notice',t('resource.pathCopied'))).catch(err=>text('notice',String(err)));
};
function syncRceCursor():void{
  const input=element<HTMLTextAreaElement>('resource-text-input');
  const pos=input.selectionStart??0;
  const before=input.value.slice(0,pos).split('\n');
  const ln=before.length,col=(before[before.length-1]?.length??0)+1;
  text('resource-text-cursor',`Ln ${ln}, Col ${col}`);
}
function syncRceHighlight(errorLine=0):void{
  const input=element<HTMLTextAreaElement>('resource-text-input');
  const pre=element('resource-text-highlight');
  const gutter=element('resource-text-gutter');
  const key=textDocument?.key??'';
  const lang=window.mcFormat.detectSyntaxLang(key);
  pre.innerHTML=window.mcFormat.highlightCode(input.value,lang);
  const lineCount=Math.max(1,input.value.split('\n').length);
  const spans:HTMLElement[]=[];
  for(let i=1;i<=lineCount;i++){
    const sp=document.createElement('span');
    sp.textContent=String(i);
    if(i===errorLine)sp.className='err-line';
    spans.push(sp);
  }
  gutter.replaceChildren(...spans);
  pre.scrollTop=input.scrollTop;
  pre.scrollLeft=input.scrollLeft;
  gutter.scrollTop=input.scrollTop;
}
function syncRceMcPreview():void{
  const wrap=element('resource-text-preview-wrap'),box=element('resource-text-mc-preview');
  const input=element<HTMLTextAreaElement>('resource-text-input');
  const key=(textDocument?.key??'').toLowerCase();
  const raw=input.value;
  if(key==='pack.mcmeta'){
    try{
      const parsed=JSON.parse(raw);
      if(parsed?.pack?.description!==undefined){
        wrap.hidden=false;
        window.mcFormat.renderFormatted(box,parsed.pack.description,{defaultColor:'#AAAAAA'});
        return;
      }
    }catch{}
  }
  const component=window.mcFormat.parseJsonComponent(raw);
  if(component!==undefined){
    wrap.hidden=false;
    window.mcFormat.renderFormatted(box,component,{defaultColor:'#FFFFFF',highlightPlaceholders:true});
    return;
  }
  if(window.mcFormat.hasFormatting(raw,false)||key.includes('/texts/')||key.endsWith('.lang')){
    const sample=raw.split(/\r?\n/).slice(0,6).join('\n');
    if(sample.trim()){
      wrap.hidden=false;
      window.mcFormat.renderFormatted(box,sample,{defaultColor:'#FFFFFF',highlightPlaceholders:true});
      return;
    }
  }
  wrap.hidden=true;
  box.replaceChildren();
}
function populateMcmetaVisualFromCode():boolean{
  const input=element<HTMLTextAreaElement>('resource-text-input');
  let data:Record<string,any>;
  try{data=JSON.parse(input.value);if(!data||typeof data!=='object'||Array.isArray(data))return false;}catch{return false;}
  rceSyncingVisual=true;
  try{
    const scaling=data.gui?.scaling;
    const guiGroup=element('rce-gui-type').closest('fieldset');
    if(guiGroup)guiGroup.hidden=!textDocument?.key.includes('/textures/gui/')&&data.gui===undefined;
    const sType=typeof scaling?.type==='string'?scaling.type.replace(/^minecraft:/,''):'none';
    const typeSel=element<HTMLSelectElement>('rce-gui-type');
    typeSel.value=['stretch','tile','nine_slice'].includes(sType)?sType:'none';
    window.uiDropdown.sync(typeSel);
    field('rce-gui-w').value=String(scaling?.width??16);
    field('rce-gui-h').value=String(scaling?.height??16);
    const b=scaling?.border;
    const bl=typeof b==='number'?b:(b?.left??2),br=typeof b==='number'?b:(b?.right??2),bt=typeof b==='number'?b:(b?.top??2),bb=typeof b==='number'?b:(b?.bottom??2);
    field('rce-gui-bl').value=String(bl);field('rce-gui-br').value=String(br);field('rce-gui-bt').value=String(bt);field('rce-gui-bb').value=String(bb);
    element<HTMLInputElement>('rce-gui-inner').checked=Boolean(scaling?.stretch_inner);
    element('rce-gui-dims').hidden=typeSel.value!=='tile'&&typeSel.value!=='nine_slice';
    element('rce-gui-borders').hidden=typeSel.value!=='nine_slice';
    element('rce-gui-inner-row').hidden=typeSel.value!=='nine_slice';

    const anim=data.animation;
    element<HTMLInputElement>('rce-anim-enable').checked=Boolean(anim&&typeof anim==='object');
    field('rce-anim-ft').value=String(anim?.frametime??1);
    field('rce-anim-w').value=anim?.width!==undefined?String(anim.width):'';
    field('rce-anim-h').value=anim?.height!==undefined?String(anim.height):'';
    element<HTMLInputElement>('rce-anim-interp').checked=Boolean(anim?.interpolate);

    const tex=data.texture;
    element<HTMLInputElement>('rce-tex-blur').checked=Boolean(tex?.blur);
    element<HTMLInputElement>('rce-tex-clamp').checked=Boolean(tex?.clamp);
    return true;
  }finally{rceSyncingVisual=false;}
}
function applyMcmetaVisualToCode(event:Event):void{
  if(rceSyncingVisual)return;
  const input=element<HTMLTextAreaElement>('resource-text-input');
  let data:Record<string,any>;
  try{data=JSON.parse(input.value);if(!data||typeof data!=='object'||Array.isArray(data))return;}catch{return;}
  const id=(event.currentTarget as HTMLElement).id;
  const before=JSON.stringify(data);
  const object=(value:any):Record<string,any>=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  const checked=(key:string)=>element<HTMLInputElement>(key).checked;
  const number=(key:string,min:number,fallback:number)=>Math.max(min,Math.trunc(Number(field(key).value)||fallback));
  const sType=element<HTMLSelectElement>('rce-gui-type').value;
  element('rce-gui-dims').hidden=sType!=='tile'&&sType!=='nine_slice';
  element('rce-gui-borders').hidden=sType!=='nine_slice';
  element('rce-gui-inner-row').hidden=sType!=='nine_slice';
  if(id.startsWith('rce-gui-')){
    const gui=object(data.gui),scaling=object(gui.scaling);
    if(id==='rce-gui-type'&&sType==='none'){
      if(Object.hasOwn(gui,'scaling')){
        delete gui.scaling;
        if(!Object.keys(gui).length)delete data.gui;
      }
    }else if(sType!=='none'){
      if(id==='rce-gui-type'){
        const previousType=typeof scaling.type==='string'?scaling.type.replace(/^minecraft:/,''):'';
        if(previousType===sType)return;
        scaling.type=sType;
        if(sType==='stretch'){delete scaling.width;delete scaling.height;}
        else{
          scaling.width??=number('rce-gui-w',1,16);
          scaling.height??=number('rce-gui-h',1,16);
        }
        if(sType==='nine_slice')scaling.border??=2;
        else{delete scaling.border;delete scaling.stretch_inner;}
      }else if(id==='rce-gui-w'||id==='rce-gui-h'){
        scaling[id==='rce-gui-w'?'width':'height']=number(id,1,16);
      }else if(id==='rce-gui-inner'){
        scaling.stretch_inner=checked(id);
      }else{
        const edges:Record<string,string>={'rce-gui-bl':'left','rce-gui-br':'right','rce-gui-bt':'top','rce-gui-bb':'bottom'};
        const border=typeof scaling.border==='number'?scaling.border:2;
        scaling.border={left:border,right:border,top:border,bottom:border,...object(scaling.border),[edges[id]]:number(id,0,0)};
      }
      gui.scaling=scaling;
      data.gui=gui;
    }
  }else if(id.startsWith('rce-anim-')){
    if(id==='rce-anim-enable'&&!checked(id))delete data.animation;
    else if(checked('rce-anim-enable')){
      const animation=object(data.animation);
      if(id==='rce-anim-enable')animation.frametime??=number('rce-anim-ft',1,1);
      if(id==='rce-anim-ft')animation.frametime=number(id,1,1);
      if(id==='rce-anim-w'||id==='rce-anim-h'){
        const key=id==='rce-anim-w'?'width':'height';
        if(field(id).value)animation[key]=number(id,1,1);else delete animation[key];
      }
      if(id==='rce-anim-interp')animation.interpolate=checked(id);
      data.animation=animation;
    }
  }else if(id==='rce-tex-blur'||id==='rce-tex-clamp'){
    const texture=object(data.texture),key=id==='rce-tex-blur'?'blur':'clamp';
    if(checked(id)||Object.hasOwn(texture,key))texture[key]=checked(id);
    if(Object.keys(texture).length)data.texture=texture;
  }
  if(before===JSON.stringify(data))return;
  input.value=JSON.stringify(data,null,2)+'\n';
  checkTextDraft();
}
for(const id of ['rce-gui-type','rce-gui-w','rce-gui-h','rce-gui-bl','rce-gui-br','rce-gui-bt','rce-gui-bb','rce-gui-inner','rce-anim-enable','rce-anim-ft','rce-anim-w','rce-anim-h','rce-anim-interp','rce-tex-blur','rce-tex-clamp']){
  element(id).addEventListener('input',applyMcmetaVisualToCode);
  element(id).addEventListener('change',applyMcmetaVisualToCode);
}
function validateResourceText():{errorKey:string;line:number;col:number}{
  const input=element<HTMLTextAreaElement>('resource-text-input'),key=textDocument?.key??'';
  if(/\.(json|mcmeta)$/i.test(key)){
    let value;
    try{value=JSON.parse(input.value);}
    catch(err){
      const loc=window.mcFormat.locateJsonError(input.value,err instanceof Error?err.message:String(err));
      return {errorKey:'resource.error.json',line:loc.line,col:loc.column};
    }
    if(key==='pack.mcmeta'&&(!value?.pack||typeof value.pack!=='object'||Array.isArray(value.pack))){
      return {errorKey:'project.error.invalidPackMeta',line:1,col:1};
    }
  }
  return {errorKey:'',line:0,col:0};
}
async function editResourceText(view:PackView,key:string){
  const dialog=element<HTMLDialogElement>('resource-text-editor');if(dialog.open)return;
  try{const data=await request<{text:string;rev:string}>('resource:readText',view,key);if(current?.root!==view.root||current.version!==view.version||dialog.open)return;
    const input=element<HTMLTextAreaElement>('resource-text-input');input.value=data.text;textDocument={view,key,rev:data.rev,saved:input.value};
    const lang=window.mcFormat.detectSyntaxLang(key);
    const isSidecar=/\.png\.mcmeta$/i.test(key);
    text('resource-text-title',key.split('/').pop()||t('resource.editText'));
    text('resource-text-lang-badge',isSidecar?'MCMETA':lang.toUpperCase());
    const entry=view.entries.find(e=>e.key===key);
    const iconName=entry?.icon||(key==='pack.mcmeta'?'filePackMeta':isSidecar?'fileMcmeta':'fileText');
    element('resource-text-icon').innerHTML=window.i18n.icon(iconName)||window.i18n.icon('fileText');
    dialog.classList.toggle('with-sprite',isSidecar);
    if(isSidecar){
      const identity={root:view.root,version:view.version};
      spriteWorkspace=McmetaWorkspace.create({
        version:view.version,load:()=>request('resource:sidecarImage',identity,key),
        mutate:change=>{
          if(!textDocument||textDocument.key!==key||textSaving)return;
          let draft;
          try{draft=JSON.parse(input.value);}catch{return;}
          if(!draft||typeof draft!=='object'||Array.isArray(draft))return;
          change(draft);input.value=JSON.stringify(draft,null,2)+'\n';checkTextDraft();syncRceCursor();
        },
      });
    }
    text('resource-text-path',key);text('resource-text-status','');
    const statusEl=element('resource-text-status');statusEl.classList.remove('is-error','is-ok');
    element('resource-text-format').hidden=!/\.(json|mcmeta)$/i.test(key);
    dialog.showModal();input.focus();checkTextDraft();syncRceCursor();
  }catch(error){text('notice',String(error));}
}
type ResourceDraftIssue={severity:'error'|'warn';message:string;blocking:boolean};
let textValidationTimer=0,textValidationRun=0;
const needsVersionValidation=(key:string)=>key==='pack.mcmeta'||key.endsWith('.png.mcmeta');
function matchesTextDraft(draft:NonNullable<typeof textDocument>,value:string):boolean{
  return textDocument===draft&&current?.root===draft.view.root&&current.version===draft.view.version
    &&element<HTMLTextAreaElement>('resource-text-input').value===value;
}
function showTextDraftIssues(issues:ResourceDraftIssue[]):void{
  const statusEl=element('resource-text-status'),blocking=issues.some(issue=>issue.blocking);
  statusEl.classList.toggle('is-error',blocking);
  if(issues.length)statusEl.classList.remove('is-ok');
  text('resource-text-status',issues.map(issue=>issue.message).join(' · '));
}
function checkTextDraft(preview=true){
  clearTimeout(textValidationTimer);
  const run=++textValidationRun;
  const {errorKey,line,col}=validateResourceText();
  const statusEl=element('resource-text-status');
  statusEl.classList.toggle('is-error',Boolean(errorKey));
  if(errorKey)statusEl.classList.remove('is-ok');
  text('resource-text-status',errorKey?()=>(line>0?`${t(errorKey)} (Ln ${line}, Col ${col})`:t(errorKey)):'');
  syncRceHighlight(line);
  syncRceMcPreview();
  if(spriteWorkspace){
    const valid=!errorKey&&populateMcmetaVisualFromCode();
    for(const group of Array.from(element('resource-text-visual-pane').querySelectorAll('fieldset')))group.disabled=!valid;
    spriteWorkspace.update(element<HTMLTextAreaElement>('resource-text-input').value);
    if(!valid&&!errorKey){
      statusEl.classList.add('is-error');text('resource-text-status',()=>t('rce.panes.objectRequired'));
      return false;
    }
  }
  const draft=textDocument;
  if(preview&&!errorKey&&draft&&needsVersionValidation(draft.key)){
    const value=element<HTMLTextAreaElement>('resource-text-input').value;
    textValidationTimer=window.setTimeout(async()=>{
      try{
        const issues=await request<ResourceDraftIssue[]>('resource:validateText',draft.view,draft.key,value);
        if(run===textValidationRun&&matchesTextDraft(draft,value))showTextDraftIssues(issues);
      }catch(error){
        if(run===textValidationRun&&matchesTextDraft(draft,value))text('resource-text-status',String(error));
      }
    },180);
  }
  return !errorKey;
}
async function saveResourceText(){
  if(!textDocument||textSaving||!checkTextDraft(false))return;
  const draft=textDocument,value=element<HTMLTextAreaElement>('resource-text-input').value;textSaving=true;
  try{
    if(needsVersionValidation(draft.key)){
      const issues=await request<ResourceDraftIssue[]>('resource:validateText',draft.view,draft.key,value);
      if(!matchesTextDraft(draft,value))return;
      if(issues.some(issue=>issue.blocking)){showTextDraftIssues(issues);return;}
    }
    if(!matchesTextDraft(draft,value))return;
    const result=await window.studio['resource:writeText'](draft.view,draft.key,value,draft.rev) as {ok:boolean;value:{rev:string;size:number};code?:string;error?:string};
    if(!result.ok){element('resource-text-status').classList.add('is-error');text('resource-text-status',result.code==='resource.error.conflict'?()=>t('resource.error.conflict'):result.error??'');return;}
    draft.rev=result.value.rev;draft.saved=value;
    if(!matchesTextDraft(draft,value))return;
    const statusEl=element('resource-text-status');statusEl.classList.remove('is-error');statusEl.classList.add('is-ok');
    text('resource-text-status',()=>t('resource.textSaved'));
    if(draft.key==='pack.mcmeta')void refreshHeaderPackSummary();
  }catch(error){text('resource-text-status',String(error));}finally{textSaving=false;}
}
async function closeTextDraft(){
  const dialog=element<HTMLDialogElement>('resource-text-editor'),draft=textDocument;
  if(textSaving||!dialog.open)return;
  const input=element<HTMLTextAreaElement>('resource-text-input'),value=input.value;
  if(draft&&value!==draft.saved){
    const accepted=await confirmDiscardDraft();
    if(!accepted||!dialog.open||textSaving||textDocument!==draft||input.value!==value)return;
  }
  discardTextDraft();
}
function discardTextDraft(){
  textValidationRun++;clearTimeout(textValidationTimer);
  spriteWorkspace?.close();spriteWorkspace=undefined;
  const dialog=element<HTMLDialogElement>('resource-text-editor');
  if(dialog.open)dialog.close();
  textDocument=undefined;
}
const rceInputEl=element<HTMLTextAreaElement>('resource-text-input');
rceInputEl.oninput=()=>{checkTextDraft();syncRceCursor();};
rceInputEl.addEventListener('scroll',()=>{
  element('resource-text-highlight').scrollTop=rceInputEl.scrollTop;
  element('resource-text-highlight').scrollLeft=rceInputEl.scrollLeft;
  element('resource-text-gutter').scrollTop=rceInputEl.scrollTop;
});
rceInputEl.addEventListener('click',syncRceCursor);
rceInputEl.addEventListener('keyup',syncRceCursor);
rceInputEl.addEventListener('keydown',e=>{
  if(e.key==='Tab'&&!e.ctrlKey&&!e.metaKey&&!e.altKey){
    e.preventDefault();
    const s=rceInputEl.selectionStart??0,end=rceInputEl.selectionEnd??0;
    rceInputEl.value=rceInputEl.value.slice(0,s)+'  '+rceInputEl.value.slice(end);
    rceInputEl.setSelectionRange(s+2,s+2);
    rceInputEl.dispatchEvent(new Event('input',{bubbles:true}));
  }
});
element('resource-text-format').onclick=()=>{if(!checkTextDraft())return;const input=element<HTMLTextAreaElement>('resource-text-input');input.value=JSON.stringify(JSON.parse(input.value),null,2)+'\n';checkTextDraft();};
element('resource-text-save').onclick=()=>void saveResourceText();
element('resource-text-close').onclick=closeTextDraft;
element<HTMLDialogElement>('resource-text-editor').oncancel=event=>{event.preventDefault();closeTextDraft();};
element('resource-text-editor').onkeydown=event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();void saveResourceText();}};
const genericOperationDialog=element<HTMLDialogElement>('generic-operation');
element('generic-operation-cancel').onclick=()=>{if(!genericOperationSubmitting)genericOperationDialog.close();};
genericOperationDialog.addEventListener('cancel',event=>{if(genericOperationSubmitting)event.preventDefault();});
genericOperationDialog.addEventListener('close',()=>{if(!genericOperationDialog.open)genericOperationSession=undefined;});
type ResourceSource={kind:'template'|'external'|'bedrock';id?:string};
type ResourceSourcePreview={kind:ResourceBrowser.Kind;dataUrl?:string;text?:string;revision?:string};
type TemplateMode='missing'|'full';
type ResourceTabConfig={id:string;kind:'pack'|'template';mode?:TemplateMode;sourceIds?:string[];officialRef?:CatalogSourceRef};
type TemplateSourceConfig={id:string;kind:'directory'|'zip'|'jar';name:string;path:string};
type TemplateIssue={id:string;name:string;error:string};
type ResourceTabSettings={tabs:ResourceTabConfig[]|null;defaults:ResourceTabConfig[];sources:TemplateSourceConfig[];issues:TemplateIssue[];sourceDiagnostics?:{id:string;status:string;ref?:ModelArchiveSourceRef}[]};
type TemplateIndex={keys:string[];available:boolean;sourceIds:Record<string,string>;issues:TemplateIssue[]};
type ResourcePanel={tab:WorkbenchDock.Tab;browser:ReturnType<typeof ResourceBrowser.create>;request:number;signature?:string;index?:TemplateIndex};
const resourceBrowsers=new Map<string,ResourcePanel>();
const relationScreen=element('resource-relations');
document.querySelector('main')!.append(relationScreen);
let relationReturn='library';
let relationOpener:HTMLElement|null=null;
let relationTemplateTabId:string|undefined;
const graphPlugins:ResourceRelations.Options['plugins']=()=>request('stage4:rules:list');
const graphAction:ResourceRelations.Options['action']=(action,node,filters)=>void task(async()=>{
  const view=current;
  if(action==='relations'){relationView.open(node,filters);return;}
  if(currentScreenId==='resource-relations')screen('library');
  if(!view){
    const tab=activeBrowseTab;
    if(tab&&node.key&&action==='details'){
      tab.state.selected=node.key;
      resourceBrowsers.get(tab.id)?.browser.select();
      showDockInspector(tab);
      activateBrowseTab(tab);
    }
    return;
  }
  if(action==='notes'&&node.familyId&&!node.key){
    return openPackNotes(true,undefined,{scope:'family',familyId:node.familyId,projectId:view.projectId??view.root});
  }
  const key=node.key;
  if(!key){
    if(action==='notes')return openPackNotes(false,undefined,null);
    return;
  }
  const item=packResourceEntry(view,key),candidate=node.source??node.candidates?.[0];
  const source:ResourceSource|undefined=candidate&&candidate.id!=='pack'?
    candidate.id.startsWith('bedrock:')?{kind:'bedrock',id:candidate.id}:
    {kind:'template',id:candidate.id==='template'?undefined:candidate.id}:undefined;
  if(action==='notes'){
    const ref=source?(candidate?.revision?{projectId:view.projectId??view.root,variantId:view.version,
      resourceKey:key,sourceRevision:candidate.revision,sourceId:source.id??'template'}:null):packNoteTarget(view,key);
    return openPackNotes(!!ref,undefined,ref??null);
  }
  if(action==='canvas'){
    if(node.kind==='texture'&&!source&&item?.capabilities.pixelEdit){
      await openPixelEditor(key,false,false,'project');
    }else if(node.kind==='texture'&&source){
      setWorkspaceMode('manage');await beginTemplateDraft(view,key,source);
    }else if(node.kind==='model'||node.kind==='geometry'){
      const creator=window.creatorWorkspace;
      if(creator){setWorkspaceMode('draw');await creator.openFromPack({root:view.root,version:view.version,key,source:source&&(source.id??source.kind)});}
    }
    return;
  }
  setWorkspaceMode('manage');
  showDockInspector(activePackBrowser()??resourceDock?.tabs().find(tab=>tab.kind==='template'));
  if(source){
    await inspectBrowserSource(undefined,view,{key,kind:ResourceBrowser.kindFor(key)},source);
  }else if(item){
    const tab=activePackBrowser();
    if(tab){
      resourceDock?.activate(tab.id);
      pickBrowserItem(tab,item);
    }else await showResourceDetail(view,item);
  }
});
function graphLoad(query:ResourceRelations.Query,templateTabId?:string,browseId=activeBrowseTab?.state.sourceId){
  if(!current&&!browseId)return Promise.reject(new Error(t('graph.chooseVersion')));
  return request<ResourceRelations.Result>(query.nodeId?'resource:graph-expand':'resource:graph-search',
    current?{...sourceContext(current),templateTabId}:{browseId},query);
}
const relationView=ResourceRelations.mount(relationScreen,{load:query=>graphLoad(query,relationTemplateTabId),plugins:graphPlugins,action:graphAction,readOnly:()=>!current},()=>{
  if(currentScreenId!=='resource-relations'){
    relationReturn=currentScreenId;
    relationOpener=document.activeElement instanceof HTMLElement?document.activeElement:null;
  }
  screen('resource-relations');
},()=>{
  screen(relationReturn);
  relationOpener?.focus();
});
element('open-resource-relations').onclick=()=>{relationTemplateTabId=undefined;relationView.open();};
element('open-selected-relations').onclick=()=>{
  const key=resourceSelection||activeKey;
  const tab=resourceBrowsers.get(inspectorBrowserId)?.tab;
  relationTemplateTabId=tab?.kind==='template'?tab.id:undefined;
  relationView.open(key?{id:`resource:${key}`,key,name:key,kind:ResourceBrowser.kindFor(key),missing:false,drawn:false,repair:false,noted:false}:undefined);
};
element('open-tool-notes').onclick=()=>{
  if(current)void task(()=>openPackNotes(false));
  else element('creator-project-notes').click();
};
const sourceCenter=element<HTMLDialogElement>('version-source-center');
function sourceSelect(id:string){return element<HTMLSelectElement>(id);}
let sourceCenterRows:CatalogSourceRow[]=[],sourceCenterEpoch=0;
let sourceCenterInternational:CatalogSourceRow[]=[];
const sourceEdition=()=>sourceSelect('version-source-edition').value;
function sourceCenterKey(row:CatalogSourceRow){return row.key??catalogSourceIdentity(row.ref);}
function catalogOption(row:CatalogSourceRow){
  return new Option([catalogVersionLabel(row.ref,row),...(row.ref.distribution==='netease'?[]:[channelName(row.ref.channel,row.ref.edition)]),
    t(row.cached?'graph.cached':row.downloadable?'available':'graph.unavailable')].join(' · '),sourceCenterKey(row));
}
function searchSourceCenter(){
  const list=sourceSelect('version-source-list'),previous=list.value,channel=sourceSelect('version-source-channel').value;
  const query=field('version-source-search').value.trim().toLowerCase();
  list.replaceChildren(new Option(t('graph.chooseVersion'),''),...sourceCenterRows.flatMap(row=>
    (!channel||row.ref.channel===channel)&&
    `${catalogVersionLabel(row.ref,row)} ${row.ref.channel} ${channelName(row.ref.channel,row.ref.edition)}`.toLowerCase().includes(query)?[catalogOption(row)]:[]));
  if(Array.from(list.options).some(option=>option.value===previous))list.value=previous;
  syncSourceSelection();
}
function syncSourceSelection(){
  const value=sourceSelect('version-source-list').value;
  const row=sourceCenterRows.find(row=>sourceCenterKey(row)===value);
  const root=sourceSelect('version-source-root');
  root.hidden=!row?.roots?.length;
  root.replaceChildren(new Option(t('creator.archive.root'),'-'),...(row?.roots??[]).map(path=>new Option(path||'/',path)));
  root.value=row?.root??'-';
  element<HTMLButtonElement>('version-source-download').disabled=!row?.downloadable||row.cached;
}
async function loadSourceCenter(refresh=false,preferred?:CatalogSourceRef){
  const epoch=++sourceCenterEpoch,edition=sourceEdition();
  const list=sourceSelect('version-source-list'),base=sourceSelect('version-source-base'),preview=sourceSelect('version-source-preview');
  const previous=[list,base,preview].map(select=>sourceCenterRef(select.id));
  text('version-source-status',t('graph.loading'));
  element('version-source-netease').hidden=edition!=='netease';
  try{
    const [catalog,international]=await Promise.all([
      loadVersionCatalog(edition as VersionEdition,refresh),
      edition==='netease'?versionCatalog('bedrock',refresh):Promise.resolve([])]);
    if(epoch!==sourceCenterEpoch)return;
    sourceCenterRows=catalog.versions;
    sourceCenterInternational=international;
    const channelSelect=sourceSelect('version-source-channel'),previousChannel=channelSelect.value;
    const channels=[...new Set(sourceCenterRows.map(row=>row.ref.channel))];
    channelSelect.hidden=edition==='netease';
    channelSelect.replaceChildren(new Option(t('graph.allChannels'),''),...channels.map(channel=>new Option(channelName(channel,edition),channel)));
    if(channels.includes(previousChannel))channelSelect.value=previousChannel;
    const populate=(select:HTMLSelectElement,channel:string|undefined,previousRef?:CatalogSourceRef)=>{
      const rows=channel?international:sourceCenterRows;
      select.replaceChildren(new Option(t('graph.chooseVersion'),''),...rows.flatMap(row=>
        !channel||row.ref.channel===channel?[catalogOption(row)]:[]));
      const prior=previousRef&&rows.find(row=>catalogSourceIdentity(row.ref)===catalogSourceIdentity(previousRef));
      if(prior&&Array.from(select.options).some(option=>option.value===sourceCenterKey(prior)))select.value=sourceCenterKey(prior);
    };
    populate(list,undefined,preferred??previous[0]);populate(base,'release',previous[1]);populate(preview,'preview',previous[2]);
    searchSourceCenter();
    text('version-source-status',catalog.offline?t('graph.offline'):edition==='netease'&&!catalog.versions.length?t('graph.configureNetease'):'');
  }catch(error){
    if(epoch===sourceCenterEpoch)text('version-source-status',String(error));
  }
}
function sourceCenterRef(id:string){
  const value=sourceSelect(id).value;
  return (id==='version-source-list'?sourceCenterRows:sourceCenterInternational).find(row=>sourceCenterKey(row)===value)?.ref;
}
function openSourceCenter(edition?:VersionEdition,ref?:CatalogSourceRef){
  if(edition){sourceSelect('version-source-edition').value=edition;window.uiDropdown.sync(sourceSelect('version-source-edition'));}
  if(ref){field('version-source-search').value='';sourceSelect('version-source-channel').value='';}
  if(!sourceCenter.open)sourceCenter.showModal();
  void loadSourceCenter(false,ref);
}
element('open-version-sources').onclick=()=>openSourceCenter();
for(const button of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-settings-source-edition]'))){
  button.onclick=()=>{
    settingsEdition=button.dataset.settingsSourceEdition as VersionEdition;
    syncSettingsEditionUi();
    if(cachedOnly){renderCachedVersions(downloads.local);void loadVersionCatalog(settingsEdition,false);}
    else if(settingsCatalogRows.has(settingsEdition)){
      const rows=settingsCatalogRows.get(settingsEdition)??[],offline=settingsCatalogOffline.get(settingsEdition)??false;
      text('client-catalog',()=>settingsEdition==='netease'&&!rows.length
        ?t('graph.configureNetease')
        :t('settings.clients.releaseCount',{source:t(offline?'settings.clients.offlineCatalog':'settings.clients.officialCatalog'),count:rows.length}));
      drawAvailable();
    }else void refreshClients(false);
  };
}
document.addEventListener('configure-netease-source',()=>openSourceCenter('netease'));
element('version-source-close').onclick=()=>sourceCenter.close();
element('version-source-refresh').onclick=()=>void loadSourceCenter(true);
sourceSelect('version-source-edition').onchange=()=>void loadSourceCenter();
sourceSelect('version-source-channel').onchange=searchSourceCenter;
field('version-source-search').oninput=searchSourceCenter;
sourceSelect('version-source-list').onchange=()=>{
  const ref=sourceCenterRef('version-source-list');
  if(ref?.distribution==='netease')field('version-source-netease-name').value=ref.gameVersion;
  syncSourceSelection();
};
async function ensureVersionSource(row:CatalogSourceRow):Promise<CatalogSourceRow|null>{
  if(row.cached)return row;
  if(!row.downloadable){
    text(currentScreenId==='draft'?'catalog-status':'notice',t(row.ref.distribution==='netease'?'graph.configureNetease':'graph.unavailable'));
    if(row.ref.distribution==='netease')openSourceCenter('netease');
    return null;
  }
  const downloaded=await request<CatalogSourceRow>('source:download',{ref:row.ref});
  if(downloaded.reason){text(currentScreenId==='draft'?'catalog-status':'notice',t('graph.unavailable'));return null;}
  const warning=languageWarning(downloaded.languageIssues);
  if(warning)text(currentScreenId==='draft'?'catalog-status':'notice',warning);
  const ready={...row,...downloaded,cached:true};
  pickerSources.set(catalogId(row.ref),ready);
  pickerCatalogs.delete(row.ref.edition);
  return ready;
}
element('version-source-download').onclick=()=>void task(async()=>{
  const ref=sourceCenterRef('version-source-list');
  if(!ref){text('version-source-status',t('graph.chooseVersion'));return;}
  text('version-source-status',t('settings.clients.downloading'));
  const root=sourceSelect('version-source-root').value;
  try{const result=await request<CatalogSourceRow>('source:download',{ref,root:root==='-'?undefined:root});pickerCatalogs.delete(sourceEdition() as VersionEdition);await loadSourceCenter();
    const row=sourceCenterRows.find(item=>catalogSourceIdentity(item.ref)===catalogSourceIdentity(ref));
    if(row?.cached)text('version-source-status',[t('graph.cached'),languageWarning(result.languageIssues)].filter(Boolean).join(' · '));
    else if(row?.reason)text('version-source-status',t(`creator.source.${row.reason}`));}
  catch(error){text('version-source-status',String(error));}
});
element('version-source-compare').onclick=()=>void task(async()=>{
  const baseBedrock=sourceCenterRef('version-source-base'),preview=sourceCenterRef('version-source-preview');
  const neteaseVersion=field('version-source-netease-name').value.trim();
  const selected=sourceCenterRef('version-source-list');
  const neteaseSource=selected?.distribution==='netease'&&selected.digest&&selected.gameVersion===neteaseVersion?selected:undefined;
  if((!baseBedrock&&!neteaseSource)||!preview||!neteaseVersion){text('version-source-status',t('graph.chooseVersions'));return;}
  text('version-source-status',t('graph.loading'));
  const result=await request<{reason?:string;neteaseToRelease:{key:string;kind:string}[]|null;releaseToPreview:{key:string;kind:string}[]|null}>(
    'source:neteaseDiff',{neteaseVersion,neteaseSource,baseBedrock,preview,
      deltaLayers:versionSourceLayers.filter(layer=>layer.ref.gameVersion===neteaseVersion)});
  text('version-source-status',result.reason??'');
  const output=(id:string,rows:typeof result.neteaseToRelease)=>{
    const host=element(id);host.replaceChildren();
    if(!rows){host.textContent=t('graph.unavailable');return;}
    const list=document.createElement('ul');
    for(const {key,kind} of rows){const item=document.createElement('li');item.textContent=`${t(`graph.change.${kind}`)} · ${key}`;list.append(item);}
    host.append(document.createTextNode(t('graph.resultCount',{count:rows.length})),list);
  };
  output('version-source-first-diff',result.neteaseToRelease);
  output('version-source-second-diff',result.releaseToPreview);
});
const versionSourceLayers:{ref:CatalogSourceRef;root?:string;kind:'patch'}[]=[];
type PickedVersionArchive={ref:CatalogSourceRef;root?:string;roots?:string[];reason?:string};
let pendingVersionLayer:PickedVersionArchive|undefined;
function clearPendingVersionLayer(){
  pendingVersionLayer=undefined;
  element('version-source-layer-root-field').hidden=true;
  sourceSelect('version-source-layer-root').replaceChildren();
}
function addVersionLayer(archive:PickedVersionArchive){
  if(archive.reason){text('version-source-status',t(`creator.source.${archive.reason}`));return;}
  versionSourceLayers.push({ref:archive.ref,root:archive.root,kind:'patch'});
  text('version-source-layers',versionSourceLayers.map(layer=>layer.ref.sourceId.split(/[\\/]/).at(-1)).join(' · '));
  text('version-source-status','');
}
element('version-source-save-netease').onclick=()=>void task(async()=>{
  const neteaseVersion=field('version-source-netease-name').value.trim();
  const baseRef=sourceCenterRef('version-source-base');
  const base=sourceCenterInternational.find(row=>row.ref===baseRef);
  const deltaLayers=versionSourceLayers.filter(layer=>layer.ref.gameVersion===neteaseVersion);
  if(!neteaseVersion||!base||!deltaLayers.length){text('version-source-status',t('graph.configureNetease'));return;}
  text('version-source-status',t('graph.loading'));
  try{
    const ready=await ensureVersionSource(base);
    if(!ready){text('version-source-status',t('graph.unavailable'));return;}
    const saved=await request<CatalogSourceRef>('source:saveNetease',{neteaseVersion,baseBedrock:ready.ref,baseRoot:ready.root,deltaLayers});
    versionSourceLayers.length=0;
    clearPendingVersionLayer();
    text('version-source-layers','');
    pickerCatalogs.delete('netease');
    field('version-source-search').value='';
    await loadSourceCenter(false,saved);
    text('version-source-status',t('graph.cached'));
  }catch(error){text('version-source-status',String(error));}
});
element('version-source-add-layer').onclick=()=>void task(async()=>{
  const gameVersion=field('version-source-netease-name').value.trim();
  if(!gameVersion){text('version-source-status',t('graph.chooseVersions'));return;}
  clearPendingVersionLayer();
  const archive=await request<PickedVersionArchive|null>('source:pickArchive',{edition:'bedrock',gameVersion});
  if(!archive)return;
  if(archive.reason==='select-root'&&archive.roots?.length){
    pendingVersionLayer=archive;
    sourceSelect('version-source-layer-root').replaceChildren(new Option(t('creator.archive.root'),'-'),
      ...archive.roots.map(root=>new Option(root||'/',root)));
    element('version-source-layer-root-field').hidden=false;
    text('version-source-status',t('creator.source.select-root'));
    return;
  }
  addVersionLayer(archive);
});
sourceSelect('version-source-layer-root').onchange=()=>void task(async()=>{
  const pending=pendingVersionLayer,root=sourceSelect('version-source-layer-root').value;
  if(!pending||!pending.roots?.includes(root))return;
  const archive=await request<PickedVersionArchive|null>('source:archive',{ref:pending.ref,root});
  if(pending!==pendingVersionLayer||!archive)return;
  if(!archive.reason)clearPendingVersionLayer();
  addVersionLayer(archive);
});
element('version-source-clear-layers').onclick=()=>{
  clearPendingVersionLayer();
  versionSourceLayers.length=0;text('version-source-layers','');
};
window.studio?.onRulePluginsChanged?.(()=>{
  relationView.refresh();
  for(const panel of resourceBrowsers.values())panel.browser.refreshGraph();
});
window.studio?.onLanguageChanged?.(({version,lang})=>{
  const projectVersion=current?.variantRefs?.find(ref=>ref.variantId===current?.version)?.targetGameVersion??current?.version;
  for(const {tab,browser} of resourceBrowsers.values()){
    const ref=tab.kind==='browse'||tab.state.sourceIds?.includes('official')?tab.state.officialRef:undefined;
    const sourceVersion=ref?.gameVersion??browseSources.get(tab.state.sourceId)?.gameVersion??projectVersion;
    if(sourceVersion===version&&ref?.edition!=='bedrock'||tab.kind==='template'&&tab.state.sourceIds?.some((id:string)=>id!=='official'))browser.refreshGraph();
  }
  if(currentScreenId==='resource-relations')relationView.refresh();
  if(projectVersion===version&&currentWorkspaceMode==='mc-lang'&&!languageDraft.size&&field('mc-lang-code').value===lang)void languageAction('open');
});
const resourceInspector=element('inspector'),resourceDockHost=element('resource-browser-dock');
let resourceDock:ReturnType<typeof WorkbenchDock.mount>|null=null,resourceDockContext='',lastPackBrowser='pack',lastActiveTemplateTabId='';
let resourceDockLegacy=false;
let resourceSettings:ResourceTabSettings|null=null,resourceTabsWritten='',resourceTabsQueue=Promise.resolve();
let inspectorBrowserId='';
const packBrowserSnapshots=new WeakMap<PackView,{entries:ResourceBrowser.Entry[];content:string;keys:Set<string>;templateSignature:string}>();
let textureBadgeRevision=0;
const sourceContext=(view:PackView)=>({root:view.root,version:view.version});
const activePackBrowser=()=>resourceDock?.tabs().find(tab=>tab.kind==='pack'&&tab.id===lastPackBrowser)
  ??resourceDock?.tabs().find(tab=>tab.kind==='pack');
function syncResourceToolbar(){
  const button=document.getElementById('save-scope') as HTMLButtonElement|null;
  if(button)button.disabled=!activePackBrowser();
}
const labelOr=(key:string,fallback:string,values?:Record<string,string|number>)=>{
  const resolved=t(key,values);
  return !resolved||resolved===key?fallback:resolved;
};
const sourceForTab=(tab:WorkbenchDock.Tab,key:string):ResourceSource=>({kind:'template',id:resourceBrowsers.get(tab.id)?.index?.sourceIds[key]});
const packResourceEntry=(view:PackView,key:string)=>view.entries.find(entry=>entry.key===key);
const resourceNamespaceFrom=(folder:string)=>/^(?:[^/]+\/)?assets\/([^/]+)(?:\/|$)/.exec(folder)?.[1]??'';
function packBrowserLocation(tab=activePackBrowser()){
  const state=tab?.state as ResourceBrowser.State|undefined;
  const path=state?.folder??'';
  return {namespace:resourceNamespaceFrom(path)||state?.namespace||'minecraft',
    folder:/^(?:[^/]+\/)?assets\/[^/]+\/textures(?:\/(.+))?$/.exec(path)?.[1]??'',
    overlay:state?.overlay||(/^[^/]+(?=\/assets(?:\/|$))/.exec(path)?.[0]??'')};
}
function syncPackBrowserContext(tab:WorkbenchDock.Tab){
  if(tab.kind==='template'){lastActiveTemplateTabId=tab.id;return;}
  if(tab.kind!=='pack')return;
  lastPackBrowser=tab.id;
}
function reselectResourceEntries(previous:string,next:string|null){
  return reselectResourceEntriesBatch(new Map([[previous,next]]));
}
function reselectResourceEntriesBatch(paths:Map<string,string|null>){
  let inspectorTab:WorkbenchDock.Tab|undefined;
  for(const tab of resourceDock?.tabs()??[]){
    const next=tab.kind==='pack'?paths.get(tab.state.selected):undefined;
    if(next===undefined)continue;
    tab.state.selected=next??'';
    if(tab.id===inspectorBrowserId)inspectorTab=tab;
  }
  if(paths.size)resourceDock?.save();
  return inspectorTab;
}
function activateResourceBrowser(tab?:WorkbenchDock.Tab){
  if(!tab||tab.kind==='inspector')return;
  syncPackBrowserContext(tab);
  if(!current||!resourceDock?.tabs().some(item=>item.id==='inspector'))return;
  const view=current,key=tab.state.selected as string|undefined;
  if(key){
    const item=tab.kind==='pack'?packResourceEntry(view,key):undefined;
    const available=item||tab.kind==='template'&&resourceBrowsers.get(tab.id)?.index?.keys.includes(key);
    if(available){
      pickBrowserItem(tab,item??{key,kind:ResourceBrowser.kindFor(key)},false);
      return;
    }
  }
  inspectorBrowserId=tab.id;clearResourcePreview();resetInspector();
}
function packBrowserSnapshot(view:PackView){
  const previous=packBrowserSnapshots.get(view);if(previous)return previous;
  const dirs=(view.directories??[]).map(key=>({key,kind:'binary' as const,directory:true}));
  const keys=new Set(view.entries.map(entry=>entry.key));
  const result={entries:[...view.entries,...dirs],keys,
    content:JSON.stringify([view.namespaces,view.directories,view.overlays,view.entries.map(entry=>[entry.key,entry.revision])]),
    templateSignature:JSON.stringify([view.root,view.version,view.template,view.overlays,[...keys]])};
  packBrowserSnapshots.set(view,result);return result;
}
function showDockInspector(from?:WorkbenchDock.Tab){
  if(!resourceDock)return;
  const dock=resourceDock;
  if(dock.tabs().some(tab=>tab.id==='inspector')){
    if(!from||!dock.sameGroup(from.id,'inspector'))dock.activate('inspector');
  }
  else{
    dock.add({id:'inspector',kind:'inspector'},from?.id,true);
  }
}
function addResourceDirectoryTab(from:WorkbenchDock.Tab,folder:string){
  const state:ResourceBrowser.State={...structuredClone(from.state),folder,title:folder||from.state.title};
  resourceDock?.add({id:crypto.randomUUID(),kind:from.kind,state},from.id);
}
function addResourceTab(kind:'pack'|'template',mode:TemplateMode,beside?:string){
  const view=current;if(!view)return null;
  const tab:WorkbenchDock.Tab={id:crypto.randomUUID(),kind,state:kind==='pack'?{query:view.scope}:
    {mode,sourceIds:[...(resourceSettings?.defaults[1].sourceIds??['official'])]}};
  const added=resourceDock?.add(tab,beside)?tab:null;
  if(added&&kind==='template')lastActiveTemplateTabId=added.id;
  return added;
}
function openResourceTabMenu(target:WorkbenchDock.Tab){
  if(!current&&target.kind==='browse')syncBrowseSource(target);
  const anchor=Array.from(resourceDockHost.querySelectorAll<HTMLButtonElement>('[data-dock-add]')).find(button=>button.dataset.dockAdd===target.id);
  const menu=element('texture-menu');textureMenuTarget=undefined;
  appendBrowserActions(menu,current?[
    ['resource.browserPack',()=>addResourceTab('pack','missing',target.id)],
    ['resource.browserTemplate',()=>addResourceTab('template','missing',target.id)],
    ['resource.browserTemplateFull',()=>addResourceTab('template','full',target.id)]
  ]:[
    ['graph.chooseVersion',()=>element('browse-version').click()],
    ['resource.templateDirectory',()=>element('browse-directory').click()],
    ['resource.templateArchive',()=>element('browse-archive').click()]
  ],true);
  menu.hidden=false;
  const bounds=anchor?.getBoundingClientRect();
  menu.style.left=`${Math.max(0,Math.min(bounds?.left??0,innerWidth-menu.offsetWidth))}px`;
  menu.style.top=`${Math.max(0,Math.min(bounds?.bottom??0,innerHeight-menu.offsetHeight))}px`;
  menu.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});
}
type SourceThumbnailJob={id:string;group:string;view:PackView;source:ResourceSource;key:string;epoch:number;resolve:(url:string|null)=>void};
const sourceThumbnailJobs=new Map<string,SourceThumbnailJob>(),sourceThumbnailPending=new Map<string,Promise<string|null>>();
const sourceThumbnailCache=new Map<string,string|null>();
let sourceThumbnailTimer=0,sourceThumbnailActive=false,sourceThumbnailEpoch=0;
const sourceThumbnailGroup=(view:PackView,source:ResourceSource)=>JSON.stringify([view.root,view.version,source.kind,source.id,sourceThumbnailEpoch]);
const sourceThumbnailId=(group:string,key:string)=>JSON.stringify([group,key]);
function invalidateSourceThumbnails(){sourceThumbnailEpoch++;sourceThumbnailCache.clear();}
function scheduleSourceThumbnails(){
  if(!sourceThumbnailTimer&&!sourceThumbnailActive&&sourceThumbnailJobs.size){
    sourceThumbnailTimer=window.setTimeout(()=>void flushSourceThumbnails(),16);
  }
}
async function flushSourceThumbnails(){
  sourceThumbnailTimer=0;
  const first=sourceThumbnailJobs.values().next().value;if(!first)return;
  sourceThumbnailActive=true;
  const jobs=[...sourceThumbnailJobs.values()].filter(job=>job.group===first.group).slice(0,24);
  for(const job of jobs)sourceThumbnailJobs.delete(job.id);
  const active=()=>first.epoch===sourceThumbnailEpoch&&current?.root===first.view.root&&current.version===first.view.version;
  let result:Record<string,string|null>|null=null;
  try{
    if(active())result=await request<Record<string,string|null>>('resource:sourceThumbnails',sourceContext(first.view),first.source,jobs.map(job=>job.key));
  }catch{}finally{
    for(const job of jobs){
      const url=active()?result?.[job.key]??null:null;
      if(active()&&result){
        sourceThumbnailCache.set(job.id,url);
        if(sourceThumbnailCache.size>600){
          const oldest=sourceThumbnailCache.keys().next().value;
          if(oldest)sourceThumbnailCache.delete(oldest);
        }
      }
      sourceThumbnailPending.delete(job.id);job.resolve(url);
    }
    sourceThumbnailActive=false;scheduleSourceThumbnails();
  }
}
function sourceResourceThumbnail(view:PackView,source:ResourceSource,key:string):Promise<string|null>{
  const group=sourceThumbnailGroup(view,source),id=sourceThumbnailId(group,key);
  if(sourceThumbnailCache.has(id))return Promise.resolve(sourceThumbnailCache.get(id)??null);
  const pending=sourceThumbnailPending.get(id);if(pending)return pending;
  const promise=new Promise<string|null>(resolve=>{
    sourceThumbnailJobs.set(id,{id,group,view,source,key,resolve,epoch:sourceThumbnailEpoch});
    scheduleSourceThumbnails();
  });
  sourceThumbnailPending.set(id,promise);return promise;
}
async function prepareOfficialTemplateFromBrowser(view:PackView,tab:WorkbenchDock.Tab){
  if(current?.root!==view.root||current.version!==view.version)return;
  try{
    await request('resource:prepareOfficialTemplate',sourceContext(view),resourceTabFromDock(tab).officialRef);
    if(current?.root===view.root&&current.version===view.version)refreshConfiguredTemplates(current,tab.id);
  }catch(error){
    text('notice',String(error));
  }
}
function updateResourceBrowser(panel:ResourcePanel,view:PackView){
  const {tab,browser}=panel;
  const locale=window.i18n.locale();
  if(tab.kind==='pack'){
    const snapshot=packBrowserSnapshot(view);
    browser.update({rootPath:'',pathSource:t('resource.browserPackPathSource',{root:view.root,version:view.version}),entries:snapshot.entries,namespaces:view.namespaces,overlays:view.overlays?.map(entry=>entry.directory),
      revision:JSON.stringify([locale,textureBadgeRevision,snapshot.content])});
    return;
  }
  const config=resourceTabFromDock(tab);
  const signature=JSON.stringify([packBrowserSnapshot(view).templateSignature,config,sourceThumbnailEpoch]);
  const renderIndex=()=>{
    const index=panel.index,keys=index?.keys??[];
    const warning=index?.issues.map(issue=>`${issue.name} · ${issue.error}`).join(' · ');
    let emptyState:ResourceBrowser.EmptyState|undefined;
    if(index&&!keys.length){
      if(!config.sourceIds?.length){
        emptyState={
          message:labelOr('rb.empty.noSources','未勾选任何模板来源，请在模板设置中添加或勾选来源'),
          actionLabel:t('resource.templateSettings'),
          action:()=>void openTemplateSettings(tab)
        };
      }else if(index.available===false){
        const canDownloadOfficial=config.sourceIds.includes('official')&&(config.officialRef?
          config.officialRef.distribution!=='netease':view.version!=='compatible');
        emptyState=canDownloadOfficial
          ?{
            message:labelOr('rb.empty.officialIncomplete','原版客户端模板尚未下载就绪'),
            actionLabel:t('resource.templatePrepareOfficial'),
            action:()=>void prepareOfficialTemplateFromBrowser(view,tab)
          }
          :{
            message:warning||labelOr('rb.empty.sourceUnavailable','所选模板来源不可用，请检查模板设置'),
            actionLabel:t('resource.templateSettings'),
            action:()=>void openTemplateSettings(tab)
          };
      }
    }
    browser.update({rootPath:'',pathSource:t('resource.templatePathSource',{version:config.sourceIds?.includes('official')&&config.officialRef?config.officialRef.gameVersion:view.version}),available:index?.available,
      loading:!index,emptyState,message:warning||undefined,entries:keys.map(key=>({key,kind:ResourceBrowser.kindFor(key)})),
      revision:JSON.stringify([locale,panel.request,Boolean(index),signature])});
  };
  if(panel.signature===signature){renderIndex();return;}
  panel.signature=signature;panel.index=undefined;
  const requestId=++panel.request;
  const active=()=>panel.request===requestId&&current?.root===view.root&&current.version===view.version&&resourceBrowsers.get(tab.id)===panel;
  renderIndex();
  void request<TemplateIndex>('resource:templateIndex',sourceContext(view),config).then(index=>{
    if(active()){panel.index=index;renderIndex();}
  }).catch(error=>{
    if(active())browser.update({rootPath:'',entries:[],message:String(error)});
  });
}
type ImportStatus={key:string;exists:boolean;canEdit:boolean;revision:string};
let pendingResourceImport:{view:PackView;source:ResourceSource;key:string;openEditor:boolean;conflict?:ImportStatus}|null=null,sourceImportSubmitting=false;
const sourceImportDialog=element<HTMLDialogElement>('resource-source-import');
document.body.append(sourceImportDialog,element('resource-text-editor'),element('texture-menu'));
function showResourceImport(view:PackView,source:ResourceSource,key:string,draftTarget?:string,openEditor=draftTarget!==undefined){
  pendingResourceImport={view,source,key,openEditor};
  const input=field('resource-source-target');
  input.value=draftTarget??(/^(?:assets\/|[^/]+\/assets\/|pack\.(?:png|mcmeta)$)/.test(key)?key:`assets/${packBrowserLocation().namespace}/${key}`);
  element('resource-source-title').textContent=t(openEditor?'resource.copyAndEdit':'resource.browserImport');
  text('resource-source-status','');
  renderImportConflict();
  sourceImportDialog.showModal();
  input.focus();
}
async function beginTemplateDraft(view:PackView,key:string,source:ResourceSource={kind:'template'}){
  if(current?.root!==view.root||current.version!==view.version)return;
  const {overlay}=packBrowserLocation();
  showResourceImport(view,source,key,view.overlays?.some(entry=>entry.directory===overlay)?`${overlay}/${key}`:key);
}
async function openImportedTemplate(previous:PackView,updated:PackView,target:string,sourceKey:string,source?:ResourceSource){
  const entry=packResourceEntry(updated,target);
  invalidateThumb(target,previous);showPack(updated,false);
  if(entry?.capabilities.pixelEdit)return openPixelEditor(target,false,false,'raw',sourceKey,source);
  if(!entry?.capabilities.textEdit)throw new Error(t('resource.error.type'));
  await editResourceText(updated,target);
  return true;
}
function renderImportConflict(){
  const conflict=!!pendingResourceImport?.conflict;
  element('resource-source-submit').hidden=conflict;
  element('resource-source-existing').hidden=!pendingResourceImport?.conflict?.canEdit||!pendingResourceImport.openEditor;
  element('resource-source-overwrite').hidden=!conflict;
}
async function submitResourceImport(action:'check'|'edit'|'overwrite'){
  const pending=pendingResourceImport;
  if(!pending||sourceImportSubmitting)return;
  const ctx=sourceContext(pending.view),target=field('resource-source-target').value.trim();
  const valid=()=>sourceImportDialog.open&&pendingResourceImport===pending&&current?.root===ctx.root&&current.version===ctx.version;
  sourceImportSubmitting=true;
  const unlock=lockDialogControls(sourceImportDialog);
  try{
    const kind=ResourceBrowser.kindFor(target);
    if(pending.openEditor&&(!['texture','text'].includes(kind)||kind!==ResourceBrowser.kindFor(pending.key)))throw new Error(t('resource.error.type'));
    const options={resolveOverlay:pending.openEditor};
    let status=await request<ImportStatus>('resource:importStatus',ctx,target,options);
    if(!valid())return;
    if((action==='check'&&status.exists)||(action!=='check'&&status.revision!==pending.conflict?.revision)){
      if(!status.exists){
        pending.conflict=undefined;renderImportConflict();
        text('resource-source-status',t('resource.error.conflict'));return;
      }
      pending.conflict=status;renderImportConflict();
      text('resource-source-status',()=>t('resource.importExisting',{path:status.key}));return;
    }
    if(action==='edit'&&status.exists){
      pendingResourceImport=null;sourceImportDialog.close();
      if(kind==='texture')await openPixelEditor(status.key,false,false);
      else await editResourceText(current!,status.key);
      return;
    }
    const approval=action==='overwrite'&&kind==='texture'?await window.pixelEditor?.approveTextureChanges([status.key]):undefined;
    if(approval===null||!valid())return;
    if(approval?.saved){
      const refreshed=await request<ImportStatus>('resource:importStatus',ctx,target,options);
      if(!valid())return;
      if(!refreshed.exists||refreshed.key!==status.key){
        pending.conflict=refreshed.exists?refreshed:undefined;
        renderImportConflict();text('resource-source-status',t('resource.error.conflict'));return;
      }
      status=refreshed;pending.conflict=refreshed;
    }
    const updated=await request<PackView>('resource:importSource',ctx,pending.source,pending.key,target,{
      ...options,overwrite:action==='overwrite',expectedRevision:status.revision});
    if(!valid())return;
    if(approval)await approval.closeAfterWrite([status.key]);
    if(!valid())return;
    pendingResourceImport=null;sourceImportDialog.close();
    if(pending.openEditor)await openImportedTemplate(pending.view,updated,status.key,pending.key,pending.source);
    else showPack(updated,false);
    text('notice',t('resource.browserImported',{path:status.key}));
  }catch(error){
    if(pendingResourceImport===pending)text('resource-source-status',String(error));
    else if(!pendingResourceImport)text('notice',String(error));
  }finally{sourceImportSubmitting=false;unlock();}
}
element('resource-source-cancel').onclick=()=>{if(!sourceImportSubmitting)sourceImportDialog.close();};
sourceImportDialog.addEventListener('cancel',event=>{if(sourceImportSubmitting)event.preventDefault();});
sourceImportDialog.addEventListener('close',()=>{if(!sourceImportDialog.open)pendingResourceImport=null;});
field('resource-source-target').oninput=()=>{if(pendingResourceImport)pendingResourceImport.conflict=undefined;renderImportConflict();text('resource-source-status','');};
element('resource-source-existing').onclick=()=>void submitResourceImport('edit');
element('resource-source-overwrite').onclick=()=>void submitResourceImport('overwrite');
element<HTMLFormElement>('resource-source-form').onsubmit=event=>{event.preventDefault();void submitResourceImport('check');};
function browserSourceActions(tab:WorkbenchDock.Tab,view:PackView,entry:ResourceBrowser.Entry):[string,()=>void][]{
  const source=sourceForTab(tab,entry.key);
  const actions:[string,()=>void][]=[['resource.browserImport',()=>showResourceImport(view,source,entry.key)]];
  if(tab.kind==='template'&&['texture','text'].includes(entry.kind)){
    actions.unshift(['resource.copyAndEdit',()=>void beginTemplateDraft(view,entry.key,source)]);
    if(/^assets\/[^/]+\/textures\/.+\.png$/.test(entry.key)&&!packResourceEntry(view,entry.key))actions.push(['resource.blankCreate',()=>void openPixelEditor(entry.key,true,false)]);
  }
  return actions;
}
function appendBrowserActions(container:HTMLElement,actions:[string,()=>void][],menu=false){
  container.replaceChildren();
  for(const [label,action] of actions){
    const button=document.createElement('button');button.type='button';button.textContent=t(label);
    if(menu)button.setAttribute('role','menuitem');
    button.onclick=()=>{if(menu)container.hidden=true;action();};
    container.append(button);
  }
}
const directoryLabels={delete:'resource.delete',unpack:'resource.directoryUnpack',move:'resource.move',rename:'resource.rename',
  addFile:'resource.directoryAddFile',addFolder:'resource.directoryAddFolder'} as const;
type DirectoryOperation=keyof typeof directoryLabels;
type DirectoryPlan={id:string;operation:DirectoryOperation;folder:string;
  decisions:Record<'skip'|'overwrite',{groups:string[];originals:string[];destinations:string[]}>;
  groups:Array<{key:string;steps:Array<{from:string|null;to:string|null;kind:string}>}>;
  conflicts:Array<{group:string;path:string;replaceable:boolean}>};
type DirectoryChange={from:string;to:string|null};
const directoryDialog=element<HTMLDialogElement>('resource-directory-dialog');
type DirectoryImageSelection={id:string;images:Array<{name:string;width:number;height:number}>;preview:string|null};
let directoryDraft:{view:PackView;tabId:string;folder:string;operation:DirectoryOperation;plan?:DirectoryPlan;images?:DirectoryImageSelection;imageRequest?:symbol}|null=null;
const directoryName=field('resource-directory-input'),directoryMode=field('resource-directory-mode');
const directoryWidth=element<HTMLInputElement>('resource-directory-width'),directoryHeight=element<HTMLInputElement>('resource-directory-height');
const directoryPreset=element<HTMLSelectElement>('resource-directory-image-preset');
const directoryOpenImage=element<HTMLInputElement>('resource-directory-open-image');
function releaseDirectoryDraft(view:PackView,planId?:string,selectionId?:string){
  if(planId||selectionId)void request('resource:releaseDirectoryDraft',sourceContext(view),planId,selectionId).catch(()=>{});
}
function directoryPreviewAvailability(){
  const draft=directoryDraft;
  const requiresImages=draft?.operation==='addFile'&&['imageLocal','imageClipboard'].includes(directoryMode.value);
  element<HTMLButtonElement>('resource-directory-plan').disabled=Boolean(requiresImages&&(!draft?.images||draft.imageRequest));
}
function renderDirectoryImageControls(){
  const draft=directoryDraft,mode=draft?.operation==='addFile'?directoryMode.value:'',selection=draft?.images;
  element('resource-directory-image-size').hidden=mode!=='imageBlank';
  directoryWidth.disabled=directoryHeight.disabled=mode!=='imageBlank';
  const local=mode==='imageLocal',clipboard=mode==='imageClipboard';
  element('resource-directory-pick-images').hidden=!local;
  element('resource-directory-read-clipboard').hidden=!clipboard;
  for(const id of ['resource-directory-pick-images','resource-directory-read-clipboard']){
    element<HTMLButtonElement>(id).disabled=Boolean(draft?.imageRequest);
  }
  element('resource-directory-image-selection').hidden=!local&&!clipboard;
  const preview=element<HTMLImageElement>('resource-directory-image-thumbnail');
  preview.hidden=!selection?.preview;
  if(selection?.preview)preview.src=selection.preview;else preview.removeAttribute('src');
  const list=element('resource-directory-image-list');
  list.replaceChildren();list.hidden=!local||!selection;
  directoryName.disabled=Boolean(selection&&selection.images.length>1);
  if(selection){
    const [first]=selection.images;
    if(clipboard)text('resource-directory-image-summary',()=>t('resource.directoryImageDimensions',{width:first.width,height:first.height}));
    else text('resource-directory-image-summary',()=>t(selection.images.length>1?'resource.directoryImageBatch':'resource.directoryImageSelected',{count:selection.images.length}));
    if(local)for(const image of selection.images){
      const row=document.createElement('li');
      row.textContent=image.name;list.append(row);
    }
  }else text('resource-directory-image-summary',local||clipboard?()=>t(draft?.imageRequest?'resource.directoryImageLoading':
    clipboard?'resource.directoryClipboardEmpty':'resource.directoryImageSelectionRequired'):'');
  directoryPreviewAvailability();
}
function resetDirectoryPreview(){
  const draft=directoryDraft;
  if(!draft)return;
  releaseDirectoryDraft(draft.view,draft.plan?.id);draft.plan=undefined;
  const preview=element('resource-directory-preview');
  preview.replaceChildren();preview.hidden=true;
  element('resource-directory-plan').hidden=false;
  for(const id of ['resource-directory-skip','resource-directory-overwrite'])element(id).hidden=true;
  text('resource-directory-status','');
}
async function selectDirectoryImages(mode:'imageLocal'|'imageClipboard'){
  const draft=directoryDraft;
  if(!draft||draft.imageRequest)return;
  resetDirectoryPreview();
  releaseDirectoryDraft(draft.view,undefined,draft.images?.id);
  const imageRequest=Symbol();
  draft.images=undefined;draft.imageRequest=imageRequest;
  text('resource-directory-status','');renderDirectoryImageControls();
  const active=()=>directoryDraft===draft&&directoryDialog.open&&draft.imageRequest===imageRequest;
  try{
    const selection=await request<DirectoryImageSelection|null>('resource:selectDirectoryImages',sourceContext(draft.view),mode);
    if(!active()){
      releaseDirectoryDraft(draft.view,undefined,selection?.id);
      return;
    }
    draft.images=selection??undefined;
    if(selection?.images.length===1&&(mode==='imageLocal'||!directoryName.value.trim()))directoryName.value=selection.images[0].name;
  }catch(error){
    if(active())text('resource-directory-status',String(error));
  }finally{
    if(active()){draft.imageRequest=undefined;renderDirectoryImageControls();}
  }
}
function openDirectoryMenu(event:MouseEvent,tabId:string,folder:string){
  const tab=resourceDock?.tabs().find(item=>item.id===tabId),view=current;
  if(!tab||!view)return;
  const protectedRoot=!folder||folder==='assets'||view.overlays?.some(({directory})=>folder===directory||folder===`${directory}/assets`);
  const menu=element('texture-menu');textureMenuTarget=undefined;menu.replaceChildren();
  for(const [operation,label] of Object.entries(directoryLabels) as [DirectoryOperation,string][]){
    const button=document.createElement('button');button.type='button';button.textContent=t(label);button.setAttribute('role','menuitem');
    const reason=tab.kind!=='pack'?'resource.directoryTemplateReadonly':view.legacy?'project.error.legacyMigrationRequired':
      protectedRoot&&!['addFile','addFolder'].includes(operation)?'resource.directoryRootProtected':'';
    if(reason){button.disabled=true;button.title=t(reason);button.textContent+=` · ${t(reason)}`;}
    button.onclick=()=>{menu.hidden=true;startDirectoryOperation(view,tabId,folder,operation);};
    menu.append(button);
  }
  menu.hidden=false;menu.style.left=`${Math.max(0,Math.min(event.clientX,innerWidth-menu.offsetWidth))}px`;
  menu.style.top=`${Math.max(0,Math.min(event.clientY,innerHeight-menu.offsetHeight))}px`;
}
function startDirectoryOperation(view:PackView,tabId:string,folder:string,operation:DirectoryOperation){
  if(directoryDialog.open)return;
  directoryDraft={view,tabId,folder,operation};
  const fieldRow=element('resource-directory-input-row');
  fieldRow.hidden=operation==='delete'||operation==='unpack';
  directoryName.value=operation==='rename'?folder.split('/').at(-1)??'':'';
  directoryMode.value='blank';
  directoryWidth.value=directoryHeight.value=directoryPreset.value='16';directoryOpenImage.checked=false;
  window.uiDropdown.sync(directoryPreset);
  window.uiDropdown.sync(element<HTMLSelectElement>('resource-directory-mode'));
  element('resource-directory-mode-row').hidden=operation!=='addFile';
  element('resource-directory-preview').hidden=true;
  element('resource-directory-plan').hidden=false;
  for(const id of ['resource-directory-skip','resource-directory-overwrite'])element(id).hidden=true;
  text('resource-directory-title',()=>t(directoryLabels[operation]));
  text('resource-directory-path',folder||'/');
  text('resource-directory-input-label',()=>t(operation==='move'?'resource.directoryDestination':'resource.directoryName'));
  text('resource-directory-status','');
  renderDirectoryImageControls();
  directoryDialog.showModal();
}
function showDirectoryPlan(plan:DirectoryPlan){
  const list=element('resource-directory-preview');list.replaceChildren();list.hidden=false;
  for(const bucket of plan.groups)for(const step of bucket.steps){
    if(step.kind==='project'&&bucket.steps.some(item=>item.kind==='file'&&item.from===step.from))continue;
    const row=document.createElement('li');
    row.textContent=step.from&&step.to?`${step.from} → ${step.to}`:step.to??step.from;
    list.append(row);
  }
  for(const conflict of plan.conflicts){
    const row=document.createElement('li');
    row.textContent=t(conflict.replaceable?'resource.directoryConflict':'resource.directoryProtectedConflict',{path:conflict.path});
    list.append(row);
  }
  const skip=element('resource-directory-skip');
  skip.hidden=false;skip.textContent=t(plan.conflicts.length?'resource.directorySkip':'dialog.confirm');
  element('resource-directory-overwrite').hidden=!plan.conflicts.some(conflict=>conflict.replaceable);
  element('resource-directory-plan').hidden=true;
  text('resource-directory-status',()=>t(plan.operation==='delete'?'resource.directoryConfirmDelete':'resource.directoryConfirmApply'));
}
let directorySubmitting=false;
async function processDirectoryPlan(decision?:'skip'|'overwrite'){
  const draft=directoryDraft;
  if(directorySubmitting||!draft||current?.root!==draft.view.root||current.version!==draft.view.version)return;
  const ctx=sourceContext(draft.view),active=()=>directoryDialog.open&&directoryDraft===draft&&current?.root===ctx.root&&current.version===ctx.version;
  if(!decision&&(draft.imageRequest||draft.operation==='addFile'&&['imageLocal','imageClipboard'].includes(directoryMode.value)&&!draft.images))return;
  const controls=Array.from(directoryDialog.querySelectorAll<HTMLButtonElement|HTMLInputElement|HTMLSelectElement>('button,input,select'))
    .map(control=>({control,disabled:control.disabled}));
  const buildPlan=()=>{
    const value=directoryName.value.trim(),fileMode=directoryMode.value;
    return request<DirectoryPlan|null>('resource:planDirectory',ctx,{operation:draft.operation,folder:draft.folder,
      ...(draft.operation==='move'?{destination:value}:{name:value}),fileMode,selectionId:draft.images?.id,
      ...(fileMode==='imageBlank'?{width:directoryWidth.valueAsNumber,height:directoryHeight.valueAsNumber}:{})});
  };
  directorySubmitting=true;
  for(const {control} of controls)control.disabled=true;
  try{
    if(!decision){
      const plan=await buildPlan();
      if(active()&&plan){draft.plan=plan;showDirectoryPlan(plan);}
      else if(plan)releaseDirectoryDraft(draft.view,plan.id);
      return;
    }
    let plan=draft.plan;if(!plan)return;
    const {destinations,originals}=plan.decisions[decision];
    const keys=[...destinations,...originals];
    const checkTargets=(candidate:DirectoryPlan)=>{
      const selected=new Set(candidate.decisions[decision].groups);
      for(const group of candidate.groups)if(selected.has(group.key)){
        for(const {from,to} of group.steps)if(to)checkTextureTarget(from,to,keys);
      }
    };
    checkTargets(plan);
    const approval=keys.length?await window.pixelEditor?.approveTextureChanges(keys):undefined;
    if(approval===null||!active())return;
    if(approval?.saved){
      const refreshed=await buildPlan();
      if(!active()){
        if(refreshed)releaseDirectoryDraft(draft.view,refreshed.id);
        return;
      }
      if(!refreshed){resetDirectoryPreview();text('resource-directory-status',t('resource.directoryImportRetry'));return;}
      releaseDirectoryDraft(draft.view,plan.id);
      draft.plan=refreshed;
      const effects=(candidate:DirectoryPlan)=>JSON.stringify([candidate.groups,candidate.conflicts,candidate.decisions]);
      if(effects(plan)!==effects(refreshed)||draft.operation==='addFile'&&directoryMode.value==='import'){
        showDirectoryPlan(refreshed);return;
      }
      plan=refreshed;
    }
    checkTargets(plan);
    const result=await request<{view:PackView;changes:DirectoryChange[];skipped:string[];added:string[]}>('resource:applyDirectory',ctx,plan.id,decision);
    if(!active())return;
    if(approval)await approval.closeAfterWrite(draft.operation==='delete'?keys:destinations);
    if(!active())return;
    await window.pixelEditor?.rebindTextures(result.changes);
    if(!active())return;
    for(const {from,to} of result.changes){
      invalidateThumb(from,draft.view);
      if(to)invalidateThumb(to,draft.view);
    }
    const inspectorTab=reselectResourceEntriesBatch(new Map(result.changes.map(({from,to})=>[from,to])));
    for(const key of destinations)invalidateThumb(key,draft.view);
    const openKey=draft.operation==='addFile'&&directoryMode.value==='imageBlank'&&directoryOpenImage.checked?result.added[0]:undefined;
    showPack(result.view,false);directoryDialog.close();
    if(inspectorTab)activateResourceBrowser(inspectorTab);
    text('notice',()=>t('resource.directoryApplied',{count:result.skipped.length}));
    if(openKey==='pack.png')await openPackCoverEditor(true);
    else if(openKey&&packResourceEntry(result.view,openKey)?.capabilities.pixelEdit)await openPixelEditor(openKey,false,false,'raw');
  }catch(error){
    if(active()){
      text('resource-directory-status',String(error));draft.plan=undefined;
      element('resource-directory-plan').hidden=false;
      for(const id of ['resource-directory-skip','resource-directory-overwrite'])element(id).hidden=true;
    }
  }finally{directorySubmitting=false;for(const {control,disabled} of controls)control.disabled=disabled;}
}
element('resource-directory-cancel').onclick=()=>{if(!directorySubmitting)directoryDialog.close();};
directoryDialog.addEventListener('cancel',event=>{if(directorySubmitting)event.preventDefault();});
directoryDialog.addEventListener('close',()=>{
  if(directoryDialog.open||!directoryDraft)return;
  releaseDirectoryDraft(directoryDraft.view,directoryDraft.plan?.id,directoryDraft.images?.id);
  directoryDraft=null;renderDirectoryImageControls();
});
directoryMode.addEventListener('change',()=>{
  const draft=directoryDraft;if(!draft)return;
  resetDirectoryPreview();
  releaseDirectoryDraft(draft.view,undefined,draft.images?.id);
  draft.images=undefined;draft.imageRequest=undefined;
  renderDirectoryImageControls();
  if(directoryMode.value==='imageClipboard')void selectDirectoryImages('imageClipboard');
});
directoryName.addEventListener('input',resetDirectoryPreview);
directoryPreset.onchange=()=>{
  if(directoryPreset.value!=='custom')directoryWidth.value=directoryHeight.value=directoryPreset.value;
  resetDirectoryPreview();
};
for(const field of [directoryWidth,directoryHeight])field.oninput=()=>{
  directoryPreset.value=directoryWidth.value===directoryHeight.value&&['16','32','64','128'].includes(directoryWidth.value)?directoryWidth.value:'custom';
  window.uiDropdown.sync(directoryPreset);resetDirectoryPreview();
};
element('resource-directory-pick-images').onclick=()=>void selectDirectoryImages('imageLocal');
element('resource-directory-read-clipboard').onclick=()=>void selectDirectoryImages('imageClipboard');
element<HTMLFormElement>('resource-directory-form').onsubmit=event=>{event.preventDefault();void processDirectoryPlan();};
element('resource-directory-skip').onclick=()=>void processDirectoryPlan('skip');
element('resource-directory-overwrite').onclick=()=>void processDirectoryPlan('overwrite');
async function inspectBrowserSource(tab:WorkbenchDock.Tab|undefined,view:PackView|null,entry:ResourceBrowser.Entry,source:ResourceSource){
  clearResourcePreview();activeKey='';
  resourceSelection=entry.key;
  inspectorTemplateSource=view?source:null;
  const sequence=resourcePreviewSequence;
  element('inspect-empty').hidden=true;element('inspect-detail').hidden=true;element('generic-detail').hidden=false;
  text('inspect-name',entry.key.split('/').at(-1)??entry.key);text('generic-path',entry.key);
  text('generic-meta',()=>t(resourceKinds[entry.kind]));text('generic-status','');
  const image=element<HTMLImageElement>('resource-image'),audio=element<HTMLAudioElement>('resource-audio'),preview=element('resource-source-text');
  image.hidden=true;image.removeAttribute('src');
  element('generic-actions').replaceChildren();
  if(tab&&view)appendBrowserActions(element('generic-actions'),browserSourceActions(tab,view,entry));
  if(isModelPreviewableKey(entry.key))void loadInspectorModelPreview(view,entry.key,source.id||source.kind,sequence);
  try{
    const result=view?await request<ResourceSourcePreview>('resource:sourcePreview',sourceContext(view),source,entry.key)
      :await request<ResourceSourcePreview>('source:browsePreview',source.id,entry.key);
    if(current?.root!==view?.root||current?.version!==view?.version||sequence!==resourcePreviewSequence)return false;
    if(result.kind==='texture'&&result.dataUrl){image.src=result.dataUrl;image.hidden=false;}
    if(result.kind==='audio'&&result.dataUrl){audio.src=result.dataUrl;audio.hidden=false;}
    if(result.kind==='text'&&result.text!==undefined){preview.textContent=result.text;preview.hidden=false;}
    return true;
  }catch(error){if(sequence===resourcePreviewSequence)text('generic-status',String(error));return false;}
}
function pickBrowserItem(tab:WorkbenchDock.Tab,entry:ResourceBrowser.Entry,reveal=true){
  const view=current;if(!view)return;
  inspectorBrowserId=tab.id;
  syncPackBrowserContext(tab);if(reveal)showDockInspector(tab);
  if(tab.kind==='template'&&entry.kind==='texture'){void inspectTexture(entry.key,true,sourceForTab(tab,entry.key));return;}
  if(tab.kind!=='pack'){void inspectBrowserSource(tab,view,entry,sourceForTab(tab,entry.key));return;}
  const item=packResourceEntry(view,entry.key);
  if(item?.capabilities.pixelEdit&&!item.overlay)void inspectTexture(item.key,false);
  else if(item){activeKey='';void showResourceDetail(view,item);}
}
const notesDialog=element<HTMLDialogElement>('project-notes-drawer');
const openNotesDrawer=ProjectNotesDrawer.mount(notesDialog,t);
element('project-notes-close').onclick=()=>notesDialog.close();
function packNoteTarget(view:PackView,key:string):ProjectNotesDrawer.Ref|undefined{
  if(!key)return;
  const item=view.entries.find(entry=>entry.key===key);
  if(!item&&!textureProjects.has(key))return;
  return {projectId:view.projectId??view.root,variantId:view.version,resourceKey:key,sourceRevision:item?.revision??'workspace'};
}
function textureNoteTarget(ref:ProjectNotesDrawer.Ref):TextureProjectTarget{
  const rect=ref.uvRect;
  return {layerId:ref.layerId,frameId:ref.frameId,uvRect:rect?{x:rect.x,y:rect.y,w:rect.width,h:rect.height}:undefined};
}
function withTextureNoteSelection(ref:ProjectNotesDrawer.Ref,key:string):ProjectNotesDrawer.Ref{
  const selection=window.pixelEditor?.getTextureTarget(key);
  if(!selection)return ref;
  const rect=selection.uvRect;
  return {...ref,...(selection.layerId?{layerId:selection.layerId}:{}),...(selection.frameId?{frameId:selection.frameId}:{}),
    ...(rect?{uvRect:{x:rect.x,y:rect.y,width:rect.w,height:rect.h}}:{})};
}
async function openPackNotes(filterByResource:boolean,editorKey?:string,modelTarget?:ProjectNotesDrawer.Ref|null){
  const view=current;
  if(!view)return;
  const ctx={root:view.root,version:view.version};
  const notesContext=()=>current?.root===view.root?{root:current.root,version:current.version}:ctx;
  const selectedKey=element('inspect-empty').hidden?(resourceSelection||activeKey):'';
  const source=editorKey?null:inspectorTemplateSource;
  let resourceTarget=packNoteTarget(view,editorKey??selectedKey);
  if(modelTarget===undefined&&source&&selectedKey){
    const sequence=resourcePreviewSequence;
    const preview=await request<ResourceSourcePreview>('resource:sourcePreview',ctx,source,selectedKey).catch(()=>null);
    if(current!==view||inspectorTemplateSource!==source||sequence!==resourcePreviewSequence)return;
    resourceTarget=preview?.revision?{projectId:view.projectId??view.root,variantId:view.version,
      resourceKey:selectedKey,sourceRevision:preview.revision,sourceId:source.id??'template'}:undefined;
  }
  const baseTarget=modelTarget===undefined?resourceTarget:modelTarget??undefined;
  const target=baseTarget&&editorKey?withTextureNoteSelection(baseTarget,editorKey):baseTarget;
  if(filterByResource&&!target)return;
  type ConversionLocation={draftId:string;resourceKey:string;variantId:string;sourceRevision:string;side:'target'|'output'}&
    ({kind:'texture';srcUrl?:string}|{kind:'model';model?:OpenedModelPayload});
  type NoteLocation=ProjectNotesDrawer.Location&{conversion?:ConversionLocation};
  const locate=(ref:ProjectNotesDrawer.Ref,includeOutput=false)=>
    request<NoteLocation|null>('project:notes-locate',notesContext(),ref,undefined,includeOutput);
  return openNotesDrawer({
    read:()=>request('project:notes-read',notesContext()),
    write:change=>request('project:notes-write',notesContext(),change),
    currentTarget:()=>target,
    exists:async ref=>{
      const result=await locate(ref);
      if(!result||result.missing)return false;
      if(result.conversion)return true;
      const key=result.ref.resourceKey;
      const editor=window.pixelEditor;
      if(key&&result.ref.variantId===current?.version&&!result.ref.slotId
        &&(result.ref.layerId||result.ref.frameId||result.region)&&editor?.getTextureTarget(key))
        return editor.hasTextureTarget(key,textureNoteTarget(result.ref));
      return true;
    },
    locate:async requested=>{
      const result=await locate(requested,true);
      if(!result||result.missing||current?.root!==ctx.root)return false;
      if(result.conversion){
        const target=result.conversion;
        if(target.kind==='model'&&target.model){
          const dialog=element<HTMLDialogElement>('conversion-marker-model');
          element('conversion-marker-model-title').textContent=target.resourceKey;
          element('conversion-marker-model-target').textContent=[result.ref.partId,result.ref.boneId,result.ref.faceId]
            .filter(Boolean).join(' · ');
          dialog.showModal();
          const creator=window.creatorWorkspace?.mountMiniPreview(element('conversion-marker-model-preview'),target.model);
          dialog.addEventListener('close',()=>creator?.dispose(),{once:true});
          return !!creator;
        }
        if(target.kind==='texture'&&target.srcUrl){
          const editor=window.pixelEditor;
          if(!editor)return false;
          const key=JSON.stringify(['conversion',target.draftId,target.variantId,target.sourceRevision,target.resourceKey,target.side]);
          const displayName=target.resourceKey.split('/').at(-1);
          setWorkspaceMode('draw');
          const opened=editor.activateTabByKey(key)||await editor.open({source:'untitled',key,displayName,srcUrl:target.srcUrl,
            refUrl:null,onSave:async()=>{throw new Error(t('stage4.previewOnly'));}});
          if(opened&&result.region)editor.locateTextureTarget(key,textureNoteTarget({...result.ref,uvRect:result.region}));
          return opened;
        }
        return false;
      }
      const destination=result.destination;
      const version=destination?.variantId??result.ref.variantId;
      if(!version)return false;
      if(current.version!==version){
        await changeProject(async()=>showPack(await request<PackView>('switchVersion',version)));
        if(current?.root!==ctx.root||current.version!==version)return false;
      }
      if(destination?.presetId){
        setWorkspaceMode('draw');
        return await window.creatorWorkspace?.openStandalone('preset',destination.presetId)??false;
      }
      const ref={...result.ref,...(destination?.resourceKey?{resourceKey:destination.resourceKey,variantId:version}:{}),
        ...(result.region?{uvRect:result.region}:{})};
      if(!ref.resourceKey)return false;
      const key=ref.resourceKey;
      const item=packResourceEntry(current,key);
      if(destination?.model||ref.partId||ref.boneId||ref.faceId||ref.slotId){
        const creator=window.creatorWorkspace;
        if(!creator)return false;
        setWorkspaceMode('draw');
        if(await creator.locateResourceRef(ref))return true;
        return await creator.openFromPack({root:ctx.root,version,key,source:ref.sourceId})
          &&(ref.scope==='family'||await creator.locateResourceRef(ref));
      }
      if(ref.sourceId&&ref.sourceId!=='pack'){
        const source:ResourceSource={kind:'template',id:ref.sourceId==='template'?undefined:ref.sourceId};
        setWorkspaceMode('manage');
        const tab=resourceDock?.tabs().find(candidate=>candidate.kind==='template'&&
          resourceBrowsers.get(candidate.id)?.index?.keys.includes(key)&&
          (sourceForTab(candidate,key).id??'template')===ref.sourceId);
        if(tab){resourceDock?.activate(tab.id);showDockInspector(tab);}
        else {const pack=activePackBrowser();if(pack)showDockInspector(pack);}
        if(!/\.png$/i.test(key))return inspectBrowserSource(tab,current,{key,kind:ResourceBrowser.kindFor(key)},source);
        const previewView=current;
        if(!await inspectTexture(key,true,source))return false;
        return !ref.uvRect||openResourceCompare(previewView,key,undefined,source,ref.uvRect);
      }
      if(ref.layerId||ref.frameId||ref.uvRect){
        if(!window.pixelEditor?.getTextureAnnotations(key)&&!await openPixelEditor(key,!item,false,'project'))return false;
        setWorkspaceMode('draw');
        return window.pixelEditor?.locateTextureTarget(key,textureNoteTarget(ref))??false;
      }
      if(!item&&/\.png$/i.test(key)){
        return openPixelEditor(key,true,false,'project');
      }
      if(!item)return false;
      setWorkspaceMode('manage');
      const tab=activePackBrowser();
      if(tab){
        const state=tab.state as ResourceBrowser.State;
        state.selected=item.key;
        state.query='';
        state.kind='';
        state.namespace=item.namespace??resourceNamespaceFrom(item.key);
        state.overlay=item.overlay??'';
        resourceDock?.activate(tab.id);
        resourceBrowsers.get(tab.id)?.browser.navigate(item.key.slice(0,item.key.lastIndexOf('/')));
        pickBrowserItem(tab,item);
      }else if(item.capabilities.pixelEdit&&!item.overlay)await inspectTexture(item.key,false);
      else await showResourceDetail(current,item);
      return true;
    }
  },filterByResource?target:undefined);
}
click('pack-project-notes',()=>openPackNotes(false));
click('resource-project-notes',()=>openPackNotes(true));
click('creator-project-notes',async()=>{
  const creator=window.creatorWorkspace;
  const editor=window.pixelEditor;
  if(editor?.getActiveModelViewId()){
    const modelTarget=creator?.getActiveNotesTarget();
    if(!creator||!modelTarget)return;
    if(current&&modelTarget.projectId===(current.projectId??current.root)&&modelTarget.variantId===current.version)
      return openPackNotes(false,undefined,modelTarget);
    const session=await creator.openModelNotesSession();
    if(session)await openNotesDrawer(session);
    return;
  }
  const key=editor?.activeKey();
  if(!editor||!key)return;
  const owner=editor.getModelSlotOwner(key);
  if(owner?.packRoot){
    const modelTarget=creator?.getActiveNotesTarget();
    if(current?.root===owner.packRoot&&current.version===owner.packVersion&&modelTarget)
      return openPackNotes(true,key,modelTarget);
    return;
  }
  if(current&&packNoteTarget(current,key))return openPackNotes(true,key);
  const target=withTextureNoteSelection({projectId:'standalone-texture',variantId:'default',sourceRevision:'workspace',resourceKey:'texture'},key);
  const annotations=()=>editor.getTextureAnnotations(key);
  if(!annotations())return;
  const belongs=(ref:ProjectNotesDrawer.Ref)=>!ref.missing&&ref.projectId===target.projectId&&ref.variantId===target.variantId&&ref.resourceKey===target.resourceKey;
  await openNotesDrawer({
    read:()=>request('creator:notes-normalize',annotations()),
    write:async change=>{
      const data=await request<ProjectNotesDrawer.Snapshot>('creator:texture-notes-change',annotations(),change);
      if(!editor.setTextureAnnotations(key,data))throw new Error(t('projectNotes.invalidTarget'));
      return data;
    },
    currentTarget:()=>target,
    exists:async ref=>belongs(ref)&&editor.hasTextureTarget(key,textureNoteTarget(ref)),
    locate:async ref=>belongs(ref)&&editor.locateTextureTarget(key,textureNoteTarget(ref)),
  });
});
function createResourceBrowser(tab:WorkbenchDock.Tab){
  if(tab.kind==='inspector'){resourceInspector.hidden=false;return resourceInspector;}
  if(!tab.state||typeof tab.state!=='object')tab.state={};
  const host=document.createElement('div');host.className='rb-host';host.dataset.resourceBrowser=tab.kind;
  const state=tab.state as ResourceBrowser.State;
  const standalone=tab.kind==='browse',source=standalone?browseSources.get(tab.state.sourceId):undefined;
  if(standalone)host.onpointerdown=()=>{if(activeBrowseTab!==tab)activateBrowseTab(tab);};
  const select=(entry:ResourceBrowser.Entry)=>{
    if(!standalone)return pickBrowserItem(tab,entry);
    if(!source)return;
    if(activeBrowseTab!==tab)syncBrowseSource(tab);
    showDockInspector(tab);
    void inspectBrowserSource(undefined,null,entry,{kind:'template',id:source.id});
  };
  const browser=ResourceBrowser.create(host,state,{
    label:t,icon:name=>window.i18n.icon(name),
    graph:{
      readOnly:()=>standalone,
      load:query=>standalone&&!source?Promise.resolve({matches:[],endpoints:[],edges:[],total:0,nextCursor:null,stale:false,degraded:false,diagnostics:[]}):
        graphLoad(query,tab.kind==='template'?tab.id:undefined,source?.id),
      action:(action:Parameters<typeof graphAction>[0],node:ResourceRelations.Node,filters?:ResourceRelations.Filters)=>{
        if(standalone&&activeBrowseTab!==tab)syncBrowseSource(tab);
        if(action==='relations')relationTemplateTabId=tab.kind==='template'?tab.id:undefined;
        graphAction(action,node,filters);
      },plugins:graphPlugins
    },graphScope:standalone?'template':tab.kind,
    change:()=>{if(!standalone&&host.contains(document.activeElement))syncPackBrowserContext(tab);resourceDock?.save();},
    navigate:()=>{
      if(!standalone)return syncPackBrowserContext(tab);
      delete state.selected;clearResourcePreview();resetInspector();
    },
    select,
    directoryMenu:standalone?undefined:(event,folder)=>openDirectoryMenu(event,tab.id,folder),
    open:entry=>{
      if(standalone)return select(entry);
      const view=current;if(!view)return;
      if(tab.kind!=='pack'){
        if(tab.kind==='template'&&['texture','text'].includes(entry.kind))void beginTemplateDraft(view,entry.key,sourceForTab(tab,entry.key));
        else pickBrowserItem(tab,entry);
        return;
      }
      const item=packResourceEntry(view,entry.key);if(!item)return;
      if(item.capabilities.textEdit)void editResourceText(view,item.key);
      else if(item.capabilities.pixelEdit)void openPixelEditor(item.key,false,false);
    },
    menu:(event,entry)=>{
      const view=current;if(!view)return;
      const menu=element('texture-menu');textureMenuTarget=undefined;
      if(tab.kind==='pack'){
        const item=packResourceEntry(view,entry.key);
        if(!item)return;
        if(item.capabilities.pixelEdit&&!item.overlay){openTextureMenu(event,item.key,false);return;}
        appendResourceActions(menu,view,item,true);
      }else appendBrowserActions(menu,browserSourceActions(tab,view,entry),true);
      menu.hidden=false;menu.style.left=`${Math.max(0,Math.min(event.clientX,innerWidth-menu.offsetWidth))}px`;menu.style.top=`${Math.max(0,Math.min(event.clientY,innerHeight-menu.offsetHeight))}px`;
    },
    newTab:folder=>addResourceDirectoryTab(tab,folder),
    cached:key=>{
      const view=current;if(!view)return;
      return tab.kind==='pack'?getCachedThumb(key,view):sourceThumbnailCache.get(sourceThumbnailId(sourceThumbnailGroup(view,sourceForTab(tab,key)),key))??undefined;
    },
    badge:key=>{
      const view=current;if(!view)return null;
      const badges=document.createElement('span'),version=document.createElement('span');
      badges.className='resource-card-badges';version.className='badge';
      const ref=view.variantRefs?.find(item=>item.variantId===view.version),edition=ref?.edition??view.edition;
      const label=edition?t(`resource.editionShort.${edition}`):t('status.unknown');
      version.textContent=`${label} ${ref?.targetGameVersion??view.version}`;
      version.title=projectVersionLabel(view);badges.append(version);
      if(tab.kind==='pack'&&textureProjects.has(key))badges.append(projectBadge());
      return badges;
    },
    thumbnail:async key=>{
      if(source)return (await request<ResourceSourcePreview>('source:browsePreview',source.id,key)).dataUrl??null;
      const view=current;if(!view)return null;
      if(tab.kind==='pack')return loadThumbnail(key,view);
      return sourceResourceThumbnail(view,sourceForTab(tab,key),key);
    }
  });
  const panel={tab,browser,request:0};
  resourceBrowsers.set(tab.id,panel);
  if(standalone)updateBrowsePanel(panel,source);
  else if(current)updateResourceBrowser(panel,current);
  return host;
}
function resourceTabFromDock(tab:WorkbenchDock.Tab):ResourceTabConfig{
  if(tab.kind==='pack')return {id:tab.id,kind:'pack'};
  return {id:tab.id,kind:'template',mode:tab.state?.mode==='full'?'full':'missing',
    sourceIds:tab.state?.sourceIds??resourceSettings?.defaults[1].sourceIds??['official'],
    officialRef:tab.state?.officialRef};
}
function dockTab(config:ResourceTabConfig,state:Record<string,unknown>={}):WorkbenchDock.Tab{
  const {mode,sourceIds,officialRef}=config;
  return {id:config.id,kind:config.kind,state:config.kind==='template'?{...state,mode,sourceIds,officialRef}:state};
}
function mapDockTabs(node:WorkbenchDock.Node,map:(tab:WorkbenchDock.Tab)=>WorkbenchDock.Tab|null):WorkbenchDock.Node{
  if('tabs' in node)return {...node,tabs:node.tabs.map(map).filter((tab):tab is WorkbenchDock.Tab=>!!tab)};
  return {...node,first:mapDockTabs(node.first,map),second:mapDockTabs(node.second,map)};
}
function restoreResourceTabs(stored:WorkbenchDock.Node,settings:ResourceTabSettings):WorkbenchDock.Node{
  const claimed=new Set<string>();
  const restored=mapDockTabs(stored,tab=>{
    if(!tab||claimed.has(tab.id))return null;
    claimed.add(tab.id);
    if(tab.id==='inspector'&&tab.kind==='inspector')return tab;
    let config=settings.tabs?.find(entry=>entry.id===tab.id);
    if(!settings.tabs){
      const matchedDefault=settings.defaults.find(entry=>entry.id===tab.id);
      if(matchedDefault)config={...matchedDefault};
      else if(tab.kind==='pack')config={id:tab.id,kind:'pack'};
      else if(tab.kind==='template'){
        const fullMode=tab.id==='template-full'||tab.state?.mode==='full';
        const templateDefault=settings.defaults.find(entry=>entry.kind==='template'&&entry.mode===(fullMode?'full':'missing'))??settings.defaults[1];
        config={...templateDefault,id:tab.id,mode:fullMode?'full':'missing'};
      }
      else if(tab.kind==='external'&&settings.sources.some(source=>source.id===tab.state?.id)){
        config={id:tab.id,kind:'template',mode:'full',sourceIds:[tab.state.id]};
        return dockTab(config,{title:tab.state.title});
      }
    }
    return config?dockTab(config,tab.state):null;
  });
  const configured=settings.tabs??settings.defaults;
  if(settings.tabs){
    const order=new Map(configured.map((tab,index)=>[tab.id,index]));
    const sort=(node:WorkbenchDock.Node)=>{
      if('tabs' in node)node.tabs.sort((left,right)=>(order.get(left.id)??Infinity)-(order.get(right.id)??Infinity));
      else{sort(node.first);sort(node.second);}
    };
    sort(restored);
  }
  const missing=configured.filter(entry=>!claimed.has(entry.id)).map(entry=>dockTab(entry));
  if(!missing.length)return restored;
  let leaf=restored;
  while('axis' in leaf)leaf=leaf.second;
  leaf.tabs.push(...missing);
  return restored;
}
function queueResourceTabs(view:PackView,tabs:WorkbenchDock.Tab[]){
  if(view.legacy)return resourceTabsQueue;
  const configs=tabs.filter(tab=>tab.kind!=='inspector').map(resourceTabFromDock),signature=JSON.stringify(configs);
  if(signature===resourceTabsWritten)return resourceTabsQueue;
  resourceTabsWritten=signature;
  resourceTabsQueue=resourceTabsQueue.catch(()=>{}).then(async()=>{
    await request('resource:saveTabs',sourceContext(view),configs);
  }).catch(error=>{
    if(resourceDockContext===JSON.stringify([view.root,view.version])){
      if(resourceTabsWritten===signature)resourceTabsWritten='';
      text('notice',String(error));
    }
    throw error;
  });
  void resourceTabsQueue.catch(()=>{});
  return resourceTabsQueue;
}
function ensureResourceDock(view:PackView){
  const identity=JSON.stringify([view.root,view.version]);
  if(identity===resourceDockContext&&view.legacy===resourceDockLegacy)return;
  resourceDock?.destroy();resourceDock=null;
  resourceDockLegacy=view.legacy;
  resourceDockContext=identity;resourceTabsWritten='';resourceSettings=null;lastPackBrowser='pack';lastActiveTemplateTabId='';inspectorBrowserId='';invalidateSourceThumbnails();
  void request<ResourceTabSettings>('resource:templateSettings',sourceContext(view),false).then(settings=>{
    if(current?.root!==view.root||current.version!==view.version||resourceDockContext!==identity)return;
    resourceSettings=settings;mountResourceDock(current,identity,settings);
  }).catch(error=>{
    if(resourceDockContext===identity){resourceDockContext='';text('notice',String(error));}
  });
}
function mountResourceDock(view:PackView,identity:string,settings:ResourceTabSettings){
  const configured=settings.tabs??settings.defaults;
  const layout=(tabs:ResourceTabConfig[]):WorkbenchDock.Node=>{
    const [first,...rest]=tabs.map(entry=>dockTab(entry,entry.kind==='pack'?{query:view.scope}:{}));
    return rest.length?{axis:'x',ratio:.5,first:{tabs:[first]},second:{tabs:rest}}:{tabs:[first]};
  };
  resourceDock=WorkbenchDock.mount(resourceDockHost,{
    storageKey:`layout:resource-browser:${identity}`,
    initial:()=>layout(configured),
    resetInitial:()=>layout(settings.defaults),
    restore:stored=>restoreResourceTabs(stored,settings),
    persist:layout=>mapDockTabs(layout,tab=>{
      if(tab.kind!=='template')return tab;
      const {mode,sourceIds,officialRef,...state}=tab.state;
      return {...tab,state};
    }),
    onSave:tabs=>{void queueResourceTabs(view,tabs);},
    valid:tab=>tab.kind==='pack'||tab.kind==='template'||tab.id==='inspector'&&tab.kind==='inspector',
    title:tab=>{
      if(tab.kind==='inspector')return t('resource.inspector');
      const source=t(tab.kind==='pack'?'resource.browserPack':tab.state?.mode==='full'?'resource.browserTemplateFull':'resource.browserTemplate');
      const ref=tab.state?.sourceIds?.includes('official')?tab.state.officialRef:undefined;
      return [source,ref&&editionVersion(ref.edition,ref.gameVersion,ref.distribution),tab.state?.title].filter(Boolean).join(' · ');
    },
    content:createResourceBrowser,
    duplicate:tab=>({id:crypto.randomUUID(),kind:tab.kind,state:structuredClone(tab.state)}),
    canDuplicate:tab=>tab.kind!=='inspector',
    canClose:tab=>tab.kind==='inspector'||(resourceDock?.tabs().some(item=>item.id!==tab.id&&item.kind!=='inspector')??true),
    add:openResourceTabMenu,
    tabActions:tab=>tab.kind==='template'?[{label:t('resource.templateSettings'),run:()=>{lastActiveTemplateTabId=tab.id;void openTemplateSettings(tab);}}]:[],
    disposeTab:tab=>{
      if(tab.kind==='inspector'){resourceInspector.hidden=true;element('manage-view').append(resourceInspector);return;}
      resourceBrowsers.get(tab.id)?.browser.dispose();resourceBrowsers.delete(tab.id);
      syncResourceToolbar();
    },
    onActivate:activateResourceBrowser
  });
  const pack=activePackBrowser();if(pack)syncPackBrowserContext(pack);
  syncResourceToolbar();resourceDock.refresh();
  resourceDock.save();
}
const templateDialog=element<HTMLDialogElement>('template-settings-dialog');
let templateDraft:{view:PackView;tab:WorkbenchDock.Tab;settings:ResourceTabSettings;order:string[];selected:Set<string>;officialRef?:CatalogSourceRef}|null=null;
let templateSettingsSubmitting=false;
async function openTemplateSettings(tab?:WorkbenchDock.Tab){
  const view=current;
  if(!view||!resourceDock||templateDialog.open)return;
  tab??=resourceDock.tabs().find(item=>item.kind==='template'&&item.id===lastActiveTemplateTabId)
    ??resourceDock.tabs().find(item=>item.kind==='template')
    ??addResourceTab('template','missing')??undefined;
  if(!tab)return;
  lastActiveTemplateTabId=tab.id;
  const config=resourceTabFromDock(tab),settings=resourceSettings;
  if(!settings)return;
  const draft={view,tab,settings,order:[...new Set([...(config.sourceIds??[]),'official',...settings.sources.map(source=>source.id)])],
    selected:new Set(config.sourceIds),officialRef:config.officialRef};
  templateDraft=draft;
  const tabLabel=t(config.mode==='full'?'resource.browserTemplateFull':'resource.browserTemplate');
  const targetLabel=tab.state?.title?`${tabLabel} · ${tab.state.title}`:tabLabel;
  element('template-settings-title').textContent=`${t('resource.templateSettings')} · ${targetLabel}`;
  text('template-settings-target',()=>projectVersionLabel(view));
  field('template-settings-mode').value=config.mode??'missing';
  window.uiDropdown.sync(element<HTMLSelectElement>('template-settings-mode'));
  text('template-settings-status','');renderTemplateSettings();templateDialog.showModal();
  if(draft.officialRef?.distribution==='netease'&&!pickerSources.has(catalogId(draft.officialRef))){
    void versionCatalog('netease').then(()=>{if(templateDraft===draft&&templateDialog.open)renderTemplateSettings();}).catch(()=>{});
  }
  await refreshTemplateSettings(draft);
}
async function refreshTemplateSettings(draft:NonNullable<typeof templateDraft>){
  const ref=draft.officialRef;
  try{
    const settings=await request<ResourceTabSettings>('resource:templateSettings',sourceContext(draft.view),true,ref);
    if(templateDraft!==draft||draft.officialRef!==ref)return;
    draft.settings=settings;resourceSettings=settings;
    const available=new Set(['official',...settings.sources.map(source=>source.id)]);
    draft.order=[...draft.order.filter(id=>available.has(id)),...[...available].filter(id=>!draft.order.includes(id))];
    for(const id of draft.selected)if(!available.has(id))draft.selected.delete(id);
    renderTemplateSettings();
  }catch(error){if(templateDraft===draft&&draft.officialRef===ref)text('template-settings-status',String(error));}
}
function templateButton(label:string,run:()=>void,disabled=false){
  const button=document.createElement('button');button.type='button';button.textContent=t(label);button.disabled=disabled;button.onclick=run;
  return button;
}
function renderTemplateSettings(){
  const draft=templateDraft;if(!draft||templateSettingsSubmitting)return;
  const ref=draft.officialRef,pickerButton=element<HTMLButtonElement>('template-official-version');
  pickerButton.value=ref?catalogId(ref):'';
  text(pickerButton.id,ref?`${editionVersion(ref.edition,catalogVersionLabel(ref),ref.distribution)} ▾`:
    `${t('resource.templateFollowProject')} ▾`);
  pickerButton.disabled=draft.view.legacy;
  element<HTMLButtonElement>('template-official-reset').disabled=draft.view.legacy||!ref;
  const container=element('template-settings-sources');container.replaceChildren();
  for(const [index,id] of draft.order.entries()){
    const description=draft.settings.sources.find(source=>source.id===id);
    const issue=draft.settings.issues.find(issue=>issue.id===id);
    const row=document.createElement('div'),label=document.createElement('label'),enabled=document.createElement('input'),name=document.createElement('span');
    row.className='template-source-row';
    row.dataset.sourceId=id;
    label.className='template-source-toggle';
    name.className='template-source-name';
    name.textContent=description?.name??t('resource.templateOfficial');
    enabled.type='checkbox';enabled.checked=draft.selected.has(id);
    enabled.disabled=draft.view.legacy;
    enabled.onchange=()=>{if(enabled.checked)draft.selected.add(id);else draft.selected.delete(id);};
    label.append(enabled,name);row.append(label);
    const sourceVersion=document.createElement('small');sourceVersion.className='badge';
    const diagnostic=draft.settings.sourceDiagnostics?.find(source=>source.id===id&&source.status==='ready');
    const ref=description?diagnostic?.ref:draft.officialRef??diagnostic?.ref;
    const versionLabel=ref&&ref.gameVersion!=='unknown'?
      editionVersion(ref.edition,catalogVersionLabel(ref),ref.distribution):
      !description&&diagnostic?projectVersionLabel(draft.view):t('status.unknown');
    sourceVersion.textContent=t('resource.templateSourceVersion',{version:versionLabel});
    row.append(sourceVersion);
    if(description?.path){
      const path=document.createElement('small');path.textContent=description.path;row.append(path);
    }
    if(issue?.error){
      const detail=document.createElement('small');detail.textContent=issue.error;detail.className='template-source-issue';row.append(detail);
    }
    const actions=document.createElement('div');actions.className='template-source-actions';
    const move=(offset:number)=>{
      const adjacent=index+offset;
      [draft.order[index],draft.order[adjacent]]=[draft.order[adjacent],draft.order[index]];
      renderTemplateSettings();
      const moved=container.querySelector(`.template-source-row[data-source-id="${CSS.escape(id)}"]`);
      const sameDirection=moved?.querySelectorAll<HTMLButtonElement>('.template-source-actions button')[offset<0?0:1];
      (sameDirection&&!sameDirection.disabled?sameDirection:moved?.querySelector<HTMLButtonElement>('.template-source-actions button:not(:disabled)'))?.focus();
    };
    actions.append(templateButton('resource.templateMoveUp',()=>move(-1),index===0||draft.view.legacy),
      templateButton('resource.templateMoveDown',()=>move(1),index===draft.order.length-1||draft.view.legacy));
    if(description)actions.append(templateButton('resource.templateRelocate',()=>void pickConfiguredTemplate(description.kind==='directory'?'directory':'archive',id),draft.view.legacy),
      templateButton('resource.templateRemove',()=>void mutateTemplateSettings(draft,async()=>{
        await resourceTabsQueue.catch(()=>{});
        await request('resource:removeTemplateSource',sourceContext(draft.view),id);
        for(const tab of resourceDock?.tabs()??[])if(tab.kind==='template')tab.state.sourceIds=resourceTabFromDock(tab).sourceIds?.filter(sourceId=>sourceId!==id);
      }),draft.view.legacy));
    else if(ref?.distribution!=='netease')actions.append(templateButton('resource.templatePrepareOfficial',()=>void mutateTemplateSettings(draft,async()=>{
      await request('resource:prepareOfficialTemplate',sourceContext(draft.view),draft.officialRef);
    }),draft.view.legacy||(!draft.officialRef&&draft.view.version==='compatible')));
    row.append(actions);container.append(row);
  }
  for(const id of ['template-settings-mode','template-add-directory','template-add-archive','template-settings-save']){
    element<HTMLButtonElement>(id).disabled=draft.view.legacy;
  }
}
function refreshConfiguredTemplates(view:PackView,forceTabId?:string){
  invalidateSourceThumbnails();
  for(const panel of resourceBrowsers.values()){
    if(forceTabId&&panel.tab.id===forceTabId){panel.signature=undefined;panel.index=undefined;}
    updateResourceBrowser(panel,view);
  }
}
async function mutateTemplateSettings(draft:NonNullable<typeof templateDraft>,action:()=>Promise<void>){
  if(templateSettingsSubmitting||current?.root!==draft.view.root||current.version!==draft.view.version)return;
  const controls=Array.from(templateDialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  for(const control of controls)control.disabled=true;
  try{
    await action();
    if(current?.root===draft.view.root&&current.version===draft.view.version)refreshConfiguredTemplates(current);
    if(templateDraft===draft){text('template-settings-status','');await refreshTemplateSettings(draft);}
  }catch(error){if(templateDraft===draft)text('template-settings-status',String(error));}
  finally{for(const control of controls)if(control.isConnected)control.disabled=false;}
}
async function pickConfiguredTemplate(kind:'directory'|'archive',id?:string){
  const draft=templateDraft;if(!draft)return;
  await mutateTemplateSettings(draft,async()=>{
    const record=await request<TemplateSourceConfig|null>('resource:pickTemplateSource',sourceContext(draft.view),kind,id);
    if(!record)return;
    if(!draft.order.includes(record.id))draft.order.push(record.id);
    if(!id)draft.selected.add(record.id);
  });
}
element('template-settings').onclick=()=>void openTemplateSettings();
function chooseTemplateOfficialVersion(ref?:CatalogSourceRef){
  const draft=templateDraft;if(!draft||!templateDialog.open||templateSettingsSubmitting)return;
  draft.officialRef=ref;
  draft.settings={...draft.settings,issues:draft.settings.issues.filter(issue=>issue.id!=='official'),
    sourceDiagnostics:draft.settings.sourceDiagnostics?.filter(source=>source.id!=='official')};
  if(ref)draft.selected.add('official');
  renderTemplateSettings();void refreshTemplateSettings(draft);
}
bindRelease('template-official-version',{catalog:true,ids:()=>Array.from(pickerSources.keys()),
  initialEdition:()=>templateDraft?.officialRef?.distribution==='netease'?'netease':templateDraft?.officialRef?.edition??'java',
  choose:id=>finishRelease(()=>{
  const ref=pickerSources.get(id)?.ref;
  if(ref)chooseTemplateOfficialVersion(ref);
})});
element('template-official-reset').onclick=()=>chooseTemplateOfficialVersion();
templateDialog.addEventListener('close',()=>{
  if(!picker.hidden&&trigger.id==='template-official-version')closePicker();
});
element('template-add-directory').onclick=()=>void pickConfiguredTemplate('directory');
element('template-add-archive').onclick=()=>void pickConfiguredTemplate('archive');
templateDialog.addEventListener('close',()=>{if(!templateDialog.open)templateDraft=null;});
templateDialog.addEventListener('cancel',event=>{if(templateSettingsSubmitting)event.preventDefault();});
element('template-settings-save').onclick=async()=>{
  const draft=templateDraft;
  if(templateSettingsSubmitting||!draft||!templateDialog.open||current?.root!==draft.view.root||current.version!==draft.view.version)return;
  const {tab}=draft,prior=resourceTabFromDock(tab);
  const active=()=>templateDraft===draft&&templateDialog.open&&current?.root===draft.view.root&&current.version===draft.view.version;
  tab.state.mode=field('template-settings-mode').value;tab.state.sourceIds=draft.order.filter(id=>draft.selected.has(id));
  tab.state.officialRef=draft.officialRef;
  templateSettingsSubmitting=true;
  const unlock=lockDialogControls(templateDialog);
  try{
    await queueResourceTabs(current,resourceDock?.tabs()??[]);
    if(!active())return;
    resourceDock?.updateTab(tab);
    if(tab.id)resourceDock?.activate?.(tab.id);
    refreshConfiguredTemplates(current,tab.id);templateDialog.close();
  }catch(error){if(active()){tab.state.mode=prior.mode;tab.state.sourceIds=prior.sourceIds;tab.state.officialRef=prior.officialRef;text('template-settings-status',String(error));}}
  finally{templateSettingsSubmitting=false;unlock();if(active())renderTemplateSettings();}
};
type BrowseSource={id:string;name:string;keys:string[];roots?:string[];root?:string|null;gameVersion?:string};
const browseRoot=element<HTMLSelectElement>('browse-root');
const browseVersion=element<HTMLButtonElement>('browse-version');
const downloadedRefs=new Map<string,CatalogSourceRef>();
let downloadedRequest=0;
async function refreshBrowseDownloads(){
  const sequence=++downloadedRequest;
  const editions=['java','bedrock'] as const;
  const results=await Promise.allSettled(editions.map(edition=>request<CatalogSourceRef[]>('source:downloaded',edition)));
  if(sequence!==downloadedRequest||current)return;
  downloadedRefs.clear();
  for(const result of results){
    if(result.status==='rejected'){text('notice',String(result.reason));continue;}
    for(const ref of result.value){
      downloadedRefs.set(catalogId(ref),ref);
    }
  }
  if(!picker.hidden&&trigger===browseVersion)renderPicker();
}
const browseSources=new Map<string,BrowseSource>();
let activeBrowseTab:WorkbenchDock.Tab|undefined;
function releaseBrowseSource(id:string){
  if(browseSources.delete(id))void request('source:releaseBrowse',id);
}
function syncBrowseSource(tab:WorkbenchDock.Tab){
  activeBrowseTab=tab;
  const source=browseSources.get(tab.state.sourceId);
  const ref=tab.state.officialRef as CatalogSourceRef|undefined;
  setReleaseButton(browseVersion,tab.state.versionId??'');
  if(ref)text('browse-version',catalogVersionLabel(ref)+' ▾');
  text('browse-name',ref?'':source?.name??'');
  browseRoot.replaceChildren(...(source?.roots??[]).map(root=>new Option(root||'/',root)));
  element('browse-root-field').hidden=browseRoot.options.length<2;
  if(source?.root===null){
    const prompt=new Option(t('resource.templateAssetsRoot'),'',true,true);
    prompt.disabled=true;browseRoot.add(prompt,0);
  }else browseRoot.value=source?.root??'';
  window.uiDropdown.sync(browseRoot);
}
function activateBrowseTab(tab:WorkbenchDock.Tab){
  if(tab.kind==='inspector'){
    if(!activeBrowseTab){
      const remaining=resourceDock?.tabs().find(item=>item.kind==='browse');
      if(remaining)activateBrowseTab(remaining);
    }
    return;
  }
  syncBrowseSource(tab);
  const {selected:key,sourceId}=tab.state;
  if(key&&resourceDock?.tabs().some(item=>item.kind==='inspector')){
    void inspectBrowserSource(undefined,null,{key,kind:ResourceBrowser.kindFor(key)},{kind:'template',id:sourceId});
  }else{clearResourcePreview();resetInspector();}
}
function updateBrowsePanel({tab,browser}:ResourcePanel,source?:BrowseSource){
  browser.update({
    entries:source?.keys.map(key=>({key,kind:ResourceBrowser.kindFor(key)}))??[],
    rootPath:source?.name??t('resource.browserTemplateFull'),
    emptyState:source?.keys.length?undefined:source?{message:t('resource.templateAssetsRoot')}:{
      message:t('resource.templateOfficialVersion'),actionLabel:t('graph.chooseVersion'),
      action:()=>{syncBrowseSource(tab);browseVersion.click();}
    }
  });
}
function mountBrowseDock(){
  window.uiDropdown.enhance(browseRoot);
  const blank=()=>({id:crypto.randomUUID(),kind:'browse',state:{}});
  const layout=(tabs:WorkbenchDock.Tab[]):WorkbenchDock.Node=>({axis:'x',ratio:.73,first:{tabs},second:{tabs:[{id:'inspector',kind:'inspector'}]}});
  resourceDock=WorkbenchDock.mount(resourceDockHost,{
    storageKey:'layout:standalone-resources',transient:true,
    initial:()=>layout([blank()]),
    resetInitial:()=>layout(resourceDock!.tabs().filter(tab=>tab.kind==='browse')),
    valid:tab=>tab.kind==='browse'||tab.kind==='inspector',
    title:tab=>{
      if(tab.kind==='inspector')return t('resource.inspector');
      const source=browseSources.get(tab.state.sourceId);
      return [source?.name??t('resource.browserTemplateFull'),source?.root,tab.state.title].filter(Boolean).join(' · ');
    },
    content:createResourceBrowser,onActivate:activateBrowseTab,
    add:openResourceTabMenu,
    duplicate:tab=>({id:crypto.randomUUID(),kind:tab.kind,state:structuredClone(tab.state)}),
    canDuplicate:tab=>tab.kind==='browse',
    canClose:tab=>tab.kind==='inspector'||!!resourceDock?.tabs().some(item=>item.kind==='browse'&&item.id!==tab.id),
    disposeTab:tab=>{
      if(tab.kind==='inspector'){resourceInspector.hidden=true;element('manage-view').append(resourceInspector);return;}
      resourceBrowsers.get(tab.id)?.browser.dispose();resourceBrowsers.delete(tab.id);
      const id=tab.state.sourceId;
      if(id&&!resourceDock?.tabs().some(item=>item.state?.sourceId===id))releaseBrowseSource(id);
      if(activeBrowseTab===tab)activeBrowseTab=undefined;
    }
  });
  activateBrowseTab(resourceDock.tabs()[0]);
}
async function browseSource(kind:string,ref?:CatalogSourceRef,versionId?:string){
  const target=activeBrowseTab,dock=resourceDock;
  if(!target||!dock||current)return;
  const source=await request<BrowseSource|null>('source:browse',{kind,ref,sourceId:target.state.sourceId,root:kind==='root'?browseRoot.value:undefined});
  if(!source)return;
  browseSources.set(source.id,source);
  if(current||resourceDock!==dock||!dock.tabs().includes(target)){releaseBrowseSource(source.id);return;}
  const tab={id:crypto.randomUUID(),kind:'browse',state:{sourceId:source.id,
    officialRef:kind==='root'?target.state.officialRef:ref,versionId:kind==='root'?target.state.versionId:versionId}};
  const added=kind==='root'||!target.state.sourceId?dock.replaceTab(target.id,tab):dock.add(tab,target.id);
  if(!added){releaseBrowseSource(source.id);throw new Error(t('resource.browserTabLimit'));}
}
bindRelease('browse-version',{catalog:true,local:downloadedRefs,
  ids:()=>[...new Set([...pickerSources.keys(),...downloadedRefs.keys()])],
  initialEdition:()=>sourceEditionOf(activeBrowseTab?.state.officialRef),
  badge:id=>id===latest?t('project.latestBadge'):'',
  choose:id=>finishRelease(()=>void task(async()=>{
    const local=downloadedRefs.get(id);
    if(local)return browseSource('official',local,id);
    const row=pickerSources.get(id);
    const ready=row&&await ensureVersionSource(row);
    if(ready){await browseSource('official',ready.ref,id);void refreshBrowseDownloads();}
  }))});
for(const kind of ['archive','directory'])element('browse-'+kind).onclick=()=>void task(()=>browseSource(kind));
browseRoot.onchange=()=>void task(()=>browseSource('root'));
function render(){
  element('browse-tools').hidden=!!current;
  element('manage-view').querySelector<HTMLElement>('.wb-menubar')!.hidden=!current;
  element('resource-project-notes').hidden=!current;
  if(!current){
    if(!resourceDock)mountBrowseDock();
    else if(activeBrowseTab)activateBrowseTab(activeBrowseTab);
    void refreshBrowseDownloads();
    return;
  }
  ensureResourceDock(current);
  for(const panel of resourceBrowsers.values())updateResourceBrowser(panel,current);
}
function initWorkspaceMode(mode:typeof currentWorkspaceMode){
  StudioPages.init(element(workspaceModes[mode].view),mode==='manage'||mode==='draw'?undefined:mode);
}
function syncWorkspaceNavigation(){
  const library=currentScreenId==='library',hasProject=Boolean(current);
  element('close-project').hidden=!hasProject;
  document.title=current?current.name+' · '+t('appTitle'):t('appTitle');
  document.querySelector<HTMLElement>('#library .project-head')!.hidden=!hasProject||currentWorkspaceMode==='draw';
  element('active').hidden=!hasProject||!library;
  element('home').setAttribute('aria-pressed',String(currentScreenId==='landing'));
  for(const [mode,entry] of Object.entries(workspaceModes)){
    const button=element(`mode-${mode}`);
    button.hidden=entry.project&&!hasProject;
    const selected=library&&mode===currentWorkspaceMode;
    button.classList.toggle('active',selected);
    button.setAttribute('aria-pressed',String(selected));
  }
}
function syncDrawingPage(){
  const draw=element('draw-workbench');
  const active=EditorCore.drawingPageActive(currentScreenId==='library',currentWorkspaceMode==='draw',!draw.closest('[hidden]'));
  window.pixelEditor?.setPageActive(active);
  const mount=element(currentWorkspaceMode==='draw'?'draw-resource-mount':'manage-resource-mount');
  if(resourceDockHost.parentElement!==mount)mount.append(resourceDockHost);
  resourceDockHost.hidden=!current&&currentWorkspaceMode!=='manage';
  element('wb-resources-panel').classList.toggle('no-project',!current);
  const projectHint=document.getElementById('wb-empty-project-hint');
  const localHint=document.getElementById('wb-empty-local-hint');
  if(projectHint)projectHint.hidden=!current;
  if(localHint)localHint.hidden=Boolean(current);
  window.creatorWorkspace?.setPageActive(active);
  if(active)window.pixelEditor?.showResourcesIfEmpty(Boolean(current));
}
function setWorkspaceMode(mode:typeof currentWorkspaceMode){
  if(workspaceModes[mode].project&&!current)return;
  window.pixelEditor?.closePopovers?.();
  window.dispatchEvent(new Event('workbench:close-overlays'));
  for(const hover of Array.from(document.querySelectorAll<HTMLElement>('.rb-hover-preview')))hover.hidden=true;
  currentWorkspaceMode=mode;
  if(mode==='manage')render();
  for(const [id,entry] of Object.entries(workspaceModes))element(entry.view).hidden=id!==mode;
  screen('library');
  if(mode==='tools'&&current&&!field('tool-target-dir').value){
    field('tool-target-dir').value=current.root;
    field('tool-target-dir').dispatchEvent(new Event('input',{bubbles:true}));
  }
}
function syncWorkbenchSelection(){syncTextureMcmetaButton('ed-edit-mcmeta',current,window.pixelEditor?.activeKey()??'');}
window.addEventListener('texturetabchange',syncWorkbenchSelection);
element('ed-edit-mcmeta').onclick=()=>{const key=window.pixelEditor?.activeKey();if(current&&key)void openTextureMcmeta(current,key);};
async function refreshHeaderPackSummary():Promise<void>{
  const view=current;if(!view)return;
  const authorEl=element('author-tag');
  if(view.author){authorEl.hidden=false;authorEl.textContent=t('packInfo.byAuthor',{author:view.author});}
  else{authorEl.hidden=true;authorEl.textContent='';}
  const img=element<HTMLImageElement>('head-pack-cover'),fb=element('head-pack-cover-fallback');
  if(view.hasCover){
    try{
      const url=await loadThumbnail('pack.png',view);
      if(current===view&&url){
        img.src=url;img.hidden=false;fb.hidden=true;return;
      }
    }catch{}
  }
  if(current===view){img.hidden=true;img.removeAttribute('src');fb.hidden=false;}
}
function showPack(data:PackView,reset=true,navigate=true){
  if(!current&&resourceDock){
    const dock=resourceDock;resourceDock=null;
    dock.destroy();
  }
  const previous=current,contextSwitched=previous?.root!==data.root||previous?.version!==data.version;
  if(reset||contextSwitched){clearResourcePreview();resetInspector();textureProjects.clear();}
  if(contextSwitched){clearProjectDrafts();thumbCache.clear();prewarmToken++;element('texture-menu').hidden=true;}
  if(!thumbnailIndex.has(data))thumbnailIndex.set(data,new Map(data.entries.filter(entry=>entry.kind==='texture').map(entry=>[entry.key,entry.revision])));
  current=data;targets();element('migrate').hidden=!data.legacy;element('variant-tools').hidden=data.legacy;
  element<HTMLButtonElement>('current-version').value=variantPickerId(data.version);
  text('current-version',()=>`${projectVersionLabel(data)} ▾`);
  text('active',data.name);text('project-name',data.name);text('project-path',data.root);text('version-tag',()=>t('project.versionTag',{version:projectVersionLabel(data)}));
  if(reset){window.pixelEditor?.resetTabs();setWorkspaceMode(window.pixelEditor?.hasStandalone()?'draw':'manage');}
  if(navigate)screen('library');
  render();
  syncWorkbenchSelection();
  syncTextureMcmetaButton('inspect-edit-mcmeta',current,activeKey);
  if(!navigate&&currentScreenId==='library'&&currentWorkspaceMode==='pack-info'&&contextSwitched)void loadPackInfoStudio();
  void refreshHeaderPackSummary();
  startSilentPrewarm(data);
  void refreshTextureProjects(data).catch(()=>{});
}
async function changeProject(work:()=>Promise<void>){
  if(!await confirmDocumentClose({key:'dialog.unsaved.switchContext'},true))return;
  await resourceTabsQueue.catch(()=>{});
  const draw=element('draw-workbench');
  draw.inert=true;
  try{await work();}finally{draw.inert=false;}
}
click('migrate',()=>changeProject(async()=>{const data=await request<PackView|null>('migrate');if(data)showPack(data);}));click('verify-output',async()=>{if(await request('verifyOutput'))text('notice',t('project.qaRecorded'));});
type DraftSeed={draft:true;importing:boolean;name:string;location:string|null;source?:string;description:string;format?:number|number[];referenceVersion?:string};
function selectPackFormat(format?:number|number[],referenceVersion?:string){
  if(referenceVersion){selected(referenceVersion);return;}
  const selection=inferReferenceVersion(builtInVersions,format,field('version').value);
  if(selection){
    selected(selection.id);
    if(selection.approximate){text('source-format-hint',()=>t('project.referenceApproximate',{version:selection.id}));element('source-format-hint').hidden=false;}
  }
  else{
    const button=element<HTMLButtonElement>('version');
    button.value='';text('version',()=>t('project.compatibleReference'));
  }
}
function inferReferenceVersion(profiles:ReleaseProfile[],format:number|number[]|undefined,preferred:string){
  const [major,minor=0]=Array.isArray(format)?format:[format];
  if(major===undefined||!Number.isSafeInteger(major)||!Number.isSafeInteger(minor)||major<=0||minor<0)return;
  const tuple=(profile:ReleaseProfile)=>Array.isArray(profile.format)?profile.format:[profile.format,0];
  const exact=profiles.filter(profile=>{const [candidateMajor,candidateMinor=0]=tuple(profile);return candidateMajor===major&&candidateMinor===minor;});
  const match=exact.find(profile=>profile.id===preferred)??exact.at(-1);
  if(match)return {id:match.id,approximate:false};
  const closest=profiles.reduce<ReleaseProfile|undefined>((best,profile)=>{
    if(!best)return profile;
    const [candidateMajor,candidateMinor=0]=tuple(profile),[bestMajor,bestMinor=0]=tuple(best);
    const compared=Math.abs(candidateMajor-major)-Math.abs(bestMajor-major)||Math.abs(candidateMinor-minor)-Math.abs(bestMinor-minor);
    return compared<0||compared===0&&candidateMajor<=bestMajor?profile:best;
  },undefined);
  return closest&&{id:closest.id,approximate:true};
}
async function draft(mode:boolean,seed?:DraftSeed){if(!seed)await request('reset');await registryReady;importing=mode;text('draft-title',draftTitle);element('import-tools').hidden=!mode;field('name').value=seed?.name??'';field('description').value=seed?.description??'';selected(latest||builtInVersions.at(-1)?.id||'1.21.3');if(mode&&seed?.source)selectPackFormat(seed.format,seed.referenceVersion);text('source-info',seed?.source||(()=>t('project.notSelected')));text('target',seed?.location||(()=>t('project.notSelected')));screen('draft');field('name').focus();if(seed)void loadVersions().catch(error=>text('catalog-status',String(error)));}
async function openResult(action:string,value:string){await changeProject(async()=>{const result=await request<PackView|DraftSeed|null>(action,value);if(!result)return;if('draft' in result)await draft(result.importing,result);else showPack(result);});}
type WindowStart='home'|'new'|'import'|'opening';
async function startPage(mode:WindowStart){
  if(mode==='home')return;
  if(mode==='opening'){screen('opening');return;}
  void loadVersions().catch(error=>text('catalog-status',String(error)));
  await draft(mode==='import');
}
click('new-window',()=>request<void>('newWindow','home'));
for(const [id,mode] of [['new','new'],['import','import'],['open','opening']] as const){
  click(id,()=>current?request<void>('newWindow',mode):startPage(mode));
}
click('home',async()=>{screen('landing');await dashboard();});element('active').onclick=()=>{if(!busy&&current)showPack(current,false);};
for(const mode of ['file','folder'])click('open-'+mode,()=>openResult('open',mode));
element('retry-location').onclick=()=>element('location').click();
for(const kind of ['folder','zip'])click('source-'+kind,async()=>{const data=await request<SourceView|null>('source',kind);if(!data)return;const fmtLabel=Array.isArray(data.format)?data.format.join('.'):(data.format??t('status.unknown'));text('source-info',t('project.sourceSummary',{path:data.path,count:data.count,format:fmtLabel}));field('description').value=data.description??'';if(!field('name').value)field('name').value=data.path.split(/[\\/]/).pop()!.replace(/\.zip$/i,'');selectPackFormat(data.format,data.referenceVersion);});
click('location',async()=>{const value=await request<string|null>('location');if(value){text('target',value);if(!field('name').value)field('name').value=value.split(/[\\/]/).pop()!;}});
document.querySelector('form')!.onsubmit=event=>{event.preventDefault();void task(()=>changeProject(async()=>{
  const id=field('version').value,row=pickerSources.get(id);
  const ready=row?.ref.edition==='bedrock'?await ensureVersionSource(row):row;
  if(row&&!ready)return;
  const created=await request<PackView&{compatibleImport?:boolean}>('create',{name:field('name').value,description:field('description').value,version:versionText(id),ref:ready?.ref,sourceRoot:ready?.root,importing});
  showPack(created);
  if(created.compatibleImport)text('notice',()=>t('project.compatibleImport'));
}));};
async function refresh(){
  const previous=current;
  try{const updated=await request<PackView>('refresh');if(current===previous){
    invalidateSourceThumbnails();showPack(updated,false);
    if(currentScreenId==='library'&&(currentWorkspaceMode==='pack-info'||
      packInfoRoot===updated.root&&packInfoState?.version===updated.version))void loadPackInfoStudio();
    for(const panel of resourceBrowsers.values())if(panel.tab.kind==='template'){panel.signature=undefined;updateResourceBrowser(panel,updated);}
  }}
  catch(err){text('notice',String(err));}
}
element('refresh').onclick=()=>void refresh();
let lastSilentFocusAt=0,silentRefreshing=false;
function entriesDigest(view:PackView):string{
  return JSON.stringify([view.name,view.version,view.author,view.hasCover,view.entries.map(entry=>[entry.key,entry.revision])]);
}
window.addEventListener('focus',()=>{
  const now=Date.now();
  if(!current||busy||silentRefreshing||now-lastSilentFocusAt<4000)return;
  if(element('library').hidden||!element('problem').hidden)return;
  if(document.querySelector('dialog[open]'))return;
  lastSilentFocusAt=now;silentRefreshing=true;
  const prevView=current,prevSig=entriesDigest(prevView);
  void request<PackView>('refresh').then(nextView=>{
    if(current!==prevView)return;
    if(entriesDigest(nextView)!==prevSig){
      showPack(nextView,false);
    }
  }).catch(()=>{}).finally(()=>{silentRefreshing=false;});
});
const exportDialog=element<HTMLDialogElement>('export-versions');
const exportSelected=new Set<string>();
let exportEdition:VersionEdition='java';
function renderExportVersions(){
  element('export-editions').replaceChildren(...editionOptions.map(edition=>option(editionName(edition),edition===exportEdition,()=>{
    exportEdition=edition;renderExportVersions();
  })));
  element('export-version-list').replaceChildren(...(current?.versionIds??[]).filter(id=>projectVariantEdition(current,id)===exportEdition).map(id=>{
    const label=document.createElement('label'),box=document.createElement('input');
    box.type='checkbox';box.checked=exportSelected.has(id);
    box.onchange=()=>{if(box.checked)exportSelected.add(id);else exportSelected.delete(id);
      element<HTMLButtonElement>('export-versions-confirm').disabled=!exportSelected.size;};
    const ref=current?.variantRefs?.find(item=>item.variantId===id);
    label.className='ed-check';label.append(box,ref?.targetGameVersion===id?id:ref?`${ref.targetGameVersion} (${id})`:id);
    return label;
  }));
  element<HTMLButtonElement>('export-versions-confirm').disabled=!exportSelected.size;
}
async function exportVersions(ids?:string[]){
  const paths=await request<string[]|string|null>('export',ids);
  if(paths&&paths.length)text('notice',()=>t('project.exportedPath',{path:Array.isArray(paths)?paths.join(' · '):paths}));
}
element('export-versions-close').onclick=()=>exportDialog.close();
element('export-versions-confirm').onclick=()=>{exportDialog.close();void task(()=>exportVersions([...exportSelected]));};
click('export',async()=>{
  if(!current||current.legacy){await exportVersions();return;}
  exportSelected.clear();exportSelected.add(current.version);exportEdition=projectVariantEdition(current,current.version);
  renderExportVersions();exportDialog.showModal();
});
element('copy').onclick=async()=>{try{await request('copy',element('reason').textContent);text('notice',t('dialog.error.diagnosticsCopied'));}catch(error){text('notice',String(error));}};
function resetInspector(){activeKey='';syncTileSelection();disposeInspectorModelPreview();element('inspect-empty').hidden=false;element('inspect-detail').hidden=true;text('inspect-name',t('resource.textureDetails'));}
const textureActions={rename:'resource.rename',move:'resource.move',duplicate:'resource.duplicate',delete:'resource.delete'} as const;
type TextureAction=keyof typeof textureActions;
let textureOperationSubmitting=false,textureOperationSession:symbol|undefined;
const textureOperationDialog=element<HTMLDialogElement>('texture-operation');
element('texture-operation-cancel').onclick=()=>{if(!textureOperationSubmitting)textureOperationDialog.close();};
textureOperationDialog.addEventListener('cancel',event=>{if(textureOperationSubmitting)event.preventDefault();});
textureOperationDialog.addEventListener('close',()=>{if(!textureOperationDialog.open&&textureOperationSubmitting)textureOperationSession=undefined;});
async function changeTexture(key:string,operation:TextureAction){
  const project=current;if(!project||project.legacy||textureOperationSession||textureOperationSubmitting)return;
  const dialog=element<HTMLDialogElement>('texture-operation');
  const showDialog=operation!=='duplicate',session=textureOperationSession=Symbol();
  const ownsOperation=()=>textureOperationSession===session&&current?.root===project.root&&current.version===project.version;
  const active=()=>ownsOperation()&&(!showDialog||dialog.open);
  let unlock:(()=>void)|undefined;
  try{
    if(showDialog){
      dialog.dataset.variant=operation==='delete'?'choice':'form';
      const submit=element('texture-operation-confirm');
      submit.classList.toggle('danger',operation==='delete');
      submit.classList.toggle('primary',operation!=='delete');
      text('texture-operation-title',()=>t(textureActions[operation]));text('texture-operation-message',()=>operation==='delete'?t('resource.deleteConfirmation',{path:key}):'');
      element('texture-name-row').hidden=operation!=='rename';element('texture-namespace-row').hidden=operation!=='move';element('texture-directory-row').hidden=operation!=='move';
      field('texture-operation-name').value=key.split('/').pop()??'';field('texture-operation-namespace').value=keyNamespace(key);field('texture-operation-directory').value=keyTextureFolder(key);
      const form=element<HTMLFormElement>('texture-operation-form');
      const confirmed=await new Promise<boolean>(resolve=>{
        const cancelled=()=>{form.onsubmit=null;resolve(false);};
        dialog.addEventListener('close',cancelled,{once:true});
        form.onsubmit=event=>{
          event.preventDefault();
          dialog.removeEventListener('close',cancelled);
          form.onsubmit=event=>event.preventDefault();
          textureOperationSubmitting=true;
          unlock=lockDialogControls(dialog);
          resolve(true);
        };
        dialog.showModal();
        element(operation==='delete'?'texture-operation-cancel':operation==='rename'?'texture-operation-name':'texture-operation-namespace').focus();
      });
      if(!confirmed)return;
    }
    if(!active())return;
    textureOperationSubmitting=true;
    const actions={rename:'renameTexture',move:'moveTexture',duplicate:'duplicateTexture',delete:'deleteTexture'};
    const args=operation==='rename'?[field('texture-operation-name').value.trim()]:operation==='move'?[field('texture-operation-namespace').value.trim(),field('texture-operation-directory').value.trim()]:[];
    await task(async()=>{
      const approval=operation==='delete'?await window.pixelEditor?.approveTextureChanges([key]):undefined;
      if(approval===null||!active())return;
      if(operation==='rename'){
        const [name]=args,filename=name.endsWith('.png')?name:`${name}.png`;
        checkTextureTarget(key,`${key.slice(0,key.lastIndexOf('/')+1)}${filename}`);
      }
      if(operation==='move'){
        const [namespace,directory]=args,filename=key.slice(key.lastIndexOf('/')+1);
        checkTextureTarget(key,`assets/${namespace}/textures/${directory?`${directory}/`:''}${filename}`);
      }
      const result=operation==='duplicate'
        ?await request<{nextKey:string|null;view:PackView}>(actions.duplicate,key,window.pixelEditor?.openProjectTexturePaths()??[],sourceContext(project))
        :await request<{nextKey:string|null;view:PackView}>(actions[operation],key,...args);
      if(!active()||result.view.root!==project.root||result.view.version!==project.version)return;
      if(approval)await approval.closeAfterWrite([key]);
      if(!active())return;
      if(operation!=='duplicate')await window.pixelEditor?.rebindTexture(key,result.nextKey);
      if(!active())return;
      invalidateThumb(key,project);if(result.nextKey)invalidateThumb(result.nextKey,project);
      reselectResourceEntries(key,result.nextKey);
      const selected=activeKey===key;if(selected&&!result.nextKey)resetInspector();showPack(result.view,false);
      if(selected&&result.nextKey)await inspectTexture(result.nextKey,false);
      text('notice',()=>t('resource.actionCompleted',{action:t(textureActions[operation])}));
    });
  }finally{
    if(textureOperationSession===session){
      if(showDialog&&active()){
        element<HTMLFormElement>('texture-operation-form').onsubmit=null;
        dialog.close();
      }
      textureOperationSession=undefined;
    }
    textureOperationSubmitting=false;
    unlock?.();
  }
}
for(const operation of Object.keys(textureActions) as TextureAction[])element(`inspect-${operation}`).onclick=()=>{if(activeKey)void changeTexture(activeKey,operation);};
let textureMenuTarget:{key:string;absent:boolean;x:number;y:number}|undefined;
function openTextureMenu(event:MouseEvent,key:string,absent:boolean){event.preventDefault();textureMenuTarget={key,absent,x:event.clientX,y:event.clientY};renderTextureMenu(textureMenuTarget);}
function renderTextureMenu({key,absent,x,y}:NonNullable<typeof textureMenuTarget>){
  const menu=element('texture-menu');menu.replaceChildren();
  const add=(label:string,action:()=>void)=>{const button=document.createElement('button');button.type='button';button.setAttribute('role','menuitem');button.textContent=label;button.onclick=()=>{menu.hidden=true;action();};menu.append(button);};
  if(textureProjects.has(key)){add(t('resource.openProjectFile'),()=>void openPixelEditor(key,absent,false,'project'));if(!absent)add(t('resource.openOriginalImage'),()=>void openPixelEditor(key,false,false,'raw'));}
  else if(!absent)add(t('resource.openForEditing'),()=>void openPixelEditor(key,false,false));
  const view=current,sidecar=!absent&&view?textureMcmetaAction(view,key):null;
  if(view&&sidecar)add(t(sidecar.label),()=>void openTextureMcmeta(view,key));
  if(absent){add(t('resource.copyVanillaCreate'),()=>void openPixelEditor(key,true,true));add(t('resource.blankCreate'),()=>void openPixelEditor(key,true,false));}
  if(!absent&&!current?.legacy)for(const operation of Object.keys(textureActions) as TextureAction[])add(t(textureActions[operation]),()=>void changeTexture(key,operation));
  add(t('resource.copyFullPath'),()=>void request('copy',key).then(()=>text('notice',t('resource.pathCopied'))).catch(error=>text('notice',String(error))));
  menu.hidden=false;menu.style.left=`${Math.max(0,Math.min(x,innerWidth-menu.offsetWidth))}px`;menu.style.top=`${Math.max(0,Math.min(y,innerHeight-menu.offsetHeight))}px`;
}
document.addEventListener('pointerdown',event=>{const menu=element('texture-menu');if(!menu.contains(event.target as Node))menu.hidden=true;});
document.addEventListener('keydown',event=>{const menu=element('texture-menu');if(event.key==='Escape'&&!menu.hidden){event.preventDefault();event.stopPropagation();menu.hidden=true;}});
let textureProjects=new Set<string>();
function projectBadge(){const badge=document.createElement('span');badge.className='texture-project-badge';badge.textContent=t('resource.projectBadge');return badge;}
async function refreshTextureProjects(view:PackView){
  const keys=view.legacy?[]:await request<string[]>('project:texture-project-list');
  if(current!==view)return;
  const changed=keys.length!==textureProjects.size||keys.some(key=>!textureProjects.has(key));
  if(changed){
    textureProjects=new Set(keys);textureBadgeRevision++;render();
  }
  if(activeKey)syncProjectInspector(activeKey);
}
function syncProjectInspector(key:string){const exists=textureProjects.has(key);element('inspect-project-badge').hidden=!exists;element('inspect-project-open').hidden=!exists;element('inspect-raw-open').hidden=!exists||!current?.present.includes(key);element('inspect-pixel').hidden=exists||!current?.present.includes(key);}
function projectEditorOptions(view:PackView,key:string,exists:boolean):PixelEditorOptions['project']{
  if(view.legacy||!/^assets\/[a-z0-9_.-]+\/textures\/.+\.png$/.test(key))return undefined;
  const assertActive=()=>{if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));};
  return {root:view.root,version:view.version,exists,
    save:async(savedKey,snapshot)=>{assertActive();const result=await request<{revision:string}>('project:texture-project-save',view.version,savedKey,snapshot,view.root);assertActive();if(current)void refreshTextureProjects(current).catch(()=>{});return result;},
    export:async(savedKey,options)=>{assertActive();const result=await request<{conflict:boolean;warnings?:string[];view?:PackView}>('project:texture-project-export',view.version,savedKey,options,view.root);assertActive();if(result.view){invalidateThumb(savedKey,view);showPack(result.view,false,false);}return result;},
    reopen:async(savedKey,mode)=>{await openPixelEditor(savedKey,!current?.present.includes(savedKey),false,mode);}
  };
}
async function openEditorViewport(options:PixelEditorOptions){
  try{
    const opened=await window.pixelEditor?.open(options);
    if(opened)(window.creatorWorkspace as {activate2d?:()=>void}|undefined)?.activate2d?.();
    return opened;
  }
  catch(error){text('notice',error instanceof Error?error.message:String(error));return false;}
}
async function openPixelEditor(key:string,isMissing:boolean,fromRef:boolean,mode:'auto'|'project'|'raw'='auto',templateReference?:string,templateSource:ResourceSource={kind:'template'}):Promise<boolean>{
  const view=current;if(!window.pixelEditor||!view)return false;
  const sameContext=()=>current?.root===view.root&&current.version===view.version;
  const overlay=Boolean(view.entries.find(entry=>entry.key===key)?.overlay);
  if(overlay&&isMissing)return false;
  if(isMissing&&fromRef){
    try{
      const response=await window.studio['resource:importSource'](sourceContext(view),templateSource,key,key) as
        {ok:boolean;value:PackView;error?:string;code?:string;messageKey?:string};
      if(!sameContext())return false;
      if(response.ok)return await openImportedTemplate(view,response.value,key,key,templateSource);
      throw new Error(response.error);
    }catch(error){text('notice',String(error));return false;}
  }
  const project=overlay?undefined:projectEditorOptions(view,key,textureProjects.has(key));
  if(project&&mode!=='raw'){
    try{const result=await request<{snapshot:TextureProjectSnapshot|null;current:TextureFingerprint}>('project:texture-project-read',view.version,key);project.snapshot=result.snapshot??undefined;project.exists=!!result.snapshot;project.fingerprint=result.current;}
    catch(error){text('notice',t('resource.readProjectFailure',{detail:String(error)}));if(current===view){textureProjects.add(key);void inspectTexture(key,isMissing);}return false;}
  }else if(project){
    try{project.fingerprint=(await request<{current:TextureFingerprint}>('project:texture-project-read',view.version,key)).current;}catch{/* 原图模式不依赖项目文件 */}
  }
  if(isMissing&&mode==='project'&&!project?.snapshot)return false;
  if(!sameContext())return false;
  const refUrl=templateReference?await request<ResourceSourcePreview>('resource:sourcePreview',sourceContext(view),templateSource,templateReference)
    .then(result=>result.dataUrl??null).catch(()=>null):overlay?null:await request<string|null>('reference',key).catch(()=>null);
  const metaText=isMissing||overlay?null:await request<string|null>('readTextureMeta',key).catch(()=>null);
  let srcUrl:string|null=null;
  if(!isMissing&&!project?.snapshot){
    try{srcUrl=await request<string>('resource:original',{root:view.root,version:view.version},key);}
    catch(error){if(current===view)text('notice',String(error));return false;}
  }
  if(!sameContext())return false;
  setWorkspaceMode('draw');
  if(!await openEditorViewport({
    key,source:'project',srcUrl,refUrl,metaText,project,mode:project&&(mode==='project'||mode==='auto'&&(project.exists||isMissing))?'project':'raw',
    onSave:async(savedKey,dataUrl)=>{
      invalidateThumb(savedKey,view);
      if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
      const updated=await request<PackView>('saveTexture',savedKey,dataUrl,view.root,view.version);
      if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
      showPack(updated,false,false);
      text('notice',t('resource.textureSaved'));
      if(activeKey===savedKey)void inspectTexture(savedKey,false);
    },
    onSaveMeta:overlay?undefined:async(savedKey,nextMeta)=>{await request('saveTextureMeta',savedKey,nextMeta);},
    onClose:()=>setWorkspaceMode('manage')
  }))return false;
  syncWorkbenchSelection();
  return true;
}
document.addEventListener('click',e=>{
  const more=document.getElementById('project-more') as HTMLDetailsElement|null;
  if(more?.open&&!(e.target as HTMLElement|null)?.closest?.('#project-more'))more.open=false;
});
for(const id of ['template-settings','verify-output']){
  document.getElementById(id)?.addEventListener('click',()=>{const more=document.getElementById('project-more') as HTMLDetailsElement|null;if(more)more.open=false;});
}
click('close-project',()=>changeProject(async()=>{
  await request('closeProject');
  clearProjectDrafts();
  const target=field('tool-target-dir');
  if(target.value===current?.root){
    target.value='';target.dispatchEvent(new Event('input',{bubbles:true}));
  }
  current=null;
  resourceDock?.destroy();resourceDock=null;resourceDockContext='';thumbCache.clear();invalidateSourceThumbnails();
  window.pixelEditor?.resetTabs();
  clearResourcePreview();resetInspector();textureProjects.clear();
  setWorkspaceMode('manage');
}));
element('mode-manage').onclick=()=>setWorkspaceMode('manage');
element('mode-draw').onclick=()=>setWorkspaceMode('draw');
element('mode-tools').onclick=()=>setWorkspaceMode('tools');
element('mode-format-code').onclick=()=>setWorkspaceMode('format-code');
async function openLocalTextures(files:LocalTexture[]){
  if(!files.length)return;
  setWorkspaceMode('draw');
  for(const file of files)await window.pixelEditor?.openLocal(file);
  (window.creatorWorkspace as {activate2d?:()=>void}|undefined)?.activate2d?.();
}
for(const id of ['wb-empty-open','wb-open-local'])click(id,async()=>openLocalTextures(await request<LocalTexture[]>('local:open')));
click('creator-open-existing',async()=>{
  const picked=await request<{kind:'texture';texture:LocalTexture}|{kind:'model'|'project';path:string|null}|null>('local:open','creator');
  if(picked?.kind==='texture')await openLocalTextures([picked.texture]);
  else if(picked?.path)await window.creatorWorkspace?.openStandalone(picked.kind==='model'?'open-file':'open-project',picked.path);
});
element('mode-pack-info').onclick=()=>setWorkspaceMode('pack-info');
element('open-pack-info-btn').onclick=()=>setWorkspaceMode('pack-info');
element('head-info-btn').onclick=()=>setWorkspaceMode('pack-info');
type McLangView={key:string;template:Record<string,string>;overrides:Record<string,string>;sharedOverrides:Record<string,string>;templateRev:string|null;resourceRev:string|null;sharedRev:string|null;sharedActive:boolean;format:string|null;source:string|null;cachedAt:string|null;offline:boolean;availableLangs:string[];unavailable?:string[]};
let languageView:McLangView|undefined,languageIdentity='',languagePage=0,languagePageSize=1,languageBusy=false;
let activeMcLangEditor:HTMLTextAreaElement|null=null;
const languageDraft=new Map<string,string|null>();
const languageTableWrap=element('mc-lang-table-wrap'),languageTable=element<HTMLTableElement>('mc-lang-table');
const languageEditDialog=element<HTMLDialogElement>('mc-lang-edit'),languageEditValue=element<HTMLTextAreaElement>('mc-lang-edit-value');
let languageEditKey:string|null=null;
element('mc-lang-fmt-bar').append(
  window.mcFormat.createFormatToolbar(()=>activeMcLangEditor)
);
element('mc-lang-edit-format').append(window.mcFormat.createFormatToolbar(()=>languageEditValue.readOnly?null:languageEditValue));
function openLanguageEditor(key:string,value:string,readOnly:boolean){
 languageEditKey=key;
 text('mc-lang-edit-key',key);
 languageEditValue.value=value;
 languageEditValue.readOnly=readOnly;
 languageEditDialog.showModal();
 languageEditValue.focus();
}
languageEditValue.oninput=()=>{if(languageEditKey!==null)languageDraft.set(languageEditKey,languageEditValue.value);};
element('mc-lang-edit-close').onclick=()=>languageEditDialog.close();
languageEditDialog.addEventListener('close',()=>{
 const key=languageEditKey;
 languageEditKey=null;
 renderLanguage();
 for(const row of Array.from(languageTable.tBodies[0].rows)){
  if(row.dataset.langKey===key){row.querySelector<HTMLButtonElement>('.mclang-edit-action')?.focus();break;}
 }
});
element('mc-lang-fmt-toggle').onclick=()=>{
  const bar=element('mc-lang-fmt-bar');
  bar.hidden=!bar.hidden;
  element('mc-lang-fmt-toggle').setAttribute('aria-pressed',String(!bar.hidden));
};
function languageContext(){
 const ref=current?.variantRefs?.find(item=>item.variantId===current?.version);
 const bedrock=(ref?.edition??current?.edition)==='bedrock';
 return {root:current?.root,version:current?.version,gameVersion:ref?.targetGameVersion??current?.version,bedrock,
   namespace:bedrock?'minecraft':field('mc-lang-namespace').value.trim(),lang:field('mc-lang-code').value.trim().toLowerCase()};
}
function visibleLanguageRows():number{
 const height=languageTableWrap.clientHeight;
 if(!height)return languagePageSize;
 const rowHeight=parseFloat(getComputedStyle(languageTableWrap).getPropertyValue('--mclang-row-height'));
 const headerHeight=languageTable.tHead?.getBoundingClientRect().height??0;
 return Number.isFinite(rowHeight)&&rowHeight>0?Math.max(0,Math.floor((height-headerHeight-1)/rowHeight)):languagePageSize;
}
new ResizeObserver(()=>{
 const next=visibleLanguageRows();
 if(next===languagePageSize)return;
 const focused=document.activeElement instanceof HTMLTextAreaElement&&languageTable.contains(document.activeElement)?document.activeElement:null;
 const row=focused?.closest('tr'),start=focused?.selectionStart,end=focused?.selectionEnd;
 const rowIndex=row?row.sectionRowIndex:0;
 const first=languagePage*Math.max(1,languagePageSize)+rowIndex;
 languagePageSize=next;
 languagePage=Math.floor(first/Math.max(1,next));
 renderLanguage();
 if(row){
  const replacement=Array.from(languageTable.tBodies[0].rows).find(item=>item.dataset.langKey===row.dataset.langKey)?.querySelector('textarea');
  replacement?.focus({preventScroll:true});
  if(start!==undefined&&end!==undefined)replacement?.setSelectionRange(start,end);
 }
}).observe(languageTableWrap);
function formatIsoFriendly(iso:string|null):string{
  if(!iso)return '';
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return iso;
  return d.toLocaleString();
}
function renderLanguage(){
 const view=languageView,editable=Boolean(view&&(view.format==='json'||view.format==='lang'))&&!languageBusy;
 const selection=languageContext(),vanilla=selection.namespace==='minecraft'&&selection.version!=='compatible';
 if(languageEditDialog.open)languageEditValue.readOnly=!editable;
 for(const id of ['mc-lang-add','mc-lang-save'])element<HTMLButtonElement>(id).disabled=!editable;
 element<HTMLButtonElement>('mc-lang-export').disabled=!editable||!view||(vanilla?!view.templateRev:view.resourceRev===null&&!view.sharedActive);
 for(const id of ['mc-lang-namespace','mc-lang-code'])field(id).disabled=languageBusy;
 if(selection.bedrock){field('mc-lang-namespace').value='minecraft';field('mc-lang-namespace').disabled=true;}
 const update=element<HTMLButtonElement>('mc-lang-update');update.hidden=!vanilla||selection.bedrock;update.disabled=languageBusy||update.hidden;
 text('mc-lang-format-badge',(view?.format||'json').toUpperCase());
 const namespaces=new Set(['minecraft',...(current?.namespaces??[])]);
 for(const entry of current?.entries??[]){
  const match=/^(?:[^/]+\/)?assets\/([^/]+)\/lang\/[^/]+\.(?:json|lang)$/i.exec(entry.key);
  if(match)namespaces.add(match[1]);
 }
 window.uiDropdown.setSuggestions(field('mc-lang-namespace'),[...namespaces]);
 window.uiDropdown.setSuggestions(field('mc-lang-code'),[...new Set(['zh_cn','en_us','zh_tw','ja_jp','ko_kr','ru_ru','de_de','fr_fr',...(view?.availableLangs??[])])]);
 const body=element('mc-lang-rows'),emptyEl=element('mc-lang-empty');
 text('mc-lang-empty',()=>t(selection.bedrock?'mcLang.packEmptyHint':vanilla?'mcLang.emptyHint':'mcLang.customEmptyHint'));
 const previousEditorKey=activeMcLangEditor?.closest('tr')?.dataset.langKey;
 activeMcLangEditor=null;
 body.replaceChildren();
 if(!view){
  emptyEl.hidden=false;
  text('mc-lang-stats-pill','');
  text('mc-lang-page',()=>t('mcLang.page',{page:1,total:1}));
  element<HTMLButtonElement>('mc-lang-prev').disabled=true;
  element<HTMLButtonElement>('mc-lang-next').disabled=true;
  return;
 }
 const overrides=view.resourceRev!==null?view.overrides:view.sharedActive?view.sharedOverrides:{};
 const query=field('mc-lang-search').value.toLowerCase(),filter=field('mc-lang-filter').value;
 let modifiedTotal=0,customTotal=0;
 const allKeys=[...new Set([...Object.keys(view.template),...Object.keys(overrides),...languageDraft.keys()])].sort();
 for(const k of allKeys){
  const isCustom=!Object.hasOwn(view.template,k),orig=isCustom?undefined:view.template[k];
  const val=languageDraft.has(k)?languageDraft.get(k)??orig:Object.hasOwn(overrides,k)?overrides[k]:orig;
  if(isCustom&&val!==undefined)customTotal++;
  else if(!isCustom&&val!==orig)modifiedTotal++;
 }
 text('mc-lang-stats-pill',()=>t('mcLang.statsSummary',{total:allKeys.length,modified:modifiedTotal+customTotal}));
 const rows=allKeys.flatMap(key=>{
  const custom=!Object.hasOwn(view.template,key),original=custom?undefined:view.template[key];
  const value=languageDraft.has(key)?languageDraft.get(key)??original:Object.hasOwn(overrides,key)?overrides[key]:original;
  const state=custom?'custom':value===original?'unchanged':'modified';
  const hasFmt=window.mcFormat.hasFormatting(value||original||'',true);
  const filterMatch=!filter||(filter==='formatted'?hasFmt:filter===state);
  return (value!==undefined||!custom)&&filterMatch&&[key,original,value].some(item=>item?.toLowerCase().includes(query))?[{key,original,value,custom,state}]:[];
 });
 emptyEl.hidden=rows.length>0;
 const pageSize=Math.max(1,languagePageSize),total=Math.max(1,Math.ceil(rows.length/pageSize));
 languagePage=Math.max(0,Math.min(total-1,languagePage));
 element<HTMLButtonElement>('mc-lang-prev').disabled=!languagePageSize||languagePage<=0;
 element<HTMLButtonElement>('mc-lang-next').disabled=!languagePageSize||languagePage>=total-1;
 text('mc-lang-page',()=>t('mcLang.page',{page:languagePage+1,total}));
 for(const {key,original,value,custom,state} of rows.slice(languagePage*pageSize,languagePage*pageSize+languagePageSize)){
  const row=document.createElement('tr');
  row.dataset.langKey=key;
  if(state==='modified'||state==='custom')row.className='is-modified';
  const keyCell=row.insertCell();keyCell.className='mclang-key-cell';
  const keySpan=document.createElement('span');keySpan.textContent=key;keySpan.title=key;keyCell.append(keySpan);
  if(custom){const tag=document.createElement('span');tag.className='mclang-custom-tag';tag.textContent=t('mcLang.custom');keyCell.append(tag);}
  const tplCell=row.insertCell();tplCell.className='mclang-tpl-cell';
  const origStr=original??'';
  const templateSummary=document.createElement('div');templateSummary.className='mclang-template-summary';templateSummary.title=origStr;
  if(window.mcFormat.hasFormatting(origStr,false)){
    window.mcFormat.renderFormatted(templateSummary,origStr.replace(/\s+/g,' '),{defaultColor:'var(--muted)',highlightPlaceholders:true});
  }else{
    templateSummary.textContent=origStr.replace(/\s+/g,' ');
  }
  tplCell.append(templateSummary);
  const valCell=row.insertCell();
  const editor=document.createElement('textarea');
  editor.className='mclang-input';
  editor.rows=1;
  editor.wrap='off';
  editor.value=value??'';
  editor.readOnly=!editable;
  editor.setAttribute('aria-label',t('mcLang.translation')+' · '+key);
  if(key===previousEditorKey)activeMcLangEditor=editor;
  const editorField=document.createElement('div');editorField.className='mclang-value-field';
  const summary=document.createElement('button');summary.type='button';summary.tabIndex=-1;summary.className='mclang-value-summary';
  summary.onclick=()=>openLanguageEditor(key,editor.value,!editable);
  editorField.append(editor,summary);
  const livePreview=document.createElement('div');
  livePreview.className='mclang-inline-preview';
  const syncRowPreview=()=>{
    summary.hidden=editor.value.length<=70&&!editor.value.includes('\n');
    summary.textContent=summary.hidden?'':editor.value.replace(/\s+/g,' ');
    summary.title=t('mcLang.editFull');
    if(window.mcFormat.hasFormatting(editor.value,true)){
      livePreview.hidden=false;
      window.mcFormat.renderFormatted(livePreview,editor.value.replace(/\s+/g,' '),{defaultColor:'var(--ink)',highlightPlaceholders:true});
    }else{
      livePreview.hidden=true;
      livePreview.replaceChildren();
    }
  };
  syncRowPreview();
  editor.onfocus=()=>{activeMcLangEditor=editor;};
  editor.oninput=()=>{
    languageDraft.set(key,editor.value);
    row.classList.toggle('is-modified',custom||editor.value!==origStr);
    syncRowPreview();
  };
  valCell.append(editorField,livePreview);
  const actCell=row.insertCell();actCell.className='mclang-act-cell';
  const expand=document.createElement('button');expand.type='button';expand.className='btn-sm mclang-edit-action';
  expand.textContent=t('mcLang.editFull');
  expand.onclick=()=>openLanguageEditor(key,editor.value,!editable);
  const reset=document.createElement('button');reset.type='button';reset.className='btn-sm';reset.disabled=!editable;
  reset.textContent=custom?t('resource.delete'):t('mcLang.restore');
  reset.onclick=()=>{languageDraft.set(key,null);renderLanguage();};
  actCell.append(expand,reset);
  body.append(row);
 }
}
async function languageAction(action:'open'|'update'|'save'|'export'){
 const selection=languageContext(),{root,version,namespace,lang}=selection,identity=JSON.stringify(selection);if(!root||!version||languageBusy)return;
 if(identity!==languageIdentity&&languageDraft.size){
  const previousIdentity=languageIdentity;
  languageBusy=true;
  const accepted=await confirmDiscardDraft().finally(()=>{languageBusy=false;});
  if(JSON.stringify(languageContext())!==identity||languageIdentity!==previousIdentity)return;
  if(!accepted){
   const previous=JSON.parse(previousIdentity);
   for(const [id,value] of [['mc-lang-code',previous.lang],['mc-lang-namespace',previous.namespace]]){
    const control=field(id);control.value=value;
    if(control instanceof HTMLSelectElement)window.uiDropdown.sync(control);
   }
   return;
  }
 }
 if(identity!==languageIdentity){languageDraft.clear();languageView=undefined;languageIdentity=identity;languagePage=0;}
 const editKey=languageEditKey,editWasReadOnly=languageEditValue.readOnly;
 if(action==='save'&&languageEditDialog.open)languageEditValue.readOnly=true;
 languageBusy=true;renderLanguage();const ctx={root,version};
 try{
  if(action==='update'&&namespace==='minecraft'&&version!=='compatible'&&!selection.bedrock){
   if(languageDraft.size){text('mc-lang-status',()=>t('mcLang.saveFirst'));return;}
   const result=await request<{needsClientDownload?:boolean;clientSize:number}>('mcLang:update',selection.gameVersion,lang,false);
   if(result.needsClientDownload){
    if(JSON.stringify(languageContext())!==identity)return;
    const accepted=await EditorCore.confirmChoice({title:t('mcLang.update'),message:t('mcLang.confirm',{size:result.clientSize}),confirmLabel:t('settings.clients.download')});
    if(!accepted||JSON.stringify(languageContext())!==identity||languageIdentity!==identity)return;
    await request('mcLang:update',selection.gameVersion,lang,true);
   }
  }
  if(action==='save'&&languageView){if(!languageDraft.size)return;languageView=await request('mcLang:saveOverrides',ctx,namespace,lang,Object.fromEntries(languageDraft),languageView.templateRev,languageView.resourceRev,languageView.sharedRev,{allowLang:true,key:languageView.key});languageDraft.clear();}
  else if(action==='export'){if(languageDraft.size){text('mc-lang-status',()=>t('mcLang.saveFirst'));return;}await request('mcLang:exportFull',ctx,namespace,lang,{allowLang:true});}
  else if(action!=='open'||!languageDraft.size)languageView=await request('mcLang:open',ctx,namespace,lang);
  const view=languageView;text('mc-lang-status',()=>namespace==='minecraft'&&version!=='compatible'?
    [selection.bedrock?view?.key:t('mcLang.status',{version:selection.gameVersion??version,state:t(view?.cachedAt?'mcLang.cached':'mcLang.missing'),date:formatIsoFriendly(view?.cachedAt??null)}),
      selection.bedrock&&!view?.templateRev&&t('mcLang.missing'),
      view?.source&&t('mcLang.origin',{source:t('mcLang.source.'+view.source),rev:(view.templateRev??'').slice(0,12)}),
      view?.unavailable?.length&&t('mcLang.unavailableSources',{sources:view.unavailable.join(', ')}),
      view?.offline&&t('mcLang.offline')].filter(Boolean).join(' · '):view?.key??'');
 }catch(error){text('mc-lang-status',String(error));}finally{
  if(action==='save'&&languageEditDialog.open&&languageEditKey===editKey)languageEditValue.readOnly=editWasReadOnly;
  languageBusy=false;renderLanguage();
 }
}
element('mode-mc-lang').onclick=()=>{setWorkspaceMode('mc-lang');void languageAction('open');};
for(const id of ['mc-lang-namespace','mc-lang-code'])field(id).onchange=()=>void languageAction('open');
for(const action of ['update','save','export'] as const)element('mc-lang-'+action).onclick=()=>void languageAction(action);
element('mc-lang-add').onclick=()=>{field('mc-lang-new-key').value='';element<HTMLDialogElement>('mc-lang-new').showModal();field('mc-lang-new-key').focus();};
element<HTMLFormElement>('mc-lang-new-form').onsubmit=event=>{event.preventDefault();const key=field('mc-lang-new-key').value.trim();if(!key||[languageView?.template,languageView?.overrides,languageView?.sharedActive?languageView?.sharedOverrides:undefined].some(values=>values&&Object.hasOwn(values,key))||languageDraft.has(key)){field('mc-lang-new-key').setCustomValidity(t('mcLang.keyInvalid'));field('mc-lang-new-key').reportValidity();return;}element<HTMLDialogElement>('mc-lang-new').close();languageDraft.set(key,'');field('mc-lang-search').value=key;field('mc-lang-filter').value='';languagePage=0;renderLanguage();};
field('mc-lang-new-key').oninput=()=>field('mc-lang-new-key').setCustomValidity('');
element('mc-lang-new-cancel').onclick=()=>element<HTMLDialogElement>('mc-lang-new').close();
document.addEventListener('keydown',event=>{
 if(event.defaultPrevented||element('mc-lang-view').hidden||!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=='s')return;
 const modal=document.querySelector('dialog[open]');
 if(modal&&(!(event.target instanceof Element)||event.target.closest('dialog[open]')!==languageEditDialog))return;
 event.preventDefault();
 if(languageView&&(languageView.format==='json'||languageView.format==='lang'))void languageAction('save');
});
field('mc-lang-search').oninput=field('mc-lang-filter').onchange=()=>{languagePage=0;renderLanguage();};
element('mc-lang-prev').onclick=()=>{languagePage--;renderLanguage();};element('mc-lang-next').onclick=()=>{languagePage++;renderLanguage();};
window.addEventListener('localechange',()=>{if(!element('mc-lang-view').hidden)renderLanguage();});

// Inspector Zoom-Compare Modal
const openResourceCompare=(()=>{
  type CmpMode='side'|'overlay'|'split';
  let cmpMode:CmpMode='side',cmpZoom=8,cmpAlpha=0.5,cmpSplit=0.5,cmpPanX=0,cmpPanY=0;
  let autoFit=true,compareLoad=0;
  let curImg:HTMLImageElement|null=null,refImg:HTMLImageElement|null=null;
  let region:ProjectNotesDrawer.Ref['uvRect'];
  const regionHighlights=new Map<string,HTMLElement>();
  let dragStart:{pointer:number;x:number;y:number;ox:number;oy:number}|null=null;
  const dlg=()=>element<HTMLDialogElement>('compare-dialog');
  const loadImg=(url:string)=>new Promise<HTMLImageElement>((resolve,reject)=>{
    const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('load failed'));img.src=url;
  });
  function compareBounds(){
    return {
      width:Math.max(curImg?.naturalWidth||0,refImg?.naturalWidth||0,1),
      height:Math.max(curImg?.naturalHeight||0,refImg?.naturalHeight||0,1)
    };
  }
  function showCompareImage(id:string,source:HTMLImageElement|null){
    const image=element<HTMLImageElement>(id);
    image.hidden=!source;
    if(!source){image.removeAttribute('src');return;}
    if(image.getAttribute('src')!==source.src)image.src=source.src;
    image.style.width=`${source.naturalWidth*cmpZoom}px`;
    image.style.height=`${source.naturalHeight*cmpZoom}px`;
  }
  function showCompareRegion(id:string){
    const image=element<HTMLImageElement>(id);
    let highlight=regionHighlights.get(id);
    if(!highlight&&region){
      highlight=document.createElement('span');
      highlight.setAttribute('aria-hidden','true');
      Object.assign(highlight.style,{position:'absolute',pointerEvents:'none',outline:'2px solid white',boxShadow:'0 0 0 4px black'});
      image.after(highlight);
      regionHighlights.set(id,highlight);
    }
    if(!highlight)return;
    highlight.hidden=!region||image.hidden;
    if(region)Object.assign(highlight.style,{
      left:`${region.x*cmpZoom}px`,top:`${region.y*cmpZoom}px`,
      width:`${region.width*cmpZoom}px`,height:`${region.height*cmpZoom}px`
    });
  }
  function renderComparePan(){
    const stage=element('cmp-stage');
    stage.style.setProperty('--cmp-pan-x',`${cmpPanX}px`);
    stage.style.setProperty('--cmp-pan-y',`${cmpPanY}px`);
  }
  function renderCompare(){
    const {width,height}=compareBounds();
    element('cmp-side-view').hidden=cmpMode!=='side';
    element('cmp-single-view').hidden=cmpMode==='side';
    element('cmp-alpha-wrap').hidden=cmpMode!=='overlay';
    element('cmp-split-wrap').hidden=cmpMode!=='split';
    element('cmp-mode-side').setAttribute('aria-pressed',String(cmpMode==='side'));
    element('cmp-mode-overlay').setAttribute('aria-pressed',String(cmpMode==='overlay'));
    element('cmp-mode-split').setAttribute('aria-pressed',String(cmpMode==='split'));
    if(autoFit)cmpZoom=computeCompareFit();
    const zoomLabel=Number(cmpZoom.toPrecision(3));
    for(const [name,img] of [['cur',curImg],['ref',refImg]] as const){
      const dimensions=img?`${img.naturalWidth} × ${img.naturalHeight} · ${zoomLabel}×`:'—';
      text(`cmp-${name}-size`,dimensions);
      text(`cmp-mix-${name}-size`,dimensions);
      showCompareImage(`cmp-${name}-image`,img);
      showCompareImage(`cmp-mix-${name}-image`,img);
    }
    const scene=element('cmp-mix-scene');
    showCompareRegion('cmp-ref-image');
    showCompareRegion('cmp-mix-ref-image');
    scene.style.width=`${width*cmpZoom}px`;
    scene.style.height=`${height*cmpZoom}px`;
    const refLayer=element('cmp-mix-ref-layer'),curLayer=element('cmp-mix-cur-layer'),line=element('cmp-split-line');
    const split=cmpMode==='split',offset=width*cmpZoom*cmpSplit;
    refLayer.style.clipPath=split?`inset(0 ${width*cmpZoom-offset}px 0 0)`:'';
    curLayer.style.clipPath=split?`inset(0 0 0 ${offset}px)`:'';
    curLayer.style.opacity=cmpMode==='overlay'?String(cmpAlpha):'';
    line.hidden=!split;
    line.style.left=`${offset}px`;
    renderComparePan();
  }
  function computeCompareFit(){
    const {width,height}=compareBounds();
    const fit=(viewport:HTMLElement,imageWidth:number,imageHeight:number)=>
      Math.min(Math.max(1,viewport.clientWidth-16)/imageWidth,Math.max(1,viewport.clientHeight-16)/imageHeight);
    if(cmpMode!=='side')return Math.min(16,fit(element('cmp-single-view').querySelector<HTMLElement>('.cmp-viewport')!,width,height));
    const viewports=element('cmp-side-view').querySelectorAll<HTMLElement>('.cmp-viewport');
    return Math.min(16,curImg?fit(viewports[0],curImg.naturalWidth,curImg.naturalHeight):16,
      refImg?fit(viewports[1],refImg.naturalWidth,refImg.naturalHeight):16);
  }
  const zoom=element<HTMLSelectElement>('cmp-zoom');
  function fitCompare(){
    cmpPanX=0;cmpPanY=0;autoFit=true;
    zoom.value='fit';window.uiDropdown.sync(zoom);renderCompare();
  }
  async function openCompare(view:PackView,key:string,overlay?:string|null,source?:ResourceSource,requestedRegion?:ProjectNotesDrawer.Ref['uvRect']){
    const load=++compareLoad,selection=resourcePreviewSequence,ctx=sourceContext(view);
    const baseKey=overlay?key.slice(overlay.length+1):key;
    const hasCurrent=Boolean(packResourceEntry(view,key));
    const original=hasCurrent?request<string>('resource:original',ctx,key).catch(()=>request<string|null>('resource:preview',ctx,key)):Promise.resolve(null);
    const reference=source||overlay||!hasCurrent&&inspectorTemplateSource
      ?request<ResourceSourcePreview>('resource:sourcePreview',ctx,source??inspectorTemplateSource??{kind:'template'},baseKey).then(result=>result.dataUrl??null)
      :request<string|null>('reference',baseKey);
    const readImage=(url:Promise<string|null>)=>url.then(data=>data?loadImg(data):null).catch(()=>null);
    const [nextCurrent,nextReference]=await Promise.all([readImage(original),readImage(reference)]);
    if(load!==compareLoad||selection!==resourcePreviewSequence||current?.root!==view.root||current.version!==view.version||source&&!nextReference)return false;
    if(requestedRegion&&nextReference){
      const {x,y,width,height}=requestedRegion;
      const left=Math.max(x,0),top=Math.max(y,0);
      const right=Math.min(x+width,nextReference.naturalWidth),bottom=Math.min(y+height,nextReference.naturalHeight);
      if(right<=left||bottom<=top)return false;
      region={x:left,y:top,width:right-left,height:bottom-top};
      cmpMode='side';
    }else region=undefined;
    curImg=nextCurrent;refImg=nextReference;
    text('cmp-title',key.split('/').pop()||t('resource.enlargeComparison'));
    text('cmp-path',window.i18n.shortPath(key));
    if(!dlg().open)dlg().showModal();
    fitCompare();
    return true;
  }
  const compareSelection=()=>{if(current&&activeKey)void openCompare(current,activeKey);};
  element('inspect-zoom').onclick=compareSelection;
  element('inspect-img-box').onclick=compareSelection;
  element('inspect-ref-box').onclick=compareSelection;
  element('cmp-close').onclick=()=>{if(dlg().open)dlg().close();};
  dlg().addEventListener('close',()=>{compareLoad++;curImg=null;refImg=null;region=undefined;renderCompare();});
  element('cmp-reset').onclick=fitCompare;
  element('cmp-mode-side').onclick=()=>{cmpMode='side';renderCompare();};
  element('cmp-mode-overlay').onclick=()=>{cmpMode='overlay';renderCompare();};
  element('cmp-mode-split').onclick=()=>{cmpMode='split';renderCompare();};
  zoom.onchange=()=>{
    if(zoom.value==='fit'){fitCompare();return;}
    autoFit=false;cmpZoom=Number(zoom.value);renderCompare();
  };
  element<HTMLInputElement>('cmp-alpha').oninput=e=>{cmpAlpha=Number((e.target as HTMLInputElement).value)/100;renderCompare();};
  element<HTMLInputElement>('cmp-split').oninput=e=>{cmpSplit=Number((e.target as HTMLInputElement).value)/100;renderCompare();};
  const stage=element('cmp-stage');
  new ResizeObserver(()=>{if(autoFit&&dlg().open)renderCompare();}).observe(stage);
  stage.addEventListener('wheel',e=>{
    e.preventDefault();
    const steps=Array.from(zoom.options).map(option=>Number(option.value)).filter(Number.isFinite);
    const next=e.deltaY<0?steps.find(value=>value>cmpZoom):steps.reverse().find(value=>value<cmpZoom);
    if(next===undefined)return;
    autoFit=false;cmpZoom=next;zoom.value=String(next);window.uiDropdown.sync(zoom);
    renderCompare();
  },{passive:false});
  stage.addEventListener('pointerdown',e=>{
    if(e.button!==0||dragStart)return;
    dragStart={pointer:e.pointerId,x:e.clientX,y:e.clientY,ox:cmpPanX,oy:cmpPanY};
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove',e=>{
    if(dragStart?.pointer!==e.pointerId)return;
    cmpPanX=dragStart.ox+(e.clientX-dragStart.x);
    cmpPanY=dragStart.oy+(e.clientY-dragStart.y);
    renderComparePan();
  });
  stage.addEventListener('lostpointercapture',e=>{if(dragStart?.pointer===e.pointerId)dragStart=null;});
  return openCompare;
})();
click('inspect-pixel',async()=>{if(activeKey)await openPixelEditor(activeKey,false,false);});
click('inspect-edit-mcmeta',async()=>{if(current&&activeKey)await openTextureMcmeta(current,activeKey);});
click('inspect-project-open',async()=>{if(activeKey)await openPixelEditor(activeKey,!current?.present.includes(activeKey),false,'project');});
click('inspect-raw-open',async()=>{if(activeKey)await openPixelEditor(activeKey,false,false,'raw');});
click('inspect-draft-blank',async()=>{if(activeKey)await openPixelEditor(activeKey,true,false);});
click('inspect-draft-ref',async()=>{if(activeKey&&current)await beginTemplateDraft(current,activeKey,inspectorTemplateSource??undefined);});
element('inspect-edit').onclick=()=>{if(activeKey)void request('openTexture',activeKey).catch(err=>text('notice',String(err)));};
element('inspect-reveal').onclick=()=>{if(activeKey)void request('revealTexture',activeKey).catch(err=>text('notice',String(err)));};
element('inspect-copy').onclick=async()=>{if(!activeKey)return;try{await request('copy',activeKey);text('notice',t('resource.pathCopied'));}catch(error){text('notice',String(error));}};
click('diagnose',async()=>{
  const res=await request<{checked:number;issues:Array<{severity:'error'|'warn';file:string;message:string}>}>('diagnose');
  showPanel('check',()=>{
    const details=res.issues.length?res.issues.map(item=>t('dialog.packCheck.issue',{severity:item.severity==='error'?t('dialog.packCheck.error'):t('dialog.packCheck.warning'),file:item.file,message:item.message})).join('\n\n'):t('dialog.packCheck.noIssues');
    return t('dialog.packCheck.summary',{checked:res.checked,count:res.issues.length,details});
  });
});
let dragDepth=0;
let internalDragActive=false;
window.addEventListener('dragstart',e=>{
  internalDragActive=true;
  try{e.dataTransfer?.setData('application/x-rpm-internal','1');}catch{}
},true);
window.addEventListener('dragend',()=>{
  internalDragActive=false;
  dragDepth=0;
  element('drop-overlay').hidden=true;
},true);
function isExternalFileDrag(e:DragEvent):boolean{
  if(internalDragActive)return false;
  const types=e.dataTransfer?Array.from(e.dataTransfer.types):[];
  if(!types.includes('Files')||types.includes('application/x-rpm-internal'))return false;
  return true;
}
window.addEventListener('dragenter',e=>{if(isExternalFileDrag(e)){dragDepth++;element('drop-overlay').hidden=false;}});
window.addEventListener('dragover',e=>{if(isExternalFileDrag(e))e.preventDefault();});
window.addEventListener('dragleave',()=>{if(internalDragActive)return;dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)element('drop-overlay').hidden=true;});
window.addEventListener('drop',e=>{
  const wasInternal=internalDragActive||Boolean(e.dataTransfer&&Array.from(e.dataTransfer.types).includes('application/x-rpm-internal'));
  internalDragActive=false;
  if(wasInternal){dragDepth=0;element('drop-overlay').hidden=true;return;}
  if(!isExternalFileDrag(e))return;
  e.preventDefault();dragDepth=0;element('drop-overlay').hidden=true;
  const {filePath,openDroppedTexture}=window.studio;
  if(!filePath||!e.dataTransfer?.files.length)return;
  const files=Array.from(e.dataTransfer.files,file=>({
    file,path:filePath(file),extension:/\.([^.]+)$/.exec(file.name)?.[1].toLowerCase()??''
  }));
  const first=files[0];
  if(!first.path)return;
  const canOpenTexture=first.extension==='rpmtex'||!current||currentScreenId==='library'&&currentWorkspaceMode==='draw';
  void task(async()=>{
    if(canOpenTexture&&openDroppedTexture){
      const extensions=new Set(await request<string[]>('local:open','extensions'));
      if(extensions.has(first.extension)){
        const pending=files.filter(item=>item.path&&extensions.has(item.extension)).map(item=>openDroppedTexture(item.file));
        await openLocalTextures((await Promise.all(pending)).filter((item):item is LocalTexture=>Boolean(item)));
        return;
      }
    }
    const data=await request<SourceView>('dropSource',first.path);
    const baseName=data.path.split(/[\\/]/).pop()!.replace(/\.zip$/i,'');
    const fmtStr=Array.isArray(data.format)?data.format.join('.'):String(data.format??t('status.unknown'));
    await draft(true,{draft:true,importing:true,name:baseName,location:null,source:t('project.sourceSummary',{path:data.path,count:data.count,format:fmtStr}),description:data.description??'',format:data.format,referenceVersion:data.referenceVersion});
  });
});
(()=>{
  let activeTool:'rename'|'image-batch'|'mcmeta'='rename';
  let lastJobId='';
  let previewRevision=0;
  const previewButton=element<HTMLButtonElement>('tool-preview-btn'),executeButton=element<HTMLButtonElement>('tool-exec-btn');
  const invalidatePreview=()=>{
    previewRevision++;
    previewButton.disabled=!field('tool-target-dir').value.trim();
    executeButton.disabled=true;
    element('tool-preview-body').replaceChildren();
    text('tool-summary','');
  };
  element('tools-view').addEventListener('input',invalidatePreview);
  element('tools-view').addEventListener('change',invalidatePreview);
  invalidatePreview();
  const switchToolTab=(next:'rename'|'image-batch'|'mcmeta')=>{
    activeTool=next;
    element('tool-tab-rename').setAttribute('aria-pressed',String(next==='rename'));
    element('tool-tab-image').setAttribute('aria-pressed',String(next==='image-batch'));
    element('tool-tab-mcmeta').setAttribute('aria-pressed',String(next==='mcmeta'));
    element('tool-pane-rename').hidden=next!=='rename';
    element('tool-pane-image').hidden=next!=='image-batch';
    element('tool-pane-mcmeta').hidden=next!=='mcmeta';
    invalidatePreview();
  };
  element('tool-tab-rename').onclick=()=>switchToolTab('rename');
  element('tool-tab-image').onclick=()=>switchToolTab('image-batch');
  element('tool-tab-mcmeta').onclick=()=>switchToolTab('mcmeta');
  element<HTMLSelectElement>('tr-mode').onchange=()=>{
    const m=element<HTMLSelectElement>('tr-mode').value;
    element('tr-fix-fields').hidden=m!=='fix';
    element('tr-replace-fields').hidden=m==='fix';
  };
  element('tool-pick-dir').onclick=async()=>{
    const picked=await request<string|null>('pickToolDirectory',field('tool-target-dir').value||current?.root||'');
    if(picked){field('tool-target-dir').value=picked;invalidatePreview();}
  };
  const buildPayload=()=>{
    const targetDir=field('tool-target-dir').value.trim();
    const recursive=element<HTMLInputElement>('tool-recursive').checked;
    if(activeTool==='rename'){
      const mode=element<HTMLSelectElement>('tr-mode').value;
      return {
        targetDir,recursive,mode,
        prefix:field('tr-prefix').value,suffix:field('tr-suffix').value,
        find:field('tr-find').value,pattern:field('tr-find').value,
        replace:field('tr-replace').value,
        caseSensitive:element<HTMLInputElement>('tr-case').checked,
        replaceContent:element<HTMLInputElement>('tr-content').checked,
        extFilter:field('tr-ext').value.trim(),
      };
    }
    if(activeTool==='image-batch'){
      return {
        targetDir,recursive,
        autoCrop:element<HTMLInputElement>('ti-crop').checked,
        flipH:element<HTMLInputElement>('ti-fliph').checked,
        flipV:element<HTMLInputElement>('ti-flipv').checked,
        rotate:Number(element<HTMLSelectElement>('ti-rotate').value)||0,
        grayscale:element<HTMLInputElement>('ti-gray').checked,
        pixelScale:element<HTMLInputElement>('ti-scale-on').checked,
        scaleAlgo:element<HTMLSelectElement>('ti-scale-algo').value,
        scale:Number(element<HTMLSelectElement>('ti-scale-factor').value)||2,
        formatConvert:element<HTMLInputElement>('ti-fmt-on').checked,
        targetFormat:element<HTMLSelectElement>('ti-fmt-target').value,
      };
    }
    return {
      targetDir,recursive,
      action:element<HTMLSelectElement>('tm-action').value,
      frametime:Number(field('tm-frametime').value)||2,
      interpolate:element<HTMLInputElement>('tm-interp').checked,
      interpSteps:Number(field('tm-steps').value)||4,
    };
  };
  element('tool-preview-btn').onclick=()=>void task(async()=>{
    invalidatePreview();
    const revision=previewRevision;
    const res=await request<{items:{relSrc:string;relDst:string;ops?:string;textChanges?:number;conflict?:boolean;reason?:string}[];summary:string}>('toolPreview',activeTool,buildPayload());
    if(revision!==previewRevision)return;
    text('tool-summary',res.summary);
    const tbody=element('tool-preview-body');
    tbody.replaceChildren();
    if(!res.items.length){
      const tr=document.createElement('tr'),cell=tr.insertCell();cell.colSpan=3;cell.className='muted-note';cell.textContent=t('tool.noMatches');tbody.append(tr);
      element<HTMLButtonElement>('tool-exec-btn').disabled=true;
      return;
    }
    for(const item of res.items.slice(0,200)){
      const tr=document.createElement('tr');
      if(item.conflict)tr.className='conflict';
      const td1=document.createElement('td');td1.textContent=item.relSrc;
      const td2=document.createElement('td');td2.textContent=item.relDst;
      const td3=document.createElement('td');td3.textContent=item.conflict?(item.reason||t('tool.conflict')):(item.ops||(item.textChanges?t('tool.rename.replacedCount',{count:item.textChanges}):t('resource.rename')));
      tr.append(td1,td2,td3);tbody.append(tr);
    }
    element<HTMLButtonElement>('tool-exec-btn').disabled=false;
  });
  element('tool-exec-btn').onclick=()=>void task(async()=>{
    const payload=buildPayload(),tool=activeTool,revision=previewRevision;
    if(!payload.targetDir||executeButton.disabled)return;
    if(current&&await request<boolean>('toolProjectImpact',payload.targetDir)&&!await confirmDocumentClose({key:'dialog.unsaved.batch'},true))return;
    if(revision!==previewRevision)return;
    lastJobId=`job_${Date.now()}`;
    element('tool-cancel-btn').hidden=false;
    element<HTMLButtonElement>('tool-exec-btn').disabled=true;
    try{
      const res=await request<{summary:string;view:PackView|null}>('toolExecute',tool,{...payload,jobId:lastJobId});
      if(revision===previewRevision)text('tool-summary',res.summary);
      text('notice',res.summary);
      if(res.view){thumbCache.clear();showPack(res.view,false,false);}
    }finally{
      element('tool-cancel-btn').hidden=true;
      lastJobId='';
    }
  });
  element('tool-cancel-btn').onclick=()=>{if(lastJobId)void request('toolCancel',lastJobId);};

  // In-app case conversion shortcuts (Ctrl+Shift+U uppercase, Ctrl+Shift+L lowercase, Ctrl+Shift+K snake_case)
  window.addEventListener('keydown',e=>{
    if(!(e.ctrlKey||e.metaKey)||!e.shiftKey)return;
    const t=document.activeElement as HTMLInputElement|HTMLTextAreaElement|null;
    if(!t||(t.tagName!=='INPUT'&&t.tagName!=='TEXTAREA'))return;
    if(t.tagName==='INPUT'&&!['text','search','url'].includes((t as HTMLInputElement).type))return;
    const k=e.key.toLowerCase();
    if(k!=='u'&&k!=='l'&&k!=='k')return;
    e.preventDefault();
    const start=t.selectionStart??0,end=t.selectionEnd??t.value.length;
    const hasSel=end>start;
    const seg=hasSel?t.value.slice(start,end):t.value;
    const next=k==='u'?seg.toUpperCase():k==='l'?seg.toLowerCase():seg.replace(/([a-z0-9])([A-Z])/g,'$1_$2').replace(/[\s-]+/g,'_').toLowerCase();
    t.value=hasSel?(t.value.slice(0,start)+next+t.value.slice(end)):next;
    t.dispatchEvent(new Event('input',{bubbles:true}));
  });
})();
(()=>{
  const dlg=()=>element<HTMLDialogElement>('new-texture-dialog');
  const nsEl=()=>field('nt-ns');
  const dirEl=()=>field('nt-dir');
  const nameEl=()=>field('nt-name');
  const wEl=()=>field('nt-w');
  const hEl=()=>field('nt-h');
  const errEl=()=>element('nt-err');
  const showErr=(msg:string)=>{errEl().textContent=msg;errEl().hidden=!msg;};
  type Archive={ref:{sourceId:string;revision:string};sourceKey:string;roots:string[];root:string|null;keys:string[]};
  let standalone=false,archive:Archive|null=null,templateDraft:TextureTemplateInput|null=null,templateRequest=0,archiveRequest=0;
  const templateMode=()=>standalone&&field('nt-mode').value==='template';
  function syncNewTextureMode(){
    const enabled=templateMode();
    element('nt-template-controls').hidden=!enabled;
    element('nt-blank-size').hidden=enabled;
    element('nt-blank-background').hidden=enabled;
    field('nt-template-custom').hidden=field('nt-template-scale').value!=='custom';
    element<HTMLButtonElement>('nt-ok').disabled=enabled&&!templateDraft;
  }
  async function previewTemplateTexture(){
    const requestId=++templateRequest;
    templateDraft=null;
    syncNewTextureMode();
    element('nt-template-size').textContent='';
    const key=field('nt-template-key').value;
    const editor=window.pixelEditor;
    if(!templateMode()||!archive||!key||!editor)return;
    const selectedScale=field('nt-template-scale').value;
    const scale=Number(selectedScale==='custom'?field('nt-template-custom').value:selectedScale);
    const sampling=field('nt-template-sampling').value==='bilinear'?'bilinear':'nearest';
    const {ref,root,sourceKey}=archive;
    try{
      const srcUrl=await request<string>('creator:texture-template-read',ref,root,key);
      const draft:TextureTemplateInput={srcUrl,template:{sourceKey:root?`${sourceKey}!/${root}`:sourceKey,sourceRevision:ref.revision,resourceKey:key,scale,sampling}};
      if(requestId!==templateRequest||!dlg().open)return;
      const {width,height}=await editor.previewTextureTemplate(draft);
      if(requestId!==templateRequest||!dlg().open)return;
      templateDraft=draft;
      showErr('');
      element('nt-template-size').textContent=`${width} × ${height} px`;
      syncNewTextureMode();
    }catch(error){if(requestId===templateRequest&&dlg().open)showErr(String(error));}
  }
  function showTemplateKeys(keys:string[]){
    const select=element<HTMLSelectElement>('nt-template-key');
    select.replaceChildren(...keys.filter(key=>/\.png$/i.test(key)).map(key=>new Option(key,key)));
    window.uiDropdown.sync(select);
    if(!select.options.length)showErr(t('projectNotes.noTextures'));
    void previewTemplateTexture();
  }
  const buildKey=()=>{
    const ns=(nsEl().value.trim()||'minecraft').toLowerCase();
    const dir=dirEl().value.trim().replace(/\\/g,'/').replace(/^\/+|\/+$/g,'').toLowerCase();
    const raw=nameEl().value.trim().toLowerCase();
    const fname=raw?(raw.endsWith('.png')?raw:`${raw}.png`):'new_texture.png';
    return {ns,dir,raw,fname,key:`assets/${ns}/textures/${dir?`${dir}/`:''}${fname}`};
  };
  const updatePreview=()=>{text('nt-preview',standalone?nameEl().value.trim():buildKey().key);showErr('');};
  const openDialog=(independent=!current)=>{
    standalone=independent;
    field('nt-mode').value='blank';
    ++templateRequest;
    ++archiveRequest;
    templateDraft=null;
    element('nt-source-options').hidden=!standalone;
    syncNewTextureMode();
    for(const id of ['nt-ns','nt-dir'])field(id).closest<HTMLElement>('.size-row')!.hidden=standalone;
    const dl=element('nt-ns-list');
    const nsSet=new Set<string>(['minecraft',...(current?.namespaces||[])]);
    dl.replaceChildren(...[...nsSet].sort().map(n=>{const o=document.createElement('option');o.value=n;return o;}));
    const {namespace,folder}=packBrowserLocation();
    nsEl().value=namespace;
    dirEl().value=folder||'item';
    nameEl().value='';
    updatePreview();
    if(!dlg().open)dlg().showModal();
    nameEl().focus();
  };
  const submit=async()=>{
    if(!window.pixelEditor)return;
    if(templateMode()){
      if(!templateDraft)return;
      const draft={...templateDraft,displayName:nameEl().value.trim()||undefined};
      try{
        setWorkspaceMode('draw');
        if(await window.pixelEditor.createTemplateTexture(draft)){
          dlg().close();
        }
      }catch(error){showErr(String(error));}
      return;
    }
    const {ns,dir,raw,fname,key}=buildKey();
    if(!standalone&&!raw){showErr(t('dialog.texture.filenameRequired'));nameEl().focus();return;}
    const w=Math.max(1,Math.min(4096,Math.round(Number(wEl().value)||16)));
    const h=Math.max(1,Math.min(4096,Math.round(Number(hEl().value)||16)));
    const bgMode=(document.querySelector<HTMLInputElement>('input[name="nt-bg"]:checked')?.value)||'transparent';
    const initBg=bgMode==='white'?'#ffffff':bgMode==='bg'?(window.pixelEditor.getBgColor()||'#000000'):null;
    if(standalone){
      const displayName=nameEl().value.trim()||undefined;
      if(displayName&&/[<>:"/\\|?*\x00-\x1f]/.test(displayName)){showErr(t('dialog.texture.filenameInvalid'));return;}
      try{
        EditorCore.Timeline.checkCanvas(w,h);
        setWorkspaceMode('draw');
        if(await window.pixelEditor.createBlankTexture({width:w,height:h,background:initBg,displayName}))dlg().close();
      }catch(error){showErr(String(error));}
      return;
    }
    if(!current)return;
    if(!/^[a-z0-9._-]+$/.test(ns)){showErr(t('dialog.texture.namespaceInvalid'));nsEl().focus();return;}
    if(dir&&(dir.includes('..')||!/^[a-z0-9._/-]+$/.test(dir))){showErr(t('dialog.texture.directoryInvalid'));dirEl().focus();return;}
    if(!/^[a-z0-9._-]+\.png$/.test(fname)){showErr(t('dialog.texture.filenameInvalid'));nameEl().focus();return;}
    if(current.present.includes(key)){showErr(t('dialog.texture.fileExists'));nameEl().focus();return;}
    if(textureProjects.has(key)){showErr(t('dialog.texture.projectExists'));return;}
    const view=current;
    dlg().close();
    setWorkspaceMode('draw');
    if(!await openEditorViewport({
      key,source:'project',srcUrl:null,refUrl:null,metaText:null,project:projectEditorOptions(view,key,false),mode:view.legacy?'raw':'project',
      initWidth:w,initHeight:h,initBg,initDirty:true,
      onSave:async(savedKey,dataUrl)=>{
        invalidateThumb(savedKey,view);
        if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
        const updated=await request<PackView>('saveTexture',savedKey,dataUrl,view.root,view.version);
        if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
        showPack(updated,false,false);
        text('notice',t('resource.textureSaved'));
        if(activeKey===savedKey)void inspectTexture(savedKey,false);
      },
      onSaveMeta:async(savedKey,nextMeta)=>{await request('saveTextureMeta',savedKey,nextMeta);},
      onClose:()=>setWorkspaceMode('manage')
    }))return;
    text('notice',t('editor.newTextureCreated',{name:fname}));
  };
  for(const id of ['nt-ns','nt-dir','nt-name']){
    field(id).addEventListener('input',updatePreview);
    field(id).addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void submit();}});
  }
  for(const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('#new-texture-dialog button[data-nt-size]'))){
    btn.onclick=()=>{const s=btn.dataset.ntSize||'16';wEl().value=s;hEl().value=s;};
  }
  element('nt-ok').onclick=()=>void submit();
  element('nt-cancel').onclick=()=>dlg().close();
  element('nt-close').onclick=()=>dlg().close();
  element('wb-empty-new').onclick=()=>openDialog();
  element('home-new-texture').onclick=()=>openDialog(true);
  window.pixelEditor?.setNewFileHandler(()=>openDialog());
  element('nt-template-pick').onclick=async()=>{
    const requestId=++archiveRequest;
    try{
      const picked=await request<Archive|null>('creator:texture-template-pick');
      if(!picked||requestId!==archiveRequest||!dlg().open)return;
      archive=picked;
      const roots=element<HTMLSelectElement>('nt-template-root');
      roots.replaceChildren(...picked.roots.map(root=>new Option(root||t('resource.root'),root)));
      roots.hidden=picked.roots.length<2;
      if(picked.root===null&&picked.roots.length)await selectTemplateRoot(roots.value);
      else{roots.value=picked.root??'';showTemplateKeys(picked.keys);}
      window.uiDropdown.sync(roots);
    }catch(error){if(requestId===archiveRequest&&dlg().open)showErr(String(error));}
  };
  async function selectTemplateRoot(root:string){
    if(!archive)return;
    const requestId=++archiveRequest;
    ++templateRequest;
    templateDraft=null;
    syncNewTextureMode();
    const {ref,sourceKey}=archive;
    const selected=await request<Omit<Archive,'sourceKey'>>('source:archive',{ref,root});
    if(requestId!==archiveRequest||!dlg().open)return;
    archive={...selected,sourceKey};
    showTemplateKeys(selected.keys);
  }
  element('nt-template-root').onchange=()=>void selectTemplateRoot(field('nt-template-root').value).catch(error=>showErr(String(error)));
  for(const id of ['nt-mode','nt-template-key','nt-template-scale','nt-template-custom','nt-template-sampling'])
    element(id).onchange=()=>void previewTemplateTexture();
})();
let packInfoState:PackInfoData|null=null,packInfoSaving=false;
let packTranslations:Record<string,string>={};
let packInfoRoot:string|null=null;
let packInfoLoad=0;
let packCoverLoad=0,packCoverRevision:string|undefined;
let packCoverBaseline:string|null|undefined;
type SourceCover={dataUrl:string;width:number;height:number;size:number};
type PackInfoSource={name:string;author:string|null;packMeta:Record<string,any>;cover:SourceCover|null};
let piCoverDraft:{cover:SourceCover;expectedRevision:string|null}|null=null;
let piCopiedSections:Record<string,{value:any;rows:string}>={};
let piCopiedFormat:{value:Record<string,unknown>;fields:string}|null=null;
let piCopiedDescription=false;
let packDescMode:'text'|'json'='text';
type OverlayRowDraft={directory:string;minFmt:string;maxFmt:string;original?:any};
type FilterRowDraft={namespace:string;path:string;original?:any};
type LangRowDraft={code:string;name:string;region:string;bidirectional:boolean;original?:any};
let piOverlaysDraft:OverlayRowDraft[]=[];
let piFilterDraft:FilterRowDraft[]=[];
let piLangDraft:LangRowDraft[]=[];
let piBaseline:{description:string;mode:'text'|'json';syncAuthor:boolean;overlays:string;filter:string;language:string}|null=null;

element('pi-desc-fmt-bar').append(
  window.mcFormat.createFormatToolbar(()=>element<HTMLTextAreaElement>('pi-desc-input'),{
    allowHex:true,
    onHexInsert:(hex:string)=>{
      if(packDescMode!=='json'){
        const raw=element<HTMLTextAreaElement>('pi-desc-input').value;
        packDescMode='json';
        syncPackDescModeButtons();
        element<HTMLTextAreaElement>('pi-desc-input').value=JSON.stringify({text:window.mcFormat.stripFormatting(raw)||current?.name||'',color:hex},null,2);
      }else{
        const ta=element<HTMLTextAreaElement>('pi-desc-input');
        try{
          const parsed=JSON.parse(ta.value);
          if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)){
            parsed.color=hex;
            ta.value=JSON.stringify(parsed,null,2);
          }
        }catch{}
      }
      syncPackLivePreview();
    }
  })
);

function formatTupleToInput(val:unknown):string{
  if(Array.isArray(val)&&val.length)return val.join('.');
  if(typeof val==='number'&&Number.isFinite(val))return String(val);
  return '';
}
function parseTupleFromInput(raw:string):number|[number,number]|null{
  const clean=raw.trim();
  if(!clean)return null;
  if(/^\d+$/.test(clean)&&Number(clean)<=0x7fffffff)return Number(clean);
  const m=/^(\d+)\.(\d+)$/.exec(clean);
  if(m&&Number(m[1])<=0x7fffffff&&Number(m[2])<=0x7fffffff)return [Number(m[1]),Number(m[2])];
  return null;
}
type PackFormatDraft=number|[number,number];
const packFormatMajor=(value:PackFormatDraft)=>typeof value==='number'?value:value[0];
function readPackFormatDraft(textValue:string,rangeError:string,legacy=false):PackFormatDraft{
  const value=parseTupleFromInput(textValue);
  if(value===null||legacy&&typeof value!=='number')throw new Error(rangeError);
  return value;
}
function checkPackFormatDraft(min:PackFormatDraft,max:PackFormatDraft,rangeError:string):void{
  const lower=packFormatMajor(min),upper=packFormatMajor(max);
  if(lower>upper||lower===upper&&typeof max!=='number'&&(typeof min==='number'?0:min[1])>max[1])throw new Error(rangeError);
}
function packVersionFields(min:ReleaseProfile,max:ReleaseProfile){
  const [low,lowMinor=0]=Array.isArray(min.format)?min.format:[min.format];
  const [high,highMinor=0]=Array.isArray(max.format)?max.format:[max.format];
  if(low>high||low===high&&lowMinor>highMinor)return;
  return {
    legacy:!min.features.majorMinorFormat?String(low):'',
    supportedMin:!min.features.majorMinorFormat&&high>=18&&low!==high?String(low):'',
    supportedMax:!min.features.majorMinorFormat&&high>=18&&low!==high?String(Math.min(64,high)):'',
    min:max.features.majorMinorFormat?`${low}.${lowMinor}`:'',
    max:max.features.majorMinorFormat?`${high}.${highMinor}`:'',
  };
}
type PackVersionFields=ReturnType<typeof packVersionFields>;
function packVersionSelection(profiles:ReleaseProfile[],fields:NonNullable<PackVersionFields>,preferred:readonly string[]){
  const modern=Boolean(fields.min||fields.max),range=Boolean(fields.supportedMin||fields.supportedMax);
  const bounds=modern?[fields.min,fields.max]:range?[fields.supportedMin,fields.supportedMax]:[fields.legacy,fields.legacy];
  const matches=bounds.map((raw,index)=>{
    const parsed=parseTupleFromInput(raw);
    if(parsed===null||(!modern&&typeof parsed!=='number')||(modern&&index===1&&typeof parsed==='number'))return '';
    const [value,minor=0]=Array.isArray(parsed)?parsed:[parsed];
    const exact=profiles.filter(profile=>{
      const [major,revision=0]=Array.isArray(profile.format)?profile.format:[profile.format];
      return major===value&&revision===minor&&(modern||!profile.features.majorMinorFormat);
    });
    return (exact.find(profile=>profile.id===preferred[index])??(index===0?exact[0]:exact.at(-1)))?.id??'';
  });
  if(matches.every(Boolean)&&profiles.findIndex(profile=>profile.id===matches[0])>profiles.findIndex(profile=>profile.id===matches[1]))return ['',''];
  return matches;
}
const piVersionInputs={legacy:'pi-pack-format',supportedMin:'pi-sup-min',supportedMax:'pi-sup-max',min:'pi-min-format',max:'pi-max-format'} as const;
const piGameSelects=['pi-min-game-version','pi-max-game-version'].map(id=>element<HTMLButtonElement>(id));
function syncPackVersionSelection(){
  element('pi-legacy-range-hint').hidden=true;
  const values={legacy:field(piVersionInputs.legacy).value,supportedMin:field(piVersionInputs.supportedMin).value,
    supportedMax:field(piVersionInputs.supportedMax).value,min:field(piVersionInputs.min).value,max:field(piVersionInputs.max).value};
  const [min,max]=packVersionSelection(builtInVersions,values,piGameSelects.map(select=>select.value));
  for(const [index,button] of piGameSelects.entries())setReleaseButton(button,index===0?min:max,'packInfo.customGameVersion');
}
for(const [index,button] of piGameSelects.entries())bindRelease(button.id,{ids:()=>formatReleaseCandidates(builtInVersions),choose:id=>finishRelease(()=>{
  const changed=builtInVersions.find(profile=>profile.id===id);
  if(!changed)return;
  const other=builtInVersions.find(profile=>profile.id===piGameSelects[1-index].value)??changed;
  const ordered=index===0?[changed,other]:[other,changed];
  const formats=builtInVersions.indexOf(ordered[0])<=builtInVersions.indexOf(ordered[1])?packVersionFields(ordered[0],ordered[1]):undefined;
  if(!formats){text('pi-status',()=>t('packInfo.gameVersionOrder'));syncPackVersionSelection();return;}
  for(const key of Object.keys(piVersionInputs) as (keyof typeof piVersionInputs)[])field(piVersionInputs[key]).value=formats[key];
  setReleaseButton(button,id);
  setReleaseButton(piGameSelects[1-index],other.id);
  const earlyRange=!formats.supportedMin&&ordered[1].features.major<18&&ordered[0].features.major!==ordered[1].features.major;
  text('pi-status','');
  if(earlyRange)element('pi-legacy-range-hint').hidden=false;
  else syncPackVersionSelection();
  syncPackLivePreview();
})});
function packLegacyBounds(original:unknown,min:number,max:number):unknown{
  const [oldMin,oldMax]=extractSupportedBounds(original);
  if(oldMin===String(min)&&oldMax===String(max))return original;
  if(Array.isArray(original))return [min,max];
  if(original&&typeof original==='object')return {...original,min_inclusive:min,max_inclusive:max};
  return min===max?min:[min,max];
}
function overlayDraft(entry:any):OverlayRowDraft{
  const [legacyMin,legacyMax]=extractSupportedBounds(entry?.formats);
  return {directory:String(entry?.directory??''),minFmt:formatTupleToInput(entry?.min_format)||legacyMin,
    maxFmt:formatTupleToInput(entry?.max_format)||legacyMax,original:entry};
}
function extractSupportedBounds(sup:unknown):[string,string]{
  if(typeof sup==='number')return [String(sup),String(sup)];
  if(Array.isArray(sup)&&sup.length>=2)return [String(sup[0]),String(sup[1])];
  if(sup&&typeof sup==='object'){
    const o=sup as Record<string,unknown>;
    return [o.min_inclusive!==undefined?String(o.min_inclusive):'',o.max_inclusive!==undefined?String(o.max_inclusive):''];
  }
  return ['',''];
}
function syncPackDescModeButtons():void{
  element('pi-desc-mode-text').setAttribute('aria-pressed',String(packDescMode==='text'));
  element('pi-desc-mode-json').setAttribute('aria-pressed',String(packDescMode==='json'));
}
element('pi-desc-mode-text').onclick=()=>{
  if(packDescMode==='text')return;
  const ta=element<HTMLTextAreaElement>('pi-desc-input');
  packDescMode='text';
  syncPackDescModeButtons();
  ta.value=window.mcFormat.stripFormatting(ta.value);
  syncPackLivePreview();
};
element('pi-desc-mode-json').onclick=()=>{
  if(packDescMode==='json')return;
  const ta=element<HTMLTextAreaElement>('pi-desc-input');
  packDescMode='json';
  syncPackDescModeButtons();
  const plain=ta.value;
  ta.value=JSON.stringify({text:plain},null,2);
  syncPackLivePreview();
};
function syncPackLivePreview():void{
  const nameVal=field('pi-name').value.trim()||current?.name||'Resource Pack';
  const authorVal=field('pi-author').value.trim();
  const descRaw=element<HTMLTextAreaElement>('pi-desc-input').value;
  text('pi-preview-title',nameVal);
  const authorBadge=element('pi-preview-author');
  if(authorVal){authorBadge.hidden=false;authorBadge.textContent=t('packInfo.byAuthor',{author:authorVal});}
  else{authorBadge.hidden=true;}
  const descBox=element('pi-preview-desc'),warnEl=element('pi-desc-warn');
  warnEl.hidden=true;
  let descValue:unknown=descRaw;
  if(packDescMode==='json'){
    try{
      descValue=JSON.parse(descRaw||'""');
      if(packInfoState&&!packInfoState.versionFeatures.jsonTextDescription&&typeof descValue==='object'){
        warnEl.hidden=false;warnEl.textContent=t('project.diagnose.stringDescriptionOnly');
      }else if(packInfoState&&!packInfoState.versionFeatures.hexTextColors&&/#[0-9a-fA-F]{6}/.test(descRaw)){
        warnEl.hidden=false;warnEl.textContent=t('project.diagnose.unsupportedHexColor');
      }
    }catch{
      warnEl.hidden=false;warnEl.textContent=t('resource.error.json');
    }
  }
  window.mcFormat.renderFormatted(descBox,descValue,{defaultColor:'#AAAAAA',translations:packTranslations});
  const pf=field('pi-pack-format').value.trim(),minF=field('pi-min-format').value.trim(),maxF=field('pi-max-format').value.trim();
  text('pi-compat-pill',minF||maxF?`${minF||'?'} - ${maxF||'?'}`:(pf?`format ${pf}`:'-'));
}
for(const id of ['pi-name','pi-author','pi-desc-input'])element(id).addEventListener('input',syncPackLivePreview);
for(const id of Object.values(piVersionInputs)){
  element(id).addEventListener('input',()=>{syncPackVersionSelection();syncPackLivePreview();});
}
function renderPackFeatureMatrix(features:VersionFeatures):void{
  const host=element('pi-feature-list');
  const fmtStr=features.majorMinorFormat?`${features.major}.${features.minor}`:String(features.major||'?');
  text('pi-official-fmt-tag',`format ${fmtStr}`);
  text('pi-format-hint',features.majorMinorFormat?t('packInfo.formatHintModern'):features.packOverlays?t('packInfo.formatHintRange'):t('packInfo.formatHintLegacy'));
  const items:Array<[string,boolean]>=[
    ['packInfo.feat.lowercase',features.lowercasePaths],
    ['packInfo.feat.flattened',features.flattenedTextures],
    ['packInfo.feat.jsonLang',features.langFormat==='json'],
    ['packInfo.feat.hexColor',features.hexTextColors],
    ['packInfo.feat.filter',features.packFilter],
    ['packInfo.feat.atlases',features.atlases],
    ['packInfo.feat.overlays',features.packOverlays],
    ['packInfo.feat.guiSprites',features.guiSprites],
    ['packInfo.feat.postEffect',features.postEffect],
    ['packInfo.feat.itemsModel',features.clientItemsAndEquipment],
  ];
  host.replaceChildren(...items.map(([k,ok])=>{
    const span=document.createElement('span');
    span.className='pi-feat-chip'+(ok?' supported':'');
    span.textContent=t(k);
    return span;
  }));
}
function renderPiOverlays():void{
  const list=element('pi-overlays-list');list.replaceChildren();
  if(!piOverlaysDraft.length){
    const empty=document.createElement('p');empty.className='pi-dyn-empty';empty.textContent=t('packInfo.noOverlays');
    list.append(empty);return;
  }
  piOverlaysDraft.forEach((row,idx)=>{
    const el=document.createElement('div');el.className='pi-dyn-row';
    const dirInp=document.createElement('input');dirInp.type='text';dirInp.placeholder='overlay_dir';dirInp.value=row.directory;dirInp.spellcheck=false;
    dirInp.oninput=()=>{row.directory=dirInp.value.trim();};
    const minInp=document.createElement('input');minInp.type='text';minInp.placeholder=t('packInfo.minShort');minInp.value=row.minFmt;minInp.spellcheck=false;
    minInp.oninput=()=>{row.minFmt=minInp.value.trim();};
    const maxInp=document.createElement('input');maxInp.type='text';maxInp.placeholder=t('packInfo.maxShort');maxInp.value=row.maxFmt;maxInp.spellcheck=false;
    maxInp.oninput=()=>{row.maxFmt=maxInp.value.trim();};
    const jumpBtn=document.createElement('button');jumpBtn.type='button';jumpBtn.className='btn-sm';jumpBtn.textContent=t('packInfo.openOverlayFiles');
    jumpBtn.onclick=()=>{
      if(!row.directory)return;
      setWorkspaceMode('manage');
      const tab=activePackBrowser();
      if(tab){
        tab.state.overlay=row.directory;tab.state.query='';
        resourceDock?.activate(tab.id);
        resourceBrowsers.get(tab.id)?.browser.navigate(row.directory);
      }
    };
    const delBtn=document.createElement('button');delBtn.type='button';delBtn.className='icon-btn sm';delBtn.innerHTML=window.i18n.icon('trash');
    delBtn.title=t('resource.delete');
    delBtn.onclick=()=>{piOverlaysDraft.splice(idx,1);renderPiOverlays();};
    el.append(dirInp,minInp,maxInp,jumpBtn,delBtn);
    list.append(el);
  });
}
function renderPiFilters():void{
  const list=element('pi-filter-list');list.replaceChildren();
  if(!piFilterDraft.length){
    const empty=document.createElement('p');empty.className='pi-dyn-empty';empty.textContent=t('packInfo.noFilters');
    list.append(empty);return;
  }
  piFilterDraft.forEach((row,idx)=>{
    const el=document.createElement('div');el.className='pi-dyn-row';
    const nsInp=document.createElement('input');nsInp.type='text';nsInp.placeholder='namespace (regex)';nsInp.value=row.namespace;nsInp.spellcheck=false;
    nsInp.oninput=()=>{row.namespace=nsInp.value;};
    const pathInp=document.createElement('input');pathInp.type='text';pathInp.placeholder='path (regex)';pathInp.value=row.path;pathInp.spellcheck=false;
    pathInp.oninput=()=>{row.path=pathInp.value;};
    const delBtn=document.createElement('button');delBtn.type='button';delBtn.className='icon-btn sm';delBtn.innerHTML=window.i18n.icon('trash');
    delBtn.onclick=()=>{piFilterDraft.splice(idx,1);renderPiFilters();};
    el.append(nsInp,pathInp,delBtn);
    list.append(el);
  });
}
function renderPiLanguages():void{
  const list=element('pi-lang-list');list.replaceChildren();
  if(!piLangDraft.length){
    const empty=document.createElement('p');empty.className='pi-dyn-empty';empty.textContent=t('packInfo.noCustomLangs');
    list.append(empty);return;
  }
  piLangDraft.forEach((row,idx)=>{
    const el=document.createElement('div');el.className='pi-dyn-row';
    const codeInp=document.createElement('input');codeInp.type='text';codeInp.placeholder='zh_meme';codeInp.value=row.code;codeInp.spellcheck=false;
    codeInp.oninput=()=>{row.code=codeInp.value.trim().toLowerCase();};
    const nameInp=document.createElement('input');nameInp.type='text';nameInp.placeholder='Language Name';nameInp.value=row.name;
    nameInp.oninput=()=>{row.name=nameInp.value;};
    const regInp=document.createElement('input');regInp.type='text';regInp.placeholder='Region';regInp.value=row.region;
    regInp.oninput=()=>{row.region=regInp.value;};
    const bidi=document.createElement('label');bidi.className='ed-check';
    const bidiCheck=document.createElement('input');bidiCheck.type='checkbox';bidiCheck.checked=row.bidirectional;
    bidiCheck.style.minWidth='0';bidiCheck.style.height='auto';
    bidiCheck.onchange=()=>{row.bidirectional=bidiCheck.checked;};
    bidi.append(bidiCheck,t('packInfo.langBidirectional'));
    const delBtn=document.createElement('button');delBtn.type='button';delBtn.className='icon-btn sm';delBtn.innerHTML=window.i18n.icon('trash');
    delBtn.onclick=()=>{piLangDraft.splice(idx,1);renderPiLanguages();};
    el.append(codeInp,nameInp,regInp,bidi,delBtn);
    list.append(el);
  });
}
element('pi-add-overlay').onclick=()=>{
  const f=packInfoState?.versionFeatures;
  const defFmt=f?(f.majorMinorFormat?`${f.major}.${f.minor}`:String(f.major||46)):'46';
  piOverlaysDraft.push({directory:`overlay_${piOverlaysDraft.length+1}`,minFmt:defFmt,maxFmt:defFmt});
  renderPiOverlays();
};
element('pi-add-filter').onclick=()=>{
  piFilterDraft.push({namespace:'minecraft',path:'recipes/.*'});
  renderPiFilters();
};
element('pi-add-lang').onclick=()=>{
  piLangDraft.push({code:'custom_lang',name:'Custom',region:'World',bidirectional:false});
  renderPiLanguages();
};
function renderCoverPreviewUI(cover:PackCoverData):void{
  if(cover.status==='unchanged')return;
  packCoverLoad++;
  packCoverRevision='revision' in cover?cover.revision:undefined;
  packCoverBaseline=cover.status==='missing'?null:packCoverRevision;
  const img=element<HTMLImageElement>('pi-preview-img'),fb=element('pi-preview-fallback');
  if(cover.status==='ready'){
    img.src=cover.dataUrl;img.hidden=false;fb.hidden=true;
    text('pi-cover-meta',`${cover.width}×${cover.height} · ${formatBytesShort(cover.size)}`);
  }else{
    img.hidden=true;img.removeAttribute('src');fb.hidden=false;
    text('pi-cover-meta',()=>cover.status==='error'?t('packInfo.coverReadError',{detail:cover.message}):t('packInfo.noCover'));
  }
  element<HTMLButtonElement>('pi-cover-delete').disabled=cover.status!=='ready'&&!(cover.status==='error'&&cover.entry==='file');
}
function showCoverDraft(){
  if(!piCoverDraft)return;
  const {cover}=piCoverDraft,img=element<HTMLImageElement>('pi-preview-img');
  img.src=cover.dataUrl;img.hidden=false;element('pi-preview-fallback').hidden=true;
  text('pi-cover-meta',()=>t('packInfo.copyCoverDraft',{width:cover.width,height:cover.height}));
  for(const id of ['pi-cover-pick','pi-cover-paste','pi-cover-delete','pi-cover-draw'])element<HTMLButtonElement>(id).disabled=true;
}
function clearPackCopyDraft(){
  piCoverDraft=null;piCopiedSections={};piCopiedFormat=null;piCopiedDescription=false;
  for(const id of ['pi-cover-pick','pi-cover-paste','pi-cover-draw'])element<HTMLButtonElement>(id).disabled=false;
}
function hasPackInfoDraft(state:PackInfoData):boolean{
  const baseline=piBaseline;if(!baseline)return false;
  const pack=state.packMeta.pack??{},[supportedMin,supportedMax]=extractSupportedBounds(pack.supported_formats);
  const stored=[String(pack.pack_format??''),supportedMin,supportedMax,formatTupleToInput(pack.min_format),formatTupleToInput(pack.max_format)];
  return !!(piCoverDraft||piCopiedFormat||piCopiedDescription||Object.keys(piCopiedSections).length)||
    Object.values(piVersionInputs).some((id,index)=>field(id).value!==stored[index])||
    field('pi-name').value!==state.name||field('pi-author').value!==state.author||
    element<HTMLTextAreaElement>('pi-desc-input').value!==baseline.description||packDescMode!==baseline.mode||
    field('pi-sync-author').checked!==baseline.syncAuthor||JSON.stringify(piOverlaysDraft)!==baseline.overlays||
    JSON.stringify(piFilterDraft)!==baseline.filter||JSON.stringify(piLangDraft)!==baseline.language;
}
async function loadPackInfoStudio(force=false,savedInfo?:PackInfoData):Promise<void>{
  const view=current;if(!view)return;
  const load=++packInfoLoad;
  const sameContext=packInfoRoot===view.root&&packInfoState?.version===view.version;
  if(!sameContext){
    packInfoState=null;packInfoRoot=null;piBaseline=null;clearPackCopyDraft();
    renderCoverPreviewUI({status:'missing'});packCoverBaseline=undefined;
  }
  const ctx={root:view.root,version:view.version};
  const active=()=>load===packInfoLoad&&current?.root===view.root&&current.version===view.version;
  const coverLoad=++packCoverLoad;
  const showCover=(value:PackCoverData)=>{if(active()&&packCoverLoad===coverLoad&&!piCoverDraft)renderCoverPreviewUI(value);};
  void request<PackCoverData>('pack:getCover',ctx,packCoverRevision).then(showCover)
    .catch(error=>showCover({status:'error',entry:'unknown',message:String(error)}));
  try{
    const info=savedInfo??await request<PackInfoData>('pack:getInfo',ctx);
    if(!active())return;
    if(!force&&sameContext&&packInfoState){
      if(info.packMetaRev===packInfoState.packMetaRev&&info.manifestFields.name===packInfoState.manifestFields.name&&
        info.manifestFields.author===packInfoState.manifestFields.author)return;
      if(hasPackInfoDraft(packInfoState)){text('pi-status',()=>t('packInfo.externalChanges'));return;}
    }
    text('pi-status','');
    packTranslations={};
    packInfoState=info;
    packInfoRoot=view.root;
    field('pi-name').value=info.name||'';
    field('pi-author').value=info.author||'';
    const syncAuthor=info.packMeta?.author!==undefined||!info.author;
    element<HTMLInputElement>('pi-sync-author').checked=syncAuthor;
    const desc=info.packMeta?.pack?.description;
    if(desc&&typeof desc==='object'){
      packDescMode='json';
      element<HTMLTextAreaElement>('pi-desc-input').value=JSON.stringify(desc,null,2);
    }else{
      packDescMode='text';
      element<HTMLTextAreaElement>('pi-desc-input').value=typeof desc==='string'?desc:'';
    }
    syncPackDescModeButtons();
    const packObj=info.packMeta?.pack||{};
    field('pi-pack-format').value=packObj.pack_format!==undefined?String(packObj.pack_format):'';
    const [sMin,sMax]=extractSupportedBounds(packObj.supported_formats);
    field('pi-sup-min').value=sMin;field('pi-sup-max').value=sMax;
    field('pi-min-format').value=formatTupleToInput(packObj.min_format);
    field('pi-max-format').value=formatTupleToInput(packObj.max_format);
    syncPackVersionSelection();

    const rawOverlays=Array.isArray(info.packMeta?.overlays?.entries)?info.packMeta.overlays.entries:[];
    piOverlaysDraft=rawOverlays.map(overlayDraft);
    const rawFilters=Array.isArray(info.packMeta?.filter?.block)?info.packMeta.filter.block:[];
    piFilterDraft=rawFilters.map((b:any)=>({namespace:String(b?.namespace??''),path:String(b?.path??''),original:b}));
    const rawLangs=info.packMeta?.language&&typeof info.packMeta.language==='object'?Object.entries(info.packMeta.language):[];
    piLangDraft=rawLangs.map(([code,spec]:[string,any])=>({
      code,name:String(spec?.name??''),region:String(spec?.region??''),bidirectional:Boolean(spec?.bidirectional),original:spec
    }));
    piBaseline={description:element<HTMLTextAreaElement>('pi-desc-input').value,mode:packDescMode,syncAuthor,
      overlays:JSON.stringify(piOverlaysDraft),filter:JSON.stringify(piFilterDraft),language:JSON.stringify(piLangDraft)};

    renderPackFeatureMatrix(info.versionFeatures);
    renderPiOverlays();renderPiFilters();renderPiLanguages();
    syncPackLivePreview();
    void request<McLangView>('mcLang:open',ctx,field('mc-lang-namespace').value,field('mc-lang-code').value.toLowerCase()).then(language=>{
      if(!active())return;
      packTranslations={...language.template,...(language.resourceRev!==null?language.overrides:language.sharedActive?language.sharedOverrides:{})};
      syncPackLivePreview();
    }).catch(()=>{});
  }catch(err){
    if(load===packInfoLoad&&current?.root===view.root&&current.version===view.version)text('pi-status',String(err));
  }
}
element('pi-reset-fmt-btn').onclick=()=>{
  const f=packInfoState?.versionFeatures;if(!f)return;
  if(f.majorMinorFormat){
    field('pi-min-format').value=`${f.major}.${f.minor}`;
    field('pi-max-format').value=`${f.major}.${f.minor}`;
    field('pi-pack-format').value='';
    field('pi-sup-min').value='';field('pi-sup-max').value='';
  }else{
    field('pi-pack-format').value=String(f.major||46);
    field('pi-min-format').value='';field('pi-max-format').value='';
  }
  syncPackVersionSelection();syncPackLivePreview();
};
element('pi-raw-btn').onclick=()=>{
  if(current)void editResourceText(current,'pack.mcmeta');
};
const piCopyDialog=element<HTMLDialogElement>('pi-copy-dialog'),piCopyProject=element<HTMLSelectElement>('pi-copy-project'),
  piCopyVersion=element<HTMLSelectElement>('pi-copy-version'),piCopyApply=element<HTMLButtonElement>('pi-copy-apply');
let piCopySources:Array<{root:string;name:string;versions:string[]}>=[],piCopyPreview:PackInfoSource|null=null,piCopySequence=0,piCopySession=0,piCopyReading=false;
function syncPackCopyApply(){
  piCopyApply.disabled=piCopyReading||!piCopyPreview||!element('pi-copy-fields').querySelector('input:checked');
}
const piFormatKeys=['pack_format','supported_formats','min_format','max_format'];
const packFormatInputSnapshot=()=>JSON.stringify(Object.values(piVersionInputs).map(id=>field(id).value));
function copyFormatValues(pack:Record<string,any>){
  return Object.fromEntries(piFormatKeys.map(key=>[key,pack[key]??null]));
}
function renderPackCopyPreview(source:PackInfoSource|null){
  piCopyPreview=source;
  const fields=element('pi-copy-fields');fields.replaceChildren();piCopyApply.disabled=true;
  if(!source)return;
  const {packMeta}=source,pack=packMeta.pack??{},formats=copyFormatValues(pack);
  const options=[
    ['name','packInfo.copyName',source.name],['author','packInfo.copyAuthor',source.author],
    ['description','packInfo.copyDescription',pack.description],['cover','packInfo.coverTitle',source.cover],
    ['formats','packInfo.formatSection',Object.values(formats).some(value=>value!==null)?formats:null],
    ['overlays','packInfo.overlaysTitle',packMeta.overlays],['filter','packInfo.filterTitle',packMeta.filter],
    ['language','packInfo.copyLanguage',packMeta.language],
  ] as const;
  for(const [key,label,value] of options){
    const row=document.createElement('label'),control=document.createElement('input'),caption=document.createElement('span');
    control.type='checkbox';control.value=key;control.disabled=value==null||key==='cover'&&!piCoverDraft&&packCoverBaseline===undefined;
    control.checked=!control.disabled&&key!=='name'&&key!=='author';control.onchange=syncPackCopyApply;
    caption.textContent=t(label);row.append(control,caption);
    if(key==='cover'&&source.cover){
      const img=document.createElement('img');img.src=source.cover.dataUrl;img.alt=t(label);row.append(img);
    }else{
      const preview=document.createElement('pre');preview.textContent=value==null?t('packInfo.copyMissing'):typeof value==='string'?value:JSON.stringify(value,null,2);
      row.append(preview);
    }
    fields.append(row);
  }
  syncPackCopyApply();
}
async function loadPackCopyPreview(kind?:'zip'|'folder'){
  const view=current;if(!view)return;
  const ctx={root:view.root,version:view.version},sequence=++piCopySequence,session=piCopySession;
  const active=()=>piCopyDialog.open&&session===piCopySession&&sequence===piCopySequence&&ctx.root===current?.root&&ctx.version===current.version;
  piCopyReading=false;
  if(!kind&&(!piCopyProject.value||!piCopyVersion.value)){renderPackCopyPreview(null);return;}
  piCopyReading=true;
  syncPackCopyApply();
  text('pi-copy-status','');
  try{
    const result=await (kind?request<PackInfoSource|null>('pack:pickInfoSource',ctx,kind):
      request<PackInfoSource>('pack:previewInfoSource',ctx,piCopyProject.value,piCopyVersion.value));
    if(active()&&result)renderPackCopyPreview(result);
    if(active()&&kind&&!result&&!piCopyPreview&&piCopyProject.value&&piCopyVersion.value)void loadPackCopyPreview();
  }catch(error){if(active()){if(!kind)renderPackCopyPreview(null);text('pi-copy-status',String(error));}}
  finally{if(active()){piCopyReading=false;syncPackCopyApply();}}
}
function refreshPackCopyVersions(){
  const selected=piCopySources.find(source=>source.root===piCopyProject.value);
  piCopyVersion.replaceChildren(...(selected?.versions??[]).map(version=>new Option(version,version)));
  window.uiDropdown.sync(piCopyVersion);
}
function selectPackCopyVersion(){renderPackCopyPreview(null);void loadPackCopyPreview();}
piCopyProject.onchange=()=>{refreshPackCopyVersions();selectPackCopyVersion();};
piCopyVersion.onchange=selectPackCopyVersion;
element('pi-copy-zip').onclick=()=>void loadPackCopyPreview('zip');
element('pi-copy-folder').onclick=()=>void loadPackCopyPreview('folder');
element('pi-copy-btn').onclick=async()=>{
  const view=current;
  if(piCopyDialog.open||!view||packInfoRoot!==view.root||packInfoState?.version!==view.version)return;
  const ctx={root:view.root,version:view.version},session=++piCopySession;
  const active=()=>piCopyDialog.open&&session===piCopySession&&current?.root===ctx.root&&current.version===ctx.version;
  piCopyReading=false;
  renderPackCopyPreview(null);piCopySources=[];piCopyProject.replaceChildren();piCopyVersion.replaceChildren();
  text('pi-copy-status','');piCopyDialog.showModal();
  try{
    const sources=await request<typeof piCopySources>('pack:listInfoSources',ctx);
    if(!active())return;
    piCopySources=sources.filter(source=>source.versions.length);
    piCopyProject.replaceChildren(...piCopySources.map(source=>new Option(source.root===ctx.root?t('packInfo.copyCurrentProject'):source.name,source.root)));
    window.uiDropdown.sync(piCopyProject);refreshPackCopyVersions();
    if(!piCopyReading&&!piCopyPreview&&piCopyVersion.value)void loadPackCopyPreview();
  }catch(error){if(active()&&!piCopyReading&&!piCopyPreview)text('pi-copy-status',String(error));}
};
piCopyApply.onclick=()=>{
  const source=piCopyPreview;if(piCopyReading||piCopyApply.disabled||!source)return;
  const picked=(key:string)=>!!element('pi-copy-fields').querySelector(`input[value="${key}"]:checked`);
  const {packMeta,cover}=source,pack=packMeta.pack??{};
  if(picked('name'))field('pi-name').value=source.name;
  if(picked('author')&&source.author)field('pi-author').value=source.author;
  if(picked('description')){
    packDescMode=typeof pack.description==='string'?'text':'json';
    element<HTMLTextAreaElement>('pi-desc-input').value=packDescMode==='text'?pack.description:JSON.stringify(pack.description,null,2);
    piCopiedDescription=true;syncPackDescModeButtons();
  }
  if(picked('formats')){
    field(piVersionInputs.legacy).value=String(pack.pack_format??'');
    const [min,max]=extractSupportedBounds(pack.supported_formats);
    field(piVersionInputs.supportedMin).value=min;field(piVersionInputs.supportedMax).value=max;
    field(piVersionInputs.min).value=formatTupleToInput(pack.min_format);field(piVersionInputs.max).value=formatTupleToInput(pack.max_format);
    piCopiedFormat={value:copyFormatValues(pack),fields:packFormatInputSnapshot()};syncPackVersionSelection();
  }
  if(picked('overlays')){
    const section=packMeta.overlays;
    piOverlaysDraft=Array.isArray(section?.entries)?section.entries.map(overlayDraft):[];
    piCopiedSections.overlays={value:section,rows:JSON.stringify(piOverlaysDraft)};renderPiOverlays();
  }
  if(picked('filter')){
    const section=packMeta.filter;
    piFilterDraft=Array.isArray(section?.block)?section.block.map((row:any)=>({namespace:String(row?.namespace??''),path:String(row?.path??''),original:row})):[];
    piCopiedSections.filter={value:section,rows:JSON.stringify(piFilterDraft)};renderPiFilters();
  }
  if(picked('language')){
    const section=packMeta.language;
    piLangDraft=Object.entries(section).map(([code,row]:[string,any])=>({code,name:String(row?.name??''),region:String(row?.region??''),bidirectional:Boolean(row?.bidirectional),original:row}));
    piCopiedSections.language={value:section,rows:JSON.stringify(piLangDraft)};renderPiLanguages();
  }
  const revision=piCoverDraft?piCoverDraft.expectedRevision:packCoverBaseline;
  if(picked('cover')&&cover&&revision!==undefined){piCoverDraft={cover,expectedRevision:revision};showCoverDraft();}
  syncPackLivePreview();piCopyDialog.close();text('pi-status',()=>t('packInfo.copyDraftReady'));
};
element('pi-save-btn').onclick=async()=>{
  const view=current,state=packInfoState,baseline=piBaseline;
  if(packInfoSaving||!view||!state||!baseline||view.root!==packInfoRoot||view.version!==state.version)return;
  const sameView=()=>current?.root===view.root&&current.version===view.version&&packInfoState===state;
  packInfoSaving=true;
  const btn=element<HTMLButtonElement>('pi-save-btn');btn.disabled=true;
  try{
    const rawDesc=element<HTMLTextAreaElement>('pi-desc-input').value,original=state.packMeta;
    const oldPack=original.pack??{},packPayload:Record<string,unknown>={},payload:Record<string,unknown>={};
    if(piCopiedDescription||rawDesc!==baseline.description||packDescMode!==baseline.mode){
      const description=packDescMode==='json'?JSON.parse(rawDesc||'""'):rawDesc;
      if(JSON.stringify(description)!==JSON.stringify(oldPack.description))packPayload.description=description;
    }
    const rangeError=t('project.diagnose.invalidFormatRange'),legacyError=t('project.diagnose.invalidSupportedFormats');
    const pfStr=field('pi-pack-format').value.trim();
    const supMinStr=field('pi-sup-min').value.trim(),supMaxStr=field('pi-sup-max').value.trim();
    const minStr=field('pi-min-format').value.trim(),maxStr=field('pi-max-format').value.trim();
    const minChanged=minStr!==formatTupleToInput(oldPack.min_format),maxChanged=maxStr!==formatTupleToInput(oldPack.max_format);
    const packFormatChanged=pfStr!==String(oldPack.pack_format??'');
    const [oldSupMin,oldSupMax]=extractSupportedBounds(oldPack.supported_formats);
    const supportedChanged=supMinStr!==oldSupMin||supMaxStr!==oldSupMax;
    if(packFormatChanged)packPayload.pack_format=pfStr?readPackFormatDraft(pfStr,rangeError,true):null;
    if(supportedChanged){
      if(supMinStr||supMaxStr){
        const min=packFormatMajor(readPackFormatDraft(supMinStr,legacyError,true));
        const max=packFormatMajor(readPackFormatDraft(supMaxStr,legacyError,true));
        checkPackFormatDraft(min,max,legacyError);
        packPayload.supported_formats=packLegacyBounds(oldPack.supported_formats,min,max);
      }else packPayload.supported_formats=null;
    }
    if(minChanged||maxChanged||(minStr||maxStr)&&(packFormatChanged||supportedChanged)){
      if(minStr||maxStr){
        const minTuple=readPackFormatDraft(minStr,rangeError),maxTuple=readPackFormatDraft(maxStr,rangeError);
        checkPackFormatDraft(minTuple,maxTuple,rangeError);
        if(minChanged)packPayload.min_format=minTuple;
        if(maxChanged)packPayload.max_format=maxTuple;
        const minMaj=packFormatMajor(minTuple),maxMaj=packFormatMajor(maxTuple);
        if(minMaj<=64){
          if(!pfStr)packPayload.pack_format=minMaj;
          if(!supMinStr&&!supMaxStr)packPayload.supported_formats=[minMaj,Math.min(64,maxMaj)];
        }
        if(minMaj>=65&&(pfStr||supMinStr||supMaxStr))throw new Error(t('packInfo.formatRangeConflict'));
      }else{
        if(minChanged)packPayload.min_format=null;
        if(maxChanged)packPayload.max_format=null;
      }
    }
    if((packFormatChanged||minChanged||maxChanged)&&!pfStr&&!minStr&&!maxStr)throw new Error(rangeError);
    if((packFormatChanged||supportedChanged)&&pfStr&&supMinStr&&supMaxStr){
      const [min,max,format]=[supMinStr,supMaxStr,pfStr].map(value=>packFormatMajor(readPackFormatDraft(value,legacyError,true)));
      if(format<min||format>max)throw new Error(legacyError);
    }
    if(piCopiedFormat?.fields===packFormatInputSnapshot())Object.assign(packPayload,piCopiedFormat.value);
    if(Object.keys(packPayload).length)payload.pack=packPayload;
    const name=field('pi-name').value.trim(),author=field('pi-author').value.trim();
    const syncAuthor=element<HTMLInputElement>('pi-sync-author').checked;
    if(name!==state.name&&name)payload.name=name;
    if(author!==state.author||syncAuthor&&!baseline.syncAuthor&&Boolean(author)){
      payload.author=author;
      payload.syncAuthorToPackMeta=syncAuthor;
    }
    const copiedOverlays=piCopiedSections.overlays;
    if(copiedOverlays?.rows===JSON.stringify(piOverlaysDraft)){
      payload.overlays=copiedOverlays.value;
      payload.ensureOverlayDirs=piOverlaysDraft.some(row=>!original.overlays?.entries?.some?.((entry:OverlaySpec)=>entry?.directory===row.directory));
    }else if(copiedOverlays||JSON.stringify(piOverlaysDraft)!==baseline.overlays){
      const entries=piOverlaysDraft.map(row=>{
        const originalRow=overlayDraft(row.original);
        if(row.original!==undefined&&row.directory===originalRow.directory&&row.minFmt===originalRow.minFmt&&row.maxFmt===originalRow.maxFmt)return row.original;
        if(!/^[-_A-Za-z0-9.]+$/.test(row.directory)||row.directory.endsWith('.')||/^(assets|\.rpm-projects)$/i.test(row.directory))throw new Error(t('project.diagnose.invalidOverlayDir'));
        const entry={...row.original,directory:row.directory};
        if(row.original!==undefined&&row.minFmt===originalRow.minFmt&&row.maxFmt===originalRow.maxFmt)return entry;
        const error=t('project.diagnose.invalidOverlayRange',{directory:row.directory});
        const modern=state.versionFeatures.majorMinorFormat||entry.min_format!==undefined||entry.max_format!==undefined;
        const min=readPackFormatDraft(row.minFmt,error,!modern),max=readPackFormatDraft(row.maxFmt,error,!modern);
        checkPackFormatDraft(min,max,error);
        const low=packFormatMajor(min),high=packFormatMajor(max);
        if(modern){
          if(entry.min_format===undefined||row.minFmt!==originalRow.minFmt)entry.min_format=min;
          if(entry.max_format===undefined||row.maxFmt!==originalRow.maxFmt)entry.max_format=max;
        }else entry.formats=packLegacyBounds(entry.formats,low,high);
        return entry;
      });
      const modern=state.versionFeatures.majorMinorFormat||entries.some(entry=>entry?.min_format!==undefined||entry?.max_format!==undefined);
      if(modern){
        const ranges=entries.map(entry=>{
          const row=overlayDraft(entry),error=t('project.diagnose.invalidOverlayRange',{directory:row.directory});
          const min=readPackFormatDraft(row.minFmt,error),max=readPackFormatDraft(row.maxFmt,error);
          checkPackFormatDraft(min,max,error);
          return {entry,min,max};
        });
        const needsLegacy=ranges.some(({min})=>packFormatMajor(min)<65);
        for(const [index,{entry,min,max}] of ranges.entries()){
          const result={...entry};
          result.min_format??=min;
          result.max_format??=max;
          const draft=piOverlaysDraft[index],old=overlayDraft(draft.original);
          const rangeChanged=draft.minFmt!==old.minFmt||draft.maxFmt!==old.maxFmt;
          if(needsLegacy)result.formats=entry.formats!==undefined&&!rangeChanged
            ?entry.formats:packLegacyBounds(entry.formats,packFormatMajor(min),packFormatMajor(max));
          else delete result.formats;
          entries[index]=result;
        }
      }
      const {entries:copiedEntries,...extra}=copiedOverlays?.value??original.overlays??{};
      payload.overlays=entries.length||Object.keys(extra).length?{...extra,entries}:null;
      payload.ensureOverlayDirs=entries.some((entry:any)=>!original.overlays?.entries?.some?.((previous:any)=>previous?.directory===entry?.directory));
    }
    const copiedFilter=piCopiedSections.filter;
    if(copiedFilter?.rows===JSON.stringify(piFilterDraft)){
      payload.filter=copiedFilter.value;
    }else if(copiedFilter||JSON.stringify(piFilterDraft)!==baseline.filter){
      const block=piFilterDraft.map(row=>{
        if(row.original!==undefined&&row.namespace===String(row.original?.namespace??'')&&row.path===String(row.original?.path??''))return row.original;
        const item={...row.original};
        for(const key of ['namespace','path'] as const){
          if(row[key]===String(row.original?.[key]??''))continue;
          if(row[key])item[key]=row[key];else delete item[key];
        }
        return Object.keys(item).length?item:undefined;
      }).filter(item=>item!==undefined);
      const {block:previousBlock,...extra}=copiedFilter?.value??original.filter??{};
      payload.filter=block.length||Object.keys(extra).length?{...extra,block}:null;
    }
    const copiedLanguage=piCopiedSections.language;
    if(copiedLanguage?.rows===JSON.stringify(piLangDraft)){
      payload.language=copiedLanguage.value;
    }else if(copiedLanguage||JSON.stringify(piLangDraft)!==baseline.language){
      const rows:Array<[string,unknown]>=[];
      const codes=new Set<string>();
      for(const row of piLangDraft){
        if(!row.code||codes.has(row.code))throw new Error(t('packInfo.langCodeInvalid'));
        codes.add(row.code);
        if(row.original!==undefined&&row.name===String(row.original?.name??'')&&row.region===String(row.original?.region??'')&&row.bidirectional===Boolean(row.original?.bidirectional)){
          rows.push([row.code,row.original]);
          continue;
        }
        const item={...row.original};
        if(row.original===undefined||row.name!==String(row.original?.name??''))item.name=row.name||row.code;
        if(row.original===undefined||row.region!==String(row.original?.region??''))item.region=row.region||'World';
        if(row.original===undefined||row.bidirectional!==Boolean(row.original?.bidirectional))item.bidirectional=row.bidirectional;
        rows.push([row.code,item]);
      }
      payload.language=rows.length?Object.fromEntries(rows):null;
    }
    if(piCoverDraft)payload.cover={dataUrl:piCoverDraft.cover.dataUrl,expectedRevision:piCoverDraft.expectedRevision};
    if(!Object.keys(payload).length){clearPackCopyDraft();return;}
    const res=await request<{info:PackInfoData;view:PackView;recentProjectsWarning?:boolean}>(
      'pack:saveInfo',{root:view.root,version:view.version},payload,state.packMetaRev,state.manifestFields);
    if(!sameView())return;
    if(piCoverDraft)invalidateThumb('pack.png',view);
    clearPackCopyDraft();
    showPack(res.view,false);
    await loadPackInfoStudio(true,res.info);
    if(current?.root===view.root&&current.version===view.version){
      const message=res.recentProjectsWarning?'packInfo.savedRecentProjectsWarning':'packInfo.savedNotice';
      text('pi-status',()=>t(message));
      text('notice',()=>t(message));
    }
  }catch(err){
    if(sameView())text('pi-status',String(err));
  }finally{packInfoSaving=false;btn.disabled=false;}
};
function selectedCoverResize():number|undefined{
  const v=Number(element<HTMLSelectElement>('pi-cover-size').value);
  return v>0?v:undefined;
}
element('pi-cover-pick').onclick=async()=>{
  if(!current)return;
  try{
    const res=await request<{cover:PackCoverData;view:PackView}|null>('pack:pickCover',{root:current.root,version:current.version},selectedCoverResize());
    if(!res)return;
    invalidateThumb('pack.png',current);
    renderCoverPreviewUI(res.cover);
    showPack(res.view,false);
    text('notice',()=>t('packInfo.coverUpdated'));
  }catch(err){text('pi-status',String(err));}
};
element('pi-cover-paste').onclick=async()=>{
  if(!current)return;
  try{
    const clip=await request<string|null>('readClipboardPng');
    if(!clip){text('pi-status',()=>t('packInfo.clipboardEmpty'));return;}
    const res=await request<{cover:PackCoverData;view:PackView}>('pack:saveCover',{root:current.root,version:current.version},clip,selectedCoverResize());
    invalidateThumb('pack.png',current);
    renderCoverPreviewUI(res.cover);
    showPack(res.view,false);
    text('notice',()=>t('packInfo.coverUpdated'));
  }catch(err){text('pi-status',String(err));}
};
element('pi-cover-delete').onclick=async()=>{
  if(!current)return;
  try{
    const res=await request<{view:PackView}>('pack:deleteCover',{root:current.root,version:current.version});
    invalidateThumb('pack.png',current);
    renderCoverPreviewUI({status:'missing'});
    showPack(res.view,false);
    text('notice',()=>t('packInfo.coverRemoved'));
  }catch(err){text('pi-status',String(err));}
};
async function openPackCoverEditor(requireImage=false){
  const view=current;if(!view||!window.pixelEditor)return;
  const cover=await request<PackCoverData>('pack:getCover',{root:view.root,version:view.version}).catch(()=>null);
  if(requireImage&&cover?.status!=='ready')return;
  const targetSize=selectedCoverResize()||64;
  setWorkspaceMode('draw');
  await openEditorViewport({
    key:'pack.png',source:'project',
    srcUrl:cover?.status==='ready'?cover.dataUrl:null,
    refUrl:null,
    metaText:null,
    mode:'raw',
    initWidth:targetSize,
    initHeight:targetSize,
    initBg:null,
    initDirty:cover?.status!=='ready',
    onSave:async(_savedKey,dataUrl)=>{
      if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
      const res=await request<{cover:PackCoverData;view:PackView}>('pack:saveCover',{root:view.root,version:view.version},dataUrl);
      invalidateThumb('pack.png',view);
      showPack(res.view,false,false);
      if(packInfoRoot===view.root&&packInfoState?.version===view.version)renderCoverPreviewUI(res.cover);
      text('notice',()=>t('packInfo.coverUpdated'));
    },
    onSaveMeta:async()=>{},
    onClose:()=>setWorkspaceMode('pack-info'),
  });
}
element('pi-cover-draw').onclick=()=>void openPackCoverEditor();

(()=>{
  const dlg=()=>element<HTMLDialogElement>('new-resource-dialog');
  const kindSel=()=>element<HTMLSelectElement>('nr-kind');
  const ovSel=()=>element<HTMLSelectElement>('nr-overlay');
  const nsInp=()=>field('nr-ns');
  const nameInp=()=>field('nr-name');
  const errEl=()=>element('nr-err');
  const isBedrock=(view:PackView)=>(view.variantRefs?.find(ref=>ref.variantId===view.version)?.edition??view.edition)==='bedrock';
  const modelCategory=(kind:string)=>kind==='models_item'?'item':kind==='models_block'?'block':null;
  const syncKinds=(bedrock:boolean)=>{
    const select=kindSel();
    for(const option of Array.from(select.options)){
      const model=!!modelCategory(option.value);
      option.disabled=bedrock&&!model;
      if(model&&option.dataset.i18n){
        const label=t(option.dataset.i18n);
        option.textContent=bedrock?label.replace('*.json','*.geo.json'):label;
      }
    }
    if(select.selectedOptions[0]?.disabled)select.value='models_item';
    window.uiDropdown.sync(select);
  };
  const computeTargetKey=(view:PackView):string=>{
    const kind=kindSel().value;
    const stem=(nameInp().value.trim()||'custom').replace(/^\/+|\/+$/g,'');
    if(isBedrock(view)){
      element('nr-name-wrap').hidden=false;
      const category=modelCategory(kind);
      return category?`models/${category}/${stem.replace(/(?:\.geo)?\.json$/i,'')}.geo.json`:'';
    }
    const ov=ovSel().value.trim();
    const ns=(nsInp().value.trim()||'minecraft').toLowerCase();
    const prefix=ov?`${ov}/assets/${ns}`:`assets/${ns}`;
    element('nr-name-wrap').hidden=kind==='sounds.json'||kind==='splashes';
    if(kind==='sounds.json')return `${prefix}/sounds.json`;
    if(kind==='splashes')return `${prefix}/texts/splashes.txt`;
    if(kind==='models_item')return `${prefix}/models/item/${stem.replace(/\.json$/i,'')}.json`;
    if(kind==='models_block')return `${prefix}/models/block/${stem.replace(/\.json$/i,'')}.json`;
    if(kind==='mcmeta_animation')return `${prefix}/textures/${stem.replace(/(\.png)?(\.mcmeta)?$/i,'')}.png.mcmeta`;
    if(kind==='mcmeta_gui')return `${prefix}/textures/gui/sprites/${stem.replace(/(\.png)?(\.mcmeta)?$/i,'')}.png.mcmeta`;
    return `${prefix}/${kind}/${stem.replace(/\.json$/i,'')}.json`;
  };
  const syncPreview=()=>{text('nr-preview',current?computeTargetKey(current):'');errEl().hidden=true;};
  element('new-resource-btn').onclick=()=>{
    if(!current)return;
    const bedrock=isBedrock(current);
    ovSel().closest<HTMLElement>('.pi-grid-2')!.hidden=bedrock;
    syncKinds(bedrock);
    const overlayDirs=[...new Set((current.overlays||[]).map(o=>o.directory))];
    ovSel().replaceChildren(new Option(t('packInfo.mainLayer'),''),...overlayDirs.map(d=>new Option(`Overlay: ${d}`,d)));
    const {namespace,overlay}=packBrowserLocation();
    ovSel().value=overlay&&overlay!=='__main__'?overlay:'';
    window.uiDropdown.sync(ovSel());
    nsInp().value=namespace;
    nameInp().value='custom_entry';
    syncPreview();
    dlg().showModal();
    nameInp().focus();
  };
  window.addEventListener('localechange',()=>{if(dlg().open&&current)syncKinds(isBedrock(current));});
  for(const id of ['nr-kind','nr-overlay','nr-ns','nr-name']){
    element(id).addEventListener('input',syncPreview);
    element(id).addEventListener('change',syncPreview);
  }
  element('nr-close').onclick=()=>dlg().close();
  element('nr-cancel').onclick=()=>dlg().close();
  element('nr-ok').onclick=async()=>{
    if(!current)return;
    const targetKey=computeTargetKey(current);
    if(!targetKey)return;
    try{
      const res=await request<{key:string;view:PackView}>('resource:createTemplate',{root:current.root,version:current.version},kindSel().value,targetKey);
      dlg().close();
      showPack(res.view,false);
      await editResourceText(res.view,res.key);
    }catch(err){
      errEl().hidden=false;errEl().textContent=String(err);
    }
  };
})();

window.addEventListener('localechange',()=>{
  applyTheme();drawEntries();
  syncStatusHint();
  for(const [id,renderText] of liveText)element(id).textContent=renderText();
  const themeSelect=element<HTMLSelectElement>('settings-theme');
  for(const option of Array.from(themeSelect.options))option.textContent=themeName(option.value);
  if(languageCatalog)renderLocaleCatalog(languageCatalog);
  if(templateDialog.open)renderTemplateSettings();
  renderDownloads();drawAvailable();
  if(!picker.hidden){const scroll=versions.scrollTop;renderPicker();versions.scrollTop=scroll;}
  if(current&&!element('library').hidden)render();
  if(packInfoState&&!element('pack-info-view').hidden){
    renderPackFeatureMatrix(packInfoState.versionFeatures);
    renderPiOverlays();renderPiFilters();renderPiLanguages();syncPackVersionSelection();syncPackLivePreview();
  }
  if(textureMenuTarget&&!element('texture-menu').hidden)renderTextureMenu(textureMenuTarget);
  for(const select of Array.from(document.querySelectorAll<HTMLSelectElement>('select')))window.uiDropdown.sync(select);
});
StudioPages.init(element('landing'),'landing');
(()=>{
  const enterBtn=document.getElementById('home-enter-creator');
  if(enterBtn)enterBtn.onclick=()=>{setWorkspaceMode('draw');};
  const newModelBtn=document.getElementById('home-new-model');
  if(newModelBtn)newModelBtn.onclick=()=>{setWorkspaceMode('draw');void window.creatorWorkspace?.openStandalone('model-dialog');};
  const presetsBtn=document.getElementById('home-entity-presets');
  if(presetsBtn)presetsBtn.onclick=()=>{setWorkspaceMode('draw');void window.creatorWorkspace?.openStandalone('preset');};
  const openModelBtn=document.getElementById('home-open-model');
  if(openModelBtn)openModelBtn.onclick=()=>{setWorkspaceMode('draw');void window.creatorWorkspace?.openStandalone('open-file');};
  const fmtBtn=document.getElementById('home-format-code');
  if(fmtBtn)fmtBtn.onclick=()=>{setWorkspaceMode('format-code');};
})();
(()=>{
  const closeAll=(except?:Element)=>{
    for(const item of Array.from(document.querySelectorAll<HTMLElement>('.wb-menu-item'))){
      if(item===except)continue;
      const trigger=item.querySelector<HTMLButtonElement>('.wb-menu-trigger');
      const pop=item.querySelector<HTMLElement>('.wb-menu-pop');
      if(trigger)trigger.setAttribute('aria-expanded','false');
      if(pop)pop.hidden=true;
    }
  };
  const openItem=(item:HTMLElement)=>{
    closeAll(item);
    const trigger=item.querySelector<HTMLButtonElement>('.wb-menu-trigger');
    const pop=item.querySelector<HTMLElement>('.wb-menu-pop');
    if(trigger)trigger.setAttribute('aria-expanded','true');
    if(pop)pop.hidden=false;
  };
  for(const bar of Array.from(document.querySelectorAll<HTMLElement>('.wb-menubar'))){
    const items=Array.from(bar.querySelectorAll<HTMLElement>('.wb-menu-item'));
    for(const item of items){
      const trigger=item.querySelector<HTMLButtonElement>('.wb-menu-trigger');
      const pop=item.querySelector<HTMLElement>('.wb-menu-pop');
      if(!trigger||!pop)continue;
      trigger.addEventListener('click',event=>{
        event.stopPropagation();
        if(pop.hidden)openItem(item);else closeAll();
      });
      item.addEventListener('mouseenter',()=>{
        if(items.some(other=>other!==item&&other.querySelector<HTMLElement>('.wb-menu-pop')?.hidden===false)){
          openItem(item);
        }
      });
      pop.addEventListener('click',event=>{
        const target=event.target as HTMLElement|null;
        if(!target||target.closest('details.ed-format'))return;
        const forward=target.closest<HTMLElement>('[data-menubar-click]');
        if(forward){
          const targetId=forward.dataset.menubarClick;
          closeAll();
          if(targetId)document.getElementById(targetId)?.click();
          return;
        }
        const colorBtn=target.closest<HTMLElement>('[data-color-tool]');
        if(colorBtn){
          const idx=Number(colorBtn.dataset.colorTool);
          closeAll();
          const dialog=document.getElementById('ed-color-tools-dialog') as HTMLDialogElement|null;
          const cards=Array.from(document.querySelectorAll<HTMLDetailsElement>('#wb-right > details'));
          cards.forEach((card,i)=>{card.open=Number.isFinite(idx)?i===idx:i===0;});
          if(dialog&&!dialog.open)dialog.showModal();
          return;
        }
        if(target.closest('[role="menuitem"]'))closeAll();
      });
    }
  }
  document.addEventListener('click',event=>{
    if(!(event.target as HTMLElement|null)?.closest('.wb-menu-item'))closeAll();
  });
  document.addEventListener('keydown',event=>{if(event.key==='Escape')closeAll();});
  const closeColorTools=document.getElementById('ed-color-tools-close');
  if(closeColorTools)closeColorTools.addEventListener('click',()=>{
    const dialog=document.getElementById('ed-color-tools-dialog') as HTMLDialogElement|null;
    if(dialog?.open)dialog.close();
  });
  const openInterchange=document.getElementById('ed-open-interchange');
  const interchangeDlg=document.getElementById('ed-interchange-dialog') as HTMLDialogElement|null;
  if(openInterchange&&interchangeDlg)openInterchange.addEventListener('click',()=>{
    closeAll();
    if(!interchangeDlg.open)interchangeDlg.showModal();
  });
  const closeInterchange=document.getElementById('ed-interchange-close');
  if(closeInterchange&&interchangeDlg)closeInterchange.addEventListener('click',()=>{
    if(interchangeDlg.open)interchangeDlg.close();
  });
})();
syncStatusHint();
void task(async()=>{
  const [data]=await Promise.all([request<PackView|{startup:WindowStart}|null>('initial'),dashboard()]);
  if(!data)return;
  if('startup' in data)await startPage(data.startup);
  else showPack(data);
});
})();

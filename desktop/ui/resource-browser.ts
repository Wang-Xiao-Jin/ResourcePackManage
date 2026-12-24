namespace ResourceBrowser {
  export type Kind='texture'|'text'|'audio'|'binary';
  export type ViewMode='icon'|'list'|'image';
  export type EmptyState={message:string;actionLabel?:string;action?:()=>void};
  export type Entry={key:string;kind:Kind;namespace?:string|null;overlay?:string|null;icon?:string;directory?:boolean;size?:number};
  export type State={folder?:string;query?:string;searchMode?:ResourceRelations.Mode;kind?:string;namespace?:string;overlay?:string;expanded?:string[];selected?:string;scroll?:number;treeScroll?:number;treeWidth?:number;limit?:number;id?:string;title?:string;path?:string;viewMode?:ViewMode;imageSize?:number;flat?:boolean};
  export type Snapshot={entries:Entry[];available?:boolean;loading?:boolean;message?:string;emptyState?:EmptyState;rootPath:string;pathSource?:string;directoryOnly?:boolean;namespaces?:string[];overlays?:string[];revision?:string};
  type Options={
    label:(key:string,values?:Record<string,string|number>)=>string;icon:(key:string)=>string;
    change?:()=>void;navigate:(folder:string)=>void;select:(entry:Entry)=>void;open:(entry:Entry)=>void;
    menu?:(event:MouseEvent,entry:Entry)=>void;newTab?:(folder:string)=>void;
    directoryMenu?:(event:MouseEvent,folder:string)=>void;
    thumbnail:(key:string)=>Promise<string|null>;cached?:(key:string)=>string|undefined;badge?:(key:string)=>HTMLElement|null;
    graph?:ResourceRelations.Options;graphScope?:string;
  };
  export const kindFor=(key:string):Kind=>/\.png$/i.test(key)?'texture':/\.(ogg|wav|mp3)$/i.test(key)?'audio':/\.(json|mcmeta|fsh|vsh|glsl|properties|txt|jem|jpm|lang|cfg|toml|yml|yaml|csv|xml)$/i.test(key)?'text':'binary';
  const pathParent=(key:string)=>key.includes('/')?key.slice(0,key.lastIndexOf('/')):'';
  const pathName=(key:string)=>key.split('/').at(-1)||key;
  const namespaceRoot=(key:string)=>/^(?:[^/]+\/)?assets\/[^/]+(?=\/|$)/.exec(key)?.[0]??'';
  const namespaceOf=(entry:Entry)=>entry.namespace??pathName(namespaceRoot(entry.key));
  const kinds:Kind[]=['texture','text','audio','binary'];
  const suffixOf=(key:string)=>/(\.[^.]+)$/.exec(pathName(key))?.[1].toLowerCase()??'';
  const batchSize=72;
  let treeSequence=0;
  const normalizeViewMode=(value:unknown):ViewMode=>value==='icon'||value==='list'||value==='image'?value:'image';
  const normalizeImageSize=(value:unknown):number=>{
    const numeric=Number(value);
    return Number.isFinite(numeric)?Math.max(64,Math.min(200,Math.round(numeric/4)*4)):112;
  };
  const iconForEntry=(entry:Entry):string=>{
    if(entry.icon)return entry.icon;
    if(entry.key==='pack.mcmeta')return 'filePackMeta';
    if(/\.mcmeta$/i.test(entry.key))return 'fileMcmeta';
    if(/\.(geo\.json|bbmodel)$/i.test(entry.key)||/(?:^|\/)models\/.*\.json$/i.test(entry.key))return 'fileModel';
    if(/(?:^|\/)blockstates\/.*\.json$/i.test(entry.key))return 'fileBlockstate';
    if(/(?:^|\/)lang\/|\.lang$/i.test(entry.key))return 'fileLang';
    if(/\.(fsh|vsh|glsl)$/i.test(entry.key))return 'fileShader';
    if(/(?:^|\/)font\//i.test(entry.key))return 'fileFont';
    if(/(?:^|\/)atlases\//i.test(entry.key))return 'fileAtlas';
    return entry.kind==='audio'?'fileAudio':'fileText';
  };
  const viewIcons:Record<ViewMode,string>={
    icon:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="3" height="3" rx="0.6"/><rect x="6.5" y="2" width="3" height="3" rx="0.6"/><rect x="11" y="2" width="3" height="3" rx="0.6"/><rect x="2" y="6.5" width="3" height="3" rx="0.6"/><rect x="6.5" y="6.5" width="3" height="3" rx="0.6"/><rect x="11" y="6.5" width="3" height="3" rx="0.6"/><rect x="2" y="11" width="3" height="3" rx="0.6"/><rect x="6.5" y="11" width="3" height="3" rx="0.6"/><rect x="11" y="11" width="3" height="3" rx="0.6"/></svg>',
    list:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="2.75" cy="4" r="1" fill="currentColor" stroke="none"/><path d="M5.5 4h8.5"/><circle cx="2.75" cy="8" r="1" fill="currentColor" stroke="none"/><path d="M5.5 8h8.5"/><circle cx="2.75" cy="12" r="1" fill="currentColor" stroke="none"/><path d="M5.5 12h8.5"/></svg>',
    image:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="5.2" height="5.2" rx="1"/><rect x="8.8" y="2" width="5.2" height="5.2" rx="1"/><rect x="2" y="8.8" width="5.2" height="5.2" rx="1"/><rect x="8.8" y="8.8" width="5.2" height="5.2" rx="1"/></svg>'
  };

  export function filteredListing(snapshot:Snapshot,state:State,resolveFolder=true,allFolders=false,matchedKeys?:ReadonlySet<string>){
    const query=(state.query??'').trim().toLowerCase();
    const overlays=snapshot.overlays??[];
    const overlayOf=(entry:Entry)=>entry.overlay||overlays.find(value=>entry.key===value||entry.key.startsWith(`${value}/`))||'';
    const scoped=snapshot.entries.filter(entry=>
      (matchedKeys?matchedKeys.has(entry.key):entry.directory?!query:
        [entry.key,entry.kind,pathName(entry.key).replaceAll('_',' ')].some(value=>value.toLowerCase().includes(query)))&&
      (!state.namespace||namespaceOf(entry)===state.namespace||entry.directory&&!namespaceOf(entry))&&
      (!state.overlay||(state.overlay==='__main__'?!overlayOf(entry):overlayOf(entry)===state.overlay)));
    const scopeTree=DirectoryControls.index(scoped,entry=>entry.directory?entry.key:pathParent(entry.key),entry=>entry.directory?0:1);
    let folder=state.folder??'';
    if(resolveFolder&&!snapshot.directoryOnly&&state.namespace&&folder&&!scopeTree.byPath.get(folder)?.count){
      const roots=[...new Set(scoped.filter(entry=>!entry.directory).map(entry=>namespaceRoot(entry.key)))];
      if(!roots.length&&scopeTree.byPath.has(folder))roots.push(namespaceRoot(folder));
      folder=roots.shift()??'';
      while(folder&&roots.some(root=>root!==folder&&!root.startsWith(`${folder}/`)))folder=pathParent(folder);
    }
    if(!snapshot.loading&&!snapshot.directoryOnly&&!(state.flat&&(query||matchedKeys))&&folder&&!scopeTree.byPath.has(folder)&&scopeTree.root.count>0){
      while(folder&&!scopeTree.byPath.has(folder))folder=pathParent(folder);
    }
    const suffixes=new Map<string,number>();
    for(const entry of scoped){
      if(entry.directory||(state.flat||!allFolders&&!query)&&folder&&!entry.key.startsWith(`${folder}/`))continue;
      const suffix=suffixOf(entry.key);
      if(suffix)suffixes.set(suffix,(suffixes.get(suffix)??0)+1);
    }
    const exact=state.kind?.startsWith('ext:'),suffix=exact?state.kind?.slice(4):undefined;
    const kind=!matchedKeys&&suffix&&!suffixes.has(suffix)?'':state.kind??'';
    const entries=scoped.filter(entry=>entry.directory||!kind||(exact?suffixOf(entry.key)===suffix:entry.kind===kind));
    const directories=DirectoryControls.index(entries,entry=>entry.directory?entry.key:pathParent(entry.key),entry=>entry.directory?0:1);
    const shown=entries.filter(entry=>!entry.directory&&(state.flat?
      !folder||entry.key.startsWith(folder+'/'):allFolders||snapshot.directoryOnly||query||pathParent(entry.key)===folder));
    return {folder,query,directories,shown,kind,suffixes:[...suffixes].sort(([left],[right])=>left.localeCompare(right)),count:snapshot.directoryOnly||state.flat?shown.length:directories.root.count};
  }

  export function create(host:HTMLElement,state:State,options:Options){
    state.viewMode=normalizeViewMode(state.viewMode);
    state.imageSize=normalizeImageSize(state.imageSize);
    const labelText=(key:string,fallback:string,values?:Record<string,string|number>)=>{
      const resolved=options.label(key,values);
      return !resolved||resolved===key?fallback:resolved;
    };
    const root=document.createElement('section');root.className='resource-browser';
    const controls=document.createElement('div');controls.className='rb-controls';
    const breadcrumbRow=document.createElement('div');breadcrumbRow.className='rb-breadcrumbs';
    const breadcrumbs=PathBreadcrumb.mount(breadcrumbRow,navigate);
    const pathActions=document.createElement('div');pathActions.className='rb-path-actions';
    const reveal=document.createElement('button'),separate=document.createElement('button');
    reveal.type=separate.type='button';
    reveal.className='rb-show-path icon-btn sm';
    separate.className='rb-open-tab icon-btn sm';
    reveal.innerHTML=options.icon('logs');
    separate.innerHTML=options.icon('external');
    reveal.setAttribute('aria-expanded','false');
    pathActions.append(reveal);
    if(options.newTab)pathActions.append(separate);
    breadcrumbRow.append(pathActions);
    const fullPath=document.createElement('output');fullPath.className='rb-path';fullPath.hidden=true;
    const pathValue=document.createElement('span'),pathSource=document.createElement('small');
    pathValue.className='rb-path-value';
    pathSource.className='rb-path-source';
    fullPath.append(pathValue,pathSource);
    reveal.onclick=()=>{
      fullPath.hidden=!fullPath.hidden;
      reveal.setAttribute('aria-expanded',String(!fullPath.hidden));
    };
    separate.onclick=()=>options.newTab?.(state.folder??'');
    const search=document.createElement('input');search.type='search';search.className='rb-search';
    const namespace=document.createElement('select'),kind=document.createElement('select'),overlay=document.createElement('select');
    namespace.className='rb-namespace';kind.className='rb-kind';overlay.className='rb-overlay';
    const count=document.createElement('span');count.className='count-pill rb-count';
    const viewBar=document.createElement('div');viewBar.className='rb-view-bar';
    const viewSwitcher=document.createElement('div');viewSwitcher.className='rb-view-switcher';viewSwitcher.setAttribute('role','group');
    const viewButtons=new Map<ViewMode,HTMLButtonElement>();
    const viewModes:ViewMode[]=['icon','list','image'];
    for(const mode of viewModes){
      const toggle=document.createElement('button');
      toggle.type='button';toggle.className='rb-view-btn';toggle.dataset.rbView=mode;
      toggle.innerHTML=viewIcons[mode];
      viewButtons.set(mode,toggle);
      viewSwitcher.append(toggle);
    }
    const sizeControl=document.createElement('label');sizeControl.className='rb-size-control';
    const sizeLabel=document.createElement('span');sizeLabel.className='rb-size-label';
    const sizeSlider=document.createElement('input');
    sizeSlider.type='range';sizeSlider.className='rb-size-slider';sizeSlider.min='64';sizeSlider.max='200';sizeSlider.step='4';
    const sizeValue=document.createElement('span');sizeValue.className='rb-size-value';
    sizeControl.append(sizeLabel,sizeSlider,sizeValue);
    const flat=document.createElement('button');
    flat.type='button';flat.className='btn-sm rb-flat';
    viewBar.append(flat,viewSwitcher,sizeControl);
    controls.append(search,namespace,kind,overlay,count,viewBar);
    const searchMode=document.createElement('select');
    if(options.graph){ResourceRelations.modes(searchMode);searchMode.value=state.searchMode??'default';search.after(searchMode);}
    window.uiDropdown.enhanceAll(controls);
    const body=document.createElement('div');body.className='rb-body';
    const tree=document.createElement('nav');tree.className='rb-tree';tree.id=`rb-tree-${++treeSequence}`;
    const separator=document.createElement('div');separator.className='rb-tree-resizer';
    const pane=document.createElement('div');pane.className='rb-pane';
    const cards=document.createElement('div');cards.className='rb-cards';
    pane.oncontextmenu=event=>{
      if(event.defaultPrevented||(event.target as HTMLElement).closest('button'))return;
      event.preventDefault();options.directoryMenu?.(event,state.folder??'');
    };
    const more=document.createElement('button');more.type='button';more.className='btn-sm rb-more';
    const warning=document.createElement('p');warning.className='rb-source-warning';warning.setAttribute('role','status');warning.hidden=true;
    pane.append(cards,more);body.append(tree,separator,pane);root.append(controls,breadcrumbRow,fullPath,warning,body);host.append(root);
    const graphHost=document.createElement('section');graphHost.className='rb-graph-results';graphHost.hidden=true;
    pane.prepend(graphHost);
    let matchedKeys:Set<string>|undefined,searchFailed=false;
    const graph=options.graph&&ResourceRelations.results(graphHost,options.graph,false,(matches,query,browserKeys)=>{
      searchFailed=false;
      if(browserKeys)matchedKeys=new Set(browserKeys);
      else{
        const listing=filteredListing(snapshot,{...state,query:''},false,true);
        const available=new Set(listing.shown.map(entry=>entry.key));
        matchedKeys=new Set(matches.flatMap(({node})=>node.key&&node.id===`resource:${node.key}`&&available.has(node.key)?[node.key]:[]));
      }
      paint();
      return ({node})=>query.mode!=='default'&&
        (!node.key||node.id!==`resource:${node.key}`||!matchedKeys?.has(node.key));
    },phase=>{
      if(phase==='loading'&&!matchedKeys&&!searchFailed)return;
      searchFailed=phase==='error';
      matchedKeys=searchFailed?new Set():undefined;
      paint();
    });
    let graphTimer=0,graphActive=false;
    function refreshGraph(){
      if(!graph)return;
      clearTimeout(graphTimer);graph.cancel();
      const mode=state.searchMode??'default';
      const query=state.query?.trim()??'';
      const active=(!!query||mode!=='default')&&!snapshot.loading&&snapshot.entries.length>0;
      graphHost.hidden=true;
      if(matchedKeys||searchFailed||graphActive!==active){
        matchedKeys=undefined;searchFailed=false;paint();
      }
      graphActive=active;
      if(!active)return;
      graphTimer=window.setTimeout(()=>{
        const browserKeys=mode==='default'?filteredListing(snapshot,{...state,query:''},false,true).shown.map(entry=>entry.key):undefined;
        graphHost.hidden=false;
        void graph.render({mode,query,filters:browserKeys?{browserKeys,scope:options.graphScope}:
          {namespace:state.namespace,overlay:state.overlay,browserKind:state.kind,scope:options.graphScope}});
      },140);
    }
    const treeResize=ResizeHandle.width(separator,body,{
      label:options.label('resource.resizeTreeHint'),controls:tree.id,preferred:state.treeWidth,
      initial:available=>Math.max(156,Math.min(234,Math.round(available*.29))),minimum:88,maximum:460,reserve:148,
      apply:width=>body.style.setProperty('--rb-tree-width',`${width}px`),
      save:width=>{if(width===undefined)delete state.treeWidth;else state.treeWidth=width;options.change?.();}
    });
    let snapshot:Snapshot={entries:[],rootPath:''},frame=0,paintedState='',paintedNamespace:string|undefined;
    const expanded=new Set(state.expanded??['assets','assets/minecraft']);
    const displayState=()=>JSON.stringify([state.folder,state.query,state.kind,state.namespace,state.overlay,state.limit,state.expanded,state.flat,normalizeViewMode(state.viewMode)]);
    const hoverCard=document.createElement('div');hoverCard.className='rb-hover-preview';hoverCard.hidden=true;hoverCard.setAttribute('aria-hidden','true');
    const hoverStage=document.createElement('div');hoverStage.className='rb-hover-stage';
    const hoverInfo=document.createElement('div');hoverInfo.className='rb-hover-info';
    const hoverName=document.createElement('strong');hoverName.className='rb-hover-name';
    const hoverPath=document.createElement('small');hoverPath.className='rb-hover-path';
    const hoverMeta=document.createElement('span');hoverMeta.className='rb-hover-meta';
    hoverInfo.append(hoverName,hoverPath,hoverMeta);
    hoverCard.append(hoverStage,hoverInfo);
    let hoverToken=0;
    function hideHover(){
      hoverToken++;
      hoverCard.hidden=true;
    }
    function positionHover(clientX:number,clientY:number){
      if(!hoverCard.isConnected)document.body.append(hoverCard);
      hoverCard.hidden=false;
      const margin=12,offset=16;
      const width=hoverCard.offsetWidth||204,height=hoverCard.offsetHeight||220;
      let left=clientX+offset,top=clientY+offset;
      if(left+width+margin>window.innerWidth)left=clientX-width-offset;
      if(top+height+margin>window.innerHeight)top=clientY-height-offset;
      left=Math.max(margin,Math.min(left,Math.max(margin,window.innerWidth-width-margin)));
      top=Math.max(margin,Math.min(top,Math.max(margin,window.innerHeight-height-margin)));
      hoverCard.style.left=`${Math.round(left)}px`;
      hoverCard.style.top=`${Math.round(top)}px`;
    }
    function anchorForFocus(target:HTMLElement):[number,number]{
      const rect=target.getBoundingClientRect();
      return [rect.right,rect.top];
    }
    function showHoverFolder(name:string,path:string,folderCount:number,svg:string,clientX:number,clientY:number){
      if(normalizeViewMode(state.viewMode)!=='icon')return;
      hoverToken++;
      hoverStage.className='rb-hover-stage is-folder';
      const vec=document.createElement('span');vec.className='rb-hover-vec is-folder';vec.innerHTML=svg;
      hoverStage.replaceChildren(vec);
      hoverName.textContent=name;
      hoverPath.textContent=path||'/';
      hoverMeta.textContent=options.label('resource.itemCount',{count:folderCount});
      positionHover(clientX,clientY);
    }
    function showHoverEntry(entry:Entry,iconName:string,clientX:number,clientY:number){
      if(normalizeViewMode(state.viewMode)!=='icon')return;
      const token=++hoverToken;
      hoverName.textContent=pathName(entry.key);
      hoverPath.textContent=entry.key;
      const ext=suffixOf(entry.key).toUpperCase();
      const kindLabel=ext||options.label(`resource.kind.${entry.kind}`);
      const metadata=[kindLabel,entry.overlay].filter(Boolean).join(' · ');
      const setMeta=(text:string)=>{
        hoverMeta.textContent=text;
        const badge=options.badge?.(entry.key);
        if(badge)hoverMeta.append(badge);
      };
      setMeta(metadata);
      if(entry.kind==='texture'){
        hoverStage.className='rb-hover-stage is-tex';
        const img=document.createElement('img');img.alt='';img.draggable=false;
        img.onload=()=>{
          if(token===hoverToken&&img.naturalWidth){
            setMeta(`${img.naturalWidth} × ${img.naturalHeight} · ${metadata}`);
          }
        };
        hoverStage.replaceChildren(img);
        const cached=options.cached?.(entry.key);
        if(cached)img.src=cached;
        else void options.thumbnail(entry.key).then(url=>{if(token===hoverToken&&url)img.src=url;}).catch(()=>{});
      }else{
        hoverStage.className='rb-hover-stage';
        const vec=document.createElement('span');vec.className='rb-hover-vec res-card-vec';vec.dataset.ico=iconName;
        vec.innerHTML=options.icon(iconName)||options.icon('fileText');
        hoverStage.replaceChildren(vec);
      }
      positionHover(clientX,clientY);
    }
    function syncViewControls(){
      flat.hidden=!!snapshot.directoryOnly;
      flat.textContent=options.label('resource.flat');
      flat.title=options.label('resource.flatHint');
      flat.setAttribute('aria-pressed',String(!!state.flat));
      const viewMode=normalizeViewMode(state.viewMode);
      const imageSize=normalizeImageSize(state.imageSize);
      state.viewMode=viewMode;
      state.imageSize=imageSize;
      cards.dataset.viewMode=viewMode;
      cards.style.setProperty('--rb-item-size',`${imageSize}px`);
      const labels:Record<ViewMode,string>={
        icon:labelText('rb.view.icon','图标'),
        list:labelText('rb.view.list','列表'),
        image:labelText('rb.view.image','图片')
      };
      for(const mode of viewModes){
        const btn=viewButtons.get(mode)!;
        btn.title=labels[mode];
        btn.setAttribute('aria-label',labels[mode]);
        btn.setAttribute('aria-pressed',String(mode===viewMode));
        btn.classList.toggle('active',mode===viewMode);
      }
      const sizeText=labelText('rb.view.size','尺寸');
      sizeLabel.textContent=sizeText;
      sizeSlider.setAttribute('aria-label',sizeText);
      sizeSlider.value=String(imageSize);
      sizeValue.textContent=`${imageSize}px`;
      sizeControl.hidden=viewMode!=='image';
    }
    let pendingImages=new WeakMap<Element,string>();
    const images=new IntersectionObserver(entries=>{
      for(const {isIntersecting,target} of entries){
        if(!isIntersecting)continue;
        images.unobserve(target);
        const key=pendingImages.get(target);
        if(key)void options.thumbnail(key).then(url=>{if(url&&target.isConnected)(target as HTMLImageElement).src=url;}).catch(()=>{});
      }
    },{root:pane,rootMargin:'160px'});
    const moreObserver=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)&&!more.hidden)more.click();
    },{root:pane,rootMargin:'100px'});
    moreObserver.observe(more);
    const button=(label:string,action:()=>void,className='btn-sm')=>{
      const item=document.createElement('button');item.type='button';item.className=className;item.textContent=label;item.onclick=action;return item;
    };
    function save(){
      state.expanded=[...expanded];
      options.change?.();
    }
    function navigate(folder:string){
      if(state.folder!==folder&&!state.flat)state.query='';
      state.folder=folder;state.scroll=0;state.limit=batchSize;
      DirectoryControls.expandPath(folder,expanded);
      save();options.navigate(folder);paint();refreshGraph();
    }
    function choose(entry:Entry){
      if(entry.directory){navigate(entry.key);return;}
      state.selected=entry.key;
      syncSelection();save();options.select(entry);
    }
    function syncSelection(){
      for(const card of Array.from(cards.querySelectorAll<HTMLElement>('[data-resource-key]'))){
        const selected=card.dataset.resourceKey===state.selected;
        card.classList.toggle('active',selected);card.setAttribute('aria-pressed',String(selected));
      }
    }
    function selectOptions(select:HTMLSelectElement,values:[string,string][],value:string){
      select.replaceChildren(...values.map(([id,label])=>new Option(label,id)));
      select.value=value;
      window.uiDropdown?.sync(select);
    }
    function paint(){
      hideHover();
      syncViewControls();
      treeResize.label(options.label('resource.resizeTreeHint'));
      const focused=document.activeElement instanceof HTMLElement&&root.contains(document.activeElement)?document.activeElement:null;
      const focusKey=focused?.dataset.resourceKey,focusFolder=focused?.dataset.folderTarget,focusDirectory=focused?.dataset.directory;
      const namespaces=[...new Set([...(snapshot.namespaces??[]),...snapshot.entries.map(namespaceOf).filter(Boolean)])].sort();
      const overlays=[...new Set([...(snapshot.overlays??[]),...snapshot.entries.map(entry=>entry.overlay).filter((value):value is string=>!!value)])].sort();
      if(!snapshot.loading){
        if(state.namespace&&!namespaces.includes(state.namespace))state.namespace='';
        if(state.overlay&&state.overlay!=='__main__'&&!overlays.includes(state.overlay))state.overlay='';
      }
      const indexed=!!graph&&!!snapshot.entries.length&&(!!state.query?.trim()||(state.searchMode??'default')!=='default');
      const waiting=indexed&&!matchedKeys&&!searchFailed;
      const listing=filteredListing(snapshot,indexed?{...state,query:''}:state,state.namespace!==paintedNamespace,indexed);
      const {query,directories,shown,count:total}=indexed&&(matchedKeys||searchFailed)?
        filteredListing(snapshot,{...state,folder:listing.folder},false,true,matchedKeys):listing;
      const {folder,kind:activeKind,suffixes}=listing;
      if(!snapshot.loading&&activeKind!==(state.kind??'')){state.kind=activeKind;state.limit=batchSize;save();}
      if(!snapshot.loading&&folder!==(state.folder??'')){
        state.folder=folder;state.scroll=0;state.limit=batchSize;
        DirectoryControls.expandPath(folder,expanded);
        save();
      }
      search.placeholder=options.label('resource.pathFilter');
      search.setAttribute('aria-label',search.placeholder);
      if(search.value!==(state.query??''))search.value=state.query??'';
      namespace.setAttribute('aria-label',options.label('resource.namespace'));
      kind.setAttribute('aria-label',options.label('resource.fileType'));
      overlay.setAttribute('aria-label',options.label('packInfo.overlaysTitle'));
      selectOptions(namespace,[['',options.label('resource.allNamespaces')],...namespaces.map(value=>[value,value] as [string,string])],state.namespace??'');
      selectOptions(kind,[['',options.label('resource.all')],...kinds.map(value=>[value,options.label(`resource.kind.${value}`)] as [string,string]),
        ...suffixes.map(([extension,count])=>[`ext:${extension}`,`${extension} (${count})`] as [string,string])],activeKind);
      selectOptions(overlay,[['',options.label('packInfo.allLayers')],['__main__',options.label('packInfo.mainLayer')],...overlays.map(value=>[value,value] as [string,string])],state.overlay??'');
      namespace.hidden=!namespaces.length;overlay.hidden=!overlays.length;
      if(namespace.parentElement?.classList.contains('c-select'))namespace.parentElement.hidden=!namespaces.length;
      if(overlay.parentElement?.classList.contains('c-select'))overlay.parentElement.hidden=!overlays.length;
      const separator=snapshot.rootPath.includes('\\')?'\\':'/';
      const pathTitle=(relative:string)=>{
        if(!snapshot.directoryOnly)return `/${relative}`;
        if(!snapshot.rootPath||!relative)return snapshot.rootPath||relative;
        return snapshot.rootPath+(snapshot.rootPath.endsWith(separator)?'':separator)+relative.replaceAll('/',separator);
      };
      const source=snapshot.pathSource??(snapshot.directoryOnly?options.label('resource.browserLocalSource'):'');
      const tooltip=(relative:string)=>[source,pathTitle(relative)].filter(Boolean).join(' · ');
      const segments=[{key:'',label:options.label('resource.browserRoot'),title:tooltip('')}];
      let trail='';
      for(const part of folder.split('/').filter(Boolean)){
        trail=trail?`${trail}/${part}`:part;
        segments.push({key:trail,label:part,title:tooltip(trail)});
      }
      breadcrumbs.update(segments,options.label('nav.breadcrumbs'),options.label('nav.breadcrumbOverflow'));
      pathValue.textContent=pathTitle(folder);
      pathSource.textContent=source;
      pathSource.hidden=!source;
      fullPath.title=tooltip(folder);
      reveal.title=options.label('resource.browserFullPath');
      separate.title=options.label('resource.browserDirectoryTab');
      reveal.setAttribute('aria-label',reveal.title);
      separate.setAttribute('aria-label',separate.title);
      tree.setAttribute('aria-label',options.label('resource.directoryTree'));
      const rootDirectory=DirectoryControls.item('',options.label('resource.root'),directories.root.count,folder,navigate);
      rootDirectory.oncontextmenu=event=>{event.preventDefault();options.directoryMenu?.(event,'');};
      tree.replaceChildren(rootDirectory,DirectoryControls.tree(directories.root.children,{
        selected:folder,expanded,choose:navigate,changed:save,
        toggleLabel:open=>options.label(open?'resource.collapse':'resource.expand'),menu:options.directoryMenu
      }));
      tree.scrollTop=state.treeScroll??0;
      images.disconnect();pendingImages=new WeakMap();cards.replaceChildren();
      if(!state.flat&&!query&&!indexed){
        for(const directory of directories.byPath.get(folder)?.children??[]){
          const icon=options.icon(overlays.includes(directory.path)?'folderOverlay':'folder');
          const item=DirectoryControls.folderCard(directory.path,directory.name,icon,navigate,directory.count);
          item.oncontextmenu=event=>{event.preventDefault();options.directoryMenu?.(event,directory.path);};
          item.onpointerenter=event=>showHoverFolder(directory.name,directory.path,directory.count,icon,event.clientX,event.clientY);
          item.onpointermove=event=>{if(!hoverCard.hidden)positionHover(event.clientX,event.clientY);};
          item.onpointerleave=hideHover;
          item.onfocus=()=>{const [x,y]=anchorForFocus(item);showHoverFolder(directory.name,directory.path,directory.count,icon,x,y);};
          item.onblur=hideHover;
          cards.append(item);
        }
      }
      for(const entry of waiting?[]:shown.slice(0,state.limit??batchSize)){
        const card=button('',()=>choose(entry),'generic-resource-card rb-item rb-item-file');
        card.dataset.resourceKey=entry.key;card.title=entry.key;
        card.ondblclick=()=>options.open(entry);
        card.oncontextmenu=event=>{event.preventDefault();choose(entry);options.menu?.(event,entry);};
        const iconName=iconForEntry(entry);
        card.onpointerenter=event=>showHoverEntry(entry,iconName,event.clientX,event.clientY);
        card.onpointermove=event=>{if(!hoverCard.hidden)positionHover(event.clientX,event.clientY);};
        card.onpointerleave=hideHover;
        card.onfocus=()=>{const [x,y]=anchorForFocus(card);showHoverEntry(entry,iconName,x,y);};
        card.onblur=hideHover;
        const stage=document.createElement('div');stage.className=`res-card-stage rb-item-stage${entry.kind==='texture'?' is-tex':''}`;
        if(entry.kind==='texture'){
          const image=document.createElement('img');image.alt='';image.draggable=false;
          const cached=options.cached?.(entry.key);
          if(cached)image.src=cached;
          else{pendingImages.set(image,entry.key);images.observe(image);}
          stage.append(image);
        }else{
          const icon=document.createElement('span');icon.className='res-card-vec';
          icon.dataset.ico=iconName;icon.setAttribute('aria-hidden','true');
          icon.innerHTML=options.icon(iconName)||options.icon('fileText');stage.append(icon);
        }
        const ext=suffixOf(entry.key);
        const tag=document.createElement('span');tag.className='res-card-kind-tag';tag.textContent=ext?ext.slice(1).toUpperCase():options.label(`resource.kind.${entry.kind}`);stage.append(tag);
        if(entry.overlay){const label=document.createElement('span');label.className='res-card-overlay-tag';label.textContent=entry.overlay;stage.append(label);}
        const meta=document.createElement('div');meta.className='res-card-meta rb-item-meta';
        const name=document.createElement('strong');name.className='res-card-name';name.textContent=pathName(entry.key);
        meta.append(name);
        const badge=options.badge?.(entry.key);if(badge)meta.append(badge);
        const tail=document.createElement('small');tail.className='rb-item-tail';
        tail.textContent=entry.overlay||(ext||options.label(`resource.kind.${entry.kind}`));
        card.append(stage,meta,tail);cards.append(card);
      }
      syncSelection();
      warning.textContent=snapshot.message??'';warning.hidden=!snapshot.message;
      if(!snapshot.loading&&!waiting&&!searchFailed&&!cards.childElementCount){
        const hasFilter=Boolean((state.query??'').trim()||state.namespace||state.kind||state.overlay);
        if(snapshot.emptyState){
          const box=document.createElement('div');box.className='rb-empty rb-empty-box';
          const textNode=document.createElement('p');textNode.className='rb-empty-text';textNode.textContent=snapshot.emptyState.message;
          box.append(textNode);
          if(snapshot.emptyState.actionLabel&&snapshot.emptyState.action){
            box.append(button(snapshot.emptyState.actionLabel,snapshot.emptyState.action,'btn-sm primary'));
          }
          cards.append(box);
        }else if(snapshot.entries.length>0&&hasFilter){
          const box=document.createElement('div');box.className='rb-empty rb-empty-box';
          const textNode=document.createElement('p');textNode.className='rb-empty-text';
          textNode.textContent=labelText('rb.empty.filterEmpty','当前筛选条件下无匹配资源');
          box.append(textNode,button(labelText('rb.empty.clearFilter','清除筛选'),()=>{
            state.query='';state.namespace='';state.kind='';state.overlay='';state.scroll=0;state.limit=batchSize;
            save();paint();refreshGraph();
          },'btn-sm'));
          cards.append(box);
        }else if(!snapshot.message&&snapshot.available===false){
          const status=document.createElement('p');status.className='rb-empty';status.textContent=options.label('resource.requireVanillaJar');cards.append(status);
        }
      }
      count.textContent=waiting?options.label('graph.loading'):options.label('resource.itemCount',{count:total});
      more.hidden=waiting||shown.length<=(state.limit??batchSize);more.textContent=options.label('resource.browserMore');
      pane.scrollTop=state.scroll??0;
      paintedState=displayState();
      paintedNamespace=state.namespace;
      if(focused&&!focused.isConnected){
        const replacement=focusKey?Array.from(cards.querySelectorAll<HTMLElement>('[data-resource-key]')).find(node=>node.dataset.resourceKey===focusKey):
          focusFolder?Array.from(cards.querySelectorAll<HTMLElement>('[data-folder-target]')).find(node=>node.dataset.folderTarget===focusFolder):
          focusDirectory?Array.from(tree.querySelectorAll<HTMLElement>('[data-directory]')).find(node=>node.dataset.directory===focusDirectory):null;
        replacement?.focus({preventScroll:true});
      }
    }
    const filter=(key:'query'|'namespace'|'kind'|'overlay',value:string)=>{
      state[key]=value;state.scroll=0;state.limit=batchSize;save();paint();refreshGraph();
    };
    searchMode.onchange=()=>{state.searchMode=searchMode.value as ResourceRelations.Mode;state.limit=batchSize;state.scroll=0;save();refreshGraph();};
    search.oninput=()=>filter('query',search.value);
    namespace.onchange=()=>filter('namespace',namespace.value);
    kind.onchange=()=>filter('kind',kind.value);
    overlay.onchange=()=>filter('overlay',overlay.value);
    flat.onclick=()=>{
      state.flat=!state.flat;state.scroll=0;state.limit=batchSize;
      save();paint();refreshGraph();
    };
    for(const mode of viewModes){
      viewButtons.get(mode)!.onclick=()=>{
        if(state.viewMode===mode)return;
        state.viewMode=mode;
        hideHover();
        syncViewControls();
        save();
        paint();
      };
    }
    sizeSlider.oninput=()=>{
      const size=normalizeImageSize(sizeSlider.value);
      state.imageSize=size;
      sizeValue.textContent=`${size}px`;
      cards.style.setProperty('--rb-item-size',`${size}px`);
    };
    sizeSlider.onchange=()=>save();
    cards.onpointerleave=hideHover;
    more.onclick=()=>{state.limit=(state.limit??batchSize)+batchSize;save();paint();};
    pane.onscroll=()=>{hideHover();state.scroll=pane.scrollTop;cancelAnimationFrame(frame);frame=requestAnimationFrame(save);};
    tree.onscroll=()=>{state.treeScroll=tree.scrollTop;cancelAnimationFrame(frame);frame=requestAnimationFrame(save);};
    const onOverlayDismiss=()=>hideHover();
    const onLocaleChange=()=>{
      ResourceRelations.modes(searchMode);searchMode.value=state.searchMode??'default';refreshGraph();
    };
    if(graph)window.addEventListener('localechange',onLocaleChange);
    window.addEventListener('blur',onOverlayDismiss);
    window.addEventListener('workbench:close-overlays',onOverlayDismiss);
    syncViewControls();
    return {update(next:Snapshot){
      const equivalent=next.revision!==undefined&&next.revision===snapshot.revision;
      snapshot=next;
      if(!equivalent||paintedState!==displayState()){paint();refreshGraph();}
      else syncSelection();
    },navigate,select:syncSelection,refreshGraph,dispose(){
      clearTimeout(graphTimer);graph?.cancel();window.removeEventListener('localechange',onLocaleChange);
      window.removeEventListener('blur',onOverlayDismiss);
      window.removeEventListener('workbench:close-overlays',onOverlayDismiss);
      hideHover();hoverCard.remove();
      cancelAnimationFrame(frame);images.disconnect();moreObserver.disconnect();treeResize.dispose();breadcrumbs.dispose();
      for(const select of [namespace,kind,overlay,...(graph?[searchMode]:[])])window.uiDropdown.dispose(select);
      root.remove();
    }};
  }
}

namespace ResourceRelations {
  export type Mode='default'|'auto'|'custom';
  export type Candidate={id:string;path:string;revision?:string;origin?:string;selectedRoot?:string;ref?:ModelArchiveSourceRef};
  export type Node={id:string;key?:string;name:string;kind:string;familyId?:string;missing:boolean;drawn:boolean;repair:boolean;noted:boolean;
    aliases?:string[];candidates?:Candidate[];source?:Candidate};
  type Edge={id:string;from:string;to:string;kind:string;declaration:string;hit:Candidate|null;missing:boolean;candidates:Candidate[];
    context?:{partId?:string;boneId?:string;faceId?:string;slotId?:string;uv?:number[]}};
  type Match={node:Node;path:string[];reasons:{kind:string;pluginId?:string;ruleId?:string}[]};
  export type Result={matches:Match[];endpoints:Node[];browserKeys?:string[];
    edges:Edge[];total:number;nextCursor:string|null;stale:boolean;degraded:boolean;diagnostics:{file?:string;message?:string;error?:string}[]};
  export type Filters={namespace?:string;overlay?:string;browserKind?:string;scope?:string;browserKeys?:string[];drawn?:boolean;repair?:boolean;noted?:boolean;missing?:boolean};
  export type Query={mode?:Mode;query?:string;pluginId?:string;nodeId?:string;depth?:number;direction?:'out'|'in'|'both';filters?:Filters;cursor?:string|null};
  export type Options={load:(query:Query)=>Promise<Result>;plugins:()=>Promise<{id:string;name:string;enabled:boolean;contributes?:{search?:string[]}}[]>;
    readOnly?:()=>boolean;action:(action:'details'|'canvas'|'notes'|'relations',node:Node,filters?:Filters)=>void};
  const button=(key:string,run:()=>void)=>{
    const control=document.createElement('button');
    control.type='button';control.className='btn-sm';control.textContent=t(key);control.onclick=run;
    return control;
  };
  export function modes(select:HTMLSelectElement){
    select.replaceChildren(...(['default','auto','custom'] as const).map(mode=>new Option(t(`graph.mode.${mode}`),mode)));
    select.setAttribute('aria-label',t('graph.searchMode'));
  }
  function graphCanvas(host:HTMLElement,select:(id:string)=>void){
    const svgElement=<Tag extends keyof SVGElementTagNameMap>(tag:Tag)=>document.createElementNS('http://www.w3.org/2000/svg',tag);
    const svg=svgElement('svg'),world=svgElement('g');
    svg.classList.add('relation-svg');
    svg.setAttribute('tabindex','0');svg.setAttribute('role','group');
    const defs=svgElement('defs'),arrow=svgElement('marker'),arrowHead=svgElement('path');
    arrow.id='resource-relation-arrow';
    arrow.setAttribute('viewBox','0 0 8 8');arrow.setAttribute('markerWidth','6');arrow.setAttribute('markerHeight','6');
    arrow.setAttribute('refX','7');arrow.setAttribute('refY','4');arrow.setAttribute('orient','auto');
    arrowHead.setAttribute('d','M0 0 8 4 0 8z');
    arrow.append(arrowHead);defs.append(arrow);svg.append(defs,world);
    const tools=document.createElement('div');tools.className='resource-relation-actions';
    const fitButton=button('graph.fit',fit),zoomIn=button('graph.zoomIn',()=>zoom(1.25)),zoomOut=button('graph.zoomOut',()=>zoom(.8));
    tools.append(fitButton,zoomIn,zoomOut);host.append(tools,svg);
    let scale=1,x=0,y=0,width=0,height=0,active='';
    let drag:{id:number;x:number;y:number}|undefined;
    const nodes=new Map<string,SVGGElement>();
    const transform=()=>world.setAttribute('transform',`translate(${x} ${y}) scale(${scale})`);
    function fit(){
      if(!width)return;
      scale=Math.min(1,Math.max(.01,Math.min((svg.clientWidth-24)/width,(svg.clientHeight-24)/height)));
      x=(svg.clientWidth-width*scale)/2;y=(svg.clientHeight-height*scale)/2;transform();
    }
    function zoom(factor:number,anchorX=svg.clientWidth/2,anchorY=svg.clientHeight/2){
      const next=Math.min(4,Math.max(.01,scale*factor));
      x=anchorX-(anchorX-x)*next/scale;y=anchorY-(anchorY-y)*next/scale;scale=next;transform();
    }
    svg.addEventListener('wheel',event=>{
      event.preventDefault();const bounds=svg.getBoundingClientRect();
      zoom(event.deltaY<0?1.15:1/1.15,event.clientX-bounds.left,event.clientY-bounds.top);
    },{passive:false});
    svg.onpointerdown=event=>{
      if(event.button!==0||(event.target as Element).closest('[data-node-id]'))return;
      drag={id:event.pointerId,x:event.clientX,y:event.clientY};svg.setPointerCapture(event.pointerId);
    };
    svg.onpointermove=event=>{
      if(drag?.id!==event.pointerId)return;
      x+=event.clientX-drag.x;y+=event.clientY-drag.y;drag.x=event.clientX;drag.y=event.clientY;transform();
    };
    svg.onlostpointercapture=()=>{drag=undefined;};
    svg.onkeydown=event=>{
      const offset:Record<string,[number,number]>={ArrowLeft:[40,0],ArrowRight:[-40,0],ArrowUp:[0,40],ArrowDown:[0,-40]};
      if(event.key==='+'||event.key==='=')zoom(1.25);
      else if(event.key==='-')zoom(.8);
      else if(event.key==='0')fit();
      else if(offset[event.key]){x+=offset[event.key][0];y+=offset[event.key][1];transform();}
      else return;
      event.preventDefault();
    };
    function highlight(id:string){
      nodes.get(active)?.setAttribute('aria-pressed','false');
      active=id;nodes.get(active)?.setAttribute('aria-pressed','true');
    }
    function reveal(group:SVGGElement){
      const rect=group.getBoundingClientRect(),bounds=svg.getBoundingClientRect();
      if(rect.left<bounds.left||rect.right>bounds.right)x+=(bounds.left+bounds.right-rect.left-rect.right)/2;
      if(rect.top<bounds.top||rect.bottom>bounds.bottom)y+=(bounds.top+bounds.bottom-rect.top-rect.bottom)/2;
      transform();
    }
    return {highlight,draw(data:Map<string,Node>,edges:Map<string,Edge>,reset:boolean){
      svg.setAttribute('aria-label',t('graph.canvasLabel'));
      fitButton.textContent=t('graph.fit');zoomIn.textContent=t('graph.zoomIn');zoomOut.textContent=t('graph.zoomOut');
      const focused=document.activeElement?.getAttribute('data-node-id');
      world.replaceChildren();nodes.clear();
      const columns=6,positions=new Map(Array.from(data.keys(),(id,index)=>[id,{x:12+index%columns*184,y:12+Math.floor(index/columns)*76}] as const));
      width=data.size?Math.min(columns,data.size)*184:0;height=Math.ceil(data.size/columns)*76;
      for(const edge of edges.values()){
        const from=positions.get(edge.from),to=positions.get(edge.to);
        if(!from||!to)continue;
        const line=svgElement('path'),label=svgElement('title');
        label.textContent=`${t(`graph.edge.${edge.kind}`)} · ${edge.declaration}`;
        const startX=from.x+81,startY=from.y+23,endX=to.x+81,endY=to.y+23;
        const dx=endX-startX,dy=endY-startY;
        const inset=edge.from===edge.to?0:Math.min(81/Math.abs(dx),23/Math.abs(dy));
        line.setAttribute('d',edge.from===edge.to?
          `M${startX+81} ${startY-12} c45 -24 45 48 0 24`:
          `M${startX+dx*inset} ${startY+dy*inset} L${endX-dx*inset} ${endY-dy*inset}`);
        line.setAttribute('marker-end','url(#resource-relation-arrow)');
        line.classList.add('relation-edge');line.classList.toggle('missing',edge.missing);
        line.append(label);world.append(line);
      }
      for(const [id,node] of data){
        const position=positions.get(id)!;
        const group=svgElement('g'),box=svgElement('rect'),label=svgElement('text'),title=svgElement('title');
        group.setAttribute('transform',`translate(${position.x} ${position.y})`);
        group.setAttribute('data-node-id',id);
        group.setAttribute('tabindex','0');group.setAttribute('role','button');group.setAttribute('aria-label',node.name);
        group.setAttribute('aria-pressed',String(id===active));group.classList.toggle('missing',node.missing);
        box.setAttribute('width','162');box.setAttribute('height','46');box.setAttribute('rx','7');
        label.setAttribute('x','9');label.setAttribute('y','27');label.textContent=Array.from(node.name).slice(0,19).join('')+(Array.from(node.name).length>19?'…':'');
        title.textContent=node.name;group.append(box,label,title);
        group.onclick=()=>{group.focus();select(id);};
        group.onfocus=()=>reveal(group);
        group.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();select(id);}};
        world.append(group);nodes.set(id,group);
      }
      if(reset)fit();
      if(focused)nodes.get(focused)?.focus();
    }};
  }
  export function results(host:HTMLElement,options:Options,visual=false,showMatches?:(matches:Match[],query:Query,browserKeys?:string[])=>(match:Match)=>boolean,onState?:(state:'loading'|'error')=>void){
    let token=0,current:Query={},cursor:string|null=null;
    const matches=new Map<string,Match>(),edges=new Map<string,Edge>();
    const canvasNodes=new Map<string,Node>();
    let activeId='';
    let appliedFilters:Filters|undefined;
    const controls=document.createElement('div');controls.className='resource-relation-filters';
    const plugin=document.createElement('select');plugin.hidden=true;
    const change=()=>void render(current);
    const filter=document.createElement('select');
    const drawingOptions=[new Option('',''),new Option('','false'),new Option('','true')];
    filter.append(...drawingOptions);
    filter.onchange=change;
    const statusFields=['repair','noted','missing'] as const;
    const checks=statusFields.map(field=>{
      const label=document.createElement('label'),check=document.createElement('input');
      check.type='checkbox';check.onchange=change;
      const caption=document.createTextNode('');
      label.append(check,caption);return {label,check,field,caption};
    });
    plugin.onchange=change;
    controls.append(plugin,filter,...checks.map(item=>item.label));
    const status=document.createElement('small');status.setAttribute('role','status');
    const list=document.createElement('div');list.className='resource-relation-cards';
    const more=button('graph.more',()=>void render(current,true));more.hidden=true;
    host.append(controls,status);
    const canvas=visual?graphCanvas(host,id=>{activeId=id;canvas?.highlight(id);drawDetail();}):undefined;
    host.append(list,more);
    function block(tag:string,text:string){
      const element=document.createElement(tag);element.textContent=text;return element;
    }
    async function render(query:Query,append=false){
      current=query;
      const requestId=++token;
      if(!append){
        cursor=null;matches.clear();edges.clear();canvasNodes.clear();list.replaceChildren();canvas?.draw(canvasNodes,edges,false);
        onState?.('loading');
      }
      more.hidden=true;
      status.textContent=t('graph.loading');
      controls.hidden=!!showMatches&&query.mode==='default';
      const readOnly=options.readOnly?.()??false;
      filter.hidden=readOnly;
      for(const {label,field} of checks)label.hidden=readOnly&&field!=='missing';
      plugin.hidden=query.mode!=='custom';
      plugin.setAttribute('aria-label',t(plugin.hidden?'resource.fileType':'graph.plugin'));
      if(plugin.hidden)plugin.replaceChildren(new Option(t('resource.all'),''));
      filter.setAttribute('aria-label',t('graph.drawing'));
      drawingOptions[0].text=t('graph.drawing');
      drawingOptions[1].text=t('graph.undrawn');
      drawingOptions[2].text=t('graph.drawn');
      for(const {field,caption} of checks)caption.data=t(`graph.${field}`);
      try{
        if(!plugin.hidden){
          const selected=plugin.value;
          const plugins=await options.plugins();
          if(requestId!==token)return false;
          plugin.replaceChildren(new Option(t('graph.allPlugins'),''),...plugins
            .filter(item=>item.enabled&&item.contributes?.search?.length).map(item=>new Option(item.name,item.id)));
          plugin.value=Array.from(plugin.options).some(item=>item.value===selected)?selected:'';
        }
        const filters={...query.filters};
        if(!controls.hidden){
          if(!filter.hidden&&filter.value)filters.drawn=filter.value==='true';
          for(const {check,field,label} of checks)if(!label.hidden&&check.checked)filters[field]=true;
        }
        const result=await options.load({...query,filters,pluginId:plugin.hidden?undefined:plugin.value||undefined,cursor});
        if(requestId!==token)return false;
        if(result.stale){matches.clear();edges.clear();canvasNodes.clear();}
        appliedFilters=filters;
        cursor=result.nextCursor;
        more.hidden=!cursor;
        const diagnostics=[...new Set(result.diagnostics.map(item=>[item.file,item.message??item.error].filter(Boolean).join(' · ')))];
        status.textContent=[result.total?t('graph.resultCount',{count:result.total}):t('graph.empty'),
          ...(result.degraded?[t('graph.degraded')]:[]),...diagnostics.slice(0,5)].join(' · ');
        for(const edge of result.edges)edges.set(edge.id,edge);
        for(const match of result.matches)matches.set(match.node.id,match);
        if(canvas){
          for(const node of result.endpoints)canvasNodes.set(node.id,node);
          for(const {node} of result.matches)canvasNodes.set(node.id,node);
          if(!append||result.stale||!canvasNodes.has(activeId))activeId=query.nodeId&&canvasNodes.has(query.nodeId)?query.nodeId:canvasNodes.keys().next().value??'';
          canvas.highlight(activeId);
          canvas.draw(canvasNodes,edges,!append||result.stale);
          drawDetail();
        }else{
          const rows=[...matches.values()];
          const showCard=showMatches?.(rows,query,result.browserKeys);
          list.replaceChildren(...(showCard?rows.filter(showCard):rows).map(renderCard));
        }
        return true;
      }catch(error){
        if(requestId===token){
          if(!append)onState?.('error');
          status.textContent=String(error);
          status.append(button('settings.clients.retry',()=>void render(current,append)));
        }
        return false;
      }
    }
    function drawDetail(){
      const match=matches.get(activeId);
      const node=canvasNodes.get(activeId);
      list.replaceChildren(...(node?[renderCard(match??{node,path:[],reasons:[]})]:[]));
    }
    function renderCard(match:Result['matches'][number]){
      const {node}=match;
      const card=document.createElement('article');card.className='resource-relation-card';
      card.dataset.relationNode=node.id;
      card.append(block('strong',node.name));
      if(node.kind)card.append(block('small',t(`graph.kind.${node.kind}`)));
      if(node.key)card.append(block('code',node.key));
      const aliases=(node.aliases??[]).filter(alias=>window.i18n.locale()!=='en-US'||!/\p{Script=Han}/u.test(alias));
      const traits=[...aliases,...(['drawn','repair','noted','missing'] as const)
        .filter(state=>node[state]).map(state=>t(`graph.${state}`)),...(node.kind==='texture'&&!node.drawn?[t('graph.undrawn')]:[])];
      if(traits.length)card.append(block('small',traits.join(' · ')));
      for(const reason of match.reasons)if(reason.pluginId)card.append(block('small',`${reason.pluginId} / ${reason.ruleId}`));
      const related=match.path.map(id=>edges.get(id)).filter((edge):edge is Edge=>!!edge);
      if(current.nodeId||visual)for(const edge of edges.values()){
        if((edge.from===node.id||edge.to===node.id)&&!related.includes(edge))related.push(edge);
      }
      const candidates=node.candidates?.length?node.candidates:node.source?[node.source]:[];
      if(related.length||candidates.length){
        const detail=document.createElement('details');
        detail.append(block('summary',t('graph.evidence')));
        for(const edge of related){
          const context=edge.context;
          const location=[context?.boneId,context?.partId,context?.faceId,context?.slotId,context?.uv?.join(', ')].filter(Boolean);
          detail.append(block('small',[`${t(`graph.edge.${edge.kind}`)} · ${edge.declaration} → ${
            edge.missing?t('graph.missing'):edge.hit?.path??edge.to}`,...location].join(' · ')));
        }
        for(const [index,candidate] of candidates.entries()){
          const sourceVersion=candidate.ref&&`${t(`model.edition.${candidate.ref.edition}`)} ${candidate.ref.gameVersion}`;
          detail.append(block('small',[t(index===0?'graph.effective':'graph.candidate'),candidate.ref?.sourceId??candidate.id,
            sourceVersion,candidate.path,candidate.revision].filter(Boolean).join(' · ')));
        }
        detail.open=match.path.length>0||visual;
        card.append(detail);
      }
      const actions=document.createElement('div');actions.className='resource-relation-actions';
      actions.append(button(visual?'graph.expand':'graph.title',()=>options.action('relations',node,visual?current.filters:appliedFilters)));
      if(node.key&&!node.missing){
        actions.append(button('graph.details',()=>options.action('details',node)));
        if(!options.readOnly?.()&&['texture','model','geometry'].includes(node.kind))actions.append(button('graph.canvas',()=>options.action('canvas',node)));
      }
      if(!options.readOnly?.()&&(node.key||node.familyId))actions.append(button('projectNotes.title',()=>options.action('notes',node)));
      card.append(actions);return card;
    }
    return {render,refresh:()=>render(current),cancel(){token++;}};
  }

  export function mount(dialog:HTMLElement,options:Options,enter:()=>void,exit:()=>void){
    const search=dialog.querySelector<HTMLInputElement>('input[type=search]')!;
    const direction=dialog.querySelector<HTMLSelectElement>('[data-graph-direction]')!;
    const depth=dialog.querySelector<HTMLInputElement>('[data-graph-depth]')!;
    const mode=dialog.querySelector<HTMLSelectElement>('[data-graph-mode]')!;
    let selected:Node|undefined;
    let filters:Filters|undefined;
    const view=results(dialog.querySelector('[data-graph-results]')!,{
      ...options,action(action,node){
        if(action==='relations'){selected=node;refresh();}
        else options.action(action,node);
      }
    },true);
    function refresh(){
      dialog.querySelector<HTMLElement>('[data-graph-root]')!.textContent=selected?.key??selected?.name??'';
      direction.disabled=depth.disabled=!selected;
      mode.disabled=!!selected;
      void view.render(selected?{nodeId:selected.id,direction:direction.value as Query['direction'],depth:depth.valueAsNumber,filters}:
        {mode:mode.value as Mode,query:search.value,filters});
    }
    search.oninput=()=>{selected=undefined;refresh();};
    mode.onchange=direction.onchange=depth.onchange=refresh;
    dialog.querySelector<HTMLButtonElement>('[data-graph-back]')!.onclick=()=>{selected=undefined;refresh();};
    const close=()=>{view.cancel();exit();};
    dialog.querySelector<HTMLButtonElement>('[data-graph-close]')!.onclick=close;
    dialog.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();close();}
    });
    window.addEventListener('localechange',()=>{
      const previous=mode.value;modes(mode);mode.value=previous||'default';
      if(!dialog.hidden)refresh();
    });
    return {open(node?:Node,baseFilters?:Filters){
      selected=node;
      filters=baseFilters;
      const previous=mode.value;modes(mode);mode.value=previous||'default';
      enter();
      refresh();
      search.focus();
    },refresh(){if(!dialog.hidden)refresh();}};
  }
}

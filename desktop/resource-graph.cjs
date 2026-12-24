const {randomUUID}=require('node:crypto');
const {resourceKind,textLimit}=require('./resource-sources.cjs');
const {location,parseJavaModel}=require('./models/java-model.cjs');
const {parseBlockstates}=require('./models/blockstates.cjs');
const {parseGeoModel}=require('./models/geo-model.cjs');
const {parseArchiveIndex}=require('./models/ir.cjs');
const {parseBbModel}=require('./models/bbmodel.cjs');
const {evaluateRuleGraph}=require('./rule-plugins.cjs');
const {definitions:overlayDefinitions}=require('./models/overlay-presets.json');
const {modelReferences}=require('./project.cjs');
const javaModelPath=/^(?:(?<overlay>[^/]+)\/)?assets\/[^/]+\/(?<category>models|items)\/.+\.json$/;

const {readLanguages}=require('./resource-names.cjs');
const basename=key=>key.split('/').at(-1).replace(/\.(?:geo\.)?[^.]+$/,'');
const resourceId=key=>`resource:${key}`;
const asset=(ref,folder,extension)=>{
  const [namespace,key]=location(ref).split(':');
  return `assets/${namespace}/${folder}/${key}${extension}`;
};
function kindFor(key){
  if(key.includes('/blockstates/'))return 'blockstate';
  if(/\.geo\.json$/i.test(key))return 'geometry';
  if(/(?:^|\/)materials\//.test(key))return 'material';
  if(/(?:\/models\/|^models\/|\.bbmodel$)/.test(key))return 'model';
  if(/\.png$/i.test(key))return 'texture';
  return 'resource';
}

async function buildResourceGraph({variantId,project,template,entries=[],drawn=[],notes={},projectId,creator=[],families=[],variant,snapshot,
  diagnostics:inputDiagnostics=[],languages,sourceLanguages,staticOnly=false,degraded=false}){
  const diagnostics=[...inputDiagnostics];
  const nodes=new Map(),forward=new Map(),reverse=new Map(),edges=new Map();
  const drawnKeys=new Set(drawn),entryByKey=new Map(entries.map(entry=>[entry.key,entry]));
  const projectKeys=new Set(project.keys);
  const keys=[...new Set([...project.keys,...(template?.keys??[]),...drawn])].sort();
  const templateKeys=new Set(template?.keys??[]);
  const candidatesByKey=new Map();
  const documents=new Map();
  async function read(key,templateOnly=false){
    const fromProject=!templateOnly&&projectKeys.has(key);
    const documentId=fromProject?'pack:'+key:key;
    if(!documents.has(documentId))documents.set(documentId,(async()=>{
      try{
        const bytes=fromProject?await project.read(key,textLimit):await template?.read(key,textLimit);
        if(bytes==null||bytes.length>textLimit)return null;
        if(key==='textures/terrain_texture.json'||key==='textures/item_texture.json')return parseArchiveIndex(bytes);
        return JSON.parse(String(bytes).replace(/^\uFEFF/,''));
      }catch{return null;}
    })());
    return documents.get(documentId);
  }
  const {effective:namesFor,templateNames}=await readLanguages({project,template,variant,languages,sourceLanguages,diagnostics,keys,read});
  const put=(id,data)=>{
    if(!nodes.has(id))nodes.set(id,{id,...data});
    return id;
  };
  const resource=(key,missing=false)=>put(resourceId(key),{
    key,name:basename(key),kind:kindFor(key),aliases:namesFor(key),missing,
    namespace:/^(?:.+\/)?assets\/([^/]+)\//.exec(key)?.[1]??'',
    overlay:entryByKey.get(key)?.overlay??/^(?!assets\/)([^/]+)\/assets\//.exec(key)?.[1]??'',drawn:drawnKeys.has(key),
    candidates:candidatesByKey.get(key)??[]
  });
  function edge(from,to,kind,declaration,context={}){
    const target=nodes.get(to);
    const id=JSON.stringify([from,to,kind,declaration,context]);
    if(edges.has(id))return;
    const candidates=target.candidates??[];
    const value={id,from,to,kind,declaration,context:{variantId,...context},
      hit:target.missing?null:candidates[0]??{id:to,key:target.key},missing:!!target.missing,candidates};
    edges.set(id,value);
    if(!forward.has(from))forward.set(from,[]);
    if(!reverse.has(to))reverse.set(to,[]);
    forward.get(from).push(value);
    reverse.get(to).push(value);
  }
  for(const key of keys){
    const entry=entryByKey.get(key);
    const candidates=[
      ...(projectKeys.has(key)?[{id:'pack',path:key,origin:entry?.origin,revision:entry?.revision},
        ...(project.coverageChain?.(key)??[]).slice(1).map(origin=>({id:'pack',path:key,origin}))]:[]),
      ...(template?.coverageChain?.(key)??(templateKeys.has(key)?[{id:'template',path:key}]:[]))
        .map((candidate,index)=>({...candidate,revision:candidate.revision??candidate.ref?.revision??(index===0?template.sourceRevision?.(key):undefined)}))
    ];
    candidatesByKey.set(key,candidates);
    const id=resource(key,!projectKeys.has(key)&&!templateKeys.has(key));
    candidates.forEach((candidate,index)=>{
      if(staticOnly)return;
      const source=put(`source:${JSON.stringify([key,candidate.id,index])}`,{
        key,name:String(candidate.ref?.sourceId??candidate.id),kind:'source',source:candidate,
        namespace:nodes.get(id).namespace,overlay:nodes.get(id).overlay
      });
      edge(id,source,index===0?'source':'coverage',key,{priority:index});
    });
  }
  const bind=(from,key,kind,declaration,context)=>{
    const overlay=nodes.get(from).overlay;
    const target=overlay&&candidatesByKey.has(`${overlay}/${key}`)?`${overlay}/${key}`:key;
    edge(from,resource(target,true),kind,declaration,context);
  };
  const overlayNode=(definition,id,name)=>{
    const node=put(id,{name,kind:'overlay'});
    const material=definition.material?.mode;
    if(material){
      const materialId=put(`material:overlay:${material}`,{name:material,kind:'material'});
      edge(node,materialId,'material','material.mode',{...definition.material});
    }
    if(typeof definition.geometryRef==='string'&&definition.geometryRef!=='host'){
      const geometry=put(`geometry:preset:${definition.geometryRef}`,{name:definition.geometryRef,kind:'geometry'});
      edge(node,geometry,'geometry','geometryRef');
    }
    return node;
  };
  const geometryNodes=new Map(),textureAliases=new Map(),bedrockMaterials=new Map(),renderControllers=new Map();
  if(!staticOnly){
    for(const key of keys){
      if(variant?.edition==='bedrock'&&/^render_controllers\/.+\.json$/i.test(key)){
        const raw=await read(key);
        for(const name of Object.keys(raw?.render_controllers??{})){
          if(!renderControllers.has(name))renderControllers.set(name,key);
        }
      }
      if(variant?.edition==='bedrock'&&kindFor(key)==='material'){
        const raw=await read(key);
        for(const name of Object.keys(raw?.materials??{})){
          if(name!=='version'&&!bedrockMaterials.has(name.split(':')[0]))bedrockMaterials.set(name.split(':')[0],key);
        }
      }
      if(kindFor(key)!=='geometry'&&!(variant?.edition==='bedrock'&&/^models\/.+\.json$/i.test(key))&&
        !/^textures\/(?:terrain|item)_texture\.json$/.test(key))continue;
      const raw=await read(key);
      try{
        if(raw&&(raw['minecraft:geometry']||Object.keys(raw).some(name=>name.startsWith('geometry.')))){
          const {ir}=parseGeoModel(raw);
          for(const [index,name] of ir.geometryIds.entries()){
            const id=put(`geometry:${key}:${name}`,{key,name,kind:'geometry',candidates:candidatesByKey.get(key)});
            if(!geometryNodes.has(name))geometryNodes.set(name,id);
            edge(resourceId(key),id,'geometry',raw['minecraft:geometry']?`minecraft:geometry[${index}]`:name);
          }
        }
      }catch(error){
        diagnostics.push({file:key,message:error.message});
      }
      for(const [name,entry] of Object.entries(raw?.texture_data??{})){
        const values=Array.isArray(entry?.textures)?entry.textures:[entry?.textures];
        textureAliases.set(name,values.map(value=>typeof value==='string'?value:value?.path).filter(Boolean));
      }
    }
    for(const key of keys){
      try{
        const from=resourceId(key),kind=kindFor(key),javaModel=javaModelPath.exec(key)?.groups;
        if(kind==='blockstate'){
          const raw=await read(key);
          if(!raw)continue;
          const {branches}=await parseBlockstates(raw);
          branches.forEach((branch,index)=>branch.models.forEach((model,alternative)=>{
            bind(from,asset(model.ref,'models','.json'),'model',`${branch.kind}[${branch.selector??index}][${alternative}]`,
              {when:branch.when,weight:model.weight,x:model.x,y:model.y,uvlock:model.uvlock});
          }));
        }else if(javaModel){
          const raw=await read(key);
          if(!raw)continue;
          if(javaModel.category==='items'){
            for(const ref of new Set(modelReferences(raw)))bind(from,asset(ref,'models','.json'),'model','model');
            continue;
          }
          if(Array.isArray(raw.overrides))raw.overrides.forEach((override,index)=>{
            if(typeof override?.model==='string')bind(from,asset(override.model,'models','.json'),'model',`overrides[${index}].model`);
          });
          if(typeof raw.parent==='string')bind(from,asset(raw.parent,'models','.json'),'parent','parent');
          for(const [slot,value] of Object.entries(raw.textures??{})){
            if(typeof value==='string'&&!value.startsWith('#'))bind(from,asset(value,'textures','.png'),'texture',`textures.${slot}`);
          }
          const relative=javaModel.overlay;
          const {ir}=await parseJavaModel(raw,{resolveParent:async ref=>{
            const parent=asset(ref,'models','.json');
            return (relative?await read(`${relative}/${parent}`):null)??read(parent);
          }});
          for(const [slot,ref] of Object.entries(ir.textures??{})){
            if(typeof ref==='string')bind(from,asset(ref,'textures','.png'),'texture',`textures.${slot}`,{resolved:true});
          }
          for(const [index,cube] of (ir.cubes??[]).entries()){
            for(const [face,mapping] of Object.entries(cube.uv?.faces??{})){
              const ref=ir.textures?.[mapping.slot];
              if(typeof ref==='string')bind(from,asset(ref,'textures','.png'),'texture',`elements[${index}].faces.${face}.texture`,
                {partId:cube.id,faceId:face,slotId:mapping.slot,uv:mapping.uv});
            }
          }
        }else if(/\.bbmodel$/i.test(key)){
          const raw=await read(key);
          if(!raw)continue;
          const {ir,embedded}=parseBbModel(raw);
          for(const [slot,value] of Object.entries(ir.textures)){
            if(embedded.has(slot)){
              const texture=put(`embedded:${key}:${slot}`,{name:value,kind:'texture'});
              edge(from,texture,'texture',`textures.${slot}`,{slotId:slot});
            }else{
              const reference=raw.textures?.[Number(slot.slice(5))];
              const name=reference?.relative_path??reference?.name??value;
              if(typeof name==='string'&&!/^(?:\/|[a-z]:)|(?:^|\/)\.\.(?:\/|$)/i.test(name)){
                bind(from,`${key.slice(0,key.lastIndexOf('/')+1)}${name.replaceAll('\\','/')}`,'texture',`textures.${slot}`,{slotId:slot});
              }
            }
          }
        }else if(variant?.edition==='bedrock'&&/\.(?:json|material)$/i.test(key)&&
          /^(?:blocks\/|entity\/|attachables\/|render_controllers\/|blocks\.json$)/.test(key)){
          const raw=await read(key);
          const controllers=raw?.['minecraft:client_entity']?.description?.render_controllers??raw?.['minecraft:attachable']?.description?.render_controllers;
          if(Array.isArray(controllers))controllers.forEach((controller,index)=>{
            const names=typeof controller==='string'?[controller]:Object.keys(controller??{});
            for(const name of names){
              const file=renderControllers.get(name);
              const field=`render_controllers[${index}]`;
              if(file)bind(from,file,'renderController',field,{controller:name});
              else edge(from,put(`controller:missing:${name}`,{name,kind:'renderController',missing:true}),'renderController',field);
            }
          });
          function visit(value,field=''){
            if(typeof value==='string'){
              if(value.startsWith('geometry.')){
                const id=geometryNodes.get(value)??put(`geometry:missing:${value}`,{name:value,kind:'geometry',missing:true});
                edge(from,id,'geometry',field);
              }
              const textures=value.startsWith('textures/')?[value]:textureAliases.get(value);
              for(const texture of textures??[])bind(from,/\.png$/i.test(texture)?texture:`${texture}.png`,'texture',field,{alias:value});
              if(/(?:^|\.)materials(?:\.|$)|\.render_method$/.test(field)&&
                !value.startsWith('textures/')&&/^[a-z0-9_.-]+$/i.test(value)){
                const file=bedrockMaterials.get(value);
                if(file)bind(from,file,'material',field,{material:value});
                else{
                  const id=put(`material:binding:${value}`,{name:value,kind:'material',missing:!field.endsWith('.render_method')});
                  edge(from,id,'material',field);
                }
              }
              return;
            }
            if(value&&typeof value==='object')for(const [name,item] of Object.entries(value))visit(item,field?`${field}.${name}`:name);
          }
          visit(raw);
        }
      }catch(error){
        diagnostics.push({file:key,message:error.message});
      }
    }
    for(const family of families){
      const familyNode=put(`family:${family.familyId}`,{familyId:family.familyId,name:family.names?.en??family.familyId,
        aliases:[family.names?.zhHans,...(family.aliases??[])].filter(Boolean),kind:'family'});
      for(const [edition,instances] of Object.entries(family.editions??{})){
        let previous;
        for(const instance of instances){
        const id=put(`instance:${family.familyId}:${instance.variantId??instance.presetId}`,{
          familyId:family.familyId,name:instance.variantId??instance.presetId,kind:'instance',instance
        });
        edge(familyNode,id,'instance',`editions.${edition}`,{edition});
        if(previous&&previous!==id)edge(previous,id,'version',`editions.${edition}`,{edition});
        previous=id;
        for(const texture of instance.originalVariants??[]){
          if(texture.texturePath)bind(id,texture.texturePath,'texture','originalVariants',{textureVariant:texture.id});
        }
        if(instance.geometryId){
          const geometry=geometryNodes.get(instance.geometryId)??put(`geometry:preset:${instance.geometryId}`,{name:instance.geometryId,kind:'geometry'});
          edge(id,geometry,'geometry','geometryId');
        }
        for(const definition of overlayDefinitions){
          if(!definition.hosts.families.includes(family.familyId)||
            (definition.hosts.editions&&!definition.hosts.editions.includes(edition)))continue;
          const minimum=definition.minVersion?.[edition];
          if(minimum&&variant?.edition===edition&&variant.targetGameVersion.localeCompare(minimum,undefined,{numeric:true})<0)continue;
          const overlay=overlayNode(definition,`overlay:preset:${definition.id}:${family.familyId}`,definition.id);
          edge(id,overlay,'attachment','overlay-presets.json',{when:definition.when,bindings:definition.bindings});
          const texture=definition.textureResources?.[family.familyId];
          if(texture)bind(overlay,texture,'texture','textureResources');
        }
        }
      }
    }
    for(const model of creator){
      const key=model.model??model.modelPath??model.base?.resourceKey;
      const id=put(`instance:project:${model.id}`,{key,name:model.name??model.id,kind:'instance',
        familyId:model.template?.familyId??model.familyId});
      if(key)bind(id,key,'model',model.model?'model':'base.resourceKey');
      if(model.template?.familyId){
        const family=`family:${model.template.familyId}`;
        if(nodes.has(family))edge(family,id,'instance','template');
      }
      for(const [slot,value] of Object.entries(model.slots??{})){
        const key=typeof value==='string'?value:value?.png??value?.key??value?.resourceKey;
        if(key)bind(id,key,'texture',`slots.${slot}`,{slotId:slot});
      }
      for(const part of model.overlays??model.parts??[]){
        const definition=part.definition??part;
        const partId=overlayNode(definition,`overlay:${model.id}:${part.instanceId??part.id}`,part.name??definition.id);
        edge(id,partId,'attachment','overlays',{bindings:definition.bindings});
        for(const [slot,binding] of Object.entries(part.slotBindings??{})){
          const sheet=model.slots?.[binding];
          if(sheet?.png)bind(partId,sheet.png,'texture',`slotBindings.${slot}`,{slotId:slot});
        }
      }
    }
  }
  const byFamily=new Map();
  for(const node of nodes.values()){
    if(!node.familyId)continue;
    if(!byFamily.has(node.familyId))byFamily.set(node.familyId,[]);
    byFamily.get(node.familyId).push(node);
  }
  function mark(ref,field,id){
    if(!ref||ref.projectId!==projectId) return;
    const matches=ref.scope==='family'?byFamily.get(ref.familyId)??[]:
      ref.variantId===variantId?[nodes.get(resource(ref.resourceKey,true))]:[];
    for(const node of matches){
      if(ref.scope!=='family'&&ref.sourceId&&ref.sourceId!=='pack'&&
        !node.candidates?.some(candidate=>candidate.id===ref.sourceId&&candidate.revision===ref.sourceRevision))continue;
      const ids=node[field]??=[];
      if(!ids.includes(id))ids.push(id);
    }
  }
  for(const note of notes.notes??[])for(const ref of note.targets)mark(ref,'noteIds',note.id);
  for(const marker of notes.markers??[])if(marker.status==='open'){
    mark(marker.sourceRef,'markerIds',marker.id);
    mark(marker.targetRef,'markerIds',marker.id);
  }
  for(const node of nodes.values()){
    node.drawn=!!node.drawn;
    node.repair=!!node.markerIds?.length;
    node.noted=!!node.noteIds?.length;
  }
  return createQueries({variantId,variant,nodes,edges,forward,reverse,snapshot,diagnostics,staticOnly,degraded,templateNames});
}

function createQueries({variantId,variant,nodes,edges,forward,reverse,snapshot,diagnostics,staticOnly,degraded,templateNames}){
  const revision=randomUUID(),pages=new Map();
  let templateNodes;
  const fold=value=>String(value??'').normalize('NFKC').toLowerCase();
  const accepts=(node,filters={})=>
    (!filters.namespace||node.namespace===filters.namespace)&&
    (!filters.overlay||(filters.overlay==='__main__'?!node.overlay:node.overlay===filters.overlay))&&
    (!filters.scope||node.missing||!node.candidates||node.candidates.some(candidate=>filters.scope==='pack'?candidate.id==='pack':candidate.id!=='pack'))&&
    (!filters.browserKind||(filters.browserKind.startsWith('ext:')?node.key?.toLowerCase().endsWith(filters.browserKind.slice(4)):
      (node.key?resourceKind(node.key):null)===filters.browserKind))&&
    (!filters.kinds?.length||filters.kinds.includes(node.kind))&&
    ['drawn','repair','noted','missing'].every(field=>typeof filters[field]!=='boolean'||!!node[field]===filters[field]);
  function walk(starts,{direction='out',edgeKinds,depth=1,effective=false}={}){
    const limit=Number.isFinite(depth)?Math.min(12,Math.max(0,Math.trunc(depth))):1;
    const paths=new Map(starts.map(id=>[id,[]])),visitedEdges=new Map();
    const queue=starts.map(id=>({id,level:0}));
    for(let index=0;index<queue.length;index++){
      const {id,level}=queue[index];
      if(level>=limit)continue;
      const adjacent=[...(direction==='in'?[]:forward.get(id)??[]),...(direction==='out'?[]:reverse.get(id)??[])];
      for(const edge of adjacent){
        if(edgeKinds?.length&&!edgeKinds.includes(edge.kind))continue;
        if(effective&&(edge.missing||edge.kind==='coverage'||edge.kind==='source'))continue;
        visitedEdges.set(edge.id,edge);
        const next=edge.from===id?edge.to:edge.from;
        if(paths.has(next))continue;
        paths.set(next,[...paths.get(id),edge.id]);
        queue.push({id:next,level:level+1});
      }
    }
    return {paths,visitedEdges};
  }
  function page(operation,request,makeRows){
    const {cursor,pageSize,...parameters}=request;
    const signature=JSON.stringify([operation,parameters,pageSize]);
    const saved=cursor&&pages.get(cursor);
    const stale=!!cursor&&saved?.signature!==signature;
    const data=(!stale&&saved?.data)||makeRows();
    const offset=!stale?saved?.offset??0:0;
    const edgeOffset=!stale?saved?.edgeOffset??0:0;
    const size=Number.isFinite(pageSize)?Math.max(1,Math.min(200,Math.trunc(pageSize))):60;
    const rows=data.rows.slice(offset,offset+size);
    const relevant=new Set(rows.flatMap(row=>row.path??[]));
    for(const id of data.extraEdges?.slice(edgeOffset,edgeOffset+size)??[])relevant.add(id);
    const pageEdges=[...relevant].map(id=>edges.get(id));
    const selected=new Set(rows.map(row=>row.node.id));
    const endpoints=[...new Set(pageEdges.flatMap(edge=>[edge.from,edge.to]))]
      .filter(id=>!selected.has(id)).map(id=>nodes.get(id));
    const browserKeys=operation==='search'&&(request.mode??'default')==='default'&&Array.isArray(request.filters?.browserKeys)?
      data.rows.map(row=>row.node.key):undefined;
    let nextCursor=null;
    if(!browserKeys&&(offset+size<data.rows.length||edgeOffset+size<(data.extraEdges?.length??0))){
      nextCursor=randomUUID();
      pages.set(nextCursor,{signature,data,offset:offset+size,edgeOffset:edgeOffset+size});
      if(pages.size>24)pages.delete(pages.keys().next().value);
    }
    return {nodes:rows.map(row=>row.node),matches:rows,edges:pageEdges,endpoints,browserKeys,
      total:data.rows.length,nextCursor,revision,stale,degraded,diagnostics:[...diagnostics,...(data.diagnostics??[])]};
  }
  function search(request={}){
    return page('search',request,()=>{
      const {query='',mode='default',filters={}}=request;
      const term=fold(query).trim();
      const terms=term.split(/\s+/);
      const browserKeys=mode==='default'&&Array.isArray(filters.browserKeys)?new Set(filters.browserKeys):null;
      const searchNodes=filters.scope==='template'&&templateNames?
        templateNodes??=new Map([...nodes].map(([id,node])=>[id,node.key&&id===resourceId(node.key)?{...node,aliases:templateNames(node.key)}:node])):nodes;
      const direct=[...searchNodes.values()].filter(node=>{
        if(node.kind==='source'||node.missing&&filters.missing!==true)return false;
        if(browserKeys&&(!browserKeys.has(node.key)||node.id!==resourceId(node.key)))return false;
        const fields=browserKeys?[node.key,resourceKind(node.key),node.key.split('/').at(-1).replaceAll('_',' ')]:
          [node.name,node.key,node.kind];
        const text=fold([...fields,...(node.aliases??[])].join('\n'));
        return terms.every(value=>text.includes(value));
      });
      const rows=new Map(),ruleDiagnostics=[];
      function add(id,reason,path=[]){
        const node=searchNodes.get(id);
        if(!node||!accepts(node,filters))return;
        if(!rows.has(id)){
          const candidates=browserKeys&&filters.scope?node.candidates.filter(candidate=>(candidate.id==='pack')===(filters.scope==='pack')):null;
          rows.set(id,{node:candidates?{...node,candidates}:node,path,reasons:[]});
        }
        const row=rows.get(id);
        if(path.length&&!row.path.length)row.path=path;
        row.reasons.push(reason);
      }
      if(mode==='custom'&&!staticOnly){
        const selected=snapshot?.search.filter(rule=>(!request.pluginId||rule.pluginId===request.pluginId)&&
          (!request.ruleId||rule.id===request.ruleId))??[];
        for(const rule of selected){
          for(const node of searchNodes.values()){
            if(node.kind==='source'||node.missing)continue;
            const relations={};
            for(const edge of forward.get(node.id)??[]){
              if(!edge.missing&&edge.kind!=='coverage') (relations[edge.kind]??=[]).push(edge.to);
            }
            const result=evaluateRuleGraph(rule,{query,variantId,edition:variant?.edition,gameVersion:variant?.targetGameVersion,resourceKey:node.key,
              key:node.key,name:node.name,kind:node.kind,namespace:node.namespace,aliases:node.aliases,node,relations});
            for(const diagnostic of result.diagnostics)ruleDiagnostics.push({...diagnostic,pluginId:rule.pluginId,ruleId:rule.id});
            if(!result.matched)continue;
            const reason={kind:'rule',pluginId:rule.pluginId,ruleId:rule.id,trace:result.trace};
            const target=result.result?.nodeId??(result.result?.resourceKey?resourceId(result.result.resourceKey):node.id);
            if(!nodes.has(target))continue;
            add(target,reason);
            for(const related of Array.isArray(result.result?.related)?result.result.related:[]){
              const link=(forward.get(node.id)??[]).find(edge=>edge.to===related&&!edge.missing);
              if(link)add(related,reason,[link.id]);
            }
            if(result.result?.depth>0)for(const [id,path] of walk([target],{...result.result,effective:true}).paths){
              if(path.length)add(id,reason,path);
            }
          }
        }
      }else{
        for(const node of direct)add(node.id,{kind:'default'});
        if(mode==='auto'&&!staticOnly&&term){
          const options={depth:8,effective:true};
          const starts=direct.filter(node=>['blockstate','family'].includes(node.kind)).map(node=>node.id);
          const primary=walk(starts,options).paths;
          const secondary=walk(direct.filter(node=>!primary.has(node.id)).map(node=>node.id),options).paths;
          for(const paths of [primary,secondary])for(const [id,path] of paths){
            if(path.length)add(id,{kind:'relation'},path);
          }
        }
      }
      return {rows:[...rows.values()],diagnostics:ruleDiagnostics.filter((item,index,all)=>
        all.findIndex(other=>other.pluginId===item.pluginId&&other.ruleId===item.ruleId&&other.message===item.message)===index)};
    });
  }
  function expand(request={}){
    return page('expand',request,()=>{
      const {nodeId,filters}=request;
      if(!nodes.has(nodeId))return {rows:[]};
      const {paths,visitedEdges}=walk([nodeId],request);
      const rows=[...paths].filter(([id])=>accepts(nodes.get(id),filters))
        .map(([id,path])=>({node:nodes.get(id),path,reasons:[{kind:id===nodeId?'root':'relation'}]}));
      const selected=new Set(rows.map(row=>row.node.id));
      const pathEdges=new Set(rows.flatMap(row=>row.path));
      const extraEdges=[...visitedEdges.values()]
        .filter(edge=>!pathEdges.has(edge.id)&&(selected.has(edge.from)||selected.has(edge.to))).map(edge=>edge.id);
      return {rows,extraEdges};
    });
  }
  return {search,expand};
}

function createResourceGraphCache(){
  const variants=new Map();
  const languageRevisions=languages=>Object.entries(languages??{}).map(([lang,data])=>[lang,data.rev]);
  return {
    invalidate(){variants.clear();},
    async get(root,input){
      const key=JSON.stringify([root,input.variantId,input.sourceIds,!!input.staticOnly]);
      const signature=JSON.stringify([input.project.keys.map(path=>[path,input.project.coverageChain?.(path)]),input.entries,
        input.template?.keys.map(path=>[path,input.template.coverageChain?.(path),input.template.sourceRevision?.(path)]),
        languageRevisions(input.languages),Array.from(input.sourceLanguages??[],([version,data])=>[version,languageRevisions(data)]),
        input.drawn,input.notes,input.creator,input.variant,input.snapshot?.id,input.diagnostics]);
      let current=variants.get(key);
      if(current?.signature!==signature){
        const graph=buildResourceGraph(input).catch(error=>
          buildResourceGraph({...input,staticOnly:true,degraded:true,diagnostics:[...(input.diagnostics??[]),{message:error.message}]}));
        current={signature,graph};
        variants.set(key,current);
        if(variants.size>8)variants.delete(variants.keys().next().value);
      }
      try{return await current.graph;}
      catch(error){
        if(variants.get(key)===current)variants.delete(key);
        throw error;
      }
    }
  };
}

module.exports={buildResourceGraph,createResourceGraphCache};

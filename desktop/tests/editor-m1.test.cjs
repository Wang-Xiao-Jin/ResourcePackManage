const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const context=vm.createContext({Uint8Array,Uint8ClampedArray});
for(const name of ['math','selection','ink','tools','blend','preview','transform','document-guard','viewport']){
  const source=readFileSync(join(__dirname,'../ui/editor',`${name}.ts`),'utf8');
  vm.runInContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
}
const core=context.EditorCore;
const point=(x,y)=>({x,y});
test('consecutive right splits stay beside their target and restore every tab at the depth cap',()=>{
  class Element {
    children=[];
    dataset={};
    style={setProperty(){}};
    classList={toggle(){}};
    append(node){node.remove();node.parent=this;this.children.push(node);}
    remove(){if(this.parent)this.parent.children=this.parent.children.filter(node=>node!==this);}
    setAttribute(){}
    addEventListener(){}
    querySelector(){return null;}
  }
  const storage=new Map();
  const dockContext=vm.createContext({
    HTMLElement:Element,AbortController,t:key=>key,document:{createElement:()=>new Element(),addEventListener(){}},
    localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},
    ResizeHandle:{bind:()=>({sync(){}})},
  });
  const source=readFileSync(join(__dirname,'../ui/dock.ts'),'utf8');
  vm.runInContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,dockContext);
  const tab=id=>({id,kind:'model'});
  const config={storageKey:'layout',initial:()=>({tabs:[tab('root')]}),valid:()=>true,title:entry=>entry.id,content:()=>new Element()};
  const dock=dockContext.WorkbenchDock.mount(new Element(),config);
  for(let index=1;index<=12;index++)assert.equal(dock.add(tab(`tab-${index}`),'root',true),true);
  const depth=node=>node.tabs?0:1+Math.max(depth(node.first),depth(node.second));
  assert.equal(dock.snapshot().second.tabs[0].id,'tab-1');
  assert.equal(depth(dock.snapshot()),8);
  assert.equal(dock.sameGroup('root','tab-12'),true);
  const restored=dockContext.WorkbenchDock.mount(new Element(),config);
  assert.equal(restored.tabs().length,13);
  assert.equal(restored.sameGroup('root','tab-12'),true);
});

test('converting a mirrored fractional Box UV to per-face keeps every rendered UV',()=>{
  const mathContext=vm.createContext({});
  const source=readFileSync(join(__dirname,'../ui/editor/model-math.ts'),'utf8');
  vm.runInContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,mathContext);
  const math=mathContext.EditorCore.ModelMath;
  const cube={id:'cube',bone:null,origin:[0,0,0],size:[3.25,4.5,5.75],pivot:[0,0,0],rotation:[0,0,0],
    inflate:0,mirror:true,uv:{kind:'box',offset:[1.5,2.25]}};
  const model={cubes:[cube],bones:[],uvSize:[32,32]};
  const before=math.geometry(model,new Set()).map(triangle=>triangle.uv);
  cube.uv={kind:'faces',faces:Object.fromEntries(math.faces.map(face=>[face,math.faceMapping(cube,face)]))};
  assert.deepEqual(math.geometry(model,new Set()).map(triangle=>triangle.uv),before);
  assert.ok(cube.uv.faces.west.mirrorU);
  assert.ok(cube.uv.faces.west.uv.some(value=>!Number.isInteger(value)));
});
test('缩放后画布角落与中点在鼠标下对应相同像素',()=>{
  const before={left:10.25,top:23.5,width:123,height:89};
  for(const scale of [.2,1.75,8])for(const [x,y] of [[.001,.001],[.999,.999],[.21,.87],[.5,.5]]){
    const mouse={x:before.left+x*before.width,y:before.top+y*before.height};
    const after={left:105,top:-66,width:Math.max(1,Math.round(before.width*scale)),height:Math.max(1,Math.round(before.height*scale))};
    const delta=core.zoomAnchorOffset(mouse,before,after);
    assert.ok(Math.abs((mouse.x-after.left-delta.x)/after.width-x)<1e-12);
    assert.ok(Math.abs((mouse.y-after.top-delta.y)/after.height-y)<1e-12);
  }
});
test('画布禁用系统手势，模型面板默认隐藏',()=>{
  const css=readFileSync(join(__dirname,'../ui/style.css'),'utf8');
  for(const selector of ['#ed-canvas','.ed-stage']){
    const rule=css.split('}').find(block=>block.split('{')[0].includes(selector)&&block.includes('touch-action:none'));
    assert.ok(rule,selector);
    assert.match(rule,/user-select:none/);
  }
  const html=readFileSync(join(__dirname,'../ui/index.html'),'utf8');
  assert.match(html,/<aside[^>]*id="wb-model-panel"[^>]*\shidden\b/);
});
test('平滑缩放各帧共享同一个光标锚点，滚轮单位换算并限制极值',()=>{
  assert.equal(core.wheelPixels({deltaY:2,deltaMode:1}),32);
  assert.equal(core.wheelPixels({deltaY:-1,deltaMode:2}),-180);
  const origin={left:40,top:70,width:128,height:64},mouse=point(88,110);
  let left=origin.left,top=origin.top,prior=0;
  for(const time of [8,16,32,60,90]){
    const progress=core.zoomProgress(time);
    assert.ok(progress>prior);
    prior=progress;
    const next={left,top,width:128+Math.round(100*progress),height:64+Math.round(50*progress)};
    const offset=core.zoomAnchorOffset(mouse,origin,next);
    left+=offset.x;top+=offset.y;
    assert.equal((mouse.x-left)/next.width,0.375);
    assert.equal((mouse.y-top)/next.height,0.625);
  }
  assert.equal(prior,1);
});
test('触控笔在 buttons 为零时依靠压力拖画，取消仍提交连线像素',()=>{
  const rect={left:0,top:0,right:8,bottom:8};
  const canvas={getBoundingClientRect:()=>rect,setPointerCapture(){throw new Error('没有原生捕获');},hasPointerCapture:()=>false};
  const host={addEventListener(){}};
  const viewport={canvas,reference:{},stage:host,root:host,events:{}};
  const pixels=new Uint8ClampedArray(8*8*4);
  const noop=()=>{};
  const sandbox={
    EditorCore:core,viewport,activeCanvasKind:'document',tool:'pencil',gesture:null,gestureEnd:null,
    floating:null,moveOrigin:null,selection:null,draggingMirror:null,altDown:false,shiftDown:false,
    pointerTool:()=> 'pencil',overlayReference:()=>false,hasAnyMirror:()=>false,
    closePixelFilters:noop,stopZoom:noop,activeView:noop,wrapGesture:noop,
    pointOf:event=>point(event.clientX,event.clientY),writable:()=>true,polygonTool:()=>false,
    cancelLevelsPreview:noop,selectionModeFor:()=> 'replace',scheduleCanvas:noop,
    currentKey:'pen',activeFrame:0,activeLayerId:'layer',refreshTimeline:noop,
    referenceClipboard:false,cancelViewportGesture:noop,
    canvasCandidate:(_target,end)=>({candidate:core.computeInkCandidate({
      tool:'pencil',width:8,height:8,start:sandbox.gesture.start,end,points:sandbox.gesture.points,
      read:()=>[0,0,0,0],foreground:[25,50,75,255],stamp:(x,y,plot)=>plot(x,y),
    })}),
    commitCandidate:candidate=>{
      core.applyInkCandidate(pixels,candidate);
      return true;
    },
  };
  sandbox.updateGesture=editorFunction('updateGesture',sandbox);
  sandbox.confirmGesture=editorFunction('confirmGesture',sandbox);
  editorFunction('bindViewportInput',sandbox)(viewport,{});
  const pen=(x,y,overrides={})=>({pointerId:7,pointerType:'pen',button:0,buttons:0,pressure:0.4,
    clientX:x,clientY:y,preventDefault:noop,getModifierState:()=>false,...overrides});
  canvas.onpointerdown(pen(1,1));
  canvas.onpointermove(pen(3,1));
  canvas.onpointermove(pen(3,6,{pointerId:8}));
  canvas.onpointermove(pen(5,1));
  canvas.onpointercancel(pen(7,7,{pressure:0}));
  for(let x=1;x<=5;x++)assert.deepEqual([...pixels.slice((8+x)*4,(9+x)*4)],[25,50,75,255]);
  assert.equal(pixels[(6*8+3)*4+3],0);
  assert.equal(pixels[(7*8+7)*4+3],0);
  assert.equal(sandbox.gesture,null);
});
test('多图层或多帧 PNG 关闭保存要求明确选择，取消后仍有未保存内容',async()=>{
  for(const doc of [{layers:[{},{}],frames:[{}]},{layers:[{}],frames:[{},{}]}]){
    for(const answer of ['cancel','ase','png']){
      const document={doc,revision:0,dirty:true},documents=new Map([['local-png',document]]);
      const choices=[],writes=[];
      const result=await core.saveDocumentsForClose(documents,core.snapshotDocuments(documents),()=>{},async item=>{
        const format=await core.localSaveFormat(item.doc,'image.png',false,async()=>{choices.push(answer);return answer;});
        if(!format)return false;
        writes.push(format);item.dirty=false;return true;
      });
      assert.deepEqual(choices,[answer]);
      assert.deepEqual(writes,answer==='cancel'?[]:[answer]);
      assert.equal(result,answer!=='cancel');
      assert.equal(document.dirty,answer==='cancel');
    }
  }
});
test('另存为校验打开标签的规范身份，并排斥同一身份的重叠保存',()=>{
  const targets=new core.LocalTextureTargets(),first={localIdentity:'first.png'},second={localIdentity:'canonical.png'};
  const tabs=[first,second];
  assert.equal(targets.claim('canonical.png',first,tabs),null);
  const release=targets.claim('destination.png',first,tabs);
  assert.equal(typeof release,'function');
  assert.equal(targets.claim('destination.png',second,tabs),null);
  assert.equal(targets.claim('destination.png',undefined,tabs),null);
  release();
  assert.equal(typeof targets.claim('destination.png',second,tabs),'function');
  assert.equal(typeof targets.claim('canonical.png',second,tabs),'function');
});
test('导出 ASE 副本拒绝覆盖已打开目标，成功导出后原文档仍为未保存',async()=>{
  const targets=new core.LocalTextureTargets();
  const document={localIdentity:'source.png',revision:3,dirty:true,documentDirty:true};
  const other={localIdentity:'other.aseprite'},documents=[document,other],writes=[];
  const write=identity=>targets.writeCopy(identity,documents,async()=>{writes.push(identity);return {filePath:identity};});
  assert.equal(await write(other.localIdentity),null);
  assert.equal(await write(document.localIdentity),null);
  assert.deepEqual(writes,[]);
  assert.deepEqual(await write('copy.ase'),{filePath:'copy.ase'});
  assert.deepEqual(writes,['copy.ase']);
  assert.deepEqual(document,{localIdentity:'source.png',revision:3,dirty:true,documentDirty:true});
  assert.equal(core.needsDocumentSave(document),true);
});
test('切换项目的关闭范围保留本地与未命名文档及其历史',async()=>{
  const project={source:'project',revision:2,dirty:true},legacy={source:'project',revision:1,dirty:false};
  const local={source:'local',revision:7,dirty:true,history:['paint']},untitled={source:'untitled',revision:4,dirty:true,history:['select']};
  const tabs=new Map([['project',project],['legacy',legacy],['local',local],['untitled',untitled]]);
  const selected=core.projectDocuments(tabs),snapshot=core.snapshotDocuments(selected),saved=[];
  assert.deepEqual([...selected.keys()],['project','legacy']);
  assert.equal(await core.saveDocumentsForClose(selected,snapshot,()=>{},async doc=>{saved.push(doc);doc.dirty=false;return true;}),true);
  assert.deepEqual(saved,[project]);
  for(const key of selected.keys())tabs.delete(key);
  assert.deepEqual([...tabs],[['local',local],['untitled',untitled]]);
  assert.equal(local.dirty&&untitled.dirty,true);
  assert.deepEqual([local.history,untitled.history],[['paint'],['select']]);
});

test('模型关联标签将结构草稿交给所属模型门禁，最后一张干净标签也可拒绝关闭',async()=>{
  const tab={key:'model://doc/layer0',source:'project',revision:1,dirty:false,documentDirty:true,modelOwner:{docId:'doc'}};
  const tabs=new Map([[tab.key,tab]]);
  assert.equal(core.needsDocumentSave(tab),true);
  assert.equal(core.projectDocuments(tabs).size,0);
  let checks=0;
  const canClose=editorFunction('canCloseDocument',{
    currentKey:'',tabs,el:()=>({open:false}),confirmingCloseAll:false,EditorCore:core,
    modelTabBeforeClose:new Map([[tab.key,async()=>{checks++;return false;}]]),
    confirmUnsaved:()=>assert.fail('模型槽位重复进入普通 2D 关闭门禁'),
  });
  assert.equal(await canClose(tab),false);
  tab.documentDirty=false;
  assert.equal(await canClose(tab),false);
  assert.equal(checks,2);
});

test('3D 聚焦时只转发模型快捷键并隔离后台 2D 编辑',()=>{
  const source=readFileSync(join(__dirname,'../ui/editor.ts'),'utf8');
  const start=source.indexOf("    window.addEventListener('keydown',event=>");
  const end=source.indexOf("    window.addEventListener('keyup'",start);
  assert.ok(start>=0&&end>start);
  let handler;
  const calls=[];
  vm.runInNewContext(ts.transpileModule(source.slice(start,end),{}).outputText,{
    window:{addEventListener:(_name,callback)=>{handler=callback;}},
    recordShortcut:()=>false,editorInputBlocked:()=>false,updateModifiers:()=>{},altGraphDown:false,
    activeCanvasKind:'model-view',activeModelViewId:'model',shortcuts:null,
    modelCommandHandler:(action,viewId)=>calls.push([action,viewId]),syncButtons:()=>{},
    eventCombo:event=>event.combo,
    get currentKey(){return assert.fail('3D 焦点进入后台 2D 快捷键路由');},
  });
  for(const combo of ['Delete','Backspace','Ctrl+X','Ctrl+V','Ctrl+A','Ctrl+Z','Ctrl+S'])handler({key:combo,combo,preventDefault(){}});
  assert.deepEqual(calls,[['delete','model'],['undo','model'],['save','model']]);
});

test('多帧模型槽位须确认拼合或保留 ASE，保存回包保留期间的新草稿',async()=>{
  const key='model://draft/slot';
  const rgba=new Uint8ClampedArray([1,2,3,255]);
  const tab={modelOwner:{docId:'draft'},activeFrame:1,revision:2,dirty:true,documentDirty:true,
    doc:{width:1,height:1,layers:[{}],frames:[{id:'first'},{id:'second'}]}};
  const tabs=new Map([[key,tab]]);
  let choice='cancel';
  const prepare=editorFunction('prepareModelSlotSave',{
    tabs,currentKey:'',confirmFlattenedSave:async()=>choice,
    modelPixelTab:key=>({key,tab:tabs.get(key)}),hasEditableModelSource:()=>true,
    structuredClone,textureSnapshot:tab=>({doc:tab.doc,palette:tab.palette,exportSettings:tab.exportSettings,metadata:tab.metadata}),
    EditorCore:{composeFrame:(_doc,frame)=>{assert.equal(frame,'second');return rgba;}},
    ImageData:class {},document:{createElement:()=>({getContext:()=>({putImageData(){}}),toDataURL:()=>'data:image/png;base64,cG5n'})},
    encodeAseTab:value=>({frames:value.doc.frames}),renderTabs(){},
  });
  assert.equal(await prepare(key,'file'),null);
  assert.equal(tab.documentDirty,true);
  const project=await prepare(key,'project');
  assert.equal(project.payload.ase.frames.length,2);
  assert.notEqual(project.snapshot.doc,tab.doc);
  assert.equal(project.snapshot.doc.frames[1].id,'second');
  tab.revision++;
  project.commit();
  assert.equal(tab.documentDirty,true);
  choice='png';
  const flat=await prepare(key,'file');
  assert.equal(flat.payload.flatten,true);
  flat.commit();
  assert.equal(tab.documentDirty,false);
});
test('大画布拖动渐变只读取及合成可见像素，提交覆盖整图',()=>{
  const size=512,doc=core.projectFrames([[{id:1,name:'gradient',visible:true,opacity:1,pixels:new Uint8ClampedArray(size*size*4)}]],size,size,50);
  const regions=core.visibleSpriteRegions({x:320,y:432,w:72,h:56},size*8,size*8,size,size);
  assert.deepEqual({...regions[0]},{x:40,y:54,w:9,h:7});
  const workspace=new Map(regions.map(region=>[region,{
    rgba:new Uint8ClampedArray(region.w*region.h*4),before:core.composeFrame(doc,'0','edit',region),
    composition:new Map(),
  }]));
  let reads=0;
  const transparent=new Uint8ClampedArray(4),options={
    start:point(0,0),end:point(100,100),selection:null,read:()=>{reads++;return transparent;},
    foreground:[255,0,0,255],background:[0,0,255,255],alphaLock:false,palette:[],shade:0,
  };
  const first=core.composeGradientPreview(doc,'0','1',options,workspace).tiles.get(regions[0]);
  assert.equal(reads,63);
  assert.equal(first.length,63*4);
  const moved=core.composeGradientPreview(doc,'0','1',{...options,end:point(150,150)},workspace).tiles.get(regions[0]);
  assert.equal(reads,126);
  assert.equal(moved,first);
  reads=0;
  const committed=core.computeInkCandidate({...options,tool:'gradient',width:size,height:size,points:[],filled:false,perfect:false,tileX:false,tileY:false});
  assert.equal(reads,262144);
  assert.equal(core.candidateTouches(committed,511,511),true);
});

test('透明渐变轮廓显示真实边界，并始终读取当前选区掩码',()=>{
  const size=32,region={x:14,y:14,w:4,h:4},transparent=new Uint8ClampedArray(4);
  const doc=core.projectFrames([[{id:1,name:'gradient',visible:true,opacity:1,pixels:new Uint8ClampedArray(size*size*4)}]],size,size,50);
  const workspace=new Map([[region,{rgba:new Uint8ClampedArray(64),before:new Uint8ClampedArray(64),composition:new Map()}]]);
  const preview=selection=>core.composeGradientPreview(doc,'0','1',{
    start:point(14,14),end:point(17,17),selection,read:()=>transparent,
    foreground:transparent,background:transparent,alphaLock:false,palette:[],shade:0,
  },workspace);
  const full=preview(null);
  assert.equal(full.tiles.size,0);
  assert.equal(full.edges.length,0);
  const selection=core.createRectSelection(region);
  assert.equal(preview(selection).edges.length,4);
  selection.mask.fill(0);selection.mask[5]=1;
  const expected=[{x1:15,y1:15,x2:16,y2:15},{x1:16,y1:16,x2:15,y2:16},{x1:15,y1:16,x2:15,y2:15},{x1:16,y1:15,x2:16,y2:16}];
  assert.deepEqual(JSON.parse(JSON.stringify(preview(selection).edges)),expected);
  assert.deepEqual(JSON.parse(JSON.stringify(preview(core.createRectSelection({x:15,y:15,w:1,h:1})).edges)),expected);
});

test('原图待导出时拦截关闭，直到成功重试或明确放弃',async()=>{
  const document={revision:2,dirty:false,pendingExport:'saved-project'},tabs=new Map([['image',document]]);
  const snapshot=core.snapshotDocuments(tabs),flush=()=>{};
  assert.equal(core.needsDocumentSave(document),true);
  assert.equal(core.documentsCanClose(tabs,snapshot),false);
  assert.equal(core.documentsCanClose(tabs,snapshot,true),true);
  assert.equal(await core.saveDocumentsForClose(tabs,snapshot,flush,async()=>true),false);
  assert.equal(await core.saveDocumentsForClose(tabs,snapshot,flush,async tab=>{tab.pendingExport=undefined;return true;}),true);
});

test('批量异步保存最后复核已保存标签的修订号和身份',async()=>{
  const first={revision:1,dirty:true},second={revision:1,dirty:true};
  const tabs=new Map([['first',first],['second',second]]),snapshot=core.snapshotDocuments(tabs);
  let finishSave,secondStarted;
  const waiting=new Promise(resolve=>{finishSave=resolve;}),started=new Promise(resolve=>{secondStarted=resolve;});
  const saving=core.saveDocumentsForClose(tabs,snapshot,()=>{},async tab=>{
    if(tab===second){secondStarted();await waiting;}
    tab.dirty=false;return true;
  });
  await started;
  first.revision++;
  finishSave();
  assert.equal(await saving,false);
  assert.equal(tabs.size,2);
  const updated=core.snapshotDocuments(tabs);
  tabs.set('first',{...first});
  assert.equal(core.documentsCanClose(tabs,updated),false);
});

test('绘制快捷键门禁同时检查活动页、子模式和祖先可见性',()=>{
  for(const [library,draw,visible,expected] of [[true,true,true,true],[false,true,true,false],[true,false,true,false],[true,true,false,false]]){
    assert.equal(core.drawingPageActive(library,draw,visible),expected);
  }
  const editor=readFileSync(join(__dirname,'../ui/editor.ts'),'utf8');
  assert.match(editor,/function editorInputBlocked\(\)\s*\{\s*return !isOpen\(\)/);
  assert.match(editor,/function isOpen\(\)\{return drawingPage&&!workbench\(\)\.closest\('\[hidden\],\[inert\]'\)&&workbench\(\)\.checkVisibility/);
});

test('共享图层混合模式程序化切换同步增强下拉的文本和选中项',()=>{
  const editor=readFileSync(join(__dirname,'../ui/editor.ts'),'utf8');
  assert.match(editor,/blend\.value=cur\.blend;window\.uiDropdown\.sync\(blend\)/);
  const nodes=[];
  function element(){
    const attributes=new Map(),node={dataset:{},classList:{add(){},toggle(){}},addEventListener(){},append(...children){this.children=children;},
      replaceChildren(...children){this.children=children;},setAttribute(name,value){attributes.set(name,value);},getAttribute(name){return attributes.get(name)??null;}};
    nodes.push(node);return node;
  }
  const window={addEventListener(){}};
  const script=readFileSync(join(__dirname,'../ui/dropdown.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(script,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,
    {window,document:{createElement:element},MutationObserver:class{observe(){}}});
  const select=Object.assign(element(),{id:'ed-layer-blend',value:'normal',options:[
    {value:'normal',textContent:'正常'},{value:'multiply',textContent:'正片叠底'},
  ]});
  window.uiDropdown.enhance(select);
  const label=nodes.find(node=>node.className==='c-select-label'),menu=nodes.find(node=>node.getAttribute('role')==='listbox');
  for(const index of [1,0]){
    select.value=select.options[index].value;
    window.uiDropdown.sync(select);
    assert.equal(label.textContent,select.options[index].textContent);
    assert.equal(menu.children[index].getAttribute('aria-selected'),'true');
    assert.equal(menu.children[1-index].getAttribute('aria-selected'),'false');
  }
});
test('笔触候选合成使用最终可见像素，纯计算保留文档和底层缓冲',()=>{
  const source=Uint8ClampedArray.of(30,40,50,255,30,40,50,255);
  const top=Uint8ClampedArray.of(240,200,160,255,0,0,0,0);
  const layer=(id,pixels)=>({id,name:String(id),visible:true,opacity:1,pixels});
  const doc=core.projectFrames([[layer(1,source.slice()),layer(2,top)]],2,1,50);
  const original=JSON.stringify(doc);
  const read=(x,y)=>doc.buffers[0].rgba.subarray((y*2+x)*4,(y*2+x+1)*4);
  const calculate=(tool,x,foreground)=>{
    const point={x,y:0};
    const candidate=core.computeInkCandidate({tool,width:2,height:1,read,start:point,end:point,points:[point],selection:null,alphaLock:false,perfect:false,filled:false,palette:[],shade:0,
      foreground,background:[0,0,0,255],tileX:false,tileY:false,stamp:(col,row,plot)=>plot(col,row)});
    const composed=core.composeInkCandidate(doc,'0','1',read,candidate);
    return {candidate,composed,outline:core.shouldOutlineInk(tool,foreground[3],composed.changed)};
  };
  const visible=calculate('pencil',1,[11,22,33,120]);
  assert.equal(visible.outline,false);
  assert.deepEqual([...visible.composed.tiles.values().next().value],[240,200,160,255,11,22,33,120]);
  const erased=calculate('eraser',1,[30,40,50,255]);
  assert.equal(erased.outline,true);
  assert.deepEqual([...erased.composed.tiles.values().next().value.slice(4)],[0,0,0,0]);
  const hidden=calculate('pencil',0,[11,22,33,255]);
  assert.equal(hidden.candidate.changed,true);
  assert.equal(hidden.composed.changed,false);
  assert.equal(hidden.outline,true);
  const same=calculate('pencil',1,[30,40,50,255]);
  assert.equal(same.candidate.changed,false);
  assert.equal(same.outline,true);
  assert.equal(calculate('pencil',1,[11,22,33,0]).outline,true);
  assert.equal(core.visiblePixelDiff([17,18,19,0],[60,61,62,0]),false);
  const fill=calculate('fill',1,[11,22,33,96]);
  assert.equal(fill.outline,false);
  assert.deepEqual([...fill.candidate.tiles.values().next().value.pixels],[11,22,33,96,11,22,33,96]);
  assert.deepEqual([...fill.composed.tiles.values().next().value.slice(4)],[11,22,33,96]);
  assert.equal(JSON.stringify(doc),original);
  assert.deepEqual([...doc.buffers[0].rgba],[...source]);
  assert.equal(doc.cels.length,2);
});

test('喷枪、两种贝塞尔曲线、填充形状、轮廓和抖动的预览与提交一致',()=>{
  const width=40,height=12;
  const start=point(30,2),end=point(37,8),points=[start,point(34,2),end,point(30,9)];
  const selection=core.createRectSelection({x:29,y:1,w:9,h:10});
  const source=new Uint8ClampedArray(width*height*4);
  for(let offset=0;offset<source.length;offset+=4)source.set([offset/4%251,35,60,255],offset);
  source.fill(0,(5*width+33)*4,(5*width+34)*4);
  const options={width,height,start,end,points,selection,alphaLock:true,perfect:false,palette:[],shade:0,
    foreground:[240,15,100,255],background:[0,0,0,255],tileX:true,tileY:false,seed:123,sprayWidth:8,sprayDensity:16,
    stamp:(x,y,plot)=>{plot(x,y);plot(width+x+1,y);}};
  for(const [tool,controls] of [
    ['spray'],['curve',[point(37,2)]],['curve',[point(39,1),point(29,9)]],
    ['rectFilled'],['ellipseFilled'],['contour'],['polygonFill'],['jumble'],
  ]){
    const doc=core.projectFrames([[{id:1,name:'paint',visible:true,opacity:1,pixels:source.slice()}]],width,height,50);
    const pixels=doc.buffers[0].rgba;
    const read=(x,y)=>pixels.subarray((y*width+x)*4,(y*width+x+1)*4);
    const candidate=core.computeInkCandidate({...options,tool,controls,read});
    const preview=core.composeInkCandidate(doc,'0','1',read,candidate);
    assert.equal(preview.changed,true,tool);
    assert.deepEqual(pixels,source);
    core.applyInkCandidate(pixels,core.computeInkCandidate({...options,tool,controls,read}));
    for(const [region,rgba] of preview.tiles)assert.deepEqual(core.composeFrame(doc,'0','edit',region),rgba,tool);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const offset=(y*width+x)*4;
      assert.equal(pixels[offset+3],source[offset+3],tool);
      if(!core.contains(selection,x,y)||!source[offset+3])assert.deepEqual(read(x,y),source.subarray(offset,offset+4),tool);
    }
  }
});

test('选区轮廓精确覆盖单点、凹角、内孔、离散岛屿及矩形',()=>{
  const fixtures=[
    {rows:['1'],edges:['0,0-0,1','0,0-1,0','0,1-1,1','1,0-1,1']},
    {rows:['10','11'],edges:['0,0-0,2','0,0-1,0','0,2-2,2','1,0-1,1','1,1-2,1','2,1-2,2']},
    {rows:['111','101','111'],edges:['0,0-0,3','0,0-3,0','0,3-3,3','1,1-1,2','1,1-2,1','1,2-2,2','2,1-2,2','3,0-3,3']},
    {rows:['101'],edges:['0,0-0,1','0,0-1,0','0,1-1,1','1,0-1,1','2,0-2,1','2,0-3,0','2,1-3,1','3,0-3,1']},
    {rows:['10','01'],edges:['0,0-0,1','0,0-1,0','0,1-1,1','1,0-1,1','1,1-1,2','1,1-2,1','1,2-2,2','2,1-2,2']},
    {rows:['111','111'],edges:['0,0-0,2','0,0-3,0','0,2-3,2','3,0-3,2']},
  ];
  for(const {rows,edges} of fixtures){
    const mask=Uint8Array.from(rows.join(''),Number);
    const result=core.selectionEdges(mask,rows[0].length,rows.length);
    const signatures=Array.from(result,({x1,y1,x2,y2})=>[`${x1},${y1}`,`${x2},${y2}`].sort().join('-')).sort();
    assert.deepEqual(signatures,edges);
    assert.equal(core.selectionEdges(mask,rows[0].length,rows.length),result);
  }
  let rotated;
  const masked={source:null,pixels:Uint8ClampedArray.from({length:16},()=>255),mask:Uint8Array.of(1,0,1,1),width:2,height:2,x:1,y:2,scale:1,flipX:false,flipY:false,angle:90};
  core.renderFloating(new Uint8ClampedArray(5*5*4),5,5,masked,selection=>{rotated=selection;});
  assert.deepEqual([...rotated.mask],[1,1,1,0]);
  assert.deepEqual({...rotated.bbox},{x:1,y:2,w:2,h:2});
});

test('画布临时工具处理 Alt、抓手、缩放和 AltGr 优先级',()=>{
  assert.equal(core.effectiveTool('pencil',{alt:true}),'eyedropper');
  assert.equal(core.effectiveTool('pencil',{alt:true,altGraph:true}),'pencil');
  assert.equal(core.effectiveTool('pencil',{alt:true,pan:true}),'hand');
  assert.equal(core.effectiveTool('pencil',{middle:true}),'hand');
  assert.equal(core.effectiveTool('zoom',{alt:true}),'zoom');
  assert.equal(core.effectiveTool('zoom',{alt:true,reference:true}),'eyedropper');
  assert.equal(core.effectiveTool('hand',{}),'hand');
});
function editorFunction(name,sandbox,file='editor.ts'){
  const source=ts.createSourceFile(file,readFileSync(join(__dirname,'../ui',file),'utf8'),ts.ScriptTarget.Latest,true);
  let declaration;
  function visit(node){
    if(ts.isFunctionDeclaration(node)&&node.name?.text===name)declaration=node.getText(source);
    else ts.forEachChild(node,visit);
  }
  visit(source);
  assert.ok(declaration);
  return vm.runInNewContext(ts.transpileModule(`${declaration}\n${name}`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,sandbox);
}

test('目录删除与覆盖在绘制文档拒绝关闭时停止写盘',async()=>{
  const folder='assets/example/textures/selected',key=`${folder}/icon.png`,target='assets/example/textures/icon.png';
  const view={root:'project',version:'1.21.3'};
  for(const [operation,destination,blocked] of [['delete',null,key],['unpack',target,target],['addFile','pack.png','pack.png']]){
    for(const state of [{dirty:true},{busy:true},{pendingExport:'pending'}]){
      const tab={key:blocked,...state,revision:1};
      const canClose=editorFunction('canCloseDocument',{
        currentKey:'',tabs:new Map([[blocked,tab]]),el:()=>({open:false}),confirmingCloseAll:false,
        EditorCore:core,confirmUnsaved:async()=>'cancel',
      });
      const guardCalls=[];
      const directoryDraft={view,operation,plan:{groups:[],decisions:{overwrite:{groups:[key],originals:[key],destinations:destination?[destination]:[]}}}};
      const process=editorFunction('processDirectoryPlan',{
        directoryDraft,directorySubmitting:false,current:view,sourceContext:()=>view,directoryDialog:{open:true,querySelectorAll:()=>[]},
        window:{pixelEditor:{approveTextureChanges:async(keys)=>{
          if(!keys.includes(blocked))return true;
          guardCalls.push(blocked);
          return await canClose(tab)?{saved:false,closeAfterWrite:async()=>{}}:null;
        }}},
        request:()=>assert.fail('绘制文档拒绝关闭后仍尝试写入目录'),
        text:(_element,error)=>assert.fail(error),
      },'app.ts');
      await process('overwrite');
      assert.deepEqual(guardCalls,[blocked]);
    }
  }
});

test('批量重绑按原路径迁移绘制标签和资源选中项',async()=>{
  const inner='assets/test/textures/x/x/z.png',outer='assets/test/textures/x/z.png',destination='assets/test/textures/z.png';
  const changes=[{from:inner,to:outer},{from:outer,to:destination}];
  for(const paths of [[inner],[inner,outer]]){
    for(const currentKey of paths){
      const makeTab=key=>({key,viewport:{element:()=>({})}});
      const documents=paths.map(makeTab),tabs=new Map(documents.map(tab=>[tab.key,tab]));
      const active=[];
      const rebind=editorFunction('rebindTextures',{
        tabs,currentKey,textureTargetOccupant:editorFunction('textureTargetOccupant',{tabs}),
        finishFloating:()=>{},saveCurrentTab:()=>{},activateTab:key=>active.push(key),
        renderTabs:()=>{},window:{i18n:{shortPath:key=>key}},
      });
      await rebind(changes);
      assert.equal(tabs.get(outer),documents[0]);
      assert.equal(documents[0].key,outer);
      assert.equal(tabs.has(inner),false);
      assert.equal(tabs.get(destination),documents[1]);
      assert.deepEqual(active,[currentKey===inner?outer:destination]);
    }
  }
  const browsers=[{kind:'pack',id:'inspected',state:{selected:inner}},{kind:'pack',id:'other',state:{selected:outer}}];
  const reselect=editorFunction('reselectResourceEntriesBatch',{
    resourceDock:{tabs:()=>browsers,save:()=>{}},inspectorBrowserId:'inspected',
  },'app.ts');
  assert.equal(reselect(new Map(changes.map(({from,to})=>[from,to]))),browsers[0]);
  assert.deepEqual(browsers.map(browser=>browser.state.selected),[outer,destination]);
});

test('重绑拒绝覆盖目标草稿并保留两个像素标签',async()=>{
  const from='assets/test/textures/item/a.png',to='assets/test/textures/item/b.png';
  const target={key:to,dirty:true,pendingExport:{revision:1}},source={key:from};
  const tabs=new Map([[from,source],[to,target]]);
  const textureTargetOccupant=editorFunction('textureTargetOccupant',{tabs});
  const rebind=editorFunction('rebindTextures',{tabs,textureTargetOccupant,t:key=>key});
  assert.equal(textureTargetOccupant(from,to.toUpperCase()),to);
  assert.equal(textureTargetOccupant(to,to),undefined);
  await assert.rejects(rebind([{from,to}]),/openTextureTarget/);
  assert.equal(tabs.get(from),source);
  assert.equal(tabs.get(to),target);
  assert(target.dirty);
  assert.equal(target.pendingExport.revision,1);
});

test('画布停靠布局仅持久化占位和固定面板',()=>{
  const placeholder={id:'canvas',kind:'canvas'};
  const isCanvasTab=tab=>['document','canvas'].includes(tab.kind);
  const persist=editorFunction('persistDrawLayout',{canvasPlaceholder:placeholder,isCanvasTab});
  const tools={tabs:[{id:'layers',kind:'layers'}],active:'layers',collapsed:true};
  const first={tabs:[{id:'doc-1',kind:'document',state:{pixels:[1],save(){}}}],active:'doc-1'};
  const second={tabs:[{id:'doc-2',kind:'document'}],active:'doc-2'};
  const layout={axis:'x',ratio:.7,first:{axis:'y',ratio:.4,first,second},second:tools};
  const saved=JSON.parse(JSON.stringify(persist(layout)));
  assert.deepEqual(saved.first.first,{tabs:[placeholder],active:'canvas'});
  assert.deepEqual(saved.first.second.tabs,[]);
  assert.deepEqual(saved.second,tools);
  assert.equal(saved.ratio,.7);
  assert.equal(layout.first.first.tabs[0].id,'doc-1');
});

test('关闭门禁保留保存期间产生新编辑的文档',async()=>{
  const tab={key:'assets/example/textures/test.png',dirty:true,revision:1};
  let finishSave,signalStarted;
  const started=new Promise(resolve=>{signalStarted=resolve;});
  const canClose=editorFunction('canCloseDocument',{
    currentKey:'',tabs:new Map([[tab.key,tab]]),el:()=>({open:false}),confirmingCloseAll:false,EditorCore:core,
    confirmUnsaved:async()=>'save',saveForClose:()=>new Promise(resolve=>{finishSave=resolve;signalStarted();}),
    saveCurrentTab(){},showError(error){throw error;},
  });
  const closing=canClose(tab);
  await started;
  tab.revision++;
  tab.dirty=true;
  finishSave(true);
  assert.equal(await closing,false);
  assert.equal(tab.dirty,true);
});

test('参考图吸管读取 RGBA，参考选区可复制但不可剪切',async()=>{
  const source=ts.createSourceFile('editor.ts',readFileSync(join(__dirname,'../ui/editor.ts'),'utf8'),ts.ScriptTarget.Latest,true);
  const functions=new Map();
  function visit(node){if(ts.isFunctionDeclaration(node)&&node.name)functions.set(node.name.text,node.getText(source));ts.forEachChild(node,visit);}
  visit(source);
  const names=['selectionBounds','updateReferencePointer','finishReferenceGesture','clipboardSelection'];
  const writes=[],input=Uint8ClampedArray.of(44,88,132,97,10,20,30,255);
  Object.assign(context,{referenceGesture:{points:[],tool:'eyedropper'},referenceSelection:null,referenceClipboard:true,
    referenceData:()=>({data:input,width:2,height:1}),tileFlags:{x:false,y:false},
    el:()=>({getBoundingClientRect:()=>({left:0,top:0,width:20,height:10})}),renderCanvas(){},
    colorAlpha:0,setColor(){},rgbToHex:(...channels)=>{context.rgb=channels;return '#2c5884';},
    currentKey:'sample',activeLayerId:'layer',frameId:()=>1,overlayReference:()=>false,activePixels:()=>assert.fail('read editable pixels'),width:2,
    ImageData:class {constructor(data){this.data=data;}},
    document:{createElement:()=>({getContext:()=>({putImageData:image=>writes.push(Array.from(image.data))}),toDataURL:()=> 'data:image/png;base64,test'})},
    window:{studio:{writeClipboardPng:async()=>({ok:true})}}});
  vm.runInContext(ts.transpileModule(names.map(name=>functions.get(name)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  context.updateReferencePointer({clientX:3,clientY:3},true);
  assert.deepEqual(context.rgb,[44,88,132]);assert.equal(context.colorAlpha,97);
  context.referenceGesture={points:[],tool:'select',mode:'replace',candidate:null};
  context.updateReferencePointer({clientX:3,clientY:3},true);
  context.finishReferenceGesture();
  await context.clipboardSelection('c');await context.clipboardSelection('x');
  assert.deepEqual(writes,[[44,88,132,97]]);assert.deepEqual(Array.from(input),[44,88,132,97,10,20,30,255]);
});
test('选区支持椭圆、多边形、布尔运算、反选和边界修改',()=>{
  const rect=(x,y,w,h)=>core.createRectSelection({x,y,w,h});
  const cells=selection=>Array.from({length:25},(_,index)=>index).filter(index=>selection&&core.contains(selection,index%5,Math.floor(index/5)));
  const first=rect(0,0,2,1),second=rect(1,0,2,1);
  for(const [mode,expected] of Object.entries({replace:[1,2],add:[0,1,2],subtract:[0],intersect:[1]})){
    assert.deepEqual(cells(core.combineSelection(first,second,mode,5,5)),expected);
  }
  assert.deepEqual(cells(core.combineSelection(null,second,'add',5,5)),[1,2]);
  assert.equal(core.combineSelection(null,second,'intersect',5,5),null);
  assert.equal(core.contains(null,0,0),true);
  assert.equal(cells(core.invertSelection(first,5,5)).length,23);
  assert.deepEqual(cells(core.ellipseSelection({x:1,y:1,w:3,h:3})),[6,7,8,11,12,13,16,17,18]);
  assert.deepEqual(cells(core.polygonSelection([point(0,0),point(4,0),point(0,4)],5,5)),[0,1,2,3,5,6,7,10,11,15]);
  assert.deepEqual(cells(core.modifySelection(rect(2,2,1,1),5,5,'expand')),[7,11,12,13,17]);
  assert.deepEqual(cells(core.modifySelection(rect(1,1,3,3),5,5,'contract')),[12]);
  assert.deepEqual(cells(core.modifySelection(rect(1,1,3,3),5,5,'border')),[6,7,8,11,13,16,17,18]);
});
test('工具栏按十二个槽位收纳工具，实心形状使用独立变体',()=>{
  assert.deepEqual(Array.from(core.toolSlots,slot=>slot[0].id),
    ['select','eyedropper','zoom','move','pencil','eraser','fill','line','rect','contour','blur','hand']);
  assert.equal(core.toolMetadata.rectFilled.slot,core.toolMetadata.rect.slot);
  assert.doesNotMatch(readFileSync(join(__dirname,'../ui/editor.ts'),'utf8'),/\bed-filled\b/);
});
test('像素完美剔除直角但保留端点',()=>{
  const points=[point(0,0),point(1,0),point(1,1)];
  assert.deepEqual(Array.from(core.pixelPerfect(points)),[points[0],points[2]]);
});
test('着色笔按色板顺序行进，透明锁保留原透明度',()=>{
  const pixels=Uint8ClampedArray.of(2,3,4,97,0,0,0,0);
  core.applyInk(pixels,0,[0,0,0,255],true,[[2,3,4],[9,8,7]],1);
  core.applyInk(pixels,4,[1,2,3,255],true);
  assert.deepEqual([...pixels],[9,8,7,97,0,0,0,0]);
});
test('连续魔棒不跨越间隔，全局魔棒接受容差',()=>{
  const pixels=Uint8ClampedArray.of(10,0,0,255,90,0,0,255,12,0,0,255);
  assert.equal(core.contains(core.magicWandSelection(pixels,3,1,0,0,2,true),2,0),false);
  assert.equal(core.contains(core.magicWandSelection(pixels,3,1,0,0,1,false),2,0),false);
  const selected=core.magicWandSelection(pixels,3,1,0,0,2,false);
  assert.deepEqual([...selected.mask],[1,0,1]);
});
test('套索扫描线排除外接矩形内的非选区像素',()=>{
  const selected=core.lassoSelection([point(0,0),point(4,0),point(0,4)],4,4);
  assert.equal(core.contains(selected,1,1),true);
  assert.equal(core.contains(selected,2,2),false);
});
test('直线、空心矩形、实心椭圆栅格化',()=>{
  const pixels=(tool,filled)=>{const result=[];core.rasterShape(tool,point(0,0),point(4,4),filled,(x,y)=>result.push(`${x}:${y}`));return result;};
  assert.deepEqual(pixels('line',false),['0:0','1:1','2:2','3:3','4:4']);
  assert.equal(pixels('rect',false).length,16);
  const ellipse=pixels('ellipse',true);
  assert.equal(ellipse.includes('0:0'),false);
  assert.equal(ellipse.includes('2:2'),true);
});
test('浮层旋转预览不改底图，提交可采用同一结果',()=>{
  const base=Uint8ClampedArray.of(10,0,0,255,20,0,0,255,0,0,0,0,0,0,0,0);
  const item=core.liftSelection(base,2,core.createRectSelection({x:0,y:0,w:2,h:1}));
  item.angle=90;
  const preview=core.renderFloating(base,2,2,item);
  assert.deepEqual([preview[0],preview[4],preview[8],preview[12]],[10,0,20,0]);
  assert.deepEqual([base[0],base[4],base[8],base[12]],[10,20,0,0]);
  item.angle=45;
  const rotated=core.renderFloating(base,2,2,item);
  assert.ok([...rotated].filter((_,index)=>index%4===3).every(alpha=>alpha===0||alpha===255));
});
test('确认浮层清空源区域并保留一次撤销，取消不改写',()=>{
  let base=Uint8ClampedArray.of(10,20,30,255,0,0,0,0,70,80,90,255);
  const original=base.slice(),history=[];
  const item=core.liftSelection(base,3,core.createRectSelection({x:0,y:0,w:1,h:1}));
  item.x=1;
  const save=()=>history.push(base.slice());
  assert.equal(core.finishFloatingEdit(base,3,1,item,false,save),base);
  assert.equal(history.length,0);
  base=core.finishFloatingEdit(base,3,1,item,true,save);
  assert.deepEqual([...base],[0,0,0,0,10,20,30,255,70,80,90,255]);
  assert.equal(history.length,1);
  base=history.pop();
  assert.deepEqual(base,original);
});

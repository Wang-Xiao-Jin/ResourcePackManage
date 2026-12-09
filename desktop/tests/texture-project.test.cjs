const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const {deflateSync}=require('node:zlib');
const Zip=require('adm-zip');
const format=require('../texture-project.cjs');
const core=require('../project.cjs');
const {encodePng}=require('../tools/codec.cjs');
const textureRef={projectId:'drawing',variantId:'default',sourceRevision:'r1',resourceKey:'assets/test/textures/leaf.png',layerId:'paint'};

function editorFunctions(names,context){
  const source=ts.createSourceFile('editor.ts',readFileSync(path.join(__dirname,'../ui/editor.ts'),'utf8'),ts.ScriptTarget.ES2022,true);
  const declarations=new Map();
  function visit(node){
    if(ts.isFunctionDeclaration(node)&&node.name&&names.includes(node.name.text))declarations.set(node.name.text,node.getText(source));
    if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&names.includes(node.name.text)&&node.initializer)
      declarations.set(node.name.text,`var ${node.getText(source)};`);
    ts.forEachChild(node,visit);
  }
  visit(source);
  const code=names.map(name=>declarations.get(name)).join('\n');
  vm.runInNewContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  return context;
}

function snapshot(){return {palette:[{rgba:[255,0,0,255],name:'红'}],exportSettings:{version:1,handler:'flatten',options:{}},doc:{width:1,height:1,
  layers:[{id:'group',parentId:null,kind:'group',name:'组',visible:true,locked:true,opacity:0.87654,blend:'screen'},
    {id:'paint',parentId:'group',kind:'layer',name:'绘制',visible:true,locked:false,opacity:0.98765,blend:'multiply'},
    {id:'ref',parentId:null,kind:'reference',name:'参考',visible:true,locked:false,opacity:1,blend:'normal'}],
  frames:[{id:'first',durationMs:80},{id:'second',durationMs:150}],
  cels:[{layerId:'paint',frameId:'first',bufferId:'shared',x:0,y:0,opacity:0.76543},{layerId:'ref',frameId:'first',bufferId:'shared',x:0,y:0,opacity:1},{layerId:'paint',frameId:'second',bufferId:'shared',x:0,y:0,opacity:1}],
  buffers:[{id:'shared',width:1,height:1,rgba:Uint8ClampedArray.of(255,0,0,255)}],tags:[{id:'tag',name:'往返',fromFrameIndex:0,toFrameIndex:1,direction:'pingpong'}]}};}

test('未导出工程覆盖目标时移除旧导出指纹，后续写入失败可恢复',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-export-record-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',folder='assets/test/textures/source',destination='assets/test/textures/destination';
  const original=`${folder}/icon.png`,target=`${destination}/source/icon.png`,second=`${folder}/second.png`;
  await core.create({root,name:'Export record',version});
  await fs.mkdir(path.join(root,'versions',version,folder),{recursive:true});
  const drawing=snapshot();
  await core.saveTextureProject(root,version,target,drawing);
  await core.exportTextureProject(root,version,target);
  const previous=(await core.readTextureProject(root,version,target)).lastExport;
  assert.ok(previous);
  drawing.palette[0].name='Moved';
  await core.saveTextureProject(root,version,original,drawing);
  await core.saveTextureProject(root,version,second,drawing);
  const draft={operation:'move',folder,destination},plan=await core.planDirectory(root,version,draft);
  const link=fs.link;
  const fault=t.mock.method(fs,'link',(from,to)=>{
    if(to.endsWith('second.rpmtex'))throw Object.assign(new Error('fixture fault'),{code:'EIO'});
    return link(from,to);
  });
  try{await assert.rejects(core.applyDirectory(root,version,draft,plan.signature,'overwrite'),{code:'EIO'});}
  finally{fault.mock.restore();}
  assert.deepEqual((await core.readTextureProject(root,version,target)).lastExport,previous);
  assert.deepEqual((await core.readTextureProject(root,version,original)).snapshot,drawing);
  const retry=await core.planDirectory(root,version,draft);
  await core.applyDirectory(root,version,draft,retry.signature,'overwrite');
  const moved=await core.readTextureProject(root,version,target);
  assert.equal(moved.lastExport,null);
  assert.deepEqual(moved.snapshot,drawing);
});

test('覆盖 PNG 保留绘制工程，目录重命名返回联动路径并迁移工程与伴生',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-texture-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',folder='assets/test/textures/sample',key=`${folder}/icon.png`;
  await core.create({root,name:'Drawing directory',version});
  await core.saveTextureProject(root,version,key,snapshot());
  const before=await core.exportTextureProject(root,version,key);
  assert.equal(before.conflict,false);
  const status=await core.importSourceState(root,version,key);
  const png=encodePng(1,1,Buffer.from([12,34,56,255]));
  await core.importSourceResource(root,version,key,png,null,{overwrite:true,expectedRevision:status.revision});
  assert.deepEqual((await core.readTextureProject(root,version,key)).snapshot,snapshot());
  const draft={operation:'rename',folder,name:'renamed'},plan=await core.planDirectory(root,version,draft);
  const result=await core.applyDirectory(root,version,draft,plan.signature);
  const renamed='assets/test/textures/renamed/icon.png';
  assert.ok(result.changes.some(change=>change.from===key&&change.to===renamed));
  assert.deepEqual(await core.listTextureProjects(root,version),[renamed]);
  assert.deepEqual(await core.readOriginalTexture(root,version,renamed),png);
  assert.ok((await core.readTextureProject(root,version,renamed)).lastExport);
  assert.ok((await core.readText(root,version,renamed+'.mcmeta')).text.includes('animation'));
  const destination='assets/test/textures/destination',own=path.join(root,'versions',version);
  await fs.mkdir(path.join(own,destination),{recursive:true});
  const addition={operation:'addFile',folder:'assets/test/textures/renamed',name:'notes.json'};
  const addPlan=await core.planDirectory(root,version,addition);
  assert.deepEqual(addPlan.documents,[]);
  await core.applyDirectory(root,version,addition,addPlan.signature);
  assert.deepEqual(await core.listTextureProjects(root,version),[renamed]);
  const move={operation:'move',folder:'assets/test/textures/renamed',destination};
  const movePlan=await core.planDirectory(root,version,move);
  const moved=`${destination}/renamed/icon.png`;
  const moveResult=await core.applyDirectory(root,version,move,movePlan.signature);
  assert.ok(moveResult.changes.some(change=>change.from===renamed&&change.to===moved));
  assert.deepEqual(await core.listTextureProjects(root,version),[moved]);
  assert.deepEqual((await core.readTextureProject(root,version,moved)).snapshot,snapshot());
  assert.ok((await core.readTextureProject(root,version,moved)).lastExport);
  assert.ok((await core.readText(root,version,moved+'.mcmeta')).text.includes('animation'));
});

test('RPMTEX 无损往返、严格拒绝坏数据和可注册导出器',()=>{
  const source=snapshot(),bytes=format.encode(source);assert.deepEqual(format.decode(bytes),source);
  const malformed=Buffer.from(bytes);malformed[7]=2;assert.throws(()=>format.decode(malformed),/版本/);
  assert.throws(()=>format.decode(bytes.subarray(0,-1)));assert.throws(()=>format.decode(Buffer.concat([bytes,Buffer.of(0)])),/压缩段/);
  const bad=snapshot();bad.doc.cels[0].bufferId='missing';assert.throws(()=>format.encode(bad),/引用/);
  bad.doc.width=4097;assert.throws(()=>format.encode(bad),/超限/);
  const cycle=snapshot();cycle.doc.layers[0].parentId='group';assert.throws(()=>format.encode(cycle),/循环/);
  const plan=format.runExportPipeline(source);assert.deepEqual(plan.frameDurationsMs,[80,150]);assert.equal(plan.height,2);assert.ok(plan.pixels[3]>0&&plan.pixels[3]<255);
  const exporter=(_,options)=>options;format.registerExporter('unit-plan',exporter);assert.equal(format.getExporter('unit-plan'),exporter);
  assert.ok(format.listExporters().includes('unit-plan'));assert.deepEqual(format.runExportPipeline(source,{version:1,handler:'unit-plan',options:{scale:2}}),{scale:2});
});

test('旧版 RPMTEX 可打开，原生工程保留自定义倍率、注释及稳定帧图层',()=>{
  const expected=snapshot(),{buffers,...doc}=expected.doc;
  const metadata=Buffer.from(JSON.stringify({schemaVersion:1,...doc,palette:expected.palette,
    exportSettings:expected.exportSettings,buffers:buffers.map(({rgba,...buffer})=>buffer)}));
  const prefix=Buffer.from([82,80,77,84,69,88,0,1,0,0,0,0]);
  prefix.writeUInt32LE(metadata.length,8);
  const legacy=Buffer.concat([prefix,metadata,deflateSync(buffers[0].rgba)]);
  assert.deepEqual(format.decode(legacy),expected);
  const largeLegacy=format.decode(legacy);
  largeLegacy.doc.width=4096;largeLegacy.doc.height=4096;
  assert.deepEqual(format.decode(format.encode(largeLegacy)),largeLegacy);

  const native=format.decode(legacy);
  native.metadata={template:{sourceKey:'archive:template',resourceKey:'assets/test/textures/leaf.png',
    sourceRevision:'r1',scale:1.375,sampling:'bilinear'},
    notes:[{id:'note',body:'/ 保留正文 C:\\文字\\示例.png',targets:[{...textureRef}]}],
    markers:[{id:'marker',reasonCode:'manual',sourceRef:{...textureRef},targetRef:{...textureRef},status:'open'}]};
  const reopened=format.decode(format.encode(native));
  assert.deepEqual(reopened,native);
  reopened.metadata.notes[0].targets[0].resourceKey=' C:\\private\\leaf.png';
  assert.throws(()=>format.encode(reopened));
  reopened.metadata.notes[0].targets[0]=textureRef;
  reopened.metadata.markers[0].originalSourceRef={...textureRef,resourceKey:'assets/../leaf.png'};
  assert.throws(()=>format.encode(reopened));
  reopened.metadata.markers[0].originalSourceRef={...textureRef,uvRect:{x:0,y:0,width:0,height:2}};
  assert.throws(()=>format.encode(reopened));
  const encoded=format.encode(native),headerSize=encoded.readUInt32LE(8);
  const invalidHeader=JSON.parse(encoded.subarray(12,12+headerSize));
  invalidHeader.metadata.markers[0].targetRef.resourceKey='\\\\private\\leaf.png';
  const modified=Buffer.from(JSON.stringify(invalidHeader)),modifiedPrefix=Buffer.from(encoded.subarray(0,12));
  modifiedPrefix.writeUInt32LE(modified.length,8);
  assert.throws(()=>format.decode(Buffer.concat([modifiedPrefix,modified,encoded.subarray(12+headerSize)])));
  native.metadata.template.sourceKey='C:\\private\\archive.jar';
  assert.throws(()=>format.encode(native));
});

test('尺寸对话框保留旧尺寸，改变尺寸时使用统一画布上限',()=>{
  const timelineSource=readFileSync(path.join(__dirname,'../ui/editor/timeline.ts'),'utf8'),runtime={};
  vm.runInNewContext(ts.transpileModule(timelineSource,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,runtime);
  const elements=new Map(),resizes=[],errors=[];
  const element=id=>{
    if(!elements.has(id))elements.set(id,{value:'',open:false,showModal(){this.open=true;},close(){this.open=false;}});
    return elements.get(id);
  };
  const noop=()=>{};
  const context=editorFunctions(['spriteSizeDialog','canvasSizeDialog'],{
    el:element,closePalPopovers:noop,currentKey:'old',width:3072,height:1536,doc:{buffers:[],cels:[]},
    document:{querySelectorAll:()=>[]},timeline:runtime.EditorCore.Timeline,
    cancelLevelsPreview:noop,pushFullUndo:noop,renderLayers:noop,renderFrames:noop,fitView:noop,renderAll:noop,
    showError:error=>errors.push(error.message),resizeCanvas:(...args)=>resizes.push(args),selection:null
  });
  for(const [dialog,prefix] of [['spriteSizeDialog','ss'],['canvasSizeDialog','cs']]){
    context[dialog]();
    assert.equal(element(`${prefix}-w`).max,'4096');
    element(`${prefix}-ok`).onclick();
    context[dialog]();
    element(`${prefix}-w`).value='4096';
    element(`${prefix}-h`).value='4097';
    element(`${prefix}-ok`).onclick();
    context[dialog]();
    element(`${prefix}-w`).value='4096';
    element(`${prefix}-h`).value='1024';
    element(`${prefix}-ok`).onclick();
  }
  assert.deepEqual(errors,['textureProject.error.canvasLimit','textureProject.error.canvasLimit']);
  assert.deepEqual(resizes,[[4096,1024,0,0],[4096,1024,0,0]]);
});

test('帧复制分配独立短 ID，4096 帧后新增与复制均保持原文档',()=>{
  const source=readFileSync(path.join(__dirname,'../ui/editor/timeline.ts'),'utf8');
  const context={structuredClone,Uint8ClampedArray};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  const timeline=context.EditorCore.Timeline,{doc}=snapshot(),originalId='x'.repeat(256);
  doc.buffers[0].id=originalId;
  for(const cel of doc.cels)cel.bufferId=originalId;
  doc.buffers.push({id:'buffer-copy-1',width:1,height:1,rgba:Uint8ClampedArray.of(0,0,0,0)});
  const copied=timeline.duplicateFrame(doc,'first','f'.repeat(256));
  const bufferIds=new Set(doc.cels.filter(cel=>cel.frameId===copied.id).map(cel=>cel.bufferId));
  assert.equal(bufferIds.size,1);
  const [bufferId]=bufferIds;
  assert.ok(bufferId.length<=256&&bufferId!==originalId&&bufferId!=='buffer-copy-1');
  while(doc.frames.length<4096)doc.frames.push({id:`frame-${doc.frames.length}`,durationMs:80});
  const before=structuredClone(doc);
  assert.throws(()=>timeline.addFrame(doc,{id:'overflow',durationMs:80}),/frameLimit/);
  assert.throws(()=>timeline.duplicateFrame(doc,'first','overflow'),/frameLimit/);
  assert.deepEqual(structuredClone(doc),before);
});

test('像素预算拒绝时笔触报告失败，浮动选区、像素及历史保持原状',()=>{
  const floating={x:3,y:0},selection={bbox:{x:0,y:0,w:1,h:1}},cel={bufferId:'cell',x:0,y:0};
  const buffer={width:1,height:1,rgba:Uint8ClampedArray.of(255,0,0,255)};
  const proposed=Uint8ClampedArray.of(0,0,0,0,0,0,255,255);
  const errors=[];
  const context={floating,selection,pending:null,width:2,height:1,doc:{cels:[cel]},writable:()=>true,
    activeCel:()=>cel,getBuffer:()=>buffer,activePixels:()=>new Uint8ClampedArray(8),
    timeline:{checkCanvas(){},checkPixelGrowth(){throw new Error('budget');}},
    showError:error=>errors.push(error.message),
    EditorCore:{finishFloatingEdit(base,width,height,item,commit,saveUndo){saveUndo();return proposed;},
      applyInkCandidate:pixels=>pixels.set(proposed)}};
  context.pushUndo=()=>{context.pending={kind:'pixels'};};
  editorFunctions(['finishFloating','commitCandidate','writePixels'],context);
  assert.equal(context.finishFloating(true),false);
  assert.equal(context.commitCandidate({changed:true}),false);
  assert.deepEqual(errors,['budget','budget']);
  assert.equal(context.pending,null);
  assert.equal(context.floating,floating);
  assert.equal(context.selection,selection);
  assert.deepEqual(Array.from(buffer.rgba),[255,0,0,255]);
});

test('通过槽别名读取图层和选区，无副作用检查目标并导出同步后的当前帧',async()=>{
  const {doc}=snapshot(),selection={bbox:{x:0,y:0,w:1,h:1}},tab={doc,activeFrame:0,activeLayerId:'paint',selection:null};
  const exported=[];
  let syncs=0,commitAllowed=true;
  const context={currentKey:'actual-tab',activeFrame:1,activeLayerId:'ref',selection,doc,
    modelPixelTab:key=>key==='alias'?{key:'actual-tab',tab}:null,finishFloating:()=>commitAllowed,
    saveCurrentTab(){syncs++;tab.activeFrame=1;},
    document:{createElement:()=>({toBlob:callback=>callback('png')})},
    drawFrame(canvas,document,frame){exported.push(frame);return canvas;}};
  editorFunctions(['getTextureTarget','hasTextureTarget','exportTextureFrame'],context);
  assert.equal(context.getTextureTarget('alias').layerId,'ref');
  assert.equal(context.getTextureTarget('alias').frameId,'second');
  const target=context.getTextureTarget('alias');
  target.uvRect.w=2;
  assert.equal(selection.bbox.w,1);
  assert.equal(context.hasTextureTarget('alias',{layerId:'paint',frameId:'second'}),true);
  assert.equal(context.hasTextureTarget('alias',{layerId:'gone'}),false);
  assert.equal(context.hasTextureTarget('alias',{uvRect:{x:1,y:0,w:1,h:1}}),false);
  assert.equal(syncs,0);
  assert.equal(await context.exportTextureFrame('alias','gone'),null);
  assert.equal(await context.exportTextureFrame('alias'),'png');
  assert.equal(await context.exportTextureFrame('alias','first'),'png');
  commitAllowed=false;
  assert.equal(await context.exportTextureFrame('alias'),null);
  assert.deepEqual(exported,['second','first']);
  assert.equal(syncs,2);
});

test('选择帧只导出该帧的可见像素，排除参考层和工程私有内容',()=>{
  const project=snapshot();
  project.doc.buffers.push({id:'blue',width:1,height:1,rgba:Uint8ClampedArray.of(0,0,255,255)});
  project.doc.cels[2].bufferId='blue';
  project.doc.cels.push({layerId:'ref',frameId:'second',bufferId:'shared',x:0,y:0,opacity:1});
  project.metadata={notes:[{id:'note',body:'private-note'}],markers:[{id:'marker',reasonCode:'private-marker'}]};
  const {width,height,pixels,frameDurationsMs}=format.runExportPipeline(project,{version:1,handler:'flatten',options:{frameId:'second'}});
  assert.deepEqual([width,height,Array.from(pixels),frameDurationsMs],[1,1,[0,0,255,221],[150]]);
  const png=encodePng(width,height,pixels);
  assert.ok(!png.includes('private-note')&&!png.includes('private-marker'));
  assert.throws(()=>format.runExportPipeline(project,{version:1,handler:'flatten',options:{frameId:'missing'}}));
});

test('大画布预算在新建像素块、扩帧及重采样分配前生效',()=>{
  const source=readFileSync(path.join(__dirname,'../ui/editor/timeline.ts'),'utf8');
  const context={structuredClone,Uint8ClampedArray};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  const timeline=context.EditorCore.Timeline;
  assert.doesNotThrow(()=>timeline.checkCanvas(4096,4096));
  assert.doesNotThrow(()=>timeline.checkNewCanvas(3000,3000));
  assert.throws(()=>timeline.checkNewCanvas(3000,3001),/canvasLimit/);
  assert.throws(()=>timeline.checkCanvas(4097,1),/canvasLimit/);
  const {doc}=snapshot();
  doc.width=4096;doc.height=1024;
  const cel=timeline.createCel(doc,'ref','second','large');
  const largeBuffer=doc.buffers.find(buffer=>buffer.id===cel.bufferId);
  const full={...doc,buffers:[...doc.buffers,...Array.from({length:6},(_,index)=>({...largeBuffer,id:`stored-${index}`}))]};
  assert.throws(()=>timeline.checkPixelGrowth(full,largeBuffer.rgba.byteLength),/decompressionLimit/);
  assert.throws(()=>timeline.duplicateFrame(full,'second','third'),/decompressionLimit/);
  assert.deepEqual(full.frames.map(frame=>frame.id),['first','second']);
  const rgba=largeBuffer.rgba;
  rgba.set([1,2,3,255]);
  const history=new timeline.History();
  history.push(timeline.newCelChange(doc,cel));
  assert.equal(history.undo(doc),true);
  assert.equal(history.redo(doc),true);
  assert.deepEqual(Array.from(doc.buffers.find(buffer=>buffer.id===cel.bufferId).rgba.subarray(0,4)),[1,2,3,255]);
  const samples=Uint8ClampedArray.of(255,0,0,255,0,0,255,0);
  assert.deepEqual(Array.from(timeline.resample(samples,2,1,3,1,'nearest').slice(4,8)),[0,0,255,0]);
  assert.deepEqual(Array.from(timeline.resample(samples,2,1,3,1,'bilinear').slice(4,8)),[255,0,0,128]);
  assert.throws(()=>timeline.resample(samples,2,1,4096,4097,'nearest'),/canvasLimit/);
});

test('RPMTEX 版本隔离、外改冲突、贴图操作联动及新旧 ZIP 排除',async()=>{
  const temp=path.resolve(os.tmpdir()),base=await fs.mkdtemp(path.join(temp,'rpm-tex-')),root=path.join(base,'project');
  const key='assets/minecraft/textures/block/source.png',version='1.21.3';
  try{
    await core.create({root,name:'测试',version});await core.addVersion(root,'1.21.4',46);
    await core.saveTextureProject(root,version,key,snapshot());assert.deepEqual(await core.listTextureProjects(root,version),[key]);assert.deepEqual(await core.listTextureProjects(root,'1.21.4'),[]);
    await core.switchVersion(root,version);
    assert.equal((await core.exportTextureProject(root,version,key)).conflict,false);
    const png=await core.locateTexture(root,key);await fs.writeFile(png,'外改');assert.equal((await core.readTextureProject(root,version,key)).conflict,true);
    assert.equal((await core.exportTextureProject(root,version,key)).conflict,true);
    await assert.rejects(core.saveTextureProject(root,version,key,{doc:{width:0}}));assert.equal(await fs.readFile(png,'utf8'),'外改');
    assert.equal((await core.exportTextureProject(root,version,key,{forceOverwrite:true})).conflict,false);
    const copy=(await core.operateTexture(root,key,'copy')).nextKey;assert.ok(await core.hasTextureProject(root,version,copy));assert.equal((await core.readTextureProject(root,version,copy)).conflict,false);
    const renamed=(await core.operateTexture(root,key,'rename',{name:'other'})).nextKey;assert.ok(!await core.hasTextureProject(root,version,key));
    const moved=(await core.operateTexture(root,renamed,'move',{namespace:'test',directory:'item'})).nextKey;
    assert.ok(await core.hasTextureProject(root,version,moved));await core.operateTexture(root,moved,'delete');assert.ok(!await core.hasTextureProject(root,version,moved));
    const privateDir=path.join(path.dirname(png),'.rpm-projects');await fs.mkdir(privateDir);await fs.writeFile(path.join(privateDir,'hidden.png'),'secret');await fs.writeFile(png.replace(/\.png$/,'.rpmtex'),'private');
    const zip=path.join(base,'new.zip');await core.exportZip(root,zip);assert.ok(new Zip(zip).getEntries().every(entry=>!/\.rpm-projects|\.rpmtex/.test(entry.entryName)));
    const old=path.join(base,'old'),pack=path.join(old,'pack');await fs.mkdir(path.join(pack,'.rpm-projects'),{recursive:true});
    await fs.writeFile(path.join(old,core.manifest),JSON.stringify({name:'旧版',version}));await fs.writeFile(path.join(pack,'pack.mcmeta'),' {"pack":{}}');
    await fs.writeFile(path.join(pack,'.rpm-projects','secret.png'),'secret');await fs.writeFile(path.join(pack,'sample.rpmtex'),'private');
    const legacyZip=path.join(base,'old.zip');await core.exportZip(old,legacyZip);assert.deepEqual(new Zip(legacyZip).getEntries().map(entry=>entry.entryName),['pack.mcmeta']);
  }finally{assert.equal(path.dirname(base),temp);await fs.rm(base,{recursive:true,force:true});}
});

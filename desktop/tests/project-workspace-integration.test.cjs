const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const Zip=require('adm-zip');
const core=require('../project.cjs');
const {localizedError}=require('../locales.cjs');
const {archiveSource,mediaLimit,mixTemplateSources,resolveTemplateReaders,resourceKind,previewBytes,templateKey}=require('../resource-sources.cjs');
const {sameSource,sourceRef,digestBytes}=require('../source-catalog.cjs');
const {encodePng}=require('../tools/codec.cjs');
const textureProject=require('../texture-project.cjs');
const {createRequire}=require('node:module');
const {createModelService}=require('../models/index.cjs');
const {previewJavaBedrockConversion,exportJavaBedrockConversion,resolveJavaBedrockPreviewResource}=require('../conversion.cjs');
const {migrateUv,portableJson,exportJavaBedrockReport}=require('../java-bedrock-conversion.cjs');
const {mergeProjectMarkers}=require('../project-notes.cjs');
const ts=require('typescript');

test('固定 Java 包预览有效资源并导出锁定的基岩草案', async context => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-java-bedrock-'));
  context.after(() => fs.rm(folder, { recursive: true, force: true }));
  const sourcePath = path.join(folder, 'source.zip');
  const destination = path.join(folder, 'converted.mcpack');
  const texture = 'assets/sample/textures/block/test.png';
  const model = 'assets/sample/models/block/test.json';
  const state = 'assets/sample/blockstates/test.json';
  const original = encodePng(2, 2, new Uint8Array(16).fill(200));
  const pack = new Zip();
  pack.addFile('pack.mcmeta', Buffer.from(JSON.stringify({ pack: { pack_format: 15, description: 'Sample' } })));
  pack.addFile(texture, original);
  pack.addFile(model, Buffer.from(JSON.stringify({
    textures: { base: 'sample:block/test' },
    elements: [{ from: [1, 2, 3], to: [5, 7, 9], faces: { north: { texture: '#base', uv: [0, 0, 16, 16] } } }],
  })));
  pack.addFile(state, Buffer.from('{"variants":{}}'));
  await fs.writeFile(sourcePath, pack.toBuffer());
  const request = { sourcePath, target: 'bedrock', targetVersion: '1.21.0' };
  const first = await previewJavaBedrockConversion(request);
  const overrides = { packName: 'Fixed fixture', manifestVersion: [2, 1, 0],
    mappings: { [texture]: { textureAlias: 'fixture_texture', path: 'textures/blocks/fixture.png' },
      [model]: { geometryId: 'geometry.sample.fixture' } } };
  const next = await previewJavaBedrockConversion({ ...request, draft: first.draft, overrides });
  assert.notEqual(next.draft.headerUuid, next.draft.moduleUuid);
  assert.equal(next.draft.headerUuid, first.draft.headerUuid);
  assert.equal(next.draft.moduleUuid, first.draft.moduleUuid);
  assert.equal(next.report.resources.find(row => row.source.resourceKey === state).status, 'manual');
  await assert.rejects(exportJavaBedrockConversion({ planId: next.planId, destination }), /请确认/);
  pack.updateFile(texture, encodePng(2, 2, new Uint8Array(16)));
  await fs.writeFile(sourcePath, pack.toBuffer());
  const exported = await exportJavaBedrockConversion({ planId: next.planId, destination, confirmed: true });
  const result = new Zip(await fs.readFile(destination));
  assert.deepEqual(result.readFile('textures/blocks/fixture.png'), original);
  const manifest = JSON.parse(result.readAsText('manifest.json'));
  assert.equal(manifest.header.name, 'Fixed fixture');
  assert.deepEqual(manifest.header.version, [2, 1, 0]);
  assert.equal(manifest.modules[0].uuid, first.draft.moduleUuid);
  assert.equal(JSON.parse(result.readAsText('textures/terrain_texture.json')).texture_data.fixture_texture.textures, 'textures/blocks/fixture');
  const geometry = JSON.parse(result.readAsText('models/sample/block/test.geo.json'))['minecraft:geometry'][0];
  assert.equal(geometry.description.identifier, 'geometry.sample.fixture');
  assert.equal(JSON.parse(await fs.readFile(exported.reportPath, 'utf8')).snapshotId, next.report.snapshotId);
  assert.equal((await fs.readFile(exported.reportPath, 'utf8')).includes(JSON.stringify(sourcePath).slice(1, -1)), false);
  assert.deepEqual(JSON.parse(portableJson({
    association: {key: sourcePath}, overrides: {mappings: {[sourcePath]: {}, [texture]: {path: '/private/image.png'}}},
  })), {association: {}, overrides: {mappings: {[texture]: {}}}});

  const mapped = 'textures/blocks/fixture.png';
  const entry = (channel, value) => ({
    ref: sourceRef({ sourceId: channel, edition: 'bedrock', distribution: 'local', gameVersion: '1.21.20',
      channel, revision: channel, digest: digestBytes(value) }),
    keys: [mapped], read: () => value,
  });
  const current = encodePng(2, 2, new Uint8Array(16));
  const baseBedrock = entry('release', original);
  const patch = entry('local', current);
  const neteaseBaseline = {
    neteaseVersion: '3.4', baseBedrock: baseBedrock.ref, deltaLayers: [{ kind: 'patch', reader: patch }],
  };
  const merged = await previewJavaBedrockConversion({
    ...request, target: 'netease', targetVersion: '3.4', overrides, resourceKeys: [texture],
  }, { baseBedrock, neteaseBaseline });
  assert.equal(merged.report.targetCoverage, null);
  assert.deepEqual(merged.draft.minEngineVersion, [1, 21, 20]);
  assert.equal(merged.report.resources[0].difference, 'unchanged');

  const geometryPath = 'models/sample/block/test.geo.json';
  const cube = geometry.bones.find(bone => bone.cubes?.length).cubes[0];
  cube.uv.east = { uv: [0, 0], uv_size: [8, 8] };
  const baselineFiles = new Map([
    [mapped, original],
    [geometryPath, Buffer.from(JSON.stringify({ format_version: '1.12.0', 'minecraft:geometry': [geometry] }))],
  ]);
  const targetReader = { keys: [...baselineFiles.keys()], read: key => baselineFiles.get(key) };
  const changedUv = await previewJavaBedrockConversion({ ...request, draft: next.draft, resourceKeys: [texture] }, { targetReader });
  assert.equal(changedUv.report.resources.length, 1);
  assert.equal(changedUv.report.resources.find(row => row.source.resourceKey === texture).status, 'manual');
  assert.ok(changedUv.markers.some(marker => marker.reasonCode === 'uv-new-face' && marker.targetRef.faceId === 'west'));
  const locate = { draftId: changedUv.draft.id };
  assert.deepEqual(Buffer.from(resolveJavaBedrockPreviewResource({ ...locate, resourceKey: mapped, side: 'target' }).bytes), original);
  assert.deepEqual(Buffer.from(resolveJavaBedrockPreviewResource({ ...locate, resourceKey: texture, side: 'source', variantId: 'java' }).bytes), current);
  const templateOutput = path.join(folder, 'uv-review.mcpack');
  await exportJavaBedrockConversion({ planId: changedUv.planId, destination: templateOutput, confirmed: true });
  const reviewPack = new Zip(await fs.readFile(templateOutput));
  assert.deepEqual(reviewPack.readFile(mapped), original);
  assert.equal(reviewPack.getEntry(geometryPath), null);
  const noGeometry = await previewJavaBedrockConversion({ ...request, draft: next.draft, resourceKeys: [texture] }, {
    targetReader: { keys: [mapped], read: () => original },
  });
  assert.equal(noGeometry.markers[0].reasonCode, 'uv-target-geometry');
  assert.deepEqual(Buffer.from(resolveJavaBedrockPreviewResource({ ...locate, resourceKey: mapped }).bytes), original);

  const rulePath = 'textures/blocks/from_rule.png';
  const graph = {
    id: 'fixture-map', kind: 'conversion', scope: { resourceKey: texture }, priority: 100, entryNodeId: 'map',
    nodes: [
      { id: 'map', op: 'mapPath', params: { mapping: { [texture]: rulePath } } },
      { id: 'marker', op: 'createMarker', params: { marker: { reasonCode: 'fixture-marker', region: { x: 0, y: 0, width: 1, height: 1 } } } },
      { id: 'return', op: 'return', params: {} },
    ],
    edges: [
      { fromNode: 'map', fromPort: 'true', toNode: 'marker', toPort: 'in', order: 0 },
      { fromNode: 'marker', fromPort: 'next', toNode: 'return', toPort: 'in', order: 0 },
    ],
  };
  const badGraph = { ...graph, id: 'fixture-invalid', entryNodeId: 'missing' };
  const plugin = await previewJavaBedrockConversion({ ...request, draft: first.draft, resourceKeys: [texture] }, {
    snapshot: { id: 'fixture', history: [], conversion: [graph, badGraph], search: [] },
  });
  assert.equal(plugin.report.resources[0].target, rulePath);
  assert.equal(plugin.report.ruleDiagnostics[0].id, 'fixture-invalid');
  assert.equal(plugin.markers[0].reasonCode, 'fixture-marker');
  assert.equal(plugin.markers[0].sourceRef.resourceKey, texture);
  assert.equal(plugin.markers[0].targetRef.resourceKey, rulePath);
  assert.deepEqual(Buffer.from(resolveJavaBedrockPreviewResource({ draftId: plugin.draft.id, resourceKey: rulePath }).bytes), current);
  assert.equal(JSON.stringify(plugin).includes(sourcePath.replaceAll('\\', '\\\\')), false);
  const badTexture = await previewJavaBedrockConversion({ ...request, draft: next.draft, resourceKeys: [texture] }, {
    targetReader: { keys: [mapped], read: () => Buffer.from('invalid PNG') },
  });
  assert.ok(badTexture.report.resources[0].reasons.includes('uv-target-texture-unreadable'));
  const badDestination = path.join(folder, 'bad-baseline.mcpack');
  await exportJavaBedrockConversion({ planId: badTexture.planId, destination: badDestination, confirmed: true });
  assert.equal(new Zip(await fs.readFile(badDestination)).getEntry(mapped), null);
  const marker = changedUv.markers.find(entry => entry.targetRef.resourceKey === mapped);
  assert.deepEqual(Buffer.from(resolveJavaBedrockPreviewResource({ ...locate, ...marker.targetRef }).bytes), original);
  assert.equal(resolveJavaBedrockPreviewResource({ ...locate, ...marker.targetRef, variantId: '1.21.1' }), null);
  const withoutHistory = await previewJavaBedrockConversion({ ...request, draft: changedUv.draft,
    notes: {markers: changedUv.markers}, resourceKeys: [model] });
  assert.deepEqual(withoutHistory.markers, []);
  const atlasConflict = await previewJavaBedrockConversion({ ...request, resourceKeys: [texture],
    overrides: {mappings: {[texture]: {path: 'textures/terrain_texture.json/icon.png'}}} });
  assert.ok(atlasConflict.report.conflicts.some(conflict => conflict.reason === 'path-prefix-collision'));
  const sourceFolder = path.join(folder, 'source-directory');
  await fs.mkdir(sourceFolder);
  pack.extractAllTo(sourceFolder);
  const standalone = await previewJavaBedrockConversion({ ...request, sourcePath: sourceFolder });
  await assert.rejects(exportJavaBedrockConversion({
    planId: standalone.planId, destination: path.join(sourceFolder, 'inside.mcpack'), confirmed: true,
  }), /请导出/);
  const sourceModel = path.join(sourceFolder, model);
  const sourceModelBytes = await fs.readFile(sourceModel);
  await assert.rejects(exportJavaBedrockReport(standalone.planId, sourceModel), /请导出/);
  await assert.rejects(exportJavaBedrockReport(standalone.planId, sourcePath), {code: 'EEXIST'});
  assert.deepEqual(await fs.readFile(sourceModel), sourceModelBytes);
});

test('UV 变化保留目标模板，重跑保留人工标记状态', () => {
  const sourceRef = { projectId: 'sample', variantId: 'java', sourceRevision: 'source-1', resourceKey: 'source.png' };
  const targetRef = { projectId: 'draft', variantId: 'bedrock', sourceRevision: 'target-1', resourceKey: 'target.png' };
  const face = { partId: 'body', faceId: 'north', orientation: '+z', uv: [0, 0, 1, 1] };
  const sourcePixels = { width: 2, height: 1, data: Uint8Array.of(100, 0, 0, 255, 0, 0, 0, 0) };
  const targetTemplate = { width: 2, height: 1, data: new Uint8Array(8) };
  const equivalent = { ...face, uv: [1, 0, 2, 1] };
  const input = { sourceFaces: [face], sourcePixels, targetTemplate, sourceRef, targetRef, ruleRevision: 'rules-1' };
  const migrated = migrateUv({ ...input, targetFaces: [equivalent] });
  assert.equal(migrated.pixels.data[4], 100);
  assert.deepEqual(migrated.markers, []);
  const targetFaces = [{ ...equivalent, mirror: true }, { ...face, partId: 'new' }];
  const pending = migrateUv({ ...input, targetFaces });
  assert.equal(pending.pixels, targetTemplate);
  assert.equal(pending.sourcePixels, sourcePixels);
  assert.deepEqual(pending.markers.map(marker => marker.reasonCode), ['uv-orientation', 'uv-new-face']);
  assert.deepEqual(pending.markers[0].region, { x: 1, y: 0, width: 1, height: 1 });
  const saved = { markers: [{ ...pending.markers[0], status: 'resolved', noteId: 'manual-fix' }, pending.markers[1]] };
  const rerun = mergeProjectMarkers(saved, migrateUv({ ...input, targetFaces }).markers);
  assert.equal(rerun.markers.length, 2);
  assert.equal(rerun.markers[0].status, 'resolved');
  assert.equal(rerun.markers[0].noteId, 'manual-fix');
  const ambiguous = migrateUv({ ...input, sourceFaces: [face, face], targetFaces: [equivalent] });
  assert.equal(ambiguous.markers[0].reasonCode, 'uv-ambiguous-face');
});

async function actionsFor(data){
  const file=path.join(__dirname,'../main.cjs');
  const source=await fs.readFile(file,'utf8');
  const section=(first,last)=>{
    const start=source.indexOf(first),end=source.indexOf(last,start+first.length);
    assert.ok(start>=0&&end>start,first);
    return source.slice(start,end);
  };
  return vm.runInNewContext([
    section('const localTextures=','async function textureOperation'),
    section('async function localTemplateArchive','function resizeResourceThumbnail'),
    section('async function withTextureIdentity','async function writeTextureMeta'),
    '({',
    section("  async 'creator:texture-template-pick'","  async 'source:neteaseDiff'"),
    section("  'project:notes-read'","  async 'project:texture-project-list'"),
    section("  'resource:sourcePreview'","  'resource:sourceThumbnails'"),
    section("  async 'local:open'","  async 'spritesheet:import'"),
    'applyProjectNotesChange,',
    '})',
  ].join('\n'),{require:createRequire(file),path,fs,core,localizedError,archiveSource,mediaLimit,sameSource,Buffer,
    mixTemplateSources,resolveTemplateReaders,resourceKind,previewBytes,templateKey,
    t:key=>key,sourceFiles:new Set(),...data},{filename:file});
}

test('空白贴图入口创建可取消另存的本地工程，并保留画布尺寸和背景',async()=>{
  const source=await fs.readFile(path.join(__dirname,'../ui/editor.ts'),'utf8');
  const start=source.indexOf('function createBlankTexture('),end=source.indexOf('async function previewTextureTemplate(',start);
  assert.ok(start>=0&&end>start);
  const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const create=vm.runInNewContext(`${code}\ncreateBlankTexture;`,{
    crypto:require('node:crypto'),open:async options=>options,
  });
  const options=await create({width:24,height:48,background:'#ffffff',displayName:'Blank'});
  assert.equal(options.source,'untitled');
  assert.equal(options.nativeTextureProject,true);
  assert.equal(options.initDirty,true);
  assert.equal(options.initWidth,24);
  assert.equal(options.initHeight,48);
  assert.equal(options.initBg,'#ffffff');
  const actions=await actionsFor({dialog:{showSaveDialog:async()=>({canceled:true})},window:{}});
  assert.equal(await actions['local:pick-save']('Blank.rpmtex','rpmtex'),null);
});

test('ZIP 模板通过原生授权入口读取，独立贴图另存和重开保留帧标注与可移植来源',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-workspace-ipc-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const input=path.join(folder,'template.jar'),output=path.join(folder,'texture.rpmtex');
  const resourceKey='assets/test/textures/block/tile.png';
  const png=encodePng(1,1,Uint8Array.of(20,40,60,255));
  const zip=new Zip();
  zip.addFile(resourceKey,png);
  zip.writeZip(input);
  const actions=await actionsFor({choose:async()=>input,window:{},dialog:{
    showSaveDialog:async(_window,options)=>{
      assert.equal(options.filters[0].extensions[0],'rpmtex');
      return {canceled:false,filePath:output};
    },
    showOpenDialog:async()=>({canceled:false,filePaths:[output]}),
  }});
  const picked=await actions['creator:texture-template-pick']();
  assert.equal(picked.sourceKey,'template.jar');
  assert.equal(picked.keys[0],resourceKey);
  assert.equal(await actions['creator:texture-template-read'](picked.ref,picked.root,resourceKey),
    `data:image/png;base64,${png.toString('base64')}`);
  const target={projectId:'standalone-texture',variantId:'default',sourceRevision:'workspace',resourceKey:'texture',
    layerId:'layer',frameId:'frame',uvRect:{x:0,y:0,width:1,height:1}};
  const annotations=await actions['creator:texture-notes-change']({}, {kind:'saveNote',body:'Tile',target});
  const snapshot={doc:{width:1,height:1,
    layers:[{id:'layer',name:'Paint',parentId:null,kind:'layer',visible:true,locked:false,opacity:1,blend:'normal'}],
    frames:[{id:'frame',durationMs:100}],cels:[],buffers:[],tags:[]},
  metadata:{...annotations,template:{sourceKey:picked.sourceKey,sourceRevision:picked.ref.revision,resourceKey,scale:1,sampling:'nearest'}}};
  await assert.rejects(actions['local:save'](output,{snapshot}),{messageKey:'main.error.authorizeSave'});
  const authorized=await actions['local:pick-save']('texture.rpmtex','rpmtex');
  await actions['local:save'](authorized.filePath,{snapshot});
  const [opened]=await actions['local:open']();
  assert.equal(opened.snapshot.doc.width,1);
  assert.equal(opened.snapshot.metadata.template.sourceKey,'template.jar');
  assert.deepEqual(opened.snapshot.metadata.notes[0].targets[0],target);
});

test('包备忘录按引用变体读取资源，写入和重绑保留目标坐标及原始来源',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-notes-ipc-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const root=path.join(folder,'project'),currentVersion='1.21.3',targetVersion='1.21.4';
  const resourceKey='assets/test/textures/block/tile.png',region={x:0,y:0,width:1,height:1};
  await core.create({root,name:'Fixture',version:currentVersion});
  await core.addVersion(root,targetVersion,core.versions[targetVersion]);
  await core.switchVersion(root,targetVersion);
  await core.saveTexture(root,resourceKey,encodePng(1,1,new Uint8Array(4)));
  await core.switchVersion(root,currentVersion);
  const actions=await actionsFor({project:root,projectVersion:currentVersion});
  const ctx={root,version:currentVersion};
  const target={projectId:(await core.inspect(root)).projectId,variantId:targetVersion,sourceRevision:'fixture',resourceKey};
  const removed={...target,resourceKey:'assets/test/textures/block/removed.png'};
  assert.equal((await actions['project:notes-locate'](ctx,target,region)).missing,false);
  assert.equal((await actions['project:notes-locate'](ctx,{...target,variantId:currentVersion})).missing,true);
  assert.equal((await actions['project:notes-locate'](ctx,removed,region)).region.width,1);
  await core.saveProjectNotes(root,{markers:[{id:'marker',reasonCode:'fixture',sourceRef:target,targetRef:removed,
    ruleRevision:'fixture',region,status:'open'}]});
  await actions['project:notes-write'](ctx,{kind:'rebindMarker',id:'marker',side:'targetRef',target});
  const saved=await actions['project:notes-write'](ctx,{kind:'markerStatus',id:'marker',status:'resolved'});
  assert.equal(saved.markers[0].status,'resolved');
  assert.deepEqual(saved.markers[0].targetRef,target);
  assert.deepEqual(saved.markers[0].originalTargetRef,removed);
  assert.equal((await core.inspect(root)).version,currentVersion);
  const notesFile=path.join(root,'.rpm-projects','notes.json');
  await fs.writeFile(notesFile,JSON.stringify({...saved,notes:[{
    id:'legacy',body:'Legacy location',targets:[{...target,projectId:root}],
    createdAt:'2026-12-05T00:00:00Z',updatedAt:'2026-12-05T00:00:00Z',
  }]}));
  const moved=path.join(folder,'moved');
  await fs.rename(root,moved);
  assert.equal((await core.inspect(moved)).projectId,target.projectId);
  const reopened=await actionsFor({project:moved,projectVersion:currentVersion});
  const movedContext={root:moved,version:currentVersion};
  const migrated=(await reopened['project:notes-read'](movedContext)).notes[0].targets[0];
  assert.deepEqual(migrated,target);
  assert.equal((await reopened['project:notes-locate'](movedContext,migrated)).missing,false);
});

test('包模型二维标签的笔记入口通过包 IPC 保存槽位、帧和选区',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-pack-slot-notes-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.4';
  await core.create({root,name:'Fixture',version});
  const current=await core.inspect(root);
  const actions=await actionsFor({project:root,projectVersion:version});
  const modelTarget={projectId:current.projectId,variantId:version,sourceRevision:'workspace',
    resourceKey:'assets/test/models/block/tile.json',slotId:'base'};
  const source=await fs.readFile(path.join(__dirname,'../ui/app.ts'),'utf8');
  const start=source.indexOf('function packNoteTarget('),end=source.indexOf('function createResourceBrowser(',start);
  assert.ok(start>=0&&end>start);
  const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const entries=new Map();
  vm.runInNewContext(code,{
    current,resourceSelection:'',activeKey:'',inspectorTemplateSource:null,textureProjects:new Set(),
    element:()=>({hidden:false}),click:(id,handler)=>entries.set(id,handler),
    window:{creatorWorkspace:{getActiveNotesTarget:()=>modelTarget},pixelEditor:{
      activeKey:()=> 'slot-canvas',
      getActiveModelViewId:()=>null,
      getModelSlotOwner:()=>({docId:'model',slot:'base',packRoot:root,packVersion:version}),
      getTextureTarget:()=>({layerId:'paint',frameId:'frame-2',uvRect:{x:1,y:2,w:3,h:4}}),
    }},
    request:(action,...args)=>actions[action](...args),
    openNotesDrawer:drawer=>drawer.write({kind:'saveNote',body:'Slot note',target:drawer.currentTarget()}),
  });
  await entries.get('creator-project-notes')();
  const reopened=await core.readProjectNotes(root);
  assert.deepEqual(reopened.notes.map(note=>[note.body,note.targets]),[['Slot note',[{
    ...modelTarget,layerId:'paint',frameId:'frame-2',uvRect:{x:1,y:2,width:3,height:4},
  }]]]);
});

test('同一来源 ID 换用不同模板后旧定位失效，新预览使用实际修订',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-template-revision-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const root=path.join(folder,'pack'),version='1.21.4';
  const resourceKey='assets/test/textures/block/tile.png';
  const archives=['one','two'].map(name=>path.join(folder,`${name}.zip`));
  for(const [index,file] of archives.entries()){
    const zip=new Zip();
    zip.addFile(resourceKey,encodePng(1,1,Uint8Array.of(index,0,0,255)));
    zip.writeZip(file);
  }
  await core.create({root,name:'Fixture',version});
  const projectId=(await core.inspect(root)).projectId;
  const sourceId='fixture';
  const select=file=>core.updateTemplateSources(root,version,{legacy:[sourceId],upsert:[
    {id:sourceId,kind:'zip',name:'Fixture',path:file},
  ]});
  await select(archives[0]);
  const actions=await actionsFor({project:root,projectVersion:version,resourceDirectories:{permits:async()=>true}});
  const ctx={root,version},source={kind:'template',id:sourceId};
  const first=await actions['resource:sourcePreview'](ctx,source,resourceKey);
  const ref={projectId,variantId:version,sourceId,sourceRevision:first.revision,resourceKey};
  assert.equal((await actions['project:notes-locate'](ctx,ref)).missing,false);
  await core.updateTemplateSources(root,version,{upsert:[
    {id:sourceId,kind:'zip',name:'Fixture',path:archives[1]},
  ]});
  const second=await actions['resource:sourcePreview'](ctx,source,resourceKey);
  assert.notEqual(first.revision,second.revision);
  assert.equal((await actions['project:notes-locate'](ctx,ref)).missing,true);
  assert.equal((await actions['project:notes-locate'](ctx,{...ref,sourceRevision:second.revision})).missing,false);
});

test('新建独立模型后写入备忘录，关闭并重开时从项目清单恢复',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-model-notes-ipc-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const projectDir=path.join(folder,'model'),userData=path.join(folder,'profile');
  await fs.mkdir(projectDir);
  await fs.mkdir(userData);
  const {applyProjectNotesChange}=await actionsFor({});
  const invoke=createModelService({userData,pickSave:async()=>projectDir,applyProjectNotesChange});
  const call=async(action,request)=>{
    const result=await invoke(action,request);
    assert.equal(result.ok,true,JSON.stringify(result));
    return result.value;
  };
  const draft=await call('open',{mode:'new',format:'java'});
  const saved=await call('saveAs',{sessionId:draft.sessionId,expectedRev:draft.rev,entry:draft.entry,ir:draft.ir,targetKind:'project'});
  const entry=saved.entry;
  const target={projectId:entry.id,variantId:entry.id,sourceRevision:'workspace',resourceKey:entry.base?.resourceKey??entry.id};
  const written=await call('changeModelNotes',{sessionId:saved.sessionId,change:{kind:'saveNote',body:'Model note',target}});
  await call('close',{sessionId:saved.sessionId});
  const reopened=await call('open',{mode:'project',projectDir,entryId:entry.id});
  const read=await call('readModelNotes',{sessionId:reopened.sessionId});
  assert.deepEqual(read,written);
  assert.deepEqual(read.notes[0].targets,[target]);
  const id=read.notes[0].id;
  assert.match(reopened.entry.notes,/^\.rpm-projects\/notes\//);
  await fs.writeFile(path.join(projectDir,reopened.entry.notes),JSON.stringify({...read,markers:[{
    id:'marker',reasonCode:'fixture',sourceRef:target,targetRef:target,ruleRevision:'fixture',status:'open',noteId:id,
  }]}));
  await call('changeModelNotes',{sessionId:reopened.sessionId,change:{kind:'saveNote',id,body:'Updated note'}});
  await call('changeModelNotes',{sessionId:reopened.sessionId,change:{kind:'markerStatus',id:'marker',status:'resolved'}});
  await call('close',{sessionId:reopened.sessionId});
  const edited=await call('open',{mode:'project',projectDir,entryId:entry.id});
  const updated=await call('readModelNotes',{sessionId:edited.sessionId});
  assert.equal(updated.notes[0].body,'Updated note');
  assert.equal(updated.markers[0].status,'resolved');
  await call('changeModelNotes',{sessionId:edited.sessionId,change:{kind:'deleteNote',id}});
  await call('close',{sessionId:edited.sessionId});
  const deleted=await call('open',{mode:'project',projectDir,entryId:entry.id});
  const afterDelete=await call('readModelNotes',{sessionId:deleted.sessionId});
  assert.deepEqual(afterDelete.notes,[]);
  assert.equal(afterDelete.markers[0].noteId,undefined);
});

test('内嵌 PNG 回退保留分层编辑源，旧 ASE 仅可原样保留或复制',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-model-edit-sources-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const png=encodePng(1,1,Uint8Array.of(1,2,3,255)).toString('base64');
  const manifestFile=path.join(root,'model.project.json');
  const model='embedded.bbmodel',slot='layer0';
  const entry={id:'fixture',name:'Fixture',format:'bbmodel',model,slots:{[slot]:{png:'missing.png',rpmtex:'paint.rpmtex'}}};
  const manifest={schema:2,kind:'model-project',name:'Fixture',updatedAt:new Date().toISOString(),models:[entry]};
  await fs.writeFile(path.join(root,model),JSON.stringify({meta:{format_version:'4.10'},resolution:{width:1,height:1},
    elements:[],outliner:[],textures:[{source:`data:image/png;base64,${png}`}]}));
  const layer={id:'base',name:'Base',opacity:1,visible:true,locked:false,parentId:null,kind:'layer',blend:'normal'};
  await fs.writeFile(path.join(root,'paint.rpmtex'),textureProject.encode({doc:{width:1,height:1,
    layers:[layer,{...layer,id:'detail',name:'Detail'}],frames:[{id:'first',durationMs:90},{id:'second',durationMs:160}],
    tags:[],buffers:[],cels:[]}}));
  await fs.writeFile(manifestFile,JSON.stringify(manifest));
  const service=createModelService({userData:root});
  const open=async()=>{
    const result=await service('open',{mode:'project',projectDir:root});
    assert.equal(result.ok,true,JSON.stringify(result));
    return result.value;
  };
  const reopened=await open();
  const [surface]=reopened.slotSurfaces;
  assert.equal(surface.pngBytesBase64,png);
  assert.deepEqual(surface.rpmtex.doc.layers.map(layer=>layer.id),['base','detail']);
  assert.deepEqual(surface.rpmtex.doc.frames.map(frame=>frame.id),['first','second']);

  manifest.schema=1;
  entry.slots[slot]={png:'flat.png',ase:'legacy.ase'};
  await fs.writeFile(path.join(root,'flat.png'),Buffer.from(png,'base64'));
  const changedPng=encodePng(1,1,Uint8Array.of(9,2,3,255)).toString('base64');
  for(const contents of [null,'broken ASE']){
    if(contents)await fs.writeFile(path.join(root,'legacy.ase'),contents);
    const original=JSON.stringify(manifest);
    await fs.writeFile(manifestFile,original);
    const protectedModel=await open();
    assert.equal(protectedModel.slotSurfaces[0].rpmtexMissing,true);
    assert.equal(protectedModel.slotSurfaces[0].pngBytesBase64,png);
    const rejected=await service('save',{...protectedModel,expectedRev:protectedModel.rev,
      textures:{[slot]:{pngBytesBase64:changedPng}}});
    assert.equal(rejected.code,'missingSlotProject');
    assert.equal(await fs.readFile(manifestFile,'utf8'),original);
    const geometry={...protectedModel,expectedRev:protectedModel.rev,
      entry:{...protectedModel.entry,hiddenIds:['fixture-part']}};
    if(!contents){
      assert.equal((await service('save',geometry)).code,'missingSlotProject');
      continue;
    }
    const flattened=await service('save',{...geometry,textures:{[slot]:{pngBytesBase64:png,flatten:true}}});
    assert.equal(flattened.code,'missingSlotProject');
    const saved=await service('save',geometry);
    assert.equal(saved.ok,true,JSON.stringify(saved));
    assert.deepEqual(saved.value.entry.slots[slot],entry.slots[slot]);
    assert.equal(await fs.readFile(path.join(root,'legacy.ase'),'utf8'),contents);
    const targetPath=path.join(root,'copy');
    await fs.mkdir(targetPath);
    const copied=await service('saveAs',{...saved.value,expectedRev:saved.value.rev,targetKind:'project',targetPath,
      textures:{[slot]:{pngBytesBase64:png}}});
    assert.equal(copied.ok,true,JSON.stringify(copied));
    assert.equal(copied.value.entry.slots[slot].rpmtex,undefined);
    assert.equal(await fs.readFile(path.join(targetPath,copied.value.entry.slots[slot].ase),'utf8'),contents);
    assert.equal(await fs.readFile(path.join(root,'legacy.ase'),'utf8'),contents);
  }
});

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const rules=require('../version-rules.cjs');
const {createRulePluginHost,evaluateRuleGraph}=require('../rule-plugins.cjs');
const core=require('../project.cjs');
const {encodePng}=require('../tools/codec.cjs');
const {buildConversion,buildOverlayConversion,convert}=require('../conversion.cjs');
const Zip=require('adm-zip');
const {resolveCreationVersion,sourceReferenceVersion,compatibleVersion,resourcePackRelease,catalog,convertible,packFields}=require('../official.cjs');
const {createMcLang}=require('../mc-lang.cjs');
const {archiveSource,resolveTemplateReaders,mixTemplateSources}=require('../resource-sources.cjs');
const vm=require('node:vm'),ts=require('typescript'),{readFileSync}=require('node:fs');

test('规则插件局部编辑保留原文，坏文件重载回退，宿主开关持久化',async context=>{
  const userData=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-rule-plugins-'));
  context.after(()=>fs.rm(userData,{recursive:true,force:true}));
  const pluginId='example';
  const root=path.join(userData,'plugins',pluginId);
  await fs.mkdir(path.join(root,'rules'),{recursive:true});
  const manifest={schemaVersion:1,id:pluginId,version:'1.0.0',name:'Example',
    contributes:{history:['history.json'],conversion:['rules/conversion.json'],search:['search.json']}};
  await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify(manifest));
  const history={id:'rename-path',from:'1.12.2',to:'1.13',familyId:'example-family',
    changeKind:'rename',before:'old',after:'new',evidence:{revision:'test'}};
  await fs.writeFile(path.join(root,'history.json'),JSON.stringify([history]));
  const graph={id:'convert-example',kind:'conversion',scope:{edition:'java'},priority:2,entryNodeId:'match',
    nodes:[
      {id:'match',op:'matchResource',params:{pattern:'old*'}},
      {id:'map',op:'mapPath',params:{mapping:{old:'new'}}},
      {id:'done',op:'return',params:{}},
      {id:'draft',op:'return',params:{}},
      {id:'future',op:'futureOp',params:{extension:true}}
    ],
    edges:[
      {fromNode:'match',fromPort:'true',toNode:'map',toPort:'in',order:0},
      {fromNode:'map',fromPort:'next',toNode:'done',toPort:'in',order:0},
      {fromNode:'draft',fromPort:'futurePort',toNode:'future',toPort:'customIn',order:0}
    ],
    layout:{map:{x:4,y:5,collapsed:false,group:'mapping'}},extension:{vendor:'third-party'}};
  const search={...graph,id:'search-example',kind:'search',entryNodeId:'done'};
  await fs.writeFile(path.join(root,'search.json'),JSON.stringify([search]));
  const relativeFile='rules/conversion.json';
  const absoluteFile=path.join(root,relativeFile);
  const original='\uFEFF'+JSON.stringify([graph],null,2).replace('"third-party"','9007199254740993')
    .replaceAll('\n','\r\n')+'\r\n';
  await fs.writeFile(absoluteFile,original);

  const host=createRulePluginHost(userData);
  const active=host.snapshot();
  await fs.rename(root,path.join(userData,'inactive'));
  await fs.rename(path.join(userData,'plugins'),path.join(userData,'missing-plugins'));
  const unavailable=host.reload();
  assert.equal(unavailable.ok,false);
  assert.equal(unavailable.snapshot,active);
  assert.equal(unavailable.errors[0].key,'stage4.ruleDiagnostic.rootUnavailable');
  await fs.rename(path.join(userData,'missing-plugins'),path.join(userData,'plugins'));
  await fs.rename(path.join(userData,'inactive'),root);
  assert.equal(host.edit('Example','manifest.json',[{path:['name'],value:'Unexpected'}]).ok,false);
  assert.equal(host.list().find(plugin=>plugin.id===pluginId).enabled,true);
  assert.deepEqual(host.snapshot().history.find(entry=>entry.id===history.id),
    {...history,pluginId,pluginVersion:manifest.version});
  assert.equal(host.snapshot().search.find(entry=>entry.id===search.id).pluginId,pluginId);
  assert.equal(host.read(pluginId,relativeFile).text,original);
  assert.equal(host.edit(pluginId,relativeFile).ok,true);
  assert.equal(await fs.readFile(absoluteFile,'utf8'),original);

  const input={edition:'java',resourceKey:'old'};
  const previous=host.snapshot();
  assert.deepEqual(host.trial(pluginId,'conversion',graph.id,input),{
    matched:true,result:{...input,resourceKey:'new'},trace:['match','map','done'],diagnostics:[]
  });
  assert.equal(host.edit(pluginId,relativeFile,[{path:[0,'nodes',1,'params','mapping','old'],value:'newer'}],original).ok,true);
  const edited=original.replace('"old": "new"','"old": "newer"');
  assert.equal(await fs.readFile(absoluteFile,'utf8'),edited);
  assert.equal(evaluateRuleGraph(previous.conversion[0],input).result.resourceKey,'new');
  assert.equal(host.trial(pluginId,'conversion',graph.id,input).result.resourceKey,'newer');
  assert.equal(host.trial(pluginId,'conversion',graph.id,input,{...graph,entryNodeId:'done'}).result.resourceKey,'old');
  const trialIssue=host.trial(pluginId,'conversion',graph.id,input,{...graph,entryNodeId:'future'}).diagnostics[0];
  assert.deepEqual(trialIssue,{field:'$.nodes[4].op',key:`stage4.ruleDiagnostic.${'invalidData'}`});
  assert.deepEqual(input,{edition:'java',resourceKey:'old'});
  const stable=host.snapshot();
  assert.equal(Object.isFrozen(stable.conversion[0].nodes[1].params.mapping),true);

  const stale=host.edit(pluginId,relativeFile,[{path:[0,'priority'],value:3}],original);
  assert.equal(stale.ok,false);
  assert.equal(stale.errors[0].field,'$.file');
  assert.equal(stale.snapshot,stable);
  assert.equal(await fs.readFile(absoluteFile,'utf8'),edited);
  const reachable=host.edit(pluginId,relativeFile,[{path:[0,'edges',2,'fromNode'],value:'match'}],edited);
  assert.equal(reachable.ok,false);
  assert.equal(reachable.errors[0].field,'$[0].nodes[4].op');
  assert.equal(reachable.snapshot,stable);
  await fs.writeFile(absoluteFile,edited.replace('"fromNode": "draft"','"fromNode": "match"'));
  const unknown=host.reload();
  assert.ok(unknown.errors[0].key.startsWith('stage4.ruleDiagnostic.'));
  assert.deepEqual(unknown.errors.map(({key,...issue})=>issue),[{
    pluginId,file:relativeFile,field:'$[0].nodes[4].op',message:'Unsupported operation: futureOp'
  }]);
  assert.equal(unknown.snapshot,stable);
  await fs.writeFile(absoluteFile,edited);

  const rejected=host.edit(pluginId,relativeFile,[{path:[0,'edges',0,'toNode'],value:'missing'}]);
  assert.equal(rejected.ok,false);
  assert.equal(rejected.errors[0].field,'$[0].edges[0].toNode');
  assert.equal(await fs.readFile(absoluteFile,'utf8'),edited);
  await fs.writeFile(absoluteFile,edited.replace('"toNode": "map"','"toNode": "missing"'));
  const invalid=host.reload();
  assert.equal(invalid.ok,false);
  assert.deepEqual(invalid.errors.map(({key,...issue})=>issue),[{
    pluginId,file:relativeFile,field:'$[0].edges[0].toNode',message:'Unknown target node'
  }]);
  assert.equal(invalid.snapshot,stable);

  assert.equal(host.setEnabled(pluginId,false).ok,true);
  assert.equal(host.snapshot().conversion.some(entry=>entry.pluginId===pluginId),false);
  assert.equal(createRulePluginHost(userData).list().find(plugin=>plugin.id===pluginId).enabled,false);
  assert.equal(host.setEnabled(pluginId,true).ok,false);
  await fs.writeFile(absoluteFile,edited);
  assert.equal(host.setEnabled(pluginId,true).ok,true);
  assert.equal(host.snapshot().conversion[0].id,graph.id);

  await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify({...manifest,
    contributes:{...manifest.contributes,conversion:['../other.json']}}));
  assert.equal(host.reload().errors[0].field,'$.contributes.conversion[0]');
  await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify(manifest));
  await fs.writeFile(absoluteFile,JSON.stringify([graph,graph]));
  assert.equal(host.reload().errors[0].field,'$[1].id');
});

test('内置 Java 规则快照复用现有版本格式和特性',async context=>{
  const userData=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-rule-builtin-'));
  context.after(()=>fs.rm(userData,{recursive:true,force:true}));
  const host=createRulePluginHost(userData);
  const entries=host.snapshot().conversion;
  assert.equal(entries.length,Object.keys(rules.profiles).length);
  for(const [version,format] of Object.entries(rules.profiles)){
    const input={edition:'java',targetGameVersion:version};
    const result=host.trial('builtin-java','conversion',`java-version-profile-${version}`,input);
    assert.equal(result.matched,true);
    assert.deepEqual(result.result,{format,features:rules.versionFeatures(version)});
    assert.equal(rules.resolveVersionFormat(input),format);
  }
  assert.equal(evaluateRuleGraph(entries[0],{...entries[0].scope,edition:'bedrock'}).matched,false);
});

function appFunctions(names,bindings){
  const source=ts.createSourceFile('app.ts',readFileSync(path.join(__dirname,'../ui/app.ts'),'utf8'),ts.ScriptTarget.Latest,true);
  const declarations=new Map();
  function visit(node){
    if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text))declarations.set(node.name.text,node.getText(source));
    ts.forEachChild(node,visit);
  }
  visit(source);
  assert.equal(declarations.size,names.length);
  const script=`${[...declarations.values()].join('\n')}\n({${names.join(',')}})`;
  return vm.runInNewContext(ts.transpileModule(script,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,bindings??{});
}

test('同号目录项按版别和来源选择正确的已有变体',()=>{
  const version='1.21.4';
  const java={edition:'java',distribution:'java',sourceId:'mojang-java',gameVersion:version,channel:'release',revision:'java'};
  const bedrock={edition:'bedrock',distribution:'bedrock',sourceId:'Mojang/bedrock-samples',gameVersion:version,channel:'release',revision:'base'};
  const netease={...bedrock,distribution:'netease',sourceId:'netease-configured',revision:'netease',digest:'a'.repeat(64)};
  const otherBase={...netease,digest:'b'.repeat(64)};
  const firstLabel=`${version} · 1.21.80 · aaaaaaaaaaaa`,otherLabel=`${version} · 1.21.90 · bbbbbbbbbbbb`;
  const pickerSources=new Map([[version,{ref:java}],['international',{ref:bedrock}],
    ['preview',{ref:{...bedrock,channel:'preview',revision:'preview'}}]]);
  const view={version,edition:'bedrock',versionIds:[version,`java-${version}`,'netease-save','netease-other-base'],variantRefs:[
    {variantId:version,edition:'bedrock',targetGameVersion:version,sources:[bedrock]},
    {variantId:`java-${version}`,edition:'java',targetGameVersion:version,sources:[java]},
    {variantId:'netease-save',edition:'bedrock',targetGameVersion:version,sources:[netease]},
    {variantId:'netease-other-base',edition:'bedrock',targetGameVersion:version,sources:[otherBase]},
  ]};
  const {catalogId,catalogVersionLabel,projectVariantForCatalog}=appFunctions(
    ['catalogId','catalogSourceIdentity','catalogVersionLabel','sourceEditionOf','projectVariantEdition','projectVariantForCatalog'],{pickerSources});
  const key=JSON.stringify([netease.sourceId,netease.edition,netease.distribution,netease.gameVersion,netease.channel,netease.revision,netease.digest]);
  const firstId=catalogId(netease,key),secondId=catalogId(otherBase);
  assert.equal(firstId,catalogId(netease));
  assert.notEqual(firstId,secondId);
  pickerSources.set(firstId,{ref:netease,key,label:firstLabel});
  pickerSources.set(secondId,{ref:otherBase,label:otherLabel});
  assert.equal(projectVariantForCatalog(view,version),`java-${version}`);
  assert.equal(projectVariantForCatalog(view,'international'),version);
  assert.equal(projectVariantForCatalog(view,firstId),'netease-save');
  assert.equal(projectVariantForCatalog(view,secondId),'netease-other-base');
  assert.equal(catalogVersionLabel(netease),firstLabel);
  assert.equal(catalogVersionLabel(otherBase),otherLabel);
  assert.equal(projectVariantForCatalog(view,'preview'),undefined);
});

test('共享版本入口分别按已有项目、转换规则和已知格式筛选',()=>{
  const {projectReleaseCandidates,conversionReleaseCandidates,formatReleaseCandidates,releaseMatches}=appFunctions([
    'projectReleaseCandidates','conversionReleaseCandidates','formatReleaseCandidates','releaseMatches',
  ]);
  const catalog=['1.21.4','1.21.3','1.6.1'],owned=['1.21.3','compatible'];
  assert.deepEqual(projectReleaseCandidates(owned,catalog,false),owned);
  assert.deepEqual(Array.from(projectReleaseCandidates(owned,catalog,true)),[...catalog,'compatible']);
  assert.deepEqual(conversionReleaseCandidates(['1.21.4','1.21.3'],'1.21.4'),['1.21.3']);
  const boundary=formatReleaseCandidates(rules.listVersionProfiles().versions);
  assert.ok(boundary.includes('1.6.1'));
  assert.ok(!boundary.includes('compatible')&&!boundary.includes('1.5.2'));
  assert.deepEqual(releaseMatches(['1.5.2','1.6.1'],'5.2'),['1.5.2']);
});

test('绘制资源选择保留 825 项且可搜索到最后一张',()=>{
  const context=vm.createContext({});
  for(const name of ['directory-controls','resource-browser']){
    const source=readFileSync(path.join(__dirname,'../ui',`${name}.ts`),'utf8');
    vm.runInContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  }
  const keys=Array.from({length:825},(_,index)=>`assets/minecraft/textures/block/texture_${index}.png`);
  const snapshot={rootPath:'',entries:keys.map(key=>({key,kind:'texture'}))},folder='assets/minecraft/textures/block';
  const list=query=>Array.from(context.ResourceBrowser.filteredListing(snapshot,{folder,query}).shown,entry=>entry.key);
  assert.deepEqual(list(''),keys);
  assert.deepEqual(list('texture_824'),[keys.at(-1)]);
});

test('源包格式 16 推荐最接近的正式版，不清空选择',()=>{
  const {inferReferenceVersion}=appFunctions(['inferReferenceVersion']);
  const {versions}=rules.listVersionProfiles();
  const {id,approximate}=inferReferenceVersion(versions,16,'26.3');
  assert.equal(id,'1.20.1');
  assert.equal(approximate,true);
  assert.equal(inferReferenceVersion(versions,34,'1.21').id,'1.21');
});

test('游戏版本区间和传统、跨代、现代格式字段双向同步',()=>{
  const {packVersionFields,packVersionSelection}=appFunctions(['packVersionFields','packVersionSelection','parseTupleFromInput']);
  const {versions}=rules.listVersionProfiles();
  for(const [min,max,expected] of [
    ['1.20.1','1.21.4',{legacy:'15',supportedMin:'15',supportedMax:'46',min:'',max:''}],
    ['1.20.1','26.3',{legacy:'15',supportedMin:'15',supportedMax:'64',min:'15.0',max:'97.1'}],
    ['1.21.9','26.3',{legacy:'',supportedMin:'',supportedMax:'',min:'69.0',max:'97.1'}],
  ]){
    const find=id=>versions.find(profile=>profile.id===id);
    const fields=packVersionFields(find(min),find(max));
    assert.deepEqual({...fields},expected);
    assert.deepEqual(Array.from(packVersionSelection(versions,fields,[min,max])),[min,max]);
  }
  assert.deepEqual(Array.from(packVersionSelection(versions,{legacy:'16',supportedMin:'',supportedMax:'',min:'',max:''},[])),['','']);
  const find=id=>versions.find(profile=>profile.id===id);
  const early=packVersionFields(find('1.12.2'),find('1.16.5'));
  assert.deepEqual({...early},{legacy:'3',supportedMin:'',supportedMax:'',min:'',max:''});
  const base={legacy:'',supportedMin:'',supportedMax:'',min:'69.0'};
  for(const max of ['97.1.9','69']){
    assert.deepEqual(Array.from(packVersionSelection(versions,{...base,max},['1.21.9','26.3'])),['1.21.9','']);
  }
});

test('包信息独立报告损坏封面，读修订号只在内容变化时返回新封面',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-cover-state-'));
  context.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'project'),version='26.3';
  await core.create({root,name:'Fixture',version,description:'Description'});
  const base=path.join(root,'versions',version),file=path.join(base,'pack.png');
  await fs.mkdir(file);
  const initial=await core.readPackInfo(root,version);
  assert.equal(initial.packMeta.pack.description,'Description');
  assert.deepEqual(initial.packMeta.pack.min_format,[97,1]);
  assert.equal((await core.readPackCover(root,version)).entry,'directory');
  await fs.rmdir(file);
  assert.equal((await core.readPackCover(root,version)).status,'missing');
  await fs.writeFile(file,'damaged');
  const damaged=await core.readPackCover(root,version);
  assert.equal(damaged.status,'error');
  assert.equal(damaged.entry,'file');
  assert.ok(damaged.message);
  await core.deletePackCover(root,version);
  await core.savePackCover(root,version,encodePng(1,1,new Uint8Array(4)));
  const cover=await core.readPackCover(root,version);
  assert.equal(cover.status,'ready');
  assert.equal((await core.readPackCover(root,version,cover.revision)).status,'unchanged');
  await core.savePackCover(root,version,encodePng(2,1,new Uint8Array(8)));
  assert.equal((await core.readPackCover(root,version,cover.revision)).width,2);
  await fs.writeFile(path.join(base,'pack.mcmeta'),'{"pack":{"min_format":[97,1],"max_format":[97,1],"description":"External"}}');
  const external=await core.readPackInfo(root,version);
  assert.notEqual(external.packMetaRev,initial.packMetaRev);
  assert.equal(external.packMeta.pack.description,'External');
});

test('删除损坏的版本封面时保留已排除的共享层同名目录',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-cover-excluded-'));
  context.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'project'),version='26.3';
  await core.create({root,name:'Fixture',version});
  const shared=path.join(root,'resources','pack.png'),own=path.join(root,'versions',version,'pack.png');
  await fs.mkdir(shared);
  await fs.writeFile(own,'damaged');
  await core.configure(root,{exclude:['pack.png']});
  await core.deletePackCover(root,version);
  await assert.rejects(fs.stat(own),{code:'ENOENT'});
  assert.ok((await fs.stat(shared)).isDirectory());
});

test('包信息文本输入只刷新预览，格式输入才反推兼容版本',()=>{
  const source=ts.createSourceFile('app.ts',readFileSync(path.join(__dirname,'../ui/app.ts'),'utf8'),ts.ScriptTarget.Latest,true);
  const listeners=new Map(),numeric=['pi-pack-format','pi-sup-min','pi-sup-max','pi-min-format','pi-max-format'];
  const bindings=source.statements.flatMap(statement=>ts.isExpressionStatement(statement)&&ts.isCallExpression(statement.expression)&&
    ts.isParenthesizedExpression(statement.expression.expression)&&ts.isArrowFunction(statement.expression.expression.expression)
    ?[...statement.expression.expression.expression.body.statements].filter(node=>ts.isForOfStatement(node)&&
      (node.expression.getText(source).startsWith("['pi-name'")||node.expression.getText(source)==='Object.values(piVersionInputs)'))
    :[]);
  assert.equal(bindings.length,2);
  let previews=0,reflections=0;
  vm.runInNewContext(bindings.map(node=>node.getText(source)).join('\n'),{
    piVersionInputs:numeric,element:id=>({addEventListener:(name,listener)=>{assert.equal(name,'input');listeners.set(id,listener);}}),
    syncPackVersionSelection(){reflections++;},syncPackLivePreview(){previews++;},
  });
  for(const id of ['pi-name','pi-author','pi-desc-input'])listeners.get(id)();
  assert.equal(previews,3);
  assert.equal(reflections,0);
  for(const id of numeric)listeners.get(id)();
  assert.equal(previews,8);
  assert.equal(reflections,5);
});

test('包信息保存拒绝现代区间与传统区间的冲突',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-format-conflict-'));
  context.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'project'),version='26.3';
  await core.create({root,name:'Fixture',version});
  const info=await core.readPackInfo(root,version);
  const pack={min_format:[15,0],max_format:[97,1],supported_formats:[34,46],pack_format:34};
  await assert.rejects(core.savePackInfo(root,version,{pack},info.packMetaRev),{code:'packInfo.formatRangeConflict'});
  assert.equal((await core.readPackInfo(root,version)).packMetaRev,info.packMetaRev);
  const valid=await core.savePackInfo(root,version,{pack:{...pack,pack_format:15,supported_formats:[15,64]}},info.packMetaRev);
  assert.deepEqual(valid.info.packMeta.pack.supported_formats,[15,64]);
});

test('兼容项目可读写本地 JSON 和 LANG，并使用本地模板而不请求官方清单',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-compatible-local-'));
  context.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const version=compatibleVersion,client=catalog(path.join(temp,'client'),()=>assert.fail('不应联网'));
  const language=createMcLang(path.join(temp,'language'),client,()=>assert.fail('不应联网'));
  for(const [format,extension,value] of [[3,'lang','fixture.key=Initial\n'],[15,'json','{"fixture.key":"Initial"}']]){
    const root=path.join(temp,extension),ctx={root,version};
    await core.create({root,name:'Fixture',version,format});
    const filename=extension==='lang'?'en_US.lang':'en_us.json';
    const key=`assets/minecraft/lang/${filename}`;
    await core.writeText(root,version,key,value,undefined,{createIfMissing:true});
    const view=await language.open(ctx,'minecraft','en_us');
    assert.equal(view.format,extension);
    assert.equal(view.overrides['fixture.key'],'Initial');
    const saved=await language.saveOverrides(ctx,'minecraft','en_us',{'fixture.key':'Edited'},null,view.resourceRev,view.sharedRev,{allowLang:true,key:view.key});
    assert.equal(saved.overrides['fixture.key'],'Edited');
    assert.match(await language.exportFull(ctx,'minecraft','en_us',{allowLang:true}),/Edited/);
  }
  const archivePath=path.join(temp,'template.zip'),zip=new Zip();
  const key='assets/minecraft/textures/block/stone.png';
  zip.addFile(key,Buffer.from('fixture'));zip.writeZip(archivePath);
  const template=await client.templateAssets(version,await archiveSource(archivePath));
  assert.ok(template.keys.includes(key));
  assert.equal((await template.read(key,1024)).toString(),'fixture');
});

test('兼容项目请求同名参考贴图时使用已关联的真实本地模板',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-local-reference-'));
  context.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const project=path.join(temp,'project'),key='assets/minecraft/textures/block/stone.png';
  await core.create({root:project,name:'Fixture',version:compatibleVersion,format:34});
  await core.saveTexture(project,key,encodePng(1,1,Uint8Array.of(255,0,0,255)));
  const bytes=encodePng(1,1,Uint8Array.of(0,0,255,255)),zip=new Zip(),archive=path.join(temp,'template.zip');
  zip.addFile(key,bytes);zip.writeZip(archive);
  const source=ts.createSourceFile('main.cjs',readFileSync(path.join(__dirname,'../main.cjs'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const names=['readTemplateSources','missingTemplateTab','templateSource','templateImage'];
  const template=[];
  let action;
  function visit(node){
    if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text))template.push(node);
    if(ts.isMethodDeclaration(node)&&node.name.getText(source)==='reference')action=node;
    ts.forEachChild(node,visit);
  }
  visit(source);
  assert.equal(template.length,names.length);
  assert.ok(action);
  const description={id:'local',kind:'zip',name:'Template',path:archive};
  const reference=vm.runInNewContext(`${template.map(node=>node.getText(source)).join('\n')}\n({${action.getText(source)}}).reference`,{
    project,projectVersion:compatibleVersion,compatibleVersion,mediaLimit:1024,
    archiveSource,resolveTemplateReaders,mixTemplateSources,
    resourceTabSettings:(root,version)=>{
      assert.equal(root,project);assert.equal(version,compatibleVersion);
      return {tabs:[{kind:'template',mode:'missing',sourceIds:['local']}],sources:[description],migrated:true};
    },
    resourceDirectories:{permits:(root,source)=>{assert.equal(root,project);assert.equal(source,description);return true;}},
    official:{readClientAsset:()=>assert.fail('兼容参考图不应读取官方客户端'),templateAssets:()=>assert.fail('本地模板已命中')},
  });
  assert.equal(await reference(key),'data:image/png;base64,'+bytes.toString('base64'));
});

test('低于当前版本的正式版可通过校验并以空白版本加入项目',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-add-older-release-'));
  context.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'project');
  await core.create({root,name:'Fixture',version:'26.3'});
  for(const id of ['1.21.1','1.20.4']){
    const {version,format}=await resolveCreationVersion(id,{releaseCatalog:{releases:async()=>assert.fail('内置版本无需请求清单')}});
    await core.addVersion(root,version,format);
    const view=await core.inspect(root);
    assert.equal(view.version,id);
    assert.ok(view.versionIds.includes('26.3'));
    assert.equal((await core.readPackInfo(root,id)).packMeta.pack.pack_format,format);
  }
});

test('创建采用内置及在线正式版，整合包提取基础版本，未知格式兼容导入',async context=>{
  const offline={releases:async()=>{throw new Error('offline');}};
  const options={importing:true,releaseCatalog:offline};
  assert.deepEqual(['1.5.2','1.6','1.6.1','1.21.1','26.3'].filter(resourcePackRelease),['1.6.1','1.21.1','26.3']);
  await assert.rejects(resolveCreationVersion('1.5.2',options),{code:'official.error.beforeResourcePacks'});
  assert.deepEqual(await resolveCreationVersion('26.3',{releaseCatalog:offline}),{version:'26.3',format:[97,1]});
  assert.deepEqual(await resolveCreationVersion('1.21.1-bss方块生存',options),{version:'1.21.1',format:34});
  assert.deepEqual(await resolveCreationVersion('1.21.1-neoforge-21.1',options),{version:'1.21.1',format:34});
  assert.equal(sourceReferenceVersion('launcher/versions/1.21.1-bss方块生存/resourcepacks/pack.zip'),'1.21.1');
  assert.deepEqual(await resolveCreationVersion('27.1',{importing:true,releaseCatalog:{releases:async()=>({ids:['27.1']})}}),{version:'27.1',format:undefined});
  const compatible=await resolveCreationVersion('',options);
  assert.equal(compatible.version,compatibleVersion);
  assert.equal((await resolveCreationVersion('27.1-custom',options)).version,compatibleVersion);
  for(const invalid of ['../safe','..','C:\\safe','con']){
    await assert.rejects(resolveCreationVersion(invalid,options),{code:'official.error.invalidVersion'});
  }
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-create-compatible-'));
  context.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const source=path.join(temp,'pack'),root=path.join(temp,'project'),metadata='{"pack":{"pack_format":999,"description":"Fixture"}}';
  await fs.mkdir(source);
  await fs.writeFile(path.join(source,'pack.mcmeta'),metadata);
  await core.create({root,name:'Fixture',source,kind:'folder',...compatible});
  assert.equal((await core.inspect(root)).version,compatibleVersion);
  assert.equal(await fs.readFile(path.join(root,'versions',compatibleVersion,'pack.mcmeta'),'utf8'),metadata);
});

test('正式版边界、主次格式和特性按版本解析',()=>{
  assert.equal(rules.resolveVersionFormat('1.6.1'),1);
  assert.equal(rules.resolveVersionFormat('1.12.2'),3);
  assert.equal(rules.resolveVersionFormat('1.13'),4);
  assert.equal(rules.resolveVersionFormat('1.16.1'),5);
  assert.equal(rules.resolveVersionFormat('1.16.2'),6);
  assert.equal(rules.resolveVersionFormat('1.18.8'),undefined);
  assert.equal(rules.versionFeatures('1.7.2').jsonTextDescription,false);
  assert.equal(rules.versionFeatures('1.7.3').jsonTextDescription,true);
  assert.equal(rules.versionFeatures('1.21.2').equipmentDir,'models/equipment');
  assert.equal(rules.resolveVersionFormat('1.21.8'),64);
  assert.deepEqual(rules.resolveVersionFormat('1.21.9'),[69,0]);
  assert.deepEqual(rules.resolveVersionFormat('26.3'),[97,1]);
  assert.deepEqual(rules.normalizeFormatTuple([69],true),[69,0x7fffffff]);
  assert.equal(rules.normalizeFormatTuple([69,-1]),null);
  assert.ok(rules.compareFormat([97,0],[97,1])<0);
  assert.equal(rules.versionFeatures('1.10.2').legacyMixedCaseLang,true);
  assert.equal(rules.versionFeatures('1.12.2').langFormat,'lang');
  assert.equal(rules.versionFeatures('1.15.2').hexTextColors,false);
  assert.equal(rules.versionFeatures('1.16').hexTextColors,true);
  assert.equal(rules.versionFeatures('1.20.2').guiSprites,true);
  assert.equal(rules.versionFeatures('1.21.11').majorMinorFormat,true);
});

test('所有内置 Java 正式版都能作为转换输入与输出，非内置版采用已验证客户端格式',async()=>{
  assert.deepEqual([...convertible].sort(),Object.keys(rules.profiles).sort());
  assert.deepEqual(rules.profiles['26.4.1'],[104,0]);
  assert.deepEqual(rules.profiles['26.4'],[104,0]);
  const clients=convertible.map(id=>({id,format:rules.profiles[id],keys:new Set()}));
  clients.push({id:'26.4-rc-1',gameVersion:'26.4-rc-1',format:[103,1],keys:new Set()});
  for(const [index,from] of clients.entries()){
    const to=clients[(index+1)%clients.length];
    const input={keys:['pack.mcmeta'],read:()=>Buffer.from(JSON.stringify({pack:{description:'sample',...packFields(from.format)}}))};
    const {zip,report}=await buildConversion(null,from.id,to.id,from,to,input);
    assert.deepEqual(JSON.parse(zip.readAsText('pack.mcmeta')).pack,{description:'sample',...packFields(to.format)},to.id);
    assert.deepEqual(report.review,[],from.id);
  }
});

test('版本转换保留主体与伴生关系，双向迁移模型引用、语言路径及明确对应的翻译键',async()=>{
  const old='assets/minecraft/textures/blocks/planks_big_oak.png',modern='assets/minecraft/textures/block/dark_oak_planks.png';
  const model='assets/minecraft/models/block/board.json',lang='assets/minecraft/lang/zh_CN.lang',json='assets/minecraft/lang/zh_cn.json';
  const a={format:2,keys:new Set([old,model]),languages:{en_us:{template:{'tile.wood.big_oak.name':'Dark Oak Wood Planks'}}}};
  const b={format:[104,0],keys:new Set([modern,model]),languages:{en_us:{template:{'block.minecraft.dark_oak_planks':'Dark Oak Planks'}}}};
  const resources={
    'pack.mcmeta':JSON.stringify({pack:{pack_format:2,description:'Template'}}),
    [old]:'png',[old+'.mcmeta']:'{"animation":{}}',[lang]:'tile.wood.big_oak.name=自定义木板\n',
    [model]:'{"textures":{"side":"minecraft:blocks/planks_big_oak","top":"#side"}}'
  };
  const input={keys:Object.keys(resources),read:key=>Buffer.from(resources[key])};
  const {zip,report}=await buildConversion(null,'1.10.2','26.4.1',a,b,input);
  assert.equal(zip.readAsText(modern+'.mcmeta'),resources[old+'.mcmeta']);
  assert.deepEqual(JSON.parse(zip.readAsText(model)).textures,{side:'minecraft:block/dark_oak_planks',top:'#side'});
  assert.equal(JSON.parse(zip.readAsText(json))['block.minecraft.dark_oak_planks'],'自定义木板');
  assert.deepEqual(report.translationChanges[0].changes,[['tile.wood.big_oak.name','block.minecraft.dark_oak_planks']]);
  const back=await buildConversion(null,'26.4.1','1.10.2',b,a,{keys:zip.getEntries().map(item=>item.entryName),read:key=>zip.readFile(key)});
  assert.equal(back.zip.readAsText(lang),resources[lang]);
  assert.equal(back.zip.readAsText(old),'png');
  assert.equal(back.zip.readAsText(old+'.mcmeta'),resources[old+'.mcmeta']);
  assert.deepEqual(JSON.parse(back.zip.readAsText(model)),JSON.parse(resources[model]));
});

test('路径冲突及不确定的翻译键保留原始内容，无法无损表达的语言文件写入复核清单',async()=>{
  const old='assets/minecraft/textures/blocks/stone.png',modern=old.replace('blocks','block');
  const lang='assets/minecraft/lang/zh_cn.lang',json='assets/minecraft/lang/zh_cn.json';
  const from={format:3,keys:new Set([old]),languages:{en_us:{template:{'tile.stone.name':'Stone'}}}};
  const to={format:46,keys:new Set([modern]),languages:{en_us:{template:{'block.minecraft.stone':'Stone'}}}};
  const source={[old]:'source',[old+'.mcmeta']:'side',[modern]:'other',[lang]:'tile.stone.name=甲\nblock.minecraft.stone=乙\ncustom.unknown=未确认'};
  const result=await buildConversion(null,'1.12.2','1.21.4',from,to,{keys:Object.keys(source),read:key=>Buffer.from(source[key])});
  const {zip,report}=result;
  for(const key of [old,modern,old+'.mcmeta'])assert.equal(zip.readAsText(key),source[key]);
  assert.deepEqual(JSON.parse(zip.readAsText(json)),rules.parseLangFile(source[lang]));
  assert.deepEqual(report.review.find(([key])=>key===lang)[2].map(item=>item.key),['tile.stone.name','custom.unknown']);
  const raw=Buffer.from(JSON.stringify({'block.minecraft.stone':'第一行\n第二行'}));
  const reversed=await buildConversion(null,'1.21.4','1.12.2',to,from,{keys:[json],read:()=>raw});
  assert.deepEqual(reversed.zip.readFile(json),raw);
  assert.equal(reversed.report.review[0][0],json);
});

test('大小写路径、重复键和参数冲突不丢译文，旧版草方块与草植物有不同语义',async()=>{
  const lower='assets/mod/lang/zh_cn.lang',upper='assets/mod/lang/zh_CN.lang';
  const legacy={format:2,keys:new Set()},old={format:3,keys:new Set()};
  for(const keys of [[lower,upper],[upper,lower]]){
    const input={keys,read:key=>Buffer.from('title='+key)};
    const {zip,report}=await buildConversion(null,'1.10.2','1.12.2',legacy,old,input);
    for(const key of keys)assert.equal(zip.readAsText(key),'title='+key);
    assert.equal(report.review.length,2);
  }
  const {translationLinks,samePlaceholders}=require('../resource-names.cjs');
  const then={zh_cn:{template:{'tile.grass.name':'草方块','tile.tallgrass.grass.name':'草',
    'tile.stone.granite.name':'花岗岩','tile.cloth.white.name':'白色羊毛','menu.welcome':'欢迎 %1$s'}}};
  const now={zh_cn:{template:{'block.minecraft.grass_block':'草方块','block.minecraft.grass':'草',
    'block.minecraft.granite':'花岗岩','block.minecraft.white_wool':'白色羊毛','menu.welcome':'欢迎 %1$s'}}};
  const forward=translationLinks(then,now),reverse=translationLinks(now,then);
  for(const [id,block] of [['grass','grass_block'],['tallgrass.grass','grass'],['stone.granite','granite'],['cloth.white','white_wool']]){
    assert.equal(forward('tile.'+id+'.name'),'block.minecraft.'+block);
    assert.equal(reverse('block.minecraft.'+block),'tile.'+id+'.name');
  }
  assert.equal(samePlaceholders('你好 %1','Hi %1 %2'),false);
  assert.equal(samePlaceholders('%% %1$s','%% %2$d'),false);
  const key='assets/minecraft/lang/zh_cn.lang',duplicate='assets/mod/lang/en_us.json';
  const source=Buffer.from('{"title":"first","title":"last"}');
  const from={...old,languages:then},to={format:4,keys:new Set(),languages:now};
  const warning=await buildConversion(null,'1.12.2','1.13',from,to,{keys:[key],read:()=>Buffer.from('menu.welcome=欢迎')});
  assert.equal(warning.report.review[0][2][0].reason,'language-value-incompatible');
  const result=await buildConversion(null,'1.13','1.12.2',to,from,{keys:[duplicate],read:()=>source});
  assert.deepEqual(result.zip.readFile(duplicate),source);
  assert.equal(result.report.review[0][0],duplicate);
});

test('模型中仅引用客户端的贴图也会迁移，无法确定的槽位单独报告',async()=>{
  const model='assets/minecraft/models/block/stone.json';
  const from={format:3,keys:new Set([model,'assets/minecraft/textures/blocks/stone_granite.png','assets/minecraft/textures/blocks/unknown.png'])};
  const to={format:4,keys:new Set([model,'assets/minecraft/textures/block/granite.png'])};
  const raw=Buffer.from('{"textures":{"all":"minecraft:blocks/stone_granite","end":"blocks/unknown"}}');
  const {zip,report}=await buildConversion(null,'1.12.2','1.13',from,to,{keys:[model],read:()=>raw});
  assert.deepEqual(JSON.parse(zip.readAsText(model)).textures,{all:'minecraft:block/granite',end:'blocks/unknown'});
  assert.deepEqual(report.review[0][2],{slot:'end',reference:'blocks/unknown'});
});

test('旧语言文件保留注释和顺序并支持删除键',()=>{
  const previous='# header\r\nsecond=2\r\nfirst=1=one\r\n';
  assert.deepEqual(rules.parseLangFile(previous),{second:'2',first:'1=one'});
  assert.equal(rules.serializeLangFile({first:null,second:'updated',third:'3'},previous),'# header\r\nsecond=updated\r\nthird=3\r\n');
  assert.equal(rules.classifyResourceIcon('late/assets/example/items/test.json','text'),'fileModel');
  assert.equal(rules.classifyResourceIcon('pack.png','texture'),'packInfo');
});

test('资源包信息、封面与覆盖层模板通过项目接口保存',async context=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-version-rules-'));
  context.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='26.3';
  await core.create({root,name:'Initial',version});
  const original=await core.readPackInfo(root,version);
  const result=await core.savePackInfo(root,version,{
    name:'Updated',author:'Author',pack:{description:{text:'Hello'}},rawExtra:{custom:true},
    overlays:{entries:[{directory:'extra',min_format:[97,1],max_format:[97,1]}]},ensureOverlayDirs:true
  },original.packMetaRev);
  assert.equal(result.view.name,'Updated');
  assert.equal(result.info.packMeta.author,'Author');
  assert.equal(result.info.packMeta.custom,true);
  assert.deepEqual(result.info.packMeta.pack.min_format,[97,1]);
  await assert.rejects(core.savePackInfo(root,version,{author:'Other'},original.packMetaRev));
  const key='extra/assets/minecraft/atlases/example.json';
  const template=await core.createResourceTemplate(root,version,'atlases',key);
  assert.equal(template.view.entries.find(entry=>entry.key===key).overlay,'extra');
  await assert.rejects(core.createResourceTemplate(root,version,'atlases',key));
  const cover=await core.savePackCover(root,version,encodePng(2,1,Buffer.alloc(8,255)),64);
  assert.equal(cover.cover.width,64);
  assert.equal(cover.cover.height,64);
  assert.equal((await core.readThumbnails(root,version,['pack.png','missing.png']))['pack.png'],cover.cover.dataUrl);
  assert.equal((await core.diagnose(root)).issues.length,0);
  assert.equal((await core.deletePackCover(root,version)).view.hasCover,false);
});

test('上行覆盖包保留低版根资源、已有范围和原件',async context=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-overlay-up-'));
  context.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source='1.21.1',target='26.3',legacyKey='assets/minecraft/textures/item/broken_elytra.png';
  const modernKey='assets/minecraft/textures/item/elytra_broken.png';
  await core.create({root,name:'Overlay',version:source});
  const dir=path.join(root,'versions',source);
  const existing=[{directory:'first',formats:[34,42]},{directory:'second',formats:{min_inclusive:42,max_inclusive:46}}];
  const original=JSON.stringify({pack:{pack_format:34,supported_formats:[32,46],description:'Original'},overlays:{entries:existing}});
  await fs.writeFile(path.join(dir,'pack.mcmeta'),original);
  for(const key of [legacyKey,`first/${legacyKey}`,`second/${legacyKey}`]){
    await fs.mkdir(path.dirname(path.join(dir,key)),{recursive:true});
    await fs.writeFile(path.join(dir,key),key);
  }
  const from={format:34,keys:new Set([legacyKey])},to={format:[97,1],keys:new Set([modernKey])};
  const destination=path.join(root,'output','combined.zip');
  await convert(root,source,target,from,to,destination,'overlay');
  const zip=new Zip(destination),meta=JSON.parse(zip.readAsText('pack.mcmeta'));
  const [created,...preserved]=meta.overlays.entries;
  assert.deepEqual(meta.pack.min_format,[32,0]);
  assert.deepEqual(meta.pack.max_format,[97,1]);
  assert.deepEqual(meta.pack.supported_formats,[32,64]);
  assert.equal(meta.pack.pack_format,34);
  assert.deepEqual(created.min_format,[97,1]);
  assert.deepEqual(created.max_format,[97,1]);
  assert.deepEqual(created.formats,[97,97]);
  assert.deepEqual(preserved.map(entry=>[entry.directory,entry.formats]),existing.map(entry=>[entry.directory,entry.formats]));
  assert.equal(zip.readAsText(legacyKey),legacyKey);
  assert.equal(zip.readAsText(`${created.directory}/${modernKey}`),legacyKey);
  assert.equal(zip.readAsText(`first/${legacyKey}`),`first/${legacyKey}`);
  const report=JSON.parse(zip.readAsText('工作台转换报告.json'));
  assert.ok(report.review.some(([key])=>key===legacyKey));
  assert.equal(await fs.readFile(path.join(dir,'pack.mcmeta'),'utf8'),original);
  assert.equal(await fs.readFile(path.join(dir,legacyKey),'utf8'),legacyKey);
  await assert.rejects(fs.stat(path.join(dir,created.directory)),{code:'ENOENT'});
});

test('下行覆盖包将转换产物放在根并恢复原有高版范围',async context=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-overlay-down-'));
  context.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source='26.3',target='1.21.1',legacyKey='assets/minecraft/textures/item/broken_elytra.png';
  const modernKey='assets/minecraft/textures/item/elytra_broken.png';
  await core.create({root,name:'Overlay',version:source});
  const dir=path.join(root,'versions',source),metadata=path.join(dir,'pack.mcmeta');
  await fs.mkdir(path.dirname(path.join(dir,modernKey)),{recursive:true});
  await fs.writeFile(path.join(dir,modernKey),'original');
  await fs.writeFile(metadata,JSON.stringify({pack:{description:'Original',min_format:[84,0],max_format:[97,1]}}));
  const from={format:[97,1],keys:new Set([modernKey])},to={format:34,keys:new Set([legacyKey])};
  const {zip,report}=await buildOverlayConversion(root,source,target,from,to);
  const meta=JSON.parse(zip.readAsText('pack.mcmeta')),entry=meta.overlays.entries[0];
  assert.equal(meta.pack.pack_format,34);
  assert.deepEqual(entry.min_format,[84,0]);
  assert.deepEqual(entry.max_format,[97,1]);
  assert.equal(zip.readAsText(legacyKey),'original');
  assert.equal(zip.readAsText(`${entry.directory}/${modernKey}`),'original');
  assert.ok(report.review.some(([key])=>key===legacyKey));
  await fs.writeFile(metadata,JSON.stringify({pack:{description:'Original',pack_format:34,supported_formats:[34,64],min_format:[34,0],max_format:[97,1]}}));
  await assert.rejects(buildOverlayConversion(root,source,target,from,to),error=>error.messageKey==='conversion.error.overlayRange');
});

test('覆盖层原图在活动版本中独立读写，拒绝未绑定或越界请求',async context=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-overlay-editor-'));
  context.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',baseKey='assets/minecraft/textures/gui/sprites/example.png';
  const directory='Extra.Layer',key=`${directory}/${baseKey}`,versionDir=path.join(root,'versions',version);
  const base=encodePng(1,1,Buffer.from([255,0,0,255]));
  const original=encodePng(1,1,Buffer.from([0,255,0,255]));
  const edited=encodePng(1,1,Buffer.from([0,0,255,255]));
  await core.create({root,name:'Overlay',version});
  await core.saveTexture(root,baseKey,base);
  await fs.mkdir(path.dirname(path.join(root,'resources',key)),{recursive:true});
  await fs.writeFile(path.join(root,'resources',key),original);
  const view=await core.inspect(root),entry=view.entries.find(item=>item.key===key);
  assert.equal(entry.capabilities.pixelEdit,true);
  assert.equal(entry.capabilities.projectMode,false);
  assert.deepEqual(await core.readOriginalTexture(root,version,key),original);
  await assert.rejects(core.readOriginalTexture(root,version,`../${baseKey}`));
  await assert.rejects(core.saveTexture(root,key,edited));
  await assert.rejects(core.saveTexture(root,key,edited,'1.21.4'));
  await assert.rejects(core.saveTexture(root,`${directory}/${baseKey}/../escape.png`,edited,version));
  await core.saveTexture(root,key,edited,version);
  assert.deepEqual(await fs.readFile(path.join(versionDir,key)),edited);
  assert.deepEqual(await fs.readFile(path.join(root,'resources',key)),original);
  assert.deepEqual(await core.readOriginalTexture(root,version,baseKey),base);

  await fs.writeFile(path.join(versionDir,'pack.mcmeta'),JSON.stringify({
    pack:{pack_format:42,description:'Overlay'},overlays:{entries:[{directory,formats:15}]}
  }));
  const sidecar=key+'.mcmeta',valid={gui:{scaling:{type:'nine_slice',width:5,height:5,border:2}},custom:{keep:true}};
  await fs.writeFile(path.join(versionDir,sidecar),JSON.stringify(valid));
  const issues=await core.validateResourceDraft(root,version,sidecar,JSON.stringify(valid));
  assert.ok(issues.some(issue=>issue.severity==='warn'&&!issue.blocking));
  valid.gui.scaling.border=3;
  const rejected=await core.validateResourceDraft(root,version,sidecar,JSON.stringify(valid));
  assert.ok(rejected.some(issue=>issue.severity==='error'&&issue.blocking));
});

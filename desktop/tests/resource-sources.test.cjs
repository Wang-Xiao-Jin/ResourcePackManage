const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const Zip=require('adm-zip');
const core=require('../project.cjs');
const {archiveSource,directorySource,mixTemplateSources,resolveTemplateReaders,templateArchiveEntries,externalSources,previewBytes,resourceKind}=require('../resource-sources.cjs');
const {createResourceGraphCache}=require('../resource-graph.cjs');

test('模板来源在三端切换后保存并按该来源读取，项目目标保持不变',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-official-template-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.4';
  await core.create({root,name:'Template source',version});
  await core.updateTemplateSources(root,version,{legacy:[]});
  const javaKey='assets/minecraft/models/block/example.json',bedrockKey='models/blocks/example.json';
  const java={sourceId:'mojang-java',edition:'java',distribution:'java',gameVersion:'1.20.1',channel:'release',revision:'java-fixture',digest:null};
  const bedrock={sourceId:'Mojang/bedrock-samples',edition:'bedrock',distribution:'bedrock',gameVersion:'1.21.90',channel:'preview',revision:'preview-fixture',digest:null};
  const netease={...bedrock,sourceId:'netease-configured',distribution:'netease',gameVersion:'3.4',channel:'release',revision:'netease-fixture'};
  const reader=(ref,key,value)=>({ref,keys:[key],read:async requested=>requested===key?Buffer.from(value):null});
  const main=await fs.readFile(path.join(__dirname,'..','main.cjs'),'utf8');
  const section=(start,end)=>main.slice(main.indexOf(start),main.indexOf(end));
  const resourceTabSettings=(root,version)=>core.readResourceTabConfig(root,version);
  let previewCached=true;
  const {readTemplateSources,sourceReader,templateSource}=vm.runInNewContext(
    `${section('async function cachedOfficialArchive','async function saveProjects')}
     ${section('const templateTabSourceId','function resizeResourceThumbnail')}
     ({readTemplateSources,sourceReader,templateSource})`,{
      resourceTabSettings,resolveTemplateReaders,mixTemplateSources,
      t:key=>key,localizedError:require('../locales.cjs').localizedError,
      templateKey:require('../resource-sources.cjs').templateKey,bedrockResourceKey:require('../paths.cjs').bedrockResourceKey,
      official:{templateAssets:async id=>reader(undefined,javaKey,id),cachedArchive:async ref=>reader(ref,javaKey,ref.gameVersion)},
      bedrock:{cached:async ref=>previewCached?reader(ref,bedrockKey,ref.gameVersion):null},
      neteaseReader:async ref=>reader(ref,bedrockKey,ref.gameVersion),
    });
  const original=(await resourceTabSettings(root,version)).defaults[1];
  assert.equal((await (await templateSource(root,version)).read(javaKey)).toString(),version);
  for(const [ref,key] of [[java,javaKey],[bedrock,bedrockKey],[netease,bedrockKey]]){
    const tab={...original,officialRef:ref};
    await core.saveResourceTabs(root,version,[tab]);
    const settings=await resourceTabSettings(root,version);
    assert.deepEqual(settings.tabs[0].officialRef,ref);
    const result=await readTemplateSources(root,version,tab.sourceIds,settings,settings.tabs[0]);
    const index=await core.templateIndex(root,version,result.source,tab.mode,true);
    assert.deepEqual(index.keys,[key]);
    const preview=await sourceReader(root,version,{kind:'template',id:index.sourceIds[key]});
    assert.equal((await preview(key,1024)).toString(),ref.gameVersion);
    assert.equal((await (await templateSource(root,version)).read(key)).toString(),ref.gameVersion);
    assert.equal((await core.inspect(root)).version,version);
  }
  previewCached=false;
  await core.saveResourceTabs(root,version,[{...original,officialRef:bedrock}]);
  assert.equal(await templateSource(root,version),null);
  await core.saveResourceTabs(root,version,[original]);
  assert.equal((await (await templateSource(root,version)).read(javaKey)).toString(),version);
});

test('resource graph searches effective paths, tracks independent states and pages a cyclic graph',async()=>{
  const block='assets/minecraft/blockstates/grass_block.json';
  const model='assets/minecraft/models/block/grass_block.json';
  const parent='assets/minecraft/models/block/ground.json';
  const dirt='assets/minecraft/textures/block/dirt.png';
  const top='assets/minecraft/textures/block/grass_block_top.png';
  const side='assets/minecraft/textures/block/grass_block_side.png';
  const overlay='assets/minecraft/textures/block/grass_block_side_overlay.png';
  const missing='assets/minecraft/textures/block/absent.png';
  const loop='assets/minecraft/models/block/loop.json';
  const documents={
    [block]:{variants:{'':{model:'minecraft:block/grass_block'}}},
    [model]:{parent:'minecraft:block/ground',textures:{bottom:'minecraft:block/dirt',top:'minecraft:block/grass_block_top',
      side:'minecraft:block/grass_block_side',overlay:'minecraft:block/grass_block_side_overlay',missing:'minecraft:block/absent'}},
    [parent]:{parent:'minecraft:block/loop'},[loop]:{parent:'minecraft:block/ground'}
  };
  const reader=(id,keys)=>({id,source:{keys,notesRevision:`${id}-1`,read:key=>documents[key]&&Buffer.from(JSON.stringify(documents[key]))}});
  const base=reader('base',[...Object.keys(documents),dirt,top,side,overlay]);
  const upper=reader('upper',[dirt,top]);
  const target={projectId:'pack',variantId:'test',resourceKey:dirt,sourceId:'base',sourceRevision:'base-1'};
  const rule={id:'grass-base',pluginId:'test-plugin',kind:'search',scope:{query:'草方块'},priority:1,entryNodeId:'match',
    nodes:[{id:'match',op:'matchResource',params:{pattern:block}},{id:'return',op:'return',params:{value:{depth:4}}}],
    edges:[{fromNode:'match',fromPort:'true',toNode:'return',toPort:'in',order:0}]};
  const cache=createResourceGraphCache();
  const input={variantId:'test',project:{keys:[]},projectId:'pack',drawn:[dirt],
    template:mixTemplateSources([upper,base]),notes:{notes:[{id:'note',targets:[target]}],
      markers:[{id:'marker',status:'open',targetRef:target},{id:'closed',status:'closed',targetRef:target}]},
    snapshot:{id:'one',search:[rule]}};
  const graph=await cache.get('pack',input);
  assert.ok(graph.search({query:'草方块'}).nodes.some(node=>node.key===block));
  assert.ok(!graph.search({query:'草方块'}).nodes.some(node=>node.key===dirt));
  const auto=graph.search({query:'草方块',mode:'auto'});
  for(const key of [dirt,top,side,overlay])assert.ok(auto.nodes.some(node=>node.key===key),key);
  assert.equal(auto.edges.find(edge=>edge.to===`resource:${dirt}`).declaration,'textures.bottom');
  assert.equal(auto.nodes.find(node=>node.key===top).drawn,false);
  const states=graph.search({query:'草方块',mode:'auto',filters:{drawn:true,repair:true,noted:true}});
  assert.deepEqual(states.nodes.map(node=>[node.key,node.markerIds]),[[dirt,['marker']]]);
  const custom=graph.search({query:'草方块',mode:'custom'});
  assert.equal(custom.matches.find(row=>row.node.key===dirt).reasons[0].ruleId,'grass-base');
  const request={nodeId:`resource:${model}`,direction:'out',depth:8,pageSize:3};
  const expanded=[];
  let cursor=null;
  do{
    const page=graph.expand({...request,cursor});
    expanded.push(...page.nodes);
    cursor=page.nextCursor;
  }while(cursor);
  assert.equal(new Set(expanded.map(node=>node.id)).size,expanded.length);
  assert.ok(expanded.some(node=>node.key===missing&&node.missing));
  assert.ok(expanded.some(node=>node.key===loop));
  const filtered={...request,pageSize:1,filters:{kinds:['model']}};
  const pagedEdges=new Map(),endpoints=new Map();
  let edgeOnlyPage=false;
  do{
    const page=graph.expand({...filtered,cursor});
    if(!page.nodes.length&&page.edges.length)edgeOnlyPage=true;
    for(const edge of page.edges)pagedEdges.set(edge.id,edge);
    for(const node of page.endpoints)endpoints.set(node.id,node);
    cursor=page.nextCursor;
  }while(cursor);
  assert.ok(edgeOnlyPage);
  assert.deepEqual([...pagedEdges.keys()].sort(),graph.expand({...filtered,pageSize:200}).edges.map(edge=>edge.id).sort());
  assert.equal(endpoints.get(`resource:${dirt}`).key,dirt);
  assert.equal(endpoints.get(`resource:${missing}`).missing,true);
  const reverse=graph.expand({nodeId:`resource:${dirt}`,direction:'in',depth:2});
  assert.ok(reverse.nodes.some(node=>node.key===block));
  assert.deepEqual(auto.nodes.find(node=>node.key===dirt).candidates.map(item=>item.id),['upper','base']);
  const reordered=await cache.get('pack',{...input,template:mixTemplateSources([base,upper])});
  assert.equal(reordered.search({query:'草方块',mode:'auto'}).edges.find(edge=>edge.to===`resource:${dirt}`).hit.id,'base');
  assert.equal(reordered.expand({...request,cursor:graph.expand(request).nextCursor}).stale,true);
});
const {encodePng}=require('../tools/codec.cjs');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');
const ts=require('typescript');
const {catalog}=require('../official.cjs');
const {bedrockCatalog,neteaseDiff}=require('../bedrock-sources.cjs');
const {sourceRef}=require('../source-catalog.cjs');

test('保存原图后按变体持久化已绘制状态，并保留已有贴图工程',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-drawn-original-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',otherVersion='1.21.4';
  const original='assets/example/textures/item/original.png',drawing='assets/example/textures/item/drawing.png';
  await core.create({root,name:'Drawn originals',version});
  await core.saveTextureProject(root,version,drawing,{palette:[],doc:{width:1,height:1,
    layers:[{id:'paint',parentId:null,kind:'layer',name:'Paint',visible:true,locked:false,opacity:1,blend:'normal'}],
    frames:[{id:'frame',durationMs:100}],cels:[],buffers:[],tags:[]}});
  const png=encodePng(1,1,Uint8Array.of(10,20,30,255));
  await core.importSourceResource(root,version,original,png);
  assert.deepEqual(await core.listDrawnTextures(root,version),[drawing]);
  await core.saveTexture(root,original,encodePng(1,1,Uint8Array.of(30,20,10,255)),version);
  assert.deepEqual(await core.listDrawnTextures(root,version),[drawing,original]);
  await core.addVersion(root,otherVersion,46);
  assert.deepEqual(await core.listDrawnTextures(root,otherVersion),[]);
  assert.equal(await core.hasTextureProject(root,version,original),false);
});

test('资源搜索按命名空间和翻译键合并原版、模板与项目，修改译文后立即更新',async()=>{
  const lang='assets/minecraft/lang/zh_cn.json',model='assets/minecraft/items/cherry_log.json';
  const top='assets/minecraft/textures/block/cherry_log_top.png',door='assets/minecraft/textures/block/cherry_door_bottom.png';
  const other='assets/other/textures/block/cherry_log.png';
  const template={keys:[lang,top,door,model,other],read:async()=>Buffer.from('{"block.minecraft.cherry_log":"樱花原木"}')};
  const project={keys:[lang,door,top],read:async()=>Buffer.from('{"block.minecraft.cherry_door":"粉色木门"}')};
  const cache=createResourceGraphCache();
  const input={variantId:'26.4.1',template,project,staticOnly:true,languages:{zh_cn:{rev:'first',template:{
    'block.minecraft.cherry_log':'过时译名','block.minecraft.cherry_door':'樱花木门','block.minecraft.custom':'来自版本的词'}
  }}};
  const custom='assets/minecraft/textures/block/custom.png';
  template.keys.push(custom);
  const search=(graph,query)=>graph.search({mode:'default',query,filters:{scope:'template',browserKeys:template.keys}}).browserKeys;
  const graph=await cache.get('translations',input);
  assert.deepEqual(search(graph,'樱花'),[model,door,top]);
  assert.deepEqual(search(graph,'樱花 TOP'),[top]);
  assert.deepEqual(search(graph,'block.minecraft.cherry_log'),[model,top]);
  assert.deepEqual(search(graph,'过时译名'),[]);
  assert.deepEqual(search(graph,'粉色木门'),[]);
  const pack=query=>graph.search({mode:'default',query,filters:{scope:'pack',browserKeys:project.keys}}).browserKeys;
  assert.deepEqual(pack('粉色木门'),[door]);
  assert.deepEqual(pack('樱花'),[top]);
  assert.deepEqual(search(graph,'来自版本的词'),[custom]);
  const next=await cache.get('translations',{...input,languages:{zh_cn:{rev:'second',template:{'block.minecraft.custom':'另一版'}}}});
  assert.deepEqual(search(next,'另一版'),[custom]);
  assert.deepEqual(search(next,'来自版本的词'),[]);
});

test('旧版 Java 和基岩语言文件支持旧资源名、英文桥接与多层覆盖',async()=>{
  const keys=['assets/minecraft/textures/items/diamond_sword.png','assets/minecraft/textures/blocks/planks_oak.png',
    'assets/minecraft/blockstates/dark_oak_double_slab.json','assets/minecraft/textures/blocks/door_wood_upper.png'];
  const old={'assets/minecraft/lang/zh_CN.lang':'item.swordDiamond.name=钻石剑\ntile.wood.oak.name=橡木木板\ntile.woodSlab.big_oak.name=深色橡木台阶\nitem.doorOak.name=橡木门',
    'assets/minecraft/lang/en_US.lang':'item.swordDiamond.name=Diamond Sword'};
  const input={variantId:'1.12.2',staticOnly:true,project:{keys:[...keys,...Object.keys(old)],read:key=>Buffer.from(old[key])}};
  const cache=createResourceGraphCache(),graph=await cache.get('legacy',input);
  assert.equal(graph.search({query:'钻石剑'}).nodes[0].key,keys[0]);
  assert.equal(graph.search({query:'oak_planks'}).nodes[0].key,keys[1]);
  assert.equal(graph.search({query:'橡木木板'}).nodes[0].key,keys[1]);
  assert.equal(graph.search({query:'深色橡木台阶'}).nodes[0].key,keys[2]);
  assert.equal(graph.search({query:'橡木门'}).nodes[0].key,keys[3]);
  const layer=(id,body)=>({id,source:{ref:{edition:'bedrock'},keys:['texts/zh_CN.lang','textures/blocks/amber_lamp_top.png','textures/items/torch.png'],read:()=>Buffer.from(body)}});
  const bedrock=await cache.get('bedrock',{variantId:'other',project:{keys:[]},staticOnly:true,template:mixTemplateSources([
    layer('override','item.torch.name=火把'),layer('base','tile.amber_lamp.name=琥珀灯\t##comment\nitem.torch.name=旧火把')
  ])});
  assert.equal(bedrock.search({query:'琥珀灯'}).nodes[0].key,'textures/blocks/amber_lamp_top.png');
  assert.equal(bedrock.search({query:'旧火把'}).total,0);
  assert.equal(bedrock.search({query:'火把'}).total,1);
});

test('模型变体、容器目录和粒子图集匹配实际所属名称，保留不同物品的区别',async()=>{
  const files=['blockstates/cherry_log.json','models/block/cherry_log_horizontal_90.json',
    'textures/entity/boat/cherry.png','textures/entity/signs/hanging/cherry.png','particles/cherry_leaves.json',
    'textures/particle/blossom_0.png','textures/item/beef.png','textures/item/cooked_beef.png'];
  const keys=files.map(file=>'assets/minecraft/'+file);
  const graph=await createResourceGraphCache().get('owners',{variantId:'fixture',staticOnly:true,
    project:{keys,read:key=>key===keys[4]?Buffer.from('{"textures":["minecraft:blossom_0"]}'):null},
    languages:{zh_cn:{rev:'fixture',template:{
      'block.minecraft.cherry_log':'樱花原木','block.minecraft.cherry_leaves':'樱花树叶',
      'entity.minecraft.cherry_boat':'樱花木船','block.minecraft.cherry_hanging_sign':'悬挂式樱花木告示牌',
      'item.minecraft.beef':'生牛肉','item.minecraft.cooked_beef':'牛排'
    }}}});
  const search=query=>graph.search({query,filters:{browserKeys:keys}}).browserKeys;
  assert.deepEqual(search('樱花'),keys.slice(0,6).sort());
  assert.deepEqual(search('生牛肉'),[keys[6]]);
  assert.deepEqual(search('牛排'),[keys[7]]);
});

test('混合来源按获胜文件采用对应版本，不跨用不同版本的同名翻译键',async()=>{
  const key='assets/minecraft/textures/block/log_top.png',side=key.replace('_top','_side');
  const snapshots=(rev,word)=>({zh_cn:{rev,template:{'block.minecraft.log':word}}});
  const layer=(id,keys)=>({id,source:{keys,ref:{gameVersion:id,edition:'java'}}});
  const cache=createResourceGraphCache(),input={variantId:'v',staticOnly:true,project:{keys:[]},
    template:mixTemplateSources([layer('1.12.2',[key]),layer('26.4.1',[key,side])]),
    variant:{edition:'java',targetGameVersion:'26.4.1'},languages:snapshots('one','新版译名'),
    sourceLanguages:new Map([['1.12.2',snapshots('two','旧版译名')]])};
  const find=(graph,query)=>graph.search({query,filters:{browserKeys:[key,side],scope:'template'}}).browserKeys;
  const before=await cache.get('layers',input);
  assert.deepEqual(find(before,'旧版译名'),[key]);
  assert.deepEqual(find(before,'新版译名'),[side]);
  input.sourceLanguages.set('1.12.2',snapshots('three','更新后的译名'));
  const after=await cache.get('layers',input);
  assert.deepEqual(find(after,'旧版译名'),[]);
  assert.deepEqual(find(after,'更新后的译名'),[key]);
});

test('项目图集和粒子覆盖不改变模板中的原始映射',async()=>{
  for(const [definition,prefix,map] of [
    ['assets/minecraft/particles/cherry_leaves.json','assets/minecraft/textures/particle/',name=>({textures:[name]})],
    ['textures/terrain_texture.json','textures/blocks/',name=>({texture_data:{cherry_leaves:{textures:'textures/blocks/'+name}}})]
  ]){
    const a=prefix+'glyph_a.png',b=prefix+'glyph_b.png',keys=[a,b,definition];
    const source=name=>({keys,read:()=>Buffer.from(JSON.stringify(map(name)))});
    const graph=await createResourceGraphCache().get('maps',{variantId:'v',staticOnly:true,project:source('glyph_b'),
      template:source('glyph_a'),languages:{zh_cn:{rev:'cn',template:{'block.minecraft.cherry_leaves':'樱花树叶'}}}});
    const find=scope=>graph.search({query:'樱花 glyph',filters:{browserKeys:keys,scope}}).browserKeys;
    assert.deepEqual(find('template'),[a]);
    assert.deepEqual(find('pack'),[b]);
  }
});

test('本地多语种可混合搜索，不把同名声音和界面文件当作方块',async()=>{
  const locales={fr_fr:'Planches de cerisier',ja_jp:'サクラの板材',zh_tw:'櫻花木材'};
  const keys=['textures/block/dial.png','textures/gui/dial.png','sounds/dial.ogg',...Object.keys(locales).map(lang=>'lang/'+lang+'.json')].map(key=>'assets/demo/'+key);
  const graph=await createResourceGraphCache().get('locales',{variantId:'v',staticOnly:true,project:{
    keys,read:key=>Buffer.from(JSON.stringify({'block.demo.dial':locales[key.split('/').pop().split('.')[0]]}))
  }});
  for(const query of ['PLANCHES CERISIER','サクラ','櫻花','櫻花 CERISIER']){
    assert.deepEqual(graph.search({query,filters:{browserKeys:keys}}).browserKeys,[keys[0]]);
  }
  assert.equal(graph.search({query:'櫻花 ogg'}).total,0);
});

test('默认搜索将全部匹配路径交给资源列表，模板差集和后缀不受关系分页影响',async()=>{
  const keys=Array.from({length:143},(_,n)=>`assets/minecraft/textures/block/blossom_${n}.png`);
  const graph=await createResourceGraphCache().get('many',{variantId:'fixture',project:{keys:[keys[0]]},
    template:{keys},staticOnly:true,languages:{zh_cn:{rev:'fixture',template:{'block.minecraft.blossom':'花朵'}}}});
  const result=graph.search({mode:'default',query:'花朵',filters:{scope:'template',browserKeys:keys.slice(1)}});
  assert.equal(result.total,142);
  assert.equal(result.browserKeys.length,142);
  assert.equal(result.nextCursor,null);
  assert.ok(!result.browserKeys.includes(keys[0]));
  assert.ok(result.browserKeys.includes(keys[99]));
});

test('合法的 constructor 资源名可建图并通过默认搜索命中',async()=>{
  const key='assets/example/textures/item/constructor.png';
  const graph=await createResourceGraphCache().get('constructor-pack',{variantId:'test',project:{keys:[key]}});
  const result=graph.search({query:'constructor'});
  assert.equal(result.degraded,false);
  assert.deepEqual(result.nodes.map(node=>[node.key,node.aliases]),[[key,[]]]);
});

test('同一基岩归档的不同根按首次命中的层读取资源和伴生文件',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-archive-roots-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const archive=new Zip(),file=path.join(root,'layers.zip');
  const shared='textures/shared.png',firstOnly='textures/first.png',lastOnly='textures/last.png';
  for(const [entry,bytes] of [[`first/${shared}`,'first'],[`last/${shared}`,'last'],
    [`first/${shared}.mcmeta`,'first sidecar'],[`last/${shared}.mcmeta`,'last sidecar'],
    [`first/${firstOnly}`,'first only'],[`last/${lastOnly}`,'last only']])archive.addFile(entry,Buffer.from(bytes));
  archive.writeZip(file);
  const first=await archiveSource(file,{edition:'bedrock',root:'first'});
  const last=await archiveSource(file,{edition:'bedrock',root:'last'});
  const mixed=mixTemplateSources([first,last].map(source=>({id:source.ref.sourceId,source})));
  assert.equal(String(await mixed.read(firstOnly,1024)),'first only');
  assert.equal(String(await mixed.read(lastOnly,1024)),'last only');
  const {bytes,sidecar}=await mixed.readWithSidecar(shared,1024);
  assert.equal(String(bytes),'first');
  assert.equal(String(sidecar),'first sidecar');
  assert.deepEqual(mixed.coverageChain(shared).map(candidate=>candidate.selectedRoot),['first','last']);
});

test('阶段 1 来源目录保留 Java 通道和基岩分页修订，刷新失败可从磁盘回退',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-source-catalog-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const javaRows=[['1.21.4','release'],['25w01a','snapshot'],['1.21.5-pre1','snapshot'],
    ['1.21.5-rc1','snapshot'],['b1.7.3','old_beta'],['a1.2.6','old_alpha']];
  const revision='a'.repeat(40),javaDirectory=path.join(root,'java');
  const java=catalog(javaDirectory,async()=>Response.json({latest:{release:'1.21.4'},versions:javaRows.map(([id,type])=>({id,type,sha1:revision}))}));
  assert.deepEqual((await java.versions()).versions.map(row=>[row.ref.gameVersion,row.ref.channel]),
    javaRows.map(([id,type])=>[id,id.includes('-pre')?'pre-release':id.includes('-rc')?'rc':type]));
  const fail=async()=>{throw new Error('offline');};
  assert.equal((await catalog(javaDirectory,fail).versions(true)).offline,true);
  const sampleDirectory=path.join(root,'bedrock'),calls=[];
  const zip=new Zip();
  zip.addFile('samples/resource_pack/textures/items/example.png',Buffer.from('example'));
  const bytes=zip.toBuffer(),damaged=Buffer.from(bytes);
  const offset=30+damaged.readUInt16LE(26)+damaged.readUInt16LE(28);
  damaged[offset]^=0xff;
  let downloadBytes=damaged;
  const bedrock=bedrockCatalog(sampleDirectory,async url=>{
    calls.push(url);
    if(url.includes('codeload'))return new Response(downloadBytes);
    if(url.includes('/releases?'))return Response.json([{tag_name:'v1.21.30.20-preview',prerelease:true}]);
    const tag=name=>({name,commit:{sha:revision}});
    return Response.json(url.endsWith('page=1')?[tag('v1.21.20'),...Array.from({length:99},()=>tag('invalid'))]:[tag('v1.21.30.20-preview')]);
  });
  const first=await bedrock.versions();
  assert.deepEqual(first.versions.map(row=>row.ref.channel),['release','preview']);
  assert.ok(calls.some(url=>url.includes('/tags?')&&url.endsWith('page=2')));
  assert.equal(calls.some(url=>url.includes('codeload')),false);
  await assert.rejects(bedrock.download(first.versions[0].ref));
  const revisionDir=path.join(sampleDirectory,'revisions',revision);
  assert.deepEqual(await fs.readdir(revisionDir),[]);
  downloadBytes=bytes;
  const [download,again]=await Promise.all([bedrock.download(first.versions[0].ref),bedrock.download(first.versions[0].ref)]);
  assert.deepEqual(download.ref,again.ref);
  const localCatalog=bedrockCatalog(sampleDirectory,fail);
  const [installed]=await localCatalog.downloadedRefs();
  assert.deepEqual(installed,download.ref);
  assert.deepEqual((await localCatalog.cached(installed,undefined,true)).keys,download.keys);
  assert.equal(calls.filter(url=>url.includes('codeload')).length,2);
  await assert.rejects(bedrock.cached({...download.ref,channel:'preview'}),/identity mismatch/);
  await assert.rejects(bedrock.cached({...download.ref,gameVersion:'1.21.99'}),/identity mismatch/);
  assert.equal((await bedrock.cached(first.versions[1].ref)).ref.channel,'preview');
  await fs.writeFile(download.path,damaged);
  const invalid=(await bedrock.versions()).versions[0];
  assert.equal(invalid.cached,false);
  assert.equal(invalid.cacheState,'invalid');
  assert.equal(invalid.reason,'invalid-cache');
  downloadBytes=damaged;
  await assert.rejects(bedrock.download(download.ref),/digest mismatch/);
  downloadBytes=bytes;
  assert.equal((await bedrock.download(download.ref)).ref.digest,download.ref.digest);
  const fallback=await bedrockCatalog(sampleDirectory,fail).versions();
  assert.equal(fallback.offline,true);
  assert.equal(fallback.versions[0].offlineAvailable,true);
  assert.deepEqual(download.keys,['textures/items/example.png']);
});

test('归档诊断公开可识别的游戏版本和发行来源',async context=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-source-version-'));
  context.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const file=path.join(directory,'custom.zip'),zip=new Zip();
  zip.addFile('version.json',Buffer.from('{"id":"1.21.4","world_version":4189}'));
  zip.addFile('assets/example/models/item/demo.json',Buffer.from('{}'));
  zip.writeZip(file);
  const archive=await archiveSource(file);
  assert.equal(archive.ref.gameVersion,'1.21.4');
  const {sources}=await resolveTemplateReaders(['custom'],()=>archive,()=>archive.name);
  assert.equal(sources[0].ref.gameVersion,'1.21.4');
  assert.equal(sources[0].ref.distribution,'local');
});

test('Java 历史完整版本号可下载，重启后沿用已验证的旧 Beta 缓存',async context=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-java-history-'));
  context.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const beta='b1.7.3',pre='1.0.0 Pre-Release',url='https://example.com/';
  const sha1=bytes=>createHash('sha1').update(bytes).digest('hex');
  const descriptors=new Map(),clients=new Map(),calls=[];
  const versions=[[beta,'old_beta'],[pre,'snapshot'],['1.0','release']].map(([id,type],index)=>{
    const zip=new Zip();
    zip.addFile('assets/minecraft/textures/item/example.png',Buffer.from(id));
    const bytes=zip.toBuffer(),client={sha1:sha1(bytes),size:bytes.length,url:`${url}client/${index}`};
    const meta=Buffer.from(JSON.stringify({id,downloads:{client}})),descriptorUrl=`${url}descriptor/${index}`;
    descriptors.set(descriptorUrl,meta);clients.set(client.url,bytes);
    if(id===beta)clients.set(beta,bytes);
    return {id,type,sha1:sha1(meta),url:descriptorUrl};
  });
  const manifest={latest:{release:'1.0'},versions};
  await fs.writeFile(path.join(directory,'manifest.json'),JSON.stringify(manifest));
  await fs.writeFile(path.join(directory,`${versions[0].sha1}.json`),descriptors.get(versions[0].url));
  await fs.writeFile(path.join(directory,`${beta}.jar`),clients.get(beta));
  const offline=catalog(directory,async()=>{throw new Error('offline');});
  const listed=await offline.versions();
  assert.equal(listed.versions[0].offlineAvailable,true);
  assert.equal((await offline.downloadSource(listed.versions[0].ref)).file,path.join(directory,`${beta}.jar`));
  const key='assets/minecraft/textures/item/example.png';
  assert.equal((await (await offline.cachedArchive(listed.versions[0].ref)).read(key)).toString(),beta);
  const online=catalog(directory,async requested=>{
    calls.push(requested);
    const bytes=descriptors.get(requested)??clients.get(requested);
    return bytes?new Response(bytes):Response.json(manifest);
  });
  const history=(await online.versions()).versions.find(row=>row.ref.gameVersion===pre);
  const downloaded=await online.downloadSource(history.ref);
  assert.equal(path.basename(downloaded.file),`${downloaded.ref.digest}.jar`);
  assert.equal(downloaded.ref.gameVersion,pre);
  assert.ok(calls.includes(`${url}client/1`));
  const reader=await online.cachedArchive(downloaded.ref);
  assert.deepEqual(reader.ref,downloaded.ref);
  assert.equal((await reader.read(key)).toString(),pre);
  const external=await archiveSource(downloaded.file);
  assert.match(external.ref.digest,/^[a-f0-9]{64}$/);
  await assert.rejects(archiveSource(downloaded.file,{ref:{...external.ref,digest:downloaded.ref.digest}}),/Source digest mismatch/);
  await online.client('1.0');
  const installed=(await online.versions()).versions.find(row=>row.ref.gameVersion==='1.0');
  assert.equal(installed.cached,true);
  assert.equal((await (await online.cachedArchive(installed.ref)).read(key)).toString(),'1.0');
});

test('网易来源目录保留同版本的基线、增量和旧项目锁定引用',async()=>{
  const main=await fs.readFile(path.join(__dirname,'../main.cjs'),'utf8');
  const section=(start,end)=>main.slice(main.indexOf(start),main.indexOf(end));
  const record=(gameVersion,patch)=>({neteaseVersion:'3.4',baseBedrock:sourceRef({
    sourceId:'Mojang/bedrock-samples',edition:'bedrock',distribution:'bedrock',gameVersion,
    channel:'release',revision:`v${gameVersion}`,digest:'a'.repeat(64),
  }),baseRoot:'resource_pack',deltaLayers:[{ref:sourceRef({
    sourceId:`${patch}.zip`,edition:'bedrock',distribution:'local',gameVersion:'3.4',
    channel:'local',revision:patch.repeat(64),digest:patch.repeat(64),
  }),root:'',kind:'patch'}]});
  const configured=[record('1.21.60','b'),record('1.21.60','c'),record('1.21.70','b')];
  const neteaseRef=vm.runInNewContext(`${section('function neteaseRef','async function configuredNetease')} neteaseRef`,{require});
  const locked=neteaseRef(record('1.21.80','d'));
  const legacy=neteaseRef({neteaseVersion:'3.4'});
  const variants=[{targetGameVersion:'3.4',sources:[neteaseRef(configured[0]),locked,legacy]}];
  const actions=vm.runInNewContext(`({${section("  async 'source:catalog'","  async 'source:download'")}})`,{
    neteaseSources:async()=>configured,projects:async()=>[{root:'project'}],neteaseRef,
    core:{projectVariants:async()=>variants},neteaseReader:async ref=>configured.some(item=>neteaseRef(item).digest===ref.digest)?{}:null,
  });
  const {versions}=await actions['source:catalog']({edition:'netease'});
  assert.equal(versions.length,5);
  assert.equal(new Set(versions.map(row=>row.key)).size,5);
  assert.equal(new Set(versions.map(row=>row.label)).size,5);
  assert.match(versions[0].label,/1\.21\.60/);
  assert.equal(versions.find(row=>row.ref.digest===locked.digest).cached,false);
  assert.equal(versions.find(row=>row.ref.digest===null).ref.revision,'3.4');
});

test('重开网易项目后可从资源图来源身份读取资源',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-netease-reopen-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.60',key='textures/items/example.png';
  const ref=sourceRef({sourceId:'netease-configured',edition:'bedrock',distribution:'netease',gameVersion:version,
    channel:'release',revision:'locked',digest:'a'.repeat(64)});
  await core.create({root,name:'NetEase reopen',version,variantSource:ref});
  const manifest=JSON.parse(await fs.readFile(path.join(root,core.manifest),'utf8'));
  const main=await fs.readFile(path.join(__dirname,'../main.cjs'),'utf8');
  const section=(start,end)=>main.slice(main.indexOf(start),main.indexOf(end));
  const {queryResourceGraph,sourceReader}=vm.runInNewContext(
    `${section('async function readBedrockVariantSource','function resizeResourceThumbnail')}
     ${section('async function queryResourceGraph','let stage4PackSource')}
     ({queryResourceGraph,sourceReader})`,{
      core,fs,path,require:require('node:module').createRequire(path.join(__dirname,'../main.cjs')),
      sameSource:require('../source-catalog.cjs').sameSource,
      bedrockResourceKey:require('../paths.cjs').bedrockResourceKey,
      localizedError:require('../locales.cjs').localizedError,
      withTextureIdentity:(_root,_version,action)=>action(root,manifest),
      neteaseReader:async()=>({ref,keys:[key],read:async()=>Buffer.from('configured')}),
      bedrock:{cached:async()=>{throw new Error('Invalid Bedrock samples revision');}},
      resolveTemplateReaders,mixTemplateSources,rulePluginHost:()=>({snapshot:()=>null}),
      resourceRuleDiagnostics:[],stage4RuleWatchError:null,
      resourceGraphs:createResourceGraphCache(),
    });
  const graph=await queryResourceGraph({root,version},{query:'example',mode:'default'},'search');
  const node=graph.nodes.find(node=>node.key===key);
  const id=`bedrock:${JSON.stringify([ref.sourceId,'',ref.revision])}`;
  assert.ok(node);
  assert.ok(node.candidates.some(source=>source.id===id));
  const read=await sourceReader(root,version,{kind:'bedrock',id});
  assert.equal((await read(key)).toString(),'configured');
});

test('多根归档记录选中的原始路径和覆盖链',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-archive-roots-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,'multi.zip'),zip=new Zip(),key='assets/example/textures/item/test.png';
  for(const name of ['alpha','beta'])zip.addFile(`${name}/${key}`,Buffer.from(name));
  zip.writeZip(file);
  const catalog=await archiveSource(file);
  assert.deepEqual(catalog.roots,['alpha','beta']);
  assert.equal(catalog.reason,'select-root');
  const alpha=await archiveSource(file,{root:'alpha'}),beta=await archiveSource(file,{root:'beta'});
  const mix=mixTemplateSources([{id:'beta',source:beta},{id:'alpha',source:alpha}]);
  assert.equal((await mix.read(key)).toString(),'beta');
  assert.equal(mix.locate(key).ref.revision,beta.ref.revision);
  assert.deepEqual(mix.coverageChain(key).map(hit=>hit.path),[`beta/${key}`,`alpha/${key}`]);
});

test('网易固定底包和补丁的两段差异与止损',async()=>{
  const key=name=>`textures/items/${name}.png`;
  const reader=(name,channel,entries)=>{
    const ref=sourceRef({sourceId:name,edition:'bedrock',distribution:'local',gameVersion:'1.21.20',
      channel,revision:name,digest:'a'.repeat(64)});
    return {ref,keys:Object.keys(entries),read:async key=>Buffer.from(entries[key])};
  };
  const base=reader('release','release',{[key('keep')]:'base',[key('remove')]:'old'});
  const patch=reader('patch','local',{[key('keep')]:'changed',[key('new')]:'new'});
  const preview=reader('preview','preview',{[key('keep')]:'preview',[key('remove')]:'old'});
  const input={neteaseVersion:'3.4',baseBedrock:base.ref,deltaLayers:[{kind:'patch',reader:patch,remove:[key('remove')]}]};
  const result=await neteaseDiff(input,base,preview);
  assert.equal(result.canConvert,true);
  assert.deepEqual(result.neteaseToRelease,[{key:key('keep'),kind:'changed'},{key:key('new'),kind:'removed'},{key:key('remove'),kind:'added'}]);
  assert.deepEqual(result.releaseToPreview,[{key:key('keep'),kind:'changed'}]);
  assert.equal(result.origins[key('keep')].length,2);
  const unknown=await neteaseDiff({...input,baseBedrock:null},base,preview);
  assert.equal(unknown.reason,'unknown-base');
  assert.equal(unknown.canConvert,false);
  assert.deepEqual(unknown.keys,patch.keys);
  const mismatch=await neteaseDiff(input,{...base,ref:{...base.ref,revision:'other'}},preview);
  assert.equal(mismatch.reason,'base-mismatch');
  assert.equal(mismatch.neteaseToRelease,null);
  const wrongBase=await neteaseDiff(input,{...base,keys:[],reason:'select-root'},preview);
  assert.equal(wrongBase.canMerge,false);
  assert.equal(wrongBase.reason,'select-root');
  assert.equal(wrongBase.neteaseToRelease,null);
  const wrongPreview=await neteaseDiff(input,base,{...preview,keys:[],reason:'select-root'});
  assert.equal(wrongPreview.canMerge,true);
  assert.equal(wrongPreview.canConvert,false);
  assert.equal(wrongPreview.releaseToPreview,null);
  assert.equal(wrongPreview.reason,'select-root');
  const full=reader('full','local',{[key('complete')]:'complete'});
  const oldLayers=[{kind:'patch',reader:patch},{kind:'full',reader:full,complete:true}];
  assert.deepEqual((await neteaseDiff({...input,deltaLayers:oldLayers},null,preview)).keys,full.keys);
  const empty={...patch,keys:[],reason:'no-resources'};
  const deleteOnly={kind:'patch',reader:empty,remove:[key('remove')]};
  assert.deepEqual((await neteaseDiff({...input,deltaLayers:[deleteOnly]},base,preview)).keys,[key('keep')]);
  await assert.rejects(neteaseDiff({...input,deltaLayers:[{...deleteOnly,reader:{...empty,reason:'select-root'}}]},base,preview),/select-root/);
  await assert.rejects(neteaseDiff({...input,deltaLayers:[{...deleteOnly,remove:['textures/../bad.png']}]},base,preview),/Invalid NetEase deletion/);
  const unreadable={...preview,async read(){throw new Error('unreadable');}};
  const partial=await neteaseDiff(input,base,unreadable);
  assert.deepEqual(partial.neteaseToRelease,result.neteaseToRelease);
  assert.equal(partial.releaseToPreview,null);
  assert.equal(partial.canConvert,false);
});

test('无 pack.mcmeta 的 Mod JAR 能识别 Fabric、NeoForge、Forge 与回退名称',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-mod-templates-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const texture='assets/example/textures/item/test.png';
  const fixtures=[
    ['fabric.jar','fabric.mod.json','{"name":"Fabric Example"}','Fabric Example'],
    ['neoforge.jar','META-INF/neoforge.mods.toml','[[mods]]\nmodId="example"\ndisplayName="NeoForge Example"','NeoForge Example'],
    ['forge.jar','META-INF/mods.toml',"[[mods]]\ndisplayName='Forge Example'",'Forge Example'],
    ['fallback.jar','fabric.mod.json','invalid','fallback.jar'],
  ];
  for(const [name,metadata,contents,expected] of fixtures){
    const zip=new Zip(),file=path.join(root,name);
    zip.addFile(texture,Buffer.from('sample'));zip.addFile(metadata,Buffer.from(contents));zip.writeZip(file);
    const source=await archiveSource(file);
    assert.deepEqual(source.keys,[texture]);
    assert.equal(source.name,expected);
    await assert.rejects(source.read(texture,2),error=>error.messageKey==='resource.error.size');
  }
});

test('模板归档索引拒绝非法路径、冲突、符号链接以及条目和解压预算超限',()=>{
  const entry=(entryName,{size=1,attr=0,isDirectory=false}={})=>({entryName,attr,isDirectory,header:{size}});
  const scan=(...entries)=>templateArchiveEntries({getEntryCount:()=>entries.length,getEntries:()=>entries});
  for(const name of ['../invalid','/assets/example/test','C:/assets/example/test','assets\\example\\test']){
    assert.throws(()=>scan(entry(name)),error=>error.messageKey==='resource.error.sourcePath');
  }
  assert.throws(()=>scan(entry('assets/Test/a'),entry('assets/test/b')),error=>error.messageKey==='project.error.duplicateZipPath');
  assert.throws(()=>scan(entry('assets/test/a'),entry('assets/test/a')),error=>error.messageKey==='project.error.duplicateZipPath');
  assert.throws(()=>scan(entry('assets/test'),entry('assets/test/file')),error=>error.messageKey==='project.error.duplicateZipPath');
  assert.throws(()=>scan(entry('assets/test/link',{attr:0xa0000000})),error=>error.messageKey==='resource.error.sourcePath');
  assert.throws(()=>scan(entry('large',{size:64*1024**2+1})),error=>error.messageKey==='project.error.importSize');
  assert.throws(()=>scan(...Array.from({length:17},(_,index)=>entry(`large-${index}`,{size:64*1024**2}))),error=>error.messageKey==='project.error.importSize');
  assert.throws(()=>templateArchiveEntries({getEntryCount:()=>50_001,getEntries:()=>assert.fail('超限后仍展开 ZIP 条目')}),{code:'project.error.importSize'});
});

test('混合索引保留可用目录，并从获胜来源读取图片和伴生文件',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-template-mix-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const key='assets/example/textures/item/test.png',directory=path.join(root,'source');
  await fs.mkdir(path.dirname(path.join(directory,key)),{recursive:true});
  await fs.writeFile(path.join(directory,key),'local');
  const other={keys:[key,key+'.mcmeta'],async read(resource){return Buffer.from(resource===key?'other':'sidecar');}};
  const {ready,issues}=await resolveTemplateReaders(['missing','local','other'],id=>id==='other'?other:directorySource(id==='local'?directory:root),id=>id);
  assert.deepEqual(issues.map(issue=>issue.id),['missing']);assert.match(issues[0].error,/assets/);
  const mixed=mixTemplateSources(ready),result=await mixed.readWithSidecar(key,1024);
  assert.equal(mixed.sourceIds[key],'local');assert.equal(mixed.sourceIds[key+'.mcmeta'],'other');
  assert.equal(result.bytes.toString(),'local');assert.equal(result.sidecar,null);
  const reversed=mixTemplateSources([...ready].reverse());
  assert.equal(reversed.sourceIds[key],'other');
  assert.equal((await reversed.readWithSidecar(key,1024)).sidecar.toString(),'sidecar');
});

function loadBrowser(){
  const context=vm.createContext({});
  for(const name of ['directory-controls','resource-browser']){
    const source=readFileSync(path.join(__dirname,'../ui',`${name}.ts`),'utf8');
    vm.runInContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  }
  return context.ResourceBrowser;
}

test('资源计数覆盖全部匹配文件，命名空间切换回退到可见目录',()=>{
  const {filteredListing}=loadBrowser();
  const entries=[
    {key:'assets/minecraft/textures/item/one.png',kind:'texture'},
    {key:'assets/minecraft/textures/block/two.png',kind:'texture'},
    {key:'assets/mod/lang/en_us.json',kind:'text'},
    {key:'retro/assets/mod/textures/item/one.png',kind:'texture'},
  ];
  const snapshot={rootPath:'',overlays:['retro'],entries};
  const state={namespace:'minecraft',folder:'assets/minecraft'};
  const minecraft=filteredListing(snapshot,state);
  assert.equal(minecraft.count,2);
  assert.equal(minecraft.shown.length,0);
  const flat=filteredListing(snapshot,{folder:state.folder,flat:true});
  assert.deepEqual(Array.from(flat.shown,entry=>entry.key),entries.slice(0,2).map(entry=>entry.key));
  assert.equal(flat.count,2);
  assert.equal(filteredListing(snapshot,{folder:state.folder,flat:true,query:'en_us'}).count,0);
  assert.equal(minecraft.directories.byPath.get(state.folder).count,2);
  const mod={...state,namespace:'mod'};
  assert.equal(filteredListing(snapshot,mod).folder,'');
  assert.equal(filteredListing(snapshot,{...mod,overlay:'retro'}).folder,'retro/assets/mod');
  const searched=filteredListing(snapshot,{...mod,query:'en_us'});
  assert.equal(searched.folder,'assets/mod');
  assert.equal(searched.count,1);
  assert.equal(searched.shown[0].key,'assets/mod/lang/en_us.json');
  assert.equal(searched.directories.byPath.has('retro'),false);
  const related=filteredListing(snapshot,{...mod,query:'alias'},false,true,new Set([entries[1].key,entries[2].key]));
  assert.equal(related.count,1);
  assert.equal(related.shown[0].key,entries[2].key);
  assert.equal(state.namespace,'minecraft');
  assert.equal(state.folder,'assets/minecraft');
  const external=filteredListing({rootPath:'external',directoryOnly:true,entries:[
    {key:'folder/subfolder',kind:'binary',directory:true},{key:'folder/file.png',kind:'texture'},
  ]},{folder:'folder'});
  assert.equal(external.folder,'folder');
  assert.equal(external.count,1);
});
test('后缀计数包含完整范围并在切换目录后回退到全部',()=>{
  const {filteredListing}=loadBrowser();
  const folder='assets/example/textures',snapshot={rootPath:'',overlays:['retro'],entries:[
    ...Array.from({length:97},(_,index)=>({key:`${folder}/texture_${index}.PNG`,kind:'texture'})),
    {key:`${folder}/texture_96.png.mcmeta`,kind:'text'},
    {key:'assets/example/models/texture_96.json',kind:'text'},
    {key:`retro/${folder}/texture_96.fsh`,kind:'text'},
  ]};
  const active=filteredListing(snapshot,{folder,kind:'ext:.mcmeta',namespace:'example',overlay:'__main__'});
  assert.deepEqual({...Object.fromEntries(active.suffixes)},{'.mcmeta':1,'.png':97});
  assert.equal(active.shown[0].key,`${folder}/texture_96.png.mcmeta`);
  const moved=filteredListing(snapshot,{folder:'assets/example/models',kind:'ext:.mcmeta',namespace:'example',overlay:'__main__'});
  assert.equal(moved.kind,'');assert.equal(moved.shown.length,1);
  const search=filteredListing(snapshot,{folder,query:'texture_96',kind:'ext:.json',namespace:'example',overlay:'__main__'});
  assert.equal(search.shown[0].key,'assets/example/models/texture_96.json');
});

test('覆盖模板图片要求确认当前修订，保留已存在的伴生且不修改来源',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-template-replace-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',key='assets/mod/gui/icon.png',png=encodePng(1,1,Buffer.from([100,0,0,255]));
  const sidecar=Buffer.from('{"animation":{"frametime":2}}'),replacement=encodePng(1,1,Buffer.from([0,100,0,255]));
  await core.create({root,name:'Copy and edit',version});
  await core.importSourceResource(root,version,key,png,sidecar);
  const archive=new Zip(),source=path.join(root,'template.jar');
  archive.addFile(key,replacement);archive.writeZip(source);
  const bytesBefore=await fs.readFile(source);
  const reader=await archiveSource(source),status=await core.importSourceState(root,version,key);
  assert.equal(status.exists,true);
  await assert.rejects(core.importSourceResource(root,version,key,replacement),error=>error.messageKey==='resource.error.conflict');
  await assert.rejects(core.importSourceResource(root,version,key,replacement,null,{overwrite:true,expectedRevision:'stale'}),error=>error.messageKey==='resource.error.conflict');
  const view=await core.importSourceResource(root,version,key,await reader.read(key,1024),null,{overwrite:true,expectedRevision:status.revision});
  assert.equal(view.entries.find(entry=>entry.key===key).capabilities.pixelEdit,true);
  assert.deepEqual(await core.readOriginalTexture(root,version,key),replacement);
  assert.equal((await core.readText(root,version,key+'.mcmeta')).text,sidecar.toString());
  assert.deepEqual(await fs.readFile(source),bytesBefore);
});

test('模板合并所有资源类型，按目标版本计算缺少资源并保留旧 PNG 索引',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-template-sources-'));
  context.after(()=>fs.rm(temp,{force:true,recursive:true}));
  const root=path.join(temp,'project'),version='1.21.3';
  await core.create({root,name:'Sources',version});
  const jar=path.join(temp,'template.jar'),zip=new Zip();
  const png='assets/minecraft/textures/item/test.png',model='assets/minecraft/models/item/test.json';
  const sound='assets/minecraft/sounds/test.ogg',sidecar=png+'.mcmeta';
  const pngBytes=encodePng(1,1,Buffer.from([80,140,220,255]));
  zip.addFile(png,pngBytes);zip.addFile(sidecar,Buffer.from('{}'));
  zip.addFile(model,Buffer.from('{"parent":"minecraft:item/generated"}'));
  zip.addFile(sound,Buffer.from('OggSfixture'));
  zip.writeZip(jar);
  const original=await fs.readFile(jar);
  await core.template(root,jar);
  const archive=await archiveSource(jar),variant=path.join(root,'versions',version);
  await fs.writeFile(path.join(variant,'pack.mcmeta'),JSON.stringify({
    pack:{pack_format:42,description:'Sources'},
    overlays:{entries:[{directory:'Active',formats:42},{directory:'Other',formats:46}]}
  }));
  await core.importSourceResource(root,version,'Active/'+model,await archive.read(model,1024));
  await core.importSourceResource(root,version,'Other/'+sound,await archive.read(sound,1024));
  assert.deepEqual((await core.inspect(root)).missing,[png]);
  assert.deepEqual(await core.templateIndex(root,version,archive),{available:true,keys:[sound,png,sidecar]});
  assert.deepEqual(await core.templateIndex(root,version,null),{available:false,keys:[png]});
  assert.equal(previewBytes(sound,await archive.read(sound,1024)).kind,'audio');
  assert.match(previewBytes(model,await archive.read(model,1024)).text,/generated/);
  await core.importSourceResource(root,version,png,pngBytes,await archive.read(sidecar,1024));
  assert.deepEqual(await fs.readFile(path.join(variant,png)),pngBytes);
  assert.equal(await fs.readFile(path.join(variant,sidecar),'utf8'),'{}');
  await assert.rejects(core.importSourceResource(root,version,png,pngBytes),error=>error.messageKey==='resource.error.conflict');
  await assert.rejects(core.importSourceResource(root,version,'Unknown/'+model,Buffer.from('{}')));
  assert.deepEqual(await fs.readFile(jar),original);
});

test('外部素材授权跨实例保留且限定项目，拒绝越界与符号链接',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-external-sources-'));
  context.after(()=>fs.rm(temp,{force:true,recursive:true}));
  const first=path.join(temp,'first'),other=path.join(temp,'other');
  const chosen=path.join(temp,'chosen'),nested=path.join(chosen,'nested'),store=path.join(temp,'profile','sources.json');
  await fs.mkdir(first);await fs.mkdir(other);await fs.mkdir(nested,{recursive:true});
  await fs.writeFile(path.join(nested,'file.txt'),'safe');
  await fs.writeFile(path.join(other,'private.txt'),'private');
  await fs.symlink(other,path.join(chosen,'escape'),'junction');
  const granted=await externalSources(store).grant(first,chosen);
  const sources=externalSources(store);
  assert.equal((await sources.grant(first,chosen)).id,granted.id);
  assert.deepEqual(await sources.list(first,granted.id,''),{path:'',entries:[{name:'nested',dir:true,size:0}]});
  assert.equal((await sources.read(first,granted.id,'nested/file.txt',32)).toString(),'safe');
  await assert.rejects(sources.list(other,granted.id,''),error=>error.messageKey==='resource.error.sourceGrant');
  await assert.rejects(sources.read(first,granted.id,'../other/private.txt',32),error=>error.messageKey==='resource.error.sourcePath');
  await assert.rejects(sources.read(first,granted.id,'escape/private.txt',32),error=>error.messageKey==='resource.error.sourcePath');
  await assert.rejects(sources.read(first,granted.id,'nested/file.txt',1),error=>error.messageKey==='resource.error.size');
});

test('目录模板授权及导入均拒绝与项目重叠的实路径',async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-template-overlap-'));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'project'),version='1.21.3',key='assets/test/models/example.json';
  await core.create({root,name:'Template overlap',version});
  const sources=externalSources(path.join(temp,'grants.json'));
  for(const sourceDirectory of [temp,root,path.join(root,'resources'),path.join(root,'versions',version)]){
    await assert.rejects(sources.grant(root,sourceDirectory),{code:'resource.error.templateOverlapsProject'});
    await assert.rejects(core.importSourceResource(root,version,key,Buffer.from('{}'),null,{sourceDirectory}),{code:'resource.error.templateOverlapsProject'});
  }
  assert.ok(!(await core.inspect(root)).entries.some(entry=>entry.key===key));
});

test('CSV 和 XML 在模板预览、资源浏览和项目编辑中统一为文本',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-text-kind-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3';
  await core.create({root,name:'Text classification',version});
  const {kindFor}=loadBrowser();
  for(const [name,value] of [['example.csv','name,value'],['example.xml','<example/>']]){
    const key=`assets/test/config/${name}`,bytes=Buffer.from(value);
    assert.equal(kindFor(key),'text');
    assert.equal(resourceKind(key),'text');
    assert.deepEqual(previewBytes(key,bytes),{kind:'text',text:value});
    const view=await core.importSourceResource(root,version,key,bytes);
    assert.equal(view.entries.find(entry=>entry.key===key).capabilities.textEdit,true);
    assert.equal((await core.readText(root,version,key)).text,value);
  }
});

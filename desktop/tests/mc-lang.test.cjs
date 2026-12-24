const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {createHash}=require('node:crypto'),Zip=require('adm-zip');
const core=require('../project.cjs'),{catalog}=require('../official.cjs'),{createMcLang}=require('../mc-lang.cjs');
const version='1.21.3',sha=bytes=>createHash('sha1').update(bytes).digest('hex');
const bytes=value=>Buffer.from(JSON.stringify(value));
async function fixture(context){const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-mclang-'));context.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}

test('版本下载自动准备中英文翻译，锁定来源、旧版和镜像失效均可复用离线缓存',async context=>{
 const root=await fixture(context),routes=new Map(),hits=[],changes=[];
 const fixtures=[['26.4.1','release','json','block.minecraft.cherry_log','樱花原木'],
  ['1.12.2','release','lang','item.swordDiamond.name','钻石剑'],['26.4-rc-1','snapshot','json','block.minecraft.ember','余烬']];
 const versions=fixtures.map(([id,type,format,key,value])=>{
  const zip=new Zip(),legacy=format==='lang';
  zip.addFile('assets/minecraft/lang/'+(legacy?'en_US.lang':'en_us.json'),legacy?Buffer.from(key+'=Diamond Sword'):bytes({[key]:'Sample'}));
  const client=zip.toBuffer(),object=legacy?Buffer.from(key+'='+value):bytes({[key]:value});
  const url='https://piston-meta.mojang.com/'+id;
  const index=bytes({objects:{[legacy?'lang/zh_CN.lang':'minecraft/lang/zh_cn.json']:{hash:sha(object),size:object.length}}});
  const meta=bytes({id,assetIndex:{url:url+'/index',sha1:sha(index),size:index.length},
   downloads:{client:{url:url+'/client',sha1:sha(client),size:client.length}}});
  routes.set(url,meta);routes.set(url+'/index',index);routes.set(url+'/client',client);
  routes.set('https://resources.download.minecraft.net/'+sha(object).slice(0,2)+'/'+sha(object),object);
  return {id,type,url,sha1:sha(meta)};
 });
 routes.set('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',bytes({latest:{release:versions[0].id},versions}));
 let unavailable=true;
 const api=catalog(root,async url=>{
  hits.push(url);
  if(url.includes('bmclapi2.'))return new Response('bad mirror data');
  if(unavailable&&url.includes('resources.download.'))return new Response(null,{status:503});
  return new Response(routes.get(url),{status:routes.has(url)?200:404});
 },(id,lang)=>changes.push([id,lang]));
 await api.save({source:'bmclapi'});
 await api.client('26.4.1');
 assert.equal((await api.status()).jobs[0].state,'complete');
 assert.equal((await api.status()).jobs[0].languageIssues[0].lang,'zh_cn');
 assert.equal(await api.languages().readTemplate('26.4.1','zh_cn'),null);
 unavailable=false;
 await api.client('26.4.1');
 const listed=await api.versions();
 for(const row of listed.versions.slice(1))await api.downloadSource(row.ref);
 const offline=catalog(root,async()=>{throw new Error('offline');});
 for(const [id,,format,key,value] of fixtures){
  const zh=await offline.languages().readTemplate(id,'zh_cn');
  assert.equal(zh.template[key],value);assert.equal(zh.format,format);
  assert.ok((await offline.languages().readTemplate(id,'en_us')).template[key]);
  assert.equal(hits.filter(url=>url==='https://piston-meta.mojang.com/'+id+'/client').length,1);
  assert.deepEqual(changes.filter(([version])=>version===id).map(([,code])=>code).sort(),
   id==='26.4.1'?['en_us','zh_cn','zh_cn']:['en_us','zh_cn']);
 }
 const before=hits.length;
 await api.prepareLanguages('26.4.1');
 assert.equal(hits.length,before);
});

test('翻译页和版本管理器同时下载同一客户端，保留确认、资源解压和中文翻译',async context=>{
 const root=await fixture(context),jar=new Zip();
 jar.addFile('assets/minecraft/lang/en_us.json',bytes({hello:'Hello'}));
 const client=jar.toBuffer(),translation=bytes({hello:'你好'});
 const index=bytes({objects:{'minecraft/lang/zh_cn.json':{hash:sha(translation),size:translation.length}}});
 const spec=(url,data)=>({url:'https://fixture.test/'+url,sha1:sha(data),size:data.length});
 const descriptor=bytes({id:version,downloads:{client:spec('client',client)},assetIndex:spec('index',index)});
 const manifest=bytes({latest:{release:version},versions:[{id:version,type:'release',...spec('descriptor',descriptor)}]});
 const downloading=Promise.withResolvers(),release=Promise.withResolvers();
 let transfers=0;
 const api=catalog(root,async url=>{
   if(url.endsWith('manifest_v2.json'))return new Response(manifest);
   if(url.endsWith('/descriptor'))return new Response(descriptor);
   if(url.endsWith('/client')){
     transfers++;downloading.resolve();await release.promise;return new Response(client);
   }
   if(url.endsWith('/index'))return new Response(index);
   if(url.endsWith(sha(translation)))return new Response(translation);
   return new Response(null,{status:404});
 });
 const languages=api.languages();
 const check=languages.update(version,'en_us'),confirmed=languages.update(version,'en_us',true);
 assert.equal((await check).needsClientDownload,true);
 await downloading.promise;
 const complete=api.client(version);
 release.resolve();
 assert.equal((await confirmed).template.hello,'Hello');
 await complete;
 assert.equal(transfers,1);
 assert.equal((await languages.readTemplate(version,'zh_cn')).template.hello,'你好');
 assert.equal(JSON.parse(await fs.readFile(path.join(root,'extracted',version,'client.json'))).sha1,sha(client));
});

test('自动准备中的旧译文不能盖过随后手动刷新的修订',async context=>{
 const root=await fixture(context),newer=bytes({title:'新修订'});
 const index=bytes({objects:{'minecraft/lang/zh_cn.json':{hash:sha(newer),size:newer.length}}});
 const service=createMcLang(root,{languageDescription:async()=>({
   assetIndexSpec:{url:'https://fixture.test/index',sha1:sha(index),size:index.length},source:'official'
 })},async url=>new Response(url.endsWith('/index')?index:newer));
 const waiting=Promise.withResolvers(),release=Promise.withResolvers();
 const slow=service.install(version,'zh_cn',{rev:'old',format:'json',source:'official'},async()=>{
   waiting.resolve();await release.promise;return bytes({title:'旧修订'});
 });
 await waiting.promise;
 const refresh=service.update(version,'zh_cn');
 release.resolve();
 await Promise.all([slow,refresh]);
 assert.equal((await service.readTemplate(version,'zh_cn')).template.title,'新修订');
});

test('基岩项目直接使用归档语言，和同号 Java 缓存及项目覆写隔离',async context=>{
 const temp=await fixture(context),root=path.join(temp,'bedrock');
 const gameVersion='1.21.3',service=createMcLang(path.join(temp,'cache'),{},null);
 await service.install(gameVersion,'zh_cn',{rev:'java',format:'json',source:'official'},()=>bytes({hello:'Java'}));
 const variantSource={sourceId:'Mojang/bedrock-samples',edition:'bedrock',distribution:'bedrock',gameVersion,
  channel:'release',revision:'fixture',digest:'a'.repeat(64)};
 await core.create({root,name:'Bedrock',version:gameVersion,variantSource});
 const ctx={root,version:gameVersion,edition:'bedrock',reader:{keys:['texts/zh_CN.lang','texts/en_US.lang'],
  read:key=>key==='texts/zh_CN.lang'?Buffer.from('hello=基岩版\n'):null}};
 const view=await service.open(ctx,'minecraft','zh_cn');
 assert.equal(view.template.hello,'基岩版');
 assert.equal(view.key,'texts/zh_CN.lang');
 assert.deepEqual(view.availableLangs,['zh_cn','en_us']);
 const saved=await service.saveOverrides(ctx,'minecraft','zh_cn',{hello:'你好'},view.templateRev,null,null,{allowLang:true,key:view.key});
 assert.equal(saved.overrides.hello,'你好');
 const patch={keys:['texts/zh_CN.lang'],read:()=>Buffer.from('title=增量标题\t##Note\n')};
 const combined={...ctx,reader:{...ctx.reader,languageLayers:[patch,ctx.reader]}};
 const merged=await service.open(combined,'minecraft','zh_cn');
 assert.deepEqual(merged.template,{hello:'基岩版',title:'增量标题'});
 const partial={...ctx,issues:[{name:'patch'}]};
 assert.deepEqual((await service.open(partial,'minecraft','zh_cn')).unavailable,['patch']);
 await assert.rejects(service.saveOverrides(partial,'minecraft','zh_cn',{title:'新标题'},merged.templateRev,merged.resourceRev,null,
   {allowLang:true,key:view.key}),{code:'resource.error.conflict'});
 assert.equal((await service.readTemplate(gameVersion,'zh_cn')).template.hello,'Java');
});

test('翻译页采用资源目录的命名空间规则和安全路径限制',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),ctx={root,version},lang='en_us';
 await core.create({root,name:'Fixture',version});
 const service=createMcLang(path.join(temp,'cache'),{},null);
 for(const namespace of ['.palette','palette'.repeat(12)]){
  assert.ok((await core.createNamespace(root,namespace)).namespaces.includes(namespace));
  const view=await service.open(ctx,namespace,lang);
  const saved=await service.saveOverrides(ctx,namespace,lang,{hello:'Palette'},view.templateRev,view.resourceRev,view.sharedRev);
  assert.equal(saved.overrides.hello,'Palette');
 }
 for(const namespace of ['..','a.','con','../palette']){
  await assert.rejects(core.createNamespace(root,namespace));
  await assert.rejects(service.open(ctx,namespace,lang),{code:'mcLang.invalid'});
 }
});

test('语言对象独立校验下载，本地英文零联网，失败保留缓存',async context=>{
 const root=await fixture(context),jar=new Zip();jar.addFile('assets/minecraft/lang/en_us.json',bytes({hello:'Hello'}));jar.addFile('assets/minecraft/lang/other.json',bytes({wrong:'Wrong'}));
 const client=jar.toBuffer(),routes=new Map(),hits=[];
 const good=bytes({hello:'Sample'}),bad=bytes({hello:'Broken'});
 function publish(object,body=object){
  const hash=sha(object),index=bytes({objects:{'minecraft/lang/zh_cn.json':{hash,size:object.length}}}),descriptor=bytes({id:version,assetIndex:{url:'https://fixture.test/index',sha1:sha(index),size:index.length},downloads:{client:{url:'https://fixture.test/client',sha1:sha(client),size:client.length}}});
  const manifest=bytes({latest:{release:version},versions:[{type:'release',id:version,url:'https://fixture.test/descriptor',sha1:sha(descriptor)}]});
  for(const [key,value] of [['/mc/game/version_manifest_v2.json',manifest],['/descriptor',descriptor],['/index',index],[`/${hash.slice(0,2)}/${hash}`,body],['/client',client]])routes.set(key,value);
  return {manifest,descriptor};
 }
 const server=http.createServer((request,response)=>{hits.push(request.url);const body=routes.get(request.url);response.writeHead(body?200:503);response.end(body);});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));context.after(()=>new Promise(resolve=>server.close(resolve)));
 const fetcher=(url,options)=>fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`,options);
 publish(good);const official=catalog(root,fetcher),cache=path.join(root,'mc-lang'),service=createMcLang(cache,official,fetcher);
 assert.deepEqual((await service.update(version,'zh_cn')).template,{hello:'Sample'});
 const snapshot=path.join(cache,version,'zh_cn.json'),original=await fs.readFile(snapshot);
 const hitCount=()=>hits.filter(item=>/\/[a-f0-9]{2}\/[a-f0-9]{40}$/.test(item)).length;
 await service.update(version,'zh_cn');assert.equal(hitCount(),1);
 publish(bad,good);assert.equal((await service.update(version,'zh_cn')).offline,true);assert.deepEqual(await fs.readFile(snapshot),original);
 routes.clear();assert.equal((await service.update(version,'zh_cn')).offline,true);assert.deepEqual(await fs.readFile(snapshot),original);
 const {manifest,descriptor}=publish(good);
 assert.deepEqual(await service.update(version,'en_us'),{needsClientDownload:true,clientSize:client.length});assert.equal(hits.includes('/client'),false);
 await fs.writeFile(path.join(root,'manifest.json'),manifest);await fs.writeFile(path.join(root,sha(descriptor)+'.json'),descriptor);await fs.writeFile(path.join(root,version+'.jar'),client);
 const local=createMcLang(cache,catalog(root,fetcher),fetcher),before=hits.length;
 assert.deepEqual((await local.update(version,'en_us')).template,{hello:'Hello'});assert.equal(hits.length,before);
 assert.equal((await local.status(version,'en_us')).rev,sha(client)+':assets/minecraft/lang/en_us.json');
 await fs.unlink(path.join(root,version+'.jar'));
 assert.deepEqual((await local.update(version,'en_us')).template,{hello:'Hello'});assert.equal(hits.length,before);
 const template=await local.readTemplate(version,'zh_cn');template.template.hello='Mutation';
 assert.equal((await local.readTemplate(version,'zh_cn')).template.hello,'Sample');
 const downloaded=createMcLang(path.join(root,'confirmed'),official,fetcher);
 assert.deepEqual((await downloaded.update(version,'en_us',true)).template,{hello:'Hello'});
 assert.equal(hits.filter(hit=>hit==='/client').length,1);
 await assert.rejects(fs.stat(path.join(root,'extracted')),{code:'ENOENT'});
});

test('精简覆写与导出隔离，保存拒绝任一层外改',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),cache=path.join(temp,'cache'),namespace='minecraft',lang='zh_cn',ctx={root,version};
 await core.create({root,name:'Fixture',version});await fs.mkdir(path.join(cache,version),{recursive:true});
 const file=path.join(cache,version,lang+'.json'),snapshot=bytes({template:{hello:'Vanilla',other:'Other'},rev:'template',format:'json'});await fs.writeFile(file,snapshot);
 const key=`assets/${namespace}/lang/${lang}.json`,shared=path.join(root,'resources',key);await fs.mkdir(path.dirname(shared),{recursive:true});const sharedBytes=bytes({hello:'Shared',inherited:'Keep'});await fs.writeFile(shared,sharedBytes);
 const otherVersion='1.21.1';await core.addVersion(root,otherVersion,34);await core.switchVersion(root,otherVersion);
 await core.writeText(root,otherVersion,key,'{"other":"Another version"}');
 const another=await core.readText(root,otherVersion,key);await core.switchVersion(root,version);
 const service=createMcLang(cache,{},null);
 let view=await service.open(ctx,namespace,lang);
 const save=changes=>service.saveOverrides(ctx,namespace,lang,changes,view.templateRev,view.resourceRev,view.sharedRev);
 view=await save({hello:'Edited',other:'Edited too',custom:'New'});
 assert.deepEqual(view.overrides,{hello:'Edited',other:'Edited too',inherited:'Keep',custom:'New'});
 view=await save({hello:null,other:null,inherited:null});
 assert.deepEqual(view.overrides,{hello:'Vanilla',custom:'New'});
 const delta=await core.readText(root,version,key);
 assert.deepEqual(JSON.parse(await service.exportFull(ctx,namespace,lang)),{hello:'Vanilla',other:'Other',custom:'New'});
 assert.deepEqual(await core.readText(root,version,key),delta);
 assert.deepEqual(JSON.parse((await core.readText(root,version,key)).text),view.overrides);assert.deepEqual(await fs.readFile(file),snapshot);
 assert.deepEqual(await fs.readFile(shared),sharedBytes);
 await core.switchVersion(root,otherVersion);assert.deepEqual(await core.readText(root,otherVersion,key),another);await core.switchVersion(root,version);
 await fs.writeFile(shared,bytes({hello:'Externally changed'}));
 await assert.rejects(save({custom:'Changed'}),{code:'resource.error.conflict'});
 view=await service.open(ctx,namespace,lang);await core.writeText(root,version,key,'{"custom":"External version edit"}');
 await assert.rejects(save({custom:'Changed'}),{code:'resource.error.conflict'});
});

test('旧版混合大小写 .lang 通过镜像下载，只读且不创建 JSON',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),legacy='1.12.2',ctx={root,version:legacy};
 await core.create({root,name:'Fixture',version:legacy});
 const object=Buffer.from('# Legacy\nhello=First=Second\n'),hash=sha(object),index=bytes({objects:{'lang/zh_CN.lang':{hash,size:object.length}}});
 const indexUrl='https://fixture.test/index',objectUrl=`https://bmclapi2.bangbang93.com/assets/${hash.slice(0,2)}/${hash}`;
 const urls=[];
 const service=createMcLang(path.join(temp,'cache'),{languageDescription:async()=>({assetIndexSpec:{url:indexUrl,sha1:sha(index),size:index.length},source:'bmclapi'})},async url=>{
  urls.push(url);return new Response(url===indexUrl?index:object);
 });
 await service.update(legacy,'zh_cn');assert.deepEqual(urls,[indexUrl,objectUrl]);
 const view=await service.open(ctx,'minecraft','zh_cn');assert.equal(view.format,'lang');assert.deepEqual(view.template,{hello:'First=Second'});
 await assert.rejects(service.saveOverrides(ctx,'minecraft','zh_cn',{hello:'Change'},view.templateRev,view.resourceRev,view.sharedRev),{code:'mcLang.readOnly'});
 await assert.rejects(core.readText(root,legacy,'assets/minecraft/lang/zh_cn.json'),{code:'project.error.missingResource'});
 await assert.rejects(service.readTemplate('../escape','zh_cn'),{code:'mcLang.invalid'});
});

test('命名空间独立读取、保存及导出，兼容仅覆盖层语言文件',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),cache=path.join(temp,'cache'),lang='en_us',ctx={root,version};
 await core.create({root,name:'Fixture',version});
 const variant=path.join(root,'versions',version);
 const write=async(base,key,value)=>{
  const file=path.join(base,key);
  await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes(value));
 };
 await write(cache,`${version}/${lang}.json`,{template:{vanilla:'Vanilla'},rev:'template',format:'json'});
 await write(variant,'pack.mcmeta',{pack:{pack_format:42,description:'Fixture'},overlays:{entries:[{directory:'Active',formats:42},{directory:'Other',formats:46}]}});
 const alpha=`assets/alpha/lang/${lang}.json`,beta=`assets/beta/lang/${lang}.json`;
 await write(path.join(root,'resources'),alpha,{same:'Shared',inherited:'Keep'});
 await write(variant,`Active/${beta}`,{same:'Beta'});
 await write(variant,`Other/${beta}`,{same:'Inactive'});
 const service=createMcLang(cache,{},null);
 assert.deepEqual((await service.open(ctx,'minecraft',lang)).template,{vanilla:'Vanilla'});
 const save=(namespace,view,changes)=>service.saveOverrides(ctx,namespace,lang,changes,view.templateRev,view.resourceRev,view.sharedRev,{key:view.key});
 const shared=await service.open(ctx,'alpha',lang);
 assert.equal(shared.sharedActive,true);
 assert.deepEqual(shared.template,{});
 assert.deepEqual(shared.sharedOverrides,{same:'Shared',inherited:'Keep'});
 const alphaView=await save('alpha',shared,{same:'Alpha'});
 assert.deepEqual(alphaView.overrides,{same:'Alpha',inherited:'Keep'});
 const betaView=await service.open(ctx,'beta',lang);
 assert.equal(betaView.key,`Active/${beta}`);
 assert.deepEqual(betaView.overrides,{same:'Beta'});
 await save('beta',betaView,{same:'Edited beta'});
 await assert.rejects(save('beta',betaView,{same:'Stale edit'}),{code:'resource.error.conflict'});
 assert.deepEqual(JSON.parse(await service.exportFull(ctx,'alpha',lang)),{same:'Alpha',inherited:'Keep'});
 assert.deepEqual(JSON.parse(await service.exportFull(ctx,'beta',lang)),{same:'Edited beta'});
 const empty=await service.open(ctx,'new_namespace',lang);
 assert.equal(empty.format,'json');
 assert.deepEqual(empty.overrides,{});
 await save('new_namespace',empty,{first:'New'});
 assert.deepEqual(JSON.parse(await service.exportFull(ctx,'new_namespace',lang)),{first:'New'});
});

test('自定义旧版命名空间可创建并导出首个 .lang 翻译键',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),legacy='1.12.2',ctx={root,version:legacy};
 await core.create({root,name:'Fixture',version:legacy});
 const service=createMcLang(path.join(temp,'cache'),{},null);
 const view=await service.open(ctx,'mod','zh_cn');
 assert.equal(view.format,'lang');
 assert.equal(view.key,'assets/mod/lang/zh_cn.lang');
 assert.deepEqual(view.overrides,{});
 const saved=await service.saveOverrides(ctx,'mod','zh_cn',{hello:'测试=旧版'},view.templateRev,view.resourceRev,view.sharedRev,{allowLang:true});
 assert.deepEqual(saved.overrides,{hello:'测试=旧版'});
 assert.deepEqual(await service.exportFullFile(ctx,'mod','zh_cn',{allowLang:true}),{format:'lang',data:'hello=测试=旧版\n'});
});

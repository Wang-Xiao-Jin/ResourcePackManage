const {launchWorkbench}=require('./electron-e2e.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const core=require('../project.cjs');
const {createLocaleState}=require('../locales.cjs');
const {decode}=require('../texture-project.cjs');
const {encodePng}=require('../tools/codec.cjs');
const Zip=require('adm-zip');
const {createHash}=require('node:crypto');

async function openWorkspace(context,fixture,profile,root,skipCloseGuard=true){
  const app=await launchWorkbench(profile,root,{sourceApp:true,offline:true,skipCloseGuard});
  context.after(async()=>{
    await app.close();
    await fs.rm(fixture,{recursive:true,force:true});
  });
  return app;
}

test('中文资源筛选按模板实际版本加载，保持平铺、后缀与未绘制差集', {timeout:45000},async context=>{
  const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-language-search-'));
  const profile=path.join(fixture,'profile'),cache=path.join(profile,'official-clients'),root=path.join(fixture,'project');
  await fs.mkdir(cache,{recursive:true});
  const sha=data=>createHash('sha1').update(data).digest('hex');
  const png=encodePng(1,1,Uint8Array.of(100,50,200,255));
  const log='assets/minecraft/textures/block/cherry_log.png',top=log.replace('.png','_top.png');
  const version='26.4.1',other='1.21.4',versions=[];
  for(const [id,translation] of [[version,'樱花原木'],[other,'另一版原木']]){
    const zip=new Zip();
    zip.addFile(log,png);zip.addFile(top,png);
    zip.addFile('assets/minecraft/blockstates/cherry_log.json',Buffer.from('{}'));
    zip.addFile('assets/minecraft/lang/en_us.json',Buffer.from('{"block.minecraft.cherry_log":"Cherry Log"}'));
    const client=zip.toBuffer();
    const lang=Buffer.from(JSON.stringify({'block.minecraft.cherry_log':translation}));
    const index=Buffer.from(JSON.stringify({objects:{'minecraft/lang/zh_cn.json':{hash:sha(lang),size:lang.length}}}));
    const descriptor=Buffer.from(JSON.stringify({id,downloads:{client:{sha1:sha(client),size:client.length,url:'https://fixture.test/client'}},
      assetIndex:{sha1:sha(index),size:index.length,url:'https://fixture.test/index'}}));
    await fs.writeFile(path.join(cache,id+'.jar'),client);
    await fs.writeFile(path.join(cache,sha(descriptor)+'.json'),descriptor);
    await fs.writeFile(path.join(cache,'asset-index-'+sha(index)+'.json'),index);
    const bucket=path.join(cache,'asset-objects',sha(lang).slice(0,2));
    await fs.mkdir(bucket,{recursive:true});
    await fs.writeFile(path.join(bucket,sha(lang)),lang);
    versions.push({id,type:'release',sha1:sha(descriptor),url:'https://fixture.test/descriptor'});
  }
  await fs.writeFile(path.join(cache,'manifest.json'),JSON.stringify({latest:{release:version},versions}));
  await core.create({root,name:'Translations',version,format:46});
  await core.saveTexture(root,log,png,version);
  const {defaults}=await core.readResourceTabConfig(root,version);
  await core.saveResourceTabs(root,version,[...defaults,{...defaults[2],id:'alternate',officialRef:{
    sourceId:'mojang-java',edition:'java',distribution:'java',channel:'release',gameVersion:other,revision:versions[1].sha1,digest:null
  }}]);
  const app=await openWorkspace(context,fixture,profile,root),page=await app.firstWindow();
  page.setDefaultTimeout(10000);
  const panel=id=>page.locator(`#resource-browser-dock [data-dock-panel="${id}"]`);
  const select=id=>page.locator(`#resource-browser-dock [data-dock-tab="${id}"]`).click();
  const search=async(id,term,count)=>{
    const host=panel(id);
    await select(id);await host.locator('.rb-flat').click();
    await host.locator('.rb-kind option[value="ext:.png"]').waitFor({state:'attached'});
    await host.locator('.rb-kind').evaluate(field=>{field.value='ext:.png';field.dispatchEvent(new Event('change'));});
    await host.locator('.rb-search').fill(term);
    await page.waitForFunction(({id,count})=>{
      const host=document.querySelector(`[data-dock-panel="${id}"]`);
      return host.querySelector('.rb-count').textContent===window.i18n.t('resource.itemCount',{count})&&host.querySelectorAll('[data-resource-key]').length===count;
    },{id,count});
    assert.equal(await host.locator('.rb-kind').inputValue(),'ext:.png');
  };
  await search('template','樱花',1);
  assert.equal(await panel('template').locator('[data-resource-key]').getAttribute('data-resource-key'),top);
  await search('template-full','樱花',2);
  await search('alternate','另一版',2);
  const labels=await page.evaluate(async()=>{
    const refs=await window.studio['source:downloaded']('java');
    return Promise.all(refs.value.map(async ref=>{
      const templates=await window.workbench.models.listArchiveTemplates({ref});
      const match=templates.value.find(row=>row.translationKey==='block.minecraft.cherry_log');
      return [ref.gameVersion,match?.zhHans];
    }));
  });
  assert.deepEqual(Object.fromEntries(labels),{[version]:'樱花原木',[other]:'另一版原木'});
  await panel('alternate').locator('.rb-search').fill('樱花');
  await page.waitForFunction(()=>document.querySelector('[data-dock-panel="alternate"] .rb-count').textContent===window.i18n.t('resource.itemCount',{count:0}));
  await page.locator('#close-project').click();
  await page.locator('#browse-version').click();
  await page.locator(`#releases button[value="${version}"]`).click();
  await page.locator('.rb-kind option[value="ext:.png"]').waitFor({state:'attached'});
  await page.locator('.rb-flat').click();
  await page.locator('.rb-search').fill('樱花');
  await page.waitForFunction(()=>document.querySelector('.rb-graph-results [role=status]')?.textContent===window.i18n.t('graph.resultCount',{count:3}));
  assert.deepEqual((await page.locator('[data-resource-key]').evaluateAll(rows=>rows.map(row=>row.dataset.resourceKey))).sort(),
    [log,top,'assets/minecraft/blockstates/cherry_log.json'].sort());
});

test('基岩项目使用自己的模板和语言，按图集搜索并在翻译页读取原文', {timeout:30000},async context=>{
  const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-bedrock-language-'));
  const profile=path.join(fixture,'profile'),root=path.join(fixture,'project'),pack=path.join(fixture,'sample.mcpack');
  const version='1.21.60',key='textures/blocks/wood_preview.png',zip=new Zip();
  zip.addFile('texts/zh_CN.lang',Buffer.from('tile.cherry_log.name=樱花原木\n'));
  zip.addFile('textures/terrain_texture.json',Buffer.from('{/* atlas */"texture_data":{"cherry_log":{"textures":"textures/blocks/wood_preview"}},}'));
  zip.addFile(key,encodePng(1,1,Uint8Array.of(100,50,200,255)));
  zip.writeZip(pack);
  const reader=await require('../resource-sources.cjs').archiveSource(pack,{edition:'bedrock',gameVersion:version});
  await core.create({root,name:'Bedrock translations',version,variantSource:reader.ref,sourceRoot:reader.root});
  const app=await openWorkspace(context,fixture,profile,root),page=await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.locator('#resource-browser-dock [data-dock-tab="template-full"]').click();
  const panel=page.locator('[data-dock-panel="template-full"]');
  await panel.locator('.rb-search').fill('樱花');
  await panel.locator('[data-resource-key]').waitFor();
  assert.equal(await panel.locator('[data-resource-key]').getAttribute('data-resource-key'),key);
  await page.locator('#mode-mc-lang').evaluate(button=>button.click());
  await page.waitForFunction(()=>document.getElementById('mc-lang-rows').textContent.includes('tile.cherry_log.name'));
  assert.ok(await page.locator('#mc-lang-update').isHidden());
  assert.match(await page.locator('#mc-lang-status').textContent(),/texts\/zh_CN\.lang/);
});

test('独立窗口隔离项目，退出项目后仍能平铺和搜索归档', {timeout:45000},async context=>{
  const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-windows-'));
  const profile=path.join(fixture,'profile'),first=path.join(fixture,'first'),second=path.join(fixture,'second');
  await core.create({root:first,name:'Alpha',version:'1.21.3'});
  await core.create({root:second,name:'Beta',version:'1.21.4'});
  const app=await openWorkspace(context,fixture,profile,first,false);
  const a=await app.firstWindow();
  a.setDefaultTimeout(8000);
  await a.waitForFunction(()=>document.getElementById('project-name')?.textContent==='Alpha');
  const other=app.waitForEvent('window');
  await a.locator('#new-window').click();
  const b=await other;
  await b.waitForLoadState('load');
  b.setDefaultTimeout(8000);
  await b.locator('main:not([aria-busy]) #landing').waitFor();
  const pick=directory=>app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},directory);
  await pick(second);
  await b.locator('#open').click();
  await b.locator('#open-folder').click();
  await b.waitForFunction(()=>document.getElementById('project-name').textContent==='Beta');
  const project=page=>page.evaluate(async()=>(await window.studio.refresh()).value.name);
  assert.equal(await project(a),'Alpha');
  assert.equal(await project(b),'Beta');
  await a.evaluate(root=>window.studio.newWindow('reopen',root),second);
  assert.equal(app.windows().length,2);
  await a.locator('#close-project').click();
  await a.locator('#browse-tools').waitFor();
  assert.equal(await project(b),'Beta');
  const archive=path.join(fixture,'sample.zip'),zip=new Zip();
  zip.addFile('assets/demo/models/item/stone.json',Buffer.from('{}'));
  zip.addFile('assets/another/models/block/brick.json',Buffer.from('{}'));
  zip.writeZip(archive);
  await pick(archive);
  await a.locator('#browse-archive').click();
  await a.locator('.rb-namespace option[value="demo"]').waitFor({state:'attached'});
  await a.locator('.rb-flat').click();
  assert.equal(await a.locator('[data-resource-key]').count(),2);
  await a.locator('.rb-search').fill('stone');
  await a.waitForFunction(()=>document.querySelectorAll('[data-resource-key]').length===1);
  await a.waitForFunction(()=>document.querySelector('.rb-graph-results [role=status]')?.textContent===window.i18n.t('graph.resultCount',{count:1}));
  assert.equal(await a.locator('[data-resource-key]').getAttribute('data-resource-key'),'assets/demo/models/item/stone.json');
  const closed=a.waitForEvent('close');
  await (await app.browserWindow(a)).evaluate(win=>win.close());
  await closed;
  assert.equal(await project(b),'Beta');
});

test('基岩模板来源读取中切库，返回后能显示归档模板', {timeout:30000},async context=>{
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-bedrock-gallery-'));
  const app=await launchWorkbench(profile,undefined,{sourceApp:true,offline:true});
  context.after(async()=>{await app.close();await fs.rm(profile,{recursive:true,force:true});});
  const page=await app.firstWindow();
  await (await app.browserWindow(page)).evaluate(win=>{
    const ipcMain=win.webContents.ipc;
    const ref={sourceId:'Mojang/bedrock-samples',edition:'bedrock',distribution:'bedrock',gameVersion:'1.21.60',
      channel:'release',revision:'a'.repeat(40),digest:'b'.repeat(64)};
    const selected={ref,cached:true,root:'resource_pack',roots:['resource_pack']};
    const neteaseRef={...ref,sourceId:'netease-configured',distribution:'netease',revision:'netease',gameVersion:'1.21.50'};
    const sourceRead=Promise.withResolvers();
    const sourceStarted=Promise.withResolvers();
    globalThis.releaseBedrockGallery=sourceRead.resolve;
    globalThis.bedrockGalleryReading=sourceStarted.promise;
    for(const channel of ['workbench','workbench:models']){
      const original=ipcMain._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel,async(event,action,...args)=>{
        if(action==='source:catalog'&&args[0]?.edition==='bedrock')return {ok:true,value:{versions:[selected]}};
        if(action==='source:catalog'&&args[0]?.edition==='netease')return {ok:true,value:{versions:[{
          ref:neteaseRef,cached:true,downloadable:false,
        }]}};
        if(action==='source:archive'&&args[0]?.ref?.revision===ref.revision){
          sourceStarted.resolve();
          await sourceRead.promise;
          return {ok:true,value:selected};
        }
        if(action==='listArchiveTemplates'&&args[0]?.ref?.revision===ref.revision){
          return {ok:true,value:[{kind:'block',familyId:'fixture_rock',key:'models/block/fixture.geo.json',label:'Fixture Rock'}]};
        }
        if(action==='listArchiveTemplates'&&args[0]?.ref?.revision===neteaseRef.revision){
          return {ok:true,value:[{kind:'item',familyId:'fixture_badge',key:'models/item/badge.geo.json',label:'Fixture Badge'}]};
        }
        return original(event,action,...args);
      });
    }
  });
  page.setDefaultTimeout(6000);
  await page.locator('#home-entity-presets').click();
  assert.equal(await page.locator('#creator-template-kind-filter button').count(),5);
  assert.equal(await page.locator('[data-creator-edition="netease"]').count(),1);
  const java=page.locator('[data-creator-edition="java"]'),bedrock=page.locator('[data-creator-edition="bedrock"]');
  await bedrock.click();
  await app.evaluate(()=>globalThis.bedrockGalleryReading);
  const picker=page.locator('#creator-template-sources .cw-source-picker-trigger');
  assert.equal(await picker.isDisabled(),true);
  await java.click();
  await bedrock.click();
  await app.evaluate(()=>globalThis.releaseBedrockGallery());
  const rock=page.locator('#creator-preset-grid [data-family="fixture_rock"]');
  await rock.click();
  await page.locator('#creator-template-kind-filter [data-kind="item"]').click();
  assert.equal(await rock.count(),0);
  assert.equal(await page.locator('#creator-template-heading').isHidden(),true);
  await page.locator('#creator-template-kind-filter [data-kind="block"]').click();
  assert.equal(await rock.getAttribute('aria-pressed'),'true');
  await page.locator('#creator-template-kind-filter [data-kind=""]').click();
  await page.locator('[data-creator-edition="netease"]').click();
  await page.locator('#creator-preset-grid [data-family="fixture_badge"]').click();
  await bedrock.click();
  assert.equal(await rock.getAttribute('aria-pressed'),'true');
  assert.equal(await picker.isEnabled(),true);
});

test('网易来源管理比较时传递已保存引用及本轮增量所选根', {timeout:30000},async context=>{
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-netease-source-center-'));
  const app=await launchWorkbench(profile,undefined,{sourceApp:true,offline:true});
  context.after(async()=>{await app.close();await fs.rm(profile,{recursive:true,force:true});});
  const page=await app.firstWindow();
  await (await app.browserWindow(page)).evaluate(win=>{
    const ipcMain=win.webContents.ipc;
    const ref={edition:'bedrock',sourceId:'netease-configured',distribution:'netease',gameVersion:'1.21.50',
      revision:'saved',digest:'a'.repeat(64),channel:'release'};
    const preview={...ref,sourceId:'Mojang/bedrock-samples',distribution:'bedrock',gameVersion:'1.21.80.20',
      revision:'preview',channel:'preview'};
    const layer={...ref,sourceId:'fixture.zip',distribution:'local',revision:'delta',channel:'local'};
    const original=ipcMain._invokeHandlers.get('workbench');
    ipcMain.removeHandler('workbench');
    ipcMain.handle('workbench',async(event,action,...args)=>{
      if(action==='source:catalog'&&['netease','bedrock'].includes(args[0]?.edition)){
        const source=args[0].edition==='netease'?ref:preview;
        return {ok:true,value:{versions:[{ref:source,cached:true,downloadable:false}]}};
      }
      if(action==='source:pickArchive')return {ok:true,value:{ref:layer,roots:['first','second'],reason:'select-root'}};
      if(action==='source:archive')return {ok:true,value:{ref:layer,root:args[0].root,reason:null}};
      if(action==='source:neteaseDiff'){
        globalThis.lastNeteaseComparison=args[0];
        return {ok:true,value:{neteaseToRelease:[],releaseToPreview:[]}};
      }
      return original(event,action,...args);
    });
  });
  page.setDefaultTimeout(6000);
  await page.locator('#settings').click();
  await page.locator('#nav-clients').click();
  await page.locator('[data-settings-source-edition="netease"]').click();
  await page.locator('#configure-netease-btn').click();
  await page.locator('#version-source-list').selectOption({index:1},{force:true});
  await page.locator('#version-source-preview').selectOption({index:1},{force:true});
  await page.locator('#version-source-add-layer').click();
  await page.locator('#version-source-layer-root').selectOption('second',{force:true});
  await page.locator('#version-source-layer-root-field').waitFor({state:'hidden'});
  await page.locator('#version-source-compare').click();
  await page.locator('#version-source-first-diff ul').waitFor({state:'attached'});
  const comparison=await app.evaluate(()=>globalThis.lastNeteaseComparison);
  assert.equal(comparison.neteaseSource.revision,'saved');
  assert.equal(comparison.baseBedrock,undefined);
  assert.deepEqual(comparison.deltaLayers.map(({root})=>root),['second']);
});

test('源码工作台独立创作、项目笔记和变体定位', {timeout:90000},async()=>{
  const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-standalone-'));
  let app;
  try{
    const profile=path.join(fixture,'profile'),pack=path.join(fixture,'pack'),file=path.join(fixture,'Local sample.rpmtex');
    await fs.mkdir(profile);
    await createLocaleState(profile).setActive('zh-CN');
    await core.create({root:pack,name:'Fixture',version:'1.21.3'});
    const language=path.join(pack,await core.resolveDir(pack,'resources'),'assets','fixture','lang');
    await fs.mkdir(language,{recursive:true});
    await fs.writeFile(path.join(language,'zh_cn.json'),JSON.stringify({'fixture.sample':'Plain'}));
    app=await launchWorkbench(profile,undefined,{sourceApp:true,offline:true});
    const page=await app.firstWindow(),click=async id=>{
      const item=page.locator(`#${id}`);
      const menu=page.locator('.wb-menu-item').filter({has:item});
      if(await menu.count())await menu.locator('.wb-menu-trigger').click();
      await item.click();
    };
    page.setDefaultTimeout(6000);
    await page.locator('#landing').waitFor();
    assert.equal(await page.locator('#mode-mc-lang').isHidden(),true);
    const templatePath=path.join(fixture,'templates.jar');
    const templateKey='assets/minecraft/textures/block/preview.png';
    const modelKey='assets/minecraft/models/block/preview.json';
    const template=new Zip();
    template.addFile(templateKey,encodePng(3,5,new Uint8Array(3*5*4)));
    template.addFile(modelKey,Buffer.from(JSON.stringify({
      textures:{all:'minecraft:block/preview'},
      elements:[{from:[0,0,0],to:[16,16,16],faces:{north:{texture:'#all'}}}],
    })));
    template.writeZip(templatePath);
    const otherVersion='1.21.4';
    await core.addVersion(pack,otherVersion,core.versions[otherVersion]);
    await core.switchVersion(pack,otherVersion);
    await core.saveTexture(pack,templateKey,encodePng(1,1,new Uint8Array(4)));
    await core.switchVersion(pack,'1.21.3');
    await click('mode-tools');
    assert.equal(await page.locator('#tool-target-dir').inputValue(),'');
    assert.equal(await page.locator('#tool-preview-btn').isDisabled(),true);
    await app.evaluate(({dialog},directory)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});},fixture);
    await click('tool-pick-dir');
    await page.waitForFunction(()=>!document.getElementById('tool-preview-btn').disabled);
    assert.equal(await page.locator('#tool-target-dir').inputValue(),fixture);
    await click('home');
    await click('home-new-texture');
    assert.equal(await page.locator('#nt-dir').isHidden(),true);
    await page.locator('#nt-mode').selectOption('template');
    await app.evaluate(({dialog},filePath)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filePath]});},templatePath);
    await click('nt-template-pick');
    await page.getByText('3 × 5 px',{exact:true}).waitFor();
    await page.locator('#nt-template-scale').selectOption('0.5');
    await page.getByText('2 × 3 px',{exact:true}).waitFor();
    const archivedModel=await page.evaluate(async key=>{
      const archive=await window.studio['source:pickArchive']({edition:'java'});
      if(!archive.ok||!archive.value)return archive;
      const {ref,root:archiveRoot}=archive.value;
      const catalog=await window.workbench.models.listArchiveTemplates({ref,archiveRoot});
      if(!catalog.ok||!catalog.value.some(item=>item.key===key))return catalog;
      return window.workbench.models.open({mode:'archive-template',ref,archiveRoot,key,scale:2,sampling:'nearest'});
    },modelKey);
    assert.equal(archivedModel.ok,true);
    assert.equal(archivedModel.value.slotSurfaces[0].width,6);
    const modelFolder=path.join(fixture,'standalone-model');
    await fs.mkdir(modelFolder);
    await app.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},modelFolder);
    const savedModel=await page.evaluate(async ({sessionId,rev,ir,entry})=>window.workbench.models.saveAs({
      sessionId,expectedRev:rev,ir,entry,targetKind:'project',
    }),archivedModel.value);
    assert.equal(savedModel.ok,true);
    const modelNotes=await page.evaluate(async ({sessionId,entry,ir})=>{
      const models=window.workbench.models;
      const target={projectId:entry.id,variantId:entry.template?.variantId??entry.id,
        sourceRevision:entry.sourceLock?.revision??'workspace',
        resourceKey:entry.sourceLock?.resourceKey??entry.base?.resourceKey??entry.id,
        partId:ir.cubes[0].id,slotId:Object.keys(entry.slots)[0]};
      const written=await models.changeModelNotes({sessionId,change:{kind:'saveNote',body:'Model part note',target}});
      if(!written.ok)return written;
      return models.readModelNotes({sessionId});
    },savedModel.value);
    assert.equal(modelNotes.ok,true);
    assert.equal(modelNotes.value.notes[0].body,'Model part note');
    const manifest=JSON.parse(await fs.readFile(path.join(modelFolder,'model.project.json'),'utf8'));
    assert.ok(manifest.models[0].notes.startsWith('.rpm-projects/notes/'));
    await page.evaluate(sessionId=>window.workbench.models.close({sessionId}),savedModel.value.sessionId);
    const reopenedModelNotes=await page.evaluate(async ({projectDir,entryId})=>{
      const models=window.workbench.models;
      const opened=await models.open({mode:'project',projectDir,entryId});
      if(!opened.ok)return opened;
      const {sessionId}=opened.value;
      try{return await models.readModelNotes({sessionId});}
      finally{await models.close({sessionId});}
    },{projectDir:modelFolder,entryId:manifest.models[0].id});
    assert.deepEqual(reopenedModelNotes,modelNotes);
    await click('nt-ok');
    await page.locator('#ed-canvas').waitFor();
    const templateFile=path.join(fixture,'Template sample.rpmtex');
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},templateFile);
    await click('ed-save');
    await page.waitForFunction(()=>!window.pixelEditor.hasDirty());
    const fromTemplate=decode(await fs.readFile(templateFile));
    assert.equal(fromTemplate.doc.width,2);
    assert.equal(fromTemplate.metadata.template.sourceKey,'templates.jar');
    assert.equal(fromTemplate.metadata.template.resourceKey,templateKey);
    const templateTab=await page.evaluate(()=>window.pixelEditor.activeKey());
    assert.equal(await page.evaluate(key=>window.pixelEditor.closeTabByKey(key),templateTab),true);
    await click('home');await click('home-new-texture');
    await page.locator('#nt-name').fill('Local sample');
    await click('nt-ok');
    await page.locator('#ed-canvas').waitFor();
    let key=await page.evaluate(()=>window.pixelEditor.activeKey());
    const layerId=await page.evaluate(()=>window.pixelEditor.getTextureTarget()?.layerId);
    assert.ok(layerId);
    await click('creator-project-notes');
    const notes=page.locator('#project-notes-drawer');
    await notes.locator('[data-notes-add]').click();
    await notes.locator('textarea').fill('Standalone texture note');
    await notes.getByRole('button',{name:'保存笔记',exact:true}).click();
    await notes.getByRole('button',{name:'定位目标',exact:true}).click();
    await notes.waitFor({state:'hidden'});
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    await click('ed-save');
    await page.waitForFunction(()=>!window.pixelEditor.hasDirty());
    const snapshot=decode(await fs.readFile(file));
    assert.equal(snapshot.doc.width,16);
    assert.equal(snapshot.metadata.notes[0].body,'Standalone texture note');
    assert.equal(snapshot.metadata.notes[0].targets[0].layerId,layerId);
    assert.equal(await page.evaluate(key=>window.pixelEditor.closeTabByKey(key),key),true);
    await app.evaluate(({dialog},filePath)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filePath]});},file);
    await click('wb-open-local');
    await page.waitForFunction(oldKey=>{
      const key=window.pixelEditor.activeKey();
      return key&&key!==oldKey&&window.pixelEditor.getTextureAnnotations(key)?.notes[0]?.body==='Standalone texture note';
    },key);
    key=await page.evaluate(()=>window.pixelEditor.activeKey());
    const copiedFile=path.join(fixture,'Local copy.rpmtex');
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},copiedFile);
    await click('ed-save-as');
    await page.getByText('Local copy.rpmtex',{exact:true}).first().waitFor();
    assert.equal(decode(await fs.readFile(copiedFile)).metadata.notes[0].body,'Standalone texture note');
    await click('home');
    await app.evaluate(({dialog},directory)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});},pack);
    await click('open');await click('open-folder');
    await page.locator('#mode-mc-lang').waitFor();
    await page.locator('#ed-canvas').waitFor();
    assert.equal(await page.evaluate(()=>window.pixelEditor.activeKey()),key);
    const projectRoot=await fs.realpath(pack);
    const crossVariant={projectId:projectRoot,variantId:otherVersion,sourceRevision:'fixture',resourceKey:templateKey};
    const stamp=new Date().toISOString();
    await core.saveProjectNotes(pack,{notes:[{id:'other-variant',body:'Cross-variant texture',targets:[crossVariant],createdAt:stamp,updatedAt:stamp}]});
    await click('mode-manage');
    await click('pack-project-notes');
    await notes.getByRole('button',{name:'定位目标',exact:true}).click();
    await notes.waitFor({state:'hidden'});
    assert.equal((await core.inspect(pack)).version,otherVersion);
    assert.equal(await page.locator('#inspect-path').textContent(),templateKey);
    const family=await page.evaluate(root=>window.studio['project:notes-locate'](
      {root,version:'1.21.4'},{projectId:root,scope:'family',familyId:'player_wide'}),projectRoot);
    assert.equal(family.ok,true);
    assert.equal(family.value.missing,false);
    assert.equal(family.value.destination.variantId,otherVersion);
    assert.equal(family.value.destination.presetId,'player_wide');
    await app.evaluate(({dialog},filePath)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filePath]});},templatePath);
    const fullTemplate=page.locator('#resource-browser-dock [data-dock-tab="template-full"]');
    await fullTemplate.click({button:'right'});
    await page.getByRole('menuitem',{name:'模板设置',exact:true}).click();
    await click('template-add-archive');
    const settings=page.locator('#template-settings-dialog');
    await settings.getByText('templates.jar',{exact:true}).waitFor();
    await click('template-settings-save');
    await settings.waitFor({state:'hidden'});
    const source=(await core.readResourceTabConfig(pack,otherVersion)).sources.find(item=>item.kind==='jar');
    assert.ok(source);
    const templateRef={...crossVariant,sourceId:source.id,sourceRevision:otherVersion};
    await core.saveProjectNotes(pack,{notes:[
      {id:'pack-copy',body:'Pack copy',targets:[crossVariant],createdAt:stamp,updatedAt:stamp},
      {id:'template-copy',body:'Template copy',targets:[templateRef],createdAt:stamp,updatedAt:stamp},
    ]});
    await fullTemplate.click();
    await page.locator('#resource-browser-dock [data-dock-panel="template-full"] .rb-flat').click();
    await page.locator(`#resource-browser-dock [data-dock-panel="template-full"] [data-resource-key="${templateKey}"]`).click();
    await click('resource-project-notes');
    await notes.locator('textarea').waitFor();
    assert.deepEqual(await notes.locator('textarea').evaluateAll(fields=>fields.map(field=>field.value)),['Template copy']);
    await click('project-notes-close');
    const removed={...templateRef,resourceKey:'assets/minecraft/textures/block/removed.png'};
    await core.saveProjectNotes(pack,current=>({...current,markers:[
      {id:'removed-texture',reasonCode:'fixture',sourceRef:crossVariant,targetRef:removed,ruleRevision:'fixture',status:'open'},
    ]}));
    await click('pack-project-notes');
    const markerTarget=notes.locator('.project-notes-target').filter({hasText:'重绑至当前目标'});
    await markerTarget.getByRole('button',{name:'目标缺失',exact:true}).waitFor();
    await notes.getByRole('combobox',{name:'标注状态'}).selectOption('resolved');
    await page.waitForFunction(()=>document.querySelector('.project-notes-content select')?.value==='resolved');
    await notes.getByRole('button',{name:'重绑至当前目标',exact:true}).click();
    await markerTarget.getByRole('button',{name:'目标缺失',exact:true}).waitFor({state:'hidden'});
    const [rebound]=(await core.readProjectNotes(pack)).markers;
    assert.equal(rebound.status,'resolved');
    assert.equal(rebound.targetRef.sourceId,source.id);
    assert.equal(rebound.targetRef.resourceKey,templateKey);
    assert.equal(rebound.originalTargetRef.resourceKey,removed.resourceKey);
    await click('project-notes-close');
    await click('mode-format-code');
    const formatted='§lBold §x§F§F§0§0§0§0Red';
    await page.locator('#format-input').fill(formatted);
    const standalonePreview=await page.locator('#format-preview').textContent();
    assert.equal(standalonePreview,'Bold Red');
    await click('mode-mc-lang');await page.locator('#mc-lang-view').waitFor();
    await page.locator('#mc-lang-namespace').fill('fixture');
    await page.locator('#mc-lang-namespace').press('Enter');
    const row=page.locator('[data-lang-key="fixture.sample"]');
    await row.locator('textarea').fill(formatted);
    assert.equal(await row.locator('.mclang-inline-preview').textContent(),standalonePreview);
    await click('close-project');
    await page.getByRole('button',{name:'放弃修改',exact:true}).click();
    await page.locator('#browse-tools').waitFor();
    await page.locator('#mode-draw').click();
    await page.locator('#ed-canvas').waitFor();
    assert.equal(await page.locator('#mode-mc-lang').isHidden(),true);
    assert.equal(await page.evaluate(()=>window.pixelEditor.activeKey()),key);
  }finally{
    if(app)await app.close();
    await fs.rm(fixture,{recursive:true,force:true});
  }
});

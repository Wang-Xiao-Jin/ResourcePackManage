const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {readFileSync}=require('node:fs');
const {formatMessage,extractPlaceholders,resolveMessage}=require('../i18n-format.cjs');
const {createLocaleState,builtinMessage,setRuntimeLocale}=require('../locales.cjs');
const {toolExecute}=require('../tools/index.cjs');
const {mergeAnimationMcmeta}=require('../tools/mcmeta.cjs');
const vm=require('node:vm'),ts=require('typescript');

test('§x HEX 颜色重置全部样式，渐变保留换行并按可见字符着色',async()=>{
  const source=await fs.readFile(path.join(__dirname,'../ui/mc-format.ts'),'utf8');
  const window={};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,{window});
  const format=window.mcFormat,red='§x§F§F§0§0§0§0';
  const spans=format.parseFormatted('§k§l§m§n§oStyled'+red+'Red');
  assert.equal(spans.length,2);
  const flags=['bold','italic','underlined','strikethrough','obfuscated'];
  assert.ok(flags.every(flag=>spans[0][flag]));
  assert.ok(flags.every(flag=>!spans[1][flag]));
  assert.equal(spans[1].fg,'#FF0000');
  assert.equal(format.stripFormatting('§lStyled'+red+'Red'),'StyledRed');
  const gradient=format.formatGradient('§lA\r\n👩‍🎨B','#ff0000','#0000ff');
  assert.equal(gradient,red+'A\r\n§x§8§0§0§0§8§0👩‍🎨§x§0§0§0§0§F§FB');
  assert.equal(format.stripFormatting(gradient),'A\r\n👩‍🎨B');
});

test('工具双语契约：成功、警告、失败及磁盘产物一致',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-tool-i18n-'));
  try{
    const state=createLocaleState(root),results=[];
    for(const locale of ['zh-CN','en-US']){
      setRuntimeLocale(await state.setActive(locale));
      const targetDir=path.join(root,locale);
      await fs.mkdir(targetDir);
      await fs.writeFile(path.join(targetDir,'stone.json'),'{"name":"stone"}');
      const success=await toolExecute('rename',{jobId:'contract',targetDir,mode:'replace',find:'stone',replace:'cobble',replaceContent:true});
      const warning=mergeAnimationMcmeta(null,[74,100]);
      let failure;
      await assert.rejects(toolExecute('rename',{}),error=>{failure=error;return error.code==='tool.error.targetRequired';});
      assert.deepEqual(await fs.readdir(targetDir),['cobble.json']);
      const bytes=await fs.readFile(path.join(targetDir,'cobble.json'));
      assert.equal(bytes.toString(),'{"name":"cobble"}');
      assert.equal(success.summary,success.message);
      assert.equal(warning.warnings[0],warning.warningMessages[0].message);
      const messages=[success,warning.warningMessages[0],failure];
      for(const entry of messages)assert.equal(entry.message,builtinMessage(locale,entry.messageKey,entry.vars));
      results.push({bytes,jsonText:warning.jsonText,code:failure.code,refs:messages.map(({messageKey,vars})=>({messageKey,vars})),messages:messages.map(entry=>entry.message)});
    }
    const [chinese,english]=results;
    assert.deepEqual({...chinese,messages:undefined},{...english,messages:undefined});
    for(const [index,message] of chinese.messages.entries())assert.notEqual(message,english.messages[index]);
  }finally{setRuntimeLocale(undefined);await fs.rm(root,{recursive:true,force:true});}
});

test('中英词条和占位符等价，具名格式化保持纯文本',()=>{
  const {_meta:zhMeta,...zh}=require('../locales/zh-CN.json'),{_meta:enMeta,...en}=require('../locales/en-US.json');
  assert.equal(zh['creator.hub.presetsTitle'],'模板库');
  assert.equal(zh['creator.hub.search'],'搜索模板');
  assert.equal(en['creator.hub.presetsTitle'],'Template Library');
  assert.equal(en['creator.hub.search'],'Search templates');
  assert.doesNotMatch(JSON.stringify({_meta:enMeta,...en}),/\p{Script=Han}/u);
  for(const [locale,messages] of [['zh-CN',zh],['en-US',en]]){
    const raw=readFileSync(path.join(__dirname,'../locales',`${locale}.json`),'utf8');
    let depth=0;
    const keys=[];
    for(const [token,string] of raw.matchAll(/("(?:\\.|[^"\\])*")\s*:?|[{}\[\]]/g)){
      if(token==='{'||token==='[')depth++;
      else if(token==='}'||token===']')depth--;
      else if(depth===1&&token.endsWith(':'))keys.push(JSON.parse(string));
    }
    assert.equal(keys.length,new Set(keys).size,`${locale}: duplicate top-level key`);
    assert.deepEqual(keys.filter(key=>key!=='_meta').sort(),Object.keys(messages).sort(),locale);
    for(const key of keys)assert.match(key,/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/,`${locale}: ${key}`);
  }
  assert.deepEqual(Object.keys(zh).sort(),Object.keys(en).sort());
  assert.equal(zhMeta.nativeName,'简体中文');
  assert.match(zh['dialog.about.credit'],/王小尽/);
  assert.match(en['dialog.about.credit'],/Wang Xiao Jun/);
  assert.doesNotMatch(JSON.stringify(enMeta),/\p{Script=Han}/u);
  for(const [key,value] of Object.entries(en))assert.doesNotMatch(value,/\p{Script=Han}/u,key);
  for(const key of Object.keys(zh))assert.deepEqual(extractPlaceholders(zh[key]),extractPlaceholders(en[key]),key);
  for(const {groupKey,labelKey,labelVars} of require('../keybindings.cjs').DEFAULT_KEYBINDINGS){
    assert.ok(Object.hasOwn(zh,groupKey),groupKey);assert.ok(Object.hasOwn(zh,labelKey),labelKey);
    assert.deepEqual(extractPlaceholders(zh[labelKey]),new Set(Object.keys(labelVars??{})),labelKey);
  }
  assert.equal(formatMessage('{name} {missing} {1+1}',{name:'<img onerror=x>'}),'<img onerror=x> {missing} {1+1}');
  assert.equal(formatMessage('{inherited}',Object.create({inherited:'unexpected'})),'{inherited}');
  assert.equal(resolveMessage({key:'Bad {other}'},{key:'Good {name}'},'key',{name:'Alice'}),'Good Alice');
  assert.equal(resolveMessage({key:''},{key:'fallback'},'key'),'');
  assert.equal(resolveMessage({}, {}, 'unknown'),'unknown');
});

test('语言偏好持久化、一次性迁移与当前语言移除回退',async()=>{
  const temp=path.resolve(os.tmpdir()),root=await fs.mkdtemp(path.join(temp,'rpm-i18n-'));
  try{
    const state=createLocaleState(root,'en-US');assert.equal(state.t('startupDataError'),builtinMessage('en-US','startupDataError'));
    assert.equal((await state.getLocaleSnapshot()).hasPreference,false);
    await assert.rejects(state.setActive('../en-US'),/语言码/);await assert.rejects(state.setActive('fr'),/未安装/);
    assert.equal((await state.setActive('zh-CN',{migration:true})).activeCode,'zh-CN');
    assert.equal((await state.setActive('en-US',{migration:true})).activeCode,'zh-CN');
    const directory=path.join(root,'locales'),downloaded=path.join(directory,'downloaded');await fs.mkdir(downloaded,{recursive:true});
    const payload=JSON.stringify({_meta:{code:'fr',name:'French',nativeName:'Français'},home:'Accueil'}),file=path.join(downloaded,'fr.json');
    await fs.writeFile(file,payload);await state.setActive('fr');assert.equal(state.t('home'),'Accueil');
    assert.equal((await createLocaleState(root).getLocaleSnapshot()).activeCode,'fr');
    const manual=path.join(directory,'fr.json');await fs.writeFile(manual,payload);await fs.unlink(file);
    assert.equal((await state.getLocaleSnapshot()).activeCode,'fr');await fs.unlink(manual);
    assert.equal((await state.getLocaleSnapshot()).activeCode,'zh-CN');assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'locale-pref.json'),'utf8')),{code:'zh-CN'});
  }finally{assert.equal(path.dirname(root),temp);await fs.rm(root,{recursive:true,force:true});}
});

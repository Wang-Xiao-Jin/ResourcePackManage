const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Zip = require('adm-zip');
const core = require('../project.cjs');
const { encodePng } = require('../tools/codec.cjs');
const { previewJavaBedrockConversion: preview, exportJavaBedrockConversion: publish,
  resolveJavaBedrockPreviewResource: resolve, exportJavaBedrockReport } = require('../java-bedrock-conversion.cjs');

const bytes = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
const png = (color, height = 2) => encodePng(2, height, new Uint8Array(8 * height).fill(color));
const source = png(217), original = png(64);
const input = (edition, files, gameVersion) => ({
  keys: Object.keys(files), read: key => files[key], edition, gameVersion, name: 'Sample', variantId: edition, projectId: 'fixture',
});
const output = (plan, resourceKey) => {
  const entry = resolve({ draftId: plan.draft.id, resourceKey, side: 'output' });
  return entry && Buffer.from(entry.bytes);
};
const row = (plan, key) => plan.report.resources.find(item => item.source.resourceKey === key);
async function directory(t) {
  const temp = await fs.mkdtempDisposable(path.join(os.tmpdir(), 'rpm-cross-edition-'));
  t.after(() => temp.remove());
  return temp.path;
}

test('基岩多层归档按目标 Java 实际格式转换，翻译冲突和不支持的文件保留待审', async t => {
  const folder = await directory(t), sourcePath = path.join(folder, 'pack.mcpack'), zip = new Zip();
  const key = 'textures/blocks/planks_oak.png', texture = 'assets/minecraft/textures/block/oak_planks.png';
  const language = 'assets/minecraft/lang/zh_cn.json';
  zip.addFile('packs/a/manifest.json', bytes({ format_version: 2, header: { name: 'Test' }, modules: [{ type: 'resources' }] }));
  zip.addFile('packs/a/' + key, source);
  zip.addFile('packs/a/pack_icon.png', source);
  zip.addFile('packs/a/texts/zh_CN.lang', bytes('tile.stone.name=花岗石\t## comment\nunknown=未映射\nwelcome=欢迎 %s\n'));
  zip.addFile('packs/a/entity/test.json', bytes({}));
  zip.addFile('packs/b/manifest.json', bytes({}));
  await fs.writeFile(sourcePath, zip.toBuffer());
  const request = { sourcePath, sourceEdition: 'bedrock', sourceVersion: '1.21.60', target: 'java', targetVersion: 'next-snapshot' };
  const dependencies = { targetFormat: [100, 2], targetReader: input('java', {
    [texture]: original, [language]: bytes({ 'block.minecraft.stone': '石头', welcome: '欢迎 %d' }),
  }) };
  await assert.rejects(preview(request, dependencies));
  const plan = await preview({ ...request, sourceRoot: 'packs/a' }, dependencies);
  assert.equal(row(plan, key).status, 'direct');
  assert.equal(row(plan, key).source.gameVersion, '1.21.60');
  assert.deepEqual(output(plan, texture), source);
  assert.deepEqual(output(plan, 'pack.png'), source);
  assert.deepEqual(JSON.parse(output(plan, 'pack.mcmeta')).pack.min_format, [100, 2]);
  assert.deepEqual(JSON.parse(output(plan, language)), { 'block.minecraft.stone': '花岗石' });
  assert.deepEqual(row(plan, 'texts/zh_CN.lang').languageIssues.map(item => item.key), ['unknown', 'welcome']);
  assert.equal(row(plan, 'entity/test.json').emitted, false);
  const destination = path.join(folder, 'converted.zip');
  await assert.rejects(publish({ planId: plan.planId, destination }));
  await assert.rejects(publish({ planId: plan.planId, destination: destination + '.mcpack', confirmed: true }));
  await fs.writeFile(sourcePath, 'new source');
  const reference = { draftId: plan.draft.id, side: 'source', ...row(plan, key).source };
  assert.deepEqual(Buffer.from(resolve(reference).bytes), source);
  assert.equal(resolve({ ...reference, sourceRevision: 'unknown' }), null);
  const result = await publish({ planId: plan.planId, destination, confirmed: true });
  const exported = new Zip(await fs.readFile(destination));
  assert.deepEqual(exported.readFile(texture), source);
  assert.equal(exported.getEntry('manifest.json'), null);
  assert.equal(exported.getEntry('entity/test.json'), null);
  const report = await fs.readFile(result.reportPath, 'utf8');
  assert.equal(JSON.parse(report).resources.some(item => item.languageIssues?.length), true);
  assert.equal(report.includes(JSON.stringify(sourcePath).slice(1, -1)), false);
  await assert.rejects(publish({ planId: plan.planId, destination, confirmed: true }), { code: 'EEXIST' });
});

test('Java 与基岩双向按旧命名、图集和真实语言路径选择，不把原版像素当转换结果', async () => {
  const modern = 'assets/minecraft/textures/item/golden_apple.png', legacy = 'assets/minecraft/textures/items/apple_golden.png';
  const bedrock = 'textures/items/apple_golden.png', javaLang = 'assets/minecraft/lang/en_US.lang';
  const table = 'textures/terrain_texture.json', block = 'assets/minecraft/textures/block/oak_planks.png';
  const moved = 'textures/blocks/wood_oak.png';
  const forward = await preview({ target: 'bedrock', targetVersion: '1.25.30.7' }, {
    inputs: [input('java', { [modern]: source, [block]: source, 'assets/minecraft/lang/en_us.json': bytes({ 'item.minecraft.apple': 'Fruit' }) })],
    targetReader: input('bedrock', { [bedrock]: original, [moved]: original,
      [table]: bytes({ texture_data: { planks_oak: { textures: moved.slice(0, -4) } } }),
      'texts/en_US.lang': bytes('item.apple.name=Apple\n') }),
  });
  assert.deepEqual(output(forward, bedrock), source);
  assert.deepEqual(output(forward, moved), source);
  assert.equal(output(forward, table), null);
  assert.equal(output(forward, 'texts/en_US.lang').toString(), 'item.apple.name=Fruit\n');
  assert.deepEqual(JSON.parse(output(forward, 'texts/languages.json')), ['en_US']);
  assert.deepEqual(JSON.parse(output(forward, 'manifest.json')).header.min_engine_version, [1, 25, 30]);
  const back = await preview({ target: 'java', targetVersion: '1.8.9' }, {
    inputs: [input('bedrock', { [bedrock]: source, 'texts/en_US.lang': bytes('item.apple.name=Fruit\n') })],
    targetReader: input('java', { [legacy]: original, [javaLang]: bytes('item.apple.name=Apple\n') }),
  });
  assert.deepEqual(output(back, legacy), source);
  assert.equal(JSON.parse(output(back, 'pack.mcmeta')).pack.pack_format, 1);
  assert.equal(output(back, javaLang).toString(), 'item.apple.name=Fruit\n');
});

test('网易底包和增量有删除时只认有效目标，项目来源按实际变体且不切换项目', async t => {
  const folder = await directory(t), root = path.join(folder, 'project');
  const version = '1.21.4', id = 'bedrock-local', key = 'textures/blocks/stone.png', removed = 'textures/items/apple.png';
  const ref = { sourceId: 'local', edition: 'bedrock', distribution: 'bedrock', gameVersion: '1.21.60',
    channel: 'release', revision: '1', digest: 'a'.repeat(64) };
  await core.create({ root, version, name: 'Variants' });
  await core.addSourceVariant(root, { variantId: id, targetGameVersion: ref.gameVersion, edition: 'bedrock', sources: [ref] },
    input('bedrock', { [key]: source, [removed]: source }));
  await core.switchVersion(root, version);
  const before = await fs.readFile(path.join(root, core.manifest));
  const baseBedrock = { ...input('bedrock', { [removed]: original }), ref };
  const patch = { ...input('bedrock', { [key]: original }), ref: { ...ref, sourceId: 'patch', distribution: 'netease' } };
  const neteaseBaseline = { neteaseVersion: 'channel-test', baseBedrock: ref, deltaLayers: [{ kind: 'patch', reader: patch, remove: [removed] }] };
  const plan = await preview({ root, variants: [id], target: 'netease', targetVersion: 'channel-test' }, { baseBedrock, neteaseBaseline });
  assert.deepEqual(output(plan, key), source);
  assert.deepEqual(plan.draft.minEngineVersion, [1, 21, 60]);
  assert.equal(row(plan, key).source.variantId, id);
  assert.equal(row(plan, key).source.gameVersion, ref.gameVersion);
  assert.ok(row(plan, removed).reasons.includes('missing-mapping'));
  assert.equal(output(plan, removed), null);
  await publish({ planId: plan.planId, destination: path.join(folder, 'converted.mcpack'), confirmed: true });
  assert.deepEqual(await fs.readFile(path.join(root, core.manifest)), before);
});

test('基岩多候选、路径冲突、静态图尺寸不兼容及未知范围均不擅自写入', async () => {
  const key = 'textures/blocks/planks_oak.png', other = 'textures/blocks/oak_planks.png';
  const one = 'assets/minecraft/textures/block/oak_planks.png', two = 'assets/minecraft/textures/block/planks_oak.png';
  const request = { target: 'java', targetVersion: '1.20.1' };
  const options = { inputs: [input('bedrock', { [key]: source })], targetReader: input('java', { [one]: original, [two]: original }) };
  const ambiguous = await preview(request, options);
  assert.deepEqual(new Set(row(ambiguous, key).candidates), new Set([one, two]));
  assert.equal(output(ambiguous, one), null);
  const chosen = await preview({ ...request, overrides: { mappings: { [key]: { path: one } } } }, options);
  assert.deepEqual(output(chosen, one), source);
  for (const path of ['../escape.png', 'assets/minecraft/textures/con.png', 'assets/minecraft/lang/zh_cn.json', 42]) {
    const rejected = await preview({ ...request, overrides: { mappings: { [key]: { path } } } }, options);
    assert.ok(row(rejected, key).reasons.includes('invalid-mapping'));
    assert.equal(output(rejected, path), null);
  }
  const conflict = await preview(request, { inputs: [input('bedrock', { [key]: source, [other]: png(95) })], targetReader: input('java', { [one]: original }) });
  assert.equal(conflict.report.conflicts[0].sources.length, 2);
  assert.equal(output(conflict, one), null);
  const missing = 'textures/blocks/missing.png';
  const animated = await preview({ ...request, resourceKeys: [key, missing] }, {
    inputs: [input('bedrock', { [key]: png(80, 4) })], targetReader: input('java', { [one]: original }),
  });
  assert.equal(output(animated, one), null);
  assert.ok(row(animated, key).reasons.includes('uv-unverified-correspondence'));
  assert.ok(row(animated, missing).reasons.includes('missing-source-resource'));
});

test('Java 同版族使用调用方规则、所选资源和实际源版本，导出保留同版族审查信息', async () => {
  const before = 'assets/minecraft/textures/items/apple_golden.png', after = 'assets/minecraft/textures/item/golden_apple.png';
  const pack = 'pack.mcmeta', extra = 'assets/minecraft/textures/items/apple.png';
  const lang = 'assets/minecraft/lang/en_us.lang', translated = 'assets/minecraft/lang/en_us.json';
  const review = [[pack, 'review metadata'], [lang, '待确认翻译键', [
    { key: 'item.test.name', reason: 'ambiguous-mapping', candidate: 'item.minecraft.test' },
    { key: 'item.unknown.name', reason: 'missing-mapping', candidate: null },
  ]]];
  const plan = await preview({ target: 'java', targetVersion: '1.20.1', resourceKeys: [before, lang] }, {
    inputs: [input('java', { [pack]: bytes({ pack: { pack_format: 3 } }), [before]: source, [extra]: source,
      [lang]: bytes('item.test.name=Test\nitem.unknown.name=Unknown\n') }, '1.12.2')],
    targetReader: input('java', { [after]: original }),
    async convertJava(reader, version) {
      assert.equal(version, '1.12.2');
      assert.deepEqual(reader.keys, [pack, before, lang]);
      const zip = new Zip();
      zip.addFile(pack, bytes({ pack: { pack_format: 15, description: 'converted' } }));
      zip.addFile(after, await reader.read(before));
      zip.addFile(translated, bytes({ 'item.test.name': 'Test', 'item.unknown.name': 'Unknown' }));
      return { zip, report: { changed: [[pack, 'meta'], [before, after], [lang, translated]], review } };
    },
  });
  assert.equal(row(plan, before).target, after);
  assert.equal(row(plan, pack).status, 'manual');
  assert.deepEqual(output(plan, after), source);
  assert.equal(output(plan, extra), null);
  assert.equal(JSON.parse(output(plan, pack)).pack.description, 'converted');
  assert.deepEqual(plan.report.java[0].review, review);
  assert.deepEqual(row(plan, lang).languageIssues, [
    { key: 'item.test.name', reason: 'ambiguous-mapping', candidates: ['item.minecraft.test'] },
    { key: 'item.unknown.name', reason: 'missing-mapping', candidates: [] },
  ]);
});

test('网易目录转 Java 使用目标版本的中文缓存，重复键不影响其余条目', async t => {
  const folder = await directory(t), sourcePath = path.join(folder, 'source'), texts = path.join(sourcePath, 'texts');
  await fs.mkdir(texts, { recursive: true });
  const lang = 'texts/zh_CN.lang', file = path.join(sourcePath, lang);
  const original = 'tile.wood.oak.name=橡木木板\nitem.apple.name=苹果\nitem.apple.name=未知\n';
  await fs.writeFile(file, original);
  const request = { sourcePath, sourceEdition: 'bedrock', sourceDistribution: 'netease', sourceVersion: 'channel',
    target: 'java', targetVersion: 'future' };
  const options = { targetReader: input('java', {}), targetFormat: [120, 3],
    targetLanguages: { zh_cn: { template: { 'block.minecraft.oak_planks': '木板', 'item.minecraft.apple': '红苹果' } } } };
  const plan = await preview(request, options);
  assert.deepEqual(JSON.parse(output(plan, 'assets/minecraft/lang/zh_cn.json')), { 'block.minecraft.oak_planks': '橡木木板' });
  assert.equal(row(plan, lang).source.distribution, 'netease');
  assert.equal(row(plan, lang).languageIssues[0].key, 'item.apple.name');
  assert.equal(row(plan, lang).languageIssues[0].reason, 'ambiguous-mapping');
  await assert.rejects(publish({ planId: plan.planId, destination: path.join(sourcePath, 'output.zip'), confirmed: true }));
  await assert.rejects(preview({ ...request, sourceRoot: '../' }, options));
  await assert.rejects(preview(request, { ...options, targetFormat: undefined }));
  assert.equal(await fs.readFile(file, 'utf8'), original);
  const legacy = await preview({ target: 'java', targetVersion: '1.12.2' }, {
    inputs: [input('bedrock', { [lang]: bytes('tile.stone.name=石头\n') })],
    targetReader: input('java', { 'assets/minecraft/lang/zh_cn.lang': bytes('tile.stone.stone.name=石\nother=first\nother=second\n') }),
  });
  assert.equal(output(legacy, 'assets/minecraft/lang/zh_cn.lang').toString(), 'tile.stone.stone.name=石头\n');
});

test('独立 JAR 按实际版本和范围取资源，JSONC 图集和动画均受目标基准约束', async t => {
  const sourcePath = path.join(await directory(t), 'client.jar'), zip = new Zip();
  const key = 'assets/minecraft/textures/block/stone.png', targetKey = 'textures/blocks/rock.png';
  zip.addFile('version.json', bytes({ id: 'sample-release', world_version: 10 }));
  zip.addFile(key, source);
  zip.addFile('internal.class', bytes('unused'));
  await fs.writeFile(sourcePath, zip.toBuffer());
  const request = { sourcePath, sourceEdition: 'java', target: 'bedrock', targetVersion: '1.21.50.12', resourceKeys: [key] };
  const files = { [targetKey]: original, 'textures/terrain_texture.json': bytes(
    '{ /*index*/ "texture_data": { "stone": { "textures": "textures/blocks/rock", }, }, }') };
  const direct = await preview(request, { targetReader: input('bedrock', files) });
  assert.equal(row(direct, key).source.gameVersion, 'sample-release');
  assert.deepEqual(output(direct, targetKey), source);
  await assert.rejects(preview({ ...request, sourceVersion: 'another-release' }, { targetReader: input('bedrock', files) }));
  files['textures/flipbook_textures.json'] = bytes('[ // animated\n{"flipbook_texture":"textures/blocks/rock"}, ]');
  const animated = await preview(request, { targetReader: input('bedrock', files) });
  assert.ok(row(animated, key).reasons.includes('texture-metadata-review'));
  assert.equal(output(animated, targetKey), null);
  files['textures/flipbook_textures.json'] = bytes('[broken');
  const broken = await preview(request, { targetReader: input('bedrock', files) });
  assert.ok(row(broken, key).reasons.includes('invalid-atlas'));
  assert.equal(output(broken, targetKey), null);
});

test('基岩多几何模型需明确选中几何、Java 路径和可用贴图槽才能生成草案', async () => {
  const key = 'models/blocks/stone.geo.json', path = 'assets/minecraft/models/block/stone.json';
  const geo = identifier => ({ description: { identifier, texture_width: 16, texture_height: 16 },
    bones: [{ name: 'root', pivot: [0, 0, 0], cubes: [{ origin: [-4, 0, -4], size: [8, 8, 8],
      uv: { north: { uv: [0, 0], uv_size: [8, 8] } } }] }] });
  const data = bytes({ format_version: '1.12.0', 'minecraft:geometry': [geo('geometry.a'), geo('geometry.b')] });
  const options = { inputs: [input('bedrock', { [key]: data })],
    targetReader: input('java', { [path]: bytes({}), 'assets/minecraft/textures/block/stone.png': original }) };
  const convert = mapping => preview({ target: 'java', targetVersion: '1.21.4', overrides: { mappings: { [key]: mapping } } }, options);
  const unbound = await convert({});
  assert.equal(output(unbound, path), null);
  assert.equal(row(unbound, key).status, 'manual');
  assert.deepEqual(row(unbound, key).candidates, [path]);
  const chosen = { path, textureAlias: 'minecraft:block/stone' };
  const ambiguous = await convert(chosen);
  assert.deepEqual(row(ambiguous, key).candidates, ['geometry.a', 'geometry.b']);
  assert.equal(output(ambiguous, path), null);
  const missing = await convert({ ...chosen, geometryId: 'geometry.a', textureAlias: 'minecraft:block/nonexistent' });
  assert.equal(output(missing, path), null);
  const converted = await convert({ ...chosen, geometryId: 'geometry.b' });
  assert.equal(row(converted, key).status, 'approximate');
  assert.equal(JSON.parse(output(converted, path)).textures.texture0, chosen.textureAlias);
});

test('转换确认仅授权导出安全文件，报告不可覆盖，来源目录与未验证底包受保护', async t => {
  const folder = await directory(t), destination = path.join(folder, 'converted.mcpack');
  const key = 'textures/items/apple.png', current = input('bedrock', { [key]: source }, 'edition-a');
  const manifest = { format_version: 2, header: { name: 'Sample', description: 'Original' }, modules: [{ type: 'resources' }] };
  const sourceFiles = input('bedrock', { 'manifest.json': bytes(manifest), [key]: source });
  const blocked = await preview({ target: 'netease', targetVersion: 'channel' }, {
    inputs: [current], engineVersion: [1, 21, 60], targetReader: { ...input('bedrock', { [key]: original }), reason: 'base-mismatch' },
  });
  assert.equal(output(blocked, key), null);
  assert.equal(row(blocked, key).emitted, false);
  const direct = await preview({ target: 'bedrock', targetVersion: '1.21.61' }, {
    inputs: [sourceFiles], targetReader: input('bedrock', { [key]: original }),
  });
  assert.deepEqual(output(direct, key), source);
  assert.equal(JSON.parse(output(direct, 'manifest.json')).header.description, 'Original');
  await fs.writeFile(destination + '.report.json', 'existing');
  await assert.rejects(publish({ planId: direct.planId, destination, confirmed: true }), { code: 'EEXIST' });
  assert.equal(await fs.readFile(destination + '.report.json', 'utf8'), 'existing');
  await assert.rejects(fs.stat(destination), { code: 'ENOENT' });
});

test('两个翻译来源竞争一个目标键时不能因其中一个格式错误而选取另一个', async () => {
  const key = 'texts/en_US.lang', target = 'assets/minecraft/lang/en_us.json';
  const plan = await preview({ target: 'java', targetVersion: '1.20.1' }, {
    inputs: [input('bedrock', { [key]: bytes('item.apple.name=Apple\nitem.minecraft.apple=Apple %s\n') })],
    targetReader: input('java', { [target]: bytes({ 'item.minecraft.apple': 'Apple' }) }),
  });
  assert.equal(row(plan, key).status, 'manual');
  assert.deepEqual(row(plan, key).languageIssues.map(item => item.key), ['item.apple.name', 'item.minecraft.apple']);
  assert.equal(output(plan, target), null);
});

test('多变体同路径按变体指定，完全相同的输出合并，冲突仅供导出问题报告', async t => {
  const key = 'assets/minecraft/textures/block/stone.png';
  const stone = 'textures/blocks/stone.png', dirt = 'textures/blocks/dirt.png', other = png(93);
  const scope = id => JSON.stringify([id, key]);
  const variant = (id, texture) => ({ ...input('java', { [key]: texture }), variantId: id });
  const request = { target: 'bedrock', targetVersion: '1.21.60' };
  const targetReader = input('bedrock', { [stone]: original, [dirt]: original });
  const inputs = [variant('first', source), variant('second', other)];
  const conflict = await preview(request, { inputs, targetReader });
  assert.equal(conflict.report.payloadCount, 0);
  assert.deepEqual(conflict.report.files, ['manifest.json']);
  assert.ok(conflict.report.review.includes('empty-payload'));
  assert.equal(conflict.report.conflicts[0].sources.length, 2);
  const reportFile = path.join(await directory(t), 'issues.json');
  await exportJavaBedrockReport(conflict.planId, reportFile);
  const report = JSON.parse(await fs.readFile(reportFile));
  assert.equal(report.payloadCount, 0);
  assert.ok(report.resources.every(item => !item.emitted));
  const duplicate = await preview(request, { inputs: [inputs[0], variant('second', source)], targetReader });
  assert.deepEqual(duplicate.report.conflicts, []);
  assert.equal(duplicate.report.payloadCount, 1);
  assert.deepEqual(duplicate.report.files, ['manifest.json', stone]);
  assert.ok(duplicate.report.resources.every(item => item.emitted));
  const mappings = { [key]: { path: stone }, [scope('second')]: { path: dirt } };
  const split = await preview({ ...request, overrides: { mappings } }, { inputs, targetReader });
  assert.deepEqual(split.report.resources.map(item => item.key), [scope('first'), scope('second')]);
  assert.equal(split.draft.mappings[scope('first')].path, stone);
  assert.equal(split.draft.mappings[scope('second')].path, dirt);
  assert.deepEqual(output(split, stone), source);
  assert.deepEqual(output(split, dirt), other);
  assert.equal(split.report.payloadCount, 2);
});

test('基岩图集重绑定需确认，报告显示改绑前后及与 ZIP 完全一致的实际文件清单', async t => {
  const key = 'assets/minecraft/textures/block/dirt.png', stone = 'textures/blocks/stone.png', dirt = 'textures/blocks/dirt.png';
  const atlas = 'textures/terrain_texture.json';
  const targetReader = input('bedrock', { [stone]: original, [dirt]: original,
    [atlas]: bytes({ texture_data: { stone: { textures: stone.slice(0, -4) } } }) });
  const plan = await preview({ target: 'bedrock', targetVersion: '1.21.60',
    overrides: { mappings: { [key]: { textureAlias: 'stone', path: dirt } } } }, { inputs: [input('java', { [key]: source })], targetReader });
  const entry = row(plan, key);
  assert.deepEqual(entry.aliasChanges, [{ alias: 'stone', before: [stone], after: dirt }]);
  assert.equal(entry.status, 'approximate');
  assert.ok(entry.reasons.includes('texture-alias-rebind'));
  assert.equal(plan.report.payloadCount, 1);
  const destination = path.join(await directory(t), 'converted.mcpack');
  await assert.rejects(publish({ planId: plan.planId, destination }));
  const result = await publish({ planId: plan.planId, destination, confirmed: true });
  const zip = new Zip(await fs.readFile(destination)), report = JSON.parse(await fs.readFile(result.reportPath));
  assert.deepEqual(report.files, zip.getEntries().map(entry => entry.entryName).sort());
  assert.equal(JSON.parse(zip.readAsText(atlas)).texture_data.stone.textures, dirt.slice(0, -4));
});

test('跨版草方块和草植物依共享旧版翻译键区分，不按名称相似度替换', async () => {
  const old = 'texts/zh_CN.lang', modern = 'assets/minecraft/lang/zh_cn.json';
  const grass = bytes('tile.grass.name=地面\ntile.tallgrass.grass.name=植物\n');
  const names = bytes({ 'block.minecraft.grass': '草', 'block.minecraft.grass_block': '草方块' });
  const java = await preview({ target: 'java', targetVersion: '1.20.1' }, {
    inputs: [input('bedrock', { [old]: grass })], targetReader: input('java', { [modern]: names }),
  });
  assert.deepEqual(JSON.parse(output(java, modern)), { 'block.minecraft.grass_block': '地面', 'block.minecraft.grass': '植物' });
  const bedrock = await preview({ target: 'bedrock', targetVersion: '1.21.60' }, {
    inputs: [input('java', { [modern]: names })], targetReader: input('bedrock', { [old]: grass }),
  });
  assert.equal(output(bedrock, old).toString(), 'tile.tallgrass.grass.name=草\ntile.grass.name=草方块\n');
  const incomplete = await preview({ target: 'java', targetVersion: '1.20.1' }, {
    inputs: [input('bedrock', { [old]: bytes('tile.grass.name=地面\n') })],
    targetReader: input('java', { [modern]: bytes({ 'block.minecraft.grass': '草' }) }),
  });
  assert.equal(output(incomplete, modern), null);
  assert.equal(row(incomplete, old).languageIssues[0].key, 'tile.grass.name');
});

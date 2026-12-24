const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const Zip = require('adm-zip');
const { createModelService, readProject, loadPreset, emptyModel } = require('../models/index.cjs');
const { decodePng, encodePng } = require('../tools/codec.cjs');
const { archiveSource } = require('../resource-sources.cjs');
const project = require('../project.cjs');

const rootDirectory = path.resolve(__dirname, '..');

test('template catalog offers edition-specific versions, variants and special badges', async () => {
  const service = createModelService({ userData: os.tmpdir() });
  const { value: catalog } = await service('listEntityTemplateCatalog');
  const byId = new Map(catalog.map(family => [family.familyId, family]));
  const player = byId.get('player_wide');
  assert.equal(player.badge, null);
  assert.deepEqual(player.editions.java.filter(entry => entry.sourceRef.sourceId === 'builtin').map(entry => [entry.label, entry.texSize, entry.hasOuterLayer]),
    [['1.8+', [64, 64], true], ['1.7-', [64, 32], true]]);
  assert.deepEqual(player.editions.java.find(entry => entry.presetId === 'player_wide').originalVariants.map(variant => variant.id), ['steve', 'noor', 'sunny']);
  assert.ok(player.editions.bedrock.some(entry => entry.presetId === 'bedrock_player_wide'));
  for (const family of ['pig', 'cow', 'chicken']) {
    assert.deepEqual(byId.get(family).editions.java.filter(entry => entry.sourceRef.sourceId === 'builtin').map(entry => entry.label), ['1.21.5+', '1.21.4-']);
    assert.deepEqual(byId.get(family).editions.bedrock.find(entry => entry.presetId === `bedrock_${family}`).originalVariants.map(variant => variant.id), ['temperate', 'cold', 'warm']);
  }
  assert.deepEqual(byId.get('fox').badge, { text: '1.14+', kind: 'version' });
  assert.deepEqual(byId.get('chest').editions.java.filter(entry => entry.sourceRef.sourceId === 'builtin').map(entry => entry.label), ['1.15+', '1.14-']);
  const oakSign = byId.get('sign').editions.java[0];
  assert.equal(oakSign.presetId, 'java:sign:oak');
  assert.deepEqual(loadPreset(oakSign.presetId).cubes.map(cube => [cube.name, cube.size, cube.uv.offset]),
    [['board', [24, 12, 2], [0, 0]], ['stick', [2, 14, 2], [0, 14]]]);
  assert.ok(byId.get('pig').editions.bedrock.some(entry => entry.aliases.includes('pig.v1.8')));
  assert.ok(byId.get('pig').editions.bedrock.some(entry => entry.aliases.includes('pig.v3')));
  assert.ok(byId.get('pig.saddle').editions.java.every(entry => entry.kind === 'special_item'));
  assert.ok(byId.get('bat').editions.bedrock.some(entry => entry.aliases.includes('bat_v2')));
  assert.ok(byId.get('vex').editions.bedrock.some(entry => entry.aliases.includes('vex.v1.8')));
  assert.ok(byId.get('zombified_piglin').editions.bedrock.some(entry => entry.aliases.includes('minecraft:zombie_pigman')));
});

test('cross-edition families preserve preset identity and use the selected texture for overlay eligibility', () => {
  const { listEntityTemplateCatalog, resolveEntityTemplate } = require('../models/entity-presets.cjs');
  const catalog = new Map(listEntityTemplateCatalog().map(family => [family.familyId, family]));
  const youngFamilies = ['armadillo', 'axolotl', 'bee', 'camel', 'cat', 'chicken', 'cow', 'dolphin', 'fox', 'goat',
    'hoglin', 'horse', 'llama', 'mule', 'nautilus', 'panda', 'polar_bear', 'rabbit', 'sheep', 'sniffer', 'squid',
    'strider', 'turtle', 'villager', 'wolf', 'zombie', 'zombie_villager'];
  for (const [family, java, bedrock] of [
    ...youngFamilies.map(family => [family, `${family}_baby`,
      `${({ zombie_villager: 'villagerzombie', mule: 'donkeymule' })[family] ?? family}.baby`]),
    ['bogged', 'bogged', 'skeleton.bogged'],
    ['chicken', 'cold_chicken', 'chicken.cold'],
    ['cow', 'cold_cow', 'cow.cold'],
    ['cow', 'warm_cow', 'cow.warm'],
    ['magma_cube', 'magma_cube', 'magma_cube_v2'],
    ['nautilus_saddle', 'nautilus.saddle', 'nautilus_saddle'],
    ['pufferfish_small', 'pufferfish_small', 'pufferfish.small.v1.8'],
    ['sulfur_cube_small', 'sulfur_cube_small', 'sulfur_cube.small'],
    ['witch', 'witch', 'villager.witch.v1.8'],
    ['wither_skeleton', 'wither_skeleton', 'skeleton.wither.v1.8'],
    ['wolf_armor', 'wolf_armor', 'wolf.armor'],
    ['ender_dragon', 'ender_dragon', 'dragon'],
    ['end_crystal', 'end_crystal', 'ender_crystal'],
    ['llama_spit', 'llama_spit', 'llamaspit'],
    ['polar_bear', 'polar_bear', 'polarbear'],
    ['snow_golem', 'snow_golem', 'snowgolem.v1.8'],
    ['evoker_fangs', 'evoker_fangs', 'evocation_fang'],
    ['tropical_fish', 'tropical_fish_small', 'tropicalfish_a'],
    ['tropical_fish', 'tropical_fish_large', 'tropicalfish_b'],
  ]) {
    assert.ok(catalog.get(family).editions.java.some(version => version.presetId === `cubebricks_java_${java}`), family);
    assert.ok(catalog.get(family).editions.bedrock.some(version => version.presetId === `cubebricks_bedrock_${bedrock}`), family);
  }
  for (const family of youngFamilies) for (const edition of ['java', 'bedrock']) {
    assert.ok(catalog.get(family).editions[edition].some(version => version.age === 'baby'), `${family}/${edition}`);
  }
  const horse = 'cubebricks_bedrock_horse.v3';
  const donkey = resolveEntityTemplate(horse, { variantId: horse, textureKey: 'textures/entity/horse2/donkey.png' });
  assert.equal(donkey.template.familyId, 'donkey');
  assert.equal(donkey.version.presetId, horse);
  const stray = 'cubebricks_java_stray';
  const skeleton = catalog.get('skeleton').editions.java.find(version => version.presetId === stray);
  assert.equal(resolveEntityTemplate(stray, { variantId: stray, textureVariant: skeleton.originalVariants[0].id }).template.familyId, 'skeleton');
  assert.ok(catalog.get('cow').editions.bedrock.some(version => version.originalVariants.some(texture => texture.climate === 'warm')));
});

test('full armor creates four independent slots and boots keep source UV and inflation', async () => {
  const service = createModelService({ userData: os.tmpdir() });
  for (const [presetId, inflation, hatInflation, chestInflation, leggingsInflation, leftMirror] of [
    ['player_wide', 0.9, 1.5, 1, 0.4, false],
    ['bedrock_player_wide', 1, 0.5, 1.01, 0.49, true],
  ]) {
    const opened = unwrap(await service('open', { mode: 'preset', presetId, textureMode: 'original',
      overlayIds: ['armor_outer', 'armor_inner', 'armor_outer'] }));
    const instances = opened.entry.overlays;
    assert.deepEqual(instances.map(instance => instance.state.equipmentSlot).sort(), ['chest', 'feet', 'head', 'legs']);
    assert.equal(new Set(instances.map(instance => instance.slotBindings.layer0)).size, 4);
    const { ModelRuntime } = runtime();
    const scene = ModelRuntime.composeOverlays(opened.ir, instances);
    const cubesFor = slot => {
      const { instanceId } = instances.find(instance => instance.state.equipmentSlot === slot);
      return scene.ir.cubes.filter(cube => cube.overlayInstanceId === instanceId);
    };
    const helmet = cubesFor('head');
    assert.deepEqual(Array.from(helmet, cube => [cube.name, cube.inflate]), [['head', 1], ['hat', hatInflation]]);
    assert.deepEqual(Array.from(helmet[0].uv.faces.north.uv), [8, 8, 16, 16]);
    assert.deepEqual(Array.from(helmet[1].uv.faces.north.uv), [40, 8, 48, 16]);
    assert.equal(cubesFor('chest').find(cube => cube.name === 'body').inflate, chestInflation);
    assert.equal(cubesFor('legs').find(cube => cube.name === 'left_leg').inflate, leggingsInflation);
    const legs = cubesFor('feet');
    for (const [name, expected, mirror] of [['left_leg', [8, 20, 4, 32], leftMirror], ['right_leg', [4, 20, 8, 32], false]]) {
      const leg = legs.find(cube => cube.name === name);
      assert.deepEqual(Array.from(leg.uv.faces.north.uv), expected);
      assert.equal(leg.inflate, inflation);
      assert.equal(leg.mirror, mirror);
    }
  }
  const young = unwrap(await service('open', { mode: 'preset', presetId: 'cubebricks_bedrock_piglin.baby',
    textureMode: 'original', overlayIds: ['armor_outer'] }));
  const feet = young.entry.overlays.find(instance => instance.state.equipmentSlot === 'feet');
  const { ModelRuntime } = runtime();
  const scene = ModelRuntime.composeOverlays(young.ir, [feet]);
  const boots = scene.ir.cubes.filter(cube => cube.overlayInstanceId === feet.instanceId);
  assert.equal(feet.geometry.id, 'cubebricks_bedrock_humanoid.baby.armor');
  assert.equal(scene.pending.length, 0);
  assert.equal(boots.length, 2);
  assert.ok(boots.every(cube => cube.size.every((size, axis) => Math.abs(size - [3, 1, 3][axis]) < 1e-7)));
});

test('Bedrock llama boxes replace only their visible side and Java horse saddles keep their source-space pivot', () => {
  const { ModelRuntime } = runtime();
  const { definitions, revision } = require('../models/overlay-presets.json');
  const make = (id, state, geometry) => ({ instanceId: id, definitionRevision: revision, visible: true, state, geometry,
    definition: definitions.find(definition => definition.id === id), slotBindings: { layer0: id } });
  const llama = loadPreset('cubebricks_bedrock_llama.v1.8');
  const left = make('chest_left', { chested: true });
  const right = make('chest_right', { chested: true });
  const full = ModelRuntime.composeOverlays(llama, [left, right]);
  assert.equal(full.pending.length, 0);
  for (const [instance, name, pivot] of [[left, 'chest2', [-5.5, 21, 3]], [right, 'chest1', [8.5, 21, 3]]]) {
    const clone = full.ir.cubes.find(cube => cube.overlayInstanceId === instance.instanceId);
    assert.equal(clone.name, name);
    const bone = full.ir.bones.find(bone => bone.id === clone.bone);
    assert.deepEqual(Array.from(bone.pivot), pivot);
    assert.ok(!full.ir.cubes.some(cube => cube.name === name && !cube.overlayInstanceId));
  }
  for (const hidden of [{ ...left, visible: false }, { ...left, state: { chested: false } }]) {
    const scene = ModelRuntime.composeOverlays(llama, [hidden, right]).ir;
    assert.ok(scene.cubes.some(cube => cube.name === 'chest2' && !cube.overlayInstanceId));
    assert.ok(!scene.cubes.some(cube => cube.overlayInstanceId === left.instanceId));
  }
  const horse = loadPreset('cubebricks_java_horse');
  const saddle = loadPreset('cubebricks_java_horse.saddle');
  const scene = ModelRuntime.composeOverlays(horse, [make('horse_saddle', { saddled: true }, saddle)]);
  assert.equal(scene.pending.length, 0);
  const attachments = scene.ir.cubes.filter(cube => cube.overlayInstanceId === 'horse_saddle');
  assert.equal(attachments.length, 7);
  assert.deepEqual(Array.from(attachments.find(cube => cube.name === 'saddle').pivot), saddle.cubes.find(cube => cube.name === 'saddle').pivot);
});

test('edition-specific overlays bind all real horse, wolf, llama and sheep geometry', () => {
  const { ModelRuntime } = runtime();
  const { definitions, revision } = require('../models/overlay-presets.json');
  for (const [id, source, hosts] of [
    ['horse_armor', 'cubebricks_java_horse_armor', ['cubebricks_bedrock_horse', 'cubebricks_bedrock_horse.v2', 'cubebricks_bedrock_horse.v3']],
    ['wolf_armor', 'cubebricks_bedrock_wolf.armor', ['cubebricks_bedrock_wolf']],
    ['llama_carpet', 'cubebricks_java_llama.decor', ['cubebricks_bedrock_llama.v1.8']],
    ['sheep_wool', 'cubebricks_java_sheep.wool', ['sheep', 'bedrock_sheep', 'cubebricks_bedrock_sheep.v1.8',
      'cubebricks_bedrock_sheep.sheared.v1.8']],
  ]) for (const host of hosts) {
    const geometry = loadPreset(source);
    const instance = { instanceId: id, definitionRevision: revision, visible: true,
      definition: definitions.find(definition => definition.id === id), geometry, slotBindings: { layer0: id } };
    const scene = ModelRuntime.composeOverlays(loadPreset(host), [instance]);
    assert.equal(scene.pending.length, 0, `${host}/${id}`);
    assert.equal(scene.ir.cubes.filter(cube => cube.overlayInstanceId === id).length, geometry.cubes.length, `${host}/${id}`);
  }
});

test('player skin layers share the skin slot and legacy skin exposes only the hat', async () => {
  const service = createModelService({ userData: os.tmpdir() });
  const hiddenSkinParts = ['left_sleeve', 'hat'];
  const wide = unwrap(await service('open', { mode: 'preset', presetId: 'cubebricks_java_player',
    textureMode: 'original', hiddenSkinParts }));
  const { parts } = wide.entry.skinLayers;
  assert.equal(Object.keys(parts).length, 6);
  assert.deepEqual(Object.values(parts).filter(part => !part.visible).map(part => part.part), ['hat', 'left_sleeve']);
  assert.ok(Object.values(parts).every(part => part.textureSlot === 'layer0' && part.cubeIds.length === 1));
  const ears = wide.ir.cubes.filter(cube => /ear/i.test(cube.name));
  assert.equal(ears.length, 2);
  assert.ok(ears.every(cube => !Object.values(parts).some(part => part.cubeIds.includes(cube.id))));
  const { ModelMath } = runtime();
  const scene = ModelMath.geometry(wide.ir, new Set(wide.entry.hiddenIds));
  assert.ok(!scene.some(triangle => parts.hat.cubeIds.includes(triangle.cube.id)));
  assert.ok(scene.some(triangle => parts.right_sleeve.cubeIds.includes(triangle.cube.id)));
  const hat = wide.ir.cubes.find(cube => parts.hat.cubeIds.includes(cube.id));
  const ray = { origin: [hat.origin[0] + hat.size[0] / 2, hat.origin[1] + hat.size[1] / 2, -30], direction: [0, 0, 1] };
  const triangles = ModelMath.geometry(wide.ir, new Set());
  assert.equal(ModelMath.pick(wide.ir, triangles, ray, () => null, true, true, 'layer0', parts.hat.cubeIds).cubeId, hat.id);
  assert.equal(ModelMath.pick(wide.ir, triangles, ray, () => null, true, true, 'layer0', parts.right_sleeve.cubeIds), null);
  const legacy = unwrap(await service('open', { mode: 'preset', presetId: 'player_legacy', textureMode: 'original' }));
  assert.deepEqual(legacy.ir.uvSize, [64, 32]);
  assert.deepEqual(Object.keys(legacy.entry.skinLayers.parts), ['hat']);
  const legacyHat = legacy.ir.cubes.find(cube => cube.bone === legacy.entry.skinLayers.parts.hat.boneId);
  assert.deepEqual(legacyHat.uv.faces.up.uv, [48, 8, 40, 0]);
  assert.deepEqual(legacyHat.uv.faces.down.uv, [56, 0, 48, 8]);
});

test('revision-one armor snapshot migrates matching cubes and keeps user-authored UVs', async t => {
  const root = await temporary(t);
  const { loadPreset } = require('../models/entity-presets.cjs');
  const { definitions, revision } = require('../models/overlay-presets.json');
  const geometry = loadPreset('armor_outer', { legacyArmor: true });
  const custom = geometry.cubes.find(cube => cube.name === 'right_leg');
  custom.uv.offset = [1, 17];
  const overlay = { instanceId: 'boots', definitionRevision: 1, visible: true,
    definition: definitions.find(item => item.id === 'armor_outer'), geometry, state: { equipmentSlot: 'feet' },
    slotBindings: { layer0: 'boots' } };
  await fs.writeFile(path.join(root, 'model.project.json'), JSON.stringify({ schema: 2, kind: 'model-project',
    name: 'armor', updatedAt: '2026-12-06T00:00:00.000Z', models: [{ id: 'player', name: 'player', format: 'preset',
      preset: { id: 'player_wide', revision: 1 }, slots: {}, overlays: [overlay] }] }));
  const model = (await readProject(root)).models[0];
  assert.equal(model.overlays[0].definitionRevision, revision);
  const [left, right] = ['left_leg', 'right_leg'].map(name => model.overlays[0].geometry.cubes.find(cube => cube.name === name));
  assert.deepEqual(left.uv.faces.north.uv, [8, 20, 4, 32]);
  assert.deepEqual(right, custom);
});

test('revision-one Bedrock armor snapshots migrate both stored preset IDs using Bedrock boots', async t => {
  const root = await temporary(t);
  const { definitions, revision } = require('../models/overlay-presets.json');
  const definition = definitions.find(item => item.id === 'armor_outer');
  const overlays = ['armor_outer', 'bedrock_armor'].map(id => {
    const geometry = loadPreset(id, { legacyArmor: true });
    geometry.cubes.find(cube => cube.name === 'right_leg').inflate = 2;
    return { instanceId: id, definitionRevision: 1, visible: true, definition, geometry,
      state: { equipmentSlot: 'feet' }, slotBindings: { layer0: id } };
  });
  await fs.writeFile(path.join(root, 'model.project.json'), JSON.stringify({ schema: 2, kind: 'model-project',
    name: 'armor', updatedAt: '2026-12-06T00:00:00.000Z', models: [{ id: 'player', name: 'player', format: 'preset',
      preset: { id: 'bedrock_player_wide', revision: 1 }, slots: {}, overlays }] }));
  const { models: [model] } = await readProject(root);
  for (const instance of model.overlays) {
    const left = instance.geometry.cubes.find(cube => cube.name === 'left_leg');
    const right = instance.geometry.cubes.find(cube => cube.name === 'right_leg');
    assert.equal(instance.definitionRevision, revision);
    assert.equal(left.inflate, 1);
    assert.equal(left.mirror, true);
    assert.deepEqual(left.uv.faces.north.uv, [8, 20, 4, 32]);
    assert.equal(right.inflate, 2);
    assert.deepEqual(right.uv, { kind: 'box', offset: [0, 16] });
  }
});

test('template preview and initial model slot share generated PNGs for each mode and variant', async () => {
  const service = createModelService({ userData: os.tmpdir() });
  const decode = base64 => decodePng(Buffer.from(base64, 'base64'));
  const pixel = (image, x, y) => [...image.data.slice((y * image.width + x) * 4, (y * image.width + x + 1) * 4)];
  const generated = new Set();
  for (const [textureMode, textureVariant] of [['blank'], ['directional'], ['original', 'steve'], ['original', 'noor']]) {
    const request = { presetId: 'player_wide', textureMode, textureVariant };
    const preview = await service('presetPreview', request);
    assert.equal(preview.ok, true);
    assert.equal('sessionId' in preview.value, false);
    const { pngBytesBase64, texSize } = preview.value;
    const image = decode(pngBytesBase64);
    assert.deepEqual([image.width, image.height], texSize);
    assert.deepEqual(texSize, [64, 64]);
    assert.equal(image.data.some((channel, index) => index % 4 === 3 && channel !== 0), textureMode !== 'blank');
    if (textureMode === 'directional') {
      assert.deepEqual(pixel(image, 24, 8), [65, 140, 198, 255]);
      assert.deepEqual(pixel(image, 25, 9), [107, 182, 232, 255]);
      assert.deepEqual(pixel(image, 26, 12), [198, 230, 250, 255]);
      assert.deepEqual(pixel(image, 30, 12), [198, 230, 250, 255]);
      assert.equal(pixel(image, 58, 12)[3], 0);
    }
    const opened = await service('open', { ...request, mode: 'preset' });
    assert.equal(opened.ok, true);
    assert.equal(opened.value.slotSurfaces[0].pngBytesBase64, pngBytesBase64);
    generated.add(pngBytesBase64);
  }
  assert.equal(generated.size, 4);
  const cached = encodePng(64, 32, Buffer.alloc(64 * 32 * 4, 127));
  const cachedService = createModelService({ userData: os.tmpdir(), readPresetTexture: async key => {
    assert.equal(key, 'assets/minecraft/textures/entity/steve.png');
    return cached;
  } });
  const original = await cachedService('presetPreview', { presetId: 'player_legacy', textureMode: 'original' });
  assert.equal(original.value.pngBytesBase64, cached.toString('base64'));
});

test('pack and preset opens classify creeper, classic pig and husk textures', async t => {
  const root = await temporary(t);
  const creeper = 'assets/minecraft/textures/entity/creeper/creeper.png';
  const pig = 'assets/minecraft/textures/entity/pig/pig.png';
  const husk = 'assets/minecraft/textures/entity/zombie/husk.png';
  const service = createModelService({
    userData: root,
    readCreator: async () => ({ models: [] }),
    readPack: async (packRoot, version, key) => [creeper, pig, husk].includes(key) ? pixel([12, 34, 56, 255]) : null,
  });
  const request = { root, version: 'current' };
  const fromPack = unwrap(await service('open', { ...request, mode: 'pack', key: creeper }));
  const fromPreset = unwrap(await service('open', { ...request, mode: 'preset', presetId: 'creeper', textureKey: creeper }));
  assert.equal(fromPack.entry.template.familyId, 'creeper');
  assert.deepEqual(fromPack.entry.template, fromPreset.entry.template);
  const catalog = unwrap(await service('listEntityTemplateCatalog'));
  const classic = catalog.find(family => family.familyId === 'pig').editions.java.find(entry => entry.label === '1.21.4-');
  const classicPig = unwrap(await service('open', { ...request, mode: 'preset', presetId: classic.presetId, textureKey: pig }));
  assert.equal(classicPig.entry.template.variantId, classic.variantId);
  const fromZombie = unwrap(await service('open', { ...request, mode: 'preset', presetId: 'zombie', textureKey: husk }));
  assert.equal(fromZombie.entry.template.familyId, 'husk');
  assert.ok(!catalog.find(family => family.familyId === 'zombie').editions.java
    .some(entry => entry.originalVariants.some(variant => variant.id === 'husk')));
});

test('CubeBricks original previews and new documents use unmodified offline PNG bytes', async () => {
  const service = createModelService({ userData: os.tmpdir() });
  const base = path.join(rootDirectory, 'models/cubebricks');
  const { entries, source } = require('../models/cubebricks/catalog.json');
  const templates = entries.filter(entry => ['allay', 'skin_pack.humanoid.customslim'].includes(entry.variant));
  assert.deepEqual([...new Set(templates.map(entry => entry.edition))].sort(), ['bedrock', 'java']);
  for (const entry of templates) for (const texture of entry.textures) {
    const request = { presetId: `cubebricks_${entry.edition}_${entry.variant}`, textureMode: 'original', textureVariant: texture.id };
    const bytes = await fs.readFile(path.join(base, texture.file));
    assert.ok(decodePng(bytes).data.some((value, index) => index % 4 === 3 && value > 0), texture.id);
    const preview = await service('presetPreview', request);
    const opened = await service('open', { ...request, mode: 'preset' });
    assert.equal(preview.ok, true, texture.id);
    assert.equal(opened.ok, true, texture.id);
    assert.equal(preview.value.pngBytesBase64, bytes.toString('base64'));
    assert.equal(opened.value.slotSurfaces[0].pngBytesBase64, preview.value.pngBytesBase64);
    assert.deepEqual(preview.value.camera, source.preview);
  }
});
function runtime() {
  const context = vm.createContext({ structuredClone, Uint8ClampedArray });
  for (const file of ['timeline.ts', 'model-math.ts', 'model-core.ts']) {
    const source = fsSync.readFileSync(path.join(rootDirectory, 'ui/editor', file), 'utf8');
    vm.runInContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  }
  return context.EditorCore;
}

test('orthographic free cameras use unit clip W and perspective vertices straddle the homogeneous near plane', () => {
  const math = runtime().ModelMath;
  const camera = { kind: 'free', target: [0, 0, 0], distance: 10, yaw: 0, pitch: 0 };
  const ortho = math.cameraFrame({ ...camera, projection: 'orthographic' }, 640, 480);
  assert.deepEqual([ortho.clip([1, 0, 0])[3], ortho.clip([1, 0, 5])[3]], [1, 1]);
  const perspective = math.cameraFrame({ ...camera, projection: 'perspective' }, 640, 480);
  const inside = perspective.clip([1, 0, 9]);
  const behind = perspective.clip([1, 0, 11]);
  const atEye = perspective.clip([1, 0, 10]);
  assert.equal(inside[3], 1);
  assert.equal(behind[3], -1);
  assert.ok(inside[2] >= -inside[3] && behind[2] < -behind[3]);
  assert.ok(atEye.every(Number.isFinite));
  assert.equal(inside[0], behind[0]);
});

test('picking follows camera clip depth on off-center perspective rays and orthographic rays', () => {
  const math = runtime().ModelMath;
  const ir = box();
  const template = ir.cubes[0];
  const camera = { kind: 'free', target: [0, 0, 0], distance: 10, yaw: 0, pitch: 0 };
  const perspective = math.cameraFrame(camera, 640, 480);
  const ortho = math.cameraFrame({ ...camera, projection: 'orthographic' }, 640, 480);
  const pick = (frame, column, planes) => {
    const ray = frame.ray(column, 240);
    ir.cubes = planes.map(([id, depth]) => {
      const center = math.add(ray.origin, math.scale(ray.direction, depth / math.dot(ray.direction, frame.forward)));
      return { ...template, id, origin: math.add(center, [-1, -1, 0]), size: [2, 2, 0],
        uv: { kind: 'faces', faces: { south: template.uv.faces.south } } };
    });
    return math.pick(ir, math.geometry(ir, new Set()), ray, () => null)?.cubeId;
  };
  assert.equal(pick(perspective, 600, [['clipped', 0.049], ['visible', 1]]), 'visible');
  assert.equal(pick(perspective, 600, [['visible', 29000]]), 'visible');
  assert.equal(pick(perspective, 600, [['clipped', 30001]]), undefined);
  assert.equal(pick(ortho, 320, [['clipped', -30001], ['visible', -1]]), 'visible');
  assert.equal(pick(ortho, 320, [['clipped', 30001]]), undefined);
});

test('negative inflation makes opposing mapped faces a two-sided sheet', () => {
  const math = runtime().ModelMath;
  const ir = box();
  const cube = ir.cubes[0];
  cube.size = [8, 8, 1];
  cube.inflate = -0.5;
  cube.uv.faces = { north: cube.uv.faces.north, south: cube.uv.faces.south };
  const triangles = math.geometry(ir, new Set());
  for (const [face, origin, direction] of [
    ['south', [4, 4, 10], [0, 0, -1]],
    ['north', [4, 4, -10], [0, 0, 1]],
  ]) {
    assert.deepEqual([...new Set(triangles.filter(triangle => math.facingSheet(triangle, direction)).map(triangle => triangle.face))], [face]);
    assert.equal(math.pick(ir, triangles, { origin, direction }, () => null)?.face, face);
  }
  cube.size[2] = 0;
  cube.inflate = 0.5;
  const inflated = math.geometry(ir, new Set());
  assert.equal(inflated.filter(triangle => math.facingSheet(triangle, [0, 0, -1])).length, 4);
});

test('zero-thickness Bedrock bee wings use the same facing side for scenery and painting', () => {
  const math = runtime().ModelMath;
  const model = loadPreset('cubebricks_bedrock_bee');
  const wing = model.cubes.find(cube => /wing/i.test(cube.name) && cube.size[1] === 0 &&
    math.faceMapping(cube, 'up') && math.faceMapping(cube, 'down'));
  assert.ok(wing);
  model.cubes = [wing];
  const triangles = math.geometry(model, new Set()).filter(triangle => ['up', 'down'].includes(triangle.face));
  const upper = triangles.find(triangle => triangle.face === 'up');
  const point = math.scale(upper.points.reduce(math.add), 1 / 3);
  const normal = math.unit(math.cross(math.subtract(upper.points[2], upper.points[0]), math.subtract(upper.points[1], upper.points[0])));
  for (const [face, sign] of [['up', 1], ['down', -1]]) {
    const origin = math.add(point, math.scale(normal, sign * 10));
    const direction = math.scale(normal, -sign);
    assert.deepEqual([...new Set(triangles.filter(triangle => math.facingSheet(triangle, direction)).map(triangle => triangle.face))], [face]);
    assert.equal(math.pick(model, triangles, { origin, direction }, () => null)?.face, face);
  }
  delete wing.uv.faces.down;
  assert.equal(math.pick(model, math.geometry(model, new Set()), {
    origin: math.add(point, math.scale(normal, -10)), direction: normal,
  }, () => null)?.face, 'up');
});

test('Breeze slot UVs normalize independently and all bundled original variants match their atlas aspect ratio', async () => {
  const math = runtime().ModelMath;
  const breeze = loadPreset('cubebricks_java_breeze');
  assert.deepEqual(breeze.textureUv, { layer0: { uvWidth: 32, uvHeight: 32 }, layer1: { uvWidth: 128, uvHeight: 128 } });
  const wind = math.geometry(breeze, new Set()).filter(triangle => triangle.slot === 'layer1');
  assert.ok(wind.length);
  assert.ok(wind.every(triangle => triangle.uv.flat().every(value => value >= 0 && value <= 1)));
  const service = createModelService({ userData: os.tmpdir() });
  const { value: catalog } = await service('listEntityTemplateCatalog');
  const checked = new Set();
  for (const version of catalog.flatMap(family => Object.values(family.editions).flat()).filter(entry => !entry.missingGeometry)) for (const variant of version.originalVariants) {
    const key = `${version.presetId}:${variant.id}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const result = await service('presetPreview', { presetId: version.presetId, textureMode: 'original', textureVariant: variant.id });
    assert.equal(result.ok, true, `${key}: ${result.code}`);
    for (const surface of result.value.slotSurfaces) {
      const [width, height] = math.slotUvSize(result.value.model, surface.slot);
      const png = Buffer.from(surface.pngBytesBase64, 'base64');
      assert.equal(png.readUInt32BE(16) * height, png.readUInt32BE(20) * width, `${key} ${surface.slot}`);
    }
  }
  assert.ok(checked.size >= 355);
});

test('Breeze standalone project retains both painted slots and rejects lossy Geo export', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-breeze-project-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = createModelService({ userData: root });
  const opened = unwrap(await service('open', {
    mode: 'preset', presetId: 'cubebricks_java_breeze', textureMode: 'original',
  }));
  const unsupported = await service('saveAs', { ...opened, targetKind: 'bedrock', targetPath: path.join(root, 'breeze.geo.json') });
  assert.equal(unsupported.messageKey, 'model.error.geoTextureSlots');
  const saved = unwrap(await service('saveAs', { ...opened, targetKind: 'project', targetPath: root }));
  assert.match(saved.modelPath, /\.bbmodel$/);
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  assert.deepEqual(reopened.ir.bones, opened.ir.bones);
  assert.deepEqual(reopened.ir.cubes, opened.ir.cubes);
  assert.deepEqual(reopened.ir.textureUv, opened.ir.textureUv);
  assert.equal(reopened.ir.formatVersion, opened.ir.formatVersion);
  assert.equal(reopened.slotSurfaces.length, 2);
  assert.deepEqual(reopened.slotSurfaces.map(surface => surface.pngBytesBase64),
    opened.slotSurfaces.map(surface => surface.pngBytesBase64));
});

function workspaceSaveFunctions(globals) {
  const source = fsSync.readFileSync(path.join(rootDirectory, 'ui/creator-workspace.ts'), 'utf8');
  const start = source.indexOf('    function collectSlotTexturesForSave(');
  const end = source.indexOf('    async function closeModelDoc(', start);
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  return vm.runInNewContext(`${script.outputText}\n({ collectSlotTexturesForSave, saveActiveModel });`, globals);
}

function modelPixelBridgeRuntime(editor) {
  const source = fsSync.readFileSync(path.join(rootDirectory, 'ui/editor.ts'), 'utf8');
  const names = ['decodeAse', 'treeFor', 'encodeAseTab', 'modelPixelTab', 'modelPixelCell', 'modelLayerEditable',
    'modelComposite', 'hasEditableModelSource', 'retainModelPixels', 'hydrateModelPixels', 'prepareModelSlotSave'];
  const declarations = names.map(name => {
    const start = source.indexOf(`  function ${name}(`);
    assert.notEqual(start, -1, `missing editor function ${name}`);
    let depth = 0, opened = false, end = start;
    for (; end < source.length; end++) {
      if (source[end] === '{') { depth++; opened = true; }
      else if (source[end] === '}') {
        depth--;
        if (opened && depth === 0) { end++; break; }
      }
    }
    return source.slice(start, end);
  }).join('\n');
  const strokeStart = source.indexOf('    beginStroke({textureKey,tool,rgba,size}){');
  const strokeEnd = source.indexOf('    getActivePaintStyle(){', strokeStart);
  assert.ok(strokeStart >= 0 && strokeEnd > strokeStart);
  const context = vm.createContext({
    EditorCore: editor,
    timeline: editor.Timeline,
    Uint8Array,
    Uint8ClampedArray,
    tabs: new Map(),
    retainedModelPixels: new Map(),
    modelComposites: new WeakMap(),
    modelPixelListeners: new Set(),
    modelPixelKey: key => key.replaceAll('\\', '/'),
    parsePackBridgeKey: () => null,
    normalizeScopePath: value => value,
    currentKey: '',
    activeLayerId: '',
    activeFrame: 0,
    doc: null,
    dirty: false,
    serial: 0,
    uid(type) { this.serial++; return `${type}-${this.serial}`; },
    blends: { 0: 'normal' },
    directions: ['forward', 'reverse', 'pingpong'],
    t: key => key,
    publishModelPixels() {},
    renderTabs() {},
    renderCanvas() {},
    renderPreview() {},
    refreshTimeline() {},
    markDirty() {},
    flushHistory() {},
    finishFloating() {},
    writable: () => true,
    ImageData: class { constructor(data) { this.data = data; } },
    document: { createElement: () => {
      const canvas = { width: 0, height: 0, pixels: null,
        getContext: () => ({ putImageData: image => { canvas.pixels = image.data; } }),
        toDataURL: () => `data:image/png;base64,${encodePng(canvas.width, canvas.height, canvas.pixels).toString('base64')}` };
      return canvas;
    } },
    confirmFlattenedSave: async () => 'ase',
    statusNote: '',
    syncButtons() {},
  });
  const setup = `${declarations}\nconst modelComposites=new WeakMap();\n` +
    `const bridge={${source.slice(strokeStart, strokeEnd)}};\n` +
    `({decodeAse,encodeAseTab,hydrateModelPixels,retainModelPixels,modelPixelTab,modelPixelCell,modelComposite,modelLayerEditable,beginStroke:bridge.beginStroke})`;
  const functions = vm.runInContext(ts.transpileModule(setup, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  context.PixelSurfaceBridge = editor.PixelSurfaceBridge;
  return { context, ...functions };
}

async function temporary(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-models-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

function unwrap(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

test('local and archived CEM models save as Blockbench project geometry with their texture', async t => {
  const root = await temporary(t);
  const modelPath = path.join(root, 'sample.jem');
  const key = 'assets/minecraft/optifine/cem/sample.jem';
  const png = encodePng(16, 16, Buffer.alloc(16 * 16 * 4, 255));
  const jem = Buffer.from(JSON.stringify({ textureSize: [16, 16], texture: 'sample.png',
    models: [{ part: 'head', boxes: [{ coordinates: [0, 0, 0, 4, 4, 4], textureOffset: [0, 0] }] }] }));
  const inputs = new Map([[key, jem], [key.replace(/\.jem$/, '.png'), png]]);
  await fs.writeFile(modelPath, jem);
  await fs.writeFile(path.join(root, 'sample.png'), png);
  const service = createModelService({ userData: path.join(root, 'profile'),
    readArchiveSource: async ref => ({ ref, keys: [...inputs.keys()], read: asset => inputs.get(asset) }) });
  const ref = { edition: 'java', sourceId: 'sample.zip', revision: 'local', distribution: 'local' };
  for (const request of [{ mode: 'file', filePath: modelPath }, { mode: 'archive-template', ref, key }]) {
    const destination = path.join(root, request.mode);
    await fs.mkdir(destination);
    const opened = unwrap(await service('open', request));
    const saved = unwrap(await service('saveAs', { ...opened, targetKind: 'project', targetPath: destination }));
    const document = JSON.parse(await fs.readFile(saved.modelPath, 'utf8'));
    assert.equal(document.elements.length, 1);
    assert.deepEqual(document.elements[0].to, [4, 4, 4]);
    const reopened = unwrap(await service('open', { mode: 'project', projectDir: destination }));
    assert.equal(reopened.ir.format, 'bbmodel');
    assert.deepEqual(reopened.ir.cubes[0].size, [4, 4, 4]);
    assert.deepEqual(Buffer.from(reopened.slotSurfaces[0].pngBytesBase64, 'base64'), png);
  }
});

test('archived player texture creation applies and saves the selected hidden skin parts', async t => {
  const root = await temporary(t);
  const key = 'assets/minecraft/textures/entity/player/wide/steve.png';
  const png = encodePng(64, 64, Buffer.alloc(64 * 64 * 4, 255));
  const service = createModelService({ userData: path.join(root, 'profile'),
    readArchiveSource: async ref => ({ ref, keys: [key], read: asset => asset === key ? png : undefined }) });
  const ref = { edition: 'java', sourceId: 'skins.zip', revision: 'local', distribution: 'local' };
  const opened = unwrap(await service('open', { mode: 'archive-template', ref, key, presetId: 'player_wide',
    hiddenSkinParts: ['hat', 'left_sleeve'] }));
  const visible = parts => Object.values(parts).filter(part => !part.visible).map(part => part.part);
  assert.deepEqual(visible(opened.entry.skinLayers.parts), ['hat', 'left_sleeve']);
  unwrap(await service('saveAs', { ...opened, targetKind: 'project', targetPath: root }));
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  assert.deepEqual(visible(reopened.entry.skinLayers.parts), ['hat', 'left_sleeve']);
});

test('standalone model project copies PNG and ASE, reopens, saves and tracks recents', async t => {
  const directory = await temporary(t);
  const source = path.join(directory, 'source');
  const destination = path.join(directory, 'destination');
  await fs.mkdir(source);
  await fs.mkdir(destination);
  const service = createModelService({ userData: path.join(directory, 'profile') });
  const preset = unwrap(await service('open', { mode: 'preset', presetId: 'player_slim' }));
  const pixel = encodePng(1, 1, Buffer.from([1, 2, 3, 255]));
  const entry = { ...preset.entry, slots: { layer0: { png: 'external.png', ase: 'external.ase' } } };
  const saved = unwrap(await service('saveAs', {
    sessionId: preset.sessionId, targetKind: 'project', targetPath: source,
    ir: preset.ir, entry, textures: { layer0: { pngBytesBase64: pixel.toString('base64'), aseBytesBase64: Buffer.from('ase-layer-source').toString('base64') } },
  }));
  assert.equal(saved.mode, 'project');
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: source, entryId: entry.id }));
  assert.equal(reopened.slotSurfaces[0].pngBytesBase64, pixel.toString('base64'));
  assert.equal((await fs.readFile(path.join(source, reopened.entry.slots.layer0.ase), 'utf8')), 'ase-layer-source');
  const updated = unwrap(await service('save', {
    sessionId: reopened.sessionId, expectedRev: reopened.rev, ir: reopened.ir, entry: { ...reopened.entry, hiddenIds: ['head'] },
  }));
  const copy = unwrap(await service('saveAs', {
    sessionId: updated.sessionId, targetKind: 'project', targetPath: destination, ir: updated.ir, entry: updated.entry,
  }));
  const manifest = await readProject(destination);
  assert.deepEqual(manifest.models[0].hiddenIds, ['head']);
  for (const key of [copy.entry.model, copy.entry.slots.layer0.png, copy.entry.slots.layer0.ase]) {
    assert.equal(path.isAbsolute(key), false);
    await fs.access(path.join(destination, key));
  }
  assert.deepEqual(unwrap(await service('listModelProjects')).recentStandalone.map(item => item.path),
    await Promise.all([destination, source].map(item => fs.realpath(item))));
});

test('resource-pack creator storage updates one variant entry and preserves unrelated fields', async t => {
  const directory = await temporary(t);
  const manifest = path.join(directory, project.manifest);
  await fs.writeFile(manifest, JSON.stringify({
    schema: 2, name: 'example', version: 'first',
    variants: { first: { unrelated: true }, second: { creator: { schema: 1, models: [{ id: 'unrelated' }] } } },
  }));
  const entry = { id: 'model-one', name: 'Model', format: 'bedrock', model: 'assets/example/geo/model.geo.json', slots: {} };
  await project.saveCreatorEntry(directory, 'first', entry);
  await project.saveCreatorEntry(directory, 'first', { ...entry, hiddenIds: ['root'] });
  assert.deepEqual(await project.readCreator(directory, 'first'), { schema: 1, models: [{ ...entry, hiddenIds: ['root'] }] });
  const updated = JSON.parse(await fs.readFile(manifest, 'utf8'));
  assert.equal(updated.variants.first.unrelated, true);
  assert.equal(updated.variants.second.creator.models[0].id, 'unrelated');
});

const javaModel = Buffer.from(JSON.stringify({ parent: 'item/generated', textures: { layer0: 'example:item/custom' } }));
const pixel = rgba => encodePng(1, 1, Buffer.from(rgba));
const texture = bytes => ({ pngBytesBase64: bytes.toString('base64') });

test('Java pack inference binds its texture, preview creates no session, and invalid saves write nothing', async t => {
  const directory = await temporary(t);
  const modelKey = 'assets/example/models/item/custom.json';
  const textureKey = 'assets/example/textures/item/custom.png';
  const originalTexture = pixel([1, 2, 3, 255]);
  const painted = pixel([4, 5, 6, 255]);
  const files = new Map([[modelKey, javaModel], [textureKey, originalTexture]]);
  const writes = [];
  const service = createModelService({
    userData: directory,
    readCreator: async () => ({ models: [] }),
    readPack: async (root, version, key) => files.get(key) ?? null,
    writePackBatch: async (root, version, { model, textures }, finish) => {
      const bytes = Buffer.from(model.text);
      files.set(model.key, bytes);
      writes.push(model.key);
      for (const { sheet, png } of textures) {
        files.set(sheet.png, png.bytes);
        writes.push(sheet.png);
      }
      writes.push('creator');
      return finish(bytes);
    },
  });
  const request = { root: directory, version: 'current', key: modelKey };
  const preview = unwrap(await service('previewPackModel', request));
  assert.equal(unwrap(await service('close', { sessionId: preview.sessionId })), false);
  const opened = unwrap(await service('open', { mode: 'pack', ...request }));
  assert.deepEqual(opened.entry.slots.layer0, { png: textureKey });
  const save = { sessionId: opened.sessionId, expectedRev: opened.rev, ir: opened.ir, entry: opened.entry };
  const refused = await service('save', { ...save, textures: { layer0: texture(painted), missing: texture(painted) } });
  assert.equal(refused.code, 'missingTexture');
  assert.deepEqual(writes, []);
  assert.equal(files.get(modelKey), javaModel);
  assert.equal(files.get(textureKey), originalTexture);
  unwrap(await service('save', { ...save, textures: { layer0: texture(painted) } }));
  assert.deepEqual(files.get(textureKey), painted);
});

test('file models preserve or create a PNG and reject an invalid batch before any write', async t => {
  const directory = await temporary(t);
  const modelPath = path.join(directory, 'custom.json');
  const texturePath = path.join(directory, 'custom.png');
  const old = pixel([1, 2, 3, 255]);
  const painted = pixel([4, 5, 6, 255]);
  await fs.writeFile(modelPath, javaModel);
  await fs.writeFile(texturePath, old);
  const service = createModelService({ userData: directory });
  const opened = unwrap(await service('open', { mode: 'file', filePath: modelPath }));
  assert.deepEqual(opened.entry.slots.layer0, { png: 'custom.png' });
  const req = { sessionId: opened.sessionId, expectedRev: opened.rev, ir: opened.ir, entry: opened.entry };
  const refused = await service('save', { ...req, textures: { layer0: texture(painted), later: { pngBytesBase64: 'invalid' } } });
  assert.equal(refused.ok, false);
  assert.deepEqual(await fs.readFile(modelPath), javaModel);
  assert.deepEqual(await fs.readFile(texturePath), old);
  const saved = unwrap(await service('save', { ...req, textures: { layer0: texture(painted) } }));
  assert.deepEqual(await fs.readFile(texturePath), painted);
  for (const format of ['java', 'bedrock', 'gecko']) {
    const session = unwrap(await service('open', { mode: 'new', format }));
    const targetPath = path.join(directory, format === 'java' ? 'java.json' : `${format}.geo.json`);
    const saveAs = { sessionId: session.sessionId, targetKind: format, targetPath, ir: session.ir, entry: session.entry, textures: { layer0: texture(painted) } };
    assert.equal((await service('saveAs', { ...saveAs, expectedRev: saved.rev })).code, 'conflict');
    await assert.rejects(fs.access(targetPath), { code: 'ENOENT' });
    const exported = unwrap(await service('saveAs', { ...saveAs, expectedRev: session.rev }));
    assert.equal(exported.entry.slots.layer0.png, `${format}.png`);
    assert.ok(exported.ir.textures.layer0.includes(format));
    assert.deepEqual(await fs.readFile(path.join(directory, exported.entry.slots.layer0.png)), painted);
    const reopened = unwrap(await service('open', { mode: 'file', filePath: targetPath, formatHint: format }));
    assert.equal(reopened.slotSurfaces[0].pngBytesBase64, painted.toString('base64'));
  }
});

test('standalone projects allocate independent model and texture paths and preserve unrelated files', async t => {
  const directory = await temporary(t);
  await fs.mkdir(path.join(directory, 'models'));
  await fs.writeFile(path.join(directory, 'models', 'model.geo.json'), 'unrelated');
  const service = createModelService({ userData: path.join(directory, 'profile') });
  const contents = [pixel([1, 0, 0, 255]), pixel([2, 0, 0, 255])];
  const entries = [];
  for (const png of contents) {
    const session = unwrap(await service('open', { mode: 'new', format: 'bedrock' }));
    entries.push(unwrap(await service('saveAs', {
      sessionId: session.sessionId, targetKind: 'project', targetPath: directory,
      entry: session.entry, ir: session.ir, textures: { layer0: texture(png) },
    })));
  }
  const manifest = await readProject(directory);
  assert.deepEqual(manifest.models.map(model => model.model), ['models/model_2.geo.json', 'models/model_3.geo.json']);
  const second = unwrap(await service('open', { mode: 'project', projectDir: directory, entryId: entries[1].entry.id }));
  assert.deepEqual(second.projectEntries.map(item => item.id), entries.map(item => item.entry.id));
  assert.notEqual(entries[0].entry.slots.layer0.png, entries[1].entry.slots.layer0.png);
  for (const [index, { entry }] of entries.entries()) {
    assert.deepEqual(await fs.readFile(path.join(directory, entry.slots.layer0.png)), contents[index]);
  }
  const first = entries[0];
  const updated = unwrap(await service('save', { ...first, expectedRev: first.rev }));
  assert.deepEqual(updated.entry, first.entry);
  assert.equal(await fs.readFile(path.join(directory, 'models/model.geo.json'), 'utf8'), 'unrelated');
});

test('standalone saves leave clean sheets untouched and roll back prior writes when the manifest write fails', async t => {
  const root = await temporary(t);
  const service = createModelService({ userData: path.join(root, 'profile') });
  const opened = unwrap(await service('open', { mode: 'new', format: 'bedrock' }));
  const original = pixel([1, 2, 3, 255]);
  const external = pixel([255, 9, 7, 255]);
  const saved = unwrap(await service('saveAs', {
    ...opened, targetKind: 'project', targetPath: root, textures: { layer0: texture(original) },
  }));
  const pngPath = path.join(root, saved.entry.slots.layer0.png);
  const rpmtexPath = path.join(root, saved.entry.slots.layer0.rpmtex);
  const rpmtexBefore = await fs.readFile(rpmtexPath);
  await fs.writeFile(pngPath, external);
  unwrap(await service('bindTexture', { sessionId: saved.sessionId, slot: 'layer0', sourceMode: 'blank' }));
  const clean = unwrap(await service('save', { ...saved, expectedRev: saved.rev }));
  assert.deepEqual(await fs.readFile(pngPath), external);
  assert.equal(clean.savedPaths.includes(pngPath), false);
  const modelBefore = await fs.readFile(clean.modelPath);
  const manifestPath = path.join(clean.projectRoot, 'model.project.json');
  const manifestBefore = await fs.readFile(manifestPath);
  const entry = { ...clean.entry, slots: { ...clean.entry.slots, detail: { png: 'detail.png' } } };
  const ir = { ...clean.ir, uvSize: [8, 8] };
  const rename = fs.rename;
  let atCommit;
  t.mock.method(fs, 'rename', async (source, target) => {
    if (target === manifestPath && !atCommit) {
      atCommit = await Promise.all([pngPath, rpmtexPath, clean.modelPath, manifestPath].map(file => fs.readFile(file)));
      throw new Error('manifest write interrupted');
    }
    return rename(source, target);
  });
  const request = { ...clean, entry, ir, expectedRev: clean.rev, textures: { layer0: texture(original), detail: texture(original) } };
  assert.equal((await service('save', request)).ok, false);
  assert.deepEqual(atCommit, [external, rpmtexBefore, modelBefore, manifestBefore]);
  assert.deepEqual(await fs.readFile(pngPath), external);
  assert.deepEqual(await fs.readFile(clean.modelPath), modelBefore);
  assert.deepEqual(await fs.readFile(manifestPath), manifestBefore);
  assert.deepEqual((await fs.readdir(path.dirname(pngPath))).sort(), [path.basename(pngPath), path.basename(rpmtexPath)].sort());
  const updated = unwrap(await service('save', request));
  assert.notEqual(updated.entry.model, clean.entry.model);
  assert.notEqual(updated.entry.slots.layer0.png, clean.entry.slots.layer0.png);
  assert.equal(updated.entry.slots.detail.png.endsWith('.png'), true);
  assert.deepEqual(await fs.readFile(clean.modelPath), modelBefore);
  assert.deepEqual(await fs.readFile(pngPath), external);
  assert.deepEqual(await fs.readFile(rpmtexPath), rpmtexBefore);
});

test('archive templates use rounded pixel UV dimensions and reopen with stable layered slot IDs', async t => {
  const root = await temporary(t);
  const key = 'assets/demo/blockstates/test.json';
  const model = 'assets/demo/models/block/test.json';
  const item = 'assets/demo/models/item/test.json';
  const image = 'assets/demo/textures/block/test.png';
  const ref = { edition: 'java', sourceId: 'example.jar', gameVersion: '1.21.1', channel: 'local', distribution: 'local',
    revision: 'archive-revision', digest: null };
  const inputs = new Map([
    ['assets/demo/lang/zh_cn.json', Buffer.from('{"block.demo.test":"测试方块","item.demo.test":"测试物品"}')],
    [key, Buffer.from(JSON.stringify({ variants: { 'lit=true': { model: 'demo:block/test' } } }))],
    [model, Buffer.from(JSON.stringify({ textures: { base: 'demo:block/test' },
      elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { north: { texture: '#base', uv: [0, 0, 8, 8] } } }] }))],
    [item, Buffer.from(JSON.stringify({ parent: 'minecraft:item/generated', textures: { layer0: 'demo:block/test' } }))],
    [image, encodePng(3, 5, Buffer.alloc(3 * 5 * 4, 255))],
  ]);
  const service = createModelService({ userData: path.join(root, 'profile'),
    readArchiveSource: async selection => ({ keys: [...inputs.keys()], read: async key => inputs.get(key), ref: selection, name: 'example' }) });
  const templates = unwrap(await service('listArchiveTemplates', { ref }));
  for (const [resourceKey, kind] of [[key, 'block'], [model, 'block'], [item, 'item']]) {
    const template = templates.find(template => template.key === resourceKey && template.kind === kind);
    assert.equal(template.zhHans, kind === 'block' ? '测试方块' : '测试物品');
    assert.equal(template.translationKey, `${kind}.demo.test`);
  }
  const itemPreview = unwrap(await service('previewArchiveTemplate', { ref, key: item, scale: 2 }));
  assert.ok(itemPreview.ir.cubes.length);
  assert.deepEqual(itemPreview.slotSurfaces.map(({ width, height }) => [width, height]), [[6, 10]]);
  const opened = unwrap(await service('open', { mode: 'archive-template', ref, key, blockState: { lit: 'true' }, scale: 0.5 }));
  const [slot] = opened.slotSurfaces;
  assert.deepEqual([slot.width, slot.height], [2, 3]);
  const uv = Object.values(opened.ir.cubes[0].uv.faces)[0];
  assert.deepEqual(uv.uv, [0, 0, 1, 1.5]);
  assert.equal(uv.slot, slot.slot);
  const base = { id: 'base', name: '底色', opacity: 1, visible: true, locked: false, parentId: null, kind: 'layer', blend: 'normal' };
  const snapshot = { doc: { width: 2, height: 3,
    layers: [base, { ...base, id: 'highlight', name: '高光', opacity: 0.5 }],
    frames: [{ id: 'frame', durationMs: 90 }], tags: [], buffers: [], cels: [] } };
  const notes = 'model.notes.json';
  await fs.writeFile(path.join(root, notes), JSON.stringify({ notes: [], markers: [] }));
  const saved = unwrap(await service('saveAs', { ...opened, targetKind: 'project', targetPath: root,
    entry: { ...opened.entry, notes },
    textures: { [slot.slot]: { pngBytesBase64: slot.pngBytesBase64, rpmtex: snapshot } } }));
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  assert.equal((await readProject(root)).schema, 2);
  assert.deepEqual(reopened.entry.base.state, { lit: 'true' });
  assert.equal(reopened.entry.notes, notes);
  assert.equal(reopened.entry.sourceLock.revision, ref.revision);
  assert.equal(reopened.entry.sourceLock.sourceId, 'example.jar');
  assert.ok(saved.entry.slots[slot.slot].rpmtex.endsWith('.rpmtex'));
  assert.equal(Object.values(reopened.ir.cubes[0].uv.faces)[0].slot, slot.slot);
  assert.deepEqual(Object.values(reopened.ir.cubes[0].uv.faces)[0].uv, uv.uv);
  assert.deepEqual(reopened.slotSurfaces[0].rpmtex.doc.layers.map(layer => layer.id), ['base', 'highlight']);
});

test('Java blockstate UV lock compensates asymmetric and mirrored faces and preserves the result on reopen', async t => {
  const root = await temporary(t);
  const key = 'assets/demo/blockstates/test.json';
  const model = 'assets/demo/models/block/test.json';
  const image = 'assets/demo/textures/block/test.png';
  const ref = { edition: 'java', sourceId: 'example.jar', gameVersion: '1.21.1', channel: 'local', distribution: 'local',
    revision: 'archive-revision', digest: null };
  const inputs = new Map([
    [key, Buffer.from(JSON.stringify({ variants: {
      'facing=side': { model: 'demo:block/test', y: 90, uvlock: true },
      'facing=down': { model: 'demo:block/test', x: 90, y: 90, uvlock: true },
      'facing=other': { model: 'demo:block/test', y: 45, uvlock: true },
    } }))],
    [model, Buffer.from(JSON.stringify({ textures: { base: 'demo:block/test' },
      elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: {
        up: { texture: '#base', uv: [2, 3, 8, 11], rotation: 90 },
        north: { texture: '#base', uv: [8, 3, 2, 11] },
      } }] }))],
    [image, encodePng(16, 16, Buffer.alloc(16 * 16 * 4, 255))],
  ]);
  const service = createModelService({ userData: path.join(root, 'profile'),
    readArchiveSource: async selection => ({ keys: [...inputs.keys()], read: async key => inputs.get(key), ref: selection }) });
  const open = async facing => unwrap(await service('open', { mode: 'archive-template', ref, key, blockState: { facing } }));
  const side = await open('side');
  const up = side.ir.cubes[0].uv.faces.up;
  assert.deepEqual(up.uv, [5, 2, 13, 8]);
  assert.equal(up.rotation, 180);
  assert.deepEqual(side.ir.cubes[0].uv.faces.north.uv, [8, 3, 2, 11]);
  const down = await open('down');
  const north = down.ir.cubes[0].uv.faces.north;
  assert.deepEqual(north.uv, [13, 2, 5, 8]);
  assert.equal(north.rotation, 270);
  const saved = unwrap(await service('saveAs', { ...down, targetKind: 'project', targetPath: root }));
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root, entryId: saved.entry.id }));
  assert.deepEqual(reopened.ir.cubes[0].uv.faces.north, north);
  const unsupported = await open('other');
  assert.ok(unsupported.diagnostics.some(item => item.code === 'blockstateUvLockPreview'));
  assert.equal((await service('saveAs', { ...unsupported, targetKind: 'project', targetPath: root })).code, 'blockstateUvLockPreview');
});

test('Java archive geometry converts at 1× and missing declared RPMTEX blocks overwrite', async t => {
  const root = await temporary(t);
  const key = 'assets/demo/models/block/test.json';
  const image = 'assets/demo/textures/block/test.png';
  const ref = { edition: 'java', sourceId: 'example.jar', gameVersion: '1.21.1', channel: 'local', distribution: 'local',
    revision: 'archive-revision', digest: null };
  const inputs = new Map([
    [key, Buffer.from(JSON.stringify({ textures: { base: 'demo:block/test' },
      elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { north: { texture: '#base', uv: [0, 0, 8, 8] } } }] }))],
    [image, encodePng(3, 5, Buffer.alloc(3 * 5 * 4, 255))],
  ]);
  const service = createModelService({ userData: path.join(root, 'profile'),
    readArchiveSource: async selection => ({ keys: [...inputs.keys()], read: async key => inputs.get(key), ref: selection }) });
  const opened = unwrap(await service('open', { mode: 'archive-template', ref, key, scale: 1 }));
  const saved = unwrap(await service('saveAs', { ...opened, targetKind: 'project', targetPath: root }));
  const slot = Object.keys(saved.entry.slots)[0];
  assert.equal(saved.ir.format, 'bbmodel');
  assert.equal(Object.values(saved.ir.cubes[0].uv.faces)[0].slot, slot);
  await fs.unlink(path.join(root, saved.entry.slots[slot].rpmtex));
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  assert.equal(reopened.slotSurfaces[0].rpmtexMissing, true);
  assert.equal(reopened.slotSurfaces[0].rpmtex, undefined);
  assert.ok(reopened.diagnostics.some(item => item.code === 'missingSlotProject' && item.vars.slot === slot));
  const rejected = await service('save', { ...reopened, textures: { [slot]: { pngBytesBase64: reopened.slotSurfaces[0].pngBytesBase64 } } });
  assert.equal(rejected.code, 'missingSlotProject');
});

test('standalone notes persist by session without invalidating the geometry revision', async t => {
  const root = await temporary(t);
  const service = createModelService({ userData: path.join(root, 'profile'),
    applyProjectNotesChange(snapshot, change, acceptTarget) {
      assert.ok(acceptTarget(change.target));
      const time = new Date().toISOString();
      return { ...snapshot, notes: [...snapshot.notes, { id: 'note', body: change.body,
        targets: [change.target], createdAt: time, updatedAt: time }] };
    } });
  const opened = unwrap(await service('open', { mode: 'new', format: 'bbmodel' }));
  const saved = unwrap(await service('saveAs', { ...opened, targetKind: 'project', targetPath: root }));
  const id = saved.entry.id;
  const target = { projectId: id, variantId: id, resourceKey: id, sourceRevision: 'workspace' };
  const change = { kind: 'saveNote', body: 'first', target };
  const notes = unwrap(await service('changeModelNotes', { sessionId: saved.sessionId, change }));
  assert.deepEqual(notes.notes[0].targets, [target]);
  const updated = unwrap(await service('save', { ...saved, expectedRev: saved.rev }));
  assert.match(updated.entry.notes, /^\.rpm-projects\/notes\/.+\.json$/);
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  assert.deepEqual(unwrap(await service('readModelNotes', { sessionId: reopened.sessionId })), notes);
});

test('resource pack presets reject geometry edits and save blank textures in the pack', async t => {
  const root = await temporary(t);
  const version = '1.21.3';
  await project.create({ root, version, name: 'Model pack' });
  const key = 'assets/minecraft/textures/entity/chest/normal.png';
  const original = pixel([1, 2, 3, 255]);
  await project.saveTexture(root, key, original, version);
  const service = createModelService({
    userData: root, readCreator: project.readCreator, writePackBatch: project.writeCreatorModelBatch,
    readPack: async (root, version, key) => {
      try { return await fs.readFile(await project.locateResource(root, version, key)); }
      catch (error) { if (error.messageKey === 'project.error.missingResource') return null; throw error; }
    },
  });
  const opened = unwrap(await service('open', { mode: 'pack', root, version, key, presetId: 'chest', source: 'pack' }));
  assert.equal(opened.source, 'pack');
  const edited = structuredClone(opened.ir);
  edited.bones[0].pivot[0]++;
  const manifestBefore = await fs.readFile(path.join(root, project.manifest));
  const rejected = await service('save', { ...opened, ir: edited });
  assert.equal(rejected.code, 'SAVE_AS_REQUIRED');
  assert.equal(rejected.messageKey, 'model.error.saveAsRequired');
  assert.deepEqual(await fs.readFile(path.join(root, project.manifest)), manifestBefore);
  const binding = unwrap(await service('bindTexture', { sessionId: opened.sessionId, slot: 'detail', sourceMode: 'blank' }));
  assert.match(binding.sheet.png, /^assets\/minecraft\/textures\/entity\/.+\.png$/);
  const entry = { ...opened.entry, slots: { ...opened.entry.slots, detail: binding.sheet } };
  const request = { ...opened, entry, expectedRev: opened.rev, textures: { detail: binding } };
  const canonical = await fs.realpath(root);
  const rename = fs.rename;
  let injected = false;
  t.mock.method(fs, 'rename', async (source, target) => {
    if (target === path.join(canonical, project.manifest) && !injected) {
      injected = true;
      throw new Error('resource pack manifest write interrupted');
    }
    return rename(source, target);
  });
  assert.equal((await service('save', request)).ok, false);
  assert.equal(injected, true);
  assert.deepEqual(await fs.readFile(path.join(root, project.manifest)), manifestBefore);
  await assert.rejects(project.locateResource(root, version, binding.sheet.png), { messageKey: 'project.error.missingResource' });
  unwrap(await service('save', request));
  assert.deepEqual(await fs.readFile(await project.locateResource(root, version, key)), original);
  const reopen = unwrap(await service('open', { mode: 'pack', root, version, key, presetId: 'chest' }));
  assert.equal(reopen.slotSurfaces.find(item => item.slot === 'detail').pngBytesBase64, binding.pngBytesBase64);
});

test('a Bedrock block definition can save its preview as native geometry', async t => {
  const root = await temporary(t);
  const blockPath = path.join(root, 'blocks', 'panel.json');
  const geometryPath = path.join(root, 'models', 'panel.geo.json');
  await fs.mkdir(path.dirname(blockPath));
  await fs.mkdir(path.dirname(geometryPath));
  await fs.writeFile(blockPath, JSON.stringify({ 'minecraft:block': {
    components: { 'minecraft:geometry': 'geometry.panel' },
  } }));
  await fs.writeFile(geometryPath, JSON.stringify({ format_version: '1.12.0', 'minecraft:geometry': [{
    description: { identifier: 'geometry.panel', texture_width: 16, texture_height: 16 },
    bones: [{ name: 'body', pivot: [0, 0, 0], cubes: [{ origin: [1, 2, 3], size: [4, 5, 6], uv: [0, 0] }] }],
  }] }));
  const targetPath = path.join(root, 'panel-copy.geo.json');
  const service = createModelService({ userData: root, pickSave: async () => targetPath });
  const opened = unwrap(await service('open', { mode: 'file', filePath: blockPath }));
  assert.equal(opened.ir.cubes.length, 1);
  unwrap(await service('saveAs', { ...opened, targetKind: opened.entry.format }));
  const reopened = unwrap(await service('open', { mode: 'file', filePath: targetPath }));
  assert.equal(reopened.ir.geometryId, 'geometry.panel');
  assert.deepEqual(reopened.ir.cubes.map(cube => [cube.origin, cube.size]), opened.ir.cubes.map(cube => [cube.origin, cube.size]));
});

test('Java composite item archive previews and saves all supported children with shared texture slots', async t => {
  const root = await temporary(t);
  const file = path.join(root, 'composite.jar');
  const zip = new Zip();
  const key = 'assets/demo/items/composite.json';
  const add = (key, data) => zip.addFile(key, Buffer.from(JSON.stringify(data)));
  const single = 'assets/demo/items/single.json';
  add(single, { model: { type: 'minecraft:model', model: 'demo:item/right' } });
  add(key, { model: { type: 'minecraft:composite', models: [
    { type: 'minecraft:model', model: 'demo:item/left' },
    { type: 'minecraft:composite', models: [{ type: 'minecraft:model', model: 'demo:item/right' }, { type: 'minecraft:condition' }] },
  ] } });
  for (const [name, offset, slot] of [['left', 0, 'base'], ['right', 8, 'other']]) {
    add(`assets/demo/models/item/${name}.json`, { textures: { [slot]: 'demo:item/shared' },
      elements: [{ from: [offset, 0, 0], to: [offset + 8, 8, 8], faces: { north: { texture: `#${slot}` } } }] });
  }
  zip.addFile('assets/demo/textures/item/shared.png', encodePng(2, 2, Buffer.alloc(16, 255)));
  zip.writeZip(file);
  const reader = await archiveSource(file);
  const ref = reader.ref;
  const service = createModelService({ userData: path.join(root, 'profile'), readArchiveSource: async () => reader });
  const standard = unwrap(await service('previewArchiveTemplate', { ref, key: single }));
  assert.deepEqual(standard.ir.cubes.map(cube => cube.origin[0]), [8]);
  assert.equal(standard.slotSurfaces[0].slot, 'other');
  const preview = unwrap(await service('previewArchiveTemplate', { ref, key }));
  assert.deepEqual(preview.ir.cubes.map(cube => cube.origin[0]), [0, 8]);
  assert.equal(preview.slotSurfaces.length, 1);
  assert.equal(new Set(preview.ir.cubes.map(cube => cube.uv.faces.north.slot)).size, 1);
  assert.equal(preview.diagnostics.find(item => item.code === 'unsupportedJavaItemModel').vars.type, 'minecraft:condition');
  const opened = unwrap(await service('open', { mode: 'archive-template', ref, key }));
  unwrap(await service('saveAs', { ...opened, targetKind: 'project', targetPath: root }));
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  assert.deepEqual(reopened.ir.cubes.map(cube => cube.origin[0]), [0, 8]);
  assert.equal(reopened.slotSurfaces.length, 1);
  assert.equal(reopened.entry.sourceLock.digest, ref.digest);
});

test('Bedrock archive indexes block and item atlas templates and previews the chosen aliases', async t => {
  const root = await temporary(t);
  const image = encodePng(4, 8, Buffer.alloc(4 * 8 * 4, 255));
  const inputs = new Map([
    ['texts/zh_CN.lang', Buffer.from('tile.panel.name=面板\nitem.badge.name=徽章\n')],
    ['blocks.json', Buffer.from('{ // Blocks\n "panel": { "textures": "panel" }, }')],
    ['textures/terrain_texture.json', Buffer.from('/* Terrain */ {"texture_data":{"panel":{"textures":"textures/blocks/panel"}}}')],
    ['textures/item_texture.json', Buffer.from('{ // Items\n "ignored":"https://example.test/*literal*/","texture_data":{"badge":{"textures":"textures/items/badge"}}}')],
    ['textures/blocks/panel.png', image],
    ['textures/items/badge.png', image],
  ]);
  const zip = new Zip();
  for (const [key, bytes] of inputs) zip.addFile(key, bytes);
  const file = path.join(root, 'bedrock.mcpack');
  zip.writeZip(file);
  const reader = await archiveSource(file, { edition: 'bedrock', gameVersion: '1.21.60' });
  const ref = reader.ref;
  const service = createModelService({ userData: root, readArchiveSource: async () => reader });
  const templates = unwrap(await service('listArchiveTemplates', { ref }));
  for (const [kind, alias] of [['block', 'panel'], ['item', 'badge']]) {
    const row = templates.find(template => template.kind === kind && template.archiveVariant === alias);
    assert.ok(row);
    assert.equal(row.zhHans, alias === 'panel' ? '面板' : '徽章');
    const preview = unwrap(await service('previewArchiveTemplate', { ref, key: row.key, archiveVariant: alias, scale: 2 }));
    assert.ok(preview.ir.cubes.length);
    assert.ok(preview.slotSurfaces.length);
    for (const { width, height } of preview.slotSurfaces) assert.deepEqual([width, height], [8, 16]);
  }
  zip.updateFile('blocks.json', Buffer.from('{ /* unfinished'));
  const broken = path.join(root, 'broken.mcpack');
  zip.writeZip(broken);
  const brokenReader = await archiveSource(broken, { edition: 'bedrock', gameVersion: '1.21.60' });
  const isolated = createModelService({ userData: root, readArchiveSource: async () => brokenReader });
  const listed = unwrap(await isolated('listArchiveTemplates', { ref: brokenReader.ref }));
  assert.ok(listed.some(row => row.kind === 'item' && row.archiveVariant === 'badge'));
  const invalid = unwrap(await isolated('previewArchiveTemplate', { ref: brokenReader.ref, key: 'blocks.json', archiveVariant: 'panel' }));
  assert.equal(invalid.diagnostics.find(item => item.code === 'invalidJson').vars.key, 'blocks.json');
});

test('single Bedrock file saves repeatedly and reopens all explicitly bound sibling textures', async t => {
  const root = await temporary(t);
  const service = createModelService({ userData: root });
  const opened = unwrap(await service('open', { mode: 'new', format: 'bedrock' }));
  const targetPath = path.join(root, 'creature.geo.json');
  const saved = unwrap(await service('saveAs', { ...opened, targetKind: 'bedrock', targetPath }));
  const slots = {};
  const textures = {};
  for (const slot of ['layer0', 'detail']) {
    const binding = unwrap(await service('bindTexture', { sessionId: saved.sessionId, slot, sourceMode: 'blank', width: 2, height: 2 }));
    slots[slot] = binding.sheet;
    textures[slot] = binding;
  }
  const written = unwrap(await service('save', { ...saved, entry: { ...saved.entry, slots }, textures }));
  assert.deepEqual(written.entry.slots, { layer0: { png: 'creature.png' }, detail: { png: 'creature_detail.png' } });
  textures.detail = texture(pixel([40, 50, 60, 255]));
  const rewritten = unwrap(await service('save', { ...written, expectedRev: written.rev, textures: { detail: textures.detail } }));
  assert.deepEqual(rewritten.entry.slots, written.entry.slots);
  const reopened = unwrap(await service('open', { mode: 'file', filePath: targetPath }));
  assert.deepEqual(reopened.entry.slots, written.entry.slots);
  for (const surface of reopened.slotSurfaces) assert.equal(surface.pngBytesBase64, textures[surface.slot].pngBytesBase64);
});

test('blank preset layer0 remains pickable for painting while transparent extrusion edges are skipped', async t => {
  const directory = await temporary(t);
  const service = createModelService({ userData: directory });
  const preset = unwrap(await service('open', { mode: 'preset', presetId: 'player_slim' }));
  const { textureKey, pngBytesBase64 } = preset.slotSurfaces[0];
  assert.equal(preset.entry.slots.layer0.png, textureKey);
  const { width, height, data } = decodePng(Buffer.from(pngBytesBase64, 'base64'));
  const { ModelMath: math } = runtime();
  const triangles = math.geometry(preset.ir, new Set());
  const frame = math.cameraFrame({ kind: 'ortho', axis: 'south', target: [0, 12, 0], span: 40 }, 400, 300);
  const ray = frame.ray(200, 150);
  const surface = () => ({ width, height, data });
  assert.equal(math.pick(preset.ir, triangles, ray, surface), null);
  assert.equal(math.pick(preset.ir, triangles, ray, surface, true).slot, 'layer0');
  const ir = box();
  ir.cubes[0].generatedExtrusion = true;
  const edge = math.cameraFrame({ kind: 'ortho', axis: 'east', target: [8, 8, 8], span: 20 }, 400, 300);
  assert.equal(math.pick(ir, math.geometry(ir, new Set()), edge.ray(200, 150), surface, true), null);
});

function box() {
  const ir = emptyModel('java', 'box');
  ir.cubes = [{
    id: 'cube', name: 'Cube', bone: null, origin: [0, 0, 0], size: [16, 16, 16], pivot: [8, 8, 8],
    rotation: [0, 0, 0], inflate: 0, mirror: false,
    uv: { kind: 'faces', faces: Object.fromEntries(['north', 'south', 'east', 'west', 'up', 'down'].map(face =>
      [face, { slot: face, uv: [0, 0, 16, 16] }])) },
  }];
  return ir;
}

test('overlay alignment, missing bones, picking, visibility and pixel slots are independent', () => {
  const { ModelMath: math, ModelRuntime: overlays, CreatorCore: core } = runtime();
  const ir = box();
  ir.bones.push({ id: 'hand', name: 'Hand', parent: null, pivot: [8, 8, 8], rotation: [0, 0, 0] });
  const geometry = box();
  geometry.cubes[0].origin = [-8, -8, -8];
  geometry.cubes[0].pivot = [0, 0, 0];
  const instance = {
    instanceId: 'shield', definitionRevision: 1, geometry, visible: true, slotBindings: { shield: 'overlay-shield' },
    definition: { id: 'shield', geometryRef: 'shield', inflate: 0, drawOrder: 10, textureSlots: ['shield'],
      material: { mode: 'cutout' }, bindings: [{ partBone: '$root', hostBone: 'hand', localTransform: {} }] },
  };
  const scene = overlays.composeOverlays(ir, [instance]);
  assert.equal(scene.pending.length, 0);
  assert.deepEqual(Array.from(scene.ir.cubes[1].origin), [0, 0, 0]);
  const ray = { origin: [8, 8, 30], direction: [0, 0, -1] };
  const pick = (model, slot) => math.pick(model, math.geometry(model, new Set()), ray, () => null, false, true, slot);
  assert.equal(pick(scene.ir).instanceId, 'shield');
  assert.equal(pick(scene.ir, 'south').cubeId, 'cube');
  const entry = { id: 'test', name: 'Box', format: 'java', slots: {}, overlays: [instance] };
  const { docId } = core.registerDocument({ title: 'Box', mode: 'file', ir, entry });
  for (const slot of ['south', 'overlay-shield']) core.bindSlotSurface(docId, slot, {
    textureKey: slot, width: 16, height: 16, data: new Uint8ClampedArray(1024),
  });
  core.setOverlays(docId, [{ ...instance, visible: false }]);
  const hidden = overlays.composeOverlays(ir, core.getDocument(docId).entry.overlays);
  assert.equal(pick(hidden.ir).cubeId, 'cube');
  const stroke = core.beginTextureStroke({ docId, slot: 'overlay-shield', tool: 'pencil', rgba: [10, 20, 30, 255], size: 1 });
  stroke.dab(0, 0);
  stroke.commit();
  assert.equal(core.getSlotSurface(docId, 'overlay-shield').data[0], 10);
  assert.equal(core.getSlotSurface(docId, 'south').data[0], 0);
  const missing = overlays.composeOverlays({ ...ir, bones: [] }, [instance]);
  assert.equal(missing.pending[0].bone, 'hand');
  assert.equal(missing.ir.cubes.length, 1);
});

test('an explicitly unmatched overlay child does not inherit a matched parent binding', () => {
  const { ModelRuntime: overlays } = runtime();
  const base = box();
  const parent = { id: 'root', name: 'Root', parent: null, pivot: [0, 0, 0], rotation: [0, 0, 0] };
  base.bones = [parent];
  const geometry = box();
  geometry.bones = [parent, { ...parent, id: 'child', name: 'Child', parent: parent.id }];
  geometry.cubes[0].bone = 'child';
  const instance = {
    instanceId: 'part', definitionRevision: 1, geometry, visible: true, slotBindings: { layer0: 'part' },
    definition: { id: 'part', geometryRef: 'part', inflate: 0, drawOrder: 10, textureSlots: ['layer0'],
      material: { mode: 'cutout' }, bindings: [{ partBone: '$same', hostBone: '$same', localTransform: {} }] },
  };
  const scene = overlays.composeOverlays(base, [instance]);
  assert.deepEqual(Array.from(scene.pending, item => item.bone), ['Child']);
  assert.ok(!scene.ir.cubes.some(cube => cube.overlayInstanceId === 'part'));
});

test('one overlay undo removes its instance, newly bound pixel surface and saved slot', () => {
  const { ModelRuntime: overlays, CreatorCore: core } = runtime();
  const ir = box();
  const doc = core.registerDocument({ title: 'Box', mode: 'file', ir,
    entry: { id: ir.id, name: ir.name, format: 'java', slots: {} } });
  const slot = 'shield';
  const instance = { instanceId: 'shield', definitionRevision: 1, visible: true, slotBindings: { shield: slot } };
  const sheet = { png: 'textures/shield.png' };
  const surface = { textureKey: 'model://box/shield', width: 1, height: 1, data: new Uint8ClampedArray(4) };
  overlays.attachOverlay(doc.docId, instance, [{ slot, sheet, surface }]);
  assert.equal(core.getDocument(doc.docId).entry.overlays[0].instanceId, 'shield');
  assert.equal(core.getDocument(doc.docId).entry.slots.shield.png, sheet.png);
  assert.equal(core.undoModel(doc.docId), true);
  assert.equal(core.getDocument(doc.docId).entry.overlays?.length ?? 0, 0);
  assert.equal(core.getDocument(doc.docId).entry.slots.shield, undefined);
  assert.equal(core.getSlotSurface(doc.docId, slot), null);
  assert.equal(core.redoModel(doc.docId), true);
  assert.equal(core.getDocument(doc.docId).entry.overlays[0].instanceId, 'shield');
  assert.equal(core.getSlotSurface(doc.docId, slot).textureKey, surface.textureKey);
});

test('player armor fits the real wide preset and an equipment slot selects the correct subparts', () => {
  const { ModelRuntime: overlays } = runtime();
  const { definitions, revision } = require('../models/overlay-presets.json');
  const player = loadPreset('player_wide');
  for (const [id, equipmentSlot, expected] of [
    ['armor_outer', 'chest', ['body', 'right_arm', 'left_arm']],
    ['armor_outer', 'head', ['head', 'hat']],
    ['armor_outer', 'feet', ['right_leg', 'left_leg']],
    ['armor_inner', 'legs', ['body', 'right_leg', 'left_leg']],
    ['armor_outer', 'legs', []],
  ]) {
    const instance = { instanceId: id, definitionRevision: revision, geometry: loadPreset(id), visible: true,
      definition: definitions.find(definition => definition.id === id), slotBindings: { armor: 'armor' },
      state: { equipmentSlot } };
    const scene = overlays.composeOverlays(player, [instance]);
    const parts = scene.ir.cubes.filter(cube => cube.overlayInstanceId === id);
    assert.deepEqual(Array.from(parts, part => part.name).sort(), [...expected].sort());
    assert.equal(scene.pending.length, 0);
    for (const part of parts) {
      const host = player.cubes.find(cube => cube.name === part.name);
      assert.ok(part.origin.every((value, axis) => Math.abs(value - host.origin[axis]) < 1e-9));
      assert.deepEqual(Array.from(part.pivot), host.pivot);
    }
  }
});

test('real donkey side chests keep independent pivots, UVs, gizmo selection and export visibility', async () => {
  const { ModelRuntime: overlays } = runtime();
  const { definitions, revision } = require('../models/overlay-presets.json');
  const donkey = loadPreset('cubebricks_java_donkey');
  const instances = ['left', 'right'].map(side => ({
    instanceId: side, definitionRevision: revision, visible: true, state: { chested: true },
    definition: definitions.find(definition => definition.id === `chest_${side}`), slotBindings: { layer0: side },
  }));
  const attached = overlays.composeOverlays(donkey, instances);
  assert.equal(attached.pending.length, 0);
  for (const [side, x] of [['left', -5.22], ['right', 5.22]]) {
    const original = donkey.cubes.find(cube => cube.name === `${side}_chest`);
    const cube = attached.ir.cubes.find(cube => cube.overlayInstanceId === side);
    assert.ok(cube);
    assert.equal(cube.pivot[0], x);
    assert.deepEqual(Array.from(cube.origin), original.origin);
    assert.deepEqual(Array.from(cube.uv.faces.south.uv), original.uv.faces.south.uv);
    assert.equal(cube.uv.faces.south.slot, side);
    assert.ok(!attached.ir.cubes.some(part => part.id === original.id));
  }
  const leftDisabled = { ...instances[0], state: { chested: false } };
  const switched = overlays.composeOverlays(donkey, [leftDisabled, instances[1]]);
  assert.deepEqual(Array.from(switched.ir.cubes.filter(cube => cube.overlayInstanceId), cube => cube.overlayInstanceId), ['right']);
  const withoutLeft = { ...donkey, bones: donkey.bones.filter(bone => bone.name !== 'left_chest') };
  assert.equal(overlays.composeOverlays(withoutLeft, [instances[0]]).pending[0].bone, 'left_chest');
  const wool = { ...instances[0], definition: definitions.find(definition => definition.id === 'sheep_wool') };
  assert.equal(overlays.overlayMatches({ ...wool, state: { sheared: false } }), true);
  assert.equal(overlays.overlayMatches({ ...wool, state: { sheared: true } }), false);

  const source = fsSync.readFileSync(path.join(rootDirectory, 'ui/creator-workspace.ts'), 'utf8');
  const declarations = [
    source.slice(source.indexOf('    function gizmoSelection('), source.indexOf('    function syncStatusBar(')),
    source.slice(source.indexOf('    function appendOverlaysCard('), source.indexOf('    function renderModelPanel(')),
  ].join('\n');
  const makeNode = () => ({
    children: [], append(...children) { this.children.push(...children); }, setAttribute() {},
  });
  const panel = makeNode();
  const meta = { selectedId: donkey.cubes[0].id };
  const targets = [];
  const doc = { docId: 'donkey', title: 'Donkey', ir: donkey, entry: { slots: {},
    overlays: [{ ...instances[0], visible: false }, instances[1]] } };
  let exported;
  const render = vm.runInNewContext(`${ts.transpileModule(declarations, {}).outputText}\nappendOverlaysCard`, {
    document: { createElement: makeNode }, Option: class {},
    overlayCatalog: { ok: true, value: { definitions } }, ModelRuntime: overlays,
    getMeta: () => meta, renderModelPanel() {}, gizmoTool: 'move',
    viewsForDoc: () => [{
      interactionMode: 'edit', viewport: { setGizmoMode: (mode, id) => targets.push([mode, id]) },
    }],
    window: {
      i18n: { t: key => key },
      workbench: { models: { saveAs: request => { exported = request; return { ok: true }; } } },
    },
    crypto: { randomUUID: () => 'donkey-export' },
    prepareModelTextures: async () => ({ textures: {} }),
  });
  render(panel, doc);
  const nodes = node => [node, ...(node.children ?? []).flatMap(nodes)];
  nodes(panel).find(node => node.textContent === 'chest_right').onclick();
  assert.equal(meta.selectedId, 'right:');
  assert.deepEqual(targets, [['move', null]]);
  nodes(panel).find(node => node.textContent === 'creator.overlay.exportMerged').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(exported?.targetKind, 'bbmodel');
  assert.deepEqual(Array.from(exported.ir.cubes.filter(cube => cube.overlayInstanceId), cube => cube.overlayInstanceId), ['right']);
  const originalLeft = donkey.cubes.find(cube => cube.name === 'left_chest');
  assert.ok(exported.ir.cubes.some(cube => cube.id === originalLeft.id));

  const visiblePanel = makeNode();
  exported = undefined;
  render(visiblePanel, { ...doc, entry: { ...doc.entry, overlays: instances } });
  nodes(visiblePanel).find(node => node.textContent === 'creator.overlay.exportMerged').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(exported?.targetKind, 'bbmodel');
  assert.deepEqual(Array.from(exported.ir.cubes.filter(cube => cube.overlayInstanceId), cube => cube.overlayInstanceId).sort(),
    ['left', 'right']);
  assert.ok(!exported.ir.cubes.some(cube => cube.id === originalLeft.id));
});

test('unknown overlay definitions and revisions survive project reopen and save with paintable missing slots', async t => {
  const root = await temporary(t);
  const service = createModelService({ userData: root });
  const { definitions } = require('../models/overlay-presets.json');
  const future = {
    instanceId: 'future', definitionRevision: 5, definition: { id: 'coming_later', futureField: { keep: true } },
    visible: true, slotBindings: { eyes: 'future-eyes' },
  };
  const changed = {
    instanceId: 'old', definitionRevision: 5, definition: definitions.find(item => item.id === 'emissive_eyes'),
    visible: true, slotBindings: { eyes: 'old-eyes' },
  };
  await fs.writeFile(path.join(root, 'model.json'), JSON.stringify({
    parent: 'minecraft:block/cube_all', textures: { all: 'minecraft:block/stone' },
  }));
  await fs.writeFile(path.join(root, 'model.project.json'), JSON.stringify({
    schema: 1, kind: 'model-project', name: 'Future', updatedAt: new Date().toISOString(),
    models: [{ id: 'future', name: 'Future', model: 'model.json', format: 'java', slots: {}, overlays: [future, changed] }],
  }));
  const opened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  assert.deepEqual(opened.entry.base, { id: 'future' });
  assert.equal(opened.ir.cubes.length, 1);
  assert.deepEqual(opened.diagnostics.filter(item => item.code === 'unresolvedOverlay').map(item => item.vars.instanceId), ['future', 'old']);
  assert.deepEqual(opened.diagnostics.filter(item => item.code === 'missingOverlayTexture').map(item => item.vars.slot), ['future-eyes', 'old-eyes']);
  assert.equal(decodePng(Buffer.from(opened.slotSurfaces.find(slot => slot.slot === 'future-eyes').pngBytesBase64, 'base64')).data[3], 0);
  unwrap(await service('save', { sessionId: opened.sessionId, expectedRev: opened.rev, ir: opened.ir, entry: opened.entry }));
  const saved = await readProject(root);
  assert.deepEqual(saved.models[0].overlays[0].definition, future.definition);
  assert.equal(saved.models[0].overlays[1].definitionRevision, 5);
});

test('six orthographic axes and perspective pick asymmetric texture coordinates', () => {
  const { ModelMath: math } = runtime();
  const ir = box();
  const triangles = math.geometry(ir, new Set());
  const data = new Uint8ClampedArray(16 * 16 * 4).fill(255);
  const surface = slot => ({ slot, textureKey: slot, data, width: 16, height: 16, revision: 0 });
  const known = {
    north: [12.75, 6.75, 0], south: [3.25, 6.75, 16],
    east: [16, 6.75, 12.75], west: [0, 6.75, 3.25],
    up: [3.25, 16, 9.25], down: [3.25, 0, 6.75],
  };
  for (const [axis, point] of Object.entries(known)) {
    const frame = math.cameraFrame({ kind: 'ortho', axis, target: [8, 8, 8], span: 20 }, 400, 300);
    const [column, row] = frame.project(point);
    const hit = math.pick(ir, triangles, frame.ray(column, row), surface);
    assert.equal(hit.face, axis);
    assert.deepEqual([hit.pixelX, hit.pixelY], [3, 9]);
  }
  const frame = math.cameraFrame({ kind: 'free', target: [8, 8, 8], yaw: 20, pitch: 12, distance: 40 }, 400, 300);
  const viewportPoint = frame.project(known.south);
  const ray = frame.ray(viewportPoint[0], viewportPoint[1]);
  const hit = math.pick(ir, triangles, ray, surface);
  assert.equal(hit.face, 'south');
  assert.deepEqual([hit.pixelX, hit.pixelY], [3, 9]);
  data[(9 * 16 + 3) * 4 + 3] = 0;
  assert.notEqual(math.pick(ir, triangles, ray, surface)?.face, 'south');
});

test('texel picking clamps the upper edge and UV wireframes use the current image scale', () => {
  const { ModelMath: math, CreatorCore: core } = runtime();
  const ir = box();
  ir.cubes[0].uv.faces = { south: { slot: 'south', uv: [2, 3, 6, 7] } };
  const frame = math.cameraFrame({ kind: 'ortho', axis: 'south', target: [8, 8, 8], span: 20 }, 400, 300);
  const image = { textureKey: 'image', width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4).fill(255) };
  const point = frame.project([16, 0, 16]);
  const hit = math.pick(ir, math.geometry(ir, new Set()), frame.ray(point[0], point[1]), () => image);
  assert.deepEqual([hit.pixelX, hit.pixelY], [11, 13]);
  const { docId } = core.registerDocument({ title: 'Box', mode: 'file', ir,
    entry: { id: ir.id, name: ir.name, format: ir.format, slots: {} } });
  core.bindSlotSurface(docId, 'south', image);
  assert.deepEqual(JSON.parse(JSON.stringify(core.getUvWireframeRects(docId, 'south'))), [
    { cubeId: 'cube', cubeName: 'Cube', face: 'south', slot: 'south', rect: [4, 6, 8, 8] },
  ]);
  assert.equal(core.getUvWireframeRects(docId, 'north').length, 0);
});

test('model history restores UV edits and shared 2D pixel history restores the 3D surface', () => {
  const editor = runtime();
  const core = editor.CreatorCore;
  const ir = loadPreset('chest');
  const document = core.registerDocument({
    title: 'Chest', mode: 'preset', ir, entry: { id: ir.id, name: ir.name, format: 'preset', slots: {} },
  });
  const docId = document.docId;
  const data = new Uint8ClampedArray(16);
  let revision = 0;
  let undo2d, redo2d;
  let applied = false;
  editor.PixelSurfaceBridge = {
    getSurface: () => ({ docKey: 'texture', width: 2, height: 2, data, revision }),
    getActivePaintStyle: () => ({ rgba: [1, 2, 3, 255], size: 1, tool: 'pencil' }),
    beginStroke: ({ tool, rgba, size }) => editor.ModelRuntime.createStroke(data, 2, 2, tool, rgba, size,
      () => revision++, pixels => {
        undo2d = () => {
          for (const [offset, { before }] of pixels) data.set(before, offset);
          revision++; applied = false;
        };
        redo2d = () => {
          for (const [offset, { after }] of pixels) data.set(after, offset);
          revision++; applied = true;
        };
        applied = true;
      }),
    canUndo: () => applied,
    canRedo: () => Boolean(redo2d && !applied),
    undo: () => { undo2d(); return true; },
    redo: () => { redo2d(); return true; },
  };
  core.bindSlotSurface(docId, 'layer0', { textureKey: 'texture', width: 2, height: 2, data: new Uint8ClampedArray(16) });
  const stroke = core.beginTextureStroke({ docId, slot: 'layer0', tool: 'pencil' });
  assert.equal(stroke.dab(1, 0), true);
  stroke.commit();
  assert.equal(core.getSlotSurface(docId, 'layer0').data, data);
  assert.deepEqual(Array.from(data.slice(4, 8)), [1, 2, 3, 255]);
  assert.deepEqual(Array.from(core.getDirtySlots(docId)), ['layer0']);
  assert.equal(core.undoModel(docId), true);
  assert.deepEqual(Array.from(core.getSlotSurface(docId, 'layer0').data.slice(4, 8)), [0, 0, 0, 0]);
  assert.equal(core.getDocument(docId).canUndo, false);
  assert.deepEqual(Array.from(core.getDirtySlots(docId)), []);
  assert.equal(core.redoModel(docId), true);
  const cube = ir.cubes[0];
  const movedUv = { kind: 'box', offset: [9, 12] };
  assert.deepEqual(core.editModel(docId, { op: 'setUV', cubeId: cube.id, value: movedUv }).ir.cubes[0].uv, movedUv);
  assert.equal(core.undoModel(docId), true);
  assert.deepEqual(core.getDocument(docId).ir.cubes[0].uv, cube.uv);
  assert.equal(core.redoModel(docId), true);
  assert.deepEqual(core.getDocument(docId).ir.cubes[0].uv, movedUv);
  assert.equal(core.undoModel(docId), true);
  assert.equal(core.undoModel(docId), true);
  assert.deepEqual(Array.from(data.slice(4, 8)), [0, 0, 0, 0]);
});

test('preview documents stay out of the list and delayed saves preserve new edits and dirty slots', () => {
  const { CreatorCore: core } = runtime();
  const ir = loadPreset('chest');
  const init = { title: 'chest', mode: 'preset', ir, entry: { id: 'chest', name: 'chest', format: 'preset', slots: {} } };
  core.registerDocument({ ...init, docId: '__preview__:chest' });
  core.registerDocument({ ...init, isPreview: true });
  const doc = core.registerDocument(init);
  assert.deepEqual(Array.from(core.listDocuments(), model => model.docId), [doc.docId]);
  const surface = { textureKey: 'chest.png', width: 1, height: 1, data: new Uint8ClampedArray(4) };
  core.bindSlotSurface(doc.docId, 'layer0', surface, { markDirty: true, sheet: { png: 'chest.png' } });
  const saving = core.getDocument(doc.docId);
  core.bindSlotSurface(doc.docId, 'detail', surface, { markDirty: true, sheet: { png: 'detail.png' } });
  core.editModel(doc.docId, { op: 'setUvSize', uvSize: [32, 32] });
  core.markSaved(doc.docId, { savedAtRevision: saving.revision, ir: saving.ir, entry: saving.entry, modelPath: 'saved.json' });
  const current = core.getDocument(doc.docId);
  assert.equal(current.modelPath, 'saved.json');
  assert.equal(current.dirty, true);
  assert.deepEqual(Array.from(current.ir.uvSize), [32, 32]);
  assert.equal(current.entry.slots.detail.png, 'detail.png');
  assert.deepEqual(Array.from(core.getDirtySlots(doc.docId)), ['detail']);
  assert.equal(core.undoModel(doc.docId), true);
  assert.equal(core.undoModel(doc.docId), true);
  assert.equal(core.getSlotSurface(doc.docId, 'detail'), null);
  assert.equal(core.getDocument(doc.docId).entry.slots.detail, undefined);
  assert.equal(core.getDocument(doc.docId).dirty, false);
  assert.equal(core.redoModel(doc.docId), true);
  core.markSaved(doc.docId, { savedAtRevision: core.getDocument(doc.docId).revision });
  assert.equal(core.getDocument(doc.docId).dirty, false);
  assert.deepEqual(Array.from(core.getDirtySlots(doc.docId)), []);
});

test('undo and redo export the current 2D pixels after opening an overlay slot painted in 3D', () => {
  const editor = runtime();
  const core = editor.CreatorCore;
  const ir = box();
  const slot = 'chest_left';
  const doc = core.registerDocument({ title: 'Box', mode: 'file', ir,
    entry: { id: ir.id, name: ir.name, format: 'java', slots: { [slot]: { png: 'chest_left.png' } } } });
  const key = 'model://box/chest_left';
  const data = new Uint8ClampedArray(4);
  core.bindSlotSurface(doc.docId, slot, { textureKey: key, width: 1, height: 1, data });
  const stroke = core.beginTextureStroke({ docId: doc.docId, slot, tool: 'pencil', rgba: [10, 20, 30, 255] });
  assert.ok(stroke.dab(0, 0));
  stroke.commit();
  const opened = { docKey: key, width: 1, height: 1, data: data.slice(), revision: 0 };
  const png = (rgba, width, height) => encodePng(width, height, rgba).toString('base64');
  editor.PixelSurfaceBridge = {
    getSurface: textureKey => textureKey === key ? opened : null,
    exportPngBase64: textureKey => textureKey === key ? png(opened.data, 1, 1) : null,
    applyModelPixelPatch: (textureKey, width, height, patch) => {
      if (textureKey !== key || width !== opened.width || height !== opened.height) return false;
      for (const { offset, rgba } of patch) opened.data.set(rgba, offset);
      opened.revision++;
      return true;
    },
  };
  core.reconnectSlotSurface(doc.docId, slot, key);
  const { collectSlotTexturesForSave } = workspaceSaveFunctions({
    CreatorCore: core, EditorCore: editor, listSlotsForDoc: () => [slot], encodeRgbaToBase64Png: png,
  });
  const exported = () => decodePng(Buffer.from(
    collectSlotTexturesForSave(core.getDocument(doc.docId), true)[slot].pngBytesBase64, 'base64',
  )).data;
  assert.deepEqual(Array.from(exported()), [10, 20, 30, 255]);
  assert.equal(core.undoModel(doc.docId), true);
  assert.deepEqual(Array.from(exported()), [0, 0, 0, 0]);
  assert.deepEqual(Array.from(core.getSlotSurface(doc.docId, slot).data), [0, 0, 0, 0]);
  assert.equal(core.redoModel(doc.docId), true);
  assert.deepEqual(Array.from(exported()), [10, 20, 30, 255]);
});

test('shared history steps over newer 2D paint before undoing the model stroke and preserves its dirty slot', () => {
  const editor = runtime();
  const core = editor.CreatorCore;
  const ir = loadPreset('chest');
  const { docId } = core.registerDocument({
    title: 'Chest', mode: 'preset', ir, entry: { id: ir.id, name: ir.name, format: 'preset', slots: {} },
  });
  const data = new Uint8ClampedArray(8);
  const buffer = { id: 'shared', width: 2, height: 1, rgba: data };
  const document = { buffers: [buffer] };
  const history = new editor.Timeline.History();
  editor.PixelSurfaceBridge = {
    getSurface: () => ({ docKey: 'texture', width: 2, height: 1, data, revision: 0 }),
    getActivePaintStyle: () => ({ rgba: [1, 2, 3, 255], size: 1, tool: 'pencil' }),
    beginStroke: ({ tool, rgba, size }) => {
      const before = data.slice();
      let token;
      return {
        ...editor.ModelRuntime.createStroke(data, 2, 1, tool, rgba, size, () => {}, () => {
          token = history.push(editor.Timeline.pixelChange(buffer, before), true);
        }),
        getCommitToken: () => token,
      };
    },
    isTokenActive: (key, token) => history.isTokenActive(token),
    undoForModel: (key, token) => {
      const state = history.tokenState(token, 'undo');
      if (state === 'evicted') return 'evicted';
      if (state === 'absent') return 'already_undone';
      history.undo(document);
      return state === 'next' ? 'matched' : 'stepped_newer';
    },
    redoForModel: (key, token) => {
      const state = history.tokenState(token, 'redo');
      if (state === 'absent') return 'already_redone';
      history.redo(document);
      return state === 'next' ? 'matched' : 'stepped';
    },
  };
  core.bindSlotSurface(docId, 'layer0', { textureKey: 'texture', width: 2, height: 1, data });
  const stroke = core.beginTextureStroke({ docId, slot: 'layer0', tool: 'pencil' });
  stroke.dab(0, 0);
  stroke.commit();
  const before = data.slice();
  data.set([4, 5, 6, 255], 4);
  history.push(editor.Timeline.pixelChange(buffer, before));
  assert.equal(core.undoModel(docId), true);
  assert.deepEqual([...data], [1, 2, 3, 255, 0, 0, 0, 0]);
  assert.equal(core.getDocument(docId).dirty, true);
  assert.deepEqual(Array.from(core.getDirtySlots(docId)), ['layer0']);
  assert.equal(core.undoModel(docId), true);
  assert.equal(core.getDocument(docId).dirty, false);
  assert.equal(core.redoModel(docId), true);
  assert.equal(data[3], 255);
  history.undo(document);
  assert.equal(core.undoModel(docId), true);
  assert.equal(history.canUndo, false);
  assert.equal(core.getDocument(docId).dirty, false);
  const edit = core.editModel(docId, { op: 'setHidden', hiddenIds: ['lid'] });
  assert.equal(edit.dirty, true);
  assert.deepEqual(edit.entry.hiddenIds, ['lid']);
  assert.equal(core.undoModel(docId), true);
  assert.equal(core.getDocument(docId).dirty, false);
  assert.equal(core.getDocument(docId).entry.hiddenIds, undefined);
  const evicted = core.beginTextureStroke({ docId, slot: 'layer0', tool: 'pencil' });
  evicted.dab(0, 0);
  evicted.commit();
  for (let index = 0; index < 40; index++) {
    const before = data.slice();
    data.set([index, 0, 0, 255], 4);
    history.push(editor.Timeline.pixelChange(buffer, before));
  }
  const revision = core.getDocument(docId).revision;
  assert.equal(core.undoModel(docId), false);
  assert.equal(core.getDocument(docId).dirty, true);
  assert.equal(core.getDocument(docId).revision, revision);
  assert.deepEqual(Array.from(core.getDirtySlots(docId)), ['layer0']);
  assert.deepEqual([...data], [1, 2, 3, 255, 39, 0, 0, 255]);
});

test('rebinding the same texture key keeps the candidate separate for paint, export and binding history', () => {
  const editor = runtime();
  const core = editor.CreatorCore;
  const ir = loadPreset('chest');
  const { docId } = core.registerDocument({
    title: 'Chest', mode: 'preset', ir, entry: { id: ir.id, name: ir.name, format: 'preset', slots: {} },
  });
  const textureKey = 'chest.png';
  const red = new Uint8ClampedArray([255, 0, 0, 255]);
  const blank = new Uint8ClampedArray(4);
  const initial = { textureKey, width: 1, height: 1 };
  const encode = (data, width, height) => encodePng(width, height, data).toString('base64');
  let exports = 0;
  editor.PixelSurfaceBridge = {
    getSurface: () => ({ docKey: textureKey, width: 1, height: 1, data: red, revision: 0 }),
    getActivePaintStyle: () => ({ rgba: [0, 0, 255, 255], size: 1, tool: 'pencil' }),
    beginStroke: () => assert.fail('detached brush used the old 2D tab'),
    exportPngBase64: () => { exports++; return encode(red, 1, 1); },
  };
  const { collectSlotTexturesForSave } = workspaceSaveFunctions({ CreatorCore: core, EditorCore: editor, encodeRgbaToBase64Png: encode });
  core.bindSlotSurface(docId, 'layer0', { ...initial, data: red });
  core.bindSlotSurface(docId, 'layer0', { ...initial, data: blank }, { markDirty: true, sheet: { png: textureKey } });
  assert.equal(core.getSlotSurface(docId, 'layer0').detachedFromBridge, true);
  assert.deepEqual([...core.getSlotSurface(docId, 'layer0').data], [0, 0, 0, 0]);
  const stroke = core.beginTextureStroke({ docId, slot: 'layer0', tool: 'pencil' });
  stroke.dab(0, 0);
  stroke.commit();
  const doc = core.getDocument(docId);
  const exported = collectSlotTexturesForSave(doc, false);
  assert.deepEqual([...decodePng(Buffer.from(exported.layer0.pngBytesBase64, 'base64')).data], [0, 0, 255, 255]);
  assert.equal(exports, 0);
  core.markSaved(docId, { savedAtRevision: doc.revision });
  assert.equal(core.getDocument(docId).dirty, false);
  assert.deepEqual([...core.getSlotSurface(docId, 'layer0').data], [0, 0, 255, 255]);
  assert.equal(core.undoModel(docId), true);
  assert.equal(core.undoModel(docId), true);
  assert.equal(core.getSlotSurface(docId, 'layer0').detachedFromBridge, undefined);
  assert.deepEqual([...core.getSlotSurface(docId, 'layer0').data], [255, 0, 0, 255]);
  assert.equal(core.redoModel(docId), true);
  assert.equal(core.getSlotSurface(docId, 'layer0').detachedFromBridge, true);
  assert.deepEqual([...core.getSlotSurface(docId, 'layer0').data], [0, 0, 0, 0]);
});

test('delayed save-as fallback stays on the original model after the active tab changes', async () => {
  const core = runtime().CreatorCore;
  const ir = loadPreset('chest');
  const doc = core.registerDocument({
    sessionId: 'first', title: 'Chest', mode: 'pack', ir, entry: { id: ir.id, name: ir.name, format: 'preset', slots: {} },
  });
  const other = core.registerDocument({
    sessionId: 'second', title: 'Other', mode: 'pack', ir, entry: { id: 'other', name: 'Other', format: 'preset', slots: {} },
  });
  let finishSave;
  let finishSaveAs;
  let notifySaveAs;
  const saveAsStarted = new Promise(resolve => { notifySaveAs = resolve; });
  const requests = [];
  const globals = {
    activeDocId: doc.docId, CreatorCore: core, getActiveDoc: () => core.getDocument(globals.activeDocId),
    getMeta: () => ({ hiddenIds: new Set() }), listSlotsForDoc: () => [],
    window: { workbench: { models: {
      save: () => new Promise(resolve => { finishSave = resolve; }),
      saveAs: req => {
        requests.push(req);
        return new Promise(resolve => { finishSaveAs = resolve; notifySaveAs(); });
      },
    } } },
    tr: key => key, renderSubbar: () => {}, syncStatusBar: () => {}, loadPresetsAndRecent: () => {},
  };
  const { saveActiveModel } = workspaceSaveFunctions(globals);
  const saving = saveActiveModel();
  globals.activeDocId = other.docId;
  await Promise.resolve();
  finishSave({ ok: false, code: 'SAVE_AS_REQUIRED' });
  await saveAsStarted;
  assert.equal(requests[0].sessionId, 'first');
  core.closeDocument(doc.docId);
  finishSaveAs({ ok: true, value: { mode: 'project', sessionId: 'saved' } });
  assert.equal(await saving, false);
  assert.equal(core.getDocument(other.docId).sessionId, 'second');
});

test('committing a saved 2D pixel snapshot preserves newer bridge edits and restores the saved image on detach', () => {
  const editor = runtime();
  const core = editor.CreatorCore;
  const ir = loadPreset('chest');
  const { docId } = core.registerDocument({ title: ir.name, mode: 'pack', ir,
    entry: { id: ir.id, name: ir.name, format: ir.format, slots: {} } });
  const textureKey = 'model://draft/slot';
  const data = new Uint8ClampedArray([20, 0, 0, 255]);
  core.bindSlotSurface(docId, 'layer0', { textureKey, data, width: 1, height: 1 });
  const current = new Uint8ClampedArray([40, 0, 0, 255]);
  editor.PixelSurfaceBridge = { getSurface: () => ({ docKey: textureKey, data: current, width: 1, height: 1, revision: 3 }) };
  const commit = core.captureSlotBaseline(docId, 'layer0');
  current[0] = 60;
  commit();
  assert.equal(core.getSlotSurface(docId, 'layer0').data[0], 60);
  editor.PixelSurfaceBridge = undefined;
  assert.equal(core.getSlotSurface(docId, 'layer0').data[0], 40);
});

test('a candidate binding joins its dedicated 2D bridge while undo restores the former texture association', () => {
  const editor = runtime();
  const core = editor.CreatorCore;
  const ir = loadPreset('chest');
  const { docId } = core.registerDocument({ title: ir.name, mode: 'pack', ir,
    entry: { id: ir.id, name: ir.name, format: ir.format, slots: {} } });
  const original = new Uint8ClampedArray([20, 0, 0, 255]);
  const draft = new Uint8ClampedArray([40, 0, 0, 255]);
  const oldKey = 'pack://existing', newKey = 'model://draft';
  editor.PixelSurfaceBridge = { getSurface: key => ({ docKey: key, width: 1, height: 1,
    data: key === oldKey ? original : draft, revision: 1 }) };
  core.bindSlotSurface(docId, 'layer0', { textureKey: oldKey, data: original, width: 1, height: 1 });
  core.bindSlotSurface(docId, 'layer0', { textureKey: newKey, data: new Uint8ClampedArray(4), width: 1, height: 1 }, { markDirty: true });
  assert.equal(core.getSlotSurface(docId, 'layer0').data[0], 0);
  core.reconnectSlotSurface(docId, 'layer0', newKey);
  assert.equal(core.getSlotSurface(docId, 'layer0').data[0], 40);
  draft[0] = 60;
  assert.equal(core.getSlotSurface(docId, 'layer0').data[0], 60);
  assert.equal(core.pendingBindingSlot(docId, false), 'layer0');
  assert.equal(core.undoModel(docId), true);
  assert.equal(core.getSlotSurface(docId, 'layer0').data[0], 20);
});

test('project saves and reopens the structured model slot ASE source', async t => {
  const root = await temporary(t);
  const service = createModelService({ userData: root });
  const model = unwrap(await service('open', { mode: 'preset', presetId: 'chest' }));
  const png = encodePng(1, 1, Buffer.from([10, 20, 30, 255])).toString('base64');
  const layer = { type: 0, childLevel: 0, blendMode: 0, opacity: 255, visible: true, locked: false, reference: false };
  const ase = { width: 1, height: 1, layers: [{ ...layer, name: 'Base' }, { ...layer, name: 'Overlay' }],
    frames: [{ durationMs: 90, cels: [] }, { durationMs: 160, cels: [] }], tags: [] };
  await service('saveAs', { ...model, targetKind: 'project', targetPath: root, textures: { layer0: { pngBytesBase64: png, ase } } })
    .then(unwrap);
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  assert.deepEqual(reopened.slotSurfaces[0].ase.layers.map(item => item.name), ['Base', 'Overlay']);
  assert.deepEqual(reopened.slotSurfaces[0].ase.frames.map(item => item.durationMs), [90, 160]);
});

test('3D brush edits a closed model slot and round-trips its editable layers', async t => {
  const root = await temporary(t);
  const service = createModelService({ userData: root });
  const preset = unwrap(await service('open', { mode: 'preset', presetId: 'chest' }));
  const layer = { type: 0, childLevel: 0, blendMode: 0, opacity: 255, visible: true, locked: false, reference: false };
  const cel = { width: 2, height: 1, x: 0, y: 0, opacity: 255 };
  const ase = { width: 2, height: 1, layers: [{ ...layer, name: 'Base' }, { ...layer, name: 'Details' }], tags: [],
    frames: [{ durationMs: 100, cels: [
      { ...cel, layerIndex: 0, bufferId: 0, pixels: Uint8Array.of(10, 20, 30, 255, 0, 0, 0, 0) },
      { ...cel, layerIndex: 1, bufferId: 1, pixels: Uint8Array.of(0, 0, 0, 0, 70, 80, 90, 255) },
    ] }] };
  const png = encodePng(2, 1, Uint8Array.of(10, 20, 30, 255, 70, 80, 90, 255)).toString('base64');
  unwrap(await service('saveAs', { ...preset, targetKind: 'project', targetPath: root, textures: { layer0: { pngBytesBase64: png, ase } } }));
  const opened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  const editor = runtime();
  for (const module of ['blend.ts', 'document-guard.ts']) {
    vm.runInNewContext(ts.transpileModule(fsSync.readFileSync(path.join(rootDirectory, 'ui/editor', module), 'utf8'), {}).outputText,
      { EditorCore: editor, Uint8ClampedArray });
  }
  const source = fsSync.readFileSync(path.join(rootDirectory, 'ui/editor.ts'), 'utf8');
  const section = (first, last) => source.slice(source.indexOf(first), source.indexOf(last, source.indexOf(first)));
  const runtimeSource = [
    section('  const textureSnapshot=', '  const blends:'),
    section('  function encodeAseTab(', '  async function saveLocalTab('),
    section('  function treeFor(', '  function bindTimeline('),
    section('  function modelPixelCell(', '  window.pixelEditor={'),
  ].join('\n');
  const tabs = new Map(), retainedModelPixels = new Map();
  let serial = 0;
  const functions = vm.runInNewContext(`${ts.transpileModule(runtimeSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}
    ({decodeAse, encodeAseTab, hydrateModelPixels, retainModelPixels, prepareModelSlotSave, modelLayerEditable})`, {
    EditorCore: editor, timeline: editor.Timeline, tabs, retainedModelPixels, currentKey: '',
    structuredClone, Uint8ClampedArray, Uint8Array, modelPixelKey: key => key, parsePackBridgeKey: () => null,
    uid: kind => `${kind}-${++serial}`, blends: { 0: 'normal' }, directions: ['forward', 'reverse', 'pingpong'],
    publishModelPixels() {}, renderTabs() {},
    ImageData: class { constructor(data) { this.data = data; } },
    document: { createElement: () => ({
      getContext() { return { putImageData: pixels => { this.pixels = pixels.data; } }; },
      toDataURL() { return `data:image/png;base64,${encodePng(this.width, this.height, this.pixels).toString('base64')}`; },
    }) },
  });
  const key = 'model://test/layer0', owner = { docId: 'test', slot: 'layer0' };
  const sourceAse = opened.slotSurfaces[0].ase;
  functions.hydrateModelPixels(key, owner, sourceAse);
  const visible = retainedModelPixels.get(key);
  tabs.set(key, visible); retainedModelPixels.delete(key);
  functions.retainModelPixels(visible);
  tabs.delete(key);
  const stroke = editor.PixelSurfaceBridge.beginStroke({ textureKey: key, tool: 'pencil', rgba: [200, 100, 50, 255], size: 1 });
  assert.ok(stroke.dab(0, 0));
  stroke.commit();
  const snapshot = await functions.prepareModelSlotSave(key, 'project');
  assert.notEqual(snapshot.snapshot.doc, visible.doc);
  assert.notEqual(snapshot.snapshot.doc.buffers[0].rgba, visible.doc.buffers[0].rgba);
  unwrap(await service('save', { ...opened, expectedRev: opened.rev, textures: { layer0: snapshot.payload } }));
  snapshot.commit();
  assert.equal(retainedModelPixels.get(key).doc, visible.doc);
  unwrap(await service('close', { sessionId: opened.sessionId }));
  retainedModelPixels.delete(key);
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root })).slotSurfaces[0];
  functions.hydrateModelPixels(key, owner, reopened.ase);
  assert.deepEqual(Array.from(retainedModelPixels.get(key).doc.layers, item => item.name), ['Base', 'Details']);
  assert.deepEqual(Array.from(editor.PixelSurfaceBridge.getSurface(key).data), [200, 100, 50, 255, 70, 80, 90, 255]);
  assert.deepEqual(Array.from(decodePng(Buffer.from(reopened.pngBytesBase64, 'base64')).data), [200, 100, 50, 255, 70, 80, 90, 255]);
});

function modelAseBridgeFixture() {
  const editor = runtime();
  for (const module of ['blend.ts', 'document-guard.ts']) {
    vm.runInNewContext(ts.transpileModule(fsSync.readFileSync(path.join(rootDirectory, 'ui/editor', module), 'utf8'), {}).outputText,
      { EditorCore: editor, Uint8ClampedArray });
  }
  const source = fsSync.readFileSync(path.join(rootDirectory, 'ui/editor.ts'), 'utf8');
  const section = (first, last) => source.slice(source.indexOf(first), source.indexOf(last, source.indexOf(first)));
  const runtimeSource = [section('  const textureSnapshot=', '  const blends:'),
    section('  function encodeAseTab(', '  async function saveLocalTab('),
    section('  function treeFor(', '  function bindTimeline('), section('  function modelPixelCell(', '  window.pixelEditor={')].join('\n');
  const tabs = new Map(), retainedModelPixels = new Map();
  let serial = 0;
  const functions = vm.runInNewContext(`${ts.transpileModule(runtimeSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}
    ({hydrateModelPixels, retainModelPixels, prepareModelSlotSave})`, {
    EditorCore: editor, timeline: editor.Timeline, tabs, retainedModelPixels, currentKey: '',
    structuredClone, Uint8ClampedArray, Uint8Array, modelPixelKey: key => key, parsePackBridgeKey: () => null,
    uid: kind => `${kind}-${++serial}`, blends: { 0: 'normal' }, directions: ['forward', 'reverse', 'pingpong'],
    publishModelPixels() {}, renderTabs() {},
    ImageData: class { constructor(data) { this.data = data; } },
    document: { createElement: () => {
      const canvas = { width: 0, height: 0, pixels: null,
        getContext: () => ({ putImageData: image => { canvas.pixels = image.data; } }),
        toDataURL: () => `data:image/png;base64,${encodePng(canvas.width, canvas.height, canvas.pixels).toString('base64')}` };
      return canvas;
    } },
  });
  return { editor, functions, tabs, retainedModelPixels };
}

test('offset cropped ASE cels use canvas coordinates for 3D sampling, strokes and saved pixels', async t => {
  const root = await temporary(t);
  const service = createModelService({ userData: root });
  const preset = unwrap(await service('open', { mode: 'preset', presetId: 'chest' }));
  const common = { type: 0, childLevel: 0, blendMode: 0, opacity: 255, visible: true, locked: false, reference: false };
  const base = new Uint8Array(4 * 4 * 4);
  base.set([0, 255, 0, 255], 0);
  const cropped = new Uint8Array(2 * 2 * 4);
  cropped.set([255, 0, 0, 255], 0);
  const ase = { width: 4, height: 4, layers: [{ ...common, name: 'Base' }, { ...common, name: 'Cropped' }], tags: [],
    frames: [{ durationMs: 100, cels: [
      { layerIndex: 0, bufferId: 0, width: 4, height: 4, pixels: base, x: 0, y: 0, opacity: 255 },
      { layerIndex: 1, bufferId: 1, width: 2, height: 2, pixels: cropped, x: 1, y: 1, opacity: 255 },
    ] }] };
  const png = encodePng(4, 4, new Uint8Array(4 * 4 * 4)).toString('base64');
  unwrap(await service('saveAs', { ...preset, targetKind: 'project', targetPath: root, textures: { layer0: { pngBytesBase64: png, ase } } }));
  const opened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  const { editor, functions, tabs, retainedModelPixels } = modelAseBridgeFixture();
  const key = 'model://cropped/layer0', owner = { docId: 'cropped', slot: 'layer0' };
  functions.hydrateModelPixels(key, owner, opened.slotSurfaces[0].ase);
  const tab = retainedModelPixels.get(key);
  tab.activeLayerId = tab.doc.layers[1].id;
  tabs.set(key, tab); retainedModelPixels.delete(key);
  functions.retainModelPixels(tab); tabs.delete(key);
  const eyedropper = editor.PixelSurfaceBridge.beginStroke({ textureKey: key, tool: 'eyedropper', rgba: [0, 0, 0, 255], size: 1 });
  assert.deepEqual(Array.from(eyedropper.sample(1, 1)), [255, 0, 0, 255]);
  assert.deepEqual(Array.from(eyedropper.sample(0, 0)), [0, 255, 0, 255]);
  eyedropper.cancel();
  const point = editor.PixelSurfaceBridge.beginStroke({ textureKey: key, tool: 'pencil', rgba: [200, 10, 20, 255], size: 1 });
  assert.equal(point.dab(0, 0), true);
  point.commit();
  const line = editor.PixelSurfaceBridge.beginStroke({ textureKey: key, tool: 'pencil', rgba: [200, 10, 20, 255], size: 1 });
  assert.equal(line.line(1, 1, 3, 3), true);
  line.commit();
  const snapshot = await functions.prepareModelSlotSave(key, 'project');
  unwrap(await service('save', { ...opened, expectedRev: opened.rev, textures: { layer0: snapshot.payload } }));
  snapshot.commit();
  const reopened = unwrap(await service('open', { mode: 'project', projectDir: root })).slotSurfaces[0];
  const decoded = decodePng(Buffer.from(reopened.pngBytesBase64, 'base64'));
  const pixel = (x, y) => Array.from(decoded.data.slice((y * 4 + x) * 4, (y * 4 + x) * 4 + 4));
  assert.deepEqual(pixel(0, 0), [200, 10, 20, 255]);
  assert.deepEqual(Array.from(reopened.ase.frames[0].cels.find(cel => cel.layerIndex === 0).pixels.slice(0, 4)), [0, 255, 0, 255]);
  assert.deepEqual(pixel(1, 1), [200, 10, 20, 255]);
  assert.deepEqual(pixel(2, 2), [200, 10, 20, 255]);
  assert.deepEqual(pixel(3, 3), [200, 10, 20, 255]);
  assert.deepEqual(reopened.ase.layers.map(layer => layer.name), ['Base', 'Cropped']);
  assert.deepEqual(Array.from(editor.PixelSurfaceBridge.getSurface(key).data), Array.from(decoded.data));
});

test('3D brush rejects an unlocked child of a locked parent group', async t => {
  const root = await temporary(t);
  const service = createModelService({ userData: root });
  const preset = unwrap(await service('open', { mode: 'preset', presetId: 'chest' }));
  const common = { type: 0, childLevel: 0, blendMode: 0, opacity: 255, visible: true, reference: false };
  const ase = { width: 1, height: 1, layers: [
    { ...common, name: 'Locked Group', type: 1, locked: true },
    { ...common, name: 'Child', childLevel: 1, locked: false },
  ], frames: [{ durationMs: 100, cels: [{ layerIndex: 1, bufferId: 0, width: 1, height: 1,
    pixels: Uint8Array.of(20, 30, 40, 255), x: 0, y: 0, opacity: 255 }] }], tags: [] };
  const png = encodePng(1, 1, Uint8Array.of(20, 30, 40, 255)).toString('base64');
  unwrap(await service('saveAs', { ...preset, targetKind: 'project', targetPath: root, textures: { layer0: { pngBytesBase64: png, ase } } }));
  const opened = unwrap(await service('open', { mode: 'project', projectDir: root }));
  const { editor, functions, retainedModelPixels } = modelAseBridgeFixture();
  const key = 'model://locked/layer0';
  functions.hydrateModelPixels(key, { docId: 'locked', slot: 'layer0' }, opened.slotSurfaces[0].ase);
  const tab = retainedModelPixels.get(key);
  const { doc } = tab;
  const group = doc.layers[0], child = doc.layers[1];
  assert.equal(tab.activeLayerId, child.id);
  assert.equal(group.locked, true);
  assert.equal(child.locked, false);
  assert.equal(editor.Timeline.isLayerEffectivelyLocked(doc, child.id), true);
  assert.equal(editor.PixelSurfaceBridge.beginStroke({ textureKey: key, tool: 'pencil', rgba: [255, 0, 0, 255], size: 1 }), null);
  assert.deepEqual(Array.from(editor.PixelSurfaceBridge.getSurface(key).data), [20, 30, 40, 255]);
});

test('reopening a single embedded Blockbench slot loads its saved ASE sidecar', async t => {
  const root = await temporary(t);
  const filePath = path.join(root, 'embedded.bbmodel');
  const png = encodePng(1, 1, Uint8Array.of(1, 2, 3, 255)).toString('base64');
  await fs.writeFile(filePath, JSON.stringify({ meta: { format_version: '4.10' }, resolution: { width: 1, height: 1 },
    elements: [], outliner: [], textures: [{ source: `data:image/png;base64,${png}` }] }));
  const service = createModelService({ userData: root });
  const opened = unwrap(await service('open', { mode: 'file', filePath }));
  const layer = { type: 0, childLevel: 0, blendMode: 0, opacity: 255, visible: true };
  const ase = { width: 1, height: 1, layers: [{ ...layer, name: 'Base' }, { ...layer, name: 'Overlay' }],
    frames: [{ durationMs: 100, cels: [] }], tags: [] };
  unwrap(await service('save', { ...opened, expectedRev: opened.rev, textures: { layer0: { pngBytesBase64: png, ase } } }));
  unwrap(await service('close', { sessionId: opened.sessionId }));
  const reopened = unwrap(await service('open', { mode: 'file', filePath }));
  assert.equal(reopened.entry.slots.layer0.ase, 'embedded.ase');
  assert.equal(reopened.slotSurfaces[0].aseBytesBase64, (await fs.readFile(path.join(root, 'embedded.ase'))).toString('base64'));
  assert.deepEqual(reopened.slotSurfaces[0].ase.layers.map(item => item.name), ['Base', 'Overlay']);
});

test('model close prompts for a 2D-only draft and routes an accepted save through the owning model', async () => {
  const text = fsSync.readFileSync(path.join(rootDirectory, 'ui/creator-workspace.ts'), 'utf8');
  const script = text.slice(text.indexOf('    function hasDirtyModelDocument('), text.indexOf('    async function openSlotInNative2d('));
  const model = { docId: 'owning-model', title: 'Model', dirty: false };
  let slotDirty = true, decision = 'cancel';
  const writes = [];
  const guard = vm.runInNewContext(`${ts.transpileModule(script, {}).outputText}\nconfirmModelDocument`, {
    window: { pixelEditor: { hasDirtyModelSlots: id => id === model.docId && slotDirty, confirmModelClose: async () => decision } },
    CreatorCore: { getDocument: () => model },
    saveActiveModel: async id => { writes.push(id); slotDirty = false; return true; },
  });
  assert.equal(await guard(model), false);
  assert.deepEqual(writes, []);
  decision = 'save';
  assert.equal(await guard(model), true);
  assert.deepEqual(writes, [model.docId]);
  model.dirty = true;
  decision = 'cancel';
  assert.equal(await guard(model), false);
});

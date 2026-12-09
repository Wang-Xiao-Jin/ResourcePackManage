const { test } = require('node:test');
const { parseBlockstates } = require('../models/blockstates.cjs');
const { resolveBedrockBlock } = require('../models/geo-model.cjs');
const assert = require('node:assert/strict');
const { parseJavaModel, writeJavaModel, parseGeoModel, writeGeoModel, loadPreset, matchPreset, listPresets } = require('../models/index.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createModelService } = require('../models/index.cjs');
const { encodePng } = require('../tools/codec.cjs');
const { convertModel, faceUvCorners, collapseGeoBoxUv } = require('../models/model-conversion.cjs');
const { geoBoxFaces } = require('../models/geo-model.cjs');
const { parseBbModel, writeBbModel } = require('../models/bbmodel.cjs');
const { parseJemModel } = require('../models/jem-model.cjs');
const { createCemProvider, upstreamIndex } = require('../models/cem-provider.cjs');

test('JEM imports linked JPM geometry and textures in the declaring model directory', async () => {
  const body = { textureSize: [64, 32], texture: 'body', models: [{
    part: 'body', invertAxis: 'xy', translate: [2, -4, 0], mirrorTexture: 'uv',
    boxes: [{ coordinates: [-2, 2, 0, 4, 2, 1], textureOffset: [0, 0] }],
    submodels: [{ model: 'parts/limb' }],
  }] };
  const files = new Map([
    ['cem/body.png', Buffer.from('body')],
    ['cem/parts/limb.png', Buffer.from('limb')],
    ['cem/parts/limb.jpm', Buffer.from(JSON.stringify({ id: 'limb', translate: [0, 4, 0],
      textureSize: [16, 16], texture: 'limb', boxes: [{ coordinates: [0, 0, 0, 2, 2, 1], uvFront: [4, 5, 6, 7] }],
    }))],
  ]);
  const { ir, embedded } = await parseJemModel(body, { modelRef: 'cem/body.jem', read: key => files.get(key) });
  assert.deepEqual(ir.bones.map(bone => [bone.name, bone.parent, bone.pivot]), [
    ['body', null, [-2, 4, 0]], ['limb', 'part-0', [-2, 8, 0]],
  ]);
  assert.deepEqual(ir.cubes[0].uv.faces.north, { uv: [5, 1, 1, 3], slot: 'layer0', mirrorV: true });
  assert.deepEqual(ir.cubes[1].uv.faces.north, { uv: [4, 5, 6, 7], slot: 'layer1', mirrorU: false, mirrorV: false });
  assert.deepEqual(ir.textureUv.layer1, { uvWidth: 16, uvHeight: 16 });
  assert.deepEqual([...embedded.values()].map(String), ['body', 'limb']);
});

test('Bedrock gallery uses the selected release root and creates from its client entity geometry and atlas', async () => {
  const key = 'entity/sample.entity.json';
  const objects = {
    [key]: { 'minecraft:client_entity': { description: {
      identifier: 'minecraft:sample', geometry: { default: 'geometry.sample' }, textures: { default: 'textures/entity/sample' },
    } } },
    'models/entity/sample.geo.json': { format_version: '1.12.0', 'minecraft:geometry': [{
      description: { identifier: 'geometry.sample', texture_width: 4, texture_height: 4 },
      bones: [{ name: 'body', pivot: [0, 0, 0], cubes: [{ origin: [0, 0, 0], size: [1, 1, 1], uv: [0, 0] }] }],
    }] },
  };
  const files = new Map(Object.entries(objects).map(([file, object]) => [file, Buffer.from(JSON.stringify(object))]));
  files.set('textures/entity/sample.png', encodePng(4, 4, new Uint8Array(4 * 4 * 4).fill(255)));
  const ref = { sourceId: 'Mojang/bedrock-samples', edition: 'bedrock', distribution: 'bedrock',
    gameVersion: '1.26.63.1', digest: 'fixture-digest', revision: 'fixture-revision', channel: 'release' };
  const archiveRoot = 'release/resource_pack';
  const service = createModelService({ userData: os.tmpdir(), readArchiveSource: async (input, root) => {
    assert.deepEqual(input, ref);
    assert.equal(root, archiveRoot);
    return { ref, root, keys: [...files.keys()], read: file => files.get(file) ?? null };
  } });
  const catalog = await service('listArchiveTemplates', { ref, archiveRoot });
  const entry = catalog.value.find(item => item.key === key);
  assert.equal(entry.kind, 'entity');
  assert.equal(entry.geometryId, 'geometry.sample');
  const request = { ref, archiveRoot, key, archiveVariant: entry.archiveVariant, scale: 2, sampling: 'bilinear' };
  const preview = await service('previewArchiveTemplate', request);
  const created = await service('open', { ...request, mode: 'archive-template' });
  assert.ok(preview.ok && created.ok, JSON.stringify({ preview, created }));
  assert.deepEqual(preview.value.ir, created.value.ir);
  assert.equal(created.value.ir.geometryId, 'geometry.sample');
  assert.equal(created.value.slotSurfaces[0].width, 8);
  assert.deepEqual(created.value.entry.sourceLock, { ...ref, selectedRoot: archiveRoot, resourceKey: key });
});

test('CEM catalog reads the published model string, maps variants and reopens cached packages offline', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-cem-catalog-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const index = { version: '5.0.3', categories: [{ type: 'heading' }, {
    entities: [{ id: 'sign', variants: [{ id: 'oak_sign' }] }],
  }], models: { sign: { model: JSON.stringify({ textureSize: [64, 32], models: [{
    part: 'board', boxes: [{ coordinates: [-12, 14, -1, 24, 12, 2], textureOffset: [0, 0] }],
  }] }) } } };
  const png = encodePng(64, 32, new Uint8Array(64 * 32 * 4));
  const provider = createCemProvider(root, async url => {
    if (url === upstreamIndex) return new Response(JSON.stringify(index));
    assert.ok(url.endsWith('/images/minecraft/entities/oak_sign.png'));
    return new Response(png);
  });
  const ref = { edition: 'java', sourceId: 'cem-template-loader', revision: '5.0.3', distribution: 'cem',
    gameVersion: 'unknown', channel: 'catalog', digest: null };
  const reader = await provider.reader(ref);
  const entry = reader.entries.find(item => item.variantId === 'oak_sign');
  assert.equal(entry.modelRef, 'sign');
  const service = createModelService({ userData: root, readArchiveSource: input => provider.reader(input) });
  const result = await service('previewArchiveTemplate', { ref, key: entry.key });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value.ir.cubes[0].size, [24, 12, 2]);
  assert.equal(result.value.slotSurfaces[0].width, 64);
  const offline = createCemProvider(root, async () => { throw new Error('offline'); });
  const cached = await offline.reader(ref);
  assert.deepEqual(await cached.read(entry.key.replace(/\.jem$/, '.png')), png);
});

test('Java archive indexes modern and legacy item models and reports unsupported definitions', async () => {
  const items = 'assets/demo/items';
  const models = 'assets/demo/models/item';
  const definitions = {
    [`${items}/coin.json`]: { model: { type: 'minecraft:model', model: 'demo:item/coin' } },
    [`${items}/unsupported.json`]: { model: { type: 'minecraft:special' } },
    [`${models}/coin.json`]: { parent: 'item/generated', textures: { layer0: 'demo:item/coin' } },
    [`${models}/unsupported.json`]: { parent: 'demo:item/coin' },
  };
  const files = new Map(Object.entries(definitions).map(([key, value]) => [key, Buffer.from(JSON.stringify(value))]));
  files.set('assets/demo/textures/item/coin.png', encodePng(1, 1, Uint8Array.of(255, 255, 255, 255)));
  const ref = { edition: 'java', sourceId: 'mojang-java', distribution: 'java', gameVersion: '1.21.5',
    revision: 'fixture-revision', channel: 'release', digest: null };
  const service = createModelService({ userData: os.tmpdir(),
    readArchiveSource: () => ({ ref, keys: [...files.keys()], read: key => files.get(key) ?? null }) });
  const catalog = await service('listArchiveTemplates', { ref });
  assert.deepEqual(catalog.value.map(item => item.kind), ['item', 'item', 'item', 'item']);
  const preview = await service('previewArchiveTemplate', { ref, key: `${items}/coin.json` });
  assert.ok(preview.ok && preview.value.ir.cubes.length && preview.value.slotSurfaces.length);
  const legacy = await service('previewArchiveTemplate', { ref, key: `${models}/unsupported.json` });
  assert.ok(legacy.ok && legacy.value.ir.cubes.length);
  const unsupported = await service('previewArchiveTemplate', { ref, key: `${items}/unsupported.json` });
  assert.ok(unsupported.ok);
  assert.equal(unsupported.value.diagnostics[0].code, 'unsupportedJavaItemModel');
  assert.equal(unsupported.value.diagnostics[0].vars.type, 'minecraft:special');
  assert.equal(unsupported.value.ir.cubes.length, 0);
});

test('spyglass uses integer UVs only for its large barrel', () => {
  const model = loadPreset('cubebricks_bedrock_spyglass');
  const [large, small] = model.cubes;
  assert.deepEqual(large.uv.faces.south.uv, [10, 2, 16, 4]);
  assert.deepEqual(large.uv.faces.north.uv, [2, 2, 8, 4]);
  assert.deepEqual(small.uv.faces.north.uv, [2, 6, 7, 8]);
  assert.ok(large.size[0] > 6 && large.size[1] > 2 && large.size[2] > 2);
  const synthetic = { meta: { box_uv: true }, elements: [{ from: [0, 0, 0], to: [6.25, 2.25, 2.25] }], outliner: [] };
  assert.deepEqual(parseBbModel(synthetic).ir.cubes[0].uv.faces.south.uv, [10.75, 2.25, 17, 4.5]);
});

test('locator nodes keep their bone and transform without producing cubes', () => {
  const model = loadPreset('cubebricks_bedrock_camel');
  assert.equal(model.locators.length, 10);
  const locator = model.locators.find(node => node.name === 'root_standing');
  assert.deepEqual(locator.position, [0, 32, 0]);
  assert.ok(model.bones.some(bone => bone.id === locator.bone));
  assert.ok(!model.cubes.some(cube => cube.id === locator.id));
  assert.deepEqual(parseBbModel(writeBbModel(model)).ir.locators, model.locators);

  const geo = parseGeoModel({ 'minecraft:geometry': [{ description: { identifier: 'geometry.locator' },
    bones: [{ name: 'head', locators: { seat: { offset: [2, 3, 4], rotation: [10, 20, 30] } } }] }] }).ir;
  assert.equal(geo.cubes.length, 0);
  assert.deepEqual(geo.locators[0], { id: '["head","seat"]', name: 'seat', bone: 'head',
    position: [-2, 3, 4], rotation: [10, -20, -30] });
  assert.deepEqual(parseGeoModel(writeGeoModel(geo)).ir.locators, geo.locators);
});

test('source UV repairs preserve sampling direction and stay within the atlas', () => {
  for (const [id, name, face, uv] of [
    ...['llama_baby', 'llama_baby.decor'].flatMap(name => [
      [`cubebricks_java_${name}`, 'left_chest', 'south', [56, 44, 64, 52]],
      [`cubebricks_java_${name}`, 'right_chest', 'south', [56, 31, 64, 39]],
    ]),
    ['cubebricks_java_salmon', 'right_fin', 'up', [2, 2, 0, 0]],
    ['cubebricks_java_tropical_fish_small', 'tail', 'west', [28, 0, 22, 3]],
    ['cubebricks_bedrock_item_sprite', 'body', 'south', [8, 0, 0, 8]],
  ]) {
    const model = loadPreset(id);
    assert.deepEqual(model.cubes.find(cube => cube.name === name).uv.faces[face].uv, uv);
    assert.ok(uv.every((value, axis) => value >= 0 && value <= model.uvSize[axis % 2]));
  }
});

test('corrected built-in armor, Enderman and fox atlases contain their drawable UVs', () => {
  for (const id of ['armor_outer', 'bedrock_armor', 'armor_inner', 'enderman', 'bedrock_enderman', 'fox', 'bedrock_fox']) {
    const model = loadPreset(id);
    assert.ok(model.cubes.length);
    for (const cube of model.cubes) {
      const maps = cube.uv.kind === 'faces' ? cube.uv.faces : geoBoxFaces(cube);
      for (const [face, mapping] of Object.entries(maps)) {
        const axes = { north: [0, 1], south: [0, 1], east: [1, 2], west: [1, 2], up: [0, 2], down: [0, 2] }[face];
        if (axes.some(axis => cube.size[axis] + 2 * cube.inflate <= 0)) continue;
        const dimensions = model.textureUv?.[mapping.slot];
        const bounds = dimensions ? [dimensions.uvWidth, dimensions.uvHeight] : model.uvSize;
        assert.ok(mapping.uv.every((value, axis) => value >= 0 && value <= bounds[axis % 2]), `${id}/${cube.name}/${face}`);
      }
    }
  }
});

const conversionJava = {
  textures: { skin: 'demo:block/skin' },
  elements: [{ from: [2, 3, 4], to: [5, 8, 11], rotation: { origin: [1, 6, 9], axis: 'y', angle: 22.5 },
    faces: { north: { texture: '#skin', uv: [11, 2, 3, 7], rotation: 180 } } }],
};
const conversionGeo = {
  format_version: '1.12.0',
  'minecraft:geometry': [{ description: { identifier: 'geometry.fixture', texture_width: 32, texture_height: 64 },
    bones: [{ name: 'base', pivot: [-2, 4, 10], cubes: [{ origin: [-5, 3, 4], size: [3, 5, 7],
      pivot: [-1, 6, 9], rotation: [0, -22.5, 0], uv: { north: { uv: [6, 28], uv_size: [16, -20] } } }] }] }],
};
const conversionBb = {
  name: 'fixture', meta: { model_format: 'free', format_version: '4.10' }, resolution: { width: 32, height: 64 },
  outliner: ['cube'], textures: [{ id: '0' }],
  elements: [{ uuid: 'cube', from: [2, 3, 4], to: [5, 8, 11], origin: [1, 6, 9], rotation: [0, 22.5, 0],
    faces: { north: { texture: 0, uv: [6, 28, 22, 8] } } }],
};
const conversionInputs = { java: conversionJava, bedrock: conversionGeo, gecko: conversionGeo, bbmodel: conversionBb };

test('Geo export keeps named material bindings and resolves inherited cube inflation', async () => {
  const source = structuredClone(conversionGeo);
  const [bone] = source['minecraft:geometry'][0].bones;
  bone.inflate = 2;
  bone.cubes[0].uv.north.material_instance = 'glow';
  const result = await convertModel({ input: source, sourceFormat: 'gecko', targetFormat: 'bedrock' });
  const [cube] = result.outputs[0].model['minecraft:geometry'][0].bones[0].cubes;
  assert.equal(cube.inflate, 2);
  assert.equal(cube.uv.north.material_instance, 'glow');
  assert.deepEqual(result.outputs[0].textureSlots, { glow: 'glow' });
});

test('Blockbench rescale is preserved in Java and diagnosed for Geo', async () => {
  const source = structuredClone(conversionBb);
  source.elements[0].rescale = true;
  const java = await convertModel({ input: source, sourceFormat: 'bbmodel', targetFormat: 'java' });
  assert.equal(java.outputs[0].model.elements[0].rotation.rescale, true);
  const geo = await convertModel({ input: source, sourceFormat: 'bbmodel', targetFormat: 'bedrock' });
  assert.ok(geo.diagnostics.some(item => item.code === 'javaRescale'));
  assert.equal(geo.outputs.length, 0);
});

async function parseConversionFixture(format, model) {
  if (format === 'java') return (await parseJavaModel(model)).ir;
  if (format === 'bbmodel') return parseBbModel(model).ir;
  return parseGeoModel(model, { format }).ir;
}

function convertedFixtureVertex(cube) {
  const [east, height, depth] = cube.origin;
  const [pivotEast, , pivotDepth] = cube.pivot;
  const angle = cube.rotation[1] * Math.PI / 180;
  return [pivotEast + (east - pivotEast) * Math.cos(angle) + (depth - pivotDepth) * Math.sin(angle),
    height, pivotDepth - (east - pivotEast) * Math.sin(angle) + (depth - pivotDepth) * Math.cos(angle)];
}

for (const [sourceFormat, input] of Object.entries(conversionInputs)) {
  for (const targetFormat of Object.keys(conversionInputs).filter(format => format !== sourceFormat)) {
    test(`converts ${sourceFormat} to ${targetFormat} with the same posed vertex and UV corners`, async () => {
      const original = structuredClone(input);
      const report = await convertModel({ sourceFormat, targetFormat, input,
        textures: { layer0: 'demo:block/skin' } });
      assert.equal(report.outputs.length, 1, JSON.stringify(report.diagnostics));
      const { model, textureSlots } = report.outputs[0];
      const result = await parseConversionFixture(targetFormat, model);
      const [cube] = result.cubes;
      assert.deepEqual(cube.origin, [2, 3, 4]);
      assert.deepEqual(cube.size, [3, 5, 7]);
      assert.deepEqual(cube.pivot, [1, 6, 9]);
      assert.deepEqual(cube.rotation, [0, 22.5, 0]);
      const expectedVertex = [0.0104623706858376, 3, 3.997918905078476];
      convertedFixtureVertex(cube).forEach((coordinate, index) => assert.ok(Math.abs(coordinate - expectedVertex[index]) < 1e-12));
      const mapping = cube.uv.faces.north;
      assert.deepEqual(faceUvCorners(mapping).map(uv => uv.map((value, axis) => value / result.uvSize[axis])),
        [[3 / 16, 7 / 16], [11 / 16, 7 / 16], [11 / 16, 2 / 16], [3 / 16, 2 / 16]]);
      assert.equal(textureSlots[mapping.slot], sourceFormat === 'java' ? 'skin' : 'layer0');
      assert.deepEqual(input, original);
    });
  }
}

test('Geo Box UV reverses only when all oriented corners are equivalent', async () => {
  const source = structuredClone(conversionGeo);
  const [rawCube] = source['minecraft:geometry'][0].bones[0].cubes;
  rawCube.uv = [2, 5];
  rawCube.mirror = true;
  const [cube] = parseGeoModel(source).ir.cubes;
  const expanded = geoBoxFaces(cube);
  assert.deepEqual(faceUvCorners(expanded.down), [[12, 5], [15, 5], [15, 12], [12, 12]]);
  assert.deepEqual(faceUvCorners(expanded.east), [[19, 12], [12, 12], [12, 17], [19, 17]]);
  const perFace = { ...cube, uv: { kind: 'faces', faces: expanded } };
  assert.deepEqual(collapseGeoBoxUv(perFace), { kind: 'box', offset: [2, 5] });
  perFace.uv.faces.up.rotation = 180;
  assert.equal(collapseGeoBoxUv(perFace), null);
  const bb = (await convertModel({ input: source, sourceFormat: 'bedrock', targetFormat: 'bbmodel' })).outputs[0].model;
  const boxOnly = structuredClone(bb);
  Object.assign(boxOnly.elements[0], { box_uv: true, mirror_uv: true, uv_offset: [2, 5], faces: {} });
  const explicit = parseBbModel(bb).ir.cubes[0].uv.faces;
  const defaultFaces = parseBbModel(boxOnly).ir.cubes[0].uv.faces;
  for (const face of Object.keys(defaultFaces)) {
    assert.deepEqual(faceUvCorners(defaultFaces[face]), faceUvCorners(explicit[face]), face);
  }
  const restored = (await convertModel({ input: bb, targetFormat: 'bedrock' })).outputs[0];
  assert.equal(restored.model['minecraft:geometry'][0].bones[0].cubes[0].mirror, true);
  assert.deepEqual(restored.model['minecraft:geometry'][0].bones[0].cubes[0].uv, [2, 5]);
});

test('conversion reports incompatible features and keeps hierarchical Geo transforms', async () => {
  const source = structuredClone(conversionGeo);
  const geometry = source['minecraft:geometry'][0];
  const child = geometry.bones[0];
  child.parent = 'parent';
  child.rotation = [15, -10, 5];
  child.cubes[0].rotation = [10, -22.5, 0];
  geometry.bones.unshift({ name: 'parent', pivot: [-7, 3, 11], rotation: [15, 30, 0] });
  const blocked = await convertModel({ input: source, sourceFormat: 'gecko', targetFormat: 'java',
    features: { animations: true, dynamicMaterials: true } });
  assert.equal(blocked.status, 'unsupported');
  assert.deepEqual(blocked.outputs, []);
  for (const code of ['javaBone', 'javaElementRotation', 'animation', 'dynamicMaterial']) {
    assert.ok(blocked.diagnostics.some(item => item.code === code), code);
  }
  const preview = await convertModel({ input: source, sourceFormat: 'gecko', targetFormat: 'bbmodel' });
  const reloaded = parseBbModel(preview.outputs[0].model).ir;
  const parent = reloaded.bones.find(bone => bone.name === 'parent');
  const nested = reloaded.bones.find(bone => bone.name === 'base');
  assert.equal(nested.parent, parent.id);
  assert.deepEqual(parent.pivot, [7, 3, 11]);
  assert.deepEqual(parent.rotation, [15, -30, 0]);
  assert.deepEqual(nested.rotation, [15, 10, -5]);
  assert.deepEqual(reloaded.cubes[0].rotation, [10, 22.5, 0]);
  assert.equal((await convertModel({ input: source, targetFormat: 'java' })).diagnostics[0].code, 'sourceFormat');
});

test('converted child vertices retain their world positions under two nonzero pivots', async () => {
  const source = structuredClone(conversionGeo);
  const geometry = source['minecraft:geometry'][0];
  const child = geometry.bones[0];
  child.parent = 'parent';
  child.rotation = [-90, 0, 0];
  child.cubes[0].rotation = [0, 0, 0];
  geometry.bones.unshift({ name: 'parent', pivot: [-7, 3, 11], rotation: [0, 90, 0] });
  const conversion = await convertModel({ input: source, sourceFormat: 'bedrock', targetFormat: 'bbmodel' });
  const reloaded = parseBbModel(conversion.outputs[0].model).ir;
  const [cube] = reloaded.cubes;
  const bones = new Map(reloaded.bones.map(bone => [bone.id, bone]));
  let vertex = cube.origin;
  for (let bone = bones.get(cube.bone); bone; bone = bones.get(bone.parent)) {
    const [east, height, depth] = vertex.map((value, axis) => value - bone.pivot[axis]);
    const [pitch, yaw] = bone.rotation.map(angle => angle * Math.PI / 180);
    const pitchedHeight = height * Math.cos(pitch) - depth * Math.sin(pitch);
    const pitchedDepth = height * Math.sin(pitch) + depth * Math.cos(pitch);
    vertex = [east * Math.cos(yaw) + pitchedDepth * Math.sin(yaw), pitchedHeight,
      pitchedDepth * Math.cos(yaw) - east * Math.sin(yaw)].map((value, axis) => value + bone.pivot[axis]);
  }
  assert.deepEqual(vertex.map(value => Math.round(value * 1e9) / 1e9), [7, -2, 6]);
});

test('Geo conversion reports atlas work and splits mixed-face slots without copying unrelated faces', async () => {
  const model = structuredClone(conversionJava);
  model.textures.detail = 'demo:block/detail';
  model.elements[0].faces.up = { uv: [1, 3, 5, 8], texture: '#detail' };
  const request = { input: model, targetFormat: 'bedrock' };
  const review = await convertModel(request);
  assert.equal(review.status, 'manual');
  assert.deepEqual(review.diagnostics.find(item => item.code === 'geoTextureSlots').slots, ['skin', 'detail']);
  const split = await convertModel({ ...request, multiSlot: 'split' });
  assert.equal(split.status, 'approximate');
  assert.deepEqual(split.outputs.map(output => output.textureSlots), [{ layer0: 'skin' }, { layer0: 'detail' }]);
  assert.deepEqual(split.outputs.map(output => Object.keys(parseGeoModel(output.model).ir.cubes[0].uv.faces)), [['north'], ['up']]);
  model.elements[0].faces.up.rotation = 90;
  const quarterTurn = await convertModel({ ...request, multiSlot: 'split' });
  assert.equal(quarterTurn.status, 'manual');
  assert.equal(quarterTurn.diagnostics.find(item => item.code === 'geoUvRotation').face, 'up');
  assert.deepEqual(quarterTurn.outputs, []);
});

test('model conversion export requires confirmation for losses and publishes only new files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-model-convert-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const destination = path.join(root, 'output.geo.json');
  const service = createModelService({ userData: root, pickSave: async () => destination });
  const source = structuredClone(conversionJava);
  source.overrides = [{ predicate: { custom_model_data: 1 }, model: 'demo:item/other' }];
  const req = { input: source, targetFormat: 'bedrock' };
  const review = await service('exportModelConversion', req);
  assert.equal(review.value.status, 'approximate');
  assert.deepEqual(review.value.paths, []);
  assert.deepEqual(await fs.readdir(root), []);
  const saved = await service('exportModelConversion', { ...req, confirmLossy: true });
  assert.deepEqual(saved.value.paths, [destination]);
  assert.deepEqual(JSON.parse(await fs.readFile(destination, 'utf8')), saved.value.outputs[0].model);
  const original = await fs.readFile(destination, 'utf8');
  const conflict = await service('exportModelConversion', { ...req, confirmLossy: true });
  assert.equal(conflict.code, 'conflict');
  assert.equal(await fs.readFile(destination, 'utf8'), original);
});

test('Java to Blockbench resolves inherited textures and reports each unbound PNG slot', async () => {
  const parent = structuredClone(conversionJava);
  parent.textures.detail = 'demo:block/detail';
  parent.elements[0].faces.up = { uv: [1, 3, 5, 8], texture: '#detail' };
  const png = encodePng(1, 1, new Uint8Array([32, 64, 128, 255]));
  const request = {
    input: { parent: 'demo:block/template' },
    targetFormat: 'bbmodel',
    resolveParent: reference => reference === 'demo:block/template' ? parent : null,
  };
  const report = await convertModel({ ...request, resolveTexture: reference =>
    reference === 'demo:block/skin' ? { bytes: png } : null });
  assert.equal(report.status, 'approximate');
  assert.deepEqual(report.diagnostics.filter(item => item.code === 'bbTextureBinding').map(item => item.slot), ['detail']);
  const embedded = parseBbModel(report.outputs[0].model).embedded;
  assert.deepEqual(embedded.get('layer0'), png);
  assert.equal(embedded.has('layer1'), false);
  assert.equal((await convertModel({ ...request, resolveTexture: () => ({ bytes: png }) })).status, 'direct');
  const service = createModelService({ userData: os.tmpdir(), pickSave: () => assert.fail('Unconfirmed export opened the picker') });
  const review = await service('exportModelConversion', { input: parent, targetFormat: 'bbmodel' });
  assert.equal(review.value.status, 'approximate');
  assert.deepEqual(review.value.diagnostics.filter(item => item.code === 'bbTextureBinding').map(item => item.slot), ['skin', 'detail']);
  assert.deepEqual(review.value.paths, []);
});

test('all 355 CubeBricks models retain their geometry and slots through in-memory Blockbench saves', () => {
  const cubeBricks = require('../models/cubebricks-presets.cjs');
  const { parseBbModel, writeBbModel } = require('../models/bbmodel.cjs');
  assert.equal(cubeBricks.records.size, 355);
  let duplicateNames = 0;
  let locatorCount = 0;
  for (const id of cubeBricks.records.keys()) {
    const source = cubeBricks.sourceForPreset(id);
    const model = cubeBricks.load(id);
    assert.deepEqual(model.cubes, source.ir.cubes, id);
    const saved = parseBbModel(JSON.stringify(writeBbModel(model, source)), { name: id }).ir;
    for (const field of ['bones', 'cubes', 'locators', 'textureUv', 'formatVersion', 'edition']) assert.deepEqual(saved[field], model[field], `${id} ${field}`);
    locatorCount += model.locators?.length ?? 0;
    if (new Set(model.bones.map(bone => bone.name)).size < model.bones.length) {
      duplicateNames++;
      const geo = writeGeoModel(model);
      assert.equal(geo.format_version, '1.12.0');
      assert.equal(parseGeoModel(geo).ir.bones.length, model.bones.length, id);
    }
  }
  assert.equal(duplicateNames, 39);
  assert.equal(locatorCount, 119);
});

test('Blockbench box faces preserve explicit rectangles, rotations, slots and disabled faces', () => {
  const { parseBbModel } = require('../models/bbmodel.cjs');
  const model = parseBbModel({
    meta: { box_uv: true }, elements: [{ uuid: 'cube', from: [0, 0, 0], to: [4, 5, 6], uv_offset: [1, 2],
      faces: { north: { uv: [20, 19, 16, 15], texture: 1, rotation: 90 }, up: { texture: null }, west: { enabled: false } } }],
    outliner: ['cube'],
  }).ir.cubes[0].uv.faces;
  assert.deepEqual(model.north, { uv: [20, 19, 16, 15], slot: 'layer1', rotation: 90 });
  assert.deepEqual(model.east.uv, [1, 8, 7, 13]);
  assert.equal(model.up, undefined);
  assert.equal(model.west, undefined);
});

test('public model IPC rejects unapproved paths and only uses native picker targets', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-model-ipc-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const canonical = await fs.realpath(root);
  const file = path.join(canonical, 'arbitrary.json');
  await fs.writeFile(file, '{}');
  const source = await fs.readFile(path.join(__dirname, '../main.cjs'), 'utf8');
  const start = source.indexOf('let modelService;');
  const end = source.indexOf("ipcMain.handle('local-texture-drop'", start);
  const notesStart = source.indexOf('const {normalizeProjectNotes,');
  const notesEnd = source.indexOf('function packNotesTarget(', notesStart);
  const authorization = require('../models/model-project.cjs');
  const senderFrame = {};
  let handler;
  let recents = [];
  const requests = [];
  const service = async (action, req) => {
    requests.push([action, req]);
    return { ok: true, value: action === 'listModelProjects' ? { recentStandalone: recents } : null };
  };
  let notesChange;
  vm.runInNewContext(`${source.slice(notesStart, notesEnd)}\n${source.slice(start, end)}`, {
    require: name => {
      if (name === './models/model-project.cjs') return authorization;
      if (name === './models/index.cjs') return { createModelService: io => {
        notesChange = io.applyProjectNotesChange;
        return service;
      } };
      if (name === './project-notes.cjs') return require('../project-notes.cjs');
      return require(name);
    },
    withTextureIdentity: async (root, version, action) => {
      if (root !== canonical || version !== 'ok') throw new Error('unavailable pack');
      return action();
    },
    ipcMain: { handle: (channel, callback) => { assert.equal(channel, 'workbench:models'); handler = callback; } },
    window: { isDestroyed: () => false, webContents: { mainFrame: senderFrame } },
    app: { getPath: () => canonical },
  });
  const invoke = (action, req) => handler({ senderFrame }, action, req);
  assert.equal((await invoke('open', { mode: 'project', projectDir: root })).code, 'UNAUTHORIZED_PATH');
  const edited = notesChange({ notes: [], markers: [] }, { kind: 'saveNote', body: 'Model note' }, () => true);
  assert.equal(edited.notes[0].body, 'Model note');
  assert.match(edited.notes[0].id, /^[\da-f-]{36}$/);
  assert.deepEqual(requests.map(([action]) => action), ['listModelProjects']);
  recents = [{ path: canonical }];
  assert.equal((await invoke('open', { mode: 'project', projectDir: root })).ok, true);
  assert.equal(requests.at(-1)[1].projectDir, canonical);
  assert.equal((await invoke('open', { mode: 'pack', root, version: 'invalid' })).code, 'UNAUTHORIZED_PATH');
  for (const [action, req, field] of [
    ['open', { mode: 'file', filePath: file }, 'filePath'],
    ['bindTexture', { sourceMode: 'file', filePath: file }, 'filePath'],
    ['saveAs', { targetPath: file }, 'targetPath'],
  ]) {
    assert.equal((await invoke(action, req)).ok, true);
    assert.equal(requests.at(-1)[1][field], undefined);
  }
});

test('saving a Java pack model opened as one file retains its original texture path and reference', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-model-java-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const modelPath = path.join(root, 'assets/demo/models/item/sword.json');
  const texturePath = path.join(root, 'assets/demo/textures/item/blade.png');
  const localTexture = path.join(path.dirname(modelPath), 'sword.png');
  const raw = { textures: { layer0: 'demo:item/blade' } };
  const red = encodePng(1, 1, Uint8Array.of(255, 0, 0, 255));
  const blue = encodePng(1, 1, Uint8Array.of(0, 0, 255, 255));
  await fs.mkdir(path.dirname(modelPath), { recursive: true });
  await fs.mkdir(path.dirname(texturePath), { recursive: true });
  await fs.writeFile(modelPath, JSON.stringify(raw));
  await fs.writeFile(texturePath, red);
  await fs.writeFile(localTexture, red);
  const service = createModelService({ userData: root });
  const opened = await service('open', { mode: 'file', filePath: modelPath });
  assert.equal(opened.ok, true);
  assert.equal(opened.value.entry.slots.layer0.png, 'assets/demo/textures/item/blade.png');
  const request = {
    ...opened.value, expectedRev: opened.value.rev,
    textures: { layer0: { pngBytesBase64: blue.toString('base64') } },
  };
  const canonicalModel = await fs.realpath(modelPath);
  const rename = fs.rename;
  let failModelWrite = true;
  t.mock.method(fs, 'rename', async (source, target) => {
    if (target === canonicalModel && failModelWrite) {
      failModelWrite = false;
      throw new Error('interrupted model write');
    }
    return rename(source, target);
  });
  assert.equal((await service('save', request)).ok, false);
  assert.deepEqual(await fs.readFile(texturePath), red);
  const saved = await service('save', request);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(await fs.readFile(texturePath), blue);
  assert.deepEqual(await fs.readFile(localTexture), red);
  assert.deepEqual(JSON.parse(await fs.readFile(modelPath, 'utf8')), raw);
  assert.equal(saved.value.ir.textures.layer0, 'demo:item/blade');
  await fs.unlink(localTexture);
  const replacement = path.join(root, 'replacement.png');
  await fs.writeFile(replacement, red);
  const transparent = encodePng(1, 1, Uint8Array.of(0, 0, 0, 0));
  let current = saved.value;
  for (const [binding, expected] of [
    [{ sourceMode: 'blank', width: 1, height: 1 }, transparent],
    [{ sourceMode: 'file', filePath: replacement }, red],
  ]) {
    const candidate = await service('bindTexture', { ...binding, sessionId: current.sessionId, slot: 'layer0' });
    assert.equal(candidate.ok, true, JSON.stringify(candidate));
    assert.deepEqual(candidate.value.sheet, { png: 'assets/demo/textures/item/blade.png' });
    const result = await service('save', {
      ...current, expectedRev: current.rev,
      entry: { ...current.entry, slots: { ...current.entry.slots, layer0: candidate.value.sheet } },
      textures: { layer0: candidate.value },
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(JSON.parse(await fs.readFile(modelPath, 'utf8')), raw);
    assert.deepEqual(await fs.readFile(texturePath), expected);
    await assert.rejects(fs.access(localTexture), { code: 'ENOENT' });
    current = result.value;
  }
  const rebound = await service('bindTexture', { sessionId: current.sessionId, sourceMode: 'blank', slot: 'detail' });
  assert.equal(rebound.ok, true);
  const detailKey = 'assets/demo/textures/item/sword_detail.png';
  assert.equal(rebound.value.sheet.png, detailKey);
  const withDetail = await service('save', {
    ...current, expectedRev: current.rev,
    entry: { ...current.entry, slots: { ...current.entry.slots, detail: rebound.value.sheet } },
    textures: { detail: rebound.value },
  });
  assert.equal(withDetail.ok, true, JSON.stringify(withDetail));
  assert.deepEqual(JSON.parse(await fs.readFile(modelPath, 'utf8')).textures, {
    layer0: 'demo:item/blade', detail: 'demo:item/sword_detail',
  });
  assert.equal(withDetail.value.entry.slots.detail.png, detailKey);
  assert.deepEqual(await fs.readFile(path.join(root, detailKey)), Buffer.from(rebound.value.pngBytesBase64, 'base64'));
  const reopened = await service('open', { mode: 'file', filePath: modelPath });
  assert.equal(reopened.ok, true, JSON.stringify(reopened));
  assert.equal(reopened.value.slotSurfaces.find(surface => surface.slot === 'detail').textureKey, detailKey);
});

test('a Java face can load its direct namespaced PNG from an unpacked resource pack', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-model-java-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const modelPath = path.join(root, 'assets/demo/models/block/panel.json');
  const textureKey = 'assets/demo/textures/block/stone.png';
  const texturePath = path.join(root, textureKey);
  const png = encodePng(1, 1, Uint8Array.of(12, 34, 56, 255));
  await fs.mkdir(path.dirname(modelPath), { recursive: true });
  await fs.mkdir(path.dirname(texturePath), { recursive: true });
  await fs.writeFile(modelPath, JSON.stringify({ elements: [{
    from: [0, 0, 0], to: [16, 16, 16], faces: { north: { texture: 'demo:block/stone' } },
  }] }));
  await fs.writeFile(texturePath, png);
  const service = createModelService({ userData: root });
  const opened = await service('open', { mode: 'file', filePath: modelPath });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const slot = opened.value.ir.cubes[0].uv.faces.north.slot;
  const surface = opened.value.slotSurfaces.find(item => item.slot === slot);
  assert.equal(surface?.textureKey, textureKey);
  assert.equal(surface.pngBytesBase64, png.toString('base64'));
});

test('Java parent and texture chains round-trip unknown fields and display slots', async () => {
  const raw = { parent: 'example:block/outer', textures: { top: '#base', base: 'example:block/stone' }, extra: { keep: true },
    display: { gui: { rotation: [15, 40, 0], extension: true } } };
  const parents = {
    'example:block/outer': { parent: 'block/cube_all', textures: { all: '#top' } },
  };
  const parsed = await parseJavaModel(raw, { resolveParent: ref => parents[ref] });
  assert.equal(parsed.ir.textures.all, 'example:block/stone');
  assert.equal(parsed.ir.cubes.length, 1);
  assert.deepEqual(writeJavaModel(parsed.ir, parsed), raw);
  const edited = structuredClone(parsed.ir);
  edited.display.gui.translation[0] = 2;
  edited.cubes[0].rotation[1] = 22.5;
  edited.cubes[0].rescale = true;
  const output = writeJavaModel(edited, parsed);
  assert.equal(output.display.gui.extension, true);
  assert.deepEqual(output.elements[0].rotation, { origin: [8, 8, 8], axis: 'y', angle: 22.5, rescale: true });
  assert.deepEqual(output.extra, raw.extra);
});

test('Java rejects parent and texture cycles with named diagnostics', async () => {
  await assert.rejects(parseJavaModel({ parent: 'block/self' }, { resolveParent: () => ({ parent: 'block/self' }) }), { code: 'parentCycle' });
  await assert.rejects(parseJavaModel({ textures: { alpha: '#beta', beta: '#alpha' } }), { code: 'textureCycle' });
});

test('blockstates retain selectors, multipart conditions, rotations, UV lock and weights', async () => {
  const models = {
    'minecraft:block/post': { parent: 'block/cube_all', textures: { all: '#wood', wood: 'block/oak_planks' } },
    'minecraft:block/arm': { parent: 'block/post', textures: { wood: 'block/spruce_planks' },
      elements: [{ from: [2, 4, 6], to: [8, 10, 12], faces: { north: { texture: '#all', rotation: 90 } } }] },
  };
  const source = {
    variants: { 'facing=north,lit=true': [{ model: 'block/post', weight: 3 }, { model: 'block/arm', y: 90, uvlock: true }] },
    multipart: [
      { when: { AND: [{ OR: [{ facing: 'north|south' }, { lit: false }] }, { powered: '!false' }] }, apply: { model: 'block/arm' } },
      { when: { facing: 'east' }, apply: { model: 'block/missing' } },
    ],
  };
  const { branches, diagnostics } = await parseBlockstates(source, {
    state: { facing: 'north', lit: true, powered: true }, resolveModel: ref => models[ref],
  });
  assert.deepEqual(branches.map(branch => branch.matches), [true, true, false]);
  assert.deepEqual(branches[0].models.map(({ weight, y, uvlock }) => [weight, y, uvlock]), [[3, 0, false], [1, 90, true]]);
  const arm = branches[1].models[0].model;
  assert.equal(arm.textures.all, 'minecraft:block/spruce_planks');
  assert.deepEqual(arm.cubes[0].uv.faces.north, { slot: 'all', uv: [8, 6, 14, 12], rotation: 90 });
  assert.ok(diagnostics.some(item => item.code === 'missingModel'));
});

test('blockstate diagnostics retain missing texture and parent references alongside cyclic alternatives', async () => {
  const models = {
    'minecraft:block/missing': { parent: 'block/unknown', textures: { all: '#unknown' } },
    'minecraft:block/parent_cycle': { parent: 'block/parent_cycle' },
    'minecraft:block/texture_cycle': { textures: { all: '#all' } },
  };
  const result = await parseBlockstates({ variants: { '': Object.keys(models).map(model => ({ model })) } },
    { resolveModel: ref => models[ref] });
  assert.deepEqual(result.diagnostics.map(item => item.code), ['missingParent', 'missingTexture', 'parentCycle', 'textureCycle']);
  assert.ok(result.branches[0].models[0].model);
  assert.equal(result.branches[0].models[1].model, null);
});

test('conditional-only multipart opens and previews a compatible state by default', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-model-multipart-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const key = 'assets/demo/blockstates/wall.json';
  const files = new Map([[key, Buffer.from(JSON.stringify({ multipart: [
    { when: { facing: 'north|south' }, apply: { model: 'demo:block/post' } },
    { when: { facing: 'south' }, apply: { model: 'demo:block/south_arm' } },
    { when: { facing: 'north' }, apply: { model: 'demo:block/north_arm' } },
  ] }))]]);
  for (const name of ['post', 'south_arm', 'north_arm']) {
    files.set(`assets/demo/models/block/${name}.json`, Buffer.from(JSON.stringify({
      textures: { all: 'demo:block/stone' },
      elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { north: { texture: '#all' } } }],
    })));
  }
  files.set('assets/demo/textures/block/stone.png', encodePng(1, 1, Uint8Array.of(12, 34, 56, 255)));
  for (const [relativePath, bytes] of files) {
    const filePath = path.join(root, relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, bytes);
  }
  const service = createModelService({
    userData: root,
    readCreator: async () => ({ models: [] }),
    readPack: async (packRoot, version, fileKey) => files.get(fileKey) ?? null,
  });
  const packRequest = { root, version: 'current', key };
  for (const [action, request] of [
    ['previewPackModel', packRequest],
    ['open', { mode: 'file', filePath: path.join(root, key) }],
    ['open', { mode: 'pack', ...packRequest, blockState: { facing: 'south' } }],
  ]) {
    const opened = await service(action, request);
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.value.ir.cubes.length, 2);
    assert.ok(!opened.value.diagnostics.some(item => item.code === 'missingGeometry'));
    const parts = opened.value.ir.bones.map(bone => bone.name);
    assert.equal(parts[0], 'demo:block/post');
    const arms = request.blockState ? ['demo:block/south_arm'] : ['demo:block/north_arm', 'demo:block/south_arm'];
    assert.ok(arms.includes(parts[1]));
  }
});

test('Bedrock block previews connect geometry IDs and resolve material aliases through the atlas', () => {
  const geometry = { format_version: '1.12.0', 'minecraft:geometry': [{
    description: { identifier: 'geometry.panel' }, bones: [{ name: 'body', cubes: [{
      origin: [0, 0, 0], size: [4, 4, 4], uv: { north: { uv: [0, 0], material_instance: 'front' } },
    }] }],
  }] };
  const atlas = { texture_data: { panel: { textures: [{ path: 'textures/blocks/panel' }, 'textures/blocks/panel_alt'] } } };
  const definition = { 'minecraft:block': { components: {
    'minecraft:geometry': 'geometry.panel',
    'minecraft:material_instances': { front: 'panel_material', panel_material: { texture: '#face', render_method: 'alpha_test' } },
  }, permutations: [{ condition: 'query.block_state("on")', components: {
    'minecraft:material_instances': { front: { texture: 'textures/blocks/on' } },
  } }] } };
  const resolved = resolveBedrockBlock({ definition, geometries: [geometry], atlas, aliases: { face: 'panel' },
    evaluateCondition: condition => condition.includes('block_state') });
  assert.deepEqual(resolved.branches[0].materials.front.paths, ['textures/blocks/panel', 'textures/blocks/panel_alt']);
  assert.equal(resolved.branches[0].model.cubes[0].uv.faces.north.slot, 'front');
  assert.equal(resolved.active.model.textures.front, 'textures/blocks/on');
  const fallback = resolveBedrockBlock({ geometries: [geometry], atlas });
  assert.equal(fallback.branches[0].geometryId, 'geometry.panel');
  assert.equal(fallback.textures[0].alias, 'panel');
  assert.equal(fallback.diagnostics[0].code, 'missingBlockDefinition');
});

test('Java generated PNG extrusion traces internal alpha boundaries and does not serialize generated geometry', async () => {
  const data = new Uint8ClampedArray(3 * 3 * 4);
  for (let index = 0; index < 9; index++) if (index !== 4) data[index * 4 + 3] = 255;
  const raw = { parent: 'item/generated', textures: { layer0: 'example:item/ring' } };
  const parsed = await parseJavaModel(raw, { resolveImage: () => ({ width: 3, height: 3, data }) });
  assert.equal(parsed.ir.isExtrudedGenerated, true);
  assert.equal(parsed.ir.cubes.length, 9);
  assert.ok(parsed.ir.cubes.every(cube => cube.generatedExtrusion && cube.size[2] === 1));
  assert.deepEqual(writeJavaModel(parsed.ir, parsed), raw);
});

test('Bedrock legacy geometry preserves unknown shape fields and converts positions inversely', () => {
  const raw = { format_version: '1.8.0', 'geometry.test': { texturewidth: 64, textureheight: 32, bones: [
    { name: 'root', pivot: [0, 0, 2], arbitrary: 1, cubes: [{ origin: [1, 2, 3], size: [4, 5, 6], uv: [3, 4], extension: true }] },
  ] } };
  const parsed = parseGeoModel(raw);
  assert.deepEqual(parsed.ir.cubes[0].origin, [-5, 2, 3]);
  assert.deepEqual(writeGeoModel(parsed.ir, parsed), raw);
  const edited = structuredClone(parsed.ir);
  edited.cubes[0].origin[2] = 9;
  const changed = writeGeoModel(edited, parsed)['geometry.test'].bones[0];
  assert.deepEqual(changed.cubes[0].origin, [1, 2, 9]);
  assert.equal(changed.arbitrary, 1);
  assert.equal(changed.cubes[0].extension, true);
});

for (const formatVersion of ['1.12.0', '1.16.0', '1.21.0']) {
  test(`Bedrock/GeckoLib ${formatVersion} selects geometry and patches face UV independently`, () => {
    const raw = { format_version: formatVersion, 'minecraft:geometry': [
      { description: { identifier: 'geometry.other' }, untouched: true },
      { description: { identifier: 'geometry.chosen', texture_width: 64, texture_height: 32 },
        bones: [{ name: 'root', cubes: [{ origin: [0, 0, 0], size: [4, 4, 4], uv: { north: { uv: [4, 7], uv_size: [-4, 4], extension: true } } }] }] },
    ] };
    const parsed = parseGeoModel(raw, { geometryId: 'geometry.chosen', format: 'gecko' });
    assert.equal(parsed.ir.format, 'gecko');
    assert.deepEqual(parsed.ir.cubes[0].uv.faces.north.uv, [4, 7, 0, 11]);
    const edited = structuredClone(parsed.ir);
    edited.cubes[0].uv.faces.north.uv = [7, 8, 3, 12];
    const patched = writeGeoModel(edited, parsed);
    assert.deepEqual(patched['minecraft:geometry'][0], raw['minecraft:geometry'][0]);
    assert.deepEqual(patched['minecraft:geometry'][1].bones[0].cubes[0].uv.north, { uv: [7, 8], uv_size: [-4, 4], extension: true });
  });
}

test('offline entity presets resolve root and nested texture paths', () => {
  const presets = listPresets();
  assert.ok(presets.length >= 16);
  for (const preset of presets) {
    const model = loadPreset(preset.id);
    assert.ok(model.bones.length > 0);
    assert.ok(model.cubes.length > 0);
    assert.deepEqual(model.uvSize, preset.defaultUvSize);
    assert.deepEqual(model.textures, { layer0: 'layer0' });
    assert.deepEqual(preset.slots, Object.keys(model.textures));
  }
  assert.equal(matchPreset('assets/minecraft/textures/entity/zombie/zombie.png').id, 'zombie');
  assert.equal(matchPreset('textures/entity/player/slim/alex.png').id, 'player_slim');
  assert.equal(matchPreset('textures/item/stick.png'), null);
});

test('Java and Bedrock player skins use edition-specific bones and inflated outer layers', () => {
  const presets = new Map(listPresets().map(preset => [preset.id, preset]));
  for (const id of ['player_wide', 'player_slim', 'bedrock_player_wide', 'bedrock_player_slim']) {
    const model = loadPreset(id);
    const bedrock = id.startsWith('bedrock_');
    assert.equal(model.edition, bedrock ? 'bedrock' : 'java');
    assert.equal(presets.get(id).edition, model.edition);
    assert.deepEqual(model.bones.find(bone => bone.id === 'root').pivot, [0, bedrock ? 0 : 24, 0]);
    assert.deepEqual(model.cubes.filter(cube => cube.inflate > 0).map(cube => cube.inflate), [0.5, 0.25, 0.25, 0.25, 0.25, 0.25]);
    const arm = model.cubes.find(cube => cube.name === (bedrock ? 'leftArm' : 'left_arm'));
    const slim = id.endsWith('_slim');
    assert.deepEqual(arm.origin, [slim ? -7 : -8, bedrock && slim ? 11.5 : 12, -2]);
    assert.deepEqual(arm.uv.offset, [32, 48]);
  }
  assert.deepEqual(loadPreset('player_legacy').uvSize, [64, 32]);
});

test('the CubeBricks gallery covers every imported Java and Bedrock model', () => {
  const { listEntityTemplateCatalog } = require('../models/entity-presets.cjs');
  const { entries } = require('../models/cubebricks/catalog.json');
  const presets = new Map(listEntityTemplateCatalog().flatMap(family => Object.entries(family.editions)
    .flatMap(([edition, versions]) => versions.map(version => [version.presetId, edition]))));
  assert.deepEqual(['java', 'bedrock'].map(edition => entries.filter(entry => entry.edition === edition).length), [195, 160]);
  for (const entry of entries) {
    const id = `cubebricks_${entry.edition}_${entry.variant}`;
    assert.equal(presets.get(id), entry.edition);
    const model = loadPreset(id);
    assert.equal(model.edition, entry.edition);
    assert.deepEqual(model.uvSize, entry.texSize);
    assert.ok(model.cubes.length > 0, id);
  }
});

test('Blockbench model opens embedded PNG and preserves the original document on save', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-bbmodel-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, 'figure.bbmodel');
  const png = encodePng(1, 1, Buffer.from([1, 2, 3, 255])).toString('base64');
  const raw = {
    meta: { format_version: '4.10', model_format: 'bedrock', box_uv: true },
    resolution: { width: 16, height: 16 },
    elements: [{ uuid: 'cube', type: 'cube', from: [0, 0, 0], to: [4, 4, 4], uv_offset: [0, 0], extension: true }],
    outliner: [{ uuid: 'root', name: 'Root', children: [{ uuid: 'arm', name: 'Arm', children: ['cube'] }] }],
    textures: [{ name: 'skin.png', source: `data:image/png;base64,${png}` }],
    animations: [{ name: 'idle' }],
  };
  await fs.writeFile(filePath, JSON.stringify(raw));
  const service = createModelService({ userData: root });
  const opened = await service('open', { mode: 'file', filePath });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const { value: { sessionId, rev, ir, entry, slotSurfaces } } = opened;
  assert.equal(ir.format, 'bbmodel');
  assert.equal(ir.bones.find(bone => bone.id === 'arm').parent, 'root');
  assert.equal(ir.cubes[0].bone, 'arm');
  assert.equal(slotSurfaces[0].pngBytesBase64, png);
  const saved = await service('save', { sessionId, expectedRev: rev, ir, entry });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(JSON.parse(await fs.readFile(filePath, 'utf8')), raw);
  for (const [targetKind, filename] of [['java', 'figure.json'], ['bedrock', 'figure.geo.json']]) {
    const result = await service('saveAs', { targetKind, targetPath: path.join(root, filename), ir, entry,
      textures: { layer0: { pngBytesBase64: png } } });
    assert.equal(result.ok, true, JSON.stringify(result));
  }
});

test('a pack Blockbench model larger than the text limit can open, edit and save', async t => {
  const { randomBytes } = require('node:crypto');
  const project = require('../project.cjs');
  const { modelResourceLimit, textLimit, readFile } = require('../resource-sources.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-bbmodel-pack-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const version = '1.21.4';
  await project.create({ root, version, name: 'Blockbench Pack' });
  const key = 'assets/demo/models/large.bbmodel';
  const png = encodePng(1024, 1024, randomBytes(1024 * 1024 * 4)).toString('base64');
  const raw = {
    meta: { format_version: '4.10', model_format: 'free', box_uv: true },
    resolution: { width: 1024, height: 1024 },
    elements: [{ uuid: 'cube', type: 'cube', from: [0, 0, 0], to: [4, 4, 4], uv_offset: [0, 0] }],
    outliner: ['cube'],
    textures: [{ name: 'skin.png', source: `data:image/png;base64,${png}` }],
  };
  const bytes = Buffer.from(JSON.stringify(raw));
  assert.ok(bytes.length > textLimit);
  await project.importSourceResource(root, version, key, bytes);
  const service = createModelService({
    userData: root, readCreator: project.readCreator, writePackBatch: project.writeCreatorModelBatch,
    readPack: async (pack, gameVersion, resource) =>
      readFile(await project.locateResource(pack, gameVersion, resource), modelResourceLimit(resource)),
  });
  const opened = await service('open', { mode: 'pack', root, version, key });
  assert.equal(opened.ok, true, opened.code);
  assert.equal(opened.value.slotSurfaces[0].pngBytesBase64, png);
  const { sessionId, rev, ir, entry } = structuredClone(opened.value);
  ir.cubes[0].size[0] = 8;
  const saved = await service('save', { sessionId, expectedRev: rev, ir, entry });
  assert.equal(saved.ok, true, saved.code);
  const written = JSON.parse(await fs.readFile(await project.locateResource(root, version, key), 'utf8'));
  assert.equal(written.elements[0].to[0], 8);
  assert.equal(written.textures[0].source, raw.textures[0].source);
});

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { modelError, parseObject, emptyModel, validateModel } = require('./ir.cjs');
const { parseJavaModel, writeJavaModel } = require('./java-model.cjs');
const { parseBlockstates } = require('./blockstates.cjs');
const { parseBbModel, writeBbModel, bbModelToJava } = require('./bbmodel.cjs');
const { encodeAse, decodeAse } = require('../tools/aseprite.cjs');
const { parseGeoModel, writeGeoModel, resolveBedrockBlock, geometryList, geoBoxFaces } = require('./geo-model.cjs');
const { listPresets, loadPreset, matchPreset, listEntityTemplateCatalog, resolveEntityTemplate, originalVariant, generatePresetTexture, mapOriginalPlayerSkin } = require('./entity-presets.cjs');
const cubeBricks = require('./cubebricks-presets.cjs');
const { decodePng, encodePng } = require('../tools/codec.cjs');
const textureProject = require('../texture-project.cjs');
const { normalizeProjectNotes } = require('../project-notes.cjs');
const { convertModel, detectModelFormat } = require('./model-conversion.cjs');
const { parseJemModel } = require('./jem-model.cjs');
const { archiveEntries, oakSignId } = require('./cem-provider.cjs');

const projectFile = 'model.project.json';
const overlayPresets = require('./overlay-presets.json');
const { skinLayers } = require('./skin-layers.cjs');
const imageLimits = { maxPixels: 4096 ** 2, maxWidth: 4096, maxHeight: 4096 };
const imageKey = reference => resourceReference(reference, 'textures', '.png');
const modelKey = reference => resourceReference(reference, 'models', '.json');

function parseArchiveIndex(bytes) {
  const stringsOrComments = /"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g;
  const text = String(bytes).replace(stringsOrComments, token => token.startsWith('/') ? ' ' : token);
  return parseObject(text.replace(/"(?:\\[\s\S]|[^"\\])*"|,(?=\s*[}\]])/g, (token, offset) => {
    if (token !== ',') return token;
    let previous = offset - 1;
    while (previous >= 0 && /\s/.test(text[previous])) previous--;
    return previous >= 0 && !'[{,:'.includes(text[previous]) ? '' : token;
  }));
}

function overlayGeometryPreset(id, geometryRef, template) {
  if (!template) return geometryRef;
  const { edition, familyId, variantId } = template;
  if (id === 'armor_outer' || id === 'armor_inner') {
    if (/[_.]baby(?:$|:)/.test(variantId)) {
      if (edition === 'bedrock') return 'cubebricks_bedrock_humanoid.baby.armor';
      if (familyId === 'drowned') return 'cubebricks_java_drowned_baby.armor';
      if (familyId === 'piglin' || familyId === 'zombified_piglin') return 'cubebricks_java_piglin_baby.armor';
    }
    if (edition === 'bedrock' && id === 'armor_outer') return 'bedrock_armor';
  }
  if (edition === 'bedrock' && id === 'wolf_armor') return 'cubebricks_bedrock_wolf.armor';
  if (edition === 'java' && id === 'horse_saddle' && ['donkey', 'mule', 'zombie_horse'].includes(familyId)) {
    return `cubebricks_java_${familyId}.saddle`;
  }
  return geometryRef;
}

const javaFaceAxes = {
  south: [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  north: [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  east: [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  west: [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  up: [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
  down: [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
};

function quarterTurn(point, angle, turn) {
  const count = ((angle / 90) % 4 + 4) % 4;
  for (let index = 0; index < count; index++) point = turn(point);
  return point;
}

const quarterTurnX = ([x, y, z]) => [x, -z, y];
const quarterTurnY = ([x, y, z]) => [z, y, -x];
const axisDot = (left, right) => left.reduce((sum, value, index) => sum + value * right[index], 0);

function lockJavaFaceUv(face, mapping, x, y) {
  const [normal, sourceU, sourceV] = javaFaceAxes[face];
  const targetNormal = quarterTurn(quarterTurn(normal, -x, quarterTurnX), -y, quarterTurnY);
  const [, targetU, targetV] = Object.values(javaFaceAxes).find(([axis]) => axisDot(axis, targetNormal) === 1);
  const unrotate = axis => quarterTurn(quarterTurn(axis, y, quarterTurnY), x, quarterTurnX);
  const localU = unrotate(targetU), localV = unrotate(targetV);
  const transform = (u, v) => [u * axisDot(sourceU, localU) + v * axisDot(sourceU, localV),
    u * axisDot(sourceV, localU) + v * axisDot(sourceV, localV)];
  const [left, top, right, bottom] = mapping.uv;
  const [startU, startV] = transform(left - 8, top - 8).map(value => value + 8);
  const [endU, endV] = transform(right - 8, bottom - 8).map(value => value + 8);
  const keepU = Math.sign(right - left) === Math.sign(endU - startU);
  const keepV = Math.sign(bottom - top) === Math.sign(endV - startV);
  mapping.uv = [keepU ? startU : endU, keepV ? startV : endV, keepU ? endU : startU, keepV ? endV : startV];
  const angle = (mapping.rotation ?? 0) * Math.PI / 180;
  const [rotatedU, rotatedV] = transform(Math.cos(angle), Math.sin(angle));
  mapping.rotation = (360 - Math.round(Math.atan2(rotatedV, rotatedU) * 2 / Math.PI) * 90) % 360;
}

function resourceReference(reference, directory, extension) {
  const [namespace, resource] = reference.split(':');
  return `assets/${namespace}/${directory}/${resource}${extension}`;
}

function relativePath(value) {
  if (typeof value !== 'string' || !value || value.split('/').some(segment =>
    !segment || segment === '.' || segment === '..' ||
    /[\\:*?"<>|\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))) {
    throw modelError('invalidPath');
  }
  return value;
}

async function filesystemPath(root, key, create = false, skipLeaf = false) {
  const segments = relativePath(key).split('/');
  let current = await fs.realpath(root);
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    const directory = index < segments.length - 1;
    if (skipLeaf && !directory) break;
    let stat = await fs.lstat(current).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!stat && create && directory) {
      await fs.mkdir(current).catch(error => { if (error.code !== 'EEXIST') throw error; });
      stat = await fs.lstat(current);
    }
    if (stat && (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile()))) throw modelError('invalidPath');
  }
  return current;
}

async function atomicWrite(file, bytes) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx' });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function writeModelBatch(writes, finish) {
  const snapshots = await Promise.all(writes.map(async write => ({
    ...write, previous: await optionalRead(() => fs.readFile(write.target)),
  })));
  const written = [];
  try {
    for (const snapshot of snapshots) {
      await snapshot.prepare?.();
      await atomicWrite(snapshot.target, snapshot.bytes);
      written.push(snapshot);
    }
    return await finish?.();
  } catch (error) {
    const failures = [];
    for (const { target, previous } of written.reverse()) {
      try {
        if (previous === null) await fs.rm(target);
        else await atomicWrite(target, previous);
      } catch (failure) { failures.push(failure); }
    }
    if (failures.length) throw new AggregateError([error, ...failures], 'Model save rollback failed');
    throw error;
  }
}

function createModelIpcAuthorization(checkPack) {
  const directories = new Set();
  const files = new Set();
  const realpath = value => typeof value === 'string' ? fs.realpath(value).catch(() => null) : null;
  const samePath = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const reject = () => ({ ok: false, code: 'UNAUTHORIZED_PATH', messageKey: 'model.error.invalidPath' });
  return {
    async grant(value, directory) {
      const canonical = value && await realpath(value);
      if (canonical) (directory ? directories : files).add(samePath(canonical));
      return canonical ?? null;
    },
    async invoke(service, action, request) {
      const req = { ...request };
      if (action === 'saveAs') req.targetPath = undefined;
      if (action === 'exportModelConversion') req.destination = undefined;
      if (action === 'bindTexture' && req.sourceMode === 'file') req.filePath = undefined;
      if (action === 'open' && req.mode === 'file') {
        const file = await realpath(req.filePath);
        req.filePath = file && files.has(samePath(file)) ? file : undefined;
      }
      if (action === 'open' && req.mode === 'project' && req.projectDir !== undefined) {
        const directory = await realpath(req.projectDir);
        if (!directory) return reject();
        const identity = samePath(directory);
        if (!directories.has(identity)) {
          const recent = await service('listModelProjects');
          if (!recent.ok || !recent.value.recentStandalone.some(item =>
            typeof item.path === 'string' && samePath(item.path) === identity)) return reject();
        }
        req.projectDir = directory;
      }
      if (action === 'previewPackModel' || (action === 'open' && req.mode === 'pack') ||
          ((action === 'listModelProjects' || action === 'open') && req.root != null)) {
        try { await checkPack(req.root, req.version); }
        catch { return reject(); }
      }
      return service(action, req);
    },
  };
}

function normalizedEntry(entry) {
  if (!entry || typeof entry.id !== 'string' || typeof entry.name !== 'string' ||
      !['java', 'bedrock', 'gecko', 'preset', 'bbmodel'].includes(entry.format)) throw modelError('invalidProject');
  const result = { id: entry.id, name: entry.name, format: entry.format, slots: {} };
  if (entry.model !== undefined) result.model = relativePath(entry.model);
  if (entry.preset) {
    if (!loadPreset(entry.preset.id) || !Number.isInteger(entry.preset.revision)) throw modelError('invalidProject');
    result.preset = { id: entry.preset.id, revision: entry.preset.revision };
  }
  if (typeof entry.geometryId === 'string') result.geometryId = entry.geometryId;
  if (entry.notes !== undefined) result.notes = relativePath(entry.notes);
  if (entry.sourceLock) {
    const { edition, sourceId, revision, gameVersion, distribution, channel, digest, resourceKey, selectedRoot } = entry.sourceLock;
    if (!['java', 'bedrock'].includes(edition) || typeof sourceId !== 'string' || typeof revision !== 'string') throw modelError('invalidProject');
    result.sourceLock = { edition, sourceId, revision, gameVersion, distribution, channel, digest,
      ...(resourceKey && { resourceKey: relativePath(resourceKey) }),
      ...(typeof selectedRoot === 'string' && { selectedRoot: selectedRoot ? relativePath(selectedRoot) : '' }) };
  }
  if (entry.base) {
    const { id, resourceKey, state } = entry.base;
    if (typeof id !== 'string') throw modelError('invalidProject');
    result.base = { id, ...(resourceKey && { resourceKey: relativePath(resourceKey) }),
      ...(state && { state: structuredClone(state) }) };
  }
  if (entry.textureScale) {
    const { factor, sampling } = entry.textureScale;
    if (!Number.isFinite(factor) || factor <= 0 || !['nearest', 'bilinear'].includes(sampling)) throw modelError('invalidUv');
    result.textureScale = { factor, sampling };
  }
  if (entry.template && ['java', 'bedrock'].includes(entry.template.edition) &&
      typeof entry.template.familyId === 'string' && typeof entry.template.variantId === 'string') {
    const { familyId, variantId, edition, gameVersion, textureId, age, bodyType, state, climate } = entry.template;
    result.template = { familyId, variantId, edition, gameVersion: typeof gameVersion === 'string' ? gameVersion : null,
      ...(typeof textureId === 'string' && { textureId }), ...(age === 'baby' && { age }),
      ...(['large', 'small'].includes(bodyType) && { bodyType }), ...(typeof state === 'string' && { state }),
      ...(['cold', 'warm', 'temperate'].includes(climate) && { climate }) };
  }
  if (Array.isArray(entry.hiddenIds)) result.hiddenIds = entry.hiddenIds.filter(id => typeof id === 'string');
  if (entry.skinLayers?.revision === 1 && entry.skinLayers.parts && typeof entry.skinLayers.parts === 'object') {
    const parts = Object.fromEntries(['hat', 'jacket', 'left_sleeve', 'right_sleeve', 'left_pants', 'right_pants'].flatMap(part => {
      const value = entry.skinLayers.parts[part];
      if (!value || typeof value.boneId !== 'string' || !Array.isArray(value.cubeIds) ||
          typeof value.textureSlot !== 'string' || typeof value.visible !== 'boolean') return [];
      return [[part, { part, boneId: value.boneId, cubeIds: value.cubeIds.filter(id => typeof id === 'string'),
        textureSlot: value.textureSlot, visible: value.visible }]];
    }));
    result.skinLayers = { revision: 1, parts };
  }
  if (Array.isArray(entry.views)) result.views = entry.views.map(({ id, camera }) => ({
    id: String(id), camera: structuredClone(camera),
  }));
  result.slots = Object.fromEntries(Object.entries(entry.slots ?? {}).map(([slot, sheet]) => [slot, {
    png: relativePath(sheet.png), ...(sheet.ase && { ase: relativePath(sheet.ase) }),
    ...(sheet.rpmtex && { rpmtex: relativePath(sheet.rpmtex) }),
    ...(typeof sheet.label === 'string' && { label: sheet.label }),
  }]));
  if (entry.overlays !== undefined) {
    if (!Array.isArray(entry.overlays)) throw modelError('invalidProject');
    const ids = new Set();
    result.overlays = entry.overlays.map(instance => {
      const { instanceId, definitionRevision, definition, visible, slotBindings, geometry, state, missingSlots } = instance;
      const preset = overlayPresets.definitions.find(item => item.id === definition?.id);
      if (typeof visible !== 'boolean' ||
          typeof instanceId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(instanceId) || ids.has(instanceId) ||
          !slotBindings || Object.values(slotBindings).some(slot => typeof slot !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(slot))) {
        throw modelError('invalidProject');
      }
      ids.add(instanceId);
      if (!preset || ![1, overlayPresets.revision].includes(definitionRevision)) return { ...structuredClone(instance), unresolved: true };
      const snapshot = geometry && validateModel(structuredClone(geometry));
      const armorSnapshot = preset.id === snapshot?.id || preset.id === 'armor_outer' && snapshot?.id === 'bedrock_armor';
      if (definitionRevision === 1 && armorSnapshot && ['armor_outer', 'armor_inner'].includes(preset.id)) {
        const edition = result.template?.edition ?? result.sourceLock?.edition ??
          (result.format === 'bedrock' || /^(?:cubebricks_)?bedrock_/.test(result.preset?.id ?? '') ? 'bedrock' : snapshot.edition);
        const baseline = loadPreset(snapshot.id, { legacyArmor: true });
        const geometryId = edition === 'bedrock' && preset.id === 'armor_outer' ? 'bedrock_armor' : preset.id;
        const corrected = loadPreset(geometryId, { armorEdition: edition });
        if (snapshot.format === 'bbmodel') {
          const { uvWidth: width, uvHeight: height } = snapshot.textureUv?.layer0 ??
            { uvWidth: snapshot.uvSize[0], uvHeight: snapshot.uvSize[1] };
          const sizes = new Map([['layer0', { width, height, x: width / baseline.uvSize[0], y: height / baseline.uvSize[1] }]]);
          scaleTemplateMappings(baseline, sizes, true);
          scaleTemplateMappings(corrected, sizes);
        }
        snapshot.cubes = snapshot.cubes.map(cube => {
          const old = baseline.cubes.find(candidate => candidate.id === cube.id);
          return isDeepStrictEqual(cube, old) ? corrected.cubes.find(candidate => candidate.id === cube.id) ?? cube : cube;
        });
      }
      return { instanceId, definitionRevision: overlayPresets.revision, definition: preset, visible, slotBindings,
        ...(state && { state: Object.fromEntries(Object.entries(state).filter(([, value]) =>
          ['string', 'number', 'boolean'].includes(typeof value))) }),
        ...(Array.isArray(missingSlots) && { missingSlots: missingSlots.filter(slot => Object.values(slotBindings).includes(slot)) }),
        ...(snapshot && { geometry: snapshot }) };
    });
  }
  return result;
}

async function readProject(root) {
  const file = await filesystemPath(root, projectFile);
  const value = parseObject(await fs.readFile(file));
  if (![1, 2].includes(value.schema) || value.kind !== 'model-project' || typeof value.name !== 'string' ||
      typeof value.updatedAt !== 'string' || !Array.isArray(value.models)) throw modelError('invalidProject');
  return { ...value, models: value.models.map(entry => normalizedEntry({
    ...entry, base: entry.base ?? { id: entry.id },
  })) };
}

function encodeModel(ir, format, source, options) {
  const raw = format === 'java' ? writeJavaModel(ir, source, options)
    : format === 'bbmodel' ? encodeBbProjectModel(ir, source, options) : writeGeoModel(ir, source);
  return `${JSON.stringify(raw, null, 2)}\n`;
}

function renameSlots(ir, names) {
  const rename = slot => names.get(slot) ?? slot;
  const remap = record => Object.fromEntries(Object.entries(record).map(([slot, value]) => [rename(slot), value]));
  ir.textures = remap(ir.textures);
  if (ir.textureUv) ir.textureUv = remap(ir.textureUv);
  for (const cube of ir.cubes) {
    if (cube.uv.kind === 'faces') for (const face of Object.values(cube.uv.faces)) face.slot = rename(face.slot);
  }
}

function bbProjectSlots(raw) {
  const names = raw?._rpmSlotNames;
  if (Array.isArray(names) && names.length === raw.textures?.length && new Set(names).size === names.length &&
      names.every(name => typeof name === 'string' && /^[a-zA-Z0-9_-]+$/.test(name))) return names;
  return Array.isArray(raw?.textures) ? raw.textures.map((_, index) => `layer${index}`) : [];
}

function encodeBbProjectModel(ir, source, options) {
  const original = source?.raw;
  if (!options?.projectSlots && !original?._rpmSlotNames) return writeBbModel(ir, original ? source : null, options?.surfaces);
  const surfaces = options?.surfaces ?? new Map();
  const slots = [...new Set([...bbProjectSlots(original), ...Object.keys(ir.textures), ...surfaces.keys()])];
  const names = new Map(slots.map((slot, index) => [slot, `layer${index}`]));
  const native = structuredClone(ir);
  renameSlots(native, names);
  const previous = original ? parseBbModel(original) : null;
  const raw = writeBbModel(native, previous, new Map([...surfaces].map(([slot, image]) => [names.get(slot), image])));
  if (options?.projectSlots) raw._rpmSlotNames = slots;
  else delete raw._rpmSlotNames;
  return raw;
}

function imageData(bytes) {
  const image = decodePng(bytes, imageLimits);
  return { image, bytes };
}

function scaleTemplate(ir, surfaces, factor = 1, sampling = 'nearest') {
  if (!Number.isFinite(factor) || factor <= 0 || !['nearest', 'bilinear'].includes(sampling)) throw modelError('invalidUv');
  const sizes = new Map();
  for (const [slot, surface] of surfaces) {
    const input = surface.image;
    const width = Math.max(1, Math.round(input.width * factor));
    const height = Math.max(1, Math.round(input.height * factor));
    if (width > imageLimits.maxWidth || height > imageLimits.maxHeight) throw modelError('invalidUv');
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      if (sampling === 'nearest') {
        const start = (Math.floor((y + 0.5) * input.height / height) * input.width + Math.floor((x + 0.5) * input.width / width)) * 4;
        data.set(input.data.subarray(start, start + 4), offset);
        continue;
      }
      const sourceX = Math.max(0, Math.min(input.width - 1, (x + 0.5) * input.width / width - 0.5));
      const sourceY = Math.max(0, Math.min(input.height - 1, (y + 0.5) * input.height / height - 0.5));
      const left = Math.floor(sourceX), top = Math.floor(sourceY);
      const right = Math.min(left + 1, input.width - 1), bottom = Math.min(top + 1, input.height - 1);
      const dx = sourceX - left, dy = sourceY - top;
      const samples = [[left, top, (1 - dx) * (1 - dy)], [right, top, dx * (1 - dy)],
        [left, bottom, (1 - dx) * dy], [right, bottom, dx * dy]];
      let alpha = 0;
      const rgb = [0, 0, 0];
      for (const [sx, sy, weight] of samples) {
        const start = (sy * input.width + sx) * 4;
        const opacity = input.data[start + 3] * weight;
        alpha += opacity;
        for (let channel = 0; channel < 3; channel++) rgb[channel] += input.data[start + channel] * opacity;
      }
      data[offset + 3] = Math.round(alpha);
      for (let channel = 0; channel < 3; channel++) data[offset + channel] = alpha ? Math.round(rgb[channel] / alpha) : 0;
    }
    const old = ir.textureUv?.[slot];
    sizes.set(slot, { width, height, x: width / (old?.uvWidth ?? ir.uvSize[0]), y: height / (old?.uvHeight ?? ir.uvSize[1]) });
    surfaces.set(slot, { ...surface, image: { width, height, data }, bytes: encodePng(width, height, data) });
  }
  scaleTemplateMappings(ir, sizes);
  ir.textureUv = { ...ir.textureUv, ...Object.fromEntries([...sizes].map(([slot, { width, height }]) =>
    [slot, { uvWidth: width, uvHeight: height }])) };
  const primary = sizes.get('layer0') ?? sizes.values().next().value;
  if (primary) ir.uvSize = [primary.width, primary.height];
  ir.format = 'bbmodel';
}

function scaleTemplateMappings(ir, sizes, legacyArmor = false) {
  for (const cube of ir.cubes) {
    if (cube.uv.kind === 'box' && sizes.has('layer0')) {
      cube.uv = { kind: 'faces', faces: legacyArmor ? legacyArmorFaces(cube) : geoBoxFaces(cube) };
    }
    if (cube.uv.kind === 'faces') for (const map of Object.values(cube.uv.faces)) {
      const size = sizes.get(map.slot);
      if (size) map.uv = map.uv.map((value, index) => value * (index % 2 ? size.y : size.x));
    }
  }
}

function legacyArmorFaces(cube) {
  const [left, top] = cube.uv.offset;
  const [width, height, depth] = cube.size;
  const edge = top + depth, front = left + depth, side = front + width, back = side + depth;
  const rectangles = {
    west: [left, edge, front, edge + height], south: [front, edge, side, edge + height],
    east: [side, edge, back, edge + height], north: [back, edge, back + width, edge + height],
    up: [front, top, side, edge], down: [side, edge, side + width, top],
  };
  return Object.fromEntries(Object.entries(rectangles).map(([face, uv]) => [
    face, { slot: 'layer0', uv: cube.mirror ? rectangles[face === 'east' ? 'west' : face === 'west' ? 'east' : face] : uv,
      mirrorU: cube.mirror },
  ]));
}

function surfacePayload(slot, textureKey, data) {
  let ase;
  if (data.ase) {
    try { ase = decodeAse(data.ase).doc; }
    catch { ase = undefined; }
  }
  return {
    slot, textureKey, pngBytesBase64: data.bytes.toString('base64'),
    width: data.image.width, height: data.image.height,
    ...(data.rpmtexSnapshot && { rpmtex: data.rpmtexSnapshot }),
    ...(data.rpmtexMissing && { rpmtexMissing: true }),
    ...(ase ? { ase, aseBytesBase64: data.ase.toString('base64') } : {}),
  };
}

function flatTextureProject(slot, { width, height, data }) {
  return textureProject.encode({ doc: {
    width, height, layers: [{ id: 'base', name: slot, kind: 'layer', blend: 'normal',
      opacity: 1, visible: true, locked: false, parentId: null }],
    frames: [{ id: 'frame', durationMs: 200 }], tags: [],
    cels: [{ layerId: 'base', frameId: 'frame', bufferId: 'pixels', x: 0, y: 0, opacity: 1 }],
    buffers: [{ id: 'pixels', width, height, rgba: data }],
  } });
}

async function optionalRead(callback) {
  try { return await callback(); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function projectName(value) {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'model';
}

const cemFile = /\.(jem|jpm)$/i;
const modelStem = value => path.basename(value).replace(/(?:\.geo)?\.json$|\.(?:bbmodel|png|jem|jpm)$/i, '');
const fileModelFormat = value => /\.(bbmodel|jem|jpm)$/i.test(value) ? 'bbmodel' : /\.geo\.json$/i.test(value) ? 'bedrock' : 'java';
const fileTextureKey = (model, slot) => {
  if (slot.includes('/')) throw modelError('invalidPath');
  return relativePath(`${modelStem(model)}${slot === 'layer0' ? '' : `_${slot}`}.png`);
};
const packTexturePath = /^(?:[^/]+\/)?assets\/[a-z0-9_.-]+\/textures\/.+\.png$/;

function fileAssetRoot(file) {
  const index = file.toLowerCase().lastIndexOf(`${path.sep}assets${path.sep}`);
  return index > 0 ? file.slice(0, index) : null;
}

function fileSlotDestination(modelPath, format, assetRoot, slot) {
  const filename = fileTextureKey(modelPath, slot);
  const modelKey = assetRoot && path.relative(assetRoot, modelPath).split(path.sep).join('/');
  const assetModel = format === 'java' && /^assets\/([a-z0-9_.-]+)\/models\/(.+\.json)$/i.exec(modelKey || '');
  if (!assetModel) return { root: path.dirname(modelPath), key: filename };
  const directory = path.posix.dirname(assetModel[2]);
  const subpath = directory === '.' ? 'item' : directory.split('/').map(part =>
    /^[a-z0-9_.-]+$/.test(part) ? part : projectName(part)).join('/');
  const leaf = filename.slice(0, -4);
  const name = /^[a-z0-9_.-]+$/.test(leaf) ? leaf : projectName(leaf);
  return { root: assetRoot, key: `assets/${assetModel[1].toLowerCase()}/textures/${subpath}/${name}.png` };
}

function textureReference(key) {
  const resource = /^assets\/([^/]+)\/textures\/(.+)\.png$/i.exec(key);
  const reference = (resource ? `${resource[1]}:${resource[2]}` : `minecraft:${key.replace(/\.png$/i, '')}`).toLowerCase();
  if (!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(reference)) throw modelError('invalidReference', { ref: reference });
  return reference;
}

async function availablePath(root, key, owned, reserved) {
  const extension = key.endsWith('.geo.json') ? '.geo.json' : path.extname(key);
  const stem = key.slice(0, -extension.length);
  const available = async candidate => {
    if (reserved.has(candidate.toLowerCase())) return false;
    const file = await filesystemPath(root, candidate, false, candidate !== owned);
    if (candidate === owned) return true;
    const siblings = await optionalRead(() => fs.readdir(path.dirname(file))) ?? [];
    return !siblings.some(name => name.toLowerCase() === path.basename(candidate).toLowerCase());
  };
  if (owned && await available(owned)) return owned;
  for (let number = 1; ; number++) {
    const candidate = number === 1 ? key : `${stem}_${number}${extension}`;
    if (await available(candidate)) return candidate;
  }
}

function createModelService(io) {
  const sessions = new Map();
  const locks = new Map();
  const recentFile = path.join(io.userData, 'recentModelProjects.json');

  function serialize(key, callback) {
    const previous = locks.get(key) ?? Promise.resolve();
    const pending = previous.then(callback);
    const tail = pending.catch(() => {});
    locks.set(key, tail);
    return pending.finally(() => { if (locks.get(key) === tail) locks.delete(key); });
  }

  async function recent() {
    return await optionalRead(async () => JSON.parse(await fs.readFile(recentFile, 'utf8'))) ?? [];
  }

  async function remember(root, manifest) {
    return serialize(recentFile, async () => {
      const current = (await recent()).filter(item => item.path !== root);
      current.unshift({ path: root, name: manifest.name, updatedAt: manifest.updatedAt, modelCount: manifest.models.length });
      await fs.mkdir(io.userData, { recursive: true });
      await atomicWrite(recentFile, JSON.stringify(current.slice(0, 30), null, 2));
    });
  }

  function getSession(id) {
    const session = sessions.get(id);
    if (!session) throw modelError('missingSession');
    return session;
  }

  async function readPack(session, key, primary = false) {
    return io.readPack(session.root, session.version, relativePath(key), session.source, primary);
  }

  async function readDiskSide(pathname, session) {
    const roots = [session.projectRoot];
    if (session.assetRoot && (session.mode !== 'file' || pathname.startsWith('assets/'))) {
      roots.unshift(session.assetRoot);
    }
    for (const root of new Set(roots)) {
      if (!root) continue;
      const result = await optionalRead(async () => {
        const target = await filesystemPath(root, pathname);
        return { root, target, bytes: await fs.readFile(target) };
      });
      if (result) return result;
    }
    return null;
  }

  async function readSide(pathname, session) {
    if (session.archive) return session.archive.read(relativePath(pathname));
    if (session.mode === 'pack' || (session.mode === 'preset' && session.root)) return readPack(session, pathname);
    return (await readDiskSide(pathname, session))?.bytes ?? null;
  }

  async function readTextureReference(reference, session, slot) {
    const canonical = imageKey(reference);
    if (session.mode !== 'file') {
      const bytes = await readSide(canonical, session);
      return bytes ? { key: canonical, ...imageData(bytes) } : null;
    }
    const canonicalFile = await readDiskSide(canonical, session);
    if (canonicalFile) return { key: canonical, ...imageData(canonicalFile.bytes), file: canonicalFile };
    const candidates = [`${reference.split(':')[1]}.png`, path.posix.basename(canonical)];
    if (slot && session.modelPath && !/[\\/:\x00-\x1f*?"<>|]/.test(slot)) {
      candidates.unshift(fileTextureKey(session.modelPath, slot));
    }
    for (const key of new Set(candidates)) {
      const file = await readDiskSide(key, session);
      if (file) return { key, ...imageData(file.bytes), file };
    }
    return null;
  }

  async function parseSource(bytes, format, session, options) {
    if (cemFile.test(session.modelPath ?? '')) {
      const modelRef = session.assetRoot && session.mode === 'file'
        ? path.relative(session.assetRoot, session.modelPath).split(path.sep).join('/')
        : session.mode === 'file' ? path.basename(session.modelPath) : session.modelPath;
      return parseJemModel(bytes, { ...options, modelRef, read: key => readSide(key, session) });
    }
    if (format === 'bbmodel') {
      const parsed = parseBbModel(bytes, options);
      const names = new Map(bbProjectSlots(parsed.raw).map((name, index) => [`layer${index}`, name]));
      renameSlots(parsed.ir, names);
      parsed.embedded = new Map([...parsed.embedded].map(([slot, data]) => [names.get(slot) ?? slot, data]));
      return parsed;
    }
    if (format !== 'java') return parseGeoModel(bytes, { ...options, format });
    return parseJavaModel(bytes, {
      ...options,
      resolveParent: reference => readSide(modelKey(reference), session),
      resolveImage: async reference => {
        return (await readTextureReference(reference, session))?.image ?? null;
      },
    });
  }

  async function openBlockstate(bytes, session, req, entry) {
    const parsed = await parseBlockstates(bytes, {
      state: req.blockState, defaultMultipartState: true, resolveModel: reference => readSide(modelKey(reference), session),
      resolveImage: async reference => (await readTextureReference(reference, session))?.image,
    });
    const variant = parsed.branches.find(branch => branch.kind === 'variant' && branch.matches);
    let branches = parsed.branches.filter(branch => branch === variant ||
      (branch.kind === 'multipart' && (parsed.state === undefined ? !branch.when : branch.matches)));
    const branchOffsets = new Map();
    if (!req.blockState) {
      const variantBranches = parsed.branches.filter(b => b.kind === 'variant' && b.models?.[0]?.model && b.when);
      const head = variantBranches.find(b => b.when.part === 'head' && (b.when.facing === 'north' || !b.when.facing))
        ?? variantBranches.find(b => b.when.part === 'head');
      const foot = head && (variantBranches.find(b => b.when.part === 'foot' && b.when.facing === head.when.facing)
        ?? variantBranches.find(b => b.when.part === 'foot'));
      if (head && foot) {
        branches = [head, foot];
        branchOffsets.set(head, { bone: 'head', offset: [0, 0, 0] });
        branchOffsets.set(foot, { bone: 'foot', offset: [0, 0, 16] });
      } else {
        const lower = variantBranches.find(b => b.when.half === 'lower' && b.when.open !== 'true' && b.when.hinge !== 'right')
          ?? variantBranches.find(b => b.when.half === 'lower');
        const upper = lower && (variantBranches.find(b => b.when.half === 'upper' && b.when.facing === lower.when.facing && b.when.open !== 'true' && b.when.hinge !== 'right')
          ?? variantBranches.find(b => b.when.half === 'upper'));
        if (lower && upper) {
          branches = [lower, upper];
          branchOffsets.set(lower, { bone: 'lower', offset: [0, 0, 0] });
          branchOffsets.set(upper, { bone: 'upper', offset: [0, 16, 0] });
        }
      }
    }
    const ir = emptyModel('bbmodel', entry.name);
    for (const [index, branch] of branches.entries()) {
      const alternative = branch.models[req.blockAlternatives?.[index] ?? 0];
      if (!alternative?.model) continue;
      const { model, x, y } = alternative;
      const quarterTurns = Number.isInteger(x / 90) && Number.isInteger(y / 90);
      const custom = branchOffsets.get(branch);
      const bone = custom?.bone ?? `state-part-${index}`;
      const [ox, oy, oz] = custom?.offset ?? [0, 0, 0];
      ir.bones.push({ id: bone, name: custom ? bone : alternative.ref, parent: null, pivot: [8 + ox, 8 + oy, 8 + oz], rotation: [-x, -y, 0] });
      for (const [slot, reference] of Object.entries(model.textures)) ir.textures[`${bone}-${slot}`] = reference;
      for (const cube of model.cubes) {
        const copy = structuredClone(cube);
        if (ox || oy || oz) {
          copy.origin = [copy.origin[0] + ox, copy.origin[1] + oy, copy.origin[2] + oz];
          if (copy.pivot) copy.pivot = [copy.pivot[0] + ox, copy.pivot[1] + oy, copy.pivot[2] + oz];
        }
        if (copy.uv.kind === 'faces') {
          for (const [face, mapping] of Object.entries(copy.uv.faces)) {
            mapping.slot = `${bone}-${mapping.slot}`;
            if (alternative.uvlock && quarterTurns) lockJavaFaceUv(face, mapping, x, y);
          }
        }
        ir.cubes.push({ ...copy, id: `${bone}-${copy.id}`, bone });
      }
      if (alternative.uvlock && !quarterTurns) {
        parsed.diagnostics.push({ code: 'blockstateUvLockPreview', vars: { ref: alternative.ref } });
      }
    }
    if (!ir.cubes.length) parsed.diagnostics.push({ code: 'missingGeometry' });
    return { ir, diagnostics: parsed.diagnostics.map(item => ({ messageKey: `model.error.${item.code}`, ...item })),
      blockstate: parsed.branches.map(branch => ({ ...branch, models: branch.models.map(({ model, ...item }) =>
        ({ ...item, missingGeometry: !model })) })) };
  }

  async function openBedrockBlock(raw, session, req, entry) {
    const parts = session.modelPath.split(path.sep);
    const blockDirectory = parts.lastIndexOf('blocks');
    const contentRoot = blockDirectory > 0 ? parts.slice(0, blockDirectory).join(path.sep) : session.projectRoot;
    const resourceRoot = path.dirname(contentRoot);
    const roots = [contentRoot];
    if (path.basename(resourceRoot) === 'behavior_packs') {
      const sibling = path.join(path.dirname(resourceRoot), 'resource_packs', path.basename(contentRoot));
      const selected = await optionalRead(() => fs.realpath(sibling));
      if (selected) roots.push(selected);
    }
    const geometries = [];
    const textureData = {};
    for (const root of roots) {
      for (const directory of ['models', 'models/blocks']) {
        const folder = path.dirname(await filesystemPath(root, `${directory}/entry`, false, true));
        const files = await optionalRead(() => fs.readdir(folder, { withFileTypes: true }));
        for (const file of files ?? []) {
          if (!file.isFile() || !file.name.endsWith('.json')) continue;
          const target = await filesystemPath(root, `${directory}/${file.name}`);
          geometries.push(await fs.readFile(target));
        }
      }
      const atlas = await optionalRead(async () => parseObject(await fs.readFile(await filesystemPath(root, 'textures/terrain_texture.json'))));
      Object.assign(textureData, atlas?.texture_data);
    }
    const result = resolveBedrockBlock({ definition: raw, geometries, atlas: textureData });
    const selected = result.branches[req.blockAlternatives?.[0] ?? 0];
    const ir = selected?.model ?? emptyModel('bedrock', entry.name);
    const embedded = new Map();
    for (const [slot, reference] of Object.entries(ir.textures)) {
      const key = reference.endsWith('.png') ? reference : `${reference}.png`;
      for (const root of roots.toReversed()) {
        const texture = await optionalRead(() => readDiskSide(key, { projectRoot: root }));
        if (texture) {
          embedded.set(slot, texture.bytes);
          break;
        }
      }
      if (!embedded.has(slot)) result.diagnostics.push({ code: 'missingTexture', vars: { slot } });
      delete ir.textures[slot];
    }
    return { ir, embedded,
      diagnostics: result.diagnostics.map(item => ({ messageKey: `model.error.${item.code}`, ...item })) };
  }

  async function openArchiveBedrockBlock(raw, session, req) {
    const geometries = [...new Set((await archiveGeometryIndex(session.archive)).values())];
    const diagnostics = [];
    const atlas = await readArchiveIndex(session.archive, 'textures/terrain_texture.json', diagnostics);
    const resolved = resolveBedrockBlock({ definition: raw, geometries, atlas });
    const permutation = req.blockState?.permutation ?? 0;
    const index = typeof permutation === 'string' && /^\d+$/.test(permutation) ? Number(permutation) : permutation;
    if (!Number.isSafeInteger(index) || !resolved.branches[index]) throw modelError('missingModel');
    const ir = resolved.branches[index].model ?? emptyModel('bedrock', 'block');
    const embedded = new Map();
    for (const [slot, reference] of Object.entries(ir.textures)) {
      const key = reference.endsWith('.png') ? reference : `${reference}.png`;
      const bytes = await readSide(key, session);
      if (bytes) embedded.set(slot, bytes);
      else resolved.diagnostics.push({ code: 'missingTexture', vars: { slot } });
    }
    return { ir, embedded, diagnostics: [...diagnostics, ...resolved.diagnostics.map(item => ({ messageKey: `model.error.${item.code}`, ...item }))] };
  }

  const archiveGeometryIndexes = new Map();
  function archiveGeometryIndex(archive) {
    const cacheKey = JSON.stringify([archive.ref, archive.root]);
    if (!archiveGeometryIndexes.has(cacheKey)) {
      const build = (async () => {
        const geometries = new Map();
        for (const key of archive.keys.filter(name => /^models\/.+\.json$/i.test(name))) {
          const bytes = await archive.read(key);
          let model;
          try { model = parseObject(bytes); } catch { continue; }
          for (const { id } of geometryList(model)) if (id && !geometries.has(id)) geometries.set(id, model);
        }
        return geometries;
      })().catch(error => {
        archiveGeometryIndexes.delete(cacheKey);
        throw error;
      });
      if (archiveGeometryIndexes.size >= 3) archiveGeometryIndexes.delete(archiveGeometryIndexes.keys().next().value);
      archiveGeometryIndexes.set(cacheKey, build);
    }
    return archiveGeometryIndexes.get(cacheKey);
  }

  async function readArchiveIndex(archive, key, diagnostics) {
    if (!archive.keys.includes(key)) return {};
    try {
      return parseArchiveIndex(await archive.read(key));
    } catch {
      diagnostics.push({ code: 'invalidJson', messageKey: 'model.error.invalidJson', vars: { key } });
      return {};
    }
  }

  async function openJavaItemDefinition(definition, key, session, entry) {
    const namespace = key.split('/')[1];
    const composite = ['minecraft:composite', 'composite'].includes(definition?.type);
    const ir = emptyModel('java', entry.name);
    const diagnostics = [];
    const slots = new Map();
    const pending = [definition];
    let modelIndex = 0;
    while (pending.length) {
      const child = pending.pop();
      if (['minecraft:composite', 'composite'].includes(child?.type) && Array.isArray(child.models) && child.models.length) {
        for (const model of child.models.toReversed()) pending.push(model);
        continue;
      }
      if (!['minecraft:model', 'model'].includes(child?.type) || typeof child.model !== 'string') {
        diagnostics.push({ code: 'unsupportedJavaItemModel', messageKey: 'model.error.invalidAction',
          vars: { type: child?.type, key } });
        continue;
      }
      const reference = child.model.includes(':') ? child.model : `${namespace}:${child.model}`;
      let parsed;
      try {
        const model = await readSide(modelKey(reference), session);
        if (!model) throw modelError('missingModel');
        parsed = await parseSource(model, 'java', session, { name: entry.name, reference });
      } catch (error) {
        if (!composite && error.code !== 'missingModel') throw error;
        diagnostics.push({ code: error.code ?? 'missingModel', messageKey: error.messageKey ?? 'model.error.missingModel',
          vars: { ...error.vars, ref: reference } });
        continue;
      }
      if (!composite) return parsed;
      if (modelIndex === 0) ir.display = parsed.ir.display;
      const names = new Map();
      for (const [slot, texture] of Object.entries(parsed.ir.textures)) {
        if (!slots.has(texture)) slots.set(texture, `layer${slots.size}`);
        names.set(slot, slots.get(texture));
      }
      for (const cube of parsed.ir.cubes) {
        for (const { slot } of Object.values(cube.uv.faces)) {
          if (!names.has(slot)) names.set(slot, `part${modelIndex}-${slot}`);
        }
      }
      renameSlots(parsed.ir, names);
      Object.assign(ir.textures, parsed.ir.textures);
      for (const cube of parsed.ir.cubes) {
        delete cube.generatedExtrusion;
        ir.cubes.push({ ...cube, id: `part${modelIndex}-${cube.id}` });
      }
      diagnostics.push(...parsed.diagnostics);
      modelIndex++;
    }
    if (!ir.cubes.length) diagnostics.push({ code: 'missingGeometry', messageKey: 'model.error.missingGeometry' });
    return { ir: validateModel(ir), diagnostics, sourceFormat: 'java-item-definition' };
  }

  async function openArchiveDefinition(key, bytes, session, entry, archiveVariant) {
    const diagnostics = [];
    const isIndex = key === 'blocks.json' || key === 'textures/item_texture.json';
    let raw;
    try {
      raw = isIndex ? parseArchiveIndex(bytes) : parseObject(bytes);
    } catch (error) {
      if (!isIndex) throw error;
      diagnostics.push({ code: 'invalidJson', messageKey: 'model.error.invalidJson', vars: { key } });
      raw = {};
    }
    if (/\/items\//.test(key) && session.archive.ref.edition === 'java') {
      return openJavaItemDefinition(raw.model, key, session, entry);
    }
    const entity = raw['minecraft:client_entity']?.description;
    if (entity) {
      const variants = Object.entries(entity.geometry ?? {});
      const [alias, identifier] = variants.find(([name]) => name === (archiveVariant ?? 'default')) ?? variants[0] ?? [];
      const model = identifier && (await archiveGeometryIndex(session.archive)).get(identifier);
      if (model) {
        const parsed = parseGeoModel(model, { name: entry.name, geometryId: identifier, format: 'bedrock' });
        const texture = entity.textures?.[alias] ?? entity.textures?.default ?? Object.values(entity.textures ?? {})[0];
        const png = typeof texture === 'string' && await readSide(texture.endsWith('.png') ? texture : `${texture}.png`, session);
        return { ...parsed, embedded: new Map(png ? [['layer0', png]] : []),
          diagnostics: png ? [] : [{ code: 'missingTexture', messageKey: 'model.error.missingTexture' }] };
      }
    }
    const atlasItem = key === 'textures/item_texture.json';
    const icon = atlasItem ? archiveVariant : raw['minecraft:item']?.components?.['minecraft:icon'];
    if (icon) {
      const alias = typeof icon === 'string' ? icon : icon.textures?.default ?? icon.texture;
      const atlas = atlasItem ? raw : await readArchiveIndex(session.archive, 'textures/item_texture.json', diagnostics);
      const texture = atlas.texture_data?.[alias]?.textures;
      const candidate = Array.isArray(texture) ? texture[0] : texture;
      const reference = candidate?.path ?? candidate;
      const png = typeof reference === 'string' && await readSide(reference.endsWith('.png') ? reference : `${reference}.png`, session);
      if (png) {
        const image = imageData(png).image;
        const parsed = await parseJavaModel({ parent: 'minecraft:item/generated', textures: { layer0: 'minecraft:item/icon' } },
          { name: entry.name, resolveImage: () => image });
        return { ...parsed, embedded: new Map([['layer0', png]]) };
      }
    }
    if (key === 'blocks.json' && typeof archiveVariant === 'string' && raw[archiveVariant]) {
      const textures = raw[archiveVariant]?.textures;
      const atlas = await readArchiveIndex(session.archive, 'textures/terrain_texture.json', diagnostics);
      const embedded = new Map();
      const elements = { from: [0, 0, 0], to: [16, 16, 16], faces: {} };
      for (const face of ['north', 'south', 'east', 'west', 'up', 'down']) {
        const alias = typeof textures === 'string' ? textures : textures?.[face] ?? textures?.side;
        const paths = atlas.texture_data?.[alias]?.textures;
        const first = Array.isArray(paths) ? paths[0] : paths;
        const reference = first?.path ?? first;
        const png = typeof reference === 'string' && await readSide(reference.endsWith('.png') ? reference : `${reference}.png`, session);
        if (!png) continue;
        embedded.set(face, png);
        elements.faces[face] = { texture: `#${face}` };
      }
      if (embedded.size) {
        const parsed = await parseJavaModel({ textures: Object.fromEntries([...embedded.keys()].map(face => [face, `minecraft:block/${face}`])),
          elements: [elements] }, { name: entry.name });
        return { ...parsed, embedded };
      }
    }
    return { ir: emptyModel(entry.format, entry.name), diagnostics: [...diagnostics, {
      code: 'missingGeometry', messageKey: 'model.error.missingGeometry',
    }] };
  }

  async function addSurfaces(session) {
    const overlaySlots = new Set((session.entry.overlays ?? []).flatMap(instance => Object.values(instance.slotBindings)));
    for (const [slot, sheet] of Object.entries(session.entry.slots)) {
      let rpmtex, rpmtexSnapshot, ase;
      if (sheet.rpmtex) {
        try {
          rpmtex = await readSide(sheet.rpmtex, session);
        } catch (error) {
          if (error.code && !error.messageKey && error.code !== 'ENOENT') throw error;
        }
        if (rpmtex) {
          try { rpmtexSnapshot = textureProject.decode(rpmtex); }
          catch { rpmtexSnapshot = undefined; }
        }
        if (!rpmtexSnapshot) {
          rpmtex = undefined;
          session.missingSlotProjects.set(slot, sheet.rpmtex);
        }
      }
      if (sheet.ase) {
        try {
          ase = await readSide(sheet.ase, session);
        } catch (error) {
          if (error.code && !error.messageKey && error.code !== 'ENOENT') throw error;
        }
        if (ase) {
          try { decodeAse(ase); }
          catch {
            if (!session.missingSlotProjects.has(slot)) session.opaqueAseSlots.add(slot);
            ase = undefined;
          }
        }
        if (!ase && !session.missingSlotProjects.has(slot)) session.missingSlotProjects.set(slot, sheet.ase);
      }
      let png = await readSide(sheet.png, session) ?? session.sourceModel?.embedded?.get(slot);
      if (!png && rpmtexSnapshot) {
        const preview = textureProject.getExporter('flatten')(rpmtexSnapshot, { frameId: rpmtexSnapshot.doc.frames[0].id });
        png = encodePng(preview.width, preview.height, preview.pixels);
      }
      if (!png) continue;
      try {
        session.surfaces.set(slot, { ...imageData(png), key: sheet.png, ase, rpmtex, rpmtexSnapshot });
      } catch (error) {
        if (!overlaySlots.has(slot)) throw error;
      }
    }
    for (const [slot, bytes] of session.sourceModel?.embedded ?? []) {
      if (session.surfaces.has(slot)) continue;
      let key = session.mode === 'pack' ? `assets/minecraft/textures/model-project/${session.entry.id}-${slot}.png` : `textures/${slot}.png`;
      let ase;
      if (session.mode === 'file' && session.entry.format === 'bbmodel') {
        key = fileSlotDestination(session.modelPath, session.entry.format, session.assetRoot, slot).key;
        const aseKey = `${key.slice(0, -4)}.ase`;
        ase = await readSide(aseKey, session);
        if (ase) session.entry.slots[slot] = { png: key, ase: aseKey };
      }
      session.entry.slots[slot] ??= { png: key };
      session.surfaces.set(slot, { ...imageData(bytes), key, ase });
    }
    if (session.mode === 'file' && session.modelPath && !['java', 'bbmodel'].includes(session.entry.format)) {
      const prefix = `${modelStem(session.modelPath)}_`;
      const files = await fs.readdir(session.projectRoot, { withFileTypes: true });
      for (const file of files) {
        if (file.isFile() && file.name.startsWith(prefix) && file.name.endsWith('.png')) {
          const slot = file.name.slice(prefix.length, -4);
          if (slot && !Object.hasOwn(session.ir.textures, slot)) Object.defineProperty(session.ir.textures, slot,
            { value: file.name, enumerable: true, writable: true, configurable: true });
        }
      }
      if (!Object.hasOwn(session.ir.textures, 'layer0')) {
        const keys = [fileTextureKey(session.modelPath, 'layer0'), `${projectName(modelStem(session.modelPath))}_layer0.png`];
        const key = keys.find(key => files.some(file => file.isFile() && file.name === key));
        if (key) session.ir.textures.layer0 = key;
      }
    }
    for (const [slot, reference] of Object.entries(session.ir.textures)) {
      if (session.surfaces.has(slot)) continue;
      let surface;
      if (reference.includes(':')) surface = await readTextureReference(reference, session, slot);
      else if (session.mode === 'file') {
        const keys = [reference, fileTextureKey(session.modelPath, slot), `${modelStem(session.modelPath)}_${slot}.png`];
        for (const key of new Set(keys)) {
          const file = await readDiskSide(key, session);
          if (!file) continue;
          surface = { key, ...imageData(file.bytes), file };
          break;
        }
      }
      if (!surface) continue;
      const sheet = { png: surface.key };
      if (session.mode === 'file') {
        if (surface.file) session.resolvedSlotFiles.set(slot, {
          root: surface.file.root, target: surface.file.target, key: surface.key, reference,
        });
        const aseKey = `${surface.key.slice(0, -4)}.ase`;
        const ase = await readSide(aseKey, session);
        if (ase) { sheet.ase = aseKey; surface.ase = ase; }
      }
      Object.defineProperty(session.entry.slots, slot, { value: sheet, enumerable: true, writable: true, configurable: true });
      session.surfaces.set(slot, surface);
    }
    if (session.entry.format === 'preset' && !session.surfaces.has('layer0')) {
      const [width, height] = session.ir.uvSize;
      const key = session.entry.slots.layer0?.png ?? 'textures/layer0.png';
      const data = new Uint8Array(width * height * 4);
      session.entry.slots.layer0 ??= { png: key };
      session.surfaces.set('layer0', { key, image: { width, height, data }, bytes: encodePng(width, height, data) });
    }
  }

  async function addTemplateOverlays(session, ids, scale) {
    const template = session.entry.template;
    if (!template || !Array.isArray(ids)) return;
    for (const id of new Set(ids)) {
      const definition = overlayPresets.definitions.find(item => item.id === id);
      if (!definition || !definition.hosts.families.includes(template.familyId) ||
          definition.hosts.editions && !definition.hosts.editions.includes(template.edition) ||
          definition.hosts.variants && !definition.hosts.variants.includes(template.variantId)) continue;
      const defaults = Object.fromEntries(Object.entries(definition.when).map(([key, value]) =>
        [key, Array.isArray(value) ? value[0] : value === '*' ? 'default' : value]));
      let geometry;
      const images = new Map();
      if (definition.geometryRef !== 'host') {
        const options = { presetId: overlayGeometryPreset(id, definition.geometryRef, template), armorEdition: template.edition };
        const preview = await presetPreview({ ...options, textureMode: 'original' })
          .catch(() => presetPreview(options).catch(() => null));
        if (preview) {
          geometry = preview.model;
          for (const [slot, image] of preview.slots) images.set(slot, image);
          scaleTemplate(geometry, images, scale.factor, scale.sampling);
        }
      } else {
        const resource = definition.textureResources?.[template.familyId];
        const bytes = resource && await readSide(resource, session);
        if (bytes) images.set('layer0', imageData(bytes));
        if (definition.replaceHostSubtree) for (const [slot, image] of session.surfaces) images.set(slot, image);
        else if (images.size) scaleTemplate(structuredClone(session.ir), images, scale.factor, scale.sampling);
      }
      if (id === 'horse_saddle' && template.edition === 'bedrock' &&
          session.ir.bones.some(bone => bone.name.toLowerCase() === 'saddle')) {
        for (const [slot, image] of session.surfaces) images.set(slot, image);
      }
      const ir = geometry ?? session.ir;
      const participants = new Set(ir.cubes.flatMap(cube => cube.uv.kind === 'box' ? ['layer0'] :
        Object.values(cube.uv.faces).map(face => face.slot)));
      const states = definition.id === 'armor_outer' ? definition.when.equipmentSlot.map(equipmentSlot =>
        ({ ...defaults, equipmentSlot })) : [defaults];
      for (const state of states) {
        const instanceId = `overlay-${randomUUID()}`;
        const slotBindings = {};
        for (const [index, original] of [...participants].entries()) {
          const semantic = definition.textureSlots[index] ?? `${definition.textureSlots[0]}_${index + 1}`;
          const slot = `${instanceId}-${semantic}`;
          slotBindings[original] = slot;
          slotBindings[semantic] ??= slot;
          const key = `textures/${slot}.png`;
          session.entry.slots[slot] = { png: key, label: semantic };
          const image = images.get(original);
          if (image) session.surfaces.set(slot, { ...image, key });
        }
        (session.entry.overlays ??= []).push({ instanceId, definitionRevision: overlayPresets.revision, definition, visible: true,
          state, slotBindings, ...(geometry ? { geometry } : definition.geometryRef !== 'host' ? { unresolved: true } : {}) });
      }
    }
  }

  function recoverOverlaySlots(session) {
    const diagnostics = [];
    for (const instance of session.entry.overlays ?? []) {
      const { instanceId, definition, definitionRevision, slotBindings } = instance;
      if (instance.unresolved) diagnostics.push({
        code: 'unresolvedOverlay', messageKey: 'model.error.unresolvedOverlay',
        vars: { instanceId, definitionId: definition?.id ?? '', revision: String(definitionRevision ?? '') },
      });
      for (const slot of new Set(Object.values(slotBindings))) {
        if (session.surfaces.has(slot)) continue;
        const geometry = !instance.unresolved && instance.geometry || session.ir;
        const original = Object.keys(slotBindings).find(key => slotBindings[key] === slot && geometry.textureUv?.[key]);
        const dimensions = original && geometry.textureUv[original];
        const [width, height] = dimensions ? [dimensions.uvWidth, dimensions.uvHeight] : geometry.uvSize;
        const safeSize = value => Number.isFinite(value) ? Math.max(1, Math.min(imageLimits.maxWidth, Math.ceil(value))) : 16;
        const sheet = session.entry.slots[slot] ?? { png: `textures/${slot}.png`, label: slot };
        session.entry.slots[slot] = sheet;
        const w = safeSize(width), h = safeSize(height);
        session.surfaces.set(slot, { ...imageData(encodePng(w, h, Buffer.alloc(w * h * 4))), key: sheet.png });
        instance.missingSlots = [...new Set([...(Array.isArray(instance.missingSlots) ? instance.missingSlots : []), slot])];
        diagnostics.push({ code: 'missingOverlayTexture', messageKey: 'model.error.missingOverlayTexture', vars: { instanceId, slot } });
      }
    }
    return diagnostics;
  }

  async function presetPreview(req) {
    const match = resolveEntityTemplate(req.presetId, req);
    if (match && match.version.presetId !== req.presetId) req = { ...req, presetId: match.version.presetId };
    const imported = cubeBricks.records.has(req.presetId);
    if (imported && match && !match.version.originalVariants.some(texture => texture.id === req.textureVariant)) {
      req = { ...req, textureVariant: match.version.originalVariants[0]?.id };
    }
    const model = imported ? cubeBricks.load(req.presetId, req.textureVariant) :
      loadPreset(req.presetId, { armorEdition: req.armorEdition });
    if (!model) throw modelError('missingPreset');
    if (/^(?:(?:bedrock_|cubebricks_java_)?player(?:_(?:wide|slim|legacy))?|cubebricks_bedrock_skin_pack\.humanoid\.custom(?:slim)?)$/.test(req.presetId)) {
      model.skinLayers = skinLayers(model);
    }
    const mode = req.textureMode ?? 'blank';
    if (!['blank', 'directional', 'original'].includes(mode)) throw modelError('invalidAction');
    if (imported) {
      const original = mode === 'original' ? cubeBricks.originalSlots(req.presetId, req.textureVariant) : [];
      const slots = Object.keys(model.textures).map((slot, index) => {
        const size = model.textureUv?.[slot];
        const dimensions = size ? [size.uvWidth, size.uvHeight] : model.uvSize;
        return [slot, original[index] ? fitPresetTexture(original[index], dimensions) : imageData(generatePresetTexture(model, mode, slot))];
      });
      return { model, data: slots[0][1], slots };
    }
    const bedrockLeggings = model.edition === 'bedrock' && req.presetId === 'armor_inner';
    const variant = mode === 'original' && !bedrockLeggings ? originalVariant(req.presetId, req.textureVariant, match?.version.variantId) : null;
    let data;
    if (variant?.texturePath) {
      try {
        const bytes = await io.readPresetTexture?.(variant.texturePath, req.presetId);
        if (bytes) {
          const candidate = imageData(bytes);
          const [width, height] = model.uvSize;
          if (candidate.image.width * height === candidate.image.height * width) {
            data = candidate;
            mapOriginalPlayerSkin(model);
          }
        }
      } catch {
        data = undefined;
      }
    }
    if (!data && mode === 'original') {
      const bytes = bedrockLeggings ? cubeBricks.originalSlots('cubebricks_bedrock_player.armor.leggings')[0] :
        cubeBricks.legacyTexture(req.presetId, variant);
      if (bytes) {
        data = fitPresetTexture(bytes, model.uvSize);
        mapOriginalPlayerSkin(model);
      }
      if (!data && req.presetId !== oakSignId) throw modelError('missingTexture');
    }
    const missingOriginal = !data && mode === 'original';
    data ??= imageData(generatePresetTexture(model, missingOriginal ? 'directional' : mode));
    return { model, data, slots: [['layer0', data]], ...(missingOriginal && {
      diagnostic: { code: 'missingTexture', messageKey: 'model.error.missingTexture' },
    }) };
  }

  function fitPresetTexture(bytes, [width, height]) {
    const candidate = imageData(bytes);
    const image = candidate.image;
    if (image.width * height === image.height * width) return candidate;
    const scale = Math.max(1, Math.floor(Math.min(image.width / width, image.height / height)));
    const outputWidth = width * scale;
    const outputHeight = height * scale;
    const payload = Buffer.alloc(outputWidth * outputHeight * 4);
    const stride = Math.min(outputWidth, image.width) * 4;
    for (let row = 0; row < Math.min(outputHeight, image.height); row++) {
      const start = row * image.width * 4;
      payload.set(image.data.subarray(start, start + stride), row * outputWidth * 4);
    }
    return imageData(encodePng(outputWidth, outputHeight, payload));
  }

  async function open(req, keep = true) {
    const session = {
      id: randomUUID(), mode: req.mode, rev: randomUUID(), root: req.root ?? null, version: req.version ?? null,
      source: req.source, projectRoot: req.root ?? null, modelPath: null, surfaces: new Map(), sourceModel: null,
      resolvedSlotFiles: new Map(), missingSlotProjects: new Map(), opaqueAseSlots: new Set(),
    };
    let entry;
    let bytes;
    let blockstate = false;
    let bedrockBlock;
    if (req.mode === 'project') {
      const projectDir = req.projectDir ?? await io.pickDirectory();
      if (!projectDir) return null;
      session.projectRoot = await fs.realpath(projectDir);
      const manifest = await readProject(session.projectRoot);
      session.projectEntries = manifest.models.map(({ id, name, format }) => ({ id, name: name || id, format }));
      entry = req.entryId ? manifest.models.find(model => model.id === req.entryId) : manifest.models[0];
      if (!entry) throw modelError('missingModel');
      session.manifestEntry = structuredClone(entry);
      if (entry.model) {
        session.modelPath = await filesystemPath(session.projectRoot, entry.model);
        bytes = await fs.readFile(session.modelPath);
      }
      await remember(session.projectRoot, manifest).catch(() => {});
    } else if (req.mode === 'file') {
      const file = req.filePath ?? await io.pickFile('model');
      if (!file) return null;
      session.modelPath = await fs.realpath(file);
      session.projectRoot = path.dirname(session.modelPath);
      session.assetRoot = fileAssetRoot(session.modelPath);
      const name = modelStem(file);
      entry = { id: randomUUID(), name, format: req.formatHint ?? fileModelFormat(file), slots: {} };
      bytes = await fs.readFile(session.modelPath);
      blockstate = /(?:^|[\\/])blockstates[\\/]/i.test(session.modelPath);
      if (req.formatHint === undefined && entry.format === 'java') {
        const raw = parseObject(bytes);
        bedrockBlock = raw['minecraft:block'] ? raw : undefined;
        if (bedrockBlock || Object.keys(raw).some(key => key === 'minecraft:geometry' || key.startsWith('geometry.'))) entry.format = 'bedrock';
      }
    } else if (req.mode === 'pack') {
      const key = relativePath(req.key);
      const creator = await io.readCreator(req.root, req.version);
      if (!req.source || ['pack', 'project'].includes(req.source)) {
        entry = creator.models.find(model => model.model === key || Object.values(model.slots).some(sheet => sheet.png === key));
      }
      if (/\.png$/i.test(key) && !entry?.model) {
        const preset = req.presetId ? { id: req.presetId, revision: 1 } : matchPreset(key);
        if (!preset) throw modelError('missingPreset');
        entry ??= { id: randomUUID(), name: preset.id, format: 'preset', preset: { id: preset.id, revision: preset.revision }, slots: { layer0: { png: key } } };
      } else {
        if (!entry && !/\.(json|bbmodel|jem|jpm)$/i.test(key)) throw modelError('invalidPath');
        entry ??= { id: randomUUID(), name: modelStem(key), format: fileModelFormat(key), model: key, slots: {} };
        session.modelPath = entry.model;
        bytes = await readPack(session, entry.model, true);
        blockstate = /(?:^|\/)blockstates\//i.test(key);
      }
    } else if (req.mode === 'archive-template') {
      session.archive = await archiveReader(req);
      const key = relativePath(req.key);
      if (!session.archive.keys.includes(key)) throw modelError('missingModel');
      const name = /^(?:blocks\.json|textures\/item_texture\.json)$/.test(key)&&req.archiveVariant?
        req.archiveVariant : modelStem(key);
      const ref = session.archive.ref;
      const preset = req.presetId && resolveEntityTemplate(req.presetId, { variantId: req.variantId, textureKey: req.textureKey ?? key });
      entry = { id: randomUUID(), name, format: ref.edition === 'java' ? 'java' : 'bedrock', slots: {},
        sourceLock: { ...ref, sourceId: ref.distribution === 'local' ? path.basename(ref.sourceId) : ref.sourceId,
          resourceKey: key, selectedRoot: session.archive.root ?? req.archiveRoot },
        base: { id: preset?.template.familyId ?? key, resourceKey: key,
          state: req.archiveVariant ? { geometryVariant: req.archiveVariant } : req.blockState },
        textureScale: { factor: req.scale ?? 1, sampling: req.sampling ?? 'nearest' },
        ...(preset && { template: { ...preset.template, edition: ref.edition, gameVersion: ref.gameVersion } }),
      };
      bytes = await session.archive.read(key);
      if (cemFile.test(key)) {
        session.modelPath = key;
        entry.format = 'bbmodel';
      }
      if (/\.png$/i.test(key) && preset) {
        const selected = preset.version.originalVariants.find(texture => texture.texturePath === key || texture.id === key);
        session.ir = cubeBricks.records.has(preset.version.presetId)
          ? cubeBricks.load(preset.version.presetId, selected?.id ?? preset.version.originalVariants[0]?.id)
          : loadPreset(preset.version.presetId);
        if (!session.ir || !bytes) throw modelError('missingModel');
        mapOriginalPlayerSkin(session.ir);
        entry.format = session.ir.format;
        entry.slots.layer0 = { png: key };
        bytes = null;
      } else {
        blockstate = /\/blockstates\//.test(key);
        if (!bytes) throw modelError('missingModel');
        if (ref.edition === 'bedrock' && key.startsWith('blocks/')) bedrockBlock = parseObject(bytes);
        if (req.textureKey) {
          const png = relativePath(req.textureKey);
          if (!session.archive.keys.includes(png) || !/\.png$/i.test(png)) throw modelError('missingTexture');
          entry.slots.layer0 = { png };
        }
      }
    } else if (req.mode === 'preset') {
      entry = { id: randomUUID(), name: req.presetId, format: 'preset', preset: { id: req.presetId, revision: 1 },
        slots: req.textureKey ? { layer0: { png: relativePath(req.textureKey) } } : {} };
    } else if (req.mode === 'new' && ['java', 'bedrock', 'gecko', 'bbmodel'].includes(req.format)) {
      const name = req.name || 'model';
      entry = { id: randomUUID(), name, format: req.format, slots: {} };
      session.ir = emptyModel(req.format, name, req.uvSize);
      session.mode = 'file';
    } else throw modelError('invalidAction');
    if (entry.preset) {
      const match = resolveEntityTemplate(entry.preset.id, {
        variantId: req.variantId ?? entry.template?.variantId, textureVariant: req.textureVariant ?? entry.template?.textureId,
        textureKey: req.mode === 'pack' && /\.png$/i.test(req.key) ? req.key : entry.slots?.layer0?.png,
      });
      if (match) entry = { ...entry, preset: { ...entry.preset, id: match.version.presetId }, template: match.template };
    }
    if (blockstate) entry.format = 'bbmodel';
    session.entry = normalizedEntry(entry);
    if (bytes) {
      const definition = req.mode === 'archive-template' && /^(?:entity\/|items\/|assets\/[^/]+\/items\/|blocks\.json$|textures\/item_texture\.json$)/.test(req.key);
      session.sourceModel = blockstate ? await openBlockstate(bytes, session, req, entry) :
        bedrockBlock ? await (session.archive ? openArchiveBedrockBlock(bedrockBlock, session, req)
          : openBedrockBlock(bedrockBlock, session, req, entry))
          : definition ? await openArchiveDefinition(req.key, bytes, session, entry, req.archiveVariant)
          : await parseSource(bytes, entry.format, session, { name: entry.name, geometryId: req.geometryId ?? entry.geometryId });
      if (!bedrockBlock && req.mode === 'file' && entry.format === 'bedrock') {
        session.sourceModel.diagnostics = [{ code: 'missingBlockDefinition', messageKey: 'model.error.missingBlockDefinition' }];
      }
      if (!blockstate && !bedrockBlock && !cemFile.test(session.modelPath ?? '')) session.original = bytes;
      session.ir = session.archive ? structuredClone(session.sourceModel.ir) : session.sourceModel.ir;
    } else if (entry.preset) {
      session.ir = cubeBricks.records.has(entry.preset.id) ? cubeBricks.load(entry.preset.id, entry.template?.textureId) :
        loadPreset(entry.preset.id);
    }
    if (!session.ir) throw modelError('missingModel');
    await addSurfaces(session);
    if (blockstate || bedrockBlock || cemFile.test(session.modelPath ?? '')) {
      session.mode = 'file';
      session.modelPath = null;
      delete session.entry.model;
    }
    if (req.mode === 'preset' && req.textureMode !== undefined && !req.textureKey) {
      const { model, slots } = await presetPreview({
        ...req, presetId: session.entry.preset.id, variantId: session.entry.template?.variantId,
      });
      session.ir = model;
      for (const [slot, data] of slots) {
        const key = `textures/${session.entry.id}${slot === 'layer0' ? '' : `-${slot}`}.png`;
        session.entry.slots[slot] = { png: key };
        session.surfaces.set(slot, { ...data, key });
      }
    }
    if (entry.textureScale && req.mode === 'archive-template') {
      scaleTemplate(session.ir, session.surfaces, entry.textureScale.factor, entry.textureScale.sampling);
      session.entry.format = session.ir.format;
    }
    if (req.mode === 'preset' && req.scale !== undefined) {
      const sampling = req.sampling ?? 'nearest';
      scaleTemplate(session.ir, session.surfaces, req.scale, sampling);
      session.entry.textureScale = { factor: req.scale, sampling };
      if (session.ir.format !== 'preset') delete session.entry.preset;
      session.entry.format = session.ir.format;
    }
    if (req.mode === 'preset' || req.mode === 'archive-template') {
      await addTemplateOverlays(session, req.overlayIds, session.entry.textureScale ?? { factor: 1, sampling: 'nearest' });
    }
    if (req.mode === 'archive-template') {
      delete session.archive;
      session.mode = 'file';
      session.original = null;
    }
    const selectSkinParts = ['preset', 'archive-template'].includes(req.mode) && Array.isArray(req.hiddenSkinParts);
    if (session.ir.skinLayers || session.entry.skinLayers || selectSkinParts ||
        /^player_(?:wide|slim|legacy)$/.test(session.entry.template?.familyId ?? '')) {
      if (selectSkinParts) {
        const { parts } = skinLayers(session.ir, session.entry.hiddenIds);
        session.entry.hiddenIds = [...new Set([...(session.entry.hiddenIds ?? []),
          ...Object.values(parts).filter(part => req.hiddenSkinParts.includes(part.part)).map(part => part.boneId)])];
      }
      session.ir.skinLayers = skinLayers(session.ir, session.entry.hiddenIds);
      session.entry.skinLayers = session.ir.skinLayers;
    }
    const overlayDiagnostics = recoverOverlaySlots(session);
    if (keep) sessions.set(session.id, session);
    return {
      sessionId: session.id, rev: session.rev, title: entry.name, mode: session.mode,
      projectRoot: session.projectRoot, packVersion: session.version, modelPath: session.modelPath,
      ...(session.mode === 'pack' && { source: req.source || null,
        ...await io.readPackNotesIdentity?.(session.root, session.version, req.key, req.source) }),
      ...(session.projectEntries && { projectEntries: session.projectEntries }),
      ir: session.ir, entry: session.entry, diagnostics: [...session.sourceModel?.diagnostics ?? [], ...overlayDiagnostics,
        ...[...session.missingSlotProjects].map(([slot, path]) => ({
          code: 'missingSlotProject', messageKey: 'model.error.missingTexture',
          vars: { slot, path, ...(session.mode === 'project' && session.opaqueAseSlots.has(slot) && { preservable: 1 }) },
        }))],
      ...(blockstate && { blockstate: session.sourceModel.blockstate }),
      slotSurfaces: [...session.surfaces].map(([slot, data]) => surfacePayload(slot, data.key, {
        ...data, rpmtexMissing: session.missingSlotProjects.has(slot),
      })),
    };
  }

  async function archiveReader({ ref, archiveRoot }) {
    const reader = await io.readArchiveSource?.(ref, archiveRoot);
    if (!reader || reader.reason) throw modelError('missingModel');
    return reader;
  }

  async function listArchiveTemplates(req) {
    const reader = await archiveReader(req);
    if (reader.entries) return reader.entries;
    const families = new Map();
    for (const family of listEntityTemplateCatalog()) for (const version of family.editions[reader.ref.edition] ?? []) {
      for (const variant of version.originalVariants) {
        if (version.missingGeometry || !variant.texturePath) continue;
        const key = variant.texturePath;
        if (!families.has(key)) families.set(key, []);
        families.get(key).push({ key, kind: 'entity', familyId: family.familyId, variantId: version.variantId,
          presetId: version.presetId, version: version.label, label: family.names?.zhHans ?? family.names?.en ?? family.familyId });
      }
    }
    const definitions = [];
    if (reader.ref.edition === 'bedrock') {
      for (const [key, kind] of [['blocks.json','block'],['textures/item_texture.json','item']]) {
        if (!reader.keys.includes(key)) continue;
        const diagnostics = [];
        const raw = await readArchiveIndex(reader, key, diagnostics);
        if (diagnostics.length) console.warn('Invalid Bedrock archive index', { archive: reader.name, root: reader.root, key });
        const entries = kind === 'block' ? raw : raw.texture_data ?? {};
        for (const [id, value] of Object.entries(entries)) {
          if (!value?.textures) continue;
          definitions.push({ key, kind, label: id, variantId: `${key}#${id}`, archiveVariant: id,
            familyId: `${kind}:${id}`, ref: reader.ref });
        }
      }
      const bundledFamilies = new Set(listEntityTemplateCatalog().map(family => family.familyId));
      for (const key of reader.keys.filter(key => /^entity\/.+\.json$/i.test(key))) {
        const bytes = await reader.read(key);
        let description;
        try { description = parseObject(bytes)['minecraft:client_entity']?.description; } catch { continue; }
        if (typeof description?.identifier !== 'string') continue;
        const id = description.identifier.replace(/^minecraft:/, '');
        const familyId = bundledFamilies.has(id) ? id : description.identifier;
        for (const [alias, identifier] of Object.entries(description.geometry ?? {})) {
          if (typeof identifier !== 'string') continue;
          definitions.push({ key, familyId, kind: 'entity', label: id.replaceAll('_', ' '), ref: reader.ref,
            variantId: `${key}#${alias}`, archiveVariant: alias, geometryId: identifier });
        }
      }
    }
    const abstractBlockModels = new Set([
      'block', 'cube', 'cube_all', 'cube_bottom_top', 'cube_column', 'cube_column_horizontal', 'cube_directional',
      'cube_mirrored', 'cube_mirrored_all', 'cube_north_west_mirrored_all', 'cube_top', 'orientable',
      'orientable_vertical', 'orientable_with_bottom', 'cross', 'tinted_cross', 'cross_emissive', 'leaves', 'crop',
      'carpet', 'thin_block', 'stairs', 'inner_stairs', 'outer_stairs', 'slab', 'slab_top', 'button',
      'button_inventory', 'button_pressed', 'fence_post', 'fence_side', 'fence_inventory', 'fence_gate',
      'fence_gate_open', 'fence_gate_wall', 'fence_gate_wall_open', 'wall_post', 'wall_side', 'wall_side_tall',
      'wall_inventory', 'door_bottom_left', 'door_bottom_left_open', 'door_bottom_right', 'door_bottom_right_open',
      'door_top_left', 'door_top_left_open', 'door_top_right', 'door_top_right_open', 'pressure_plate_up',
      'pressure_plate_down', 'flower_pot_cross', 'tinted_flower_pot_cross', 'rail_flat', 'rail_raised_ne',
      'rail_raised_sw', 'stem_fruit', 'attached_stem', 'single_face', 'coral_fan', 'coral_wall_fan',
      'glazed_terracotta', 'tinted_leaves',
    ]);
    const abstractItemModels = new Set(['generated', 'handheld', 'handheld_rod', 'handheld_mace']);
    const langZh = {};
    const langEn = {};
    const loadJsonLang = async (key, target) => {
      if (!reader.keys.includes(key)) return;
      try { Object.assign(target, parseObject(await reader.read(key))); } catch {}
    };
    if (reader.ref.edition === 'java') {
      await loadJsonLang('assets/minecraft/lang/zh_cn.json', langZh);
      await loadJsonLang('assets/minecraft/lang/en_us.json', langEn);
    }
    const labelForArchiveKey = (key, kind) => {
      const stem = modelStem(key);
      const ns = /^assets\/([^/]+)\//.exec(key)?.[1] ?? 'minecraft';
      const prefix = kind === 'item' ? 'item' : 'block';
      const langKey = `${prefix}.${ns}.${stem}`;
      const altKey = `${prefix === 'item' ? 'block' : 'item'}.${ns}.${stem}`;
      const zh = typeof langZh[langKey] === 'string' ? langZh[langKey] : typeof langZh[altKey] === 'string' ? langZh[altKey] : undefined;
      const en = typeof langEn[langKey] === 'string' ? langEn[langKey] : typeof langEn[altKey] === 'string' ? langEn[altKey] : undefined;
      return { stem, zh, en: en ?? stem.replaceAll('_', ' ') };
    };
    const isAbstractJavaModel = (key) => {
      const blockMatch = /^assets\/[^/]+\/models\/block\/([a-z0-9_.-]+)\.json$/i.exec(key);
      if (blockMatch) {
        const stem = blockMatch[1];
        if (stem.startsWith('template_') || stem.startsWith('cube_') || stem.startsWith('orientable') ||
          stem.startsWith('custom_fence') || /(?:inner_faces|uv_locked|mirrored)$/.test(stem) ||
          abstractBlockModels.has(stem)) return true;
      }
      const itemMatch = /^assets\/[^/]+\/models\/item\/([a-z0-9_.-]+)\.json$/i.exec(key);
      if (itemMatch) {
        const stem = itemMatch[1];
        if (stem.startsWith('template_') || abstractItemModels.has(stem)) return true;
      }
      return false;
    };
    const javaBlockModelOwner = new Map();
    if (reader.ref.edition === 'java') {
      const collectModels = (node, out) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) { for (const item of node) collectModels(item, out); return; }
        if (typeof node.model === 'string') out.add(node.model);
        for (const val of Object.values(node)) collectModels(val, out);
      };
      const blockstateKeys = reader.keys.filter(key => /^assets\/[^/]+\/blockstates\/[a-z0-9_.-]+\.json$/i.test(key));
      await Promise.all(blockstateKeys.map(async bsKey => {
        const m = /^assets\/([^/]+)\/blockstates\/([a-z0-9_.-]+)\.json$/i.exec(bsKey);
        if (!m) return;
        const [, ns, blockId] = m;
        try {
          const parsedBs = parseObject(await reader.read(bsKey));
          const refs = new Set();
          collectModels(parsedBs.variants, refs);
          collectModels(parsedBs.multipart, refs);
          for (const ref of refs) {
            const clean = ref.includes(':') ? ref : `${ns}:${ref}`;
            const [rNs, rPath] = clean.split(':');
            const mKey = `assets/${rNs}/models/${rPath}.json`;
            if (!javaBlockModelOwner.has(mKey)) javaBlockModelOwner.set(mKey, { ns, blockId, bsKey });
          }
        } catch {}
      }));
    }
    const javaArchiveEntries = reader.keys.flatMap(key => families.get(key) ?? (
      /(?:^assets\/[^/]+\/(?:blockstates\/|models\/(?:block|item)\/|items\/)|^(?:blocks|items|models)\/).+\.json$/i.test(key) && !isAbstractJavaModel(key)
        ? (() => {
          const kind = /(?:^|\/)items\/|(?:^|\/)models\/items?\//.test(key) ? 'item' :
            /^models\/(?!blocks?\/)/.test(key) ? 'entity' : 'block';
          if (reader.ref.edition === 'java' && kind === 'block') {
            const bsMatch = /^assets\/([^/]+)\/blockstates\/([a-z0-9_.-]+)\.json$/i.exec(key);
            if (bsMatch) {
              const [, ns, blockId] = bsMatch;
              const info = labelForArchiveKey(key, 'block');
              return [{ key, ref: reader.ref, kind: 'block', familyId: `block:${ns}:${blockId}`,
                label: info.en, ...(info.zh && { zhHans: info.zh }), variantLabel: info.zh ?? info.en, priority: 0 }];
            }
            const owner = javaBlockModelOwner.get(key);
            if (owner) {
              const ownerInfo = labelForArchiveKey(owner.bsKey, 'block');
              const selfInfo = labelForArchiveKey(key, 'block');
              return [{ key, ref: reader.ref, kind: 'block', familyId: `block:${owner.ns}:${owner.blockId}`,
                label: ownerInfo.en, ...(ownerInfo.zh && { zhHans: ownerInfo.zh }),
                variantLabel: selfInfo.stem, priority: 1 }];
            }
          }
          const info = labelForArchiveKey(key, kind);
          return [{ key, ref: reader.ref, kind, label: info.en, ...(info.zh && { zhHans: info.zh }), priority: 2 }];
        })()
        : []));
    javaArchiveEntries.sort((a, b) => (a.priority ?? 2) - (b.priority ?? 2));
    return [...archiveEntries(reader), ...definitions, ...javaArchiveEntries];
  }

  async function bindTexture(req) {
    const session = getSession(req.sessionId);
    let data;
    let key;
    if (req.sourceMode === 'pack' && session.root) {
      key = relativePath(req.key);
      const bytes = await readPack(session, key);
      if (!bytes) throw modelError('missingTexture');
      data = imageData(bytes);
    } else if (req.sourceMode === 'file') {
      const file = req.filePath ?? await io.pickFile('png');
      if (!file) return null;
      data = imageData(await fs.readFile(file));
      key = `textures/${projectName(path.basename(file, path.extname(file)))}.png`;
    } else if (req.sourceMode === 'blank') {
      const width = req.width ?? session.ir.uvSize[0];
      const height = req.height ?? session.ir.uvSize[1];
      if (![width, height].every(size => Number.isInteger(size) && size > 0 && size <= 4096)) throw modelError('invalidUv');
      const image = { width, height, data: new Uint8Array(width * height * 4) };
      data = { image, bytes: encodePng(width, height, image.data) };
      key = `textures/${projectName(req.slot)}.png`;
    } else throw modelError('invalidAction');
    if (session.mode === 'pack' && req.sourceMode !== 'pack') {
      const existing = session.entry.slots[req.slot]?.png;
      const namespace = /(?:^|\/)assets\/([a-z0-9_.-]+)\//.exec(session.modelPath ?? '')?.[1] ?? 'minecraft';
      const suffix = req.slot === 'layer0' ? '' : `_${projectName(req.slot)}`;
      key = packTexturePath.test(existing ?? '') ? existing :
        `assets/${namespace}/textures/entity/${projectName(session.entry.name)}${suffix}.png`;
      if (key !== existing) {
        const stem = key.slice(0, -4);
        for (let index = 2; await readPack(session, key); index++) key = `${stem}_${index}.png`;
      }
    } else if (session.mode === 'file' && session.modelPath && req.sourceMode !== 'pack') {
      const resolved = session.resolvedSlotFiles.get(req.slot);
      if (resolved) key = resolved.key;
      else {
        const destination = fileSlotDestination(session.modelPath, session.entry.format, session.assetRoot, req.slot);
        key = destination.root === session.projectRoot ? destination.key :
          await availablePath(destination.root, destination.key, null, new Set());
      }
    }
    return { ...surfacePayload(req.slot, key, data), sheet: { png: key } };
  }

  async function writeStandalone(root, modelKey, format, mode, session, req, copying = false) {
    const preserveAse = mode === 'project' && format === session.entry?.format && (!copying || root !== session.projectRoot);
    assertSaveableSource(session, req, preserveAse);
    const entry = normalizedEntry({ ...req.entry, name: req.name ?? req.entry.name, format,
      ...(session.entry?.sourceLock && { sourceLock: session.entry.sourceLock }),
      ...(session.manifestEntry?.notes && { notes: session.manifestEntry.notes }),
      ...(mode === 'project' && { base: req.entry.base ?? { id: req.entry.id } }) });
    if ((format === 'bedrock' || format === 'gecko') && format !== req.ir.format &&
        new Set([...Object.keys(req.ir.textures), ...req.ir.cubes.flatMap(cube => cube.uv.kind === 'faces'
          ? Object.values(cube.uv.faces).map(map => map.slot) : ['layer0'])]).size > 1) throw modelError('geoTextureSlots');
    const ir = structuredClone(validateModel(req.ir.format !== 'java' && format === 'java' ? bbModelToJava(req.ir) : req.ir));
    ir.format = format;
    if (format !== 'java') {
      ir.geometryId ||= `geometry.${projectName(entry.name)}`;
      if (format !== 'bbmodel' && format !== req.ir.format) ir.formatVersion = '1.12.0';
      else ir.formatVersion ||= '1.12.0';
      entry.geometryId = ir.geometryId;
    }
    delete entry.preset;
    const sameFormat = (session.sourceModel?.sourceFormat ?? session.sourceModel?.ir.format) === format;
    const source = sameFormat ? session.sourceModel : format === 'bbmodel' && req.entry.preset
      ? cubeBricks.sourceForPreset(req.entry.preset.id) : null;
    if (format === 'java' && mode === 'project' && ir.parentPath) ir.parentPath = ir.isExtrudedGenerated ? 'builtin/generated' : null;
    const manifest = mode === 'project' ? await optionalRead(() => readProject(root)) ??
      { schema: 2, kind: 'model-project', name: req.name ?? entry.name, models: [] } : null;
    const owned = manifest?.models.find(model => model.id === entry.id);
    if (manifest && !copying && !isDeepStrictEqual(owned, session.manifestEntry)) throw modelError('conflict');
    const reserved = new Set([projectFile]);
    for (const other of manifest?.models ?? []) {
      for (const key of [other.model, other.notes, ...Object.values(other.slots).flatMap(sheet => [sheet.png, sheet.ase, sheet.rpmtex])]) {
        if (key) reserved.add(key.toLowerCase());
      }
    }
    const extension = modelKey.endsWith('.geo.json') ? '.geo.json' : path.extname(modelKey);
    const freshModelKey = `models/${projectName(entry.name)}-${randomUUID()}${extension}`;
    entry.model = manifest ? await availablePath(root, owned ? freshModelKey : modelKey, null, reserved) : relativePath(modelKey);
    let modelPath = await filesystemPath(root, entry.model);
    const destination = {
      ...session, mode, root: null, version: null, projectRoot: root, modelPath, source: undefined,
      assetRoot: mode === 'file' ? fileAssetRoot(modelPath) : undefined,
    };
    const planned = new Map();
    const queue = async (base, key, bytes, expectedTarget) => {
      const target = await filesystemPath(base, key);
      if (expectedTarget && target !== expectedTarget) throw modelError('conflict');
      const identity = target.toLowerCase();
      const duplicate = planned.get(identity);
      if (duplicate && !duplicate.bytes.equals(Buffer.from(bytes))) throw modelError('conflict');
      planned.set(identity, { base, key, target, bytes: Buffer.from(bytes) });
      return target;
    };
    reserved.add(entry.model.toLowerCase());
    if (manifest && copying && entry.notes && session.projectRoot && session.projectRoot !== root) {
      const notes = await readSide(entry.notes, session);
      if (!notes) throw modelError('invalidProject');
      entry.notes = await availablePath(root, entry.notes, null, reserved);
      await queue(root, entry.notes, notes);
      reserved.add(entry.notes.toLowerCase());
    }
    const nextSurfaces = new Map();
    const resolvedSlotFiles = new Map();
    const missingSlotProjects = new Map(session.missingSlotProjects);
    const supplied = req.textures ?? {};
    const slots = new Set([...Object.keys(entry.slots), ...Object.keys(supplied)]);
    for (const slot of slots) {
      const opaqueSource = session.opaqueAseSlots?.has(slot);
      const texture = !opaqueSource && Object.hasOwn(supplied, slot) ? supplied[slot] : null;
      const existing = session.surfaces.get(slot);
      const current = texture ? imageData(Buffer.from(texture.pngBytesBase64, 'base64')) : existing;
      const sheet = Object.hasOwn(entry.slots, slot) ? { ...entry.slots[slot] } : {};
      const opaqueAse = opaqueSource ? await readSide(sheet.ase, session) : null;
      if (opaqueSource && !opaqueAse) throw missingSlotProject(slot, sheet.ase);
      const write = Boolean(texture || copying);
      const resolved = !copying && mode === 'file' ? session.resolvedSlotFiles.get(slot) : null;
      if (!write) {
        if (existing) nextSurfaces.set(slot, existing);
        if (resolved) resolvedSlotFiles.set(slot, resolved);
        continue;
      }
      if (!current) throw modelError('missingTexture');
      const basename = `${projectName(entry.name)}-${projectName(slot)}-${entry.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}`;
      const defaultPng = format === 'java' ? `assets/minecraft/textures/model-project/${basename}.png` : `textures/${basename}.png`;
      const originalBinding = resolved && (!sheet.png || sheet.png === resolved.key) ? resolved : null;
      const fileSlot = !manifest && !originalBinding ? fileSlotDestination(modelPath, format, destination.assetRoot, slot) : null;
      const textureRoot = originalBinding?.root ?? fileSlot?.root ?? root;
      sheet.png = manifest ? await availablePath(root, defaultPng, null, reserved)
        : originalBinding?.key ?? (fileSlot.root === root ? fileSlot.key : await availablePath(fileSlot.root, fileSlot.key, null, reserved));
      if (!/\.png$/i.test(sheet.png) || reserved.has(sheet.png.toLowerCase())) throw modelError('invalidPath');
      if (format === 'java') {
        const reference = originalBinding?.reference ?? textureReference(
          manifest || textureRoot !== root ? sheet.png : `${projectName(sheet.png.slice(0, -4))}.png`,
        );
        ir.textures = { ...ir.textures, [slot]: reference };
      } else if (!entry.overlays?.some(instance => Object.values(instance.slotBindings).includes(slot))) {
        ir.textures = { ...ir.textures, [slot]: sheet.png };
      }
      const target = await queue(textureRoot, sheet.png, current.bytes, originalBinding?.target);
      if (mode === 'file') resolvedSlotFiles.set(slot, { root: textureRoot, target, key: sheet.png, reference: ir.textures[slot] });
      reserved.add(sheet.png.toLowerCase());
      const suppliedAse = texture?.ase ? encodeAse(texture.ase)
        : texture?.aseBytesBase64 ? Buffer.from(texture.aseBytesBase64, 'base64')
          : texture?.flatten && existing?.ase ? encodeAse({
            width: current.image.width, height: current.image.height,
            layers: [{ name: slot, type: 0, childLevel: 0, blendMode: 0, opacity: 255, visible: true }],
            frames: [{ durationMs: 200, cels: [{ layerIndex: 0, bufferId: 0,
              width: current.image.width, height: current.image.height, pixels: current.image.data,
              opacity: 255, x: 0, y: 0 }] }],
            tags: [],
          }) : null;
      const ase = opaqueAse ?? (texture?.rpmtex || texture?.rpmtexBytesBase64 ? suppliedAse :
        suppliedAse ?? (copying || sheet.ase ? existing?.ase : null));
      if (ase) {
        if (suppliedAse || copying) {
          sheet.ase = manifest ? await availablePath(root, `textures/${basename}.ase`, null, reserved)
            : `${sheet.png.slice(0, -4)}.ase`;
          await queue(textureRoot, sheet.ase, ase);
        }
        if (!/\.ase$/i.test(sheet.ase)) throw modelError('invalidPath');
        reserved.add(sheet.ase.toLowerCase());
      } else delete sheet.ase;
      const suppliedRpmtex = texture?.rpmtex ? textureProject.encode(texture.rpmtex) :
        texture?.rpmtexBytesBase64 ? Buffer.from(texture.rpmtexBytesBase64, 'base64') :
        manifest && !ase && (!existing?.rpmtex || texture?.flatten) ? flatTextureProject(slot, current.image) : null;
      let rpmtex = suppliedRpmtex ?? (copying || sheet.rpmtex ? existing?.rpmtex : null);
      if (manifest) {
        if (suppliedRpmtex || (copying && rpmtex)) {
          const { doc } = textureProject.decode(rpmtex);
          if (doc.width !== current.image.width || doc.height !== current.image.height) throw modelError('invalidUv');
          sheet.rpmtex = await availablePath(root, `textures/${basename}.rpmtex`, null, reserved);
          await queue(root, sheet.rpmtex, rpmtex);
          reserved.add(sheet.rpmtex.toLowerCase());
        }
      } else {
        delete sheet.rpmtex;
        rpmtex = null;
      }
      Object.defineProperty(entry.slots, slot, { value: sheet, enumerable: true, writable: true, configurable: true });
      if (opaqueSource) missingSlotProjects.set(slot, sheet.ase);
      nextSurfaces.set(slot, { ...current, key: sheet.png, ase: opaqueSource ? undefined : ase, rpmtex });
    }
    const localize = format === 'java' && mode === 'project' && !ir.isExtrudedGenerated && Boolean(session.ir.parentPath || source?.ir.parentPath);
    const geometrySurfaces = entry.overlays?.length
      ? new Map([...nextSurfaces].filter(([slot]) => !entry.overlays.some(instance => Object.values(instance.slotBindings).includes(slot))))
      : nextSurfaces;
    const original = Buffer.from(encodeModel(ir, format, source, { localize, surfaces: geometrySurfaces, projectSlots: Boolean(manifest) }));
    if (manifest && owned?.model && session.original?.equals(original) && session.modelPath === await filesystemPath(root, owned.model)) {
      entry.model = owned.model;
      modelPath = session.modelPath;
      destination.modelPath = modelPath;
    } else await queue(root, entry.model, original);
    if (manifest) {
      const index = manifest.models.findIndex(model => model.id === entry.id);
      if (index === -1) manifest.models.push(entry);
      else manifest.models[index] = entry;
      manifest.schema = 2;
      manifest.updatedAt = new Date().toISOString();
    }
    const writes = [...planned.values()].map(({ base, key, target, bytes }) => ({
      target, bytes, prepare: async () => {
        if (await filesystemPath(base, key, true) !== target) throw modelError('conflict');
      },
    }));
    const sourceModel = await writeModelBatch(writes, async () => {
      const parsed = await parseSource(original, format, destination, { name: entry.name, geometryId: entry.geometryId });
      if (manifest) await atomicWrite(await filesystemPath(root, projectFile), JSON.stringify(manifest, null, 2));
      return parsed;
    });
    const savedPaths = writes.map(write => write.target);
    if (manifest) {
      savedPaths.push(path.join(root, projectFile));
      await remember(root, manifest).catch(() => {});
    }
    if (format !== 'java') sourceModel.ir.textures = ir.textures;
    Object.assign(session, destination, { rev: randomUUID(), sourceModel, original, ir: sourceModel.ir, entry,
      manifestEntry: manifest ? structuredClone(entry) : null, surfaces: nextSurfaces, resolvedSlotFiles, missingSlotProjects });
    sessions.set(session.id, session);
    return { sessionId: session.id, rev: session.rev, mode, projectRoot: root, modelPath, savedPaths, ir: session.ir, entry };
  }

  async function saveAs(req) {
    const session = req.sessionId ? getSession(req.sessionId) : { id: randomUUID(), ir: req.ir, surfaces: new Map() };
    const mode = req.targetKind === 'project' ? 'project' : 'file';
    if (mode === 'file' && req.entry.overlays?.length) throw modelError('overlayExportRequired');
    const format = mode === 'project' ? req.ir.format === 'preset' ? 'bbmodel' : req.ir.format : req.targetKind;
    assertSaveableSource(session, req, mode === 'project' && format === session.entry?.format);
    const target = req.targetPath ?? await io.pickSave(mode, format, req.name ?? req.entry.name);
    if (!target) return null;
    const root = await fs.realpath(mode === 'project' ? target : path.dirname(target));
    return serialize(root, async () => {
      if (req.expectedRev !== undefined && req.expectedRev !== session.rev) throw modelError('conflict');
      const extension = format === 'java' ? '.json' : format === 'bbmodel' ? '.bbmodel' : '.geo.json';
      const filename = mode === 'project' ? `models/${projectName(req.name ?? req.entry.name)}${extension}` : path.basename(target);
      if (mode === 'file' && format !== session.ir?.format && session.modelPath) {
        const existing = await optionalRead(() => fs.realpath(path.join(root, filename)));
        const source = await optionalRead(() => fs.realpath(session.modelPath));
        if (existing && source && (process.platform === 'win32'
          ? existing.toLowerCase() === source.toLowerCase() : existing === source)) throw modelError('conflict');
      }
      if (mode === 'file' && session.original && path.join(root, filename) === session.modelPath &&
          !(await fs.readFile(session.modelPath)).equals(session.original)) throw modelError('conflict');
      return writeStandalone(root, filename, format, mode, session, req, true);
    });
  }

  async function save(req) {
    const session = getSession(req.sessionId);
    assertSaveableSource(session, req, session.mode === 'project');
    const root = session.projectRoot;
    if (!root || (session.mode !== 'pack' && !session.modelPath)) throw modelError('saveAsRequired');
    return serialize(root, async () => {
      if (req.expectedRev !== undefined && req.expectedRev !== session.rev) throw modelError('conflict');
      if (session.mode !== 'pack') {
        if (session.original && !(await fs.readFile(session.modelPath)).equals(session.original)) throw modelError('conflict');
        const key = path.relative(root, session.modelPath).split(path.sep).join('/');
        return writeStandalone(root, key, session.entry.format, session.mode, session, req);
      }
      const entry = normalizedEntry(req.entry);
      const ir = structuredClone(validateModel(req.ir));
      if (!entry.model) {
        const preset = session.entry.preset && loadPreset(session.entry.preset.id);
        if (session.modelPath || !preset || ['bones', 'cubes', 'uvSize', 'display'].some(field => !isDeepStrictEqual(ir[field], preset[field]))) {
          throw Object.assign(modelError('saveAsRequired'), { code: 'SAVE_AS_REQUIRED' });
        }
      }
      const textures = [];
      for (const [slot, texture] of Object.entries(req.textures ?? {})) {
        const sheet = Object.hasOwn(entry.slots, slot) ? entry.slots[slot] : null;
        if (!sheet) throw modelError('missingTexture');
        if (!packTexturePath.test(sheet.png)) throw modelError('invalidPath');
      if (texture.ase || texture.aseBytesBase64 || texture.rpmtex || texture.rpmtexBytesBase64) throw modelError('saveAsRequired');
        textures.push({ slot, sheet, png: imageData(Buffer.from(texture.pngBytesBase64, 'base64')) });
        if (entry.format === 'java' && sheet.png !== session.entry.slots[slot]?.png) {
          ir.textures = { ...ir.textures, [slot]: textureReference(sheet.png) };
        }
      }
      let model;
      if (entry.model) {
        if (entry.model !== session.modelPath || !(await readPack(session, entry.model))?.equals(session.original)) throw modelError('conflict');
        const surfaces = new Map(textures.map(({ slot, png }) => [slot, png]));
        model = { key: entry.model, text: encodeModel(ir, entry.format, session.sourceModel, { surfaces }), original: session.original };
      }
      const { original, sourceModel } = await io.writePackBatch(root, session.version, { model, textures, entry }, async original => ({
        original,
        sourceModel: model ? await parseSource(original, entry.format, session, { name: entry.name, geometryId: entry.geometryId }) : null,
      }));
      const savedPaths = model ? [model.key] : [];
      for (const { slot, sheet, png } of textures) {
        session.surfaces.set(slot, { ...png, key: sheet.png });
        savedPaths.push(sheet.png);
      }
      Object.assign(session, { rev: randomUUID(), entry, ir, original, sourceModel });
      return { sessionId: session.id, rev: session.rev, mode: 'pack', projectRoot: root, modelPath: session.modelPath, savedPaths, ir, entry };
    });
  }

  function missingSlotProject(slot, path) {
    return Object.assign(modelError('missingTexture', { slot, path }), { code: 'missingSlotProject' });
  }

  function assertSaveableSource(session, req, preserveAse) {
    for (const [slot, path] of session.missingSlotProjects ?? []) {
      if (!preserveAse || !session.opaqueAseSlots.has(slot) ||
          !isDeepStrictEqual(req.entry.slots?.[slot], session.entry.slots[slot])) throw missingSlotProject(slot, path);
      if (!Object.hasOwn(req.textures ?? {}, slot)) continue;
      const texture = req.textures[slot];
      if (!texture || Object.keys(texture).some(key => key !== 'pngBytesBase64') ||
          typeof texture.pngBytesBase64 !== 'string') throw missingSlotProject(slot, path);
      const existing = session.surfaces.get(slot)?.image;
      const supplied = imageData(Buffer.from(texture.pngBytesBase64, 'base64')).image;
      if (!existing || supplied.width !== existing.width || supplied.height !== existing.height ||
          !Buffer.from(supplied.data).equals(Buffer.from(existing.data))) throw missingSlotProject(slot, path);
    }
    const uvLock = session.sourceModel?.diagnostics?.find(item => item.code === 'blockstateUvLockPreview');
    if (uvLock) throw modelError(uvLock.code, uvLock.vars);
  }

  async function modelNotes({ sessionId }, update) {
    const session = getSession(sessionId);
    if (session.mode !== 'project' || !session.projectRoot) throw modelError('saveAsRequired');
    const root = session.projectRoot;
    return serialize(root, async () => {
      if (session.mode !== 'project' || session.projectRoot !== root) throw modelError('conflict');
      const manifest = await readProject(root);
      const entry = manifest.models.find(model => model.id === session.entry.id);
      if (!entry) throw modelError('missingModel');
      const contents = entry.notes ? await fs.readFile(await filesystemPath(root, entry.notes)) : null;
      const snapshot = normalizeProjectNotes(contents ? parseObject(contents) : null);
      if (!update) return snapshot;
      const next = normalizeProjectNotes(update(structuredClone(snapshot), ref => ref.projectId === entry.id &&
        (ref.scope === 'family' ? ref.familyId === entry.template?.familyId :
          ref.variantId === (entry.template?.variantId ?? entry.id) &&
          ref.sourceRevision === (entry.sourceLock?.revision ?? 'workspace') &&
          ref.resourceKey === (entry.sourceLock?.resourceKey ?? entry.base?.resourceKey ?? entry.id))));
      if (isDeepStrictEqual(snapshot, next)) return snapshot;
      const notes = `.rpm-projects/notes/${randomUUID()}.json`;
      const target = await filesystemPath(root, notes);
      const document = await filesystemPath(root, projectFile);
      const previous = structuredClone(entry);
      entry.notes = notes;
      manifest.schema = 2;
      manifest.updatedAt = new Date().toISOString();
      await writeModelBatch([{
        target, bytes: JSON.stringify(next, null, 2),
        prepare: () => filesystemPath(root, notes, true),
      }], () => atomicWrite(document, JSON.stringify(manifest, null, 2)));
      for (const open of sessions.values()) {
        if (open.projectRoot !== root || !isDeepStrictEqual(open.manifestEntry, previous)) continue;
        open.manifestEntry.notes = notes;
        open.entry.notes = notes;
      }
      return next;
    });
  }

  async function previewModelConversion(req) {
    const session = req.sessionId ? getSession(req.sessionId) : null;
    if (req.expectedRev !== undefined && req.expectedRev !== session?.rev) throw modelError('conflict');
    const surfaces = new Map(req.input == null ? session?.surfaces : undefined);
    const entryFormat = session?.entry?.format;
    const sourceFormat = req.sourceFormat ?? (entryFormat === 'preset' ? undefined : entryFormat);
    const raw = req.input == null ? session?.sourceModel?.raw : parseObject(req.input);
    const ir = req.ir ?? (req.input == null ? session?.ir : undefined);
    if (raw && (sourceFormat ?? detectModelFormat(raw)) === 'bbmodel') {
      for (const [slot, bytes] of parseBbModel(raw).embedded) {
        if (!surfaces.has(slot)) surfaces.set(slot, imageData(bytes));
      }
    }
    for (const [slot, surface] of Object.entries(req.textures ?? {})) {
      if (surface.pngBytesBase64) surfaces.set(slot, imageData(Buffer.from(surface.pngBytesBase64, 'base64')));
    }
    const report = await convertModel({
      sourceFormat,
      targetFormat: req.targetFormat,
      targetVersion: req.targetVersion,
      geometryId: req.geometryId,
      targetGeometryId: req.targetGeometryId,
      multiSlot: req.multiSlot,
      ir,
      raw,
      reference: req.reference,
      sourceDiagnostics: req.input == null ? session?.sourceModel?.diagnostics : undefined,
      surfaces,
      resolveParent: session ? reference => readSide(modelKey(reference), session) : undefined,
      resolveImage: session ? async reference => (await readTextureReference(reference, session))?.image : undefined,
      resolveTexture: session ? async (reference, slot) => {
        const surface = await readTextureReference(reference, session);
        if (surface) surfaces.set(slot, surface);
        return surface;
      } : undefined,
    });
    for (const output of report.outputs) {
      output.slotSurfaces = Object.entries(output.textureSlots).flatMap(([slot, source]) => {
        const surface = surfaces.get(source);
        return surface ? [surfacePayload(slot, surface.key ?? source, surface)] : [];
      });
    }
    return report;
  }

  async function exportModelConversion(req) {
    const report = await previewModelConversion(req);
    if (!report.outputs.length || (report.status === 'approximate' && req.confirmLossy !== true)) return { ...report, paths: [] };
    const { targetFormat } = report;
    const picked = req.destination ?? await io.pickSave('file', targetFormat, report.outputs[0].ir.name);
    if (!picked) return { ...report, paths: [] };
    const suffix = targetFormat === 'java' ? '.json' : targetFormat === 'bbmodel' ? '.bbmodel' : '.geo.json';
    if (!path.basename(picked).toLowerCase().endsWith(suffix)) throw modelError('invalidPath');
    const directory = await fs.realpath(path.dirname(picked));
    const filename = path.basename(picked);
    const stem = filename.slice(0, -suffix.length);
    const paths = report.outputs.map((_, index) => path.join(directory, index === 0 ? filename : `${stem}.part_${index + 1}${suffix}`));
    const staged = [];
    const published = [];
    try {
      for (const output of report.outputs) {
        const temporary = path.join(directory, `.${randomUUID()}.tmp`);
        const handle = await fs.open(temporary, 'wx');
        staged.push(temporary);
        try { await handle.writeFile(JSON.stringify(output.model, null, 2)); }
        finally { await handle.close(); }
      }
      for (const [index, temporary] of staged.entries()) {
        await fs.link(temporary, paths[index]);
        published.push(paths[index]);
      }
    } catch (error) {
      for (const file of published) await fs.unlink(file);
      if (error.code === 'EEXIST') throw modelError('conflict');
      throw error;
    } finally {
      for (const temporary of staged) await fs.unlink(temporary);
    }
    return { ...report, paths };
  }

  const actions = {
    listPresets, listEntityTemplateCatalog, listArchiveTemplates, open, bindTexture, saveAs, save,
    previewArchiveTemplate: req => open({ ...req, mode: 'archive-template' }, false),
    previewModelConversion, exportModelConversion,
    readModelNotes: req => modelNotes(req),
    changeModelNotes: req => modelNotes(req, (snapshot, acceptTarget) =>
      io.applyProjectNotesChange(snapshot, req.change, acceptTarget)),
    listOverlayPresets: () => overlayPresets,
    async presetPreview(req) {
      if (req.overlayHost) {
        const definition = overlayPresets.definitions.find(item => item.id === req.overlayHost.definitionId);
        if (definition) req = { ...req, presetId: overlayGeometryPreset(definition.id, definition.geometryRef, req.overlayHost) };
      }
      if (req.overlayTexture) {
        const definition = overlayPresets.definitions.find(item => item.id === req.overlayTexture.definitionId);
        const key = Object.hasOwn(definition?.textureResources ?? {}, req.overlayTexture.familyId)
          ? definition.textureResources[req.overlayTexture.familyId] : null;
        const bytes = key && (cubeBricks.legacyTexture('', { texturePath: key }) ?? await io.readPresetTexture?.(key, req.presetId));
        if (!bytes) throw modelError('missingTexture');
        const data = imageData(bytes);
        return { model: emptyModel('preset', definition.id), pngBytesBase64: data.bytes.toString('base64'),
          texSize: [data.image.width, data.image.height], camera: cubeBricks.preview,
          slotSurfaces: [surfacePayload('layer0', key, data)] };
      }
      if (req.textureOnly) {
        const version = listEntityTemplateCatalog().flatMap(family => Object.values(family.editions).flat())
          .find(item => item.presetId === req.presetId && item.missingGeometry);
        const key = version?.originalVariants.find(item => item.id === req.textureVariant)?.texturePath;
        const bytes = key && await io.readPresetTexture?.(key, req.presetId);
        if (!bytes) throw modelError('missingTexture');
        const model = emptyModel('preset', version.presetId, version.texSize);
        const surfaces = new Map([['layer0', imageData(bytes)]]);
        if (req.scale !== undefined && req.scale !== 1) scaleTemplate(model, surfaces, req.scale, req.sampling);
        const data = surfaces.get('layer0');
        return { model, pngBytesBase64: data.bytes.toString('base64'),
          texSize: [data.image.width, data.image.height], camera: cubeBricks.preview,
          slotSurfaces: [surfacePayload('layer0', key, data)] };
      }
      const preview = await presetPreview(req);
      const model = preview.model;
      const slots = new Map(preview.slots);
      if (req.scale !== undefined && req.scale !== 1) scaleTemplate(model, slots, req.scale, req.sampling);
      const data = slots.values().next().value ?? preview.data;
      return { model, pngBytesBase64: data.bytes.toString('base64'),
        texSize: [data.image.width, data.image.height], camera: cubeBricks.preview,
        diagnostic: preview.diagnostic,
        slotSurfaces: [...slots].map(([slot, surface]) => surfacePayload(slot, req.presetId, surface)) };
    },
    previewPackModel: req => open({ ...req, mode: 'pack' }, false),
    close: ({ sessionId }) => sessions.delete(sessionId),
    listModelProjects: async (req = {}) => ({
      recentStandalone: await recent(),
      packEntries: req.root && req.version ? (await io.readCreator(req.root, req.version)).models : [],
    }),
  };
  return async (action, req) => {
    try {
      if (!Object.hasOwn(actions, action)) throw modelError('invalidAction');
      return { ok: true, value: await actions[action](req) };
    } catch (error) {
      const known = /^(?:model|projectNotes)\./.test(error.messageKey ?? '');
      return { ok: false, code: known ? error.code : 'io', messageKey: known ? error.messageKey : 'model.error.io', vars: error.vars };
    }
  };
}

module.exports = { createModelService, readProject, createModelIpcAuthorization, writeModelBatch, convertModel, detectModelFormat };

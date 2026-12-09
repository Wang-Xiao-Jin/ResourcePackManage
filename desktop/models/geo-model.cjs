const { isDeepStrictEqual } = require('node:util');
const { faces, vector, modelError, parseObject, emptyModel, validateModel } = require('./ir.cjs');

function position(value) {
  const [east, height, depth] = vector(value, [0, 0, 0]);
  return [-east || 0, height, depth];
}

function rotation(value) {
  const [pitch, yaw, roll] = vector(value, [0, 0, 0]);
  return [pitch, -yaw || 0, -roll || 0];
}

function opposite(face) {
  return face === 'east' ? 'west' : face === 'west' ? 'east' : face;
}

function geoBoxFaces(cube) {
  const [left, top] = cube.uv.offset;
  const [width, height, depth] = cube.size;
  const strip = top + depth;
  const inner = left + depth;
  const outer = inner + width;
  const far = outer + depth;
  const rectangles = {
    east: [left, strip, inner, strip + height],
    north: [inner, strip, outer, strip + height],
    west: [outer, strip, far, strip + height],
    south: [far, strip, far + width, strip + height],
    up: [outer, strip, inner, top],
    down: [outer + width, top, outer, strip],
  };
  return Object.fromEntries(faces.map(face => {
    const mapped = cube.mirror ? ({ west: 'east', east: 'west' })[face] ?? face : face;
    return [face, { slot: 'layer0', uv: rectangles[mapped], ...(cube.mirror && { mirrorU: true }) }];
  }));
}

function roundTripFields(target, current, previous, fields) {
  for (const [field, encode] of Object.entries(fields)) {
    if (previous && isDeepStrictEqual(current[field], previous[field])) continue;
    const value = encode(current[field], current);
    if (value === undefined) delete target[field];
    else target[field] = value;
  }
  return target;
}

function geometryList(raw) {
  if (Array.isArray(raw['minecraft:geometry'])) {
    return raw['minecraft:geometry'].map((body, index) => ({ id: body.description?.identifier, body, index }));
  }
  return Object.entries(raw).filter(([id]) => id.startsWith('geometry.')).map(([id, body]) => ({ id, body }));
}

function readUv(raw, size) {
  if (Array.isArray(raw) || raw === undefined) return { kind: 'box', offset: vector(raw, [0, 0]) };
  const mapped = {};
  for (const face of faces) {
    const entry = raw[face];
    if (!entry) continue;
    const [left, top] = vector(entry.uv, [0, 0]);
    const [width, height] = vector(entry.uv_size, face === 'up' || face === 'down'
      ? [size[0], size[2]]
      : [face === 'east' || face === 'west' ? size[2] : size[0], size[1]]);
    mapped[opposite(face)] = { slot: entry.material_instance ?? 'layer0', uv: [left, top, left + width, top + height] };
    if (entry.uv_rotation !== undefined) mapped[opposite(face)].rotation = entry.uv_rotation;
  }
  return { kind: 'faces', faces: mapped };
}

function resolveBedrockBlock({ definition, geometries = [], atlas = {}, aliases = {}, evaluateCondition } = {}) {
  const diagnostics = [];
  const block = definition?.['minecraft:block'] ?? definition;
  const textureData = atlas.texture_data ?? atlas;
  const models = new Map(geometries.flatMap(raw => geometryList(parseObject(raw)).map(({ id }) => [id, raw])));
  function texturePaths(texture) {
    const visited = new Set();
    while (typeof texture === 'string' && (Object.hasOwn(aliases, texture) || texture.startsWith('#'))) {
      if (visited.has(texture)) {
        diagnostics.push({ code: 'textureCycle', vars: { texture } });
        return [];
      }
      visited.add(texture);
      texture = aliases[texture] ?? aliases[texture.slice(1)] ?? textureData[texture.slice(1)]?.textures;
    }
    const value = textureData[texture]?.textures ?? texture;
    const paths = (Array.isArray(value) ? value : [value]).map(entry => entry?.path ?? entry)
      .filter(entry => typeof entry === 'string' && entry.includes('/'));
    if (!paths.length) diagnostics.push({ code: 'missingTexture', vars: { texture } });
    return paths;
  }
  function resolve(components, condition, geometryId) {
    const geometry = components['minecraft:geometry'];
    geometryId ??= typeof geometry === 'string' ? geometry : geometry?.identifier;
    const model = models.has(geometryId) ? parseGeoModel(models.get(geometryId), { geometryId }).ir : null;
    if (!model && block) diagnostics.push({ code: 'missingGeometry', vars: { geometryId } });
    const instances = components['minecraft:material_instances'] ?? {};
    const resolved = new Map();
    const visiting = new Set();
    function resolveMaterial(slot) {
      if (resolved.has(slot)) return resolved.get(slot);
      if (visiting.has(slot)) {
        diagnostics.push({ code: 'textureCycle', vars: { texture: slot, slot } });
        return { paths: [] };
      }
      if (!Object.hasOwn(instances, slot)) {
        diagnostics.push({ code: 'missingTexture', vars: { texture: slot, slot } });
        return { paths: [] };
      }
      visiting.add(slot);
      const material = instances[slot];
      const result = typeof material === 'string'
        ? resolveMaterial(Object.hasOwn(instances, material) ? material : material.replace(/^#/, ''))
        : { ...material, paths: texturePaths(material?.texture) };
      visiting.delete(slot);
      resolved.set(slot, result);
      return result;
    }
    const materials = Object.fromEntries(Object.keys(instances).map(slot => [slot, resolveMaterial(slot)]));
    if (model) {
      model.textures = Object.fromEntries(Object.entries(materials).flatMap(([slot, material]) =>
        material.paths.length ? [[slot === '*' ? 'layer0' : slot, material.paths[0]]] : []));
    }
    return { condition, geometryId, model, materials };
  }
  if (!block) {
    diagnostics.push({ code: 'missingBlockDefinition' });
    return { branches: [...models.keys()].map(id => resolve({}, undefined, id)),
      textures: Object.keys(textureData).map(alias => ({ alias, paths: texturePaths(alias) })), diagnostics };
  }
  const base = block.components ?? {};
  let active = base;
  const branches = [resolve(base)];
  for (const permutation of block.permutations ?? []) {
    const matched = evaluateCondition?.(permutation.condition);
    if (matched) active = { ...active, ...permutation.components };
    branches.push({ ...resolve({ ...base, ...permutation.components }, permutation.condition), matched });
  }
  return { branches, active: evaluateCondition ? resolve(active) : undefined, diagnostics };
}

function parseGeoModel(input, options = {}) {
  const raw = parseObject(input);
  const geometries = geometryList(raw);
  const selected = options.geometryId ? geometries.find(geometry => geometry.id === options.geometryId) : geometries[0];
  if (!selected?.id) throw modelError('missingGeometry');
  const { body, id } = selected;
  const ir = emptyModel(options.format === 'gecko' ? 'gecko' : 'bedrock', options.name ?? id, [
    body.description?.texture_width ?? body.texturewidth ?? 64,
    body.description?.texture_height ?? body.textureheight ?? 64,
  ]);
  Object.assign(ir, { geometryId: id, geometryIds: geometries.map(geometry => geometry.id), formatVersion: raw.format_version ?? '1.8.0' });
  const originals = new Map();
  for (const bone of body.bones ?? []) {
    ir.bones.push({ id: bone.name, name: bone.name, parent: bone.parent ?? null, pivot: position(bone.pivot), rotation: rotation(bone.rotation), mirror: bone.mirror });
    originals.set(bone.name, bone);
    for (const [name, locator] of Object.entries(bone.locators ?? {})) {
      if (!locator || typeof locator !== 'object') throw modelError('invalidGeometry', { id: name });
      (ir.locators ??= []).push({ id: JSON.stringify([bone.name, name]), name, bone: bone.name,
        position: position(Array.isArray(locator) ? locator : locator.offset),
        rotation: rotation(Array.isArray(locator) ? undefined : locator.rotation) });
    }
    for (const [index, cube] of (bone.cubes ?? []).entries()) {
      const cubeId = `${bone.name}:${index}`;
      const size = vector(cube.size, [0, 0, 0]);
      const origin = position(cube.origin);
      origin[0] -= size[0];
      ir.cubes.push({
        id: cubeId, name: cubeId, bone: bone.name, origin, size,
        pivot: position(cube.pivot ?? bone.pivot), rotation: rotation(cube.rotation),
        inflate: cube.inflate ?? bone.inflate ?? 0, mirror: cube.mirror ?? bone.mirror ?? false, uv: readUv(cube.uv, size),
      });
      originals.set(cubeId, cube);
    }
  }
  return { ir: validateModel(ir), raw, originals };
}

function encodeUv(mapping, previous) {
  if (mapping.kind === 'box') return mapping.offset;
  const result = {};
  for (const [face, entry] of Object.entries(mapping.faces)) {
    const key = opposite(face);
    const [left, top, right, bottom] = [entry.uv[entry.mirrorU ? 2 : 0], entry.uv[entry.mirrorV ? 3 : 1],
      entry.uv[entry.mirrorU ? 0 : 2], entry.uv[entry.mirrorV ? 1 : 3]];
    result[key] = { ...(!Array.isArray(previous) ? previous?.[key] : undefined), uv: [left, top], uv_size: [right - left, bottom - top] };
    if (entry.rotation !== undefined) result[key].uv_rotation = entry.rotation;
    else delete result[key].uv_rotation;
    if (entry.slot !== 'layer0') result[key].material_instance = entry.slot;
    else delete result[key].material_instance;
  }
  return result;
}

function writeGeoModel(ir, source = null) {
  validateModel(ir);
  if (!source?.raw) source = null;
  const raw = source ? structuredClone(source.raw) : { format_version: '1.12.0', 'minecraft:geometry': [] };
  const prior = source?.ir;
  const selected = geometryList(raw).find(entry => entry.id === prior?.geometryId);
  const body = selected?.body ?? (prior ? {} : { description: {} });
  if (body.description || selected?.index !== undefined || !selected) {
    body.description ??= {};
    if (!prior || ir.geometryId !== prior.geometryId) body.description.identifier = ir.geometryId;
    if (!prior || !isDeepStrictEqual(ir.uvSize, prior.uvSize)) {
      [body.description.texture_width, body.description.texture_height] = ir.uvSize;
    }
    if (!selected) raw['minecraft:geometry'].push(body);
  } else {
    if (ir.geometryId !== prior.geometryId) {
      delete raw[prior.geometryId];
      raw[ir.geometryId] = body;
    }
    if (!isDeepStrictEqual(ir.uvSize, prior.uvSize)) [body.texturewidth, body.textureheight] = ir.uvSize;
  }
  const locatorsChanged = !isDeepStrictEqual(ir.locators, prior?.locators);
  if (prior && isDeepStrictEqual(ir.bones, prior.bones) && isDeepStrictEqual(ir.cubes, prior.cubes) && !locatorsChanged) return raw;
  const oldBones = new Map(prior?.bones.map(bone => [bone.id, bone]));
  const oldCubes = new Map(prior?.cubes.map(cube => [cube.id, cube]));
  const names = new Map();
  const reserved = new Set(ir.bones.map(bone => bone.name));
  const used = new Set();
  for (const bone of ir.bones) {
    let name = bone.name;
    for (let suffix = 2; used.has(name) || (name !== bone.name && reserved.has(name)); suffix++) name = `${bone.name}_${suffix}`;
    used.add(name);
    names.set(bone.id, name);
  }
  const bones = [...ir.bones];
  let rootId = 'root';
  while (names.has(rootId) || used.has(rootId)) rootId += '_';
  if (ir.cubes.some(cube => cube.bone === null) || ir.locators?.some(locator => locator.bone === null)) {
    bones.push({ id: rootId, name: rootId, parent: null, pivot: [0, 0, 0], rotation: [0, 0, 0] });
    names.set(rootId, rootId);
  }
  body.bones = bones.map(bone => {
    const oldBone = oldBones.get(bone.id);
    const original = source?.originals.get(bone.id);
    const result = roundTripFields(structuredClone(original ?? {}), bone, oldBone, {
      name: () => names.get(bone.id), parent: value => names.get(value), pivot: position, rotation, mirror: value => value,
    });
    if (bone.name !== names.get(bone.id)) result.name = names.get(bone.id);
    if (bone.parent && names.get(bone.parent) !== oldBones.get(bone.parent)?.name) result.parent = names.get(bone.parent);
    if (locatorsChanged) {
      const locators = (ir.locators ?? []).filter(locator => (locator.bone ?? rootId) === bone.id);
      if (locators.length) result.locators = Object.fromEntries(locators.map(locator => {
        const old = original?.locators?.[locator.name];
        const offset = position(locator.position);
        const oldProperties = Array.isArray(old) ? undefined : old;
        return [locator.name, oldProperties || locator.rotation.some(Boolean)
          ? { ...oldProperties, offset, rotation: rotation(locator.rotation) } : offset];
      }));
      else delete result.locators;
    }
    const cubes = ir.cubes.filter(cube => (cube.bone ?? rootId) === bone.id);
    if (cubes.length || original?.cubes) {
      result.cubes = cubes.map(cube => {
        const previous = oldCubes.get(cube.id);
        const originalCube = source?.originals.get(cube.id);
        const encoded = roundTripFields(structuredClone(originalCube ?? {}), cube, previous, {
          origin: (value, item) => [-(value[0] + item.size[0]) || 0, value[1], value[2]],
          size: value => value, pivot: position, rotation, inflate: value => value, mirror: value => value,
          uv: value => encodeUv(value, originalCube?.uv),
        });
        if (previous && cube.size[0] !== previous.size[0]) encoded.origin = [-(cube.origin[0] + cube.size[0]) || 0, cube.origin[1], cube.origin[2]];
        return encoded;
      });
    }
    return result;
  });
  return raw;
}

module.exports = { parseGeoModel, writeGeoModel, resolveBedrockBlock, geoBoxFaces, geometryList };

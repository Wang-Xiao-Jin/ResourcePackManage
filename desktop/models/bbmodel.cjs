const { isDeepStrictEqual } = require('node:util');
const { faces, emptyModel, modelError, parseObject, validateModel, vector } = require('./ir.cjs');
const { geoBoxFaces } = require('./geo-model.cjs');

function boxFaceMapping(size, offset, mirror) {
  const [width, height, depth] = size;
  const [left, top] = offset;
  const edge = top + depth;
  const front = left + depth;
  const side = front + width;
  const back = side + depth;
  const rectangles = {
    east: [left, edge, front, edge + height],
    north: [front, edge, side, edge + height],
    west: [side, edge, back, edge + height],
    south: [back, edge, back + width, edge + height],
    up: [side, edge, front, top],
    down: [side + width, top, side, edge],
  };
  return Object.fromEntries(faces.map(face => {
    const [start, vStart, end, vEnd] = rectangles[mirror ? ({ east: 'west', west: 'east' })[face] ?? face : face];
    return [face, { slot: 'layer0', uv: mirror ? [end, vStart, start, vEnd] : [start, vStart, end, vEnd] }];
  }));
}

function parseBbModel(input, options = {}) {
  const raw = parseObject(input);
  if (!raw.meta || !Array.isArray(raw.elements) || !Array.isArray(raw.outliner)) throw modelError('invalidGeometry');
  const ir = emptyModel('bbmodel', options.name ?? raw.name ?? 'model', [
    raw.resolution?.width ?? 16, raw.resolution?.height ?? 16,
  ]);
  ir.formatVersion = raw.meta.format_version ?? '4.0';
  ir.edition = /bedrock/.test(raw.meta.model_format ?? '') ? 'bedrock' : 'java';
  const embedded = new Map();
  for (const [index, texture] of (raw.textures ?? []).entries()) {
    const slot = `layer${index}`;
    ir.textures[slot] = `${slot}.png`;
    const uvWidth = texture.uv_width ?? (index === 0 ? ir.uvSize[0] : texture.width ?? ir.uvSize[0]);
    const uvHeight = texture.uv_height ?? (index === 0 ? ir.uvSize[1] : texture.height ?? ir.uvSize[1]);
    if (uvWidth > 0 && uvHeight > 0) (ir.textureUv ??= {})[slot] = { uvWidth, uvHeight };
    const data = /^data:image\/png;base64,([a-z0-9+/=]+)$/i.exec(texture.source ?? '');
    if (data) embedded.set(slot, Buffer.from(data[1], 'base64'));
  }
  const parents = new Map();
  function walk(nodes, parent) {
    for (const node of nodes) {
      if (typeof node === 'string') { parents.set(node, parent); continue; }
      if (!node || typeof node.uuid !== 'string') throw modelError('invalidGeometry');
      ir.bones.push({ id: node.uuid, name: node.name ?? node.uuid, parent,
        pivot: vector(node.origin, [0, 0, 0]), rotation: vector(node.rotation, [0, 0, 0]), visible: node.visibility !== false });
      walk(node.children ?? [], node.uuid);
    }
  }
  walk(raw.outliner, null);
  for (const [index, element] of raw.elements.entries()) {
    if (element.type === 'locator') {
      const id = element.uuid ?? `locator-${index}`;
      (ir.locators ??= []).push({ id, name: element.name ?? id, bone: parents.get(id) ?? null,
        position: vector(element.position, [0, 0, 0]), rotation: vector(element.rotation, [0, 0, 0]) });
      continue;
    }
    if (element.type !== undefined && element.type !== 'cube') continue;
    const id = element.uuid ?? `cube-${index}`;
    const from = vector(element.from, [0, 0, 0]);
    const to = vector(element.to, from);
    const box = element.box_uv ?? raw.meta.box_uv ?? false;
    const size = to.map((value, axis) => value - from[axis]);
    const mirror = Boolean(element.mirror_uv);
    const offset = vector(element.uv_offset, [0, 0]);
    const standard = box ? boxFaceMapping(element.box_uv_floor ? size.map(value => Math.floor(value + 1e-7)) : size, offset, mirror) : {};
    const mapping = {};
    for (const face of faces) {
      const value = element.faces?.[face];
      if (value?.texture === null || value?.enabled === false || (!value && !standard[face])) continue;
      const index = Number(value?.texture ?? 0);
      const rotation = [90, 180, 270].includes(value?.rotation) ? value.rotation : undefined;
      mapping[face] = { slot: `layer${Number.isInteger(index) && index >= 0 ? index : 0}`,
        uv: vector(value?.uv, standard[face]?.uv ?? [0, 0, 0, 0]), ...(rotation && { rotation }) };
    }
    ir.cubes.push({ id, name: element.name ?? id, bone: parents.get(id) ?? null, origin: from,
      size, pivot: vector(element.origin, [0, 0, 0]),
      rotation: vector(element.rotation, [0, 0, 0]), inflate: element.inflate ?? 0, mirror: Boolean(element.mirror_uv),
      visible: element.visibility !== false, rescale: element.rescale === true, uv: { kind: 'faces', faces: mapping } });
  }
  return { ir: validateModel(ir), raw, embedded, diagnostics: [] };
}

function writeBbModel(ir, source, surfaces = new Map()) {
  validateModel(ir);
  const raw = structuredClone(source?.raw ?? { meta: {
    format_version: ir.formatVersion.startsWith('4.') ? ir.formatVersion : '4.0',
    model_format: ir.edition === 'bedrock' ? 'bedrock' : 'free',
  }, elements: [], outliner: [], textures: [] });
  const previous = source?.ir;
  if (!previous || !isDeepStrictEqual(ir.uvSize, previous.uvSize)) {
    raw.resolution = { ...raw.resolution, width: ir.uvSize[0], height: ir.uvSize[1] };
  }
  const originalBones = new Map();
  function indexBones(nodes) {
    for (const node of nodes) if (typeof node !== 'string') {
      originalBones.set(node.uuid, node);
      indexBones(node.children ?? []);
    }
  }
  const slots = [...new Set([
    ...(raw.textures ?? []).map((_, index) => `layer${index}`), ...Object.keys(ir.textures), ...surfaces.keys(),
  ])];
  if (!previous || !isDeepStrictEqual(ir.cubes, previous.cubes) || !isDeepStrictEqual(ir.bones, previous.bones) ||
      !isDeepStrictEqual(ir.locators, previous.locators)) {
    const oldElements = new Map(raw.elements.map(element => [element.uuid, element]));
    const oldCubes = new Map(previous?.cubes.map(cube => [cube.id, cube]));
    const unsupported = raw.elements.filter(element => element.type !== undefined && !['cube', 'locator'].includes(element.type));
    const unsupportedIds = new Set(unsupported.map(element => element.uuid));
    raw.elements = [...unsupported, ...(ir.locators ?? []).map(locator => ({
      ...oldElements.get(locator.id), uuid: locator.id, type: 'locator', name: locator.name,
      position: locator.position, rotation: locator.rotation,
    })), ...ir.cubes.map(cube => {
      const original = oldElements.get(cube.id);
      if (original && isDeepStrictEqual(cube, oldCubes.get(cube.id))) return original;
      const element = { ...original, type: 'cube', uuid: cube.id, name: cube.name, from: cube.origin,
        to: cube.origin.map((value, axis) => value + cube.size[axis]), origin: cube.pivot, rotation: cube.rotation,
        inflate: cube.inflate, mirror_uv: cube.mirror, visibility: cube.visible !== false, box_uv: cube.uv.kind === 'box' };
      if (cube.uv.kind === 'box') element.uv_offset = cube.uv.offset;
      const maps = cube.uv.kind === 'faces' ? cube.uv.faces : geoBoxFaces(cube);
      element.faces = Object.fromEntries(faces.map(face => {
        const map = maps[face];
        const prior = original?.faces?.[face];
        return [face, map ? { ...prior, ...(prior?.enabled === false && { enabled: true }),
          uv: [map.uv[map.mirrorU ? 2 : 0], map.uv[map.mirrorV ? 3 : 1], map.uv[map.mirrorU ? 0 : 2], map.uv[map.mirrorV ? 1 : 3]],
          rotation: map.rotation ?? 0, texture: slots.indexOf(map.slot) } : { ...prior, texture: null }];
      }));
      return element;
    })];
    indexBones(raw.outliner);
    const outliner = parent => {
      const original = parent === null ? raw.outliner : originalBones.get(parent)?.children ?? [];
      return [
        ...original.filter(node => typeof node === 'string' && unsupportedIds.has(node)),
        ...ir.bones.filter(bone => bone.parent === parent).map(bone => ({
          ...originalBones.get(bone.id), uuid: bone.id, name: bone.name, origin: bone.pivot, rotation: bone.rotation,
          visibility: bone.visible !== false, children: outliner(bone.id),
        })),
        ...ir.cubes.filter(cube => cube.bone === parent).map(cube => cube.id),
        ...(ir.locators ?? []).filter(locator => locator.bone === parent).map(locator => locator.id),
      ];
    };
    raw.outliner = outliner(null);
  }
  raw.textures = slots.map((slot, index) => {
    const texture = raw.textures?.[index];
    const bytes = surfaces.get(slot)?.bytes;
    const result = bytes && !bytes.equals(source?.embedded.get(slot) ?? Buffer.alloc(0))
      ? { ...texture, id: texture?.id ?? String(index), name: texture?.name ?? `${slot}.png`, source: `data:image/png;base64,${bytes.toString('base64')}` }
      : texture ?? { id: String(index), name: `${slot}.png` };
    const size = ir.textureUv?.[slot];
    return size && !isDeepStrictEqual(size, previous?.textureUv?.[slot])
      ? { ...result, uv_width: size.uvWidth, uv_height: size.uvHeight } : result;
  });
  return raw;
}

function bbModelToJava(ir) {
  if (ir.bones.some(bone => bone.rotation.some(angle => angle !== 0))) throw modelError('invalidGeometry');
  const cubes = ir.cubes.map(cube => {
    const maps = cube.uv.kind === 'faces' ? cube.uv.faces : geoBoxFaces(cube);
    const javaFaces = Object.fromEntries(Object.entries(maps).map(([face, map]) => {
      const size = ir.textureUv?.[map.slot];
      const dimensions = size ? [size.uvWidth, size.uvHeight] : ir.uvSize;
      return [face, { ...map, uv: map.uv.map((value, axis) => value * 16 / dimensions[axis % 2]) }];
    }));
    return { ...cube, bone: null, origin: cube.origin.map(value => value - cube.inflate),
      size: cube.size.map(value => value + 2 * cube.inflate), inflate: 0, mirror: false, uv: { kind: 'faces', faces: javaFaces } };
  });
  const { textureUv, locators, ...model } = ir;
  return { ...model, bones: [], cubes, uvSize: [16, 16] };
}

module.exports = { parseBbModel, writeBbModel, bbModelToJava, boxFaceMapping };

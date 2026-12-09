const { isDeepStrictEqual } = require('node:util');
const { faces, displaySlots, vector, modelError, parseObject, emptyModel, validateModel } = require('./ir.cjs');

const faceSet = textures => Object.fromEntries(faces.map(face => [face, { texture: `#${textures[face] ?? textures.default ?? face}` }]));
const fullCube = textures => ({ from: [0, 0, 0], to: [16, 16, 16], faces: faceSet(textures) });
const cross = [45, -45].map(angle => ({
  from: [0.8, 0, 8], to: [15.2, 16, 8],
  rotation: { origin: [8, 8, 8], axis: 'y', angle, rescale: true },
  faces: { north: { texture: '#cross' }, south: { texture: '#cross' } },
}));
const noPlacement = [0, 0, 0];
const builtin = {
  'block/block': {},
  'block/cube': { elements: [fullCube({})] },
  'block/cube_all': { textures: { particle: '#all' }, elements: [fullCube({ default: 'all' })] },
  'block/cube_column': { textures: { particle: '#side' }, elements: [fullCube({ default: 'side', up: 'end', down: 'end' })] },
  'block/orientable': { textures: { particle: '#side' }, elements: [fullCube({ default: 'side', north: 'front', up: 'top', down: 'top' })] },
  'block/cross': { textures: { particle: '#cross' }, ambientocclusion: false, elements: cross },
  'builtin/generated': {},
  'item/generated': {
    parent: 'builtin/generated', gui_light: 'front', display: {
      ground: { translation: [0, 2, 0], scale: [0.5, 0.5, 0.5] },
      head: { rotation: [0, 180, 0], translation: [0, 13, 7] },
      thirdperson_righthand: { translation: [0, 3, 1], scale: [0.55, 0.55, 0.55] },
      thirdperson_lefthand: { translation: [0, 3, 1], scale: [0.55, 0.55, 0.55] },
      firstperson_righthand: { rotation: [0, -90, 25], translation: [1.13, 3.2, 1.13], scale: [0.68, 0.68, 0.68] },
      firstperson_lefthand: { rotation: [0, 90, -25], translation: [1.13, 3.2, 1.13], scale: [0.68, 0.68, 0.68] },
      fixed: { rotation: [0, 180, 0] },
    },
  },
  'item/handheld': {
    parent: 'item/generated', display: {
      thirdperson_righthand: { rotation: [0, -90, 55], translation: [0, 4, 0.5], scale: [0.85, 0.85, 0.85] },
      thirdperson_lefthand: { rotation: [0, 90, -55], translation: [0, 4, 0.5], scale: [0.85, 0.85, 0.85] },
      firstperson_righthand: { rotation: [0, -90, 25], translation: [1.13, 3.2, 1.13], scale: [0.68, 0.68, 0.68] },
      firstperson_lefthand: { rotation: [0, 90, -25], translation: [1.13, 3.2, 1.13], scale: [0.68, 0.68, 0.68] },
    },
  },
};

function location(ref) {
  if (typeof ref !== 'string' || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(ref) ||
      ref.slice(ref.indexOf(':') + 1).split('/').some(part => !part || part === '.' || part === '..')) {
    throw modelError('invalidReference', { ref });
  }
  return ref.includes(':') ? ref : `minecraft:${ref}`;
}

function defaultUv(face, from, to) {
  const [left, bottom, back] = from;
  const [right, top, front] = to;
  switch (face) {
    case 'down': return [left, 16 - front, right, 16 - back];
    case 'up': return [left, back, right, front];
    case 'north': return [16 - right, 16 - top, 16 - left, 16 - bottom];
    case 'south': return [left, 16 - top, right, 16 - bottom];
    case 'west': return [back, 16 - top, front, 16 - bottom];
    case 'east': return [16 - front, 16 - top, 16 - back, 16 - bottom];
  }
}

function readElement(element, index) {
  const origin = vector(element.from, noPlacement);
  const end = vector(element.to, noPlacement);
  const rotation = [...noPlacement];
  const axis = element.rotation?.axis;
  if (axis !== undefined) {
    const axisIndex = ['x', 'y', 'z'].indexOf(axis);
    if (axisIndex < 0 || !Number.isFinite(element.rotation.angle)) throw modelError('invalidGeometry');
    rotation[axisIndex] = element.rotation.angle;
  }
  const mapped = {};
  for (const face of faces) {
    const entry = element.faces?.[face];
    if (!entry) continue;
    mapped[face] = {
      slot: entry.texture?.startsWith('#') ? entry.texture.slice(1) : entry.texture ?? 'missing',
      uv: vector(entry.uv, defaultUv(face, origin, end)),
      ...(entry.rotation !== undefined && { rotation: entry.rotation }),
      ...(entry.tintindex !== undefined && { tintindex: entry.tintindex }),
      ...(entry.cullface !== undefined && { cullface: entry.cullface }),
    };
  }
  return {
    id: `element:${index}`, name: element.name ?? `element:${index}`, bone: null, origin,
    size: end.map((value, axisIndex) => value - origin[axisIndex]),
    pivot: vector(element.rotation?.origin, [8, 8, 8]), rotation, rotationAxis: axis,
    rescale: element.rotation?.rescale, inflate: 0, mirror: false, uv: { kind: 'faces', faces: mapped },
  };
}

function generatedLayer(slot, image, index) {
  const width = image?.width ?? 16;
  const height = image?.height ?? 16;
  const solid = (column, row) => column >= 0 && row >= 0 && column < width && row < height &&
    (!image || image.data[(row * width + column) * 4 + 3] !== 0);
  const depth = 7.5 + index / 1024;
  const cubes = [];
  const add = (origin, size, mapped) => cubes.push({
    id: `generated:${slot}:${cubes.length}`, name: slot, bone: null, origin, size,
    pivot: [8, 8, 8], rotation: [...noPlacement], inflate: 0, mirror: false, generatedExtrusion: true,
    uv: { kind: 'faces', faces: mapped },
  });
  const uv = (left, top, right, bottom) => ({ slot, uv: [left * 16 / width, top * 16 / height, right * 16 / width, bottom * 16 / height], tintindex: index });
  add([0, 0, depth], [16, 16, 1], { south: uv(0, 0, width, height), north: uv(width, 0, 0, height) });
  const directions = [
    { face: 'west', dx: -1, dy: 0 }, { face: 'east', dx: 1, dy: 0 },
    { face: 'up', dx: 0, dy: -1 }, { face: 'down', dx: 0, dy: 1 },
  ];
  for (const { face, dx, dy } of directions) {
    for (let edge = 0; edge < (dx ? width : height); edge++) {
      const length = dx ? height : width;
      const exposed = index => {
        const column = dx ? edge : index;
        const row = dx ? index : edge;
        return solid(column, row) && !solid(column + dx, row + dy);
      };
      for (let start = 0; start < length; start++) {
        if (!exposed(start)) continue;
        let end = start + 1;
        while (end < length && exposed(end)) end++;
        if (dx) {
          add([(edge + (dx > 0 ? 1 : 0)) * 16 / width, 16 - end * 16 / height, depth],
            [0, (end - start) * 16 / height, 1], { [face]: uv(edge, start, edge + 1, end) });
        } else {
          add([start * 16 / width, 16 - (edge + (dy > 0 ? 1 : 0)) * 16 / height, depth],
            [(end - start) * 16 / width, 0, 1], { [face]: uv(start, edge, end, edge + 1) });
        }
        start = end - 1;
      }
    }
  }
  return cubes;
}

async function parseJavaModel(input, options = {}) {
  const raw = parseObject(input);
  const chain = [raw];
  const references = new Set(options.reference ? [location(options.reference)] : []);
  const diagnostics = [];
  let generated = false;
  let current = raw;
  while (current.parent) {
    const ref = location(current.parent);
    if (references.has(ref)) throw modelError('parentCycle', { ref });
    if (references.size >= 128) throw modelError('invalidGeometry');
    references.add(ref);
    if (ref === 'minecraft:builtin/generated') generated = true;
    const parent = await options.resolveParent?.(ref) ?? (ref.startsWith('minecraft:') ? builtin[ref.slice(10)] : undefined);
    if (!parent) {
      diagnostics.push({ code: 'missingParent', messageKey: 'model.error.missingParent', vars: { ref } });
      break;
    }
    current = parseObject(parent);
    chain.unshift(current);
  }
  const merged = Object.assign({}, ...chain);
  const rawTextures = Object.assign(Object.create(null), ...chain.map(part => part.textures));
  const resolved = Object.create(null);
  for (const slot of Object.keys(rawTextures)) {
    const visited = new Set([slot]);
    let ref = rawTextures[slot];
    while (typeof ref === 'string' && ref.startsWith('#')) {
      const next = ref.slice(1);
      if (visited.has(next)) throw modelError('textureCycle', { slot });
      visited.add(next);
      ref = rawTextures[next];
    }
    if (typeof ref === 'string') resolved[slot] = location(ref);
    else diagnostics.push({ code: 'missingTexture', messageKey: 'model.error.missingTexture', vars: { slot } });
  }
  const ir = emptyModel('java', options.name ?? 'model');
  const displays = Object.assign({}, ...chain.map(part => part.display));
  for (const slot of displaySlots) {
    const entry = displays[slot];
    if (!entry) continue;
    ir.display[slot] = {
      rotation: vector(entry.rotation, noPlacement), translation: vector(entry.translation, noPlacement), scale: vector(entry.scale, [1, 1, 1]),
    };
  }
  if (ir.display.thirdperson_righthand && !ir.display.thirdperson_lefthand) ir.display.thirdperson_lefthand = structuredClone(ir.display.thirdperson_righthand);
  if (ir.display.firstperson_righthand && !ir.display.firstperson_lefthand) ir.display.firstperson_lefthand = structuredClone(ir.display.firstperson_righthand);
  Object.assign(ir, { parentPath: raw.parent ?? null, textures: resolved, ambientocclusion: merged.ambientocclusion, guiLight: merged.gui_light });
  if (merged.elements !== undefined) {
    ir.cubes = merged.elements.map(readElement);
    const missing = new Set();
    for (const [index, cube] of ir.cubes.entries()) {
      for (const [face, mapping] of Object.entries(cube.uv.faces)) {
        const texture = merged.elements[index].faces[face].texture;
        if (typeof texture === 'string' && !texture.startsWith('#')) resolved[mapping.slot] = location(texture);
        if (!Object.hasOwn(resolved, mapping.slot)) missing.add(mapping.slot);
      }
    }
    for (const slot of missing) {
      if (!diagnostics.some(item => item.code === 'missingTexture' && item.vars.slot === slot)) {
        diagnostics.push({ code: 'missingTexture', messageKey: 'model.error.missingTexture', vars: { slot } });
      }
    }
  }
  else if (generated) {
    ir.isExtrudedGenerated = true;
    for (let index = 0; index < 5; index++) {
      const slot = `layer${index}`;
      if (resolved[slot]) ir.cubes.push(...generatedLayer(slot, await options.resolveImage?.(resolved[slot]), index));
    }
  }
  return { ir: validateModel(ir), raw, elements: merged.elements, diagnostics };
}

function writeJavaModel(ir, source = null, options = {}) {
  validateModel(ir);
  if (ir.bones.length) throw modelError('invalidGeometry');
  const prior = source?.ir;
  const raw = structuredClone(source?.raw ?? {});
  const changed = (field, key = field) => {
    if (prior && !options.localize && isDeepStrictEqual(ir[field], prior[field])) return;
    if (ir[field] == null) delete raw[key];
    else raw[key] = ir[field];
  };
  changed('parentPath', 'parent');
  changed('ambientocclusion');
  changed('guiLight', 'gui_light');
  for (const [field, key] of [['textures', 'textures'], ['display', 'display']]) {
    const before = prior?.[field] ?? {};
    const after = ir[field];
    for (const slot of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!options.localize && isDeepStrictEqual(before[slot], after[slot])) continue;
      if (after[slot] === undefined) delete raw[key]?.[slot];
      else {
        raw[key] ??= {};
        raw[key][slot] = field === 'display' ? { ...raw[key][slot], ...after[slot] } : after[slot];
      }
    }
  }
  const cubes = ir.cubes.filter(cube => !cube.generatedExtrusion);
  if (options.localize || (!prior && cubes.length) || (prior && !isDeepStrictEqual(cubes, prior.cubes.filter(cube => !cube.generatedExtrusion)))) {
    const oldCubes = new Map(prior?.cubes.map((cube, index) => [cube.id, { cube, element: source.elements?.[index] }]));
    raw.elements = cubes.map(cube => {
      if (cube.uv.kind !== 'faces' || cube.inflate !== 0 || cube.mirror) throw modelError('invalidGeometry');
      const old = oldCubes.get(cube.id);
      const element = structuredClone(old?.element ?? {});
      if (!old || !isDeepStrictEqual(old.cube.origin, cube.origin)) element.from = cube.origin;
      if (!old || !isDeepStrictEqual(old.cube.origin, cube.origin) || !isDeepStrictEqual(old.cube.size, cube.size)) {
        element.to = cube.origin.map((coordinate, index) => coordinate + cube.size[index]);
      }
      if (!old || cube.name !== old.cube.name) element.name = cube.name;
      if (!old || ['rotation', 'pivot', 'rotationAxis', 'rescale'].some(field => !isDeepStrictEqual(cube[field], old.cube[field]))) {
        const activeAxes = cube.rotation.flatMap((angle, index) => angle ? [index] : []);
        if (activeAxes.length > 1) throw modelError('invalidGeometry');
        const axisIndex = activeAxes[0] ?? ['x', 'y', 'z'].indexOf(cube.rotationAxis);
        if (axisIndex >= 0) {
          element.rotation = { ...element.rotation, origin: cube.pivot, axis: ['x', 'y', 'z'][axisIndex], angle: cube.rotation[axisIndex] };
          if (cube.rescale !== undefined) element.rotation.rescale = cube.rescale;
          else delete element.rotation.rescale;
        } else delete element.rotation;
      }
      for (const face of faces) {
        const uv = cube.uv.faces[face];
        if (old && isDeepStrictEqual(uv, old.cube.uv.faces[face])) continue;
        if (!uv) {
          delete element.faces?.[face];
          continue;
        }
        element.faces ??= {};
        const [left, top, right, bottom] = uv.uv;
        const result = { ...element.faces[face],
          texture: uv.slot.includes(':') ? uv.slot : `#${uv.slot}`,
          uv: [uv.mirrorU ? right : left, uv.mirrorV ? bottom : top, uv.mirrorU ? left : right, uv.mirrorV ? top : bottom],
        };
        for (const field of ['rotation', 'tintindex', 'cullface']) {
          if (uv[field] === undefined) delete result[field];
          else result[field] = uv[field];
        }
        element.faces[face] = result;
      }
      return element;
    });
  }
  return raw;
}

function javaElementRotationSupported(rotation) {
  const angles = rotation.filter(Boolean);
  return angles.length === 0 || angles.length === 1 && [22.5, 45].includes(Math.abs(angles[0]));
}

module.exports = { parseJavaModel, writeJavaModel, javaElementRotationSupported, location };

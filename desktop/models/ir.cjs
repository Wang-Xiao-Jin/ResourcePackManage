const faces = ['north', 'south', 'east', 'west', 'up', 'down'];
const displaySlots = ['gui', 'firstperson_lefthand', 'firstperson_righthand', 'thirdperson_lefthand', 'thirdperson_righthand', 'ground', 'fixed', 'head'];

function vector(value, fallback) {
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value) || value.length !== fallback.length || !value.every(Number.isFinite)) {
    throw modelError('invalidGeometry');
  }
  return [...value];
}

function modelError(code, vars) {
  return Object.assign(new Error(code), { code, messageKey: `model.error.${code}`, vars });
}

function parseObject(value) {
  try {
    const result = typeof value === 'string' || Buffer.isBuffer(value) ? JSON.parse(String(value).replace(/^\uFEFF/, '')) : structuredClone(value);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new TypeError();
    return result;
  } catch {
    throw modelError('invalidJson');
  }
}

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

function emptyModel(format, name, uvSize = [16, 16]) {
  return {
    id: name, name, format, formatVersion: format === 'java' ? '' : '1.12.0',
    geometryId: format === 'java' ? '' : `geometry.${name}`,
    uvSize: vector(uvSize, [16, 16]), bones: [], cubes: [], textures: {}, display: {},
  };
}

function validateModel(ir) {
  if (vector(ir.uvSize, [16, 16]).some(value => value <= 0)) throw modelError('invalidUv');
  const bones = new Map(ir.bones.map(bone => [bone.id, bone]));
  const locators = ir.locators ?? [];
  const ids = new Set([...bones.keys(), ...ir.cubes.map(cube => cube.id), ...locators.map(locator => locator.id)]);
  if (ids.size !== ir.bones.length + ir.cubes.length + locators.length) throw modelError('invalidGeometry');
  for (const locator of locators) {
    if (typeof locator.id !== 'string' || typeof locator.name !== 'string' ||
        (locator.bone !== null && !bones.has(locator.bone))) throw modelError('invalidGeometry');
    vector(locator.position, [0, 0, 0]);
    vector(locator.rotation, [0, 0, 0]);
  }
  for (const bone of ir.bones) {
    vector(bone.pivot, [0, 0, 0]);
    vector(bone.rotation, [0, 0, 0]);
    const visited = new Set([bone.id]);
    let parent = bone.parent;
    while (parent !== null) {
      if (visited.has(parent) || !bones.has(parent)) throw modelError('invalidGeometry', { id: bone.id });
      visited.add(parent);
      parent = bones.get(parent).parent;
    }
  }
  for (const cube of ir.cubes) {
    vector(cube.origin, [0, 0, 0]);
    vector(cube.pivot, [0, 0, 0]);
    vector(cube.rotation, [0, 0, 0]);
    if (vector(cube.size, [0, 0, 0]).some(value => value < 0) ||
        (cube.bone !== null && !bones.has(cube.bone)) || !Number.isFinite(cube.inflate)) {
      throw modelError('invalidGeometry', { id: cube.id });
    }
    if (cube.uv.kind === 'box') vector(cube.uv.offset, [0, 0]);
    else if (cube.uv.kind === 'faces') {
      for (const uv of Object.values(cube.uv.faces)) vector(uv.uv, [0, 0, 0, 0]);
    } else throw modelError('invalidUv', { id: cube.id });
  }
  return ir;
}

module.exports = { faces, displaySlots, vector, modelError, parseObject, parseArchiveIndex, emptyModel, validateModel };

const path = require('node:path').posix;
const { emptyModel, faces, modelError, parseObject, validateModel, vector } = require('./ir.cjs');
const { boxFaceMapping } = require('./bbmodel.cjs');

const axes = ['x', 'y', 'z'];
const faceAliases = { north: 'Front', south: 'Back', west: 'Left', east: 'Right' };

function cemReference(value, owner, extension) {
  const reference = value.endsWith(extension) ? value : `${value}${extension}`;
  const namespace = /^([a-z0-9_.-]+):(.*)$/.exec(reference);
  const key = namespace ? `assets/${namespace[1]}/${namespace[2]}` :
    reference.startsWith('~/') ? `assets/minecraft/optifine/${reference.slice(2)}` :
      reference.startsWith('textures/') ? `assets/minecraft/${reference}` :
        path.join(path.dirname(owner), reference);
  const normalized = path.normalize(key);
  if (reference.startsWith('/') || normalized.startsWith('../') || /[\\:\x00-\x1f]/.test(normalized)) {
    throw modelError('invalidPath');
  }
  return normalized;
}

async function parseJemModel(input, { name = 'model', modelRef = `${name}.jem`, read } = {}) {
  const raw = parseObject(input);
  const ir = emptyModel('bbmodel', name, raw.textureSize ?? [64, 32]);
  ir.edition = 'java';
  const embedded = new Map();
  const diagnostics = [];
  const slots = new Map();

  async function texture(value, owner, size) {
    const key = value && cemReference(value, owner, '.png');
    const identity = JSON.stringify([key, size]);
    if (slots.has(identity)) return slots.get(identity);
    const slot = `layer${slots.size}`;
    slots.set(identity, slot);
    ir.textures[slot] = key || slot;
    ir.textureUv ??= {};
    ir.textureUv[slot] = { uvWidth: size[0], uvHeight: size[1] };
    const bytes = key && await read?.(key);
    if (bytes) embedded.set(slot, bytes);
    if (key && !bytes) diagnostics.push({ code: 'missingTexture', messageKey: 'model.error.missingTexture', vars: { texture: key } });
    return slot;
  }

  async function visit(part, parent, owner, inherited, visiting) {
    if (part.model) {
      const key = cemReference(part.model, owner, '.jpm');
      if (visiting.has(key)) throw modelError('invalidGeometry', { id: key });
      const bytes = await read?.(key);
      if (!bytes) throw modelError('missingModel', { ref: key });
      const external = parseObject(bytes);
      visiting = new Set([...visiting, key]);
      if (external.model) {
        return visit({ ...part, ...external }, parent, key, inherited, visiting);
      }
      const localTexture = part.texture === undefined ? undefined : cemReference(part.texture, owner, '.png');
      const { model, ...local } = part;
      part = { ...external, ...local };
      if (localTexture) part.texture = `./${path.relative(path.dirname(key), localTexture)}`;
      owner = key;
    }
    const sign = axes.map(axis => part.invertAxis?.includes(axis) ? -1 : 1);
    const origin = parent?.pivot ?? [0, 0, 0];
    const pivot = vector(part.translate, [0, 0, 0]).map((value, index) => origin[index] + value * sign[index]);
    const rotation = vector(part.rotate, [0, 0, 0]).map((value, index) => value * sign[index] || 0);
    const id = `part-${ir.bones.length}`;
    const bone = { id, name: part.id ?? part.part ?? id, parent: parent?.id ?? null, pivot, rotation };
    ir.bones.push(bone);
    const size = vector(part.textureSize, inherited.size);
    const binding = part.texture ? { value: part.texture, owner, size } : { ...inherited, size };
    const mirrorU = Boolean(part.mirrorTexture?.includes('u'));
    const mirrorV = Boolean(part.mirrorTexture?.includes('v'));
    for (const box of [...(part.boxes ?? []), ...(part.sprites ?? [])]) {
      const coordinates = vector(box.coordinates, [0, 0, 0, 0, 0, 0]);
      const dimensions = coordinates.slice(3);
      const inflate = box.sizeAdd ?? 0;
      const padding = vector(box.sizesAdd, [inflate, inflate, inflate]);
      const from = coordinates.slice(0, 3).map((value, index) =>
        pivot[index] + (sign[index] < 0 ? -value - dimensions[index] : value) - padding[index]);
      const slot = await texture(box.texture ?? binding.value, box.texture ? owner : binding.owner, size);
      const mappings = box.textureOffset ? boxFaceMapping(dimensions, vector(box.textureOffset, [0, 0]), mirrorU) :
        Object.fromEntries(faces.flatMap(face => {
          const field = face[0].toUpperCase() + face.slice(1);
          const alias = faceAliases[face];
          const uv = box[`uv${field}`] ?? (alias && box[`uv${alias}`]);
          return uv ? [[face, { uv: vector(uv, [0, 0, 0, 0]), mirrorU }]] : [];
        }));
      for (const mapping of Object.values(mappings)) Object.assign(mapping, { slot, mirrorV });
      ir.cubes.push({ id: `box-${ir.cubes.length}`, name: box.id ?? bone.name, bone: id, origin: from,
        size: dimensions.map((value, index) => value + padding[index] * 2), pivot, rotation: [0, 0, 0],
        inflate: 0, mirror: false, uv: { kind: 'faces', faces: mappings } });
    }
    for (const child of [...(part.submodel ? [part.submodel] : []), ...(part.submodels ?? [])]) {
      await visit(child, bone, owner, binding, visiting);
    }
  }

  const definitions = new Map();
  for (const part of raw.models ?? [raw]) {
    const base = part.baseId && definitions.get(part.baseId);
    const resolved = { ...base, ...part };
    if (part.id) definitions.set(part.id, resolved);
    await visit(resolved, null, modelRef, { value: raw.texture, owner: modelRef, size: ir.uvSize }, new Set());
  }
  return { ir: validateModel(ir), raw, embedded, diagnostics, sourceFormat: /\.jpm$/i.test(modelRef) ? 'jpm' : 'jem' };
}

module.exports = { cemReference, parseJemModel };

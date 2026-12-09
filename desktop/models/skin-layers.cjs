const skinParents = {
  hat: 'head', jacket: 'body', left_sleeve: 'left_arm', right_sleeve: 'right_arm',
  left_pants: 'left_leg', right_pants: 'right_leg',
};

function skinLayers(model, hiddenIds = []) {
  const normalize = name => name.toLowerCase().replaceAll('_', '');
  const bones = new Map(model.bones.map(bone => [bone.id, bone]));
  const hidden = new Set(hiddenIds);
  const parts = {};
  for (const [part, parentName] of Object.entries(skinParents)) {
    if (model.uvSize[0] === 2 * model.uvSize[1] && part !== 'hat') continue;
    const bone = model.bones.find(bone => normalize(bone.name) === normalize(part) &&
      normalize(bones.get(bone.parent)?.name ?? '') === normalize(parentName));
    if (!bone) continue;
    const cubes = model.cubes.filter(cube => cube.bone === bone.id);
    if (!cubes.length) continue;
    const textureSlot = cubes[0].uv.kind === 'box' ? 'layer0' :
      Object.values(cubes[0].uv.faces)[0]?.slot;
    if (!textureSlot) continue;
    parts[part] = { part, boneId: bone.id, cubeIds: cubes.map(cube => cube.id), textureSlot,
      visible: bone.visible !== false && !hidden.has(bone.id) &&
        cubes.some(cube => cube.visible !== false && !hidden.has(cube.id)) };
  }
  return { revision: 1, parts };
}

module.exports = { skinLayers };

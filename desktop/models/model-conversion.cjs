const { faces, parseObject, validateModel } = require('./ir.cjs');
const { parseJavaModel, writeJavaModel, javaElementRotationSupported } = require('./java-model.cjs');
const { parseGeoModel, writeGeoModel, geoBoxFaces } = require('./geo-model.cjs');
const { parseBbModel, writeBbModel } = require('./bbmodel.cjs');

const formats = ['java', 'bedrock', 'gecko', 'bbmodel'];
const levels = ['direct', 'approximate', 'manual', 'unsupported'];
const isGeo = format => format === 'bedrock' || format === 'gecko';
const formatVersion = version => String(version ?? '').match(/^\d+(?:\.\d+){0,3}$/)?.[0].split('.').map(Number);
function versionAtLeast(version, minimum) {
  const parts = formatVersion(version);
  if (!parts) return false;
  for (const [index, number] of minimum.entries()) {
    const difference = (parts[index] ?? 0) - number;
    if (difference) return difference > 0;
  }
  return true;
}

function uvSize(ir, slot) {
  const size = ir.textureUv?.[slot];
  return size ? [size.uvWidth, size.uvHeight] : ir.uvSize;
}

function faceUvCorners(face) {
  const [left, top, right, bottom] = face.uv;
  const corners = [[left, top], [right, top], [right, bottom], [left, bottom]];
  const order = face.mirrorU ? [1, 0, 3, 2] : [0, 1, 2, 3];
  if (face.mirrorV) order.reverse();
  const turns = ((face.rotation ?? 0) / 90 + 4) % 4;
  return order.map((_, index) => corners[order[(index - turns + 4) % 4]]);
}

function collapseGeoBoxUv(cube) {
  if (cube.uv.kind === 'box') return cube.uv;
  const maps = cube.uv.faces;
  if (!faces.every(face => maps[face]?.slot === 'layer0')) return null;
  const corners = faces.map(face => faceUvCorners(maps[face]));
  if (corners.some(points => points.some(point => !point))) return null;
  const offset = [0, 1].map(axis => Math.min(...corners.flat().map(point => point[axis])));
  const candidate = { kind: 'box', offset };
  const expanded = geoBoxFaces({ ...cube, uv: candidate });
  return faces.every((face, index) => faceUvCorners(expanded[face]).every((point, corner) =>
    point.every((value, axis) => value === corners[index][corner][axis]))) ? candidate : null;
}

function detectModelFormat(raw, filePath) {
  if (raw?.meta && Array.isArray(raw.elements) && Array.isArray(raw.outliner)) return 'bbmodel';
  if (Array.isArray(raw?.['minecraft:geometry']) || Object.keys(raw ?? {}).some(key => key.startsWith('geometry.'))) {
    if (/(?:^|[/\\])assets[/\\][^/\\]+[/\\]geo[/\\]/i.test(filePath ?? '')) return 'gecko';
    if (/(?:^|[/\\])models[/\\]entity[/\\]/i.test(filePath ?? '')) return 'bedrock';
    return null;
  }
  if (Array.isArray(raw?.elements) || typeof raw?.parent === 'string') return 'java';
  return null;
}

function usedSlots(ir) {
  return [...new Set(ir.cubes.flatMap(cube => cube.uv.kind === 'box'
    ? ['layer0'] : Object.values(cube.uv.faces).map(face => face.slot)))];
}

function outputFor(project, sourceSlots, target, surfaces, slot = undefined) {
  const textureSlots = Object.fromEntries(usedSlots(project).map(name => [name, sourceSlots[name] ?? name]));
  const model = target === 'java' ? writeJavaModel(project, null, { localize: true })
    : isGeo(target) ? writeGeoModel(project)
      : writeBbModel(project, null, new Map(Object.entries(textureSlots).flatMap(([name, source]) => {
        const surface = surfaces?.get(source);
        return surface ? [[name, surface]] : [];
      })));
  return { model, ir: project, slot, textureSlots };
}

async function convertModel(options = {}) {
  const { input, targetFormat, targetVersion, resolveParent, resolveImage, multiSlot } = options;
  const raw = options.raw ?? (input == null ? null : parseObject(input));
  const sourceFormat = options.sourceFormat ?? (options.ir?.format === 'preset'
    ? detectModelFormat(raw, options.filePath) ?? (options.ir.edition === 'bedrock' ? 'bedrock' : 'bbmodel')
    : options.ir?.format ?? detectModelFormat(raw, options.filePath));
  const diagnostics = [];
  const add = (code, status, message, fields) => diagnostics.push({ code, status, message, ...fields });
  const result = (outputs = []) => ({
    sourceFormat, targetFormat, status: levels[Math.max(0, ...diagnostics.map(item => levels.indexOf(item.status)))],
    diagnostics, outputs,
  });
  if (!formats.includes(targetFormat)) {
    add('targetFormat', 'unsupported', '请选择 Java、Bedrock、GeckoLib 或 Blockbench 作为目标格式。');
    return result();
  }
  if (!formats.includes(sourceFormat)) {
    add('sourceFormat', 'manual', '请选择源格式。Java 实体代码模型需要先提供对应的模板几何。');
    return result();
  }
  if (sourceFormat === targetFormat) {
    add('sameFormat', 'manual', '同格式另存请使用原格式保存，以保留原文结构与关联字段。');
    return result();
  }
  if (isGeo(targetFormat) && targetVersion !== undefined && !versionAtLeast(targetVersion, [1, 12])) {
    add('geoVersion', 'unsupported', '几何导出使用 1.12.0 及以上的几何结构。');
    return result();
  }
  const parsed = options.ir ? { ir: options.ir, diagnostics: options.sourceDiagnostics }
    : sourceFormat === 'java' ? await parseJavaModel(raw, { resolveParent, resolveImage, reference: options.reference, name: options.name })
      : sourceFormat === 'bbmodel' ? parseBbModel(raw, { name: options.name })
        : parseGeoModel(raw, { format: sourceFormat, geometryId: options.geometryId, name: options.name });
  const ir = structuredClone(validateModel(parsed.ir));
  const surfaces = new Map([...parsed.embedded ?? []].map(([slot, bytes]) => [slot, { bytes }]));
  for (const [slot, surface] of options.surfaces ?? []) surfaces.set(slot, surface);
  const geoSource = raw?.['minecraft:geometry']?.find(entry => entry.description?.identifier === ir.geometryId) ?? raw?.[ir.geometryId];
  if (ir.geometryIds?.length > 1) add('geometrySelection', 'approximate', '只导出选中的几何。');
  for (const item of parsed.diagnostics ?? []) {
    if (item.code === 'missingParent') add('missingParent', 'manual', '需要解析 Java 父模型后才能转换。', item.vars);
    if (item.code === 'missingTexture' && !(sourceFormat === 'java' && targetFormat === 'bbmodel')) {
      add('missingTexture', 'approximate', '需要在目标中补齐源纹理绑定。', item.vars);
    }
  }
  if (raw?.elements?.some(element => element.type === 'mesh') ||
      geoSource?.bones?.some(bone => bone.poly_mesh)) {
    add('mesh', 'approximate', '转换只导出方盒，网格需要单独迁移。');
  }
  if (raw?.elements?.some(element => element.type && !['cube', 'mesh'].includes(element.type)) ||
      geoSource?.bones?.some(bone => bone.locators)) {
    add('nonCubeElements', 'approximate', '定位点等非方盒元素需要单独迁移。');
  }
  if (Object.keys(raw?.animations ?? {}).length || options.features?.animations) {
    add('animation', 'approximate', '几何输出不包含动画轨道或外部动画绑定。');
  }
  if (raw?.overrides?.length || raw?.render_controllers || raw?.['minecraft:client_entity'] ||
      raw?.loader || options.features?.dynamicMaterials) {
    add('dynamicMaterial', 'approximate', '动态材质、物品变体或自定义加载器需要在目标中重新配置。');
  }
  if (ir.isExtrudedGenerated) add('generatedItem', 'approximate', '仅导出已解析的静态物品挤出几何。');
  if (targetFormat !== 'java' && Object.keys(ir.display).length) {
    add('displayTransforms', 'approximate', '目标几何省略 Java 物品展示变换。');
  }
  if (!ir.cubes.length) add('noCuboids', 'unsupported', '没有可导出的方盒几何。');

  const bones = new Map(ir.bones.map(bone => [bone.id, bone]));
  if (targetFormat === 'java') {
    for (const bone of ir.bones) add('javaBone', bone.rotation.some(Boolean) ? 'unsupported' : 'approximate',
      bone.rotation.some(Boolean) ? 'Java 元素无法直接保存旋转骨骼。' : '静态骨骼层级将展平。', { boneId: bone.id });
  }
  const hiddenBones = new Set();
  for (const bone of ir.bones) {
    for (let current = bone; current; current = bones.get(current.parent)) {
      if (current.visible === false) { hiddenBones.add(bone.id); break; }
    }
  }
  const textureSlots = options.textures ?? {};
  ir.textures = { ...ir.textures, ...textureSlots };
  const sourceSlots = Object.create(null);
  for (const cube of ir.cubes) {
    if (targetFormat !== 'bbmodel' && (cube.visible === false || hiddenBones.has(cube.bone))) {
      add('hiddenCube', 'approximate', '隐藏方盒将从目标几何省略。', { cubeId: cube.id });
      cube.visible = false;
    }
    if (cube.rescale && cube.rotation.some(Boolean) && targetFormat !== 'java') {
      add('javaRescale', 'unsupported', '目标方盒无法直接表示 Java 元素的旋转后缩放。', { cubeId: cube.id });
    }
    if (targetFormat === 'java' && !javaElementRotationSupported(cube.rotation)) {
      add('javaElementRotation', 'unsupported', 'Java 元素只支持单轴及 0、±22.5、±45 度旋转。', { cubeId: cube.id });
    }
    if (cube.emissive) {
      add('emissiveMaterial', 'approximate', '发光材质需要在目标中重新绑定。', { cubeId: cube.id });
    }
    const maps = cube.uv.kind === 'box' ? geoBoxFaces(cube) : cube.uv.faces;
    cube.uv = { kind: 'faces', faces: maps };
    cube.mirror = false;
    for (const [face, mapping] of Object.entries(maps)) {
      const position = { cubeId: cube.id, face, slot: mapping.slot };
      const rotation = mapping.rotation ?? 0;
      if (![0, 90, 180, 270].includes(rotation)) {
        add('faceRotation', 'manual', '逐面 UV 旋转需要校正为直角。', position);
      }
      if (isGeo(targetFormat) && rotation % 180 !== 0) {
        add('geoUvRotation', 'manual', '此 Geo 导出只用有符号 UV 矩形表达反向和 180 度旋转，90/270 度需要重新排布或烘焙。', position);
      } else if (isGeo(targetFormat) && rotation === 180) {
        mapping.mirrorU = !mapping.mirrorU;
        mapping.mirrorV = !mapping.mirrorV;
        delete mapping.rotation;
      }
      if (targetFormat !== 'java' && (mapping.tintindex !== undefined || mapping.cullface !== undefined)) {
        add('javaFaceMaterial', 'approximate', '目标省略 Java 面着色索引和邻面裁剪设置。', position);
        delete mapping.tintindex;
        delete mapping.cullface;
      }
      const dimensions = uvSize(ir, mapping.slot);
      if (targetFormat !== 'bbmodel') {
        const targetSize = targetFormat === 'java' ? [16, 16] : ir.uvSize;
        if (dimensions.some(value => !Number.isFinite(value) || value <= 0)) {
          add('invalidUvSize', 'manual', '该纹理槽需要有效的 UV 尺寸。', position);
        } else {
          mapping.uv = mapping.uv.map((value, axis) => value * (targetSize[axis % 2] / dimensions[axis % 2]));
        }
      }
    }
    if (targetFormat === 'java') {
      cube.origin = cube.origin.map(value => value - cube.inflate);
      cube.size = cube.size.map(value => value + 2 * cube.inflate);
      cube.inflate = 0;
      cube.bone = null;
      if (cube.size.some(value => value < 0) || cube.origin.some((value, axis) => value < -16 || value + cube.size[axis] > 32)) {
        add('javaElementBounds', 'unsupported', '方盒超出 Java 元素在每个轴上允许的 −16 至 32 范围。', { cubeId: cube.id });
      }
      if (!cube.rotationAxis || cube.rotationAxis === 'free') cube.rotationAxis = ['x', 'y', 'z'][Math.max(0, cube.rotation.findIndex(Boolean))];
    }
  }
  if (targetFormat !== 'bbmodel') ir.cubes = ir.cubes.filter(cube => cube.visible !== false);
  if (!ir.cubes.some(cube => Object.keys(cube.uv.faces).length)) add('noVisibleFaces', 'unsupported', '没有可导出的可见面。');
  if (targetFormat === 'java') {
    ir.bones = [];
    ir.uvSize = [16, 16];
    ir.parentPath = null;
    ir.isExtrudedGenerated = false;
    for (const cube of ir.cubes) delete cube.generatedExtrusion;
  }
  if (targetFormat !== 'bbmodel') delete ir.textureUv;
  if (targetFormat !== 'java') {
    ir.display = {};
    delete ir.ambientocclusion;
    delete ir.guiLight;
  }
  ir.format = targetFormat;
  ir.formatVersion = isGeo(targetFormat) ? '1.12.0' : targetFormat === 'bbmodel' ? '4.0' : '';
  ir.geometryId = options.targetGeometryId || ir.geometryId || `geometry.${String(ir.name).toLowerCase().replace(/[^a-z0-9_.-]+/g, '_') || 'model'}`;
  const slots = usedSlots(ir);
  if (sourceFormat === 'java' && targetFormat === 'bbmodel') {
    for (const slot of slots) {
      if (surfaces.get(slot)?.bytes?.length) continue;
      const reference = Object.hasOwn(ir.textures, slot) ? ir.textures[slot] : undefined;
      const surface = reference && await options.resolveTexture?.(reference, slot);
      if (surface?.bytes?.length) surfaces.set(slot, surface);
      else add('bbTextureBinding', 'approximate', 'Blockbench 输出保留空纹理槽，需重新绑定 PNG。', { slot });
    }
  }
  const preserveGeoSlots = isGeo(sourceFormat) && isGeo(targetFormat) && slots.length === 1;
  if (isGeo(targetFormat) && slots.length > 1) {
    add('geoTextureSlots', multiSlot === 'split' ? 'approximate' : 'manual',
      multiSlot === 'split' ? '按原纹理槽分件导出，目标中需要重新绑定这些分件。'
        : 'Geo 单件导出需要一个纹理槽。可按槽分件，或在确认逐面 UV 后烘焙为图集。', { slots });
  }
  if (isGeo(sourceFormat) && !isGeo(targetFormat) && slots.some(slot => slot !== 'layer0')) {
    add('geoMaterialRebind', 'approximate', '请在目标模型中重新绑定 Geo 命名材质。', { slots });
  }
  if (diagnostics.some(item => item.status === 'unsupported' || item.status === 'manual')) return result();

  if (isGeo(targetFormat)) {
    const outputs = slots.map((slot, index) => {
      const part = structuredClone(ir);
      const targetSlot = preserveGeoSlots ? slot : 'layer0';
      part.geometryId = slots.length === 1 ? ir.geometryId : `${ir.geometryId}.part_${index + 1}`;
      part.geometryIds = [part.geometryId];
      part.textures = Object.hasOwn(ir.textures, slot) ? { [targetSlot]: ir.textures[slot] } : {};
      part.cubes = part.cubes.filter(cube => Object.values(cube.uv.faces).some(mapping => mapping.slot === slot));
      for (const cube of part.cubes) {
        cube.uv.faces = Object.fromEntries(Object.entries(cube.uv.faces).filter(([, mapping]) => mapping.slot === slot));
        for (const mapping of Object.values(cube.uv.faces)) mapping.slot = targetSlot;
        const box = collapseGeoBoxUv(cube);
        const mirrored = box ? null : collapseGeoBoxUv({ ...cube, mirror: true });
        if (box || mirrored) {
          cube.uv = box ?? mirrored;
          cube.mirror = Boolean(mirrored);
        }
      }
      const output = outputFor(part, {}, targetFormat, surfaces, slot);
      output.textureSlots = { [targetSlot]: slot };
      return output;
    });
    return result(outputs);
  }

  if (targetFormat === 'bbmodel') ir.edition = 'java';
  const references = ir.textures;
  const dimensions = ir.textureUv;
  const renamed = new Map(slots.map((slot, index) => [slot, `${targetFormat === 'java' ? 'texture' : 'layer'}${index}`]));
  ir.textures = Object.fromEntries(slots.flatMap(slot => {
    const name = renamed.get(slot);
    sourceSlots[name] = slot;
    if (targetFormat === 'bbmodel') return [[name, `${name}.png`]];
    if (Object.hasOwn(references, slot) && !/\.png$/i.test(references[slot])) return [[name, references[slot]]];
    add('javaTextureBinding', 'approximate', 'Java 导出保留纹理槽，需在目标资源包绑定资源位置。', { slot });
    return [];
  }));
  if (dimensions) ir.textureUv = Object.fromEntries(slots.flatMap(slot =>
    Object.hasOwn(dimensions, slot) ? [[renamed.get(slot), dimensions[slot]]] : []));
  for (const cube of ir.cubes) for (const mapping of Object.values(cube.uv.faces)) mapping.slot = renamed.get(mapping.slot);
  return result([outputFor(ir, sourceSlots, targetFormat, surfaces)]);
}

module.exports = { convertModel, detectModelFormat, faceUvCorners, collapseGeoBoxUv };

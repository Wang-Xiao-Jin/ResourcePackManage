const { emptyModel, validateModel } = require('./ir.cjs');
const { encodePng } = require('../tools/codec.cjs');
const cubeBricks = require('./cubebricks-presets.cjs');
const { geoBoxFaces } = require('./geo-model.cjs');

function part(name, origin, size, uv, options = {}) {
  return { name, origin, size, uv, ...options };
}

function player(armWidth, edition, legacy = false) {
  const bedrock = edition === 'bedrock';
  const armY = bedrock && armWidth === 3 ? 11.5 : 12;
  const leftArm = bedrock ? 'leftArm' : 'left_arm';
  const rightArm = bedrock ? 'rightArm' : 'right_arm';
  const leftLeg = bedrock ? 'leftLeg' : 'left_leg';
  const rightLeg = bedrock ? 'rightLeg' : 'right_leg';
  const legOffset = bedrock ? 2 : 1.9;
  const children = [
    part('head', [-4, 24, -4], [8, 8, 8], [0, 0], { pivot: [0, 24, 0], parent: 'body' }),
    part('body', [-4, 12, -2], [8, 12, 4], [16, 16], { pivot: [0, 24, 0], parent: bedrock ? 'waist' : 'root' }),
    part(leftArm, [-4 - armWidth, armY, -2], [armWidth, 12, 4], legacy ? [40, 16] : [32, 48],
      { pivot: [-5, armY + 10, 0], parent: 'body', mirror: legacy }),
    part(rightArm, [4, armY, -2], [armWidth, 12, 4], [40, 16], { pivot: [5, armY + 10, 0], parent: 'body' }),
    part(leftLeg, [-legOffset - 2, 0, -2], [4, 12, 4], legacy ? [0, 16] : [16, 48],
      { pivot: [-legOffset, 12, 0], parent: 'root', mirror: legacy }),
    part(rightLeg, [legOffset - 2, 0, -2], [4, 12, 4], [0, 16], { pivot: [legOffset, 12, 0], parent: 'root' }),
  ];
  const layers = [
    ['hat', [32, 0]], ['jacket', [16, 32]], ['left_sleeve', [48, 48]], ['right_sleeve', [40, 32]],
    ['left_pants', [0, 48]], ['right_pants', [0, 32]],
  ];
  return [
    { name: 'root', pivot: [0, bedrock ? 0 : 24, 0] },
    ...(bedrock ? [{ name: 'waist', parent: 'root', pivot: [0, 12, 0] }] : []),
    ...children,
    ...layers.slice(0, legacy ? 1 : undefined).map(([name, uv], index) => ({
      ...children[index], name, parent: children[index].name, uv, inflate: index === 0 ? 0.5 : 0.25,
    })),
  ];
}

function humanoid(armWidth, outer = false, kind = 'player') {
  const skeleton = kind === 'skeleton';
  const enderman = kind === 'enderman';
  const spine = enderman ? 28 : 12;
  const legLength = enderman ? 30 : 12;
  const height = spine + legLength;
  const armLength = enderman ? 30 : 12;
  const legWidth = skeleton || enderman ? 2 : 4;
  const armDepth = skeleton || enderman ? 2 : 4;
  const parts = [
    part('head', [-4, height, -4], [8, 8, 8], [0, 0], { pivot: [0, height, 0] }),
    part('body', [-4, legLength, -2], [8, spine, 4], [16, 16]),
    part('right_arm', [-4 - armWidth, height - armLength, -armDepth / 2], [armWidth, armLength, armDepth], [40, 16], { pivot: [-5, height - 2, 0] }),
    part('left_arm', [4, height - armLength, -armDepth / 2], [armWidth, armLength, armDepth], outer ? [32, 48] : [40, 16], { pivot: [5, height - 2, 0], mirror: !outer }),
    part('right_leg', [-2 - legWidth / 2, 0, -armDepth / 2], [legWidth, legLength, armDepth], [0, 16], { pivot: [-2, legLength, 0] }),
    part('left_leg', [2 - legWidth / 2, 0, -armDepth / 2], [legWidth, legLength, armDepth], outer ? [16, 48] : [0, 16], { pivot: [2, legLength, 0], mirror: !outer }),
  ];
  if (outer) {
    const offsets = [[32, 0], [16, 32], [40, 32], [48, 48], [0, 32], [0, 48]];
    parts.push(...parts.map((base, index) => ({
      ...base, name: `${base.name}_layer`, parent: base.name, uv: offsets[index], inflate: index === 0 ? 0.5 : 0.25,
    })));
  }
  return parts;
}

function armor(inner, edition = 'java') {
  const inflation = inner ? 0.5 : edition === 'bedrock' ? 1 : 0.9;
  const parts = player(4, 'java').filter(part => ['head', 'body', 'right_arm', 'left_arm', 'right_leg', 'left_leg'].includes(part.name));
  return parts.filter(part => !inner || ['body', 'right_leg', 'left_leg'].includes(part.name))
    .map(part => ({ ...part, parent: null, inflate: inflation,
      ...(part.name === 'left_leg' && { uv: [0, 16], mirror: true }),
      ...(part.name === 'left_arm' && { uv: [40, 16], mirror: true }) }));
}

function legs(length, width, depth, xOffset, zOffset, uv) {
  return [-1, 1].flatMap(side => [-1, 1].map(end => {
    const xPos = side * xOffset;
    const zPos = end * zOffset;
    return part(`leg_${side === -1 ? 'right' : 'left'}_${end === -1 ? 'front' : 'back'}`,
      [xPos - width / 2, 0, zPos - depth / 2], [width, length, depth], uv, { pivot: [xPos, length, zPos] });
  }));
}

const zombieParts = humanoid(4);
const definitions = {
  player_wide: ['entity', [64, 64], ['**/textures/entity/player/wide/*.png', '**/textures/entity/steve.png'], player(4, 'java')],
  player_slim: ['entity', [64, 64], ['**/textures/entity/player/slim/*.png', '**/textures/entity/alex.png'], player(3, 'java')],
  player_legacy: ['entity', [64, 32], [], player(4, 'java', true)],
  armor_outer: ['armor', [64, 32], ['**/textures/models/armor/*_layer_1.png', '**/textures/entity/equipment/humanoid/*.png'], armor(false)],
  armor_inner: ['armor', [64, 32], ['**/textures/models/armor/*_layer_2.png', '**/textures/entity/equipment/humanoid_leggings/*.png'], armor(true)],
  husk: ['entity', [64, 64], ['**/textures/entity/zombie/husk.png', '**/textures/entity/husk.png', '**/textures/entity/husk/husk.png'], zombieParts],
  zombie: ['entity', [64, 64], ['**/textures/entity/zombie/*.png'], zombieParts],
  skeleton: ['entity', [64, 32], ['**/textures/entity/skeleton/*.png'], humanoid(2, false, 'skeleton')],
  creeper: ['entity', [64, 32], ['**/textures/entity/creeper/*.png'], [
    part('head', [-4, 18, -4], [8, 8, 8], [0, 0], { pivot: [0, 18, 0] }),
    part('body', [-4, 6, -2], [8, 12, 4], [16, 16]), ...legs(6, 4, 4, 2, 4, [0, 16]),
  ]],
  spider: ['entity', [64, 32], ['**/textures/entity/spider/*.png'], [
    part('head', [-4, 3, -11], [8, 8, 8], [32, 4], { pivot: [0, 7, -3] }),
    part('thorax', [-3, 4, -3], [6, 6, 6], [0, 0]),
    part('abdomen', [-5, 3, 3], [10, 8, 12], [0, 12]),
    ...[-1, 1].flatMap(side => [-3, -2, -1, 0].map((depth, index) =>
      part(`leg_${side === -1 ? 'right' : 'left'}_${index + 1}`, [side < 0 ? -19 : 3, 6, depth], [16, 2, 2], [18, 0],
        { pivot: [side * 3, 7, depth + 1], rotation: [0, side * (45 - index * 30), side * -22.5] }))),
  ]],
  enderman: ['entity', [64, 32], ['**/textures/entity/enderman/*.png'], humanoid(2, false, 'enderman')],
  pig: ['entity', [64, 32], ['**/textures/entity/pig/*.png'], [
    part('head', [-4, 8, -14], [8, 8, 8], [0, 0], { pivot: [0, 12, -6] }),
    part('snout', [-2, 8, -15], [4, 3, 1], [16, 16], { parent: 'head' }),
    part('body', [-5, 2, -4], [10, 16, 8], [28, 8], { pivot: [0, 10, 0], rotation: [90, 0, 0] }),
    ...legs(6, 4, 4, 3, 5, [0, 16]),
  ]],
  cow: ['entity', [64, 32], ['**/textures/entity/cow/*.png'], [
    part('head', [-4, 12, -14], [8, 8, 6], [0, 0], { pivot: [0, 16, -8] }),
    part('right_horn', [-5, 19, -12], [1, 3, 1], [22, 0], { parent: 'head' }),
    part('left_horn', [4, 19, -12], [1, 3, 1], [22, 0], { parent: 'head' }),
    part('body', [-6, 6, -5], [12, 18, 10], [18, 4], { pivot: [0, 15, 0], rotation: [90, 0, 0] }),
    part('udder', [-2, 9, 2], [4, 6, 2], [52, 0], { parent: 'body' }),
    ...legs(12, 4, 4, 4, 6, [0, 16]),
  ]],
  sheep: ['entity', [64, 32], ['**/textures/entity/sheep/*.png'], [
    part('head', [-3, 11, -16], [6, 6, 8], [0, 0], { pivot: [0, 14, -8] }),
    part('body', [-4, 7, -3], [8, 16, 6], [28, 8], { pivot: [0, 15, 0], rotation: [90, 0, 0] }),
    ...legs(12, 4, 4, 3, 5, [0, 16]),
  ]],
  chicken: ['entity', [64, 32], ['**/textures/entity/chicken/*.png'], [
    part('head', [-2, 9, -6], [4, 6, 3], [0, 0], { pivot: [0, 10, -3] }),
    part('beak', [-2, 10, -8], [4, 2, 2], [14, 0], { parent: 'head' }),
    part('wattle', [-1, 8, -8], [2, 2, 2], [14, 4], { parent: 'head' }),
    part('body', [-3, 4, -4], [6, 8, 6], [0, 9], { pivot: [0, 8, 0], rotation: [90, 0, 0] }),
    part('right_wing', [-4, 5, -3], [1, 4, 6], [24, 13], { pivot: [-3, 9, 0] }),
    part('left_wing', [3, 5, -3], [1, 4, 6], [24, 13], { pivot: [3, 9, 0] }),
    part('right_leg', [-3, 0, -2], [3, 5, 3], [26, 0], { pivot: [-2, 5, 0] }),
    part('left_leg', [0, 0, -2], [3, 5, 3], [26, 0], { pivot: [2, 5, 0] }),
  ]],
  chest: ['block_entity', [64, 64], ['**/textures/entity/chest/normal.png', '**/textures/entity/chest/trapped.png', '**/textures/entity/chest/ender.png', '**/textures/entity/chest/christmas.png'], [
    part('base', [-7, 0, -7], [14, 10, 14], [0, 19]),
    part('lid', [-7, 9, -7], [14, 5, 14], [0, 0], { pivot: [0, 9, 7] }),
    part('latch', [-1, 8, -8], [2, 4, 1], [0, 0], { parent: 'lid' }),
  ]],
  shulker_box: ['block_entity', [64, 64], ['**/textures/entity/shulker/*.png', '**/textures/entity/shulker_box/*.png'], [
    part('base', [-8, 0, -8], [16, 8, 16], [0, 28]),
    part('lid', [-8, 4, -8], [16, 12, 16], [0, 0], { pivot: [0, 8, 0] }),
  ]],
  shield: ['equipment', [64, 64], ['**/textures/entity/shield_base*.png', '**/textures/entity/shield/*.png'], [
    part('plate', [-6, -11, -2], [12, 22, 1], [0, 0]),
    part('handle', [-1, -3, -1], [2, 6, 6], [26, 0]),
  ]],
  ghast: ['entity', [64, 32], ['**/textures/entity/ghast/*.png'], [
    part('body', [-8, 12, -8], [16, 16, 16], [0, 0]),
    ...[-5, -1, 3].flatMap((column, row) => [-5, -1, 3].map((depth, index) =>
      part(`tentacle_${row}_${index}`, [column, 3, depth], [2, 9, 2], [0, 0], { parent: 'body', pivot: [column + 1, 12, depth + 1] }))),
  ]],
  iron_golem: ['entity', [128, 128], ['**/textures/entity/iron_golem/*.png', '**/textures/entity/iron_golem.png'], [
    part('body', [-9, 12, -5], [18, 12, 10], [0, 40]),
    part('waist', [-4, 7, -3], [8, 5, 6], [0, 70], { parent: 'body' }),
    part('head', [-4, 22, -5], [8, 10, 8], [0, 0], { pivot: [0, 24, 0] }),
    part('nose', [-1, 21, -7], [2, 4, 2], [24, 0], { parent: 'head' }),
    part('left_arm', [-13, 4, -3], [4, 30, 6], [60, 58], { pivot: [-9, 24, 0] }),
    part('right_arm', [9, 4, -3], [4, 30, 6], [60, 21], { pivot: [9, 24, 0] }),
    part('left_leg', [-8, 0, -3], [6, 16, 5], [37, 0], { pivot: [-5, 12, 0] }),
    part('right_leg', [2, 0, -3], [6, 16, 5], [60, 0], { pivot: [5, 12, 0] }),
  ]],
  fox: ['entity', [48, 32], ['**/textures/entity/fox/*.png'], [
    part('head', [-4, 7, -9], [8, 6, 6], [1, 5]),
    part('nose', [-2, 7, -12], [4, 2, 3], [6, 18], { parent: 'head' }),
    part('left_ear', [-4, 13, -8], [2, 2, 1], [8, 1], { parent: 'head' }),
    part('right_ear', [2, 13, -8], [2, 2, 1], [15, 1], { parent: 'head' }),
    part('body', [-3, 4, -4], [6, 6, 11], [24, 15]),
    part('tail', [-2, 5, 6], [4, 5, 9], [30, 0], { parent: 'body', pivot: [0, 7, 6] }),
    ...legs(6, 2, 2, 2, 3, [13, 24]),
  ]],
  bedrock_player_wide: ['entity', [64, 64], [], player(4, 'bedrock')],
  bedrock_player_slim: ['entity', [64, 64], [], player(3, 'bedrock')],
};

for (const id of ['zombie', 'husk', 'skeleton', 'creeper', 'spider', 'enderman', 'pig', 'cow', 'sheep', 'chicken', 'iron_golem', 'fox', 'chest', 'shield']) {
  const [category, size, , parts] = definitions[id];
  definitions[`bedrock_${id}`] = [category, size, [], parts];
}
definitions.bedrock_armor = ['armor', [64, 32], [], armor(false, 'bedrock')];
definitions.bedrock_fox[1] = [64, 32];
definitions.chest_legacy = ['block_entity', [64, 64], [], [
  part('base', [-7, 0, -7], [14, 10, 14], [0, 19]),
  part('lid', [-7, 9, -7], [14, 5, 14], [0, 0], { pivot: [0, 9, -7] }),
  part('latch', [-1, 8, 7], [2, 4, 1], [0, 0], { parent: 'lid' }),
]];

const variants = (folder, entries) => entries.map(([id, swatch, file]) => ({
  id, labelKey: `creator.variant.${id}`, swatch,
  ...(file && { texturePath: `assets/minecraft/textures/entity/${folder}${file}.png` }),
}));
const climates = {
  pig: ['#e898a2', '#b78268', '#c27555'],
  cow: ['#795440', '#9e6a43', '#ae784b'],
  chicken: ['#eee8dc', '#c2a98c', '#ab6542'],
};
const originals = {
  player_wide: variants('player/wide/', [['steve', '#37a9ad', 'steve'], ['noor', '#d78243', 'noor'], ['sunny', '#699c65', 'sunny']]),
  player_slim: variants('player/slim/', [['alex', '#77a85d', 'alex'], ['kai', '#b976b9', 'kai']]),
  player_legacy: variants('', [['steve_classic', '#37a9ad', 'steve']]),
  bedrock_player_wide: variants('', [['steve', '#37a9ad'], ['ari', '#d68293']]),
  bedrock_player_slim: variants('', [['alex', '#77a85d']]),
  fox: variants('fox/', [['red_fox', '#cb632d', 'fox'], ['snow_fox', '#e1eaf0', 'snow_fox']]),
  zombie: variants('zombie/', [['normal', '#64934c', 'zombie']]),
  husk: variants('zombie/', [['husk', '#a8936a', 'husk']]),
  creeper: variants('creeper/', [['normal', '#64a648', 'creeper'], ['charged', '#54b5bd']]),
  chest: variants('chest/', [['normal_chest', '#a07036', 'normal'], ['trapped_chest', '#a15032', 'trapped'], ['christmas_chest', '#b84642', 'christmas']]),
};
const common = {
  skeleton: ['#cdc7b6', 'skeleton/skeleton'], spider: ['#50403a', 'spider/spider'],
  enderman: ['#302734', 'enderman/enderman'], sheep: ['#d2cabe', 'sheep/sheep'],
  iron_golem: ['#b9b3a0', 'iron_golem/iron_golem'], ghast: ['#e7e4df', 'ghast/ghast'],
  armor_outer: ['#a9b0be'], armor_inner: ['#929eaf'], shield: ['#956947', 'shield_base'],
  shulker_box: ['#936d9f', 'shulker/shulker'],
};

function legacyCatalog() {
  function version(presetId, label, choices, minVersion, maxVersion) {
    return {
      id: `${presetId}:${label}`, label, presetId, texSize: [...definitions[presetId][1]],
      hasOuterLayer: presetId.includes('player'),
      noteKey: `creator.template.${presetId === 'player_legacy' ? 'classicLayer' : presetId.includes('player') ? 'outerLayer' : 'standardUv'}`,
      minVersion, maxVersion, originalVariants: choices,
    };
  }
  function family(familyId, java, bedrock, badge = null) {
    return { familyId, nameKey: `model.preset.${familyId}`, category: definitions[familyId][0], badge,
      editions: { java, ...(bedrock && { bedrock }) } };
  }
  const badge = text => ({ text, kind: 'version' });
  return [
    family('player_wide', [
      version('player_wide', '1.8+', originals.player_wide, '1.8'),
      version('player_legacy', '1.7-', originals.player_legacy, undefined, '1.7'),
    ], [version('bedrock_player_wide', '1.16+', originals.bedrock_player_wide, '1.16')]),
    family('player_slim', [version('player_slim', '1.8+', originals.player_slim, '1.8')],
      [version('bedrock_player_slim', '1.16+', originals.bedrock_player_slim, '1.16')], badge('1.8+')),
    ...Object.entries(climates).map(([id, colors]) => {
      const modern = variants(`${id}/`, ['temperate', 'cold', 'warm'].map((name, index) => [name, colors[index], `${name}_${id}`]));
      const classic = variants(`${id}/`, [['classic', colors[0], id]]);
      return family(id, [
        version(id, '1.21.5+', modern, '1.21.5'), version(id, '1.21.4-', classic, undefined, '1.21.4'),
      ], [
        version(`bedrock_${id}`, '1.21.70+', modern.map(({ texturePath, ...variant }) => variant), '1.21.70'),
        version(`bedrock_${id}`, '1.21.60-', classic.map(({ texturePath, ...variant }) => variant), undefined, '1.21.60'),
      ]);
    }),
    ...['zombie', 'husk', 'creeper', 'skeleton', 'spider', 'enderman', 'sheep', 'iron_golem', 'ghast',
      'armor_outer', 'armor_inner', 'shield', 'shulker_box', 'fox', 'chest'].map(id => {
      const choices = originals[id] ?? variants('', [['normal', ...common[id]]]);
      const bedrockId = id === 'armor_outer' ? 'bedrock_armor' : `bedrock_${id}`;
      const java = id === 'chest' ? [
        version(id, '1.15+', choices, '1.15'), version('chest_legacy', '1.14-', choices, undefined, '1.14'),
      ] : [version(id, id === 'fox' ? '1.14+' : '·', choices, id === 'fox' ? '1.14' : undefined)];
      const bedrock = definitions[bedrockId] ? [version(bedrockId, id === 'fox' ? '1.13+' : '·',
        choices.map(({ texturePath, ...variant }) => variant), id === 'fox' ? '1.13' : undefined)] : null;
      return family(id, java, bedrock, id === 'fox' ? badge('1.14+') : bedrock ? null : { text: 'Java版', kind: 'java' });
    }),
  ];
}

let catalog;
const { oakSignId, oakSignModel, upstreamIndex } = require('./cem-provider.cjs');

function listEntityTemplateCatalog() {
  if (catalog) return catalog;
  const families = new Map(cubeBricks.listCatalog().map(family => [family.familyId, family]));
  for (const legacy of legacyCatalog()) {
    const targetId = legacy.familyId === 'armor_inner' ? 'armor_outer' : legacy.familyId;
    const family = families.get(targetId) ?? { ...legacy, familyId: targetId, editions: {} };
    for (const [edition, versions] of Object.entries(legacy.editions)) {
      (family.editions[edition] ??= []).push(...versions.map(version => ({
        ...version, variantId: version.id,
        sourceRef: { sourceId: 'builtin', edition, gameVersion: null, revision: 1 },
        resourceKey: version.presetId, geometryId: `geometry.${version.presetId}`, formatVersion: '1.12.0',
        kind: legacy.category === 'block_entity' ? 'block_entity' : ['armor', 'equipment'].includes(legacy.category) ? 'special_item' : 'entity',
        aliases: [version.presetId], evidence: 'Built-in geometry and explicit version bounds',
      })));
    }
    if (family.editions.java && family.editions.bedrock) family.badge = legacy.badge?.kind === 'version' ? legacy.badge : null;
    families.set(family.familyId, family);
  }
  if (!families.has('sign')) {
    const key = 'assets/minecraft/textures/entity/signs/oak.png';
    families.set('sign', {
      familyId: 'sign', nameKey: 'model.preset.sign', names: { zhHans: '告示牌', en: 'Sign' },
      category: 'block_entity', badge: null, editions: { java: [{
        id: oakSignId, variantId: oakSignId, presetId: oakSignId, label: '1.14+',
        minVersion: '1.14', sourceRef: { sourceId: 'minecraft', edition: 'java', gameVersion: null, revision: null },
        resourceKey: key, geometryId: null, formatVersion: null, kind: 'block_entity', aliases: ['oak_sign'],
        evidence: upstreamIndex, texSize: [64, 32],
        hasOuterLayer: false, noteKey: 'model.preset.sign',
        originalVariants: [{ id: 'oak', labelKey: 'oak', swatch: 'transparent', texturePath: key }],
      }] },
    });
  }
  return catalog = [...families.values()];
}

function resolveEntityTemplate(presetId, { variantId, textureVariant, textureKey } = {}) {
  const pathKey = textureKey?.replaceAll('\\', '/').toLowerCase();
  const matchesPath = candidate => {
    const key = candidate?.replace(/^([^/:]+):/, 'assets/$1/').toLowerCase();
    return Boolean(key && pathKey && (pathKey === key || pathKey.endsWith(`/${key}`) ||
      pathKey === key.replace(/^assets\/[^/]+\//, '')));
  };
  if (['zombie', 'bedrock_zombie'].includes(presetId) &&
      (textureVariant === 'husk' || definitions.husk[2].some(pattern => pathKey && glob(pattern).test(pathKey)))) {
    presetId = presetId.replace('zombie', 'husk');
    variantId = undefined;
  }
  const candidates = listEntityTemplateCatalog().flatMap(family => Object.values(family.editions).flat()
    .filter(version => version.presetId === presetId).map(version => ({ familyId: family.familyId, version })));
  const match = candidates.find(({ version }) => version.originalVariants.some(texture => texture.id === textureVariant)) ??
    candidates.find(({ version }) => version.originalVariants.some(texture => matchesPath(texture.texturePath ?? texture.id))) ??
    candidates.find(({ version }) => version.variantId === variantId) ??
    candidates.find(({ version }) => version.variantId === presetId) ??
    candidates[0];
  if (!match) return null;
  const { version, familyId } = match;
  const texture = version.originalVariants.find(texture => texture.id === textureVariant) ??
    version.originalVariants.find(texture => matchesPath(texture.texturePath ?? texture.id)) ?? version.originalVariants[0];
  return { version, template: { familyId, variantId: version.variantId,
    edition: version.sourceRef.edition, gameVersion: version.sourceRef.gameVersion,
    ...(texture && { textureId: texture.id }), ...(version.age && { age: version.age }),
    ...(version.bodyType && { bodyType: version.bodyType }), ...(version.state && { state: version.state }),
    ...(texture?.climate && { climate: texture.climate }) } };
}

function originalVariant(presetId, variantId, templateVariantId) {
  const match = resolveEntityTemplate(presetId, { variantId: templateVariantId, textureVariant: variantId });
  const choices = match?.version.originalVariants ?? [];
  return choices.find(variant => variant.id === variantId) ?? choices[0];
}

const directionColors = {
  north: ['6bb6e8', '418cc6'], up: ['eef6fc', '9dc2dc'],
  west: ['a86464', '7d4343'], east: ['a86464', '7d4343'],
  south: ['4a7ea8', '315b7d'], down: ['445063', '2c3544'],
};

function faceRectangles(cube) {
  const [left, top] = cube.uv.offset;
  const [wide, high, deep] = cube.size;
  const middle = top + deep;
  return {
    west: [left, middle, deep, high], south: [left + deep, middle, wide, high],
    east: [left + deep + wide, middle, deep, high], north: [left + deep * 2 + wide, middle, wide, high],
    up: [left + deep, top, wide, deep], down: [left + deep + wide, top, wide, deep],
  };
}

function mapOriginalPlayerSkin(model) {
  if (!model.name.includes('player')) return;
  for (const cube of model.cubes) {
    if (cube.uv.kind === 'box') cube.uv = { kind: 'faces', faces: geoBoxFaces(cube) };
  }
}

function generatePresetTexture(model, mode, slot = 'layer0') {
  const size = model.textureUv?.[slot];
  const [width, height] = size ? [size.uvWidth, size.uvHeight] : model.uvSize;
  const data = new Uint8Array(width * height * 4);
  if (mode === 'directional') for (const cube of model.cubes) {
    if (cube.inflate > 0 && /player|skin_pack/.test(model.name)) continue;
    const rectangles = cube.uv.kind === 'box' ? (slot === 'layer0' ? faceRectangles(cube) : {})
      : Object.fromEntries(Object.entries(cube.uv.faces).filter(([, map]) => map.slot === slot).map(([face, { uv }]) => {
        const left = Math.floor(Math.min(uv[0], uv[2])), top = Math.floor(Math.min(uv[1], uv[3]));
        return [face, [left, top, Math.ceil(Math.max(uv[0], uv[2])) - left, Math.ceil(Math.max(uv[1], uv[3])) - top]];
      }));
    for (const [face, [startX, startY, faceWidth, faceHeight]] of Object.entries(rectangles)) {
      const [fill, border] = directionColors[face].map(color => Buffer.from(color, 'hex'));
      const head = cube.name === 'head' || model.name === 'ghast' && cube.name === 'body';
      for (let row = 0; row < faceHeight; row++) for (let column = 0; column < faceWidth; column++) {
        const x = startX + column, y = startY + row;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const edge = !column || !row || column >= faceWidth - 1 || row >= faceHeight - 1;
        const eyes = head && row === Math.floor(faceHeight / 2) &&
          [Math.max(1, Math.floor(faceWidth / 4)), Math.min(faceWidth - 2, Math.floor(faceWidth * 3 / 4))].includes(column);
        const color = eyes && face === 'north' ? [198, 230, 250] : edge ? border : fill;
        data.set([...color, 255], (y * width + x) * 4);
      }
    }
  }
  return encodePng(width, height, data);
}

const editionOf = id => id.startsWith('bedrock_') ? 'bedrock' : 'java';

function listPresets() {
  return Object.entries(definitions).map(([id, [category, defaultUvSize, matchPatterns]]) => ({
    id, revision: 1, edition: editionOf(id), category, labelKey: `model.preset.${id}`, defaultUvSize: [...defaultUvSize], slots: ['layer0'], matchPatterns: [...matchPatterns],
  }));
}

function loadArmorPreset(ir, inner, edition) {
  const sources = {
    java: { outer: 'cubebricks_java_player_slim.armor', inner: 'cubebricks_java_player.leggings' },
    bedrock: { outer: 'cubebricks_bedrock_player.armor', inner: 'cubebricks_bedrock_player.armor.leggings' },
  };
  const source = cubeBricks.load(sources[edition][inner ? 'inner' : 'outer']);
  const sourceBones = new Map(source.bones.map(bone => [bone.id, bone]));
  const root = bone => bone.parent === null ? bone : root(sourceBones.get(bone.parent));
  const slotRoots = { head: 'helmet', hat: 'helmet', body: 'chestplate',
    left_arm: 'chestplate', right_arm: 'chestplate', left_leg: 'boots', right_leg: 'boots' };
  const names = new Map();
  const cubeCounts = new Map();
  const cubes = source.cubes.flatMap(cube => {
    const bone = sourceBones.get(cube.bone);
    const name = bone.name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
    if (!inner && root(bone).name !== slotRoots[name]) return [];
    names.set(bone.id, name);
    const index = cubeCounts.get(name) ?? 0;
    cubeCounts.set(name, index + 1);
    return [{ ...cube, id: `${name}:${index}`, name, bone: name }];
  });
  ir.edition = edition;
  ir.bones = [...names].map(([id, name]) => {
    const bone = sourceBones.get(id);
    return { ...bone, id: name, name, parent: names.get(bone.parent) ?? null };
  });
  ir.cubes = cubes;
}

function loadPreset(id, { legacyArmor = false, armorEdition } = {}) {
  if (id === oakSignId) return oakSignModel();
  if (cubeBricks.records.has(id)) return cubeBricks.load(id);
  if (!Object.hasOwn(definitions, id)) return null;
  if (['enderman', 'bedrock_enderman', 'fox', 'bedrock_fox'].includes(id)) {
    const source = {
      enderman: 'cubebricks_java_enderman', bedrock_enderman: 'cubebricks_bedrock_enderman.v1.8',
      fox: 'cubebricks_java_fox', bedrock_fox: 'cubebricks_bedrock_fox',
    }[id];
    const original = cubeBricks.load(source);
    if (original) return { ...original, id, name: id, geometryId: `geometry.${id}`, textures: { layer0: 'layer0' } };
  }
  const [, uvSize, , parts] = definitions[id];
  const ir = emptyModel('preset', id, uvSize);
  ir.edition = editionOf(id);
  ir.textures = { layer0: 'layer0' };
  if (!legacyArmor && ['armor_outer', 'bedrock_armor', 'armor_inner'].includes(id)) {
    loadArmorPreset(ir, id === 'armor_inner', armorEdition === 'bedrock' ? armorEdition : editionOf(id));
    return validateModel(ir);
  }
  for (const { name, parent = null, origin, size, uv, pivot = [0, 0, 0], rotation = [0, 0, 0], mirror = false, inflate = 0 } of parts) {
    ir.bones.push({ id: name, name, parent, pivot: [...pivot], rotation: [...rotation] });
    if (!origin) continue;
    const oldOffset = legacyArmor && ({ left_leg: [16, 48], left_arm: [32, 48] })[name];
    ir.cubes.push({ id: `${name}:0`, name, bone: name, origin: [...origin], size: [...size], pivot: [...pivot], rotation: [0, 0, 0],
      mirror: oldOffset ? false : mirror, inflate: legacyArmor && id === 'armor_outer' ? 1 : inflate,
      uv: { kind: 'box', offset: [...(oldOffset || uv)] } });
  }
  return validateModel(ir);
}

function glob(pattern) {
  const prefix = pattern.startsWith('**/') ? '(?:.*/)?' : '';
  const literal = pattern.replace(/^\*\*\//, '').split('*').map(segment => segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${prefix}${literal.join('[^/]*')}$`, 'i');
}

function matchPreset(texturePath) {
  const normalized = texturePath.replaceAll('\\', '/');
  return listPresets().find(preset => preset.matchPatterns.some(pattern => glob(pattern).test(normalized))) ?? null;
}

module.exports = { listPresets, loadPreset, matchPreset, listEntityTemplateCatalog, resolveEntityTemplate, originalVariant, generatePresetTexture, mapOriginalPlayerSkin };

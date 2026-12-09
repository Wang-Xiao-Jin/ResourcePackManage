const fs = require('node:fs');
const path = require('node:path');
const { parseBbModel } = require('./bbmodel.cjs');
const catalog = require('./cubebricks/catalog.json');

const root = path.join(__dirname, 'cubebricks');
const records = new Map(catalog.entries.map(entry => [
  `cubebricks_${entry.edition}_${entry.variant}`, entry,
]));
const textures = new Map(catalog.entries.flatMap(entry => entry.textures.map(texture => [texture.id, texture])));
const readTexture = texture => fs.readFileSync(path.join(root, texture.file));
const sources = new Map();

function source(entry) {
  if (!sources.has(entry)) sources.set(entry, JSON.parse(fs.readFileSync(path.join(root, entry.model), 'utf8')));
  return sources.get(entry);
}

function textureChoices(entry) {
  return entry.textures.toSorted((first, second) =>
    Number(second.id === entry.defaultTextureId) - Number(first.id === entry.defaultTextureId));
}

function category(entry) {
  if (entry.variant.includes('skin_pack') || /^player(?:$|_slim$)/.test(entry.variant)) return 'skin';
  if (/armor|leggings/.test(entry.variant) && !/^armor_stand(?:_small)?$/.test(entry.variant)) return 'armor';
  if (/shield|saddle|elytra|trident|spyglass/.test(entry.variant)) return 'equipment';
  if (/^(?:chest(?:$|\.)|double_chest|shulker_box|bell$|conduit$|decorated_pot|(?:.*_)?banner|bed$|.*_head$|.*_skull$|.*sign$)/.test(entry.variant)) return 'block_entity';
  return 'entity';
}

function versionInfo(entry) {
  const version = /\.v(\d+(?:\.\d+)*)$/.exec(entry.variant)?.[1];
  const minVersion = version?.includes('.') ? version : undefined;
  return { label: minVersion ? `${minVersion}+` : entry.version, minVersion };
}

const familyAliases = {
  'skin_pack.humanoid.custom': 'player_wide',
  'skin_pack.humanoid.customslim': 'player_slim',
  player: 'player_wide',
  irongolem: 'iron_golem',
  bat_v2: 'bat',
  cold_pig: 'pig',
  pig_baby: 'pig',
  'pig.baby': 'pig',
  piglin_baby: 'piglin',
  'piglin.baby': 'piglin',
  villager_v2: 'villager',
  witherboss: 'wither',
  'pig.v1.8': 'pig',
  'pig.v3': 'pig',
  'vex.v1.8': 'vex',
  'chicken.v1.12': 'chicken',
  'cow.v1.8': 'cow',
  'cow.v2': 'cow',
  'creeper.v1.8': 'creeper',
  'enderman.v1.8': 'enderman',
  'evoker.v1.8': 'evoker',
  'guardian.v1.8': 'guardian',
  'horse.v2': 'horse',
  'horse.v3': 'horse',
  'llama.v1.8': 'llama',
  'minecart.v1.8': 'minecart',
  'mooshroom.v1.8': 'mooshroom',
  'mooshroom.v2': 'mooshroom',
  'ocelot.v1.8': 'ocelot',
  'rabbit.v2': 'rabbit',
  'sheep.v1.8': 'sheep',
  'shulker.v1.8': 'shulker',
  'skeleton.v1.8': 'skeleton',
  'spider.v1.8': 'spider',
  'villager.v1.8': 'villager',
  'vindicator.v1.8': 'vindicator',
  'zombie.v1.8': 'zombie',
  'zombie.drowned.v1.16': 'drowned',
  'zombie.villager_v2': 'zombie_villager',
  'zombie.villager.v1.8': 'zombie_villager',
  'skeleton.stray.v1.8': 'stray',
  standing_banner: 'banner',
  wall_banner: 'banner',
  double_chest_left: 'chest',
  double_chest_right: 'chest',
  'sheep.sheared.v1.8': 'sheep',
  dragon: 'ender_dragon',
  ender_crystal: 'end_crystal',
  llamaspit: 'llama_spit',
  polarbear: 'polar_bear',
  'snowgolem.v1.8': 'snow_golem',
  evocation_fang: 'evoker_fangs',
  'skeleton.bogged': 'bogged',
  cold_chicken: 'chicken',
  'chicken.cold': 'chicken',
  cold_cow: 'cow',
  warm_cow: 'cow',
  'cow.cold': 'cow',
  'cow.warm': 'cow',
  magma_cube_v2: 'magma_cube',
  'nautilus.saddle': 'nautilus_saddle',
  'pufferfish.small.v1.8': 'pufferfish_small',
  'sulfur_cube.small': 'sulfur_cube_small',
  'villager.witch.v1.8': 'witch',
  'skeleton.wither.v1.8': 'wither_skeleton',
  'wolf.armor': 'wolf_armor',
  tropicalfish_a: 'tropical_fish',
  tropicalfish_b: 'tropical_fish',
  tropical_fish_small: 'tropical_fish',
  tropical_fish_large: 'tropical_fish',
  'creeper.charged.v1.8': 'creeper',
  'slime.layers': 'slime',
};

const modelStates = { 'creeper.charged.v1.8': 'charged', 'sheep.sheared.v1.8': 'sheared', 'slime.layers': 'shell' };
const attachmentHosts = {
  'creeper.armor': 'creeper', 'sheep.wool': 'sheep', 'sulfur_cube.inner': 'sulfur_cube',
  'sulfur_cube_small.inner': 'sulfur_cube_small', 'llama.decor': 'llama',
  'llama_baby.decor': 'trader_llama', wolf_armor: 'wolf', horse_armor: 'horse',
  nautilus_armor: 'nautilus', nautilus_saddle: 'nautilus',
};

const sharedEntities = {
  squid: ['glow_squid'], cow: ['mooshroom'], cat: ['ocelot'], hoglin: ['zoglin'],
  zombie: ['husk', 'drowned'], spider: ['cave_spider'], stray: ['skeleton'],
  villager: ['wandering_trader'], piglin: ['piglin_brute', 'zombified_piglin'],
  evoker: ['illusioner', 'pillager', 'vindicator'], camel: ['camel_husk'],
  llama: ['trader_llama'], nautilus: ['zombie_nautilus'],
  horse: ['donkey', 'mule', 'skeleton_horse', 'zombie_horse'],
  mule: ['donkey'], donkey: ['mule'],
};

function textureFamily(entry, family, texture) {
  let entity = texture.entityId?.replace(/^minecraft:/, '');
  if (entity === 'zombie_pigman') entity = 'zombified_piglin';
  if (family === 'horse') {
    if (/\bSkeleton\b/i.test(texture.name)) return 'skeleton_horse';
    if (/\bZombie\b/i.test(texture.name)) return 'zombie_horse';
  }
  if (entry.variant === 'guardian.v1.8') return /\bElder\b/i.test(texture.name) ? 'elder_guardian' : 'guardian';
  if (entry.variant === 'minecart.v1.8') return 'chest_minecart';
  return sharedEntities[family]?.includes(entity) ? entity : family;
}

const nonHumanoidArmor = new Set(['wolf_armor', 'horse_armor', 'nautilus_armor', 'creeper.armor']);

function listCatalog() {
  const families = new Map();
  for (const [id, entry] of records) {
    const kindCategory = category(entry);
    const young = kindCategory === 'entity' && /[_.]baby$/.test(entry.variant);
    const adult = young ? entry.variant.replace(/[_.]baby$/, '') : entry.variant;
    const rawKey = familyAliases[entry.variant] ?? familyAliases[adult] ??
      ({ donkeymule: 'mule', villagerzombie: 'zombie_villager' })[adult] ?? adult;
    const isHumanoidArmor = kindCategory === 'armor' && !nonHumanoidArmor.has(rawKey) && !nonHumanoidArmor.has(entry.variant);
    const key = isHumanoidArmor ? 'armor_outer' : rawKey;
    const choices = textureChoices(entry);
    const groups = new Map();
    for (const texture of choices) {
      const family = kindCategory === 'entity' ? textureFamily(entry, key, texture) : key;
      if (!groups.has(family)) groups.set(family, []);
      groups.get(family).push(texture);
    }
    if (!groups.size) groups.set(key, []);
    for (const [familyId, variants] of groups) {
      const state = modelStates[entry.variant];
      const attachmentHost = attachmentHosts[key] ?? attachmentHosts[entry.variant];
      const family = families.get(familyId) ?? {
        familyId, nameKey: `model.preset.${familyId}`, names: familyId === 'armor_outer'
          ? { zhHans: '盔甲', en: 'Armor' }
          : familyId === 'zombified_piglin'
            ? { zhHans: '僵尸猪灵', en: 'Zombified Piglin' } : entry.names,
        category: kindCategory, badge: null, editions: {},
      };
      const variantId = familyId === key ? id : `${id}:${familyId}`;
      const sourceRef = { sourceId: 'cubebricks', edition: entry.edition, gameVersion: entry.version, revision: catalog.source.revision ?? catalog.version };
      const kind = family.category === 'block_entity' ? 'block_entity' : ['equipment', 'armor'].includes(family.category) ? 'special_item' : 'entity';
      (family.editions[entry.edition] ??= []).push({
        id: variantId, variantId, presetId: id, ...versionInfo(entry), names: entry.names,
        sourceRef, resourceKey: entry.model, geometryId: `geometry.${id}`, formatVersion: source(entry).meta?.format_version ?? '4.0',
        kind, aliases: [...new Set([entry.variant, ...variants.map(texture => texture.entityId).filter(Boolean)])],
        ...(young && { age: 'baby' }),
        ...(state && { state }),
        ...(attachmentHost && { attachmentHost }),
        ...(familyId === 'tropical_fish' && { bodyType: /(?:small|_a)$/.test(entry.variant) ? 'small' : 'large' }),
        evidence: familyId !== key ? 'Explicit CubeBricks shared geometry texture mapping'
          : familyAliases[entry.variant] || entry.variant === 'bat' ? 'Explicit CubeBricks model family mapping' : 'Exact CubeBricks catalog variant',
        texSize: entry.texSize, hasOuterLayer: family.category === 'skin', noteKey: 'creator.template.standardUv',
        originalVariants: variants.map(texture => {
          const climate = /\b(cold|warm|temperate)\b/i.exec(texture.name)?.[1].toLowerCase();
          return { id: texture.id, labelKey: texture.id, name: texture.name, swatch: 'transparent',
            texturePath: `${texture.id}${texture.id.endsWith('.png') ? '' : '.png'}`,
            ...(climate && { climate }) };
        }),
      });
      families.set(familyId, family);
    }
  }
  for (const family of families.values()) {
    for (const versions of Object.values(family.editions)) {
      versions.sort((first, second) => second.label.localeCompare(first.label, undefined, { numeric: true }));
    }
    if (!family.editions.java || !family.editions.bedrock) {
      const kind = family.editions.java ? 'java' : 'bedrock';
      family.badge = { kind, text: kind };
    } else {
      const limits = Object.values(family.editions).flat();
      if (limits.every(version => version.minVersion)) family.badge = { kind: 'version', text: limits.at(-1).label };
    }
  }
  return [...families.values()];
}

function load(id, variantId) {
  const entry = records.get(id);
  if (!entry) return null;
  const raw = source(entry);
  const { ir } = parseBbModel(raw, { name: id });
  ir.edition = entry.edition;
  ir.format = 'preset';
  const choices = textureChoices(entry);
  const selected = choices.find(texture => texture.id === variantId) ?? choices[0];
  const affected = new Map((entry.conditionalLayers ?? []).map(layer => [
    layer.groupId, layer.entityIds.includes(selected?.entityId),
  ]));
  for (const bone of ir.bones) if (affected.has(bone.id)) bone.visible = affected.get(bone.id);
  return ir;
}

function originalSlots(id, variantId) {
  const entry = records.get(id);
  const choices = textureChoices(entry);
  const primary = choices.find(texture => texture.id === variantId) ?? choices[0];
  return source(entry).textures.map((texture, index) => {
    if (index === 0 && primary) return readTexture(primary);
    return fs.readFileSync(path.join(root, path.dirname(entry.model), texture.relative_path));
  });
}

function legacyTexture(id, variant) {
  const name = variant?.id;
  const edition = id.startsWith('bedrock_') ? 'bedrock' : 'java';
  const base = id.replace(/^bedrock_/, '');
  if (base.startsWith('player')) {
    const skin = name === 'steve_classic' ? 'steve' : name || (base === 'player_slim' ? 'alex' : 'steve');
    const texture = textures.get(`skin_packs/vanilla/${skin}.png`);
    if (texture) return readTexture(texture);
  }
  const local = textures.get(variant?.texturePath?.replace('assets/minecraft/', 'minecraft:'));
  if (local) return readTexture(local);
  const fallbackKey = {
    armor_outer: 'minecraft:textures/entity/equipment/humanoid/iron.png',
    armor_inner: 'minecraft:textures/entity/equipment/humanoid_leggings/iron.png',
    bedrock_armor: 'textures/models/armor/iron_1',
    bedrock_husk: 'textures/entity/zombie/husk',
    bedrock_iron_golem: 'textures/entity/iron_golem',
    bedrock_chest: 'minecraft:textures/entity/chest/normal.png',
    chest_legacy: 'minecraft:textures/entity/chest/normal.png',
  }[id];
  if (fallbackKey && textures.has(fallbackKey)) return readTexture(textures.get(fallbackKey));
  const variants = [...records.values()].filter(entry => entry.edition === edition && (
    entry.variant === base || entry.variant.startsWith(`${base}.v`)
  ));
  const available = variants.flatMap(textureChoices);
  const fallback = available.find(texture => name && texture.id.includes(name)) ?? available[0];
  return fallback ? readTexture(fallback) : null;
}

function sourceForPreset(id) {
  const entry = records.get(id);
  return entry ? parseBbModel(source(entry), { name: id }) : null;
}

module.exports = { records, listCatalog, load, sourceForPreset, originalSlots, legacyTexture, preview: catalog.source.preview };

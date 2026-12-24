const { legacyTextureNames, versionFeatures, serializeLangFile } = require('./version-rules.cjs');
const { translationLinks, languageEntries, samePlaceholders } = require('./resource-names.cjs');
const { parseArchiveIndex } = require('./models/ir.cjs');
const { decodePng } = require('./tools/codec.cjs');

const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const javaTile = /^assets\/minecraft\/textures\/(blocks?|items?)\/([^/]+)\.png$/;
const bedrockTile = /^textures\/(blocks|items)\/([^/]+)\.png$/;
const javaLanguage = /^assets\/minecraft\/lang\/([\w-]+)\.(?:lang|json)$/i;
const bedrockLanguage = /^texts\/([\w-]+)\.lang$/i;
const atlases = { block: 'textures/terrain_texture.json', item: 'textures/item_texture.json' };

function add(index, key, value) {
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(value);
}

function textureId(kind, name) {
  const names = legacyTextureNames[kind];
  if (kind === 'item' && name === 'broken_elytra') return 'elytra_broken';
  if (kind === 'block') name = name.replace(/_(?:big|roofed)_oak(?=_top$|$)/, '_dark_oak');
  return Object.hasOwn(names, name) ? names[name] : name;
}

// Only atlas entries that point at an actual image in this pack can prove a match.
async function textureIndex(keys, reader, java) {
  const paths = new Map(), ids = new Map(), aliases = new Map(), animated = new Set();
  const link = (kind, name, key) => {
    const id = kind + '/' + textureId(kind, name);
    add(paths, id, key);
    add(ids, key, id);
  };
  for (const key of keys) {
    const match = (java ? javaTile : bedrockTile).exec(key);
    if (match) link(match[1].replace(/s$/, ''), match[2], key);
  }
  let invalid = false;
  if (!java) {
    for (const [kind, file] of Object.entries(atlases)) {
      if (!keys.has(file)) continue;
      try {
        const data = parseArchiveIndex(await reader.read(file)).texture_data;
        for (const [alias, entry] of Object.entries(data)) {
          const values = Array.isArray(entry?.textures) ? entry.textures : [entry?.textures];
          for (const texture of values) {
            const path = typeof texture === 'string' ? texture : texture?.path;
            if (typeof path !== 'string') { invalid = true; continue; }
            const key = /\.(png|tga|jpg|jpeg)$/i.test(path) ? path : path + '.png';
            const name = alias.replace(/^minecraft:/, '');
            add(aliases, kind + '/' + name, key);
            if (key.endsWith('.png') && keys.has(key)) link(kind, name, key);
          }
        }
      } catch { invalid = true; }
    }
    const file = 'textures/flipbook_textures.json';
    if (keys.has(file)) {
      try {
        const { frames } = parseArchiveIndex('{"frames":' + decode(await reader.read(file)) + '\n}');
        for (const entry of frames) {
          const path = entry.flipbook_texture;
          if (typeof path !== 'string') { invalid = true; continue; }
          animated.add(path.endsWith('.png') ? path : path + '.png');
        }
      } catch { invalid = true; }
    }
  }
  return { paths, ids, aliases, animated, invalid };
}

function withTargetLanguages(reader, format, languages) {
  const { langFormat, legacyMixedCaseLang } = versionFeatures(format);
  const keys = [...reader.keys], bundled = new Set(keys.map(key => key.toLowerCase()));
  const extra = new Map();
  for (const [code, snapshot] of Object.entries(languages)) {
    const locale = legacyMixedCaseLang ? code.replace(/_([^_]+)$/, (_, region) => '_' + region.toUpperCase()) : code;
    const path = 'assets/minecraft/lang/' + locale + '.' + langFormat;
    if (!bundled.has(path.toLowerCase())) extra.set(path, snapshot.template);
  }
  return { ...reader, keys: [...keys, ...extra.keys()], read(key, limit) {
    if (!extra.has(key)) return reader.read(key, limit);
    return langFormat === 'lang' ? Buffer.from(serializeLangFile(extra.get(key))) : json(extra.get(key));
  } };
}

function convertLanguage(key, bytes, path, baseline) {
  let source, target;
  try {
    source = languageEntries(bytes, key);
    target = languageEntries(baseline, path);
  } catch { return { issue: 'invalid-language' }; }
  const claims = new Map(), issues = [];
  // Resource-pack text is user-editable. Infer aliases from IDs only, never from a replacement label.
  const names = keys => ({ ids: { template: Object.fromEntries([...keys].map(key => [key, ''])) } });
  let linked;
  for (const name of source.keys()) {
    let destination = name;
    if (!target.has(name)) {
      linked ??= translationLinks(names([...source.keys()].filter(key => !target.has(key))), names(target.keys()));
      destination = linked(name);
    }
    if (!destination) {
      issues.push({ key: name, reason: 'missing-mapping', candidates: [] });
      continue;
    }
    add(claims, destination, name);
  }
  const entries = [];
  for (const [name, origins] of claims) {
    const [origin] = origins, value = source.get(origin);
    if (origins.size > 1 || value === null || target.get(name) === null) {
      for (const key of origins) issues.push({ key, reason: 'ambiguous-mapping', candidates: [name] });
    } else if (!samePlaceholders(value, target.get(name)) ||
        path.endsWith('.lang') && (/[\r\n]/.test(value) || path.startsWith('texts/') && value.includes('##'))) {
      issues.push({ key: origin, reason: 'language-value-incompatible', candidates: [name] });
    } else entries.push([name, value]);
  }
  if (!entries.length) return { issue: 'language-review', issues };
  const values = Object.fromEntries(entries);
  const output = path === key && !issues.length && entries.every(([name, value]) => source.get(name) === value)
    ? bytes : path.endsWith('.json') ? json(values) : Buffer.from(serializeLangFile(values));
  return { output, issues };
}

function imageIssue(bytes, baseline, tile) {
  const limits = { maxPixels: 4096 * 4096, strict: true };
  let source, target;
  try { source = decodePng(bytes, limits); }
  catch { return 'uv-source-texture-unreadable'; }
  if (!baseline) return null;
  try { target = decodePng(baseline, limits); }
  catch { return 'uv-target-texture-unreadable'; }
  if (!bytes.equals(baseline) && (!tile || source.width * target.height !== target.width * source.height))
    return 'uv-unverified-correspondence';
  return null;
}

function createEditionMappings(reader, keys, target, targetKeys, targetReader, targetFormat) {
  const java = reader.edition === 'java', toJava = target === 'java';
  const features = toJava && versionFeatures(targetFormat);
  const languages = new Map();
  for (const key of targetKeys) {
    const locale = (toJava ? javaLanguage : bedrockLanguage).exec(key)?.[1];
    if (locale && (!toJava || key.endsWith('.' + features.langFormat))) add(languages, locale.toLowerCase(), key);
  }
  let indexes;
  async function resolve(key, mapping, explicit) {
    const locale = (java ? javaLanguage : bedrockLanguage).exec(key)?.[1];
    if (locale) {
      const candidates = [...(languages.get(locale.toLowerCase()) ?? [])];
      const selected = explicit?.path ?? (candidates.length === 1 ? candidates[0] : null);
      return { mapping: { kind: 'language', path: selected }, candidates,
        issue: candidates.includes(selected) ? null : candidates.length > 1 ? 'ambiguous-mapping' : 'missing-mapping' };
    }
    if (!java && key === 'pack_icon.png') return { mapping: { kind: 'icon', path: toJava ? 'pack.png' : key } };
    if (!java && toJava && /^models\/.+\.json$/.test(key)) {
      const match = /^models\/(blocks?|items?)\/(.+?)(?:\.geo)?\.json$/.exec(key);
      const candidate = match && 'assets/minecraft/models/' + match[1].replace(/s$/, '') + '/' + match[2] + '.json';
      const candidates = candidate && targetKeys.has(candidate) ? [candidate] : [];
      return { mapping: { ...explicit, kind: 'model' }, candidates,
        issue: explicit.path && explicit.textureAlias ? null : 'javaTextureBinding' };
    }
    if (!java && /^textures\/.+\.png$/.test(key)) {
      mapping = { path: toJava ? 'assets/minecraft/' + key : key, ...explicit, kind: 'texture' };
    }
    if (mapping?.kind !== 'texture') return { mapping };
    if (typeof mapping.path !== 'string') return { mapping, issue: 'invalid-mapping' };
    const [source, destination] = await (indexes ??= Promise.all([
      textureIndex(keys, reader, java), textureIndex(targetKeys, targetReader, toJava),
    ]));
    const candidates = new Set();
    const ids = source.ids.get(key);
    for (const id of ids ?? []) for (const path of destination.paths.get(id) ?? []) candidates.add(path);
    if (targetKeys.has(mapping.path)) candidates.add(mapping.path);
    if (!explicit?.path && candidates.size === 1) mapping.path = [...candidates][0];
    const path = mapping.path;
    const result = { mapping, candidates: [...candidates], tile: Boolean(ids && destination.ids.has(path)) };
    const category = java && /^assets\/[^/]+\/textures\/(block|item)s?\//.exec(key)?.[1];
    if (category && (!result.tile || explicit.textureAlias)) {
      const previous = destination.aliases.get(category + '/' + mapping.textureAlias);
      if (!previous || previous.size > 1 || !previous.has(path)) {
        result.atlas = category === 'item' ? 'item' : 'terrain';
        if (previous) result.aliasChanges = [{ alias: mapping.textureAlias, before: [...previous].sort(), after: path }];
      }
    }
    if (source.invalid || destination.invalid) result.issue = 'invalid-atlas';
    else if (!explicit?.path && candidates.size > 1) result.issue = 'ambiguous-mapping';
    else if (!explicit?.path && !candidates.size) result.issue = 'missing-mapping';
    else if (keys.has(key + '.mcmeta') || targetKeys.has(path + '.mcmeta') || source.animated.has(key) ||
        destination.animated.has(path) || keys.has(key.slice(0, -4) + '.texture_set.json') ||
        targetKeys.has(path.slice(0, -4) + '.texture_set.json')) result.issue = 'texture-metadata-review';
    return result;
  }
  return { resolve };
}

module.exports = { createEditionMappings, convertLanguage, imageIssue, withTargetLanguages };

const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite } = require('../source-catalog.cjs');
const { emptyModel, parseObject } = require('./ir.cjs');

const provider = 'cem-template-loader';
const upstreamIndex = 'https://raw.githubusercontent.com/ewanhowell5195/wynem/main/src/assets/json/cem_template_models.json';
const oakSignId = 'java:sign:oak';

function oakSignModel() {
  const ir = emptyModel('bbmodel', oakSignId, [64, 32]);
  ir.edition = 'java';
  ir.textures.layer0 = 'minecraft:entity/signs/oak';
  for (const [name, origin, size, offset] of [
    ['board', [-12, 2, -1], [24, 12, 2], [0, 0]],
    ['stick', [-1, -12, -1], [2, 14, 2], [0, 14]],
  ]) {
    const pivot = [0, -12, 0];
    ir.bones.push({ id: name, name, parent: null, pivot, rotation: [0, 0, 0] });
    ir.cubes.push({ id: `${name}-box`, name, bone: name, origin, size, pivot,
      rotation: [0, 0, 0], inflate: 0, mirror: false, uv: { kind: 'box', offset } });
  }
  return ir;
}

function archiveEntries(reader) {
  return reader.keys.flatMap(key => {
    const match = /^assets\/[^/]+\/optifine\/cem\/(.+)\.jem$/i.exec(key);
    if (!match) return [];
    const id = path.posix.basename(match[1]);
    return [{ key, label: id, kind: 'entity', provider, edition: 'java', revision: reader.ref.revision,
      familyId: id, modelRef: key, modelFormat: 'jem', textureRefs: reader.keys.includes(key.replace(/\.jem$/i, '.png'))
        ? [key.replace(/\.jem$/i, '.png')] : [], versionRange: null }];
  });
}

function createCemProvider(directory, fetcher = fetch) {
  const cacheFile = path.join(directory, 'catalog.json');
  let indexPromise;
  async function onlineIndex(refresh = false) {
    if (refresh || !indexPromise) {
      indexPromise = loadIndex(refresh).catch(error => {
        indexPromise = undefined;
        throw error;
      });
    }
    return indexPromise;
  }
  async function loadIndex(refresh) {
    const cached = await fs.readFile(cacheFile, 'utf8').then(JSON.parse).catch(() => null);
    if (cached && !refresh) return cached;
    try {
      const response = await fetcher(upstreamIndex, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`CEM catalog HTTP ${response.status}`);
      const index = await response.json();
      if (typeof index.version !== 'string' || !Array.isArray(index.categories) || !index.models) {
        throw new Error('Invalid CEM catalog');
      }
      const entries = index.categories.flatMap(category => (category.entities ?? []).flatMap(entity =>
        [entity, ...(entity.variants ?? [])].flatMap(variant => {
          const modelRef = variant.model ?? (index.models[variant.id] ? variant.id : entity.model ?? entity.id);
          if (typeof index.models[modelRef]?.model !== 'string') return [];
          return [{ provider, revision: index.version, edition: 'java', familyId: entity.id, variantId: variant.id,
            kind: 'entity', modelRef, modelFormat: 'jem', textureRefs: [
              new URL(`../images/minecraft/entities/${encodeURIComponent(variant.id)}.png`, upstreamIndex).href,
            ], versionRange: null }];
        })));
      const result = { entries, models: index.models, revision: index.version };
      await atomicWrite(cacheFile, JSON.stringify(result));
      return result;
    } catch (error) {
      if (cached) return cached;
      throw error;
    }
  }
  async function reader(ref) {
    const index = await onlineIndex();
    if (ref.revision !== index.revision) return null;
    const records = new Map(index.entries.map(entry => [`assets/minecraft/optifine/cem/${entry.variantId}.jem`, entry]));
    const textures = new Map([...records].map(([key, entry]) => [key.replace(/\.jem$/, '.png'), entry]));
    return {
      ref, root: '', keys: [...records.keys()], entries: [...records].map(([key, entry]) => ({ ...entry, key,
        label: entry.variantId.replaceAll('_', ' ') })),
      async read(key) {
        const entry = records.get(key);
        if (entry) {
          const raw = parseObject(index.models[entry.modelRef].model);
          return Buffer.from(JSON.stringify({ ...raw, texture: `${entry.variantId}.png` }));
        }
        const texture = textures.get(key);
        if (!texture || !/^[a-z0-9_]+$/.test(texture.variantId)) return null;
        const file = path.join(directory, `${encodeURIComponent(index.revision)}-${texture.variantId}.png`);
        const cached = await fs.readFile(file).catch(() => null);
        if (cached) return cached;
        const response = await fetcher(texture.textureRefs[0], { signal: AbortSignal.timeout(10000) }).catch(() => null);
        if (!response?.ok) return null;
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
        await atomicWrite(file, bytes);
        return bytes;
      },
    };
  }
  return { onlineIndex, reader };
}

module.exports = { archiveEntries, createCemProvider, oakSignId, oakSignModel, upstreamIndex };

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const Zip = require('adm-zip');
const core = require('./project.cjs');
const { localizedError } = require('./locales.cjs');
const { directorySource, templateArchiveEntries, cleanSourcePath, readFile, importLimit } = require('./resource-sources.cjs');
const { effectiveNetease } = require('./bedrock-sources.cjs');
const { digestBytes } = require('./source-catalog.cjs');
const { conversionMarker, mergeProjectMarkers, markerKey } = require('./project-notes.cjs');
const { resolveVersionFormat, normalizeFormatTuple, overlayDirectory, compareFormat, javaRuleContributions } = require('./version-rules.cjs');
const { evaluateRuleGraph } = require('./rule-plugins.cjs');
const { convertModel } = require('./models/model-conversion.cjs');
const { parseGeoModel, geoBoxFaces } = require('./models/geo-model.cjs');
const { decodePng, encodePng } = require('./tools/codec.cjs');

const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const absoluteLocation = value => typeof value === 'string' && (path.posix.isAbsolute(value) ||
  path.win32.isAbsolute(value) || /^file:/i.test(value));
const portableJson = value => Buffer.from(JSON.stringify(value, (key, item) =>
  absoluteLocation(key) || absoluteLocation(item) ? undefined : item, 2) + '\n');
const parse = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
const version = value => Array.isArray(value) && value.length === 3 && value.every(part => Number.isSafeInteger(part) && part >= 0);
const safePath = value => typeof value === 'string' && value.split('/').every(part => /^[a-z\d_.-]+$/.test(part) && part !== '.' && part !== '..');
const identifier = value => typeof value === 'string' && /^[a-z\d_.-]+$/.test(value);
const plans = new Map();
const sourceIds = new Map();

function localSourceId(location, known = sourceIds) {
  const comparable = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const key = comparable(location);
  for (const [id, savedPath] of known) if (comparable(savedPath) === key) return id;
  const id = randomUUID();
  known.set(id, location);
  return id;
}

function lockReader(reader) {
  const reads = new Map();
  return { ...reader, keys: [...reader.keys], read(key) {
    if (!reads.has(key)) reads.set(key, Promise.resolve().then(() => reader.read(key, importLimit)).then(bytes => {
      if (!bytes) return null;
      if (!Buffer.isBuffer(bytes) || bytes.length > importLimit) throw localizedError('stage4.resourceUnreadable', { key });
      return Buffer.from(bytes);
    }));
    return reads.get(key);
  } };
}

async function projectInputs(root, variants) {
  const manifest = parse(await fs.readFile(await core.regular(root, core.manifest)));
  const chosen = variants ?? [manifest.version];
  if (!Array.isArray(chosen) || !chosen.length) throw localizedError('stage4.selectSource');
  return Promise.all([...new Set(chosen)].map(async id => {
    if (manifest.schema === 2 ? !Object.hasOwn(manifest.variants, id) : id !== manifest.version) throw localizedError('stage4.invalidSourceVariant');
    const ref = manifest.variants?.[id]?.ref;
    if (ref?.edition === 'bedrock') throw localizedError('stage4.invalidSourceVariant');
    return {
      ...await core.resources(root, { ...manifest, version: id }, true, true),
      name: manifest.name, projectId: manifest.projectId ?? localSourceId(await fs.realpath(root)), variantId: id, gameVersion: ref?.targetGameVersion ?? id,
    };
  }));
}

async function standaloneInput(sourcePath, request) {
  const info = await fs.lstat(sourcePath);
  const actual = await cleanSourcePath(sourcePath, info.isDirectory());
  const identity = { projectId: request.sourceId ?? localSourceId(actual), variantId: 'java', gameVersion: request.sourceVersion };
  if (info.isDirectory()) {
    const readers = new Map();
    const base = await directorySource(actual);
    for (const key of base.keys) readers.set(key, () => base.read(key, importLimit));
    for (const key of ['pack.mcmeta', 'pack.png']) {
      try {
        const bytes = await readFile(await core.regular(actual, key), importLimit);
        readers.set(key, () => bytes);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (readers.has('pack.mcmeta')) {
      for (const { directory } of parse(readers.get('pack.mcmeta')()).overlays?.entries ?? []) {
        if (!overlayDirectory(directory)) continue;
        const overlay = await directorySource(path.join(actual, directory));
        for (const key of overlay.keys) readers.set(`${directory}/${key}`, () => overlay.read(key, importLimit));
      }
    }
    return { ...identity, sourceDirectory: actual, name: base.name, keys: [...readers.keys()], read: key => readers.get(key)?.() };
  }
  const bytes = await readFile(actual, 256 * 1024 * 1024);
  const entries = templateArchiveEntries(new Zip(bytes));
  const roots = [...entries.keys()].filter(key => key === 'pack.mcmeta' || key.endsWith('/pack.mcmeta'))
    .map(key => key.slice(0, -'pack.mcmeta'.length));
  const prefix = request.sourceRoot != null ? request.sourceRoot.replace(/\/+$/, '') + '/' : roots.includes('') ? '' : roots.length === 1 ? roots[0] : null;
  const selected = prefix === '/' ? '' : prefix;
  if (selected === null || !entries.has(`${selected}pack.mcmeta`)) throw localizedError('stage4.invalidArchiveRoot');
  const keys = [...entries.keys()].filter(key => key.startsWith(selected) && core.isPackKey(key.slice(selected.length)))
    .map(key => key.slice(selected.length));
  return { ...identity, name: path.basename(actual, path.extname(actual)), keys, read: key => entries.get(selected + key)?.getData() };
}

async function effectiveJava(reader) {
  const keys = new Map(reader.keys.filter(key => !/^[^/]+\/assets\//.test(key)).map(key => [key, key]));
  if (keys.has('pack.mcmeta')) {
    const pack = parse(await reader.read('pack.mcmeta', importLimit));
    const format = resolveVersionFormat(reader.gameVersion) ?? pack.pack?.pack_format ?? pack.pack?.min_format;
    for (const entry of pack.overlays?.entries ?? []) {
      const legacy = entry.formats;
      const min = entry.min_format ?? legacy?.min_inclusive ?? (Array.isArray(legacy) ? legacy[0] : legacy);
      const max = entry.max_format ?? legacy?.max_inclusive ?? (Array.isArray(legacy) ? legacy[1] : legacy);
      if (!overlayDirectory(entry.directory) || !normalizeFormatTuple(format) || !normalizeFormatTuple(min) || !normalizeFormatTuple(max, true)) continue;
      if (compareFormat(format, min) < 0 || compareFormat(format, normalizeFormatTuple(max, true)) > 0) continue;
      const prefix = `${entry.directory}/`;
      for (const key of reader.keys) if (key.startsWith(`${prefix}assets/`)) keys.set(key.slice(prefix.length), key);
    }
  }
  return keys;
}

function draftFor(request, name, engine) {
  const previous = request.draft ?? {};
  const fields = request.overrides ?? {};
  const value = { ...previous, ...fields };
  const draft = {
    id: uuid(previous.id) ? previous.id : randomUUID(),
    packName: value.packName ?? name,
    manifestVersion: value.manifestVersion ?? [1, 0, 0],
    headerUuid: value.headerUuid ?? randomUUID(),
    moduleUuid: value.moduleUuid ?? randomUUID(),
    minEngineVersion: value.minEngineVersion ?? engine,
    mappings: {},
    mappingOverrides: structuredClone(previous.mappingOverrides ?? {}),
  };
  for (const [key, override] of Object.entries(fields.mappings ?? {})) {
    const prior = Object.hasOwn(draft.mappingOverrides, key) ? draft.mappingOverrides[key] : undefined;
    Object.defineProperty(draft.mappingOverrides, key, { value: { ...prior, ...override }, enumerable: true, writable: true, configurable: true });
  }
  if (typeof draft.packName !== 'string' || !draft.packName.trim() || !version(draft.manifestVersion) ||
      !version(draft.minEngineVersion) || !uuid(draft.headerUuid) || !uuid(draft.moduleUuid) ||
      draft.headerUuid.toLowerCase() === draft.moduleUuid.toLowerCase()) {
    throw localizedError('stage4.invalidManifest');
  }
  return draft;
}

function mappingFor(key, override) {
  const match = /^assets\/([^/]+)\/(textures|models)\/(.+)\.(png|json)$/.exec(key);
  if (key === 'pack.png') return { path: 'pack_icon.png', ...override, kind: 'icon' };
  if (!match) return null;
  const [, namespace, category, relative, extension] = match;
  const normalized = relative.replace(/^blocks?\//, 'blocks/').replace(/^items?\//, 'items/');
  const prefix = namespace === 'minecraft' ? '' : `${namespace}/`;
  const alias = `${namespace}_${normalized.replaceAll('/', '_')}`;
  return category === 'textures' && extension === 'png' ? {
    path: `textures/${prefix}${normalized}.png`, textureAlias: alias, ...override, kind: 'texture',
  } : category === 'models' && extension === 'json' ? {
    path: `models/${prefix}${relative}.geo.json`, geometryId: `geometry.${namespace}.${relative.replaceAll('/', '.')}`, ...override, kind: 'model',
  } : null;
}

function matchRules(snapshot, input) {
  const history = snapshot.history.filter(entry => [entry.resourceKey, entry.before, entry.after].includes(input.key) &&
    (input.sourceVersion === entry.from || input.sourceVersion === entry.to));
  const rules = history.map(entry => ({ id: entry.id, pluginId: entry.pluginId, evidence: entry.evidence }));
  const scope = { ...input, resourceKey: input.key, edition: 'bedrock', distribution: input.target, targetGameVersion: input.targetVersion };
  const mapping = {};
  const markers = [], diagnostics = [];
  let decision;
  for (const graph of snapshot.conversion) {
    const evaluation = evaluateRuleGraph(graph, scope);
    const rule = { id: graph.id, pluginId: graph.pluginId, pluginVersion: graph.pluginVersion };
    diagnostics.push(...evaluation.diagnostics.map(diagnostic => ({ ...rule, ...diagnostic })));
    if (!evaluation.matched) continue;
    const result = evaluation.result?.mapping ?? evaluation.result;
    for (const field of ['path', 'textureAlias', 'geometryId']) {
      if (!Object.hasOwn(mapping, field) && typeof result?.[field] === 'string') mapping[field] = result[field];
    }
    if (!Object.hasOwn(mapping, 'path') && typeof evaluation.result?.resourceKey === 'string' && evaluation.result.resourceKey !== input.key)
      mapping.path = evaluation.result.resourceKey;
    if (Array.isArray(evaluation.result?.markers)) markers.push(...evaluation.result.markers);
    if (!decision && ['approximate', 'manual', 'unsupported'].includes(evaluation.result?.status))
      decision = { status: evaluation.result.status, reason: typeof evaluation.result.reason === 'string' ? evaluation.result.reason : 'rule-review' };
    rules.push(rule);
  }
  return { rules, mapping, decision, markers, diagnostics };
}

function javaLocation(id, category, extension) {
  const [namespace, relative] = id.includes(':') ? id.split(':', 2) : ['minecraft', id];
  const key = `assets/${namespace}/${category}/${relative}.${extension}`;
  return safePath(key) ? key : null;
}

async function convertJavaModel({ bytes, key, mapping, targetVersion, readModel, readTexture }) {
  let result;
  try {
    result = await convertModel({
      input: bytes, sourceFormat: 'java', targetFormat: 'bedrock', targetVersion, targetGeometryId: mapping.geometryId,
      name: key, resolveParent: async id => {
        const parent = await readModel(id);
        return parent && parse(parent);
      },
      resolveImage: async id => {
        const texture = await readTexture(id);
        return texture && decodePng(texture, { maxPixels: 4096 * 4096 });
      },
    });
  } catch {
    return { status: 'manual', reasons: ['invalid-java-model'] };
  }
  const output = result.outputs[0];
  return { status: result.status, reasons: result.diagnostics.map(item => item.code),
    bytes: output && json(output.model), ir: output?.ir };
}

function manifestFor(draft) {
  return {
    format_version: 2,
    header: { name: draft.packName, description: draft.packName, uuid: draft.headerUuid, version: draft.manifestVersion, min_engine_version: draft.minEngineVersion },
    modules: [{ type: 'resources', uuid: draft.moduleUuid, version: draft.manifestVersion }],
  };
}

function modelFaces(ir, pixels, modelKey) {
  return ir.cubes.flatMap(cube => {
    const mappings = cube.uv.kind === 'box' ? geoBoxFaces(cube) : cube.uv.faces;
    const chain = [];
    for (let bone = ir.bones.find(entry => entry.id === cube.bone); bone; bone = ir.bones.find(entry => entry.id === bone.parent))
      chain.push([bone.pivot, bone.rotation]);
    const shape = JSON.stringify([cube.origin, cube.size, cube.inflate, cube.rotation, cube.rotation.some(Boolean) ? cube.pivot : null,
      chain.filter(([, rotation]) => rotation.some(Boolean))]);
    return Object.entries(mappings).map(([faceId, face]) => ({
      partId: `${modelKey}:${shape}`, locatePartId: cube.id, boneId: cube.bone, faceId, orientation: faceId, rotation: face.rotation,
      mirror: cube.mirror || face.mirrorU || face.mirrorV,
      uv: face.uv.map((value, axis) => value * ((axis % 2 ? pixels.height : pixels.width) / ir.uvSize[axis % 2])),
    }));
  });
}

async function applyModelUv({ pathClaims, models, targetReader, targetKeys, targetFiles, draft, targetVersion, ruleRevision, flag, markers }) {
  const byTexture = new Map();
  for (const model of models) {
    const texture = model.ir.textures.layer0;
    if (typeof texture !== 'string') continue;
    const key = javaLocation(texture, 'textures', 'png');
    const identity = JSON.stringify([model.row.source.variantId, key]);
    const related = byTexture.get(identity) ?? [];
    related.push(model);
    byTexture.set(identity, related);
  }
  for (const group of pathClaims.values()) {
    for (const candidate of group) {
      const { row } = candidate;
      if (row.mapping.kind !== 'texture' || !candidate.baseline) continue;
      const modelsForTexture = byTexture.get(JSON.stringify([row.source.variantId, candidate.key])) ?? [];
      const targetRef = { projectId: draft.id, variantId: targetVersion,
        sourceRevision: digestBytes(candidate.baseline), resourceKey: row.target };
      let sourcePixels, targetTemplate, unreadable;
      try { targetTemplate = decodePng(candidate.baseline, { maxPixels: 4096 * 4096 }); }
      catch { unreadable = 'uv-target-texture-unreadable'; }
      if (!unreadable) {
        try { sourcePixels = decodePng(candidate.output, { maxPixels: 4096 * 4096 }); }
        catch { unreadable = 'uv-source-texture-unreadable'; }
      }
      if (unreadable) {
        flag(row, 'manual', unreadable);
        markers.push(conversionMarker({ sourceRef: row.source, targetRef, ruleRevision, reasonCode: unreadable }));
        candidate.skip = !targetTemplate;
        if (!targetTemplate) targetFiles.delete(row.target);
        candidate.output = candidate.baseline;
        row.difference = targetTemplate ? 'unchanged' : null;
        for (const model of modelsForTexture) {
          flag(model.row, 'manual', unreadable);
          model.candidate.skip = true;
        }
        continue;
      }
      if (!modelsForTexture.length) {
        if (candidate.output.equals(candidate.baseline)) continue;
        const reasonCode = 'uv-unverified-correspondence';
        flag(row, 'manual', reasonCode);
        markers.push(conversionMarker({ sourceRef: row.source, targetRef, ruleRevision, reasonCode }));
        candidate.output = candidate.baseline;
        row.difference = 'unchanged';
        continue;
      }
      const sourceFaces = [], targetFaces = [];
      for (const model of modelsForTexture) {
        const modelBytes = targetKeys.has(model.row.target) ? await targetReader.read(model.row.target, importLimit) : null;
        if (Buffer.isBuffer(modelBytes)) {
          model.candidate.output = modelBytes;
          model.row.difference = 'unchanged';
        }
        try {
          const { ir } = parseGeoModel(modelBytes, { geometryId: model.row.mapping.geometryId });
          if (ir.cubes.some(cube => cube.uv.kind === 'faces' && Object.values(cube.uv.faces).some(face => face.slot !== 'layer0')))
            throw new Error('ambiguous target material');
          sourceFaces.push(...modelFaces(model.ir, sourcePixels, model.row.target));
          targetFaces.push(...modelFaces(ir, targetTemplate, model.row.target));
        } catch {
          flag(row, 'manual', 'uv-target-geometry');
          model.candidate.skip = true;
          markers.push(conversionMarker({ sourceRef: row.source, targetRef: { ...targetRef, partId: model.row.mapping.geometryId }, ruleRevision, reasonCode: 'uv-target-geometry' }));
        }
      }
      const migration = migrateUv({ sourceFaces, targetFaces, sourcePixels, targetTemplate, sourceRef: row.source, targetRef, ruleRevision });
      markers.push(...migration.markers);
      if (migration.markers.length) flag(row, 'manual', 'uv-review');
      if (row.status === 'manual' || migration.pixels === targetTemplate) {
        if (!row.reasons.some(reason => reason.startsWith('uv-'))) {
          const reasonCode = 'uv-unverified-correspondence';
          flag(row, 'manual', reasonCode);
          markers.push(conversionMarker({ sourceRef: row.source, targetRef, ruleRevision, reasonCode }));
        }
        candidate.output = candidate.baseline;
        for (const model of modelsForTexture) {
          flag(model.row, 'manual', 'uv-target-template-retained');
        }
      } else {
        candidate.output = encodePng(migration.pixels.width, migration.pixels.height, migration.pixels.data);
        for (const model of modelsForTexture) flag(model.row, 'approximate', 'uv-target-geometry-retained');
      }
      row.difference = candidate.output.equals(candidate.baseline) ? 'unchanged' : 'changed';
    }
  }
}

async function writeNew(destination, bytes) {
  const handle = await fs.open(destination, 'wx');
  try {
    await handle.writeFile(bytes);
  } catch (error) {
    await handle.close();
    await fs.unlink(destination);
    throw error;
  }
  await handle.close();
}

async function previewJavaBedrockConversion(request, dependencies = {}) {
  const { sourcePath, root, target, targetVersion, resourceKeys } = request;
  if (!['bedrock', 'netease'].includes(target) || typeof targetVersion !== 'string' || !targetVersion.trim())
    throw localizedError('stage4.selectTarget');
  const snapshot = structuredClone(dependencies.snapshot ?? { id: 'builtin', ...javaRuleContributions() });
  const targetSource = target === 'netease' && dependencies.neteaseBaseline
    ? effectiveNetease(dependencies.neteaseBaseline, dependencies.baseBedrock) : dependencies.targetReader;
  const targetReader = targetSource && lockReader(targetSource);
  const engineRelease = target === 'netease' ? dependencies.neteaseBaseline?.baseBedrock?.gameVersion ??
    dependencies.baseBedrock?.ref?.gameVersion ?? targetReader?.ref?.gameVersion : targetVersion;
  const engine = dependencies.engineVersion ?? (/^\d+\.\d+(?:\.\d+){0,2}$/.test(engineRelease)
    ? [...engineRelease.split('.').map(Number), 0].slice(0, 3) : []);
  const sources = dependencies.inputs ?? (sourcePath ? [await standaloneInput(sourcePath, request)] : await projectInputs(root, request.variants));
  const inputs = sources.map(lockReader);
  const draft = draftFor(request, inputs[0].name, target === 'netease' && !engine.length ? [1, 12, 0] : engine);
  const selection = resourceKeys ? new Set(resourceKeys) : null;
  const files = new Map([['manifest.json', json(manifestFor(draft))]]);
  const sourceFiles = new Map(), targetFiles = new Map(), ruleDiagnostics = new Map();
  const targetKeys = new Set(targetReader?.keys ?? []);
  const report = { target, targetVersion, snapshotId: snapshot.id, targetCoverage: targetReader?.reason ?? null, resources: [], conflicts: [], review: [] };
  if (target === 'netease' && !engine.length && !request.draft?.minEngineVersion && !request.overrides?.minEngineVersion)
    report.review.push('netease-engine-version-unverified');
  const markers = [];
  const models = [];
  const ruleRevision = digestBytes(json([snapshot.history, snapshot.conversion.map(({ layout, ...graph }) => graph)]));
  report.ruleRevision = ruleRevision;
  const pathClaims = new Map();
  const aliasClaims = new Map();
  const geometryClaims = new Map();
  const flag = (row, status, reason) => {
    row.status = status;
    if (!row.reasons.includes(reason)) row.reasons.push(reason);
  };
  for (const reader of inputs) {
    const effective = await effectiveJava(reader);
    for (const [key, physicalKey] of effective) {
      const selected = !selection || selection.has(key);
      if (!selected && (!targetReader || !/^assets\/[^/]+\/models\/.+\.json$/.test(key))) continue;
      const bytes = await reader.read(physicalKey, importLimit);
      if (!Buffer.isBuffer(bytes) || bytes.length > importLimit) throw localizedError('stage4.resourceUnreadable', { key: physicalKey });
      const sourceRef = { projectId: reader.projectId, variantId: reader.variantId, sourceId: 'pack',
        sourceRevision: digestBytes(bytes), resourceKey: physicalKey };
      if (selected) sourceFiles.set(JSON.stringify([reader.variantId, physicalKey]), { bytes, ref: sourceRef });
      const override = Object.hasOwn(draft.mappingOverrides, key) ? draft.mappingOverrides[key] : undefined;
      const outcome = (dependencies.matchRules ?? matchRules)(snapshot, { key, sourceVersion: reader.gameVersion, target, targetVersion });
      for (const diagnostic of outcome?.diagnostics ?? []) ruleDiagnostics.set(JSON.stringify(diagnostic), diagnostic);
      const mapping = mappingFor(key, { ...outcome?.mapping, ...override });
      const row = { source: sourceRef, target: mapping?.path ?? null, status: 'direct', reasons: [], rules: outcome?.rules ?? [], difference: null };
      if (selected) report.resources.push(row);
      if (!mapping) {
        if (key === 'pack.mcmeta') {
          row.target = 'manifest.json';
          row.difference = 'changed';
        } else {
          flag(row, /\/(?:blockstates|items)\//.test(key) ? 'manual' : 'unsupported', 'unsupported-resource');
        }
        continue;
      }
      if (!safePath(mapping.path) || !/^(?:textures\/.+\.png|models\/.+\.geo\.json|pack_icon\.png)$/.test(mapping.path) ||
          mapping.kind === 'texture' && (!mapping.path.startsWith('textures/') || !identifier(mapping.textureAlias)) ||
          mapping.kind === 'model' && (!mapping.path.startsWith('models/') || !identifier(mapping.geometryId) || !mapping.geometryId.startsWith('geometry.')) ||
          mapping.kind === 'icon' && mapping.path !== 'pack_icon.png') {
        flag(row, 'manual', 'invalid-mapping');
        continue;
      }
      Object.defineProperty(draft.mappings, key, { value: { ...mapping }, enumerable: true, writable: true, configurable: true });
      row.mapping = mapping;
      const baseline = targetKeys.has(mapping.path) ? await targetReader.read(mapping.path, importLimit) : null;
      if (baseline) targetFiles.set(mapping.path, baseline);
      if (selected) for (const item of outcome?.markers ?? []) {
        const region = item?.region ?? item?.targetRef?.uvRect;
        const marker = conversionMarker({
          sourceRef: { ...item?.sourceRef, ...sourceRef },
          targetRef: { ...item?.targetRef, projectId: draft.id, variantId: targetVersion, resourceKey: mapping.path,
            sourceRevision: digestBytes(baseline ?? bytes) },
          ruleRevision, reasonCode: item?.reasonCode ?? 'rule-marker', region,
        });
        if (marker) {
          markers.push(marker);
          if (!row.reasons.includes('rule-marker')) row.reasons.push('rule-marker');
        }
        else ruleDiagnostics.set(`marker:${key}`, { resourceKey: key, field: 'markers', key: `stage4.ruleDiagnostic.${'invalidMarker'}` });
      }
      if (outcome?.decision) {
        flag(row, outcome.decision.status, outcome.decision.reason);
        if (row.status !== 'approximate') continue;
      }
      let output = bytes;
      let modelIr;
      if (mapping.kind === 'model') {
        const readAsset = (id, category, extension) => {
          const asset = effective.get(javaLocation(id, category, extension));
          return asset ? reader.read(asset, importLimit) : null;
        };
        const result = await (dependencies.convertModel ?? convertJavaModel)({ bytes, key, mapping, target, targetVersion: draft.minEngineVersion.join('.'),
          readModel: id => readAsset(id, 'models', 'json'), readTexture: id => readAsset(id, 'textures', 'png') });
        if (row.status === 'direct' || result.status !== 'direct') row.status = result.status ?? 'approximate';
        row.reasons.push(...(result.reasons ?? []), 'behavior-pack-binding');
        markers.push(...(result.markers ?? []));
        if (!result.bytes || row.status === 'manual' || row.status === 'unsupported') continue;
        output = result.bytes;
        modelIr = result.ir;
      }
      if (mapping.kind === 'texture' && effective.has(`${key}.mcmeta`)) flag(row, 'approximate', 'java-texture-animation');
      const uv = await dependencies.resolveUv?.({ key, mapping, sourceRef, bytes, targetReader, snapshot });
      if (uv) {
        const targetRef = { projectId: draft.id, variantId: targetVersion, sourceRevision: digestBytes(baseline ?? bytes), resourceKey: mapping.path };
        const migration = migrateUv({ ...uv, sourceRef, targetRef, ruleRevision });
        if (migration.markers.length) flag(row, 'manual', 'uv-review');
        markers.push(...migration.markers);
        if (uv.targetTemplate) output = migration.pixels === uv.targetTemplate ? uv.targetBytes : await uv.encode(migration.pixels);
        if (!output) continue;
      }
      row.difference = baseline ? Buffer.from(output).equals(baseline) ? 'unchanged' : 'changed' : 'added';
      const claims = [[pathClaims, mapping.path, 'path-collision']];
      if (mapping.kind === 'texture') claims.push([aliasClaims, mapping.textureAlias, 'texture-alias-collision']);
      if (mapping.kind === 'model') claims.push([geometryClaims, mapping.geometryId, 'geometry-id-collision']);
      const candidate = { row, output: Buffer.from(output), baseline, key };
      if (modelIr) models.push({ row, ir: modelIr, candidate });
      if (!selected) continue;
      for (const [index, value, reason] of claims) {
        const group = index.get(value) ?? [];
        group.push(candidate);
        index.set(value, group);
        if (group.length === 2) report.conflicts.push({ value, reason, entries: group });
      }
    }
  }
  if (targetReader && !dependencies.resolveUv) {
    await applyModelUv({ pathClaims, models, targetReader, targetKeys, targetFiles, draft, targetVersion, ruleRevision, flag, markers });
  }
  const generated = new Set(['textures/item_texture.json', 'textures/terrain_texture.json']);
  for (const [file, entries] of pathClaims) {
    let prefix = path.posix.dirname(file);
    while (prefix !== '.') {
      const claimed = pathClaims.get(prefix);
      if (claimed) report.conflicts.push({ value: prefix, reason: 'path-prefix-collision', entries: [...claimed, ...entries] });
      if (generated.has(prefix)) report.conflicts.push({ value: prefix, reason: 'path-prefix-collision', entries });
      prefix = path.posix.dirname(prefix);
    }
  }
  for (const conflict of report.conflicts) {
    for (const { row } of conflict.entries) flag(row, 'manual', conflict.reason);
    conflict.sources = conflict.entries.map(entry => entry.row.source);
    delete conflict.entries;
  }
  const atlases = { terrain: Object.create(null), item: Object.create(null) };
  const excluded = new Set(report.conflicts.flatMap(conflict => conflict.sources));
  for (const group of pathClaims.values()) {
    const { row, output, skip } = group[0];
    if (skip || excluded.has(row.source)) continue;
    files.set(row.target, Buffer.from(output));
    if (row.mapping.kind === 'texture' && /(?:^|\/)(?:block|item)s?\//.test(row.source.resourceKey)) {
      const atlas = /\/items?\//.test(row.source.resourceKey) ? atlases.item : atlases.terrain;
      atlas[row.mapping.textureAlias] = { textures: row.target.slice(0, -4) };
    }
  }
  for (const [kind, texture_data] of Object.entries(atlases)) if (Object.keys(texture_data).length) {
    files.set(`textures/${kind}_texture.json`, json({ resource_pack_name: draft.packName, texture_name: kind === 'item' ? 'atlas.items' : 'atlas.terrain', texture_data }));
  }
  if (target === 'netease' && (!targetReader || targetReader.reason)) report.review.push('netease-baseline-unavailable');
  report.ruleDiagnostics = [...ruleDiagnostics.values()];
  if (report.ruleDiagnostics.length) report.review.push('rule-diagnostics');
  const revisions = {
    target: new Map([...targetFiles].map(([key, bytes]) => [key, digestBytes(bytes)])),
    output: new Map([...files].map(([key, bytes]) => [key, digestBytes(bytes)])),
  };
  for (const marker of markers.filter(Boolean)) {
    const ref = marker.targetRef;
    if (ref.projectId !== draft.id) continue;
    ref.sourceRevision = revisions.target.get(ref.resourceKey) ?? revisions.output.get(ref.resourceKey) ?? ref.sourceRevision;
  }
  const notes = root && !sourcePath ? await core.readProjectNotes(root) : request.notes ?? request.draft?.notes;
  const merged = mergeProjectMarkers(notes, markers);
  const markerIds = new Set(markers.filter(Boolean).map(markerKey));
  const relevant = merged.markers.filter(marker => markerIds.has(markerKey(marker)));
  const planId = randomUUID();
  const sourceDirectory = sources[0].sourceDirectory;
  plans.set(planId, { root: sourcePath ? null : root, sourceDirectory, draft, report, markers: relevant, files, sourceFiles, targetFiles, revisions });
  if (plans.size > 8) plans.delete(plans.keys().next().value);
  return structuredClone({ planId, draft, report, markers: relevant });
}

function resolveJavaBedrockPreviewResource({ draftId, resourceKey, side, variantId, sourceRevision }) {
  const plan = [...plans.values()].reverse().find(entry => entry.draft.id === draftId &&
    (sourceRevision === undefined || entry.report.targetVersion === variantId &&
      (side ? entry.revisions[side]?.get(resourceKey) === sourceRevision :
        [entry.revisions.target, entry.revisions.output].some(index => index.get(resourceKey) === sourceRevision))));
  if (!plan) return null;
  if (side === 'source') {
    const choices = [...plan.sourceFiles.values()].filter(({ ref }) =>
      ref.resourceKey === resourceKey && (variantId === undefined || variantId === ref.variantId));
    if (choices.length !== 1) return null;
    const [{ bytes, ref }] = choices;
    return { resourceKey, side, ref: { ...ref }, bytes: Uint8Array.from(bytes) };
  }
  const origin = side ?? (sourceRevision !== undefined && plan.revisions.target.get(resourceKey) === sourceRevision
    ? 'target' : plan.files.has(resourceKey) ? 'output' : 'target');
  const bytes = origin === 'output' ? plan.files.get(resourceKey) : origin === 'target' ? plan.targetFiles.get(resourceKey) : null;
  return bytes && (sourceRevision === undefined || plan.revisions[origin]?.get(resourceKey) === sourceRevision)
    ? { resourceKey, side: origin, bytes: Uint8Array.from(bytes) } : null;
}

async function validateExportDestination(destination, root, sourceDirectory) {
  for (const directory of [root, sourceDirectory].filter(Boolean)) {
    const actualRoot = await fs.realpath(directory);
    const parent = await fs.realpath(path.dirname(destination));
    const relative = path.relative(actualRoot, parent);
    if (!(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ||
          directory === root && relative === await core.resolveDir(actualRoot, 'output'))) throw localizedError('stage4.invalidExportDirectory');
  }
}

async function exportJavaBedrockConversion({ planId, destination, confirmed }) {
  const plan = plans.get(planId);
  if (!plan) throw localizedError('stage4.previewRequired');
  await validateExportDestination(destination, plan.root, plan.sourceDirectory);
  if (confirmed !== true && (plan.report.review.length || plan.report.resources.some(row => row.status !== 'direct' || row.reasons.length)))
    throw localizedError('stage4.confirmExport');
  const zip = new Zip();
  for (const [key, bytes] of plan.files) zip.addFile(key, bytes);
  const bytes = await zip.toBufferPromise();
  const reportPath = `${destination}.report.json`;
  let reportWritten = false;
  await writeNew(destination, bytes);
  try {
    await writeNew(reportPath, portableJson({ draft: plan.draft, ...plan.report, markers: plan.markers }));
    reportWritten = true;
    if (plan.root) await core.saveProjectNotes(plan.root, current => mergeProjectMarkers(current, plan.markers));
  } catch (error) {
    await fs.unlink(destination);
    if (reportWritten) await fs.unlink(reportPath);
    throw error;
  }
  return { destination, reportPath, draft: plan.draft, report: plan.report };
}

async function exportJavaBedrockReport(planId, destination) {
  const plan = plans.get(planId);
  if (!plan) throw localizedError('stage4.previewRequired');
  await validateExportDestination(destination, plan.root, plan.sourceDirectory);
  await writeNew(destination, portableJson({ draft: plan.draft, ...plan.report, markers: plan.markers }));
}

function uvRect(uv) {
  if (!Array.isArray(uv) || uv.length !== 4 || !uv.every(Number.isInteger) || uv[0] === uv[2] || uv[1] === uv[3]) return null;
  return { x: Math.min(uv[0], uv[2]), y: Math.min(uv[1], uv[3]), width: Math.abs(uv[2] - uv[0]), height: Math.abs(uv[3] - uv[1]) };
}

function migrateUv({ sourceFaces, targetFaces, sourcePixels, targetTemplate, sourceRef, targetRef, ruleRevision }) {
  const markers = [];
  const copies = [];
  const faceIdentity = face => JSON.stringify([face.partId, face.faceId]);
  function groupFaces(faces) {
    const groups = new Map();
    for (const face of faces) {
      const key = faceIdentity(face);
      const group = groups.get(key) ?? [];
      group.push(face);
      groups.set(key, group);
    }
    return groups;
  }
  const sourceGroups = groupFaces(sourceFaces), targetGroups = groupFaces(targetFaces);
  for (const target of targetFaces) {
    const region = uvRect(target.uv);
    const identity = faceIdentity(target);
    const candidates = sourceGroups.get(identity) ?? [];
    const source = candidates[0];
    const area = uvRect(source?.uv);
    const reasonCode = !candidates.length ? 'uv-new-face' : candidates.length !== 1 ||
      targetGroups.get(identity).length !== 1 ? 'uv-ambiguous-face'
      : source.mirror || target.mirror || source.orientation == null || source.orientation !== target.orientation ? 'uv-orientation'
        : !area || !region || area.width !== region.width || area.height !== region.height ||
          (source.rotation ?? 0) !== (target.rotation ?? 0) ||
          source.uv.some((value, index) => value - source.uv[index % 2] !== target.uv[index] - target.uv[index % 2]) ||
          area.x < 0 || area.y < 0 || region.x < 0 || region.y < 0 ||
          area.x + area.width > sourcePixels.width || area.y + area.height > sourcePixels.height ||
          region.x + region.width > targetTemplate.width || region.y + region.height > targetTemplate.height ? 'uv-layout' : null;
    if (reasonCode) {
      markers.push(conversionMarker({
        sourceRef: { ...sourceRef, partId: source?.locatePartId ?? source?.partId, boneId: source?.boneId,
          faceId: source?.faceId, ...(area && { uvRect: area }) },
        targetRef: { ...targetRef, partId: target.locatePartId ?? target.partId, boneId: target.boneId, faceId: target.faceId },
        region, reasonCode, ruleRevision,
      }));
    } else {
      const conflict = copies.some(copy => {
        const prior = copy.region;
        const intersect = region.x < prior.x + prior.width && prior.x < region.x + region.width &&
          region.y < prior.y + prior.height && prior.y < region.y + region.height;
        return intersect && (area.x - region.x !== copy.area.x - prior.x || area.y - region.y !== copy.area.y - prior.y);
      });
      if (conflict) markers.push(conversionMarker({ sourceRef,
        targetRef: { ...targetRef, partId: target.locatePartId ?? target.partId, boneId: target.boneId, faceId: target.faceId },
        region, reasonCode: 'uv-overlapping-samples', ruleRevision }));
      copies.push({ area, region });
    }
  }
  if (markers.length || !copies.length) return { pixels: targetTemplate, markers: markers.filter(Boolean), sourcePixels };
  const pixels = { ...targetTemplate, data: new Uint8Array(targetTemplate.data) };
  for (const { area, region } of copies) {
    for (let row = 0; row < area.height; row++) {
      const start = ((area.y + row) * sourcePixels.width + area.x) * 4;
      pixels.data.set(sourcePixels.data.subarray(start, start + area.width * 4), ((region.y + row) * pixels.width + region.x) * 4);
    }
  }
  return { pixels, markers, sourcePixels };
}

module.exports = { previewJavaBedrockConversion, exportJavaBedrockConversion, exportJavaBedrockReport, resolveJavaBedrockPreviewResource, migrateUv, localSourceId, portableJson, writeNew, validateExportDestination };

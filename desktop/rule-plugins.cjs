const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {javaRuleContributions} = require('./version-rules.cjs');

const kinds = ['history', 'conversion', 'search'];
const builtinId = 'builtin-java';
const manifestFile = 'manifest.json';
const stateFile = 'enabled.json';
const schema = require('./schemas/rule-plugin.schema.json');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const owns = (value, key) => value != null && Object.hasOwn(value, key);

class RuleError extends Error {
  constructor(field, message) {
    super(message);
    this.field = field;
  }
}

function ruleDiagnostic(error, rootUnavailable = false) {
  const key = rootUnavailable ? 'rootUnavailable' : error.message === 'Graph contains a cycle' ? 'cycle' : 'invalidData';
  return {field: error.field ?? '$', key: `stage4.ruleDiagnostic.${key}`};
}

function requireField(condition, field, message) {
  if (!condition) throw new RuleError(field, message);
}

function validate(value, definition, field = '$') {
  if (definition.$ref) return validate(value, schema.$defs[definition.$ref.split('/').at(-1)], field);
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (definition.type) requireField(type === definition.type ||
    definition.type === 'integer' && Number.isSafeInteger(value), field, `Expected ${definition.type}`);
  if (owns(definition, 'const')) requireField(value === definition.const, field, `Expected ${definition.const}`);
  if (definition.enum) requireField(definition.enum.includes(value), field, 'Unsupported value');
  if (definition.pattern) requireField(new RegExp(definition.pattern).test(value), field, 'Invalid format');
  if (definition.minLength) requireField(value.length >= definition.minLength, field, 'String is empty');
  if (definition.minItems) requireField(value.length >= definition.minItems, field, 'Array is empty');
  if (definition.anyOf) requireField(definition.anyOf.some(option =>
    option.required.every(key => owns(value, key))), field, 'Missing familyId or resourceKey');
  for (const key of definition.required ?? []) {
    requireField(owns(value, key), `${field}.${key}`, 'Required field');
  }
  for (const [key, property] of Object.entries(definition.properties ?? {})) {
    if (owns(value, key)) validate(value[key], property, `${field}.${key}`);
  }
  if (definition.items) value.forEach((entry, index) => validate(entry, definition.items, `${field}[${index}]`));
}

const operations = {
  matchResource: {params: {pattern: 'string'}, run: (state, params) => {
    const resource = state.resourceKey;
    return typeof resource === 'string' && (params.pattern.endsWith('*')
      ? resource.startsWith(params.pattern.slice(0, -1)) : resource === params.pattern);
  }},
  condition: {params: {field: 'string', equals: 'value'}, run: (state, params) =>
    owns(state, params.field) && isDeepStrictEqual(state[params.field], params.equals)},
  mapPath: {params: {mapping: 'object'}, run: (state, {mapping}) => applyMapping(state, 'resourceKey', mapping)},
  mapSlot: {params: {mapping: 'object'}, run: (state, {mapping}) => applyMapping(state, 'slotId', mapping)},
  expandRelation: {params: {relation: 'string'}, run: (state, {relation}) => {
    const related = owns(state.relations, relation) ? state.relations[relation] : undefined;
    state.related = Array.isArray(related) ? related : [];
  }},
  createMarker: {params: {marker: 'object'}, run: (state, {marker}) => {
    state.markers = [...(Array.isArray(state.markers) ? state.markers : []), marker];
  }},
  return: {params: {}}
};

function applyMapping(state, field, mapping) {
  const key = state[field];
  if (typeof key !== 'string' || !owns(mapping, key)) return false;
  state[field] = mapping[key];
  return true;
}

function compileGraph(graph, field = '$', forPublication = false) {
  validate(graph, schema.$defs.graph, field);
  const nodes = new Map();
  const outgoing = new Map();
  graph.nodes.forEach((node, index) => {
    const at = `${field}.nodes[${index}]`;
    requireField(!nodes.has(node.id), `${at}.id`, 'Duplicate node ID');
    nodes.set(node.id, {node, field: at});
    outgoing.set(node.id, []);
    if (!owns(operations, node.op)) return;
    for (const [key, type] of Object.entries(operations[node.op].params)) {
      const param = `${at}.params.${key}`;
      requireField(owns(node.params, key), param, 'Required parameter');
      if (type !== 'value') validate(node.params[key], {type, minLength: type === 'string' ? 1 : 0}, param);
    }
    if (node.op === 'mapPath' || node.op === 'mapSlot') {
      for (const [key, value] of Object.entries(node.params.mapping)) {
        validate(value, {$ref: '#/$defs/nonEmpty'}, `${at}.params.mapping.${key}`);
      }
    }
  });
  requireField(nodes.has(graph.entryNodeId), `${field}.entryNodeId`, 'Unknown entry node');
  graph.edges.forEach((edge, index) => {
    const at = `${field}.edges[${index}]`;
    requireField(nodes.has(edge.fromNode), `${at}.fromNode`, 'Unknown source node');
    requireField(nodes.has(edge.toNode), `${at}.toNode`, 'Unknown target node');
    const edges = outgoing.get(edge.fromNode);
    requireField(!edges.some(other => other.fromPort === edge.fromPort && other.order === edge.order),
      `${at}.order`, 'Duplicate edge order on this output port');
    edges.push(edge);
  });
  const incomingCounts = new Map(graph.nodes.map(node => [node.id, 0]));
  for (const edge of graph.edges) incomingCounts.set(edge.toNode, incomingCounts.get(edge.toNode) + 1);
  const ready = graph.nodes.filter(node => incomingCounts.get(node.id) === 0).map(node => node.id);
  for (let index = 0; index < ready.length; index++) {
    for (const edge of outgoing.get(ready[index])) {
      const remaining = incomingCounts.get(edge.toNode) - 1;
      incomingCounts.set(edge.toNode, remaining);
      if (remaining === 0) ready.push(edge.toNode);
    }
  }
  requireField(ready.length === nodes.size, `${field}.edges`, 'Graph contains a cycle');
  for (const edges of outgoing.values()) edges.sort((left, right) => left.order - right.order);
  if (forPublication) {
    const reachable = new Set([graph.entryNodeId]);
    for (const nodeId of reachable) {
      const {node, field: nodeField} = nodes.get(nodeId);
      requireField(owns(operations, node.op), `${nodeField}.op`, `Unsupported operation: ${node.op}`);
      for (const edge of outgoing.get(nodeId)) reachable.add(edge.toNode);
    }
  }
  return {nodes, outgoing};
}

function evaluateRuleGraph(graph, input = {}) {
  const evaluation = {matched: false, result: null, trace: [], diagnostics: []};
  try {
    const {nodes, outgoing} = compileGraph(graph);
    requireField(isRecord(input), '$input', 'Expected object');
    if (!Object.entries(graph.scope).every(([key, value]) =>
      owns(input, key) && isDeepStrictEqual(input[key], value))) return evaluation;
    const state = structuredClone(input);
    let nodeId = graph.entryNodeId;
    while (nodeId !== undefined) {
      const {node, field} = nodes.get(nodeId);
      evaluation.trace.push(node.id);
      requireField(owns(operations, node.op), `${field}.op`, `Unsupported operation: ${node.op}`);
      if (node.op === 'return') {
        evaluation.matched = true;
        evaluation.result = structuredClone(owns(node.params, 'value') ? node.params.value : state);
        return evaluation;
      }
      const outcome = operations[node.op].run(state, node.params);
      const ports = outcome === undefined ? ['next'] : outcome ? ['true', 'next'] : ['false'];
      nodeId = outgoing.get(nodeId).find(edge => ports.includes(edge.fromPort))?.toNode;
    }
  } catch (error) {
    evaluation.diagnostics.push(ruleDiagnostic(error));
  }
  return evaluation;
}

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function parseJson(text) {
  return JSON.parse(text.replace(/^\uFEFF/, ''));
}

function readJson(file) {
  const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(fs.readFileSync(file));
  return {text, document: parseJson(text)};
}

function atomicWrite(file, text) {
  const temporary = path.join(path.dirname(file), `.rule-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, text, {flag: 'wx'});
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}

function pluginFile(root, pluginId, file) {
  validate(pluginId, schema.$defs.pluginId, '$.id');
  validate(file, {type: 'string', minLength: 1}, '$.file');
  const parts = file.split('/');
  requireField(parts.every(part => !/^(?:\.{1,2}|con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)
    && !/[\\:<>"|?*\x00-\x1f]|[. ]$/.test(part) && part.length > 0) && file.endsWith('.json'),
  '$.file', 'Expected a relative JSON path within the plugin');
  requireField(!fs.lstatSync(root).isSymbolicLink(), '$.file', 'Symbolic links are unsupported');
  let resolved = root;
  for (const part of [pluginId, ...parts]) {
    resolved = path.join(resolved, part);
    requireField(!fs.lstatSync(resolved).isSymbolicLink(), '$.file', 'Symbolic links are unsupported');
  }
  requireField(fs.statSync(resolved).isFile(), '$.file', 'Expected a JSON file');
  return resolved;
}

function editJson(text, changes) {
  for (const {path: segments, value} of changes) {
    requireField(Array.isArray(segments) && segments.length > 0 && segments.every(segment =>
      typeof segment === 'string' || Number.isSafeInteger(segment) && segment >= 0), '$.path', 'Expected a field path');
    const replacement = JSON.stringify(value);
    requireField(replacement !== undefined, '$.value', 'Expected a JSON value');
    const tokens = /\uFEFF|[ \t\r\n]+|"(?:\\.|[^"\\])*"|[{}\[\],:]|[^{}\[\],:" \t\r\n]+/gy;
    const next = () => {
      let match;
      do { match = tokens.exec(text); } while (match && /^[\uFEFF \t\r\n]/.test(match[0]));
      return match;
    };
    function visit(token, depth) {
      const array = token[0] === '[';
      const object = token[0] === '{';
      let found;
      if (array || object) {
        const endToken = array ? ']' : '}';
        let child = next();
        let index = 0;
        while (child[0] !== endToken) {
          const key = array ? index : JSON.parse(child[0]);
          if (object) {
            next();
            child = next();
          }
          const nested = visit(child, depth >= 0 && segments[depth] === key ? depth + 1 : -1);
          if (nested) found = nested;
          index++;
          child = next();
          if (child[0] === ',') child = next();
        }
        if (depth === segments.length - 1 && !found &&
          (object && typeof segments[depth] === 'string' || array && segments[depth] === index)) {
          const prefix = `${index ? ',' : ''}${object ? `${JSON.stringify(segments[depth])}:` : ''}`;
          found = {start: child.index, end: child.index, replacement: prefix + replacement};
        }
      }
      return depth === segments.length ? {start: token.index, end: tokens.lastIndex, replacement} : found;
    }
    const patch = visit(next(), 0);
    requireField(patch, '$.path', 'Unknown field path');
    text = text.slice(0, patch.start) + patch.replacement + text.slice(patch.end);
  }
  return text;
}

function createRulePluginHost(userData) {
  const root = path.join(userData, 'plugins');
  const statePath = path.join(root, stateFile);
  const builtin = {schemaVersion: 1, id: builtinId, name: 'Minecraft Java', version: '1',
    contributes: {history: ['history.json'], conversion: ['conversion.json'], search: []}, enabled: true, builtin: true};
  const builtinEntries = javaRuleContributions();
  let plugins = [builtin];

  function snapshotFrom(contributions) {
    const result = {id: randomUUID(), history: [], conversion: [], search: []};
    for (const {manifest, entries} of contributions) {
      for (const kind of kinds) {
        result[kind].push(...entries[kind].map(entry => ({
          ...entry, pluginId: manifest.id, pluginVersion: manifest.version
        })));
      }
    }
    for (const kind of ['conversion', 'search']) {
      result[kind].sort((left, right) => right.priority - left.priority);
    }
    return freeze(result);
  }

  const builtinContribution = {manifest: builtin, entries: builtinEntries};
  let active = snapshotFrom([builtinContribution]);
  let activePluginCount = 0;

  function open(pluginId, file) {
    if (pluginId === builtinId) {
      const document = file === manifestFile
        ? Object.fromEntries(Object.entries(builtin).filter(([key]) => !['enabled', 'builtin'].includes(key)))
        : builtinEntries[kinds.find(kind => builtin.contributes[kind].includes(file))];
      requireField(document !== undefined, '$.file', 'Unknown built-in contribution');
      return {text: `${JSON.stringify(document, null, 2)}\n`, document: structuredClone(document)};
    }
    return readJson(pluginFile(root, pluginId, file));
  }

  function inventory() {
    try {
      requireField(!fs.lstatSync(root).isSymbolicLink(), '$.plugins', 'Symbolic links are unsupported');
      return fs.readdirSync(root, {withFileTypes: true}).filter(entry => entry.isDirectory() || entry.isSymbolicLink());
    } catch (error) {
      if (error.code === 'ENOENT' && activePluginCount === 0) return [];
      throw error;
    }
  }

  function enabledState() {
    try {
      requireField(fs.lstatSync(statePath).isFile(), '$', 'Expected a regular state file');
      const {document} = readJson(statePath);
      requireField(isRecord(document), '$', 'Expected object');
      for (const [pluginId, enabled] of Object.entries(document)) {
        validate(pluginId, schema.$defs.pluginId, `$.${pluginId}`);
        validate(enabled, {type: 'boolean'}, `$.${pluginId}`);
      }
      return document;
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  function failed(pluginId, file, error) {
    return {pluginId, file, ...ruleDiagnostic(error, error.code === 'ENOENT' && file === 'plugins'), message: error.message};
  }

  function collect(override) {
    const errors = [];
    let applied = false;
    const candidates = [builtinContribution];
    const listed = [builtin];
    const seenIds = Object.fromEntries(kinds.map(kind => [kind, new Set(builtinEntries[kind].map(entry => entry.id))]));
    let dirs;
    try {
      dirs = inventory();
    } catch (error) {
      return {errors: [failed(null, 'plugins', error)]};
    }
    let state;
    try {
      state = override?.state ?? enabledState();
    } catch (error) {
      return {errors: [failed(null, stateFile, error)]};
    }
    for (const {name: pluginId} of dirs.sort((left, right) => left.name.localeCompare(right.name, 'en'))) {
      let file = manifestFile;
      const enabled = !owns(state, pluginId) || state[pluginId];
      const read = () => {
        if (override?.pluginId !== pluginId || override.file !== file) return open(pluginId, file).document;
        applied = true;
        return override.document;
      };
      let manifest;
      try {
        requireField(pluginId.toLowerCase() !== builtinId, '$.id', 'Reserved plugin ID');
        manifest = read();
        validate(manifest, schema, '$');
        requireField(manifest.id === pluginId, '$.id', 'Plugin ID must match the directory name');
        listed.push({...manifest, enabled, builtin: false});
        if (!enabled && override?.pluginId !== pluginId) continue;
        const entries = {history: [], conversion: [], search: []};
        const files = new Set([manifestFile]);
        for (const kind of kinds) {
          for (const [index, contributionFile] of manifest.contributes[kind].entries()) {
            file = manifestFile;
            const reference = `$.contributes.${kind}[${index}]`;
            const canonical = contributionFile.toLowerCase();
            requireField(!files.has(canonical), reference, 'Duplicate contribution file');
            files.add(canonical);
            try {
              pluginFile(root, pluginId, contributionFile);
            } catch (error) {
              throw new RuleError(reference, `${contributionFile}: ${error.message}`);
            }
            file = contributionFile;
            const document = read();
            validate(document, {type: 'array'});
            document.forEach((entry, index) => {
              const field = `$[${index}]`;
              if (kind === 'history') validate(entry, schema.$defs.history, field);
              else {
                compileGraph(entry, field, enabled);
                requireField(entry.kind === kind, `${field}.kind`, `Expected ${kind}`);
              }
              requireField(!entries[kind].some(other => other.id === entry.id) &&
                (!enabled || !seenIds[kind].has(entry.id)), `${field}.id`, 'Duplicate rule ID');
              entries[kind].push(entry);
            });
          }
        }
        if (enabled) {
          for (const kind of kinds) entries[kind].forEach(entry => seenIds[kind].add(entry.id));
          candidates.push({manifest, entries});
        }
      } catch (error) {
        const issue = failed(pluginId, file, error);
        if (!manifest || !listed.some(entry => entry.id === pluginId)) {
          listed.push({id: pluginId, enabled, builtin: false, error: issue});
        }
        if (enabled || override?.pluginId === pluginId) errors.push(issue);
      }
    }
    return {candidates, listed, errors, applied};
  }

  function publish({candidates, listed, errors}) {
    if (listed) plugins = listed;
    if (!errors.length) {
      active = snapshotFrom(candidates);
      activePluginCount = candidates.length - 1;
    }
    return {ok: errors.length === 0, errors, snapshot: active};
  }

  function reload() {
    return publish(collect());
  }

  function read(pluginId, file = manifestFile) {
    return {file, ...open(pluginId, file)};
  }

  function edit(pluginId, file, changes = [], expectedRaw) {
    try {
      requireField(pluginId !== builtinId, '$.id', 'Built-in plugin is read-only');
      requireField(inventory().some(entry => entry.name === pluginId), '$.id', 'Unknown plugin');
      requireField(Array.isArray(changes), '$.changes', 'Expected an array');
      const original = open(pluginId, file);
      requireField(expectedRaw === undefined || expectedRaw === original.text, '$.file', 'File changed before editing');
      const text = editJson(original.text, changes);
      const candidate = collect({pluginId, file, document: parseJson(text)});
      if (candidate.errors.length) return {ok: false, errors: candidate.errors, snapshot: active};
      const manifest = candidate.listed.find(entry => entry.id === pluginId);
      requireField(candidate.applied && manifest && (file === manifestFile || kinds.some(kind => manifest.contributes[kind].includes(file))),
        '$.file', 'File is outside the manifest contributions');
      if (text !== original.text) {
        const target = pluginFile(root, pluginId, file);
        requireField(readJson(target).text === original.text, '$.file', 'File changed during editing');
        atomicWrite(target, text);
      }
      return publish(candidate);
    } catch (error) {
      return {ok: false, errors: [failed(pluginId, file, error)], snapshot: active};
    }
  }

  function setEnabled(pluginId, enabled) {
    try {
      validate(pluginId, schema.$defs.pluginId, '$.id');
      validate(enabled, {type: 'boolean'}, '$.enabled');
      requireField(pluginId !== builtinId && inventory().some(entry => entry.name === pluginId),
        '$.id', 'Unknown or read-only plugin');
      const state = {...enabledState(), [pluginId]: enabled};
      const candidate = collect({state});
      if (candidate.errors.length) return {ok: false, errors: candidate.errors, snapshot: active};
      atomicWrite(statePath, `${JSON.stringify(state, null, 2)}\n`);
      return publish(candidate);
    } catch (error) {
      return {ok: false, errors: [failed(pluginId, stateFile, error)], snapshot: active};
    }
  }

  function trial(pluginId, kind, ruleId, input, draft) {
    if (kind !== 'conversion' && kind !== 'search') {
      return {matched: false, result: null, trace: [], diagnostics: [ruleDiagnostic(new RuleError('$.kind', 'Unsupported rule kind'))]};
    }
    try {
      let graph = draft ?? active[kind].find(entry => entry.pluginId === pluginId && entry.id === ruleId);
      if (!graph) {
        const {document} = open(pluginId, manifestFile);
        validate(document, schema);
        for (const file of document.contributes[kind]) {
          const contribution = open(pluginId, file).document;
          validate(contribution, {type: 'array'});
          graph = contribution.find(entry => entry?.id === ruleId);
          if (graph) break;
        }
      }
      requireField(graph && graph.id === ruleId, '$.id', 'Unknown rule');
      requireField(graph.kind === kind, '$.kind', `Expected ${kind}`);
      return evaluateRuleGraph(graph, input);
    } catch (error) {
      return {matched: false, result: null, trace: [], diagnostics: [ruleDiagnostic(error)]};
    }
  }

  reload();
  return {reload, list: () => structuredClone(plugins), read, edit, setEnabled, trial, snapshot: () => active};
}

module.exports = {createRulePluginHost, evaluateRuleGraph};

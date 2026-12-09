const { parseObject } = require('./ir.cjs');
const { location, parseJavaModel } = require('./java-model.cjs');

function matches(condition, state, partial = false) {
  return Object.entries(condition ?? {}).every(([key, value]) => {
    if (key === 'OR') return value.some(branch => matches(branch, state, partial));
    if (key === 'AND') return value.every(branch => matches(branch, state, partial));
    if (!Object.hasOwn(state, key)) return partial;
    const text = String(value);
    const negative = text.startsWith('!');
    return text.slice(negative ? 1 : 0).split('|').includes(String(state[key])) !== negative;
  });
}

function previewState(branches) {
  const conditions = branches.filter(branch => branch.kind === 'multipart' && branch.when).map(branch => branch.when);
  if (!conditions.length) return undefined;
  const domains = new Map();
  function collect(condition) {
    for (const [key, value] of Object.entries(condition)) {
      if (key === 'OR' || key === 'AND') {
        value.forEach(collect);
        continue;
      }
      if (!domains.has(key)) domains.set(key, { allowed: new Set(), excluded: new Set() });
      const text = String(value);
      const domain = domains.get(key);
      const negative = text.startsWith('!');
      for (const option of text.slice(negative ? 1 : 0).split('|')) {
        (negative ? domain.excluded : domain.allowed).add(option);
      }
    }
  }
  conditions.forEach(collect);
  const properties = [...domains].map(([key, { allowed, excluded }]) => {
    const values = new Set([...allowed, ...excluded]);
    if ([...values].every(value => value === 'true' || value === 'false')) {
      if (!allowed.size) return [key, ['false', 'true']];
      values.add('false').add('true');
    } else if (excluded.size) values.add('');
    return [key, values];
  });
  const state = Object.create(null);
  function find(index, candidates) {
    if (index === properties.length) return candidates.some(condition => matches(condition, state));
    const [key, values] = properties[index];
    for (const value of values) {
      state[key] = value;
      const remaining = candidates.filter(condition => matches(condition, state, true));
      if (remaining.length && find(index + 1, remaining)) return true;
    }
    delete state[key];
    return false;
  }
  return find(0, conditions) ? state : undefined;
}

async function parseBlockstates(input, { state, defaultMultipartState = false, resolveModel, ...options } = {}) {
  const raw = parseObject(input);
  const branches = [];
  const diagnostics = [];
  for (const [selector, apply] of Object.entries(raw.variants ?? {})) {
    const when = Object.fromEntries(selector ? selector.split(',').map(pair => pair.split('=')) : []);
    branches.push({ kind: 'variant', selector, when, apply });
  }
  for (const { when, apply } of raw.multipart ?? []) branches.push({ kind: 'multipart', when, apply });
  if (defaultMultipartState && state === undefined) state = previewState(branches);
  const resolved = new Map();
  for (const branch of branches) {
    branch.matches = state === undefined || matches(branch.when, state);
    const alternatives = Array.isArray(branch.apply) ? branch.apply : [branch.apply];
    branch.models = [];
    for (const alternative of alternatives) {
      const ref = location(alternative.model);
      if (!resolved.has(ref)) {
        const source = await resolveModel?.(ref);
        let model;
        if (source == null) diagnostics.push({ code: 'missingModel', vars: { ref } });
        else {
          try {
            model = await parseJavaModel(source, { ...options, resolveParent: options.resolveParent ?? resolveModel, reference: ref });
            diagnostics.push(...model.diagnostics);
          } catch (error) {
            if (!error.code) throw error;
            diagnostics.push({ code: error.code, vars: { ...error.vars, ref } });
          }
        }
        resolved.set(ref, model);
      }
      branch.models.push({
        ref, x: alternative.x ?? 0, y: alternative.y ?? 0, uvlock: alternative.uvlock ?? false,
        weight: alternative.weight ?? 1, model: resolved.get(ref)?.ir ?? null,
      });
    }
    delete branch.apply;
  }
  return { branches, diagnostics, state };
}

module.exports = { parseBlockstates };

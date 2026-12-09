const refFields = ['projectId', 'variantId', 'sourceRevision', 'resourceKey'];
const detailFields = ['sourceId', 'partId', 'boneId', 'faceId', 'slotId', 'layerId', 'frameId'];

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function rect(value) {
  if (!value) return null;
  const { x, y, width, height } = value;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function normalizeResourceRef(value) {
  if (!value || typeof value !== 'object') return null;
  const projectId = text(value.projectId);
  if (!projectId) return null;
  const uvRect = rect(value.uvRect);
  if (Object.hasOwn(value, 'uvRect') && !uvRect) return null;
  const ref = { projectId };
  if (value.scope === 'family') {
    const familyId = text(value.familyId);
    return familyId ? { ...ref, scope: 'family', familyId } : null;
  }
  for (const field of refFields.slice(1)) {
    ref[field] = text(value[field]);
    if (!ref[field]) return null;
  }
  for (const field of detailFields) {
    const detail = text(value[field]);
    if (detail) ref[field] = detail;
  }
  if (uvRect) ref.uvRect = uvRect;
  if (value.missing === true) ref.missing = true;
  return ref;
}

function refKey(ref, canonical = true) {
  const { missing, sourceId, ...identity } = ref;
  if (sourceId && (!canonical || sourceId !== 'pack')) identity.sourceId = sourceId;
  return identity;
}

function items(value) {
  return Array.isArray(value) ? value : [];
}

function timestamp(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function normalizeNote(value) {
  const id = text(value?.id);
  if (!id || typeof value.body !== 'string') return null;
  const targets = new Map();
  for (const valueRef of items(value.targets)) {
    const target = normalizeResourceRef(valueRef);
    if (target) targets.set(JSON.stringify(refKey(target)), target);
  }
  const createdAt = timestamp(value.createdAt) ?? timestamp(value.updatedAt);
  const updatedAt = timestamp(value.updatedAt) ?? createdAt;
  if (!createdAt) return null;
  return { id, body: value.body, targets: [...targets.values()], createdAt, updatedAt };
}

function normalizeMarker(value) {
  const id = text(value?.id);
  const reasonCode = text(value?.reasonCode);
  const sourceRef = normalizeResourceRef(value?.sourceRef);
  const targetRef = normalizeResourceRef(value?.targetRef);
  const ruleRevision = text(value?.ruleRevision);
  const region = rect(value?.region);
  if (!id || !reasonCode || !sourceRef || !targetRef || !ruleRevision || (value.region != null && !region)) return null;
  const marker = { id, reasonCode, sourceRef, targetRef, region, ruleRevision, status: text(value.status) ?? 'open' };
  const noteId = text(value.noteId);
  if (noteId) marker.noteId = noteId;
  for (const field of ['originalSourceRef', 'originalTargetRef']) {
    const original = normalizeResourceRef(value[field]);
    if (original) marker[field] = refKey(original, false);
  }
  return marker;
}

function markerKey(marker) {
  return JSON.stringify([
    marker.reasonCode,
    refKey(marker.originalSourceRef ?? marker.sourceRef),
    refKey(marker.originalTargetRef ?? marker.targetRef),
    marker.region,
    marker.ruleRevision,
  ]);
}

function mergeMarkerRef(existing, marker, side, originalField) {
  const sameRef = JSON.stringify(refKey(existing[side])) === JSON.stringify(refKey(marker[side]));
  const missing = sameRef && (existing[side].missing || marker[side].missing);
  if (!existing[originalField] && marker[originalField]) {
    existing[originalField] = marker[originalField];
    existing[side] = { ...marker[side] };
  }
  if (missing) existing[side].missing = true;
}

function normalizeProjectNotes(value) {
  const notes = new Map();
  for (const row of items(value?.notes)) {
    const note = normalizeNote(row);
    if (note && (!notes.has(note.id) || note.updatedAt > notes.get(note.id).updatedAt)) notes.set(note.id, note);
  }
  const identities = new Map();
  for (const row of items(value?.markers)) {
    const marker = normalizeMarker(row);
    if (!marker) continue;
    const key = markerKey(marker);
    const existing = identities.get(key);
    if (existing) {
      if (existing.status === 'open') existing.status = marker.status;
      if (!existing.noteId && marker.noteId) existing.noteId = marker.noteId;
      mergeMarkerRef(existing, marker, 'sourceRef', 'originalSourceRef');
      mergeMarkerRef(existing, marker, 'targetRef', 'originalTargetRef');
      continue;
    }
    identities.set(key, marker);
  }
  const markers = [...identities.values()];
  const reserved = new Set(markers.map(marker => marker.id));
  const used = new Set();
  for (const marker of markers) {
    const id = marker.id;
    if (used.has(id)) {
      let suffix = 2;
      while (reserved.has(`${id}-${suffix}`) || used.has(`${id}-${suffix}`)) suffix++;
      marker.id = `${id}-${suffix}`;
    }
    used.add(marker.id);
  }
  return { notes: [...notes.values()], markers };
}

function mergeProjectMarkers(data, markers) {
  const current = normalizeProjectNotes(data);
  const existingKeys = new Set(current.markers.map(markerKey));
  const fresh = [];
  for (const row of items(markers)) {
    const marker = normalizeMarker(row);
    if (marker && !existingKeys.has(markerKey(marker))) fresh.push(marker);
  }
  return normalizeProjectNotes({ notes: current.notes, markers: [...current.markers, ...fresh] });
}

function sourceKey({ sourceId, sourceRevision }) {
  return JSON.stringify([sourceId, sourceRevision]);
}

function visitProjectRefs(data, visit) {
  for (const note of data.notes) note.targets.forEach(visit);
  for (const marker of data.markers) {
    visit(marker.sourceRef);
    visit(marker.targetRef);
  }
}

function collectProjectSourceRevisions(data, sourceIds) {
  const removed = new Set(sourceIds);
  const revisions = new Map();
  visitProjectRefs(normalizeProjectNotes(data), ref => {
    if (ref.sourceId && removed.has(ref.sourceId)) {
      revisions.set(sourceKey(ref), { sourceId: ref.sourceId, sourceRevision: ref.sourceRevision });
    }
  });
  return [...revisions.values()];
}

function markProjectSourcesMissing(data, sourceRevisions) {
  const removed = new Set(items(sourceRevisions).filter(entry => text(entry?.sourceId) && text(entry?.sourceRevision)).map(sourceKey));
  const current = normalizeProjectNotes(data);
  visitProjectRefs(current, ref => {
    if (ref.sourceId && removed.has(sourceKey(ref))) ref.missing = true;
  });
  return current;
}

function rebindProjectMarker(data, markerId, side, ref) {
  if (side !== 'sourceRef' && side !== 'targetRef') throw new TypeError('无效的标记引用字段');
  const replacement = normalizeResourceRef(ref);
  if (!replacement || replacement.missing) throw new TypeError('无效的重绑目标');
  const current = normalizeProjectNotes(data);
  const marker = current.markers.find(entry => entry.id === markerId);
  if (!marker) throw new RangeError('标记不存在');
  const originalField = side === 'sourceRef' ? 'originalSourceRef' : 'originalTargetRef';
  marker[originalField] ??= refKey(marker[side], false);
  marker[side] = replacement;
  return normalizeProjectNotes(current);
}

function locateProjectRef(value, region) {
  const ref = normalizeResourceRef(value);
  if (!ref) return null;
  const area = rect(region) ?? ref.uvRect;
  return { ref, missing: ref.missing === true, region: area ?? null };
}

function conversionMarker({ sourceRef, targetRef, ruleRevision, reasonCode, region = null }) {
  return normalizeMarker({
    id: `conversion:${targetRef.resourceKey}:${targetRef.partId ?? ''}:${targetRef.faceId ?? ''}:${reasonCode}`,
    reasonCode, sourceRef, targetRef, region, ruleRevision,
  });
}

module.exports = {
  markerKey,
  conversionMarker,
  normalizeResourceRef,
  normalizeProjectNotes,
  mergeProjectMarkers,
  collectProjectSourceRevisions,
  markProjectSourcesMissing,
  rebindProjectMarker,
  locateProjectRef,
};

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Zip = require('adm-zip');
const core = require('../project.cjs');
const {
  normalizeProjectNotes,
  mergeProjectMarkers,
  rebindProjectMarker,
  locateProjectRef,
} = require('../project-notes.cjs');

const version = '1.21.4';
const sourceRef = { projectId: 'pack', variantId: version, sourceRevision: 'revision-1', sourceId: 'sample', resourceKey: 'assets/minecraft/textures/entity/pig.png' };
const targetRef = { ...sourceRef, sourceRevision: 'draft', sourceId: 'pack', partId: 'body', faceId: 'north', slotId: 'base', layerId: 'paint', frameId: 'frame-1' };
const region = { x: 2, y: 3, width: 4, height: 5 };
const note = { id: 'note-1', body: '  待调整\n', targets: [sourceRef], createdAt: '2026-12-05T00:00:00.000Z', updatedAt: '2026-12-05T00:00:00.000Z' };
const marker = { id: 'marker-1', reasonCode: 'uv-ambiguous', sourceRef, targetRef, region, ruleRevision: 'rule-1', status: 'resolved', noteId: note.id };

test('标注归一化保留定位和人工内容，转换重跑保留状态', () => {
  const normalized = normalizeProjectNotes({
    notes: [{ ...note, targets: [sourceRef, sourceRef, null, { projectId: 'pack', scope: 'family', familyId: 'pig' }] }],
    markers: [marker, { ...marker, id: 'duplicate', status: 'open' }, null],
  });
  assert.deepEqual(normalized.notes[0].targets, [sourceRef, { projectId: 'pack', scope: 'family', familyId: 'pig' }]);
  assert.equal(normalized.notes[0].body, note.body);
  assert.deepEqual(normalized.markers, [marker]);
  assert.deepEqual(locateProjectRef(targetRef, region), { ref: targetRef, missing: false, region });

  const generated = { ...marker, id: 'rerun', status: 'open', noteId: undefined };
  const newer = { ...generated, id: 'new-revision', ruleRevision: 'rule-2' };
  assert.deepEqual(mergeProjectMarkers(normalized, [generated, newer]).markers.map(row => [row.id, row.status, row.noteId]), [
    ['marker-1', 'resolved', 'note-1'],
    ['new-revision', 'open', undefined],
  ]);
  const rebound = rebindProjectMarker(normalized, marker.id, 'sourceRef', { ...sourceRef, sourceRevision: 'replacement' });
  assert.deepEqual(mergeProjectMarkers(rebound, [generated]), rebound);
});

test('标记按业务键归并，同 ID 的不同修订分配独立 ID', () => {
  const revised = { ...marker, ruleRevision: 'rule-2' };
  const reserved = { ...marker, id: 'marker-1-2', ruleRevision: 'rule-3' };
  const merged = mergeProjectMarkers({ markers: [marker, reserved] }, [revised, revised]);
  assert.deepEqual(merged.markers.map(row => [row.id, row.ruleRevision]), [
    ['marker-1', 'rule-1'], ['marker-1-2', 'rule-3'], ['marker-1-3', 'rule-2'],
  ]);
  assert.deepEqual(normalizeProjectNotes(merged), merged);
  assert.deepEqual(mergeProjectMarkers(merged, [revised]), merged);
});

test('包内默认来源与显式 pack 重跑时保留原来的解决状态', () => {
  const implicit = { ...targetRef };
  delete implicit.sourceId;
  const rerun = { ...marker, targetRef: implicit, id: 'rerun', status: 'open' };
  assert.deepEqual(mergeProjectMarkers({ markers: [marker] }, [rerun]).markers, [marker]);
});

test('同一画布局部在不同帧保留独立笔记目标和标记', () => {
  const nextFrame = { ...targetRef, frameId: 'frame-2' };
  const current = normalizeProjectNotes({ notes: [{ ...note, targets: [targetRef, nextFrame] }], markers: [marker] });
  const merged = mergeProjectMarkers(current, [{ ...marker, id: 'frame-marker', targetRef: nextFrame }]);
  assert.deepEqual(merged.notes[0].targets.map(ref => ref.frameId), ['frame-1', 'frame-2']);
  assert.deepEqual(merged.markers.map(row => locateProjectRef(row.targetRef, row.region).ref.frameId), ['frame-1', 'frame-2']);
});

test('重复记录任意顺序均保留两端重绑，缺失只传播给相同引用', () => {
  const newSource = { ...sourceRef, sourceRevision: 'revision-2' };
  const newTarget = { ...targetRef, layerId: 'paint-2' };
  const sourceRebound = rebindProjectMarker({ markers: [marker] }, marker.id, 'sourceRef', newSource).markers[0];
  const targetRebound = rebindProjectMarker({ markers: [marker] }, marker.id, 'targetRef', newTarget).markers[0];
  const oldMissing = { ...marker, sourceRef: { ...sourceRef, missing: true }, targetRef: { ...targetRef, missing: true } };
  const newMissing = { ...sourceRebound, sourceRef: { ...newSource, missing: true } };
  for (const rows of [[sourceRebound, oldMissing, targetRebound, newMissing], [newMissing, targetRebound, oldMissing, sourceRebound]]) {
    const [merged] = normalizeProjectNotes({ markers: rows }).markers;
    assert.deepEqual(merged.sourceRef, { ...newSource, missing: true });
    assert.deepEqual(merged.targetRef, newTarget);
  }
});

test('非法 UV 区域拒绝重绑并保留原引用', () => {
  const current = { markers: [{ ...marker, sourceRef: { ...sourceRef, uvRect: region } }] };
  for (const uvRect of [null, { ...region, width: 0 }, { ...region, y: Infinity }]) {
    assert.throws(() => rebindProjectMarker(current, marker.id, 'sourceRef', { ...sourceRef, uvRect }), TypeError);
    assert.deepEqual(current.markers[0].sourceRef, { ...sourceRef, uvRect: region });
  }
});

test('包标注私有持久化，来源移除后可定位缺失和手动重绑', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-project-notes-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  await core.create({ root, name: 'Notes', version });
  assert.deepEqual(await core.readProjectNotes(root), { notes: [], markers: [] });
  await core.updateTemplateSources(root, version, { upsert: [{ id: 'sample', kind: 'zip', name: 'Sample', path: path.join(root, 'sample.zip') }] });
  await Promise.all([
    core.saveProjectNotes(root, current => ({ ...current, notes: [note] })),
    core.saveProjectNotes(root, current => mergeProjectMarkers(current, [marker])),
  ]);
  const file = path.join(root, '.rpm-projects', 'notes.json');
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { notes: [note], markers: [marker] });

  await core.updateTemplateSources(root, version, { remove: ['sample'] });
  const missing = await core.readProjectNotes(root);
  assert.equal(locateProjectRef(missing.notes[0].targets[0]).missing, true);
  assert.equal(locateProjectRef(missing.markers[0].sourceRef).missing, true);
  assert.equal(missing.markers[0].status, 'resolved');
  const newSource = { ...sourceRef, sourceRevision: 'revision-2' };
  await core.updateTemplateSources(root, version, { upsert: [{ id: 'sample', kind: 'zip', name: 'New Sample', path: path.join(root, 'new-sample.zip') }] });
  const unrelated = { ...targetRef, sourceRevision: 'sample' };
  delete unrelated.sourceId;
  await core.saveProjectNotes(root, current => {
    const rebound = rebindProjectMarker(current, marker.id, 'sourceRef', newSource);
    rebound.notes[0].targets.push(unrelated);
    return rebound;
  });
  const reopened = await core.readProjectNotes(root);
  assert.deepEqual(reopened.markers[0].sourceRef, newSource);
  assert.equal(locateProjectRef(reopened.notes[0].targets[0]).missing, true);
  assert.equal(locateProjectRef(reopened.notes[0].targets[1]).missing, false);

  const nested = path.join(root, 'versions', version, 'assets', 'minecraft', '.rpm-projects');
  await fs.mkdir(nested, { recursive: true });
  await fs.copyFile(file, path.join(nested, 'notes.json'));
  const archive = path.join(root, 'output', 'pack.zip');
  await core.exportZip(root, archive);
  const keys = new Zip(archive).getEntries().map(entry => entry.entryName);
  assert.ok(keys.includes('pack.mcmeta'));
  assert.equal(keys.some(key => key.includes('.rpm-projects') || key.endsWith('notes.json')), false);
});

test('私有目录是链接时拒绝读写', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-linked-notes-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  await core.create({ root, name: 'Notes', version });
  const linked = path.join(root, 'output');
  await fs.symlink(linked, path.join(root, '.rpm-projects'), 'junction');
  await assert.rejects(core.readProjectNotes(root), { code: 'project.error.linkedResources' });
  await assert.rejects(core.saveProjectNotes(root, { notes: [note] }), { code: 'project.error.linkedResources' });
  await assert.rejects(fs.access(path.join(linked, 'notes.json')), { code: 'ENOENT' });
});

test('发布排除嵌套模型的旧便签及中断写入的贴图工程', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-private-model-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  await core.create({ root, name: 'Private model', version });
  const key = 'assets/test/models/fixture';
  const nested = path.join(root, 'versions', version, key);
  await fs.mkdir(path.join(nested, 'notes'), { recursive: true });
  await fs.mkdir(path.join(nested, '.rpm-projects', 'notes'), { recursive: true });
  const oldNote = 'notes/fixture.json';
  const orphan = 'notes/10cc491e-4562-4e5d-9fb8-7faaeb3aa99e.json';
  const privateFiles = [oldNote, orphan, '.rpm-projects/notes/new.json',
    '10cc491e-4562-4e5d-9fb8-7faaeb3aa99e.rpmtex.tmp'];
  await fs.writeFile(path.join(nested, 'model.project.json'), JSON.stringify({
    kind: 'model-project', schema: 2, name: 'Fixture', updatedAt: new Date().toISOString(),
    models: [{ id: 'fixture', name: 'Fixture', format: 'java', model: 'tile.json', notes: oldNote }],
  }));
  for (const file of [...privateFiles, 'notes/public.json', 'tile.json']) {
    await fs.writeFile(path.join(nested, file), '{}');
  }
  const legacyTemp = '10cc491e-4562-4e5d-9fb8-7faaeb3aa99e.tmp';
  await fs.writeFile(path.join(nested, legacyTemp), 'RPMTEX\0\x01');
  const destination = path.join(root, 'output', 'pack.zip');
  await core.exportZip(root, destination);
  const zip = new Zip(destination);
  for (const file of privateFiles) assert.equal(zip.getEntry(`${key}/${file}`), null);
  assert.equal(zip.getEntry(`${key}/${legacyTemp}`), null);
  assert.ok(zip.getEntry(`${key}/notes/public.json`));
  assert.ok(zip.getEntry(`${key}/tile.json`));
});

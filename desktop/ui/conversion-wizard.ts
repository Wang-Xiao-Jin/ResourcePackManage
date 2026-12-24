namespace ConversionWizard {
  type ProjectVariant = Pick<PackView, 'root' | 'projectId' | 'name' | 'version' | 'versionIds' | 'edition' | 'variantRefs' | 'legacy'>;
  type SourceAssociation = {kind: 'file' | 'variant'; key: string; variant?: string; archiveRoot?: string};
  type Mapping = {kind?: 'texture' | 'model' | 'icon' | 'language'; path?: string; textureAlias?: string; geometryId?: string};
  type Draft = {id: string; packName: string; manifestVersion: number[]; minEngineVersion: number[]; headerUuid: string; moduleUuid: string; mappings: Record<string, Mapping>; mappingOverrides?: Record<string, Mapping>};
  type Overrides = Partial<Omit<Draft, 'id' | 'mappingOverrides'>>;
  type SavedDraft = {schema: 1; target: 'java' | 'bedrock' | 'netease'; targetVersion: string; baseVersion?: string; baselineRoot?: string; resourceKeys?: string[];
    sourceEdition?: 'java' | 'bedrock'; sourceDistribution?: 'java' | 'bedrock' | 'netease';
    sourceVersion?: string; sourceRoot?: string; variants?: string[]; draft: Draft; overrides?: Overrides; association?: SourceAssociation};
  type Resource = {source: {resourceKey: string; variantId: string; edition: 'bedrock' | 'java'}; key?: string; target: string | null;
    emitted?: boolean; candidates?: string[]; languageIssues?: {key: string; reason: string; candidates: string[]}[];
    aliasChanges?: {alias: string; before: string[]; after: string}[];
    status: ModelConversionStatus; reasons: string[]; difference: string | null; rules: unknown[]; mapping?: Mapping};
  type Plan = {planId: string; draft: Draft; report: {target: SavedDraft['target']; snapshotId: string; payloadCount: number; files: string[]; resources: Resource[]; conflicts: {value: string; reason: string}[];
    review: string[]; ruleDiagnostics: {id?: string; resourceKey?: string; field: string; key: string}[]};
    markers: {reasonCode: string; sourceRef?: {resourceKey: string}}[]};
  type ModelReport = Omit<ModelConversionReport, 'outputs'> & {outputs: Pick<ModelConversionReport['outputs'][number], 'slot' | 'textureSlots'>[]};

  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const input = (id: string) => element<HTMLInputElement>(id);
  const select = (id: string) => element<HTMLSelectElement>(id);
  const button = (id: string) => element<HTMLButtonElement>(id);
  const value = (id: string) => input(id).value.trim() || undefined;
  const packDialog = element<HTMLDialogElement>('pack-conversion');
  const modelDialog = element<HTMLDialogElement>('model-conversion');
  let project: ProjectVariant | null = null;
  let source: 'file' | 'variant' | null = null;
  let association: SourceAssociation | undefined;
  let reopened: SavedDraft | undefined;
  let draft: Draft | undefined;
  let plan: Plan | undefined;
  const previewBatch = 150;
  let displayLimit = previewBatch;
  let model: ModelReport | undefined;
  let layers: {id: string; name: string}[] = [];
  let mappings: Record<string, Mapping> = Object.create(null);
  const targetMappings = new Map<string, Record<string, Mapping>>();
  let mappingScope = '';
  let editedFields = new Set<string>();
  let packBusy = false;
  let modelBusy = false;
  let catalogTarget: CatalogSourceRow | undefined;
  let catalogBase: CatalogSourceRow | undefined;

  export function chooseCatalogVersion(field: string, version: string, edition: string, row?: CatalogSourceRow): void {
    const control = field === 'pc-base-version' ? null : select(field === 'pc-version' ? 'pc-edition' : 'pc-source-edition');
    const previous = field === 'pc-version' ? catalogTarget : field === 'pc-base-version' ? catalogBase : undefined;
    const same = value(field) === version && (!control || control.value === edition) &&
      (!previous || !row || previous.ref.revision === row.ref.revision && previous.ref.sourceId === row.ref.sourceId);
    if (!same) {
      if (control) {
        control.value = edition;
        window.uiDropdown.sync(control);
      }
      input(field).value = version;
      input(field).dispatchEvent(new Event('input', {bubbles: true}));
    }
    if (field === 'pc-version') catalogTarget = row;
    if (field === 'pc-base-version') catalogBase = row;
    if (!same && field !== 'pc-source-version') switchTargetMappings();
  }

  async function call<T>(action: string, ...args: unknown[]): Promise<T> {
    const result = await window.studio[`stage4:${action}`](...args) as {
      ok: boolean; value?: unknown; error?: string; message?: string; messageKey?: string; vars?: MessageVars;
    };
    if (!result.ok) throw new Error(result.messageKey ? t(result.messageKey, result.vars) : result.message ?? result.error);
    return result.value as T;
  }

  function needsReview(report: Plan['report']): boolean {
    return !!report.review.length || report.resources.some(row => row.status !== 'direct' || row.reasons.length > 0);
  }

  function packControls(): void {
    const java = select('pc-edition').value === 'java';
    packDialog.querySelectorAll<HTMLElement>('[data-file-source]').forEach(field => {field.hidden = (source ?? association?.kind) === 'variant';});
    packDialog.querySelectorAll<HTMLElement>('[data-bedrock-target]').forEach(field => {field.hidden = java;});
    const baseline = button('pc-baseline');
    baseline.dataset.i18n = java ? 'stage4.loadJavaTarget' : 'stage4.pickBaseline';
    baseline.textContent = t(baseline.dataset.i18n);
    button('pc-plan').disabled = packBusy || !source || !element('pc-baseline-label').textContent ||
      select('pc-edition').value === 'netease' && !layers.length;
    button('pc-save-draft').disabled = packBusy || !draft;
    button('pc-export-pack').disabled = packBusy || !plan || !plan.report.payloadCount || needsReview(plan.report) && !input('pc-accept-review').checked;
    button('pc-export-report').disabled = packBusy || !plan;
  }

  function modelControls(): void {
    button('mcv-save').disabled = modelBusy || !model?.outputs.length ||
      model.status === 'approximate' && !input('mcv-accept-loss').checked;
    button('mcv-preflight').disabled = modelBusy || !element('mcv-source').textContent;
  }

  async function run(type: 'pc' | 'mcv', work: () => Promise<void>): Promise<void> {
    const pack = type === 'pc';
    if (pack ? packBusy : modelBusy) return;
    if (pack) packBusy = true;
    else modelBusy = true;
    const body = (pack ? packDialog : modelDialog).querySelector<HTMLElement>('.dialog-body')!;
    const controls = pack ? packControls : modelControls;
    const status = element(`${type}-status`);
    body.inert = true;
    controls();
    status.textContent = '';
    try { await work(); }
    catch (error) { status.textContent = String(error); }
    finally {
      if (pack) packBusy = false;
      else modelBusy = false;
      body.inert = false;
      controls();
    }
  }

  function invalidatePack(keepRows = false): void {
    plan = undefined;
    displayLimit = previewBatch;
    button('pc-more').hidden = true;
    element('pc-result-tools').hidden = true;
    element('pc-preview').replaceChildren();
    if (!keepRows) element('pc-overrides').replaceChildren();
    input('pc-accept-review').checked = false;
    element('pc-review-warning').hidden = true;
    packControls();
  }

  function invalidateModel(): void {
    model = undefined;
    element('mcv-preview').replaceChildren();
    input('mcv-accept-loss').checked = false;
    element('mcv-loss-warning').hidden = true;
    modelControls();
  }

  const fieldIds = {packName: 'pc-name', manifestVersion: 'pc-manifest-version', minEngineVersion: 'pc-engine-version',
    headerUuid: 'pc-header-uuid', moduleUuid: 'pc-module-uuid'};
  function loadDraftFields(fields: Draft): void {
    for (const [key, id] of Object.entries(fieldIds)) {
      const field = fields[key as keyof typeof fieldIds];
      input(id).value = Array.isArray(field) ? field.join('.') : field ?? '';
    }
  }

  function options() {
    const target = select('pc-edition').value as SavedDraft['target'];
    const sourceDistribution = select('pc-source-edition').value as SavedDraft['sourceDistribution'];
    const bedrock = (id: string) => target === 'java' ? undefined : value(id);
    const packName = value('pc-name'), manifestVersion = bedrock('pc-manifest-version'), minEngineVersion = bedrock('pc-engine-version'),
      headerUuid = bedrock('pc-header-uuid'), moduleUuid = bedrock('pc-module-uuid');
    if ([manifestVersion, minEngineVersion].some(version => version && !/^\d+\.\d+\.\d+$/.test(version)))
      throw new Error(t('stage4.invalidVersion'));
    const variants = source === 'variant' ? selectedVariants() : reopened?.variants ?? [];
    const file = (source ?? association?.kind ?? (reopened?.sourceEdition && 'file')) === 'file';
    return {target, targetVersion: value('pc-version') ?? '',
      ...(file && {sourceEdition: sourceDistribution === 'java' ? 'java' : 'bedrock', sourceDistribution,
        sourceVersion: value('pc-source-version'), sourceRoot: value('pc-source-root')?.replace(/\/+$/, '')}),
      baseVersion: target === 'netease' ? value('pc-base-version') : undefined, baselineRoot: bedrock('pc-baseline-root'),
      resourceKeys: value('pc-scope')?.split(/[\n,]+/).map(key => key.trim()).filter(Boolean),
      variants: variants.length ? variants : undefined,
      overrides: {...Object.fromEntries(Object.entries({packName, manifestVersion: manifestVersion?.split('.').map(Number),
        minEngineVersion: minEngineVersion?.split('.').map(Number), headerUuid, moduleUuid}).filter(([key]) => editedFields.has(key))), mappings}};
  }

  function summary(host: HTMLElement, lines: string[]): void {
    host.replaceChildren(...lines.map(line => {
      const row = document.createElement('div');
      row.textContent = line;
      return row;
    }));
  }

  function renderPack(next: Plan): void {
    const {report} = next;
    const reasonLabel = (reason: string) => {
      if (!/^[a-zA-Z0-9-]+$/.test(reason)) return reason;
      const key = `stage4.reason.${reason}`;
      const label = t(key);
      if (label !== key) return label;
      const diagnostic = `stage4.modelDiagnostic.${reason}`;
      return t(diagnostic) === diagnostic ? reason : t(diagnostic);
    };
    const unresolved = (row: Resource) => row.status !== 'direct' || row.reasons.length > 0 || row.emitted === false;
    const review = report.resources.filter(unresolved);
    element('pc-result-tools').hidden = false;
    element('pc-result-summary').textContent = t('stage4.resultSummary', {
      total: report.resources.length, review: review.length, omitted: report.resources.filter(row => row.emitted === false).length
    });
    const filter = input('pc-filter').value.trim().normalize('NFKC').toLowerCase();
    const visible = (input('pc-only-review').checked ? review : report.resources).filter(row => !filter ||
      [row.source.resourceKey, row.target, ...row.reasons.map(reasonLabel), ...(row.candidates ?? []),
        ...(row.aliasChanges ?? []).flatMap(item => [item.alias, ...item.before, item.after]),
        ...(row.languageIssues ?? []).flatMap(item => [item.key, reasonLabel(item.reason), ...item.candidates])].join(' ').normalize('NFKC').toLowerCase().includes(filter));
    const rows = visible.slice(0, displayLimit);
    button('pc-more').hidden = rows.length === visible.length;
    summary(element('pc-preview'), [
      `${t('stage4.ruleSnapshot')} · ${report.snapshotId}`,
      ...report.review.filter(reason => reason !== 'rule-diagnostics').map(reasonLabel),
      ...report.ruleDiagnostics.map(issue => [issue.id, issue.resourceKey, issue.field, t(issue.key)].filter(Boolean).join(' · ')),
      ...report.conflicts.map(item => `${t('stage4.conflict')} · ${item.value} · ${reasonLabel(item.reason)}`),
      ...next.markers.map(item => `${t('stage4.marker')} · ${item.sourceRef?.resourceKey ?? ''} · ${reasonLabel(item.reasonCode)}`),
      ...rows.map(row => `${row.source.variantId} · ${row.source.resourceKey} → ${row.target ?? '—'} · ${
        t(`stage4.status.${row.status}`)}${row.difference ? ` · ${t(`stage4.diff.${row.difference}`)}` : ''}${
        row.reasons.length ? ` · ${row.reasons.map(reasonLabel).join(', ')}` : ''}${
        row.emitted === false ? ' · ' + t('stage4.notEmitted') : ''}`),
      ...(visible.length > rows.length ? [t('stage4.filteredLimit', {count: rows.length, total: visible.length})] : []),
    ]);
    const overrideList = element('pc-overrides');
    overrideList.replaceChildren(...rows.filter(row => row.mapping || row.candidates?.length || row.languageIssues?.length).map(row => {
      const key = row.key ?? row.source.resourceKey.replace(/^.+?\/(?=assets\/)/, '');
      const group = document.createElement('details');
      const title = document.createElement('summary');
      title.textContent = row.source.variantId + ' · ' + row.source.resourceKey +
        (row.languageIssues?.length ? ' · ' + t('stage4.translationIssues', {count: row.languageIssues.length}) : '');
      group.append(title);
      for (const change of row.aliasChanges ?? []) {
        const message = document.createElement('p');
        message.textContent = change.alias + ' · ' + change.before.join(' / ') + ' → ' + change.after;
        group.append(message);
      }
      if (row.candidates?.length) {
        const candidates = document.createElement('p');
        candidates.textContent = t('stage4.candidates') + ' · ' + row.candidates.join(' / ');
        group.append(candidates);
      }
      if (row.languageIssues?.length) {
        const issues = document.createElement('div');
        summary(issues, row.languageIssues.map(issue => [issue.key, reasonLabel(issue.reason), ...issue.candidates].join(' · ')));
        group.append(issues);
      }
      if (!row.mapping && !row.candidates?.length) return group;
      const fields = document.createElement('div');
      fields.className = 'stage4-fields';
      const bindJava = report.target === 'java' && row.mapping?.kind === 'model';
      for (const field of ['path', 'textureAlias', 'geometryId'] as const) {
        if (field === 'textureAlias' && !bindJava && !(report.target !== 'java' && row.source.edition === 'java' && row.mapping?.kind === 'texture')) continue;
        if (field === 'geometryId' && row.mapping?.kind !== 'model') continue;
        const label = document.createElement('label');
        const text = document.createElement('span');
        text.dataset.i18n = bindJava && field === 'textureAlias' ? 'stage4.javaTexture' : `stage4.${field}`;
        const entry = document.createElement('input');
        if (bindJava && field === 'textureAlias') entry.placeholder = 'minecraft:block/stone';
        entry.value = mappings[key]?.[field] ?? row.mapping?.[field] ?? (field === 'path' ? row.target ?? '' : '');
        entry.onchange = () => {
          const update = {...mappings[key]};
          if (entry.value.trim()) update[field] = entry.value.trim();
          else delete update[field];
          mappings[key] = update;
          invalidatePack(true);
        };
        label.append(text, entry);
        fields.append(label);
      }
      group.append(fields);
      return group;
    }));
    window.i18n.apply(overrideList);
    element('pc-review-warning').hidden = !report.payloadCount || !needsReview(report);
  }
  input('pc-only-review').onchange = input('pc-filter').oninput = () => {
    displayLimit = previewBatch;
    if (plan) renderPack(plan);
  };
  button('pc-more').onclick = () => {
    displayLimit += previewBatch;
    if (plan) renderPack(plan);
  };

  async function pickPack(directory: boolean): Promise<void> {
    const picked = await call<{name: string; key: string; edition?: string} | null>('pack:pick', directory);
    if (!picked) return;
    if (picked.edition && !(picked.edition === 'bedrock' && select('pc-source-edition').value === 'netease')) {
      select('pc-source-edition').value = picked.edition;
      window.uiDropdown.sync(select('pc-source-edition'));
    }
    setSource({kind: 'file', key: picked.key, archiveRoot: value('pc-source-root')});
    element('pc-source').textContent = picked.name;
    invalidatePack();
  }

  function targetScope(): string {
    return JSON.stringify([select('pc-edition').value, value('pc-version'), catalogTarget?.ref.revision,
      value('pc-baseline-root'), select('pc-edition').value === 'netease' ? value('pc-base-version') : null]);
  }
  function switchTargetMappings(): void {
    const next = targetScope();
    if (mappingScope === next) return;
    if (mappingScope && Object.keys(mappings).length) targetMappings.set(mappingScope, mappings);
    mappingScope = next;
    mappings = targetMappings.get(next) ?? Object.create(null);
    element('pc-overrides').replaceChildren();
  }
  function clearDraft(): void {
    draft = undefined;
    targetMappings.clear();
    mappingScope = '';
    mappings = Object.create(null);
    editedFields.clear();
    for (const id of Object.values(fieldIds)) input(id).value = '';
  }
  function setSource(next: SourceAssociation): void {
    if (next.archiveRoot !== undefined) next.archiveRoot = next.archiveRoot.replace(/\/+$/, '');
    const same = association?.kind === next.kind && association.key === next.key && association.variant === next.variant &&
      association.archiveRoot === next.archiveRoot;
    if (!same && (association || reopened)) clearDraft();
    association = next;
    source = next.kind;
    reopened = undefined;
  }

  function useVariant(): void {
    if (!project) return;
    const variants = selectedVariants();
    if (!variants.length) {
      source = null;
      association = undefined;
      element('pc-source').textContent = '';
      invalidatePack();
      return;
    }
    setSource({kind: 'variant', key: project.projectId ?? variants[0], variant: variants.join(',')});
    element('pc-source').textContent = `${project.name} · ${variants.join(' · ')}`;
    invalidatePack();
  }

  function selectedVariants(): string[] {
    return Array.from(select('pc-variant').selectedOptions, option => option.value);
  }

  function renderLayers(): void {
    const netease = select('pc-edition').value === 'netease';
    element('pc-base-version-field').hidden = element('pc-netease-layers').hidden = !netease;
    element('pc-layer-list').replaceChildren(...layers.map(layer => {
      const row = document.createElement('li');
      row.textContent = layer.name;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = t('stage4.removeLayer');
      remove.onclick = () => {
        layers = layers.filter(item => item.id !== layer.id);
        renderLayers();
        invalidatePack(true);
      };
      row.append(' ', remove);
      return row;
    }));
  }

  button('pc-pick-source').onclick = () => void run('pc', () => pickPack(false));
  button('pc-pick-directory').onclick = () => void run('pc', () => pickPack(true));
  button('pc-baseline').onclick = () => void run('pc', async () => {
    if (!value('pc-version')) throw new Error(t('stage4.selectTarget'));
    const target = select('pc-edition').value;
    const selected = catalogTarget?.ref.gameVersion === value('pc-version') && catalogTarget?.ref.distribution === target ? catalogTarget : undefined;
    const base = catalogBase?.ref.gameVersion === value('pc-base-version') ? catalogBase : undefined;
    if (target === 'netease' && !value('pc-base-version') && !selected?.ref.digest) throw new Error(t('stage4.selectBaseVersion'));
    element('pc-baseline-label').textContent = '';
    invalidatePack(true);
    const baseline = await call<{name: string; layers?: typeof layers; baseVersion?: string} | null>('pack:baseline', target, value('pc-version'),
      value('pc-base-version'), value('pc-baseline-root') ?? (target === 'netease' ? base?.root : selected?.root),
      selected?.ref, base?.ref);
    if (!baseline) return;
    element('pc-baseline-label').textContent = baseline.name;
    if (baseline.baseVersion) input('pc-base-version').value = baseline.baseVersion;
    if (baseline.layers) { layers = baseline.layers; renderLayers(); }
    invalidatePack(true);
  });
  button('pc-layer-pick').onclick = () => void run('pc', async () => {
    if (!value('pc-version')) throw new Error(t('stage4.selectTarget'));
    const kind = select('pc-layer-kind').value;
    const remove = value('pc-layer-delete')?.split(',').map(key => key.trim()).filter(Boolean) ?? [];
    const layer = await call<{id: string; name: string} | null>('pack:layer', value('pc-version'), kind,
      kind === 'full' && input('pc-layer-complete').checked, value('pc-layer-root'), remove);
    if (!layer) return;
    layers.push(layer);
    renderLayers();
    invalidatePack(true);
  });
  button('pc-use-variant').onclick = useVariant;
  select('pc-variant').onchange = () => { if (source === 'variant') useVariant(); };
  button('pc-plan').onclick = () => void run('pc', async () => {
    invalidatePack(true);
    const result = await call<Plan | {ruleReload: {snapshotId: string; errors: {file: string; field: string; key?: string}[]}}>('pack:preview', {source, ...options(),
      draft: draft && {id: draft.id, headerUuid: draft.headerUuid, moduleUuid: draft.moduleUuid},
      layerIds: layers.map(layer => layer.id)});
    if ('ruleReload' in result) {
      const {snapshotId, errors} = result.ruleReload;
      throw new Error(`${t('stage4.ruleReloadFailed')} · ${snapshotId} · ${errors.map(({file, field, key}) =>
        `${file} ${field} ${t(key ?? 'stage4.ruleDiagnostic.invalidData')}`).join(', ')}`);
    }
    plan = result;
    input('pc-only-review').checked = false;
    input('pc-filter').value = '';
    draft = plan.draft;
    mappings = Object.assign(Object.create(null), draft.mappingOverrides);
    mappingScope = targetScope();
    loadDraftFields(draft);
    renderPack(plan);
  });
  button('pc-reopen').onclick = () => void run('pc', async () => {
    const saved = await call<SavedDraft | null>('pack:openDraft');
    if (!saved) return;
    source = null;
    association = saved.association;
    if (association?.archiveRoot !== undefined) association.archiveRoot = association.archiveRoot.replace(/\/+$/, '');
    reopened = saved;
    element('pc-source').textContent = '';
    element('pc-baseline-label').textContent = '';
    layers = [];
    draft = saved.draft;
    mappings = Object.assign(Object.create(null), draft.mappingOverrides, saved.overrides?.mappings);
    editedFields = new Set(Object.keys(saved.overrides ?? {}));
    catalogTarget = catalogBase = undefined;
    select('pc-edition').value = saved.target;
    select('pc-source-edition').value = saved.sourceDistribution ?? saved.sourceEdition ?? 'java';
    window.uiDropdown.sync(select('pc-edition'));
    window.uiDropdown.sync(select('pc-source-edition'));
    input('pc-version').value = saved.targetVersion;
    input('pc-base-version').value = saved.baseVersion ?? '';
    input('pc-baseline-root').value = saved.baselineRoot ?? '';
    input('pc-source-version').value = saved.sourceVersion ?? '';
    input('pc-source-root').value = saved.sourceRoot ?? '';
    input('pc-scope').value = saved.resourceKeys?.join(', ') ?? '';
    targetMappings.clear();
    mappingScope = targetScope();
    if (saved.variants?.length) for (const option of Array.from(select('pc-variant').options))
      option.selected = saved.variants.includes(option.value);
    loadDraftFields(draft);
    renderLayers();
    invalidatePack();
    element('pc-status').textContent = t('stage4.draftOpened');
  });
  button('pc-save-draft').onclick = () => void run('pc', async () => {
    const current = options();
    const fields = Object.fromEntries(Object.entries(current.overrides).filter(([, item]) => item !== undefined));
    const identity = {id: draft?.id, headerUuid: draft?.headerUuid, moduleUuid: draft?.moduleUuid};
    const file = await call<string | null>('pack:saveDraft', {...current, schema: 1, association,
      draft: {...identity, ...fields, mappings: {}, mappingOverrides: mappings}});
    if (file) element('pc-status').textContent = file;
  });
  button('pc-export-pack').onclick = () => void run('pc', async () => {
    if (!plan) return;
    const result = await call<{destination: string; reportPath: string} | null>('pack:export', plan.planId, input('pc-accept-review').checked);
    if (result) element('pc-status').textContent = `${result.destination} · ${result.reportPath}`;
  });
  button('pc-export-report').onclick = () => void run('pc', async () => {
    if (!plan) return;
    const file = await call<string | null>('pack:report', plan.planId);
    if (file) element('pc-status').textContent = file;
  });
  packDialog.querySelector('fieldset')!.addEventListener('input', () => invalidatePack(true));
  for (const [key, id] of Object.entries(fieldIds)) input(id).addEventListener('input', () => editedFields.add(key));
  input('pc-source-root').onchange = () => {
    if (source === 'file' && association) setSource({...association, archiveRoot: value('pc-source-root')});
  };
  for (const id of ['pc-version', 'pc-edition', 'pc-base-version', 'pc-baseline-root']) {
    element(id).addEventListener('input', () => {
      element('pc-baseline-label').textContent = '';
      if (id === 'pc-version' || id === 'pc-edition') catalogTarget = undefined;
      if (id === 'pc-base-version') catalogBase = undefined;
      switchTargetMappings();
      if (!editedFields.has('minEngineVersion')) input('pc-engine-version').value = '';
      if (id === 'pc-version' || id === 'pc-edition') layers = [];
      renderLayers();
      invalidatePack(true);
    });
  }
  input('pc-accept-review').onchange = packControls;

  button('mcv-pick-source').onclick = () => void run('mcv', async () => {
    const picked = await call<{name: string} | null>('model:pick');
    if (!picked) return;
    element('mcv-source').textContent = picked.name;
    invalidateModel();
  });
  button('mcv-preflight').onclick = () => void run('mcv', async () => {
    invalidateModel();
    const options: ModelConversionRequest = {sourceFormat: value('mcv-source-format') as ModelConversionFormat | undefined,
      targetFormat: select('mcv-target-format').value as ModelConversionFormat, targetVersion: value('mcv-version'),
      geometryId: value('mcv-geometry'), multiSlot: input('mcv-split').checked ? 'split' : undefined};
    model = await call<ModelReport>('model:preview', options);
    summary(element('mcv-preview'), [
      `${model.sourceFormat ?? '—'} → ${model.targetFormat} · ${t(`stage4.status.${model.status}`)}`,
      ...model.diagnostics.map(item => `${t(`stage4.status.${item.status}`)} · ${
        t(`stage4.modelDiagnostic.${item.code}`)}`),
      ...model.outputs.map(part => Object.entries(part.textureSlots).map(([slot, binding]) => `${slot} → ${binding}`).join(' · ')),
    ]);
    element('mcv-loss-warning').hidden = model.status !== 'approximate' || !model.outputs.length;
  });
  button('mcv-save').onclick = () => void run('mcv', async () => {
    const paths = await call<string[]>('model:export', input('mcv-accept-loss').checked);
    if (paths.length) element('mcv-status').textContent = paths.join(' · ');
  });
  modelDialog.querySelector('fieldset')!.addEventListener('input', invalidateModel);
  input('mcv-accept-loss').onchange = modelControls;
  window.addEventListener('localechange', () => {
    renderLayers();
    if (plan) renderPack(plan);
  });

  export function openPack(variant: ProjectVariant | null, target?: CatalogSourceRow | string): void {
    const projectChanged = project?.root !== variant?.root || project?.version !== variant?.version;
    if (projectChanged && (source === 'variant' || association?.kind === 'variant')) {
      source = null;
      association = undefined;
      reopened = undefined;
      clearDraft();
      element('pc-source').textContent = '';
      invalidatePack();
    }
    project = variant?.legacy ? null : variant;
    const selectVariant = select('pc-variant');
    const previous = selectedVariants();
    const versions = project?.versionIds ?? [];
    selectVariant.replaceChildren(...versions.map(version => {
      const ref = project?.variantRefs?.find(item => item.variantId === version);
      const edition = ref?.sources?.some(item => item.distribution === 'netease') ? 'stage4.netease' :
        ref?.edition === 'bedrock' ? 'stage4.bedrock' : 'model.edition.java';
      return new Option(`${t(edition)} · ${ref?.targetGameVersion ?? version}${ref && ref.targetGameVersion !== version ? ' (' + version + ')' : ''}`, version);
    }));
    const retained = target || projectChanged ? [] : previous.filter(version => versions.includes(version));
    const selected = retained.length ? retained : [project && versions.includes(project.version) ? project.version : versions[0]];
    for (const option of Array.from(selectVariant.options)) option.selected = selected.includes(option.value);
    button('pc-use-variant').disabled = selectVariant.disabled = !versions.length;
    if (source === 'variant' || !source && project && !reopened) useVariant();
    if (target) {
      if (typeof target === 'string') chooseCatalogVersion('pc-version',target,'java');
      else chooseCatalogVersion('pc-version',target.ref.gameVersion,target.ref.distribution === 'netease' ? 'netease' : target.ref.edition,target);
      if (versions.length) useVariant();
    }
    renderLayers();
    packControls();
    packDialog.showModal();
  }

  export function openModel(): void {
    modelControls();
    modelDialog.showModal();
  }
}

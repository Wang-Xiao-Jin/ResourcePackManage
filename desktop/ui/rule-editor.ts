namespace RuleEditor {
  type Json = null | boolean | number | string | Json[] | {[key: string]: Json};
  type JsonPath = (string | number)[];
  type Change = {path: JsonPath; value: Json};
  type Kind = 'history' | 'conversion' | 'search';
  type Issue = {pluginId?: string; file?: string; field: string; message: string; key?: string};
  type Plugin = {id: string; name?: string; enabled: boolean; builtin: boolean; contributes?: Record<Kind, string[]>; error?: Issue};
  export type Reload = {ok: boolean; errors: Issue[]};
  type RuleFile = {file: string; text: string; document: Json};
  type Trial = {matched: boolean; result: Json; trace: Json; diagnostics?: Issue[]};
  function node<T extends HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
  }
  async function call<T>(action: string, ...args: unknown[]): Promise<T> {
    const result = await window.studio[`stage4:rules:${action}`](...args);
    if (!result.ok) throw new Error(result.message ?? result.error);
    return result.value as T;
  }
  const dialog = document.querySelector<HTMLDialogElement>('#rule-editor')!;
  const listButton = document.querySelector<HTMLButtonElement>('#re-list-mode')!;
  const graphButton = document.querySelector<HTMLButtonElement>('#re-graph-mode')!;
  const list = document.querySelector<HTMLElement>('#re-list')!;
  const graph = document.querySelector<HTMLElement>('#re-graph')!;
  const pluginSelect = node<HTMLSelectElement>('re-plugin');
  const fileSelect = node<HTMLSelectElement>('re-document');
  const enabled = node<HTMLInputElement>('re-enabled');
  const save = node<HTMLButtonElement>('re-save');
  const trialButton = node<HTMLButtonElement>('re-trial');
  const trialInput = node<HTMLTextAreaElement>('re-trial-input');
  const trialOutput = node('re-trial-output');
  const status = node('re-status');
  const changes = new Map<string, Change>();
  let plugins: Plugin[] = [];
  let opened: RuleFile | null = null;
  let selectedRule = 0;
  let busy = false;
  let trialTimer = 0;
  let trialVersion = 0;
  let pendingReload: Reload | undefined;

  const plugin = () => plugins.find(entry => entry.id === pluginSelect.value);
  const kind = () => fileSelect.selectedOptions[0]?.dataset.kind as Kind | undefined;
  const object = (value: Json | undefined) => value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  const valueAt = (value: Json | undefined, path: JsonPath) => path.reduce<Json | undefined>((current, key) =>
    current === null || typeof current !== 'object' ? undefined : (current as Record<string | number, Json>)[key], value);

  function issues(entries: Issue[]): void {
    node('re-diagnostics').replaceChildren(...entries.map(entry => {
      const item = document.createElement('li');
      item.textContent = [entry.pluginId, entry.file, entry.field, t(entry.key ?? 'stage4.ruleDiagnostic.invalidData')].filter(Boolean).join(' · ');
      return item;
    }));
  }

  function controls(): void {
    pluginSelect.disabled = busy || changes.size > 0;
    fileSelect.disabled = pluginSelect.disabled;
    enabled.disabled = busy || changes.size > 0 || !plugin() || Boolean(plugin()?.builtin);
    node<HTMLButtonElement>('re-reload').disabled = busy || changes.size > 0;
    save.disabled = busy || !changes.size;
    node<HTMLButtonElement>('re-discard').disabled = save.disabled;
    list.inert = graph.inert = busy;
    trialButton.disabled = busy || kind() === 'history' || !opened;
  }

  async function run(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    controls();
    status.textContent = '';
    try { await work(); }
    catch (error) { status.textContent = String(error); }
    finally { busy = false; controls(); syncReload(); }
  }

  function draft(): Json {
    const value = structuredClone(opened?.document ?? null);
    for (const change of changes.values()) {
      const parent = change.path.slice(0, -1).reduce<Json>((current, key) =>
        (current as Record<string | number, Json>)[key], value);
      Object.defineProperty(parent, change.path.at(-1)!, {value: change.value, enumerable: true, configurable: true, writable: true});
    }
    return value;
  }

  function editField(host: HTMLElement, label: string, path: JsonPath, value: Json): void {
    const field = document.createElement('label');
    field.className = 'stage4-field';
    const title = document.createElement('span');
    title.textContent = label;
    const input = document.createElement(typeof value === 'object' && value !== null ? 'textarea' : 'input');
    const asText = typeof value === 'string';
    input.value = asText ? value : JSON.stringify(value, null, 2);
    input.readOnly = Boolean(plugin()?.builtin);
    input.onchange = () => {
      try {
        const replacement: Json = asText ? input.value : JSON.parse(input.value);
        const original = valueAt(opened?.document, path);
        const key = JSON.stringify(path);
        const parent = path.slice(0, -1);
        const appended = changes.get(JSON.stringify(parent));
        if (appended && valueAt(opened?.document, parent) === undefined) {
          Object.defineProperty(appended.value, path.at(-1)!, {value: replacement, enumerable: true, configurable: true, writable: true});
        } else if (JSON.stringify(replacement) === JSON.stringify(original)) changes.delete(key);
        else changes.set(key, {path, value: replacement});
        controls();
        render();
        scheduleTrial();
      } catch {
        status.textContent = t('stage4.invalidJson');
        input.value = asText ? value : JSON.stringify(value, null, 2);
      }
    };
    field.append(title, input);
    host.append(field);
  }

  function render(): void {
    list.replaceChildren();
    graph.replaceChildren();
    const rules = draft();
    if (!Array.isArray(rules) || !rules.length) return;
    const picker = document.createElement('select');
    picker.setAttribute('aria-label', t('stage4.rule'));
    rules.forEach((entry, index) => picker.add(new Option(String(object(entry)?.id ?? index + 1), String(index))));
    picker.value = String(selectedRule);
    picker.onchange = () => { selectedRule = Number(picker.value); render(); scheduleTrial(); };
    list.append(picker);
    const graphPicker = picker.cloneNode(true) as HTMLSelectElement;
    graphPicker.value = picker.value;
    graphPicker.onchange = () => { selectedRule = Number(graphPicker.value); render(); scheduleTrial(); };
    graph.append(graphPicker);
    const rule = object(rules[selectedRule]);
    if (!rule) return;
    for (const [key, value] of Object.entries(rule)) {
      if ((key === 'nodes' || key === 'edges') && Array.isArray(value)) {
        value.forEach((entry, index) => {
          for (const [field, content] of Object.entries(object(entry) ?? {})) {
            editField(list, `${key}[${index}].${field}`, [selectedRule, key, index, field], content);
          }
        });
      } else editField(list, key, [selectedRule, key], value);
    }
    if (kind() === 'history') return;
    const nodes = Array.isArray(rule.nodes) ? rule.nodes : [];
    const edges = Array.isArray(rule.edges) ? rule.edges : [];
    const canvas = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    canvas.classList.add('stage4-rule-map');
    canvas.setAttribute('viewBox', `0 0 600 ${Math.max(1, nodes.length) * 36}`);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', t('stage4.graphView'));
    const positions = new Map<Json, {x: number; y: number}>();
    nodes.forEach((entry, index) => {
      const item = object(entry);
      if (item) positions.set(item.id, {x: 24 + index % 2 * 300, y: 23 + index * 36});
    });
    for (const connection of edges) {
      const edge = object(connection);
      if (!edge) continue;
      const start = positions.get(edge.fromNode), end = positions.get(edge.toNode);
      if (!start || !end) continue;
      const line = document.createElementNS(canvas.namespaceURI, 'path');
      line.setAttribute('d', `M ${start.x} ${start.y} C 0 ${start.y}, 0 ${end.y}, ${end.x} ${end.y}`);
      canvas.append(line);
    }
    for (const [id, point] of positions) {
      const label = document.createElementNS(canvas.namespaceURI, 'text');
      label.setAttribute('x', String(point.x + 4));
      label.setAttribute('y', String(point.y));
      label.textContent = String(id);
      canvas.append(label);
    }
    graph.append(canvas);
    if (!plugin()?.builtin && nodes.length > 1) {
      const connection = document.createElement('div');
      connection.className = 'stage4-actions';
      const from = document.createElement('select');
      const to = document.createElement('select');
      from.setAttribute('aria-label', t('stage4.fromNode'));
      to.setAttribute('aria-label', t('stage4.toNode'));
      for (const id of positions.keys()) {
        from.add(new Option(String(id)));
        to.add(new Option(String(id)));
      }
      to.selectedIndex = 1;
      const add = document.createElement('button');
      add.type = 'button';
      add.textContent = t('stage4.connect');
      add.onclick = () => {
        const path = [selectedRule, 'edges', edges.length];
        const order = edges.reduce<number>((highest, entry) => {
          const edge = object(entry);
          return edge?.fromNode === from.value && edge.fromPort === 'next' && typeof edge.order === 'number' ?
            Math.max(highest, edge.order + 1) : highest;
        }, 0);
        changes.set(JSON.stringify(path), {path, value: {fromNode: from.value, fromPort: 'next', toNode: to.value, toPort: 'in', order}});
        controls();
        render();
        scheduleTrial();
      };
      connection.append(from, to, add);
      graph.append(connection);
    }
    const network = document.createElement('div');
    network.className = 'stage4-fields';
    nodes.forEach((entry, index) => {
      const item = object(entry);
      if (!item) return;
      const card = document.createElement('section');
      const heading = document.createElement('strong');
      heading.textContent = `${item.id} · ${item.op}`;
      card.append(heading);
      edges.forEach((connection, edgeIndex) => {
        const edge = object(connection);
        if (!edge || edge.fromNode !== item.id) return;
        const label = `${edge.fromPort} → ${edge.toNode}.${edge.toPort}`;
        for (const [key, value] of Object.entries(edge)) editField(card, `${label} · ${key}`, [selectedRule, 'edges', edgeIndex, key], value);
      });
      if (item.params !== undefined) editField(card, 'params', [selectedRule, 'nodes', index, 'params'], item.params);
      network.append(card);
    });
    graph.append(network);
  }

  async function loadFile(): Promise<void> {
    changes.clear();
    selectedRule = 0;
    opened = null;
    trialVersion++;
    trialOutput.textContent = '';
    render();
    if (plugin() && fileSelect.value) opened = await call<RuleFile>('read', pluginSelect.value, fileSelect.value);
    render();
    scheduleTrial();
  }

  async function selectPlugin(file = ''): Promise<void> {
    const entry = plugin();
    enabled.checked = Boolean(entry?.enabled);
    fileSelect.replaceChildren();
    for (const [name, files] of Object.entries(entry?.contributes ?? {})) {
      for (const path of files) {
        const option = new Option(`${path} · ${name}`, path);
        option.dataset.kind = name;
        fileSelect.add(option);
      }
    }
    if (Array.from(fileSelect.options).some(option => option.value === file)) fileSelect.value = file;
    await loadFile();
  }

  async function refresh(errors: Issue[] = []): Promise<void> {
    const previous = pluginSelect.value;
    const file = fileSelect.value;
    plugins = await call<Plugin[]>('list');
    pluginSelect.replaceChildren(...plugins.map(entry => new Option(entry.name ?? entry.id, entry.id)));
    if (plugins.some(entry => entry.id === previous)) pluginSelect.value = previous;
    issues([...errors, ...plugins.flatMap(entry => entry.error ? [entry.error] : [])]);
    await selectPlugin(file);
  }

  async function trial(): Promise<void> {
    const rules = draft();
    const rule = Array.isArray(rules) ? object(rules[selectedRule]) : undefined;
    if (!rule || kind() === 'history') return;
    const version = ++trialVersion;
    try {
      const parsed: Json = JSON.parse(trialInput.value || '{}');
      const result = await call<Trial>('trial', pluginSelect.value, kind(), rule.id, parsed, rule);
      if (version === trialVersion) {
        const {diagnostics, ...details} = result;
        trialOutput.textContent = [
          JSON.stringify(details, null, 2),
          ...diagnostics?.map(entry => `${entry.field} · ${t(entry.key ?? `stage4.ruleDiagnostic.${'invalidData'}`)}`) ?? [],
        ].join('\n');
      }
    } catch (error) {
      if (version === trialVersion) trialOutput.textContent = error instanceof SyntaxError ? t('stage4.invalidJson') : String(error);
    }
  }

  function scheduleTrial(): void {
    trialVersion++;
    clearTimeout(trialTimer);
    trialTimer = window.setTimeout(() => void trial(), 250);
  }

  function syncReload(): void {
    if (!pendingReload || busy || !dialog.open) return;
    const result = pendingReload;
    pendingReload = undefined;
    if (changes.size || dialog.contains(document.activeElement) &&
        (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement)) {
      issues(result.errors);
      return;
    }
    void run(() => refresh(result.errors));
  }

  window.studio?.onRulePluginsChanged?.(result => {
    pendingReload = result;
    syncReload();
  });

  function setGraphMode(showGraph: boolean): void {
    list.hidden = showGraph;
    graph.hidden = !showGraph;
    listButton.setAttribute('aria-pressed', String(!showGraph));
    graphButton.setAttribute('aria-pressed', String(showGraph));
  }

  listButton.onclick = () => setGraphMode(false);
  graphButton.onclick = () => setGraphMode(true);
  pluginSelect.onchange = () => void run(() => selectPlugin());
  fileSelect.onchange = () => void run(loadFile);
  enabled.onchange = () => void run(async () => {
    const result = await call<Reload>('enabled', pluginSelect.value, enabled.checked);
    await refresh(result.errors);
  });
  node('re-reload').onclick = () => void run(async () => {
    const result = await call<Reload>('reload');
    await refresh(result.errors);
  });
  save.onclick = () => void run(async () => {
    const result = await call<Reload>('edit', pluginSelect.value, fileSelect.value, Array.from(changes.values()), opened?.text);
    issues(result.errors);
    if (result.ok) await loadFile();
  });
  node('re-discard').onclick = () => void run(loadFile);
  trialButton.onclick = () => void trial();
  trialInput.oninput = scheduleTrial;

  export function open(): void {
    dialog.showModal();
    if (!changes.size) void run(async () => {
      const result = await call<Reload>('reload');
      await refresh(result.errors);
    });
  }
}

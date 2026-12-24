namespace EditorCore {
  interface DocSessionMeta {
    rev: string;
    packSource: string;
    projectId?: string;
    sourceRevision?: string;
    projectEntries: ModelProjectEntry[];
    hiddenIds: Set<string>;
    activeSlot: string;
    selectedId: string | null;
    selectedFace: ModelFace;
  }

  interface ModelViewState {
    viewId: string;
    docId: string;
    viewIndex: number;
    host: HTMLDivElement;
    viewport: CreatorViewportController;
    interactionMode: CreatorInteractionMode;
    referenceOnly?: boolean;
  }

  type ExtendedOpenedModelPayload = OpenedModelPayload & {
    source?: string | null;
    projectId?: string;
    sourceRevision?: string;
    projectEntries?: ModelProjectEntry[];
  };

  type ExtendedModelDocumentSummary = ModelDocumentSummary & {
    packSource?: string | null;
    projectEntries?: ModelProjectEntry[];
  };

  type ModelNotesRef = ModelResourceRef & Pick<ProjectNotesDrawer.Ref, 'frameId'>;

  const ALL_FACES: readonly ModelFace[] = ['north', 'south', 'east', 'west', 'up', 'down'];
  const FACE_LABEL_KEYS: Record<ModelFace, string> = {
    north: 'creator.uv.faceN',
    south: 'creator.uv.faceS',
    east: 'creator.uv.faceE',
    west: 'creator.uv.faceW',
    up: 'creator.uv.faceU',
    down: 'creator.uv.faceD'
  };

  const CLONE_CAMERAS: readonly ModelCamera[] = [
    { kind: 'ortho', axis: 'north', target: [0, 8, 0], span: 26 },
    { kind: 'ortho', axis: 'east', target: [0, 8, 0], span: 26 },
    { kind: 'ortho', axis: 'up', target: [0, 8, 0], span: 26 },
    { kind: 'free', target: [0, 8, 0], yaw: 45, pitch: 25, distance: 38 }
  ];

  const EYE_OPEN_SVG = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4z"/><circle cx="8" cy="8" r="1.8"/></svg>';
  const EYE_CLOSED_SVG = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 2.5l11 11M4.5 5.2C2.9 6.3 1.8 8 1.8 8s2.4 4 6.2 4c1.2 0 2.3-.3 3.2-.9M6.7 4.2c.4-.1.9-.2 1.3-.2 3.8 0 6.2 4 6.2 4s-.7 1.2-1.9 2.3"/></svg>';

  function tr(key: string, fallback: string, vars?: Record<string, string | number>): string {
    const fn = typeof window !== 'undefined' ? window.i18n?.t : undefined;
    if (!fn) return fallback;
    const out = fn(key, vars);
    return out && out !== key ? out : fallback;
  }

  function decodeBase64Png(base64: string, fallbackW: number, fallbackH: number): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
    return new Promise(resolve => {
      const w = Math.max(1, fallbackW || 64);
      const h = Math.max(1, fallbackH || 64);
      if (!base64) {
        resolve({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
        return;
      }
      const img = new Image();
      img.onload = () => {
        const iw = img.naturalWidth || w;
        const ih = img.naturalHeight || h;
        const cv = document.createElement('canvas');
        cv.width = iw;
        cv.height = ih;
        const ctx = cv.getContext('2d');
        if (!ctx) {
          resolve({ width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) });
          return;
        }
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0);
        resolve({ width: iw, height: ih, data: new Uint8ClampedArray(ctx.getImageData(0, 0, iw, ih).data) });
      };
      img.onerror = () => resolve({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
      img.src = `data:image/png;base64,${base64}`;
    });
  }

  function encodeRgbaToBase64Png(data: Uint8ClampedArray, width: number, height: number): string {
    if (!width || !height) return '';
    const cv = document.createElement('canvas');
    cv.width = width;
    cv.height = height;
    const ctx = cv.getContext('2d');
    if (!ctx) return '';
    const img = ctx.createImageData(width, height);
    img.data.set(data.subarray(0, width * height * 4));
    ctx.putImageData(img, 0, 0);
    const url = cv.toDataURL('image/png');
    const idx = url.indexOf(',');
    return idx >= 0 ? url.slice(idx + 1) : '';
  }

  function listSlotsForDoc(doc: ModelDocumentSummary): string[] {
    const set = new Set<string>();
    for (const k of Object.keys(doc.entry.slots || {})) set.add(k);
    for (const k of Object.keys(doc.ir.textures || {})) set.add(k);
    if (!set.size) set.add('layer0');
    return Array.from(set);
  }

  function normalizeMatchPath(value: string | null | undefined): string {
    return (value || '').trim().replaceAll('\\', '/').replace(/^\.\/+/, '').replace(/^\/+/, '').toLowerCase();
  }

  function normalizePackSource(source: string | null | undefined): string {
    if (source?.startsWith('bedrock:')) return source;
    return (source || 'pack').trim().toLowerCase() || 'pack';
  }

  function getPrimaryTextureKey(entry: ModelProjectEntry | undefined): string {
    if (!entry?.slots) return '';
    const preferred = entry.slots.layer0?.png || entry.slots['0']?.png;
    if (preferred) return normalizeMatchPath(preferred);
    for (const sheet of Object.values(entry.slots)) {
      if (sheet?.png) return normalizeMatchPath(sheet.png);
    }
    return '';
  }

  function round1(n: number): number {
    return Math.round(n * 100) / 100;
  }

  function mapEditorToolTo3d(toolName: string): CreatorPaintTool {
    if (toolName === 'eraser') return 'eraser';
    if (toolName === 'eyedropper') return 'eyedropper';
    if (toolName === 'fill') return 'fill';
    return 'pencil';
  }

  function initCreatorWorkspace(): void {
    const hubMount = document.getElementById('creator-hub-mount');
    const newDialog = document.querySelector<HTMLDialogElement>('#creator-new-dialog')!;
    const modelDialog = document.querySelector<HTMLDialogElement>('#creator-model-dialog')!;
    const addMenu = document.getElementById('creator-add-menu')!;
    const newActions = document.getElementById('creator-new-actions')!;
    const openActions = document.getElementById('creator-open-actions')!;
    const presetGrid = document.getElementById('creator-preset-grid')!;
    const presetSearch = document.querySelector<HTMLInputElement>('#creator-preset-search')!;
    const modelPanelEl = document.getElementById('wb-model-panel');
    const statusMetricsEl = document.getElementById('creator-status-metrics');
    let pageActive = !document.getElementById('draw-workbench')?.closest('[hidden]');
    if (!hubMount || !modelPanelEl) return;

    const metaMap = new Map<string, DocSessionMeta>();
    const modelViews = new Map<string, ModelViewState>();
    const docLinked2dKeys = new Map<string, Set<string>>();
    let viewSequence = 0;
    let activeViewId: string | null = null;
    let activeDocId: string | null = null;
    let gizmoTool: CreatorGizmoTool = 'move';
    const templateCamera: ModelCamera = { kind: 'free', target: [0, 8, 0], yaw: -135, pitch: 45, distance: 38 };
    const templateCount = document.getElementById('creator-template-count')!;
    const versionFilter = document.querySelector<HTMLSelectElement>('#creator-template-version-filter')!;
    const kindFilter = document.querySelector<HTMLElement>('#creator-template-kind-filter')!;
    let galleryKind = '';
    const templateSources = document.getElementById('creator-template-sources')!;
    type SourceRow = { ref: ModelArchiveSourceRef; key?: string; label?: string; cached: boolean; root?: string | null; roots?: string[];
      reason?: string | null; downloadable?: boolean; cacheState?: 'missing' | 'select-root' | 'ready' | 'invalid' };
    type GallerySource = CreatorEdition | 'netease';
    const sourceCatalogs = new Map<GallerySource, SourceRow[]>();
    const sourceChoices = new Map<GallerySource, SourceRow>();
    const archiveFamilies = new Map<GallerySource, CreatorTemplateFamily[]>();
    const loadingSources = new Set<GallerySource>();
    const sourceErrors = new Map<GallerySource, string>();
    const templateSettings = document.getElementById('creator-template-settings')!;
    const templateHeading = document.getElementById('creator-template-heading')!;
    const templateFamilyNameLabel = document.getElementById('creator-template-family-name')!;
    const templateVersionBadge = document.getElementById('creator-template-version-badge')!;
    const outerToggle = document.querySelector<HTMLInputElement>('#creator-template-outer')!;
    const skinPartControls = document.createElement('span');
    const skinPartsByEdition: Record<CreatorEdition, Set<SkinPart>> = { java: new Set(), bedrock: new Set() };
    outerToggle.closest('label')?.after(skinPartControls);
    const spinToggle = document.querySelector<HTMLInputElement>('#creator-template-spin')!;
    const createTemplate = document.querySelector<HTMLButtonElement>('#creator-template-create')!;
    const templateStatus = document.getElementById('creator-template-status')!;
    let galleryEdition: CreatorEdition = 'java';
    let gallerySource: GallerySource = 'java';
    const gallerySelection = new Map<GallerySource, { familyId: string; variantId: string }>();
    const visibleTemplateVersions = new Set<string>();
    let templateEdition: CreatorEdition = 'java';
    let templateFamily: CreatorTemplateFamily | undefined;
    let templateVersion: CreatorTemplateVersion | undefined;
    let textureMode: CreatorTextureMode = 'original';
    let textureVariant = '';
    let creating = false;
    let dialogSessionId = 0;
    let previewReady = false;
    let previewSerial = 0;
    let spinFrame = 0;
    let previewModel: ModelIR | null = null;
    let previewSurfaces = new Map<string, ModelTextureSurface>();
    let templateViewport: CreatorViewportController | undefined;
    let thumbnailModel: ModelIR | null = null;
    let thumbnailSurfaces = new Map<string, ModelTextureSurface>();
    const thumbnailCanvas = document.createElement('canvas');
    let thumbnailRenderer: ModelViewportInstance | undefined;
    const thumbnails = new Map<string, Promise<string>>();
    const pendingThumbnails = new Map<Element, CreatorTemplateVersion>();
    const visibleThumbnails = new Set<Element>();
    let thumbnailFrame = 0;
    let thumbnailScheduleKind: 'none' | 'timeout' | 'idle' | 'raf' = 'none';
    const cancelThumbnailSchedule = () => {
      if (!thumbnailFrame) return;
      if (thumbnailScheduleKind === 'timeout') clearTimeout(thumbnailFrame);
      else if (thumbnailScheduleKind === 'idle') (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(thumbnailFrame);
      else if (thumbnailScheduleKind === 'raf') cancelAnimationFrame(thumbnailFrame);
      thumbnailFrame = 0;
      thumbnailScheduleKind = 'none';
    };
    let thumbnailsInFlight = 0;
    const thumbnailObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && pendingThumbnails.has(entry.target)) visibleThumbnails.add(entry.target);
        else visibleThumbnails.delete(entry.target);
      }
      scheduleThumbnails();
    }, { root: presetGrid, rootMargin: '112px 0px' });
    let hoveredHit: ModelRayHit | null = null;
    let statusNotice = '';
    let presetsCache: CreatorTemplateFamily[] = [];
    let miniPreviewCounter = 0;

    function getMeta(doc: ModelDocumentSummary): DocSessionMeta {
      let meta = metaMap.get(doc.docId);
      if (!meta) {
        const slots = listSlotsForDoc(doc);
        const ext = doc as ExtendedModelDocumentSummary;
        meta = {
          rev: '',
          packSource: normalizePackSource(ext.packSource),
          projectEntries: Array.isArray(ext.projectEntries) ? [...ext.projectEntries] : [],
          hiddenIds: new Set(doc.entry.hiddenIds ?? []),
          activeSlot: slots[0] || 'layer0',
          selectedId: doc.ir.cubes[0]?.id ?? doc.ir.bones[0]?.id ?? null,
          selectedFace: 'north'
        };
        metaMap.set(doc.docId, meta);
      }
      return meta;
    }

    function getDocPackSource(doc: ModelDocumentSummary): string {
      const ext = doc as ExtendedModelDocumentSummary;
      if (typeof ext.packSource === 'string' && ext.packSource.trim()) return normalizePackSource(ext.packSource);
      return normalizePackSource(metaMap.get(doc.docId)?.packSource);
    }

    function getDocProjectEntries(doc: ModelDocumentSummary): ModelProjectEntry[] {
      const ext = doc as ExtendedModelDocumentSummary;
      if (Array.isArray(ext.projectEntries) && ext.projectEntries.length) return ext.projectEntries;
      return metaMap.get(doc.docId)?.projectEntries ?? [];
    }

    function viewsForDoc(docId: string): ModelViewState[] {
      return Array.from(modelViews.values()).filter(v => v.docId === docId);
    }

    function getActiveView(): ModelViewState | null {
      if (activeViewId && modelViews.has(activeViewId)) return modelViews.get(activeViewId)!;
      const first = modelViews.values().next().value;
      return first ?? null;
    }

    function getActiveDoc(): ModelDocumentSummary | null {
      const view = getActiveView();
      const docId = view?.docId ?? activeDocId;
      if (!docId) return null;
      return CreatorCore.getDocument(docId);
    }

    function runtimeTextureKey(doc: ModelDocumentSummary, slot: string, rawKey?: string | null): string {
      if (doc.mode === 'pack') {
        const root = normalizeMatchPath(doc.projectRoot);
        const ver = doc.packVersion || '';
        const src = getDocPackSource(doc);
        const resKey = normalizeMatchPath(rawKey || doc.entry.slots[slot]?.png || doc.ir.textures[slot] || slot);
        return `pack://${root}|${ver}|${src}|${resKey}`;
      }
      return `model://${doc.docId}/${slot}`;
    }

    function hasLinked2dTabs(docId: string): boolean {
      const keys = docLinked2dKeys.get(docId);
      if (!keys || !keys.size) return false;
      for (const key of Array.from(keys)) {
        if (window.pixelEditor?.hasOpenTab(key)) return true;
        keys.delete(key);
      }
      if (!keys.size) docLinked2dKeys.delete(docId);
      return false;
    }

    function trackLinked2dKey(docId: string, key: string): void {
      let set = docLinked2dKeys.get(docId);
      if (!set) {
        set = new Set<string>();
        docLinked2dKeys.set(docId, set);
      }
      set.add(key);
    }

    function untrackLinked2dKey(docId: string, key: string): void {
      const set = docLinked2dKeys.get(docId);
      if (!set) return;
      set.delete(key);
      if (!set.size) docLinked2dKeys.delete(docId);
    }

    function releaseDocIfOrphaned(docId: string): void {
      if (viewsForDoc(docId).length > 0 || hasLinked2dTabs(docId)) return;
      const fresh = CreatorCore.getDocument(docId);
      if (fresh?.sessionId) {
        void window.workbench?.models.close({ sessionId: fresh.sessionId }).catch(() => {});
      }
      for (const key of slotAse.keys()) if (key.startsWith(`${docId}\0`)) slotAse.delete(key);
      for (const key of slotProjects.keys()) if (key.startsWith(`${docId}\0`)) slotProjects.delete(key);
      window.pixelEditor?.releaseModelPixels(docId);
      CreatorCore.closeDocument(docId);
      metaMap.delete(docId);
      docLinked2dKeys.delete(docId);
      if (activeDocId === docId) {
        activeDocId = getActiveView()?.docId ?? CreatorCore.listDocuments()[0]?.docId ?? null;
      }
    }

    function renderSubbar(): void {
      for (const doc of CreatorCore.listDocuments()) syncDocTabs(doc.docId);
      renderModelPanel();
    }

    function syncHiddenFromDoc(doc: ModelDocumentSummary): void {
      const meta = getMeta(doc);
      const hidden = doc.entry.hiddenIds ?? [];
      meta.hiddenIds = new Set(hidden);
      for (const view of viewsForDoc(doc.docId)) {
        view.viewport.setHidden(hidden);
      }
    }

    function syncDocTabs(docId: string): void {
      for (const view of viewsForDoc(docId)) {
        window.pixelEditor?.updateModelViewTab(view.viewId);
      }
    }

    function gizmoSelection(doc: ModelDocumentSummary, id: string | null): string | null {
      return doc.ir.cubes.some(cube => cube.id === id) || doc.ir.bones.some(bone => bone.id === id) ? id : null;
    }

    function selectGeometry(doc: ModelDocumentSummary, id: string | null, face?: ModelFace): void {
      const meta = getMeta(doc);
      meta.selectedId = id;
      const skinPart = id && Object.values(doc.ir.skinLayers?.parts ?? {})
        .find(part => part.boneId === id || part.cubeIds.includes(id));
      if (skinPart) meta.activeSlot = skinPart.textureSlot;
      if (face) meta.selectedFace = face;
      const target = gizmoSelection(doc, id);
      for (const view of viewsForDoc(doc.docId)) {
        view.viewport.setGizmoMode(view.interactionMode === 'edit' ? gizmoTool : 'none', target);
      }
      renderModelPanel();
      window.pixelEditor?.redrawAllCanvases();
    }

    function syncStatusBar(): void {
      if (!statusMetricsEl) return;
      const doc = getActiveDoc();
      if (!pageActive || !doc || !activeViewId) {
        statusMetricsEl.hidden = true;
        statusMetricsEl.textContent = '';
        return;
      }
      const meta = getMeta(doc);
      const surf = CreatorCore.getSlotSurface(doc.docId, meta.activeSlot);
      const w = surf?.width ?? doc.ir.uvSize[0];
      const h = surf?.height ?? doc.ir.uvSize[1];
      const parts: string[] = [
        tr('creator.status.modelStats', '方块: {cubes} · 骨骼: {bones} · 贴图: {w}×{h}', {
          cubes: doc.ir.cubes.length,
          bones: doc.ir.bones.length,
          w,
          h
        })
      ];
      if (hoveredHit && hoveredHit.modelId === doc.docId) {
        parts.unshift(tr('creator.status.texel', '纹素 X: {x}  Y: {y}', { x: hoveredHit.pixelX, y: hoveredHit.pixelY }));
      }
      if (statusNotice) {
        parts.push(statusNotice);
      } else if (doc.dirty) {
        parts.push(tr('creator.status.unsaved', '未保存修改'));
      }
      statusMetricsEl.textContent = parts.join('  ·  ');
      statusMetricsEl.hidden = false;
    }

    function findExistingFormalDoc(payload: ExtendedOpenedModelPayload, requestSource?: string): ModelDocumentSummary | null {
      const normRoot = normalizeMatchPath(payload.projectRoot);
      const normModel = normalizeMatchPath(payload.modelPath || payload.entry?.model);
      const normSource = normalizePackSource(requestSource ?? payload.source);
      const payloadPrimaryTex = getPrimaryTextureKey(payload.entry);
      return CreatorCore.listDocuments().find(doc => {
        if (doc.mode !== payload.mode) return false;
        if (payload.mode === 'pack') {
          if (
            normalizeMatchPath(doc.projectRoot) !== normRoot ||
            (doc.packVersion || '') !== (payload.packVersion || '') ||
            getDocPackSource(doc) !== normSource
          ) return false;
          const docModel = normalizeMatchPath(doc.modelPath || doc.entry?.model);
          if (normModel) return Boolean(docModel) && docModel === normModel;
          if (payload.entry?.preset?.id) {
            return !docModel && doc.entry?.preset?.id === payload.entry.preset.id && Boolean(payloadPrimaryTex) && getPrimaryTextureKey(doc.entry) === payloadPrimaryTex;
          }
          return false;
        }
        if (payload.mode === 'project') {
          return Boolean(normRoot) && normalizeMatchPath(doc.projectRoot) === normRoot && Boolean(payload.entry?.id) && doc.entry?.id === payload.entry.id;
        }
        if (payload.mode === 'file') {
          return Boolean(normModel) && normalizeMatchPath(doc.modelPath) === normModel;
        }
        return false;
      }) ?? null;
    }

    function collectSlotTexturesForSave(
      doc: ModelDocumentSummary,
      includeAllSlots: boolean,
      extraTextures?: Record<string, ModelTextureWrite>,
      preservedSlots?: ReadonlySet<string>
    ): Record<string, ModelTextureWrite> {
      const out: Record<string, ModelTextureWrite> = {};
      const slots = includeAllSlots
        ? listSlotsForDoc(doc)
        : (typeof CreatorCore.getDirtySlots === 'function' ? CreatorCore.getDirtySlots(doc.docId) : listSlotsForDoc(doc));
      for (const slot of slots) {
        if (preservedSlots?.has(slot)) continue;
        const surf = CreatorCore.getSlotSurface(doc.docId, slot);
        if (!surf) continue;
        const bridged = !surf.detachedFromBridge && surf.textureKey ? EditorCore.PixelSurfaceBridge?.exportPngBase64?.(surf.textureKey) : null;
        if (bridged) {
          out[slot] = { pngBytesBase64: bridged };
        } else if (surf.data.length) {
          const b64 = encodeRgbaToBase64Png(surf.data, surf.width, surf.height);
          if (b64) out[slot] = { pngBytesBase64: b64 };
        }
      }
      if (extraTextures) {
        for (const [slot, payload] of Object.entries(extraTextures)) {
          if (!preservedSlots?.has(slot) && payload?.pngBytesBase64) out[slot] = payload;
        }
      }
      return out;
    }

    async function prepareModelTextures(doc: ModelDocumentSummary, mode: ModelDocumentSummary['mode'], includeAllSlots: boolean,
      extraTextures?: Record<string, ModelTextureWrite>) {
      const editor = window.pixelEditor;
      const preservedSlots = new Set<string>();
      if (doc.mode === 'project' && mode === 'project') {
        for (const { code, vars } of doc.diagnostics) {
          if (code === 'missingSlotProject' && vars?.preservable === 1 && typeof vars.slot === 'string') {
            preservedSlots.add(vars.slot);
          }
        }
      }
      const prepared = new Map<string, ModelSlotSave>();
      if (editor) for (const slot of listSlotsForDoc(doc)) {
        if (preservedSlots.has(slot)) continue;
        const surface = CreatorCore.getSlotSurface(doc.docId, slot);
        if (!surface || !editor.hasDirtyModelSlots(doc.docId, surface.textureKey) &&
            !(mode === 'project' && includeAllSlots &&
              (slotAse.has(`${doc.docId}\0${surface.textureKey}`) || doc.entry.slots[slot]?.rpmtex))) continue;
        const snapshot = await editor.prepareModelSlotSave(surface.textureKey, mode, mode === 'project');
        if (!snapshot) return null;
        prepared.set(slot, snapshot);
      }
      const textures = collectSlotTexturesForSave(doc, includeAllSlots, extraTextures, preservedSlots);
      for (const [slot, snapshot] of prepared) textures[slot] = mode === 'project' && snapshot.snapshot
        ? { ...snapshot.payload, rpmtex: structuredClone(snapshot.snapshot) } : snapshot.payload;
      const commits = Object.keys(textures).map(slot => {
        const snapshot = prepared.get(slot);
        const baseline = CreatorCore.captureSlotBaseline?.(doc.docId, slot, snapshot?.pixels);
        const surface = CreatorCore.getSlotSurface?.(doc.docId, slot);
        return () => {
          baseline?.();
          const rpmtex = textures[slot].rpmtex;
          if (surface && rpmtex) slotProjects.set(`${doc.docId}\0${surface.textureKey}`, rpmtex);
          if (surface && snapshot?.payload.ase) slotAse.set(`${doc.docId}\0${surface.textureKey}`, snapshot.payload.ase);
          else if (surface && snapshot?.payload.flatten) slotAse.delete(`${doc.docId}\0${surface.textureKey}`);
          snapshot?.commit();
        };
      });
      return { textures, commit: () => commits.forEach(commit => commit()) };
    }

    async function saveActiveModel(
      targetDocId?: string,
      extraTextures?: Record<string, ModelTextureWrite>
    ): Promise<boolean> {
      const doc = targetDocId ? CreatorCore.getDocument(targetDocId) : getActiveDoc();
      const modelsApi = window.workbench?.models;
      if (!doc || !modelsApi) return false;
      if (notifyBlockedModelSave(doc, doc.mode === 'project', extraTextures)) return false;
      const docId = doc.docId;
      if (
        !doc.sessionId ||
        doc.mode === 'preset' ||
        (doc.mode === 'file' && !doc.modelPath) ||
        (doc.mode === 'project' && !doc.projectRoot)
      ) {
        return saveAsActiveModel('project', docId, extraTextures);
      }
      const meta = getMeta(doc);
      const savedAtRevision = doc.revision;
      const entry: ModelProjectEntry = { ...doc.entry, hiddenIds: Array.from(meta.hiddenIds) };
      const prepared = await prepareModelTextures(doc, doc.mode, false, extraTextures);
      if (!prepared) return false;
      const { textures } = prepared;
      const res = await modelsApi.save({
        sessionId: doc.sessionId,
        expectedRev: meta.rev || undefined,
        ir: doc.ir,
        entry,
        textures
      });
      if (!res.ok) {
        const isSaveAsRequired =
          res.code === 'SAVE_AS_REQUIRED' ||
          res.code === 'saveAsRequired' ||
          res.messageKey === 'model.error.saveAsRequired';
        if (isSaveAsRequired) {
          if (!CreatorCore.getDocument(docId)) return false;
          const saved = await saveAsActiveModel('project', docId, extraTextures);
          if (!saved) {
            statusNotice = tr('creator.status.saveAsRequiredCanceled', '当前模型几何修改需另存为独立项目，已保留未保存更改');
            syncStatusBar();
          }
          return saved;
        }
        statusNotice = res.message || tr(res.messageKey, res.code);
        syncStatusBar();
        return false;
      }
      const latestDoc = CreatorCore.getDocument(docId);
      if (!latestDoc) return false;
      meta.rev = res.value.rev;
      const hasNewerEdits = latestDoc.revision !== savedAtRevision;
      CreatorCore.markSaved(docId, {
        sessionId: res.value.sessionId,
        mode: res.value.mode,
        projectRoot: res.value.projectRoot,
        modelPath: res.value.modelPath,
        savedAtRevision,
        ...(hasNewerEdits ? {} : { ir: res.value.ir, entry: res.value.entry })
      });
      prepared.commit();
      statusNotice = tr('creator.status.saved', '已保存');
      renderSubbar();
      syncStatusBar();
      return true;
    }

    async function saveAsActiveModel(
      targetKind: Parameters<WorkbenchModelsBridge['saveAs']>[0]['targetKind'],
      targetDocId?: string,
      extraTextures?: Record<string, ModelTextureWrite>
    ): Promise<boolean> {
      const docId = targetDocId ?? activeDocId ?? getActiveDoc()?.docId;
      const doc = docId ? CreatorCore.getDocument(docId) : null;
      const modelsApi = window.workbench?.models;
      if (!docId || !doc || !modelsApi) return false;
      if (notifyBlockedModelSave(doc, doc.mode === 'project' && targetKind === 'project' && doc.ir.format === doc.entry.format, extraTextures)) return false;
      if (targetKind !== 'project' && doc.entry.overlays?.length) {
        statusNotice = tr('creator.overlay.exportFromPanel', 'Use the Overlays panel to export individual parts or merge them.');
        syncStatusBar();
        return false;
      }
      const meta = getMeta(doc);
      const savedAtRevision = doc.revision;
      const entry: ModelProjectEntry = { ...doc.entry, hiddenIds: Array.from(meta.hiddenIds) };
      const prepared = await prepareModelTextures(doc, targetKind === 'project' ? 'project' : 'file', true, extraTextures);
      if (!prepared) return false;
      const { textures } = prepared;
      const res = await modelsApi.saveAs({
        sessionId: doc.sessionId || undefined,
        targetKind,
        name: doc.title,
        ir: doc.ir,
        entry,
        textures
      });
      if (!res.ok) {
        statusNotice = res.message || tr(res.messageKey, res.code);
        syncStatusBar();
        return false;
      }
      if (!res.value) return false;
      const latestDoc = CreatorCore.getDocument(docId);
      if (!latestDoc) return false;
      meta.rev = res.value.rev;
      const hasNewerEdits = latestDoc.revision !== savedAtRevision;
      CreatorCore.markSaved(docId, {
        sessionId: res.value.sessionId,
        mode: res.value.mode,
        projectRoot: res.value.projectRoot,
        modelPath: res.value.modelPath,
        savedAtRevision,
        ...(hasNewerEdits ? {} : { ir: res.value.ir, entry: res.value.entry })
      });
      prepared.commit();
      statusNotice = tr('creator.status.saved', '已保存');
      renderSubbar();
      syncStatusBar();
      return true;
    }

    function modelDiagnosticText(diagnostic: ModelDiagnostic): string {
      const key = ['missingBlockDefinition', 'blockstateUvLockPreview', 'missingSlotProject'].includes(diagnostic.code)
        ? `creator.diagnostic.${diagnostic.code}` : diagnostic.messageKey;
      return tr(key, diagnostic.code, diagnostic.vars);
    }

    function notifyBlockedModelSave(doc: ModelDocumentSummary, preserveAse = false, extraTextures?: Record<string, ModelTextureWrite>): boolean {
      const dirtySlots = preserveAse ? new Set(CreatorCore.getDirtySlots?.(doc.docId) ?? (doc.dirty ? listSlotsForDoc(doc) : [])) : undefined;
      const diagnostic = doc.diagnostics.find(item => {
        if (item.code === 'blockstateUvLockPreview') return true;
        if (item.code !== 'missingSlotProject') return false;
        const slot = item.vars?.slot;
        if (!preserveAse || item.vars?.preservable !== 1 || typeof slot !== 'string') return true;
        const surface = CreatorCore.getSlotSurface(doc.docId, slot);
        return dirtySlots?.has(slot) || Boolean(extraTextures?.[slot]) ||
          Boolean(surface && window.pixelEditor?.hasDirtyModelSlots(doc.docId, surface.textureKey));
      });
      if (!diagnostic) return false;
      statusNotice = modelDiagnosticText(diagnostic);
      syncStatusBar();
      return true;
    }

    async function closeModelDoc(docId: string): Promise<boolean> {
      const doc = CreatorCore.getDocument(docId);
      if (!doc) return true;
      if (!await confirmModelDocument(doc)) return false;
      for (const v of viewsForDoc(docId)) {
        await window.pixelEditor?.closeModelViewTab(v.viewId, true);
      }
      for (const key of Array.from(docLinked2dKeys.get(docId) ?? [])) {
        await window.pixelEditor?.closeTabByKey(key, true);
      }
      releaseDocIfOrphaned(docId);
      return true;
    }

    const slotAse = new Map<string, ModelAseDocument>();
    const slotProjects = new Map<string, TextureProjectSnapshot>();

    function hydrateNativeSlot(doc: ModelDocumentSummary, slot: string, textureKey: string,
      pixels: Pick<ModelTextureSurface, 'width' | 'height' | 'data'>, source?: TextureProjectSnapshot | ModelAseDocument): void {
      if (!source && doc.mode === 'pack') return;
      if (!source) {
        const { width, height, data } = pixels;
        source = { doc: {
          width, height,
          layers: [{ id: 'base', name: slot, parentId: null, kind: 'layer', visible: true, locked: false, opacity: 1, blend: 'normal' }],
          frames: [{ id: 'frame', durationMs: 200 }], tags: [],
          cels: [{ layerId: 'base', frameId: 'frame', bufferId: 'pixels', x: 0, y: 0, opacity: 1 }],
          buffers: [{ id: 'pixels', width, height, rgba: new Uint8ClampedArray(data) }],
        } };
      }
      const cacheKey = `${doc.docId}\0${textureKey}`;
      if ('doc' in source) slotProjects.set(cacheKey, source);
      else slotAse.set(cacheKey, source);
      window.pixelEditor?.hydrateModelPixels(textureKey, { docId: doc.docId, slot,
        packRoot: doc.mode === 'pack' ? doc.projectRoot : null, packVersion: doc.packVersion }, structuredClone(source));
    }
    let bindingSerial = 0;

    function hasDirtyModelDocument(doc: ModelDocumentSummary): boolean {
      return doc.dirty || Boolean(window.pixelEditor?.hasDirtyModelSlots(doc.docId));
    }

    async function confirmModelDocument(doc: ModelDocumentSummary): Promise<boolean> {
      if (!hasDirtyModelDocument(doc)) return true;
      const decision = await window.pixelEditor?.confirmModelClose(doc.title);
      if (decision === 'discard') return true;
      if (decision !== 'save' || !await saveActiveModel(doc.docId)) return false;
      const fresh = CreatorCore.getDocument(doc.docId);
      return Boolean(fresh && !hasDirtyModelDocument(fresh));
    }

    async function openSlotInNative2d(doc: ModelDocumentSummary, slot: string, splitRight = true): Promise<string|undefined> {
      const missing = doc.diagnostics.find(item => item.code === 'missingSlotProject' && item.vars?.slot === slot);
      if (missing) {
        statusNotice = modelDiagnosticText(missing);
        syncStatusBar();
        return;
      }
      const editor = window.pixelEditor;
      if (!editor) return;
      const surf = CreatorCore.getSlotSurface(doc.docId, slot);
      if (!surf) return;
      if (!surf.detachedFromBridge && doc.mode === 'pack' && getDocPackSource(doc) === 'pack') {
        const existingBridge = EditorCore.PixelSurfaceBridge?.getSurface(surf.textureKey);
        if (existingBridge && existingBridge.docKey && existingBridge.docKey !== surf.textureKey && editor.hasOpenTab(existingBridge.docKey)) {
          editor.activateTabByKey(existingBridge.docKey);
          editor.redrawAllCanvases();
          return existingBridge.docKey;
        }
      }
      const b64 = encodeRgbaToBase64Png(surf.data, surf.width, surf.height);
      if (!b64) return;
      const key = surf.textureKey.startsWith('pack://') ? `model://${doc.docId}/${slot}/${++bindingSerial}` : surf.textureKey;
      const ase = slotAse.get(`${doc.docId}\0${surf.textureKey}`);
      const snapshot = slotProjects.get(`${doc.docId}\0${surf.textureKey}`);
      const owner = { docId: doc.docId, slot, packRoot: doc.mode === 'pack' ? doc.projectRoot : null, packVersion: doc.packVersion };
      const displayName = `${doc.title} (${slot})`;
      const opened = await editor.openModelSlotTexture({
        key,
        displayName,
        srcUrl: `data:image/png;base64,${b64}`,
        refUrl: null,
        initWidth: surf.width,
        initHeight: surf.height,
        initDirty: false,
        source: 'local',
        onSave: async () => {}
      }, {
        splitRight,
        owner,
        ase,
        snapshot: snapshot && structuredClone(snapshot),
        onModelSave: () => saveActiveModel(doc.docId),
        onBeforeClose: async () => {
          const fresh = CreatorCore.getDocument(doc.docId);
          if (!fresh) return true;
          const lastView = !viewsForDoc(doc.docId).length && (docLinked2dKeys.get(doc.docId)?.size ?? 0) <= 1;
          if (!editor.hasDirtyModelSlots(doc.docId, key) && !(lastView && fresh.dirty)) return true;
          return confirmModelDocument(fresh);
        },
        onTabDispose: () => {
          const savedSource = slotProjects.get(`${doc.docId}\0${key}`) ?? slotAse.get(`${doc.docId}\0${key}`);
          if (savedSource) editor.hydrateModelPixels(key, owner, structuredClone(savedSource));
          untrackLinked2dKey(doc.docId, key);
          releaseDocIfOrphaned(doc.docId);
          renderModelPanel();
          syncStatusBar();
        }
      });
      if (opened) {
        if (ase) slotAse.set(`${doc.docId}\0${key}`, ase);
        if (snapshot) slotProjects.set(`${doc.docId}\0${key}`, snapshot);
        trackLinked2dKey(doc.docId, key);
        CreatorCore.reconnectSlotSurface(doc.docId, slot, surf.textureKey, key);
      }
      editor.redrawAllCanvases();
      return opened ? key : undefined;
    }

    const PARALLEL_3D_TAB_ID = 'model-view-parallel-3d';
    let parallel3dHost: HTMLDivElement | null = null;
    let parallel3dGrid: HTMLDivElement | null = null;
    const parallel3dEntries = new Map<string, { tile: HTMLDivElement; viewport: CreatorViewportController }>();

    async function saveAllParallel3dModels(): Promise<void> {
      let saved = 0;
      for (const docId of parallel3dEntries.keys()) {
        const fresh = CreatorCore.getDocument(docId);
        if (!fresh) continue;
        await saveActiveModel(docId);
        saved++;
      }
      statusNotice = tr('editor.parallel.savedCount', `已独立保存 ${saved} 个模型`).replace('{count}', String(saved));
      syncStatusBar();
    }

    function addModelToParallel3dScene(doc: ModelDocumentSummary): void {
      const editor = window.pixelEditor;
      if (!editor) return;
      if (!parallel3dHost || !parallel3dGrid) {
        parallel3dHost = document.createElement('div');
        parallel3dHost.className = 'cw-parallel-3d';
        const bar = document.createElement('div');
        bar.className = 'cw-parallel-3d-bar';
        const titleEl = document.createElement('span');
        titleEl.textContent = tr('editor.parallel.modelTitle', '并行绘制（3D 同场景）');
        const saveAllBtn = document.createElement('button');
        saveAllBtn.type = 'button';
        saveAllBtn.className = 'btn-sm primary';
        saveAllBtn.textContent = tr('save', '保存');
        saveAllBtn.onclick = () => { void saveAllParallel3dModels(); };
        bar.append(titleEl, saveAllBtn);
        parallel3dGrid = document.createElement('div');
        parallel3dGrid.className = 'cw-parallel-3d-grid';
        parallel3dHost.append(bar, parallel3dGrid);
        editor.mountModelViewTab({
          id: PARALLEL_3D_TAB_ID,
          docId: doc.docId,
          title: () => tr('editor.parallel.modelTitle', '并行绘制（3D 同场景）'),
          content: parallel3dHost,
          dirty: () => [...parallel3dEntries.keys()].some(id => Boolean(CreatorCore.getDocument(id)?.dirty)),
          onDispose: () => {
            for (const entry of parallel3dEntries.values()) entry.viewport.dispose();
            parallel3dEntries.clear();
            parallel3dHost = null;
            parallel3dGrid = null;
          },
          onActivate: () => {
            const firstId = parallel3dEntries.keys().next().value;
            if (firstId) activeDocId = firstId;
            renderModelPanel();
            syncStatusBar();
          },
        });
      }
      if (!parallel3dEntries.has(doc.docId)) {
        const tile = document.createElement('div');
        tile.className = 'cw-parallel-3d-tile';
        const head = document.createElement('div');
        head.className = 'cw-parallel-3d-tile-head';
        const nameSpan = document.createElement('span');
        nameSpan.textContent = doc.title;
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'icon-btn sm';
        removeBtn.textContent = '×';
        removeBtn.onclick = () => {
          const entry = parallel3dEntries.get(doc.docId);
          if (entry) {
            entry.viewport.dispose();
            entry.tile.remove();
            parallel3dEntries.delete(doc.docId);
          }
        };
        head.append(nameSpan, removeBtn);
        const stage = document.createElement('div');
        stage.className = 'cw-parallel-3d-tile-stage';
        tile.append(head, stage);
        parallel3dGrid.append(tile);
        const vp = createCreatorViewport(stage, {
          docId: doc.docId,
          camera: { kind: 'free', target: [0, 8, 0], yaw: -135, pitch: 30, distance: 38 },
          interactionMode: 'paint',
          options: { lighting: true, grid: true, wireframe: false, ignoreTransparent: false, pivots: false, gizmoMode: 'none', selectedId: null },
          getPaintStyle: () => {
            const bridge = EditorCore.PixelSurfaceBridge?.getActivePaintStyle();
            return bridge
              ? { tool: mapEditorToolTo3d(bridge.tool), rgba: bridge.rgba, size: Math.max(1, Math.min(8, bridge.size || 1)) }
              : { tool: 'pencil', rgba: [56, 189, 248, 255], size: 1 };
          },
          getPaintSlot: () => getMeta(CreatorCore.getDocument(doc.docId) || doc).activeSlot,
          onHover: hit => { hoveredHit = hit; syncStatusBar(); },
          onSelect: hit => { const d = CreatorCore.getDocument(doc.docId); if (d) selectGeometry(d, hit?.cubeId ?? null, hit?.face); },
          onColorPicked: rgba => { EditorCore.PixelSurfaceBridge?.setActiveColorRgba(rgba); },
          onModeChange: () => {},
          onCloneView: () => {},
          onOpen2dTexture: () => {
            const d = CreatorCore.getDocument(doc.docId);
            if (d) void openSlotInNative2d(d, getMeta(d).activeSlot || listSlotsForDoc(d)[0] || 'layer0', true);
          },
          onSave: () => { void saveActiveModel(doc.docId); },
          onFocus: () => { activeDocId = doc.docId; renderModelPanel(); syncStatusBar(); },
          onTransformPreview: () => { vp.render(); },
          onTransformCommit: () => { vp.render(); syncDocTabs(doc.docId); window.pixelEditor?.redrawAllCanvases(); },
        });
        parallel3dEntries.set(doc.docId, { tile, viewport: vp });
        requestAnimationFrame(() => { vp.fitModel(); vp.render(); });
      }
      editor.activateModelViewTab(PARALLEL_3D_TAB_ID);
    }

    function openModelViewTab(
      doc: ModelDocumentSummary,
      options?: {
        camera?: ModelCamera;
        mode?: CreatorInteractionMode;
        splitRight?: boolean;
        besideId?: string;
      }
    ): ModelViewState | null {
      const editor = window.pixelEditor;
      if (!editor) return null;
      const existingForDoc = viewsForDoc(doc.docId);
      const viewIndex = existingForDoc.length + 1;
      const viewId = `model-view-${++viewSequence}`;
      const host = document.createElement('div');
      host.className = 'cw-dock-view-host';
      const meta = getMeta(doc);
      const initialMode: CreatorInteractionMode = options?.mode ?? 'paint';
      const initialCamera: ModelCamera = options?.camera ?? { kind: 'free', target: [0, 8, 0], yaw: -135, pitch: 30, distance: 38 };

      const state: ModelViewState = {
        viewId,
        docId: doc.docId,
        viewIndex,
        host,
        interactionMode: initialMode,
        viewport: null as unknown as CreatorViewportController
      };

      state.viewport = createCreatorViewport(host, {
        docId: doc.docId,
        camera: initialCamera,
        interactionMode: initialMode,
        options: {
          lighting: true,
          grid: true,
          wireframe: false,
          ignoreTransparent: false,
          pivots: initialMode === 'edit',
          gizmoMode: initialMode === 'edit' ? gizmoTool : 'none',
          selectedId: gizmoSelection(doc, meta.selectedId)
        },
        getPaintStyle: () => {
          if (state.referenceOnly) return { tool: 'eyedropper', rgba: [0, 0, 0, 0], size: 1 };
          const bridge = EditorCore.PixelSurfaceBridge?.getActivePaintStyle();
          if (bridge) {
            return {
              tool: mapEditorToolTo3d(bridge.tool),
              rgba: bridge.rgba,
              size: Math.max(1, Math.min(8, bridge.size || 1))
            };
          }
          return { tool: 'pencil', rgba: [56, 189, 248, 255], size: 1 };
        },
        getPaintSlot: () => getMeta(CreatorCore.getDocument(doc.docId) || doc).activeSlot,
        getPaintCubeIds: () => {
          const current = CreatorCore.getDocument(doc.docId) || doc;
          const id = getMeta(current).selectedId;
          return id ? Object.values(current.ir.skinLayers?.parts ?? {})
            .find(part => part.boneId === id || part.cubeIds.includes(id))?.cubeIds : undefined;
        },
        onHover: hit => {
          hoveredHit = hit;
          syncStatusBar();
        },
        onSelect: hit => {
          const currentDoc = CreatorCore.getDocument(doc.docId);
          if (!currentDoc) return;
          selectGeometry(currentDoc, hit?.cubeId ?? null, hit?.face);
        },
        onColorPicked: rgba => {
          EditorCore.PixelSurfaceBridge?.setActiveColorRgba(rgba);
        },
        onModeChange: nextMode => {
          if (state.referenceOnly && nextMode === 'edit') return;
          state.interactionMode = nextMode;
          const currentDoc = CreatorCore.getDocument(doc.docId) || doc;
          state.viewport.setOptions({
            pivots: nextMode === 'edit',
            gizmoMode: nextMode === 'edit' ? gizmoTool : 'none',
            selectedId: gizmoSelection(currentDoc, getMeta(currentDoc).selectedId)
          });
          renderModelPanel();
        },
        onCloneView: () => {
          const fresh = CreatorCore.getDocument(doc.docId);
          if (!fresh) return;
          const count = viewsForDoc(doc.docId).length;
          const cam = CLONE_CAMERAS[(count - 1) % CLONE_CAMERAS.length];
          openModelViewTab(fresh, {
            camera: cam,
            mode: state.interactionMode,
            splitRight: true,
            besideId: state.viewId
          });
        },
        onOpen2dTexture: () => {
          const fresh = CreatorCore.getDocument(doc.docId);
          if (!fresh) return;
          const m = getMeta(fresh);
          void openSlotInNative2d(fresh, m.activeSlot || listSlotsForDoc(fresh)[0] || 'layer0', true);
        },
        onSave: () => {
          if (state.referenceOnly) {
            statusNotice = tr('editor.tab.referenceReadOnly', '参考模式（只读）：禁止修改与保存');
            syncStatusBar();
            return;
          }
          void saveActiveModel(doc.docId);
        },
        onFocus: () => {
          if (activeViewId !== viewId || activeDocId !== doc.docId) {
            activeViewId = viewId;
            activeDocId = doc.docId;
            window.pixelEditor?.activateModelViewTab(viewId);
            renderModelPanel();
            syncStatusBar();
          } else {
            window.pixelEditor?.activateModelViewTab(viewId);
          }
        },
        onTransformPreview: () => {
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        },
        onTransformCommit: () => {
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
          syncDocTabs(doc.docId);
          renderModelPanel();
          window.pixelEditor?.redrawAllCanvases();
        }
      });

      state.viewport.setHidden(Array.from(meta.hiddenIds));
      modelViews.set(viewId, state);

      const mounted = editor.mountModelViewTab({
        id: viewId,
        docId: doc.docId,
        title: () => {
          const fresh = CreatorCore.getDocument(doc.docId);
          const base = fresh?.title || doc.title;
          const numbered = viewsForDoc(doc.docId).length > 1 ? `${base} #${state.viewIndex}` : base;
          return state.referenceOnly ? `[${tr('editor.tab.referenceBadge', '参考')}] ${numbered}` : numbered;
        },
        tabActions: () => [
          {
            label: state.referenceOnly
              ? tr('editor.tab.exitReference', '退出参考模式')
              : tr('editor.tab.setReference', '设为参考（只读）'),
            run: () => {
              state.referenceOnly = !state.referenceOnly;
              if (state.referenceOnly && state.interactionMode === 'edit') {
                state.interactionMode = 'paint';
                state.viewport.setOptions({ pivots: false, gizmoMode: 'none' });
              }
              editor.updateModelViewTab(viewId);
              statusNotice = state.referenceOnly ? tr('editor.tab.referenceReadOnly', '参考模式（只读）') : '';
              syncStatusBar();
            }
          },
          {
            label: tr('editor.parallel.addModel', '加入并行绘制（3D）'),
            run: () => {
              const fresh = CreatorCore.getDocument(doc.docId) || doc;
              addModelToParallel3dScene(fresh);
            }
          }
        ],
        content: host,
        dirty: () => Boolean(CreatorCore.getDocument(doc.docId)?.dirty),
        onBeforeClose: async () => {
          if (viewsForDoc(doc.docId).length > 1 || hasLinked2dTabs(doc.docId)) return true;
          const fresh = CreatorCore.getDocument(doc.docId);
          return !fresh || confirmModelDocument(fresh);
        },
        onDispose: () => {
          state.viewport.dispose();
          modelViews.delete(viewId);
          if (activeViewId === viewId) {
            activeViewId = modelViews.keys().next().value ?? null;
            activeDocId = activeViewId ? modelViews.get(activeViewId)?.docId ?? null : null;
          }
          const remaining = viewsForDoc(doc.docId);
          if (remaining.length === 0) {
            releaseDocIfOrphaned(doc.docId);
          } else {
            syncDocTabs(doc.docId);
          }
          window.pixelEditor?.setModelPanelVisible(modelViews.size > 0, false);
          renderModelPanel();
          syncStatusBar();
          window.pixelEditor?.redrawAllCanvases();
        },
        onActivate: () => {
          activeViewId = viewId;
          activeDocId = doc.docId;
          statusNotice = '';
          renderModelPanel();
          syncStatusBar();
        }
      }, { splitRight: options?.splitRight, besideId: options?.besideId });

      if (!mounted) {
        state.viewport.dispose();
        modelViews.delete(viewId);
        return null;
      }

      activeViewId = viewId;
      activeDocId = doc.docId;
      syncDocTabs(doc.docId);
      editor.setModelPanelVisible(true, false);
      renderModelPanel();
      syncStatusBar();
      requestAnimationFrame(() => {
        state.viewport.fitModel();
        state.viewport.render();
      });
      return state;
    }

    async function hydratePayload(
      payload: OpenedModelPayload,
      preferredMode?: CreatorInteractionMode,
      requestSource?: string
    ): Promise<ModelDocumentSummary> {
      const extPayload = payload as ExtendedOpenedModelPayload;
      const existing = findExistingFormalDoc(extPayload, requestSource);
      if (existing) {
        if (payload.sessionId && payload.sessionId !== existing.sessionId) {
          void window.workbench?.models.close({ sessionId: payload.sessionId }).catch(() => {});
        }
        if (Array.isArray(extPayload.projectEntries) && extPayload.projectEntries.length) {
          getMeta(existing).projectEntries = [...extPayload.projectEntries];
        }
        const existingView = viewsForDoc(existing.docId)[0];
        if (existingView) {
          if (preferredMode) {
            existingView.interactionMode = preferredMode;
            existingView.viewport.setInteractionMode(preferredMode);
          }
          window.pixelEditor?.activateModelViewTab(existingView.viewId);
        } else {
          openModelViewTab(existing, { mode: preferredMode || 'paint' });
        }
        return existing;
      }
      const resolvedPackSource = payload.mode === 'pack' ? normalizePackSource(requestSource ?? extPayload.source) : null;
      const doc = CreatorCore.registerDocument({
        sessionId: payload.sessionId,
        title: payload.title,
        mode: payload.mode,
        projectRoot: payload.projectRoot,
        packVersion: payload.packVersion,
        packSource: resolvedPackSource,
        projectEntries: extPayload.projectEntries,
        modelPath: payload.modelPath,
        ir: payload.ir,
        entry: payload.entry,
        diagnostics: payload.diagnostics
      } as Parameters<CreatorCoreApi['registerDocument']>[0]);
      const meta = getMeta(doc);
      meta.rev = payload.rev || '';
      meta.packSource = resolvedPackSource ?? 'pack';
      meta.projectId = extPayload.projectId;
      meta.sourceRevision = extPayload.sourceRevision;
      meta.projectEntries = Array.isArray(extPayload.projectEntries) ? [...extPayload.projectEntries] : [];
      for (const surf of payload.slotSurfaces || []) {
        const source = surf.rpmtex ?? surf.ase;
        const snapshot = surf.rpmtex?.doc;
        const frame = snapshot?.frames[0];
        const decoded = !surf.pngBytesBase64 && snapshot && frame
          ? { width: snapshot.width, height: snapshot.height, data: composeFrame(snapshot, frame.id, 'export') }
          : await decodeBase64Png(surf.pngBytesBase64, surf.width, surf.height);
        const textureKey = source ? `model://${doc.docId}/${surf.slot}` : runtimeTextureKey(doc, surf.slot, surf.textureKey);
        if (source || !surf.rpmtexMissing) hydrateNativeSlot(doc, surf.slot, textureKey, decoded, source);
        CreatorCore.bindSlotSurface(doc.docId, surf.slot, {
          textureKey,
          width: decoded.width,
          height: decoded.height,
          data: decoded.data
        });
        if (!meta.activeSlot) meta.activeSlot = surf.slot;
      }
      if (payload.slotSurfaces?.length) {
        meta.activeSlot = payload.slotSurfaces[0].slot;
      }
      openModelViewTab(doc, { mode: preferredMode || 'paint' });
      return doc;
    }

    async function openStandaloneAction(
      action: 'new-bedrock' | 'new-gecko' | 'new-java' | 'new-bbmodel' | 'open-project' | 'open-file' | 'preset',
      presetId?: string,
      projectDir?: string,
      entryId?: string,
      presetTexture?: CreatorPresetTextureOptions,
      presetTitle?: string
    ): Promise<boolean> {
      const modelsApi = window.workbench?.models;
      if (!modelsApi) return false;
      if (action === 'open-project' && projectDir && entryId) {
        const normDir = normalizeMatchPath(projectDir);
        const existing = CreatorCore.listDocuments().find(
          d => d.mode === 'project' && normalizeMatchPath(d.projectRoot) === normDir && d.entry.id === entryId
        );
        if (existing) {
          const existingView = viewsForDoc(existing.docId)[0];
          if (existingView) window.pixelEditor?.activateModelViewTab(existingView.viewId);
          else openModelViewTab(existing);
          return true;
        }
      }
      let res: WorkbenchResult<OpenedModelPayload | null>;
      if (action === 'new-bedrock') res = await modelsApi.open({ mode: 'new', format: 'bedrock' });
      else if (action === 'new-gecko') res = await modelsApi.open({ mode: 'new', format: 'gecko' });
      else if (action === 'new-java') res = await modelsApi.open({ mode: 'new', format: 'java' });
      else if (action === 'new-bbmodel') res = await modelsApi.open({ mode: 'new', format: 'bbmodel' });
      else if (action === 'open-project') res = await modelsApi.open({ mode: 'project', projectDir, entryId });
      else if (action === 'open-file') res = await modelsApi.open({ mode: 'file', filePath: presetId });
      else res = await modelsApi.open({ mode: 'preset', presetId: presetId || 'player_wide', ...presetTexture });
      if (!res.ok) {
        statusNotice = res.message || tr(res.messageKey, res.code);
        syncStatusBar();
        return false;
      }
      if (!res.value) return false;
      if (action === 'preset' && presetTitle) res.value.title = presetTitle;
      const doc = await hydratePayload(res.value, action === 'preset' ? 'paint' : 'preview');
      if (action === 'preset' && presetTexture) await openSlotInNative2d(doc, 'layer0');
      return true;
    }

    async function bindSlotTexture(doc: ModelDocumentSummary, slot: string, sourceMode: 'pack' | 'file' | 'blank'): Promise<void> {
      const modelsApi = window.workbench?.models;
      if (!modelsApi || !doc.sessionId) return;
      const res = await modelsApi.bindTexture({
        sessionId: doc.sessionId,
        slot,
        sourceMode,
        width: ModelMath.slotUvSize(doc.ir, slot)[0] || 64,
        height: ModelMath.slotUvSize(doc.ir, slot)[1] || 64
      });
      if (!res.ok || !res.value) return;
      const decoded = await decodeBase64Png(res.value.pngBytesBase64, res.value.width, res.value.height);
      const editor = window.pixelEditor;
      const previous = CreatorCore.getSlotSurface(doc.docId, slot);
      const reopen = previous && docLinked2dKeys.get(doc.docId)?.has(previous.textureKey) && editor?.hasOpenTab(previous.textureKey);
      if (reopen && !await editor?.closeTabByKey(previous.textureKey)) return;
      if (!CreatorCore.getDocument(doc.docId)) return;
      const textureKey = `model://${doc.docId}/${slot}/${++bindingSerial}`;
      CreatorCore.bindSlotSurface(doc.docId, slot, {
        textureKey,
        width: decoded.width,
        height: decoded.height,
        data: decoded.data
      }, { markDirty: true, sheet: res.value.sheet });
      if (doc.mode !== 'pack') {
        hydrateNativeSlot(doc, slot, textureKey, decoded);
        CreatorCore.reconnectSlotSurface(doc.docId, slot, textureKey);
      }
      getMeta(doc).activeSlot = slot;
      syncDocTabs(doc.docId);
      renderModelPanel();
      for (const v of viewsForDoc(doc.docId)) v.viewport.render();
      window.pixelEditor?.redrawAllCanvases();
      if (reopen) await openSlotInNative2d(doc, slot, false);
    }

    async function applyUndoRedo(docId: string, isRedo: boolean): Promise<boolean> {
      const slots = ModelRuntime.pendingBindingSlots(docId, isRedo);
      const editor = window.pixelEditor;
      const reopen: string[] = [];
      for (const slot of slots) {
        const previous = CreatorCore.getSlotSurface(docId, slot);
        if (!previous || !docLinked2dKeys.get(docId)?.has(previous.textureKey) || !editor?.hasOpenTab(previous.textureKey)) continue;
        if (!await editor.closeTabByKey(previous.textureKey) ||
          ModelRuntime.pendingBindingSlots(docId, isRedo).join('\0') !== slots.join('\0')) return false;
        reopen.push(slot);
      }
      const changed = isRedo ? CreatorCore.redoModel(docId) : CreatorCore.undoModel(docId);
      if (!changed) return false;
      const fresh = CreatorCore.getDocument(docId);
      if (fresh) syncHiddenFromDoc(fresh);
      if (fresh) for (const slot of reopen) await openSlotInNative2d(fresh, slot, false);
      syncDocTabs(docId);
      renderModelPanel();
      for (const v of viewsForDoc(docId)) v.viewport.render();
      window.pixelEditor?.redrawAllCanvases();
      return true;
      syncStatusBar();
    }

    async function loadPresets(): Promise<void> {
      const modelsApi = window.workbench?.models;
      if (!modelsApi || presetsCache.length) return;
      try {
        const result = await modelsApi.listEntityTemplateCatalog();
        if (result.ok) presetsCache = result.value;
        else showTemplateStatus(tr(result.messageKey, result.code));
        renderPresets();
      } catch {
        showTemplateStatus(tr('model.error.io', '无法读取模板'));
      }
    }

    function renderEmptyHub(): void {
      if (!hubMount) return;
      hubMount.replaceChildren();

      const hub = document.createElement('div');
      hub.className = 'cw-empty-hub';
      const icon = document.createElement('span');
      icon.className = 'cw-empty-icon';
      icon.innerHTML = window.i18n.icon('layers');
      icon.setAttribute('aria-hidden', 'true');
      const h2 = document.createElement('h2');
      h2.textContent = tr('creator.hub.title', '创作台 · 2D / 3D 一体化');
      const p = document.createElement('p');
      p.textContent = tr('creator.hub.subtitle', '新建贴图和模型，或从实体模板开始。');

      const actions = document.createElement('div');
      actions.className = 'cw-empty-actions';
      for (const spec of [
        { label: `+ ${tr('creator.hub.newModel', '新建模型 / 贴图')}`, primary: true, run: () => openModelDialog() },
        { label: tr('creator.hub.presetsTitle', '模板库'), primary: false, run: openNewDialog },
        { label: tr('creator.hub.openExisting', '打开文件 / 项目'), primary: false, run: () => document.getElementById('creator-open-existing')?.click() }
      ]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.classList.toggle('primary', spec.primary);
        btn.textContent = spec.label;
        btn.onclick = spec.run;
        actions.append(btn);
      }
      hub.append(icon, h2, p, actions);
      hubMount.append(hub);
    }

    function openNewDialog(): void {
      if (document.querySelector('dialog[open]')) return;
      presetSearch.value = '';
      galleryEdition = 'java';
      gallerySource = 'java';
      versionFilter.value = '';
      galleryKind = '';
      textureMode = 'original';
      templateScaleChoice = '1';
      templateCustomScale = '1';
      templateSampling = 'nearest';
      templateFamily = undefined;
      outerToggle.checked = true;
      for (const parts of Object.values(skinPartsByEdition)) parts.clear();
      skinPartControls.replaceChildren();
      spinToggle.checked = false;
      dialogSessionId++;
      creating = false;
      newDialog.removeAttribute('aria-busy');
      newDialog.showModal();
      renderPresets();
      void loadPresets();
      renderTemplateSources();
    }

    function openModelDialog(): void {
      if (document.querySelector('dialog[open]')) return;
      renderNewActions();
      modelDialog.showModal();
    }

    function selectOptions<T extends string>(options: readonly (readonly [T, string])[]): HTMLSelectElement {
      const select = document.createElement('select');
      select.append(...options.map(([value, label]) => new Option(label, value)));
      return select;
    }

    function modelScaleControls() {
      const choice = selectOptions([['0.5', '0.5×'], ['1', '1×'], ['2', '2×'], ['4', '4×'], ['custom', tr('projectNotes.customScale', 'Custom scale')]]);
      choice.value = '1';
      const custom = document.createElement('input');
      custom.type = 'number';
      custom.min = '0.01';
      custom.step = 'any';
      custom.value = '1';
      custom.hidden = true;
      custom.setAttribute('aria-label', tr('projectNotes.customScale', 'Custom scale'));
      const sampling = selectOptions([['nearest', tr('projectNotes.nearest', 'Nearest neighbor')], ['bilinear', tr('projectNotes.bilinear', 'Bilinear')]]);
      choice.setAttribute('aria-label', tr('projectNotes.templateScale', 'Scale'));
      sampling.setAttribute('aria-label', tr('projectNotes.templateSampling', 'Sampling'));
      choice.addEventListener('change', () => { custom.hidden = choice.value !== 'custom'; });
      return { choice, custom, sampling, factor: () => Number(choice.value === 'custom' ? custom.value : choice.value) };
    }

    function sourceIdentity(ref: ModelArchiveSourceRef): string {
      if(ref.distribution==='netease')return JSON.stringify([ref.sourceId,ref.edition,ref.distribution,ref.gameVersion,ref.channel,ref.revision,ref.digest??null]);
      return JSON.stringify([ref.edition, ref.distribution, ref.sourceId, ref.gameVersion, ref.channel, ref.revision]);
    }
    const sourceRowIdentity=(row:SourceRow)=>row.key??sourceIdentity(row.ref);

    function rememberSource(edition: GallerySource, row: SourceRow): void {
      sourceChoices.set(edition, row);
      const rows = sourceCatalogs.get(edition);
      const index = rows?.findIndex(candidate => sourceRowIdentity(candidate) === sourceRowIdentity(row)) ?? -1;
      if (rows && index >= 0) rows[index] = row;
    }

    function renderTemplateSources(): void {
      const edition = gallerySource;
      const rows = sourceCatalogs.get(edition);
      const selected = sourceChoices.get(edition);
      const message = sourceErrors.get(edition);
      const loading = loadingSources.has(edition);
      const status = document.createElement('span');
      status.setAttribute('role', 'status');
      status.textContent = loading ? tr('creator.source.loading', 'Loading source…') : message || (selected?.reason
        ? tr(`creator.source.${selected.reason}`, selected.reason === 'invalid-cache'
          ? tr('graph.unavailable', 'Source unavailable') : selected.reason)
        : selected?.cached ? tr('creator.source.ready', 'Source cached')
          : edition === 'netease' ? tr('graph.configureNetease', 'Configure a NetEase source in Settings.')
            : edition === 'bedrock' ? tr('creator.source.bedrockMissing', 'Download Bedrock samples for models and textures') : '');
      const run = async (action: () => Promise<void>) => {
        if (loadingSources.has(edition)) return;
        loadingSources.add(edition);
        sourceErrors.delete(edition);
        renderTemplateSources();
        try {
          await action();
        } catch (error) {
          sourceErrors.set(edition, String(error));
        } finally {
          loadingSources.delete(edition);
          if (newDialog.open && edition === gallerySource) renderTemplateSources();
        }
      };
      const loadCatalog = () => {
        void run(async () => {
          const catalog = await window.studio['source:catalog']({ edition, refresh: Boolean(rows) });
          if (!catalog.ok) throw new Error(catalog.error);
          const versions = [...new Map((catalog.value as { versions: SourceRow[] }).versions
            .filter(row => edition !== 'java' || ['release', 'snapshot', 'pre-release', 'rc'].includes(row.ref.channel))
            .map(row => [sourceRowIdentity(row), row])).values()];
          sourceCatalogs.set(edition, versions);
          const prior = sourceChoices.get(edition);
          const refreshed = prior && versions.find(row => sourceRowIdentity(row) === sourceRowIdentity(prior));
          const preferred = refreshed ?? versions.find(row => row.cached || row.cacheState === 'select-root') ??
            versions.find(row => row.cacheState === 'invalid') ?? versions.find(row => row.ref.channel === 'release') ?? versions[0];
          if (prior && !refreshed) {
            sourceChoices.delete(edition);
            archiveFamilies.delete(edition);
            if (edition === gallerySource && newDialog.open) renderPresets();
          }
          if (preferred) await loadGallerySource(edition, preferred,
            refreshed && prior?.root != null && refreshed.roots?.includes(prior.root) ? prior.root : preferred.root ?? undefined);
        });
      };
      const load = templateButton(tr('creator.source.catalog', 'Official source catalog'), false, loadCatalog);
      templateSources.replaceChildren(load);
      if (edition === 'netease') templateSources.append(templateButton(tr('graph.versionSources', 'Version sources'), false, () => {
        newDialog.close();
        document.dispatchEvent(new Event('configure-netease-source'));
      }));
      if (edition === 'java') templateSources.append(templateButton(tr('creator.source.cem', 'CEM Template Loader'), false, () => {
        void run(async () => {
          const result = await window.studio['source:catalog']({ edition: 'cem' });
          if (!result.ok) throw new Error(result.error);
          const [row] = (result.value as { versions: SourceRow[] }).versions;
          await loadGallerySource('java', row);
        });
      }));
      if (rows || selected) {
        const byIdentity = new Map((rows ?? []).map(row => [sourceRowIdentity(row), row]));
        if (selected) byIdentity.set(sourceRowIdentity(selected), selected);
        const channelRank = (row: SourceRow) => row.cached ? 0 : row.ref.channel === 'release' ? 1 : row.ref.channel === 'rc' ? 2 : row.ref.channel === 'pre-release' ? 3 : 4;
        const available = [...byIdentity.values()].sort((a, b) => channelRank(a) - channelRank(b));
        const channelKey = (row: SourceRow) => edition === 'bedrock' && row.ref.channel === 'release' ? 'stable'
          : row.ref.channel === 'pre-release' ? 'pre' : row.ref.channel;
        const badgeChannel = (row: SourceRow) => row.ref.distribution === 'netease' ? 'netease' : row.ref.channel;

        const pickerWrap = document.createElement('div');
        pickerWrap.className = 'cw-source-picker';
        const triggerBtn = document.createElement('button');
        triggerBtn.type = 'button';
        triggerBtn.className = 'cw-source-picker-trigger';
        triggerBtn.setAttribute('aria-haspopup', 'listbox');
        triggerBtn.setAttribute('aria-expanded', 'false');
        const triggerLabel = document.createElement('span');
        triggerLabel.className = 'cw-source-picker-label';
        triggerLabel.textContent = selected
          ? (selected.ref.distribution === 'cem' ? `CEM · ${selected.ref.revision}` : `${selected.label ?? selected.ref.gameVersion}${selected.cached ? ' ✓' : ''}`)
          : tr('creator.source.bundled', '内置模板');
        triggerBtn.append(triggerLabel);
        if (selected && selected.ref.distribution !== 'cem') {
          const b = document.createElement('span');
          b.className = 'channel-badge';
          b.dataset.channel = badgeChannel(selected);
          b.textContent = tr(`graph.channel.${channelKey(selected)}`, channelKey(selected));
          triggerBtn.append(b);
        }
        const caret = document.createElement('span');
        caret.className = 'cw-source-picker-caret';
        caret.textContent = '▾';
        triggerBtn.append(caret);

        const pop = document.createElement('div');
        pop.className = 'cw-source-picker-pop';
        pop.hidden = true;
        const searchBox = document.createElement('input');
        searchBox.type = 'search';
        searchBox.className = 'cw-source-picker-search';
        searchBox.placeholder = tr('searchVersion', '搜索版本号');
        const tabsBar = document.createElement('div');
        tabsBar.className = 'cw-source-picker-tabs';
        type PickerTab = 'all' | 'cached' | 'release' | 'snapshot';
        let activeTab: PickerTab = 'all';
        const tabDefs: Array<[PickerTab, string]> = [
          ['all', tr('creator.template.all', '全部')],
          ['cached', tr('downloaded', '已下载')],
          ['release', tr('graph.channel.release', '正式版')],
          ['snapshot', tr('graph.channel.snapshot', '快照')],
        ];
        const listEl = document.createElement('div');
        listEl.className = 'cw-source-picker-list';
        listEl.setAttribute('role', 'listbox');

        const selectRow = (next: SourceRow | null) => {
          pop.hidden = true;
          triggerBtn.setAttribute('aria-expanded', 'false');
          if (!next) {
            sourceErrors.delete(edition);
            sourceChoices.delete(edition);
            archiveFamilies.delete(edition);
            renderPresets();
            renderTemplateSources();
            return;
          }
          void run(() => loadGallerySource(edition, next));
        };

        const renderOptions = () => {
          const q = searchBox.value.trim().toLowerCase();
          listEl.replaceChildren();
          if (!q && activeTab === 'all') {
            const bundledBtn = document.createElement('button');
            bundledBtn.type = 'button';
            bundledBtn.className = 'cw-source-picker-opt' + (!selected ? ' active' : '');
            bundledBtn.textContent = tr('creator.source.bundled', '内置模板');
            bundledBtn.onclick = () => selectRow(null);
            listEl.append(bundledBtn);
          }
          const filtered = available.filter(row => {
            if (activeTab === 'cached' && !row.cached) return false;
            if (activeTab === 'release' && row.ref.channel !== 'release') return false;
            if (activeTab === 'snapshot' && row.ref.channel === 'release') return false;
            const txt = (row.label ?? row.ref.gameVersion).toLowerCase();
            return !q || txt.includes(q);
          }).slice(0, 120);
          for (const row of filtered) {
            const opt = document.createElement('button');
            opt.type = 'button';
            const isCur = Boolean(selected && sourceRowIdentity(row) === sourceRowIdentity(selected));
            opt.className = 'cw-source-picker-opt' + (isCur ? ' active' : '');
            const ver = document.createElement('strong');
            ver.textContent = row.ref.distribution === 'cem' ? `CEM · ${row.ref.revision}` : (row.label ?? row.ref.gameVersion);
            const right = document.createElement('span');
            right.className = 'cw-source-picker-meta';
            if (row.ref.distribution !== 'cem') {
              const badge = document.createElement('span');
              badge.className = 'channel-badge';
              badge.dataset.channel = badgeChannel(row);
              badge.textContent = tr(`graph.channel.${channelKey(row)}`, channelKey(row));
              right.append(badge);
            }
            if (row.cached) {
              const ck = document.createElement('span');
              ck.className = 'cw-source-picker-cached';
              ck.textContent = '✓';
              right.append(ck);
            }
            opt.append(ver, right);
            opt.onclick = () => selectRow(row);
            listEl.append(opt);
          }
          if (!listEl.childElementCount) {
            const empty = document.createElement('div');
            empty.className = 'cw-source-picker-empty';
            empty.textContent = tr('settings.clients.noMatches', '无匹配版本');
            listEl.append(empty);
          }
        };

        for (const [id, label] of tabDefs) {
          const tb = document.createElement('button');
          tb.type = 'button';
          tb.textContent = label;
          tb.setAttribute('aria-pressed', String(id === activeTab));
          tb.onclick = () => {
            activeTab = id;
            for (const b of Array.from(tabsBar.querySelectorAll('button'))) b.setAttribute('aria-pressed', String(b === tb));
            renderOptions();
          };
          tabsBar.append(tb);
        }
        searchBox.oninput = renderOptions;
        pop.append(searchBox, tabsBar, listEl);
        triggerBtn.onclick = (e) => {
          e.stopPropagation();
          const willOpen = pop.hidden;
          pop.hidden = !willOpen;
          triggerBtn.setAttribute('aria-expanded', String(willOpen));
          if (willOpen) {
            renderOptions();
            searchBox.focus();
          }
        };
        const closeOnOutside = (ev: MouseEvent) => {
          if (!pickerWrap.isConnected) { document.removeEventListener('click', closeOnOutside); return; }
          if (!pickerWrap.contains(ev.target as Node)) {
            pop.hidden = true;
            triggerBtn.setAttribute('aria-expanded', 'false');
          }
        };
        document.addEventListener('click', closeOnOutside);
        pickerWrap.append(triggerBtn, pop);
        templateSources.append(pickerWrap);
      }
      if (selected?.roots?.length) {
        const roots = document.createElement('select');
        roots.setAttribute('aria-label', tr('creator.archive.root', 'Resource root'));
        roots.append(new Option(tr('creator.archive.root', 'Resource root'), '-'), ...selected.roots.map(root => new Option(root || '/', root)));
        roots.value = selected.root ?? '-';
        roots.onchange = () => {
          if (roots.value !== '-') void run(() => loadGallerySource(edition, selected, roots.value));
        };
        templateSources.append(roots);
      }
      if (selected && !selected.cached && selected.reason !== 'select-root' && selected.downloadable !== false) {
        const invalid = selected.cacheState === 'invalid';
        templateSources.append(templateButton(invalid ? tr('settings.clients.retry', 'Retry') : tr('creator.source.download', 'Download source'), false, () => {
          void run(async () => {
            const result = await window.studio['source:download']({ ref: selected.ref, root: selected.root ?? undefined });
            if (!result.ok) throw new Error(result.error);
            const downloaded = result.value as SourceRow;
            await loadGallerySource(edition, { ...selected, ...downloaded, cached: !downloaded.reason,
              cacheState: downloaded.reason === 'select-root' ? 'select-root' : 'ready' });
          });
        }));
      }
      if (message && selected?.cached) templateSources.append(templateButton(tr('settings.clients.retry', 'Retry'), false, () => {
        void run(() => loadGallerySource(edition, selected));
      }));
      templateSources.append(status);
      if (loading) templateSources.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button,select')
        .forEach(control => { control.disabled = true; });
      if (!rows && !loading && !message && newDialog.open) loadCatalog();
    }

    function javaArchiveItem(key: string) {
      const match = /^assets\/([a-z0-9_.-]+)\/(items|models\/item)\/([a-z0-9_./-]+)\.json$/.exec(key);
      if (!match) return undefined;
      const [, namespace, directory, itemPath] = match;
      return { familyId: `java-item:${namespace}:${itemPath}`, definition: directory === 'items' };
    }

    function javaArchiveBlock(key: string) {
      const match = /^assets\/([a-z0-9_.-]+)\/(blockstates|models\/block)\/([a-z0-9_./-]+)\.json$/.exec(key);
      if (!match) return undefined;
      const [, namespace, directory, blockPath] = match;
      return { familyId: `java-block:${namespace}:${blockPath}`, blockstate: directory === 'blockstates' };
    }

    async function loadGallerySource(edition: GallerySource, row: SourceRow, root = row.root ?? undefined): Promise<void> {
      const modelEdition = edition === 'netease' ? 'bedrock' : edition;
      rememberSource(edition, row);
      const clearArchive = () => {
        archiveFamilies.delete(edition);
        if (newDialog.open && edition === gallerySource) renderPresets();
      };
      let current = row;
      if (edition === 'bedrock' && (row.cached || row.reason === 'select-root' || root !== undefined) && row.cacheState !== 'invalid') {
        if (newDialog.open && edition === gallerySource) renderTemplateSources();
        const result = await window.studio['source:archive']({ ref: row.ref, root });
        if (!result.ok) {
          rememberSource(edition, { ...row, cached: false, cacheState: 'invalid', reason: 'invalid-cache', root: null, roots: [] });
          clearArchive();
          throw new Error(result.error);
        }
        const selected = result.value as SourceRow | null;
        current = selected ? { ...row, ...selected, cached: !selected.reason,
          cacheState: !selected.reason ? 'ready' : selected.reason === 'select-root' ? 'select-root' : 'invalid' }
          : { ...row, cached: false, cacheState: 'missing', root: null, roots: [], reason: null };
        rememberSource(edition, current);
      }
      if (!current.cached) { clearArchive(); return; }
      const result = await window.workbench!.models.listArchiveTemplates({ ref: current.ref, archiveRoot: current.root ?? undefined });
      if (!result.ok) { clearArchive(); throw new Error(tr(result.messageKey, result.code)); }
      const families = new Map<string, CreatorTemplateFamily>();
      for (const item of result.value) {
        const javaItem = edition === 'java' && item.kind === 'item' ? javaArchiveItem(item.key) : undefined;
        const javaBlock = edition === 'java' && item.kind === 'block' ? javaArchiveBlock(item.key) : undefined;
        const familyId = item.familyId ?? javaItem?.familyId ?? javaBlock?.familyId ?? item.key;
        const known = presetsCache.find(family => family.familyId === familyId);
        const itemZh = item.zhHans;
        const family = families.get(familyId) ?? { familyId, category: known?.category ?? item.kind, libraryKind: known?.libraryKind ?? item.kind,
          nameKey: known?.nameKey ?? '', names: known?.names ?? { en: item.label, ...(itemZh ? { zhHans: itemZh } : {}) }, badge: null, editions: {} };
        const id = `${sourceIdentity(current.ref)}:${current.ref.digest ?? ''}:${current.root ?? ''}:${item.key}:${item.variantId ?? ''}`;
        const base = known?.editions[modelEdition]?.find(version => version.variantId === item.variantId);
        const version: CreatorTemplateVersion = { id, presetId: item.presetId ?? item.key, variantId: id, label: current.ref.gameVersion,
          aliases: [item.key, item.label, item.translationKey ?? '', itemZh ?? '', item.geometryId ?? ''], sourceRef: current.ref, texSize: base?.texSize ?? [16, 16],
          hasOuterLayer: base?.hasOuterLayer ?? false, noteKey: base?.noteKey ?? '', originalVariants: [],
          archive: { ref: current.ref, archiveRoot: current.root ?? undefined, key: item.key,
            presetId: item.presetId, variantId: item.variantId, archiveVariant: item.archiveVariant } };
        const versions = family.editions[modelEdition] ??= [];
        if (javaItem?.definition || javaBlock?.blockstate) versions.unshift(version);
        else versions.push(version);
        families.set(familyId, family);
      }
      archiveFamilies.set(edition, [...families.values()]);
      if (newDialog.open && edition === gallerySource) renderPresets();
    }

    let templateScaleChoice = '1';
    let templateCustomScale = '1';
    let templateSampling: ModelTextureSampling = 'nearest';
    const templateTextureScale = () => Number(templateScaleChoice === 'custom' ? templateCustomScale : templateScaleChoice);

    function openArchiveDialog(): void {
      const models = window.workbench?.models;
      if (!models) return;
      type Archive = { ref: ModelArchiveSourceRef; root: string | null; roots: string[]; keys: string[]; reason?: string };
      const label = (key: string) => tr(`creator.archive.${key}`, key);
      const dialog = document.createElement('dialog');
      const title = document.createElement('h2');
      title.textContent = label('title');
      const edition = selectOptions([['java', tr('creator.template.badge.java', 'Java')], ['bedrock', tr('creator.template.badge.bedrock', 'Bedrock')]]);
      const gameVersion = document.createElement('input');
      gameVersion.placeholder = label('gameVersion');
      const pick = document.createElement('button');
      pick.textContent = tr('projectNotes.templateSource', 'Choose ZIP or JAR');
      const roots = document.createElement('select');
      const families = document.createElement('select');
      const versions = document.createElement('select');
      const textures = document.createElement('select');
      const state = document.createElement('input');
      state.placeholder = label('blockState');
      const scale = modelScaleControls();
      const overlayChoices = document.createElement('fieldset');
      const message = document.createElement('p');
      message.setAttribute('role', 'status');
      const create = document.createElement('button');
      create.textContent = label('create');
      create.disabled = true;
      const close = document.createElement('button');
      close.textContent = tr('close', 'Close');
      close.onclick = () => dialog.close();
      dialog.addEventListener('close', () => dialog.remove());
      for (const [input, key] of [[edition, 'creator.template.edition'], [roots, 'creator.archive.root'], [families, 'creator.archive.family'],
        [versions, 'creator.template.version'], [textures, 'creator.template.texture']] as const) {
        input.setAttribute('aria-label', tr(key, key));
      }
      let archive: Archive | null = null;
      let catalog: (ModelArchiveTemplate & { permutationCount?: number })[] = [];
      let revision = 0;
      let definitions: EditorCore.OverlayDefinition[] = [];
      const familyKey = (item: ModelArchiveTemplate) => item.familyId ?? item.key;
      const active = () => catalog[Number(versions.value)];
      function updateVersion() {
        const item = active();
        if (!item) return;
        state.hidden = item.kind !== 'block';
        state.placeholder = label(archive?.ref.edition === 'bedrock' ? 'permutation' : 'blockState');
        textures.hidden = archive?.ref.edition !== 'bedrock' || /\.png$/i.test(item.key);
        overlayChoices.replaceChildren(...definitions.filter(definition => item.familyId && definition.hosts.families.includes(item.familyId)
          && (!definition.hosts.editions || definition.hosts.editions.includes(archive!.ref.edition))).map(definition => {
          const label = document.createElement('label');
          const check = document.createElement('input');
          check.type = 'checkbox';
          check.value = definition.id;
          label.append(check, definition.id);
          return label;
        }));
        overlayChoices.hidden = !overlayChoices.childElementCount;
      }
      function updateFamily() {
        versions.replaceChildren(...catalog.flatMap((item, index) => familyKey(item) === families.value
          ? [new Option(item.version ? `${item.version} · ${item.key}` : item.key, String(index))] : []));
        updateVersion();
      }
      async function load() {
        create.disabled = true;
        if (!archive) return;
        const serial = ++revision;
        const root = roots.value;
        const response = await window.studio['source:archive']({ ref: archive.ref, root });
        if (serial !== revision || !dialog.open) return;
        if (!response.ok) throw new Error(response.message || response.error);
        const selected = response.value as Archive;
        const result = await models!.listArchiveTemplates({ ref: selected.ref, archiveRoot: root });
        if (serial !== revision || !dialog.open) return;
        if (!result.ok) throw new Error(tr(result.messageKey, result.code));
        archive = selected;
        catalog = result.value;
        const unique = new Map(catalog.map(item => {
          const family = presetsCache.find(candidate => candidate.familyId === item.familyId);
          const translated = document.documentElement.lang.startsWith('zh') ? item.zhHans : undefined;
          return [familyKey(item), family ? templateFamilyName(family) : translated ?? item.familyId ?? item.label] as const;
        }));
        families.replaceChildren(...[...unique].map(([key, label]) => new Option(label, key)));
        textures.replaceChildren(new Option(label('autoTexture'), ''), ...archive.keys.filter(key => /\.png$/i.test(key))
          .map(key => new Option(key, key)));
        updateFamily();
        create.disabled = !catalog.length;
        message.textContent = catalog.length ? '' : label('empty');
      }
      const failed = (error: unknown) => { message.textContent = String(error); };
      const invalidate = () => {
        revision++;
        archive = null;
        catalog = [];
        definitions = [];
        for (const select of [roots, families, versions, textures]) select.replaceChildren();
        overlayChoices.replaceChildren();
        state.value = '';
        create.disabled = true;
        message.textContent = '';
      };
      edition.onchange = invalidate;
      gameVersion.oninput = invalidate;
      roots.onchange = () => { void load().catch(failed); };
      families.onchange = updateFamily;
      versions.onchange = updateVersion;
      pick.onclick = async () => {
        pick.disabled = true;
        const serial = revision;
        try {
          const result = await window.studio['source:pickArchive']({ edition: edition.value, gameVersion: gameVersion.value.trim() || undefined });
          if (serial !== revision || !dialog.open) return;
          if (!result.ok) throw new Error(result.message || result.error);
          if (!result.value) return;
          create.disabled = true;
          archive = result.value as Archive;
          roots.replaceChildren(...archive.roots.map(root => new Option(root || label('root'), root)));
          roots.value = archive.root ?? archive.roots[0] ?? '';
          const [overlays] = await Promise.all([models.listOverlayPresets(), loadPresets()]);
          if (serial !== revision || !dialog.open) return;
          definitions = overlays.ok ? overlays.value.definitions : [];
          await load();
        } catch (error) { failed(error); }
        finally { pick.disabled = false; }
      };
      create.onclick = async () => {
        const item = active();
        if (!archive || !item) return;
        const pairs = state.hidden || !state.value.trim() ? [] : state.value.split(',').map(pair => pair.split('=').map(value => value.trim()));
        if (pairs.some(pair => pair.length !== 2 || pair.some(value => !value))) {
          message.textContent = label('invalidState');
          return;
        }
        const blockState = Object.fromEntries(pairs);
        if (archive.ref.edition === 'bedrock' && item.kind === 'block') {
          const permutation = blockState.permutation ?? '0';
          if (pairs.some(([key]) => key !== 'permutation') || pairs.length > 1
            || !/^\d+$/.test(permutation) || !Number.isSafeInteger(Number(permutation))
            || (item.permutationCount !== undefined && Number(permutation) >= item.permutationCount)) {
            message.textContent = label('invalidPermutation');
            return;
          }
        }
        const factor = scale.factor();
        if (!Number.isFinite(factor) || factor <= 0) {
          message.textContent = label('invalidScale');
          return;
        }
        const serial = revision;
        create.disabled = true;
        edition.disabled = gameVersion.disabled = roots.disabled = pick.disabled = true;
        try {
          const result = await models.open({ mode: 'archive-template', ref: archive.ref, archiveRoot: roots.value,
            key: item.key, presetId: item.presetId, variantId: item.variantId, archiveVariant: item.archiveVariant,
            textureKey: textures.hidden ? undefined : textures.value || undefined,
            blockState: pairs.length ? blockState : undefined,
            scale: factor, sampling: scale.sampling.value as ModelTextureSampling,
            overlayIds: Array.from(overlayChoices.querySelectorAll<HTMLInputElement>('input:checked'), input => input.value) });
          if (!result.ok) throw new Error(tr(result.messageKey, result.code));
          if (result.value) {
            await hydratePayload(result.value, 'paint');
            dialog.close();
          }
        } catch (error) { failed(error); }
        finally {
          edition.disabled = gameVersion.disabled = roots.disabled = pick.disabled = false;
          if (serial === revision) create.disabled = !catalog.length;
        }
      };
      dialog.append(title, edition, gameVersion, pick, roots, families, versions, textures, state,
        scale.choice, scale.custom, scale.sampling, overlayChoices, message, create, close);
      document.body.append(dialog);
      dialog.showModal();
    }

    function renderNewActions(): void {
      newActions.replaceChildren();
      openActions.replaceChildren();
      for (const spec of [
        { label: tr('creator.hub.new2d', '新建 2D 贴图'), icon: 'fileTexture', run: () => document.getElementById('wb-empty-new')?.click() },
        { label: tr('creator.hub.newJava', '新建 Java 模型'), icon: 'fileModel', run: () => void openStandaloneAction('new-java') },
        { label: tr('creator.hub.newBedrock', '新建基岩模型'), icon: 'fileModel', run: () => void openStandaloneAction('new-bedrock') },
        { label: tr('creator.hub.newGecko', '新建壁虎模型'), icon: 'fileModel', run: () => void openStandaloneAction('new-gecko') },
        { label: tr('creator.hub.newBlockbench', 'New Blockbench Model'), icon: 'fileModel', run: () => void openStandaloneAction('new-bbmodel') },
        { label: tr('creator.hub.newFromTemplate', 'New from Model Template'), icon: 'fileModel', run: openNewDialog },
        { label: tr('creator.archive.title', 'New Model from ZIP / JAR'), icon: 'fileModel', run: openArchiveDialog },
        { label: tr('creator.hub.open2d', '图片 / ASE'), run: () => document.getElementById('wb-empty-open')?.click() },
        { label: tr('creator.hub.openFile', '模型文件'), run: () => void openStandaloneAction('open-file') },
        { label: tr('creator.hub.openProject', '模型项目'), run: () => void openStandaloneAction('open-project') }
      ]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        if (spec.icon) btn.innerHTML = window.i18n.icon(spec.icon);
        btn.append(spec.label);
        btn.onclick = () => {
          modelDialog.close();
          spec.run();
        };
        (spec.icon ? newActions : openActions).append(btn);
      }
    }

    function showTemplateStatus(message: string): void {
      templateStatus.textContent = message;
      templateStatus.hidden = !message;
    }

    async function fetchTemplate(options: CreatorPresetTextureOptions, archive?: ModelArchiveTemplateRequest) {
      if (archive) {
        const result = await window.workbench!.models.previewArchiveTemplate({ ...archive, scale: options.scale, sampling: options.sampling });
        if (!result.ok) throw new Error(tr(result.messageKey, result.code));
        const { ir, slotSurfaces, diagnostics } = result.value;
        const surfaces = new Map<string, ModelTextureSurface>(await Promise.all(slotSurfaces.map(async surface => [
          surface.slot, { ...await decodeBase64Png(surface.pngBytesBase64, surface.width, surface.height),
            slot: surface.slot, textureKey: archive.key, revision: 0 },
        ] as const)));
        return { model: ir, surfaces, camera: {}, diagnostic: diagnostics[0] };
      }
      const result = await window.workbench?.models.presetPreview(options);
      if (!result) throw new Error(tr('model.error.io', '无法读取模板'));
      if (!result.ok) throw new Error(tr(result.messageKey, result.code));
      const { model, slotSurfaces, camera, diagnostic } = result.value;
      const surfaces = new Map<string, ModelTextureSurface>(await Promise.all(slotSurfaces.map(async surface => [
        surface.slot, { ...await decodeBase64Png(surface.pngBytesBase64, surface.width, surface.height),
          slot: surface.slot, textureKey: `${options.presetId}:${options.textureMode}:${options.textureVariant}`, revision: 0 },
      ] as const)));
      return { model, surfaces, camera, diagnostic };
    }

    const THUMB_DISK_VERSION = 'v2';
    const thumbDiskKey = (version: CreatorTemplateVersion) =>
      `${THUMB_DISK_VERSION}:${version.id}:${version.originalVariants[0]?.id ?? ''}:${version.archive ? JSON.stringify(version.archive) : ''}`;
    const pendingDiskWrites: { key: string; dataUrl: string }[] = [];
    let diskWriteTimer = 0;
    function flushDiskThumbnails(): void {
      diskWriteTimer = 0;
      if (!pendingDiskWrites.length) return;
      const batch = pendingDiskWrites.splice(0, 32);
      void window.studio?.['previewCache:put']?.(batch).catch(() => {});
      if (pendingDiskWrites.length) diskWriteTimer = window.setTimeout(flushDiskThumbnails, 250);
    }
    function queueDiskThumbnail(key: string, dataUrl: string): void {
      if (!dataUrl || !dataUrl.startsWith('data:image/')) return;
      pendingDiskWrites.push({ key, dataUrl });
      if (!diskWriteTimer) diskWriteTimer = window.setTimeout(flushDiskThumbnails, 180);
    }
    let scrollingUntil = 0;
    presetGrid.addEventListener('scroll', () => { scrollingUntil = performance.now() + 110; }, { passive: true });
    function encodeThumbnailCanvas(): string {
      try {
        const webp = thumbnailCanvas.toDataURL('image/webp', 0.86);
        if (webp.startsWith('data:image/webp')) return webp;
      } catch {}
      return thumbnailCanvas.toDataURL();
    }

    function thumbnail(version: CreatorTemplateVersion): Promise<string> {
      const diskKey = thumbDiskKey(version);
      const cached = thumbnails.get(version.id);
      if (cached) return cached;
      const pending = (async () => {
        try {
          const hitRes = await window.studio?.['previewCache:get']?.([diskKey]) as { ok?: boolean; value?: Record<string, string> } | undefined;
          const hit = hitRes?.ok ? hitRes.value?.[diskKey] : '';
          if (hit) return hit;
        } catch {}
        if (version.missingGeometry) {
          const result = await window.workbench?.models.presetPreview({
            presetId: version.presetId, textureOnly: true, textureVariant: version.originalVariants[0]?.id,
          });
          const url = result?.ok ? `data:image/png;base64,${result.value.pngBytesBase64}` : '';
          if (url) queueDiskThumbnail(diskKey, url);
          return url;
        }
        const { model, surfaces, camera } = await fetchTemplate({
          presetId: version.presetId, textureMode: 'original', textureVariant: version.originalVariants[0]?.id
        }, version.archive);
        thumbnailModel = model;
        thumbnailSurfaces = surfaces;
        if (!thumbnailRenderer) {
          thumbnailRenderer = ModelRender.mount(thumbnailCanvas, () => thumbnailModel,
            (_, slot) => thumbnailSurfaces.get(slot) ?? null,
            'thumbnail', { ...templateCamera, ...camera }, { grid: false, lighting: true });
          thumbnailRenderer.resize(140, 104, 1);
        }
        thumbnailRenderer.fitModel();
        thumbnailRenderer.render();
        const url = encodeThumbnailCanvas();
        queueDiskThumbnail(diskKey, url);
        return url;
      })().catch(() => {
        thumbnails.delete(version.id);
        return '';
      });
      thumbnails.set(version.id, pending);
      return pending;
    }

    function scheduleThumbnails(): void {
      if (thumbnailFrame || !newDialog.open || !visibleThumbnails.size || thumbnailsInFlight >= 1) return;
      const waitMs = Math.max(0, scrollingUntil - performance.now());
      const run = () => {
        thumbnailFrame = 0;
        if (!newDialog.open || !visibleThumbnails.size || thumbnailsInFlight >= 1) return;
        const batchArtworks: Element[] = [];
        const batchVersions: CreatorTemplateVersion[] = [];
        for (const artwork of visibleThumbnails) {
          const version = pendingThumbnails.get(artwork);
          if (!version) { visibleThumbnails.delete(artwork); continue; }
          batchArtworks.push(artwork);
          batchVersions.push(version);
          if (batchArtworks.length >= 16) break;
        }
        if (!batchArtworks.length) return;
        const uncachedPairs = batchVersions
          .map((v, i) => ({ artwork: batchArtworks[i], version: v, diskKey: thumbDiskKey(v) }))
          .filter(pair => !thumbnails.has(pair.version.id));
        const processOne = (artwork: Element, version: CreatorTemplateVersion) => {
          visibleThumbnails.delete(artwork);
          pendingThumbnails.delete(artwork);
          thumbnailObserver.unobserve(artwork);
          thumbnailsInFlight++;
          void thumbnail(version).then(url => {
            const image = artwork.querySelector('img');
            if (url && image && artwork.isConnected) image.src = url;
          }).finally(() => {
            thumbnailsInFlight--;
            scheduleThumbnails();
          });
        };
        if (uncachedPairs.length > 1 && window.studio?.['previewCache:get']) {
          thumbnailsInFlight++;
          void (window.studio['previewCache:get'](uncachedPairs.map(p => p.diskKey)) as Promise<{ ok?: boolean; value?: Record<string, string> }>)
            .then(res => {
              const hits = res?.ok ? (res.value ?? {}) : {};
              let renderedMiss = false;
              for (const pair of uncachedPairs) {
                const hit = hits[pair.diskKey];
                if (hit) {
                  thumbnails.set(pair.version.id, Promise.resolve(hit));
                  visibleThumbnails.delete(pair.artwork);
                  pendingThumbnails.delete(pair.artwork);
                  thumbnailObserver.unobserve(pair.artwork);
                  const image = pair.artwork.querySelector('img');
                  if (image && pair.artwork.isConnected) image.src = hit;
                } else if (!renderedMiss) {
                  renderedMiss = true;
                  thumbnailsInFlight--;
                  processOne(pair.artwork, pair.version);
                  return;
                }
              }
              thumbnailsInFlight--;
              scheduleThumbnails();
            }).catch(() => {
              thumbnailsInFlight--;
              processOne(batchArtworks[0], batchVersions[0]);
            });
          return;
        }
        processOne(batchArtworks[0], batchVersions[0]);
      };
      if (waitMs > 4) {
        thumbnailScheduleKind = 'timeout';
        thumbnailFrame = window.setTimeout(run, waitMs);
      } else if (typeof (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback === 'function') {
        thumbnailScheduleKind = 'idle';
        thumbnailFrame = (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback(run, { timeout: 60 });
      } else {
        thumbnailScheduleKind = 'raf';
        thumbnailFrame = requestAnimationFrame(run);
      }
    }

    function updateOuterLayer(): void {
      const hiddenSkinParts = skinPartsByEdition[templateEdition];
      const parts = Object.values(previewModel?.skinLayers?.parts ?? {});
      templateViewport?.setHidden(parts.filter(part => !part.visible || hiddenSkinParts.has(part.part)).flatMap(part => part.cubeIds));
      outerToggle.checked = parts.length > 0 && parts.every(part => !hiddenSkinParts.has(part.part));
      outerToggle.indeterminate = parts.some(part => hiddenSkinParts.has(part.part)) &&
        parts.some(part => !hiddenSkinParts.has(part.part));
      skinPartControls.replaceChildren();
      for (const part of parts) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !hiddenSkinParts.has(part.part);
        input.onchange = () => {
          if (input.checked) hiddenSkinParts.delete(part.part);
          else hiddenSkinParts.add(part.part);
          updateOuterLayer();
          skinPartControls.querySelectorAll<HTMLInputElement>('input')[parts.indexOf(part)]?.focus();
        };
        label.append(input, tr(`creator.skin.${part.part}`, part.part.replaceAll('_', ' ')));
        skinPartControls.append(label);
      }
    }

    async function renderTemplatePreview(fit: boolean): Promise<void> {
      const serial = ++previewSerial;
      const version = templateVersion;
      previewReady = false;
      createTemplate.disabled = true;
      showTemplateStatus('');
      previewModel = null;
      previewSurfaces.clear();
      updateOuterLayer();
      templateViewport?.render();
      const dimensions = templateSettings.querySelector<HTMLOutputElement>('output');
      if (dimensions) dimensions.value = '';
      if (!version) return;
      if (version.missingGeometry) {
        showTemplateStatus(tr('model.error.missingGeometry', '缺几何，仅有贴图'));
        return;
      }
      try {
        const scale = templateTextureScale();
        if (!Number.isFinite(scale) || scale <= 0) {
          showTemplateStatus(tr('creator.archive.invalidScale', 'Enter a positive texture scale.'));
          return;
        }
        const { model, surfaces, camera, diagnostic } = await fetchTemplate({
          presetId: version.presetId, variantId: version.variantId, textureMode, textureVariant,
          ...(scale !== 1 && { scale, sampling: templateSampling })
        }, version.archive);
        if (serial !== previewSerial || !newDialog.open) return;
        previewModel = model;
        previewSurfaces = surfaces;
        const surface = surfaces.values().next().value;
        if (dimensions && surface) dimensions.value = `${surface.width}×${surface.height}`;
        templateViewport ??= createCreatorViewport(document.getElementById('creator-template-viewport')!, {
          docId: 'template', compact: true, compactLabel: tr('creator.template.preview', '模板预览'),
          camera: { ...templateCamera, ...camera }, options: { grid: false },
          mountPreview: (canvas, camera, options) =>
            ModelRender.mount(canvas, () => previewModel, (_, slot) => previewSurfaces.get(slot) ?? null, 'template', camera, options)
        });
        templateViewport.setOptions({ wireframe: !version.archive && textureMode === 'blank', lighting: version.archive ? true : textureMode !== 'directional' });
        updateOuterLayer();
        if (fit) templateViewport.fitModel();
        previewReady = model.cubes.length > 0;
        if (diagnostic) showTemplateStatus(tr(diagnostic.messageKey, diagnostic.code));
        createTemplate.disabled = creating || !previewReady;
      } catch (error) {
        if (serial === previewSerial) showTemplateStatus(String(error));
      }
    }

    function templateButton(label: string, selected: boolean, run: () => void): HTMLButtonElement {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-pressed', String(selected));
      button.onclick = run;
      return button;
    }

    function renderTemplateSettings(): void {
      templateSettings.replaceChildren();
      outerToggle.disabled = !templateVersion?.hasOuterLayer;
      templateHeading.hidden = !templateFamily || !templateVersion;
      if (!templateFamily || !templateVersion) return;
      templateFamilyNameLabel.textContent = templateFamilyName(templateFamily);
      templateVersionBadge.textContent = templateBadge(templateVersion);
      const group = (key: string, buttons: HTMLElement[], label = tr(`creator.template.${key}`, key)) => {
        const row = document.createElement('div');
        row.className = 'cw-template-group';
        const title = document.createElement('span');
        title.textContent = label;
        const controls = document.createElement('div');
        controls.className = 'cw-edition-tabs';
        controls.append(...buttons);
        row.append(title, controls);
        templateSettings.append(row);
      };
      const category = document.createElement('span');
      category.textContent = tr(`creator.preset.cat.${templateFamily.category}`, templateFamily.category);
      group('category', [category]);
      if (templateFamily.category === 'skin') {
        const skins = presetsCache.filter(family => family.category === 'skin').flatMap(family => {
          const version = family.editions[templateEdition]?.find(item => item.texSize[1] === 64 && visibleTemplateVersions.has(item.id));
          return version ? [templateButton(templateFamilyName(family), templateFamily?.familyId === family.familyId &&
            templateVersion?.texSize[1] === 64, () => selectTemplate(family, templateEdition, version))] : [];
        });
        const legacyFamily = presetsCache.find(family => family.category === 'skin' &&
          family.editions[templateEdition]?.some(version => version.texSize[1] === 32 && visibleTemplateVersions.has(version.id)));
        const legacy = legacyFamily?.editions[templateEdition]?.find(version => version.texSize[1] === 32 && visibleTemplateVersions.has(version.id));
        if (legacyFamily && legacy) skins.push(templateButton(tr('creator.skin.classic', 'Classic 64×32 · hat only'),
          templateVersion.texSize[1] === 32, () => selectTemplate(legacyFamily, templateEdition, legacy)));
        group('skinStyle', skins, tr('creator.skin.style', 'Skin style'));
      }
      const editionEntries = (templateFamily.editions[templateEdition] ?? []).filter(entry => visibleTemplateVersions.has(entry.id));
      group('version', editionEntries.map(entry => {
        const javaItem = entry.archive?.ref.edition === 'java' ? javaArchiveItem(entry.archive.key) : undefined;
        const javaBlock = entry.archive?.ref.edition === 'java' ? javaArchiveBlock(entry.archive.key) : undefined;
        const blockStem = entry.archive?.key.replace(/^.*\//, '').replace(/\.json$/i, '') ?? '';
        const entryName = (entry as { names?: { zhHans?: string; en?: string } }).names;
        const variantTitle = editionEntries.length > 1 && !entry.archive
          ? (window.i18n?.locale?.() === 'en-US' ? (entryName?.en ?? entry.aliases[0]) : (entryName?.zhHans ?? entryName?.en ?? entry.aliases[0]))
          : '';
        const display = javaItem ? (javaItem.definition ? tr('creator.template.itemDefinition', 'Item definition') :
          tr('creator.template.rawItemModel', 'Raw model')) :
          javaBlock ? (javaBlock.blockstate ? tr('creator.template.blockstate', '方块状态（默认/复合）') :
            blockStem || tr('creator.template.blockModel', 'Block model')) :
          entry.archive ? (entry.archive.archiveVariant ?? entry.texSize.join('×')) :
          variantTitle ? `${variantTitle} · ${entry.texSize.join('×')}` : entry.texSize.join('×');
        const button = templateButton(`${templateBadge(entry)} · ${display}`,
          entry.id === templateVersion?.id, () => selectTemplate(templateFamily!, templateEdition, entry));
        button.title = [entry.aliases[0], tr(entry.noteKey, entry.label)].filter(Boolean).join(' · ');
        return button;
      }));
      const sourceVersion = document.createElement('span');
      const sourceGame = templateVersion.sourceRef.gameVersion;
      const archiveRef = templateVersion.archive?.ref;
      if (archiveRef?.distribution === 'cem' || sourceGame !== templateVersion.label) {
        sourceVersion.textContent = archiveRef?.distribution === 'cem' ? `CEM · ${archiveRef.revision}` :
          !sourceGame || sourceGame === 'unknown' ? tr('status.unknown', 'Unknown') : sourceGame;
        group('sourceVersion', [sourceVersion], tr('creator.template.sourceVersion', 'Source snapshot'));
      }
      const scale = modelScaleControls();
      const dimensions = document.createElement('output');
      scale.choice.value = templateScaleChoice;
      scale.custom.value = templateCustomScale;
      scale.custom.hidden = templateScaleChoice !== 'custom';
      scale.sampling.value = templateSampling;
      const showDimensions = () => {
        const size = templateVersion?.texSize ?? [0, 0];
        const factor = scale.factor();
        dimensions.value = Number.isFinite(factor) && factor > 0
          ? size.map(side => Math.max(1, Math.round(side * factor))).join('×') : '';
      };
      const updateScale = () => {
        templateScaleChoice = scale.choice.value;
        templateCustomScale = scale.custom.value;
        templateSampling = scale.sampling.value as ModelTextureSampling;
        showDimensions();
        void renderTemplatePreview(false);
      };
      scale.choice.addEventListener('change', updateScale);
      scale.custom.addEventListener('input', updateScale);
      scale.sampling.addEventListener('change', updateScale);
      showDimensions();
      group('scale', [scale.choice, scale.custom, scale.sampling, dimensions], tr('projectNotes.templateScale', 'Scale'));
      if (templateVersion.archive) return;
      group('texture', (['blank', 'directional', 'original'] as const).map(mode =>
        templateButton(tr(`creator.template.${mode}`, mode), textureMode === mode, () => {
          textureMode = mode;
          renderTemplateSettings();
          void renderTemplatePreview(false);
        })));
      if (textureMode === 'original') group('variant', templateVersion.originalVariants.map(variant => {
        const button = templateButton(tr(variant.labelKey, variant.name ?? variant.id), variant.id === textureVariant, () => {
          textureVariant = variant.id;
          renderTemplateSettings();
          void renderTemplatePreview(false);
        });
        const dot = document.createElement('i');
        dot.style.backgroundColor = variant.swatch;
        button.prepend(dot);
        return button;
      }));
      if (textureMode === 'directional') group('legend', [
        ['north', '#6bb6e8'], ['up', '#eef6fc'], ['side', '#a86464'], ['south', '#4a7ea8'], ['down', '#445063']
      ].map(([face, color]) => {
        const item = document.createElement('span');
        const dot = document.createElement('i');
        dot.style.backgroundColor = color;
        item.append(dot, tr(`creator.template.face.${face}`, face));
        return item;
      }));
    }

    function selectTemplate(family: CreatorTemplateFamily, edition: CreatorEdition, version: CreatorTemplateVersion, remember = true): void {
      if (!visibleTemplateVersions.has(version.id)) return;
      const fit = templateVersion?.presetId !== version.presetId || !templateViewport;
      templateFamily = family;
      templateEdition = edition;
      templateVersion = version;
      if (remember) gallerySelection.set(gallerySource, { familyId: family.familyId, variantId: version.variantId });
      if (!version.originalVariants.some(variant => variant.id === textureVariant)) textureVariant = version.originalVariants[0]?.id ?? '';
      for (const card of Array.from(presetGrid.querySelectorAll<HTMLButtonElement>('[data-family]'))) {
        const selected = card.dataset.family === family.familyId && card.dataset.edition === edition;
        card.setAttribute('aria-pressed', String(selected));
        const badge = card.querySelector('small');
        if (badge) {
          badge.textContent = selected ? templateBadge(version) : badge.dataset.defaultLabel ?? '';
          badge.dataset.kind = selected ? edition : card.dataset.edition;
        }
      }
      renderTemplateSettings();
      void renderTemplatePreview(fit);
    }

    function templateFamilyName(family: CreatorTemplateFamily): string {
      const fallback = document.documentElement.lang.startsWith('zh') ? family.names?.zhHans : undefined;
      return tr(family.nameKey, fallback ?? family.names?.en ?? family.familyId);
    }

    function templateBadge(version: CreatorTemplateVersion): string {
      const compatibility = version.label !== '·' ? version.label :
        tr('status.unknown', 'Unknown');
      return compatibility;
    }

    function renderPresets(): void {
      thumbnailObserver.disconnect();
      pendingThumbnails.clear();
      visibleThumbnails.clear();
      visibleTemplateVersions.clear();
      presetGrid.replaceChildren();
      const terms = presetSearch.value.normalize('NFKC').trim().toLowerCase().split(/\s+/);
      const activeEditions = [galleryEdition];
      const merged = new Map(presetsCache.map(family => [family.familyId, family]));
      for (const family of archiveFamilies.get(gallerySource) ?? []) {
        const bundled = merged.get(family.familyId);
        merged.set(family.familyId, { ...family, editions: { ...bundled?.editions, [galleryEdition]: [
          ...family.editions[galleryEdition] ?? [], ...bundled?.editions[galleryEdition] ?? [],
        ] } });
      }
      const fullCatalog = [...merged.values()];
      for (const button of Array.from(kindFilter.querySelectorAll<HTMLButtonElement>('button'))) {
        button.setAttribute('aria-pressed', String(button.dataset.kind === galleryKind));
      }
      const previousFilter = versionFilter.value;
      const versionOptions = activeEditions.flatMap(edition => {
        const labels = new Set(fullCatalog.flatMap(family =>
          family.editions[edition]?.map(entry => entry.label).filter(label => label !== '·') ?? []));
        return [...labels].sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map(label =>
          new Option(label, `${edition}:${label}`));
      });
      versionFilter.replaceChildren(new Option(tr('creator.template.allVersions', 'All versions'), ''), ...versionOptions);
      versionFilter.value = versionOptions.some(option => option.value === previousFilter) ? previousFilter : '';
      const hideVersionFilter = (galleryKind === 'block' || galleryKind === 'item') && Boolean(sourceChoices.get(gallerySource)?.cached);
      versionFilter.hidden = hideVersionFilter;
      const versionFilterWrap = versionFilter.closest<HTMLElement>('.ui-dropdown');
      if (versionFilterWrap) versionFilterWrap.hidden = hideVersionFilter;
      const [filterEdition, filter] = versionFilter.value.split(':');
      for (const button of Array.from(newDialog.querySelectorAll<HTMLButtonElement>('[data-creator-edition]'))) {
        button.setAttribute('aria-pressed', String(button.dataset.creatorEdition === gallerySource));
      }
      const matchesVersion = (edition: CreatorEdition, entry: CreatorTemplateVersion) => {
        if (!filter) return true;
        if (edition !== filterEdition) return false;
        if (entry.label === filter) return true;
        if (!/[+-]$/.test(filter) || !entry.minVersion && !entry.maxVersion) return false;
        const point = filter.replace(/[+-]$/, '');
        const compare = (bound: string) => {
          const left = point.split('.').map(Number), right = bound.split('.').map(Number);
          for (let index = 0; index < Math.max(left.length, right.length); index++) {
            const difference = (left[index] ?? 0) - (right[index] ?? 0);
            if (difference) return difference;
          }
          return 0;
        };
        return (!entry.minVersion || compare(entry.minVersion) >= 0) &&
          (!entry.maxVersion || compare(entry.maxVersion) <= 0 || point.startsWith(`${entry.maxVersion}.`));
      };
      const choices = fullCatalog.flatMap(family => {
        const kind = family.libraryKind ?? (family.category === 'skin' ? 'skin' : family.category === 'block_entity' ? 'block' :
          ['armor', 'equipment'].includes(family.category) ? 'item' : 'entity');
        if (galleryKind && galleryKind !== kind) return [];
        const name = templateFamilyName(family);
        const category = tr(`creator.preset.cat.${family.category}`, family.category);
        const matching: CreatorTemplateFamily['editions'] = {};
        for (const edition of activeEditions) {
          const versions = family.editions[edition]?.filter(entry => matchesVersion(edition, entry));
          if (versions?.length) matching[edition] = versions;
        }
        const edition = activeEditions.find(edition => matching[edition]?.length);
        if (!edition) return [];
        const versions = matching[edition]!;
        const aliases = versions.flatMap(version => version.aliases).join(' ');
        const text = `${name} ${family.familyId} ${category} ${aliases}`.normalize('NFKC').toLowerCase();
        if (!terms.every(term => text.includes(term))) return [];
        for (const version of versions) visibleTemplateVersions.add(version.id);
        return [{ family, edition, versions, version: versions[0], name, kind, count: versions.length }];
      });
      const total = choices.reduce((count, choice) => count + choice.count, 0);
      templateCount.textContent = tr('creator.template.count', `${choices.length} / ${total}`, { count: choices.length, total });
      for (const { family, edition, version, name, kind } of choices) {
        const card = templateButton(name, false, () => selectTemplate(family, edition, version));
        card.className = 'cw-template-card';
        card.dataset.family = family.familyId;
        card.dataset.edition = edition;
        card.title = name;
        const label = document.createElement('span');
        label.className = 'cw-template-label';
        label.textContent = name;
        const artwork = document.createElement('span');
        artwork.className = 'cw-template-art';
        const image = document.createElement('img');
        image.alt = '';
        artwork.append(image);
        const badge = document.createElement('small');
        badge.dataset.kind = edition;
        badge.dataset.defaultLabel = templateBadge(version);
        badge.textContent = badge.dataset.defaultLabel;
        artwork.append(badge);
        const category = document.createElement('span');
        category.className = 'cw-template-kind';
        category.textContent = tr(`creator.preset.cat.${kind}`, kind);
        card.replaceChildren(artwork, label, category);
        presetGrid.append(card);
        if (newDialog.open) {
          pendingThumbnails.set(artwork, version);
          thumbnailObserver.observe(artwork);
        }
      }
      const remembered = gallerySelection.get(gallerySource);
      const match = choices.find(choice => choice.family.familyId === remembered?.familyId);
      const version = match?.versions.find(entry => entry.variantId === remembered?.variantId);
      const first = choices[0];
      if (newDialog.open && match) selectTemplate(match.family, match.edition, version ?? match.version, false);
      else if (newDialog.open && first && !remembered) selectTemplate(first.family, first.edition, first.version, false);
      else {
        templateFamily = undefined;
        templateVersion = undefined;
        createTemplate.disabled = true;
        renderTemplateSettings();
        void renderTemplatePreview(false);
        if (presetsCache.length && !choices.length) showTemplateStatus(tr('creator.template.empty', '没有匹配的模板'));
      }
    }

    function makeCard(title: string, extra?: HTMLElement): { card: HTMLElement } {
      const card = document.createElement('section');
      card.className = 'cw-card';
      const head = document.createElement('div');
      head.className = 'cw-card-title';
      const label = document.createElement('span');
      label.textContent = title;
      head.append(label);
      if (extra) head.append(extra);
      card.append(head);
      return { card };
    }

    function appendModelActionsCard(panel: HTMLElement, doc: ModelDocumentSummary, view: ModelViewState): void {
      const card = document.createElement('section');
      card.className = 'cw-card cw-model-header-card';

      const topRow = document.createElement('div');
      topRow.className = 'cw-inline-row';
      const title = document.createElement('strong');
      title.className = 'cw-model-title';
      title.textContent = doc.title;
      const badge = document.createElement('span');
      badge.className = 'cw-doc-tab-kind';
      badge.textContent = doc.ir.format.toUpperCase();
      topRow.append(title, badge);
      card.append(topRow);

      const btnRow = document.createElement('div');
      btnRow.className = 'cw-slot-btns';
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'is-accent';
      saveBtn.textContent = tr('save', '保存');
      saveBtn.onclick = () => void saveActiveModel(doc.docId);

      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.textContent = tr('undo', '撤销');
      undoBtn.disabled = !doc.canUndo;
      undoBtn.onclick = () => applyUndoRedo(doc.docId, false);

      const redoBtn = document.createElement('button');
      redoBtn.type = 'button';
      redoBtn.textContent = tr('redo', '重做');
      redoBtn.disabled = !doc.canRedo;
      redoBtn.onclick = () => applyUndoRedo(doc.docId, true);

      const saveAsBtn = document.createElement('button');
      saveAsBtn.type = 'button';
      saveAsBtn.textContent = tr('creator.action.saveAs', '另存为…');
      const saveFormat = document.createElement('select');
      saveFormat.setAttribute('aria-label', tr('creator.action.saveAsFormat', '另存格式'));
      saveFormat.append(new Option(tr('creator.action.saveAsProject', '独立模型项目'), 'project'),
        new Option('Blockbench (.bbmodel)', 'bbmodel'), new Option('Bedrock (.geo.json)', 'bedrock'),
        new Option('GeckoLib (.geo.json)', 'gecko'), new Option('Java (.json)', 'java'));
      saveAsBtn.onclick = () => void saveAsActiveModel(saveFormat.value as Parameters<typeof saveAsActiveModel>[0], doc.docId);

      btnRow.append(saveBtn, undoBtn, redoBtn, saveFormat, saveAsBtn);
      card.append(btnRow);

      if (view.interactionMode === 'edit') {
        const gizmoRow = document.createElement('div');
        gizmoRow.className = 'cw-segmented';
        const tools: Array<{ id: CreatorGizmoTool; label: string }> = [
          { id: 'select', label: tr('creator.tool.select', '选择') },
          { id: 'move', label: tr('creator.tool.move', '移动') },
          { id: 'resize', label: tr('creator.tool.resize', '缩放') },
          { id: 'rotate', label: tr('creator.tool.rotate', '旋转') },
          { id: 'pivot', label: tr('creator.tool.pivot', '枢轴') }
        ];
        for (const t of tools) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'cw-seg-btn';
          b.setAttribute('aria-pressed', String(gizmoTool === t.id));
          b.textContent = t.label;
          b.onclick = () => {
            gizmoTool = t.id;
            const sel = gizmoSelection(doc, getMeta(doc).selectedId);
            for (const v of viewsForDoc(doc.docId)) {
              v.viewport.setGizmoMode(v.interactionMode === 'edit' ? gizmoTool : 'none', sel);
            }
            renderModelPanel();
          };
          gizmoRow.append(b);
        }
        card.append(gizmoRow);
      }

      panel.append(card);
    }

    function appendOutlinerCard(panel: HTMLElement, doc: ModelDocumentSummary): void {
      const meta = getMeta(doc);
      const tools = document.createElement('div');
      tools.className = 'cw-outliner-actions';

      const addCubeBtn = document.createElement('button');
      addCubeBtn.type = 'button';
      addCubeBtn.className = 'cw-mini-btn';
      addCubeBtn.textContent = '+ ■';
      addCubeBtn.title = tr('creator.tool.addCube', '添加方块');
      addCubeBtn.onclick = () => {
        const id = `cube_${Date.now().toString(36)}`;
        const parentBone = doc.ir.bones.find(b => b.id === meta.selectedId)?.id ?? doc.ir.bones[0]?.id ?? null;
        CreatorCore.editModel(doc.docId, {
          op: 'putCube',
          value: {
            id,
            name: `cube_${doc.ir.cubes.length + 1}`,
            bone: parentBone,
            origin: [-4, 0, -4],
            size: [8, 8, 8],
            pivot: [0, 4, 0],
            rotation: [0, 0, 0],
            inflate: 0,
            mirror: false,
            uv: { kind: 'box', offset: [0, 0] }
          }
        });
        selectGeometry(CreatorCore.getDocument(doc.docId) || doc, id);
        syncDocTabs(doc.docId);
      };

      const addBoneBtn = document.createElement('button');
      addBoneBtn.type = 'button';
      addBoneBtn.className = 'cw-mini-btn';
      addBoneBtn.textContent = '+ ◇';
      addBoneBtn.title = tr('creator.tool.addBone', '添加骨骼');
      addBoneBtn.onclick = () => {
        const id = `bone_${Date.now().toString(36)}`;
        CreatorCore.editModel(doc.docId, {
          op: 'putBone',
          value: { id, name: `bone_${doc.ir.bones.length + 1}`, parent: null, pivot: [0, 0, 0], rotation: [0, 0, 0] }
        });
        selectGeometry(CreatorCore.getDocument(doc.docId) || doc, id);
        syncDocTabs(doc.docId);
      };

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'cw-mini-btn';
      delBtn.textContent = '×';
      delBtn.title = tr('creator.tool.delete', '删除选中');
      delBtn.disabled = !meta.selectedId;
      delBtn.onclick = () => removeSelectedGeometry(doc);

      tools.append(addCubeBtn, addBoneBtn, delBtn);
      const { card } = makeCard(tr('creator.panel.outliner', '骨骼与方块树'), tools);
      const list = document.createElement('div');
      list.className = 'cw-outliner-list';

      const addRow = (id: string, label: string, kind: 'bone' | 'cube', depth: number) => {
        const hidden = meta.hiddenIds.has(id);
        const row = document.createElement('div');
        row.className = 'cw-tree-item' + (meta.selectedId === id ? ' is-selected' : '') + (hidden ? ' is-hidden-node' : '');
        row.style.paddingLeft = `${6 + depth * 12}px`;

        const eye = document.createElement('button');
        eye.type = 'button';
        eye.className = 'cw-tree-eye';
        eye.innerHTML = hidden ? EYE_CLOSED_SVG : EYE_OPEN_SVG;
        eye.onclick = e => {
          e.stopPropagation();
          const freshDoc = CreatorCore.getDocument(doc.docId) || doc;
          const nextSet = new Set<string>(freshDoc.entry.hiddenIds ?? Array.from(meta.hiddenIds));
          if (nextSet.has(id)) nextSet.delete(id);
          else nextSet.add(id);
          const nextHiddenIds = Array.from(nextSet);
          const edited = CreatorCore.editModel(doc.docId, { op: 'setHidden', hiddenIds: nextHiddenIds } as unknown as ModelCommand);
          const synced = edited?.entry.hiddenIds ?? nextHiddenIds;
          meta.hiddenIds = new Set<string>(synced);
          for (const v of viewsForDoc(doc.docId)) v.viewport.setHidden(synced);
          syncDocTabs(doc.docId);
          renderModelPanel();
        };

        const ico = document.createElement('span');
        ico.className = 'cw-tree-kind-ico';
        ico.textContent = kind === 'bone' ? '◇' : '■';
        const text = document.createElement('span');
        text.className = 'cw-tree-label';
        text.textContent = label;

        row.append(eye, ico, text);
        row.onclick = () => selectGeometry(doc, id);
        list.append(row);
      };

      const boneIds = new Set(doc.ir.bones.map(b => b.id));
      for (const bone of doc.ir.bones) {
        addRow(bone.id, bone.name || bone.id, 'bone', bone.parent ? 1 : 0);
        for (const cube of doc.ir.cubes) {
          if (cube.bone === bone.id) addRow(cube.id, cube.name || cube.id, 'cube', bone.parent ? 2 : 1);
        }
      }
      for (const cube of doc.ir.cubes) {
        if (!cube.bone || !boneIds.has(cube.bone)) addRow(cube.id, cube.name || cube.id, 'cube', 0);
      }

      card.append(list);
      panel.append(card);
    }

    function appendTransformCard(panel: HTMLElement, doc: ModelDocumentSummary): void {
      const meta = getMeta(doc);
      const { card } = makeCard(tr('creator.panel.transform', '空间变换'));
      const cube = doc.ir.cubes.find(c => c.id === meta.selectedId) || null;
      const bone = !cube ? doc.ir.bones.find(b => b.id === meta.selectedId) || null : null;

      if (!cube && !bone) {
        const empty = document.createElement('div');
        empty.className = 'cw-inline-row cw-muted-note';
        empty.textContent = tr('creator.noSelection', '在 3D 视口或大纲树中选择骨骼/方块以编辑变换与 UV');
        card.append(empty);
        panel.append(card);
        return;
      }

      const addVec3Row = (labelText: string, vec: ModelVec3, step: number, onCommit: (next: ModelVec3) => void) => {
        const lbl = document.createElement('div');
        lbl.className = 'cw-xyz-label';
        lbl.textContent = labelText;
        card.append(lbl);

        const grid = document.createElement('div');
        grid.className = 'cw-xyz-grid';
        const axes: Array<['x' | 'y' | 'z', number]> = [['x', 0], ['y', 1], ['z', 2]];
        for (const [axis, idx] of axes) {
          const cell = document.createElement('div');
          cell.className = `cw-xyz-cell is-${axis}`;
          const tag = document.createElement('span');
          tag.className = 'cw-xyz-tag';
          tag.textContent = axis.toUpperCase();
          const inp = document.createElement('input');
          inp.type = 'number';
          inp.step = String(step);
          inp.className = 'cw-num-input';
          inp.value = String(round1(vec[idx]));
          inp.onchange = () => {
            const val = Number(inp.value);
            if (!Number.isFinite(val)) return;
            const next: ModelVec3 = [vec[0], vec[1], vec[2]];
            next[idx] = round1(val);
            onCommit(next);
          };
          cell.append(tag, inp);
          grid.append(cell);
        }
        card.append(grid);
      };

      if (cube) {
        addVec3Row(tr('creator.transform.position', '位置 (Origin)'), cube.origin, 0.5, next => {
          CreatorCore.editModel(doc.docId, { op: 'putCube', value: { ...cube, origin: next } });
          syncDocTabs(doc.docId);
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        });
        addVec3Row(tr('creator.transform.size', '尺寸 (Size)'), cube.size, 0.5, next => {
          CreatorCore.editModel(doc.docId, {
            op: 'putCube',
            value: { ...cube, size: [Math.max(0, next[0]), Math.max(0, next[1]), Math.max(0, next[2])] }
          });
          syncDocTabs(doc.docId);
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
          window.pixelEditor?.redrawAllCanvases();
        });
        addVec3Row(tr('creator.transform.pivot', '枢轴 (Pivot)'), cube.pivot, 0.5, next => {
          CreatorCore.editModel(doc.docId, { op: 'putCube', value: { ...cube, pivot: next } });
          syncDocTabs(doc.docId);
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        });
        addVec3Row(tr('creator.transform.rotation', '旋转 (Rotation)'), cube.rotation, 1, next => {
          CreatorCore.editModel(doc.docId, { op: 'putCube', value: { ...cube, rotation: next } });
          syncDocTabs(doc.docId);
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        });

        const extraRow = document.createElement('div');
        extraRow.className = 'cw-inline-row';
        const infLbl = document.createElement('label');
        infLbl.className = 'cw-compact-check';
        infLbl.textContent = tr('creator.transform.inflate', '膨胀');
        const infInp = document.createElement('input');
        infInp.type = 'number';
        infInp.step = '0.25';
        infInp.className = 'cw-num-input cw-num-sm';
        infInp.value = String(round1(cube.inflate));
        infInp.onchange = () => {
          const val = Number(infInp.value);
          if (!Number.isFinite(val)) return;
          CreatorCore.editModel(doc.docId, { op: 'putCube', value: { ...cube, inflate: round1(val) } });
          syncDocTabs(doc.docId);
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        };
        infLbl.append(infInp);

        const mirLbl = document.createElement('label');
        mirLbl.className = 'cw-compact-check';
        const mirChk = document.createElement('input');
        mirChk.type = 'checkbox';
        mirChk.checked = Boolean(cube.mirror);
        mirChk.onchange = () => {
          CreatorCore.editModel(doc.docId, { op: 'putCube', value: { ...cube, mirror: mirChk.checked } });
          syncDocTabs(doc.docId);
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        };
        mirLbl.append(mirChk, document.createTextNode(tr('creator.transform.mirror', '镜像 UV')));
        extraRow.append(infLbl, mirLbl);
        card.append(extraRow);
      } else if (bone) {
        addVec3Row(tr('creator.transform.pivot', '枢轴 (Pivot)'), bone.pivot, 0.5, next => {
          CreatorCore.editModel(doc.docId, { op: 'putBone', value: { ...bone, pivot: next } });
          syncDocTabs(doc.docId);
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        });
        addVec3Row(tr('creator.transform.rotation', '旋转 (Rotation)'), bone.rotation, 1, next => {
          CreatorCore.editModel(doc.docId, { op: 'putBone', value: { ...bone, rotation: next } });
          syncDocTabs(doc.docId);
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        });
      }

      panel.append(card);
    }

    function appendUvMappingCard(panel: HTMLElement, doc: ModelDocumentSummary): void {
      const meta = getMeta(doc);
      const cube = doc.ir.cubes.find(c => c.id === meta.selectedId);
      if (!cube) return;
      const { card } = makeCard(tr('creator.panel.uv', 'UV 映射'));

      const seg = document.createElement('div');
      seg.className = 'cw-segmented';
      const boxBtn = document.createElement('button');
      boxBtn.type = 'button';
      boxBtn.className = 'cw-seg-btn';
      boxBtn.textContent = tr('creator.uv.box', 'Box UV');
      boxBtn.setAttribute('aria-pressed', String(cube.uv.kind === 'box'));
      boxBtn.onclick = () => {
        if (cube.uv.kind === 'box') return;
        CreatorCore.editModel(doc.docId, { op: 'setUV', cubeId: cube.id, value: { kind: 'box', offset: [0, 0] } });
        renderModelPanel();
        for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        window.pixelEditor?.redrawAllCanvases();
      };
      const faceBtn = document.createElement('button');
      faceBtn.type = 'button';
      faceBtn.className = 'cw-seg-btn';
      faceBtn.textContent = tr('creator.uv.faces', 'Per-face (逐面)');
      faceBtn.setAttribute('aria-pressed', String(cube.uv.kind === 'faces'));
      faceBtn.onclick = () => {
        if (cube.uv.kind === 'faces') return;
        const faces: Partial<Record<ModelFace, ModelFaceUV>> = {};
        for (const face of ALL_FACES) faces[face] = ModelMath.faceMapping(cube, face);
        CreatorCore.editModel(doc.docId, { op: 'setUV', cubeId: cube.id, value: { kind: 'faces', faces } });
        renderModelPanel();
        for (const v of viewsForDoc(doc.docId)) v.viewport.render();
        window.pixelEditor?.redrawAllCanvases();
      };
      seg.append(boxBtn, faceBtn);
      card.append(seg);

      const makeNum = (lbl: string, val: number, onChange: (n: number) => void) => {
        const wrap = document.createElement('div');
        const l = document.createElement('div');
        l.className = 'cw-xyz-label';
        l.textContent = lbl;
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.className = 'cw-num-input';
        inp.value = String(val);
        inp.onchange = () => {
          const n = Number(inp.value);
          if (Number.isFinite(n)) onChange(n);
        };
        wrap.append(l, inp);
        return wrap;
      };

      if (cube.uv.kind === 'box') {
        const boxUv = cube.uv;
        const row = document.createElement('div');
        row.className = 'cw-uv-2col';
        row.append(
          makeNum('U', boxUv.offset[0], u => {
            CreatorCore.editModel(doc.docId, { op: 'setUV', cubeId: cube.id, value: { kind: 'box', offset: [u, boxUv.offset[1]] } });
            for (const v of viewsForDoc(doc.docId)) v.viewport.render();
            window.pixelEditor?.redrawAllCanvases();
          }),
          makeNum('V', boxUv.offset[1], v => {
            CreatorCore.editModel(doc.docId, { op: 'setUV', cubeId: cube.id, value: { kind: 'box', offset: [boxUv.offset[0], v] } });
            for (const v of viewsForDoc(doc.docId)) v.viewport.render();
            window.pixelEditor?.redrawAllCanvases();
          })
        );
        card.append(row);
      } else {
        const facesUv = cube.uv;
        const facesGrid = document.createElement('div');
        facesGrid.className = 'cw-uv-faces-grid';
        for (const f of ALL_FACES) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'cw-face-btn';
          b.textContent = tr(FACE_LABEL_KEYS[f], f.toUpperCase());
          b.setAttribute('aria-pressed', String(meta.selectedFace === f));
          b.onclick = () => {
            meta.selectedFace = f;
            renderModelPanel();
          };
          facesGrid.append(b);
        }
        card.append(facesGrid);

        const fuv = facesUv.faces[meta.selectedFace] ?? { slot: meta.activeSlot || 'layer0', uv: [0, 0, 16, 16] as [number, number, number, number] };
        const commitFace = (nextFace: ModelFaceUV) => {
          const nextFaces = { ...facesUv.faces, [meta.selectedFace]: nextFace };
          CreatorCore.editModel(doc.docId, { op: 'setUV', cubeId: cube.id, value: { kind: 'faces', faces: nextFaces } });
          renderModelPanel();
          for (const v of viewsForDoc(doc.docId)) v.viewport.render();
          window.pixelEditor?.redrawAllCanvases();
        };

        const row = document.createElement('div');
        row.className = 'cw-uv-2col';
        row.append(
          makeNum('U1', fuv.uv[0], n => commitFace({ ...fuv, uv: [n, fuv.uv[1], fuv.uv[2], fuv.uv[3]] })),
          makeNum('V1', fuv.uv[1], n => commitFace({ ...fuv, uv: [fuv.uv[0], n, fuv.uv[2], fuv.uv[3]] })),
          makeNum('U2', fuv.uv[2], n => commitFace({ ...fuv, uv: [fuv.uv[0], fuv.uv[1], n, fuv.uv[3]] })),
          makeNum('V2', fuv.uv[3], n => commitFace({ ...fuv, uv: [fuv.uv[0], fuv.uv[1], fuv.uv[2], n] }))
        );
        card.append(row);
      }

      panel.append(card);
    }

    function appendTextureSlotsCard(panel: HTMLElement, doc: ModelDocumentSummary): void {
      const meta = getMeta(doc);
      const { card } = makeCard(tr('creator.panel.textureSlots', '贴图槽与绑定'));
      for (const slot of listSlotsForDoc(doc)) {
        const surf = CreatorCore.getSlotSurface(doc.docId, slot);
        const item = document.createElement('div');
        item.className = 'cw-slot-item' + (meta.activeSlot === slot ? ' is-active' : '');

        const head = document.createElement('div');
        head.className = 'cw-slot-head';
        const name = document.createElement('span');
        name.className = 'cw-slot-name';
        name.textContent = slot;
        const dim = document.createElement('span');
        dim.className = 'cw-slot-dim';
        dim.textContent = surf ? `${surf.width}×${surf.height}` : `${doc.ir.uvSize[0]}×${doc.ir.uvSize[1]}`;
        head.append(name, dim);

        const path = document.createElement('div');
        path.className = 'cw-slot-path';
        path.textContent = surf?.textureKey || doc.ir.textures[slot] || doc.entry.slots[slot]?.png || '—';

        const btns = document.createElement('div');
        btns.className = 'cw-slot-btns';

        const open2dBtn = document.createElement('button');
        open2dBtn.type = 'button';
        open2dBtn.className = 'is-accent';
        open2dBtn.textContent = tr('creator.viewport.open2dTexture', '2D 贴图');
        open2dBtn.onclick = e => {
          e.stopPropagation();
          meta.activeSlot = slot;
          void openSlotInNative2d(doc, slot, true);
        };

        const importBtn = document.createElement('button');
        importBtn.type = 'button';
        importBtn.textContent = tr('creator.action.bindFileTex', '导入 PNG');
        importBtn.onclick = e => {
          e.stopPropagation();
          void bindSlotTexture(doc, slot, 'file');
        };

        const blankBtn = document.createElement('button');
        blankBtn.type = 'button';
        blankBtn.textContent = tr('creator.action.bindBlankTex', '空白贴图');
        blankBtn.onclick = e => {
          e.stopPropagation();
          void bindSlotTexture(doc, slot, 'blank');
        };

        btns.append(open2dBtn, importBtn, blankBtn);
        item.append(head, path, btns);
        item.onclick = () => {
          meta.activeSlot = slot;
          renderModelPanel();
          syncStatusBar();
        };
        card.append(item);
      }
      panel.append(card);
    }

    function appendProjectModelsCard(panel: HTMLElement, doc: ModelDocumentSummary): void {
      if (doc.mode !== 'project' || !doc.projectRoot) return;
      const entries = getDocProjectEntries(doc);
      if (entries.length <= 1) return;
      const { card } = makeCard(tr('creator.panel.projectModels', '项目内模型'));
      const list = document.createElement('div');
      list.className = 'cw-outliner-list';
      for (const entry of entries) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'cw-project-entry-btn' + (entry.id === doc.entry.id ? ' is-active' : '');
        const badge = document.createElement('span');
        badge.className = 'cw-doc-tab-kind';
        badge.textContent = entry.format === 'java' ? 'JSON' : entry.format === 'preset' ? '3D' : 'GEO';
        const name = document.createElement('span');
        name.className = 'cw-tree-label';
        name.textContent = entry.name || entry.id;
        item.append(badge, name);
        item.onclick = () => void openStandaloneAction('open-project', undefined, doc.projectRoot!, entry.id);
        list.append(item);
      }
      card.append(list);
      panel.append(card);
    }

    let overlayCatalog: Awaited<ReturnType<WorkbenchModelsBridge['listOverlayPresets']>> | undefined;
    let overlayLoading = false;

    function appendOverlaysCard(panel: HTMLElement, doc: ModelDocumentSummary): void {
      const template = doc.entry.template;
      const instances = doc.entry.overlays ?? [];
      if (!template && !instances.length) return;
      const card = document.createElement('div');
      card.className = 'cw-panel-card';
      const title = document.createElement('h3');
      const overlayText = (key: string, vars?: Record<string, string | number>) => window.i18n?.t(`creator.overlay.${key}`, vars) ?? key;
      title.textContent = overlayText('title');
      card.append(title);
      panel.append(card);
      const notice = (text: string) => {
        const line = document.createElement('p');
        line.textContent = text;
        card.append(line);
      };
      if (!overlayCatalog && !overlayLoading && window.workbench?.models) {
        overlayLoading = true;
        void window.workbench.models.listOverlayPresets().then(result => {
          overlayCatalog = result;
          renderModelPanel();
        }).finally(() => { overlayLoading = false; });
      }
      const catalog = overlayCatalog?.ok ? overlayCatalog.value : null;
      const compatible = catalog?.definitions.filter(({ hosts, id, replaceHostSubtree }) => {
        if (replaceHostSubtree && instances.some(instance => !instance.unresolved && instance.definition.id === id)) return false;
        if (!template || !hosts.families.includes(template.familyId) ||
          (hosts.editions && !hosts.editions.includes(template.edition)) ||
          (hosts.variants && !hosts.variants.includes(template.variantId))) return false;
        const min = hosts.minVersion?.[template.edition];
        return !min || !template.gameVersion || template.gameVersion.localeCompare(min, undefined, { numeric: true }) >= 0;
      }) ?? [];
      const choices = document.createElement('select');
      choices.setAttribute('aria-label', overlayText('definition'));
      choices.append(...compatible.map(definition => new Option(definition.id, definition.id)));
      const add = document.createElement('button');
      add.textContent = overlayText('attach');
      add.disabled = !compatible.length;
      add.onclick = async () => {
        const definition = compatible.find(item => item.id === choices.value);
        if (!catalog || !definition) return;
        add.disabled = true;
        const instanceId = `overlay-${crypto.randomUUID()}`;
        let geometry: ModelIR | undefined;
        let preview: Awaited<ReturnType<typeof fetchTemplate>> | undefined;
        let hasOriginal = false;
        if (definition.geometryRef !== 'host') {
          const options = { presetId: definition.geometryRef,
            ...(template && { overlayHost: { ...template, definitionId: definition.id } }) };
          try {
            preview = await fetchTemplate({ ...options, textureMode: 'original' });
            hasOriginal = true;
          } catch {
            try { preview = await fetchTemplate({ ...options, textureMode: 'blank' }); }
            catch { notice(overlayText('missingGeometry', { ref: definition.geometryRef })); }
          }
          geometry = preview?.model;
        } else if (template && definition.textureResources?.[template.familyId]) {
          try {
            preview = await fetchTemplate({ presetId: doc.entry.preset?.id ?? '',
              overlayTexture: { definitionId: definition.id, familyId: template.familyId } });
            hasOriginal = true;
          } catch {
            notice(overlayText('blankTexture'));
          }
        }
        const current = CreatorCore.getDocument(doc.docId);
        if (!current) return;
        const slotBindings: Record<string, string> = {};
        const missingSlots: string[] = [];
        const bindings: Parameters<typeof ModelRuntime.attachOverlay>[2] = [];
        const source = geometry ?? current.ir;
        const geometrySlots = new Set(source.cubes.flatMap(cube => cube.uv.kind === 'box' ? ['layer0']
          : Object.values(cube.uv.faces).map(face => face.slot)));
        if (!geometrySlots.size) geometrySlots.add('layer0');
        for (const [index, original] of [...geometrySlots].entries()) {
          const semantic = definition.textureSlots[index] ?? `${definition.textureSlots[0]}_${index + 1}`;
          const slot = `${instanceId}-${semantic}`;
          slotBindings[original] = slot;
          slotBindings[semantic] ??= slot;
          const [width, height] = ModelMath.slotUvSize(source, original);
          const hostSaddle = definition.id === 'horse_saddle' && current.ir.edition === 'bedrock' &&
            current.ir.bones.some(bone => bone.name.toLowerCase() === 'saddle');
          const originalSurface = definition.replaceHostSubtree || hostSaddle ? CreatorCore.getSlotSurface(doc.docId, original) :
            hasOriginal ? preview?.surfaces.get(original) : undefined;
          if (!originalSurface) missingSlots.push(slot);
          bindings.push({ slot, sheet: { png: `textures/${slot}.png`, label: semantic }, surface: {
            slot, textureKey: `model://${doc.docId}/${slot}`, width: originalSurface?.width ?? width,
            height: originalSurface?.height ?? height, revision: 0,
            data: originalSurface?.data.slice() ?? new Uint8ClampedArray(width * height * 4),
          } });
        }
        ModelRuntime.attachOverlay(doc.docId, {
          instanceId, definitionRevision: catalog.revision, definition, visible: true, slotBindings, geometry, missingSlots,
          ...(definition.id === 'armor_outer' && { state: { equipmentSlot: 'chest' } }),
        }, bindings);
        if (doc.mode !== 'pack') for (const { slot, surface } of bindings) {
          hydrateNativeSlot(doc, slot, surface.textureKey, surface);
          CreatorCore.reconnectSlotSurface(doc.docId, slot, surface.textureKey);
        }
        renderModelPanel();
      };
      if (compatible.length) card.append(choices, add);
      const pending = ModelRuntime.composeOverlays(doc.ir, instances).pending;
      const meta = getMeta(doc);
      const selected = instances.find(instance => meta.selectedId?.startsWith(`${instance.instanceId}:`));
      const exportModel = async (piece?: ModelOverlayInstance) => {
        const models = window.workbench?.models;
        if (!models) return;
        if (doc.diagnostics?.length && notifyBlockedModelSave(doc)) return;
        const visible = (piece ? [piece] : instances.filter(instance => instance.visible)).filter(ModelRuntime.overlayMatches);
        if (piece && !visible.length) {
          notice(overlayText('nothingToExport'));
          return;
        }
        const scene = ModelRuntime.composeOverlays(doc.ir, piece ? [piece] : instances, Boolean(piece));
        const visibleIds = new Set(visible.map(instance => instance.instanceId));
        if (scene.pending.some(item => visibleIds.has(item.instanceId)) ||
          (piece && !scene.ir.cubes.some(cube => cube.overlayInstanceId === piece.instanceId))) {
          notice(overlayText('missingBindings'));
          return;
        }
        if (piece) scene.ir.cubes = scene.ir.cubes.filter(cube => cube.overlayInstanceId === piece.instanceId);
        const dynamic = visible.filter(instance => instance.definition.material.dynamic ||
          instance.definition.material.mode === 'emissive' || instance.definition.material.tint);
        if (dynamic.length) {
          notice(overlayText('staticMaterials', { materials: dynamic.map(instance => instance.definition.id).join(', ') }));
          if (!window.confirm(overlayText('confirmStatic'))) return;
        }
        const used = new Set(scene.ir.cubes.flatMap(cube => cube.uv.kind === 'box' ? ['layer0']
          : Object.values(cube.uv.faces).map(face => face.slot)));
        const slots = Object.fromEntries(Object.entries(doc.entry.slots).filter(([slot]) => used.has(slot)));
        scene.ir.textures = Object.fromEntries(Object.entries(scene.ir.textures).filter(([slot]) => used.has(slot)));
        const prepared = await prepareModelTextures(doc, 'file', true);
        if (!prepared) return;
        const textures = Object.fromEntries(Object.entries(prepared.textures).filter(([slot]) => used.has(slot)));
        const name = piece ? `${doc.title}-${piece.definition.id}` : doc.title;
        const result = await models.saveAs({ targetKind: 'bbmodel', name, ir: scene.ir,
          entry: { id: crypto.randomUUID(), name, format: 'bbmodel', slots }, textures });
        if (!result.ok) notice(result.message || tr(result.messageKey, result.code));
      };
      for (const instance of instances) {
        if (instance.unresolved || !instance.definition) {
          notice(overlayText('unresolved', { instance: instance.instanceId, definition: instance.definition?.id ?? window.i18n?.t('status.unknown') ?? 'Unknown',
            revision: instance.definitionRevision }));
          continue;
        }
        const row = document.createElement('div');
        row.className = 'cw-slot-btns';
        const show = document.createElement('input');
        show.type = 'checkbox';
        show.checked = instance.visible;
        show.setAttribute('aria-label', overlayText('show', { id: instance.definition.id }));
        show.onchange = () => {
          CreatorCore.setOverlays(doc.docId, instances.map(item => item === instance ? { ...item, visible: show.checked } : item));
          renderModelPanel();
        };
        const select = document.createElement('button');
        select.textContent = instance.definition.id;
        select.setAttribute('aria-pressed', String(selected === instance));
        select.onclick = () => selectGeometry(doc, `${instance.instanceId}:`);
        const paint = document.createElement('select');
        paint.setAttribute('aria-label', overlayText('paintSlotFor', { id: instance.definition.id }));
        paint.append(new Option(overlayText('paintSlot'), ''), ...[...new Set(Object.values(instance.slotBindings))].map(slot =>
          new Option(doc.entry.slots[slot]?.label ?? slot, slot)));
        paint.value = Object.values(instance.slotBindings).includes(meta.activeSlot) ? meta.activeSlot : '';
        paint.onchange = () => { if (paint.value) { meta.activeSlot = paint.value; renderModelPanel(); } };
        const part = document.createElement('button');
        part.textContent = overlayText('exportPart');
        part.onclick = () => void exportModel(instance);
        row.append(show, select, paint, part);
        card.append(row);
        const missing = pending.filter(item => item.instanceId === instance.instanceId);
        if (missing.length) notice(overlayText('pending', { bones: [...new Set(missing.map(item => item.bone))].join(', ') }));
        for (const [key, expected] of Object.entries(instance.definition.when)) {
          const label = document.createElement('label');
          label.textContent = key;
          const setState = (value: string | number | boolean) => {
            const current = CreatorCore.getDocument(doc.docId);
            if (!current) return;
            CreatorCore.setOverlays(doc.docId, (current.entry.overlays ?? []).map(item => item.instanceId === instance.instanceId
              ? { ...item, state: { ...item.state, [key]: value } } : item));
            renderModelPanel();
          };
          if (expected === '*') {
            const input = document.createElement('input');
            input.value = String(instance.state?.[key] ?? '');
            input.placeholder = overlayText('anyValue');
            input.onchange = () => setState(input.value);
            label.append(input);
          } else {
            const values = Array.isArray(expected) ? expected : typeof expected === 'boolean' ? [expected, !expected] : [expected];
            const input = document.createElement('select');
            input.append(...values.map((value, index) => new Option(String(value), String(index))));
            if (!Array.isArray(expected) && typeof expected !== 'boolean') input.append(new Option(overlayText('unequipped'), '-1'));
            input.value = String(instance.state?.[key] === undefined ? 0 : values.indexOf(instance.state[key]));
            input.onchange = () => setState(values[Number(input.value)] ?? '');
            label.append(input);
          }
          card.append(label);
        }
        if (!ModelRuntime.overlayMatches(instance)) notice(overlayText('inactive', { id: instance.definition.id }));
        for (const slot of instance.missingSlots ?? []) {
          const surface = CreatorCore.getSlotSurface(doc.docId, slot);
          if (!surface?.data.some((value, index) => index % 4 === 3 && value > 0)) {
            notice(overlayText('missingSlot', { instance: instance.instanceId, slot: doc.entry.slots[slot]?.label ?? slot }));
          }
        }
        if (instance.definition.material.dynamic) notice(overlayText('staticPreview', { id: instance.definition.id }));
      }
      if (instances.length) {
        const merge = document.createElement('button');
        merge.textContent = overlayText('exportMerged');
        merge.onclick = () => void exportModel();
        card.append(merge);
        notice(overlayText('mergeFormats'));
      }
    }

    function renderModelPanel(): void {
      if (!modelPanelEl) return;
      modelPanelEl.replaceChildren();
      const view = getActiveView();
      const doc = view ? CreatorCore.getDocument(view.docId) : null;
      if (!view || !doc) {
        const empty = document.createElement('div');
        empty.className = 'cw-panel-empty';
        empty.textContent = tr('creator.panel.empty', '打开或激活一个 3D 模型标签页后，可在此编辑骨骼、方块、UV 与贴图槽。');
        modelPanelEl.append(empty);
        return;
      }
      appendModelActionsCard(modelPanelEl, doc, view);
      const skinParts = Object.values(doc.ir.skinLayers?.parts ?? {});
      if (skinParts.length) {
        const { card } = makeCard(tr('creator.template.outerLayer', 'Outer skin'));
        for (const part of skinParts) {
          const label = document.createElement('label');
          const check = document.createElement('input');
          check.type = 'checkbox';
          check.checked = !getMeta(doc).hiddenIds.has(part.boneId);
          check.onchange = () => {
            const current = CreatorCore.getDocument(doc.docId);
            if (!current) return;
            const hidden = new Set(current.entry.hiddenIds ?? []);
            if (check.checked) hidden.delete(part.boneId);
            else hidden.add(part.boneId);
            const edited = CreatorCore.editModel(doc.docId, { op: 'setHidden', hiddenIds: [...hidden] } as unknown as ModelCommand);
            if (edited) syncHiddenFromDoc(edited);
          };
          label.append(check, tr(`creator.skin.${part.part}`, part.part.replaceAll('_', ' ')));
          card.append(label);
        }
        modelPanelEl.append(card);
      }
      for (const diagnostic of doc.diagnostics) {
        const line = document.createElement('p');
        line.textContent = modelDiagnosticText(diagnostic);
        modelPanelEl.append(line);
      }
      appendOverlaysCard(modelPanelEl, doc);
      appendOutlinerCard(modelPanelEl, doc);
      appendTransformCard(modelPanelEl, doc);
      appendUvMappingCard(modelPanelEl, doc);
      appendTextureSlotsCard(modelPanelEl, doc);
      appendProjectModelsCard(modelPanelEl, doc);
    }

    function filterDocsForScope(scope?: { projectRoot?: string | null }): ModelDocumentSummary[] {
      const docs = CreatorCore.listDocuments();
      if (!scope || scope.projectRoot === undefined || scope.projectRoot === null) return docs;
      const target = normalizeMatchPath(scope.projectRoot);
      return docs.filter(doc => doc.mode === 'pack' && normalizeMatchPath(doc.projectRoot) === target);
    }

    window.pixelEditor?.setUvWireframeSource((textureKey, project) => {
      const norm = normalizeMatchPath(textureKey);
      if (!norm) return null;
      const packScoped = project?.root
        ? `pack://${normalizeMatchPath(project.root)}|${project.version || ''}|pack|${norm}`
        : null;
      for (const doc of CreatorCore.listDocuments()) {
        for (const slot of listSlotsForDoc(doc)) {
          const surf = CreatorCore.getSlotSurface(doc.docId, slot);
          if (!surf?.textureKey) continue;
          const surfNorm = normalizeMatchPath(surf.textureKey);
          if (surfNorm === norm || (packScoped && surfNorm === packScoped)) {
            return { docId: doc.docId, slot };
          }
        }
      }
      return null;
    });

    window.pixelEditor?.setAddMenuHandler(() => {
      if (document.querySelector('dialog[open]')) return;
      const anchor = document.activeElement?.getBoundingClientRect();
      addMenu.style.left = `${Math.max(8, Math.min(anchor?.left ?? 12, window.innerWidth - 235))}px`;
      addMenu.style.top = `${Math.min(anchor?.bottom ?? 86, window.innerHeight - 110)}px`;
      addMenu.togglePopover();
    });
    document.getElementById('creator-add-model')!.onclick = () => { addMenu.hidePopover(); openModelDialog(); };
    document.getElementById('creator-add-template')!.onclick = () => { addMenu.hidePopover(); openNewDialog(); };

    function removeSelectedGeometry(doc: ModelDocumentSummary): boolean {
      const meta = getMeta(doc);
      if (!meta.selectedId || !CreatorCore.editModel(doc.docId, { op: 'remove', id: meta.selectedId, children: 'reparent' })) return false;
      selectGeometry(doc, null);
      syncDocTabs(doc.docId);
      return true;
    }

    window.pixelEditor?.setModelCommandHandler((action, viewId) => {
      const view = modelViews.get(viewId);
      if (!view) return false;
      if (action === 'undo') {
        return applyUndoRedo(view.docId, false);
      }
      if (action === 'redo') {
        return applyUndoRedo(view.docId, true);
      }
      if (action === 'save') {
        return saveActiveModel(view.docId);
      }
      if (action === 'delete' && view.interactionMode === 'edit') {
        const doc = CreatorCore.getDocument(view.docId);
        return Boolean(doc && removeSelectedGeometry(doc));
      }
      return false;
    });

    for (const button of Array.from(newDialog.querySelectorAll<HTMLButtonElement>('[data-creator-edition]'))) {
      button.onclick = () => {
        gallerySource = button.dataset.creatorEdition as GallerySource;
        galleryEdition = gallerySource === 'netease' ? 'bedrock' : gallerySource;
        versionFilter.value = '';
        renderPresets();
        renderTemplateSources();
      };
    }
    versionFilter.onchange = renderPresets;
    for (const button of Array.from(kindFilter.querySelectorAll<HTMLButtonElement>('button'))) {
      button.onclick = () => { galleryKind = button.dataset.kind ?? ''; renderPresets(); };
    }
    outerToggle.onchange = () => {
      const hiddenSkinParts = skinPartsByEdition[templateEdition];
      hiddenSkinParts.clear();
      if (!outerToggle.checked) {
        for (const part of Object.values(previewModel?.skinLayers?.parts ?? {})) hiddenSkinParts.add(part.part);
      }
      updateOuterLayer();
    };
    spinToggle.onchange = () => {
      cancelAnimationFrame(spinFrame);
      let previous = performance.now();
      const spin = (now: number) => {
        if (!newDialog.open || !spinToggle.checked) return;
        const camera = templateViewport?.getCamera();
        if (camera?.kind === 'free') {
          templateViewport?.setCamera({ ...camera, yaw: (camera.yaw + Math.min(now - previous, 50) * 0.025) % 360 });
        }
        previous = now;
        spinFrame = requestAnimationFrame(spin);
      };
      if (spinToggle.checked) spinFrame = requestAnimationFrame(spin);
    };
    createTemplate.onclick = async () => {
      if (!templateFamily || !templateVersion || !visibleTemplateVersions.has(templateVersion.id) || creating || createTemplate.disabled) return;
      const session = dialogSessionId;
      const selection = { familyTitle: templateFamilyName(templateFamily), edition: templateEdition,
        version: templateVersion, presetId: templateVersion.presetId, textureMode, textureVariant,
        hiddenSkinParts: [...skinPartsByEdition[templateEdition]],
        scale: templateTextureScale(), sampling: templateSampling };
      const isCurrent = () => newDialog.open && session === dialogSessionId;
      creating = true;
      createTemplate.disabled = true;
      newDialog.setAttribute('aria-busy', 'true');
      try {
        const { presetId, textureMode, textureVariant, familyTitle } = selection;
        if (selection.version.archive) {
          const request = { ...selection.version.archive, mode: 'archive-template' as const,
            hiddenSkinParts: selection.hiddenSkinParts, scale: selection.scale, sampling: selection.sampling };
          const result = await window.workbench!.models.open(request);
          if (!result.ok) throw new Error(tr(result.messageKey, result.code));
          if (result.value) {
            await hydratePayload(result.value, 'paint');
            if (isCurrent()) newDialog.close();
          }
          return;
        }
        if (await openStandaloneAction('preset', presetId, undefined, undefined,
          { presetId, variantId: selection.version.variantId, textureMode, textureVariant,
            hiddenSkinParts: selection.hiddenSkinParts,
            ...(selection.scale !== 1 && { scale: selection.scale, sampling: selection.sampling }) }, familyTitle)) {
          if (isCurrent()) newDialog.close();
        } else if (isCurrent()) showTemplateStatus(statusNotice);
      } catch {
        if (isCurrent()) showTemplateStatus(tr('model.error.io', '无法创建模板'));
      } finally {
        if (isCurrent()) {
          creating = false;
          newDialog.removeAttribute('aria-busy');
          createTemplate.disabled = !previewReady;
        }
      }
    };
    newDialog.addEventListener('close', () => {
      if (newDialog.open) return;
      previewSerial++;
      cancelAnimationFrame(spinFrame);
      cancelThumbnailSchedule();
      thumbnailObserver.disconnect();
      pendingThumbnails.clear();
      visibleThumbnails.clear();
    });
    presetSearch.oninput = renderPresets;
    newDialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      newDialog.close();
    });
    document.getElementById('creator-new-cancel')!.onclick = () => newDialog.close();
    modelDialog.querySelectorAll<HTMLButtonElement>('[data-creator-model-close]').forEach(button => {
      button.onclick = () => modelDialog.close();
    });
    window.addEventListener('workbench:close-overlays', () => {
      if (newDialog.open) newDialog.close();
      if (modelDialog.open) modelDialog.close();
      addMenu.hidePopover();
    });

    CreatorCore.subscribe(event => {
      if (event.type === 'surface' || event.type === 'doc') {
        for (const v of viewsForDoc(event.docId)) v.viewport.render();
        syncDocTabs(event.docId);
        if (getActiveDoc()?.docId === event.docId) {
          syncStatusBar();
          if (event.type === 'doc') renderModelPanel();
        }
        window.pixelEditor?.redrawAllCanvases();
      }
    });

    window.addEventListener('i18nchange', () => {
      renderEmptyHub();
      renderNewActions();
      renderPresets();
      if (newDialog.open) renderTemplateSources();
      renderModelPanel();
      for (const v of modelViews.values()) v.viewport.syncLocale();
      syncStatusBar();
    });

    function activeNotesModel(): ModelDocumentSummary | null {
      const viewId = window.pixelEditor?.getActiveModelViewId();
      const view = viewId && modelViews.get(viewId);
      return view ? CreatorCore.getDocument(view.docId) : null;
    }

    function modelNotesIdentity(doc: ModelDocumentSummary): ModelResourceRef {
      const { entry } = doc;
      if (doc.mode === 'pack') return { projectId: getMeta(doc).projectId ?? doc.projectRoot!, variantId: doc.packVersion!,
        sourceRevision: getMeta(doc).sourceRevision ?? entry.sourceLock?.revision ?? 'workspace', sourceId: getDocPackSource(doc),
        resourceKey: entry.model ?? getPrimaryTextureKey(entry) };
      return { projectId: entry.id, variantId: entry.template?.variantId ?? entry.id,
        sourceRevision: entry.sourceLock?.revision ?? 'workspace', sourceId: entry.sourceLock?.sourceId,
        resourceKey: entry.sourceLock?.resourceKey ?? entry.base?.resourceKey ?? entry.id };
    }

    function modelNotesTarget(doc: ModelDocumentSummary): ModelResourceRef {
      const meta = getMeta(doc);
      const geometry = ModelRuntime.composeOverlays(doc.ir, doc.entry.overlays ?? [], true).ir;
      const cube = geometry.cubes.find(item => item.id === meta.selectedId);
      const bone = geometry.bones.find(item => item.id === meta.selectedId);
      return { ...modelNotesIdentity(doc), ...(cube && { partId: cube.id }),
        ...(bone && { boneId: bone.id }),
        ...(cube && ModelMath.faceMapping(cube, meta.selectedFace) && { faceId: meta.selectedFace }),
        ...(CreatorCore.getSlotSurface(doc.docId, meta.activeSlot) && { slotId: meta.activeSlot }) };
    }

    function findNotesSelection(doc: ModelDocumentSummary, ref: ModelResourceRef) {
      const geometry = ModelRuntime.composeOverlays(doc.ir, doc.entry.overlays ?? [], true).ir;
      const overlay = doc.entry.overlays?.find(item => item.instanceId === ref.partId);
      const selected = overlay ? (ref.boneId ? `${overlay.instanceId}:${ref.boneId}` :
        geometry.cubes.find(cube => cube.overlayInstanceId === overlay.instanceId)?.id) : ref.partId ?? ref.boneId;
      const cube = geometry.cubes.find(item => item.id === selected);
      const bone = geometry.bones.find(item => item.id === selected);
      const face = ALL_FACES.find(value => value === ref.faceId);
      if (((ref.partId || ref.boneId) && !cube && !bone) ||
          (ref.faceId && (!cube || !face || !ModelMath.faceMapping(cube, face))) ||
          (ref.slotId && (!CreatorCore.getSlotSurface(doc.docId, ref.slotId) ||
            doc.diagnostics.some(item => item.code === 'missingSlotProject' && item.vars?.slot === ref.slotId)))) return null;
      return { selected, face };
    }

    async function locateModelNotesSelection(doc: ModelDocumentSummary, ref: ModelNotesRef): Promise<boolean> {
      const selection = findNotesSelection(doc, ref);
      if (!selection) return false;
      const view = viewsForDoc(doc.docId)[0];
      if (view) window.pixelEditor?.activateModelViewTab(view.viewId);
      else openModelViewTab(doc, { mode: 'paint' });
      if (selection.selected) selectGeometry(doc, selection.selected, selection.face);
      if (ref.slotId) {
        getMeta(doc).activeSlot = ref.slotId;
        renderModelPanel();
        if (ref.layerId || ref.frameId || ref.uvRect) {
          const key = await openSlotInNative2d(doc, ref.slotId);
          const rect = ref.uvRect;
          return Boolean(key && window.pixelEditor?.locateTextureTarget(key, {
            layerId: ref.layerId, frameId: ref.frameId, uvRect: rect && { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
          }));
        }
      }
      return true;
    }

    window.creatorWorkspace = {
      getActiveNotesTarget() {
        const editor = window.pixelEditor;
        const key = editor?.activeKey();
        const owner = key && !editor?.getActiveModelViewId() ? editor?.getModelSlotOwner(key) : undefined;
        if (owner?.packRoot) {
          const doc = CreatorCore.getDocument(owner.docId);
          return doc?.mode === 'pack' ? { ...modelNotesIdentity(doc), slotId: owner.slot } : undefined;
        }
        const doc = activeNotesModel();
        return doc ? modelNotesTarget(doc) : undefined;
      },
      async openModelNotesSession() {
        const original = activeNotesModel();
        const models = window.workbench?.models;
        if (!original || original.mode === 'pack' || !models) return null;
        if (original.mode !== 'project' && !await saveAsActiveModel('project', original.docId)) return null;
        const currentDoc = () => CreatorCore.getDocument(original.docId);
        const saved = currentDoc();
        if (!saved?.sessionId || saved.mode !== 'project') return null;
        const sessionId = saved.sessionId;
        const validDoc = () => {
          const doc = currentDoc();
          return doc?.sessionId === sessionId && doc.mode === 'project' && doc.projectRoot === saved.projectRoot ? doc : null;
        };
        const matchingDoc = (ref: ModelResourceRef) => {
          const doc = validDoc();
          if (!doc || ref.missing) return null;
          const identity = modelNotesIdentity(doc);
          const same = ref.projectId === identity.projectId && (ref.scope === 'family'
            ? ref.familyId === doc.entry.template?.familyId
            : ref.variantId === identity.variantId && ref.sourceRevision === identity.sourceRevision &&
              ref.resourceKey === identity.resourceKey && (!ref.sourceId || ref.sourceId === identity.sourceId));
          return same ? doc : null;
        };
        const unwrapNotes = (result: WorkbenchResult<ProjectNotesDrawer.Snapshot>) => {
          if (!result.ok) throw new Error(result.message || tr(result.messageKey, result.code));
          return result.value;
        };
        return {
          read: async () => {
            if (!validDoc()) throw new Error(tr('projectNotes.invalidTarget', '备忘录目标已变更'));
            return unwrapNotes(await models.readModelNotes({ sessionId }));
          },
          write: async change => {
            if (!validDoc()) throw new Error(tr('projectNotes.invalidTarget', '备忘录目标已变更'));
            return unwrapNotes(await models.changeModelNotes({ sessionId, change }));
          },
          currentTarget: () => {
            const doc = validDoc();
            return doc ? modelNotesTarget(doc) : undefined;
          },
          exists: async ref => {
            const doc = matchingDoc(ref);
            return Boolean(doc && findNotesSelection(doc, ref));
          },
          locate: async ref => {
            const doc = matchingDoc(ref);
            return doc ? locateModelNotesSelection(doc, ref) : false;
          },
        };
      },
      async locateResourceRef(ref) {
        if (ref.missing) return false;
        const doc = CreatorCore.listDocuments().find(item => {
          if (ref.scope === 'family') return item.entry.template?.familyId === ref.familyId &&
            (item.entry.id === ref.projectId || item.projectRoot === ref.projectId || getMeta(item).projectId === ref.projectId);
          if (item.mode === 'pack') return (item.projectRoot === ref.projectId || getMeta(item).projectId === ref.projectId) && item.packVersion === ref.variantId &&
            (!ref.sourceId || getDocPackSource(item) === normalizePackSource(ref.sourceId)) &&
            (item.entry.model === ref.resourceKey || Object.values(item.entry.slots).some(slot => slot.png === ref.resourceKey));
          const { entry } = item;
          return (entry.id === ref.projectId || item.projectRoot === ref.projectId) &&
            (!ref.sourceId || entry.sourceLock?.sourceId === ref.sourceId) &&
            (entry.sourceLock?.revision ?? 'workspace') === ref.sourceRevision &&
            [entry.id, entry.model, entry.base?.resourceKey, entry.sourceLock?.resourceKey,
              ...Object.values(entry.slots).flatMap(slot => [slot.png, slot.rpmtex])].includes(ref.resourceKey);
        });
        return doc ? locateModelNotesSelection(doc, ref) : false;
      },
      setPageActive(active) {
        pageActive = active;
        syncStatusBar();
      },
      async openFromPack({ root, version, key, source, subMode: targetMode }) {
        const modelsApi = window.workbench?.models;
        if (!modelsApi) return false;
        const normRoot = normalizeMatchPath(root);
        const normKey = normalizeMatchPath(key);
        const normSource = normalizePackSource(source);
        const isTextureKey = normKey.endsWith('.png');
        const existing = CreatorCore.listDocuments().find(doc => {
          if (
            doc.mode !== 'pack' ||
            normalizeMatchPath(doc.projectRoot) !== normRoot ||
            (doc.packVersion || '') !== (version || '') ||
            getDocPackSource(doc) !== normSource
          ) return false;
          const docModel = normalizeMatchPath(doc.modelPath || doc.entry?.model);
          if (isTextureKey) return !docModel && Boolean(doc.entry?.preset?.id) && getPrimaryTextureKey(doc.entry) === normKey;
          return Boolean(docModel) && docModel === normKey;
        });
        if (existing) {
          const view = viewsForDoc(existing.docId)[0];
          if (view) {
            if (targetMode) {
              view.interactionMode = targetMode;
              view.viewport.setInteractionMode(targetMode);
            }
            window.pixelEditor?.activateModelViewTab(view.viewId);
          } else {
            openModelViewTab(existing, { mode: targetMode || 'paint' });
          }
          return true;
        }
        const res = await modelsApi.open({ mode: 'pack', root, version, key, source });
        if (!res.ok || !res.value) return false;
        await hydratePayload(res.value, targetMode || 'paint', source);
        return true;
      },
      async openStandalone(action, presetId) {
        if (action === 'model-dialog') {
          openModelDialog();
          return true;
        }
        if (action === 'preset' && !presetId) {
          openNewDialog();
          return true;
        }
        if (action === 'open-project' && presetId) {
          return openStandaloneAction('open-project', undefined, presetId);
        }
        return openStandaloneAction(action, presetId);
      },
      hasUnsavedChanges(scope) {
        return filterDocsForScope(scope).some(hasDirtyModelDocument);
      },
      async confirmCloseAll(scope) {
        for (const doc of filterDocsForScope(scope)) if (!await confirmModelDocument(doc)) return false;
        return true;
      },
      mountMiniPreview(container, payload) {
        const tempId = `__preview__:${++miniPreviewCounter}_${Math.random().toString(36).slice(2, 8)}`;
        CreatorCore.registerDocument({
          docId: tempId,
          isPreview: true,
          sessionId: null,
          title: payload.title,
          mode: payload.mode,
          projectRoot: payload.projectRoot,
          packVersion: payload.packVersion,
          modelPath: payload.modelPath,
          ir: payload.ir,
          entry: payload.entry,
          diagnostics: payload.diagnostics
        });
        let disposed = false;
        const vp = createCreatorViewport(container, {
          docId: tempId,
          compact: true,
          compactLabel: payload.title,
          interactionMode: 'preview',
          options: { lighting: true, grid: true, wireframe: false, pivots: false }
        });
        void (async () => {
          for (const surf of payload.slotSurfaces || []) {
            const decoded = await decodeBase64Png(surf.pngBytesBase64, surf.width, surf.height);
            if (disposed) return;
            CreatorCore.bindSlotSurface(tempId, surf.slot, {
              textureKey: surf.textureKey,
              width: decoded.width,
              height: decoded.height,
              data: decoded.data
            });
          }
          if (!disposed) {
            vp.fitModel();
            vp.render();
          }
        })();
        return {
          dispose() {
            disposed = true;
            vp.dispose();
            CreatorCore.closeDocument(tempId);
          }
        };
      },
      syncTheme() {
        for (const v of modelViews.values()) v.viewport.render();
      }
    };

    Object.assign(window.creatorWorkspace, {
      closeProjectDocuments(projectRoot?: string | null) {
        if (!projectRoot) return;
        const targetDocs = filterDocsForScope({ projectRoot });
        if (!targetDocs.length) return;
        for (const doc of targetDocs) {
          const views = viewsForDoc(doc.docId);
          for (const v of views) void window.pixelEditor?.closeModelViewTab(v.viewId, true);
          for (const key of Array.from(docLinked2dKeys.get(doc.docId) ?? [])) {
            void window.pixelEditor?.closeTabByKey(key, true);
          }
          releaseDocIfOrphaned(doc.docId);
        }
      },
      activate2d() {
        // 2D and 3D tabs coexist as peer tabs inside #draw-dock.
      }
    });

    renderEmptyHub();
    renderNewActions();
    renderModelPanel();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initCreatorWorkspace, { once: true });
    } else {
      initCreatorWorkspace();
    }
  }
}

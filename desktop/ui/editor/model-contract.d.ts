interface WorkbenchError {
  ok: false;
  code: string;
  messageKey: string;
  vars?: Record<string, string | number>;
  message?: string;
}

type WorkbenchResult<T> = { ok: true; value: T } | WorkbenchError;

declare namespace EditorCore {
  type ModelVec2 = [number, number];
  type ModelVec3 = [number, number, number];
  type ModelFace = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';
  type ModelFormat = 'java' | 'bedrock' | 'gecko' | 'preset' | 'bbmodel';
  type ModelDisplaySlot =
    | 'gui'
    | 'firstperson_lefthand'
    | 'firstperson_righthand'
    | 'thirdperson_lefthand'
    | 'thirdperson_righthand'
    | 'ground'
    | 'fixed'
    | 'head';

  interface ModelFaceUV {
    slot: string;
    uv: [number, number, number, number];
    rotation?: 0 | 90 | 180 | 270;
    mirrorU?: boolean;
    mirrorV?: boolean;
    tintindex?: number;
    cullface?: string;
  }

  type ModelUVMapping =
    | { kind: 'box'; offset: ModelVec2 }
    | { kind: 'faces'; faces: Partial<Record<ModelFace, ModelFaceUV>> };

  interface ModelBone {
    id: string;
    name: string;
    parent: string | null;
    pivot: ModelVec3;
    rotation: ModelVec3;
    mirror?: boolean;
    visible?: boolean;
  }

  interface ModelCube {
    id: string;
    name: string;
    bone: string | null;
    origin: ModelVec3;
    size: ModelVec3;
    pivot: ModelVec3;
    rotation: ModelVec3;
    rotationAxis?: 'x' | 'y' | 'z' | 'free';
    rescale?: boolean;
    inflate: number;
    mirror: boolean;
    visible?: boolean;
    generatedExtrusion?: boolean;
    overlayInstanceId?: string;
    drawOrder?: number;
    emissive?: boolean;
    uv: ModelUVMapping;
  }

  interface ModelDisplayTransform {
    rotation: ModelVec3;
    translation: ModelVec3;
    scale: ModelVec3;
  }

  type SkinPart = 'hat' | 'jacket' | 'left_sleeve' | 'right_sleeve' | 'left_pants' | 'right_pants';

  interface SkinOverlay {
    part: SkinPart;
    boneId: string;
    cubeIds: string[];
    textureSlot: string;
    visible: boolean;
  }

  interface SkinLayers {
    revision: 1;
    parts: Partial<Record<SkinPart, SkinOverlay>>;
  }

  interface ModelIR {
    skinLayers?: SkinLayers;
    locators?: { id: string; name: string; bone: string | null; position: ModelVec3; rotation: ModelVec3 }[];
    edition?: 'java' | 'bedrock';
    id: string;
    name: string;
    format: ModelFormat;
    formatVersion: string;
    geometryId: string;
    geometryIds?: string[];
    parentPath?: string | null;
    isExtrudedGenerated?: boolean;
    uvSize: ModelVec2;
    bones: ModelBone[];
    cubes: ModelCube[];
    textures: Record<string, string>;
    textureUv?: Record<string, { uvWidth: number; uvHeight: number }>;
    display: Partial<Record<ModelDisplaySlot, ModelDisplayTransform>>;
    ambientocclusion?: boolean;
    guiLight?: 'front' | 'side';
  }

  interface EntityPresetSummary {
    edition: 'java' | 'bedrock';
    id: string;
    revision: number;
    category: 'entity' | 'armor' | 'block_entity' | 'equipment';
    labelKey: string;
    defaultUvSize: ModelVec2;
    slots: string[];
    matchPatterns: string[];
  }

  type ModelCamera =
    | { kind: 'free'; target: ModelVec3; yaw: number; pitch: number; distance: number; projection?: 'orthographic' | 'perspective' }
    | { kind: 'ortho'; axis: ModelFace; target: ModelVec3; span: number }
    | { kind: 'display'; slot: ModelDisplaySlot; zoom: number };

  interface ModelViewportOptions {
    ignoreTransparent?: boolean;
    cutoutAlpha?: number;
    allowTransparentPick?: boolean;
    lighting?: boolean;
    grid?: boolean;
    wireframe?: boolean;
    pivots?: boolean;
    gizmoMode?: 'none' | 'select' | 'move' | 'resize' | 'rotate' | 'pivot';
    selectedId?: string | null;
  }

  interface ModelRayHit {
    instanceId?: string;
    modelId: string;
    cubeId: string;
    boneId: string | null;
    face: ModelFace;
    slot: string;
    u: number;
    v: number;
    pixelX: number;
    pixelY: number;
    worldPoint: ModelVec3;
  }

  interface ModelGizmoHit {
    axis: 'x' | 'y' | 'z';
    mode: 'move' | 'resize' | 'rotate' | 'pivot';
    originWorld: ModelVec3;
  }

  interface ModelProjectSheet {
    png: string;
    ase?: string;
    rpmtex?: string;
    label?: string;
  }

  interface OverlayBinding {
    partBone: string;
    hostBone: string;
    localTransform: { translation?: ModelVec3; rotation?: ModelVec3 };
  }

  interface OverlayDefinition {
    id: string;
    hosts: { families: string[]; editions?: CreatorEdition[]; minVersion?: Partial<Record<CreatorEdition, string>>; variants?: string[] };
    when: Record<string, string | number | boolean | (string | number | boolean)[]>;
    geometryRef: string;
    replaceHostSubtree?: boolean;
    bindings: OverlayBinding[];
    inflate: number;
    textureSlots: string[];
    textureResources?: Record<string, string>;
    material: { mode: 'cutout' | 'translucent' | 'emissive'; dynamic?: string; tint?: string };
    drawOrder: number;
  }

  interface ModelOverlayInstance {
    instanceId: string;
    definitionRevision: number;
    definition: OverlayDefinition;
    unresolved?: boolean;
    state?: Record<string, string | number | boolean>;
    missingSlots?: string[];
    visible: boolean;
    slotBindings: Record<string, string>;
    geometry?: ModelIR;
  }

  interface ModelProjectEntry {
    id: string;
    name: string;
    format: ModelFormat;
    model?: string;
    preset?: { id: string; revision: number };
    geometryId?: string;
    notes?: string;
    base?: { id: string; resourceKey?: string; state?: Record<string, string> };
    sourceLock?: ModelArchiveSourceRef & { resourceKey?: string; selectedRoot?: string };
    textureScale?: { factor: number; sampling: ModelTextureSampling };
    template?: { familyId: string; variantId: string; edition: CreatorEdition; gameVersion: string | null;
      textureId?: string; age?: 'baby'; bodyType?: 'small' | 'large'; state?: string; climate?: 'cold' | 'warm' | 'temperate' };
    overlays?: ModelOverlayInstance[];
    skinLayers?: SkinLayers;
    slots: Record<string, ModelProjectSheet>;
    hiddenIds?: string[];
    views?: { id: string; camera: ModelCamera }[];
  }

  type ModelCommand =
    | { op: 'putBone'; value: ModelBone }
    | { op: 'putCube'; value: ModelCube }
    | { op: 'remove'; id: string; children?: 'cascade' | 'reparent' | 'reject' }
    | { op: 'setUV'; cubeId: string; value: ModelUVMapping }
    | { op: 'setUvSize'; uvSize: ModelVec2 }
    | { op: 'setDisplay'; slot: ModelDisplaySlot; value: ModelDisplayTransform | null }
    | { op: 'setTextureSlot'; slot: string; ref: string }
    | { op: 'setHidden'; hiddenIds: string[] }
    | { op: 'localizeGeometry' };

  interface ModelTextureSurface {
    slot: string;
    textureKey: string;
    detachedFromBridge?: boolean;
    width: number;
    height: number;
    data: Uint8ClampedArray;
    revision: number;
  }

  interface ModelTextureStroke {
    sample(x: number, y: number): [number, number, number, number];
    dab(x: number, y: number): boolean;
    line(x0: number, y0: number, x1: number, y1: number): boolean;
    commit(): void;
    getCommitToken?(): string | null;
    cancel(): void;
  }

  interface ModelDiagnostic {
    code: string;
    messageKey: string;
    vars?: Record<string, string | number>;
  }

  interface ModelDocumentSummary {
    docId: string;
    sessionId: string | null;
    title: string;
    mode: 'pack' | 'project' | 'file' | 'preset';
    projectRoot: string | null;
    packVersion: string | null;
    packSource?: string | null;
    projectEntries?: { id: string; name: string; format: ModelFormat }[];
    modelPath: string | null;
    dirty: boolean;
    revision: number;
    ir: ModelIR;
    entry: ModelProjectEntry;
    diagnostics: ModelDiagnostic[];
    canUndo: boolean;
    canRedo: boolean;
  }

  interface ModelViewportInstance {
    setModel(docId: string | null): void;
    setCamera(camera: ModelCamera): void;
    getCamera(): ModelCamera;
    fitModel(): void;
    setHidden(ids: readonly string[]): void;
    setOptions(patch: Partial<ModelViewportOptions>): void;
    getOptions(): ModelViewportOptions;
    resize(cssWidth: number, cssHeight: number, dpr: number): void;
    render(): void;
    pick(localCssX: number, localCssY: number, options?: { allowTransparent?: boolean; slot?: string; cubeIds?: readonly string[] }): ModelRayHit | null;
    pickGizmo(localCssX: number, localCssY: number): ModelGizmoHit | null;
    projectWorld(point: ModelVec3): [number, number, number] | null;
    highlight(hit: ModelRayHit | null): void;
    dispose(): void;
  }

  interface CreatorCoreApi {
    registerDocument(init: {
      docId?: string;
      isPreview?: boolean;
      sessionId?: string | null;
      title: string;
      mode: 'pack' | 'project' | 'file' | 'preset';
      projectRoot?: string | null;
      packVersion?: string | null;
      packSource?: string | null;
      projectEntries?: { id: string; name: string; format: ModelFormat }[];
      modelPath?: string | null;
      ir: ModelIR;
      entry: ModelProjectEntry;
      diagnostics?: ModelDiagnostic[];
    }): ModelDocumentSummary;
    getDocument(docId: string): ModelDocumentSummary | null;
    setOverlays(docId: string, overlays: ModelOverlayInstance[]): void;
    listDocuments(): ModelDocumentSummary[];
    closeDocument(docId: string): void;
    markSaved(
      docId: string,
      patch?: {
        sessionId?: string | null;
        mode?: 'pack' | 'project' | 'file' | 'preset';
        projectRoot?: string | null;
        modelPath?: string | null;
        title?: string;
        ir?: ModelIR;
        entry?: ModelProjectEntry;
        savedAtRevision?: number;
      }
    ): void;
    bindSlotSurface(
      docId: string,
      slot: string,
      surface: { textureKey: string; width: number; height: number; data: Uint8ClampedArray; revision?: number } | null,
      options?: { markDirty?: boolean; sheet?: ModelProjectSheet }
    ): void;
    getDirtySlots?(docId: string): string[];
    getSlotSurface(docId: string, slot: string): ModelTextureSurface | null;
    reconnectSlotSurface(docId: string, slot: string, textureKey: string, bridgeKey?: string): void;
    captureSlotBaseline(docId: string, slot: string, pixels?: Pick<ModelTextureSurface, 'data' | 'width' | 'height'>): (() => void) | undefined;
    getUvWireframeRects(docId: string, slot?: string): {
      cubeId: string; cubeName: string; face: ModelFace; slot: string; rect: [number, number, number, number]; selected?: boolean;
    }[];
    editModel(docId: string, command: ModelCommand): ModelDocumentSummary | null;
    undoModel(docId: string): boolean;
    redoModel(docId: string): boolean;
    pendingBindingSlot(docId: string, redo: boolean): string | null;
    mountViewport(
      canvas: HTMLCanvasElement,
      docId: string | null,
      camera?: ModelCamera,
      options?: ModelViewportOptions
    ): ModelViewportInstance;
    beginTextureStroke(params: {
      docId: string;
      slot: string;
      tool: 'pencil' | 'eraser' | 'eyedropper' | 'fill';
      rgba?: [number, number, number, number];
      size?: number;
    }): ModelTextureStroke | null;
    subscribe(listener: (event: { type: 'doc' | 'surface' | 'list'; docId: string }) => void): () => void;
  }

  interface PixelSurfaceBridgeApi {
    exportPngBase64?(textureKey: string): string | null;
    undo?(textureKey: string): boolean;
    redo?(textureKey: string): boolean;
    undoForModel?(textureKey: string, expectedToken: string): 'matched' | 'stepped_newer' | 'already_undone' | 'evicted';
    redoForModel?(textureKey: string, expectedToken: string): 'matched' | 'stepped' | 'already_redone';
    isTokenActive?(textureKey: string, token: string): boolean;
    canUndo?(textureKey: string): boolean;
    canRedo?(textureKey: string): boolean;
    getSurface(textureKey: string): {
      docKey: string;
      width: number;
      height: number;
      data: Uint8ClampedArray;
      revision: number;
    } | null;
    beginStroke(params: {
      textureKey: string;
      tool: 'pencil' | 'eraser' | 'eyedropper' | 'fill';
      rgba: [number, number, number, number];
      size?: number;
    }): ModelTextureStroke | null;
    getActivePaintStyle(): { rgba: [number, number, number, number]; size: number; tool: string };
    setActiveColorRgba(rgba: [number, number, number, number]): void;
    subscribe(listener: (textureKey: string) => void): () => void;
  }

  const CreatorCore: CreatorCoreApi;
  let PixelSurfaceBridge: PixelSurfaceBridgeApi | undefined;
}

interface OpenedTextureSlotData {
  slot: string;
  textureKey: string;
  pngBytesBase64: string;
  width: number;
  height: number;
  ase?: ModelAseDocument;
  aseBytesBase64?: string;
  rpmtex?: TextureProjectSnapshot;
  rpmtexMissing?: boolean;
}

type ModelAseDocument = {
  width: number; height: number; palette?: { rgba: number[]; name?: string }[];
  layers: { name: string; type: number; childLevel: number; blendMode: number; opacity: number; visible: boolean; locked: boolean; reference: boolean }[];
  frames: { durationMs: number; cels: { layerIndex: number; bufferId: string | number; width: number; height: number; pixels: Uint8Array; x: number; y: number; opacity: number }[] }[];
  tags: { name: string; from: number; to: number; direction: number; color?: number[] }[];
};

type ModelTextureWrite = { pngBytesBase64: string; aseBytesBase64?: string; ase?: ModelAseDocument; flatten?: boolean;
  rpmtex?: TextureProjectSnapshot; rpmtexBytesBase64?: string };

type ModelTextureSampling = 'nearest' | 'bilinear';
type CatalogSourceRef = {sourceId:string;edition:'java'|'bedrock';distribution?:string;gameVersion:string;channel:string;revision:string;digest?:string|null};
type LanguageIssue = {lang:string;message:string};
type CatalogSourceRow = {ref:CatalogSourceRef;key?:string;label?:string;cached:boolean;downloadable:boolean;reason?:string|null;root?:string;roots?:string[];languageIssues?:LanguageIssue[]};

interface ModelArchiveSourceRef {
  edition: CreatorEdition;
  sourceId: string;
  revision: string;
  gameVersion: string;
  distribution: string;
  channel: string;
  digest: string | null;
}

interface ModelArchiveTemplate {
  key: string;
  kind: 'entity' | 'block' | 'item' | 'skin';
  label: string;
  zhHans?: string;
  translationKey?: string;
  familyId?: string;
  variantId?: string;
  presetId?: string;
  version?: string;
  archiveVariant?: string;
  geometryId?: string;
}
interface ModelArchiveTemplateRequest {
  ref: ModelArchiveSourceRef;
  archiveRoot?: string;
  key: string;
  presetId?: string;
  variantId?: string;
  archiveVariant?: string;
  textureKey?: string;
  blockState?: Record<string, string>;
  scale?: number;
  sampling?: ModelTextureSampling;
  overlayIds?: string[];
}

interface ModelResourceRef {
  projectId: string;
  variantId?: string;
  sourceRevision?: string;
  sourceId?: string;
  resourceKey?: string;
  scope?: 'family';
  familyId?: string;
  partId?: string;
  boneId?: string;
  faceId?: string;
  slotId?: string;
  layerId?: string;
  uvRect?: { x: number; y: number; width: number; height: number };
  missing?: boolean;
}

interface OpenedModelPayload {
  sessionId: string;
  rev: string;
  title: string;
  mode: 'pack' | 'project' | 'file' | 'preset';
  projectRoot: string | null;
  packVersion: string | null;
  source?: string | null;
  projectEntries?: { id: string; name: string; format: EditorCore.ModelFormat }[];
  modelPath: string | null;
  ir: EditorCore.ModelIR;
  entry: EditorCore.ModelProjectEntry;
  slotSurfaces: OpenedTextureSlotData[];
  diagnostics: EditorCore.ModelDiagnostic[];
}

type CreatorTextureMode = 'blank' | 'directional' | 'original';
type CreatorEdition = 'java' | 'bedrock';
interface CreatorTemplateVersion {
  id: string;
  label: string;
  minVersion?: string;
  maxVersion?: string;
  presetId: string;
  variantId: string;
  aliases: string[];
  missingGeometry?: boolean;
  sourceRef: { edition: CreatorEdition; gameVersion: string | null };
  archive?: ModelArchiveTemplateRequest;
  texSize: EditorCore.ModelVec2;
  hasOuterLayer: boolean;
  age?: 'baby';
  bodyType?: 'small' | 'large';
  state?: string;
  attachmentHost?: string;
  noteKey: string;
  originalVariants: { id: string; labelKey: string; name?: string; swatch: string; texturePath?: string;
    climate?: 'cold' | 'warm' | 'temperate' }[];
}
interface CreatorTemplateFamily {
  familyId: string;
  nameKey: string;
  names?: { zhHans?: string; en: string };
  category: string;
  libraryKind?: ModelArchiveTemplate['kind'];
  badge: { text: string; kind: CreatorEdition | 'version' } | null;
  editions: Partial<Record<CreatorEdition, CreatorTemplateVersion[]>>;
}
interface CreatorPresetTextureOptions {
  presetId: string;
  variantId?: string;
  textureOnly?: boolean;
  overlayTexture?: { definitionId: string; familyId: string };
  overlayHost?: { definitionId: string; familyId: string; edition: CreatorEdition; variantId: string };
  textureMode?: CreatorTextureMode;
  textureVariant?: string;
  scale?: number;
  sampling?: ModelTextureSampling;
  overlayIds?: string[];
  hiddenSkinParts?: EditorCore.SkinPart[];
}

type ModelConversionFormat = Exclude<EditorCore.ModelFormat, 'preset'>;
type ModelConversionStatus = 'direct' | 'approximate' | 'manual' | 'unsupported';

interface ModelConversionRequest {
  sessionId?: string;
  expectedRev?: string;
  ir?: EditorCore.ModelIR;
  input?: string | Record<string, unknown>;
  reference?: string;
  sourceFormat?: ModelConversionFormat;
  targetFormat: ModelConversionFormat;
  targetVersion?: string;
  geometryId?: string;
  targetGeometryId?: string;
  multiSlot?: 'split' | 'bake';
  textures?: Record<string, { pngBytesBase64: string }>;
}

interface ModelConversionReport {
  sourceFormat: ModelConversionFormat | null;
  targetFormat: ModelConversionFormat;
  status: ModelConversionStatus;
  diagnostics: {
    code: string;
    status: ModelConversionStatus;
    message: string;
    cubeId?: string;
    boneId?: string;
    face?: EditorCore.ModelFace;
    slot?: string;
    slots?: string[];
  }[];
  outputs: {
    model: Record<string, unknown>;
    ir: EditorCore.ModelIR;
    slot?: string;
    textureSlots: Record<string, string>;
    slotSurfaces: OpenedModelPayload['slotSurfaces'];
  }[];
}

interface WorkbenchModelsBridge {
  previewModelConversion(req: ModelConversionRequest): Promise<WorkbenchResult<ModelConversionReport>>;
  exportModelConversion(req: ModelConversionRequest & { confirmLossy?: boolean }):
    Promise<WorkbenchResult<ModelConversionReport & { paths: string[] }>>;
  readModelNotes(req: { sessionId: string }): Promise<WorkbenchResult<ProjectNotesDrawer.Snapshot>>;
  changeModelNotes(req: { sessionId: string; change: ProjectNotesDrawer.Change }): Promise<WorkbenchResult<ProjectNotesDrawer.Snapshot>>;
  listArchiveTemplates(req: { ref: ModelArchiveSourceRef; archiveRoot?: string }): Promise<WorkbenchResult<ModelArchiveTemplate[]>>;
  previewArchiveTemplate(req: ModelArchiveTemplateRequest): Promise<WorkbenchResult<OpenedModelPayload>>;
  listOverlayPresets(): Promise<WorkbenchResult<{ revision: number; definitions: EditorCore.OverlayDefinition[] }>>;
  listPresets(): Promise<WorkbenchResult<EditorCore.EntityPresetSummary[]>>;
  listEntityTemplateCatalog(): Promise<WorkbenchResult<CreatorTemplateFamily[]>>;
  presetPreview(req: CreatorPresetTextureOptions): Promise<WorkbenchResult<{
    model: EditorCore.ModelIR; pngBytesBase64: string; texSize: EditorCore.ModelVec2;
    diagnostic?: EditorCore.ModelDiagnostic;
    slotSurfaces: OpenedModelPayload['slotSurfaces'];
    camera: { yaw: number; pitch: number; projection: 'orthographic' };
  }>>;
  listModelProjects(req?: {
    root?: string;
    version?: string;
  }): Promise<
    WorkbenchResult<{
      recentStandalone: { path: string; name: string; updatedAt: string; modelCount: number }[];
      packEntries: EditorCore.ModelProjectEntry[];
    }>
  >;
  open(
    req:
      | { mode: 'pack'; root: string; version: string; key: string; presetId?: string; source?: string }
      | ({ mode: 'preset'; root?: string; version?: string; textureKey?: string } & CreatorPresetTextureOptions)
      | { mode: 'project'; projectDir?: string; entryId?: string }
      | { mode: 'file'; filePath?: string; formatHint?: EditorCore.ModelFormat }
      | { mode: 'new'; format: 'java' | 'bedrock' | 'gecko' | 'bbmodel'; name?: string; uvSize?: EditorCore.ModelVec2 }
      | ({ mode: 'archive-template' } & ModelArchiveTemplateRequest)
  ): Promise<WorkbenchResult<OpenedModelPayload | null>>;
  previewPackModel(req: {
    root: string;
    version: string;
    key: string;
    source?: string;
  }): Promise<WorkbenchResult<OpenedModelPayload>>;
  bindTexture(req: {
    sessionId: string;
    slot: string;
    sourceMode: 'pack' | 'file' | 'blank';
    key?: string;
    filePath?: string;
    width?: number;
    height?: number;
  }): Promise<
    WorkbenchResult<{
      slot: string;
      textureKey: string;
      sheet: EditorCore.ModelProjectSheet;
      pngBytesBase64: string;
      width: number;
      height: number;
    } | null>
  >;
  save(req: {
    sessionId: string;
    expectedRev?: string;
    ir: EditorCore.ModelIR;
    entry: EditorCore.ModelProjectEntry;
    textures?: Record<string, ModelTextureWrite>;
  }): Promise<
    WorkbenchResult<{
      sessionId: string;
      rev: string;
      mode: 'pack' | 'project' | 'file';
      projectRoot: string | null;
      modelPath: string | null;
      savedPaths: string[];
      ir: EditorCore.ModelIR;
      entry: EditorCore.ModelProjectEntry;
    }>
  >;
  saveAs(req: {
    sessionId?: string;
    expectedRev?: string;
    targetKind: 'project' | 'java' | 'bedrock' | 'gecko' | 'bbmodel';
    targetPath?: string;
    name?: string;
    ir: EditorCore.ModelIR;
    entry: EditorCore.ModelProjectEntry;
    textures?: Record<string, ModelTextureWrite>;
  }): Promise<
    WorkbenchResult<{
      sessionId: string;
      rev: string;
      mode: 'project' | 'file';
      projectRoot: string | null;
      modelPath: string | null;
      savedPaths: string[];
      ir: EditorCore.ModelIR;
      entry: EditorCore.ModelProjectEntry;
    } | null>
  >;
  close(req: { sessionId: string }): Promise<WorkbenchResult<boolean>>;
}

interface Window {
  workbench?: {
    models: WorkbenchModelsBridge;
  };
  creatorWorkspace?: {
    getActiveNotesTarget(): ProjectNotesDrawer.Ref | undefined;
    openModelNotesSession(): Promise<ProjectNotesDrawer.Session | null>;
    locateResourceRef(ref: ModelResourceRef): Promise<boolean>;
    openFromPack(params: {
      root: string;
      version: string;
      key: string;
      source?: string;
      subMode?: 'preview' | 'paint' | 'edit';
    }): Promise<boolean>;
    openStandalone(
      action: 'model-dialog' | 'new-bedrock' | 'new-gecko' | 'new-java' | 'new-bbmodel' | 'open-project' | 'open-file' | 'preset',
      presetId?: string
    ): Promise<boolean>;
    hasUnsavedChanges(scope?: { projectRoot?: string | null }): boolean;
    confirmCloseAll(scope?: { projectRoot?: string | null }): Promise<boolean>;
    mountMiniPreview(container: HTMLElement, payload: OpenedModelPayload): { dispose(): void } | null;
    syncTheme(): void;
    setPageActive(active: boolean): void;
  };
}

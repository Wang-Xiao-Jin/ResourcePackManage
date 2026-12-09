namespace EditorCore {
  export type CreatorInteractionMode = 'preview' | 'paint' | 'edit';
  export type CreatorPaintTool = 'pencil' | 'eraser' | 'eyedropper' | 'fill';
  export type CreatorGizmoTool = 'none' | 'select' | 'move' | 'resize' | 'rotate' | 'pivot';

  export interface CreatorViewportConfig {
    docId: string | null;
    camera?: ModelCamera;
    options?: ModelViewportOptions;
    interactionMode?: CreatorInteractionMode;
    compact?: boolean;
    compactLabel?: string;
    mountPreview?: (canvas: HTMLCanvasElement, camera: ModelCamera, options: ModelViewportOptions) => ModelViewportInstance;
    allowModelSwitch?: boolean;
    getPaintStyle?: () => { tool: CreatorPaintTool; rgba: [number, number, number, number]; size: number };
    getPaintSlot?: () => string | undefined;
    getPaintCubeIds?: () => readonly string[] | undefined;
    onHover?: (hit: ModelRayHit | null) => void;
    onSelect?: (hit: ModelRayHit | null) => void;
    onColorPicked?: (rgba: [number, number, number, number]) => void;
    onCameraChange?: (camera: ModelCamera) => void;
    onModelChange?: (docId: string | null) => void;
    onModeChange?: (mode: CreatorInteractionMode) => void;
    onCloneView?: () => void;
    onOpen2dTexture?: () => void;
    onSave?: () => void;
    onFocus?: () => void;
    onTransformPreview?: (id: string, patch: { origin?: ModelVec3; size?: ModelVec3; pivot?: ModelVec3; rotation?: ModelVec3 }) => void;
    onTransformCommit?: () => void;
  }

  export interface CreatorViewportController {
    readonly root: HTMLElement;
    readonly canvas: HTMLCanvasElement;
    setDocId(docId: string | null): void;
    getDocId(): string | null;
    setCamera(camera: ModelCamera): void;
    getCamera(): ModelCamera;
    setOptions(patch: Partial<ModelViewportOptions>): void;
    setHidden(ids: readonly string[]): void;
    setInteractionMode(mode: CreatorInteractionMode): void;
    setGizmoMode(mode: CreatorGizmoTool, selectedId: string | null): void;
    refreshModelChoices(docs: readonly ModelDocumentSummary[]): void;
    fitModel(): void;
    render(): void;
    syncLocale(): void;
    dispose(): void;
  }

  const ORTHO_AXES: readonly ModelFace[] = ['north', 'south', 'west', 'east', 'up', 'down'];
  const DISPLAY_SLOTS: readonly ModelDisplaySlot[] = [
    'gui',
    'firstperson_righthand',
    'firstperson_lefthand',
    'thirdperson_righthand',
    'thirdperson_lefthand',
    'ground',
    'fixed',
    'head'
  ];

  function translate(key: string, fallback: string): string {
    const fn = typeof window !== 'undefined' ? window.i18n?.t : undefined;
    if (!fn) return fallback;
    const out = fn(key);
    return out && out !== key ? out : fallback;
  }

  function defaultCamera(): ModelCamera {
    return { kind: 'free', target: [0, 8, 0], yaw: -135, pitch: 30, distance: 38 };
  }

  function cameraToKey(cam: ModelCamera): string {
    if (cam.kind === 'free') return 'free';
    if (cam.kind === 'ortho') return `ortho:${cam.axis}`;
    return `display:${cam.slot}`;
  }

  function keyToCamera(key: string, prev: ModelCamera): ModelCamera {
    const target: ModelVec3 = prev.kind === 'display' ? [0, 8, 0] : [...prev.target];
    if (key === 'free') {
      return {
        kind: 'free',
        target,
        yaw: prev.kind === 'free' ? prev.yaw : -135,
        pitch: prev.kind === 'free' ? prev.pitch : 30,
        distance: prev.kind === 'free' ? prev.distance : 38
      };
    }
    if (key.startsWith('ortho:')) {
      const axis = key.slice(6) as ModelFace;
      return {
        kind: 'ortho',
        axis: ORTHO_AXES.includes(axis) ? axis : 'north',
        target,
        span: prev.kind === 'ortho' ? prev.span : 26
      };
    }
    if (key.startsWith('display:')) {
      const slot = key.slice(8) as ModelDisplaySlot;
      return {
        kind: 'display',
        slot: DISPLAY_SLOTS.includes(slot) ? slot : 'gui',
        zoom: prev.kind === 'display' ? prev.zoom : 1
      };
    }
    return defaultCamera();
  }

  function clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v));
  }

  function roundStep(v: number, step: number): number {
    return Math.round(v / step) * step;
  }

  function basisFromCamera(cam: ModelCamera): { right: ModelVec3; up: ModelVec3; forward: ModelVec3 } {
    if (cam.kind === 'ortho') {
      switch (cam.axis) {
        case 'north': return { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] };
        case 'south': return { right: [-1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1] };
        case 'west': return { right: [0, 0, -1], up: [0, 1, 0], forward: [-1, 0, 0] };
        case 'east': return { right: [0, 0, 1], up: [0, 1, 0], forward: [1, 0, 0] };
        case 'up': return { right: [1, 0, 0], up: [0, 0, -1], forward: [0, 1, 0] };
        case 'down': return { right: [1, 0, 0], up: [0, 0, 1], forward: [0, -1, 0] };
      }
    }
    const degToRad = Math.PI / 180;
    const yaw = (cam.kind === 'free' ? cam.yaw : -135) * degToRad;
    const pitch = (cam.kind === 'free' ? cam.pitch : 30) * degToRad;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const right: ModelVec3 = [cy, 0, -sy];
    const up: ModelVec3 = [-sy * sp, cp, -cy * sp];
    const forward: ModelVec3 = [sy * cp, sp, cy * cp];
    return { right, up, forward };
  }

  function renderAxisSvg(svg: SVGSVGElement, cam: ModelCamera): void {
    const { right, up } = basisFromCamera(cam);
    const axes: Array<{ label: string; vec: ModelVec3; color: string }> = [
      { label: 'X', vec: [1, 0, 0], color: '#ef5350' },
      { label: 'Y', vec: [0, 1, 0], color: '#4caf50' },
      { label: 'Z', vec: [0, 0, 1], color: '#42a5f5' }
    ];
    const cx = 24, cy = 24, len = 15;
    const projected = axes.map(axis => {
      const sx = axis.vec[0] * right[0] + axis.vec[1] * right[1] + axis.vec[2] * right[2];
      const sy = -(axis.vec[0] * up[0] + axis.vec[1] * up[1] + axis.vec[2] * up[2]);
      return { ...axis, x2: cx + sx * len, y2: cy + sy * len, tx: cx + sx * (len + 6.5), ty: cy + sy * (len + 6.5) };
    });
    const parts: string[] = [];
    for (const a of projected) {
      parts.push(
        `<line x1="${cx}" y1="${cy}" x2="${a.x2.toFixed(1)}" y2="${a.y2.toFixed(1)}" stroke="${a.color}" stroke-width="1.8" stroke-linecap="round"/>`,
        `<circle cx="${a.x2.toFixed(1)}" cy="${a.y2.toFixed(1)}" r="2" fill="${a.color}"/>`,
        `<text x="${a.tx.toFixed(1)}" y="${(a.ty + 3).toFixed(1)}" fill="${a.color}" font-size="8.5" font-weight="700" text-anchor="middle" font-family="ui-monospace,monospace">${a.label}</text>`
      );
    }
    parts.push(`<circle cx="${cx}" cy="${cy}" r="2.2" fill="#9aa5b8"/>`);
    svg.innerHTML = parts.join('');
  }

  export function createCreatorViewport(host: HTMLElement, config: CreatorViewportConfig): CreatorViewportController {
    let docId: string | null = config.docId;
    let interactionMode: CreatorInteractionMode = config.interactionMode ?? 'preview';
    let currentOptions: ModelViewportOptions = {
      allowTransparentPick: interactionMode === 'paint',
      ignoreTransparent: false,
      lighting: true,
      grid: true,
      wireframe: false,
      pivots: false,
      gizmoMode: 'none',
      selectedId: null,
      ...(config.options ?? {})
    };

    const root = document.createElement('div');
    root.className = `cv-stage${config.compact ? ' is-compact' : ''}`;
    root.dataset.interaction = interactionMode;
    if (config.onFocus) {
      root.addEventListener('pointerdown', () => config.onFocus?.(), { capture: true });
      root.addEventListener('focusin', () => config.onFocus?.(), { capture: true });
    }
    const canvas = document.createElement('canvas');
    canvas.className = 'cv-canvas';
    root.append(canvas);

    const topLeft = document.createElement('div');
    topLeft.className = 'cv-top-left';
    let modelSelect: HTMLSelectElement | null = null;
    let compactBadge: HTMLSpanElement | null = null;
    const modeButtons = new Map<CreatorInteractionMode, HTMLButtonElement>();
    if (config.compact) {
      compactBadge = document.createElement('span');
      compactBadge.className = 'cv-compact-title';
      compactBadge.textContent = config.compactLabel || translate('inspector.modelPreview', '模型预览 (交互)');
      topLeft.append(compactBadge);
    } else {
      if (config.onModeChange) {
        const modeGroup = document.createElement('div');
        modeGroup.className = 'cv-mode-group';
        modeGroup.setAttribute('role', 'group');
        const modeSpecs: Array<{ id: CreatorInteractionMode; key: string; fallback: string }> = [
          { id: 'preview', key: 'creator.mode.preview', fallback: '预览' },
          { id: 'paint', key: 'creator.mode.paint', fallback: '绘制' },
          { id: 'edit', key: 'creator.mode.edit', fallback: '建模·UV' }
        ];
        for (const spec of modeSpecs) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cv-mode-btn';
          btn.dataset.mode = spec.id;
          btn.setAttribute('aria-pressed', String(interactionMode === spec.id));
          btn.textContent = translate(spec.key, spec.fallback);
          btn.onclick = () => {
            if (interactionMode === spec.id) return;
            interactionMode = spec.id;
            root.dataset.interaction = spec.id;
            currentOptions = { ...currentOptions, allowTransparentPick: spec.id === 'paint' };
            instance?.setOptions({ allowTransparentPick: spec.id === 'paint' });
            if (spec.id !== 'paint') {
              finishStroke(true);
              instance?.highlight(null);
            }
            syncToggleStates();
            config.onModeChange?.(spec.id);
          };
          modeButtons.set(spec.id, btn);
          modeGroup.append(btn);
        }
        topLeft.append(modeGroup);
      }
      if (config.allowModelSwitch) {
        modelSelect = document.createElement('select');
        modelSelect.className = 'cv-model-select';
        modelSelect.setAttribute('aria-label', translate('creator.modelSelector', '视口模型'));
        topLeft.append(modelSelect);
      }
    }
    const tools = document.createElement('div');
    tools.className = 'cv-tools';
    if (topLeft.childElementCount) tools.append(topLeft);

    const capsule = document.createElement('div');
    capsule.className = 'cv-capsule cv-toolbar';
    let cameraSelect: HTMLSelectElement | null = null;
    const btnLight = document.createElement('button');
    const btnGrid = document.createElement('button');
    const btnWire = document.createElement('button');
    const btnPass = document.createElement('button');
    const btnFit = document.createElement('button');
    let btnOpen2d: HTMLButtonElement | null = null;
    let btnClone: HTMLButtonElement | null = null;
    let btnSave: HTMLButtonElement | null = null;
    for (const btn of [btnLight, btnGrid, btnWire, btnPass, btnFit]) {
      btn.type = 'button';
      btn.className = 'cv-cap-btn';
    }

    if (!config.compact) {
      cameraSelect = document.createElement('select');
      cameraSelect.className = 'cv-cam-select';
      capsule.append(cameraSelect, btnLight, btnGrid, btnWire, btnPass, btnFit);
      if (config.onOpen2dTexture) {
        btnOpen2d = document.createElement('button');
        btnOpen2d.type = 'button';
        btnOpen2d.className = 'cv-cap-btn cv-cap-action';
        btnOpen2d.onclick = () => config.onOpen2dTexture?.();
        capsule.append(btnOpen2d);
      }
      if (config.onCloneView) {
        btnClone = document.createElement('button');
        btnClone.type = 'button';
        btnClone.className = 'cv-cap-btn cv-cap-action';
        btnClone.onclick = () => config.onCloneView?.();
        capsule.append(btnClone);
      }
      if (config.onSave) {
        btnSave = document.createElement('button');
        btnSave.type = 'button';
        btnSave.className = 'cv-cap-btn cv-cap-action';
        btnSave.onclick = () => config.onSave?.();
        capsule.append(btnSave);
      }
    } else {
      capsule.append(btnFit, btnWire, btnLight);
    }
    tools.append(capsule);
    root.append(tools);

    const axisSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    axisSvg.setAttribute('viewBox', '0 0 48 48');
    axisSvg.setAttribute('class', 'cv-axes');
    axisSvg.setAttribute('aria-hidden', 'true');
    root.append(axisSvg);

    host.replaceChildren(root);

    const core = typeof EditorCore !== 'undefined' ? EditorCore.CreatorCore : undefined;
    let instance: ModelViewportInstance | null = null;
    let camera: ModelCamera = config.camera ? { ...config.camera } as ModelCamera : defaultCamera();

    if (config.mountPreview) {
      instance = config.mountPreview(canvas, camera, currentOptions);
    } else if (core && typeof core.mountViewport === 'function') {
      instance = core.mountViewport(canvas, docId, camera, currentOptions);
      camera = instance.getCamera();
    }

    function populateCameraSelect(): void {
      if (!cameraSelect) return;
      const cur = cameraToKey(camera);
      cameraSelect.replaceChildren();
      cameraSelect.append(new Option(translate('creator.camera.free', '自由透视'), 'free'));

      const orthoGroup = document.createElement('optgroup');
      orthoGroup.label = translate('creator.camera.orthoGroup', '正交六轴');
      for (const axis of ORTHO_AXES) {
        orthoGroup.append(new Option(translate(`creator.camera.${axis}`, axis), `ortho:${axis}`));
      }
      cameraSelect.append(orthoGroup);

      const dispGroup = document.createElement('optgroup');
      dispGroup.label = translate('creator.camera.displayGroup', 'MC 展示位');
      for (const slot of DISPLAY_SLOTS) {
        dispGroup.append(new Option(translate(`creator.display.${slot}`, slot), `display:${slot}`));
      }
      cameraSelect.append(dispGroup);
      cameraSelect.value = cur;
    }

    function syncCapsuleLabels(): void {
      populateCameraSelect();
      if (compactBadge) {
        compactBadge.textContent = config.compactLabel || translate('inspector.modelPreview', '模型预览 (交互)');
      }
      if (config.compact) {
        btnFit.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/><circle cx="8" cy="8" r="1.5"/></svg>`;
        btnWire.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 2L13.5 5v6L8 14l-5.5-3V5L8 2zM8 8l5.5-3M8 8v6M8 8L2.5 5"/></svg>`;
        btnLight.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="3"/><path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2"/></svg>`;
        btnFit.title = translate('inspector.resetCamera', '适配视角');
        btnWire.title = translate('inspector.toggleWireframe', '切换线框');
        btnLight.title = translate('inspector.toggleLighting', '切换光照');
      } else {
        btnLight.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="2.8"/><path d="M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14"/></svg><span>${translate('creator.opt.lighting', '光照')}</span>`;
        btnGrid.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="1.5"/><path d="M2.2 8h11.6M8 2.2v11.6"/></svg><span>${translate('creator.opt.grid', '网格')}</span>`;
        btnWire.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M8 2L13.5 5v6L8 14l-5.5-3V5L8 2zM8 8l5.5-3M8 8v6M8 8L2.5 5"/></svg><span>${translate('creator.opt.wireframe', '线框')}</span>`;
        btnPass.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="2.5" width="7" height="7" rx="1" stroke-dasharray="2 1.5"/><rect x="6.5" y="6.5" width="7" height="7" rx="1"/></svg>`;
        btnPass.title = translate('creator.opt.ignoreTransparent', '穿透透明外层');
        btnPass.setAttribute('aria-label', btnPass.title);
        btnFit.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg>`;
        btnFit.title = translate('creator.opt.fit', '适配视角');
        if (btnOpen2d) {
          btnOpen2d.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M5.5 2.5v11M2 6.5h12"/></svg><span>${translate('creator.viewport.open2dTexture', '2D 贴图')}</span>`;
          btnOpen2d.title = translate('creator.viewport.open2dTextureHint', '在原生 2D 画布标签页打开当前纹理槽以便分屏绘制');
        }
        if (btnClone) {
          btnClone.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="4.5" width="8.5" height="9" rx="1.4"/><path d="M5.5 4.5V3A1.4 1.4 0 0 1 6.9 1.6h5.7A1.4 1.4 0 0 1 14 3v7.6a1.4 1.4 0 0 1-1.4 1.4h-2.1"/></svg><span>${translate('creator.viewport.cloneView', '复制新视角')}</span>`;
          btnClone.title = translate('creator.viewport.cloneViewHint', '在同级标签页中打开该模型的独立视角窗口');
        }
        if (btnSave) {
          btnSave.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 2.5h8l2.5 2.5v8.5H3z"/><path d="M5.5 2.5v3.5h5V2.5M5.5 13.5V9.5h5v4"/></svg>`;
          btnSave.title = translate('creator.viewport.saveModel', '保存模型');
          btnSave.setAttribute('aria-label', btnSave.title);
        }
        for (const [id, btn] of modeButtons) {
          const key = id === 'preview' ? 'creator.mode.preview' : id === 'paint' ? 'creator.mode.paint' : 'creator.mode.edit';
          const fallback = id === 'preview' ? '预览' : id === 'paint' ? '绘制' : '建模·UV';
          btn.textContent = translate(key, fallback);
        }
      }
      syncToggleStates();
    }

    function syncToggleStates(): void {
      btnLight.classList.toggle('is-active', currentOptions.lighting !== false);
      btnGrid.classList.toggle('is-active', currentOptions.grid !== false);
      btnWire.classList.toggle('is-active', Boolean(currentOptions.wireframe));
      btnPass.classList.toggle('is-active', Boolean(currentOptions.ignoreTransparent));
      for (const [id, btn] of modeButtons) {
        btn.setAttribute('aria-pressed', String(interactionMode === id));
      }
      renderAxisSvg(axisSvg, camera);
      if (cameraSelect) cameraSelect.value = cameraToKey(camera);
    }

    syncCapsuleLabels();

    if (cameraSelect) {
      cameraSelect.onchange = () => {
        stopCameraZoom(true);
        camera = keyToCamera(cameraSelect!.value, camera);
        instance?.setCamera(camera);
        instance?.render();
        syncToggleStates();
        config.onCameraChange?.(camera);
      };
    }

    if (modelSelect) {
      modelSelect.onchange = () => {
        const nextId = modelSelect!.value || null;
        docId = nextId;
        instance?.setModel(docId);
        instance?.render();
        config.onModelChange?.(docId);
      };
    }

    btnLight.onclick = () => {
      currentOptions = { ...currentOptions, lighting: currentOptions.lighting === false };
      instance?.setOptions({ lighting: currentOptions.lighting });
      instance?.render();
      syncToggleStates();
    };
    btnGrid.onclick = () => {
      currentOptions = { ...currentOptions, grid: currentOptions.grid === false };
      instance?.setOptions({ grid: currentOptions.grid });
      instance?.render();
      syncToggleStates();
    };
    btnWire.onclick = () => {
      currentOptions = { ...currentOptions, wireframe: !currentOptions.wireframe };
      instance?.setOptions({ wireframe: currentOptions.wireframe });
      instance?.render();
      syncToggleStates();
    };
    btnPass.onclick = () => {
      currentOptions = { ...currentOptions, ignoreTransparent: !currentOptions.ignoreTransparent };
      instance?.setOptions({ ignoreTransparent: currentOptions.ignoreTransparent });
      instance?.render();
      syncToggleStates();
    };
    btnFit.onclick = () => {
      stopCameraZoom();
      instance?.fitModel();
      if (instance) camera = instance.getCamera();
      instance?.render();
      syncToggleStates();
      config.onCameraChange?.(camera);
    };

    let resizeRaf = 0;
    function performResize(): void {
      resizeRaf = 0;
      if (!instance) return;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      instance.resize(width, height, window.devicePixelRatio || 1);
      instance.render();
    }
    const ro = new ResizeObserver(() => {
      if (!resizeRaf) resizeRaf = window.requestAnimationFrame(performResize);
    });
    ro.observe(root);
    window.requestAnimationFrame(performResize);

    type DragMode = 'none' | 'orbit' | 'pan' | 'paint' | 'gizmo';
    let dragMode: DragMode = 'none';
    let activePointerId = -1;
    let startX = 0, startY = 0, lastX = 0, lastY = 0;

    let activeStroke: ModelTextureStroke | null = null;
    let strokeSlot = '';
    let strokeFace: ModelFace | null = null;
    let strokeCubeId = '';
    let strokeLastPx = -1, strokeLastPy = -1;
    let strokeTool: CreatorPaintTool = 'pencil';
    let strokeRgba: [number, number, number, number] = [77, 163, 255, 255];
    let strokeSize = 1;

    interface GizmoDragState {
      hit: ModelGizmoHit;
      targetKind: 'cube' | 'bone';
      targetId: string;
      axisVec: ModelVec3;
      screenDirX: number;
      screenDirY: number;
      pixelsPerUnit: number;
      initialCube?: ModelCube;
      initialBone?: ModelBone;
      currentCube?: ModelCube;
      currentBone?: ModelBone;
      hasPreviewStep: boolean;
    }
    let gizmoDrag: GizmoDragState | null = null;

    function localCoords(e: Pick<MouseEvent, 'clientX' | 'clientY'>): [number, number] {
      const rect = canvas.getBoundingClientRect();
      return [e.clientX - rect.left, e.clientY - rect.top];
    }

    function finishStroke(commit: boolean): void {
      if (!activeStroke) return;
      try {
        if (commit) activeStroke.commit();
        else activeStroke.cancel();
      } finally {
        activeStroke = null;
        strokeSlot = '';
        strokeFace = null;
        strokeCubeId = '';
        strokeLastPx = -1;
        strokeLastPy = -1;
      }
    }

    function resolvePaintStyle(): { tool: CreatorPaintTool; rgba: [number, number, number, number]; size: number } {
      if (config.getPaintStyle) return config.getPaintStyle();
      const bridge = EditorCore.PixelSurfaceBridge?.getActivePaintStyle();
      if (bridge) {
        const tool: CreatorPaintTool =
          bridge.tool === 'eraser' ? 'eraser' :
          bridge.tool === 'eyedropper' ? 'eyedropper' :
          bridge.tool === 'fill' || bridge.tool === 'bucket' ? 'fill' : 'pencil';
        return { tool, rgba: [...bridge.rgba], size: Math.max(1, bridge.size || 1) };
      }
      return { tool: 'pencil', rgba: [77, 163, 255, 255], size: 1 };
    }

    function beginPaintAt(hit: ModelRayHit): boolean {
      if (!docId || !core) return false;
      const style = resolvePaintStyle();
      strokeTool = style.tool;
      strokeRgba = style.rgba;
      strokeSize = style.size;

      const stroke = core.beginTextureStroke({
        docId,
        slot: hit.slot,
        tool: strokeTool,
        rgba: strokeRgba,
        size: strokeSize
      });
      if (!stroke) return false;

      if (strokeTool === 'eyedropper') {
        const sampled = stroke.sample(hit.pixelX, hit.pixelY);
        stroke.cancel();
        EditorCore.PixelSurfaceBridge?.setActiveColorRgba(sampled);
        config.onColorPicked?.(sampled);
        return false;
      }
      if (strokeTool === 'fill') {
        stroke.dab(hit.pixelX, hit.pixelY);
        stroke.commit();
        instance?.render();
        return false;
      }

      activeStroke = stroke;
      strokeSlot = hit.slot;
      strokeFace = hit.face;
      strokeCubeId = hit.cubeId;
      strokeLastPx = hit.pixelX;
      strokeLastPy = hit.pixelY;
      activeStroke.dab(hit.pixelX, hit.pixelY);
      instance?.render();
      return true;
    }

    function continuePaintAt(hit: ModelRayHit | null): void {
      if (!hit) {
        finishStroke(true);
        return;
      }
      if (!activeStroke || hit.slot !== strokeSlot || hit.face !== strokeFace || hit.cubeId !== strokeCubeId) {
        finishStroke(true);
        beginPaintAt(hit);
        return;
      }
      if (hit.pixelX !== strokeLastPx || hit.pixelY !== strokeLastPy) {
        activeStroke.line(strokeLastPx, strokeLastPy, hit.pixelX, hit.pixelY);
        strokeLastPx = hit.pixelX;
        strokeLastPy = hit.pixelY;
        instance?.render();
      }
    }

    function startGizmoDrag(gHit: ModelGizmoHit): boolean {
      if (!docId || !core || !instance) return false;
      const doc = core.getDocument(docId);
      if (!doc) return false;
      const selId = currentOptions.selectedId;
      if (!selId) return false;

      const cube = doc.ir.cubes.find(c => c.id === selId);
      const bone = !cube ? doc.ir.bones.find(b => b.id === selId) : undefined;
      if (!cube && !bone) return false;

      const axisVec: ModelVec3 = gHit.axis === 'x' ? [1, 0, 0] : gHit.axis === 'y' ? [0, 1, 0] : [0, 0, 1];
      const p0 = instance.projectWorld(gHit.originWorld);
      const p1 = instance.projectWorld([
        gHit.originWorld[0] + axisVec[0] * 4,
        gHit.originWorld[1] + axisVec[1] * 4,
        gHit.originWorld[2] + axisVec[2] * 4
      ]);
      if (!p0 || !p1) return false;
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-3) return false;

      gizmoDrag = {
        hit: gHit,
        targetKind: cube ? 'cube' : 'bone',
        targetId: selId,
        axisVec,
        screenDirX: dx / len,
        screenDirY: dy / len,
        pixelsPerUnit: len / 4,
        initialCube: cube ? structuredClone(cube) : undefined,
        initialBone: bone ? structuredClone(bone) : undefined,
        hasPreviewStep: false
      };
      return true;
    }

    function updateGizmoDrag(e: PointerEvent): void {
      if (!gizmoDrag || !docId || !core) return;
      const totalDx = e.clientX - startX;
      const totalDy = e.clientY - startY;
      const projPx = totalDx * gizmoDrag.screenDirX + totalDy * gizmoDrag.screenDirY;
      const axisIndex = gizmoDrag.hit.axis === 'x' ? 0 : gizmoDrag.hit.axis === 'y' ? 1 : 2;
      const snap = e.ctrlKey ? 1 : 0.25;

      if (gizmoDrag.targetKind === 'cube' && gizmoDrag.initialCube) {
        const next = structuredClone(gizmoDrag.initialCube);
        if (gizmoDrag.hit.mode === 'move') {
          const delta = roundStep(projPx / gizmoDrag.pixelsPerUnit, snap);
          next.origin[axisIndex] = Number((gizmoDrag.initialCube.origin[axisIndex] + delta).toFixed(3));
          next.pivot[axisIndex] = Number((gizmoDrag.initialCube.pivot[axisIndex] + delta).toFixed(3));
        } else if (gizmoDrag.hit.mode === 'resize') {
          const delta = roundStep(projPx / gizmoDrag.pixelsPerUnit, snap);
          next.size[axisIndex] = Math.max(0.1, Number((gizmoDrag.initialCube.size[axisIndex] + delta).toFixed(3)));
        } else if (gizmoDrag.hit.mode === 'pivot') {
          const delta = roundStep(projPx / gizmoDrag.pixelsPerUnit, snap);
          next.pivot[axisIndex] = Number((gizmoDrag.initialCube.pivot[axisIndex] + delta).toFixed(3));
        } else if (gizmoDrag.hit.mode === 'rotate') {
          const degStep = e.ctrlKey ? 22.5 : 1;
          const deltaDeg = roundStep(projPx * 0.65, degStep);
          next.rotation[axisIndex] = Number((gizmoDrag.initialCube.rotation[axisIndex] + deltaDeg).toFixed(2));
        }
        if (gizmoDrag.currentCube && JSON.stringify(gizmoDrag.currentCube) === JSON.stringify(next)) return;
        if (gizmoDrag.hasPreviewStep) {
          core.undoModel(docId);
          gizmoDrag.hasPreviewStep = false;
        }
        if (core.editModel(docId, { op: 'putCube', value: next })) {
          gizmoDrag.hasPreviewStep = true;
        }
        gizmoDrag.currentCube = next;
        config.onTransformPreview?.(next.id, {
          origin: next.origin,
          size: next.size,
          pivot: next.pivot,
          rotation: next.rotation
        });
        instance?.render();
      } else if (gizmoDrag.targetKind === 'bone' && gizmoDrag.initialBone) {
        const next = structuredClone(gizmoDrag.initialBone);
        if (gizmoDrag.hit.mode === 'rotate') {
          const degStep = e.ctrlKey ? 15 : 1;
          const deltaDeg = roundStep(projPx * 0.65, degStep);
          next.rotation[axisIndex] = Number((gizmoDrag.initialBone.rotation[axisIndex] + deltaDeg).toFixed(2));
        } else {
          const delta = roundStep(projPx / gizmoDrag.pixelsPerUnit, snap);
          next.pivot[axisIndex] = Number((gizmoDrag.initialBone.pivot[axisIndex] + delta).toFixed(3));
        }
        if (gizmoDrag.currentBone && JSON.stringify(gizmoDrag.currentBone) === JSON.stringify(next)) return;
        if (gizmoDrag.hasPreviewStep) {
          core.undoModel(docId);
          gizmoDrag.hasPreviewStep = false;
        }
        if (core.editModel(docId, { op: 'putBone', value: next })) {
          gizmoDrag.hasPreviewStep = true;
        }
        gizmoDrag.currentBone = next;
        config.onTransformPreview?.(next.id, { pivot: next.pivot, rotation: next.rotation });
        instance?.render();
      }
    }

    function finishGizmoDrag(commit: boolean): void {
      if (!gizmoDrag || !docId || !core) {
        gizmoDrag = null;
        return;
      }
      const drag = gizmoDrag;
      gizmoDrag = null;
      if (!commit && drag.hasPreviewStep) {
        core.undoModel(docId);
        instance?.render();
      }
      if (commit && drag.hasPreviewStep) {
        config.onTransformCommit?.();
      }
    }

    canvas.addEventListener('contextmenu', e => e.preventDefault());

    canvas.addEventListener('pointerdown', e => {
      if (!instance || dragMode !== 'none') return;
      if (e.pointerType === 'pen') e.preventDefault();
      stopCameraZoom(true);
      const [lx, ly] = localCoords(e);
      startX = lastX = e.clientX;
      startY = lastY = e.clientY;
      activePointerId = e.pointerId;

      const isRight = e.button === 2;
      const isMiddle = e.button === 1;
      const isLeft = e.button === 0;

      if (isMiddle || isRight || (isLeft && e.altKey)) {
        dragMode = e.shiftKey ? 'pan' : 'orbit';
        try { canvas.setPointerCapture(e.pointerId); } catch {}
        root.classList.add('is-dragging');
        return;
      }

      if (!isLeft) return;

      if (interactionMode === 'preview') {
        dragMode = e.shiftKey ? 'pan' : 'orbit';
        try { canvas.setPointerCapture(e.pointerId); } catch {}
        root.classList.add('is-dragging');
        return;
      }

      if (interactionMode === 'paint') {
        const hit = instance.pick(lx, ly, { allowTransparent: true, slot: config.getPaintSlot?.(), cubeIds: config.getPaintCubeIds?.() });
        instance.highlight(hit);
        config.onHover?.(hit);
        if (hit && beginPaintAt(hit)) {
          dragMode = 'paint';
          try { canvas.setPointerCapture(e.pointerId); } catch {}
        }
        return;
      }

      if (interactionMode === 'edit') {
        const gHit = instance.pickGizmo(lx, ly);
        if (gHit && startGizmoDrag(gHit)) {
          dragMode = 'gizmo';
          try { canvas.setPointerCapture(e.pointerId); } catch {}
          root.classList.add('is-dragging');
          return;
        }
        const hit = instance.pick(lx, ly);
        config.onSelect?.(hit);
        return;
      }
    });

    canvas.addEventListener('pointermove', e => {
      if (!instance) return;
      const [lx, ly] = localCoords(e);

      if (dragMode === 'none') {
        if (interactionMode === 'paint') {
          const hit = instance.pick(lx, ly, { allowTransparent: true, slot: config.getPaintSlot?.(), cubeIds: config.getPaintCubeIds?.() });
          instance.highlight(hit);
          config.onHover?.(hit);
        }
        return;
      }

      if (e.pointerId !== activePointerId) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;

      if (dragMode === 'orbit') {
        if (camera.kind === 'free') {
          camera = {
            ...camera,
            yaw: camera.yaw - dx * 0.57,
            pitch: clamp(camera.pitch + dy * 0.57, -89, 89)
          };
        } else if (camera.kind === 'ortho') {
          const { right, up } = basisFromCamera(camera);
          const scale = camera.span / Math.max(120, canvas.clientHeight || 300);
          camera = {
            ...camera,
            target: [
              camera.target[0] - right[0] * dx * scale + up[0] * dy * scale,
              camera.target[1] - right[1] * dx * scale + up[1] * dy * scale,
              camera.target[2] - right[2] * dx * scale + up[2] * dy * scale
            ]
          };
        } else if (camera.kind === 'display') {
          camera = {
            kind: 'free',
            target: [0, 8, 0],
            yaw: -135 - dx * 0.57,
            pitch: clamp(30 + dy * 0.57, -89, 89),
            distance: 32
          };
        }
        instance.setCamera(camera);
        instance.render();
        syncToggleStates();
        config.onCameraChange?.(camera);
        return;
      }

      if (dragMode === 'pan') {
        if (camera.kind === 'free' || camera.kind === 'ortho') {
          const { right, up } = basisFromCamera(camera);
          const factor = camera.kind === 'free' ? camera.distance * 0.0022 : camera.span / Math.max(120, canvas.clientHeight || 300);
          camera = {
            ...camera,
            target: [
              camera.target[0] - right[0] * dx * factor + up[0] * dy * factor,
              camera.target[1] - right[1] * dx * factor + up[1] * dy * factor,
              camera.target[2] - right[2] * dx * factor + up[2] * dy * factor
            ]
          };
          instance.setCamera(camera);
          instance.render();
          config.onCameraChange?.(camera);
        }
        return;
      }

      if (dragMode === 'paint') {
        if (e.pointerType === 'pen' && !EditorCore.pointerContact(e)) return;
        const hit = instance.pick(lx, ly, { allowTransparent: true, slot: config.getPaintSlot?.(), cubeIds: config.getPaintCubeIds?.() });
        instance.highlight(hit);
        config.onHover?.(hit);
        continuePaintAt(hit);
        return;
      }

      if (dragMode === 'gizmo') {
        updateGizmoDrag(e);
      }
    });

    function endDrag(e: PointerEvent, commit: boolean): void {
      if (e.pointerId !== activePointerId) return;
      activePointerId = -1;
      if (canvas.hasPointerCapture(e.pointerId)) {
        try { canvas.releasePointerCapture(e.pointerId); } catch {}
      }
      if (dragMode === 'paint') finishStroke(commit);
      if (dragMode === 'gizmo') finishGizmoDrag(commit);
      dragMode = 'none';
      root.classList.remove('is-dragging');
    }

    canvas.addEventListener('pointerup', e => endDrag(e, true));
    canvas.addEventListener('pointercancel', e => endDrag(e, false));
    canvas.addEventListener('lostpointercapture', e => endDrag(e, false));
    canvas.addEventListener('pointerleave', () => {
      if (dragMode === 'none' && interactionMode === 'paint') {
        instance?.highlight(null);
        config.onHover?.(null);
      }
    });

    let zoomFrame = 0;
    let zoomTarget: number | undefined;
    let zoomCamera: ((value: number) => ModelCamera) | undefined;
    function paintCamera(next: ModelCamera): void {
      camera = next;
      instance?.setCamera(camera);
      instance?.render();
      config.onCameraChange?.(camera);
    }
    function stopCameraZoom(align = false): void {
      if (zoomFrame) cancelAnimationFrame(zoomFrame);
      const final = align && zoomTarget !== undefined ? zoomCamera?.(zoomTarget) : undefined;
      zoomFrame = 0;
      zoomCamera = undefined;
      zoomTarget = undefined;
      if (final) paintCamera(final);
    }
    canvas.addEventListener('wheel', e => {
      if (!instance) return;
      e.preventDefault();
      const delta = EditorCore.wheelPixels(e);
      if (!delta || dragMode !== 'none') return;
      const initial = camera;
      const start = initial.kind === 'free' ? initial.distance : initial.kind === 'ortho' ? initial.span : initial.zoom;
      const pending = zoomTarget ?? start;
      const factor = Math.exp(delta * 0.0014);
      const next = initial.kind === 'free' ? clamp(pending * factor, 6, 180) :
        initial.kind === 'ortho' ? clamp(pending * factor, 4, 140) : clamp(pending / factor, 0.25, 4);
      if (next === pending) return;
      stopCameraZoom();
      const [x, y] = localCoords(e);
      const frame = ModelMath.cameraFrame(initial, canvas.clientWidth, Math.max(1, canvas.clientHeight));
      const ray = frame.ray(x, y);
      const offset = frame.perspective ?
        ModelMath.subtract(ModelMath.scale(ray.direction, 1 / ModelMath.dot(ray.direction, frame.forward)), frame.forward) :
        ModelMath.scale(ModelMath.subtract(ray.origin, frame.eye), 1 / start);
      const at = (value: number): ModelCamera => {
        if (initial.kind === 'display') return { ...initial, zoom: value };
        const target = ModelMath.add(initial.target, ModelMath.scale(offset, start - value));
        return initial.kind === 'free' ? { ...initial, target, distance: value } : { ...initial, target, span: value };
      };
      if (!EditorCore.zoomMotionEnabled(window)) {
        paintCamera(at(next));
        return;
      }
      zoomTarget = next;
      zoomCamera = at;
      const started = performance.now();
      const tick = (now: number) => {
        zoomFrame = 0;
        const progress = EditorCore.zoomMotionEnabled(window) ? EditorCore.zoomProgress(Math.max(0, now - started)) : 1;
        if (progress === 1) stopCameraZoom(true);
        else {
          paintCamera(at(start + (next - start) * progress));
          zoomFrame = requestAnimationFrame(tick);
        }
      };
      zoomFrame = requestAnimationFrame(tick);
    }, { passive: false });

    return {
      root,
      canvas,
      setDocId(nextDocId: string | null) {
        stopCameraZoom(true);
        docId = nextDocId;
        instance?.setModel(docId);
        instance?.render();
        if (modelSelect && docId && Array.from(modelSelect.options).some(o => o.value === docId)) {
          modelSelect.value = docId;
        }
      },
      getDocId() {
        return docId;
      },
      setCamera(next: ModelCamera) {
        stopCameraZoom();
        camera = { ...next } as ModelCamera;
        instance?.setCamera(camera);
        instance?.render();
        syncToggleStates();
      },
      getCamera() {
        return instance ? instance.getCamera() : camera;
      },
      setOptions(patch: Partial<ModelViewportOptions>) {
        currentOptions = { ...currentOptions, ...patch };
        instance?.setOptions(patch);
        instance?.render();
        syncToggleStates();
      },
      setHidden(ids: readonly string[]) {
        instance?.setHidden(ids);
        instance?.render();
      },
      setInteractionMode(mode: CreatorInteractionMode) {
        interactionMode = mode;
        root.dataset.interaction = mode;
        currentOptions = { ...currentOptions, allowTransparentPick: mode === 'paint' };
        instance?.setOptions({ allowTransparentPick: mode === 'paint' });
        if (mode !== 'paint') {
          finishStroke(true);
          instance?.highlight(null);
        }
        syncToggleStates();
      },
      setGizmoMode(mode: CreatorGizmoTool, selectedId: string | null) {
        currentOptions = { ...currentOptions, gizmoMode: mode, selectedId };
        instance?.setOptions({ gizmoMode: mode, selectedId });
        instance?.render();
      },
      refreshModelChoices(docs: readonly ModelDocumentSummary[]) {
        if (!modelSelect) return;
        modelSelect.replaceChildren();
        for (const doc of docs) {
          modelSelect.append(new Option(doc.title, doc.docId));
        }
        if (docId && docs.some(d => d.docId === docId)) {
          modelSelect.value = docId;
        }
        modelSelect.hidden = docs.length <= 1;
      },
      fitModel() {
        stopCameraZoom();
        instance?.fitModel();
        if (instance) camera = instance.getCamera();
        instance?.render();
        syncToggleStates();
      },
      render() {
        instance?.render();
      },
      syncLocale() {
        syncCapsuleLabels();
      },
      dispose() {
        stopCameraZoom();
        finishStroke(false);
        if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
        ro.disconnect();
        instance?.dispose();
        instance = null;
        root.remove();
      }
    };
  }
}

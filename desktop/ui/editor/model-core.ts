namespace EditorCore.ModelRuntime {
  type Color = [number, number, number, number];
  type State = { ir: ModelIR; entry: ModelProjectEntry };
  type PixelChange = { width: number; height: number; pixels: Map<number, { before: Color; after: Color }>; slot: string };
  type Binding = { surface?: ModelTextureSurface; sheet?: ModelProjectSheet };
  type BridgeChange = { kind: 'bridge-stroke'; textureKey: string; slot: string; token: string | null };
  type BindingChange = { kind: 'binding'; slot: string; before: Binding; after: Binding };
  type OverlayChange = { before: State; after: State; bindings: BindingChange[] };
  type Change = { before: State; after: State } | OverlayChange | PixelChange | BridgeChange | BindingChange;
  type HistoryPoint = { parent: HistoryPoint | null; change: Change; depth: number; stateId: number };
  type Document = {
    summary: ModelDocumentSummary;
    surfaces: Map<string, ModelTextureSurface>;
    history: HistoryPoint[];
    cursor: number;
    savedPoint: HistoryPoint | null;
    revisions: Map<number, HistoryPoint | null>;
    dirtySlots: Set<string>;
    isPreview: boolean;
    stateSerial: number;
    bridgeStrokes: BridgeChange[];
    savedTokens: Set<string>;
    revisionTokens: Map<number, Set<string>>;
  };
  const documents = new Map<string, Document>();
  const listeners = new Set<Parameters<CreatorCoreApi['subscribe']>[0]>();
  let serial = 0;

  export function overlayMatches(instance: ModelOverlayInstance) {
    if (instance.unresolved || !instance.definition) return false;
    return Object.entries(instance.definition.when ?? {}).every(([key, expected]) => {
      const actual = instance.state?.[key];
      if (expected === '*') return actual === undefined || (typeof actual === 'string' && actual.trim() !== '');
      if (Array.isArray(expected)) return actual === undefined ? expected.length > 0 : expected.includes(actual);
      return actual === undefined || actual === expected;
    });
  }

  export function composeOverlays(base: ModelIR, instances: ModelOverlayInstance[], includeHidden = false) {
    const math = EditorCore.ModelMath;
    const result: ModelIR = { ...base, bones: [...base.bones], cubes: [...base.cubes],
      textures: { ...base.textures }, textureUv: { ...base.textureUv } };
    const pending: { instanceId: string; bone: string }[] = [];
    const normalize = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matches = (bone: ModelBone, name: string) => bone.id === name || normalize(bone.name) === normalize(name);
    const armorBones: Record<string, string[]> = {
      head: ['head'], chest: ['body', 'right_arm', 'left_arm'], feet: ['right_leg', 'left_leg'],
    };
    const equipmentBones: Record<string, string> = { head: 'helmet', chest: 'chestplate', legs: 'leggings', feet: 'boots' };
    const llamaChests: Record<string, string> = { left_chest: 'chest2', right_chest: 'chest1' };
    const legacyQuadrupedLegs: Record<string, string> = {
      left_front_leg: 'leg3', right_front_leg: 'leg2', left_hind_leg: 'leg1', right_hind_leg: 'leg0',
    };
    const usesBedrockLlama = base.edition === 'bedrock' && base.bones.some(bone => bone.name === 'chest2') &&
      base.bones.some(bone => bone.name === 'chest1');
    const usesModernHorseBones = base.bones.some(bone => bone.name === 'LegFL');
    const bedrockHorseBones: Record<string, string> = {
      root: 'Body', head_parts: 'Neck', tail: usesModernHorseBones ? 'Tail' : 'TailA',
      left_ear: usesModernHorseBones ? 'EarL' : 'Ear1', right_ear: usesModernHorseBones ? 'EarR' : 'Ear2',
      upper_mouth: usesModernHorseBones ? 'Muzzle' : 'UMouth', left_front_leg: usesModernHorseBones ? 'LegFL' : 'Leg3A',
      right_front_leg: usesModernHorseBones ? 'LegFR' : 'Leg4A', left_hind_leg: usesModernHorseBones ? 'LegBL' : 'Leg1A',
      right_hind_leg: usesModernHorseBones ? 'LegBR' : 'Leg2A',
    };
    const usable = instances.filter(instance => !instance.unresolved && instance.definition);
    for (const instance of usable.sort((left, right) => left.definition.drawOrder - right.definition.drawOrder)) {
      const { definition, instanceId, slotBindings } = instance;
      const bedrockSaddle = definition.id === 'horse_saddle' && base.edition === 'bedrock' &&
        base.bones.some(bone => matches(bone, 'saddle'));
      const source = definition.geometryRef === 'host' || bedrockSaddle ? base : instance.geometry;
      if (!source) {
        pending.push({ instanceId, bone: definition.geometryRef });
        continue;
      }
      const hostGeometry = source === base;
      const prefix = (id: string) => `${instanceId}:${id}`;
      const ownBones = new Map(source.bones.map(bone => [bone.id, bone]));
      const mappings = new Map<string | null, { id: string; offset: ModelVec3; hostBone?: string }>();
      const unbound = new Set<string>();
      const visible = instance.visible && overlayMatches(instance);
      const show = includeHidden || visible;
      const equipmentSlot = String(instance.state?.equipmentSlot ?? (definition.id === 'armor_inner' ? 'legs' : 'chest'));
      const equipmentBone = equipmentBones[equipmentSlot];
      const equipmentRoot = (definition.id === 'armor_outer' || definition.id === 'armor_inner') &&
        source.bones.find(bone => bone.parent === null && bone.name === equipmentBone);
      const inEquipment = (bone: ModelBone): boolean => {
        if (!equipmentRoot || bone.id === equipmentRoot.id) return true;
        const parent = bone.parent === null ? undefined : ownBones.get(bone.parent);
        return Boolean(parent && inEquipment(parent));
      };
      const bindings: OverlayBinding[] = definition.id === 'horse_saddle'
        ? (bedrockSaddle ? ['saddle', 'headSaddle', 'bridle', 'reinsL', 'reinsR', 'bitL', 'bitR', 'saddleMouthL',
          'saddleMouthR', 'saddleMouthLine', 'saddleMouthLineR'] : ['saddle', 'head_saddle', 'left_saddle_line',
          'left_saddle_mouth', 'mouth_saddle_wrap', 'right_saddle_line', 'right_saddle_mouth'])
          .filter(name => source.bones.some(bone => matches(bone, name)))
          .map(partBone => ({ partBone, hostBone: '$same', localTransform: {} }))
        : definition.bindings;
      for (const binding of bindings) {
        const allowed = definition.id === 'armor_outer' ? armorBones[equipmentSlot] ?? [] : null;
        if (allowed && !allowed.includes(binding.partBone)) continue;
        const partName = usesBedrockLlama ? llamaChests[binding.partBone] ?? binding.partBone : binding.partBone;
        const roots = partName === '$root' ? [null] : partName === '$same' ? source.bones :
          source.bones.filter(bone => matches(bone, partName) && inEquipment(bone) &&
            (!equipmentRoot || source.cubes.some(cube => cube.bone === bone.id)));
        if (!roots.length) pending.push({ instanceId, bone: binding.partBone });
        for (const root of roots) {
          let name = binding.hostBone === '$same' ? root?.name ?? '' :
            usesBedrockLlama ? llamaChests[binding.hostBone] ?? binding.hostBone : binding.hostBone;
          if (definition.id === 'horse_saddle' && !bedrockSaddle) name = name === 'saddle' ? 'body' :
            base.bones.some(bone => matches(bone, 'head_parts')) ? 'head_parts' : 'head';
          if (definition.id === 'horse_armor' && base.edition === 'bedrock') name = bedrockHorseBones[name] ?? name;
          if (definition.id === 'wolf_armor' && base.edition === 'bedrock' && source.edition !== 'bedrock') {
            const bedrockWolfBones: Record<string, string> = { real_head: 'head', real_tail: 'tail' };
            name = bedrockWolfBones[name] ?? legacyQuadrupedLegs[name] ?? name;
          }
          if (usesBedrockLlama && definition.id === 'llama_carpet') name = llamaChests[name] ?? legacyQuadrupedLegs[name] ?? name;
          if (definition.id === 'sheep_wool' && /^(?:bedrock_sheep|sheep|cubebricks_bedrock_sheep.*)$/.test(base.id)) {
            const presetLegs: Record<string, string> = {
              left_front_leg: 'leg_right_front', left_hind_leg: 'leg_right_back',
              right_front_leg: 'leg_left_front', right_hind_leg: 'leg_left_back',
            };
            name = base.id.startsWith('cubebricks_') ? legacyQuadrupedLegs[name] ?? name : presetLegs[name] ?? name;
          }
          if (name === 'root' && !source.cubes.some(cube => cube.bone === root?.id)) continue;
          const host = hostGeometry && binding.hostBone === '$same' ? root : base.bones.find(bone => matches(bone, name));
          if (!host) {
            pending.push({ instanceId, bone: name });
            if (root) unbound.add(root.id);
            continue;
          }
          const pivot = math.add(host.pivot, binding.localTransform.translation ?? math.zero);
          const offset = math.subtract(pivot, root?.pivot ?? math.zero);
          const id = prefix(root?.id ?? '$root');
          mappings.set(root?.id ?? null, { id, offset, hostBone: host.id });
          if ((definition.replaceHostSubtree || bedrockSaddle) && root && visible) {
            const inSubtree = (bone: string | null) => {
              while (bone !== null) {
                if (bone === root.id) return true;
                bone = ownBones.get(bone)?.parent ?? null;
              }
              return false;
            };
            result.cubes = result.cubes.filter(cube => cube.overlayInstanceId || !inSubtree(cube.bone));
          }
          if (show) result.bones.push({ id, name: root?.name ?? definition.id,
            parent: bedrockSaddle ? host.parent : host.id, pivot,
            rotation: math.add(bedrockSaddle ? host.rotation : hostGeometry ? math.zero : root?.rotation ?? math.zero,
              binding.localTransform.rotation ?? math.zero),
            visible: bedrockSaddle || root?.visible });
        }
      }
      if (!show) continue;
      function attach(id: string | null): { id: string; offset: ModelVec3; hostBone?: string } | undefined {
        const mapped = mappings.get(id);
        if (mapped || id === null || unbound.has(id) || (hostGeometry && !definition.replaceHostSubtree && !bedrockSaddle)) return mapped;
        const bone = ownBones.get(id);
        if (!bone) return;
        const parent = attach(bone.parent);
        if (!parent) return;
        const child = { ...parent, id: prefix(id) };
        mappings.set(id, child);
        result.bones.push({ ...bone, id: child.id, parent: parent.id, pivot: math.add(bone.pivot, parent.offset) });
        return child;
      }
      for (const cube of source.cubes) {
        const target = attach(cube.bone);
        if (!target) continue;
        const faces: Partial<Record<ModelFace, ModelFaceUV>> = {};
        for (const face of math.faces) {
          const mapping = math.faceMapping(cube, face);
          if (!mapping) continue;
          const slot = slotBindings[mapping.slot] ?? slotBindings[definition.textureSlots[0]];
          if (!slot) continue;
          const [uvWidth, uvHeight] = math.slotUvSize(source, mapping.slot);
          result.textureUv![slot] = { uvWidth, uvHeight };
          result.textures[slot] = slot;
          faces[face] = { ...mapping, slot };
        }
        const origin = math.add(cube.origin, target.offset);
        const size: ModelVec3 = [...cube.size];
        if (definition.id === 'armor_outer' && instance.state?.equipmentSlot === 'feet' && cube.size[1] > 0) {
          const hostLeg = base.cubes.filter(part => part.bone === target.hostBone && part.visible !== false)
            .reduce<ModelCube | undefined>((longest, part) => !longest || part.size[1] > longest.size[1] ? part : longest, undefined);
          if (hostLeg && size[1] > hostLeg.size[1] && hostLeg.size[1] > 0) {
            origin[1] = hostLeg.origin[1];
            size[1] = hostLeg.size[1];
          }
        }
        result.cubes.push({ ...cube, size, id: prefix(cube.id), bone: target.id, overlayInstanceId: instanceId,
          origin, pivot: math.add(cube.pivot, target.offset),
          inflate: cube.inflate + definition.inflate, drawOrder: definition.drawOrder,
          emissive: definition.material.mode === 'emissive', uv: { kind: 'faces', faces } });
      }
    }
    return { ir: result, pending };
  }

  function notify(type: 'doc' | 'surface' | 'list', docId: string) {
    for (const listener of listeners) listener({ type, docId });
  }

  function summarize(document: Document) {
    const current = document.history[document.cursor - 1] ?? null;
    document.summary.canUndo = canApply(current?.change, false);
    document.summary.canRedo = canApply(document.history[document.cursor]?.change, true);
    document.summary.dirty = (current?.stateId ?? 0) !== (document.savedPoint?.stateId ?? 0) ||
      bridgeDirtySlots(document).length !== 0;
    return structuredClone(document.summary);
  }

  function canApply(change: Change | undefined, forward: boolean) {
    if (!change) return false;
    if (!('kind' in change) || change.kind !== 'bridge-stroke') return true;
    const bridge = EditorCore.PixelSurfaceBridge;
    if (change.token && (forward ? bridge?.redoForModel : bridge?.undoForModel)) return true;
    return forward ? (bridge?.canRedo?.(change.textureKey) ?? Boolean(bridge?.redo)) :
      (bridge?.canUndo?.(change.textureKey) ?? Boolean(bridge?.undo));
  }

  function activeTokens(document: Document) {
    const bridge = EditorCore.PixelSurfaceBridge;
    return new Set(document.bridgeStrokes.flatMap(change =>
      change.token && bridge?.isTokenActive?.(change.textureKey, change.token) ? [change.token] : []));
  }

  function bridgeDirtySlots(document: Document) {
    const bridge = EditorCore.PixelSurfaceBridge;
    const active = activeTokens(document);
    return document.bridgeStrokes.filter(change => {
      const surface = document.surfaces.get(change.slot);
      return change.token && surface?.textureKey === change.textureKey && !surface.detachedFromBridge &&
        bridge?.getSurface(change.textureKey) &&
        active.has(change.token) !== document.savedTokens.has(change.token);
    }).map(change => change.slot);
  }

  function updateRevision(document: Document, type: 'doc' | 'surface') {
    let current = document.cursor ? document.history[document.cursor - 1] : null;
    document.revisions.set(++document.summary.revision, current);
    document.revisionTokens.set(document.summary.revision, activeTokens(document));
    let saved = document.savedPoint;
    document.dirtySlots.clear();
    while (current !== saved) {
      if (current && current.depth >= (saved?.depth ?? 0)) {
        for (const slot of changedSlots(current.change)) document.dirtySlots.add(slot);
        current = current.parent;
      } else if (saved) {
        for (const slot of changedSlots(saved.change)) document.dirtySlots.add(slot);
        saved = saved.parent;
      }
    }
    summarize(document);
    notify(type, document.summary.docId);
  }

  function advance(document: Document, change: Change, type: 'doc' | 'surface') {
    const point = { parent: document.history[document.cursor - 1] ?? null, change, depth: document.cursor + 1, stateId: ++document.stateSerial };
    document.history.splice(document.cursor, document.history.length - document.cursor, point);
    document.cursor++;
    updateRevision(document, type);
  }

  function applyBinding(document: Document, slot: string, binding: Binding) {
    if (binding.surface) document.surfaces.set(slot, binding.surface);
    else document.surfaces.delete(slot);
    if (binding.sheet) document.summary.entry.slots[slot] = binding.sheet;
    else delete document.summary.entry.slots[slot];
  }

  function changedSlots(change: Change) {
    if ('bindings' in change) return change.bindings.map(binding => binding.slot);
    return 'slot' in change ? [change.slot] : [];
  }

  export function pendingBindingSlots(docId: string, redo: boolean) {
    const document = documents.get(docId);
    const change = document?.history[document.cursor - (redo ? 0 : 1)]?.change;
    if (change && 'bindings' in change) return changedSlots(change);
    return change && 'kind' in change && change.kind === 'binding' ? [change.slot] : [];
  }

  export function attachOverlay(docId: string, instance: ModelOverlayInstance,
    slots: { slot: string; surface: ModelTextureSurface; sheet: ModelProjectSheet }[]) {
    const document = documents.get(docId);
    if (!document) return;
    const before = { ir: document.summary.ir, entry: document.summary.entry };
    const after = { ir: before.ir, entry: { ...before.entry, slots: { ...before.entry.slots },
      overlays: [...before.entry.overlays ?? [], structuredClone(instance)] } };
    const bindings: BindingChange[] = slots.map(({ slot, surface, sheet }) => ({
      kind: 'binding', slot,
      before: { surface: document.surfaces.get(slot), sheet: before.entry.slots[slot] },
      after: { surface: { ...surface, detachedFromBridge: true }, sheet: structuredClone(sheet) },
    }));
    document.summary.entry = after.entry;
    for (const binding of bindings) applyBinding(document, binding.slot, binding.after);
    advance(document, { before, after, bindings }, 'doc');
  }

  export type ModelPixelPatchBridge = NonNullable<typeof EditorCore.PixelSurfaceBridge> & {
    applyModelPixelPatch(textureKey: string, width: number, height: number,
      pixels: { offset: number; rgba: Color }[]): boolean;
  };

  function applyPixelChange(document: Document, change: PixelChange, forward: boolean) {
    const local = document.surfaces.get(change.slot);
    if (!local) return false;
    const bridge = EditorCore.PixelSurfaceBridge as ModelPixelPatchBridge | undefined;
    const linked = !local.detachedFromBridge && bridge?.getSurface(local.textureKey);
    const surface = linked || local;
    if (surface.width !== change.width || surface.height !== change.height) return false;
    const pixels = Array.from(change.pixels, ([offset, pixel]) => ({ offset, rgba: forward ? pixel.after : pixel.before }));
    if (linked && !bridge?.applyModelPixelPatch?.(local.textureKey, change.width, change.height, pixels)) return false;
    if (local.width === change.width && local.height === change.height) {
      for (const { offset, rgba } of pixels) local.data.set(rgba, offset);
      local.revision++;
    }
    return true;
  }

  function changeHistory(docId: string, forward: boolean) {
    const document = documents.get(docId);
    if (!document) return false;
    const change = document.history[document.cursor - (forward ? 0 : 1)]?.change;
    if (!change || !canApply(change, forward)) return false;
    if ('pixels' in change) {
      if (!applyPixelChange(document, change, forward)) return false;
    } else if ('kind' in change) {
      if (change.kind === 'binding') applyBinding(document, change.slot, forward ? change.after : change.before);
      else {
        const bridge = EditorCore.PixelSurfaceBridge;
        const result = change.token ? (forward ? bridge?.redoForModel?.(change.textureKey, change.token) :
          bridge?.undoForModel?.(change.textureKey, change.token)) : undefined;
        if (result === 'evicted') return false;
        if (result === 'stepped' || result === 'stepped_newer') {
          updateRevision(document, 'surface');
          return true;
        }
        if (!result && !(forward ? bridge?.redo?.(change.textureKey) : bridge?.undo?.(change.textureKey))) return false;
      }
    } else {
      const state = forward ? change.after : change.before;
      document.summary.ir = state.ir;
      document.summary.entry = { ...document.summary.entry, hiddenIds: state.entry.hiddenIds, overlays: state.entry.overlays,
        skinLayers: state.ir.skinLayers };
      if ('bindings' in change) {
        for (const binding of change.bindings) applyBinding(document, binding.slot, forward ? binding.after : binding.before);
      }
    }
    document.cursor += forward ? 1 : -1;
    updateRevision(document, 'slot' in change ? 'surface' : 'doc');
    return true;
  }

  function put<T extends { id: string }>(values: T[], value: T) {
    const index = values.findIndex(item => item.id === value.id);
    if (index < 0) values.push(value);
    else values[index] = value;
  }

  function edit(state: State, command: ModelCommand) {
    const { ir } = state;
    switch (command.op) {
      case 'putBone': put(ir.bones, command.value); break;
      case 'putCube': put(ir.cubes, command.value); break;
      case 'setUV': {
        const cube = ir.cubes.find(item => item.id === command.cubeId);
        if (!cube) return false;
        cube.uv = command.value;
        break;
      }
      case 'setUvSize': ir.uvSize = command.uvSize; break;
      case 'setDisplay':
        if (command.value) ir.display[command.slot] = command.value;
        else delete ir.display[command.slot];
        break;
      case 'setTextureSlot': ir.textures = { ...ir.textures, [command.slot]: command.ref }; break;
      case 'setHidden': {
        state.entry.hiddenIds = command.hiddenIds;
        const hidden = new Set(command.hiddenIds);
        for (const part of Object.values(ir.skinLayers?.parts ?? {})) {
          part.visible = !hidden.has(part.boneId) && ir.bones.some(bone => bone.id === part.boneId && bone.visible !== false) &&
            ir.cubes.some(cube => part.cubeIds.includes(cube.id) && cube.visible !== false && !hidden.has(cube.id));
        }
        state.entry.skinLayers = ir.skinLayers;
        break;
      }
      case 'localizeGeometry':
        ir.parentPath = null;
        ir.isExtrudedGenerated = false;
        ir.cubes.forEach(cube => { cube.generatedExtrusion = false; });
        break;
      case 'remove': {
        const target = ir.bones.find(bone => bone.id === command.id);
        const removes = new Set([command.id]);
        if (target) {
          const children = ir.bones.filter(bone => bone.parent === target.id);
          const cubes = ir.cubes.filter(cube => cube.bone === target.id);
          if (command.children === 'reparent') {
            for (const bone of children) bone.parent = target.parent;
            for (const cube of cubes) cube.bone = target.parent;
          } else if (command.children === 'cascade') {
            for (const parent of removes) for (const bone of ir.bones) if (bone.parent === parent) removes.add(bone.id);
            for (const cube of ir.cubes) if (cube.bone && removes.has(cube.bone)) removes.add(cube.id);
          } else if (children.length || cubes.length) return false;
        } else if (!ir.cubes.some(cube => cube.id === command.id)) return false;
        ir.bones = ir.bones.filter(bone => !removes.has(bone.id));
        ir.cubes = ir.cubes.filter(cube => !removes.has(cube.id));
        if (state.entry.hiddenIds) state.entry.hiddenIds = state.entry.hiddenIds.filter(id => !removes.has(id));
        if (ir.locators) ir.locators = ir.locators.filter(locator => locator.bone === null || !removes.has(locator.bone));
        break;
      }
    }
    return valid(ir);
  }

  function valid(ir: ModelIR) {
    const bones = new Map(ir.bones.map(bone => [bone.id, bone]));
    const ids = new Set([...bones.keys(), ...ir.cubes.map(cube => cube.id)]);
    return ir.uvSize.every(value => Number.isInteger(value) && value > 0) &&
      ids.size === ir.bones.length + ir.cubes.length &&
      ir.bones.every(bone => {
        if (![...bone.pivot, ...bone.rotation].every(Number.isFinite)) return false;
        const visited = new Set([bone.id]);
        let parent = bone.parent;
        while (parent !== null) {
          const target = bones.get(parent);
          if (!target || visited.has(parent)) return false;
          visited.add(parent);
          parent = target.parent;
        }
        return true;
      }) &&
      ir.cubes.every(cube => (!cube.bone || bones.has(cube.bone)) && cube.size.every(value => value >= 0) &&
        [...cube.origin, ...cube.size, ...cube.rotation, ...cube.pivot, cube.inflate].every(Number.isFinite) &&
        (cube.uv.kind === 'box' ? cube.uv.offset.every(Number.isFinite) : Object.values(cube.uv.faces).every(face => face.uv.every(Number.isFinite))));
  }

  export function createStroke(data: Uint8ClampedArray, width: number, height: number, tool: string,
    rgba: Color, size: number, update: () => void, finish: (pixels: PixelChange['pixels']) => void): ModelTextureStroke {
    const pixels: PixelChange['pixels'] = new Map();
    const color: Color = tool === 'eraser' ? [0, 0, 0, 0] : rgba.map(channel => Math.max(0, Math.min(255, Math.round(channel)))) as Color;
    const validPoint = (column: number, row: number) => column >= 0 && row >= 0 && column < width && row < height;
    const read = (offset: number): Color => [data[offset], data[offset + 1], data[offset + 2], data[offset + 3]];
    const equals = (left: Color, right: Color) => left.every((channel, index) => channel === right[index]);
    let closed = false;
    function write(offset: number) {
      const before = read(offset);
      if (equals(before, color)) return false;
      const original = pixels.get(offset)?.before ?? before;
      if (equals(original, color)) pixels.delete(offset);
      else pixels.set(offset, { before: original, after: color });
      data.set(color, offset);
      return true;
    }
    function dab(column: number, row: number) {
      if (closed || tool === 'eyedropper' || !validPoint(column, row)) return false;
      if (tool === 'fill') {
        const start = row * width + column;
        const base = read(start * 4);
        if (equals(base, color)) return false;
        const pending = [start];
        write(start * 4);
        while (pending.length) {
          const next = pending.pop()!;
          const xPos = next % width;
          const yPos = Math.floor(next / width);
          for (const [nearX, nearY] of [[xPos - 1, yPos], [xPos + 1, yPos], [xPos, yPos - 1], [xPos, yPos + 1]]) {
            if (!validPoint(nearX, nearY)) continue;
            const index = nearY * width + nearX;
            if (!equals(read(index * 4), base)) continue;
            write(index * 4);
            pending.push(index);
          }
        }
        return true;
      }
      let changed = false;
      const min = -Math.floor((size - 1) / 2);
      const max = min + size;
      for (let dy = min; dy < max; dy++) for (let dx = min; dx < max; dx++) {
        if (validPoint(column + dx, row + dy)) changed = write(((row + dy) * width + column + dx) * 4) || changed;
      }
      return changed;
    }
    return {
      sample(column, row) {
        column = Math.floor(column); row = Math.floor(row);
        return validPoint(column, row) ? read((row * width + column) * 4) : [0, 0, 0, 0];
      },
      dab(column, row) {
        const changed = dab(Math.floor(column), Math.floor(row));
        if (changed) update();
        return changed;
      },
      line(startX, startY, endX, endY) {
        if (closed || ![startX, startY, endX, endY].every(Number.isFinite)) return false;
        const deltaX = endX - startX;
        const deltaY = endY - startY;
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(deltaX), Math.abs(deltaY))));
        let changed = false;
        for (let index = 0; index <= steps; index++) changed = dab(Math.round(startX + deltaX * index / steps), Math.round(startY + deltaY * index / steps)) || changed;
        if (changed) update();
        return changed;
      },
      commit() {
        if (closed) return;
        closed = true;
        if (pixels.size) finish(pixels);
      },
      cancel() {
        if (closed) return;
        closed = true;
        for (const [offset, pixel] of pixels) data.set(pixel.before, offset);
        if (pixels.size) update();
      },
    };
  }

  const core: CreatorCoreApi = {
    registerDocument(init) {
      const docId = init.docId ?? `model:${++serial}`;
      const summary: ModelDocumentSummary = {
        docId, sessionId: init.sessionId ?? null, title: init.title, mode: init.mode,
        projectRoot: init.projectRoot ?? null, packVersion: init.packVersion ?? null, modelPath: init.modelPath ?? null,
        packSource: init.packSource, projectEntries: structuredClone(init.projectEntries),
        ir: structuredClone(init.ir), entry: structuredClone(init.entry), diagnostics: structuredClone(init.diagnostics ?? []),
        dirty: false, revision: 0, canUndo: false, canRedo: false,
      };
      const isPreview = init.isPreview === true || docId.startsWith('__preview__:');
      documents.set(docId, {
        summary, surfaces: new Map(), history: [], cursor: 0, savedPoint: null,
        revisions: new Map([[0, null]]), dirtySlots: new Set(), isPreview, stateSerial: 0,
        bridgeStrokes: [], savedTokens: new Set(), revisionTokens: new Map([[0, new Set()]]),
      });
      notify('list', docId);
      return structuredClone(summary);
    },
    getDocument(docId) {
      const document = documents.get(docId);
      return document ? summarize(document) : null;
    },
    setOverlays(docId, overlays) {
      const document = documents.get(docId);
      if (!document) return;
      const before = { ir: document.summary.ir, entry: document.summary.entry };
      const after = { ir: before.ir, entry: { ...before.entry, overlays: structuredClone(overlays) } };
      document.summary.entry = after.entry;
      advance(document, { before, after }, 'doc');
    },
    listDocuments: () => [...documents.values()].filter(document => !document.isPreview).map(summarize),
    closeDocument(docId) {
      if (documents.delete(docId)) notify('list', docId);
    },
    markSaved(docId, patch) {
      const document = documents.get(docId);
      if (!document) return;
      const { savedAtRevision, ir, entry, ...metadata } = patch ?? {};
      const stale = savedAtRevision !== undefined && savedAtRevision !== document.summary.revision;
      Object.assign(document.summary, metadata);
      if (stale) {
        if (document.revisions.has(savedAtRevision)) document.savedPoint = document.revisions.get(savedAtRevision)!;
        document.savedTokens = document.revisionTokens.get(savedAtRevision) ?? document.savedTokens;
      } else {
        if (ir) document.summary.ir = structuredClone(ir);
        if (entry) document.summary.entry = structuredClone(entry);
        document.savedPoint = document.history[document.cursor - 1] ?? null;
        document.savedTokens = activeTokens(document);
      }
      updateRevision(document, 'doc');
    },
    bindSlotSurface(docId, slot, surface, options) {
      const document = documents.get(docId);
      if (!document) return;
      const before = { surface: document.surfaces.get(slot), sheet: document.summary.entry.slots[slot] };
      const after = {
        surface: surface ? {
          ...surface, slot, revision: surface.revision ?? 0,
          ...(options?.markDirty && { detachedFromBridge: true }),
        } : undefined,
        sheet: options?.sheet ? structuredClone(options.sheet) : before.sheet,
      };
      applyBinding(document, slot, after);
      if (options?.markDirty) advance(document, { kind: 'binding', slot, before, after }, 'surface');
      else notify('surface', docId);
    },
    getDirtySlots(docId) {
      const document = documents.get(docId);
      return document ? [...new Set([...document.dirtySlots, ...bridgeDirtySlots(document)])] : [];
    },
    getUvWireframeRects(docId, slot) {
      const summary = documents.get(docId)?.summary;
      if (!summary) return [];
      const { entry } = summary;
      const ir = entry.overlays?.length ? composeOverlays(summary.ir, entry.overlays).ir : summary.ir;
      const visible = EditorCore.ModelMath.geometry(ir, new Set(entry.hiddenIds));
      return visible.filter((_, index) => index % 2 === 0).flatMap(({ cube, face, slot: faceSlot }) => {
        if (slot !== undefined && slot !== faceSlot) return [];
        const mapping = EditorCore.ModelMath.faceMapping(cube, face);
        if (!mapping) return [];
        const surface = core.getSlotSurface(docId, faceSlot);
        const [width, height] = EditorCore.ModelMath.slotUvSize(ir, faceSlot);
        const scaleX = (surface?.width ?? width) / width;
        const scaleY = (surface?.height ?? height) / height;
        const [left, top, right, bottom] = mapping.uv;
        const rect: [number, number, number, number] = [
          Math.min(left, right) * scaleX, Math.min(top, bottom) * scaleY,
          Math.abs(right - left) * scaleX, Math.abs(bottom - top) * scaleY,
        ];
        return [{ cubeId: cube.id, cubeName: cube.name, face, slot: faceSlot, rect }];
      });
    },
    getSlotSurface(docId, slot) {
      const local = documents.get(docId)?.surfaces.get(slot);
      if (!local || local.detachedFromBridge) return local ?? null;
      const linked = EditorCore.PixelSurfaceBridge?.getSurface(local.textureKey);
      return linked ? { ...local, ...linked } : local;
    },
    reconnectSlotSurface(docId, slot, textureKey, bridgeKey = textureKey) {
      const local = documents.get(docId)?.surfaces.get(slot);
      if (local?.textureKey !== textureKey) return;
      local.textureKey = bridgeKey;
      local.detachedFromBridge = false;
      notify('surface', docId);
    },
    captureSlotBaseline(docId, slot, pixels) {
      const local = documents.get(docId)?.surfaces.get(slot);
      const visible = pixels ?? core.getSlotSurface(docId, slot);
      if (!local || !visible || visible.data === local.data) return;
      const revision = local.revision;
      const data = new Uint8ClampedArray(visible.data);
      return () => {
        if (documents.get(docId)?.surfaces.get(slot) !== local || local.revision !== revision) return;
        if (local.width === visible.width && local.height === visible.height) local.data.set(data);
        else Object.assign(local, { data, width: visible.width, height: visible.height });
        local.revision++;
        notify('surface', docId);
      };
    },
    editModel(docId, command) {
      const document = documents.get(docId);
      if (!document) return null;
      const before = { ir: document.summary.ir, entry: document.summary.entry };
      const after = structuredClone(before);
      if (!edit(after, structuredClone(command))) return null;
      Object.assign(document.summary, after);
      advance(document, { before, after }, 'doc');
      return summarize(document);
    },
    undoModel: docId => changeHistory(docId, false),
    redoModel: docId => changeHistory(docId, true),
    pendingBindingSlot(docId, redo) {
      const document = documents.get(docId);
      const change = document?.history[document.cursor - (redo ? 0 : 1)]?.change;
      return change && 'kind' in change && change.kind === 'binding' ? change.slot : null;
    },
    mountViewport(canvas, docId, camera, options) {
      let current = docId;
      let lastSummary: ModelDocumentSummary | undefined;
      let lastBase: ModelIR | undefined;
      let lastInstances: ModelOverlayInstance[] | undefined;
      let scene: ModelIR | null = null;
      const viewport = ModelRender.mount(canvas, id => {
        const summary = documents.get(id)?.summary;
        if (!summary) return null;
        const instances = summary.entry.overlays;
        if (lastSummary !== summary || lastBase !== summary.ir || lastInstances !== instances) {
          lastSummary = summary;
          lastBase = summary.ir;
          lastInstances = instances;
          scene = instances?.length ? composeOverlays(summary.ir, instances).ir : summary.ir;
        }
        return scene;
      }, core.getSlotSurface, docId, camera, options);
      const unsubscribe = core.subscribe(event => { if (event.docId === current) viewport.render(); });
      const unsubscribePixels = EditorCore.PixelSurfaceBridge?.subscribe(textureKey => {
        if (current && [...(documents.get(current)?.surfaces.values() ?? [])].some(surface => surface.textureKey === textureKey)) viewport.render();
      });
      const setModel = viewport.setModel;
      const dispose = viewport.dispose;
      viewport.setModel = id => { current = id; setModel(id); };
      viewport.dispose = () => { unsubscribe(); unsubscribePixels?.(); dispose(); };
      return viewport;
    },
    beginTextureStroke({ docId, slot, tool, rgba, size }) {
      const document = documents.get(docId);
      const surface = document?.surfaces.get(slot);
      if (!document || !surface) return null;
      const bridge = EditorCore.PixelSurfaceBridge;
      const paint = bridge?.getActivePaintStyle();
      const color = rgba ?? paint?.rgba ?? [0, 0, 0, 255];
      const brushSize = Math.max(1, Math.min(256, Math.round(size ?? paint?.size ?? 1)));
      if (!surface.detachedFromBridge && bridge?.getSurface(surface.textureKey)) {
        const textureKey = surface.textureKey;
        const stroke = bridge.beginStroke({ textureKey, tool, rgba: color, size: brushSize });
        if (!stroke) return null;
        let changed = false;
        let closed = false;
        return {
          sample: stroke.sample,
          dab(column, row) {
            const result = !closed && stroke.dab(column, row);
            changed ||= result;
            return result;
          },
          line(startX, startY, endX, endY) {
            const result = !closed && stroke.line(startX, startY, endX, endY);
            changed ||= result;
            return result;
          },
          commit() {
            if (closed) return;
            closed = true;
            stroke.commit();
            const token = stroke.getCommitToken?.() ?? null;
            if (!token && (stroke.getCommitToken || !changed)) return;
            const change: BridgeChange = { kind: 'bridge-stroke', textureKey, slot, token };
            if (token) document.bridgeStrokes.push(change);
            advance(document, change, 'surface');
          },
          cancel() {
            if (closed) return;
            closed = true;
            stroke.cancel();
          },
        };
      }
      return createStroke(surface.data, surface.width, surface.height, tool, color, brushSize, () => {
        surface.revision++;
        notify('surface', docId);
      }, pixels => advance(document, { width: surface.width, height: surface.height, pixels, slot }, 'surface'));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  Object.assign(EditorCore, { CreatorCore: core });
}

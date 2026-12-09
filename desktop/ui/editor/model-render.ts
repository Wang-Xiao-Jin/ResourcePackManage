namespace EditorCore.ModelRender {
  type Triangle = ModelMath.Triangle;
  type SurfaceLookup = (slot: string) => ModelTextureSurface | null;
  type Frame = ReturnType<typeof ModelMath.cameraFrame>;
  type Line = { start: ModelVec3; end: ModelVec3; color: [number, number, number, number]; ground?: boolean };
  const placeholder = new Uint8Array([151, 158, 174, 255]);
  const sharedImages = new WeakMap<Uint8ClampedArray, { revision: number; threshold: number; canvas: HTMLCanvasElement }>();
  const alphaCache = new WeakMap<Uint8ClampedArray, { revision: number; threshold: number; translucent: boolean }>();
  const gizmoAxes: { axis: ModelGizmoHit['axis']; direction: ModelVec3; color: Line['color'] }[] = [
    { axis: 'x', direction: [1, 0, 0], color: [0.96, 0.44, 0.44, 1] },
    { axis: 'y', direction: [0, 1, 0], color: [0.48, 0.86, 0.51, 1] },
    { axis: 'z', direction: [0, 0, 1], color: [0.48, 0.65, 1, 1] },
  ];

  function textureImage(texture: ModelTextureSurface, threshold: number) {
    const cached = sharedImages.get(texture.data);
    if (cached?.revision === texture.revision && cached.threshold === threshold) return cached.canvas;
    const canvas = cached?.canvas ?? document.createElement('canvas');
    canvas.width = texture.width;
    canvas.height = texture.height;
    const pixels = new Uint8ClampedArray(texture.data);
    for (let index = 3; index < pixels.length; index += 4) if (pixels[index] < threshold * 255) pixels[index] = 0;
    canvas.getContext('2d')?.putImageData(new ImageData(pixels, texture.width, texture.height), 0, 0);
    sharedImages.set(texture.data, { revision: texture.revision, threshold, canvas });
    return canvas;
  }

  function hasTranslucency(texture: ModelTextureSurface | null, threshold: number) {
    if (!texture) return false;
    const cached = alphaCache.get(texture.data);
    if (cached?.revision === texture.revision && cached.threshold === threshold) return cached.translucent;
    let translucent = false;
    for (let index = 3; index < texture.data.length; index += 4) {
      const alpha = texture.data[index];
      if (alpha > 0 && alpha >= threshold * 255 && alpha < 0.99 * 255) { translucent = true; break; }
    }
    alphaCache.set(texture.data, { revision: texture.revision, threshold, translucent });
    return translucent;
  }

  function cssColor(color: Line['color']) {
    return `rgba(${color.slice(0, 3).map(value => Math.round(255 * value)).join(',')},${color[3]})`;
  }

  function softwareTriangles(frame: Frame, triangle: Triangle): Triangle[] {
    type Vertex = { point: ModelVec3; uv: ModelMath.UV; depth: number };
    const vertices = triangle.points.map((point, index): Vertex => ({
      point, uv: triangle.uv[index], depth: frame.depthOf(point),
    }));
    const interpolate = (first: Vertex, second: Vertex, weight: number): Vertex => ({
      point: ModelMath.add(first.point, ModelMath.scale(ModelMath.subtract(second.point, first.point), weight)),
      uv: [first.uv[0] + (second.uv[0] - first.uv[0]) * weight, first.uv[1] + (second.uv[1] - first.uv[1]) * weight],
      depth: first.depth + (second.depth - first.depth) * weight,
    });
    const clip = (polygon: Vertex[], plane: number, side: number) => polygon.flatMap((first, index) => {
      const second = polygon[(index + 1) % polygon.length];
      const inside = (first.depth - plane) * side >= 0;
      const output = inside ? [first] : [];
      if (inside !== ((second.depth - plane) * side >= 0)) {
        output.push(interpolate(first, second, (plane - first.depth) / (second.depth - first.depth)));
      }
      return output;
    });
    const polygon = clip(clip(vertices, frame.near, 1), frame.far, -1);
    const output: Triangle[] = [];
    function subdivide(first: Vertex, second: Vertex, third: Vertex, level: number) {
      const depths = [first.depth, second.depth, third.depth];
      if (frame.perspective && level < 4 && Math.max(...depths) > 1.12 * Math.min(...depths)) {
        const ab = interpolate(first, second, 0.5);
        const bc = interpolate(second, third, 0.5);
        const ca = interpolate(third, first, 0.5);
        subdivide(first, ab, ca, level + 1);
        subdivide(ab, second, bc, level + 1);
        subdivide(ca, bc, third, level + 1);
        subdivide(ab, bc, ca, level + 1);
        return;
      }
      output.push({ ...triangle, points: [first.point, second.point, third.point], uv: [first.uv, second.uv, third.uv] });
    }
    for (let index = 1; index + 1 < polygon.length; index++) subdivide(polygon[0], polygon[index], polygon[index + 1], 0);
    return output;
  }

  function makeSoftware(canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d');
    if (!context) return null;
    function drawLines(frame: Frame, lines: Line[], ground: boolean) {
      for (const line of lines) {
        if (Boolean(line.ground) !== ground) continue;
        const start = frame.project(line.start);
        const end = frame.project(line.end);
        if (!start || !end) continue;
        context!.strokeStyle = cssColor(line.color);
        context!.beginPath();
        context!.moveTo(start[0], start[1]);
        context!.lineTo(end[0], end[1]);
        context!.stroke();
      }
    }
    return {
      draw(frame: Frame, triangles: Triangle[], surface: SurfaceLookup, options: ModelViewportOptions, lines: Line[]) {
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.imageSmoothingEnabled = false;
        drawLines(frame, lines, true);
        if (!options.wireframe) {
          const projected = triangles.flatMap(triangle => softwareTriangles(frame, triangle)).flatMap(triangle => {
            const points = triangle.points.map(frame.project);
            return points.every(point => point !== null)
              ? [{ triangle, points: points as ModelVec3[] }] : [];
          }).sort((left, right) => right.points.reduce((sum, point) => sum + point[2], 0) - left.points.reduce((sum, point) => sum + point[2], 0));
          for (const { triangle, points } of projected) {
            const [first, second, third] = points;
            const light = options.lighting === false ? 1 : triangle.light;
            context.save();
            context.beginPath();
            context.moveTo(first[0], first[1]);
            context.lineTo(second[0], second[1]);
            context.lineTo(third[0], third[1]);
            context.closePath();
            const texture = surface(triangle.slot);
            if (texture) {
              const [uvFirst, uvSecond, uvThird] = triangle.uv.map(([u, v]) => [u * texture.width, v * texture.height]);
              const [du, dv] = [uvSecond[0] - uvFirst[0], uvSecond[1] - uvFirst[1]];
              const [eu, ev] = [uvThird[0] - uvFirst[0], uvThird[1] - uvFirst[1]];
              const determinant = du * ev - eu * dv;
              if (Math.abs(determinant) > 1e-8) {
                const map = (axis: number) => [(ev * (second[axis] - first[axis]) - dv * (third[axis] - first[axis])) / determinant,
                  (du * (third[axis] - first[axis]) - eu * (second[axis] - first[axis])) / determinant];
                const [a11, a12] = map(0);
                const [a21, a22] = map(1);
                context.clip();
                context.transform(a11, a21, a12, a22, first[0] - a11 * uvFirst[0] - a12 * uvFirst[1], first[1] - a21 * uvFirst[0] - a22 * uvFirst[1]);
                if (light !== 1) context.filter = `brightness(${light})`;
                context.drawImage(textureImage(texture, options.cutoutAlpha ?? 0.1), 0, 0);
              }
            } else {
              context.fillStyle = cssColor([0.59 * light, 0.62 * light, 0.68 * light, 1]);
              context.fill();
            }
            context.restore();
          }
        }
        drawLines(frame, lines, false);
      },
      dispose() {},
    };
  }

  function makeWebGL(canvas: HTMLCanvasElement) {
    const attributes: WebGLContextAttributes = { alpha: true, antialias: true, premultipliedAlpha: false };
    const gl2 = canvas.getContext('webgl2', attributes) as WebGL2RenderingContext | null;
    const gl = gl2 ?? canvas.getContext('webgl', attributes) as WebGLRenderingContext | null;
    if (!gl) return null;
    const prefix = gl2 ? '#version 300 es\n' : '';
    const output = gl2 ? 'fragmentColor' : 'gl_FragColor';
    const vertex = `${prefix}${gl2 ? 'in' : 'attribute'} vec4 pos; ${gl2 ? 'in' : 'attribute'} vec2 uv;
      ${gl2 ? 'out' : 'varying'} vec2 texCoord;
      void main(){ gl_Position=pos; texCoord=uv; }`;
    const fragment = `${prefix}precision mediump float; ${gl2 ? 'in' : 'varying'} vec2 texCoord;
      ${gl2 ? 'out vec4 fragmentColor;' : ''} uniform sampler2D tex; uniform vec4 shade; uniform bool textured;
      uniform float cutout; uniform bool translucent;
      void main(){ vec4 rgba=textured ? ${gl2 ? 'texture' : 'texture2D'}(tex,texCoord) : vec4(1.);
      if(textured && (rgba.a<=0. || rgba.a<cutout || translucent!=(rgba.a<0.99))) discard;
      ${output}=rgba*shade; }`;
    function compile(context: WebGLRenderingContext | WebGL2RenderingContext, type: number, code: string) {
      const shader = context.createShader(type);
      if (!shader) throw new Error('Unable to allocate model shader');
      context.shaderSource(shader, code);
      context.compileShader(shader);
      if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) throw new Error(String(context.getShaderInfoLog(shader)));
      return shader;
    }
    const program = gl.createProgram();
    const buffer = gl.createBuffer();
    if (!program || !buffer) return null;
    const shaders = [compile(gl, gl.VERTEX_SHADER, vertex), compile(gl, gl.FRAGMENT_SHADER, fragment)];
    for (const shader of shaders) gl.attachShader(program, shader);
    gl.linkProgram(program);
    for (const shader of shaders) gl.deleteShader(shader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    const pos = gl.getAttribLocation(program, 'pos');
    const uv = gl.getAttribLocation(program, 'uv');
    const textured = gl.getUniformLocation(program, 'textured');
    const shade = gl.getUniformLocation(program, 'shade');
    const cutout = gl.getUniformLocation(program, 'cutout');
    const translucent = gl.getUniformLocation(program, 'translucent');
    const textures = new Map<string, { buffer: WebGLTexture; data: Uint8ClampedArray | null; revision: number }>();

    function bind(slot: string, surface: ModelTextureSurface | null) {
      if (!gl) return;
      let record = textures.get(slot);
      if (!record) {
        const buffer = gl.createTexture();
        if (!buffer) return;
        record = { buffer, data: null, revision: -2 };
        textures.set(slot, record);
      }
      gl.bindTexture(gl.TEXTURE_2D, record.buffer);
      if (record.data === (surface?.data ?? null) && record.revision === (surface?.revision ?? -1)) return;
      const data = surface?.data ?? placeholder;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, surface?.width ?? 1, surface?.height ?? 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      record.data = surface?.data ?? null;
      record.revision = surface?.revision ?? -1;
    }
    return {
      draw(frame: Frame, triangles: Triangle[], surface: SurfaceLookup, options: ModelViewportOptions, lines: Line[]) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(pos);
        gl.enableVertexAttribArray(uv);
        gl.vertexAttribPointer(pos, 4, gl.FLOAT, false, 24, 0);
        gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 24, 16);
        function vertex(point: ModelVec3, u: number, v: number) {
          return [...frame.clip(point), u, v];
        }
        gl.uniform1i(textured, 1);
        gl.uniform1i(translucent, 0);
        const threshold = options.cutoutAlpha ?? 0.1;
        gl.uniform1f(cutout, threshold);
        const batches = new Map<string, { slot: string; light: number; data: number[] }>();
        const blend: { slot: string; light: number; data: number[]; depth: number }[] = [];
        const translucentSlots = new Map<string, boolean>();
        if (!options.wireframe) for (const triangle of triangles) {
          const pieces = triangle.points.map((point, index) => vertex(point, ...triangle.uv[index]));
          const light = options.lighting === false ? 1 : triangle.light;
          const key = `${triangle.slot}:${light}`;
          const batch = batches.get(key) ?? { slot: triangle.slot, light, data: [] };
          for (const piece of pieces) batch.data.push(...piece);
          batches.set(key, batch);
          if (!translucentSlots.has(triangle.slot)) translucentSlots.set(triangle.slot, hasTranslucency(surface(triangle.slot), threshold));
          if (translucentSlots.get(triangle.slot)) blend.push({
            slot: triangle.slot, light, data: pieces.flat(),
            depth: ModelMath.dot(ModelMath.subtract(triangle.points.reduce(ModelMath.add, ModelMath.zero), ModelMath.scale(frame.eye, 3)), frame.forward),
          });
        }
        const drawTriangles = ({ slot, light, data }: { slot: string; light: number; data: number[] }) => {
          bind(slot, surface(slot));
          gl.uniform4f(shade, light, light, light, 1);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW);
          gl.drawArrays(gl.TRIANGLES, 0, data.length / 6);
        };
        for (const batch of batches.values()) drawTriangles(batch);
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        const drawLines = (ground: boolean) => {
          gl.uniform1i(textured, 0);
          const lineData = new Map<string, { color: Line['color']; data: number[] }>();
          for (const line of lines) {
            if (Boolean(line.ground) !== ground) continue;
            const start = vertex(line.start, 0, 0);
            const end = vertex(line.end, 0, 0);
            const key = line.color.join(',');
            const segment = lineData.get(key) ?? { color: line.color, data: [] };
            segment.data.push(...start, ...end);
            lineData.set(key, segment);
          }
          for (const { color, data } of lineData.values()) {
            gl.uniform4f(shade, ...color);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW);
            gl.drawArrays(gl.LINES, 0, data.length / 6);
          }
        };
        drawLines(true);
        gl.uniform1i(textured, 1);
        gl.uniform1i(translucent, 1);
        for (const face of blend.sort((left, right) => right.depth - left.depth)) drawTriangles(face);
        gl.depthMask(true);
        gl.disable(gl.DEPTH_TEST);
        drawLines(false);
        gl.disable(gl.BLEND);
      },
      dispose() {
        for (const { buffer: texture } of textures.values()) gl.deleteTexture(texture);
        textures.clear();
        gl.deleteBuffer(buffer);
        gl.deleteProgram(program);
      },
    };
  }

  function segmentDistance(column: number, row: number, start: ModelVec3, end: ModelVec3) {
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const length = dx * dx + dy * dy;
    if (length < 4) return Infinity;
    const fraction = Math.max(0.15, Math.min(1, ((column - start[0]) * dx + (row - start[1]) * dy) / length));
    return Math.hypot(column - (start[0] + dx * fraction), row - (start[1] + dy * fraction));
  }

  function texturePoint(triangle: Triangle, u: number, v: number) {
    const [first, second, third] = triangle.uv;
    const [du, dv] = [second[0] - first[0], second[1] - first[1]];
    const [eu, ev] = [third[0] - first[0], third[1] - first[1]];
    const determinant = du * ev - dv * eu;
    if (Math.abs(determinant) < 1e-10) return null;
    const weightB = ((u - first[0]) * ev - (v - first[1]) * eu) / determinant;
    const weightC = (du * (v - first[1]) - dv * (u - first[0])) / determinant;
    return ModelMath.add(triangle.points[0], ModelMath.add(
      ModelMath.scale(ModelMath.subtract(triangle.points[1], triangle.points[0]), weightB),
      ModelMath.scale(ModelMath.subtract(triangle.points[2], triangle.points[0]), weightC),
    ));
  }

  export function mount(canvas: HTMLCanvasElement, model: (id: string) => ModelIR | null,
    surfaces: (id: string, slot: string) => ModelTextureSurface | null, initialId: string | null,
    initialCamera?: ModelCamera, initialOptions?: ModelViewportOptions): ModelViewportInstance {
    let docId = initialId;
    let camera: ModelCamera = initialCamera ?? { kind: 'free', target: [8, 8, 8], yaw: -135, pitch: 30, distance: 42 };
    let options: ModelViewportOptions = { lighting: true, grid: true, ...initialOptions };
    let hidden = new Set<string>();
    let hovered: ModelRayHit | null = null;
    let ratio = 1;
    let disposed = false;
    let backend: ReturnType<typeof makeWebGL> | ReturnType<typeof makeSoftware>;
    try { backend = makeWebGL(canvas) ?? makeSoftware(canvas); }
    catch { backend = makeSoftware(canvas); }
    let cache: { ir: ModelIR; hidden: Set<string>; display: ModelDisplayTransform | undefined; triangles: Triangle[] } | undefined;
    const currentModel = () => docId ? model(docId) : null;
    const surface: SurfaceLookup = slot => docId ? surfaces(docId, slot) : null;
    function frame() {
      const ir = currentModel();
      return ModelMath.cameraFrame(camera, canvas.width, canvas.height, ir && ir.format !== 'java' ? [0, 8, 0] : [8, 8, 8]);
    }
    function triangles(ir: ModelIR) {
      const display = camera.kind === 'display' ? ir.display[camera.slot] : undefined;
      if (cache?.ir !== ir || cache.hidden !== hidden || cache.display !== display) {
        cache = { ir, hidden, display, triangles: ModelMath.geometry(ir, hidden, display) };
      }
      return cache.triangles;
    }
    function gizmo(ir: ModelIR) {
      const mode = options.gizmoMode;
      if (!mode || mode === 'none' || mode === 'select') return null;
      const selected = [...ir.cubes, ...ir.bones].find(node => node.id === options.selectedId);
      if (!selected) return null;
      return { origin: selected.pivot, length: camera.kind === 'ortho' ? camera.span * 0.13 : camera.kind === 'free' ? camera.distance * 0.12 : 3, mode };
    }
    function render() {
      if (disposed || !backend) return;
      const ir = currentModel();
      const view = frame();
      const geometry = ir ? triangles(ir) : [];
      const lines: Line[] = [];
      const line = (start: ModelVec3, end: ModelVec3, color: Line['color'], ground = false) => lines.push({ start, end, color, ground });
      if (options.grid && camera.kind !== 'display') {
        const color: Line['color'] = [0.48, 0.55, 0.65, 0.35];
        const gridPoint = (horizontal: number, depth: number): ModelVec3 => [horizontal, -0.025, depth];
        for (let step = -7; step <= 7; step++) {
          line(gridPoint(step, -8), gridPoint(step, 8), color, true);
          line(gridPoint(-8, step), gridPoint(8, step), color, true);
        }
        for (const step of [-24, -8, 8, 24]) {
          line(gridPoint(step, -24), gridPoint(step, 24), [0.48, 0.55, 0.65, 0.6], true);
          line(gridPoint(-24, step), gridPoint(24, step), [0.48, 0.55, 0.65, 0.6], true);
        }
        line(gridPoint(0, 0), gridPoint(24, 0), gizmoAxes[0].color, true);
        line(gridPoint(0, 0), gridPoint(0, 24), gizmoAxes[2].color, true);
        line(gridPoint(0, -19), gridPoint(0, -23), color, true);
        line(gridPoint(-1, -21), gridPoint(0, -23), color, true);
        line(gridPoint(1, -21), gridPoint(0, -23), color, true);
      }
      for (let index = 0; index < geometry.length; index += 2) {
        const first = geometry[index];
        const second = geometry[index + 1];
        const selected = Boolean(options.selectedId) && (first.cube.id === options.selectedId || first.cube.bone === options.selectedId);
        if (options.wireframe || selected) {
          const corners = [...first.points, second.points[2]];
          for (let corner = 0; corner < 4; corner++) line(corners[corner], corners[(corner + 1) % 4], selected ? [0.45, 0.75, 1, 1] : [0.68, 0.74, 0.82, 0.85]);
        }
      }
      if (ir && options.pivots) for (const node of [...ir.bones, ...ir.cubes]) {
        if (hidden.has(node.id)) continue;
        for (const { direction } of gizmoAxes) line(ModelMath.add(node.pivot, ModelMath.scale(direction, -0.4)), ModelMath.add(node.pivot, ModelMath.scale(direction, 0.4)), [1, 0.76, 0.45, 1]);
      }
      const handles = ir && gizmo(ir);
      if (handles) for (const { direction, color } of gizmoAxes) line(handles.origin, ModelMath.add(handles.origin, ModelMath.scale(direction, handles.length)), color);
      if (hovered && ir) {
        const match = geometry.find(triangle => triangle.cube.id === hovered?.cubeId && triangle.face === hovered.face);
        const texture = surface(hovered.slot);
        const [width, height] = texture ? [texture.width, texture.height] : ModelMath.slotUvSize(ir, hovered.slot);
        if (match) {
          const { pixelX, pixelY } = hovered;
          const corners = [[pixelX, pixelY], [pixelX + 1, pixelY], [pixelX + 1, pixelY + 1], [pixelX, pixelY + 1]]
            .map(([column, row]) => texturePoint(match, column / width, row / height));
          if (corners.every(point => point !== null)) for (let index = 0; index < 4; index++) line(corners[index], corners[(index + 1) % 4], [0.16, 1, 1, 1]);
        }
      }
      const visible = geometry.filter(triangle => ModelMath.facingSheet(triangle,
        view.perspective ? ModelMath.subtract(triangle.points[0], view.eye) : view.forward));
      backend.draw(view, visible, surface, options, lines);
    }
    return {
      setModel(id) { docId = id; hovered = null; render(); },
      setCamera(value) { camera = structuredClone(value); render(); },
      getCamera: () => structuredClone(camera),
      fitModel() {
        const ir = currentModel();
        const points = ir ? triangles(ir).flatMap(triangle => triangle.points) : [];
        if (!points.length) return;
        const minimum: ModelVec3 = [...points[0]];
        const maximum: ModelVec3 = [...points[0]];
        for (const point of points) for (let axis = 0; axis < 3; axis++) {
          minimum[axis] = Math.min(minimum[axis], point[axis]);
          maximum[axis] = Math.max(maximum[axis], point[axis]);
        }
        const target = ModelMath.scale(ModelMath.add(minimum, maximum), 0.5);
        const span = Math.max(1, ...ModelMath.subtract(maximum, minimum)) * 1.6 * Math.max(1, canvas.height / Math.max(1, canvas.width));
        if (camera.kind === 'free') camera = { ...camera, target, distance: span * 1.45 };
        else if (camera.kind === 'ortho') {
          const view = ModelMath.cameraFrame({ ...camera, target, span: 1 }, canvas.width, canvas.height);
          const halfHeight = canvas.height / 2;
          const halfWidth = canvas.width / 2;
          const extent = Math.max(1, ...points.map(point => {
            const projected = view.project(point)!;
            return Math.max(Math.abs(projected[0] - halfWidth), Math.abs(projected[1] - halfHeight) * halfWidth / halfHeight) / halfWidth;
          }));
          camera = { ...camera, target, span: extent * 1.1 };
        }
        render();
      },
      setHidden(ids) { hidden = new Set(ids); render(); },
      setOptions(patch) { options = { ...options, ...patch }; render(); },
      getOptions: () => ({ ...options }),
      resize(width, height, dpr) {
        ratio = Math.min(Number.isFinite(dpr) && dpr > 0 ? dpr : 1, 2);
        const pixelWidth = Math.max(1, Math.round(width * ratio));
        const pixelHeight = Math.max(1, Math.round(height * ratio));
        if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
        if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
        render();
      },
      render,
      pick(column, row, pickOptions) {
        const ir = currentModel();
        return ir ? ModelMath.pick(ir, triangles(ir), frame().ray(column * ratio, row * ratio), surface,
          pickOptions?.allowTransparent ?? options.allowTransparentPick, options.ignoreTransparent, pickOptions?.slot, pickOptions?.cubeIds) : null;
      },
      pickGizmo(column, row) {
        const ir = currentModel();
        const handles = ir && gizmo(ir);
        if (!handles) return null;
        const current = frame();
        const start = current.project(handles.origin);
        if (!start) return null;
        let closest = 7 * ratio;
        let found: ModelGizmoHit | null = null;
        for (const { axis, direction } of gizmoAxes) {
          const end = current.project(ModelMath.add(handles.origin, ModelMath.scale(direction, handles.length)));
          const distance = end ? segmentDistance(column * ratio, row * ratio, start, end) : Infinity;
          if (distance >= closest) continue;
          closest = distance;
          found = { axis, mode: handles.mode, originWorld: [...handles.origin] };
        }
        return found;
      },
      projectWorld(point) {
        const projected = frame().project(point);
        return projected ? [projected[0] / ratio, projected[1] / ratio, projected[2]] : null;
      },
      highlight(hit) { hovered = hit; render(); },
      dispose() { disposed = true; backend?.dispose(); },
    };
  }
}

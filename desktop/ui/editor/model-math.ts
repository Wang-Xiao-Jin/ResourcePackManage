namespace EditorCore.ModelMath {
  export type Matrix = number[];
  export type UV = [number, number];
  type Ray = { origin: ModelVec3; direction: ModelVec3; nearDistance?: number; farDistance?: number };
  export type Triangle = {
    cube: ModelCube; face: ModelFace; slot: string;
    points: [ModelVec3, ModelVec3, ModelVec3]; uv: [UV, UV, UV]; light: number;
  };
  export const faces: ModelFace[] = ['north', 'south', 'east', 'west', 'up', 'down'];
  export const zero: ModelVec3 = [0, 0, 0];
  const radians = (degrees: number) => degrees * Math.PI / 180;
  export const add = (left: ModelVec3, right: ModelVec3): ModelVec3 => [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
  export const subtract = (left: ModelVec3, right: ModelVec3): ModelVec3 => [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
  export const scale = (point: ModelVec3, amount: number): ModelVec3 => [point[0] * amount, point[1] * amount, point[2] * amount];
  export const dot = (left: ModelVec3, right: ModelVec3) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
  export const cross = (left: ModelVec3, right: ModelVec3): ModelVec3 => [
    left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0],
  ];
  export const unit = (point: ModelVec3) => scale(point, 1 / (Math.hypot(...point) || 1));
  export const identity = (): Matrix => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  export function multiply(left: Matrix, right: Matrix): Matrix {
    return Array.from({ length: 16 }, (_, index) => {
      const row = index % 4;
      const col = index - row;
      return left[row] * right[col] + left[row + 4] * right[col + 1] + left[row + 8] * right[col + 2] + left[row + 12] * right[col + 3];
    });
  }

  function translation(point: ModelVec3): Matrix {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...point, 1];
  }

  function scaling(point: ModelVec3): Matrix {
    return [point[0], 0, 0, 0, 0, point[1], 0, 0, 0, 0, point[2], 0, 0, 0, 0, 1];
  }

  function rotation(angles: ModelVec3): Matrix {
    const [sinX, sinY, sinZ] = angles.map(angle => Math.sin(radians(angle)));
    const [cosX, cosY, cosZ] = angles.map(angle => Math.cos(radians(angle)));
    return multiply([cosZ, sinZ, 0, 0, -sinZ, cosZ, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      multiply([cosY, 0, -sinY, 0, 0, 1, 0, 0, sinY, 0, cosY, 0, 0, 0, 0, 1],
        [1, 0, 0, 0, 0, cosX, sinX, 0, 0, -sinX, cosX, 0, 0, 0, 0, 1]));
  }

  function around(pivot: ModelVec3, angles: ModelVec3, resize: ModelVec3 = [1, 1, 1]) {
    return multiply(translation(pivot), multiply(scaling(resize), multiply(rotation(angles), translation(scale(pivot, -1)))));
  }

  export function transform(matrix: Matrix, point: ModelVec3): ModelVec3 {
    return [
      matrix[0] * point[0] + matrix[4] * point[1] + matrix[8] * point[2] + matrix[12],
      matrix[1] * point[0] + matrix[5] * point[1] + matrix[9] * point[2] + matrix[13],
      matrix[2] * point[0] + matrix[6] * point[1] + matrix[10] * point[2] + matrix[14],
    ];
  }

  const vertices: Record<ModelFace, [number, number, number, number]> = {
    north: [6, 2, 0, 4], south: [3, 7, 5, 1], east: [7, 6, 4, 5],
    west: [2, 3, 1, 0], up: [2, 6, 7, 3], down: [1, 5, 4, 0],
  };
  const lights = [unit([0.2, 1, -0.7]), unit([-0.2, 1, 0.7])];

  export function faceMapping(cube: ModelCube, face: ModelFace): ModelFaceUV | undefined {
    if (cube.uv.kind === 'faces') return cube.uv.faces[face];
    const [left, top] = cube.uv.offset;
    const [width, height, depth] = cube.size;
    const rect: Record<ModelFace, [number, number, number, number]> = {
      east: [left, top + depth, left + depth, top + depth + height],
      north: [left + depth, top + depth, left + depth + width, top + depth + height],
      west: [left + depth + width, top + depth, left + 2 * depth + width, top + depth + height],
      south: [left + 2 * depth + width, top + depth, left + 2 * depth + 2 * width, top + depth + height],
      up: [left + depth + width, top + depth, left + depth, top],
      down: [left + depth + 2 * width, top, left + depth + width, top + depth],
    };
    const mappedFace = cube.mirror && face === 'east' ? 'west' : cube.mirror && face === 'west' ? 'east' : face;
    return { slot: 'layer0', uv: rect[mappedFace], mirrorU: cube.mirror };
  }

  function uvs(mapping: ModelFaceUV, size: ModelVec2): [UV, UV, UV, UV] {
    const [left, top, right, bottom] = mapping.uv;
    const points: UV[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const turns = (mapping.rotation ?? 0) / 90;
    return points.map((_, index) => {
      const [column, row] = points[(index - turns + 4) % 4];
      return [(left + (right - left) * (mapping.mirrorU ? 1 - column : column)) / size[0],
        (top + (bottom - top) * (mapping.mirrorV ? 1 - row : row)) / size[1]];
    }) as [UV, UV, UV, UV];
  }

  export function slotUvSize(ir: ModelIR, slot: string): ModelVec2 {
    const size = ir.textureUv?.[slot];
    return size ? [size.uvWidth, size.uvHeight] : ir.uvSize;
  }

  export function geometry(ir: ModelIR, hidden: ReadonlySet<string>, display?: ModelDisplayTransform): Triangle[] {
    const matrices = new Map<string, Matrix>();
    const bones = new Map(ir.bones.map(bone => [bone.id, bone]));
    const visibility = new Map<string, boolean>();
    const placed = display ? multiply(translation(display.translation), around(
      ir.format === 'java' ? [8, 8, 8] : [0, 8, 0], display.rotation, display.scale,
    )) : identity();
    function boneMatrix(id: string | null, stack = new Set<string>()): Matrix {
      if (id === null || stack.has(id)) return placed;
      const existing = matrices.get(id);
      if (existing) return existing;
      const bone = bones.get(id);
      if (!bone) return placed;
      stack.add(id);
      const parent = boneMatrix(bone.parent, stack);
      const result = multiply(parent, around(bone.pivot, bone.rotation));
      matrices.set(id, result);
      visibility.set(id, bone.visible !== false && !hidden.has(id) && (bone.parent === null || visibility.get(bone.parent) !== false));
      return result;
    }
    const results: Triangle[] = [];
    for (const cube of ir.cubes) {
      const parent = boneMatrix(cube.bone);
      if (cube.visible === false || hidden.has(cube.id) || (cube.bone !== null && visibility.get(cube.bone) === false)) continue;
      const axisIndex = ['x', 'y', 'z'].indexOf(cube.rotationAxis ?? '');
      const resize: ModelVec3 = [1, 1, 1];
      if (cube.rescale && axisIndex >= 0) {
        const amount = 1 / Math.max(0.001, Math.abs(Math.cos(radians(cube.rotation[axisIndex]))));
        resize.fill(amount);
        resize[axisIndex] = 1;
      }
      const matrix = multiply(parent, around(cube.pivot, cube.rotation, resize));
      const corners = Array.from({ length: 8 }, (_, index) => transform(matrix, [4, 2, 1].map((bit, axis) =>
        cube.origin[axis] + ((index & bit) ? cube.size[axis] + cube.inflate : -cube.inflate)) as ModelVec3));
      for (const face of faces) {
        const mapping = faceMapping(cube, face);
        if (!mapping) continue;
        const points = vertices[face].map(index => corners[index]);
        const uv = uvs(mapping, slotUvSize(ir, mapping.slot));
        const normal = unit(cross(subtract(points[2], points[0]), subtract(points[1], points[0])));
        const light = cube.emissive ? 1 : Math.min(1, 0.4 + 0.6 * lights.reduce((sum, direction) => sum + Math.max(0, dot(normal, direction)), 0));
        for (const [first, second, third] of [[0, 1, 2], [0, 2, 3]]) {
          results.push({ cube, face, slot: mapping.slot, light,
            points: [points[first], points[second], points[third]], uv: [uv[first], uv[second], uv[third]] });
        }
      }
    }
    return results;
  }

  export const axes: Record<ModelFace, ModelVec3> = {
    north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0], up: [0, 1, 0], down: [0, -1, 0],
  };

  export function facingSheet(triangle: Triangle, direction: ModelVec3): boolean {
    const { cube, face, points } = triangle;
    const opposite = faces[faces.indexOf(face) ^ 1];
    if (!cube.size.some((size, axis) => size + 2 * cube.inflate === 0 && axes[face][axis] !== 0)
      || !faceMapping(cube, opposite)) return true;
    const normal = cross(subtract(points[2], points[0]), subtract(points[1], points[0]));
    return dot(normal, direction) < 0;
  }

  export function cameraFrame(camera: ModelCamera, width: number, height: number, displayTarget: ModelVec3 = [8, 8, 8]) {
    let target: ModelVec3;
    let eye: ModelVec3;
    let span: number;
    if (camera.kind === 'ortho') {
      target = camera.target;
      eye = add(target, scale(axes[camera.axis], 2048));
      span = camera.span * 2;
    } else if (camera.kind === 'free') {
      target = camera.target;
      const yaw = radians(camera.yaw);
      const limit = Math.PI / 2 - 0.001;
      const pitch = Math.max(-limit, Math.min(limit, radians(camera.pitch)));
      eye = add(target, scale([Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)], camera.distance));
      span = camera.projection === 'orthographic' ? 2 * camera.distance * Math.tan(radians(22.5)) : 0;
    } else {
      target = displayTarget;
      eye = add(target, [0, 0, 2048]);
      span = 24 / camera.zoom;
    }
    const forward = unit(subtract(target, eye));
    const reference: ModelVec3 = Math.abs(forward[1]) > 0.999999 ? [0, 0, forward[1] > 0 ? 1 : -1] : [0, 1, 0];
    const right = unit(cross(forward, reference));
    const up = cross(right, forward);
    const focal = height / (2 * Math.tan(radians(22.5)));
    const perspective = camera.kind === 'free' && camera.projection !== 'orthographic';
    const pixels = perspective ? focal : height / span;
    const near = perspective ? 0.05 : -30000;
    const far = 30000;
    const depthOf = (point: ModelVec3) => dot(subtract(point, eye), forward);
    return {
      eye, forward, perspective, near, far, depthOf,
      clip(point: ModelVec3): [number, number, number, number] {
        const delta = subtract(point, eye);
        const depth = dot(delta, forward);
        const weight = perspective ? depth : 1;
        const clipZ = perspective ? ((far + near) * depth - 2 * far * near) / (far - near)
          : (2 * depth - far - near) / (far - near);
        return [2 * dot(delta, right) * pixels / width, 2 * dot(delta, up) * pixels / height, clipZ, weight];
      },
      project(point: ModelVec3): ModelVec3 | null {
        const delta = subtract(point, eye);
        const depth = dot(delta, forward);
        if (perspective && depth <= 0) return null;
        const factor = perspective ? pixels / depth : pixels;
        return [width / 2 + dot(delta, right) * factor, height / 2 - dot(delta, up) * factor, depth];
      },
      ray(column: number, row: number): Ray {
        const adjustment = add(scale(right, (column - width / 2) / pixels), scale(up, (height / 2 - row) / pixels));
        const origin = perspective ? eye : add(eye, adjustment);
        const direction = perspective ? unit(add(forward, adjustment)) : forward;
        const depthPerDistance = dot(direction, forward);
        const originDepth = depthOf(origin);
        return { origin, direction, nearDistance: (near - originDepth) / depthPerDistance,
          farDistance: (far - originDepth) / depthPerDistance };
      },
    };
  }

  function intersect(origin: ModelVec3, direction: ModelVec3, triangle: Triangle) {
    const [first, second, third] = triangle.points;
    const edge = subtract(second, first);
    const other = subtract(third, first);
    const perpendicular = cross(direction, other);
    const determinant = dot(edge, perpendicular);
    if (Math.abs(determinant) < 1e-10) return null;
    const offset = subtract(origin, first);
    const weightB = dot(offset, perpendicular) / determinant;
    if (weightB < -1e-8 || weightB > 1 + 1e-8) return null;
    const rotated = cross(offset, edge);
    const weightC = dot(direction, rotated) / determinant;
    if (weightC < -1e-8 || weightB + weightC > 1 + 1e-8) return null;
    const distance = dot(other, rotated) / determinant;
    return { distance, weights: [1 - weightB - weightC, weightB, weightC] };
  }

  export function pick(ir: ModelIR, triangles: readonly Triangle[], ray: Ray,
    surface: (slot: string) => ModelTextureSurface | null, allowTransparent = false, ignoreTransparent = true,
    slot?: string, cubeIds?: readonly string[]): ModelRayHit | null {
    let nearest = Infinity;
    let drawOrder = 0;
    let hit: ModelRayHit | null = null;
    for (const triangle of triangles) {
      if ((slot && slot !== triangle.slot) || (cubeIds && !cubeIds.includes(triangle.cube.id)) ||
          !facingSheet(triangle, ray.direction)) continue;
      const result = intersect(ray.origin, ray.direction, triangle);
      const order = triangle.cube.drawOrder ?? 0;
      if (!result || (ray.nearDistance === undefined ? result.distance <= 0.01 : result.distance < ray.nearDistance)
        || result.distance > (ray.farDistance ?? Infinity) || result.distance > nearest + 1e-7 ||
        (Math.abs(result.distance - nearest) <= 1e-7 && order <= drawOrder)) continue;
      const [u, v] = [0, 1].map(axis => triangle.uv.reduce((sum, point, index) => sum + point[axis] * result.weights[index], 0));
      const texture = surface(triangle.slot);
      const uvSize = slotUvSize(ir, triangle.slot);
      const [width, height] = texture ? [texture.width, texture.height] : uvSize;
      const rect = faceMapping(triangle.cube, triangle.face)?.uv;
      const pixel = (coordinate: number, size: number, axis: number) => {
        const limits = rect ? [rect[axis], rect[axis + 2]].map(value => value * size / uvSize[axis]) : [0, size];
        const min = Math.floor(Math.min(...limits));
        const max = Math.max(min, Math.ceil(Math.max(...limits)) - 1);
        return Math.max(0, Math.min(size - 1, Math.max(min, Math.min(max, Math.floor(coordinate * size)))));
      };
      const pixelX = pixel(u, width, 0);
      const pixelY = pixel(v, height, 1);
      const extrusionSide = triangle.cube.generatedExtrusion && triangle.face !== 'north' && triangle.face !== 'south';
      if (((ignoreTransparent && !allowTransparent) || extrusionSide) && texture && !texture.data[(pixelY * width + pixelX) * 4 + 3]) continue;
      nearest = result.distance;
      drawOrder = order;
      hit = { modelId: ir.id, cubeId: triangle.cube.id, boneId: triangle.cube.bone, face: triangle.face, slot: triangle.slot,
        instanceId: triangle.cube.overlayInstanceId,
        u, v, pixelX, pixelY, worldPoint: add(ray.origin, scale(ray.direction, nearest)) };
    }
    return hit;
  }
}

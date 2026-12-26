import { BufferAttribute, BufferGeometry } from "three";

/**
 * Build a merged triangle mesh for all cell interiors from a Rust-side subdivided terrain payload.
 *
 * Each emitted vertex carries an `aCellIndex` attribute so the fragment shader can look up per-cell metadata in {@link CellMetaTexture}. It also carries `aCellNormal` (the cell's outward unit normal) so the vertex shader can displace falling void cells along the local outward direction — which is the face normal for polyhedra and the surface normal for spheroids — instead of along world Y.
 *
 * When `insetDistance > 0`, every vertex is pulled toward its cell's 3D centroid in the *tangent plane* perpendicular to the cell normal, producing uniform-width gaps between adjacent cells regardless of the cell's orientation on the surface. The component of the offset along the normal is left untouched so terrain elevation isn't squashed.
 */
export function buildTerrainLayer(
  payload:
    | { positions: number[]; normals: number[]; cellIndices: number[]; heights: number[] }
    | undefined,
  cellNormalsByIndex: Float32Array | undefined,
  cellVertices: number[][][],
  flat: boolean,
  insetDistance = 0,
): BufferGeometry {
  const geometry = new BufferGeometry();
  if (!payload || payload.positions.length === 0) {
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(0), 3));
    geometry.setAttribute("aNormal", new BufferAttribute(new Float32Array(0), 3));
    geometry.setAttribute("aCellNormal", new BufferAttribute(new Float32Array(0), 3));
    geometry.setAttribute("aCellIndex", new BufferAttribute(new Float32Array(0), 1));
    geometry.setAttribute("aHeight", new BufferAttribute(new Float32Array(0), 1));
    geometry.setAttribute("aEdgeDistance", new BufferAttribute(new Float32Array(0), 1));
    return geometry;
  }

  const positions = new Float32Array(payload.positions);
  const cellIndices = payload.cellIndices;
  const vertexCount = cellIndices.length;

  // Measure against the original cell perimeter, not the terrain triangle
  // edges. Undo radial elevation before measuring so outlines follow hills
  // without outlining the interior tessellation.
  const edgeDistances = new Float32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const radius = Math.hypot(x, y, z);
    const factor = radius > 0 ? 1 - payload.heights[i] / radius : 1;
    const p = flat ? [x, y - payload.heights[i], z] : [x * factor, y * factor, z * factor];
    const polygon = cellVertices[cellIndices[i]];
    let nearest = Infinity;
    for (let j = 0; j < polygon.length; j++) {
      const a = polygon[j];
      const b = polygon[(j + 1) % polygon.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const lengthSquared = dx * dx + dy * dy + dz * dz;
      const t =
        lengthSquared > 0
          ? Math.max(
              0,
              Math.min(
                1,
                ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy + (p[2] - a[2]) * dz) / lengthSquared,
              ),
            )
          : 0;
      nearest = Math.min(
        nearest,
        Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy, p[2] - a[2] - t * dz),
      );
    }
    edgeDistances[i] = nearest;
  }
  geometry.setAttribute("aEdgeDistance", new BufferAttribute(edgeDistances, 1));

  // Compute per-cell 3D centroid from terrain vertices (after de-displacement
  // we'd be on the un-noised surface, but for inset purposes the displaced
  // centroid works fine — the lateral move is tiny relative to elevation).
  let maxCell = 0;
  for (let i = 0; i < vertexCount; i++) {
    if (cellIndices[i] > maxCell) maxCell = cellIndices[i];
  }
  const cellCount = maxCell + 1;
  const sumX = new Float64Array(cellCount);
  const sumY = new Float64Array(cellCount);
  const sumZ = new Float64Array(cellCount);
  const count = new Uint32Array(cellCount);
  for (let i = 0; i < vertexCount; i++) {
    const c = cellIndices[i];
    sumX[c] += positions[i * 3 + 0];
    sumY[c] += positions[i * 3 + 1];
    sumZ[c] += positions[i * 3 + 2];
    count[c]++;
  }
  const cx = new Float32Array(cellCount);
  const cy = new Float32Array(cellCount);
  const cz = new Float32Array(cellCount);
  for (let c = 0; c < cellCount; c++) {
    if (count[c] > 0) {
      cx[c] = sumX[c] / count[c];
      cy[c] = sumY[c] / count[c];
      cz[c] = sumZ[c] / count[c];
    }
  }

  // Per-vertex cell normal lookup.
  const cellNormalAttr = new Float32Array(vertexCount * 3);
  if (cellNormalsByIndex && cellNormalsByIndex.length >= cellCount * 3) {
    for (let i = 0; i < vertexCount; i++) {
      const c = cellIndices[i];
      cellNormalAttr[i * 3 + 0] = cellNormalsByIndex[c * 3 + 0];
      cellNormalAttr[i * 3 + 1] = cellNormalsByIndex[c * 3 + 1];
      cellNormalAttr[i * 3 + 2] = cellNormalsByIndex[c * 3 + 2];
    }
  } else {
    // Fallback: derive cell normals from the average of per-vertex normals.
    const nSum = new Float32Array(cellCount * 3);
    for (let i = 0; i < vertexCount; i++) {
      const c = cellIndices[i];
      nSum[c * 3 + 0] += payload.normals[i * 3 + 0];
      nSum[c * 3 + 1] += payload.normals[i * 3 + 1];
      nSum[c * 3 + 2] += payload.normals[i * 3 + 2];
    }
    for (let c = 0; c < cellCount; c++) {
      const nx = nSum[c * 3 + 0];
      const ny = nSum[c * 3 + 1];
      const nz = nSum[c * 3 + 2];
      const len = Math.hypot(nx, ny, nz) || 1;
      nSum[c * 3 + 0] = nx / len;
      nSum[c * 3 + 1] = ny / len;
      nSum[c * 3 + 2] = nz / len;
    }
    for (let i = 0; i < vertexCount; i++) {
      const c = cellIndices[i];
      cellNormalAttr[i * 3 + 0] = nSum[c * 3 + 0];
      cellNormalAttr[i * 3 + 1] = nSum[c * 3 + 1];
      cellNormalAttr[i * 3 + 2] = nSum[c * 3 + 2];
    }
  }

  if (insetDistance > 0) {
    for (let i = 0; i < vertexCount; i++) {
      const c = cellIndices[i];
      const dx = positions[i * 3 + 0] - cx[c];
      const dy = positions[i * 3 + 1] - cy[c];
      const dz = positions[i * 3 + 2] - cz[c];
      const nx = cellNormalAttr[i * 3 + 0];
      const ny = cellNormalAttr[i * 3 + 1];
      const nz = cellNormalAttr[i * 3 + 2];
      const along = dx * nx + dy * ny + dz * nz;
      const tx = dx - along * nx;
      const ty = dy - along * ny;
      const tz = dz - along * nz;
      const tlen = Math.hypot(tx, ty, tz);
      if (tlen < 1e-6) continue;
      const move = Math.min(insetDistance, tlen);
      const k = move / tlen;
      positions[i * 3 + 0] -= tx * k;
      positions[i * 3 + 1] -= ty * k;
      positions[i * 3 + 2] -= tz * k;
    }
  }

  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aNormal", new BufferAttribute(new Float32Array(payload.normals), 3));
  geometry.setAttribute("aCellNormal", new BufferAttribute(cellNormalAttr, 3));
  geometry.setAttribute(
    "aCellIndex",
    new BufferAttribute(new Float32Array(payload.cellIndices), 1),
  );
  geometry.setAttribute("aHeight", new BufferAttribute(new Float32Array(payload.heights), 1));
  return geometry;
}

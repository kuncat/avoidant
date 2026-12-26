attribute float aCellIndex;
attribute vec3 aCellNormal;
attribute float aHeight;
attribute float aEdgeDistance;
attribute vec3 aNormal;

// One texel a cell, in rows of uCellGrid.x: explored amount and fall progress. The lower half
// repeats the layout with the owner's color, and the owner's slot plus one.
uniform sampler2D uCells;
// Cells in a row, and rows in each half.
uniform vec2 uCellGrid;
uniform vec3 uLight;
uniform float uElevationMin;
uniform float uElevationMax;
uniform int uPulseCount;
// Where each reveal began, and how far its ring has spread.
uniform vec4 uPulses[MAX_PULSES];
uniform float uPulseStrength[MAX_PULSES];

varying vec3 vColor;
varying float vEdge;
varying float vOwner;

void main() {
  float row = floor(aCellIndex / uCellGrid.x);
  float u = (aCellIndex - row * uCellGrid.x + 0.5) / uCellGrid.x;
  float v = (row + 0.5) / (2.0 * uCellGrid.y);
  vec4 state = texture2D(uCells, vec2(u, v));
  float fall = state.g;
  if (fall >= 0.999) {
    // A cell that has fallen away is not drawn at all.
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec4 ownership = texture2D(uCells, vec2(u, v + 0.5));
  float owner = floor(ownership.a * 255.0 + 0.5);
  vec3 displaced = position - aCellNormal * (fall * VOID_FALL_DISTANCE);

  float elevation = clamp(
    (aHeight - uElevationMin) / max(uElevationMax - uElevationMin, 0.0001),
    0.0,
    1.0
  );
  vec3 low = mix(vec3(0.2588, 0.2588, 0.2784), vec3(0.43, 0.5, 0.59), state.r);
  vec3 high = mix(vec3(0.4431, 0.451, 0.4706), vec3(0.75, 0.79, 0.84), state.r);
  vec3 color = mix(low, high, elevation);
  if (owner > 0.5) color = mix(color, ownership.rgb, 0.7);

  // Hills stand out by their slope, and the whole shape by a light from over the camera.
  vec3 normal = normalize(aNormal);
  float relief = clamp(dot(normal, aCellNormal), 0.0, 1.0);
  float lit = clamp(dot(normal, uLight), 0.0, 1.0);
  color *= 0.95 * mix(0.82, 1.0, relief) * mix(0.62, 1.0, lit);

  float ring = 0.0;
  for (int i = 0; i < MAX_PULSES; i++) {
    if (i >= uPulseCount) break;
    float d = abs(distance(displaced, uPulses[i].xyz) - uPulses[i].w);
    ring = max(ring, (1.0 - smoothstep(1.2, 2.0, d)) * uPulseStrength[i]);
  }
  color = mix(color, vec3(1.0, 0.42, 0.38), ring * 0.85);

  vColor = color * (1.0 - fall);
  vEdge = aEdgeDistance;
  vOwner = owner;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}

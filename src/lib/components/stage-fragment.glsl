uniform sampler2D uPatterns;
// Half the width of a cell's outline and the width of its soft edge, in world units.
uniform float uBorder;
uniform float uSoft;

varying vec3 vColor;
varying float vEdge;
varying float vOwner;

void main() {
  // Everything but the outline and the territory pattern is worked out per vertex.
  vec2 tile = fract(gl_FragCoord.xy / PATTERN_TILE);
  float pattern = texture2D(uPatterns, vec2((vOwner + tile.x) / PATTERN_TILES, tile.y)).r;
  vec3 color = vColor * (1.0 - 0.36 * pattern);
  float border = 1.0 - smoothstep(uBorder, uBorder + uSoft, vEdge);
  gl_FragColor = vec4(mix(color, vec3(0.1, 0.13, 0.18), border * 0.9), 1.0);
}

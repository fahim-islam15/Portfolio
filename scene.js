/* =====================================================================
   Photoreal scroll-driven silicon zoom (three.js)
   wafer in chuck  →  die  →  CPU block  →  standard cells  →  3D FinFET +
   copper interconnect stack that lifts out of the chip.
   World units: millimetres. The target cell sits at the world origin so
   float precision holds all the way down to nanometres.
   ===================================================================== */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import {
  getTextures, rng, DIE_MM, PITCH_MM, WAFER_R, BLOCKS, BLOCK_W, BLOCK_H, CELL_MM, STACK_BUV,
} from './textures.js?v=63';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const canvas = document.getElementById('chip');
const hero = document.getElementById('hero');
const loader = document.getElementById('loader');

// phones / tablets get a lighter render path: lower resolution, no MSAA, no shadows, no depth of field
const small = Math.min(innerWidth, innerHeight) < 700;
const lite = small || matchMedia('(pointer: coarse)').matches;
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: !lite, powerPreference: 'high-performance' });
} catch (e) {
  if (loader) loader.textContent = 'WebGL is not available in this browser.';
  throw e;
}
let dpr = Math.min(devicePixelRatio || 1, lite ? 1.25 : 1.75);
renderer.setPixelRatio(dpr);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.92;
renderer.shadowMap.enabled = !lite;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#0e141d');
scene.fog = new THREE.Fog('#0e141d', 1300, 3000);
const BASE_FOV = 35;
let PORTRAIT_FOV = BASE_FOV;     // widened view for tall phone screens (set in resize)
const camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 1, 10000);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.42;

/* ---- high-contrast studio reflections for chrome (dark room + softboxes) ---- */
const studioEnv = (() => {
  const es = new THREE.Scene();
  es.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), new THREE.MeshBasicMaterial({ color: '#05070a', side: THREE.BackSide })));
  const panel = (w, h, x, y, z, k, tint = '#ffffff') => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(k), side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.lookAt(0, 0, 0); es.add(m);
  };
  panel(46, 8, 0, 30, -10, 10);          // long overhead strip
  panel(30, 14, 0, 18, 30, 3.2, '#eef3ff');  // broad front fill
  panel(14, 34, 34, 10, 20, 4);
  panel(8, 30, -32, 8, 8, 6);            // tall side softbox
  panel(8, 30, 30, 6, -14, 5, '#dfe8ff');
  panel(26, 10, 10, 14, 34, 4, '#fff1e0');
  panel(60, 4, 0, -6, -38, 1.6, '#9fb2d6');  // floor bounce
  const tex = pmrem.fromScene(es, 0.02).texture;
  return tex;
})();

// let the loader paint before the heavy texture work
await new Promise((res) => setTimeout(res, 50));
const t0 = performance.now();
const T = getTextures({ low: small || renderer.capabilities.maxTextureSize < 4096 });
document.documentElement.dataset.texMs = Math.round(performance.now() - t0);

const maxAniso = renderer.capabilities.getMaxAnisotropy();
function tex(c, srgb, repeat = false) {
  const t = new THREE.CanvasTexture(c);
  t.flipY = false;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = maxAniso;
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/* ------------------------------------------------------------------
   Placement: target point (inside CPU0 logic) at world origin
   ------------------------------------------------------------------ */
const CPU = BLOCKS.CPU0;
const tu = CPU[0] + STACK_BUV[0] * (CPU[2] - CPU[0]);
const tv = CPU[1] + STACK_BUV[1] * (CPU[3] - CPU[1]);
const Dc = new THREE.Vector2(-(tu - 0.5) * DIE_MM, -(tv - 0.5) * DIE_MM);       // target die centre (x,z)
const Wc = new THREE.Vector2(Dc.x - PITCH_MM, Dc.y + 2 * PITCH_MM);               // wafer centre (x,z)
const Bc = new THREE.Vector2(Dc.x + ((CPU[0] + CPU[2]) / 2 - 0.5) * DIE_MM, Dc.y + ((CPU[1] + CPU[3]) / 2 - 0.5) * DIE_MM);

/* ------------------------------------------------------------------
   Wafer shader: die-shot textures with continuous LOD, thin-film
   interference, diffraction grating rainbow, soft-box reflections.
   ------------------------------------------------------------------ */
function softbox(dir, size, roll = 0) {
  const c = new THREE.Vector3(...dir).normalize();
  const ax = new THREE.Vector3(0, 1, 0).cross(c).normalize();
  ax.applyAxisAngle(c, roll);
  const ay = new THREE.Vector3().crossVectors(c, ax).normalize();
  return { c, ax, ay, s: new THREE.Vector2(...size) };
}
const SB1 = softbox([-0.36, 0.72, -0.98], [0.85, 0.045], 0.12);
const SB2 = softbox([-0.2, 1.0, 0.1], [0.6, 0.035], -0.5);

const waferMat = new THREE.ShaderMaterial({
  uniforms: {
    tDie: { value: tex(T.die, true) },
    tParam: { value: tex(T.param, false) },
    tBlock: { value: tex(T.block, true) },
    tMask: { value: tex(T.mask, false) },
    tTint: { value: tex(T.tint, true) },
    uStackB: { value: new THREE.Vector2(STACK_BUV[0], STACK_BUV[1]) },
    uDim: { value: 0 }, uPit: { value: 0 }, uDifK: { value: 1 }, uSink: { value: 0 }, uSinkR: { value: 0.4 },
    uFogC: { value: new THREE.Color('#0e141d') }, uFogN: { value: 1000 }, uFogF: { value: 4000 },
    tCell: { value: tex(T.tile, true, true) },
    uWc: { value: Wc }, uDc: { value: Dc },
    uR: { value: WAFER_R }, uP: { value: PITCH_MM }, uD: { value: DIE_MM },
    uBlock: { value: new THREE.Vector4(...CPU) },
    uCellMM: { value: CELL_MM },
    uDieTex: { value: T.die.width },
    uBlockTex: { value: new THREE.Vector2(BLOCK_W, BLOCK_H) },
    uHover: { value: new THREE.Vector2(-999, -999) }, uHoverOn: { value: 0 },
    uL1: { value: new THREE.Vector3(-0.3, 0.8, -0.5).normalize() },
    uL2: { value: new THREE.Vector3(0.6, 0.55, 0.25).normalize() },
    uSB1: { value: SB1.c }, uSB1x: { value: SB1.ax }, uSB1y: { value: SB1.ay }, uSB1s: { value: SB1.s },
    uSB2: { value: SB2.c }, uSB2x: { value: SB2.ax }, uSB2y: { value: SB2.ay }, uSB2s: { value: SB2.s },
  },
  vertexShader: /* glsl */`
    varying vec3 vW;
    void main(){
      vec4 w = modelMatrix * vec4(position, 1.0);
      vW = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */`
    precision highp float;
    uniform sampler2D tDie, tParam, tBlock, tMask, tCell, tTint;
    uniform vec2 uStackB;
    uniform float uDim; uniform float uPit; uniform float uDifK; uniform float uSink; uniform float uSinkR;
    uniform vec3 uFogC; uniform float uFogN, uFogF;
    uniform vec2 uWc, uDc;
    uniform float uR, uP, uD, uCellMM, uDieTex;
    uniform vec4 uBlock;
    uniform vec2 uBlockTex;
    uniform vec2 uHover; uniform float uHoverOn;
    uniform vec3 uL1, uL2;
    uniform vec3 uSB1, uSB1x, uSB1y; uniform vec2 uSB1s;
    uniform vec3 uSB2, uSB2x, uSB2y; uniform vec2 uSB2s;
    varying vec3 vW;

    float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    vec3 bump3y(vec3 x, vec3 yo){ vec3 y = 1.0 - x * x; return clamp(y - yo, 0.0, 1.0); }
    // Zucconi spectral approximation, w in nm
    vec3 spectral(float w){
      float x = clamp((w - 400.0) / 300.0, 0.0, 1.0);
      const vec3 c1 = vec3(3.54585104, 2.93225262, 2.41593945);
      const vec3 x1 = vec3(0.69549072, 0.49228336, 0.27699880);
      const vec3 y1 = vec3(0.02312639, 0.15225084, 0.52607955);
      const vec3 c2 = vec3(3.90307140, 3.21182957, 3.96587128);
      const vec3 x2 = vec3(0.11748627, 0.86755042, 0.66077860);
      const vec3 y2 = vec3(0.84897130, 0.88445281, 0.73949448);
      float win = smoothstep(380.0, 430.0, w) * (1.0 - smoothstep(660.0, 720.0, w));
      return (bump3y(c1 * (x - x1), y1) + bump3y(c2 * (x - x2), y2)) * win;
    }
    // diffraction grating: d * |(L+V)_t| = m * lambda
    vec3 grating(vec3 L, vec3 V, float d){
      float u = length((L + V).xz);
      vec3 c = vec3(0.0);
      c += spectral(d * u);
      c += spectral(d * u * 0.5) * 0.45;
      return c;
    }
    float softbox(vec3 R, vec3 c, vec3 ax, vec3 ay, vec2 s){
      float f = dot(R, c);
      if (f <= 0.0) return 0.0;
      vec3 q = R / f - c;
      return smoothstep(s.x, s.x * 0.45, abs(dot(q, ax))) * smoothstep(s.y, s.y * 0.25, abs(dot(q, ay)));
    }

    void main(){
      vec2 p = vW.xz;
      vec2 lp = p - uWc;
      float r = length(lp);
      if (r > uR) discard;
      if (uPit > 0.0 && max(abs(p.x), abs(p.y)) < uPit) discard;     // pit the stack lifts out of
      if (length(lp - vec2(0.0, uR)) < 1.8) discard;          // orientation notch

      vec3 V = normalize(cameraPosition - vW);
      vec3 Rf = reflect(-V, vec3(0.0, 1.0, 0.0));
      float cosI = clamp(V.y, 0.0, 1.0);
      float F = 0.33 + 0.67 * pow(1.0 - cosI, 5.0);

      // die grid
      vec2 g = (p - uDc) / uP + 0.5;
      vec2 cell = floor(g);
      vec2 f = g - cell;
      float m = (uP - uD) / (2.0 * uP);
      vec2 dgx = dFdx(g), dgy = dFdy(g);
      vec2 aa = abs(dgx) + abs(dgy);
      vec2 sc = smoothstep(m - aa, m + aa, f) * (1.0 - smoothstep(1.0 - m - aa, 1.0 - m + aa, f));
      float inDie = sc.x * sc.y;
      float k = 1.0 / (1.0 - 2.0 * m);
      vec2 duv = clamp((f - m) * k, 0.0, 1.0);
      vec2 gx = dgx * k, gy = dgy * k;

      vec3 albedo = textureGrad(tDie, duv, gx, gy).rgb;
      vec4 prm = textureGrad(tParam, duv, gx, gy);

      // continuous level-of-detail: die -> CPU block -> cell tile
      vec2 bsz = uBlock.zw - uBlock.xy;
      vec2 buv = (duv - uBlock.xy) / bsz;
      vec2 bgx = gx / bsz, bgy = gy / bsz;
      float toTile = uD / uCellMM;
      vec2 cRaw = buv * bsz * toTile;
      vec2 cgx = bgx * bsz * toTile, cgy = bgy * bsz * toTile;
      float dieTexels = max(length(gx), length(gy)) * uDieTex;
      float blockTexels = max(length(bgx * uBlockTex), length(bgy * uBlockTex));
      float inBlock = step(0.0, buv.x) * step(buv.x, 1.0) * step(0.0, buv.y) * step(buv.y, 1.0);
      float kB = (1.0 - smoothstep(0.5, 1.5, dieTexels)) * inBlock;
      if (kB > 0.001) {
        vec3 bc = textureGrad(tBlock, buv, bgx, bgy).rgb;
        float logic = textureGrad(tMask, buv, bgx, bgy).r;
        float kC = (1.0 - smoothstep(0.5, 1.5, blockTexels)) * smoothstep(0.4, 0.6, logic);
        if (kC > 0.001) bc = mix(bc, textureGrad(tCell, fract(cRaw), cgx, cgy).rgb * textureGrad(tTint, buv, bgx, bgy).rgb, kC);
        albedo = mix(albedo, bc, kB);
      }

      // top-metal power mesh over the CPU block (analytic => crisp at every zoom)
      vec2 bmm = (buv - uStackB) * bsz * uD;                 // mm from the stack site
      vec2 pg = abs(fract(bmm / 0.32 + 0.5) - 0.5) * 0.32;    // distance to nearest strap
      vec2 pw = vec2(0.009, 0.007);
      vec2 aw = (abs(dFdx(bmm)) + abs(dFdy(bmm))) * 0.75;
      vec2 strap = 1.0 - smoothstep(pw - aw, pw + aw, pg);
      float pmesh = max(strap.x, strap.y) * inBlock * (1.0 - step(0.5, 1.0 - textureGrad(tMask, buv, bgx, bgy).r) * 0.6);
      pmesh *= clamp(1.0 - (aw.x / 0.04), 0.0, 1.0) * 0.85 + 0.15 * clamp(1.0 - aw.x / 0.2, 0.0, 1.0);
      pmesh *= smoothstep(0.0004, 0.0025, aw.x);

      // optics
      float hv = hash12(cell);
      float th = mix(300.0, 470.0, prm.b) + (hv - 0.5) * 40.0 + r * 0.25;          // oxide thickness (nm)
      float sinT = sqrt(max(0.0, 1.0 - cosI * cosI)) / 1.46;
      float cosT = sqrt(1.0 - sinT * sinT);
      vec3 film = 0.55 + 0.45 * cos(12.566 * 1.46 * th * cosT / vec3(650.0, 540.0, 455.0));
      float dp = mix(1200.0, 3000.0, prm.b);
      vec3 dif = (grating(uL1, V, dp) * 0.95 + grating(uL2, V, dp * 1.13) * 0.55) * uDifK;
      float sb = softbox(Rf, uSB1, uSB1x, uSB1y, uSB1s) + softbox(Rf, uSB2, uSB2x, uSB2y, uSB2s) * 0.7;
      vec3 env = mix(vec3(0.05, 0.065, 0.09), vec3(0.30, 0.36, 0.47), smoothstep(0.2, 1.0, Rf.y));
      vec3 spec = env * 0.45 + vec3(0.92, 0.9, 1.0) * sb * 1.7;

      float lum = dot(albedo, vec3(0.3, 0.55, 0.15));
      vec3 dieCol = albedo * (0.55 + film * 0.75) + dif * (0.2 + prm.r) * (0.18 + lum * 0.9) + spec * F;
      dieCol = mix(dieCol, albedo * (env * 1.8 + sb * 3.2) + dif * 0.12, prm.g * 0.85);
      vec3 cu = vec3(0.86, 0.52, 0.32);
      dieCol = mix(dieCol, cu * (0.32 + env * 0.9 + sb * 2.6) + dif * 0.1, pmesh * 0.55);

      vec3 scribe = vec3(0.36, 0.38, 0.42) + spec * F * 1.4 + dif * 0.08;
      vec3 col = mix(scribe, dieCol, inDie);

      float ex = smoothstep(uR - 3.2, uR - 2.8, r);                              // edge exclusion
      vec3 bare = vec3(0.08, 0.09, 0.11) + spec * (F + 0.3) * 1.3 + dif * 0.08;
      col = mix(col, bare, ex);

      float hov = uHoverOn * (1.0 - step(0.5, abs(cell.x - uHover.x) + abs(cell.y - uHover.y))) * (1.0 - ex);
      col += hov * (vec3(0.3, 0.9, 1.0) * (1.0 - inDie) * 1.4 + vec3(0.05, 0.12, 0.14) * inDie);

      col = mix(col, vec3(0.022, 0.03, 0.055) + spec * 0.25, uSink * (1.0 - smoothstep(uSinkR * 0.7, uSinkR * 1.15, length(p))));
      col *= 1.0 - uDim * smoothstep(0.12, 0.3, length(p));
      col = mix(col, uFogC, smoothstep(uFogN, uFogF, length(cameraPosition - vW)));
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});

const waferGeo = new THREE.PlaneGeometry(2 * WAFER_R + 1, 2 * WAFER_R + 1, 96, 96);
waferGeo.rotateX(-Math.PI / 2);
const wafer = new THREE.Mesh(waferGeo, waferMat);
wafer.position.set(Wc.x, 0, Wc.y);
scene.add(wafer);

const edge = new THREE.Mesh(
  new THREE.CylinderGeometry(WAFER_R, WAFER_R, 0.775, 256, 1, true),
  new THREE.MeshStandardMaterial({ color: '#9aa3b2', metalness: 0.9, roughness: 0.22 }),
);
edge.position.set(Wc.x, -0.39, Wc.y);
scene.add(edge);

/* ------------------------------------------------------------------
   Tool: slate chuck plate, polished ring, bolts, machine
   ------------------------------------------------------------------ */
const tool = new THREE.Group();
tool.position.set(Wc.x, 0, Wc.y);
scene.add(tool);
const slate = new THREE.MeshStandardMaterial({ color: '#2a384c', metalness: 0.5, roughness: 0.42 });
const alu = new THREE.MeshStandardMaterial({ color: '#cfd4dc', metalness: 1, roughness: 0.26 });
const steel = new THREE.MeshStandardMaterial({ color: '#8d95a3', metalness: 1, roughness: 0.35 });
const dark = new THREE.MeshStandardMaterial({ color: '#0f141c', metalness: 0.2, roughness: 0.6 });
{
  const half = 232, rad = 30, s = new THREE.Shape();
  s.moveTo(-half + rad, -half); s.lineTo(half - rad, -half); s.quadraticCurveTo(half, -half, half, -half + rad);
  s.lineTo(half, half - rad); s.quadraticCurveTo(half, half, half - rad, half); s.lineTo(-half + rad, half);
  s.quadraticCurveTo(-half, half, -half, half - rad); s.lineTo(-half, -half + rad); s.quadraticCurveTo(-half, -half, -half + rad, -half);
  const hole = new THREE.Path(); hole.absarc(0, 0, WAFER_R + 9, 0, Math.PI * 2, true); s.holes.push(hole);
  const pg = new THREE.ExtrudeGeometry(s, { depth: 16, bevelEnabled: true, bevelThickness: 1.6, bevelSize: 1.6, bevelSegments: 4, curveSegments: 160 });
  pg.rotateX(-Math.PI / 2);
  const plate = new THREE.Mesh(pg, slate); plate.position.y = 1.4 - 17.6; tool.add(plate);

  const ring = new THREE.Mesh(new THREE.LatheGeometry([
    new THREE.Vector2(WAFER_R + 4, -8), new THREE.Vector2(WAFER_R + 4, 1.9), new THREE.Vector2(WAFER_R + 5.2, 2.6),
    new THREE.Vector2(WAFER_R + 15, 2.6), new THREE.Vector2(WAFER_R + 16.5, 1.5),
  ], 220), alu);
  tool.add(ring);

  const chuck = new THREE.Mesh(new THREE.CylinderGeometry(WAFER_R + 4, WAFER_R + 4, 8, 200), dark);
  chuck.position.y = -4.8; tool.add(chuck);

  const hex = new THREE.CylinderGeometry(1, 1, 1, 6);
  const bolt = (x, z, r, h, y) => {
    const b = new THREE.Mesh(hex, steel); b.scale.set(r, h, r); b.position.set(x, y + h / 2, z); tool.add(b);
    const sk = new THREE.Mesh(hex, dark); sk.scale.set(r * 0.45, 0.2, r * 0.45); sk.position.set(x, y + h + 0.01, z); tool.add(sk);
  };
  const cc = half - 24;
  [[-cc, -cc], [cc, -cc], [-cc, cc], [cc, cc]].forEach(([x, z]) => bolt(x, z, 6, 3, 1.4));
  for (let i = 0; i < 18; i++) { const a = (i / 18) * Math.PI * 2 + 0.17; bolt(Math.cos(a) * (WAFER_R + 10), Math.sin(a) * (WAFER_R + 10), 2.1, 1.3, 2.6); }

  const ped = new THREE.Mesh(new THREE.BoxGeometry(420, 40, 420), new THREE.MeshStandardMaterial({ color: '#2b3646', metalness: 0.4, roughness: 0.5 }));
  ped.position.y = -36; tool.add(ped);
  const table = new THREE.Mesh(new THREE.PlaneGeometry(7000, 7000), new THREE.MeshStandardMaterial({ color: '#253041', metalness: 0.3, roughness: 0.62 }));
  table.rotation.x = -Math.PI / 2; table.position.y = -56; tool.add(table);

}

/* ------------------------------------------------------------------
   3D FinFET + copper interconnect stack (built in µm, scaled to mm)
   ------------------------------------------------------------------ */
function buildStack() {
  const root = new THREE.Group(); root.scale.setScalar(0.001);
  const inner = new THREE.Group(); root.add(inner);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const r = rng(77);
  const M = (o) => new THREE.MeshStandardMaterial(o);
  const mat = {
    si: M({ color: '#3a4150', metalness: 0.3, roughness: 0.5 }),
    fin: M({ color: '#9aa3b8', metalness: 0.6, roughness: 0.3 }),
    gate: M({ color: '#b43a50', metalness: 0.55, roughness: 0.36 }),
    w: M({ color: '#d6dae1', metalness: 1, roughness: 0.2 }),
    cu: M({ color: '#e39462', metalness: 1, roughness: 0.22 }),
    cu2: M({ color: '#d98650', metalness: 1, roughness: 0.27 }),
    ox: new THREE.MeshPhysicalMaterial({ color: '#b5cbff', metalness: 0, roughness: 0.06, transparent: true, opacity: 0.08, depthWrite: false }),
  };
  const layers = [];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pv = new THREE.Vector3(), sv = new THREE.Vector3();
  function add(level, items, material, shadow = true) {
    const im = new THREE.InstancedMesh(box, material, items.length);
    items.forEach((b, i) => { pv.set(b[0], b[1], b[2]); sv.set(b[3], b[4], b[5]); m4.compose(pv, q, sv); im.setMatrixAt(i, m4); });
    im.castShadow = shadow; im.receiveShadow = true;
    let L = layers[level];
    if (!L) { L = new THREE.Group(); L.userData.level = level; layers[level] = L; inner.add(L); }
    L.add(im);
  }
  const HALF = 12;
  add(0, [[0, -0.55, 0, 24, 1.2, 24]], mat.si);
  const fins = [], finZ = [];
  for (let z = -10.8, k = 0; z <= 10.8; z += 0.48, k++) { if (k % 6 === 5) continue; finZ.push(z); fins.push([0, 0.2, z, 22, 0.4, 0.12]); }
  add(0, fins, mat.fin);
  const gates = [], gateX = [];
  for (let x = -10.35; x <= 10.4; x += 0.9) { gateX.push(x); gates.push([x, 0.32, 0, 0.16, 0.64, 21.5]); }
  add(1, gates, mat.gate);
  const ct = [];
  for (let i = 0; i < 240; i++) ct.push([gateX[Math.floor(r() * (gateX.length - 1))] + 0.45, 0.82, finZ[Math.floor(r() * finZ.length)], 0.14, 0.5, 0.14]);
  add(2, ct, mat.w);

  function metal(level, dir, pitch, width, thick, y, material, minL, maxL) {
    const out = [];
    for (let t = -HALF + pitch / 2; t < HALF; t += pitch) {
      let s = -HALF + 0.3;
      while (s < HALF - 0.5) {
        const L = Math.min(minL + r() * (maxL - minL), HALF - 0.3 - s);
        if (L > 0.4 && r() < 0.85) {
          const c = s + L / 2;
          out.push(dir === 'x' ? [c, y + thick / 2, t, L, thick, width] : [t, y + thick / 2, c, width, thick, L]);
        }
        s += L + 0.25 + r() * 1.2;
      }
    }
    add(level, out, material);
    return { out, dir };
  }
  function vias(level, seg, y, h, size, n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const b = seg.out[Math.floor(r() * seg.out.length)];
      const along = (r() - 0.5) * 0.8;
      out.push(seg.dir === 'x' ? [b[0] + along * b[3], y + h / 2, b[2], size, h, size] : [b[0], y + h / 2, b[2] + along * b[5], size, h, size]);
    }
    add(level, out, mat.w);
  }
  const m1 = metal(3, 'x', 0.6, 0.22, 0.35, 1.07, mat.cu, 1, 6);
  vias(4, m1, 1.42, 0.33, 0.2, 260);
  const m2 = metal(5, 'z', 0.8, 0.28, 0.45, 1.75, mat.cu, 1.5, 8);
  vias(6, m2, 2.2, 0.35, 0.26, 200);
  const m3 = metal(7, 'x', 1.4, 0.42, 0.6, 2.55, mat.cu2, 2, 10);
  vias(8, m3, 3.15, 0.4, 0.36, 110);
  metal(9, 'z', 2.6, 0.9, 0.9, 3.55, mat.cu2, 4, 22);
  // V4 + M5 power straps: continue the surrounding chip surface's top metals
  const v4 = [], m5 = [[0, 5.5, -4, 24, 1.1, 3], [0, 5.5, 4, 24, 1.1, 3]];
  for (let i = 0; i < 36; i++) v4.push([-10.7 + Math.floor(r() * 9) * 2.6, 4.7, (i % 2 ? 4 : -4) + (r() - 0.5) * 2.2, 0.5, 0.5, 0.5]);
  add(10, v4, mat.w);
  add(11, m5, mat.cu2);
  [[3, 1.05], [5, 1.73], [7, 2.53], [9, 3.53]].forEach(([lv, y]) => add(lv, [[0, y, 0, 24, 0.04, 24]], mat.ox, false));
  return { root, inner, layers, mat };
}
const stack = buildStack();
scene.add(stack.root);

/* ------------------------------------------------------------------
   The chip surface around the stack: glossy dielectric with
   iridescent passivation, copper M4/M5 top metal, vias, and a pit
   with a layered cross-section the stack lifts out of.
   ------------------------------------------------------------------ */
function crossSectionTexture() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 256;
  const x = c.getContext('2d'), r = rng(808), Hc = 256;
  const Y = (y) => ((3.55 - y) / 4.75) * Hc;
  x.fillStyle = '#1b2340'; x.fillRect(0, 0, 1024, Hc);
  x.fillStyle = '#3a4150'; x.fillRect(0, Y(0), 1024, Hc - Y(0));
  x.fillStyle = '#9aa3b8'; for (let i = 2; i < 1024; i += 11) x.fillRect(i, Y(0.4), 5, Y(0) - Y(0.4));
  x.fillStyle = '#b43a50'; for (let i = 6; i < 1024; i += 38) x.fillRect(i, Y(0.64), 13, Y(0.4) - Y(0.64));
  const row = (y0, y1, w, pitch, col) => { x.fillStyle = col; for (let i = (pitch - w) / 2; i < 1024; i += pitch) if (r() < 0.82) x.fillRect(i, Y(y1), w, Y(y0) - Y(y1)); };
  row(0.55, 1.05, 4, 38, '#d6dae1');
  row(1.07, 1.42, 10, 26, '#e39462');
  row(1.42, 1.75, 5, 52, '#d6dae1');
  row(1.75, 2.2, 13, 34, '#e39462');
  row(2.2, 2.55, 6, 68, '#d6dae1');
  row(2.55, 3.15, 20, 60, '#d98650');
  x.fillStyle = 'rgba(170,195,255,.28)'; [1.05, 1.73, 2.53, 3.53].forEach((y) => x.fillRect(0, Y(y), 1024, 2));
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso;
  return t;
}

function buildField(lite) {
  const root = new THREE.Group(); root.scale.setScalar(0.001);
  const inner = new THREE.Group(); root.add(inner);
  const r = rng(321), EXT = lite ? 220 : 400, HOLE = 12.2;
  const box = new THREE.BoxGeometry(1, 1, 1);
  const slabMat = new THREE.MeshPhysicalMaterial({
    color: '#161d33', roughness: 0.3, metalness: 0.15, clearcoat: 0.85, clearcoatRoughness: 0.16,
    iridescence: 0.6, iridescenceIOR: 1.45, iridescenceThicknessRange: [250, 700],
  });
  const yb = -1.2, yt = 3.55, h = yt - yb, yc = (yt + yb) / 2;
  {
    const shp = new THREE.Shape(); shp.absarc(0, 0, EXT, 0, Math.PI * 2, false);
    const hole = new THREE.Path(); hole.moveTo(-HOLE, -HOLE); hole.lineTo(-HOLE, HOLE); hole.lineTo(HOLE, HOLE); hole.lineTo(HOLE, -HOLE); hole.lineTo(-HOLE, -HOLE);
    shp.holes.push(hole);
    const g = new THREE.ExtrudeGeometry(shp, { depth: h, bevelEnabled: false, curveSegments: 96 });
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, slabMat); m.position.y = yb; m.receiveShadow = true; inner.add(m);
  }
  const wallMat = new THREE.MeshStandardMaterial({ map: crossSectionTexture(), roughness: 0.45, metalness: 0.25 });
  const wallGeo = new THREE.PlaneGeometry(2 * HOLE, h);
  [[0, -HOLE, 0], [0, HOLE, Math.PI], [-HOLE, 0, Math.PI / 2], [HOLE, 0, -Math.PI / 2]].forEach(([x, z, ry]) => {
    const m = new THREE.Mesh(wallGeo, wallMat); m.position.set(x, yc, z); m.rotation.y = ry; m.receiveShadow = true; inner.add(m);
  });

  const floor = new THREE.Mesh(box, stack.mat.si); floor.position.set(0, -1.6, 0); floor.scale.set(2 * HOLE, 0.8, 2 * HOLE); floor.receiveShadow = true; inner.add(floor);
  // copper interconnect city, matching the lifted copper stack
  const fieldCu = new THREE.MeshStandardMaterial({ color: '#e39462', metalness: 1, roughness: 0.2, envMap: studioEnv, envMapIntensity: 1.35 });
  const fieldCu2 = new THREE.MeshStandardMaterial({ color: '#cf8352', metalness: 1, roughness: 0.26, envMap: studioEnv, envMapIntensity: 1.25 });
  const m4 = [], v4 = [], m5 = [];
  const thin = (x, z) => r() < 1 - 0.55 * clamp((Math.hypot(x, z) - 120) / (EXT - 120), 0, 1);
  const seg4 = (x, z0, z1) => {
    m4.push([x, yt + 0.45, (z0 + z1) / 2, 0.9, 0.9, z1 - z0]);
    const n = Math.max(1, Math.floor((z1 - z0) / 5));
    for (let i = 0; i < n; i++) if (r() < 0.45) v4.push([x, yt + 1.15, z0 + ((i + 0.5) * (z1 - z0)) / n, 0.5, 0.5, 0.5]);
  };
  for (let x = -10.7 - Math.floor((EXT - 12) / 2.6) * 2.6; x < EXT - 1; x += 2.6) {
    const zr = Math.sqrt(Math.max(0, (EXT - 3) ** 2 - x * x));
    let z = -zr;
    while (z < zr - 1) {
      const L = Math.min(4 + r() * 26, zr - z);
      if (r() < 0.72 && L > 1) {
        const z0 = z, z1 = z + L;
        if (Math.abs(x) < HOLE + 0.5 && z1 > -HOLE - 0.4 && z0 < HOLE + 0.4) {
          if (Math.min(z1, -HOLE - 0.4) - z0 > 1) seg4(x, z0, Math.min(z1, -HOLE - 0.4));
          if (z1 - Math.max(z0, HOLE + 0.4) > 1) seg4(x, Math.max(z0, HOLE + 0.4), z1);
        } else if (thin(x, (z0 + z1) / 2)) seg4(x, z0, z1);
      }
      z += L + 0.8 + r() * 5;
    }
  }
  for (let z = Math.ceil((-EXT - 2) / 8) * 8 + 4; z < EXT - 2; z += 8) {
    const xr = Math.sqrt(Math.max(0, (EXT - 4) ** 2 - z * z));
    let x = -xr;
    while (x < xr - 2) {
      const L = Math.min(20 + r() * 70, xr - x);
      if (r() < 0.8 && L > 4) {
        const x0 = x, x1 = x + L;
        if (Math.abs(z) < HOLE + 1.6 && x1 > -HOLE - 0.4 && x0 < HOLE + 0.4) {
          if (Math.min(x1, -HOLE - 0.4) - x0 > 2) m5.push([(x0 + Math.min(x1, -HOLE - 0.4)) / 2, 5.5, z, Math.min(x1, -HOLE - 0.4) - x0, 1.1, 3]);
          if (x1 - Math.max(x0, HOLE + 0.4) > 2) m5.push([(Math.max(x0, HOLE + 0.4) + x1) / 2, 5.5, z, x1 - Math.max(x0, HOLE + 0.4), 1.1, 3]);
        } else if (thin(x, z)) m5.push([(x0 + x1) / 2, 5.5, z, L, 1.1, 3]);
      }
      x += L + 1 + r() * 6;
    }
  }
  const m4x = new THREE.Matrix4(), q = new THREE.Quaternion(), pv = new THREE.Vector3(), sv = new THREE.Vector3();
  const inst = (items, material) => {
    const im = new THREE.InstancedMesh(box, material, items.length);
    items.forEach((b, i) => { pv.set(b[0], b[1], b[2]); sv.set(b[3], b[4], b[5]); m4x.compose(pv, q, sv); im.setMatrixAt(i, m4x); });
    im.castShadow = true; im.receiveShadow = true; inner.add(im);
  };
  inst(m4, fieldCu); inst(v4, stack.mat.w); inst(m5, fieldCu2);
  return { root, inner, ext: EXT };
}
const field = buildField(small);
waferMat.uniforms.uSinkR.value = field.ext * 0.001;

/* ------------------------------------------------------------------
   E-BEAM INSPECTION (recreated from the reference animation):
   chrome e-beam column over the wafer, glowing beams, multibeam
   inspection frames, and a gray SEM world where a beam scans a
   nanoscale pattern and a red box locks onto a defect.
   ------------------------------------------------------------------ */
const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 28, 1, true).translate(0, 0.5, 0);
function beamMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: 0 } },
    vertexShader: /* glsl */`
      varying vec3 vN; varying vec3 vV; varying float vY;
      void main(){
        vY = position.y;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uOpacity;
      varying vec3 vN; varying vec3 vV; varying float vY;
      void main(){
        float f = abs(dot(normalize(vN), normalize(vV)));
        float core = pow(f, 2.2);
        vec3 c = mix(uColor, vec3(1.0), core * 0.7) * (0.35 + 1.9 * core);
        float a = (0.1 + core) * uOpacity * (1.0 - smoothstep(0.55, 1.0, vY));
        gl_FragColor = vec4(c * a, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}
const glowTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.18, 'rgba(235,220,255,.75)');
  g.addColorStop(0.5, 'rgba(180,140,255,.18)'); g.addColorStop(1, 'rgba(160,120,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
const glowSprite = (col) => new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: col, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));


/* ---- chrome e-beam column ---- */
function buildColumn() {
  const g = new THREE.Group(); g.position.set(Wc.x, 0, Wc.y);
  const chrome = new THREE.MeshStandardMaterial({ color: '#eef1f5', metalness: 1, roughness: 0.1, envMap: studioEnv, envMapIntensity: 1.6 });
  const satin = new THREE.MeshStandardMaterial({ color: '#d2d7de', metalness: 1, roughness: 0.28, envMap: studioEnv, envMapIntensity: 1.5 });
  const black = new THREE.MeshStandardMaterial({ color: '#07080b', metalness: 0.3, roughness: 0.55 });
  const C = (r1, r2, h, s = 64) => new THREE.CylinderGeometry(r1, r2, h, s);
  const put = (parent, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); parent.add(m); return m; };
  const r = rng(404);
  // lower drum that hovers just above the wafer
  const y0 = 20;
  put(g, C(103, 103, 4, 128), chrome, 0, y0 + 2, 0);
  put(g, C(97, 97, 32, 128), satin, 0, y0 + 20, 0);
  put(g, C(101, 101, 3, 128), chrome, 0, y0 + 37.5, 0);
  put(g, C(18, 4, 6, 48), black, 0, y0 - 1, 0);                          // beam aperture
  const hexG = C(1, 1, 1, 6), boltG = C(1, 1, 1, 16);
  for (let i = 0; i < 12; i++) {                                           // clamp brackets with bolts
    const a = (i / 12) * Math.PI * 2 + 0.12, br = new THREE.Group();
    br.position.set(Math.cos(a) * 99, y0 + 18, Math.sin(a) * 99); br.rotation.y = Math.PI / 2 - a; g.add(br);
    put(br, new THREE.BoxGeometry(15, 24, 7), chrome, 0, 0, 2.5);
    put(br, new THREE.BoxGeometry(18, 7, 9), satin, 0, -12, 4);
    [[-3.5, 6], [3.5, 6], [-3.5, -2], [3.5, -2]].forEach(([bx, by]) => { const b = put(br, boltG, black, bx, by, 6.2, Math.PI / 2); b.scale.set(1.6, 0.6, 1.6); });
  }
  // stacked vacuum column
  let y = y0 + 39;
  [[64, 26, satin], [68, 5, chrome], [55, 46, chrome], [60, 6, satin], [50, 54, chrome], [56, 6, chrome], [40, 46, satin], [44, 5, chrome], [30, 40, chrome]].forEach(([rad, h, m]) => {
    put(g, C(rad, rad, h, 96), m, 0, y + h / 2, 0); y += h;
  });
  // flanged ports sticking out of the column
  for (let k = 0; k < 9; k++) {
    const a = k * 0.72 + 0.4, py = y0 + 70 + (k % 4) * 30 + r() * 8, pr = 8 + (k % 3) * 4.5, len = 48 + (k % 2) * 26 + r() * 10;
    const port = new THREE.Group(); port.position.set(0, py, 0); port.rotation.y = Math.PI / 2 - a; port.rotation.x = (r() - 0.5) * 0.35; g.add(port);
    const z0 = 38;
    put(port, C(pr, pr, len, 48), chrome, 0, 0, z0 + len / 2, Math.PI / 2);
    put(port, C(pr * 1.75, pr * 1.75, 5, 48), satin, 0, 0, z0 + len, Math.PI / 2);
    const hole = new THREE.Mesh(new THREE.CircleGeometry(pr * 0.78, 40), black); hole.position.set(0, 0, z0 + len + 2.6); port.add(hole);
    for (let b = 0; b < 8; b++) { const t = (b / 8) * Math.PI * 2; const bo = put(port, hexG, chrome, Math.cos(t) * pr * 1.35, Math.sin(t) * pr * 1.35, z0 + len + 3, Math.PI / 2); bo.scale.set(1.3, 1.4, 1.3); }
    if (k % 3 === 0) put(port, new THREE.BoxGeometry(pr * 2.4, pr * 2.4, 14), satin, 0, 0, z0 + len * 0.45);   // valve body
  }
  // rods, gauges and cable posts around the column
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + 0.25, rr = 78 + (k % 2) * 8;
    put(g, C(2.6, 2.6, 70 + (k % 3) * 25, 20), chrome, Math.cos(a) * rr, y0 + 75, Math.sin(a) * rr);
    if (k % 2 === 0) put(g, new THREE.BoxGeometry(14, 20, 12), satin, Math.cos(a) * rr, y0 + 112, Math.sin(a) * rr, 0, -a);
  }
  return g;
}
const column = buildColumn();
scene.add(column);

const heroBeam = new THREE.Mesh(beamGeo, beamMaterial('#c7b2ff'));
heroBeam.position.set(Wc.x, 0, Wc.y); heroBeam.scale.set(1.6, 20, 1.6); heroBeam.renderOrder = 5;
scene.add(heroBeam);
const heroGlow = glowSprite('#dcd0ff'); heroGlow.position.set(Wc.x, 0.3, Wc.y); heroGlow.scale.set(22, 22, 1); scene.add(heroGlow);

/* ---- multibeam inspection frames over the wafer ---- */
function buildMultibeam() {
  const g = new THREE.Group(), r = rng(99), items = [];
  const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const cx = (Wc.x + Dc.x) / 2, cz = (Wc.y + Dc.y) / 2;
  let tries = 0;
  while (items.length < 54 && tries++ < 2000) {
    const x = cx + (r() - 0.5) * 230, z = cz + (r() - 0.55) * 170;
    if (Math.hypot(x - Wc.x, z - Wc.y) > WAFER_R - 14) continue;
    if (items.some((it) => Math.abs(it.x - x) < 11 && Math.abs(it.z - z) < 11)) continue;
    const red = items.length === 5, beam = items.length < 14 || red;
    const col = red ? '#ff3b52' : '#eef3ff';
    const s = red ? 9 : 6 + r() * 7;
    const frame = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    frame.scale.set(s, 2.2, s); frame.position.set(x, 1.1 + r() * 3, z); g.add(frame);
    const fill = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    fill.scale.set(s, 1, s); fill.position.set(x, frame.position.y - 1.05, z); g.add(fill);
    let b = null;
    if (beam) { b = new THREE.Mesh(beamGeo, beamMaterial(red ? '#ff4a5c' : '#f1e8ff')); b.scale.set(red ? 1.4 : 1.1, 520, red ? 1.4 : 1.1); b.position.set(x, frame.position.y, z); g.add(b); }
    items.push({ x, z, frame, fill, beam: b, red, t0: red ? 0.62 : r() * 0.7, baseY: frame.position.y });
  }
  return { g, items };
}
const multi = buildMultibeam();
scene.add(multi.g);

/* ---- 3D heat-map graph that the inspection beams "draw" in the air above the wafer ---- */
function buildGraph() {
  const W = 230, D = 150;
  const geo = new THREE.PlaneGeometry(W, D, 140, 92).rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uRise: { value: 0 }, uTime: { value: 0 } },
    vertexShader: /* glsl */`
      uniform float uRise, uTime;
      varying float vH; varying vec2 vUv; varying vec3 vN;
      float g(vec2 p, vec2 c, float s, float a){ vec2 d = p - c; return a * exp(-dot(d, d) / (s * s)); }
      float field(vec2 uv){
        float h = g(uv, vec2(0.30, 0.42), 0.17, 1.0) + g(uv, vec2(0.66, 0.58), 0.21, 0.8) + g(uv, vec2(0.52, 0.22), 0.12, -0.35)
                + g(uv, vec2(0.82, 0.30), 0.10, 0.55) + 0.12 * sin(uv.x * 11.0 + uTime * 0.6) * sin(uv.y * 9.0 - uTime * 0.4);
        return h;
      }
      void main(){
        vUv = uv;
        float h = field(uv);
        float e = 0.004;
        float hx = field(uv + vec2(e, 0.0)) - field(uv - vec2(e, 0.0));
        float hz = field(uv + vec2(0.0, e)) - field(uv - vec2(0.0, e));
        vN = normalize(vec3(-hx * 26.0, 2.0 * e * 230.0, hz * 26.0));
        vH = h;
        vec3 p = position + vec3(0.0, h * 26.0 * uRise, 0.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float uRise;
      varying float vH; varying vec2 vUv; varying vec3 vN;
      vec3 cmap(float t){            // blue → cyan → green → yellow, like a measurement heat map
        t = clamp(t, 0.0, 1.0);
        vec3 a = vec3(0.10, 0.20, 0.75), b = vec3(0.05, 0.70, 0.85), c = vec3(0.30, 0.85, 0.35), d = vec3(1.0, 0.92, 0.25);
        return t < 0.33 ? mix(a, b, t / 0.33) : t < 0.66 ? mix(b, c, (t - 0.33) / 0.33) : mix(c, d, (t - 0.66) / 0.34);
      }
      void main(){
        float t = (vH + 0.35) / 1.45;
        vec3 n = normalize(vN);
        float l = 0.55 + 0.45 * clamp(dot(n, normalize(vec3(-0.4, 0.8, 0.45))), 0.0, 1.0);
        vec3 col = cmap(t) * l * 1.2;
        vec2 gr = abs(fract(vUv * vec2(46.0, 30.0)) - 0.5);
        float grid = 1.0 - smoothstep(0.0, 0.06, min(gr.x, gr.y));
        col = mix(col, vec3(0.9, 0.97, 1.0), grid * 0.28);
        float edge = smoothstep(0.0, 0.06, vUv.x) * smoothstep(1.0, 0.94, vUv.x) * smoothstep(0.0, 0.08, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
        gl_FragColor = vec4(col, 0.93 * uRise * edge);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set((Wc.x + Dc.x) / 2, 42, (Wc.y + Dc.y) / 2 - 25);
  mesh.renderOrder = 8; mesh.visible = false;
  return { mesh, mat };
}
const graph = buildGraph();
scene.add(graph.mesh);

/* ---- SEM world: gray nanoscale pattern, scanning beam, defect ---- */
function buildSEM(lite) {
  const root = new THREE.Group(); root.scale.setScalar(0.001);
  const R = lite ? 70 : 110, G = 1.3, LW = 0.56, LH = 0.42, N = Math.floor((2 * R) / G);
  const gray = new THREE.MeshStandardMaterial({ color: '#a2a6ac', roughness: 0.78, metalness: 0.02 });
  const base = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), gray);
  base.rotation.x = -Math.PI / 2; base.position.y = 0.05; base.receiveShadow = true; root.add(base);

  const r = rng(2468), occ = new Uint8Array(N * N);
  const inb = (i, j) => i > 0 && j > 0 && i < N - 1 && j < N - 1;
  const isFree = (i, j) => inb(i, j) && !occ[j * N + i];
  const canStep = (i, j, pi, pj) => {
    if (!isFree(i, j)) return false;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ni = i + di, nj = j + dj; if ((ni !== pi || nj !== pj) && inb(ni, nj) && occ[nj * N + ni]) return false; }
    return true;
  };
  // keep a clear lane for the defect
  const defI = Math.floor(N / 2) + 4, defJ = Math.floor(N / 2);
  occ[defJ * N + defI] = 2; occ[defJ * N + defI + 1] = 2;
  const runs = [];
  for (let attempt = 0; attempt < N * N * 2.2; attempt++) {
    let ci = 1 + Math.floor(r() * (N - 2)), cj = 1 + Math.floor(r() * (N - 2));
    if (!canStep(ci, cj, -9, -9)) continue;
    occ[cj * N + ci] = 1;
    const path = [[ci, cj]];
    let dx = r() < 0.5 ? 1 : -1;
    const turns = 2 + Math.floor(r() * 4);
    for (let t = 0; t < turns; t++) {
      const len = 2 + Math.floor(r() * 7);
      for (let s = 0; s < len; s++) { const ni = ci + dx; if (!canStep(ni, cj, ci, cj)) break; ci = ni; occ[cj * N + ci] = 1; path.push([ci, cj]); }
      if (t === turns - 1) break;
      const dy = r() < 0.5 ? 1 : -1;
      let ok = true;
      for (let s = 0; s < 2; s++) { const nj = cj + dy; if (!canStep(ci, nj, ci, cj)) { ok = false; break; } cj = nj; occ[cj * N + ci] = 1; path.push([ci, cj]); }
      if (!ok) break;
      if (r() < 0.75) dx = -dx;
    }
    // merge collinear steps into straight runs
    if (path.length < 3) continue;
    let a0 = 0;
    for (let k = 2; k < path.length; k++) {
      const d1x = path[k - 1][0] - path[k - 2][0], d1y = path[k - 1][1] - path[k - 2][1];
      const d2x = path[k][0] - path[k - 1][0], d2y = path[k][1] - path[k - 1][1];
      if (d1x !== d2x || d1y !== d2y) { runs.push([path[a0], path[k - 1]]); a0 = k - 1; }
    }
    runs.push([path[a0], path[path.length - 1]]);
  }
  const cxOf = (i) => -R + (i + 0.5) * G, czOf = (j) => -R + (j + 0.5) * G;
  // soft, rounded resist lines (like a real SEM image): a rounded-top profile swept along each run,
  // with dome caps at the ends so lines and corners are smooth instead of boxy
  const profile = new THREE.Shape();
  const rr = LW * 0.46;
  profile.moveTo(-LW / 2, 0);
  profile.lineTo(-LW / 2, LH - rr);
  profile.quadraticCurveTo(-LW / 2, LH, -LW / 2 + rr, LH);
  profile.lineTo(LW / 2 - rr, LH);
  profile.quadraticCurveTo(LW / 2, LH, LW / 2, LH - rr);
  profile.lineTo(LW / 2, 0);
  profile.lineTo(-LW / 2, 0);
  const lineGeo = new THREE.ExtrudeGeometry(profile, { depth: 1, bevelEnabled: false, curveSegments: 10 });
  lineGeo.translate(0, 0, -0.5); lineGeo.rotateY(Math.PI / 2);       // runs along local x, unit length
  lineGeo.computeVertexNormals();
  const capGeo = new THREE.SphereGeometry(0.5, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2);
  const lines = new THREE.InstancedMesh(lineGeo, gray, runs.length);
  const caps = new THREE.InstancedMesh(capGeo, gray, runs.length * 2);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pv = new THREE.Vector3(), sv = new THREE.Vector3();
  const qH = new THREE.Quaternion(), qV = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  let ci = 0;
  runs.forEach(([p0, p1], i) => {
    const ax = cxOf(p0[0]), az = czOf(p0[1]), bx = cxOf(p1[0]), bz = czOf(p1[1]);
    const horiz = p0[1] === p1[1];
    const len = Math.max(Math.abs(bx - ax), Math.abs(bz - az));
    pv.set((ax + bx) / 2, 0.05, (az + bz) / 2); sv.set(Math.max(len, 0.001), 1, 1);
    m4.compose(pv, horiz ? qH : qV, sv); lines.setMatrixAt(i, m4);
    for (const [x, z] of [[ax, az], [bx, bz]]) {
      pv.set(x, 0.05, z); sv.set(LW, LH * 2, LW);
      m4.compose(pv, q, sv); caps.setMatrixAt(ci++, m4);
    }
  });
  for (const im of [lines, caps]) { im.castShadow = true; im.receiveShadow = true; root.add(im); }

  // the defect: a small bridge blob between two lines
  const dx0 = cxOf(defI) + G * 0.5, dz0 = czOf(defJ);
  const defMat = new THREE.MeshStandardMaterial({ color: '#b8bbc1', roughness: 0.6, emissive: new THREE.Color('#ffe2ec'), emissiveIntensity: 0 });
  const defect = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), defMat);
  defect.scale.set(0.7, 0.32, 0.45); defect.position.set(dx0, 0.12, dz0); defect.castShadow = true; root.add(defect);
  const redMat = new THREE.LineBasicMaterial({ color: '#ff3448', transparent: true, opacity: 0, depthWrite: false });
  const redBox = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), redMat);
  redBox.scale.set(2.6, 1.4, 2.6); redBox.position.set(dx0, 0.75, dz0); root.add(redBox);
  const redFill = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: '#ff2a40', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  redFill.scale.copy(redBox.scale); redFill.position.copy(redBox.position); root.add(redFill);
  const redGlow = glowSprite('#ff4a5c'); redGlow.position.set(dx0, 0.4, dz0); redGlow.scale.set(5, 5, 1); root.add(redGlow);
  // scanning beam
  const beam = new THREE.Mesh(beamGeo, beamMaterial('#c9b2ff')); beam.scale.set(0.95, 240, 0.95); beam.renderOrder = 6; root.add(beam);
  const spot = glowSprite('#d8c8ff'); spot.scale.set(7, 7, 1); root.add(spot);
  return { root, beam, spot, defect, defMat, redMat, redFill, redGlow, dx: dx0, dz: dz0 };
}
const sem = buildSEM(small);
scene.add(sem.root);
const DEF = { x: sem.dx * 0.001, z: sem.dz * 0.001 };
const DARK = new THREE.Color('#0b1017'), SEMGRAY = new THREE.Color('#a4a8ae');

/* ------------------------------------------------------------------
   INSIDE THE CHIP: ground-level fly-through of the transistor layer.
   Switches flick on/off, current climbs the vias into the metal
   ceiling, and the floor heats up red. Built in µm, scaled to mm.
   ------------------------------------------------------------------ */
function textSprite(text) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const x = c.getContext('2d');
  x.font = '600 30px "JetBrains Mono", monospace'; x.fillStyle = '#e8eefc'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(text, 128, 32);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, opacity: 0, depthWrite: false, fog: false }));
}
function buildInterior(lite) {
  const root = new THREE.Group(); root.scale.setScalar(0.001); root.visible = false;
  const r = rng(1357), box = new THREE.BoxGeometry(1, 1, 1);
  const PX = 1.4, PZ = 1.8, I0 = lite ? -8 : -12, I1 = -I0, J0 = lite ? -16 : -22, J1 = 6;
  const CEIL = 4.1;
  const floorMat = new THREE.MeshStandardMaterial({ color: '#191c22', roughness: 0.55, metalness: 0.2, emissive: new THREE.Color('#ff2a10'), emissiveIntensity: 0 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), floorMat);
  floor.rotation.x = -Math.PI / 2; floor.position.y = 0.01; floor.receiveShadow = true; root.add(floor);
  const blockMat = new THREE.MeshStandardMaterial({ color: '#6c727c', roughness: 0.45, metalness: 0.35, emissive: new THREE.Color('#ff3010'), emissiveIntensity: 0 });
  const pillarMat = new THREE.MeshStandardMaterial({ color: '#8d939d', metalness: 0.9, roughness: 0.3 });
  const gateMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const blocks = [], gates = [], pillars = [], lines = [], straps = [];
  for (let i = I0; i <= I1; i++) for (let j = J0; j <= J1; j++) {
    const x = i * PX, z = j * PZ;
    blocks.push([x, 0.16, z, 1.0, 0.3, 0.75]);
    gates.push([x, 0.36, z, 0.2, 0.42, 0.95]);
    if (i === 0) continue;                                  // keep a clear aisle for the camera
    const n = r() < 0.3 ? 2 : 1;
    for (let k = 0; k < n; k++) pillars.push({ x: x + (k ? 0.32 : -0.32) * (n - 1) + (n === 1 ? (r() - 0.5) * 0.4 : 0), z: z + (r() - 0.5) * 0.3 });
  }
  for (let j = J0; j <= J1; j++) lines.push([0, CEIL + 0.18, j * PZ + 0.25, (I1 - I0 + 2) * PX, 0.36, 0.38]);
  for (let i = I0; i <= I1; i += 2) straps.push([i * PX, CEIL + 0.75, (J0 + J1) / 2 * PZ, 0.6, 0.5, (J1 - J0 + 2) * PZ]);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pv = new THREE.Vector3(), sv = new THREE.Vector3();
  const inst = (items, mat, map = (b) => b) => {
    const im = new THREE.InstancedMesh(box, mat, items.length);
    items.forEach((it, idx) => { const b = map(it); pv.set(b[0], b[1], b[2]); sv.set(b[3], b[4], b[5]); m4.compose(pv, q, sv); im.setMatrixAt(idx, m4); });
    im.castShadow = true; im.receiveShadow = true; root.add(im); return im;
  };
  inst(blocks, blockMat);
  const gateMesh = inst(gates, gateMat);
  const OFF = new THREE.Color('#3b414b'), ON = new THREE.Color('#d6e4ff');
  for (let k = 0; k < gates.length; k++) gateMesh.setColorAt(k, OFF);
  inst(pillars, pillarMat, (p) => [p.x, (CEIL + 0.3) / 2, p.z, 0.13, CEIL - 0.3, 0.13]);
  inst(lines, stack.mat.cu2);
  inst(straps, stack.mat.cu);

  // current: glowing particles that climb a via, then run along the ceiling
  const NP = lite ? 260 : 520;
  const parts = [];
  const pos = new Float32Array(NP * 3);
  const nearP = pillars.filter((pl) => Math.abs(pl.x) < 5.2 && pl.z > -26 && pl.z < 5);   // along the camera's path
  for (let k = 0; k < NP; k++) parts.push({ p: nearP[Math.floor(r() * nearP.length)], ph: r(), sp: 0.18 + r() * 0.25 });
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const pm = new THREE.PointsMaterial({ map: glowTex, color: '#e4eeff', size: 11, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
  const points = new THREE.Points(pg, pm); points.frustumCulled = false; root.add(points);

  const labels = { sw: textSprite('SWITCH'), cur: textSprite('CURRENT'), heat: textSprite('HEAT') };
  labels.sw.position.set(-0.45, 1.05, -5.5); labels.cur.position.set(0.5, 2.4, -9.5); labels.heat.position.set(0, 0.75, -14);
  Object.values(labels).forEach((s) => { s.scale.set(0.72, 0.18, 1); root.add(s); });
  return { root, gateMesh, gates, OFF, ON, parts, pos, pg, pm, floorMat, blockMat, labels, CEIL };
}
const inside = buildInterior(small);
scene.add(inside.root);
const INK = new THREE.Color('#06080c'), HEATFOG = new THREE.Color('#2a0a06');
let lastFlick = 0;

/* ==================================================================
   ASML-inspired opening: CPU in its socket → light through the lens
   column onto a wafer → computational lithography (blurry → sharp).
   Each lives in its own spot far from the wafer and is shown by mode.
   ================================================================== */
const CPU_AT = new THREE.Vector3(Wc.x, 0, Wc.y - 2600);
const LITHO_AT = new THREE.Vector3(Wc.x - 2600, 0, Wc.y);
const PAT_AT = new THREE.Vector3(Wc.x - 2600, 0, Wc.y + 2600);
const STUDIO = new THREE.Color('#b9bdc4');

/* ---- CPU on a motherboard ---- */
function pcbTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 1024;
  const x = c.getContext('2d'), r = rng(31);
  x.fillStyle = '#0b0e12'; x.fillRect(0, 0, 1024, 1024);
  x.lineCap = 'round';
  for (let i = 0; i < 520; i++) {                       // routed traces with 45° jogs
    let px = r() * 1024, py = r() * 1024; const w = 1 + r() * 2.5;
    x.strokeStyle = `rgba(${110 + r() * 50},${120 + r() * 40},${140 + r() * 30},${0.07 + r() * 0.1})`; x.lineWidth = w;
    x.beginPath(); x.moveTo(px, py);
    for (let k = 0; k < 4; k++) { const L = 20 + r() * 120; const d = Math.floor(r() * 8) * Math.PI / 4; px += Math.cos(d) * L; py += Math.sin(d) * L; x.lineTo(px, py); }
    x.stroke();
  }
  x.fillStyle = 'rgba(205,170,90,.55)';
  for (let i = 0; i < 900; i++) { x.beginPath(); x.arc(r() * 1024, r() * 1024, 1.5 + r() * 2, 0, Math.PI * 2); x.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 3);
  return t;
}
// bake many small static meshes that share a material into one mesh each (hundreds of draw calls → a handful)
function mergeStatic(root, keep) {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert(), groups = new Map();
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || Array.isArray(o.material) || keep.has(o)) return;
    const key = o.material.uuid + '|' + Object.keys(o.geometry.attributes).sort().join() + '|' + !!o.geometry.index;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  });
  groups.forEach((list) => {
    if (list.length < 2) return;
    const geos = list.map((o) => o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)));
    const merged = mergeGeometries(geos); if (!merged) return;
    list.forEach((o) => o.parent.remove(o));
    root.add(new THREE.Mesh(merged, list[0].material));
  });
}

function buildCPU() {
  const g = new THREE.Group(); g.position.copy(CPU_AT); g.visible = false;
  const chrome = new THREE.MeshStandardMaterial({ color: '#e8ebef', metalness: 1, roughness: 0.12, envMap: studioEnv, envMapIntensity: 1.5 });
  const satin = new THREE.MeshStandardMaterial({ color: '#b9bfc8', metalness: 1, roughness: 0.32, envMap: studioEnv, envMapIntensity: 1.3 });
  const black = new THREE.MeshStandardMaterial({ color: '#121519', metalness: 0.45, roughness: 0.45, envMap: studioEnv, envMapIntensity: 0.8 });
  const B = (w, h, d, m, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); g.add(o); return o; };
  const Cy = (r, h, m, x, y, z, seg = 32) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), m); o.position.set(x, y, z); g.add(o); return o; };
  const pcb = new THREE.Mesh(new THREE.PlaneGeometry(700, 700), new THREE.MeshStandardMaterial({ map: pcbTexture(), roughness: 0.55, metalness: 0.35, envMap: studioEnv, envMapIntensity: 0.6 }));
  pcb.rotation.x = -Math.PI / 2; g.add(pcb);
  // socket + retention frame + lever
  B(72, 5, 72, black, 0, 2.5, 0);
  [[0, -33, 72, 6], [0, 33, 72, 6], [-33, 0, 6, 60], [33, 0, 6, 60]].forEach(([x, z, w, d]) => B(w, 3, d, satin, x, 6.5, z));
  Cy(1.4, 80, chrome, 42, 6.5, 0).rotation.x = Math.PI / 2;
  Cy(1.4, 18, chrome, 42, 6.5, 40).rotation.z = Math.PI / 2;
  // CPU package with exposed die
  // package substrate: solder mask with gold traces fanning out from the bond fingers
  const subTex = (() => {
    const c = document.createElement('canvas'); c.width = 1040; c.height = 880;
    const x = c.getContext('2d'), rs = rng(55), k = 20;                   // 20 px per mm, substrate 52 × 44 mm
    x.fillStyle = '#123027'; x.fillRect(0, 0, 1040, 880);
    const cx = 520, cy = 440;
    x.strokeStyle = 'rgba(214,176,92,.85)'; x.lineCap = 'round';
    for (let side = 0; side < 4; side++) for (let i = 0; i < 22; i++) {
      const t = (i / 21 - 0.5);
      let sx, sy, ex, ey;
      if (side < 2) { sx = cx + t * 20 * k; sy = cy + (side ? 1 : -1) * 12.2 * k; ex = cx + t * 46 * k + (rs() - 0.5) * 30; ey = side ? 880 - 8 : 8; }
      else { sy = cy + t * 18 * k; sx = cx + (side === 3 ? 1 : -1) * 13.2 * k; ey = cy + t * 38 * k + (rs() - 0.5) * 30; ex = side === 3 ? 1040 - 8 : 8; }
      x.lineWidth = 3 + rs() * 2;
      x.beginPath(); x.moveTo(sx, sy);
      const mx = side < 2 ? sx : (sx + ex) / 2, my = side < 2 ? (sy + ey) / 2 : sy;
      x.lineTo(mx, my); x.lineTo(ex, ey); x.stroke();
      x.fillStyle = 'rgba(230,195,110,.9)'; x.beginPath(); x.arc(ex, ey, 5, 0, Math.PI * 2); x.fill();
    }
    x.fillStyle = 'rgba(205,175,100,.6)';
    for (let i = 0; i < 260; i++) { x.beginPath(); x.arc(rs() * 1040, rs() * 880, 2.5, 0, Math.PI * 2); x.fill(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso; return t;
  })();
  const subTop = new THREE.MeshStandardMaterial({ map: subTex, roughness: 0.42, metalness: 0.25, envMap: studioEnv, envMapIntensity: 0.6 });
  const subSide = new THREE.MeshStandardMaterial({ color: '#0f241d', roughness: 0.5, metalness: 0.2 });
  const sub = new THREE.Mesh(new THREE.BoxGeometry(52, 1.6, 44), [subSide, subSide, subTop, subSide, subSide, subSide]);
  sub.position.set(0, 6.3, 0); g.add(sub);
  const dieMat = new THREE.MeshStandardMaterial({ map: waferMat.uniforms.tDie.value, color: '#9fb2ff', metalness: 0.55, roughness: 0.22, envMap: studioEnv, envMapIntensity: 1.2 });
  const die = new THREE.Mesh(new THREE.BoxGeometry(18, 0.8, 16), [black, black, dieMat, black, black, black]);
  die.position.set(0, 7.5, 0); g.add(die);
  const r = rng(77);
  // wire bonds: gold wires arc from the die's edge pads down to gold bond fingers on the substrate
  const gold = new THREE.MeshStandardMaterial({ color: '#f0c45a', metalness: 1, roughness: 0.22, envMap: studioEnv, envMapIntensity: 1.4 });
  const fingers = [], wires = [];
  const v3 = (x, y, z) => new THREE.Vector3(x, y, z);
  const Y_DIE = 7.9, Y_SUB = 7.1;
  for (let side = 0; side < 4; side++) {
    const n = side < 2 ? 22 : 20;
    for (let i = 0; i < n; i++) {
      const t = (i / (n - 1) - 0.5);
      let pad, fin, finSize;
      if (side < 2) { const sz = side ? 1 : -1; pad = v3(t * 16.4, Y_DIE + 0.02, sz * 7.4); fin = v3(t * 20, Y_SUB + 0.04, sz * 12.2); finSize = [0.42, 0.08, 1.7]; }
      else { const sx = side === 3 ? 1 : -1; pad = v3(sx * 8.4, Y_DIE + 0.02, t * 14.4); fin = v3(sx * 13.2, Y_SUB + 0.04, t * 18); finSize = [1.7, 0.08, 0.42]; }
      const f = new THREE.BoxGeometry(...finSize); f.translate(fin.x, fin.y, fin.z); fingers.push(f);
      const pb = new THREE.BoxGeometry(0.5, 0.06, 0.5); pb.translate(pad.x, pad.y, pad.z); fingers.push(pb);   // aluminium-capped bond pad
      const mid = pad.clone().lerp(fin, 0.35); mid.y = Y_DIE + 1.5;
      const curve = new THREE.CatmullRomCurve3([pad, v3(pad.x, Y_DIE + 1.1, pad.z), mid, fin.clone().add(v3(0, 0.35, 0)), fin]);
      wires.push(new THREE.TubeGeometry(curve, 24, 0.045, 5, false));
    }
  }
  const fingerMesh = new THREE.Mesh(mergeGeometries(fingers), gold); g.add(fingerMesh);
  const wireMesh = new THREE.Mesh(mergeGeometries(wires), gold); g.add(wireMesh);
  // data pulses racing along the bond wires into the die (u runs from die pad to finger)
  const wireGlowMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: 'varying float vU; void main(){ vU = uv.x; gl_Position = projectionMatrix * modelViewMatrix * vec4(position + normal * 0.012, 1.0); }',
    fragmentShader: 'uniform float uTime; varying float vU; void main(){ float t = fract(vU * 1.5 + uTime * 1.1); float p = smoothstep(0.0, 0.05, t) * (1.0 - smoothstep(0.05, 0.28, t)); gl_FragColor = vec4(vec3(1.0, 0.86, 0.5) * p * 1.6, p); }',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  g.add(new THREE.Mesh(mergeGeometries(wires.map((w) => w.clone())), wireGlowMat));
  // ---- VRM: ferrite chokes, power MOSFETs and solid polymer capacitors ----
  const canvasTex = (w, h, draw) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso; return t;
  };
  const grain = (x, w, h, seed, a) => { const rs = rng(seed); for (let i = 0; i < w * h / 12; i++) { x.fillStyle = `rgba(255,255,255,${rs() * a})`; x.fillRect(rs() * w, rs() * h, 1.4, 1.4); } };
  const tin = new THREE.MeshStandardMaterial({ color: '#d7dadf', metalness: 1, roughness: 0.3, envMap: studioEnv, envMapIntensity: 1.2 });
  const ferriteSide = new THREE.MeshStandardMaterial({ color: '#2b2d31', roughness: 0.68, metalness: 0.12, envMap: studioEnv, envMapIntensity: 0.55 });
  const chokeLabel = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.1, envMap: studioEnv, envMapIntensity: 0.5, transparent: true,
    map: canvasTex(256, 256, (x, w, h) => {
      x.fillStyle = '#2f3136'; x.fillRect(0, 0, w, h); grain(x, w, h, 31, 0.06);
      x.fillStyle = '#d2d5da'; x.textAlign = 'center'; x.font = 'bold 74px monospace'; x.fillText('R22', w / 2, h / 2 + 14);
      x.font = '30px monospace'; x.fillText('2417  ●', w / 2, h / 2 + 66);
    }) });
  const chokeGeo = new RoundedBoxGeometry(11, 7.6, 11, 4, 1.3);
  const choke = (cx, cz) => {
    const body = new THREE.Mesh(chokeGeo, ferriteSide); body.position.set(cx, 4.4, cz); g.add(body);
    const lab = new THREE.Mesh(new THREE.PlaneGeometry(8.4, 8.4), chokeLabel); lab.rotation.x = -Math.PI / 2; lab.position.set(cx, 8.21, cz); g.add(lab);
    B(3.2, 0.5, 2.2, tin, cx - 4, 0.25, cz + 5.4); B(3.2, 0.5, 2.2, tin, cx + 4, 0.25, cz + 5.4);
    B(3.2, 0.5, 2.2, tin, cx - 4, 0.25, cz - 5.4); B(3.2, 0.5, 2.2, tin, cx + 4, 0.25, cz - 5.4);
  };
  const fetMat = new THREE.MeshStandardMaterial({ color: '#16181b', roughness: 0.55, metalness: 0.2, envMap: studioEnv, envMapIntensity: 0.6 });
  const mosfet = (cx, cz, rot) => {
    const f = new THREE.Group(); f.position.set(cx, 0, cz); f.rotation.y = rot; g.add(f);
    const add = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); f.add(o); };
    add(new THREE.BoxGeometry(5, 1.1, 5.6), fetMat, 0, 0.55, 0);
    add(new THREE.BoxGeometry(4.2, 0.3, 1.4), tin, 0, 0.15, -3.3);                          // exposed drain tab
    for (let k = 0; k < 4; k++) add(new THREE.BoxGeometry(0.6, 0.25, 1.2), tin, -1.8 + k * 1.2, 0.13, 3.3);
  };
  // solid polymer capacitor: lathed aluminium can (rolled top, crimp groove), scored vent, printed sleeve, rubber base
  const CR = 4.2, CH = 11;
  const capGeo = new THREE.LatheGeometry([
    [0, 0.5], [CR * 0.96, 0.5], [CR, 0.8], [CR, 2.0], [CR * 0.93, 2.35], [CR, 2.7], [CR, CH - 0.7], [CR * 0.96, CH - 0.25], [CR * 0.86, CH], [0, CH],
  ].map(([a, b]) => new THREE.Vector2(a, b)), 48);
  const alu = new THREE.MeshStandardMaterial({ color: '#d4d8de', metalness: 1, roughness: 0.24, envMap: studioEnv, envMapIntensity: 1.35 });
  const rubber = new THREE.MeshStandardMaterial({ color: '#101113', roughness: 0.85, metalness: 0 });
  const ventMat = new THREE.MeshStandardMaterial({ color: '#7f858e', metalness: 1, roughness: 0.5, envMap: studioEnv });
  const sleeveMat = new THREE.MeshStandardMaterial({ metalness: 0.6, roughness: 0.35, envMap: studioEnv, envMapIntensity: 1, side: THREE.DoubleSide,
    map: (() => { const t = canvasTex(512, 64, (x, w, h) => {
      x.fillStyle = '#3c2a6b'; x.fillRect(0, 0, w, h); x.fillStyle = '#e8e2ff'; x.font = 'bold 30px monospace';
      for (let k = 0; k < 4; k++) x.fillText(k % 2 ? '6.3V' : '560', 20 + k * 128, 43);
      x.fillStyle = '#c9b6ff'; x.fillRect(0, 0, w, 6); x.fillRect(0, h - 6, w, 6);
    }); return t; })() });
  const sleeveGeo = new THREE.CylinderGeometry(CR + 0.02, CR + 0.02, 3.8, 48, 1, true);
  const ventGeo = mergeGeometries([new THREE.BoxGeometry(CR * 1.3, 0.06, 0.26), new THREE.BoxGeometry(0.26, 0.06, CR * 1.3)]);
  const baseGeo = new THREE.CylinderGeometry(CR * 1.04, CR * 1.04, 0.5, 40);
  const capacitor = (cx, cz, s = 1, hs = 1) => {
    const c = new THREE.Group(); c.position.set(cx, 0, cz); c.scale.set(s, s * hs, s); g.add(c);
    const add = (geo, m, y) => { const o = new THREE.Mesh(geo, m); o.position.y = y; c.add(o); return o; };
    add(capGeo, alu, 0); add(baseGeo, rubber, 0.25); add(sleeveGeo, sleeveMat, 6.1); add(ventGeo, ventMat, CH + 0.02);
  };
  for (let i = 0; i < 8; i++) { choke(-64 + i * 14, -62); mosfet(-64 + i * 14, -48, 0); capacitor(-64 + i * 14, -80); }
  for (let i = 0; i < 6; i++) { choke(-62, -40 + i * 14); mosfet(-48, -40 + i * 14, Math.PI / 2); capacitor(-80, -40 + i * 14); }
  // ---- DIMM slots with latches, two of them populated with heat-spread DDR5 modules ----
  const slotBlack = new THREE.MeshStandardMaterial({ color: '#17191d', roughness: 0.5, metalness: 0.05, envMap: studioEnv, envMapIntensity: 0.6 });
  const slotGrey = new THREE.MeshStandardMaterial({ color: '#4a4f58', roughness: 0.48, metalness: 0.05, envMap: studioEnv, envMapIntensity: 0.6 });
  const latchMat = new THREE.MeshStandardMaterial({ color: '#dfe2e7', roughness: 0.4, metalness: 0.05, envMap: studioEnv, envMapIntensity: 0.7 });
  const grooveMat = new THREE.MeshStandardMaterial({ color: '#050607', roughness: 0.9 });
  const spreader = new THREE.MeshStandardMaterial({ color: '#2c3038', metalness: 0.85, roughness: 0.32, envMap: studioEnv, envMapIntensity: 1.1,
    map: canvasTex(1024, 160, (x, w, h) => {
      x.fillStyle = '#2c3038'; x.fillRect(0, 0, w, h); grain(x, w, h, 71, 0.05);
      for (let k = 0; k < 40; k++) { x.fillStyle = `rgba(255,255,255,${0.02 + (k % 3) * 0.01})`; x.fillRect(0, k * 4, w, 1); }   // brushed lines
      x.fillStyle = '#e9edf3'; x.font = 'bold 54px sans-serif'; x.fillText('DDR5', 60, 100);
      x.font = '28px monospace'; x.fillStyle = '#aeb6c2'; x.fillText('32GB  6000 MT/s', 260, 96);
      x.fillStyle = '#8fb3ff'; x.fillRect(60, 118, 220, 4);
    }) });
  const edgeGold = new THREE.MeshStandardMaterial({ color: '#e7bf62', metalness: 1, roughness: 0.25, envMap: studioEnv, envMapIntensity: 1.3 });
  const ramPcb = new THREE.MeshStandardMaterial({ color: '#163a2a', roughness: 0.5, metalness: 0.2 });
  for (let i = 0; i < 4; i++) {
    const sx = 70 + i * 13, sz = 30, L = 140, filled = i === 0 || i === 2;
    B(7, 6, L, i % 2 ? slotGrey : slotBlack, sx, 3, sz);
    B(1.6, 0.05, L - 14, grooveMat, sx, 6.03, sz);
    B(1.6, 0.6, 1.2, i % 2 ? slotGrey : slotBlack, sx, 6.1, sz + 18);                     // key notch
    [-1, 1].forEach((e) => {
      const latch = B(5.2, 9, 3.4, latchMat, sx, 4.5, sz + e * (L / 2 + 1.2));
      if (!filled) { latch.rotation.x = e * 0.32; latch.position.z += e * 1.2; }          // open clips on empty slots
    });
    if (filled) {
      const H = 20, LM = 133, y0 = 6;
      B(1.3, H, LM, ramPcb, sx, y0 + H / 2, sz);
      B(1.32, 1.2, LM - 4, edgeGold, sx, y0 + 0.6, sz);
      [-1, 1].forEach((sd) => {
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.5, H - 2.5, LM - 1), [spreader, spreader, spreader, spreader, spreader, spreader]);
        p.position.set(sx + sd * 0.95, y0 + H / 2 + 1.2, sz); g.add(p);
      });
      B(2.6, 1, LM - 1, satin, sx, y0 + H + 0.1, sz);                                       // top rail
    }
  }
  // small polymer and SMD caps scattered on the board
  for (let i = 0; i < 40; i++) {
    const s = 0.32 + r() * 0.3;
    capacitor((r() - 0.5) * 300, 70 + r() * 90, s, 0.6 + r() * 0.5);
  }
  // live signal traces routed out from the socket, with pulses travelling along them
  const traceGeos = [], rT = rng(909);
  const ribbon = (pts, w) => {
    const pos = [], along = [], idx = []; let L = 0; const lens = [0];
    for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); lens.push(L); }
    pts.forEach((pt, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let dx = b[0] - a[0], dz = b[1] - a[1]; const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
      pos.push(pt[0] - dz * w / 2, 0.06, pt[1] + dx * w / 2, pt[0] + dz * w / 2, 0.06, pt[1] - dx * w / 2);
      along.push(lens[i], lens[i]);
      if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aDist', new THREE.Float32BufferAttribute(along, 1));
    const ph = rT(); geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(new Array(along.length).fill(ph), 1));
    geo.setIndex(idx); return geo;
  };
  for (let side = 0; side < 4; side++) for (let i = 0; i < 16; i++) {
    const t = (i / 15 - 0.5) * 56;
    const dir = [[0, -1], [0, 1], [-1, 0], [1, 0]][side];
    let x = side < 2 ? t : dir[0] * 38, z = side < 2 ? dir[1] * 38 : t;
    const pts = [[x, z]];
    for (let k = 0; k < 4; k++) {
      const L = 25 + rT() * 70;
      const turn = k % 2 ? 0 : (rT() < 0.5 ? -1 : 1);
      let dx = dir[0], dz = dir[1];
      if (turn) { if (side < 2) dx = turn * 0.7071, dz *= 0.7071; else dz = turn * 0.7071, dx *= 0.7071; }
      x += dx * L; z += dz * L; pts.push([x, z]);
    }
    traceGeos.push(ribbon(pts, 0.9 + rT() * 0.6));
  }
  const traceMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: 'attribute float aDist; attribute float aPhase; varying float vD; varying float vP; void main(){ vD = aDist; vP = aPhase; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uTime; varying float vD; varying float vP;
      void main(){
        float t = fract(vD / 70.0 - uTime * (0.35 + vP * 0.3) + vP);
        float p = smoothstep(0.0, 0.015, t) * (1.0 - smoothstep(0.015, 0.16, t));
        vec3 col = vec3(0.55, 0.40, 0.18) * 0.55 + vec3(0.35, 0.85, 1.0) * p * 2.6;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    polygonOffset: true, polygonOffsetFactor: -2, side: THREE.DoubleSide,
  });
  g.add(new THREE.Mesh(mergeGeometries(traceGeos), traceMat));
  // status LEDs
  const leds = [];
  [[-95, 0, 92, '#39ff8a'], [-82, 0, 92, '#39ff8a'], [118, 0, -58, '#4fb6ff'], [118, 0, -48, '#ffb03a'], [-40, 0, -98, '#4fb6ff']].forEach(([lx, , lz, c]) => {
    const led = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.2, 1.6), new THREE.MeshBasicMaterial({ color: c }));
    led.position.set(lx, 0.6, lz); g.add(led);
    const halo = glowSprite(c); halo.scale.set(12, 12, 1); halo.position.set(lx, 1.2, lz); g.add(halo);
    leds.push({ led, halo, ph: rT() * 6.28, sp: 1.5 + rT() * 4 });
  });
  dieMat.emissive = new THREE.Color('#6a8cff'); dieMat.emissiveMap = dieMat.map; dieMat.emissiveIntensity = 0.15;
  return { g, dieMat, traceMat, wireGlowMat, leds };
}
const cpu = buildCPU();
mergeStatic(cpu.g, new Set(cpu.leds.map((l) => l.led)));
scene.add(cpu.g);

/* ---- lithography optics: light → lens → mask → lenses → wafer ---- */
function maskTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const x = c.getContext('2d'), r = rng(12);
  x.fillStyle = '#0d1016'; x.fillRect(0, 0, 512, 512);
  x.fillStyle = 'rgba(220,228,240,.85)';
  for (let j = 0; j < 40; j++) for (let i = 0; i < 6; i++) if (r() < 0.8) x.fillRect(30 + i * 78, 20 + j * 12, 30 + r() * 40, 5);
  x.strokeStyle = 'rgba(230,236,245,.9)'; x.lineWidth = 6; x.strokeRect(12, 12, 488, 488);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function buildLitho() {
  const root = new THREE.Group(); root.position.copy(LITHO_AT); root.visible = false;
  const axis = new THREE.Group(); root.add(axis);
  axis.rotation.set(-0.35, 0, -1.05);                                    // light comes in from upper right, lands lower left
  const chrome = new THREE.MeshStandardMaterial({ color: '#e9ecf0', metalness: 1, roughness: 0.1, envMap: studioEnv, envMapIntensity: 1.6 });
  const dark = new THREE.MeshStandardMaterial({ color: '#15181e', metalness: 0.6, roughness: 0.35, envMap: studioEnv, envMapIntensity: 1 });
  const glass = new THREE.MeshPhysicalMaterial({ color: '#e6eeff', metalness: 0, roughness: 0.04, transmission: 1, thickness: 3, ior: 1.5, iridescence: 0.35, envMap: studioEnv, envMapIntensity: 1.2, transparent: true });
  const lens = (R) => {
    const l = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(R, R * 0.09, 24, 96), chrome); ring.rotation.x = Math.PI / 2; l.add(ring);
    const ring2 = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.03, R * 1.03, R * 0.14, 96, 1, true), dark); l.add(ring2);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.95, R * 0.95, R * 0.12, 96), glass); l.add(disc);
    return l;
  };
  const items = [];
  const add = (obj, yC, yE) => { axis.add(obj); items.push({ obj, yC, yE }); };
  // wafer at the bottom of the axis
  const waferTop = new THREE.MeshPhysicalMaterial({ map: waferMat.uniforms.tDie.value, color: '#c8c2ff', metalness: 0.6, roughness: 0.18, iridescence: 0.9, iridescenceIOR: 1.6, envMap: studioEnv, envMapIntensity: 1.4 });
  const wf = new THREE.Mesh(new THREE.CylinderGeometry(34, 34, 1.2, 96), [dark, waferTop, dark]); add(wf, 0, 0);
  add(lens(26), 55, 70); add(lens(27), 66, 92); add(lens(28), 76, 114);
  const mask = new THREE.Group();
  const mf = new THREE.Mesh(new THREE.BoxGeometry(46, 2.5, 46), dark); mask.add(mf);
  const mp = new THREE.Mesh(new THREE.PlaneGeometry(38, 38), new THREE.MeshStandardMaterial({ map: maskTexture(), metalness: 0.5, roughness: 0.2, envMap: studioEnv })); mp.rotation.x = -Math.PI / 2; mp.position.y = 1.3; mask.add(mp);
  add(mask, 92, 165);
  add(lens(31), 110, 235);
  // light: a wide shaft above the optics, converging onto the wafer below them
  const shaft = new THREE.Mesh(beamGeo, beamMaterial('#3f6dff')); shaft.renderOrder = 7; shaft.material.blending = THREE.NormalBlending; axis.add(shaft);
  const cone = new THREE.Mesh(new THREE.CylinderGeometry(1, 0.06, 1, 48, 1, true).translate(0, 0.5, 0), beamMaterial('#4a78ff')); cone.renderOrder = 7; cone.material.blending = THREE.NormalBlending; axis.add(cone);
  const spot = glowSprite('#b8c8ff'); spot.scale.set(22, 22, 1); axis.add(spot);
  const labels = ['WAFER', 'LENS', 'MASK', 'LIGHT'].map((t) => { const s = textSprite(t); s.scale.set(16, 4, 1); axis.add(s); return s; });
  return { root, axis, items, shaft, cone, spot, labels };
}
const litho = buildLitho();
scene.add(litho.root);

/* ---- computational lithography: simulation glow → blurry print → sharp print ---- */
function patternCanvases() {
  const draw = (x) => {
    x.strokeStyle = '#fff'; x.lineWidth = 26; x.lineCap = 'round'; x.lineJoin = 'round';
    const P = (pts) => { x.beginPath(); x.moveTo(pts[0][0], pts[0][1]); pts.slice(1).forEach((q) => x.lineTo(q[0], q[1])); x.stroke(); };
    P([[150, 140], [360, 140], [360, 210]]);
    P([[205, 140], [205, 300]]);
    P([[250, 210], [430, 210]]);
    P([[110, 300], [330, 300], [330, 360]]);
    P([[70, 210], [130, 210]]);
    P([[140, 380], [440, 380]]);
    P([[400, 260], [400, 330]]);
  };
  const raw = document.createElement('canvas'); raw.width = raw.height = 512;
  const rr = raw.getContext('2d'); rr.fillStyle = '#000'; rr.fillRect(0, 0, 512, 512); draw(rr);
  const sharp = document.createElement('canvas'); sharp.width = sharp.height = 512;
  const s = sharp.getContext('2d'); s.filter = 'blur(3.5px)'; s.drawImage(raw, 0, 0); s.filter = 'none';   // soft, rounded tops like a real print
  const blur = document.createElement('canvas'); blur.width = blur.height = 512;
  const b = blur.getContext('2d'); b.fillStyle = '#000'; b.fillRect(0, 0, 512, 512); b.filter = 'blur(22px)'; b.drawImage(raw, 0, 0); b.filter = 'none';
  const tex = (cv) => { const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t; };
  return { sharp: tex(sharp), blur: tex(blur) };
}
function buildPattern() {
  const root = new THREE.Group(); root.position.copy(PAT_AT); root.visible = false;
  const PC = patternCanvases();
  const seg = lite ? 320 : 420;                     // dense enough that line ends stay round in close-ups
  const geo = new THREE.PlaneGeometry(160, 160, seg, seg).rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: { tS: { value: PC.sharp }, uH: { value: 4.5 }, uScan: { value: -0.1 }, uTime: { value: 0 }, uCu: { value: 0 }, uStep: { value: 1 / seg } },
    vertexShader: /* glsl */`
      uniform sampler2D tS; uniform float uH, uScan, uStep;
      varying vec3 vN; varying float vD0; varying vec2 vUv;
      float carve(vec2 uv){ return 1.0 - smoothstep(uScan - 0.02, uScan + 0.02, uv.x); }
      // the pattern rises where the line of light has passed; a small 3×3 filter matched to the grid spacing
      // turns the hard mask into a smooth wall so edges and rounded ends don't tear between grid points
      float hAt(vec2 uv){
        float e = uStep * 0.45, a = 0.0;
        for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) a += texture2D(tS, uv + vec2(float(i), float(j)) * e).r;
        return (a / 9.0) * carve(uv);
      }
      void main(){
        vUv = uv;
        float d = uStep;
        float h = hAt(uv);
        float hx = hAt(uv + vec2(d, 0.0)) - hAt(uv - vec2(d, 0.0));
        float hz = hAt(uv + vec2(0.0, d)) - hAt(uv - vec2(0.0, d));
        vN = normalize(vec3(-hx * uH, 2.0 * 160.0 * uStep, hz * uH));
        vD0 = h;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position + vec3(0.0, h * uH, 0.0), 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D tS; uniform float uScan, uTime, uCu;
      varying vec3 vN; varying float vD0; varying vec2 vUv;
      void main(){
        // colour from the mask per pixel, so line edges stay crisp even where the geometry is coarse
        float vD = mix(vD0, texture2D(tS, vUv).r * (1.0 - smoothstep(uScan - 0.02, uScan + 0.02, vUv.x)), 0.7);
        vec3 n = normalize(vN);
        float diff = clamp(dot(n, normalize(vec3(-0.45, 0.8, 0.35))), 0.0, 1.0);
        float sky = 0.5 + 0.5 * n.y;
        float light = 0.45 * sky + 0.62 * diff;
        vec3 col = vec3(0.70, 0.71, 0.73) * light * (0.86 + 0.14 * vD);
        float age = max(0.0, uScan - vUv.x);                                   // how long ago this line formed
        float glow = vD * exp(-age * 3.2);
        col = mix(col, vec3(0.05, 0.35, 1.0) * 1.6, clamp(glow * 1.3, 0.0, 1.0)) + vec3(0.6, 0.88, 1.0) * pow(glow, 3.0) * 1.2;   // freshly formed: glowing blue
        vec3 cu = vec3(0.72, 0.36, 0.16) * (0.3 + 1.0 * light) + vec3(1.0, 0.72, 0.48) * pow(diff, 10.0) * 0.7;
        col = mix(col, cu, uCu * smoothstep(0.15, 0.6, vD));                 // metal fills the lines before the next layer
        col += vec3(0.55, 0.65, 1.0) * exp(-pow((vUv.x - uScan) * 55.0, 2.0)) * 0.5;      // where the line of light touches
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  root.add(new THREE.Mesh(geo, mat));
  // the etching beam: rasters back and forth while it advances across the wafer
  // a straight line of light: a thin vertical sheet spanning the wafer, sweeping across it
  const sheetTex = (() => {
    const c = document.createElement('canvas'); c.width = 4; c.height = 256;
    const x = c.getContext('2d'), gr = x.createLinearGradient(0, 256, 0, 0);
    gr.addColorStop(0, 'rgba(120,150,255,0.95)'); gr.addColorStop(0.12, 'rgba(110,120,255,0.55)'); gr.addColorStop(1, 'rgba(110,100,255,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 4, 256);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0),
    new THREE.MeshBasicMaterial({ map: sheetTex, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
  beam.rotation.y = Math.PI / 2; beam.scale.set(150, 110, 1); beam.renderOrder = 7; root.add(beam);
  const spot = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.35, 150), new THREE.MeshBasicMaterial({ color: '#cfe0ff', transparent: true, opacity: 0 }));
  spot.renderOrder = 8; root.add(spot);
  return { root, mat, beam, spot };
}
const pattern = buildPattern();
scene.add(pattern.root);

/* ---- computational lithography: glowing wireframe simulation of the pattern ---- */
const SIM_AT = new THREE.Vector3(Wc.x + 2600, 0, Wc.y + 2600);
function buildSim() {
  const root = new THREE.Group(); root.position.copy(SIM_AT); root.visible = false;
  const PC = patternCanvases();
  const geo = new THREE.PlaneGeometry(160, 160, small ? 130 : 200, small ? 130 : 200).rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: { tS: { value: PC.sharp }, tB: { value: PC.blur }, uRise: { value: 0 }, uOpt: { value: 0 }, uTime: { value: 0 } },
    vertexShader: /* glsl */`
      uniform sampler2D tS, tB; uniform float uRise, uOpt;
      varying vec2 vUv; varying float vH;
      void main(){
        vUv = uv;
        float b = min(1.0, texture2D(tB, uv).r * 1.6);
        float s = texture2D(tS, uv).r;
        float h = mix(b, mix(b, s, 0.75), uOpt) * uRise;
        vH = h;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position + vec3(0.0, h * 13.0, 0.0), 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime;
      varying vec2 vUv; varying float vH;
      void main(){
        vec2 g = abs(fract(vUv * 120.0) - 0.5);
        float grid = 1.0 - smoothstep(0.0, 0.07, min(g.x, g.y));
        float edge = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x) * smoothstep(0.0, 0.08, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
        float body = smoothstep(0.03, 0.6, vH);
        vec3 col = vec3(0.03, 0.18, 0.7) * body * 1.05 + vec3(0.4, 0.78, 1.0) * grid * (0.07 + body * 0.95) + vec3(0.75, 0.92, 1.0) * pow(vH, 4.0) * 0.6;
        float a = clamp(0.1 * grid + body * 0.7 + grid * body * 0.8, 0.0, 1.0) * edge;
        gl_FragColor = vec4(col * a, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  root.add(new THREE.Mesh(geo, mat));
  // floating data points with faint drop lines, and the "+" measurement grid
  const r = rng(4242), N = 150, pts = new Float32Array(N * 3), seg = new Float32Array(N * 6);
  for (let i = 0; i < N; i++) {
    const x = (r() - 0.5) * 120, z = (r() - 0.5) * 110, y = 14 + r() * 60;
    pts.set([x, y, z], i * 3); seg.set([x, y, z, x, 0, z], i * 6);
  }
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(pts, 3));
  const pm = new THREE.PointsMaterial({ map: glowTex, color: '#8fd0ff', size: 6, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
  const points = new THREE.Points(pg, pm); root.add(points);
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.BufferAttribute(seg, 3));
  const lm = new THREE.LineBasicMaterial({ color: '#3d8bff', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
  root.add(new THREE.LineSegments(lg, lm));
  const cross = [];
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const x = i * 55, z = j * 55, y = 40; cross.push(x - 2, y, z, x + 2, y, z, x, y - 2, z, x, y + 2, z); }
  const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(cross, 3));
  const cm = new THREE.LineBasicMaterial({ color: '#6f7f99', transparent: true, opacity: 0, depthWrite: false });
  root.add(new THREE.LineSegments(cg, cm));
  return { root, mat, points, pm, lm, cm };
}
const simStage = buildSim();
scene.add(simStage.root);
const simUI = document.getElementById('simUI');
const simBtns = simUI ? [...simUI.querySelectorAll('.sim-right li')] : [];
const _q1 = new THREE.Vector3(), _q2 = new THREE.Vector3();

scene.add(field.root);

/* ------------------------------------------------------------------
   Lights
   ------------------------------------------------------------------ */
const hemi = new THREE.HemisphereLight('#c9d8f5', '#141a24', 0.35);
scene.add(hemi);
const key = new THREE.DirectionalLight('#ffffff', 1.1);
key.position.set(-300, 600, 400); scene.add(key);
// shadow-casting light for the micro-scale surface + stack
const micro = new THREE.DirectionalLight('#fff4ea', 2.3);
micro.position.set(0.05, 0.1, 0.07);
micro.target.position.set(0, 0, 0);
micro.castShadow = true;
micro.shadow.mapSize.set(lite ? 1024 : 2048, lite ? 1024 : 2048);
Object.assign(micro.shadow.camera, { left: -0.045, right: 0.045, top: 0.045, bottom: -0.045, near: 0.001, far: 0.3 });
micro.shadow.bias = -0.00002; micro.shadow.normalBias = 0.00003;
scene.add(micro, micro.target);

/* ------------------------------------------------------------------
   Post-processing
   ------------------------------------------------------------------ */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.55, 0.9);
const bokeh = new BokehPass(scene, camera, { focus: 1, aperture: 0.0001, maxblur: 0.01 });
bokeh.enabled = false;
composer.addPass(bokeh);
composer.addPass(bloom);
composer.addPass(new OutputPass());
// survival-horror mood: cold desaturated grade, drifting haze, heavy vignette that tightens with
// the heartbeat, failing emergency lights, a rotating red alarm beacon, signal tears and lens
// fringing while you "run" (scroll fast). Original look: no game assets or symbols.
const mood = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uFlicker: { value: 1 }, uAlarm: { value: 0 }, uRun: { value: 0 },
    uBeat: { value: 0 }, uTear: { value: 0 }, tPrev: { value: null }, uMix: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse, tPrev; uniform float uTime, uFlicker, uAlarm, uRun, uBeat, uTear, uMix; uniform vec2 uRes;
    varying vec2 vUv;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
    void main(){
      vec2 uv = vUv;
      // signal tear: a few horizontal bands slip sideways for a moment
      float band = floor(uv.y * 48.0);
      float tear = step(0.82, hash(vec2(band, floor(uTime * 24.0)))) * uTear;
      uv.x += (hash(vec2(band, uTime)) - 0.5) * 0.06 * tear;
      vec2 c = uv - 0.5;
      float asp = uRes.x / uRes.y;
      float d = length(c * vec2(asp, 1.0)) / length(vec2(asp, 1.0) * 0.5);
      vec2 off = c * (0.004 + 0.008 * uRun) + vec2(0.004 * tear, 0.0);
      vec3 col = vec3(texture2D(tDiffuse, uv + off).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - off).b);
      // stage cuts: dissolve from the held last frame of the previous stage (slight zoom as it fades)
      if (uMix > 0.001) col = mix(col, texture2D(tPrev, 0.5 + (uv - 0.5) * (1.0 - 0.06 * (1.0 - uMix))).rgb, uMix);
      // cold, drained grade: pull colour out, sink the blacks, tint shadows green-teal
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(col, vec3(lum), 0.38);
      col = pow(max(col, 0.0), vec3(1.12));
      col *= mix(vec3(0.80, 0.98, 0.92), vec3(1.04, 1.0, 0.95), smoothstep(0.0, 0.6, lum));
      // low drifting haze
      float fog = vnoise(uv * vec2(3.0 * asp, 3.0) + vec2(uTime * 0.05, uTime * 0.02)) * 0.6
                + vnoise(uv * vec2(7.0 * asp, 7.0) - vec2(uTime * 0.09, 0.0)) * 0.4;
      col += vec3(0.05, 0.07, 0.065) * fog * smoothstep(0.15, 1.0, 1.0 - uv.y + 0.3);
      // vignette closes in a little on every heartbeat
      float vig = smoothstep(1.1 - 0.08 * uBeat, 0.25, d);
      col *= mix(1.0, vig, 0.72);
      col *= uFlicker;                                                    // failing emergency lights
      // rotating red alarm beacon sweeping round the frame edge, plus a steady red wash
      float ang = atan(c.y, c.x * asp);
      float sweep = pow(max(cos(ang - uTime * 2.4), 0.0), 6.0);
      col += vec3(0.62, 0.03, 0.02) * uAlarm * smoothstep(0.35, 1.05, d) * (0.45 + 1.1 * sweep);
      col += (hash(uv * uRes + fract(uTime * 7.13) * 91.0) - 0.5) * 0.07; // film grain
      col *= 0.97 + 0.03 * sin(uv.y * uRes.y * 1.6 + uTime * 6.0);        // monitor scan lines
      gl_FragColor = vec4(col, 1.0);
    }`,
});
composer.addPass(mood);
// crossfade between stages: while the scroll is close to a cut, keep a copy of the frame (before the
// mood pass); when the cut happens, stop copying and dissolve that held frame into the new stage
const prevRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
const copyQuad = new FullScreenQuad(new THREE.ShaderMaterial({
  uniforms: { t: { value: null } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: 'uniform sampler2D t; varying vec2 vUv; void main(){ gl_FragColor = texture2D(t, vUv); }',
  depthTest: false, depthWrite: false,
}));
mood.uniforms.tPrev.value = prevRT.texture;
mood.capture = false;
const moodRender = mood.render.bind(mood);
mood.render = (r, wb, rb, dt, mask) => {
  if (mood.capture) {
    if (prevRT.width !== rb.width || prevRT.height !== rb.height) prevRT.setSize(rb.width, rb.height);
    copyQuad.material.uniforms.t.value = rb.texture;
    const old = r.getRenderTarget(); r.setRenderTarget(prevRT); copyQuad.render(r); r.setRenderTarget(old);
  }
  moodRender(r, wb, rb, dt, mask);
};
let stageKey = -1, cutAt = -1e9, capAt = -1e9;
const CUTS = [0.10, 0.22, 0.31, 0.40, 0.52, 0.89];
let flickEnd = 0, nextFlick = performance.now() + 3500, runK = 0, runPhase = 0, beatPhase = 0, tearEnd = 0, nextTear = performance.now() + 6000;
const ecg = document.getElementById('hudEcg'), ecgCtx = ecg && ecg.getContext('2d'), ecgBuf = new Float32Array(90), bpmEl = document.getElementById('hudBpm');
let ecgHead = 0, ecgAcc = 0, bpmShown = 0;

let W = 0, H = 0;
function resize(force) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!force && w === W && h === H) return;          // mobile URL-bar show/hide fires resize without a real size change
  W = w; H = h;
  renderer.setSize(W, H, false);
  composer.setSize(W, H);
  mood.uniforms.uRes.value.set(W, H);
  // portrait phones: the close-up stages (CPU, litho, sim, patterning, inside) widen the view so the subject
  // fits the narrow width; the wafer/stack stages already pull the camera back instead (see `fit`)
  const aspect = W / H, FIT = 0.8;
  camera.aspect = aspect;
  camera.fov = aspect < FIT
    ? THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2)) * FIT / aspect))
    : BASE_FOV;
  PORTRAIT_FOV = camera.fov;
  camera.updateProjectionMatrix();
}
addEventListener('resize', () => resize());
resize(true);

/* ------------------------------------------------------------------
   Camera path: monotone cubic (log distance) + Catmull-Rom (direction)
   so the flight never stops between levels.
   ------------------------------------------------------------------ */
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const nrm = (x, y, z) => V3(x, y, z).normalize();
const KF = [
  { p: 0.0, t: V3(Dc.x, 0, Dc.y), d: nrm(0.06, 1, 0.14), dist: 30 },          // the same die, now on its wafer
  { p: 0.09, t: V3(Wc.x, 40, Wc.y), d: nrm(0.5, 0.7, 0.85), dist: 640 },        // pull back: the whole wafer
  { p: 0.18, t: V3(Wc.x, 16, Wc.y + 20), d: nrm(0.3, 0.1, 1), dist: 250 },       // e-beam column landed, beam on
  { p: 0.32, t: V3((Wc.x + Dc.x) / 2, 0, (Wc.y + Dc.y) / 2), d: nrm(0.15, 0.5, 1), dist: 340 },
  { p: 0.44, t: V3(Dc.x, 0, Dc.y), d: nrm(0.3, 1, 0.55), dist: 36 },
  { p: 0.55, t: V3(Bc.x, 0, Bc.y), d: nrm(0.36, 1, 0.62), dist: 13.5 },
  { p: 0.665, t: V3(DEF.x - 0.009, 0.002, DEF.z), d: nrm(0.16, 0.42, 1), dist: 0.085 },
  { p: 0.77, t: V3(DEF.x, 0.0012, DEF.z), d: nrm(0.34, 0.36, 1), dist: 0.04 },
  { p: 0.845, t: V3(0, 0, 0), d: nrm(0.55, 0.85, 0.8), dist: 0.12 },
  { p: 0.97, t: V3(0, 0.007, 0), d: nrm(0.95, 0.62, 1.1), dist: 0.1 },
];
const LVL = ['PACKAGED CPU', 'WAFER · E-BEAM TOOL', 'LITHOGRAPHY', 'COMPUTATIONAL LITHO', 'PATTERNING', 'LAYER STACK', 'INSIDE THE CHIP'];
const LVL_P = [0, 0.22, 0.41, 0.515, 0.61, 0.82];
const NK = KF.length, PP = KF.map((k) => k.p), LD = KF.map((k) => Math.log(k.dist));
const SL = new Array(NK).fill(0);
{
  const dk = []; for (let i = 0; i < NK - 1; i++) dk.push((LD[i + 1] - LD[i]) / (PP[i + 1] - PP[i]));
  for (let i = 1; i < NK - 1; i++) {
    if (dk[i - 1] * dk[i] <= 0) continue;
    const h0 = PP[i] - PP[i - 1], h1 = PP[i + 1] - PP[i];
    const w1 = 2 * h1 + h0, w2 = h1 + 2 * h0;
    SL[i] = (w1 + w2) / (w1 / dk[i - 1] + w2 / dk[i]);
  }
}
const _t = new THREE.Vector3(), _d = new THREE.Vector3(), _a = new THREE.Vector3();
function cameraAt(p) {
  if (p <= PP[0]) return { target: _t.copy(KF[0].t), dir: _d.copy(KF[0].d), dist: KF[0].dist };
  if (p >= PP[NK - 1]) return { target: _t.copy(KF[NK - 1].t), dir: _d.copy(KF[NK - 1].d), dist: KF[NK - 1].dist };
  let i = 0; while (p > PP[i + 1]) i++;
  const hh = PP[i + 1] - PP[i], t = (p - PP[i]) / hh, t2 = t * t, t3 = t2 * t;
  const ld = (2 * t3 - 3 * t2 + 1) * LD[i] + (t3 - 2 * t2 + t) * hh * SL[i] + (-2 * t3 + 3 * t2) * LD[i + 1] + (t3 - t2) * hh * SL[i + 1];
  const dist = Math.exp(ld);
  const A = KF[i], B = KF[i + 1];
  const w = Math.abs(A.dist - B.dist) < 1e-9 ? t : (1 - dist / A.dist) / (1 - B.dist / A.dist);
  _t.lerpVectors(A.t, B.t, clamp(w, 0, 1));
  const P0 = KF[Math.max(0, i - 1)].d, P1 = A.d, P2 = B.d, P3 = KF[Math.min(NK - 1, i + 2)].d;
  _d.set(0, 0, 0)
    .addScaledVector(P1, 2)
    .addScaledVector(_a.copy(P2).sub(P0), t)
    .addScaledVector(_a.copy(P0).multiplyScalar(2).addScaledVector(P1, -5).addScaledVector(P2, 4).sub(P3), t2)
    .addScaledVector(_a.copy(P1).multiplyScalar(3).sub(P0).addScaledVector(P2, -3).add(P3), t3)
    .multiplyScalar(0.5).normalize();
  return { target: _t, dir: _d, dist };
}

/* ------------------------------------------------------------------
   Interaction + overlays
   ------------------------------------------------------------------ */
const mouse = { x: 0, y: 0, nx: 0, ny: 0, inside: false };
canvas.addEventListener('pointermove', (e) => {
  const r = canvas.getBoundingClientRect();
  mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top;
  mouse.nx = (mouse.x / r.width) * 2 - 1; mouse.ny = (mouse.y / r.height) * 2 - 1; mouse.inside = true;
});
canvas.addEventListener('pointerleave', () => { mouse.inside = false; mouse.nx = mouse.ny = 0; });

const caps = [...document.querySelectorAll('.cap')];
const ladder = [...document.querySelectorAll('.ladder li')];
const legend = document.getElementById('legend');
const hint = document.getElementById('scrollHint');
const hud = {
  level: document.getElementById('hudLevel'), fov: document.getElementById('hudFov'),
  mag: document.getElementById('hudMag'), probe: document.getElementById('hudProbe'),
};
const setText = (el, s) => { if (el && el.textContent !== s) el.textContent = s; };
const fmtLen = (mm) => mm >= 1 ? `${mm.toFixed(mm >= 10 ? 0 : 1)} mm` : mm * 1000 >= 1 ? `${(mm * 1000).toFixed(mm * 1000 >= 10 ? 0 : 1)} µm` : `${Math.round(mm * 1e6)} nm`;

function scrollP() {
  const r = hero.getBoundingClientRect();
  const range = r.height - innerHeight;
  return range > 0 ? clamp(-r.top / range, 0, 1) : 0;
}

const ray = new THREE.Raycaster();
const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const hitP = new THREE.Vector3();
let sp = scrollP(), last = performance.now(), pmx = 0, pmy = 0;
const yAxis = new THREE.Vector3(0, 1, 0);
const fogCol = new THREE.Color('#0e141d');
scene.fog = new THREE.Fog(fogCol, 1000, 4000);
waferMat.uniforms.uFogC.value = scene.fog.color;
scene.background = new THREE.Color('#0e141d');

// adaptive resolution: if frames run slow for a while, render fewer pixels
let slowAcc = 0, fastAcc = 0;
const DPR_MAX = dpr, DPR_MIN = lite ? 0.7 : 1;
function adaptDpr(rawDt) {
  if (rawDt > 200) return;                                  // tab switch / hitch, ignore
  slowAcc = rawDt > 26 ? slowAcc + 1 : Math.max(0, slowAcc - 2);
  fastAcc = rawDt < 15 ? fastAcc + 1 : 0;
  let next = dpr;
  if (slowAcc > 45 && dpr > DPR_MIN) { next = Math.max(DPR_MIN, dpr - 0.15); slowAcc = 0; }
  else if (fastAcc > 240 && dpr < DPR_MAX) { next = Math.min(DPR_MAX, dpr + 0.1); fastAcc = 0; }
  if (next !== dpr) { dpr = next; renderer.setPixelRatio(dpr); composer.setPixelRatio(dpr); resize(true); }
}

function frame(now) {
  requestAnimationFrame(frame);
  const rawDt = now - last;
  const dt = Math.min(64, rawDt); last = now;
  const tp = scrollP();
  // how fast the visitor is "running" through the story (scroll speed), smoothed
  runK += (clamp(Math.abs(tp - sp) * 55, 0, 1) - runK) * (1 - Math.exp(-dt / 220));
  sp = reduceMotion ? tp : sp + (tp - sp) * (1 - Math.exp(-dt / 140));
  if (Math.abs(tp - sp) < 1e-6) sp = tp;
  if (hero.getBoundingClientRect().bottom <= 0) return;
  const pRaw = sp;
  // CPU 0–10% · die→wafer 10–20% · litho 20–32% · etching 32–46% · SEM 46–62% · stack 62–86% · inside 86–100%
  const p = pRaw < 0.22 ? lerp(0, 0.20, clamp((pRaw - 0.10) / 0.12, 0, 1))   // die → whole wafer → e-beam machine lands, beam on
          : lerp(0.83, 1, clamp((pRaw - 0.52) / 0.34, 0, 1));          // straight into the layer stack (SEM stage removed)

  pmx += (mouse.nx - pmx) * (1 - Math.exp(-dt / 280)); pmy += (mouse.ny - pmy) * (1 - Math.exp(-dt / 280));
  const cam = cameraAt(p);
  const dir = cam.dir.clone();
  const heroK = sstep(0.05, 0.09, p) * (1 - sstep(0.1, 0.16, p));
  const endK = sstep(0.8, 0.95, p);
  const orbit = reduceMotion ? 0 : 0.22 * Math.sin(now * 0.00011) * heroK + 0.3 * Math.sin(now * 0.00014) * endK;
  dir.applyAxisAngle(yAxis, orbit - pmx * (0.16 * heroK + 0.05 + 0.15 * endK));
  dir.y += pmy * (0.1 * heroK + 0.04); dir.normalize();

  camera.fov = BASE_FOV;
  const aspect = W / H;
  const fit = aspect < 1 ? Math.min(2.1, 0.95 / aspect) : 1;
  const dive = sstep(0.84, 0.868, sp);                        // fly into the stack before the cut inside the chip
  const dist = cam.dist * fit * lerp(1, 0.32, dive * dive);
  camera.position.copy(cam.target).addScaledVector(dir, dist);
  camera.near = dist * 0.02; camera.far = dist * 60 + 4000;
  camera.lookAt(cam.target);
  const shift = aspect > 1.1 ? 0.13 * sstep(0.06, 0.12, p) * (1 - 0.45 * sstep(0.8, 0.95, p)) : 0;
  if (shift > 0.001) camera.setViewOffset(W, H, -W * shift, 0, W, H); else camera.clearViewOffset();
  camera.updateProjectionMatrix();

  // atmospheric depth: fog scales with the zoom level
  // SEM world: fade through a gray "whiteout" in and out, like the reference cut
  const semK = 0;   // SEM stage removed
  const flash = 1 - Math.abs(2 * semK - 1);
  scene.fog.color.copy(DARK).lerp(SEMGRAY, semK);
  scene.background.copy(scene.fog.color);
  scene.fog.near = dist * lerp(1.3, 0.04, flash); scene.fog.far = dist * lerp(4.8, 0.7, flash);
  hemi.intensity = lerp(0.35, 1.5, semK);
  micro.intensity = lerp(2.3, 1.7, semK);
  waferMat.uniforms.uFogN.value = scene.fog.near; waferMat.uniforms.uFogF.value = scene.fog.far;

  // chip surface extrudes into 3D, then the stack lifts out of its pit and explodes
  const rise = sstep(0.78, 0.83, p);
  const e = sstep(0.87, 0.97, p);
  field.root.visible = stack.root.visible = rise > 0.001;
  field.inner.position.y = -7 * (1 - rise);
  stack.inner.position.y = -7 * (1 - rise) + 6.5 * sstep(0, 0.45, e);
  stack.layers.forEach((L) => { L.position.y = sstep(0.3, 1, e) * L.userData.level * 0.85; });
  waferMat.uniforms.uDim.value = 0.6 * rise;
  waferMat.uniforms.uSink.value = sstep(0.76, 0.8, p);
  waferMat.uniforms.uDifK.value = lerp(1, 0.3, clamp(Math.log(13.5 / dist) / Math.log(13.5 / 0.15), 0, 1));
  waferMat.uniforms.uPit.value = e > 0.001 ? 0.0122 : 0;

  // wafer-map probe
  let probe = '—';
  waferMat.uniforms.uHoverOn.value = 0;
  if (mouse.inside && dist > 40 && pRaw >= 0.10 && pRaw < 0.22) {
    ray.setFromCamera({ x: mouse.nx, y: -mouse.ny }, camera);
    if (ray.ray.intersectPlane(ground, hitP) && Math.hypot(hitP.x - Wc.x, hitP.z - Wc.y) < WAFER_R - 3) {
      const gx = Math.floor((hitP.x - Dc.x) / PITCH_MM + 0.5), gz = Math.floor((hitP.z - Dc.y) / PITCH_MM + 0.5);
      waferMat.uniforms.uHover.value.set(gx, gz);
      waferMat.uniforms.uHoverOn.value = 1;
      probe = `DIE [${gx},${gz}] · BIN 1 PASS`;
    }
  } else if (mouse.inside) {
    probe = 'x/y locked to target';
  }

  // ---- 07: inside the chip (hard cut hidden under a fade to black) ----
  const inK = sstep(0.862, 0.918, pRaw);
  const iq = sstep(0.888, 1, pRaw);                     // the heat-filled aisle is the ending
  const pkMode = false, flash2 = 0;
  let hudDist = dist;
  const blackFlash = 0;   // crossfade replaces the old fade to black
  const inMode = inK > 0.5;
  inside.root.visible = inMode && !pkMode;
  wafer.visible = edge.visible = tool.visible = !pkMode;
  if (blackFlash > 0.001 && !inMode) {
    scene.fog.color.lerp(INK, blackFlash); scene.background.copy(scene.fog.color);
    scene.fog.near = dist * lerp(1.3, 0.05, blackFlash); scene.fog.far = dist * lerp(4.8, 0.45, blackFlash);
  }
  if (inMode && !pkMode) {
    field.root.visible = false; stack.root.visible = false; sem.root.visible = false;
    const heat = sstep(0.55, 1, iq);
    const U = 0.001;
    const camZ = lerp(4, -9, sstep(0.15, 1, iq));
    const sway = reduceMotion ? 0 : Math.sin(now * 0.0004) * 0.12;
    const settle = sstep(0, 0.48, iq);                        // 0 = matches the stack shot, 1 = down in the aisle
    const s2 = settle * settle * (3 - 2 * settle);
    camera.clearViewOffset(); camera.fov = PORTRAIT_FOV;
    // start pose: same direction the stack was viewed from (0.95, 0.62, 1.1), a few µm above the transistors
    const sx = 4.6, sy = 10.5, sz = 9.5, stx = 0, sty = 1.2, stz = -0.5;   // above the metal ceiling, looking down through it
    camera.position.set(lerp(sx, sway + pmx * 0.2, s2) * U, lerp(sy, 1.45, s2) * U, lerp(sz, camZ, s2) * U);
    camera.lookAt(lerp(stx, Math.sin(iq * 3) * 0.3, s2) * U, lerp(sty, 1.9, s2) * U + pmy * -0.0002 * s2, lerp(stz, camZ - 6, s2) * U);
    camera.near = 0.00004; camera.far = 0.2; camera.updateProjectionMatrix();
    scene.fog.color.copy(INK).lerp(HEATFOG, heat * 0.8);
    if (blackFlash > 0.001) scene.fog.color.lerp(INK, blackFlash);
    scene.background.copy(scene.fog.color);
    scene.fog.near = lerp(0.004, 0.0003, blackFlash); scene.fog.far = lerp(0.02, 0.0025, blackFlash);
    hemi.intensity = 0.5; micro.intensity = 1.6;
    inside.floorMat.emissiveIntensity = heat * 0.55; inside.blockMat.emissiveIntensity = heat * 0.35;
    // switches flick on and off
    if (now - lastFlick > (reduceMotion ? 600 : 90)) {
      lastFlick = now;
      for (let k = 0; k < 14; k++) { const g = Math.floor(Math.random() * inside.gates.length); inside.gateMesh.setColorAt(g, Math.random() < 0.5 ? inside.ON : inside.OFF); }
      inside.gateMesh.instanceColor.needsUpdate = true;
    }
    // current climbs the vias, then runs along the ceiling
    const CE = inside.CEIL;
    inside.parts.forEach((pt, k) => {
      const t = (now * 0.001 * pt.sp + pt.ph) % 1;
      // ride the pillar's face that looks into the aisle, then run just under the ceiling metal
      let x = pt.p.x - Math.sign(pt.p.x) * 0.11, y, z = pt.p.z + 0.11;
      if (t < 0.6) y = lerp(0.45, CE - 0.05, t / 0.6); else { y = CE - 0.06; x -= Math.sign(pt.p.x) * ((t - 0.6) / 0.4) * 2.5; }
      inside.pos[k * 3] = x; inside.pos[k * 3 + 1] = y; inside.pos[k * 3 + 2] = z;
    });
    inside.pg.attributes.position.needsUpdate = true;
    inside.pm.opacity = sstep(0.12, 0.3, iq);
    inside.labels.sw.material.opacity = sstep(0.25, 0.35, iq) * (1 - sstep(0.55, 0.62, iq));
    inside.labels.cur.material.opacity = sstep(0.42, 0.52, iq) * (1 - sstep(0.72, 0.8, iq));
    inside.labels.heat.material.opacity = sstep(0.7, 0.8, iq);
    if (flash2 > 0.001) {
      scene.fog.color.lerp(INK, flash2); scene.background.copy(scene.fog.color);
      scene.fog.near = lerp(scene.fog.near, 0.0003, flash2); scene.fog.far = lerp(scene.fog.far, 0.0025, flash2);
    }
    hudDist = 0.012;
    waferMat.uniforms.uFogN.value = scene.fog.near; waferMat.uniforms.uFogF.value = scene.fog.far;
  }

  // ---- e-beam column, hero beam, multibeam, SEM scan ----
  const lift = 55 + (1 - sstep(0.05, 0.11, p)) * 845 + sstep(0.2, 0.31, p) * 1300;   // hovers 55 mm up so the beams show   // descends onto the wafer, later lifts away
  column.position.y = lift;
  column.visible = lift < 1250;
  const hb = sstep(0.105, 0.13, p) * (1 - sstep(0.27, 0.31, p));                // main beam fires once the tool has landed
  heroBeam.material.uniforms.uOpacity.value = hb * (0.85 + 0.15 * Math.sin(now * 0.02));
  heroBeam.scale.y = 20 + lift; heroBeam.visible = hb > 0.001;
  heroGlow.material.opacity = hb; heroGlow.visible = hb > 0.001;
  const mb = sstep(0.115, 0.185, p), mbOut = 1 - sstep(0.41, 0.42, p);          // inspection beams rain onto the dies
  const gK = sstep(0.22, 0.30, p) * mbOut;
  graph.mesh.visible = gK > 0.001;
  graph.mat.uniforms.uRise.value = gK; graph.mat.uniforms.uTime.value = now * 0.001;
  multi.g.visible = mb > 0.001 && mbOut > 0.001;
  for (const it of multi.items) {
    const v = sstep(it.t0, it.t0 + 0.12, mb) * mbOut;
    const pulse = it.red ? 0.75 + 0.25 * Math.sin(now * 0.008) : 1;
    it.frame.material.opacity = v * 0.9 * pulse;
    it.fill.material.opacity = v * (it.red ? 0.3 : 0.08) * pulse;
    if (it.beam) { it.beam.material.uniforms.uOpacity.value = v * (it.red ? 1 : 0.7); it.beam.position.y = it.frame.position.y + (1 - sstep(0, 0.7, v)) * 320; }
    it.frame.position.y = it.baseY + (1 - sstep(0.5, 1, v)) * 12;
  }
  sem.root.visible = semK > 0.001;
  if (sem.root.visible) {
    const scan = sstep(0.645, 0.775, p);
    const bx = lerp(sem.dx - 20, sem.dx + 5, scan) + (reduceMotion ? 0 : Math.sin(now * 0.0021) * 0.35);
    sem.beam.position.set(bx, 0, sem.dz); sem.spot.position.set(bx, 0.35, sem.dz);
    sem.beam.material.uniforms.uOpacity.value = semK * (0.9 + 0.1 * Math.sin(now * 0.03));
    sem.spot.material.opacity = semK;
    const near = Math.exp(-(((bx - sem.dx) / 1.6) ** 2));
    const found = sstep(sem.dx - 0.6, sem.dx + 1.8, bx);
    sem.defMat.emissiveIntensity = 2.2 * near + 0.5 * found;
    const blink = 0.8 + 0.2 * Math.sin(now * 0.009);
    sem.redMat.opacity = found * semK * blink;
    sem.redFill.material.opacity = found * semK * 0.16 * blink;
    sem.redGlow.material.opacity = found * semK * 0.8;
  }

  // ---- ASML-inspired opening: CPU → light through lenses → blurry→sharp, before stage 01 ----
  const cpuMode = pRaw < 0.10, lensMode = pRaw >= 0.22 && pRaw < 0.31, simMode = pRaw >= 0.31 && pRaw < 0.40, patMode = pRaw >= 0.40 && pRaw < 0.52;
  graph.mesh.visible = false;   // heat-map graph stays removed; the inspection beams are back
  const preMode = cpuMode || lensMode || simMode || patMode;
  if (preMode || pRaw >= 0.22) column.visible = heroBeam.visible = heroGlow.visible = false;   // e-beam only over the wafer
  const bump = () => 0;   // stage cuts now crossfade (see mood pass) instead of dipping to black
  const fA = bump(0.085, 0.115), fB = bump(0.205, 0.235), fC = bump(0.295, 0.325), fE = bump(0.385, 0.415), fD = bump(0.51, 0.532);   // CPU→wafer, wafer→litho, litho→sim, sim→pattern, pattern→stack
  cpu.g.visible = cpuMode; litho.root.visible = lensMode; pattern.root.visible = patMode; simStage.root.visible = simMode;
  if (simUI) simUI.style.opacity = simMode ? (sstep(0.315, 0.335, pRaw) * (1 - sstep(0.385, 0.40, pRaw))).toFixed(3) : '0';
  if (preMode) {
    wafer.visible = edge.visible = tool.visible = column.visible = false;
    heroBeam.visible = heroGlow.visible = false; multi.g.visible = false;
    field.root.visible = stack.root.visible = sem.root.visible = inside.root.visible = false;
    camera.clearViewOffset(); camera.fov = PORTRAIT_FOV;
    let flash = 0, cd = 100;
    const look = _q1;
    if (cpuMode) {
      // push in from the motherboard to a top-down close-up of the die (it then dissolves to the same die on its wafer)
      const q = sstep(0, 0.10, pRaw), e = q * q * (3 - 2 * q);
      cd = lerp(230, 28, Math.pow(e, 1.2));
      const dir = _q2.set(lerp(0.34, 0.06, e) - pmx * 0.05, 1, lerp(0.9, 0.14, e)).normalize();
      dir.applyAxisAngle(yAxis, reduceMotion ? 0 : Math.sin(now * 0.00012) * 0.15 * (1 - e));
      look.set(CPU_AT.x, 7.9, CPU_AT.z);
      // alive: signals race along traces and bond wires, the die breathes, LEDs blink
      const tS = reduceMotion ? 0 : now * 0.001;
      cpu.traceMat.uniforms.uTime.value = tS; cpu.wireGlowMat.uniforms.uTime.value = tS;
      cpu.dieMat.emissiveIntensity = 0.14 + (reduceMotion ? 0 : 0.1 * (0.5 + 0.5 * Math.sin(now * 0.0025)));
      cpu.leds.forEach((l) => { const on = reduceMotion ? 1 : (Math.sin(now * 0.001 * l.sp + l.ph) > -0.2 ? 1 : 0.15); l.led.material.opacity = 1; l.led.visible = on > 0.5; l.halo.material.opacity = on * 0.9; });
      camera.position.copy(look).addScaledVector(dir, cd);
      scene.fog.color.copy(INK);
      flash = fA;
    } else if (lensMode) {
      const q = sstep(0.22, 0.31, pRaw), e = q * q * (3 - 2 * q);
      const ex = sstep(0.05, 0.5, q);
      litho.items.forEach((it) => it.obj.position.set(0, lerp(it.yC, it.yE, ex), 0));
      const yL = litho.items[1].obj.position.y;
      const on = sstep(0.3, 0.6, q) * (reduceMotion ? 1 : 0.92 + 0.08 * Math.sin(now * 0.01));
      litho.shaft.position.set(0, yL, 0); litho.shaft.scale.set(23, 420 - yL, 23);
      litho.cone.position.set(0, 0.6, 0); litho.cone.scale.set(23, yL - 0.6, 23);
      litho.shaft.material.uniforms.uOpacity.value = on * 0.42;
      litho.cone.material.uniforms.uOpacity.value = on * 0.5 * sstep(0.45, 0.7, q);
      litho.spot.position.set(0, 1.2, 0); litho.spot.material.opacity = sstep(0.55, 0.75, q);
      const ys = [0, litho.items[2].obj.position.y, litho.items[4].obj.position.y, 330];
      litho.labels.forEach((s, i) => { s.position.set(48, ys[i], 0); s.material.opacity = sstep(0.5, 0.62, q); });
      litho.axis.localToWorld(look.set(0, 115, 0));
      cd = lerp(640, 520, e);
      const dir = _q2.set(0.1, 0.22, 1).normalize().applyAxisAngle(yAxis, lerp(-0.35, 0.3, e) - pmx * 0.08);
      camera.position.copy(look).addScaledVector(dir, cd);
      scene.fog.color.copy(STUDIO);
      flash = Math.max(fB, fC);
    } else if (simMode) {
      // simulate before printing: the pattern rises as a glowing wireframe; optimise source → mask → wavefront
      const q = sstep(0.31, 0.40, pRaw), e = q * q * (3 - 2 * q);
      simStage.mat.uniforms.uRise.value = sstep(0.05, 0.35, q);
      simStage.mat.uniforms.uOpt.value = sstep(0.4, 0.95, q);
      simStage.mat.uniforms.uTime.value = now * 0.001;
      simStage.pm.opacity = sstep(0.2, 0.4, q); simStage.lm.opacity = 0.18 * sstep(0.2, 0.4, q); simStage.cm.opacity = 0.7 * sstep(0.05, 0.2, q);
      simStage.points.position.y = (reduceMotion ? 0 : Math.sin(now * 0.0008) * 1.5) + q * 6;
      simBtns.forEach((b, i) => b.classList.toggle('on', q > 0.42 + i * 0.17));
      look.set(SIM_AT.x, 6, SIM_AT.z - 6);
      cd = lerp(345, 300, e);
      const dir = _q2.set(0.0, 0.8, 1).normalize().applyAxisAngle(yAxis, lerp(-0.12, 0.12, e) - pmx * 0.06);
      camera.position.copy(look).addScaledVector(dir, cd);
      scene.fog.color.set('#020409');
      flash = Math.max(fC, fE);
    } else {
      const q = sstep(0.40, 0.52, pRaw), e = q * q * (3 - 2 * q);
      const scan = lerp(-0.06, 1.06, sstep(0.08, 0.66, q));
      pattern.mat.uniforms.uScan.value = scan;
      pattern.mat.uniforms.uTime.value = now * 0.001;
      pattern.mat.uniforms.uCu.value = sstep(0.72, 0.9, q);
      const bx = (scan - 0.5) * 160;
      const on = sstep(0.03, 0.1, q) * (1 - sstep(0.64, 0.72, q));
      pattern.beam.position.set(bx, 0, 0); pattern.beam.material.opacity = on * 0.75;
      pattern.spot.position.set(bx, 0.2, 0); pattern.spot.material.opacity = on;
      const gray = 1;
      const tilt = sstep(0.7, 1, q);                                         // turn toward the angle the layer stack is seen from
      look.set(PAT_AT.x, 4, PAT_AT.z - 4);
      cd = lerp(lerp(250, 205, sstep(0, 0.7, q)), 120, tilt);
      const dir = _q2.set(lerp(0.14, 0.55, tilt), lerp(0.62, 0.85, tilt), lerp(1, 0.8, tilt)).normalize().applyAxisAngle(yAxis, lerp(-0.2, 0.1, sstep(0, 0.7, q)) - pmx * 0.06);
      camera.position.copy(look).addScaledVector(dir, cd);
      scene.fog.color.copy(INK).lerp(STUDIO, gray);
      flash = Math.max(fE, fD);
    }
    camera.lookAt(look);
    camera.near = cd * 0.02; camera.far = cd * 60 + 50; camera.updateProjectionMatrix();
    if (flash > 0.001) scene.fog.color.lerp(INK, flash);
    scene.background.copy(scene.fog.color);
    scene.fog.near = lerp(cd * 2.2, cd * 0.05, flash); scene.fog.far = lerp(cd * 8, cd * 0.5, flash);
    hemi.intensity = cpuMode ? 0.45 : 1.0;
    hudDist = cd;
  } else if (Math.max(fA, fB, fD) > 0.001 && !inMode) {
    const fm = Math.max(fA, fB, fD);
    scene.fog.color.lerp(INK, fm); scene.background.copy(scene.fog.color);
    scene.fog.near = lerp(scene.fog.near, dist * 0.05, fm); scene.fog.far = lerp(scene.fog.far, dist * 0.5, fm);
    waferMat.uniforms.uFogN.value = scene.fog.near; waferMat.uniforms.uFogF.value = scene.fog.far;
  }
  // cinematic depth of field over the chrome interconnect city around the stack
  const dofK = (preMode || inMode) ? 0 : sstep(0.55, 0.58, pRaw) * (1 - sstep(0.845, 0.862, pRaw));
  bokeh.enabled = !lite && dofK > 0.01;
  if (bokeh.enabled) {
    bokeh.uniforms.focus.value = dist;
    bokeh.uniforms.aperture.value = (0.006 / dist) * dofK;
    bokeh.uniforms.maxblur.value = 0.011 * dofK;
  }

  // ---- survival-horror mood + running camera ----
  mood.uniforms.uTime.value = now * 0.001;
  // stage crossfade
  const key = inMode ? 6 : cpuMode ? 0 : pRaw < 0.22 ? 1 : lensMode ? 2 : simMode ? 3 : patMode ? 4 : 5;
  if (stageKey !== -1 && key !== stageKey && now - capAt < 200) cutAt = now;   // only fade from a fresh held frame
  stageKey = key;
  const fadeT = clamp((now - cutAt) / (reduceMotion ? 250 : 650), 0, 1);
  mood.uniforms.uMix.value = 1 - fadeT * fadeT * (3 - 2 * fadeT);
  mood.capture = fadeT >= 1 && CUTS.some((c) => Math.abs(pRaw - c) < 0.035);
  if (mood.capture) capAt = now;
  // heartbeat: resting ~64 bpm, climbs toward ~150 while you run
  const bpm = 64 + 86 * runK;
  beatPhase += dt * bpm / 60000;
  const bp = beatPhase % 1;
  const beat = Math.exp(-Math.pow((bp - 0.05) / 0.035, 2)) + 0.6 * Math.exp(-Math.pow((bp - 0.2) / 0.04, 2));
  if (!reduceMotion) {
    runPhase += dt * (0.006 + 0.014 * runK);
    camera.rotateX(Math.sin(runPhase * 2) * 0.009 * runK + beat * 0.0012);   // footstep bob + pulse
    camera.rotateZ(Math.sin(runPhase) * 0.013 * runK);                      // shoulder sway
    camera.rotateY(Math.sin(runPhase * 0.5 + 1.3) * 0.005 * runK);
    if (now > nextFlick) {                                                  // lights fail, sometimes twice
      flickEnd = now + 70 + Math.random() * 300;
      nextFlick = Math.random() < 0.35 ? flickEnd + 120 + Math.random() * 160 : now + 3000 + Math.random() * 6000;
    }
    mood.uniforms.uFlicker.value = now < flickEnd ? 0.35 + Math.random() * 0.45 : 1;
    if (now > nextTear) { tearEnd = now + 80 + Math.random() * 140; nextTear = now + 5000 + Math.random() * 9000; }
    mood.uniforms.uTear.value = now < tearEnd ? 1 : 0;
    mood.uniforms.uAlarm.value = 0.2 + 0.3 * runK;
    mood.uniforms.uRun.value = runK;
    mood.uniforms.uBeat.value = beat;
  } else { mood.uniforms.uFlicker.value = 1; mood.uniforms.uAlarm.value = 0.08; mood.uniforms.uRun.value = 0; mood.uniforms.uBeat.value = 0; mood.uniforms.uTear.value = 0; }
  // HUD ECG trace
  if (ecgCtx) {
    ecgAcc += dt;
    while (ecgAcc > 22) { ecgAcc -= 22; ecgBuf[ecgHead] = beat; ecgHead = (ecgHead + 1) % ecgBuf.length; }
    const w = ecg.width, h = ecg.height, hot = runK > 0.45;
    ecgCtx.clearRect(0, 0, w, h);
    ecgCtx.strokeStyle = hot ? '#ff4d4d' : '#7dffb0'; ecgCtx.lineWidth = 1.5; ecgCtx.shadowColor = ecgCtx.strokeStyle; ecgCtx.shadowBlur = 4;
    ecgCtx.beginPath();
    for (let i = 0; i < ecgBuf.length; i++) {
      const v = ecgBuf[(ecgHead + i) % ecgBuf.length], x = (i / (ecgBuf.length - 1)) * w, y = h * 0.62 - v * h * 0.5;
      i ? ecgCtx.lineTo(x, y) : ecgCtx.moveTo(x, y);
    }
    ecgCtx.stroke();
    const b = Math.round(bpm);
    if (bpmEl && b !== bpmShown) { bpmShown = b; bpmEl.textContent = b + ' BPM'; bpmEl.parentElement.classList.toggle('hot', hot); }
  }
  composer.render();
  adaptDpr(rawDt);

  caps.forEach((c) => {
    const i = +c.dataset.in, o = +c.dataset.out;
    const v = sstep(i, i + 0.03, pRaw) * (1 - sstep(o - 0.03, o, pRaw));
    c.style.opacity = v.toFixed(3);
    c.style.transform = `translateY(${((1 - v) * 18).toFixed(1)}px)`;
    c.style.visibility = v < 0.01 ? 'hidden' : 'visible';
    c.style.pointerEvents = v > 0.6 ? 'auto' : 'none';
  });
  if (hint) hint.style.opacity = (1 - sstep(0.004, 0.02, pRaw)).toFixed(3);
  let lvl = 0; for (let i = 0; i < LVL_P.length; i++) if (p >= LVL_P[i]) lvl = i;
  if (inK > 0.5) lvl = 6;
  lvl = cpuMode ? 0 : inMode ? 6 : lensMode ? 2 : simMode ? 3 : patMode ? 4 : pRaw < 0.22 ? 1 : 5;
  ladder.forEach((li, i) => { li.classList.toggle('on', i === lvl); li.classList.toggle('done', i < lvl); });
  if (legend) legend.classList.toggle('show', lvl === 5 || lvl === 6);
  const fov = 2 * hudDist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  setText(hud.level, LVL[lvl]);
  setText(hud.fov, fmtLen(fov));
  setText(hud.mag, '×' + Math.max(1, Math.round(300 / fov)).toLocaleString());
  setText(hud.probe, probe);
}

if (loader) { loader.classList.add('done'); setTimeout(() => loader.remove(), 900); }
requestAnimationFrame(frame);
if (/[?&]debug(&|=|$)/.test(location.search)) window.__dbg = { renderer, scene, lite, getDpr: () => dpr, mood };   // open with ?debug to inspect render stats

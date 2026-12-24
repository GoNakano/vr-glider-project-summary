import { createCommon, CITY_PHASE, GROUND_Y, wrapU, clamp, smooth, makeRandom } from './common.js';
import { createSky } from './sky.js';
import { createNature } from './nature.js';
import { createCity } from './city.js';
import { buildEnv, createGlider } from './glider.js';

const TONE = 'ACESFilmic'; // ACESFilmic / AgX / Neutral
const EXPOSURE = 1.1;
const VIEW = {
  portrait: { x: 0.50, y: 0.56, horizon: 0.27, span: 0.86, distance: 17 },
  wide:     { x: 0.64, y: 0.61,  horizon: 0.275,  span: 0.48, distance: 10.4 },
  pitchLag: 0.105, turnLag: 0.19, turn: 0.72, roll: 0.14,
  cruise: 24, fovChange: 0.038, fallbackSpan: 13.5,
};
const DESKTOP = { pixels: 2400000, dpr: 2, fps: 45, map: 4096, width: 424, height: 352, front: 147 };
const MOBILE = { pixels: 900000, dpr: 2, fps: 28, map: 1536, width: 266, height: 226, front: 86 };
const mix = (a, b, t) => a + (b - a) * t;

function makeChase(THREE, camera, object) {
  const bounds = new THREE.Box3().setFromObject(object);
  const span = bounds.max.x - bounds.min.x;
  const wings = Number.isFinite(span) && span > 0 ? span : VIEW.fallbackSpan;
  let distance = 0, halfFov = 0, tilt = 0, pitch = 0, turn = 0, bank = 0;
  let ready = false;

  function resize(width, height) {
    const aspect = width / height;
    const k = smooth(0.72, 1.98, aspect);
    const frame = key => mix(VIEW.portrait[key], VIEW.wide[key], k);
    const y = frame('y');
    // 翼端は胴の中心より少し手前にある。
    const focal = wings / (2 * frame('span') * aspect);
    distance = clamp(clamp(frame('distance'), focal / 0.86 + 0.55, focal / 0.285 + 0.55), 9, 32);
    halfFov = focal / (distance - 0.55);
    tilt = Math.atan(2 * halfFov * (y - frame('horizon')));
    camera.fov = 2 * Math.atan(halfFov) * 180 / Math.PI;
    camera.setViewOffset(width, height, (0.5 - frame('x')) * width, (0.5 - y) * height, width, height);
  }

  function update(flight, dt) {
    const snap = !ready || dt <= 0;
    const follow = snap ? 1 : -Math.expm1(-dt / VIEW.turnLag);
    pitch = mix(pitch, flight.pitch, snap ? 1 : -Math.expm1(-dt / VIEW.pitchLag));
    turn = mix(turn, flight.heading, follow);
    bank = mix(bank, flight.bank, follow);
    ready = true;
    const speed = clamp((flight.speed - VIEW.cruise) / 15, -1, 1);
    const fov = 2 * Math.atan(halfFov * (1 + speed * VIEW.fovChange)) * 180 / Math.PI;
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    // 視線と後退方向を同じ回転から作り、急降下でも機体を画面内に保つ。
    // 小さな上下では視線を残し、空と地平を画面に保つ。大きく傾いたら遅れて付いていく。
    const look = pitch - 0.09 * Math.tanh(pitch * 0.3 / 0.09);
    camera.rotation.set(look - tilt, -turn * VIEW.turn, bank * VIEW.roll, 'YXZ');
    camera.position.set(0, 0, distance).applyQuaternion(camera.quaternion);
    camera.position.x += flight.x;
    camera.position.y += flight.height;
    camera.updateMatrixWorld();
  }
  return { resize, update };
}

function makeLight(C, scene, profile) {
  const { THREE, renderer, atmo, sunDir } = C;
  const sky = atmo.uSkyLow.value.clone().lerp(atmo.uSkyMid.value, 0.19);
  const ground = atmo.uSunCol.value.clone().lerp(atmo.uHaze.value, 0.34).multiplyScalar(0.36);
  const fill = new THREE.HemisphereLight(sky, ground, C.SKY_INTENSITY);
  const sun = new THREE.DirectionalLight(atmo.uSunCol.value, C.SUN_INTENSITY);
  scene.add(fill, sun, sun.target);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  sun.castShadow = true;
  const shadow = sun.shadow;
  const { width, height, front } = profile;
  const lightCam = shadow.camera;
  lightCam.left = -width / 2;
  lightCam.right = width / 2;
  lightCam.top = height / 2;
  lightCam.bottom = -height / 2;
  lightCam.near = 5;
  lightCam.far = 710;
  lightCam.updateProjectionMatrix();
  const right = new THREE.Vector3().crossVectors(lightCam.up, sunDir).normalize();
  const up = new THREE.Vector3().crossVectors(sunDir, right);

  function resolution(size) {
    shadow.mapSize.set(size, size);
    const texel = width / size;
    shadow.bias = -0.22 * texel / (lightCam.far - lightCam.near);
    shadow.normalBias = 0.54 * texel;
    shadow.radius = 1.35;
  }
  resolution(Math.min(profile.map, renderer.capabilities.maxTextureSize));

  function update(travel) {
    // 周回前後で同じ格子になるよう、折り返す前の累積距離を投影する。
    const dx = width / shadow.mapSize.x, dy = height / shadow.mapSize.y;
    const u = travel * right.z, v = travel * up.z;
    const center = sun.target.position.set(0, GROUND_Y + 20, -front);
    center.addScaledVector(right, u - Math.round(u / dx) * dx);
    center.addScaledVector(up, v - Math.round(v / dy) * dy);
    sun.position.copy(center).addScaledVector(sunDir, 350);
  }
  update(0);

  function lower() {
    if (!sun.castShadow) return;
    shadow.map?.dispose();
    shadow.map = null;
    if (shadow.mapSize.x > profile.map / 2) {
      resolution(Math.floor(shadow.mapSize.x / 2));
    } else {
      sun.castShadow = false;
      renderer.shadowMap.enabled = false;
    }
  }
  return { sun, update, lower };
}

// 受け側だけで影の外周をぼかす。共通材質の拡張は先に通す。
function fadeShadowEdges(THREE, scene) {
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  const softened = chunk.replace(/float\s+getShadow\s*\([^)]*\)\s*\{/g, header => {
    if (!header.includes('shadowIntensity') || !header.includes('shadowCoord')) return header;
    return header + `
      vec2 stageUV = shadowCoord.xy / max(shadowCoord.w, 0.0001);
      vec2 stageEdge = min(stageUV, vec2(1.0) - stageUV);
      shadowIntensity *= smoothstep(0.005, 0.105, min(stageEdge.x, stageEdge.y));
    `;
  });
  const seen = new Set();
  function apply(material) {
    if (!material || seen.has(material)) return;
    seen.add(material);
    const original = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.onBeforeCompile = function (shader, renderer) {
      original.call(this, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmap_pars_fragment>', softened);
    };
    material.customProgramCacheKey = () => key + '|stageShadow';
  }
  scene.traverse(obj => {
    if (!obj.receiveShadow) return;
    if (Array.isArray(obj.material)) obj.material.forEach(apply);
    else apply(obj.material);
  });
}

function makeGates(C, scene, course) {
  const { THREE, mobile, atmo } = C;
  const { COURSE, LAP_LEN, laneAt } = course;
  const count = COURSE.length;
  const gates = COURSE.map(g => ({
    x: laneAt(g.distance).x, y: g.height, radius: g.radius, distance: g.distance,
    flashTime: -Infinity, z: 0, behind: false,
  }));
  const segments = mobile ? 48 : 192;
  const geo = new THREE.InstancedBufferGeometry();
  const vertices = [], turns = [], indices = [];
  for (let i = 0; i <= segments; i++) {
    const a = i * Math.PI * 2 / segments;
    const x = Math.cos(a), y = Math.sin(a), j = i * 2;
    vertices.push(x, y, -1, x, y, 1);
    turns.push(i / segments, i / segments);
    if (i < segments) indices.push(j, j + 1, j + 2, j + 2, j + 1, j + 3);
  }
  const centers = new THREE.InstancedBufferAttribute(new Float32Array(count * 8), 4).setUsage(THREE.DynamicDrawUsage);
  const styles = new THREE.InstancedBufferAttribute(new Float32Array(count * 6), 3).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('aTurn', new THREE.Float32BufferAttribute(turns, 1));
  geo.setAttribute('aGate', centers);
  geo.setAttribute('aStyle', styles);
  geo.setIndex(indices);
  geo.instanceCount = 0;
  const uniforms = { ...atmo, uPixels: { value: 1 } };
  const ring = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    vertexShader: `
      attribute vec4 aGate;
      attribute vec3 aStyle;
      attribute float aTurn;
      uniform float uPixels;
      varying vec3 vRadial, vStyle, vWorld;
      varying float vTurn, vDepth;
      void main() {
        vec3 p = aGate.xyz;
        float d = -(modelViewMatrix * vec4(p, 1.0)).z;
        float margin = mix(0.56, 0.25, aStyle.z) + clamp(d / uPixels, 0.0, 1.6);
        vec2 arm = position.xy * (aGate.w + position.z * margin);
        vRadial = vec3(arm, aGate.w);
        vStyle = aStyle;
        vTurn = aTurn;
        vWorld = (modelMatrix * vec4(p + vec3(arm, 0.0), 1.0)).xyz;
        vec4 eye = viewMatrix * vec4(vWorld, 1.0);
        vDepth = -eye.z;
        gl_Position = projectionMatrix * eye;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec3 vRadial, vStyle, vWorld;
      varying float vTurn, vDepth;
      ${C.AIR_GLSL}
      float stripe(float d, float width, float aa) {
        return 1.0 - smoothstep(width - aa, width + aa, abs(d));
      }
      void main() {
        float d = length(vRadial.xy) - vRadial.z;
        float aa = clamp(0.55 * fwidth(d), 0.001, 0.85);
        float w = vStyle.y, wave = vStyle.z;
        float r = max(mix(0.067, 0.089, w), aa * 0.87);
        float core = stripe(d, r, aa);
        float line = stripe(d, r + max(0.043, aa * 0.65), aa);
        float band = stripe(d - 0.14, 0.163, aa);
        float phase = abs(fract(vTurn * 4.0 - 0.12 * uTime) - 0.5);
        float arc = stripe(d - 0.357, 0.043, aa) * (1.0 - smoothstep(0.118, 0.142, phase));
        vec3 cyan = mix(vec3(0.27, 1.02, 1.58), vec3(0.045, 1.57, 2.76), w);
        vec3 rim = uHaze * vec3(0.022, 0.115, 0.225);
        vec3 light = mix(cyan, vec3(0.68, 2.12, 3.0), wave);
        float edge = (line - core) * 0.4 * (1.0 - wave);
        float glow = (0.14 + 0.18 * w) * band * (1.0 - line) * (1.0 - wave);
        float detail = arc * 0.85 * (1.0 - wave);
        float alpha = core + edge + glow + detail;
        vec3 c = (light * core + rim * edge + cyan * (glow * 0.59 + detail)) / max(alpha, 0.0001);
        float fade = smoothstep(2.8, 12.5, vDepth);
        gl_FragColor = vec4(applyAir(c, vWorld), min(1.0, alpha) * vStyle.x * fade);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  }));
  ring.frustumCulled = false;
  ring.renderOrder = 5;
  scene.add(ring);

  // 円周に沿って均等に散らし、粒ごとに初速と奥行きを変える。
  const random = makeRandom(2701);
  const amount = mobile ? 20 : 80;
  const seeds = Array.from({ length: amount }, (_, i) => {
    const a = (i + random()) * Math.PI * 2 / amount;
    return { x: Math.cos(a), y: Math.sin(a), speed: 2 + random() * 11,
      drift: random() * 3 - 1.5, z: random() * 8 - 4, size: 0.045 + random() * 0.095 };
  });
  const points = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(count * amount * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const sizes = new THREE.BufferAttribute(new Float32Array(count * amount), 1).setUsage(THREE.DynamicDrawUsage);
  points.setAttribute('position', pos);
  points.setAttribute('aSize', sizes);
  const sparks = new THREE.Points(points, new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `
      uniform float uPixels;
      attribute float aSize;
      varying float vAlpha;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.0);
        float size = aSize * uPixels / max(-p.z, 1.0);
        vAlpha = smoothstep(2.8, 11.0, -p.z) * min(1.0, size * 0.57);
        gl_Position = projectionMatrix * p;
        gl_PointSize = clamp(size, 1.0, 21.0);
      }
    `,
    fragmentShader: `
      varying float vAlpha;
      void main() {
        vec2 uv = gl_PointCoord * 2.0 - 1.0;
        float f = max(0.0, 1.0 - dot(uv, uv));
        gl_FragColor = vec4(vec3(0.24, 1.56, 2.62), f * f * vAlpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  }));
  sparks.renderOrder = 6;
  sparks.frustumCulled = false;
  sparks.visible = false;
  scene.add(sparks);

  function update(frame, height) {
    const { flight, camera, reduced, time } = frame;
    uniforms.uPixels.value = height * 0.5 * camera.projectionMatrix.elements[5];
    // 周回の切り替えと透明度には従来の後方距離を使う。
    const rear = clamp(15 / camera.aspect, 16.5, 32);
    const cur = flight.gateIndex % count;
    const toCur = gates[cur].distance + Math.floor(flight.gateIndex / count) * LAP_LEN - flight.distance;
    let nearest = cur;
    for (let i = 0; i < count; i++) {
      const g = gates[i];
      const z = flight.distance - g.distance;
      const passed = i < flight.gateIndex;
      g.behind = passed && z < rear + 7;
      g.z = passed && !g.behind ? z - LAP_LEN : z;
      if (g.behind) nearest = i;
    }
    let n = 0, p = 0;
    // 半透明の輪は次の周の奥から順に描く。
    for (let j = count - 1; j >= 0; j--) {
      const i = (nearest + j) % count, g = gates[i];
      const w = g.behind || i === cur ? 1 : i === (cur + 1) % count ? 1 - smooth(0, 30, toCur) : 0;
      const base = 0.34 * clamp((LAP_LEN - rear - 7 + g.z) / 80, 0, 1);
      const alpha = g.behind ? Math.max(0, 1 - g.z / (rear + 7)) : mix(base, 0.96, w);
      if (alpha > 0) {
        centers.setXYZW(n, g.x, g.y, g.z, g.radius);
        styles.setXYZ(n++, alpha, w, 0);
      }
      const age = time - g.flashTime;
      if (reduced || age < 0 || age >= 0.65) continue;
      const life = 1 - age / 0.65;
      const z = flight.distance - g.distance;
      centers.setXYZW(n, g.x, g.y, z, g.radius * (1 + age * 1.9));
      styles.setXYZ(n++, life * 0.85, 1, 1);
      const t = age * (1 - 0.55 * age);
      for (let k = 0; k < amount; k++) {
        const s = seeds[k], r = g.radius + t * s.speed;
        pos.setXYZ(p, g.x + s.x * r - s.y * s.drift * t,
          g.y + s.y * r + s.x * s.drift * t - age * age * 3.4, z + s.z * t);
        sizes.setX(p++, s.size * life);
      }
    }
    geo.instanceCount = n;
    centers.needsUpdate = styles.needsUpdate = true;
    sparks.visible = p > 0;
    if (p) {
      points.setDrawRange(0, p);
      pos.needsUpdate = sizes.needsUpdate = true;
    }
  }
  function flash(index, time) {
    if (gates[index]) gates[index].flashTime = time;
  }
  return { update, flash };
}

function loadEffects() {
  return Promise.all([
    import('three/addons/postprocessing/EffectComposer.js'),
    import('three/addons/postprocessing/RenderPass.js'),
    import('three/addons/postprocessing/UnrealBloomPass.js'),
    import('three/addons/postprocessing/ShaderPass.js'),
    import('three/addons/postprocessing/OutputPass.js'),
  ]).catch(() => null);
}

function supportsEffects(renderer, gl) {
  if (renderer.capabilities.maxSamples < 4 || !renderer.extensions.has('EXT_color_buffer_float')) return false;
  // 通常の色バッファで4倍が使えても、半精度では使えない場合がある。
  try {
    const samples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
    return !!samples?.includes(4);
  } catch {
    return false;
  }
}

function finishMaterial(C) {
  const { THREE, atmo } = C;
  return new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: {
      tDiffuse: { value: null }, uCool: atmo.uSkyMid, uWarm: atmo.uSunCol,
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      uniform sampler2D tDiffuse;
      uniform vec3 uCool, uWarm;
      void main() {
        vec3 c = max(texture2D(tDiffuse, vUv).rgb, vec3(0.0));
        vec3 weights = vec3(0.2126, 0.7152, 0.0722);
        float y = dot(c, weights);
        vec3 tint = mix(uCool * 0.105, uWarm * 0.092, smoothstep(0.09, 0.78, y));
        c *= vec3(1.0) + tint - vec3(dot(tint, weights));
        c = mix(vec3(y), c, 1.046);
        c *= 1.0 + 0.046 * (y - 0.18) / (y + 0.18);
        vec2 p = vUv * 2.0 - 1.0;
        c *= 1.0 - 0.088 * smoothstep(0.33, 1.95, dot(p, p));
        float grain = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
        c += vec3(grain * 0.004 * sqrt(min(y, 1.0)));
        gl_FragColor = vec4(max(c, vec3(0.0)), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function makeEffects(C, scene, camera, modules, size) {
  if (!modules) return null;
  const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { ShaderPass }, { OutputPass }] = modules;
  const { THREE, renderer } = C;
  let target, composer;
  const passes = [];
  function dispose() {
    for (const pass of passes) pass.dispose();
    if (composer) composer.dispose();
    else target?.dispose();
  }
  try {
    target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType, samples: 4, depthBuffer: true, stencilBuffer: false,
    });
    composer = new EffectComposer(renderer, target);
    // パスの解像度は描画バッファの実寸にそろえる。
    composer.setPixelRatio(1);
    composer.setSize(size.x, size.y);
    passes.push(new RenderPass(scene, camera));
    passes.push(new UnrealBloomPass(size, 0.26, 0.35, 1.9));
    passes.push(new ShaderPass(finishMaterial(C)));
    passes.push(new OutputPass());
    for (const pass of passes) composer.addPass(pass);
    return { composer, dispose };
  } catch {
    dispose();
    return null;
  }
}

// 表示段階の変更でシーンを離れるものも、先に記録しておく。
function makeResources(scene) {
  const resources = new Set();
  function texture(value) {
    if (value?.isTexture) resources.add(value.renderTarget || value);
    else if (value?.isRenderTarget) resources.add(value);
    else if (Array.isArray(value)) value.forEach(texture);
  }
  function material(mat) {
    if (Array.isArray(mat)) return mat.forEach(material);
    if (!mat || resources.has(mat)) return;
    resources.add(mat);
    Object.values(mat).forEach(texture);
    if (mat.uniforms) {
      for (const uniform of Object.values(mat.uniforms)) texture(uniform.value);
    }
  }
  function collect() {
    texture(scene.environment);
    texture(scene.background);
    scene.traverse(obj => {
      if (obj.geometry) resources.add(obj.geometry);
      if (obj.isInstancedMesh || obj.isBatchedMesh || obj.isDirectionalLight) resources.add(obj);
      material(obj.material);
      material(obj.customDepthMaterial);
      material(obj.customDistanceMaterial);
      if (obj.skeleton) resources.add(obj.skeleton);
    });
  }
  function dispose(env) {
    collect();
    texture(env);
    for (const resource of resources) resource.dispose();
    resources.clear();
    scene.clear();
    scene.environment = scene.background = null;
  }
  return { collect, dispose };
}

export async function createSkyWorld(THREE, canvas, root, glInfo, course) {
  if (glInfo?.status !== 'ok' || !glInfo.context || glInfo.context.isContextLost?.()) return null;
  const { context, attrs, mobile } = glInfo;
  const profile = mobile ? MOBILE : DESKTOP;
  let renderer, C, resources, effects, inspect;
  let disposed = false;

  function stopEffects() {
    if (!effects) return;
    renderer.setRenderTarget(null);
    effects.dispose();
    effects = null;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (inspect && inspect.renderer === renderer) {
      for (const key of ['renderer', 'scene', 'camera', 'C', 'stats']) delete inspect[key];
    }
    stopEffects();
    resources?.dispose(C?.env);
    renderer?.dispose();
  }

  try {
    renderer = new THREE.WebGLRenderer({ ...attrs, canvas, context });
    renderer.toneMapping = THREE[TONE + 'ToneMapping'];
    renderer.toneMappingExposure = EXPOSURE;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.info.autoReset = false;
    const modules = !mobile && supportsEffects(renderer, context) ? loadEffects() : null;
    C = createCommon(THREE, { mobile, renderer });
    const scene = new THREE.Scene();
    resources = makeResources(scene);
    const camera = new THREE.PerspectiveCamera(48, 1, 0.18, 2600);
    const land = new THREE.Group();
    land.position.z = -CITY_PHASE;
    scene.add(land);
    scene.background = C.atmo.uHaze.value;
    const light = makeLight(C, scene, profile);
    C.env = buildEnv(C);
    scene.environment = mobile ? null : C.env;
    scene.environmentIntensity = 0.32;
    const sky = createSky(C);
    scene.add(sky.group);
    const nature = createNature(C);
    scene.add(nature.staticGroup);
    land.add(nature.landGroup);
    const city = createCity(C);
    land.add(city.landGroup);
    const glider = createGlider(C);
    scene.add(glider.object);
    if (Array.isArray(glider.trails)) scene.add(...glider.trails);
    else if (glider.trails) scene.add(glider.trails);
    if (mobile && C.env) {
      glider.object.traverse(obj => {
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach(bindEnv);
        else bindEnv(mat);
      });
    }
    function bindEnv(mat) {
      if (mat?.isMeshStandardMaterial && !mat.envMap) {
        mat.envMap = C.env;
        mat.envMapIntensity *= 0.32;
      }
    }
    const gates = makeGates(C, scene, course);
    const chase = makeChase(THREE, camera, glider.object);
    fadeShadowEdges(THREE, scene);
    resources.collect();
    const frame = { flight: null, camera, dt: 0, time: 0, reduced: true };
    const size = new THREE.Vector2();
    let width = 0, height = 0, quality = 1, level = 0;
    let sampleTime = 0, sampleFrames = 0, fps = 0, slow = 0;

    function resize() {
      if (disposed) return;
      width = root.clientWidth;
      height = root.clientHeight;
      if (!width || !height) return;
      const ratio = quality * Math.min(globalThis.devicePixelRatio || 1, profile.dpr,
        Math.sqrt(profile.pixels / (width * height)));
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
      renderer.getDrawingBufferSize(size);
      chase.resize(width, height);
      if (effects) {
        try { effects.composer.setSize(size.x, size.y); }
        catch { stopEffects(); }
      }
    }

    function lower() {
      if (quality > 0.75) {
        quality = Math.max(0.75, quality * 0.86);
        resize();
      } else if (effects) {
        stopEffects();
      } else if (level < Math.max(city.maxLevel, nature.maxLevel)) {
        level++;
        if (level <= city.maxLevel) city.setLevel(level);
        if (level <= nature.maxLevel) nature.setLevel(level);
      } else {
        light.lower();
      }
    }

    function sample(elapsed) {
      if (!(elapsed > 0)) return;
      sampleTime += elapsed;
      sampleFrames++;
      if (sampleTime < 1.5) return;
      fps = sampleFrames / sampleTime;
      sampleFrames = sampleTime = 0;
      slow = fps < profile.fps ? slow + 1 : 0;
      // 大きく足りないときは待たずに2段ずつ下げ、カクつく時間を短くする
      if (fps < profile.fps * 0.6) {
        lower();
        lower();
        slow = 0;
      } else if (slow >= 2) {
        lower();
        slow = 0;
      }
    }

    function render(flight, dt, elapsed, reduced) {
      if (disposed) return;
      if (!width || !height) resize();
      if (!width || !height) return;
      if (!reduced) sample(elapsed);
      const travel = flight.travel ?? flight.cloudTravel;
      frame.flight = flight;
      frame.dt = reduced ? 0 : dt;
      frame.time = flight.time;
      frame.reduced = reduced;
      C.atmo.uTime.value = frame.time;
      C.atmo.uTravel.value = travel;
      land.position.z = wrapU(travel) - CITY_PHASE;
      chase.update(flight, frame.dt);
      glider.object.position.set(flight.x, flight.height, 0);
      glider.object.rotation.set(flight.pitch, -flight.heading, flight.bank, 'YXZ');
      sky.update(frame);
      nature.update(frame);
      city.update(frame);
      glider.update(frame);
      gates.update(frame, size.y);
      light.update(travel);
      renderer.info.reset();
      if (effects) {
        try {
          effects.composer.render(frame.dt);
          return;
        } catch {
          stopEffects();
          renderer.resetState();
          renderer.autoClear = true;
          scene.overrideMaterial = null;
        }
      }
      renderer.render(scene, camera);
    }

    function stats() {
      const info = renderer.info.render;
      return { calls: info.calls, triangles: info.triangles, points: info.points,
        width: size.x, height: size.y, fps, quality, post: !!effects,
        city: Math.min(level, city.maxLevel), nature: Math.min(level, nature.maxLevel),
        shadow: light.sun.castShadow ? light.sun.shadow.mapSize.x : 0 };
    }

    resize();
    camera.position.set(0, 24, 17);
    camera.updateMatrixWorld();
    const addons = await modules;
    if (addons) {
      size.set(Math.max(1, size.x), Math.max(1, size.y));
      effects = makeEffects(C, scene, camera, addons, size);
    }
    if (renderer.compileAsync) {
      try {
        if (effects) renderer.setRenderTarget(effects.composer.readBuffer);
        await renderer.compileAsync(scene, camera);
      } catch (error) {
        if (!effects) throw error;
        stopEffects();
        await renderer.compileAsync(scene, camera);
      } finally {
        renderer.setRenderTarget(null);
      }
    }
    if (context.isContextLost?.()) {
      dispose();
      return null;
    }
    if (globalThis.__sky && typeof globalThis.__sky === 'object') {
      inspect = globalThis.__sky;
      Object.assign(inspect, { renderer, scene, camera, C, stats });
    }
    return { render, resize, flash: gates.flash, dispose };
  } catch (error) {
    dispose();
    console.warn('飛行シーンを初期化できませんでした。', error);
    return null;
  }
}

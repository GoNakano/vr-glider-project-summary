// 冒頭の3Dで共通に使う定数・コースの地形の式・光と空気の色・材質の拡張
export const CITY_P = 900;       // 地面の並びの周期（進む向き）
export const CITY_LEN = 560;     // うち街の長さ
export const CITY_BLOCK = 40;    // 街区（道路の中心から中心まで）
export const CITY_ROAD = 3.6;    // 道路の半分の幅
export const CITY_WALK = 5.6;    // 歩道の外側まで
export const MAIN_ROAD = 6.0;    // 中央の大通り（x=0）の半分の幅
export const GROUND_Y = -24;
export const CITY_PHASE = 450;
// 地面は3周期ぶん（いつでも1690m先まで）並べ、その手前で空気に溶かしきる
export const LAND_COPIES = 3;
const HAZE_NEAR = 620, HAZE_FAR = 1640;

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
export const wrapU = u => ((u % CITY_P) + CITY_P) % CITY_P;
export function makeRandom(seed) {
  let a = seed | 0;
  return () => {
    a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function createCommon(THREE, { mobile, renderer }) {
  // 地形：街の区間は谷が広く、野山の区間は狭い。川は野山では谷の中を曲がり、街の区間は左の山すそを流れる
  const CITY_HALF = mobile ? 150 : 215;
  const VALLEY_WIDEN = mobile ? 70 : 115;
  const citynessAt = u => { const v = wrapU(u); return smooth(0, 80, v) * (1 - smooth(CITY_LEN - 80, CITY_LEN, v)); };
  const valleyEdge = u => 95 + VALLEY_WIDEN * citynessAt(u);
  const cityAt = (x, u) => citynessAt(u) * (1 - smooth(CITY_HALF - 70, CITY_HALF, Math.abs(x)));
  const riverX = u => {
    const v = wrapU(u);
    const meander = 46 * Math.sin(v * Math.PI * 2 / CITY_P) + 16 * Math.sin(v * Math.PI * 4 / CITY_P + 1.3);
    const toSide = v < 730 ? 1 - smooth(560, 650, v) : smooth(790, 880, v);
    return meander + (-(valleyEdge(v) - 30) - meander) * toSide;
  };
  const riverSlope = u => riverX(u + 0.5) - riverX(u - 0.5);
  const bridges = [705, 842].map(u => {
    const x = riverX(u), s = riverSlope(u), k = Math.hypot(1, s);
    return { u, x, s, tx: s / k, tu: 1 / k };
  });

  // 光：太陽は右後ろの上。カメラから見える面に日が当たり、影は左前へ伸びる
  const sunDir = new THREE.Vector3(0.70, 0.60, 0.34).normalize();
  const atmo = {
    uSunDir: { value: sunDir },
    uSunCol: { value: new THREE.Color('#ffe9c8') },       // 日なたの色（強さは DirectionalLight 側）
    uHaze: { value: new THREE.Color('#a9cbe8') },         // 遠くの空気の色
    uHazeSun: { value: new THREE.Color('#ffe6c4') },      // 太陽の向きの空気の色
    uSkyTop: { value: new THREE.Color('#1f66bd') },
    uSkyMid: { value: new THREE.Color('#5fa6e0') },
    uSkyLow: { value: new THREE.Color('#c4dff2') },
    uFog: { value: 0.00072 },
    uTime: { value: 0 },
    uTravel: { value: 0 },
  };
  const SUN_INTENSITY = 3.4, SKY_INTENSITY = 1.15;

  // すべての材質がこの関数で遠くを空気の色へ溶かす（出力はトーンマップ前の線形の色）
  const AIR_GLSL = `
    uniform vec3 uSunDir, uSunCol, uHaze, uHazeSun;
    uniform float uFog;
    vec3 applyAir(vec3 c, vec3 wp) {
      vec3 v = wp - cameraPosition;
      float d = length(v);
      vec3 dir = v / max(d, 0.001);
      float low = exp(-max(wp.y - ${GROUND_Y.toFixed(1)}, 0.0) * 0.009);
      float f = 1.0 - exp(-max(d - 60.0, 0.0) * uFog * mix(0.55, 1.0, low));
      // 谷の奥は地平線の空気に溶ける。先の街や丘は、ここから少しずつ見えてくる
      float edge = smoothstep(${HAZE_NEAR.toFixed(1)}, ${HAZE_FAR.toFixed(1)}, d);
      f = 1.0 - (1.0 - f) * (1.0 - edge);
      vec3 air = mix(uHaze, uHazeSun, pow(max(dot(dir, uSunDir), 0.0), 5.0) * 0.6);
      return mix(c, air, clamp(f, 0.0, 1.0) * mix(0.96, 1.0, edge));
    }
  `;
  const NOISE_GLSL = `
    float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float vnoise(vec2 p) {
      vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash12(i), hash12(i + vec2(1., 0.)), f.x), mix(hash12(i + vec2(0., 1.)), hash12(i + vec2(1., 1.)), f.x), f.y);
    }
    float fbm4(vec2 p) {
      mat2 m = mat2(0.8, -0.6, 0.6, 0.8); float v = 0.0, a = 0.5;
      for (int i = 0; i < 4; i++) { v += a * vnoise(p); p = m * p * 2.03 + 11.7; a *= 0.5; }
      return v;
    }
  `;

  // three標準の材質（Standard / Lambert）に、空気の遠近と独自のGLSLを足す。影・環境光はthreeのまま使える。
  // 使える変数：vWPos（ワールド位置）, vLPos（形の中の位置）, vWNor（ワールド法線）, vIScale（インスタンスの大きさ）, vISeed（インスタンスごとの乱数0〜1）
  // albedo: diffuseColor.rgb を変える / normal: normal（ビュー空間）を変える / rough: roughnessFactor, metalnessFactor（Standardだけ）
  // emissive: totalEmissiveRadiance に足す / final: gl_FragColor.rgb（空気の前）を変える / vertex: transformed を変える
  function patch(mat, o = {}) {
    mat.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, atmo, o.uniforms || {});
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          uniform float uTime, uTravel;
          varying vec3 vWPos, vLPos, vWNor, vIScale; varying float vISeed;
          ${o.vertexHead || ''}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vLPos = position; vIScale = vec3(1.0); vISeed = 0.0;
          vec3 patchN = objectNormal;
          #ifdef USE_INSTANCING
            vIScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
            vISeed = fract(sin(dot(vec2(instanceMatrix[3].x, mod(instanceMatrix[3].z + 3600.0, 900.0)), vec2(12.9898, 78.233))) * 43758.5453);
            patchN = mat3(instanceMatrix) * (patchN / (vIScale * vIScale));
          #endif
          vWNor = normalize(mat3(modelMatrix) * patchN);
          ${o.vertex || ''}`)
        .replace('#include <project_vertex>', `#include <project_vertex>
          vec4 patchW = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            patchW = instanceMatrix * patchW;
          #endif
          vWPos = (modelMatrix * patchW).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform float uTime, uTravel;
          varying vec3 vWPos, vLPos, vWNor, vIScale; varying float vISeed;
          ${AIR_GLSL}
          ${o.noise === false ? '' : NOISE_GLSL}
          ${o.fragmentHead || ''}`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${o.albedo || ''}`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${o.normal || ''}`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n${o.rough || ''}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${o.emissive || ''}`)
        .replace('#include <tonemapping_fragment>', `${o.final || ''}
          ${o.air || 'gl_FragColor.rgb = applyAir(gl_FragColor.rgb, vWPos);'}
          #include <tonemapping_fragment>`);
    };
    const key = o.key || 'air';
    mat.customProgramCacheKey = () => key;
    return mat;
  }

  // land（進む向きに流れるグループ）へ、周期つきで置くときの写しの番号。街の区間は0と1、野山の区間は1と2
  const copiesFor = u => (citynessAt(u) < 0.5 ? [1, 2] : [0, 1]);
  // その先の写し（790mより奥だけに出る）。影を落とさない軽い形で描く
  const farCopy = u => (citynessAt(u) < 0.5 ? 3 : 2);
  const zFor = (u, copy) => { const v = wrapU(u); return (citynessAt(v) < 0.5 && v < 200 ? v + CITY_P : v) - CITY_P * copy; };

  return { THREE, mobile, renderer, atmo, sunDir, SUN_INTENSITY, SKY_INTENSITY, AIR_GLSL, NOISE_GLSL, patch,
    CITY_HALF, VALLEY_WIDEN, citynessAt, valleyEdge, cityAt, riverX, riverSlope, bridges, copiesFor, farCopy, zFor };
}

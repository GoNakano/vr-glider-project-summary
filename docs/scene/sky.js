import { makeRandom, smooth } from './common.js';

const TAU = Math.PI * 2;
const output = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

// 線形の密度。分岐内でも微分を使わずに読む。
function densityMap(T, data, w, h, tileY) {
  const map = new T.DataTexture(data, w, h, T.RedFormat);
  map.wrapS = T.RepeatWrapping;
  map.wrapT = tileY ? T.RepeatWrapping : T.ClampToEdgeWrapping;
  map.minFilter = map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return map;
}

// 周期つきの値ノイズを重ね、巻雲とパフでも共用する。
function makeNoise(n, random) {
  const field = new Float32Array(n * n);
  let weight = 1, total = 0;
  for (let cells = 4; cells < n; cells *= 2) {
    const grid = new Float32Array(cells * cells);
    for (let i = 0; i < grid.length; i++) grid[i] = random();
    const mask = cells - 1;
    for (let y = 0; y < n; y++) {
      const v = y * cells / n, j = Math.floor(v);
      const a = j * cells, b = ((j + 1) & mask) * cells;
      const fy = smooth(0, 1, v - j);
      for (let x = 0; x < n; x++) {
        const u = x * cells / n, i = Math.floor(u), k = (i + 1) & mask;
        const fx = smooth(0, 1, u - i);
        const lo = grid[a + i] * (1 - fx) + grid[a + k] * fx;
        const hi = grid[b + i] * (1 - fx) + grid[b + k] * fx;
        field[y * n + x] += (lo + (hi - lo) * fy) * weight;
      }
    }
    total += weight;
    weight *= 0.57;
  }
  const bytes = new Uint8Array(n * n);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(field[i] * 255 / total);
  return bytes;
}

// 横は方位一周、縦は視線の高さ。雲底をそろえ、塔の肩に小さな房を重ねる。
function makeBank(C, random, noise, n) {
  const w = n * 4, h = n * 3 / 8, scale = w / TAU;
  const data = new Uint8Array(w * h);
  function lobe(x, y, rx, ry) {
    const cx = w * 0.5 + x * scale, cy = y * scale;
    const a = rx * scale, b = ry * scale;
    const end = Math.min(h, Math.ceil(cy + b));
    for (let j = Math.max(0, Math.floor(cy - b)); j < end; j++) {
      const dy = (j + 0.5 - cy) / b;
      for (let i = Math.floor(cx - a); i < cx + a; i++) {
        const dx = (i + 0.5 - cx) / a;
        const id = j * w + (i & (w - 1));
        data[id] = Math.max(data[id], 250 * (1 - dx * dx - dy * dy));
      }
    }
  }
  function tower(x, width, height) {
    const base = 0.042 + random() * 0.033;
    lobe(x, base + 0.017, width * 1.12, 0.043);
    for (let i = -3; i <= 3; i++) {
      const t = i / 3;
      const cx = x + width * t * 0.84;
      const rise = height * (1 - 0.7 * t * t) * (i === 0 ? 1 : 0.54 + random() * 0.52);
      const r = Math.min(width * (0.32 + random() * 0.25), rise * 0.75);
      const cy = base + rise * 0.59;
      lobe(cx, cy, r, rise * 0.67);
      for (let j = 0; j < 7; j++) {
        const angle = (j + random()) * Math.PI / 7;
        const s = r * (0.2 + 0.39 * random());
        lobe(cx + Math.cos(angle) * r * 0.75, cy + Math.sin(angle) * rise * 0.51, s, s * 0.86);
      }
    }
  }
  tower(-0.88, 0.14, 0.095);
  tower(-0.49, 0.21, 0.265);
  tower(-0.115, 0.09, 0.066);
  tower(0.245, 0.17, 0.20);
  tower(0.61, 0.12, 0.11);
  for (let a = 0.92; a < TAU - 1.1; a += 0.29 + random() * 0.23) {
    tower(a, 0.085 + random() * 0.15, 0.06 + random() * 0.235);
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x, mask = n - 1;
      if (data[p] === 0) continue;
      const f = noise[(y * 5 & mask) * n + (x * 5 & mask)];
      const g = noise[((y * 11 - x * 4) & mask) * n + ((x * 11 + y * 4) & mask)];
      data[p] = Math.min(255, Math.max(0, data[p] + (f - 128) * 0.64 + (g - 128) * 0.32));
    }
  }
  return densityMap(C.THREE, data, w, h, false);
}

function makeDome(C, uniforms) {
  const { THREE: T, mobile } = C;
  const n = mobile ? 128 : 256;
  const noise = makeNoise(n, makeRandom(2719));
  uniforms.uNoise = { value: densityMap(T, noise, n, n, true) };
  const material = new T.ShaderMaterial({
    uniforms: { ...uniforms, uBank: { value: makeBank(C, makeRandom(8703), noise, n) } },
    defines: mobile ? { LIGHT_SKY: 1 } : {},
    side: T.BackSide, depthWrite: false,
    vertexShader: `
      varying vec3 vRay;
      void main() {
        vRay = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position.z = gl_Position.w;
      }
    `,
    fragmentShader: `
      varying vec3 vRay;
      uniform vec3 uSkyTop, uSkyMid, uSkyLow, uHaze, uSunDir, uSunCol;
      uniform sampler2D uNoise, uBank;
      uniform float uClock;
      float grain(vec2 p) { return textureLod(uNoise, p, 0.0).r - 0.5; }
      float density(vec2 p) {
        float d = textureLod(uBank, p, 0.0).r;
        #ifndef LIGHT_SKY
          d += 0.32 * grain(p * vec2(28.0, 2.625));
          d += 0.17 * grain(p * vec2(79.0, 7.4));
        #endif
        return d;
      }
      void main() {
        vec3 ray = normalize(vRay);
        float h = ray.y;
        float sun = clamp(dot(ray, uSunDir), -1.0, 1.0);
        float forwardLight = max(0.0, sun);
        vec3 sky = mix(uSkyLow, uSkyMid, smoothstep(0.0, 0.167, h));
        sky = mix(sky, uSkyTop, smoothstep(0.075, 0.79, h));
        sky = mix(sky, uSkyTop, 0.50 * smoothstep(0.03, 0.26, h) * max(-sun, 0.0));
        sky += uSunCol * (0.31 * pow(forwardLight, 7.0) + 1.4 * exp((sun - 1.0) * 92.0)
          + 5.0 * smoothstep(0.99990, 0.99997, sun));

        if (h > 0.075) {
          vec2 p = ray.xz / (h + 0.17);
          p = vec2(p.x * 0.19, p.y * 0.85 + p.x * 0.23) - uClock * vec2(0.0018, 0.003);
          #ifndef LIGHT_SKY
            p.y += 0.21 * grain(p * 0.41);
          #endif
          float wisps = grain(p);
          #ifndef LIGHT_SKY
            wisps += 0.38 * grain(p * vec2(1.9, 4.4));
          #endif
          sky += mix(uSkyLow, uSunCol, 0.36) * 0.34 * smoothstep(0.055, 0.33, wisps)
            * smoothstep(0.075, 0.32, h);
        }
        if (h > 0.015 && h < 0.52) {
          float bearing = atan(ray.x, -ray.z);
          vec2 uv = vec2(0.5 + bearing * 0.159154943 - uClock * 0.00016, h * 1.69765273);
          #ifndef LIGHT_SKY
            uv.y += 0.032 * grain(uv * vec2(11.0, 1.03) + vec2(0.0, uClock * 0.008));
          #endif
          float d = density(uv);
          if (d > 0.255) {
            vec3 east = vec3(-ray.z, 0.0, ray.x);
            vec2 stepUV = vec2(dot(uSunDir, east) * 0.159154943, (uSunDir.y - h * sun) * 1.69765273);
            float nearD = density(uv + stepUV * 0.021);
            float farD = density(uv + stepUV * 0.088);
            float slope = (d - nearD) * 1.13 + (d - farD) * 0.51;
            #ifndef LIGHT_SKY
              slope += (d - density(uv + stepUV * 0.047)) * 0.48;
              slope += (d - density(uv + stepUV * 0.15)) * 0.20;
            #endif
            float light = smoothstep(-0.45, 1.2, slope + 0.29 * smoothstep(0.06, 0.29, h));
            light *= 0.73 + 0.27 * smoothstep(0.25, 0.96, d);
            vec3 shade = uHaze * 0.52 + uSkyMid * 0.22;
            vec3 white = mix(uSkyLow, uSunCol, 0.58) * 1.72;
            vec3 cloud = mix(shade, white, light);
            cloud += uSunCol * (1.0 - smoothstep(0.27, 0.49, d)) * light * 0.22;
            sky = mix(sky, cloud, smoothstep(0.255, 0.45, d) * smoothstep(0.023, 0.098, h) * 0.93);
          }
        }
        gl_FragColor = vec4(mix(uHaze, sky, smoothstep(0.0, 0.085, h)), 1.0);
        ${output}
      }
    `,
  });
  const dome = new T.Mesh(new T.SphereGeometry(1, mobile ? 10 : 24, mobile ? 6 : 14), material);
  dome.frustumCulled = false;
  dome.renderOrder = 50; // いちばん奥の深さで最後に描き、ほかの物に隠れる所を省く
  return dome;
}

function puffMaterial(C, uniforms) {
  return new C.THREE.ShaderMaterial({
    uniforms, defines: C.mobile ? { LIGHT_SKY: 1 } : {},
    transparent: true, depthWrite: false,
    vertexShader: `
      ${C.AIR_GLSL}
      uniform vec3 uSkyLow, uSkyMid;
      attribute vec3 puff;
      varying vec2 vDisc, vNoise;
      varying vec3 vLight, vDark, vSun;
      varying vec2 vLayer;
      void main() {
        vec4 world = modelMatrix * instanceMatrix[3];
        vec4 center = viewMatrix * world;
        vec2 radii = vec2(instanceMatrix[0].x, instanceMatrix[1].y);
        center.xy += position.xy * radii;
        gl_Position = projectionMatrix * center;
        vDisc = position.xy;
        vNoise = position.xy * 0.51 + vec2(puff.x, puff.x * 3.73);
        vLayer = puff.yz;
        vSun = mat3(viewMatrix) * uSunDir;
        vDark = applyAir(uHaze * 0.52 + uSkyMid * 0.23, world.xyz);
        vLight = applyAir(mix(uSkyLow, uSunCol, 0.60) * 1.78, world.xyz);
      }
    `,
    fragmentShader: `
      uniform sampler2D uNoise;
      varying vec2 vDisc, vNoise;
      varying vec3 vLight, vDark, vSun;
      varying vec2 vLayer;
      void main() {
        float r2 = dot(vDisc, vDisc);
        if (r2 > 1.0) discard;
        float n = textureLod(uNoise, vNoise, 0.0).r - 0.5;
        vec2 q = vDisc;
        #ifndef LIGHT_SKY
          float fine = textureLod(uNoise, vNoise * 2.81, 0.0).r - 0.5;
          float roll = textureLod(uNoise, vNoise.yx * 1.43, 0.0).r - 0.5;
          n += 0.37 * fine + 0.18 * roll;
          q += vec2(roll, fine) * 0.47;
        #endif
        float body = 0.72 - r2 + 0.58 * n;
        float alpha = smoothstep(-0.085, 0.34, body) * (1.0 - smoothstep(0.85, 1.0, r2));
        vec3 normal = normalize(vec3(q, sqrt(max(body, 0.012))));
        float incidence = dot(normal, vSun);
        float altitude = vLayer.x + 0.32 * vDisc.y;
        float light = smoothstep(-0.34, 1.05, incidence + 0.51 * (altitude - 0.45) + 0.43 * n);
        light *= smoothstep(-0.37, 0.63, altitude) * 0.68 + 0.32;
        float rim = (1.0 - smoothstep(0.03, 0.32, body)) * (0.055 + 0.32 * max(incidence, 0.0));
        gl_FragColor = vec4(mix(vDark, vLight, light + rim), alpha * vLayer.y);
        ${output}
      }
    `,
  });
}

// 手前の七つは縦長の画角でも残す。各行は中心、雲底、奥行き、半径。
const banks = [
  [-127, 63, -294, 26], [173, 92, -480, 45], [-260, 72, -715, 59],
  [101, 70, -875, 23], [-154, 112, -1060, 42], [483, 80, -1210, 76],
  [-590, 92, -1390, 88], [108, 57, -185, 19], [-220, 110, -397, 47],
  [388, 68, -569, 57], [-116, 58, -630, 24], [240, 102, -772, 39],
  [-526, 85, -845, 72], [638, 114, -965, 69], [-343, 62, -1120, 53],
  [260, 84, -1270, 56], [-212, 71, -1350, 47], [110, 123, -1480, 26],
];

// ほぼ整列済みの配列を、カメラから遠い順に保つ。
function depthSort(items) {
  for (let i = 1; i < items.length; i++) {
    const item = items[i];
    let j = i;
    while (j > 0 && items[j - 1].depth < item.depth) {
      items[j] = items[j - 1];
      j--;
    }
    items[j] = item;
  }
}

function makeClouds(C, uniforms) {
  const { THREE: T, mobile } = C;
  const clusters = [], count = mobile ? 7 : banks.length, size = mobile ? 14 : 32;
  const plane = new T.PlaneGeometry(2, 2);
  const detail = new T.InstancedBufferAttribute(new Float32Array(count * size * 3), 3);
  plane.setAttribute('puff', detail.setUsage(T.DynamicDrawUsage));
  const mesh = new T.InstancedMesh(plane, puffMaterial(C, uniforms), count * size);
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;
  for (let i = 0; i < count; i++) {
    const random = makeRandom(3213 + 257 * i);
    const [x, y, start, r] = banks[i];
    const puffs = [], peak = random() * 0.75 - 0.375;
    for (let j = 0; j < size; j++) {
      // 扁平な雲底、上昇する主塔、縁の小さな房。
      const foot = j < 5, core = j >= 5 && j < 10;
      const t = foot ? (j - 2) * 0.57 : core ? (j - 7) * 0.44 : random() * 2.97 - 1.485;
      const rise = Math.max(0.06, 1.0 - Math.abs(t - peak) * 0.76);
      const level = foot ? 0.06 * random() : rise * (core ? 0.79 : 1.37 * random());
      const radius = r * (foot ? 0.73 : core ? 0.57 + 0.33 * rise : 0.19 + random() * 0.34);
      const rx = radius * (1.0 + random() * 0.22), ry = radius * (foot ? 0.43 : 0.75 + random() * 0.31);
      const z = r * (random() - 0.5) * (core ? 0.6 : 1.32);
      const margin = 61 + Math.hypot(rx, ry);
      puffs.push({
        x: Math.sign(x) * Math.max(margin, Math.abs(x) + r * t),
        y: y + level * r, z, rx, ry, seed: random() * 8, level, depth: -z,
      });
    }
    // 雲の中は進行軸で固定し、旋回時の半透明のちらつきを抑える。
    depthSort(puffs);
    clusters.push({ x, y, start, z: start, puffs, depth: 0 });
  }
  const look = new T.Vector3(), matrix = new T.Matrix4();
  function updateClouds(camera, travel) {
    look.set(0, 0, -1).applyQuaternion(camera.quaternion);
    for (let i = 0; i < count; i++) {
      const c = clusters[i];
      c.z = ((c.start + 1500 + travel * 0.74) % 1680 + 1680) % 1680 - 1500;
      c.depth = c.x * look.x + c.y * look.y + c.z * look.z;
    }
    depthSort(clusters);
    let slot = 0;
    for (let i = 0; i < count; i++) {
      const c = clusters[i];
      const fade = smooth(-1500, -1190, c.z) * (1 - smooth(-115, 158, c.z));
      if (fade === 0) continue;
      for (let j = 0; j < size; j++) {
        const p = c.puffs[j];
        matrix.makeScale(p.rx, p.ry, 1).setPosition(p.x, p.y, c.z + p.z);
        mesh.setMatrixAt(slot, matrix);
        detail.setXYZ(slot, p.seed, p.level, fade * 0.91);
        slot++;
      }
    }
    mesh.count = slot;
    mesh.instanceMatrix.needsUpdate = detail.needsUpdate = true;
  }
  return { mesh, updateClouds };
}

function makeWind(C, uniforms) {
  const { THREE: T, mobile } = C;
  const material = new T.ShaderMaterial({
    uniforms, depthWrite: false, transparent: true, blending: T.AdditiveBlending,
    vertexShader: `
      uniform float uWind, uSpeed;
      varying vec2 vStrip;
      varying float vFade;
      void main() {
        vec3 p = instanceMatrix[3].xyz;
        p.z = mod(p.z + uWind, 136.0) - 132.0;
        float ahead = -p.z;
        vec3 rel = p - cameraPosition;
        // 幅方向と進行方向の外積をカメラ側へ向ける。
        vec2 across = vec2(rel.y, -rel.x) / max(length(rel.xy), 0.001);
        float speed = clamp(uSpeed / 26.0, 0.0, 1.8);
        float span = instanceMatrix[2].z * (0.16 + 0.84 * speed);
        float width = clamp(-rel.z * 0.00125, 0.04, 0.145);
        p.xy += across * (position.x * width);
        p.z += position.y * span;
        vStrip = position.xy * 2.0;
        vFade = smoothstep(0.0, 19.0, ahead) * (1.0 - smoothstep(98.0, 132.0, ahead))
          * smoothstep(4.0, 13.0, length(rel.xy)) * smoothstep(0.16, 0.42, length(rel.xy) / max(-rel.z, 1.0)) * (0.12 + 0.17 * speed);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSkyLow, uSunCol;
      varying vec2 vStrip;
      varying float vFade;
      void main() {
        vec2 soft = max(1.0 - vStrip * vStrip, vec2(0.0)); // 画素の端では1を超えることがある
        gl_FragColor = vec4(mix(uSkyLow, uSunCol, 0.36), vFade * soft.x * soft.y * soft.y);
        ${output}
      }
    `,
  });
  const mesh = new T.InstancedMesh(new T.PlaneGeometry(1, 1), material, mobile ? 28 : 60);
  mesh.renderOrder = 100;
  mesh.frustumCulled = false;
  const matrix = new T.Matrix4(), random = makeRandom(64391);
  for (let i = 0; i < mesh.count; i++) {
    matrix.makeScale(1, 1, 1.1 + 2.7 * random());
    matrix.setPosition(random() * 92 - 46, 4 + random() * 49, 136 * random());
    mesh.setMatrixAt(i, matrix);
  }
  return mesh;
}

function makeBirds(C, uniforms) {
  const T = C.THREE, random = makeRandom(1346);
  const geometry = new T.BufferGeometry();
  const vertices = [], indices = [];
  for (const side of [-1, 1]) {
    const k = vertices.length / 3;
    vertices.push(0, 0, -0.14, 0, 0, 0.17,
      side * 0.48, 0.12, -0.22, side * 0.48, 0.12, 0.06,
      side * 0.84, 0.14, -0.09, side * 0.84, 0.14, 0.09,
      side * 1.21, 0.08, 0.23);
    indices.push(k, k + 1, k + 2, k + 2, k + 1, k + 3,
      k + 2, k + 3, k + 4, k + 4, k + 3, k + 5, k + 4, k + 5, k + 6);
  }
  vertices.push(0, 0, -0.39, -0.1, -0.08, 0, 0.1, -0.08, 0, 0, 0, 0.47);
  indices.push(14, 15, 16, 15, 16, 17);
  geometry.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  const material = new T.ShaderMaterial({
    uniforms, side: T.DoubleSide,
    vertexShader: `
      ${C.AIR_GLSL}
      uniform vec3 uSkyTop;
      uniform float uClock;
      varying vec3 vColor;
      void main() {
        vec3 center = instanceMatrix[3].xyz;
        float seed = center.z * 1.73;
        float cruise = uClock * 0.146;
        center.x += 22.0 * sin(cruise);
        center.y += 2.6 * sin(0.71 * uClock + seed);
        center.z += 16.0 * cos(cruise);
        float stroke = uClock * (7.3 + 0.76 * sin(seed)) + seed;
        float glide = smoothstep(-0.85, 0.36, sin(1.22 * uClock + seed));
        vec3 p = position;
        float wing = abs(p.x);
        p.y += glide * (0.44 * wing * sin(stroke) + 0.33 * max(wing - 0.45, 0.0) * sin(stroke - 1.21));
        p.y += p.x * (0.22 * sin(cruise) + 0.09 * cos(seed + uClock));
        p *= instanceMatrix[0].x;
        float s = sin(cruise), c = cos(cruise);
        p.xz = mat2(s, c, -c, s) * p.xz;
        vec3 world = center + p;
        vColor = applyAir(uSkyTop * 0.18 + uSunCol * (0.055 + 0.17 * max(0.0, p.y)), world);
        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      void main() {
        gl_FragColor = vec4(vColor, 1.0);
        ${output}
      }
    `,
  });
  const mesh = new T.InstancedMesh(geometry, material, 11);
  mesh.frustumCulled = false;
  const matrix = new T.Matrix4();
  for (let i = 0; i < mesh.count; i++) {
    const rank = Math.ceil(i * 0.5), side = i % 2 ? 1 : -1;
    const scale = 0.81 + random() * 0.42;
    matrix.makeScale(scale, scale, scale);
    matrix.setPosition(-90 - rank * 3.8 + 2 * random(), 49 + 8 * random(), -209 + side * rank * 5.1);
    mesh.setMatrixAt(i, matrix);
  }
  return mesh;
}

export function createSky(C) {
  const group = new C.THREE.Group();
  const uniforms = {
    ...C.atmo, uClock: { value: 0 }, uWind: { value: 0 }, uSpeed: { value: 0 },
  };
  const dome = makeDome(C, uniforms);
  const clouds = makeClouds(C, uniforms);
  const wind = makeWind(C, uniforms);
  const birds = C.mobile ? null : makeBirds(C, uniforms);
  group.add(dome, clouds.mesh, wind);
  if (birds) group.add(birds);

  let previous = null, travel = 0;
  function update({ flight, camera, dt, reduced }) {
    dome.position.copy(camera.position);
    wind.visible = !reduced;
    if (birds) birds.visible = !reduced;
    const distance = flight.travel ?? flight.cloudTravel ?? C.atmo.uTravel.value;
    if (!reduced) {
      const delta = distance - (previous ?? 0);
      travel += delta;
      uniforms.uClock.value += dt;
      uniforms.uWind.value = (uniforms.uWind.value + delta * 1.35 + dt * 1.8) % 136;
      uniforms.uSpeed.value = flight.speed;
    }
    previous = distance;
    clouds.updateClouds(camera, travel);
  }
  return { group, update };
}

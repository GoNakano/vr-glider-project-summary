import {
  CITY_P, CITY_LEN, CITY_BLOCK, CITY_ROAD, CITY_WALK, MAIN_ROAD, GROUND_Y, LAND_COPIES,
  makeRandom, smooth, wrapU, clamp
} from './common.js';

const TAU = Math.PI * 2;
const END = CITY_LEN - 40;
const gl = n => n.toFixed(7);

// 格子の上下をつないだ値ノイズ
function noise(x, y, period, seed, repeatX = false) {
  const i = Math.floor(x), j = Math.floor(y);
  const a = ((j % period) + period) % period, b = (a + 1) % period;
  const s = x - i, t = y - j;
  const f = s * s * (3 - 2 * s), g = t * t * (3 - 2 * t);
  const next = repeatX && i + 1 === period ? 0 : i + 1;
  const l = hash(i, a, seed), r = hash(i, b, seed);
  return (l + f * (hash(next, a, seed) - l)) * (1 - g)
    + (r + f * (hash(next, b, seed) - r)) * g;
}

function hash(x, y, seed) {
  let n = Math.imul(x, 1597334677) ^ Math.imul(y, 3812015801) ^ seed;
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function tile(T, data, w, h, format) {
  const map = new T.DataTexture(data, w, h, format);
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

// 赤は草の大模様、緑は葉群、青とアルファは粒と波の傾き
function makeNoiseMap(T, mobile) {
  const n = mobile ? 128 : 256, bytes = new Uint8Array(n * n * 4);
  const rand = makeRandom(521);
  for (let y = 0, k = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let sum = 0;
      for (let f = 4; f <= 16; f *= 2) {
        const a = (x + 0.5) * f / n, b = (y + 0.5) * f / n;
        sum += noise(a, b, f, f * 353, true) / f;
      }
      bytes[k++] = clamp(sum * 255 / 0.4375, 0, 255);
      bytes[k++] = 255 * noise(x * 32 / n, y * 32 / n, 32, 73, true);
      bytes[k++] = rand() * 256;
      bytes[k++] = rand() * 256;
    }
  }
  return tile(T, bytes, n, n, T.RGBAFormat);
}

function makeGround(C, group, grain, contact, flow) {
  const { THREE: T, mobile } = C;
  const paths = C.bridges.map(b => `
    track = max(track, bridgeRoad(q - vec2(${gl(b.x)}, ${gl(b.u)}),
      vec2(${gl(b.tx)}, ${gl(b.tu)}), grit));`).join('');
  // スマホでは川と谷の式を2m刻みの頂点で評価
  const curve = `
    float rampSlope(float t) {
      float a = clamp(t,0.0,1.0);
      return 6.0 * a * (1.0 - a);
    }
    vec4 valleyAt(float u) {
    float cityU = smoothstep(0.0,80.0,u) * (1.0 - smoothstep(${gl(CITY_LEN - 80)},${gl(CITY_LEN)},u));
    float valleyX = 95.0 + ${gl(C.VALLEY_WIDEN)} * cityU;
    float angleU = u * ${(TAU / CITY_P).toFixed(12)};
    float bend = 46.0 * sin(angleU) + 16.0 * sin(2.0 * angleU + 1.3);
    float side = 1.0 - smoothstep(560.0,650.0,u) + smoothstep(790.0,880.0,u);
    float river = mix(bend,30.0 - valleyX,side);
    float citySlope = (rampSlope(u / 80.0) - rampSlope((u - ${gl(CITY_LEN-80)}) / 80.0)) / 80.0;
    float bendSlope = (46.0 * cos(angleU) + 32.0 * cos(2.0 * angleU + 1.3)) * ${(TAU / CITY_P).toFixed(12)};
    float sideSlope = (rampSlope((u - 790.0) / 90.0) - rampSlope((u - 560.0) / 90.0)) / 90.0;
    float slope = mix(bendSlope,-${gl(C.VALLEY_WIDEN)} * citySlope,side)
      + (30.0 - valleyX - bend) * sideSlope;
      return vec4(cityU,valleyX,river,inversesqrt(1.0 + slope * slope));
    }
  `;
  const valleyVarying = 'varying vec4 vValley;';
  const head = `
    uniform sampler2D terrainTex, contactTex;
    uniform vec3 uSkyMid, uSkyLow;
    uniform float streamTime;
    const float period = ${gl(CITY_P)};
    const float blockSize = ${gl(CITY_BLOCK)};
    const float roadHalf = ${gl(CITY_ROAD)};
    const float walkHalf = ${gl(CITY_WALK)};
    const float avenue = ${gl(MAIN_ROAD)};
    ${mobile ? valleyVarying : curve}
    float band(float d, float radius, float aa) {
      return 1.0 - smoothstep(radius - aa, radius + aa, d);
    }
    float seam(float p) { return abs(fract(p + 0.5) - 0.5); }
    float stripe(float p, float aa) {
      return band(seam(p - 0.75), 0.25, min(aa, 0.25));
    }
    float bridgeRoad(vec2 d, vec2 tangent, float grit) {
      float a = abs(dot(d, tangent));
      float b = abs(dot(d, vec2(tangent.y, -tangent.x)));
      return band(a + grit * 0.32, 1.95, 0.34) * band(b, 61.0, 7.0)
        * smoothstep(9.0, 12.0, b) * (0.85 + 0.15 * band(abs(a - 1.1), 0.32, 0.23));
    }
    vec3 paving(vec2 q, vec2 fw, float grit, vec4 landTex) {
      vec2 grid = mod(q + blockSize * 0.5, blockSize) - blockSize * 0.5;
      float dx = abs(grid.x), dz = abs(grid.y), ax = abs(q.x);
      float wx = fw.x, wz = fw.y, px = max(wx, wz);
      float mainLane = 1.0 - step(avenue, ax);
      float rx = max(band(dx, roadHalf, wx), band(ax, avenue, wx));
      float rz = band(dz, roadHalf, wz);
      float road = max(rx, rz);
      float walk = max(band(dx, walkHalf, wx), band(dz, walkHalf, wz));
      float fade = 1.0 - smoothstep(0.35, 1.0, px);
      float nearInk = 1.0 - smoothstep(0.12, 0.55, px);
      vec2 block = floor(q / blockSize);
      float bh = hash12(block + 17.1);
      vec3 lot = mix(vec3(0.27,0.29,0.28), vec3(0.49,0.45,0.36), bh);
      float lawn = smoothstep(0.56,0.68, landTex.g * 0.48 + bh * 0.52);
      float stall = band(seam(q.x / 2.7) * 2.7, 0.065, wx) * band(abs(dz - 9.0), 2.4, wz);
      stall = max(stall, band(abs(dz - 11.4), 0.07, wz));
      lot = mix(lot, vec3(0.83,0.81,0.70), stall * nearInk * step(0.32,bh));
      lot = mix(lot, vec3(0.135,0.32,0.087) * (0.82 + 0.38 * landTex.g), lawn);
      vec3 pavement = vec3(0.50,0.475,0.411);
      ${mobile ? '' : `
        float joint = min(seam(q.x / 1.32), seam(q.y / 1.32));
        pavement *= 1.0 - 0.32 * band(joint, 0.035, px * 0.55) * nearInk;
        pavement *= 0.91 + hash12(floor(q / 1.32)) * 0.16 * nearInk;
      `}
      float edge = min(min(dx - roadHalf, ax - avenue), dz - roadHalf);
      pavement += vec3(0.16) * band(abs(edge - 0.13), 0.11, px) * fade;
      vec3 street = mix(lot, pavement, walk) * (1.0 + grit * 0.19);
      vec3 tar = vec3(0.118,0.135,0.145) * (0.92 + landTex.g * 0.19 + grit * 0.33);
      ${mobile ? '' : `
        vec2 repair = q / vec2(3.3,5.8) + 0.12 * landTex.rg;
        float patchId = hash12(floor(repair));
        tar *= 1.0 - 0.21 * step(0.90,patchId) * fade;
        tar = mix(tar, vec3(0.22,0.18,0.115), band(abs(edge), 0.38, 0.31 + px) * landTex.g * fade);
      `}
      float along = rx * (1.0 - rz), across = rz * (1.0 - rx);
      float centerX = band(mix(dx, ax, mainLane), 0.12, wx);
      float centerZ = band(dz, 0.12, wz);
      float marks = along * centerX * mix(stripe(q.y / 7.0, wz / 7.0), 1.0, mainLane)
        + across * centerZ * stripe(q.x / 7.0, wx / 7.0);
      vec3 paint = mix(vec3(0.86), vec3(0.91,0.63,0.14), mainLane);
      vec3 tarmac = mix(tar, paint, marks * fade * 0.88);
      float zebra = along * band(abs(dz - roadHalf - 1.5), 1.5, wz)
        * stripe(mix(dx, q.x, mainLane) * 0.7, wx * 0.7)
        + across * band(abs(dx - roadHalf - 1.5), 1.5, wx) * stripe(q.y * 0.7, wz * 0.7);
      float stopBar = along * band(abs(dz - roadHalf - 3.72), 0.16, wz) * step(0.0, grid.x * grid.y)
        + across * band(abs(dx - roadHalf - 3.72), 0.16, wx) * step(grid.x * grid.y, 0.0);
      float sideLine = band(abs(edge + 0.29), 0.065, px) * max(along, across);
      float lane = along * mainLane * band(abs(ax - 3.0), 0.075, wx) * stripe(q.y / 7.0, wz / 7.0);
      float white = max(0.82 * zebra, max(stopBar, 0.74 * max(lane,sideLine)));
      return mix(street, mix(tarmac, vec3(0.86), white * fade), road);
    }
  `;

  const albedo = `
    vec2 p = vLPos.xz;
    vec2 fw = fwidth(p) + 0.001;
    float px = max(fw.x, fw.y);
    float u = mod(p.y, period);
    vec2 q = vec2(p.x,u);
    vec4 valley = ${mobile ? 'vValley' : 'valleyAt(u)'};
    float cityU = valley.x, valleyX = valley.y;
    float bankDist = abs(p.x - valley.z) * valley.w;
    float bankAA = max(0.08, fwidth(bankDist) * 0.63);
    vec4 soil = texture2D(terrainTex, p / 300.0);
    vec4 fine = texture2D(terrainTex, p / 30.0);
    vec2 ao = texture2D(contactTex, vec2(clamp(p.x / 640.0 + 0.5,0.005,0.995),p.y / period)).rg;
    float grit = fine.b - 0.5;
    float meadow = smoothstep(0.23,0.78,soil.r + (soil.g - 0.5) * 0.35);
    vec3 turf = mix(vec3(0.074,0.215,0.063),vec3(0.40,0.545,0.145),meadow);
    turf *= 0.84 + 0.30 * fine.g + grit * 0.35;
    vec3 eye = normalize(cameraPosition - vWPos);
    float farm = (1.0 - cityU) * smoothstep(23.0,34.0,bankDist)
        * (1.0 - smoothstep(valleyX - 26.0,valleyX - 12.0,abs(p.x)));
    if (farm > 0.001) {
      vec2 dims = vec2(30.0,38.0);
      vec2 cell = vec2(q.x, u < 240.0 ? u + period : u) / dims;
      vec2 margin = (0.5 - abs(fract(cell) - 0.5)) * dims;
      float rim = min(margin.x,margin.y);
      float id = hash12(floor(cell) + 7.0);
      float turn = step(0.59,id);
      float pitch = 1.07 + id * 0.58;
      float cycle = dot(fract(cell) * dims,vec2(turn,1.0-turn)) * 6.283185 / pitch;
      float rowFade = 1.0 - smoothstep(0.20,0.79,mix(fw.y,fw.x,turn) / pitch);
      float beds = sin(cycle) * rowFade;
      vec3 crops = mix(vec3(0.36,0.222,0.095),vec3(0.195,0.407,0.069),step(0.39,id));
      crops = mix(crops,vec3(0.65,0.47,0.133),step(0.78,id));
      crops *= 0.75 + 0.33 * id + 0.25 * fine.g + beds * 0.23 + 0.21 * grit;
      ${mobile ? '' : `
        crops *= 1.0 + rowFade * 0.13 * sin(2.0 * cycle + 0.9);
        crops += vec3(0.066,0.078,0.026) * rowFade * smoothstep(0.6,0.96,beds);
      `}
      vec3 mirror = mix(uSkyLow,uSkyMid,clamp(eye.y * 1.4,0.0,1.0));
      vec3 paddy = mix(vec3(0.08,0.235,0.182),mirror,0.63 - 0.36 * eye.y);
      paddy = mix(paddy,turf * 0.73,0.27 + beds * 0.24);
      crops = mix(crops,paddy,1.0 - step(0.31,id));
      vec3 verge = mix(vec3(0.40,0.32,0.17),turf * 0.8,smoothstep(0.33,0.70,rim));
      crops = mix(verge,crops,smoothstep(0.98,1.52,rim));
      turf = mix(turf,crops,farm * step(0.13,id) * (1.0 - ao.g));
    }
    turf = mix(turf,vec3(0.39,0.41,0.19) * (0.84 + fine.g * 0.30),ao.g * 0.66);
    if (cityU < 0.01 && u > 630.0) {
      float track = 0.0;
      ${paths}
      turf = mix(turf,vec3(0.61,0.463,0.28) * (0.93 + 0.14 * fine.g + grit * 0.27),track);
    }
    float city = cityU * (1.0 - smoothstep(${gl(C.CITY_HALF-70)},${gl(C.CITY_HALF)},abs(p.x)))
      * smoothstep(18.0,34.0,bankDist);
    if (city > 0.001) {
      float blendCity = smoothstep(0.035,0.965,city + (fine.g - 0.5) * 0.38 * city * (1.0 - city));
      turf = mix(turf,paving(q,fw,grit,soil),blendCity);
    }
    vec3 skyLight = vec3(0.0);
    float spark = 0.0;
    if (bankDist < 16.0) {
      float shore = bankDist + (soil.g - 0.5) * 1.66 + (fine.g - 0.5) * 0.56 + grit * 0.24;
      float water = band(shore,7.35,bankAA + 0.12);
      float wet = 1.0 - smoothstep(7.4,9.2,shore);
      vec3 shingle = mix(vec3(0.47,0.412,0.305),vec3(0.19,0.18,0.149),wet);
      shingle *= 0.80 + 0.39 * fine.g + 0.56 * grit;
      turf = mix(turf,shingle,band(shore,10.7,2.65));
      float level = max(0.0,log2(px * ${mobile ? '2.0' : '4.0'}));
      vec2 drift = vec2(0.13 * streamTime,streamTime);
      vec2 waveA = textureLod(terrainTex,(p - drift) / vec2(148.0,75.0),level).ba - 0.5;
      vec2 waveB = textureLod(terrainTex,(p + drift * vec2(0.72,-0.56)) / vec2(55.0,30.0),level + 0.5).ba - 0.5;
      vec2 tilt = (waveA * vec2(0.54,0.98) + waveB * vec2(0.35,0.59))
        * (1.0 - smoothstep(0.24,1.65,px));
      vec3 wn = normalize(vec3(tilt.x,1.0,tilt.y));
      vec3 ray = reflect(-eye,wn);
      float fresnel = 0.075 + 0.84 * pow(1.0 - clamp(dot(eye,wn),0.0,1.0),5.0);
      float shallow = smoothstep(2.7,7.5,shore + soil.b - 0.5);
      vec3 stream = mix(vec3(0.016,0.146,0.225),vec3(0.095,0.504,0.428),shallow);
      stream *= 0.85 + 0.31 * fine.g + tilt.y * 0.31;
      float foam = band(abs(shore - 7.06),0.18,bankAA + 0.1)
        * smoothstep(0.27,0.69,fine.g + waveA.x * 0.60);
      turf = mix(turf,stream * (1.0 - fresnel),water);
      turf = mix(turf,vec3(0.74,0.89,0.81),foam);
      skyLight = water * fresnel * mix(uSkyLow,uSkyMid,smoothstep(0.01,0.68,ray.y));
      vec3 facet = normalize(vec3(tilt.x * 4.6,1.0,tilt.y * 1.72));
      float glint = clamp(dot(reflect(-eye,facet),uSunDir),0.0,1.0);
      spark = water * (1.0 - smoothstep(0.21,0.87,px)) *
        (4.7 * pow(glint,100.0) + 0.39 * pow(glint,16.0));
    }
    diffuseColor.rgb = turf * (1.0 - ao.r);
  `;
  const mat = C.patch(new T.MeshLambertMaterial(), {
    key: 'nature-floor-' + mobile,
    uniforms: { terrainTex: { value: grain }, contactTex: { value: contact }, streamTime: flow },
    vertexHead: mobile ? valleyVarying + curve : '',
    vertex: mobile ? `vValley = valleyAt(mod(position.z,${gl(CITY_P)}));` : '',
    fragmentHead: head, albedo,
    final: `
      float sunny = clamp(reflectedLight.directDiffuse.g / max(diffuseColor.g,0.001) * 1.8,0.0,1.0);
      gl_FragColor.rgb += skyLight * (0.56 + 0.44 * sunny) + uSunCol * spark * sunny;
    `
  });
  const geo = new T.PlaneGeometry(1320, CITY_P * LAND_COPIES, 1, mobile ? CITY_P * LAND_COPIES / 2 : 1);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, GROUND_Y, END - CITY_P * LAND_COPIES / 2);
  const ground = new T.Mesh(geo, mat);
  ground.receiveShadow = true;
  // 画素の計算が一番重いので、建物や木のあとに描いて、隠れる所を省く
  ground.renderOrder = 20;
  group.add(ground);
}


// 斜面は一周期だけ作り、両端で法線も共有する
function makeMountains(C, group, grain, contact) {
  const { THREE: T, mobile } = C;
  const nx = mobile ? 24 : 55, nz = mobile ? 135 : 324;
  const stride = nx + 1, count = stride * (nz + 1);
  const pos = new Float32Array(count * 6), idx = new Uint16Array(nx * nz * 12);
  const offsets = new Float32Array(stride);
  for (let i = 0; i <= nx; i++) offsets[i] = -6 + 174 * i / nx + 290 * (i / nx) ** 3.6;

  function mountainHeight(x, u) {
    const d = Math.abs(x) - C.valleyEdge(u);
    if (d < -4) return -0.52;
    const v = wrapU(u) / CITY_P;
    const warp = noise(x / 112, v * 6, 6, 337) - 0.5;
    const a = x + 32 * warp, b = v + 0.047 * warp;
    const ridge = 1 - Math.abs(2 * noise(a / 88, b * 9, 9, 314) - 1);
    const fold = 1 - Math.abs(2 * noise(a / 41, b * 21, 21, 1313) - 1);
    const mass = 20 + 30 * noise(x / 175, v * 4, 4, 198)
      + 24 * ridge + 12 * fold + 7 * noise(a / 19, b * 48, 48, 712)
      + 3 * noise(x / 9, v * 87, 87, 877);
    return -0.52 + smooth(-4, 96, d) * (mass + d * 0.062);
  }

  // 同じ格子の三角形で木の根元も補間する
  function rootHeight(x, u) {
    const row = wrapU(END - u) * nz / CITY_P, j = Math.floor(row);
    const t = row - j, sign = x < 0 ? -1 : 1;
    const u0 = END - CITY_P * j / nz, u1 = END - CITY_P * (j + 1) / nz;
    const e0 = C.valleyEdge(u0), e1 = C.valleyEdge(u1);
    const d = Math.abs(x) - (e0 * (1 - t) + e1 * t);
    if (d <= offsets[0]) return 0;
    let i = 0;
    while (i < nx - 1 && offsets[i + 1] < d) i++;
    const s = clamp((d - offsets[i]) / (offsets[i + 1] - offsets[i]), 0, 1);
    const b = mountainHeight(sign * (e0 + offsets[i + 1]), u0);
    const c = mountainHeight(sign * (e1 + offsets[i]), u1);
    const h = s + t <= 1
      ? mountainHeight(sign * (e0 + offsets[i]), u0) * (1 - s - t) + b * s + c * t
      : mountainHeight(sign * (e1 + offsets[i + 1]), u1) * (s + t - 1) + c * (1 - s) + b * (1 - t);
    return Math.max(0, h);
  }

  let k = 0;
  for (const sign of [-1, 1]) {
    const base = sign < 0 ? 0 : count;
    for (let j = 0; j <= nz; j++) {
      const u = END - CITY_P * j / nz;
      const edge = C.valleyEdge(u);
      for (let i = 0; i <= nx; i++) {
        const a = base + j * stride + i, x = sign * (edge + offsets[i]);
        pos[a * 3] = x;
        pos[a * 3 + 1] = mountainHeight(x, u);
        pos[a * 3 + 2] = u;
        if (i === nx || j === nz) continue;
        const b = a + 1, c = a + stride, d = c + 1;
        idx[k++] = a;
        idx[k++] = sign > 0 ? b : c;
        idx[k++] = sign > 0 ? c : b;
        idx[k++] = b;
        idx[k++] = sign > 0 ? d : c;
        idx[k++] = sign > 0 ? c : d;
      }
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(pos, 3));
  geo.setIndex(new T.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const normals = geo.getAttribute('normal');
  const n = new T.Vector3(), m = new T.Vector3();
  for (const base of [0, count]) {
    for (let i = base; i < base + stride; i++) {
      const j = i + nz * stride;
      n.fromBufferAttribute(normals,i).add(m.fromBufferAttribute(normals,j)).normalize();
      normals.setXYZ(i,n.x,n.y,n.z);
      normals.setXYZ(j,n.x,n.y,n.z);
    }
  }
  const mat = C.patch(new T.MeshLambertMaterial(), {
    key: 'nature-height-' + mobile, noise: false,
    uniforms: { terrainTex: { value: grain }, contactTex: { value: contact } },
    fragmentHead: 'uniform sampler2D terrainTex, contactTex;',
    albedo: `
      float h = vLPos.y;
      // 斜面を登るほど外へ伸びる向きに測り、模様が引き伸ばされないようにする
      vec2 uvHill = vec2(vLPos.x + sign(vLPos.x) * h * 0.85, vLPos.z);
      vec4 soil = texture2D(terrainTex,uvHill / 300.0);
      float tilt = 1.0 - clamp(normalize(vWNor).y,0.0,1.0);
      float grove = smoothstep(1.0,31.0,h + (soil.g - 0.5) * 11.0);
      float stone = smoothstep(0.48,0.91,tilt + h * 0.0058 + (soil.r - 0.5) * 0.58 + soil.b * 0.15);
      vec3 grass = mix(vec3(0.074,0.215,0.063),vec3(0.40,0.545,0.145),
        smoothstep(0.23,0.78,soil.r + (soil.g - 0.5) * 0.35));
      vec3 wood = mix(vec3(0.043,0.122,0.069),vec3(0.169,0.314,0.083),soil.g);
      vec3 cliff = mix(vec3(0.206,0.219,0.197),vec3(0.49,0.411,0.296),soil.r);
      vec3 hill = mix(mix(grass,wood,grove),cliff,stone);
      ${mobile ? 'hill *= 0.87 + 0.26 * soil.a;' : `
        vec4 flecks = texture2D(terrainTex,uvHill / 30.0);
        float veins = texture2D(terrainTex,vec2(vLPos.x + 0.28 * vLPos.z,h * 3.5) / vec2(84.0,62.0)).g;
        hill *= (0.84 + 0.30 * flecks.g + 0.23 * (flecks.b - 0.5)) * (1.0 + (veins - 0.5) * stone * 0.46);
      `}
      float shade = texture2D(contactTex, vec2(clamp(vLPos.x / 640.0 + 0.5,0.005,0.995),vLPos.z / 900.0)).r;
      diffuseColor.rgb = hill * (1.0 - shade);
    `
  });
  const slopes = new T.InstancedMesh(geo, mat, LAND_COPIES);
  const matrix = new T.Matrix4();
  for (let i = 0; i < LAND_COPIES; i++) slopes.setMatrixAt(i, matrix.makeTranslation(0,GROUND_Y,-CITY_P*i));
  slopes.receiveShadow = true;
  slopes.renderOrder = 10;
  group.add(slopes);
  return rootHeight;
}

// 近いひだほど前へ張り出し、稜線の左右に明暗を作る
function makeRidges(C, group) {
  const { THREE: T, mobile } = C;
  const steps = mobile ? 112 : 288, rows = mobile ? 3 : 7;
  const mat = C.patch(new T.MeshLambertMaterial({ vertexColors: true }), {
    key: 'nature-distant-' + mobile,
    // 尾根と谷のひだを斜めに刻み、森のつぶと岩を重ねる
    fragmentHead: `
      varying float ridgeClear;
      float foldRidge(vec2 p) {
        p += 9.0 * vec2(vnoise(p * 0.021 + 3.1), vnoise(p * 0.019 + 7.7));
        float a = 2.0 * vnoise(vec2(p.x + p.y * 0.55, p.y * 0.42) * 0.036) - 1.0;
        float b = 2.0 * vnoise(vec2(p.x - p.y * 0.70, p.y * 0.50) * 0.083 + 5.0) - 1.0;
        // 稜線の角は少し丸める（とがらせると白い傷のように光る）
        return -sqrt(a * a + 0.012) * 11.0 - sqrt(b * b + 0.05) * 4.2;
      }
    `,
    albedo: `
      float woods = vnoise(vLPos.xy * vec2(0.19, 0.26));
      float patchy = vnoise(vLPos.xy * 0.031 + 11.0);
      diffuseColor.rgb *= 0.92 + 0.40 * patchy + 0.34 * woods;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.23, 0.33, 0.12), 0.45 * smoothstep(0.5, 0.8, patchy));
    `,
    // 遠くの山は低い所ほど空気に溶け、谷の奥の霞とつながる
    air: `
      vec3 toRidge = vWPos - cameraPosition;
      float rise = toRidge.y / length(toRidge.xz);
      vec3 hazy = applyAir(gl_FragColor.rgb, cameraPosition + normalize(toRidge) * 2000.0);
      // 青い空気ごしの色。明暗のひだは残す
      vec3 crest = mix(gl_FragColor.rgb, uHaze * vec3(0.44, 0.62, 0.86), 0.50);
      gl_FragColor.rgb = mix(hazy, crest, smoothstep(0.040, 0.125, rise) * ridgeClear);
    `,
    vertexHead: 'varying float ridgeClear;',
    vertex: 'ridgeClear = 1.13 - 0.23 * modelMatrix[3].z / -1750.0;',
    normal: `
      float f0 = foldRidge(vLPos.xy), fx = foldRidge(vLPos.xy + vec2(2.0, 0.0)), fy = foldRidge(vLPos.xy + vec2(0.0, 2.0));
      normal = normalize(normal + (viewMatrix * vec4(f0 - fx, f0 - fy, 0.0, 0.0)).xyz * 0.40);
    `
  });
  for (let layer = 0; layer < 3; layer++) {
    const depth = [640,900,1290][layer], seed = 30991 * (layer + 1);
    const color = new T.Color([0x547d59,0x53797c,0x6587a5][layer]);
    const pos = [], colors = [], idx = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, x = (t - 0.5) * 4.2 * depth;
      const mass = noise(t * 10, 0, 1, seed);
      const crease = 1 - Math.abs(2 * noise(t * 35, 0, 1, seed + 5) - 1);
      const peak = 0.55 * mass + 0.26 * crease + 0.13 * noise(t * 81,0,1,seed+2)
        + 0.06 * noise(t * 177,0,1,seed+3);
      const top = [6,38,84][layer] + [96,165,250][layer] * (peak - 0.29);
      for (let j = 0; j <= rows; j++) {
        const v = j / rows;
        const rib = noise(36 * t + v * 1.53, v * 3, 8, seed + 7);
        // すそは立てる。寝かせると、奥の街のビルが斜面から突き出して浮いて見える
        const z = depth * smooth(0.45, 1, v) * ((rib - 0.5) * 0.067 + 0.043 * crease);
        pos.push(x,-38 + (38 + top) * v,z);
        const bright = 0.69 + 0.21 * v + 0.25 * rib;
        colors.push(color.r * bright,color.g * bright,color.b * bright);
        if (i < steps && j < rows) {
          const a = i * (rows + 1) + j, b = a + rows + 1;
          idx.push(a,b,a+1,a+1,b,b+1);
        }
      }
    }
    const geo = geometry(T,pos,colors,idx);
    const ridge = new T.Mesh(geo,mat);
    // 1.7km以上先に置く。進んでも大きさが変わらず、地面とは霞で隔てられる
    const far = [1750,2350,3100][layer];
    ridge.scale.setScalar(far / [455,765,1190][layer]);
    ridge.position.z = -far;
    group.add(ridge);
  }
}

function geometry(T, pos, colors, idx, normals) {
  const g = new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  if (idx) g.setIndex(idx);
  if (normals) g.setAttribute('normal',new T.Float32BufferAttribute(normals,3));
  else g.computeVertexNormals();
  return g;
}


// 上下の輪をつなぐ。頂点が一点なら扇形
function joinRings(idx, lo, hi) {
  const n = Math.max(lo.length, hi.length);
  for (let i = 0; i < n; i++) {
    const k = (i + 1) % n;
    const a = lo[i % lo.length], b = hi[i % hi.length];
    if (lo.length > 1) idx.push(a,b,lo[k]);
    if (hi.length > 1) idx.push(lo[k % lo.length],b,hi[k]);
  }
}

function makeTree(T, mobile, type) {
  const rand = makeRandom(742 + type), pine = type >= 3;
  const pos = [], col = [], idx = [], nor = [];
  const bark = new T.Color(0x795336), leaf = new T.Color(pine ? 0x43774e : 0x70a648);
  function vertex(x,y,z,nx,ny,nz,color,ao) {
    const k = 1 / Math.hypot(nx,ny,nz);
    nor.push(nx*k,ny*k,nz*k);
    col.push(color.r*ao,color.g*ao,color.b*ao);
    return pos.push(x,y,z) / 3 - 1;
  }
  const bottom = [], trunk = [];
  const sides = mobile ? 5 : 7;
  for (let i = 0; i < sides; i++) {
    const a = TAU*i/sides, x = Math.cos(a), z = Math.sin(a);
    bottom.push(vertex(x*0.26,-0.57,z*0.26,x,0,z,bark,0.5));
    trunk.push(vertex(x*0.14,4.3,z*0.14,x,0,z,bark,0.86));
  }
  joinRings(idx,bottom,trunk);
  if (pine) {
    const tiers = mobile ? 4 : type + 1, n = mobile ? 6 : 14;
    for (let j = 0; j < tiers; j++) {
      const f = j / tiers, y = 1.4 + f * 6.95, r = (type === 3 ? 2.56 : 2.07) * (1 - f*0.73);
      const rim = [], shoulder = [];
      for (let i = 0; i < n; i++) {
        const a = TAU*i/n + j*1.34, x = Math.cos(a), z = Math.sin(a);
        const drop = (i % 2) * 0.38 + rand()*0.28;
        const w = r * (0.77 + drop*0.44);
        rim.push(vertex(x*w,y-drop,z*w,x,0.16,z,leaf,0.53+f*0.45+rand()*0.18));
        if (!mobile) shoulder.push(vertex(x*r*0.61,y+0.87-drop*0.4,z*r*0.61,x,0.65,z,leaf,0.89+f*0.39));
      }
      const peak = [vertex(0,y+3.1,0,0,1,0,leaf,1.29+f*0.28)];
      joinRings(idx,[vertex(0,y-0.18,0,0,-1,0,leaf,0.28)],rim);
      if (!mobile) joinRings(idx,rim,shoulder);
      joinRings(idx,mobile ? rim : shoulder,peak);
    }
  } else {
    const lobes = mobile ? 3 : 4 + type, rings = mobile ? 2 : 4;
    const wide = [1,0.83,1.16][type], tall = [1,1.24,0.89][type];
    for (let j = 0; j < lobes; j++) {
      const a = TAU*j/(lobes-1) + 0.26*rand();
      const core = j === 0, reach = core ? 0 : (1.28+rand()*0.49)*wide;
      const cx = reach*Math.cos(a), cz = reach*Math.sin(a);
      const cy = (core ? 5.75 : 3.64+rand()*1.39)*tall;
      const r = core ? 2.38 : 1.46+rand()*0.57;
      const tint = 0.84 + rand()*0.32;
      let prev = [];
      for (let h = 0; h <= rings+1; h++) {
        const phi = Math.PI * (h / (rings+1) - 0.5);
        const count = h === 0 || h === rings+1 ? 1 : sides, row = [];
        for (let i = 0; i < count; i++) {
          const th = TAU*(i+0.27*(h%2))/count;
          const dx = Math.cos(th)*Math.cos(phi), dz = Math.sin(th)*Math.cos(phi), dy = Math.sin(phi);
          const w = r*(0.84+rand()*0.32);
          const x = cx+dx*w*wide, z = cz+dz*w*wide, y = cy+dy*w*tall*1.08;
          const outside = smooth(0.68,3.2,Math.hypot(x,z,0.85*(y-4.75*tall)));
          const ao = (0.38+0.41*outside+0.46*smooth(2.3,7.1,y/tall))*tint;
          row.push(vertex(x,y,z,dx*0.62+x*0.24,dy*0.62+(y-4.7*tall)*0.23,dz*0.62+z*0.24,leaf,ao));
        }
        if (h) joinRings(idx,prev,row);
        prev = row;
      }
    }
  }
  return geometry(T,pos,col,idx,nor);
}

// 面ごとに頂点を分けて軒や桁の角を立てる
function parts(T) {
  const pos = [], colors = [];
  const paint = new T.Color();
  function tri(a,b,c,color) {
    paint.set(color);
    for (const v of [a,b,c]) {
      pos.push(...v);
      colors.push(paint.r,paint.g,paint.b);
    }
  }
  function box(x,y,z,w,h,d,color,slope = 0) {
    const p = [];
    for (let i = 0; i < 8; i++) {
      const dx = (i & 1 ? 0.5 : -0.5)*w;
      p.push([x+dx,y+(i & 2 ? 0.5 : -0.5)*h + dx*slope,z+(i & 4 ? 0.5 : -0.5)*d]);
    }
    function face(a,b,c,e) {
      tri(p[a],p[b],p[c],color);
      tri(p[c],p[e],p[a],color);
    }
    face(4,5,7,6); face(1,0,2,3); face(0,4,6,2);
    face(5,1,3,7); face(2,6,7,3); face(0,1,5,4);
  }
  return { tri, box, finish: () => geometry(T,pos,colors) };
}

function makeHouse(T,mobile) {
  const { box,tri,finish } = parts(T);
  const plaster = 0xffedce, tileRed = 0xb45537, trim = 0x643f2e, glass = 0x273e49;
  box(0,1.9,0,6,3.8,7.6,plaster);
  box(0,0.22,0,6.17,0.49,7.74,0x857862);
  tri([-3,3.8,3.8],[3,3.8,3.8],[0,6,3.8],plaster);
  tri([3,3.8,-3.8],[-3,3.8,-3.8],[0,6,-3.8],plaster);
  for (const s of [-1,1]) {
    box(s*1.81,4.81,0,3.62,0.28,8.78,tileRed,-s*2.2/3);
    box(s*3.59,3.36,0,0.15,0.28,8.84,trim);
    box(s*3.035,1.96,0,0.09,1.38,2.25,glass);
    box(s*1.85,1.95,3.84,1.16,1.27,0.09,glass);
    if (!mobile) {
      for (const z of [-2.45,2.45]) box(s*3.03,1.96,z,0.1,1.38,1.24,glass);
      box(s*1.85,1.27,3.92,1.4,0.12,0.26,trim);
      box(s*3.08,1.97,0,0.08,1.39,0.083,plaster);
      box(s*1.85,1.96,3.91,0.08,1.27,0.07,plaster);
    }
  }
  box(0,6.14,0,0.25,0.17,8.91,0x703832);
  box(0,1.23,3.85,1.13,2.46,0.14,trim);
  box(0,2.61,4.15,1.95,0.14,0.93,0x51463a);
  box(-1.61,5.44,-2.32,0.74,2.01,0.76,0x94604c);
  if (!mobile) {
    box(-1.61,6.47,-2.32,0.91,0.23,0.93,0x483d36);
    box(0,4.55,3.84,0.77,0.88,0.08,glass);
    box(0,0.13,4.34,1.76,0.26,1.14,0xc4bbaa);
  }
  return finish();
}

function makeBridge(T,mobile) {
  const { box,finish } = parts(T);
  const steel = 0x365965, rail = 0xbf5b32, stone = 0xaba596;
  box(0,1.51,0,26,0.38,4.68,0xc5ad88);
  for (const s of [-1,1]) {
    box(s*6.5,0.61,0,1.18,1.54,3.86,stone);
    box(s*6.5,0.86,0,1.55,0.28,4.45,0x898275);
    box(s*12.67,0.69,0,1.39,1.46,4.51,stone);
    box(s*16.5,0.76,0,7,0.18,4.65,0xc5ad88,-s*1.7/7);
    box(0,1.15,s*1.95,26,0.58,0.32,steel);
    box(0,2.63,s*2.2,26,0.15,0.15,rail);
    if (!mobile) {
      box(0,0.87,s*1.95,26.1,0.12,0.55,0x243f48);
      box(0,2.21,s*2.2,26,0.072,0.1,rail);
      box(0,1.79,s*2.2,26,0.2,0.32,stone);
    }
    const n = mobile ? 6 : 14;
    for (let i = 0; i <= n; i++) {
      const x = (i/n-0.5)*26;
      box(x,2.16,s*2.2,0.14,1.02,0.14,steel);
      if (!mobile) box(x,1.15,s*2.1,0.115,0.53,0.17,steel);
    }
  }
  return finish();
}

function makeReeds(T,mobile) {
  const { tri,finish } = parts(T), rand = makeRandom(191);
  for (let i = 0; i < (mobile ? 7 : 21); i++) {
    const a = rand()*TAU, x = Math.cos(a), z = Math.sin(a), r = rand()*0.73;
    const color = [0xa6a64d,0x667d33,0x88943e,0xc8ae59][i%4];
    tri([x*r-0.12*z,-0.08,z*r+0.12*x],[x*r+0.12*z,-0.08,z*r-0.12*x],
      [x*(r+0.35),0.58+rand()*1.19,z*(r+0.35)],color);
  }
  return finish();
}

function makeRock(T,mobile) {
  const geo = new T.IcosahedronGeometry(1,mobile ? 0 : 1);
  const p = geo.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const r = 0.79 + 0.32 * noise(x*3.51+z,y*2.73,15,615);
    p.setXYZ(i,r*x+0.21*y,Math.min(0.68,y*r)+0.09*x,r*z);
  }
  geo.computeVertexNormals();
  return geo;
}


// 樹木の根元と屋敷の庭。負荷設定を変えた時だけ描き直す
function makeContact(T,mobile) {
  const w = mobile ? 128 : 512, h = 2*w;
  const data = new Uint8Array(w*h*2), map = tile(T,data,w,h,T.RGFormat);
  const sx = w/640, sy = h/CITY_P;
  function mark(item, radius, strength, channel = 0) {
    const x = item.x*sx+w/2-0.5, y = item.u*sy-0.5;
    const rx = Math.max(1.2,radius*sx), ry = Math.max(1.2,radius*sy);
    for (let j = Math.ceil(y-ry); j <= y+ry; j++) {
      for (let i = Math.ceil(x-rx); i <= x+rx; i++) {
        if (i < 0 || i >= w) continue;
        const d = ((i-x)/rx)**2 + ((j-y)/ry)**2;
        const k = 2*((j & (h-1))*w+i) + channel;
        const v = channel ? 1-smooth(0.37,1,d) : Math.max(0,1-d)**2;
        data[k] = Math.max(data[k], Math.round(v*strength));
      }
    }
  }
  return { map, mark, clear() { data.fill(0); map.needsUpdate = true; } };
}

function plantValley(C, group, rootHeight, grain, contact) {
  const { THREE: T, mobile } = C;
  const rand = makeRandom(813135), pick = a => a[Math.floor(rand()*a.length)];
  const trees = [[],[],[],[],[]], houses = [], hedges = [], spans = [], reeds = [], rocks = [];
  const gap = (x,u) => Math.abs(x-C.riverX(u))/Math.hypot(1,C.riverSlope(u));
  function onRoad(x,u,r) {
    for (const b of C.bridges) {
      const dx = x-b.x, dz = u-b.u;
      if (Math.abs(dx*b.tx+dz*b.tu) < 2.35+r && Math.abs(dx*b.tu-dz*b.tx) < 65+r) return true;
    }
    return false;
  }
  function item(x,u,y,sx,sy,sz,rot,color) {
    return { x,u: wrapU(u),y,sx,sy,sz,rot,color };
  }
  for (const b of C.bridges) spans.push(item(b.x,b.u,0,1,1,1,Math.atan(b.s),0xffffff));

  const totalHouses = mobile ? 6 : 14;
  for (let i = 0; houses.length < totalHouses && i < 1200; i++) {
    const u = 578 + rand()*302;
    const x = (Math.floor(rand()*5)-2)*30 + (rand()-0.5)*16;
    if (gap(x,u) < 23 || onRoad(x,u,10) || houses.some(h => (h.x-x)**2+(h.u-u)**2 < 21**2)) continue;
    const rot = (rand()-0.5)*0.35 + (rand() < 0.5 ? 0 : Math.PI/2);
    const w = 0.86+rand()*0.33, d = 0.82+rand()*0.39;
    const roof = pick([0xfff2d4,0x68bded,0x995c54,0x83a6bb,0xe3ac7a]);
    houses.push(item(x,u,0,w,0.86+rand()*0.3,d,rot,roof));
    for (const s of [-1,1]) {
      const offset = s*5.68*w;
      hedges.push(item(x+offset*Math.cos(rot),u-offset*Math.sin(rot),0,
        0.93,1.13+rand()*0.53,8.6*d,rot,0x56813b));
    }
  }

  let count = 0;
  const bins = new Map();
  function tree(x,u,kind) {
    u = wrapU(u);
    const edge = C.valleyEdge(u), ax = Math.abs(x), hill = ax >= edge;
    if (ax > 310 || C.cityAt(x,u) > 0.048 || onRoad(x,u,3.2)) return;
    if (!hill && gap(x,u) < 10.65) return;
    if (houses.some(h => (h.x-x)**2 + (h.u-u)**2 < 7.32**2)) return;
    const ix = Math.floor(x/5), iz = Math.floor(u/5);
    for (let i = ix-1; i <= ix+1; i++) {
      for (let j = iz-1; j <= iz+1; j++) {
        const list = bins.get(i*256 + (j+180)%180);
        if (!list) continue;
        for (const it of list) {
          const dz = Math.abs(u-it.u);
          if ((x-it.x)**2 + Math.min(dz,CITY_P-dz)**2 < (hill ? 3.5 : 4.8)**2) return;
        }
      }
    }
    const type = rand() < (hill ? 0.69 : kind === 'bank' ? 0.08 : 0.21)
      ? 3 + Math.floor(rand()*2) : Math.floor(rand()*3);
    const scale = (hill ? 0.63 : 0.62) + 0.58*rand();
    const tint = type >= 3 ? pick([0xc5d7ac,0xb7d5df,0xe6ebb1,0xddfbde])
      : pick([0xbce5cc,0xfaf4a2,0xa7c7be,0xffda7c,0xeaffde]);
    const it = item(x,u,rootHeight(x,u),scale,scale*(0.8+0.44*rand()),scale*(0.85+rand()*0.31),rand()*TAU,tint);
    const key = ix*256 + iz;
    if (!bins.has(key)) bins.set(key,[]);
    bins.get(key).push(it);
    trees[type].push(it);
    count++;
  }
  for (const h of houses) {
    for (const s of [-1,1]) {
      const x = s*7.3, z = rand()*4-7;
      tree(h.x+x*Math.cos(h.rot)+z*Math.sin(h.rot),h.u+z*Math.cos(h.rot)-x*Math.sin(h.rot),'yard');
    }
  }
  const target = mobile ? 215 : 1020;
  for (let i = 0; count < target*0.2 && i < target*5; i++) {
    const u = rand()*CITY_P;
    const dist = 11.5 + 12*rand()**2;
    const x = C.riverX(u) + (rand()<0.5 ? -1 : 1)*dist*Math.hypot(1,C.riverSlope(u));
    if (Math.abs(x) < C.valleyEdge(u)+4) tree(x,u,'bank');
  }
  for (let i = 0; count < target*0.32 && i < target*3; i++) {
    const u = 562 + 334*rand();
    const x = rand() < 0.64 ? (Math.floor(rand()*5)-2)*30+rand()*1.7-0.85 : rand()*148-74;
    const v = Math.abs(x/30-Math.round(x/30)) < 0.04 ? u : Math.round(u/38)*38+rand()-0.5;
    if (gap(x,v)>21) tree(x,v,'field');
  }
  for (let i = 0; count < target && i < target*2; i++) {
    const u = rand()*CITY_P, s = rand() < 0.5 ? -1 : 1;
    const d = 3 + rand()**1.55*81;
    const cluster = 7 + Math.floor(rand()*16);
    for (let j = 0; j < cluster && count < target; j++) {
      const v = wrapU(u+(rand()+rand()-1)*31);
      const x = s*(C.valleyEdge(v)+d+(rand()+rand()-1)*21);
      if (Math.abs(x)>C.valleyEdge(v)-9) tree(x,v,'slope');
    }
  }
  for (let i = 0; i < (mobile ? 52 : 232); i++) {
    const u = rand()*CITY_P, s = rand()<0.5 ? -1 : 1;
    for (let j = 0; j < (mobile ? 2 : 3); j++) {
      const v = wrapU(u+rand()*4.2), stone = rand()<0.36;
      const d = (stone ? 5.72 : 7.27)+rand()*2.91;
      const x = C.riverX(v) + s*d*Math.hypot(1,C.riverSlope(v));
      if (onRoad(x,v,0.95)) continue;
      const scale = 0.43 + rand()**2*1.33;
      if (stone) rocks.push(item(x,v,0,scale,scale*0.85,scale*0.79,rand()*TAU,
        pick([0x948a75,0xa19479,0x66675c,0x766856])));
      else reeds.push(item(x,v,0,scale,scale,scale,rand()*TAU,0xffffff));
    }
  }

  const matrix = new T.Matrix4(), pos = new T.Vector3(), scale = new T.Vector3();
  const rot = new T.Quaternion(), up = new T.Vector3(0,1,0), color = new T.Color();
  const thinning = [];
  function batch(name,geo,mat,list,shadow,reduce,farGeo) {
    const mesh = new T.InstancedMesh(geo,mat,list.length*2);
    mesh.name = name;
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    if (reduce) {
      for (let i = list.length-1; i > 0; i--) {
        const j = Math.floor(rand()*(i+1));
        [list[i],list[j]] = [list[j],list[i]];
      }
      thinning.push({mesh,list});
    }
    let far = null;
    if (farGeo) {
      far = new T.InstancedMesh(farGeo,mat,list.length);
      far.name = name+'-far';
      far.receiveShadow = true;
      if (reduce) thinning.push({mesh:far,list,far:true});
    }
    let i = 0;
    for (const it of list) {
      rot.setFromAxisAngle(up,it.rot);
      scale.set(it.sx,it.sy,it.sz);
      color.set(it.color);
      for (const copy of C.copiesFor(it.u)) {
        pos.set(it.x,GROUND_Y+it.y,C.zFor(it.u,copy));
        mesh.setMatrixAt(i,matrix.compose(pos,rot,scale));
        mesh.setColorAt(i++,color);
      }
      if (!far) continue;
      pos.z = C.zFor(it.u,C.farCopy(it.u));
      far.setMatrixAt(i/2-1,matrix.compose(pos,rot,scale));
      far.setColorAt(i/2-1,color);
    }
    group.add(mesh);
    if (far) group.add(far);
  }
  const leaf = C.patch(new T.MeshLambertMaterial({ vertexColors: true }), {
    key: 'nature-tree-' + mobile, noise: false,
    uniforms: { terrainTex: {value:grain} },
    fragmentHead: 'uniform sampler2D terrainTex;',
    albedo: `
      vec2 leafUV = (vLPos.xy + vLPos.z * vec2(0.76,0.47)) * 0.069;
      vec4 leafNoise = texture2D(terrainTex,leafUV);
      float sunlit = clamp(dot(normalize(vWNor),uSunDir),0.0,1.0);
      diffuseColor.rgb *= 0.78 + 0.42 * leafNoise.g + 0.23 * (leafNoise.b - 0.5);
      ${mobile ? '' : `
        vec4 buds = texture2D(terrainTex,leafUV * 0.26);
        diffuseColor.rgb *= 0.79 + 0.42 * buds.b;
        diffuseColor.rgb += vec3(0.068,0.051,0.008) * sunlit * smoothstep(0.61,0.93,buds.a);
      `}
    `,
    emissive: `
      totalEmissiveRadiance += diffuseColor.rgb * vec3(0.094,0.122,0.14)
        * (0.62 + 0.38 * sunlit);
    `
  });
  for (let i = 0; i < trees.length; i++) {
    batch('tree-'+i,makeTree(T,mobile,i),leaf,trees[i],true,true,makeTree(T,true,i));
  }

  const trim = C.patch(new T.MeshLambertMaterial({vertexColors:true}), {
    key: 'nature-trim-' + mobile,noise:false,
    uniforms: {terrainTex:{value:grain}},
    vertexHead: 'varying vec3 vTint;',
    vertex: 'vTint = instanceColor;',
    fragmentHead: 'varying vec3 vTint; uniform sampler2D terrainTex;',
    albedo: `
      vec3 baseTrim = diffuseColor.rgb / max(vTint,vec3(0.001));
      float roof = step(3.34,vLPos.y) * step(0.22,baseTrim.r) * (1.0 - step(0.17,baseTrim.g));
      vec3 tilePaint = mix(baseTrim * vTint,vec3(0.087,0.158,0.192),1.0 - step(0.3,vTint.r));
      diffuseColor.rgb = mix(baseTrim,tilePaint,roof);
      ${mobile ? '' : `
        vec2 uvTrim = vec2(vLPos.x + vLPos.z*0.18,vLPos.y + vLPos.z);
        float detail = texture2D(terrainTex,uvTrim * 0.043).b;
        float aa = fwidth(vLPos.z);
        float seamTile = cos(vLPos.z * 16.0) * (1.0 - smoothstep(0.08,0.31,aa));
        diffuseColor.rgb *= 0.90 + 0.20 * detail + 0.16 * roof * seamTile;
      `}
      diffuseColor.rgb *= 0.69 + 0.31 * smoothstep(0.0,1.2,vLPos.y);
    `
  });
  const plain = C.patch(new T.MeshLambertMaterial(),{key:'nature-solid',noise:false});
  const rush = C.patch(new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide}),{
    key:'nature-rush',noise:false,albedo:'diffuseColor.rgb *= 0.49 + 0.66 * smoothstep(0.0,1.25,vLPos.y);'
  });
  batch('cottage',makeHouse(T,mobile),trim,houses,true,false,makeHouse(T,true));
  batch('bridge',makeBridge(T,mobile),trim,spans,true,false,makeBridge(T,true));
  batch('hedge',new T.BoxGeometry(1,1,1).translate(0,0.5,0),plain,hedges,true,false);
  batch('rock',makeRock(T,mobile),plain,rocks,!mobile,true);
  batch('reed',makeReeds(T,mobile),rush,reeds,false,true);

  const density = [1,0.71,0.46,0.25];
  let current = -1;
  function setLevel(i) {
    const level = clamp(i|0,0,density.length-1);
    if (level === current) return;
    current = level;
    contact.clear();
    for (const h of houses) {
      contact.mark(h,10.5,255,1);
      contact.mark(h,8,192);
    }
    for (const {mesh,list,far} of thinning) {
      const limit = Math.round(density[level]*list.length);
      mesh.count = far ? limit : limit*2;
      if (far) continue;
      for (let j = 0; j < limit; j++) {
        const it = list[j];
        if (mesh.name === 'reed') continue;
        const radius = (mesh.name === 'rock' ? 1.47 : 4.2)*it.sx;
        contact.mark(it,radius,mobile ? 84 : 117);
      }
    }
  }
  setLevel(0);
  return { setLevel, maxLevel:density.length-1 };
}

export function createNature(C) {
  const { THREE: T, mobile } = C;
  const staticGroup = new T.Group(), landGroup = new T.Group();
  const grain = makeNoiseMap(T,mobile), contact = makeContact(T,mobile);
  const flow = { value:0 };
  makeGround(C,landGroup,grain,contact.map,flow);
  const rootHeight = makeMountains(C,landGroup,grain,contact.map);
  makeRidges(C,staticGroup);
  const {setLevel,maxLevel} = plantValley(C,landGroup,rootHeight,grain,contact);

  function update({dt,reduced}) {
    if (!reduced) flow.value += dt;
  }
  return {staticGroup,landGroup,update,setLevel,maxLevel};
}


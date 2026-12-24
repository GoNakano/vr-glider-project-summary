// 機体と乗る人。形・模様はすべてコードで作る（機首は −z、上は +y、翼幅 約11.4）
import { clamp } from './common.js';

const lerp = (a, b, t) => a + (b - a) * t;
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// キーの列をなめらかにつなぐ（sは0〜1、キーは等間隔とみなす）
const crs = (arr, s) => {
  const n = arr.length - 1, f = clamp(s, 0, 1) * n, i = Math.min(n - 1, Math.floor(f)), t = f - i;
  const p1 = arr[i], p2 = arr[i + 1], p0 = i > 0 ? arr[i - 1] : 2 * p1 - p2, p3 = i + 2 <= n ? arr[i + 2] : 2 * p2 - p1;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
};

// 空の色と太陽から、映り込み用の環境マップを1回だけ作る
export function buildEnv(C) {
  const { THREE, renderer, atmo, sunDir } = C;
  try {
    const scene = new THREE.Scene();
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: { top: atmo.uSkyTop, mid: atmo.uSkyMid, low: atmo.uSkyLow, sun: { value: sunDir }, sunCol: atmo.uSunCol },
      vertexShader: 'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        uniform vec3 top, mid, low, sun, sunCol; varying vec3 vP;
        void main() {
          vec3 d = normalize(vP);
          vec3 sky = mix(low, mid, smoothstep(0.0, 0.3, d.y)); sky = mix(sky, top, smoothstep(0.25, 0.95, d.y));
          vec3 ground = mix(vec3(0.30, 0.36, 0.26), vec3(0.13, 0.17, 0.10), smoothstep(0.0, -0.6, d.y));
          vec3 c = mix(ground, sky, smoothstep(-0.03, 0.02, d.y));
          float a = max(dot(d, sun), 0.0);
          c += sunCol * (pow(a, 420.0) * 42.0 + pow(a, 14.0) * 0.5);
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    const geo = new THREE.SphereGeometry(10, 48, 32);
    scene.add(new THREE.Mesh(geo, mat));
    const pm = new THREE.PMREMGenerator(renderer);
    const tex = pm.fromScene(scene, 0).texture;
    pm.dispose(); geo.dispose(); mat.dispose();
    return tex;
  } catch { return null; }
}

export function createGlider(C) {
  const { THREE, mobile, patch } = C;
  const object = new THREE.Group();
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const COL = {
    white: new THREE.Color('#f7f4ec'), navy: new THREE.Color('#17365a'), orange: new THREE.Color('#f07a1f'),
    grey: new THREE.Color('#aab4bd'), dark: new THREE.Color('#1b222b'), jacket: new THREE.Color('#ea6a1c'),
    jacketDark: new THREE.Color('#b94a10'), pants: new THREE.Color('#223247'), cream: new THREE.Color('#f3ead6'),
    boot: new THREE.Color('#2a2420'), glove: new THREE.Color('#1d242d'), skin: new THREE.Color('#e0ae8a'), belt: new THREE.Color('#16273c'),
  };

  /* ---------- 形を作る道具 ---------- */
  const makeGeo = (pos, nor, uv, col, idx) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    if (uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (col) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (idx) g.setIndex(idx);
    if (nor) g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); else g.computeVertexNormals();
    return g;
  };
  // 同じ材質の形を1つにまとめる
  const merge = list => {
    const parts = list.map(g => (g.index ? g.toNonIndexed() : g));
    const out = new THREE.BufferGeometry();
    for (const k of Object.keys(parts[0].attributes)) {
      const size = parts[0].attributes[k].itemSize;
      const arr = new Float32Array(parts.reduce((n, g) => n + g.attributes[k].array.length, 0));
      let o = 0;
      for (const g of parts) { arr.set(g.attributes[k].array, o); o += g.attributes[k].array.length; }
      out.setAttribute(k, new THREE.BufferAttribute(arr, size));
    }
    return out;
  };
  // 色を位置から決める。fnは [色A, 色B, 境目までの符号つき距離(＋がB), 間に入る紺の幅] か、1色を返す。境目は画素ごとに切り分ける
  const tint = (geo, fn) => {
    const p = geo.attributes.position, n = p.count, a = new Float32Array(n * 3), b = new Float32Array(n * 3), e = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const r = typeof fn === 'function' ? fn(p.getX(i), p.getY(i), p.getZ(i)) : fn;
      const [ca, cb, d, m] = Array.isArray(r) ? r : [r, r, 1, 0];
      ca.toArray(a, i * 3); cb.toArray(b, i * 3); e[i * 2] = d; e[i * 2 + 1] = m || 0;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3)); geo.setAttribute('aCol2', new THREE.BufferAttribute(b, 3)); geo.setAttribute('aEdge', new THREE.BufferAttribute(e, 2));
    if (geo.attributes.uv) geo.deleteAttribute('uv');
    return geo;
  };
  const SPLIT = {
    vertexHead: 'attribute vec3 aCol2; attribute vec2 aEdge; varying vec3 vCol2; varying vec2 vEdge;',
    vertex: 'vCol2 = aCol2; vEdge = aEdge;',
    fragmentHead: 'varying vec3 vCol2; varying vec2 vEdge;',
    albedo: `{
      float ew = fwidth(vEdge.x) * 0.75 + 1e-5;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.0086, 0.0369, 0.1022), smoothstep(-ew, ew, vEdge.x) * step(0.0001, vEdge.y));
      diffuseColor.rgb = mix(diffuseColor.rgb, vCol2, smoothstep(-ew, ew, vEdge.x - vEdge.y));
    }`,
  };
  // 道すじに沿って楕円（角の立ち具合e）の断面をつないだ、なめらかな形。keys: [x, y, z, 横の半径, 縦の半径]
  const tube = (keys, steps, radial, e = 2, cap = true) => {
    const col = k => keys.map(v => v[k]);
    const [X, Y, Z, A, B] = [0, 1, 2, 3, 4].map(col);
    const at = s => V(crs(X, s), crs(Y, s), crs(Z, s));
    const pos = [], idx = [];
    const up = V(0, 1, 0), side = V(0, 0, 0), nrm = V(0, 0, 0), dir = V(0, 0, 0);
    for (let j = 0; j <= steps; j++) {
      const s = j / steps, p = at(s);
      dir.copy(at(Math.min(1, s + 0.01))).sub(at(Math.max(0, s - 0.01))).normalize();
      side.crossVectors(dir, up); if (side.lengthSq() < 1e-4) side.set(1, 0, 0); side.normalize();
      nrm.crossVectors(side, dir).normalize();
      const a = Math.max(0.001, crs(A, s)), b = Math.max(0.001, crs(B, s));
      for (let i = 0; i < radial; i++) {
        const th = i / radial * Math.PI * 2, c = Math.cos(th), n = Math.sin(th);
        const cx = Math.sign(c) * Math.pow(Math.abs(c), 2 / e) * a, cy = Math.sign(n) * Math.pow(Math.abs(n), 2 / e) * b;
        pos.push(p.x + side.x * cx + nrm.x * cy, p.y + side.y * cx + nrm.y * cy, p.z + side.z * cx + nrm.z * cy);
      }
    }
    for (let j = 0; j < steps; j++) for (let i = 0; i < radial; i++) {
      const a = j * radial + i, b = j * radial + (i + 1) % radial, c = a + radial, d = b + radial;
      idx.push(a, c, b, b, c, d);
    }
    if (cap) for (const [j, flip] of [[0, true], [steps, false]]) {
      const o = pos.length / 3, p = at(j / steps); pos.push(p.x, p.y, p.z);
      for (let i = 0; i < radial; i++) { const a = j * radial + i, b = j * radial + (i + 1) % radial; if (flip) idx.push(o, a, b); else idx.push(o, b, a); }
    }
    return makeGeo(pos, null, null, null, idx);
  };
  const ball = (x, y, z, rx, ry, rz, w = 20, h = 14) => new THREE.SphereGeometry(1, w, h).scale(rx, ry, rz).translate(x, y, z);
  const R = mobile ? 0.6 : 1; // 分割の細かさ
  const N = n => Math.max(6, Math.round(n * R));

  /* ---------- 翼の形 ---------- */
  // 付け根から先端へのキー。少し折れた前縁、軽いガル翼、なめらかに立ち上がる小翼
  const K = {
    x: [0, 0.38, 0.80, 1.42, 2.15, 2.95, 3.75, 4.45, 4.98, 5.33, 5.55, 5.68],
    y: [0.00, 0.01, 0.05, 0.15, 0.26, 0.35, 0.42, 0.49, 0.59, 0.77, 1.04, 1.38],
    le: [-1.42, -1.38, -1.24, -1.02, -0.82, -0.60, -0.37, -0.15, 0.05, 0.25, 0.49, 0.76],
    te: [0.66, 0.68, 0.73, 0.70, 0.63, 0.58, 0.56, 0.57, 0.62, 0.72, 0.87, 1.04],
    th: [0.150, 0.142, 0.120, 0.104, 0.097, 0.091, 0.086, 0.081, 0.075, 0.070, 0.064, 0.056],
  };
  const ARC_N = 240, arcS = [0];
  for (let i = 1; i <= ARC_N; i++) {
    const a = (i - 1) / ARC_N, b = i / ARC_N;
    arcS.push(arcS[i - 1] + Math.hypot(crs(K.x, b) - crs(K.x, a), crs(K.y, b) - crs(K.y, a)));
  }
  const ARC = arcS[ARC_N];
  const arcAt = s => { const f = clamp(s, 0, 1) * ARC_N, i = Math.min(ARC_N - 1, Math.floor(f)); return lerp(arcS[i], arcS[i + 1], f - i); };
  const sAt = arc => { let i = 0; while (i < ARC_N - 1 && arcS[i + 1] < arc) i++; return (i + (arc - arcS[i]) / Math.max(1e-6, arcS[i + 1] - arcS[i])) / ARC_N; };
  const halfT = t => 5 * (0.2969 * Math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1036 * t ** 4);
  const camber = t => 0.030 * Math.sin(Math.PI * Math.pow(t, 0.8)) * (1 - 0.35 * t);
  // 翼の面の点。signが+なら上面、−なら下面
  const wingPoint = (s, t, sign) => {
    const x = crs(K.x, s), y = crs(K.y, s), le = crs(K.le, s), te = crs(K.te, s), ch = te - le;
    const d = 0.004, dx = crs(K.x, Math.min(1, s + d)) - crs(K.x, Math.max(0, s - d)), dy = crs(K.y, Math.min(1, s + d)) - crs(K.y, Math.max(0, s - d));
    const l = Math.hypot(dx, dy) || 1;
    const cant = s < 0.02 ? 0 : 1;
    const h = (camber(t) * (1 - 0.6 * ss(0.8, 1, s)) + sign * (halfT(t) * crs(K.th, s) + 0.0016)) * ch;
    return [x - dy / l * h * cant, y + dx / l * h, le + t * ch];
  };
  // 模様の画像の中の位置：4段（右翼の上・左翼の上・下面・無地）。横は付け根からの長さ、縦は前後の位置（絶対の長さ）
  const Z0 = -1.5, Z1 = 1.12;
  const uvFor = (s, z, dir, top) => {
    const f = arcAt(s) / ARC, v = (z - Z0) / (Z1 - Z0);
    const row = top ? (dir > 0 ? 0 : 1) : 2;
    return [dir > 0 || !top ? f : 1 - f, 1 - (row + 0.012 + v * 0.976) / 4];
  };
  // sの範囲と、翼弦のtの範囲を切り出した部品（ふた付き）。法線は面の式から求める
  const wingPart = (s0, s1, t0, t1, dir, span, chord, nose = 0) => {
    const pos = [], nor = [], uv = [], idx = [];
    const e = 0.0025, a = V(0, 0, 0), b = V(0, 0, 0), n = V(0, 0, 0);
    const grid = sign => {
      const base = pos.length / 3;
      for (let j = 0; j <= span; j++) {
        const s = lerp(s0, s1, j / span);
        for (let i = 0; i <= chord; i++) {
          const q = i / chord, t = t0 < 0.001 ? t1 * q * q * (1.6 - 0.6 * q) : lerp(t0, t1, q);
          const p = wingPoint(s, t, sign);
          // 動翼の前の縁を丸める
          if (nose && q < 0.12) { const m = wingPoint(s, t, 1), w = wingPoint(s, t, -1), k = Math.sqrt(q / 0.12); p[0] = lerp((m[0] + w[0]) / 2, p[0], k); p[1] = lerp((m[1] + w[1]) / 2, p[1], k); }
          const ps = wingPoint(Math.min(1, s + e), t, sign), pm = wingPoint(Math.max(0, s - e), t, sign);
          const tp = wingPoint(s, Math.min(1, t + e), sign), tm = wingPoint(s, Math.max(0.0004, t - e), sign);
          a.set(ps[0] - pm[0], ps[1] - pm[1], ps[2] - pm[2]); b.set(tp[0] - tm[0], tp[1] - tm[1], tp[2] - tm[2]);
          n.crossVectors(b, a).normalize().multiplyScalar(sign);
          if (t < 0.0008) n.set(0, 0, -1);
          pos.push(p[0] * dir, p[1], p[2]); nor.push(n.x * dir, n.y, n.z); uv.push(...uvFor(s, p[2], dir, sign > 0));
        }
      }
      for (let j = 0; j < span; j++) for (let i = 0; i < chord; i++) {
        const q = base + j * (chord + 1) + i, r = q + 1, u = q + chord + 1, w = u + 1;
        if ((sign > 0) === (dir > 0)) idx.push(q, r, u, r, w, u); else idx.push(q, u, r, r, u, w);
      }
    };
    grid(1); grid(-1);
    const wall = (pts, nx, ny, nz) => { // 帯状のふた
      const o = pos.length / 3;
      pts.forEach(([p, q, s]) => { for (const v of [p, q]) { pos.push(v[0] * dir, v[1], v[2]); nor.push(nx * dir, ny, nz); uv.push(0.5, 0.1); } });
      for (let i = 0; i < pts.length - 1; i++) { const q = o + i * 2; idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2, q, q + 2, q + 1, q + 1, q + 2, q + 3); }
    };
    if (t1 < 0.99) wall(Array.from({ length: span + 1 }, (_, j) => { const s = lerp(s0, s1, j / span); return [wingPoint(s, t1, 1), wingPoint(s, t1, -1), s]; }), 0, 0, 1);
    for (const [s, sg] of [[s0, -1], [s1, 1]]) if (s > 0.001) wall(Array.from({ length: chord + 1 }, (_, i) => { const t = lerp(Math.max(t0, 0.0005), t1, i / chord); return [wingPoint(s, t, 1), wingPoint(s, t, -1), s]; }), sg, 0, 0);
    return makeGeo(pos, nor, uv, null, idx);
  };

  /* ---------- 翼の模様（色・溝・ざらつき） ---------- */
  const TW = mobile ? 1024 : 2048, TH = mobile ? 1024 : 2048, ROW = TH / 4;
  const cvC = document.createElement('canvas'), cvB = document.createElement('canvas');
  cvC.width = cvB.width = TW; cvC.height = cvB.height = TH;
  const px = f => f / ARC * TW, pz = z => ((z - Z0) / (Z1 - Z0) * 0.976 + 0.012) * ROW;
  const S1 = sAt(1.05), S2 = sAt(2.85), S3 = sAt(2.97), S4 = sAt(4.75), HINGE = 0.755;
  const drawLivery = () => {
    const g = cvC.getContext('2d'), b = cvB.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0); b.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#f7f4ec'; g.fillRect(0, 0, TW, TH);
    b.fillStyle = '#c0c0c0'; b.fillRect(0, 0, TW, TH);
    const leZ = a => crs(K.le, sAt(a)), teZ = a => crs(K.te, sAt(a));
    const along = (fn, a0, a1, n = 60) => Array.from({ length: n + 1 }, (_, i) => { const a = lerp(a0, a1, i / n); return [px(a), pz(fn(a))]; });
    const poly = (ctx, pts) => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); };
    const chordZ = t => a => lerp(leZ(a), teZ(a), t);
    for (let row = 0; row < 3; row++) {
      const flip = row === 1, top = row < 2;
      const set = ctx => { ctx.save(); ctx.beginPath(); ctx.rect(0, row * ROW, TW, ROW); ctx.clip(); ctx.translate(flip ? TW : 0, row * ROW); ctx.scale(flip ? -1 : 1, 1); };
      set(g); set(b);
      // うすい塗装のむら
      const gr = g.createLinearGradient(0, 0, 0, ROW); gr.addColorStop(0, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(170,184,198,0.28)');
      g.fillStyle = gr; g.fillRect(0, 0, TW, ROW);
      if (top) {
        // 前縁に沿う紺の帯と、オレンジの細い線（外へ行くほど細い）
        const strip = (t0, t1, a0, a1, color) => { poly(g, [...along(chordZ(t0), a0, a1), ...along(a => chordZ(lerp(t1, t0 + (t1 - t0) * 0.55, (a - a0) / (a1 - a0)))(a), a0, a1).reverse()]); g.closePath(); g.fillStyle = color; g.fill(); };
        strip(0.03, 0.175, 0, 5.4, '#17365a');
        strip(0.195, 0.222, 0, 5.4, '#f07a1f');
        // 小翼と翼端：オレンジ、境目に紺の線
        const tip = 5.25;
        poly(g, [[px(tip), 0], [TW, 0], [TW, ROW], [px(tip) + px(0.38), ROW]]); g.closePath(); g.fillStyle = '#f07a1f'; g.fill();
        poly(g, [[px(tip - 0.13), 0], [px(tip - 0.05), 0], [px(tip + 0.33), ROW], [px(tip + 0.25), ROW]]); g.closePath(); g.fillStyle = '#17365a'; g.fill();
      } else {
        g.fillStyle = '#c9d6e2'; g.fillRect(0, 0, TW, ROW);
        g.fillStyle = '#f07a1f'; g.fillRect(px(5.25), 0, TW, ROW);
      }
      // 前縁の保護材
      poly(g, [...along(leZ, 0, ARC), ...along(chordZ(0.035), 0, ARC).reverse()]); g.closePath(); g.fillStyle = '#8f9ba6'; g.fill();
      // パネルの線・桁・リベット
      const seam = (pts, w = 2, alpha = 0.42) => {
        poly(g, pts); g.lineWidth = w * TW / 2048; g.strokeStyle = `rgba(34,48,64,${alpha})`; g.stroke();
        poly(b, pts); b.lineWidth = (w + 1.2) * TW / 2048; b.strokeStyle = '#3a3a3a'; b.stroke();
      };
      for (const a of [0.62, 1.05, 1.75, 2.45, 2.91, 3.6, 4.25, 4.8]) seam([[px(a), pz(chordZ(0.035)(a))], [px(a), pz(chordZ(a > 1.04 && a < 4.76 ? HINGE : 1)(a))]]);
      seam(along(chordZ(0.3), 0.3, 5.2)); seam(along(chordZ(0.57), 0.3, 5.2), 1.6, 0.3);
      if (!mobile) for (const t of [0.285, 0.315, 0.585]) for (let a = 0.35; a < 5.2; a += 0.05) {
        g.fillStyle = 'rgba(40,54,70,0.34)'; g.beginPath(); g.arc(px(a), pz(chordZ(t)(a)), 1.5, 0, 7); g.fill();
        b.fillStyle = '#e8e8e8'; b.beginPath(); b.arc(px(a), pz(chordZ(t)(a)), 1.9, 0, 7); b.fill();
      }
      // 点検口
      for (const [a, t] of [[1.4, 0.44], [2.15, 0.44], [3.3, 0.44], [4.0, 0.42]]) { g.beginPath(); b.beginPath(); const X = px(a), Y = pz(chordZ(t)(a)), w = px(0.13), hh = ROW * 0.03; g.rect(X - w / 2, Y - hh / 2, w, hh); b.rect(X - w / 2, Y - hh / 2, w, hh); g.strokeStyle = 'rgba(34,48,64,0.4)'; g.lineWidth = 1.5; g.stroke(); b.strokeStyle = '#3a3a3a'; b.lineWidth = 3; b.stroke(); }
      // 動翼の前のすき間の暗がりと、うすい色
      if (top) {
        poly(g, [...along(chordZ(HINGE + 0.01), 1.05, 4.75), ...along(chordZ(1.02), 1.05, 4.75).reverse()]); g.closePath(); g.fillStyle = '#f07a1f'; g.fill();
        // 動翼の後ろの縁の細い紺
        poly(g, [...along(chordZ(0.955), 1.05, 4.75), ...along(chordZ(1.02), 1.05, 4.75).reverse()]); g.closePath(); g.fillStyle = '#17365a'; g.fill();
        // 付け根：胴と人の落とす影（太陽は右後ろの上なので左前へずらす）
        const off = flip ? 0.30 : -0.12;
        const sh = g.createRadialGradient(0, 0, 0, 0, 0, 1);
        sh.addColorStop(0, 'rgba(22,34,58,0.62)'); sh.addColorStop(0.55, 'rgba(22,34,58,0.40)'); sh.addColorStop(1, 'rgba(22,34,58,0)');
        g.save(); g.translate(px(off), pz(-0.25)); g.scale(px(0.72), ROW * 0.46); g.fillStyle = sh; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill(); g.restore();
      }
      g.restore(); b.restore();
    }
    // 文字：1字ずつ翼の幅に合わせて置く（後ろのカメラから正しい向きで読める）
    const word = 'SKY HIGH!!!', unitZ = ROW * 0.976 / (Z1 - Z0), unitA = TW / ARC;
    for (const row of [0, 1]) {
      g.save(); g.beginPath(); g.rect(0, row * ROW, TW, ROW); g.clip();
      g.font = 'italic 800 100px Outfit, "Arial Black", sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = '#17365a';
      const widths = [...word].map(c => g.measureText(c).width), total = widths.reduce((a, b) => a + b, 0);
      const A0 = 1.12, A1 = 4.62; let used = 0;
      [...word].forEach((c, k) => {
        const f0 = used / total, a = row === 0 ? lerp(A0, A1, f0) : lerp(A1, A0, f0); used += widths[k];
        const cw = (A1 - A0) / total, mid = row === 0 ? a + widths[k] * cw / 2 : a - widths[k] * cw / 2;
        const base = chordZ(0.70)(mid), hz = (chordZ(0.70)(mid) - chordZ(0.285)(mid)), d = 0.05, slope = (chordZ(0.70)(mid + d) - chordZ(0.70)(mid - d)) / (2 * d) * (row === 0 ? 1 : -1);
        g.save();
        g.translate(row === 0 ? a * unitA : TW - a * unitA, row * ROW + pz(chordZ(0.70)(a)));
        g.transform(cw * unitA, slope * cw * unitZ, 0, hz * unitZ / 72, 0, 0);
        g.fillText(c, 0, 0); g.restore();
      });
      g.restore();
    }
  };
  drawLivery();
  const tex = (cv, srgb) => { const t = new THREE.CanvasTexture(cv); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = mobile ? 4 : 12; return t; };
  const wingMap = tex(cvC, true), wingBump = mobile ? null : tex(cvB, false);
  // 書体のCSSはあとから届くことがあるので、使えるようになった時点で文字を描き直す
  const useFont = async () => {
    const faces = await document.fonts.load('italic 800 80px Outfit').catch(() => []);
    if (!faces.length) return;
    document.fonts.removeEventListener('loadingdone', useFont);
    drawLivery(); wingMap.needsUpdate = true; if (wingBump) wingBump.needsUpdate = true;
  };
  if (document.fonts?.load) { document.fonts.addEventListener('loadingdone', useFont); useFont(); }

  /* ---------- 材質 ---------- */
  const env = C.env ? { envMap: C.env } : {};
  const std = (p, o) => patch(new THREE.MeshStandardMaterial({ ...env, ...p }), { noise: false, ...o });
  const phys = (p, o) => (mobile ? std((({ clearcoat, clearcoatRoughness, ...r }) => r)(p), o) : patch(new THREE.MeshPhysicalMaterial({ ...env, ...p }), { noise: false, ...o }));
  const wingMat = phys({ map: wingMap, ...(wingBump ? { bumpMap: wingBump, bumpScale: 0.9 } : {}), roughness: 0.42, metalness: 0, clearcoat: 0.7, clearcoatRoughness: 0.12, envMapIntensity: 1.0, side: THREE.DoubleSide }, { key: 'g-wing', emissive: 'totalEmissiveRadiance += diffuseColor.rgb * 0.13;' });
  const paintMat = phys({ vertexColors: true, roughness: 0.4, metalness: 0.02, clearcoat: 0.8, clearcoatRoughness: 0.1, envMapIntensity: 1.0 }, { key: 'g-paint', ...SPLIT, emissive: 'totalEmissiveRadiance += diffuseColor.rgb * 0.10;' });
  const metalMat = std({ vertexColors: true, roughness: 0.34, metalness: 0.85, envMapIntensity: 1.1, side: THREE.DoubleSide }, { key: 'g-metal', ...SPLIT });
  // 布：しわは位置のノイズで法線をゆらす
  const clothMat = std({ vertexColors: true, roughness: 0.82, metalness: 0, envMapIntensity: 0.55 }, mobile ? { key: 'g-cloth-m', ...SPLIT } : {
    key: 'g-cloth', noise: true, ...SPLIT,
    normal: `{
      vec2 q1 = vLPos.xz * vec2(9.0, 22.0) + vLPos.y * 11.0;
      float w0 = fbm4(q1), wx = fbm4(q1 + vec2(0.35, 0.0)), wz = fbm4(q1 + vec2(0.0, 0.35));
      normal = normalize(normal + (viewMatrix * vec4(w0 - wx, 0.0, w0 - wz, 0.0)).xyz * 1.5);
    }`,
  });
  const visorMat = std({ color: '#0b1118', roughness: 0.12, metalness: 0.4, envMapIntensity: 1.5 }, { key: 'g-visor' });
  const glassMat = std({ color: '#bfe4f5', roughness: 0.05, metalness: 0, transparent: true, opacity: 0.32, envMapIntensity: 1.8, side: THREE.DoubleSide, depthWrite: false }, { key: 'g-glass' });
  const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.55, 0.2).multiplyScalar(3.2) });

  const add = (geo, mat, parent = object) => { const m = new THREE.Mesh(geo, mat); m.castShadow = mat !== glassMat && mat !== glowMat; parent.add(m); return m; };

  /* ---------- 翼と動翼 ---------- */
  const wings = [], movers = [];
  const cN = N(26);
  for (const dir of [1, -1]) {
    wings.push(wingPart(0, S1, 0, 1, dir, N(14), cN), wingPart(S1, S2, 0, HINGE, dir, N(14), cN), wingPart(S2, S3, 0, 1, dir, 2, cN), wingPart(S3, S4, 0, HINGE, dir, N(14), cN), wingPart(S4, 1, 0, 1, dir, N(26), cN));
    for (const [a, b, kind] of [[S1, S2, 'flap'], [S3, S4, 'aileron']]) {
      const pad = 0.0022, geo = wingPart(a + pad, b - pad, HINGE + 0.012, 1, dir, N(12), N(9), 1);
      const p0 = wingPoint(a, HINGE + 0.03, 1), q0 = wingPoint(a, HINGE + 0.03, -1), p1 = wingPoint(b, HINGE + 0.03, 1), q1 = wingPoint(b, HINGE + 0.03, -1);
      const o = V((p0[0] + q0[0]) / 2 * dir, (p0[1] + q0[1]) / 2, (p0[2] + q0[2]) / 2), e = V((p1[0] + q1[0]) / 2 * dir, (p1[1] + q1[1]) / 2, (p1[2] + q1[2]) / 2);
      geo.translate(-o.x, -o.y, -o.z);
      const m = add(geo, wingMat); m.position.copy(o);
      movers.push({ m, axis: e.sub(o).normalize().multiplyScalar(dir), kind, dir });
    }
  }
  add(merge(wings), wingMat);

  /* ---------- 胴・尾翼 ---------- */
  const paint = [], metal = [], cloth = [], visor = [];
  // 細長い胴。上は人を支えて平ら、前はとがり、後ろは噴射口へ
  const BODY = [[-2.12, -0.13, 0.012, 0.012], [-2.03, -0.13, 0.085, 0.068], [-1.84, -0.13, 0.165, 0.125], [-1.55, -0.135, 0.245, 0.19], [-1.0, -0.15, 0.31, 0.245], [-0.3, -0.165, 0.345, 0.275], [0.4, -0.165, 0.335, 0.27], [1.0, -0.15, 0.295, 0.245], [1.5, -0.135, 0.25, 0.215], [1.86, -0.125, 0.215, 0.19]];
  const bodyCol = (x, y, z) => (z > 1.45 ? [COL.white, COL.grey, z - 1.66, 0.03] : z > 0.9 ? [COL.orange, COL.white, Math.abs(z - 1.24) - 0.05, 0] : z < -1.5 ? [COL.orange, COL.white, z + 1.88, 0.05] : [COL.navy, COL.white, y + 0.235, 0]);
  paint.push(tint(tube(BODY.map(([z, y, w, h]) => [0, y, z, w, h]), N(72), N(36), 2.35, false), bodyCol));
  // 左右の吸気口（翼の付け根の下）
  for (const d of [1, -1]) {
    paint.push(tint(tube([[0.40 * d, -0.17, -1.02, 0.115, 0.125], [0.415 * d, -0.17, -0.96, 0.13, 0.14], [0.40 * d, -0.17, -0.4, 0.135, 0.145], [0.33 * d, -0.17, 0.4, 0.12, 0.13], [0.24 * d, -0.16, 1.1, 0.06, 0.08]], N(26), N(22), 2.6, false), (x, y, z) => [COL.orange, COL.white, z + 0.80, 0.03]));
    metal.push(tint(tube([[0.40 * d, -0.17, -1.01, 0.108, 0.118], [0.40 * d, -0.17, -0.7, 0.09, 0.1]], 3, N(20), 2.6), COL.dark));
  }
  // 噴射口：外側の輪・内側の段・中の光
  const ring = (r0, z0, r1, z1, y = -0.125) => new THREE.CylinderGeometry(r1, r0, z1 - z0, N(36), 1, true).rotateX(Math.PI / 2).translate(0, y, (z0 + z1) / 2);
  metal.push(tint(ring(0.205, 1.82, 0.178, 2.06), new THREE.Color('#6b6f78')), tint(ring(0.176, 2.06, 0.15, 1.86), new THREE.Color('#8a5a3c')), tint(ring(0.135, 1.9, 0.118, 2.12), new THREE.Color('#4a4550')));
  metal.push(tint(new THREE.ConeGeometry(0.075, 0.26, N(20)).rotateX(Math.PI / 2).translate(0, -0.125, 2.06), new THREE.Color('#7a5a48')));
  add(new THREE.CircleGeometry(0.165, N(30)).translate(0, -0.125, 1.92), glowMat);
  // 2本の細い支えと、外へ開いた尾翼・それをつなぐ水平の翼
  const foil = (path, steps, chordPts, colorFn) => { // path: [x, y, z(前縁), 翼弦, 厚み比, 傾きcos, sin]
    const pos = [], idx = [], n = chordPts * 2;
    for (let j = 0; j <= steps; j++) {
      const v = [0, 1, 2, 3, 4, 5, 6].map(k => crs(path.map(p => p[k]), j / steps));
      for (let i = 0; i < n; i++) {
        const up = i < chordPts, t = up ? i / chordPts : 1 - (i - chordPts) / chordPts, h = (halfT(Math.max(t, 0.0001)) * v[4] + 0.002) * v[3] * (up ? 1 : -1);
        pos.push(v[0] + v[5] * h, v[1] + v[6] * h, v[2] + t * v[3]);
      }
    }
    for (let j = 0; j < steps; j++) for (let i = 0; i < n; i++) { const a = j * n + i, b = j * n + (i + 1) % n; idx.push(a, b, a + n, b, b + n, a + n); }
    for (const j of [0, steps]) for (let i = 1; i < n - 1; i++) { const o = j * n; if (j) idx.push(o, o + i, o + i + 1); else idx.push(o, o + i + 1, o + i); }
    return tint(makeGeo(pos, null, null, null, idx), colorFn);
  };
  for (const d of [1, -1]) {
    paint.push(tint(tube([[0.92 * d, 0.06, -0.55, 0.02, 0.02], [0.92 * d, 0.06, -0.2, 0.065, 0.075], [0.92 * d, 0.055, 0.6, 0.07, 0.075], [0.93 * d, 0.08, 1.5, 0.052, 0.055], [0.94 * d, 0.13, 2.3, 0.04, 0.042], [0.94 * d, 0.14, 2.62, 0.012, 0.012]], N(30), N(14)), (x, y, z) => [COL.white, COL.orange, z - 2.42, 0]));
    const c = Math.cos(0.42), s = Math.sin(0.42);
    const fin = [0, 0.33, 0.66, 1].map(f => { const h = 0.86 * f; return [(0.94 + h * s) * d, 0.13 + h * c, 1.72 + f * 0.46 + f * f * 0.12, 0.72 - 0.4 * f, 0.09, c * d, -s]; });
    if (d < 0) fin.reverse();
    paint.push(foil(fin, N(12), N(12), (x, y) => [COL.white, COL.orange, y - 0.62, 0.06]));
  }
  paint.push(foil([[-0.94, 0.15, 2.02, 0.44, 0.09, 0, 1], [0, 0.17, 1.98, 0.48, 0.1, 0, 1], [0.94, 0.15, 2.02, 0.44, 0.09, 0, 1]], N(16), N(10), (x, y, z) => [COL.white, COL.orange, z - 2.27, 0.035]));
  // 人を支えるパッドと、ハンドルの枠
  cloth.push(tint(tube([[0, 0.12, -0.56, 0.16, 0.035], [0, 0.13, -0.42, 0.235, 0.055], [0, 0.125, 0.1, 0.235, 0.055], [0, 0.12, 0.62, 0.22, 0.05], [0, 0.10, 0.78, 0.17, 0.03]], N(20), N(18), 3.4), COL.dark));
  for (const d of [1, -1]) cloth.push(tint(tube([[0.125 * d, 0.10, 0.85, 0.06, 0.02], [0.125 * d, 0.105, 0.95, 0.085, 0.04], [0.13 * d, 0.10, 1.3, 0.08, 0.04], [0.13 * d, 0.08, 1.42, 0.05, 0.02]], N(10), N(12), 3), COL.dark));
  metal.push(tint(tube([[-0.36, 0.175, -1.02, 0.02, 0.02], [-0.2, 0.18, -1.06, 0.02, 0.02], [0, 0.18, -1.075, 0.02, 0.02], [0.2, 0.18, -1.06, 0.02, 0.02], [0.36, 0.175, -1.02, 0.02, 0.02]], N(18), 8), COL.dark));
  for (const d of [1, -1]) metal.push(tint(tube([[0.16 * d, 0.18, -1.06, 0.018, 0.018], [0.15 * d, 0.04, -1.12, 0.022, 0.022]], 3, 8), COL.grey));

  /* ---------- 人（うつ伏せ。両手でハンドルを握り、頭を起こして前を見る） ---------- */
  const TORSO = [[0, 0.335, -0.56, 0.075, 0.07], [0, 0.325, -0.49, 0.125, 0.095], [0, 0.315, -0.40, 0.205, 0.125], [0, 0.305, -0.27, 0.232, 0.142], [0, 0.295, -0.08, 0.212, 0.140], [0, 0.275, 0.14, 0.176, 0.122], [0, 0.268, 0.30, 0.172, 0.122], [0, 0.270, 0.42, 0.186, 0.132]];
  const jacketCol = (x, y, z) => (z > 0.2 ? [COL.jacket, COL.jacketDark, z - 0.36, 0] : z > -0.2 ? COL.jacket : z > -0.33 ? [COL.cream, COL.jacket, z + 0.285, 0] : [COL.jacketDark, COL.cream, z + 0.335, 0]);
  cloth.push(tint(tube(TORSO, N(64), N(44), 2.25), jacketCol));
  // 腰から脚・ブーツ
  cloth.push(tint(tube([[0, 0.268, 0.38, 0.176, 0.122], [0, 0.266, 0.50, 0.192, 0.136], [0, 0.258, 0.62, 0.186, 0.128], [0, 0.245, 0.70, 0.15, 0.09]], N(16), N(30), 2.3), (x, y, z) => [COL.belt, COL.pants, z - 0.425, 0]));
  for (const d of [1, -1]) {
    cloth.push(tint(tube([[0.092 * d, 0.25, 0.52, 0.096, 0.105], [0.102 * d, 0.24, 0.72, 0.092, 0.096], [0.118 * d, 0.222, 0.94, 0.070, 0.072], [0.124 * d, 0.218, 1.03, 0.066, 0.070], [0.128 * d, 0.222, 1.17, 0.070, 0.074], [0.126 * d, 0.228, 1.34, 0.050, 0.052], [0.124 * d, 0.232, 1.42, 0.046, 0.050]], N(34), N(20)), COL.pants));
    // ブーツ：足首から、つま先を後ろへ伸ばす。底は暗い板
    cloth.push(tint(tube([[0.124 * d, 0.232, 1.30, 0.058, 0.060], [0.124 * d, 0.238, 1.42, 0.060, 0.064], [0.126 * d, 0.236, 1.52, 0.058, 0.066], [0.130 * d, 0.206, 1.62, 0.054, 0.050], [0.132 * d, 0.176, 1.71, 0.038, 0.030]], N(18), N(16), 2.5), (x, y, z) => [COL.cream, COL.boot, z - 1.335, 0]));
    // 肩から腕・手袋
    cloth.push(tint(tube([[0.150 * d, 0.325, -0.30, 0.080, 0.090], [0.215 * d, 0.325, -0.375, 0.086, 0.092], [0.285 * d, 0.290, -0.50, 0.070, 0.074], [0.345 * d, 0.245, -0.635, 0.058, 0.061], [0.350 * d, 0.225, -0.74, 0.058, 0.060], [0.325 * d, 0.205, -0.88, 0.046, 0.047], [0.305 * d, 0.195, -0.96, 0.038, 0.039]], N(34), N(20)), (x, y, z) => (z < -0.7 ? [COL.jacketDark, COL.jacket, z + 0.90, 0] : z < -0.425 ? [COL.jacket, COL.cream, z + 0.445, 0] : [COL.cream, COL.jacketDark, z + 0.40, 0])));
    cloth.push(tint(tube([[0.306 * d, 0.196, -0.925, 0.044, 0.044], [0.300 * d, 0.194, -0.99, 0.048, 0.046], [0.292 * d, 0.192, -1.045, 0.052, 0.050], [0.286 * d, 0.182, -1.095, 0.040, 0.036]], N(12), N(14), 2.6), COL.glove));
    // ハーネス：肩からの帯
    cloth.push(tint(tube([[0.095 * d, 0.425, -0.44, 0.022, 0.012], [0.105 * d, 0.452, -0.28, 0.022, 0.012], [0.085 * d, 0.440, -0.05, 0.022, 0.012], [0.050 * d, 0.402, 0.13, 0.022, 0.012]], N(20), 8, 3), COL.belt));
  }
  cloth.push(tint(tube([[-0.19, 0.315, 0.13, 0.024, 0.012], [-0.12, 0.383, 0.13, 0.024, 0.012], [0, 0.402, 0.13, 0.024, 0.012], [0.12, 0.383, 0.13, 0.024, 0.012], [0.19, 0.315, 0.13, 0.024, 0.012]], N(18), 8, 3), COL.belt));
  metal.push(tint(ball(0, 0.413, 0.13, 0.032, 0.014, 0.032, 14, 8), COL.grey));
  // 首と襟
  cloth.push(tint(tube([[0, 0.350, -0.50, 0.085, 0.085], [0, 0.385, -0.56, 0.072, 0.074], [0, 0.41, -0.60, 0.066, 0.068]], N(10), N(18)), (x, y, z) => [COL.skin, COL.jacketDark, z + 0.555, 0]));
  // 頭：ヘルメット（白、紺とオレンジの帯）＋VRのヘッドセット
  const H = { x: 0, y: 0.495, z: -0.665 };
  const helmet = new THREE.SphereGeometry(1, N(40), N(28), 0, Math.PI * 2, 0, Math.PI * 0.66).scale(0.142, 0.158, 0.172).rotateX(0.34).translate(H.x, H.y, H.z);
  paint.push(tint(helmet, x => [COL.orange, COL.white, Math.abs(x) - 0.020, 0.022]));
  cloth.push(tint(ball(H.x, H.y - 0.035, H.z - 0.025, 0.106, 0.118, 0.125, N(22), N(16)), COL.skin));
  const headset = new THREE.BoxGeometry(1, 1, 1, 8, 4, 4);
  { const p = headset.attributes.position; for (let i = 0; i < p.count; i++) { const v = V(p.getX(i), p.getY(i), p.getZ(i)); const r = Math.pow(Math.abs(v.x * 2) ** 5 + Math.abs(v.y * 2) ** 5 + Math.abs(v.z * 2) ** 5, 1 / 5) || 1; v.multiplyScalar(1 / Math.max(r, 0.001) * Math.max(Math.abs(v.x * 2), Math.abs(v.y * 2), Math.abs(v.z * 2))); p.setXYZ(i, v.x * 0.215, v.y * 0.115, v.z * 0.105 + v.x * v.x * 0.05); } headset.computeVertexNormals(); }
  paint.push(tint(headset.clone().toNonIndexed().translate(H.x, H.y - 0.012, H.z - 0.155), COL.white));
  visor.push(tint(new THREE.SphereGeometry(1, 18, 10).scale(0.088, 0.040, 0.012).translate(H.x, H.y - 0.012, H.z - 0.207), COL.dark));
  // ヘッドセットのバンド（後頭部をまわる）とつまみ
  const strap = new THREE.TorusGeometry(1, 0.085, 8, N(44)).rotateX(Math.PI / 2).scale(0.150, 0.22, 0.178).rotateX(0.10).translate(H.x, H.y + 0.004, H.z);
  cloth.push(tint(strap, COL.dark));
  metal.push(tint(new THREE.CylinderGeometry(0.03, 0.03, 0.03, 18).rotateX(Math.PI / 2).translate(H.x, H.y + 0.018, H.z + 0.182), COL.grey));

  // 風よけ（透明な曲面）
  {
    const pos = [], idx = [], w = N(18), h = N(8);
    for (let j = 0; j <= h; j++) for (let i = 0; i <= w; i++) {
      const a = (i / w - 0.5) * 2.1, f = j / h, r = 0.40 - 0.06 * f;
      pos.push(Math.sin(a) * r, 0.055 + f * 0.27 * Math.cos(a * 0.62), -1.02 - Math.cos(a) * r * 0.95 + f * 0.24);
    }
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const a = j * (w + 1) + i; idx.push(a, a + 1, a + w + 1, a + 1, a + w + 2, a + w + 1); }
    const m = add(makeGeo(pos, null, null, null, idx), glassMat); m.renderOrder = 3;
  }

  const strip = list => list.map(g => { const q = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(q.attributes)) if (!['position', 'normal', 'color', 'aCol2', 'aEdge'].includes(k)) q.deleteAttribute(k); return q; });
  add(merge(strip(paint)), paintMat); add(merge(strip(metal)), metalMat); add(merge(strip(cloth)), clothMat); add(merge(strip(visor)), visorMat);

  /* ---------- スカーフ（厚みのある布の帯） ---------- */
  const SN = mobile ? 14 : 26, SW = mobile ? 2 : 4, SLEN = 1.25;
  const sp = new Float32Array((SN + 1) * (SW + 1) * 3), si = [];
  for (let j = 0; j < SN; j++) for (let i = 0; i < SW; i++) { const a = j * (SW + 1) + i; si.push(a, a + SW + 1, a + 1, a + 1, a + SW + 1, a + SW + 2); }
  const scarfGeo = new THREE.BufferGeometry();
  scarfGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3).setUsage(THREE.DynamicDrawUsage));
  scarfGeo.setIndex(si); scarfGeo.computeVertexNormals();
  const scarf = add(scarfGeo, std({ color: '#f6efe0', roughness: 0.75, side: THREE.DoubleSide, envMapIntensity: 0.6 }, { key: 'g-scarf', albedo: 'if (abs(fract(vLPos.z * 4.2 + 0.2) - 0.5) > 0.36) diffuseColor.rgb = vec3(0.80, 0.20, 0.04);' }));
  scarf.frustumCulled = false;
  const waveScarf = (time, speed, bank) => {
    const amp = 0.03 + 0.0022 * speed;
    for (let j = 0; j <= SN; j++) {
      const f = j / SN, z = -0.53 + f * SLEN;
      const y = 0.47 + f * 0.30 + (Math.sin(time * 10.5 - f * 8) * 1.5 + Math.sin(time * 6.1 - f * 4.3)) * amp * f;
      const x = 0.10 * f + Math.sin(time * 4.6 - f * 5.4) * amp * 1.1 * f - bank * 0.25 * f * f;
      const tw = Math.sin(time * 8.2 - f * 6.5) * 0.75 * f, hw = 0.075 * (1 - 0.25 * f) * (0.65 + 0.35 * ss(0, 0.15, f));
      for (let i = 0; i <= SW; i++) {
        const q = i / SW * 2 - 1, o = (j * (SW + 1) + i) * 3;
        sp[o] = x + q * hw * Math.cos(tw); sp[o + 1] = y + q * hw * Math.sin(tw) + (1 - q * q) * 0.012; sp[o + 2] = z;
      }
    }
    scarfGeo.attributes.position.needsUpdate = true; scarfGeo.computeVertexNormals();
  };
  waveScarf(0, 24, 0);

  /* ---------- 翼端からの細い飛行機雲 ---------- */
  const TN = mobile ? 32 : 64, TLEN = 46;
  const trails = new THREE.Group();
  const tipLocal = [1, -1].map(d => { const p = wingPoint(1, 0.7, 1); return V(p[0] * d, p[1], p[2]); });
  const trailMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: 'attribute float aAlpha; attribute float aSide; varying float vA, vS; void main() { vA = aAlpha; vS = aSide; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying float vA, vS; void main() { float e = max(1.0 - vS * vS, 0.0); gl_FragColor = vec4(vec3(1.25), vA * e); if (gl_FragColor.a < 0.004) discard;
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  });
  const tracks = tipLocal.map(local => {
    const hist = new Float32Array(TN * 4); // x, y, 進んだ距離, 濃さ
    const pos = new Float32Array(TN * 2 * 3), al = new Float32Array(TN * 2), sd = new Float32Array(TN * 2), idx = [];
    for (let i = 0; i < TN; i++) { sd[i * 2] = -1; sd[i * 2 + 1] = 1; if (i < TN - 1) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(al, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSide', new THREE.BufferAttribute(sd, 1)); geo.setIndex(idx);
    const m = new THREE.Mesh(geo, trailMat); m.frustumCulled = false; m.renderOrder = 4; trails.add(m);
    return { local, hist, pos, al, geo, count: 0 };
  });
  const tmp = V(0, 0, 0); let lastTravel = null, lastBank = 0, lastPitch = 0, stiffB = 0, stiffP = 0;
  const flowTrails = (flight, moved) => {
    const strength = clamp(0.16 + Math.abs(flight.bank) * 0.75 + Math.abs(flight.pitch) * 0.35, 0, 0.62);
    object.updateMatrixWorld();
    for (const t of tracks) {
      const h = t.hist;
      for (let i = 0; i < t.count; i++) h[i * 4 + 2] += moved;
      tmp.copy(t.local).applyMatrix4(object.matrixWorld);
      const gap = TLEN / (TN - 2);
      if (t.count < 2 || h[6] - tmp.z >= gap) { // 1つずらして新しい点を足す
        t.count = Math.min(TN, t.count + 1);
        for (let i = t.count - 1; i > 0; i--) for (let k = 0; k < 4; k++) h[i * 4 + k] = h[(i - 1) * 4 + k];
      }
      h[0] = tmp.x; h[1] = tmp.y; h[2] = tmp.z; h[3] = strength;
      for (let i = 0; i < TN; i++) {
        const j = Math.min(i, t.count - 1), f = clamp((h[j * 4 + 2] - tmp.z) / TLEN, 0, 1), w = 0.018 + 0.085 * Math.pow(f, 0.7);
        for (const s of [0, 1]) { const o = (i * 2 + s) * 3, q = s * 2 - 1; t.pos[o] = h[j * 4] + q * w * 0.8; t.pos[o + 1] = h[j * 4 + 1] + q * w * 0.6; t.pos[o + 2] = h[j * 4 + 2]; t.al[i * 2 + s] = h[j * 4 + 3] * Math.pow(1 - f, 1.6) * ss(0, 0.03, f + 0.012); }
      }
      t.geo.attributes.position.needsUpdate = true; t.geo.attributes.aAlpha.needsUpdate = true;
    }
  };

  const qa = new THREE.Quaternion();
  return {
    object, trails,
    update({ flight, dt, time, reduced }) {
      const travel = flight.travel || 0;
      let moved = lastTravel === null ? 0 : travel - lastTravel; lastTravel = travel;
      if (moved < 0 || moved > 20) moved = 0;
      trails.visible = !reduced;
      if (dt > 0) {
        const k = 1 - Math.exp(-6 * dt), kb = (flight.bank - lastBank) / dt, kp = (flight.pitch - lastPitch) / dt;
        stiffB += (clamp(kb * 0.55, -0.32, 0.32) - stiffB) * k; stiffP += (clamp(kp * 0.4, -0.26, 0.26) - stiffP) * k;
      }
      lastBank = flight.bank; lastPitch = flight.pitch;
      // 補助翼は左右逆に、フラップは機首の上げ下げに合わせて動く
      for (const { m, axis, kind, dir } of movers) m.quaternion.copy(qa.setFromAxisAngle(axis, kind === 'aileron' ? stiffB * dir + stiffP * 0.4 : stiffP));
      if (!reduced) { waveScarf(flight.time, flight.speed || 24, flight.bank); flowTrails(flight, moved); }
    },
  };
}

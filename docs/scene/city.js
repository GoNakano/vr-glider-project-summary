import {
  CITY_P, CITY_LEN, CITY_BLOCK, CITY_ROAD, CITY_WALK, MAIN_ROAD,
  GROUND_Y, LAND_COPIES, makeRandom, clamp
} from './common.js';

// 後方へ抜けた写しを遠景へ回す。影の頂点にも同じ補正を使う。
const span = (LAND_COPIES * CITY_P).toFixed(1);
const wrapVertex = `
  float cityZ = modelMatrix[3].z + instanceMatrix[3].z;
  float dzCity = -${span} * floor((cityZ + ${span} - 340.0) / ${span});
  vec3 cityAxisX = instanceMatrix[0].xyz;
  vec3 cityAxisY = instanceMatrix[1].xyz;
  vec3 cityAxisZ = instanceMatrix[2].xyz;
  transformed += dzCity * vec3(cityAxisX.z, cityAxisY.z, cityAxisZ.z)
    / vec3(dot(cityAxisX,cityAxisX), dot(cityAxisY,cityAxisY), dot(cityAxisZ,cityAxisZ));
`;

const rimVertex = `
  transformed.y = min(position.y, 1.0)
    + max(position.y - 1.0, 0.0) / length(instanceMatrix[1].xyz);
`;
const driveHead = 'attribute vec4 cityLane; uniform float cityClock;';
const driveVertex = `
  if (cityLane.w > 0.5 && position.y > 0.88 && abs(position.z) > 0.5) {
    transformed.z = sign(position.z) * (position.y > 1.4 ? 1.85 : 1.97);
  }
  float laneT = fract(cityLane.x + cityLane.y * (cityClock / 240.0));
  transformed.z += (laneT - 0.5) * cityLane.z / length(instanceMatrix[2].xyz);
  transformed.y -= (1.0 - smoothstep(0.0, 0.043, min(laneT, 1.0-laneT))) * 1.8;
`;

function depthMaterial(T, key, vertex, clock) {
  const mat = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking });
  mat.customProgramCacheKey = () => 'city-depth-' + key;
  mat.onBeforeCompile = shader => {
    if (clock) shader.uniforms.cityClock = clock;
    shader.vertexShader = (clock ? driveHead + '\n' : '') +
      shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n' + vertex + wrapVertex);
  };
  return mat;
}

const edgeGLSL = `
  float coverCity(float d, float w) { return 1.0 - smoothstep(-w, w, d); }
  float boxCity(vec2 d, vec2 w) { return coverCity(d.x,w.x)*coverCity(d.y,w.y); }
`;

// 壁と屋上で座標を分け、写しによらない窓番号を作る。
function facadeMaterial(C) {
  const { THREE: T, mobile } = C;
  return C.patch(new T.MeshStandardMaterial({ roughness: 0.83 }), {
    key: 'city-shell-' + mobile,
    vertexHead: 'attribute vec4 cityBlock; varying vec4 vBlock;',
    vertex: rimVertex + wrapVertex + 'vBlock = cityBlock;',
    fragmentHead: edgeGLSL + `
      varying vec4 vBlock;
      uniform vec3 uSkyLow, uSkyMid, uSkyTop;
    `,
    albedo: `
      float style = vBlock.x, seed = vBlock.y;
      vec2 plan = vLPos.xz * vIScale.xz;
      vec3 sideways = cross(vec3(0.0,1.0,0.0), vWNor);
      float breadth = dot(abs(sideways.xz),vIScale.xz);
      float alongWall = dot(plan,sideways.xz);
      float courses = vBlock.z;
      bool curtainWall = style < 0.5 || style > 3.5;
      bool flats = abs(style-2.0) < 0.5;
      bool clay = abs(style-3.0) < 0.5;
      float bays = max(2.0, floor(breadth / (curtainWall ? 1.65 : 2.55) + 0.5));
      vec2 cell = vec2((alongWall/max(0.1,breadth)+0.5)*bays, vLPos.y*courses);
      vec2 aa = max(fwidth(cell)*0.55, vec2(0.002));
      vec2 roofAA = max(fwidth(plan)*0.55, vec2(0.005));
      float glass = 0.0, lightRoom = 0.0;
      vec2 bevel = vec2(0.0);
      vec3 wallPaint = diffuseColor.rgb;
      vec3 trim = mix(wallPaint,vec3(0.92,0.88,0.78),0.6);
      if (vWNor.y > 0.5 && vLPos.y < 1.1) {
        vec2 border = 0.5*vIScale.xz - abs(plan);
        vec2 sheet = abs(fract(plan/vec2(1.18,4.7)+seed)-0.5)*vec2(1.18,4.7);
        float edgeShade = smoothstep(0.12,0.95,min(border.x,border.y));
        float seams = max(coverCity(sheet.x-0.026,roofAA.x),coverCity(sheet.y-0.035,roofAA.y));
        float clarity = 1.0-smoothstep(0.08,0.55,max(roofAA.x,roofAA.y));
        float patchiness = ${mobile ? 'seed' : 'vnoise(plan*0.46+seed*53.0)'};
        vec3 membrane = mix(vec3(0.32,0.395,0.43),vec3(0.73,0.69,0.56),seed);
        diffuseColor.rgb = mix(membrane,wallPaint,0.17)
          * (0.9+patchiness*0.16-0.21*seams*clarity) * mix(0.57,1.0,edgeShade);
        ${mobile ? '' : `
        if (vBlock.w < -0.5) {
          vec2 loftDir = vec2(vBlock.w < -1.5 ? 1.0 : -1.0, seed < 0.43 ? 1.0 : -1.0);
          vec2 loftHalf = min(vec2(2.2,1.85),vIScale.xz*0.17);
          vec2 outsideLoft = abs(plan-loftDir*vIScale.xz*0.23)-loftHalf;
          diffuseColor.rgb *= mix(0.62,1.0,smoothstep(0.0,0.64,length(max(outsideLoft,vec2(0.0)))));
        }
        `}
        if (vBlock.w > 0.5) {
          vec2 mark = plan/min(vIScale.x,vIScale.z);
          float mw = max(roofAA.x,roofAA.y)/min(vIScale.x,vIScale.z);
          float radius = length(mark);
          float ring = coverCity(abs(radius-0.36)-0.014,mw);
          vec2 h = abs(mark);
          float bars = max(boxCity(vec2(abs(h.x-0.11)-0.023,h.y-0.18),vec2(mw)),
                           boxCity(h-vec2(0.11,0.025),vec2(mw)));
          diffuseColor.rgb = mix(diffuseColor.rgb,vec3(0.15,0.31,0.31),coverCity(radius-0.4,mw));
          diffuseColor.rgb = mix(diffuseColor.rgb,vec3(0.99,0.88,0.57),max(ring,bars));
        }
      } else if (vLPos.y > 1.0 || abs(vWNor.y) > 0.5) {
        diffuseColor.rgb = trim * (vWNor.y > 0.5 ? 1.12 : 0.81);
      } else {
        bool shop = cell.y < 1.0 && style < 4.5;
        vec2 local = fract(cell)-0.5;
        vec2 pane = curtainWall ? vec2(0.472,0.428) : vec2(0.355,0.306);
        if (flats || shop) pane = vec2(0.448,0.397);
        vec2 edge = abs(local)-pane;
        float detail = 1.0-smoothstep(0.09,0.46,max(aa.x,aa.y));
        float micro = 1.0-smoothstep(0.025,0.155,max(aa.x,aa.y));
        vec2 windowID = floor(cell) + floor(seed*977.0+0.5)*0.13 + floor(vWNor.xz*2.0+0.5)*16.0;
        lightRoom = mix(0.5,hash12(windowID),detail);
        float curtain = coverCity(local.x+0.49-lightRoom*lightRoom*0.76,aa.x);
        float opening = boxCity(edge,aa);
        float band = coverCity(0.5-abs(local.y)-0.026,aa.y);
        float inset = max(coverCity(local.x+pane.x-0.075,aa.x),
                          coverCity(pane.y-local.y-0.095,aa.y));
        ${mobile ? `
        glass = mix(4.0*pane.x*pane.y,opening,detail);
        vec3 room = vec3(0.034,0.069,0.107)+vec3(0.16,0.145,0.11)*curtain*detail;
        room *= 1.0 - 0.45*inset*detail;
        diffuseColor.rgb = mix(wallPaint*(1.0-band*0.35*detail),room,glass);
        if (flats || shop) {
          float stripe = coverCity(abs(local.y-(shop ? 0.33 : -0.18))-0.065,aa.y)*detail;
          diffuseColor.rgb = mix(diffuseColor.rgb,shop ? vec3(0.78,0.27,0.09) : trim,stripe);
          glass *= 1.0-stripe;
        }
        ` : `
        float frame = boxCity(edge-0.035,aa)-opening;
        float joinLine = coverCity(abs(local.x)-0.018,aa.x);
        vec3 masonry = wallPaint;
        vec2 wallM = vec2(alongWall,vLPos.y*vIScale.y);
        float streak = vnoise(vec2(wallM.x*2.3,wallM.y*0.27)+seed*27.0);
        float rain = smoothstep(0.52,0.95,streak)*smoothstep(-0.5,-0.28,local.y);
        masonry *= (0.88+0.2*vnoise(wallM*0.54+seed*31.0))*(1.0-0.19*rain*detail);
        if (clay) {
          vec2 tile = wallM*vec2(1.9,3.8);
          tile.x += 0.5*mod(floor(tile.y),2.0);
          vec2 grout = abs(fract(tile)-0.5);
          vec2 tw = aa*vec2(5.0,13.0);
          float line = 1.0-boxCity(grout-0.46,tw);
          float tint = hash12(floor(tile)+seed);
          masonry = mix(masonry, masonry*(0.83+0.32*tint)+line*0.15,micro);
        }
        vec3 finish = curtainWall ? mix(wallPaint,vec3(0.44,0.56,0.61),0.68) : masonry;
        finish *= 1.0 - band*detail*0.34;
        finish = mix(finish,trim,frame*micro*0.82);
        if (clay) {
          float sill = boxCity(vec2(abs(local.x)-0.415,abs(local.y+0.345)-0.036),aa);
          finish = mix(finish,trim,sill*detail);
        }
        vec3 room = mix(vec3(0.021,0.048,0.078),vec3(0.12,0.19,0.22),lightRoom);
        room += vec3(0.26,0.209,0.142)*curtain*detail;
        room *= 1.0 - (curtainWall ? 0.18 : 0.52)*inset*detail;
        float mullion = (curtainWall ? 0.0 : joinLine)*micro;
        float railing = 0.0;
        if (flats && !shop) {
          room *= 0.54;
          finish *= 0.76;
          railing = coverCity(abs(local.y+0.14)-0.023,aa.y)
                  + 0.47*coverCity(abs(local.y+0.315)-0.144,aa.y);
          railing += coverCity(abs(fract(cell.x*5.0)-0.5)-0.046,aa.x*5.0)
            *coverCity(abs(local.y+0.31)-0.15,aa.y)*micro;
        }
        float area = 4.0*pane.x*pane.y;
        glass = mix(area,opening,detail)*(1.0-mullion);
        diffuseColor.rgb = mix(finish,room,glass);
        float railMask = clamp(railing*detail,0.0,1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb,trim,railMask);
        glass *= 1.0-railMask;
        if (shop) {
          float signBand = coverCity(abs(local.y-0.35)-0.072,aa.y);
          vec3 signColor = mix(vec3(0.025,0.31,0.33),vec3(0.93,0.31,0.13),step(0.47,seed));
          diffuseColor.rgb = mix(diffuseColor.rgb,signColor,signBand*detail);
          glass *= 1.0-signBand*detail;
        }
        `}
        bevel = -sign(local)*max(vec2(0.0),vec2(1.0)-abs(edge)*24.0)*micro*0.31;
        bevel.x += (lightRoom-0.5)*0.028*glass*detail;
        diffuseColor.rgb *= mix(vec3(0.44,0.5,0.58),vec3(1.0),smoothstep(0.0,3.7,vLPos.y*vIScale.y));
      }
    `,
    rough: `
      roughnessFactor = mix(0.84,0.145,glass);
      metalnessFactor = glass*0.17;
    `,
    normal: `
      normal = normalize(normal + mat3(viewMatrix)*(sideways*bevel.x+vec3(0.0,bevel.y,0.0)));
    `,
    emissive: `
      if (glass > 0.001) {
        vec3 wnCity = normalize(normal*mat3(viewMatrix));
        vec3 eyeCity = normalize(cameraPosition-vWPos);
        vec3 rayCity = reflect(-eyeCity,wnCity);
        float horizon = clamp(rayCity.y*0.94+0.14,0.0,1.0);
        vec3 reflected = mix(uSkyLow,uSkyMid,smoothstep(0.0,0.49,horizon));
        reflected = mix(reflected,uSkyTop,smoothstep(0.42,1.0,horizon));
        float skyline = ${mobile ? '0.24+0.33*seed' :
          'vnoise(vec2(dot(rayCity,sideways)*9.0+seed*17.0, seed*31.0))*0.65'};
        float opposite = 1.0-smoothstep(skyline-0.32,skyline+0.08,rayCity.y);
        reflected = mix(reflected,uSkyMid*(0.27+0.43*skyline),opposite*0.86);
        float facing = clamp(dot(wnCity,eyeCity),0.0,1.0);
        float fresnel = 0.27+0.67*pow(1.0-facing,5.0);
        totalEmissiveRadiance += reflected*glass*fresnel*(0.8+0.28*lightRoom);
      }
    `
  });
}

// 屋上の機器、庇、植栽の台を同じ箱で描く。
function fittingMaterial(C) {
  const T = C.THREE;
  return C.patch(new T.MeshStandardMaterial({ roughness: 0.68 }), {
    key: 'city-fitting-' + C.mobile, noise: false,
    vertexHead: 'attribute float cityPart; varying float vPart;',
    vertex: wrapVertex + 'vPart = cityPart;',
    fragmentHead: edgeGLSL + 'varying float vPart; uniform vec3 uSkyMid;',
    albedo: `
      vec2 top = vLPos.xz;
      vec2 df = max(fwidth(top)*0.52,vec2(0.002));
      float pix = max(df.x,df.y);
      float dyPart = max(fwidth(vLPos.y)*0.52,0.003);
      float partDetail = 1.0-smoothstep(0.045,0.23,pix);
      float panel = 0.0;
      if (vPart > 0.5 && vPart < 1.5) {
        if (vWNor.y > 0.5) {
          float r = length(top);
          float fan = coverCity(r-0.37,pix)-coverCity(r-0.085,pix);
          ${C.mobile ? '' : `
          fan *= 0.78+0.22*coverCity(abs(fract(r*14.0)-0.5)-0.26,pix*14.0);
          `}
          diffuseColor.rgb *= 1.0-mix(0.23,0.9*fan,partDetail);
        } else {
          float vent = coverCity(abs(vLPos.y-0.48)-0.29,dyPart);
          diffuseColor.rgb *= 1.0-vent*0.49;
        }
      } else if (vPart > 1.5 && vPart < 2.5 && vWNor.y > 0.5) {
        vec2 divisions = vec2(6.0,3.0);
        vec2 lattice = abs(fract((top+0.5)*divisions)-0.5);
        float cells = boxCity(lattice-0.461,df*divisions);
        panel = mix(0.91,cells,partDetail);
        diffuseColor.rgb = mix(diffuseColor.rgb,vec3(0.018,0.052,0.106),panel);
      } else if (vPart > 2.5) {
        diffuseColor.rgb *= mix(0.64,1.0,smoothstep(0.0,0.7,vLPos.y));
      }
    `,
    rough: 'roughnessFactor -= 0.49*panel; metalnessFactor = 0.38*panel;',
    emissive: 'totalEmissiveRadiance += 0.24*panel*uSkyMid;'
  });
}

// 各面の頂点を共有せず、角の光を残す。
function partsGeometry(T) {
  const pos = [], rgb = [], indices = [];
  const white = new T.Color(0xffffff);
  function face(a,b,c,d, color = white) {
    const n = pos.length/3;
    for (const p of d ? [a,b,c,d] : [a,b,c]) {
      pos.push(...p);
      rgb.push(color.r,color.g,color.b);
    }
    indices.push(n,n+1,n+2);
    if (d) indices.push(n,n+2,n+3);
  }
  function rect(x,y,z,w,d) {
    return [[x-w/2,y,z-d/2],[x-w/2,y,z+d/2],[x+w/2,y,z+d/2],[x+w/2,y,z-d/2]];
  }
  function join(a,b,col) {
    for (let i=0; i<a.length; i++) {
      const j = (i+1)%a.length;
      face(a[i],a[j],b[j],b[i],col);
    }
  }
  function box(x,y,z,w,h,d,col) {
    const top = rect(x,y+h,z,w,d);
    join(rect(x,y,z,w,d),top,col);
    face(...top,col);
  }
  function finish(colors = true) {
    const g = new T.BufferGeometry();
    g.setIndex(indices);
    g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
    if (colors) g.setAttribute('color',new T.Float32BufferAttribute(rgb,3));
    g.computeVertexNormals();
    return g;
  }
  return { face, rect, join, box, finish };
}

function shellGeometry(T) {
  const g = partsGeometry(T);
  const bottom = g.rect(0,0,0,1,1), lip = g.rect(0,1.38,0,1,1);
  const inside = g.rect(0,1.38,0,0.956,0.956);
  const deck = g.rect(0,1,0,0.956,0.956);
  g.join(bottom,g.rect(0,1,0,1,1));
  g.join(g.rect(0,1,0,1,1),lip);
  g.join(lip,inside);
  g.join(inside,deck);
  g.face(...deck);
  return g.finish(false);
}

function tankGeometry(T) {
  const g = partsGeometry(T);
  function loop(y,r) {
    return Array.from({length:10},(_,i) => {
      const a = i*Math.PI/5;
      return [Math.sin(a)*r,y,Math.cos(a)*r];
    });
  }
  const steel = new T.Color(0xb2bfc2), ivory = new T.Color(0xfff3d6);
  const a = loop(0,0.32), b = loop(0.16,0.32), c = loop(0.16,0.5);
  const d = loop(0.85,0.5), e = loop(0.95,0.38);
  g.join(a,b,steel);
  g.join(c,d,ivory);
  g.join(d,e,steel);
  for (let i=0;i<10;i++) g.face(e[i],e[(i+1)%10],[0,1,0],null,ivory);
  return g.finish();
}

function treeGeometry(T,mobile) {
  const g = partsGeometry(T), rand = makeRandom(81);
  const trunk = new T.Color(0x695037);
  g.join(g.rect(0,0,0,0.29,0.29),g.rect(0,3.3,0,0.16,0.16),trunk);
  const source = mobile ? new T.OctahedronGeometry(1,0) : new T.IcosahedronGeometry(1,0);
  const attr = source.getAttribute('position');
  const leaf = new T.Color();
  for (const [x,y,z,r] of [[-0.56,3.68,0.32,1.38],[0.74,3.88,0.06,1.24],[0,4.85,-0.36,1.31]]) {
    const points = new Map();
    function vertex(i) {
      const a = attr.getX(i), b = attr.getY(i), c = attr.getZ(i);
      const id = a+','+b+','+c;
      if (!points.has(id)) {
        const s = r*(0.89+rand()*0.25);
        points.set(id,[x+a*s,y+b*s*1.13,z+c*s]);
      }
      return points.get(id);
    }
    for (let i=0;i<attr.count;i+=3) g.face(vertex(i),vertex(i+1),vertex(i+2),null);
  }
  source.dispose();
  const geo = g.finish(), p = geo.attributes.position, colors = geo.attributes.color;
  for (let i=16;i<p.count;i++) {
    const t = clamp((p.getY(i)-2.1)/4.1,0,1);
    leaf.setRGB(0.27+0.94*t*t,0.34+0.8*t,0.43+0.33*t);
    colors.setXYZ(i,leaf.r,leaf.g,leaf.b);
  }
  return geo;
}

// 車頭は +z。白の面だけを車体色に染める。
function vehicleGeometry(T,mobile) {
  const g = partsGeometry(T);
  const glass = new T.Color(0x344d62), rubber = new T.Color(0x222630);
  const chrome = new T.Color(0xb4c3cc);
  const sill = g.rect(0,0.23,0,1.82,4.24), belt = g.rect(0,0.89,0,1.77,4.05);
  g.join(sill,belt);
  g.face(...belt);
  const windows = g.rect(0,0.89,-0.18,1.67,3.04), roof = g.rect(0,1.47,-0.24,1.48,2.21);
  g.join(windows,roof,glass);
  g.box(0,1.47,-0.24,1.51,0.11,2.26);
  for (const side of [-1,1]) {
    for (const z of [-1.33,1.33]) {
      const n = mobile ? 4 : 6;
      const edge = [];
      for (let i=0;i<n;i++) {
        const a = (i+0.5)*2*Math.PI/n;
        edge.push([side*0.945,0.344+0.35*Math.cos(a),z+side*0.35*Math.sin(a)]);
      }
      for (let i=1;i<n-1;i++) g.face(edge[0],edge[i],edge[i+1],null,rubber);
      if (!mobile) {
        const inner = edge.map(p => [side*0.73,p[1],p[2]]);
        g.join(inner,edge,rubber);
      }
    }
    if (!mobile) {
      const x = 0.876*side;
      g.face([x,0.89,0.04*side],[x,0.89,-0.09*side],
        [x*0.88,1.47,-0.09*side],[x*0.88,1.47,0.04*side],chrome);
      const lamp = side > 0 ? chrome : new T.Color(0xe6513f);
      g.face([-0.69*side,0.52,2.1*side],[0.69*side,0.52,2.1*side],
        [0.69*side,0.7,2.07*side],[-0.69*side,0.7,2.07*side],lamp);
    }
  }
  return g.finish();
}

function vehicleMaterial(C, clock) {
  const T = C.THREE;
  return C.patch(new T.MeshStandardMaterial({roughness:0.36,vertexColors:true}), {
    key: 'city-cars', noise:false, uniforms:{cityClock:clock},
    vertexHead: driveHead + ' varying vec3 vFixed; varying float vBus;',
    vertex: driveVertex + wrapVertex + 'vFixed = color; vBus = cityLane.w;',
    fragmentHead:'varying vec3 vFixed; varying float vBus; uniform vec3 uSkyLow;',
    albedo: `
      float autoGlass = 0.0;
      if (vFixed.r < 0.99) {
        diffuseColor.rgb = vFixed;
        if (vFixed.b > 0.09 && vFixed.b < 0.19) {
          autoGlass = 1.0;
          float pillar = abs(fract(vLPos.z*2.6)-0.5);
          autoGlass -= vBus*step(0.45,pillar)*step(0.8,abs(vWNor.x)+abs(vWNor.z))*0.86;
        }
      }
    `,
    rough:'roughnessFactor -= 0.2*autoGlass; metalnessFactor = 0.25;',
    emissive:'totalEmissiveRadiance += 0.19*autoGlass*uSkyLow;'
  });
}

export function createCity(C) {
  const { THREE:T, mobile } = C;
  const landGroup = new T.Group();
  landGroup.name = 'City';
  const rand = makeRandom(20261225), pick = a => a[Math.floor(rand()*a.length)];
  const clock = { value:0 };
  const fixedDepth = depthMaterial(T,'fixed','');
  const batches = [];
  function batch(name, geometry, material, attr, size, depth = fixedDepth) {
    const b = { name, geometry, material, attr, size, depth, items:[] };
    batches.push(b);
    return b.items;
  }
  const shell = batch('街並み',shellGeometry(T),facadeMaterial(C),'cityBlock',4,
    depthMaterial(T,'roof',rimVertex));
  const unit = new T.BoxGeometry(1,1,1);
  unit.translate(0,0.5,0);
  const fixtures = batch('屋上設備と外装',unit,fittingMaterial(C),'cityPart',1);
  const tank = batch('給水塔',tankGeometry(T),C.patch(
    new T.MeshStandardMaterial({vertexColors:true,roughness:0.38,metalness:0.28}),
    { key:'city-steel', noise:false, vertex:wrapVertex }));
  const trees = batch('街路樹',treeGeometry(T,mobile),C.patch(
    new T.MeshLambertMaterial({vertexColors:true}),
    { key:'city-leaves', noise:false, vertex:wrapVertex }));
  const cars = batch('車とバス',vehicleGeometry(T,mobile),vehicleMaterial(C,clock),'cityLane',4,
    depthMaterial(T,'traffic',driveVertex,clock));
  const plane = new T.PlaneGeometry(1,1);
  plane.rotateX(-Math.PI/2);
  const feet = batch('足元',plane,C.patch(new T.MeshLambertMaterial({
    transparent:true,depthWrite:false,color:0x243447,polygonOffset:true,polygonOffsetFactor:-1
  }), {
    key:'city-contact',noise:false,vertex:wrapVertex,
    albedo:`
      vec2 toEdge = (0.5-abs(vLPos.xz))*vIScale.xz;
      float contact = smoothstep(0.0,1.33,min(toEdge.x,toEdge.y));
      diffuseColor.a *= 0.29*contact*contact;
    `
  }),null,0,null);

  // 同じ敷地のものは外周を減らす際にも一緒に扱う。
  let rank = 0;
  function put(list,x,y,u,w,h,d,color,extra=null,yaw=0,pitch=0) {
    list.push({x,y,u,w,h,d,color,extra,yaw,pitch,rank});
  }
  function box(x,y,u,w,h,d,color,part=0,pitch=0) {
    put(fixtures,x,y,u,w,h,d,color,[part],0,pitch);
  }
  const plaster = [0xfff2d5,0xe6d7ba,0xf9f6eb,0xd5dfe4,0xe8bf97,0xc1d0d2,0xf6e6c5];
  const brick = [0xba644c,0xcd8052,0xad5742,0xe19b70,0xc78e72];
  const office = [0x84b5c6,0x548399,0x88a8b5,0x689ea7,0xb2cdd4];
  const foliage = [0x75a743,0x568e48,0x94b448,0x5d9956,0x9fbf65,0x6f9c38];
  const shop = [0xb84e38,0x327e80,0xe49a40,0x335c7b,0xede2c4];
  const roofMetal = 0xbdc9ce, rim = 0xf8f2df;
  const wall = (x,y,u,w,h,d,paint,style,seed,floors,pad=false) => {
    put(shell,x,y,u,w,h,d,paint,[style,seed,floors,pad ? 1 : 0]);
    if (y === 0) put(feet,x,0.055,u,w+2.24,1,d+2.24,0xffffff);
  };

  function roof(x,y,u,w,d,pad,seed) {
    if (pad) return;
    const side = rand()<0.5 ? -1 : 1;
    const front = seed<0.43 ? -1 : 1;
    const loftX = x-side*w*0.23, back = u-front*d*0.23;
    const loftW = Math.min(4.4,w*0.34), loftD = Math.min(3.7,d*0.34);
    const mode = rand();
    if (rand() < (mobile ? 0.56 : 0.82)) {
      // 最上段の防水面に塔屋の足元を描く。
      shell[shell.length-1].extra[3] = side<0 ? -2 : -1;
      const h = 1.42+rand()*1.24;
      box(loftX,y,back,loftW,h,loftD,pick(plaster),3);
      if (!mobile) {
        box(loftX,y+h,back,loftW+0.24,0.16,loftD+0.22,roofMetal);
        box(loftX,y,back+front*loftD/2,0.88,h*0.86,0.08,0x697e89);
      }
    }
    if (mode < 0.22) {
      put(tank,x+side*w*0.23,y,back,2.19,2.92,2.19,0xffffff);
    } else if (!mobile || mode < 0.63) {
      const count = mobile ? 1 : Math.min(4,Math.floor(w*0.37/1.41));
      for (let i=0;i<count;i++) {
        box(x+side*(w*0.247+(i-(count-1)/2)*1.46),y,back,1.19,0.89,1.25,0xe2e7df,1);
      }
    }
    if (mode > 0.72) {
      const size = w*0.72;
      box(x,y,u+front*d*0.21,size,0.43,d*0.31,0xcdb490,3);
      box(x,y+0.43,u+front*d*0.21,size-0.42,0.12,d*0.31-0.42,0x89ac52);
      if (!mobile) {
        for (let i=-1;i<=1;i++) {
          box(x+size*i*0.3,y+0.54,u+front*d*0.26,size*0.29,0.48+rand()*0.49,0.95,pick(foliage),3);
        }
      }
    } else if (mode > 0.39) {
      const length = Math.min(3.35,d*0.3);
      const center = u+front*d*0.20;
      box(x,y+0.44,center,w*0.73,0.16,length,0xc9d7dd,2,0.21);
      if (!mobile) {
        for (const s of [-1,1]) {
          box(x,y,center+s*length*0.32,w*0.63,0.50-s*length*0.068,0.18,roofMetal);
        }
      }
    } else if (!mobile) {
      const line = u+front*d*0.14;
      box(x,y+0.10,line,w*0.56,0.22,0.26,roofMetal);
      for (const s of [-1,1]) {
        box(x+s*w*0.267,y+0.10,u-front*d*0.024,0.26,0.22,d*0.32,roofMetal);
        box(x+s*w*0.267,y,line,0.35,0.38,0.35,rim);
      }
    }
  }

  function building(x,u,w,d,large,m) {
    rank = Math.abs(x);
    const innerEdge = rank-w/2;
    const cap = innerEdge<=50 ? 20 : innerEdge<=110 ? 42 : 62;
    const target = Math.min(cap-3, (6.4+Math.pow(rand(),1.55)*(large?70:46))*(0.35+0.65*m));
    const floors = Math.max(1,Math.floor(target/3.12));
    const h = Math.min(cap-3,Math.max(3.38,floors*(3.18+rand()*0.27)));
    const seed = rand();
    const style = large && floors>=5 ? 4 : pick([0,0,1,1,1,2,2,3,3,5]);
    const paint = new T.Color(pick(style===0 || style===4 ? office : style===3 ? brick : plaster));
    paint.multiplyScalar(0.89+rand()*0.17);
    let roofW = w, roofD = d, roofX = x, roofU = u;
    const pad = Math.min(w,d)>17 && floors>=4 && rand()<0.29;
    if (style===4) {
      // 塔の二段のテラスは下の階と柱割りをそろえる。
      let start = 0;
      const lower = Math.ceil(floors*0.42), middle = Math.ceil(floors*0.76);
      for (const end of [lower,middle,floors]) {
        wall(roofX,h*start/floors,roofU,roofW,h*(end-start)/floors,roofD,paint,
          start===0 ? 4 : 5,seed,end-start,end===floors && pad);
        if (end<floors) {
          roofW *= 0.84;
          roofD *= 0.83;
          roofX += 0.026*w;
          roofU -= 0.026*d;
        }
        start = end;
      }
    } else if (style===5 && floors>=3 && w>=10.6 && d>=10.6) {
      roofW = w*0.64;
      roofX = x-w*0.18;
      wall(x+w*0.32,0,u-d*0.18,w*0.36,h*(floors-1)/floors,d*0.64,
        paint,3,seed,floors-1);
      wall(roofX,0,u,roofW,h,d,paint,1,seed,floors);
    } else {
      wall(x,0,u,w,h,d,paint,style===5 ? 1 : style,seed,floors,pad);
      if (style===2 && floors>1) {
        box(x-w*0.23,0,u-d*0.5,w*0.25,h+0.89,1.12,pick(plaster),3);
        if (!mobile) {
          for (let j=1;j<=floors;j++) box(x,j*h/floors-0.14,u+d/2,w*0.96,0.16,1.29,rim);
        }
      }
    }
    if (!mobile || rank<34) {
      const width = w*(style===5 ? 0.53 : 0.78);
      const front = style===5 ? roofX : x;
      const y = h/floors*0.73;
      box(front,y,u+d*0.5+0.39,width,0.18,0.99,pick(shop));
      if (!mobile) box(front,y-0.16,u+d*0.5+0.86,width,0.18,0.10,rim);
    }
    roof(roofX,h,roofU,roofW,roofD,pad,seed);
  }

  const clear = (x,u,size) =>
    Math.abs(x-C.riverX(u))/Math.hypot(1,C.riverSlope(u)) >= 30+size*0.4;
  const B = CITY_BLOCK, inner = B-2*CITY_WALK;
  const extent = Math.ceil(C.CITY_HALF/B), treeLimit = mobile ? 60 : 321;
  function plant(x,u) {
    if (trees.length>=treeLimit || !clear(x,u,3) || C.cityAt(x,u)<0.12) return;
    const s = 0.74+rand()*0.38;
    put(trees,x,0,u,s,s*(0.91+rand()*0.25),s,pick(foliage),null,rand()*Math.PI*2);
  }
  function park(x,u,size) {
    rank = 0;
    box(x,0.025,u,size*0.88,0.10,size*0.88,0x94b968);
    for (const sign of [-1,1]) {
      plant(x+sign*size*0.22,u+sign*size*0.21);
      if (!mobile) plant(x-sign*size*0.25,u+sign*size*0.22);
    }
  }
  for (let bz=0;bz<CITY_LEN/B;bz++) {
    for (let bx=-extent;bx<extent;bx++) {
      const cx = (bx+0.5)*B, cu = (bz+0.5)*B;
      const m = C.cityAt(cx,cu);
      if (m<0.08) continue;
      const large = Math.abs(cx)>=50 && rand()<0.14*m;
      const cols = large || (mobile && Math.abs(cx)>50) ? 1 : 2;
      const rows = large ? 1 : 2;
      const sx = inner/cols, sz = inner/rows;
      for (let i=0;i<cols;i++) for (let j=0;j<rows;j++) {
        let x = cx+(i-(cols-1)/2)*sx;
        const u = cu+(j-(rows-1)/2)*sz;
        if (Math.abs(x)<9 || !clear(x,u,Math.max(sx,sz))) continue;
        if (rand()>m*0.92) {
          if (rand()<0.39 && m>0.2) park(x,u,Math.min(sx,sz));
          continue;
        }
        let w = sx*(0.62+rand()*0.30);
        const d = sz*(0.62+rand()*0.30);
        if (Math.abs(x)<18) {
          const setback = MAIN_ROAD+1.85;
          w = Math.min(w,B/2-setback-0.52);
          x = Math.sign(x)*Math.max(Math.abs(x),setback+w*0.5);
        }
        building(x,u,w,d,large,m);
      }
    }
  }

  rank = 0;
  // 中央から並木を配り、交差点と横断歩道を空ける。
  const treeRows = mobile ? [0,-1,1] : [0,-1,1,-2,2,-3,3,-4,4];
  for (const road of treeRows) {
    const edge = road===0 ? MAIN_ROAD+0.87 : CITY_ROAD+0.99;
    for (let j=1;j<CITY_LEN/B-1;j++) {
      for (const sign of [-1,1]) {
        if (road!==0 && rand()<(mobile ? 0.64 : 0.32)) continue;
        const x = road*B+sign*edge;
        const skip = mobile ? (road===0 ? 0.54 : 0.64) : 0.21;
        for (let k=-1;k<=1;k++) {
          if (rand()>skip) plant(x,(j+0.5)*B+k*11.6+rand()-0.5);
        }
      }
    }
  }

  if (!mobile) {
    for (let j=2;j<CITY_LEN/B-1;j++) {
      for (const s of [-1,1]) {
        const x = s*(MAIN_ROAD+0.39), u = j*B+s*5.1;
        const signal = (j%3===0);
        const height = signal ? 4.4 : 6.4;
        box(x,0,u,0.14,height,0.14,0x536876);
        box(x-s*0.89,height,u,1.96,0.12,0.15,0x758897);
        box(x-s*1.76,height-0.16,u,0.64,0.18,0.34,0xfff4d8);
        if (signal) {
          box(x-s*1.76,height-0.64,u,1.16,0.52,0.29,0x2d404c);
          box(x-s*1.76,height-0.51,u+0.15,0.28,0.24,0.05,s>0 ? 0xf35e44 : 0x41cda4);
        }
      }
    }
  }

  // 車線内は等速。周期の整数倍だけ走るので時計を戻しても連続する。
  const paints = [0xf7f4eb,0xd8e1e5,0x303b48,0xc54b39,0x3879ac,0xf9f8f4,0x9daab4,0xf0bc62];
  function traffic(x,u,dir,across,count,length,bus) {
    const speed = Math.round((across ? 6+rand()*3 : 8+rand()*4)*240/length);
    const offset = rand();
    const yaw = across ? dir*Math.PI/2 : dir>0 ? 0 : Math.PI;
    for (let i=0;i<count;i++) {
      const big = bus && i===0;
      const phase = (i+0.32*rand())/count+offset;
      put(cars,x,0.04,u,big ? 1.31 : 1,big ? 1.78 : 1,big ? 2.21 : 0.93+rand()*0.14,
        big ? 0xf2cd88 : pick(paints),[phase,speed,length,big ? 1 : 0],yaw);
    }
  }
  for (const s of [-1,1]) {
    traffic(s*2.65,CITY_LEN/2,s,false,mobile ? 3 : 6,CITY_LEN-92,s>0 || !mobile);
    for (const j of mobile ? [-1,1] : [-2,-1,1,2]) {
      traffic(j*B+s*CITY_ROAD/2,CITY_LEN/2,s,false,mobile ? 1 : 2,CITY_LEN-136,false);
    }
    const cross = mobile ? [7] : [3,5,7,9];
    for (const j of cross) {
      const n = mobile ? 1 : (j===5 && s>0 ? 3 : 2);
      traffic(0,j*B-s*CITY_ROAD/2,s,true,n,mobile ? 192 : 256,!mobile && j===7 && s<0);
    }
  }

  const matrix = new T.Matrix4(), scale = new T.Vector3(), color = new T.Color();
  const levels = mobile ? [Infinity,80,40] : [Infinity,120,80,40];
  const meshes = [];
  for (const b of batches) {
    const list = b.items;
    if (!list.length) continue;
    list.sort((a,b) => a.rank-b.rank);
    const count = list.length*2;
    const mesh = new T.InstancedMesh(b.geometry,b.material,count);
    mesh.name = b.name;
    mesh.castShadow = mesh.receiveShadow = !!b.depth;
    if (b.depth) mesh.customDepthMaterial = b.depth;
    mesh.frustumCulled = false;
    const attr = b.attr ? new Float32Array(count*b.size) : null;
    const limits = levels.map(r => {
      const end = list.findIndex(item => item.rank>r);
      return end<0 ? count : end*2;
    });
    let index = 0;
    for (const item of list) {
      const {x,y,u,w,h,d,yaw,pitch} = item;
      if (pitch) matrix.makeRotationX(pitch);
      else matrix.makeRotationY(yaw);
      matrix.scale(scale.set(w,h,d));
      color.set(item.color);
      for (const copy of C.copiesFor(u)) {
        matrix.setPosition(x,GROUND_Y+y,C.zFor(u,copy));
        mesh.setMatrixAt(index,matrix);
        if (attr) attr.set(item.extra,index*b.size);
        if (list!==feet) mesh.setColorAt(index,color);
        index++;
      }
    }
    if (list===shell || list===trees) {
      const farGeometry = list===trees && !mobile ? treeGeometry(T,true) : b.geometry.clone();
      const far = new T.InstancedMesh(farGeometry,b.material,list.length);
      far.name = b.name+'（奥）';
      far.frustumCulled = false;
      far.receiveShadow = true;
      const farAttr = attr ? new Float32Array(list.length*b.size) : null;
      list.forEach((item,i) => {
        mesh.getMatrixAt(i*2,matrix);
        matrix.setPosition(item.x,GROUND_Y+item.y,C.zFor(item.u,C.farCopy(item.u)));
        far.setMatrixAt(i,matrix);
        far.setColorAt(i,color.set(item.color));
        if (farAttr) farAttr.set(item.extra,i*b.size);
      });
      if (farAttr) farGeometry.setAttribute(b.attr,new T.InstancedBufferAttribute(farAttr,b.size));
      landGroup.add(far);
      meshes.push({mesh:far,limits:limits.map(n => n/2)});
    }
    if (attr) b.geometry.setAttribute(b.attr,new T.InstancedBufferAttribute(attr,b.size));
    landGroup.add(mesh);
    meshes.push({mesh,limits});
    list.length = 0;
  }
  const maxLevel = levels.length-1;
  function setLevel(i) {
    const level = clamp(i|0,0,maxLevel);
    for (let k=0;k<meshes.length;k++) {
      const entry = meshes[k];
      entry.mesh.count = entry.limits[level];
    }
    return level;
  }
  function update({dt,reduced}) {
    if (!reduced && dt>0) clock.value = (clock.value+dt)%240;
  }
  return {landGroup,update,setLevel,maxLevel};
}

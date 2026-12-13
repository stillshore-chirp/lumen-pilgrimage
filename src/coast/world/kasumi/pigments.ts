import {
  Matrix4,
  type DepthTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RedFormat,
  RepeatWrapping,
} from 'three';
import { bakeLamps, lampSampling } from './lampField';
import { coastRandom } from '../../terrain';
import { BANK_TREES, HOUSES, TOWN, street } from './kasumiLayout';

// Brushwork on the bellows, painted in a repeatable local UV panel.
// Each control point carries the width of the loaded brush.
function inkBlock() {
  const n = 192,
    pixels = new Uint8Array(n * n * 2);
  let offset = 0;
  const rand = coastRandom(1346);
  function sweep(...points: [number, number, number][]) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i];
      for (let k = 0; k < 48; k++) {
        const t = k / 48,
          x = a[0] * (1 - t) + b[0] * t,
          y = a[1] * (1 - t) + b[1] * t;
        const r = (a[2] * (1 - t) + b[2] * t) * (0.87 + 0.19 * rand());
        for (let j = Math.floor(y - r); j < y + r; j++)
          for (let l = Math.floor(x - r); l < x + r; l++) {
            const d = (l - x) ** 2 + (j - y) ** 2;
            if (d < r * r)
              pixels[j * n * 2 + l + offset] = Math.max(
                pixels[j * n * 2 + l + offset],
                (1 - ((0.42 * d) / r ** 2) * rand()) * 255,
              );
          }
      }
    }
  }
  // 水, with a trailing hook, two sweeps and a maker's seal.
  sweep([83, 150, 2], [99, 144, 8], [97, 114, 5], [99, 68, 6], [97, 46, 8], [89, 34, 6], [70, 51, 0.6]);
  sweep([39, 108, 1], [47, 102, 5], [72, 112, 4], [79, 109, 6], [70, 89, 5], [56, 73, 4], [32, 59, 0.6]);
  sweep([129, 130, 2], [138, 120, 6], [125, 109, 5], [105, 96, 1]);
  sweep([97, 110, 1], [107, 93, 3], [131, 69, 8], [143, 63, 8], [160, 62, 0.6]);
  for (const s of [-1, 1]) {
    sweep([129 + s * 8, 30, 2], [129 + s * 8, 46, 2]);
    sweep([121, 38 + s * 8, 2], [137, 38 + s * 8, 2]);
  }
  sweep([125, 36, 1], [131, 40, 2]);
  // The second character, 灯, shares the same brush and paper grain.
  offset = n - 12;
  sweep([51, 151, 1], [64, 145, 7], [60, 118, 4], [58, 94, 6], [51, 65, 6], [39, 45, 4], [19, 29, 1]);
  sweep([26, 117, 1], [35, 107, 6], [33, 87, 7], [29, 82, 1]);
  sweep([85, 130, 1], [90, 122, 6], [80, 109, 4], [60, 95, 1]);
  sweep([56, 78, 1], [76, 66, 5], [83, 53, 7], [83, 47, 1]);
  sweep([94, 128, 1], [104, 124, 5], [153, 132, 5], [169, 131, 7], [178, 127, 1]);
  sweep([125, 126, 1], [133, 118, 7], [131, 73, 5], [132, 44, 8], [127, 33, 7], [105, 47, 1]);
  const block = new DataTexture(pixels, n * 2, n, RedFormat);
  block.minFilter = LinearMipmapLinearFilter;
  block.magFilter = LinearFilter;
  block.generateMipmaps = true;
  block.needsUpdate = true;
  return block;
}

// Lighting on the stepped town is a height-relative field. R is lamp irradiance,
// G the open sky fraction, B inside coverage and A normalized street elevation.
export function illumination() {
  const w = 640,
    h = 1600,
    scale = 5,
    data = new Uint8Array(w * h * 4),
    field = new DataTexture(data, w, h);
  field.minFilter = field.magFilter = LinearFilter;
  const contact = new Uint8Array(w * h),
    occlusion = new DataTexture(contact, w, h, RedFormat);
  occlusion.minFilter = occlusion.magFilter = LinearFilter;
  // A soft contact footprint in street coordinates. Furniture does not
  // obstruct the player, but still receives and casts local contact shade.
  function shade(x: number, s: number, dx: number, ds: number, falloff: number, strength: number) {
    const l = Math.max(0, Math.floor((x + 64 - dx - falloff) * scale));
    const right = Math.min(w, (x + 64 + dx + falloff) * scale);
    for (
      let j = Math.max(0, Math.floor((s + 44 - ds - falloff) * scale));
      j < Math.min(h, (s + 44 + ds + falloff) * scale);
      j++
    ) {
      const v = Math.max(0, Math.abs((j + 0.5) / scale - 44 - s) - ds);
      for (let i = l; i < right; i++) {
        const u = Math.max(0, Math.abs((i + 0.5) / scale - 64 - x) - dx);
        const factor = 1 - (u * u + v * v) / (falloff * falloff);
        if (factor > 0) contact[j * w + i] = Math.max(contact[j * w + i], strength * factor * factor * 255);
      }
    }
  }
  const pools: number[][] = [];
  function pool(x: number, s: number, r: number, power: number) {
    pools.push([x, s, r, power]);
  }
  function bake() {
    for (let j = 0; j < h; j++) {
      const s = (j + 0.5) / scale - 44,
        y = street(s);
      for (let i = 0; i < w; i++) {
        const k = (j * w + i) * 4;
        data[k + 1] = 255;
        data[k + 3] = Math.round(y * 10);
      }
    }
    function patch(
      x: number,
      s: number,
      dx: number,
      ds: number,
      put: (k: number, ax: number, as: number) => void,
    ) {
      const a = Math.max(0, Math.floor((x + 64 - dx) * scale)),
        b = Math.min(w, (x + 64 + dx) * scale);
      for (let j = Math.max(0, Math.floor((s + 44 - ds) * scale)); j < Math.min(h, (s + 44 + ds) * scale); j++) {
        for (let i = a; i < b; i++) put((j * w + i) * 4, (i + 0.5) / scale - 64 - x, (j + 0.5) / scale - 44 - s);
      }
    }
    for (const lot of HOUSES) {
      const x = lot.x + lot.side * lot.depth * 0.5,
        s = lot.s + (lot.side ? 0 : lot.depth * 0.5);
      const a = (lot.side ? lot.depth : lot.span) * 0.5,
        b = (lot.side ? lot.span : lot.depth) * 0.5;
      patch(x, s, a + 6, b + 6, (k, u, v) => {
        const f = Math.abs(u) - a,
          g = Math.abs(v) - b;
        const dist = Math.hypot(Math.max(f, 0), Math.max(g, 0));
        const sky = 0.19 + 0.81 * (1 - Math.exp(-dist * 0.57));
        data[k + 1] = Math.min(data[k + 1], sky * 255);
        if (Math.max(f, g) < 0) data[k + 2] = 255;
      });
      pool(x, s, 6, 0.75);
    }
    for (const [x, s, r, p] of pools) {
      patch(x, s, r, r, (k, u, v) => {
        const f = (u * u + v * v) / (r * r);
        if (f < 1) data[k] = Math.min(255, data[k] + (p * 246 * (1 - f) ** 3) / (1 + f * 5));
      });
    }
    for (const tree of BANK_TREES) {
      shade(tree.x, tree.s, 0.53, 0.53, 1.37, 0.73);
      shade(tree.x + 1.1, tree.s + 1.7, 0.2, 0.3, tree.size * 1.31, 0.48);
    }
    pools.length = 0;
    field.needsUpdate = true;
    occlusion.needsUpdate = true;
  }
  const n = 256,
    rng = coastRandom(387414),
    raw = new Uint8Array(n * n * 4);
  for (let i = 0; i < raw.length; i++) raw[i] = rng() * 256;
  // Cache the short wavelengths in the unused alpha plane. Integer
  // periods make all mip levels tile at the same boundary.
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      let value = 0;
      for (let octave = 0; octave < 4; octave++) {
        const size = 32 << octave;
        const x = (i * size) / n,
          y = (j * size) / n;
        const a = Math.floor(x),
          b = Math.floor(y),
          u = x - a,
          v = y - b;
        const p = 4 * (octave * 1199 + b * n),
          q = 4 * (octave * 1199 + ((b + 1) % size) * n);
        const l = 4 * a,
          r = 4 * ((a + 1) % size);
        const first = raw[(p + l) % raw.length] * (1 - u) + raw[(p + r) % raw.length] * u;
        const next = raw[(q + l) % raw.length] * (1 - u) + raw[(q + r) % raw.length] * u;
        const weight = octave === 0 ? 0.4375 : octave === 1 ? 0.28125 : octave === 2 ? 0.1875 : 0.09375;
        value += weight * (first * (1 - v) + next * v);
      }
      raw[4 * (j * n + i) + 3] = Math.round(value);
    }
  const grain = new DataTexture(raw, n, n);
  grain.magFilter = LinearFilter;
  grain.minFilter = LinearMipmapLinearFilter;
  grain.generateMipmaps = true;
  grain.wrapS = grain.wrapT = RepeatWrapping;
  grain.needsUpdate = true;
  return {
    pool,
    shade,
    bake,
    uniforms: {
      field: { value: field },
      lanterns: { value: null as ReturnType<typeof bakeLamps> | null },
      occlusion: { value: occlusion },
      grain: { value: grain },
      ink: { value: inkBlock() },
      sunMap: { value: new Matrix4() },
      shadow: { value: null as DepthTexture | null },
      day: { value: 1 },
      lens: { value: 0 },
      lit: { value: 1 },
      time: { value: 0 },
      bridge: { value: TOWN.arch.s },
    },
  };
}

export const vertex = `
attribute vec4 surface;
varying vec3 wp,N;
varying vec4 finish;
varying vec2 st,board;
varying vec3 across;
uniform float time;
void main(){
 vec4 p=vec4(position,1.);
 vec3 n=normal;
 board=vec2(-1.);across=vec3(0.);
 #ifdef USE_INSTANCING
 mat3 basis=mat3(instanceMatrix);
 // The eight corners of a unit BoxGeometry have equal squared length.
 if(abs(dot(position,position)-.75)<.00001){
    vec3 t=abs(normal.x)>.5 ? -normal.x*basis[2] : (normal.y!=0.?1.:normal.z)*basis[0];
    board=vec2(length(t),length(abs(normal.y)>.5?basis[2]:basis[1]));
    across=mat3(modelMatrix)*normalize(t);
 }
 n/=vec3(dot(basis[0],basis[0]),dot(basis[1],basis[1]),dot(basis[2],basis[2]));
 n=basis*n;
 p=instanceMatrix*p;
 #endif
 wp=(modelMatrix*p).xyz;
 N=normalize(mat3(modelMatrix)*n);
 finish=vec4(surface.rgb/170.,surface.a);st=uv;
 gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
}`;

export const daylight = `
uniform float day,lit,time,lens;
${lampSampling}
uniform sampler2D grain,field,shadow;
uniform mat4 sunMap;
float sunlit(vec3 p) {
 vec3 q=(sunMap*vec4(p,1.)).xyz*.5+.5;
 if(max(abs(q.x-.5),abs(q.y-.5))>.5 || q.z<0. || q.z>1.)return 1.;
 vec2 offset=vec2(.0011,.00054);
 vec4 samples=vec4(texture2D(shadow,q.xy+offset).x,texture2D(shadow,q.xy-offset).x,
 texture2D(shadow,q.xy+offset*vec2(-1.,1.)).x,texture2D(shadow,q.xy+offset*vec2(1.,-1.)).x);
 return dot(smoothstep(vec4(q.z-.0034),vec4(q.z-.00016),samples),vec4(.25));
}
float noise2(vec2 p){return texture2D(grain,p/256.).r;}
float clouds(vec2 p){
 return .26*noise2(p*.849)+.74*texture2D(grain,(p+.0625)/32.).a;
}
vec3 air(float alt){
 return mix(vec3(.085,.138,.21),vec3(.726,.819,.856),day)+alt*vec3(.048,.04,.03);
}
float veil(float d){return 1.-exp(-d*(.00166+d*.0000024));}
vec4 townField(vec3 p){
 vec2 at=(vec2(p.x,-p.z)+vec2(64.,44.))/vec2(128.,320.);
 return mix(vec4(0.,1.,0.,.09),texture2D(field,at),
 step(0.,min(at.x,at.y))*step(max(at.x,at.y),1.));
}
vec3 lightGrade(vec3 c){
 vec3 exposed=max(c,vec3(.002));
 return exposed*exposed;
}
`;

export const atmosphere =
  daylight +
  `
float focalDepth(){return mix(1.,min(1.,1./(24.*gl_FragCoord.w)),lens);}
`;

// Finishes are selected per primitive. Work in display-referred palette values
// for the painted surfaces, restore linear radiance before the shared output transform.
export const masonry =
  atmosphere +
  `
varying vec3 wp,N;
varying vec4 finish;
varying vec2 st,board;
varying vec3 across;
uniform float bridge;uniform sampler2D occlusion,ink;
float hash(vec2 p){
 vec3 q=fract(p.xyx*vec3(.1031,.11369,.13787));q+=dot(q,q.yzx+19.19);return fract((q.x+q.y)*q.z);
}
void main(){
 vec3 n=normalize(N)*(gl_FrontFacing?1.:-1.);
 vec3 eye=cameraPosition-wp;
 float d=max(length(eye),.01);
 vec3 view=eye/d;
 // Round the small exposed arrises in the lighting normal. Fade the
 // bevel before a whole beam projects to a fraction of a pixel.
 vec2 footprint=fwidth(st);
 float eased=0.;
 if(board.x>0. && finish.a!=4. && finish.a!=5. && d<68.){
    float radius=clamp(min(board.x,board.y)*.117,.002,.023);
    vec2 uvWidth=radius/board;
    vec2 ramp=(.5-abs(st-.5))/uvWidth;
    vec2 bevel=sign(st-.5)*(1.-smoothstep(vec2(0.),vec2(1.),ramp));
    bevel*=min(vec2(1.),uvWidth/(footprint+.00001))*(1.-smoothstep(33.,68.,d));
    n=normalize(n+.81*(across*bevel.x+cross(n,across)*bevel.y));
    eased=length(bevel);
 }
 vec4 land=townField(wp);
 float h=wp.y-land.a*25.5;
 float inRoom=land.b*(1.-smoothstep(3.45,3.8,h));
 float openSky=mix(land.g,1.,smoothstep(0.,7.,h));
 vec3 sun=normalize(vec3(-.32,.78,.55));
 float key=max(0.,dot(n,sun));
 float skylight=sunlit(wp+n*.11);
 vec2 q=abs(n.y)>.68?wp.xz:vec2(abs(n.x)>.56?wp.z:wp.x,wp.y);
 float shine=pow(max(0.,dot(normalize(sun+view),n)),18.);
 float fleck=noise2(q*68.);
 float mottled=clouds(q*1.68);
 float pattern=.64+.52*mottled+.18*fleck;
 float spec=0.,warmth=0.,glow=0.;
 vec4 lamps=incident(wp);
 vec3 ray=lamps.xyz*inversesqrt(.001+dot(lamps.xyz,lamps.xyz));
 float direct=max(0.,dot(lamps.xyz,n));
 float halfAngle=max(0.,dot(n,normalize(ray+view+.00001)));
 float facing=clamp(abs(dot(n,view)),0.,1.);
 vec3 col=finish.rgb;
 int kind=int(finish.a+.5);
 if(kind==0||kind==9){
 vec2 grainAxis=kind==9? q.yx:q;
 grainAxis.y+=.05*noise2(q*2.)+.02*mottled;
 float ring=grainAxis.y*81.+2.48*clouds(grainAxis*vec2(1.34,9.3));
 float woodgrain=mix(.42+.58*noise2(grainAxis*vec2(1.45,83.))+.24*fleck+.077*sin(ring),.855,smoothstep(.6,3.7,fwidth(ring)));
 pattern*=woodgrain*(.71+.49*noise2(grainAxis*vec2(.39,6.3)));
 col*=.86+.22*clouds(grainAxis*vec2(2.,5.3));
 if(kind==9)pattern*=.58+.42*smoothstep(.0,.045,abs(fract(q.x*5.)-.5)+fwidth(q.x));
 spec=.137;
 }else if(kind==1||kind==6||kind==13){
 vec2 block=q*(kind==6?vec2(1.15,2.17):vec2(.86,1.59));
 block+=.032*(mottled-.5);
 block.x+=.5*mod(floor(block.y),2.);
 vec2 fw=min(vec2(.38),fwidth(block));
 vec2 bevel=smoothstep(vec2(.44)-fw,vec2(.5)+fw,abs(fract(block)-.5));
 float joint=max(bevel.x,bevel.y);
 if(kind==13)joint*=.29;
 pattern*=.41+.46*mottled+.29*fleck+.39*hash(floor(block))-.55*joint;
 if(kind==13){
  vec2 rock=vec2(wp.x+.43*wp.z,wp.y);
  float fracture=clouds(rock*vec2(.61,.096));
  float basalt=clouds(rock*vec2(.184,.89)+fracture*.23);
  float seam=smoothstep(.21,.32,abs(fract(.21*wp.y+.31*fracture)-.5));
  pattern*=.09+.94*fracture+.97*basalt-.34*seam;
  col=mix(col,vec3(.182,.24,.205),smoothstep(.46,.87,fracture)*.81);
 }
 spec=kind==6?.19:.055;
 }else if(kind==2||kind==15){
 spec=kind==2?.68:.27;
 if(kind==2) {
    col*=.227+.349*clouds(q*6.11);
    col=mix(col,vec3(.132,.204,.178),smoothstep(.47,.81,mottled)*.67);
    spec*=.6+.84*fleck;
    pattern*=mix(.74,1.,smoothstep(.23,.56,fleck));
 }
 pattern+=.31*pow(1.-abs(dot(n,view)),3.);
 }else if(kind==3){
 float a=st.x*5.65,b=st.y*3.9;
 float rib=fract(a)-.5;
 float band=.66+.25*cos(rib*6.283)-.31*smoothstep(.41,.49,abs(rib))+.48*exp(-pow(abs(15.*(rib+.26)),2.));
 pattern*=mix(band*(.64+.27*fract(b)+.12*mottled),.705,smoothstep(.16,1.2,fwidth(a)));
 spec=.23;
 }else if(kind==16){
 vec2 panel=vec2(st.x*3.+.739,(st.y-.521)*1.77+.5);
 float stamp=textureGrad(ink,vec2(fract(panel.x),clamp(panel.y,0.,1.)),dFdx(panel),dFdy(panel)).r;
 stamp=smoothstep(.024,.693,stamp);
 float hoop=.081*cos(st.y*201.06)*(1.-smoothstep(.009,.027,fwidth(st.y)));
 float rim=1.-abs(dot(n,view));
 float paper=.811+.25*mottled+.12*fleck+1.19*hoop;
 glow=lit*.664;
 warmth=paper*(1.-.65*rim*rim-.72*pow(abs(2.*st.y-1.),2.4));
 col*=mix(vec3(.78,.38,.226),vec3(1.,.89,.96),warmth);
 col*=1.-stamp;
 warmth*=1.-stamp;
 }else if(kind==4||kind==5||kind==8){
 float bulbs=.68+.41*mottled+.18*fleck;
 if(kind==4){
 vec2 edge=abs(2.*st-1.);
 bulbs*=1.24-.46*dot(edge,edge);
 bulbs*=.93+.065*cos(wp.y*145.)*(1.-smoothstep(.006,.026,fwidth(wp.y)));
 col*=mix(vec3(.93,.68,.36),vec3(1.,1.04,1.38),smoothstep(.28,1.05,bulbs));
 }
 if(kind==5){
 vec2 bars=abs(fract(st*vec2(9.,5.))-.5);
 vec2 lines=smoothstep(vec2(.425),vec2(.493),bars);
 bulbs*=1.-.67*max(lines.x,lines.y)*(1.-smoothstep(.052,.166,length(fwidth(st))));
 float shadowing=noise2(vec2(wp.x+wp.z,wp.y)*vec2(1.6,.71));
 float falloff=clamp(1.-2.91*dot(st-vec2(.51,.38),st-vec2(.51,.38)),0.,1.);
 float internal=noise2(vec2(floor((wp.x+wp.z)*.76),floor(wp.y*.28))+.5);
 bulbs*=.21+.51*falloff+.34*sin(floor(st.x*4.)*9.)+.63*shadowing;
 bulbs*=.36+1.17*internal+.38*falloff;
 col*=mix(vec3(.894,.647,.43),vec3(1.,1.,1.12),smoothstep(.3,1.,bulbs));
 bulbs*=smoothstep(.11,.32,shadowing+.17*st.y)*.85+.18;
 }
 glow=kind==8?1.85+.21*sin(13.*time+wp.y*4.):(kind==4?1.035:.59)*lit;
 warmth=bulbs;
 }else if(kind==17){
    // Two offset rows of indigo waves. Fade the thread at the sampling limit.
    vec2 loom=q*vec2(4.7,5.04);
    vec2 nearFan=fract(loom)-.5,farFan=fract(loom+.5)-.5;
    float a=length(nearFan),b=length(farFan);
    float arc=nearFan.y>=0.&&a<.5?a:b;
    float fibre=smoothstep(.55,.93,cos(arc*50.2655))*(1.-smoothstep(.025,.19,length(fwidth(loom))));
    col=mix(col,vec3(.94,.827,.57),.5*fibre);
    pattern=.95+.13*fleck;
 }else if(kind==7||kind==14){
 pattern*=.91+.086*fleck+.055*sin(q.y*263.);
 }else if(kind==10){
 pattern*=.74+.47*clouds(q*2.35);
 }else if(kind==11){
    float ripples=noise2(wp.xz*9.+sin(wp.zx*4.-time)*.33+vec2(.93,-.67)*time);
    spec=.53;pattern*=.58+.32*ripples;
    glow=.25*ripples*ripples;
 }
 float shade=(.37+.31*n.y+.17*key)*(.46+.54*openSky);
 shade=mix(shade,.24+.11*key+.075*n.y,inRoom);
 shade*=.8+.2*smoothstep(-.04,1.,h);
 shade*=.72+.24*clouds(wp.xz*.18);
 if(kind==1||kind==13)shade*=.65+.53*mottled;
 float cloudsAbove=clouds(wp.xz*.55+wp.y*.02);
 shade*=mix(.64+.56*cloudsAbove,1.,smoothstep(6.,14.,h));
 if(kind==0||kind==9)shade*=.91;
 shade*=mix(.514,1.06,skylight);
 float pooled=lit*land.r*(1.-smoothstep(2.4,6.,h));
 vec3 bounce=vec3(1.,.51,.244)*(pooled*(.065+.032*n.y)+lit*inRoom*.21+lit*.017);
 vec3 light=shade*mix(vec3(.22,.35,.54),vec3(.868,1.02,1.093),day)+bounce;
 // Cool fill from paper screens on the opposite side of a room.
 light+=inRoom*vec3(.061,.147,.247)*(.52+.48*day);
 float scatter=lamps.w*.105+direct*1.21;
 // Continue the paired pools up the inclined posts beyond the voxel
 // field. The crosspiece catches the softer return from the two sides.
 float fromGate=abs(wp.z+${TOWN.gate.s.toFixed(1)});
 if(h>3.7&&fromGate<3.){
   vec2 delta=vec2(abs(wp.x-${TOWN.gate.x.toFixed(1)})-${(TOWN.gate.half - 0.6).toFixed(1)},fromGate-1.74);
   float lift=smoothstep(3.7,8.7,h)*exp(-.068*(h-5.7));
   scatter+=lit*(1.-.59*day)*lift*(.36+.82*exp(-.224*dot(delta,delta)))*(1.-smoothstep(1.8,3.,fromGate));
 }
 light+=vec3(1.,.578,.283)*scatter;
 vec3 c=col*pattern*light;
 c+=spec*vec3(1.,.736,.43)*(direct*.86+lamps.w*.137)*pow(halfAngle,kind==2?42.:15.);
 c+=eased*(.041*day*openSky+direct*.19)*vec3(1.,.78,.54);
 if(kind==2){
   float reflection=pow(1.-facing,3.)*.54 + .49*smoothstep(.44,.94,reflect(-view,n).y);
   c+=vec3(.64,.71,.77)*reflection*(.045+.189*skylight*day);
   c+=vec3(1.,.74,.415)*pow(halfAngle,108.)*lamps.w*1.06;
 }
 if(kind==15){
   float rim=pow(1.-abs(dot(n,view)),3.);
   float lacquer=pow(max(0.,dot(n,normalize(vec3(-.5,.61,.21)+view))),24.);
   c+=vec3(.71,.88,1.)*(.147*rim+.235*lacquer+.09*max(0.,n.y))*(.44+.56*day);
 }
 if(kind==11){
   float crest=noise2(wp.xz*vec2(7.,16.)+time*.7+sin(wp.zx*8.-time)*.57);
   float strip=cos(wp.x*3.6+wp.z*4.+crest*1.73);
   c=.72*c+vec3(.08,.204,.245)*(.52+crest)+vec3(.72,.48,.266)*max(0.,strip-.63)*lit;
 }
 c+=vec3(.032,.056,.058)*day*(1.-shade)*(.81-.58*inRoom);
 c+=spec*(shine*openSky*(.18+.85*day*skylight)+pooled*.21*pow(1.-abs(dot(n,view)),2.))*vec3(1.,.88,.7);
 c+=pooled*.009*vec3(1.,.50,.18);
 if(kind==3) {
   float streak=pow(max(0.,dot(n,normalize(view+vec3(.015,.86,-.6)))),7.);
   c+=vec3(.039,.066,.087)*streak*pattern*(.18+.82*day)*skylight;
 }
 if(kind==6){
 float bridgeShadow=1.-smoothstep(2.,5.,abs(wp.z+bridge));
 c*=1.-.16*bridgeShadow;
 }
 if(kind==10)c=col*pattern*(light+.25*day);
 if(h<1.15&&h>-.8){
 vec2 cell=(vec2(wp.x,-wp.z)+vec2(64.,44.))/vec2(128.,320.);
 float contact=texture2D(occlusion,clamp(cell,0.,1.)).r;
 c*=1.-contact*(1.-smoothstep(.06,1.15,abs(h)))*(.67+.22*mottled)*(1.-inRoom*smoothstep(.05,.27,h)*.97);
 }
 // Air pools in the valley, with the cliff crests emerging above the lower haze.
 float bankMist=clouds(vec2(wp.x*.031+wp.z*.017,wp.y*.087)+time*.0019);
 float mist=veil(d)*(.573+.341*bankMist);
 mist+=smoothstep(64.,237.,d)*(1.-smoothstep(17.,69.,wp.y))*(.026+.223*bankMist);
 // Warm low cloud lit through the opening at the foot of the cliff.
 float talus=smoothstep(236.,285.,-wp.z)*(1.-smoothstep(300.,355.,-wp.z))*(1.-smoothstep(48.,74.,wp.y));
 if(kind==13){
   c+=vec3(.408,.357,.306)*talus*day*(.161+1.04*mottled);
   float cliff=smoothstep(262.,302.,-wp.z)*smoothstep(34.,70.,wp.y)*(1.-smoothstep(99.,115.,wp.y));
   float stratum=noise2(wp.xy*vec2(.134,.039)+wp.z*.261);
   float split=noise2(vec2(floor(wp.x*.439+.27*mottled),wp.y*.071));
   c+=vec3(.074,.076,.072)*day*cliff*(-.44+1.68*stratum+1.31*split)*(.21+.79*skylight);
   mist*=1.-.245*cliff;
 }
 c=mix(c,air(max(0.,-view.y))*mix(vec3(1.),vec3(.94,.904,.861),day),mist);
 // In the distance single lamps subtend a fraction of a pixel.
 float ember=glow*warmth*exp(-d*.00129)*(1.+.18*smoothstep(70.,316.,d));
 c+=ember*col;
 if(kind==6||kind==0||kind==9){
    float wet=mix(.21,.93,noise2(q*1.23));
    float reflection=wet*(.47*pooled+1.27*direct)*max(0.,n.y)*pow(1.-abs(dot(n,view)),2.);
    c+=vec3(.22,.118,.051)*reflection;
 }
 if(kind==1||kind==13) {
    vec3 fire=wp-vec3(4.,3.71,-184.);
    c+=vec3(.465,.219,.109)*exp(-dot(fire,fire)*.0076)*(.92+.08*sin(time*7.87+wp.x));
 }
 gl_FragColor=vec4(lightGrade(c),focalDepth());
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
}`;

import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping } from 'three';
import { coastRandom } from '../../terrain';
import { BANK_TREES, HOUSES, TOWN, street } from './kasumiLayout';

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
    function patch(x: number, s: number, dx: number, ds: number, put: (k: number, ax: number, as: number) => void) {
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
      occlusion: { value: occlusion },
      grain: { value: grain },
      day: { value: 1 },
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
varying vec2 st;
uniform float time;
void main(){
 vec4 p=vec4(position,1.);
 vec3 n=normal;
 #ifdef USE_INSTANCING
 mat3 basis=mat3(instanceMatrix);
 n/=vec3(dot(basis[0],basis[0]),dot(basis[1],basis[1]),dot(basis[2],basis[2]));
 n=basis*n;
 p=instanceMatrix*p;
 #endif
 wp=(modelMatrix*p).xyz;
 N=normalize(mat3(modelMatrix)*n);
 finish=vec4(surface.rgb/170.,surface.a);st=uv;
 gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
}`;

export const atmosphere = `
uniform float day,lit,time;
uniform sampler2D grain,field;
float noise2(vec2 p){return texture2D(grain,p/256.).r;}
float clouds(vec2 p){
 return noise2(p)*.45+noise2(p*2.15)*.25+noise2(p*4.3)*.17+noise2(p*9.)*.09+noise2(p*19.)*.04;
}
vec3 air(float alt){
 return mix(vec3(.085,.138,.21),vec3(.677,.777,.794),day)+alt*vec3(.048,.04,.03);
}
float veil(float d){return 1.-exp(-d*(.00156+d*.0000019));}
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

// Finishes are selected per primitive. Work in display-referred palette values
// for the painted surfaces, restore linear radiance before the shared output transform.
export const masonry =
  atmosphere +
  `
varying vec3 wp,N;
varying vec4 finish;
varying vec2 st;
uniform float bridge;uniform sampler2D occlusion;
float hash(vec2 p){
 vec3 q=fract(p.xyx*vec3(.1031,.11369,.13787));q+=dot(q,q.yzx+19.19);return fract((q.x+q.y)*q.z);
}
void main(){
 vec3 n=normalize(N)*(gl_FrontFacing?1.:-1.);
 vec3 eye=cameraPosition-wp;
 float d=max(length(eye),.01);
 vec3 view=eye/d;
 vec4 land=townField(wp);
 float h=wp.y-land.a*25.5;
 float inRoom=land.b*(1.-smoothstep(3.45,3.8,h));
 float openSky=mix(land.g,1.,smoothstep(0.,7.,h));
 vec3 sun=normalize(vec3(-.32,.78,.55));
 float key=max(0.,dot(n,sun));
 vec2 q=abs(n.y)>.68?wp.xz:vec2(abs(n.x)>.56?wp.z:wp.x,wp.y);
 float shine=pow(max(0.,dot(normalize(sun+view),n)),18.);
 float fleck=noise2(q*68.);
 float mottled=clouds(q*1.68);
 float pattern=.78+.32*mottled+.12*fleck;
 float spec=0.,warmth=0.,glow=0.;
 vec3 col=finish.rgb;
 int kind=int(finish.a+.5);
 if(kind==0||kind==9){
 vec2 grainAxis=kind==9? q.yx:q;
 grainAxis.y+=.05*noise2(q*2.)+.02*mottled;
 pattern*=.77+.31*noise2(grainAxis*vec2(1.45,83.))+.12*fleck;
 if(kind==9)pattern*=.67+.33*smoothstep(.0,.045,abs(fract(q.x*5.)-.5)+fwidth(q.x));
 spec=.076;
 }else if(kind==1||kind==6||kind==13){
 vec2 block=q*(kind==6?vec2(1.15,2.17):vec2(.86,1.59));
 block+=.032*(mottled-.5);
 block.x+=.5*mod(floor(block.y),2.);
 vec2 fw=min(vec2(.38),fwidth(block));
 vec2 bevel=smoothstep(vec2(.44)-fw,vec2(.5)+fw,abs(fract(block)-.5));
 float joint=max(bevel.x,bevel.y);
 if(kind==13)joint*=.29;
 pattern*=.52+.39*mottled+.23*fleck+.21*hash(floor(block))-.42*joint;
 if(kind==13)pattern*=.70+.6*clouds(q*vec2(1.8,.32));
 spec=kind==6?.19:.055;
 }else if(kind==2||kind==15){
 spec=kind==2?.68:.34;
 pattern+=.31*pow(1.-abs(dot(n,view)),3.);
 }else if(kind==3){
 float a=st.x*5.65,b=st.y*3.9;
 float rib=fract(a)-.5;
 float band=.77+.16*cos(rib*6.283)-.32*smoothstep(.41,.49,abs(rib))+.26*exp(-pow(abs(15.*(rib+.26)),2.));
 pattern*=mix(band*(.77+.25*fract(b)),.81,smoothstep(.16,1.2,fwidth(a)));
 spec=.23;
 }else if(kind==4||kind==5||kind==8){
 float bulbs=.82+.31*mottled+.12*fleck;
 if(kind==4)bulbs*=.96+.04*cos(wp.y*145.);
 if(kind==5){
 vec2 bars=abs(fract(st*vec2(9.,5.))-.5);
 vec2 lines=smoothstep(vec2(.425),vec2(.493),bars);
 bulbs*=1.-.67*max(lines.x,lines.y)*(1.-smoothstep(.052,.166,length(fwidth(st))));
 bulbs*=.78+.23*st.y+.14*sin(floor(st.x*4.)*9.);
 }
 glow=kind==8?1.85+.21*sin(13.*time+wp.y*4.):(kind==4?1.29:.59)*lit;
 warmth=bulbs;
 }else if(kind==7||kind==14){
 pattern*=.91+.086*fleck+.055*sin(q.y*263.);
 }else if(kind==10){
 pattern*=.74+.47*clouds(q*2.35);
 }else if(kind==11){
    float ripples=noise2(wp.xz*9.+sin(wp.zx*4.-time)*.33+vec2(.93,-.67)*time);
    spec=.53;pattern*=.58+.32*ripples;
    glow=.25*ripples*ripples;
 }
 float shade=(.404+.28*n.y+.19*key)*(.46+.54*openSky);
 shade=mix(shade,.24+.11*key+.075*n.y,inRoom);
 shade*=.8+.2*smoothstep(-.04,1.,h);
 shade*=.72+.24*clouds(wp.xz*.18);
 if(kind==1||kind==13)shade*=.65+.53*mottled;
 float cloudsAbove=clouds(wp.xz*.55+wp.y*.02);
 shade*=mix(.64+.56*cloudsAbove,1.,smoothstep(6.,14.,h));
 if(kind==0||kind==9)shade*=.91;
 float pooled=lit*land.r*(1.-smoothstep(2.4,6.,h));
 vec3 bounce=vec3(1.,.57,.29)*(pooled*(.36+.17*n.y)+lit*inRoom*.32+lit*.048);
 vec3 light=shade*mix(vec3(.22,.35,.54),vec3(.94,1.02,1.08),day)+bounce;
 vec3 c=col*pattern*light;
 c+=vec3(.025,.054,.061)*day*(1.-shade)*(.81-.58*inRoom);
 c+=spec*(shine*openSky*(.38+.65*day)+pooled*.21*pow(1.-abs(dot(n,view)),2.))*vec3(1.,.88,.7);
 c+=pooled*.046*vec3(1.,.50,.18);
 if(kind==6){
 float bridgeShadow=1.-smoothstep(2.,5.,abs(wp.z+bridge));
 c*=1.-.16*bridgeShadow;
 }
 if(kind==10)c=col*pattern*(light+.25*day);
 if(h<1.15&&h>-.8){
 vec2 cell=(vec2(wp.x,-wp.z)+vec2(64.,44.))/vec2(128.,320.);
 float contact=texture2D(occlusion,clamp(cell,0.,1.)).r;
 c*=1.-contact*(1.-smoothstep(.06,1.15,abs(h)))*(.67+.22*mottled);
 }
 c=mix(c,air(max(0.,-view.y)),veil(d)*.8);
 c+=glow*warmth*col*exp(-d*.0022);
 gl_FragColor=vec4(lightGrade(c),1.);
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
}`;

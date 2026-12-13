import { BufferGeometry, CanvasTexture, Float32BufferAttribute, Mesh, ShaderMaterial } from 'three';
import { type Fabric, Skin, brass, ebony, pi } from './fabric';
import { HOUSES, street } from './kasumiLayout';
import { atmosphere } from './pigments';

// Build a shared lettering atlas with the available local typeface. Plaques
// stay attached to the lintels even when the fine interior geometry is culled.
export function hangSigns(city: Fabric) {
  const c = document.createElement('canvas');
  c.width = 2048;
  c.height = 1024;
  const ink = c.getContext('2d')!,
    points: number[] = [],
    uv: number[] = [],
    index: number[] = [];
  const signs = city.parcel('Gilded shop lintels');
  HOUSES.forEach((h, i) => {
    const x = (i % 4) * 512,
      y = Math.floor(i / 4) * 160;
    ink.fillStyle = i % 3 === 0 ? '#481e13' : i % 3 === 1 ? '#28211e' : '#172729';
    ink.fillRect(x, y, 512, 160);
    ink.strokeStyle = '#c6924a';
    ink.lineWidth = 3;
    ink.strokeRect(x + 12, y + 13, 488, 134);
    ink.strokeStyle = '#84592c';
    ink.lineWidth = 1;
    ink.strokeRect(x + 20, y + 21, 472, 118);
    ink.textAlign = 'center';
    ink.textBaseline = 'middle';
    ink.font = 'bold 80px "Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif';
    ink.fillStyle = '#f9d8a0';
    ink.fillText(h.name, x + 256, y + 83, 440);
    const frame = signs.at(h.x, street(h.s) + 3.054, h.s, (-h.side * pi) / 2);
    frame.box(0, 0, -0.255, 2.12, 0.687, 0.125, ebony);
    for (const sign of [-1, 1]) {
      frame.box(0, sign * 0.336, -0.31, 2.19, 0.047, 0.077, brass, Skin.Brass);
      frame.box(sign * 1.063, 0, -0.31, 0.047, 0.697, 0.077, brass, Skin.Brass);
    }
    const j = points.length / 3;
    for (const [a, b] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      const [X, Y, S] = frame.point(a * 1.04, b * 0.317, -0.329);
      points.push(X, Y, -S);
      uv.push((x + 256 + a * 253) / c.width, 1 - (y + 80 - b * 78) / c.height);
    }
    index.push(j, j + 1, j + 2, j, j + 2, j + 3);
  });
  const atlas = new CanvasTexture(c);
  atlas.anisotropy = 4;
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(points, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  const m = new ShaderMaterial({
    uniforms: { ...city.paint.uniforms, atlas: { value: atlas } },
    vertexShader: `varying vec2 coord;varying float d;
 void main(){coord=uv;d=distance(cameraPosition,position);gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);}`,
    fragmentShader:
      atmosphere +
      `varying float d;varying vec2 coord;uniform sampler2D atlas;
 void main(){
 vec3 color=texture2D(atlas,coord).rgb*(.1+.32*day+.49*lit);
 gl_FragColor=vec4(lightGrade(mix(color,air(0.),veil(d))),focalDepth());
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
 }`,
  });
  const mesh = new Mesh(g, m);
  mesh.name = 'Shop lettering';
  city.scene.add(mesh);
}

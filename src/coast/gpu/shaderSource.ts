import preprocess from '@shaderfrog/glsl-parser/preprocessor/index.js';
import type { Variant, CompiledVariant } from './ShaderVariant';
// Link Three's expanded shader pair by name. Both stages share a vec4 slot
// layout so matrices, light arrays and booleans have no implicit ABI padding.
export function transform(p: Variant): CompiledVariant {
  const locations = new Map<string, number>(),
    samplers = new Map<string, number>(),
    attrs = new Map<string, number>();
  let offset = 1;
  const init = new Map<string, number>();
  function convert(key: 'v' | 'f') {
    let s = preprocess(p[key])
      .replace(/precision\s+\w+\s+\w+\s*;/g, '')
      .replace(/\b(highp|lowp|mediump)\b/g, '');
    // RawShaderMaterial can omit the default color attachment in GLSL ES.
    // SPIR-V requires an explicit location, even for a single output.
    if (key === 'f' && !/layout\s*\([^)]+\)\s*out\b/.test(s)) {
      s = s.replace(/^([ \t]*)out\s+(\w+)\s+(\w+)\s*;/gm, '$1layout(location=0) out $2 $3;');
    }
    const struct = new Map<string, string[][]>();
    s.replace(/struct\s+(\w+)\s*\{([^}]+)\}/g, (_, name, fields: string) => {
      struct.set(
        name,
        Array.from(fields.matchAll(/(\w+)\s+(\w+)\s*;/g), (m) => [m[1], m[2]]),
      );
      return _;
    });
    let loads = '',
      header = '',
      arrays = new Set();
    function field(type: string, name: string) {
      if (struct.has(type)) {
        for (let [t, f] of struct.get(type)!) field(t, name + '.' + f);
        return;
      }
      let n = Number(type.at(-1)) || 1,
        m = type.startsWith('mat') ? n : 1;
      if (!init.has(name)) {
        init.set(name, offset);
        offset += m;
      }
      const idx = init.get(name)!,
        sw = 'xyzw'.slice(0, n);
      loads +=
        name +
        '=' +
        type +
        '(' +
        Array.from({ length: m }, (_, i) => 'uData[' + (idx + i) + '].' + sw).join(',') +
        ');\n';
    }
    s = s.replace(/\buniform\s+(\w+)\s+([^;]+);/g, (_, type, vars) => {
      let decl = '';
      for (const item of (vars as string).split(',')) {
        let [, name, size] = item.trim().match(/^(\w+)\s*(?:\[\s*(\d+)\s*\])?$/)!;
        if (type.startsWith('sampler')) {
          if (!samplers.has(name)) samplers.set(name, 1 + samplers.size * 2);
          if (size) {
            for (let i = 1; i < +size; i++) samplers.set(name + '_' + i, 1 + samplers.size * 2);
          }
          for (let i = 0; i < Number(size || 1); i++) {
            let id = i ? name + '_' + i : name,
              b = samplers.get(id)!;
            header +=
              'layout(binding=' +
              b +
              ') uniform ' +
              type.replace('sampler', 'texture').replace('Shadow', '') +
              ' tex_' +
              id +
              ';\nlayout(binding=' +
              (b + 1) +
              ') uniform sampler samp_' +
              id +
              ';\n#define ' +
              id +
              ' ' +
              type +
              '(tex_' +
              id +
              ',samp_' +
              id +
              ')\n';
          }
        } else {
          decl += type + ' ' + item + ';\n';
          if (size) {
            for (let i = 0; i < +size; i++) field(type, name + '[' + i + ']');
          } else field(type, name);
        }
      }
      return decl;
    });
    s = s.replace(/(\b(?:directionalShadowMap|spotShadowMap|pointShadowMap))\s*\[\s*(\d+)\s*\]/g, (_, n, i) =>
      Number(i) ? n + '_' + i : n,
    );
    s = s.replace(/\b(in|out)\s+(\w+)\s+((?:\w+\s*,\s*)+\w+)\s*;/g, (_, q, t, vars) =>
      vars
        .split(',')
        .map((v: string) => q + ' ' + t + ' ' + v + ';')
        .join(''),
    );
    s = s.replace(/\b(in|out)\s+(\w+)\s+(\w+)\s*\[\s*(\d+)\s*\]\s*;/g, (_, q, t, n, c) => {
      arrays.add(n);
      return Array.from({ length: +c }, (_, i) => q + ' ' + t + ' ' + n + '_' + i + ';').join('');
    });
    s = s.replace(/(\w+)\s*\[\s*(\d+)\s*\]/g, (m, n, i) => (arrays.has(n) ? n + '_' + i : m));
    s = s
      .replace(/(\b(?:in|out))\s+(\w+)\s+(\w+)\s*(\[\s*\d+\s*\])?\s*;/g, (_match, kind, type, name, arr) => {
        if (key === 'f' && kind === 'out') return 'out ' + type + ' ' + name + ';';
        if (key === 'f' && kind === 'in' && !locations.has(name)) return type + ' ' + name + ';';
        let map = key === 'v' && kind === 'in' ? attrs : locations;
        if (arr) arrays.add(name);
        if (map === attrs && !p.attributes.includes(name)) return type + ' ' + name + ';';
        if (type === 'mat4' && map === attrs) {
          const c = map.size,
            ns = [0, 1, 2, 3].map((i) => name + '_' + i);
          loads += name + '=mat4(' + ns.join(',') + ');';
          return (
            'mat4 ' +
            name +
            ';' +
            ns
              .map((n, i) => {
                map.set(n, c + i);
                return 'layout(location=' + (c + i) + ') in vec4 ' + n + ';';
              })
              .join('')
          );
        }
        if (!map.has(name)) map.set(name, map.size);
        return 'layout(location=' + map.get(name) + ') ' + kind + ' ' + type + ' ' + name + (arr ? '_0' : '') + ';';
      })
      .replace(/(v\w+)\s*\[\s*0\s*\]/g, (m, n) => (arrays.has(n) ? n + '_0' : m));
    s = s.replace(/sampler2D envMap,/g, '').replace(/((?:textureCubeUV|bilinearCubeUV)\(\s*)envMap\s*,/g, '$1');
    const funcs = Array.from(s.matchAll(/\b(\w+)\s+(\w+)\s*\(\s*sampler2D(Shadow)?\s+(\w+)\s*,/g));
    // Three declares helpers before their callers. Specialize callers first so
    // nested helpers (textureBicubic -> bicubic) see the actual texture name.
    for (const [match, ret, fn, shadow, param] of [...funcs].reverse()) {
      const start = s.indexOf(match);
      let depth = 1,
        end = s.indexOf('{', start) + 1;
      while (depth && end < s.length) {
        if (s[end] === '{') depth++;
        if (s[end] === '}') depth--;
        end++;
      }
      const body = s.slice(start + match.length, end);
      const names = Array.from(samplers.keys()).filter((n) =>
        shadow ? n.includes('ShadowMap') : s.match(new RegExp('\\b' + fn + '\\s*\\(\\s*' + n + '\\s*,')),
      );
      const declarations = names
        .map((n) => ret + ' ' + fn + '_' + n + '(' + body.replace(new RegExp('\\b' + param + '\\b', 'g'), n))
        .join('\n');
      s = s.slice(0, start) + declarations + s.slice(end);
    }
    for (const [, , fn] of funcs)
      for (const n of samplers.keys())
        s = s.replace(new RegExp('\\b' + fn + '\\s*\\(\\s*' + n + '\\s*,', 'g'), fn + '_' + n + '(');
    s = s.replace(/\bisnan\s*\(/g, 'gpuNan(').replace(/\bisinf\s*\(/g, 'gpuInf(');
    if (s.includes('gpuNan') || s.includes('gpuInf')) {
      header +=
        'bool gpuNan(float x){return (floatBitsToUint(x)&0x7fffffffu)>0x7f800000u;} bool gpuInf(float x){return (floatBitsToUint(x)&0x7fffffffu)==0x7f800000u;}\n';
      for (let n = 2; n <= 4; n++)
        for (const f of ['gpuNan', 'gpuInf'])
          header +=
            'bvec' +
            n +
            ' ' +
            f +
            '(vec' +
            n +
            ' x){return bvec' +
            n +
            '(' +
            Array.from({ length: n }, (_, i) => f + '(x[' + i + '])').join(',') +
            ');}\n';
    }
    // WebGPU point primitives are one pixel. Expand sprites in clip space instead.
    if (p.points) {
      const slot = locations.size;
      if (key === 'v') {
        locations.set('gpuPoint', slot);
        header += 'layout(location=' + slot + ') out vec2 gpuPoint;\n';
      } else header += 'layout(location=' + locations.get('gpuPoint') + ') in vec2 gpuPoint;\n';
    }
    s = s.replace(/\bgl_PointSize\b/g, 'pointWidth');
    if (key === 'v') header += 'float pointWidth;\n';
    s = s
      .replace(/\bgl_VertexID\b/g, 'gl_VertexIndex')
      .replace(/\bgl_InstanceID\b/g, 'gl_InstanceIndex')
      .replace(/\bgl_PointCoord\b/g, 'gpuPoint')
      .replace(/void\s+main\s*\(\s*(void)?\s*\)/, 'void original()');
    if (key === 'f')
      s = s.replace(
        /\bgl_FragCoord\b/g,
        'vec4(gl_FragCoord.x,uData[0].x<0.?uData[0].z-gl_FragCoord.y:gl_FragCoord.y,gl_FragCoord.zw)',
      );
    const quad = p.points
      ? 'vec2 c=vec2(float(gl_VertexIndex & 1),float(gl_VertexIndex >> 1));gpuPoint=vec2(c.x,1.-c.y);gl_Position.xy+=(c*2.-1.)*pointWidth*gl_Position.w/uData[0].yz;'
      : '';
    return (
      '#version 450\nlayout(binding=0,std140) uniform Inputs {vec4 uData[PLACE];};\n' +
      header +
      s +
      '\nvoid main(){' +
      loads +
      'original();' +
      (key === 'v' ? quad + 'gl_Position.z=(gl_Position.z+gl_Position.w)*0.5;gl_Position.y*=uData[0].x;' : '') +
      '}'
    );
  }
  const v = convert('v'),
    f = convert('f');
  return {
    v: v.replace('PLACE', String(offset)),
    f: f.replace('PLACE', String(offset)),
    init,
    attrs,
    samplers,
    slots: offset,
  };
}

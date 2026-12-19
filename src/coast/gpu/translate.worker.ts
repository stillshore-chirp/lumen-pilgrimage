import glslang from '@webgpu/glslang/dist/web-devel-onefile/glslang.js';
import { init, translate } from 'naga-wasm';
import { transform } from './shaderSource';
import type { Variant } from './ShaderVariant';

const compiler = Promise.all([glslang(), init()]);
self.onmessage = async ({ data }: MessageEvent<{ id: number; shader: Variant }>) => {
  try {
    const [glsl] = await compiler;
    const result = transform(data.shader);
    for (const key of ['v', 'f'] as const) {
      const source = glsl.compileGLSL(result[key], key === 'v' ? 'vertex' : 'fragment', false);
      result[key] = 'diagnostic(off, derivative_uniformity);\n' + translate({ from: 'spirv', to: 'wgsl', source });
    }
    self.postMessage({ id: data.id, result });
  } catch {
    self.postMessage({ id: data.id, result: null });
  }
};

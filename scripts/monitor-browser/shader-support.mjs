import { observeApp } from '../app-observation.mjs';

function observeShaderPreparation(supportsParallel) {
  const completion = 0x91b1;
  const probe = window.shaderPreparation = { allow: false, polls: 0, links: 0, firstUses: 0, throwCompletion: false };
  const gl = WebGL2RenderingContext.prototype;
  const extension = gl.getExtension;
  const parameter = gl.getProgramParameter;
  const link = gl.linkProgram;
  const info = gl.getProgramInfoLog;
  gl.getExtension = function (name) {
    if (name === 'KHR_parallel_shader_compile') return supportsParallel ? extension.call(this, name) : null;
    return extension.call(this, name);
  };
  gl.getProgramParameter = function (program, pname) {
    if (pname === completion) {
      probe.polls++;
      if (probe.throwCompletion) throw new Error('Synthetic shader completion failure');
      if (!probe.allow) return false;
    }
    return parameter.call(this, program, pname);
  };
  gl.linkProgram = function (program) {
    probe.links++;
    return link.call(this, program);
  };
  gl.getProgramInfoLog = function (program) {
    probe.firstUses++;
    return info.call(this, program);
  };
}

async function exposeResidencePreparationReset(t, page) {
  await observeApp(t, page, 'window.resetResidenceShaderPreparation??=(()=>{this.residenceShaders.reset();this.uiHost.refresh()}),');
}

export { exposeResidencePreparationReset, observeShaderPreparation };

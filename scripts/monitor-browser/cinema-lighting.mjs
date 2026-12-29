export function observeCinemaLighting() {
  const gl = WebGL2RenderingContext.prototype;
  const locate = gl.getUniformLocation;
  const setVector = gl.uniform3f;
  const setFloat = gl.uniform1f;
  const lampLocations = new WeakSet();
  const projectionLocations = new WeakSet();
  gl.getUniformLocation = function (program, name) {
    const location = locate.call(this, program, name);
    if (location && name === 'cinemaLamps') lampLocations.add(location);
    if (location && name === 'cinemaLive') projectionLocations.add(location);
    return location;
  };
  gl.uniform3f = function (location, arrival, service, emergency) {
    if (lampLocations.has(location)) window.cinemaArrivalLamp = arrival;
    setVector.call(this, location, arrival, service, emergency);
  };
  gl.uniform1f = function (location, value) {
    if (projectionLocations.has(location)) window.cinemaProjectionLive = value;
    setFloat.call(this, location, value);
  };
}

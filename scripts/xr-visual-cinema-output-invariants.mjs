// Pure validation of captured full-product output. It can also check an existing
// artifact without starting a browser or repeating correctness readbacks.
export function cinemaSharedLightInvariants({ cases = [], oracleComparisons = [], conditions = {} }) {
  const xr = cases.filter(row => row.phase === 'xr'), black = xr.find(row => row.color === '#000000'),
    white = xr.find(row => row.color === '#ffffff');
  const rows = xr.flatMap(row => row.rows ?? []);
  const floorRequested = conditions.facing === 'rear' && conditions.aisle !== 'none' && conditions.pitch < -.1;
  return {
    unmodifiedProductShader: !conditions.diagnosticShaderModified && (conditions.component ?? 'full') === 'full',
    completeNativeStereoCases: Boolean(black && white) && xr.length === 2 && xr.every(row => row.rows?.length === 4
      && row.rows.every(frame => frame.eyes?.length === 2)),
    sameNativeMedia: xr.every(row => row.sameMedia && row.project?.present && row.project?.isVideo && row.project?.ownVideo),
    eyeAndMirrorStatePreserved: rows.every(row => row.mirrorCopied && row.mirrorStatePreserved
      && row.mirrorDifference.maximumRGB === 0 && row.eyes.every(eye => eye.statePreserved)),
    opaqueEyesWithoutCoverOrGLError: rows.every(row => !row.darkness && row.glError === 0
      && row.eyes.every(eye => eye.footRectangle.alphaMin === 255)),
    fixedPoseAndSettledConstantPicture: rows.every(row => row.eyes.every(eye => eye.matrixDelta <= 1e-10 && eye.frameDelta.maxRGB <= 1)),
    ordinaryWorldMatchesBothXREyes: oracleComparisons.length === 4
      && new Set(oracleComparisons.map(row => `${row.color}:${row.eye}`)).size === 4
      && oracleComparisons.every(row => ['#000000', '#ffffff'].includes(row.color) && [0, 1].includes(row.eye)
        && row.maximumRGB <= 1 && row.fractionPixelsOver1 === 0 && row.worldMatrixDelta <= 1e-10 && row.projectionDelta <= 1e-10),
    requestedAisleSamplesActualWalkingSurfaces: !floorRequested || xr.every(row => row.rows?.[0]?.eyes.every(eye =>
      eye.surfaceSamples?.walkingSurfaceSamples >= 12)),
    offscreenWhiteReachesRequestedWalkingSurfaces: !floorRequested || Boolean(white && black)
      && white.rows?.[0]?.eyes.every((eye, index) => {
        const base = black.rows?.[0]?.eyes[index]?.footRectangle;
        return base && eye.footRectangle.meanRelativeLuminance > base.meanRelativeLuminance + .00001
          && eye.footRectangle.encodedLuma.mean > base.encodedLuma.mean + (conditions.lighting === 'off' ? .5 : .05);
      }),
  };
}

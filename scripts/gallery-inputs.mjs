// Only these published motion records can bypass unknown-input fallback.
export const galleryAnimations = [
  'docs/sidereal/media/eastern-current.gif',
  'docs/sidereal/media/inner-fold.gif',
  ...['coast', 'overlook', 'residence', 'cinema', 'atrium', 'lake', 'kasumi', 'sidereal']
    .map(world => `docs/gallery/motion/${world}.gif`),
];

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { galleryAnimations } from './gallery-inputs.mjs';

const root = new URL('../', import.meta.url);
const file = path => new URL(path, root);

export function readGallery() {
  return {
    manifest: JSON.parse(readFileSync(file('docs/gallery/manifest.json'), 'utf8')),
    list: JSON.parse(readFileSync(file('scripts/gallery-shots.json'), 'utf8')),
  };
}

export function validateGallery({ manifest, list }) {
  assert.equal(manifest.schemaVersion, 2);
  const shots = new Map(list.shots.map(shot => [shot.id, shot]));
  assert.ok(shots.size && shots.size === list.shots.length, 'missing or duplicate shots');
  const frames = new Set();
  for (const frame of manifest.frames) {
    assert.match(frame.id, /^[a-z0-9-]+$/);
    const shot = shots.get(frame.id);
    assert.ok(shot && !frames.has(frame.id), 'unknown or duplicate frame');
    frames.add(frame.id);
    for (const field of ['world', 'place', 'time', 'subject']) {
      assert.ok(shot[field] && shot[field] === frame[field], `shot mismatch: ${field}`);
    }
    assert.deepEqual(frame.viewport, list.viewport);
    assert.equal(frame.quality, list.quality);
    assert.equal(frame.raster.dpr, list.deviceScaleFactor);
    assert.ok(manifest.captureSources[frame.sourceRevision]?.worlds.includes(frame.world), 'missing capture source');
  }
  assert.equal(frames.size, shots.size, 'missing frame');
  const paths = new Set();
  const worlds = new Set(list.shots.map(shot => shot.world));
  const thumbs = new Set();
  let bytes = 0;
  for (const image of manifest.images) {
    const shot = shots.get(image.shotId);
    assert.ok(shot && !(image.ui && image.thumbnail), 'invalid image variant');
    const suffix = image.thumbnail ? '-thumb' : image.ui ? '-ui' : '';
    assert.equal(image.file, `images/${shot.id}${suffix}.webp`);
    assert.ok(!paths.has(image.file), 'duplicate image');
    paths.add(image.file);
    if (image.thumbnail) thumbs.add(shot.world);
    const size = image.thumbnail ? manifest.conversion.thumbnailSize : list.viewport;
    assert.deepEqual([image.width, image.height], [size.width, size.height]);
    const data = readFileSync(file('docs/gallery/' + image.file));
    assert.equal(data.length, image.bytes, 'unexpected image size');
    assert.equal(createHash('sha256').update(data).digest('hex'), image.sha256, 'image hash mismatch');
    bytes += data.length;
  }
  for (const shot of shots.values()) {
    assert.ok(paths.has(`images/${shot.id}.webp`), 'missing scene');
    assert.equal(paths.has(`images/${shot.id}-ui.webp`), Boolean(shot.ui), 'UI mismatch');
  }
  assert.deepEqual(thumbs, worlds);
  assert.deepEqual(paths, new Set(readdirSync(file('docs/gallery/images/')).map(name => 'images/' + name)));
  const uiScreens = list.shots.filter(shot => shot.ui).length;
  assert.deepEqual(manifest.totals, { scenes: shots.size, uiScreens, thumbnails: worlds.size,
    publishedImages: shots.size + uiScreens + worlds.size, bytes });

  // Retired animations may be absent. Links to a deleted file are checked by validate-harness.
  for (const path of galleryAnimations) if (existsSync(file(path))) {
    const data = readFileSync(file(path));
    assert.match(data.toString('ascii', 0, 6), /^GIF8[79]a$/);
    assert.ok(data.length > 13 && data.readUInt16LE(6) && data.readUInt16LE(8) && data.at(-1) === 0x3b, path);
  }
}

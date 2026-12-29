import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { browserExercises } from './ci-impact.mjs';
import { readSceneEntries, readWorldProfiles } from './world-inventory.mjs';

export function readWorldGuide() {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  return {
    profiles: read('src/coast/worldProfiles.ts'),
    loaders: read('src/coast/sceneLoaders.ts'),
    catalog: JSON.parse(read('docs/interaction-catalog.json')).operations,
    architecture: read('docs/architecture.md'),
    development: read('docs/development.md'),
    worlds: read('docs/worlds.md'),
  };
}

function rows(text, header) {
  const start = text.indexOf(header);
  assert.ok(start >= 0, 'Missing guide table ' + header);
  return [...text.slice(start).split(/\r?\n\r?\n/)[0].matchAll(/^\| `([a-z0-9]+)` \| (.+)$/gm)];
}

// Compare the current inventories only. Historical measurements may cover fewer worlds.
export function validateWorldGuide({ profiles, loaders, catalog, architecture, development, worlds }) {
  const ids = [...readWorldProfiles(profiles).keys()];
  const entries = readSceneEntries(loaders);
  const travel = new Set(catalog.map(row => /^travel\.([a-z0-9]+)\./.exec(row.id)?.[1]).filter(Boolean));
  const diagram = /worlds\["(\d+)つのワールド<br\/>([^"]+)"\]/.exec(architecture);
  assert.equal(Number(diagram?.[1]), ids.length, 'World count in diagram');
  assert.deepEqual(diagram[2].split(/ \/ |<br\/>/), ids, 'World IDs in diagram');
  const overview = architecture.split('\n').find(row => row.startsWith('| ワールド固有の環境 |'));
  const tables = { development: rows(development, '| ID | シーン'), worlds: rows(worlds, '| ワールド ID |') };
  for (const id of ids) {
    assert.ok(entries.has(id), 'Missing loader ' + id);
    assert.ok(travel.has(id), 'Missing travel action ' + id);
    const entry = entries.get(id);
    const link = '](../' + entry + ')';
    assert.ok(overview?.includes(link), 'Architecture entry mismatch ' + id);
    for (const [name, table] of Object.entries(tables)) {
      const rowsForId = table.filter(row => row[1] === id);
      assert.equal(rowsForId.length, 1, name + ' row missing or duplicated ' + id);
      const row = rowsForId[0][2];
      assert.ok(row.includes(link), name + ' entry mismatch ' + id);
      if (name === 'worlds') assert.ok(row.includes('`?world=' + id + '`'), 'URL mismatch ' + id);
      else {
        const command = /`npm run (test:[\w-]+:browser)`/.exec(row)?.[1];
        assert.ok(browserExercises(id, command, entry), 'Invalid browser suite ' + id);
      }
    }
  }
  for (const [name, count] of Object.entries({ loaders: entries.size, travel: travel.size,
    development: tables.development.length, worlds: tables.worlds.length })) {
    assert.equal(count, ids.length, 'Extra entries in ' + name);
  }
}

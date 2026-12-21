/**
 * Load model classes that declare `static schema` from files or directories.
 */
const fs = require('fs');
const path = require('path');

function listJs(target) {
  const full = path.resolve(target);
  if (!fs.existsSync(full)) throw new Error(`Not found: ${target}`);
  if (fs.statSync(full).isFile()) return [full];
  return fs.readdirSync(full, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(c?js)$/.test(e.name))
    .map((e) => path.join(full, e.name));
}

/** Exported classes extending outlet-orm's Model (by prototype, or by name for another copy of the package). */
function modelsIn(exported, Model) {
  const values = typeof exported === 'function' ? [exported] : Object.values(exported || {});
  return values.filter((v) => {
    if (typeof v !== 'function' || !Object.prototype.hasOwnProperty.call(v, 'schema')) return false;
    for (let p = Object.getPrototypeOf(v); p; p = Object.getPrototypeOf(p)) {
      if (p === Model || p.name === 'Model') return true;
    }
    return false;
  });
}

function loadModels(targets) {
  const { Model } = require('../src');
  const models = [];
  for (const file of targets.flatMap(listJs)) {
    for (const m of modelsIn(require(file), Model)) if (!models.includes(m)) models.push(m);
  }
  return models;
}

module.exports = { loadModels, listJs, modelsIn };

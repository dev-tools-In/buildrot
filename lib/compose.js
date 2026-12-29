'use strict';
const YAML = require('yaml');
const { expand } = require('./dockerfile');

// Return { images: [{ line, image, raw }], built: [image] } for a compose file.
// A service with `build` names the image it produces, so that image is not pulled.
function parseCompose(source) {
  const result = { images: [], built: [] };
  const counter = new YAML.LineCounter();
  let docs;
  try {
    docs = YAML.parseAllDocuments(source, { lineCounter: counter, merge: true, logLevel: 'silent' });
  } catch {
    return result;
  }
  for (const doc of docs) {
    if (doc.errors.length) continue;
    const services = doc.get('services');
    if (!YAML.isMap(services)) continue;
    let plain;
    try { plain = doc.toJS().services; } catch { continue; }
    for (const pair of services.items) {
      const service = plain[String(pair.key)];
      if (!service || typeof service.image !== 'string') continue;
      const image = expand(service.image.replace(/\$\{(\w+):?\?[^}]*\}/g, '$${$1}'), {});
      if (service.build || /^(never|build)$/.test(service.pull_policy || '')) {
        if (image) result.built.push(image);
        continue;
      }
      const own = YAML.isMap(pair.value) ? pair.value.get('image', true) : null;
      const node = own && own.range ? own : pair.key;
      result.images.push({ line: counter.linePos(node.range[0]).line, image, raw: service.image });
    }
  }
  return result;
}

module.exports = { parseCompose };

'use strict';
const YAML = require('yaml');
const { expand } = require('./dockerfile');

// Return { images: [{ line, image, raw }], built: [image] } for a compose file,
// with { error, line } when some of it is not valid YAML.
// A service with `build` names the image it produces, so that image is not pulled.
function parseCompose(source) {
  const result = { images: [], built: [] };
  const counter = new YAML.LineCounter();
  let docs;
  try {
    docs = YAML.parseAllDocuments(source, { lineCounter: counter, merge: true, logLevel: 'silent' });
  } catch (err) {
    return { ...result, error: err.message, line: 1 };
  }
  for (const doc of docs) {
    if (doc.errors.length) {
      const [err] = doc.errors;
      result.error = err.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, '');
      result.line = err.linePos ? err.linePos[0].line : 1;
      continue;
    }
    const services = doc.get('services');
    if (!YAML.isMap(services)) continue;
    let plain;
    try { plain = doc.toJS().services; } catch (err) { result.error = err.message; result.line = 1; continue; }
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

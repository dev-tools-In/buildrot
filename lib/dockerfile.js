'use strict';

// Expand $VAR, ${VAR}, ${VAR:-default} and ${VAR:+value}. Returns null when a variable has no value.
function expand(text, vars) {
  let ok = true;
  const out = text.replace(/\$(?:\{(\w+)(?:(:?[-+])([^}]*))?\}|(\w+))/g, (_, braced, op, word, bare) => {
    const value = vars[braced || bare];
    if (op && op.endsWith('+')) return value ? word : '';
    if (value !== undefined && value !== '') return value;
    if (op) return word;
    ok = false;
    return '';
  });
  return ok && !out.includes('$') ? out : null;
}

// Split a Dockerfile into instructions: { line, name, text }.
function instructions(source) {
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  // Parser directives come first, one per line. Anything else ends them.
  let esc = '\\';
  for (const line of lines) {
    const directive = /^\s*#\s*(\w+)\s*=\s*(\S+)/.exec(line);
    if (!directive) break;
    if (directive[1].toLowerCase() === 'escape' && directive[2] === '`') esc = '`';
  }
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(#|$)/.test(lines[i])) continue;
    const line = i + 1;
    let text = '';
    for (; i < lines.length; i++) {
      if (text && /^\s*(#|$)/.test(lines[i])) continue;
      const trimmed = lines[i].trimEnd();
      if (!trimmed.endsWith(esc)) { text += trimmed; break; }
      text += trimmed.slice(0, -1) + ' ';
    }
    const match = /^\s*([A-Za-z]+)\s+([\s\S]*)$/.exec(text);
    if (!match) continue;
    const name = match[1].toUpperCase();
    let body = match[2];
    if (name === 'RUN' || name === 'COPY' || name === 'ADD') {
      for (const doc of body.matchAll(/(?<!\S)\d*<<-?\s*(["']?)([A-Za-z_]\w*)\1/g)) {
        for (i++; i < lines.length && lines[i].trim() !== doc[2]; i++) body += '\n' + lines[i];
      }
    }
    out.push({ line, name, text: body });
  }
  return out;
}

// Parse into build stages: { index, name, line, image, raw, parent, steps, uses }.
// `image` is null when the reference depends on a build argument without a default.
function parseDockerfile(source) {
  const args = {};
  const stages = [];
  const named = new Map();
  const find = (ref) => named.get(ref.toLowerCase());
  for (const ins of instructions(source)) {
    const stage = stages[stages.length - 1];
    if (ins.name === 'ARG' && !stage) {
      for (const m of ins.text.matchAll(/(\w+)=("[^"]*"|'[^']*'|\S*)/g)) {
        const value = expand(m[2].replace(/^(["'])(.*)\1$/, '$2'), args);
        if (value !== null) args[m[1]] = value;
      }
    } else if (ins.name === 'FROM') {
      const m = /^(?:--\S+\s+)*(\S+)(?:\s+as\s+(\S+))?/i.exec(ins.text);
      if (!m) continue;
      const image = expand(m[1].replace(/^(["'])(.*)\1$/, '$2'), args);
      const parent = image ? find(image) : undefined;
      stages.push({
        index: stages.length, name: m[2] ? m[2].toLowerCase() : null, line: ins.line,
        raw: m[1], image: parent ? undefined : image, parent: parent ? parent.index : null, steps: [], uses: [],
      });
      if (m[2]) named.set(m[2].toLowerCase(), stages[stages.length - 1]);
    } else if (stage) {
      stage.steps.push(ins);
      const refs = ins.name === 'COPY' ? /^(?:--\S+\s+)*?--from=(\S+)/g
        : ins.name === 'RUN' ? /(?<!\S)--mount=(\S+)/g : null;
      if (!refs) continue;
      for (const m of ins.text.matchAll(refs)) {
        const from = ins.name === 'COPY' ? m[1] : (/\bfrom=([^\s,]+)/.exec(m[1]) || [])[1];
        if (!from) continue;
        const ref = expand(from, args);
        const other = ref && (/^\d+$/.test(ref) ? stages[Number(ref)] : find(ref));
        stage.uses.push(other ? { stage: other.index } : { image: ref, raw: from, line: ins.line });
      }
    }
  }
  return stages;
}

// Indexes of the stages that a plain `docker build` runs.
function reachable(stages) {
  const seen = new Set();
  const queue = stages.length ? [stages.length - 1] : [];
  while (queue.length) {
    const i = queue.pop();
    if (i === null || i === undefined || seen.has(i)) continue;
    seen.add(i);
    queue.push(stages[i].parent, ...stages[i].uses.map((use) => use.stage));
  }
  return seen;
}

module.exports = { parseDockerfile, reachable, expand };

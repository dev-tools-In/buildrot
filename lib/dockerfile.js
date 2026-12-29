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
  const directive = /^\s*#\s*escape\s*=\s*(\S)/i.exec(lines[0] || '');
  const esc = directive && directive[1] === '`' ? '`' : '\\';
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
      for (const doc of body.matchAll(/(?<!<)<<-?\s*(["']?)([A-Za-z_]\w*)\1/g)) {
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
  const find = (ref) => {
    const key = ref.toLowerCase();
    return stages.findLast((s) => s.name === key);
  };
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
    } else if (stage) {
      stage.steps.push(ins);
      const refs = ins.name === 'COPY' ? /^(?:--\S+\s+)*?--from=(\S+)/g
        : ins.name === 'RUN' ? /--mount=\S*?\bfrom=([^\s,]+)/g : null;
      if (!refs) continue;
      for (const m of ins.text.matchAll(refs)) {
        const ref = expand(m[1], args);
        const other = ref && (/^\d+$/.test(ref) ? stages[Number(ref)] : find(ref));
        stage.uses.push(other ? { stage: other.index } : { image: ref, raw: m[1], line: ins.line });
      }
    }
  }
  return stages;
}

// Indexes of the stages that a plain `docker build` runs.
function reachable(stages) {
  const seen = new Set();
  const visit = (i) => {
    if (i === null || i === undefined || seen.has(i)) return;
    seen.add(i);
    visit(stages[i].parent);
    for (const use of stages[i].uses) visit(use.stage);
  };
  if (stages.length) visit(stages.length - 1);
  return seen;
}

module.exports = { parseDockerfile, reachable, expand };

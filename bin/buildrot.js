#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { scan } = require('../index.js');
const { version } = require('../package.json');

const HELP = `Usage: buildrot [paths...] [options]

Finds Dockerfiles and compose files that no longer build or pull.

Options:
  --ignore <path>  Skip a file or folder (repeatable)
  --json           Print the full result as JSON
  --verbose        Also list what could not be checked
  -v, --version    Print the version
  -h, --help       Print this help

Exit codes: 0 nothing broken, 1 something is broken, 2 the check could not run`;

const slash = (file) => file.replace(/\\/g, '/');
const escape = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s) => escape(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ignore: { type: 'string', multiple: true }, json: { type: 'boolean' }, verbose: { type: 'boolean' },
      version: { type: 'boolean', short: 'v' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(HELP);
  if (values.version) return console.log(version);

  const result = await scan(positionals.length ? positionals : ['.'], { ignore: values.ignore });
  const broken = result.findings.filter((f) => f.level === 'broken').length;
  const likely = result.findings.length - broken;
  const offline = result.checked > 0 && result.failed === result.checked;
  process.exitCode = broken ? 1 : offline ? 2 : 0;

  if (values.json) return console.log(JSON.stringify(result, null, 2));

  for (const f of result.findings) {
    console.log(`${slash(f.file)}:${f.line}  ${f.level.toUpperCase()}  ${f.image}`);
    console.log(`    ${f.message}`);
    console.log(`    fix: ${f.fix}`);
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::${f.level === 'broken' ? 'error' : 'warning'} file=${escapeProperty(slash(f.file))},line=${f.line}::${escape(`${f.image}: ${f.message}. Fix: ${f.fix}`)}`);
    }
  }
  if (values.verbose) for (const u of result.unknown) console.log(`${slash(u.file)}:${u.line}  UNKNOWN  ${u.image}: ${u.reason}`);
  if (result.findings.length) console.log('');
  if (!result.files) return console.log('No Dockerfiles or compose files found.');
  console.log(`${result.files} files checked: ${broken} broken, ${likely} likely broken, ${result.unknown.length} unknown${result.unknown.length && !values.verbose ? ' (--verbose lists them)' : ''}`);
  if (offline) console.error('buildrot: no registry or package repository could be reached');
}

main().catch((err) => {
  console.error(`buildrot: ${err.message}`);
  process.exitCode = 2;
});

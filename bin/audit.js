#!/usr/bin/env node
/**
 * outlet audit [dir] [--json] [--fail-on=high|medium|low]
 *
 * Lists what escapes outlet-orm's verification: raw SQL built from strings,
 * models without validation, mass-assignment or column whitelists, and
 * invariants not enforced by the database.
 */
const { audit, format } = require('../src/Audit/Auditor');

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--')) || process.cwd();
const json = args.includes('--json');
const failArg = args.find((a) => a.startsWith('--fail-on='));
const failOn = failArg ? failArg.split('=')[1] : (args.includes('--strict') ? 'medium' : null);
const LEVELS = ['high', 'medium', 'low'];

if (args.includes('--help') || args.includes('-h')) {
  console.log('Usage: outlet audit [dir] [--json] [--strict] [--fail-on=high|medium|low]');
  process.exit(0);
}
if (failOn && !LEVELS.includes(failOn)) {
  console.error(`Invalid --fail-on value: ${failOn}`);
  process.exit(2);
}

const report = audit(dir);
console.log(json ? JSON.stringify(report, null, 2) : format(report));

if (failOn) {
  const blocking = LEVELS.slice(0, LEVELS.indexOf(failOn) + 1).reduce((n, l) => n + report.counts[l], 0);
  if (blocking > 0) process.exit(1);
}

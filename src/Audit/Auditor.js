/**
 * Static audit of a project using outlet-orm: lists what escapes verification
 * (the equivalent of Lean's `sorry` or Rust's `unsafe`).
 *
 * A finding can be silenced with a `// outlet-audit-ignore` comment on the
 * same line or the line above.
 */

const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set(['node_modules', '.git', 'coverage', 'dist', 'build', '.next', 'vendor']);
const EXTENSIONS = new Set(['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts']);
const RAW_METHODS = 'whereRaw|orWhereRaw|havingRaw|orderByRaw|selectRaw';
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2, info: 3 };

function listFiles(root, out = []) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.') continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) listFiles(full, out);
    } else if (EXTENSIONS.has(path.extname(entry.name)) && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function ignored(lines, line) {
  const marker = /outlet-audit-ignore/;
  return marker.test(lines[line - 1] || '') || marker.test(lines[line - 2] || '');
}

/** Extract the source of a template literal starting at `start` (a backtick). */
function templateAt(text, start) {
  let i = start + 1; let depth = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') { i += 2; continue; }
    if (depth === 0 && c === '`') return text.slice(start, i + 1);
    if (c === '$' && text[i + 1] === '{') { depth++; i += 2; continue; }
    if (depth > 0 && c === '}') depth--;
    i++;
  }
  return text.slice(start);
}

function scanRaw(text, push) {
  const re = new RegExp(`\\.(${RAW_METHODS})\\(\\s*(sql\\s*\`|[\`'"]|[A-Za-z_$])`, 'g');
  for (const m of text.matchAll(re)) {
    const [, method, opener] = m;
    if (/^sql/.test(opener)) continue;
    const index = m.index + m[0].length - opener.length;
    if (opener === '`') {
      const tpl = templateAt(text, index);
      if (tpl.includes('${')) {
        push('high', 'raw-interpolation', index,
          `${method}() with an interpolated template literal: values are spliced into SQL. Use ${method}(sql\`...\`).`);
      } else {
        push('low', 'raw-string', index, `${method}() with a plain string. Prefer ${method}(sql\`...\`).`);
      }
    } else if (opener === '\'' || opener === '"') {
      push('low', 'raw-string', index, `${method}() with a plain string. Prefer ${method}(sql\`...\`).`);
    } else {
      push('medium', 'raw-dynamic', index,
        `${method}() with a variable: its content cannot be checked. Build it with sql\`...\`.`);
    }
  }

  const rawExpr = /(new\s+RawExpression|\braw)\(\s*`/g;
  for (const m of text.matchAll(rawExpr)) {
    const index = m.index + m[0].length - 1;
    if (templateAt(text, index).includes('${')) {
      push('high', 'raw-expression-interpolation', index,
        'RawExpression built from an interpolated template literal: it is injected as-is into SQL.');
    }
  }

  const concat = new RegExp(`\\.(${RAW_METHODS})\\(\\s*['"][^'"\\n]*['"]\\s*\\+`, 'g');
  for (const m of text.matchAll(concat)) {
    push('high', 'raw-concatenation', m.index + 1, `${m[1]}() built by string concatenation. Use sql\`...\`.`);
  }
}

// outlet-audit-ignore: example in a comment
/** Find `class X extends Model { ... }` bodies (brace matching). */
function modelClasses(text) {
  const out = [];
  const re = /class\s+([A-Za-z_$][\w$]*)\s+extends\s+(?:[\w$]+\.)?Model\b[^{]*\{/g;
  for (const m of text.matchAll(re)) {
    let depth = 1; let i = m.index + m[0].length;
    while (i < text.length && depth > 0) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
      i++;
    }
    out.push({ name: m[1], index: m.index, body: text.slice(m.index + m[0].length, i - 1) });
  }
  return out;
}

function scanModels(text, push) {
  for (const cls of modelClasses(text)) {
    const has = (prop) => new RegExp(`static\\s+${prop}\\s*=`).test(cls.body);
    const where = cls.index;
    const label = `Model ${cls.name}`;
    if (has('schema')) {
      if (has('invariants') && /static\s+invariants\s*=\s*\{[\s\S]*?(=>|function)/.test(cls.body)) {
        push('info', 'invariant-app-only', where,
          `${label}: some invariants are functions; they are checked by the app but not by the database (use inv.*()).`);
      }
      continue;
    }
    if (!has('rules')) push('medium', 'model-no-validation', where, `${label}: no static schema or rules; data is saved unvalidated.`);
    if (!has('fillable') && !has('guarded')) {
      push('high', 'model-mass-assignment', where, `${label}: no fillable/guarded; every attribute can be mass-assigned.`);
    } else if (!/static\s+strictFillable\s*=\s*true/.test(cls.body) && !has('fillable')) {
      push('low', 'model-not-strict', where, `${label}: only guarded is set; consider static fillable or strictFillable = true.`);
    }
    if (!has('queryable')) push('low', 'model-no-queryable', where, `${label}: no queryable whitelist; any column can be filtered or sorted.`);
    if (/password|token|secret/i.test(cls.body) && !has('hidden')) {
      push('medium', 'model-sensitive-not-hidden', where, `${label}: mentions sensitive fields but declares no hidden attributes.`);
    }
  }
}

/**
 * Audit a directory.
 * @param {string} root
 * @returns {{ findings: Array<{severity, code, file, line, message}>, files: number, counts: object }}
 */
function audit(root) {
  const files = listFiles(path.resolve(root));
  const findings = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split('\n');
    const rel = path.relative(process.cwd(), file) || file;
    const push = (severity, code, index, message) => {
      const line = lineOf(text, index);
      if (!ignored(lines, line)) findings.push({ severity, code, file: rel, line, message });
    };
    scanRaw(text, push);
    scanModels(text, push);
  }
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  const counts = { high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  return { findings, files: files.length, counts };
}

function format(report) {
  const out = [];
  for (const f of report.findings) {
    out.push(`${f.severity.toUpperCase().padEnd(6)} ${f.file}:${f.line}  [${f.code}] ${f.message}`);
  }
  const c = report.counts;
  out.push('', `${report.files} files scanned: ${c.high} high, ${c.medium} medium, ${c.low} low, ${c.info} info.`);
  if (!process.env.OUTLET_STRICT_RAW) out.push('Tip: set OUTLET_STRICT_RAW=1 to refuse plain strings in *Raw methods at runtime.');
  return out.join('\n');
}

module.exports = { audit, format, scanRaw, scanModels };

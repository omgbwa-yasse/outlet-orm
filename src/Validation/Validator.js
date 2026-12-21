/**
 * Rule-based validator shared by Model.
 *
 * Rules are given as `'required|string|max:255'` or as an array whose items
 * are strings, `[name, param]` pairs, RegExp objects (regex rule) or functions
 * `(value, field, attrs) => string|null` (custom rule).
 *
 * Unknown rule names throw: a typo never disables validation silently.
 * Async rules (`unique`, `exists`) run only through `validateAsync`.
 */

const MAX_REGEX_INPUT = 10000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ASYNC_RULES = new Set(['unique', 'exists']);
const MARKERS = new Set(['nullable', 'sometimes', 'bail']);

const customRules = new Map();

const isAbsent = (v) => v === undefined || v === null;
// Text form of a scalar; objects (which may carry a hostile toString / valueOf)
// never reach String() and simply fail the format rules.
const textOf = (v) => (['string', 'number', 'bigint', 'boolean'].includes(typeof v) ? String(v) : null);
const isNumericString = (v) => typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v));
const isNumeric = (v) => (typeof v === 'number' && Number.isFinite(v)) || isNumericString(v);

function toNumber(param, rule) {
  const n = Number(param);
  if (param === undefined || param === '' || !Number.isFinite(n)) {
    throw new Error(`Validation rule "${rule}" needs a numeric parameter`);
  }
  return n;
}

/** Split `'required|regex:^a|b$'`: a regex rule takes the rest of the string. */
function parseRules(def) {
  if (Array.isArray(def)) {
    return def.map((item) => {
      if (item instanceof RegExp) return { name: 'regex', param: item };
      if (typeof item === 'function') return { name: 'custom', param: item };
      if (Array.isArray(item)) return { name: item[0], param: item[1] };
      return parseOne(String(item));
    });
  }
  if (typeof def !== 'string') throw new Error('Validation rules must be a string or an array');
  const out = [];
  const parts = def.split('|');
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '') continue;
    if (parts[i].startsWith('regex:')) {
      out.push({ name: 'regex', param: parts.slice(i).join('|').slice(6) });
      break;
    }
    out.push(parseOne(parts[i]));
  }
  return out;
}

function parseOne(text) {
  const i = text.indexOf(':');
  return i === -1 ? { name: text.trim(), param: undefined } : { name: text.slice(0, i).trim(), param: text.slice(i + 1) };
}

function sizeOf(value, numericContext) {
  if (numericContext && isNumeric(value)) return Number(value);
  if (typeof value === 'string' || Array.isArray(value)) return value.length;
  if (typeof value === 'number') return value;
  return null;
}

function checkSync(name, param, field, value, attrs, ctx) {
  switch (name) {
  case 'required':
    return isAbsent(value) || value === '' || (Array.isArray(value) && value.length === 0)
      ? `${field} is required` : null;
  case 'string':
    return typeof value !== 'string' ? `${field} must be a string` : null;
  case 'integer':
    return !(Number.isSafeInteger(value) || (typeof value === 'string' && /^-?\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value))))
      ? `${field} must be an integer` : null;
  case 'number':
  case 'numeric':
    return !isNumeric(value) ? `${field} must be a number` : null;
  case 'boolean':
    return typeof value !== 'boolean' && value !== 0 && value !== 1 ? `${field} must be a boolean` : null;
  case 'array':
    return !Array.isArray(value) ? `${field} must be an array` : null;
  case 'object':
    return typeof value !== 'object' || Array.isArray(value) || value instanceof Date ? `${field} must be an object` : null;
  case 'digits': {
    const n = toNumber(param, name);
    return !new RegExp(`^\\d{${n}}$`).test(textOf(value) ?? '') ? `${field} must be ${n} digits` : null;
  }
  case 'digits_between': {
    const [a, b] = String(param || '').split(',');
    const lo = toNumber(a, name); const hi = toNumber(b, name);
    return !new RegExp(`^\\d{${lo},${hi}}$`).test(textOf(value) ?? '') ? `${field} must be between ${lo} and ${hi} digits` : null;
  }
  case 'email':
    return typeof value !== 'string' || value.length > 254 || !EMAIL.test(value) ? `${field} must be a valid email` : null;
  case 'url': {
    try {
      const u = new URL(textOf(value) ?? '');
      return u.protocol === 'http:' || u.protocol === 'https:' ? null : `${field} must be a valid URL`;
    } catch {
      return `${field} must be a valid URL`;
    }
  }
  case 'uuid':
    return !UUID.test(textOf(value) ?? '') ? `${field} must be a valid UUID` : null;
  case 'date':
    if (value instanceof Date) return isNaN(value.getTime()) ? `${field} must be a valid date` : null;
    return typeof value !== 'string' || !ISO_DATE.test(value) || isNaN(Date.parse(value))
      ? `${field} must be a valid date` : null;
  case 'json':
    if (typeof value !== 'string') return `${field} must be valid JSON`;
    try { JSON.parse(value); return null; } catch { return `${field} must be valid JSON`; }
  case 'min': {
    const n = toNumber(param, name);
    const size = sizeOf(value, ctx.numeric);
    if (size === null) return `${field} must have a measurable size`;
    return size < n ? (typeof value === 'string' && !ctx.numeric ? `${field} must be at least ${n} characters` : `${field} must be at least ${n}`) : null;
  }
  case 'max': {
    const n = toNumber(param, name);
    const size = sizeOf(value, ctx.numeric);
    if (size === null) return `${field} must have a measurable size`;
    return size > n ? (typeof value === 'string' && !ctx.numeric ? `${field} must not exceed ${n} characters` : `${field} must not exceed ${n}`) : null;
  }
  case 'between': {
    const [a, b] = String(param || '').split(',');
    const lo = toNumber(a, name); const hi = toNumber(b, name);
    const size = sizeOf(value, ctx.numeric);
    return size === null || size < lo || size > hi ? `${field} must be between ${lo} and ${hi}` : null;
  }
  case 'size': {
    const n = toNumber(param, name);
    return sizeOf(value, ctx.numeric) !== n ? `${field} must have size ${n}` : null;
  }
  case 'in':
  case 'not_in': {
    const list = Array.isArray(param) ? param.map(String) : String(param ?? '').split(',');
    const text = textOf(value);
    const found = text !== null && list.includes(text);
    if (name === 'in') return found ? null : `${field} must be one of: ${list.join(', ')}`;
    return found ? `${field} must not be one of: ${list.join(', ')}` : null;
  }
  case 'regex': {
    let re = param;
    if (!(re instanceof RegExp)) {
      try { re = new RegExp(String(param)); } catch { throw new Error(`Invalid regex in rule for ${field}`); }
    }
    const text = textOf(value);
    if (text === null) return `${field} format is invalid`;
    if (text.length > MAX_REGEX_INPUT) return `${field} is too long`;
    re.lastIndex = 0;
    return re.test(text) ? null : `${field} format is invalid`;
  }
  case 'confirmed':
    return value !== attrs[`${field}_confirmation`] ? `${field} confirmation does not match` : null;
  case 'custom':
    return param(value, field, attrs) || null;
  default: {
    const fn = customRules.get(name);
    if (!fn) throw new Error(`Unknown validation rule "${name}" on field "${field}"`);
    return fn(value, param, field, attrs) || null;
  }
  }
}

function addError(result, field, rule, param, message) {
  if (!result.errors[field]) result.errors[field] = [];
  if (!result.failures[field]) result.failures[field] = [];
  result.errors[field].push(message);
  result.failures[field].push({ rule, param: param instanceof RegExp ? String(param) : param, message });
  result.valid = false;
}

/**
 * Iterate fields. `onAsync(field, rule, value)` is called for async rules;
 * when it is not given, async rules are skipped.
 */
function run(attrs, rules, messages, onAsync) {
  const result = { valid: true, errors: {}, failures: {} };
  const pending = [];
  for (const [field, def] of Object.entries(rules || {})) {
    const list = parseRules(def);
    const names = new Set(list.map((r) => r.name));
    const value = attrs[field];
    const hasRequired = names.has('required');
    if (names.has('sometimes') && !(field in attrs)) continue;
    if (!hasRequired && (isAbsent(value) || (value === '' && names.has('nullable')))) {
      // Absent optional values only need to pass existence-free rules.
      for (const r of list) {
        if (!MARKERS.has(r.name) && !ASYNC_RULES.has(r.name) && !customRules.has(r.name) && r.name !== 'custom') {
          checkKnown(r.name);
        }
      }
      continue;
    }
    const ctx = { numeric: names.has('numeric') || names.has('number') || names.has('integer') };
    for (const r of list) {
      if (MARKERS.has(r.name)) continue;
      if (ASYNC_RULES.has(r.name)) {
        if (onAsync) pending.push({ field, rule: r, value });
        continue;
      }
      if (r.name !== 'required' && isAbsent(value)) continue;
      const msg = checkSync(r.name, r.param, field, value, attrs, ctx);
      if (msg) {
        addError(result, field, r.name, r.param, (messages && messages[`${field}.${r.name}`]) || msg);
        if (r.name === 'required' || names.has('bail')) break;
      }
    }
  }
  return { result, pending };
}

const KNOWN = new Set(['required', 'string', 'integer', 'number', 'numeric', 'boolean', 'array', 'email', 'url',
  'uuid', 'date', 'json', 'object', 'digits', 'digits_between', 'min', 'max', 'between', 'size', 'in', 'not_in', 'regex', 'confirmed', 'custom']);

function checkKnown(name) {
  if (!KNOWN.has(name) && !customRules.has(name)) throw new Error(`Unknown validation rule "${name}"`);
}

class Validator {
  /** Register a custom rule: `fn(value, param, field, attrs) => message|null`. */
  static extend(name, fn) {
    if (typeof fn !== 'function') throw new TypeError('Validator.extend expects a function');
    customRules.set(name, fn);
  }

  static validate(attrs, rules, messages) {
    return run(attrs, rules, messages, null).result;
  }

  /**
   * @param {object} attrs
   * @param {object} rules
   * @param {object} options - { messages, resolveAsync(field, rule, value) => Promise<string|null> }
   */
  static async validateAsync(attrs, rules, options = {}) {
    const { result, pending } = run(attrs, rules, options.messages, true);
    for (const p of pending) {
      if (result.errors[p.field]) continue;
      if (!options.resolveAsync) throw new Error(`Rule "${p.rule.name}" needs a database context`);
      const msg = await options.resolveAsync(p.field, p.rule, p.value);
      if (msg) addError(result, p.field, p.rule.name, p.rule.param, (options.messages && options.messages[`${p.field}.${p.rule.name}`]) || msg);
    }
    return result;
  }
}

Validator.parseRules = parseRules;

/**
 * Check one sync rule. Returns a message or null. Throws on unknown rules.
 * Used by ApiValidator for the rules it does not implement itself.
 */
Validator.checkRule = (name, param, field, value, attrs = {}) => {
  if (MARKERS.has(name) || ASYNC_RULES.has(name)) return null;
  if (name !== 'required' && isAbsent(value)) { checkKnown(name); return null; }
  return checkSync(name, param, field, value, attrs, { numeric: false });
};

module.exports = { Validator };

const QueryBuilder = require('./QueryBuilder');
const { isDeepStrictEqual } = require('util');
const { Validator } = require('./Validation/Validator');
const ValidationError = require('./Errors/ValidationError');
const ModelSchema = require('./Schema/ModelSchema');
const { checkInvariants } = require('./Schema/Invariants');

/**
 * Validate a SQL identifier used by raw model helpers (e.g. upsert).
 * @param {string} value
 * @returns {string}
 */
function assertSqlIdentifier(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
    throw new Error(`Invalid SQL identifier: ${String(value)}`);
  }
  return value;
}

/**
 * Base Model class implementing the Active Record pattern.
 */
class Model {
  static table = '';
  static primaryKey = 'id';
  static timestamps = true;
  static fillable = [];
  static guarded = [];
  /** When true, an empty `fillable` denies every attribute instead of allowing all. */
  static strictFillable = false;
  static hidden = [];
  static casts = {};
  static connection = null;

  // Soft Deletes
  static softDeletes = false;
  static DELETED_AT = 'deleted_at';

  // Scopes
  static globalScopes = {};

  // Default connection shared by models that do not declare their own.
  static _defaultConnection = null;

  // Events/Hooks
  static eventListeners = {
    creating: [],
    created: [],
    updating: [],
    updated: [],
    saving: [],
    saved: [],
    deleting: [],
    deleted: [],
    restoring: [],
    restored: []
  };

  // Validation rules
  static rules = {};
  /** Custom messages keyed by `field.rule`. */
  static validationMessages = {};
  /** Run validation (sync + async rules) automatically in save(). */
  static validateOnSave = true;
  /** Optional whitelist of columns usable in where/orderBy/select/groupBy/having. */
  static queryable = null;
  /** Optional per-model cap for limit(). */
  static maxLimit = null;
  /** Business invariants: inv.*() (checked on save + emitted as CHECK) or functions (app only). */
  static invariants = null;

  /**
   * Ensure a default database connection exists.
   * If none is set, it will be initialized from environment (.env) lazily.
   */
  static ensureConnection() {
    if (this.connection) return;
    // Share one default connection across models instead of creating a new
    // pool per model class (which exhausted database connections at scale).
    if (!Model._defaultConnection) {
      const DatabaseConnection = require('./DatabaseConnection');
      Model._defaultConnection = new DatabaseConnection();
    }
    this.connection = Model._defaultConnection;
  }

  /**
   * Get the current database connection
   * @returns {DatabaseConnection}
   */
  static getConnection() {
    this.ensureConnection();
    return this.connection;
  }

  /**
   * Set the default database connection for all models
   * @param {DatabaseConnection} connection
   */
  static setConnection(connection) {
    if (this === Model) {
      Model._defaultConnection = connection;
      Model.connection = connection;
      return;
    }
    this.connection = connection;
  }

  /**
   * Set the morph map for polymorphic relations
   * @param {Object} map
   */
  static setMorphMap(map) {
    this.morphMap = map;
  }

  // Appends: computed attributes included in serialization
  static appends = [];

  /**
   * Internal own-property names that must never be intercepted by the Proxy.
   * @private
   */
  static _ownProperties = new Set([
    'attributes', 'original', 'relations', 'touches',
    'exists', '_showHidden', '_withTrashed', '_onlyTrashed',
    '_instanceVisible', '_instanceHidden', '_changes'
  ]);

  constructor(attributes = {}) {
    ModelSchema.applySchema(this.constructor);
    // Auto-initialize connection on first model instantiation if missing
    this.constructor.ensureConnection();
    this.attributes = {};
    this.original = {};
    this.relations = {};
    this.touches = [];
    this.exists = false;
    this._showHidden = false;
    this._withTrashed = false;
    this._onlyTrashed = false;
    this._instanceVisible = null;
    this._instanceHidden = null;
    this._changes = {};
    this.fill(attributes);

    // Return a Proxy so that attribute access works as user.name / user.name = 'x'
    return new Proxy(this, {
      get(target, prop, receiver) {
        // Symbols, own properties, and prototype members → normal access
        if (typeof prop === 'symbol' || prop in target || typeof target[prop] === 'function') {
          return Reflect.get(target, prop, receiver);
        }
        // Static / prototype properties that are not functions (e.g. constructor)
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return Reflect.get(target, prop, receiver);
        }
        // Everything else → delegate to getAttribute (accessors, casts, relations)
        return target.getAttribute(prop);
      },
      set(target, prop, value, receiver) {
        // Known own properties → direct assignment
        if (target.constructor._ownProperties.has(prop) || prop in target) {
          return Reflect.set(target, prop, value, receiver);
        }
        // Everything else → delegate to setAttribute (mutators, casts)
        target.setAttribute(prop, value);
        return true;
      }
    });
  }

  // ==================== Events/Hooks ====================

  /**
   * Register an event listener
   * @param {string} event - Event name (creating, created, updating, updated, saving, saved, deleting, deleted, restoring, restored)
   * @param {Function} callback - Callback function
   */
  static on(event, callback) {
    if (!Object.prototype.hasOwnProperty.call(this, 'eventListeners')) {
      this.eventListeners = {
        creating: [], created: [], updating: [], updated: [],
        saving: [], saved: [], deleting: [], deleted: [],
        restoring: [], restored: []
      };
    }
    if (!this.eventListeners[event]) {
      this.eventListeners[event] = [];
    }
    this.eventListeners[event].push(callback);
  }

  /**
   * Fire an event
   * @param {string} event
   * @param {Model} model
   * @returns {Promise<boolean>} - Returns false if event should be cancelled
   */
  static async fireEvent(event, model) {
    if (!Object.prototype.hasOwnProperty.call(this, 'eventListeners')) {
      return true;
    }
    const listeners = this.eventListeners[event] || [];
    for (const listener of listeners) {
      const result = await listener(model);
      if (result === false) {
        return false; // Cancel the operation
      }
    }
    return true;
  }

  /**
   * Register a 'creating' event listener
   * @param {Function} callback
   */
  static creating(callback) {
    this.on('creating', callback);
  }

  /**
   * Register a 'created' event listener
   * @param {Function} callback
   */
  static created(callback) {
    this.on('created', callback);
  }

  /**
   * Register an 'updating' event listener
   * @param {Function} callback
   */
  static updating(callback) {
    this.on('updating', callback);
  }

  /**
   * Register an 'updated' event listener
   * @param {Function} callback
   */
  static updated(callback) {
    this.on('updated', callback);
  }

  /**
   * Register a 'saving' event listener (fires on both create and update)
   * @param {Function} callback
   */
  static saving(callback) {
    this.on('saving', callback);
  }

  /**
   * Register a 'saved' event listener (fires after both create and update)
   * @param {Function} callback
   */
  static saved(callback) {
    this.on('saved', callback);
  }

  /**
   * Register a 'deleting' event listener
   * @param {Function} callback
   */
  static deleting(callback) {
    this.on('deleting', callback);
  }

  /**
   * Register a 'deleted' event listener
   * @param {Function} callback
   */
  static deleted(callback) {
    this.on('deleted', callback);
  }

  /**
   * Register a 'restoring' event listener
   * @param {Function} callback
   */
  static restoring(callback) {
    this.on('restoring', callback);
  }

  /**
   * Register a 'restored' event listener
   * @param {Function} callback
   */
  static restored(callback) {
    this.on('restored', callback);
  }

  // ==================== Scopes ====================

  /**
   * Return the global scopes owned by this model class. The first access
   * creates an own property so scopes never leak into sibling models through
   * the prototype chain.
   * @returns {Object}
   */
  static _getGlobalScopes() {
    if (!Object.prototype.hasOwnProperty.call(this, 'globalScopes') || !this.globalScopes) {
      Object.defineProperty(this, 'globalScopes', {
        value: {},
        writable: true,
        configurable: true,
        enumerable: true
      });
    }
    return this.globalScopes;
  }

  /**
   * Add a global scope
   * @param {string} name - Scope name
   * @param {Function} callback - Function that modifies the query builder
   */
  static addGlobalScope(name, callback) {
    this._getGlobalScopes()[name] = callback;
  }

  /**
   * Remove a global scope
   * @param {string} name - Scope name
   */
  static removeGlobalScope(name) {
    const scopes = this._getGlobalScopes();
    if (scopes[name]) delete scopes[name];
  }

  /**
   * Query without a specific global scope
   * @param {string} name - Scope name to exclude
   * @returns {QueryBuilder}
   */
  static withoutGlobalScope(name) {
    const query = this.query();
    query._excludedScopes = query._excludedScopes || [];
    query._excludedScopes.push(name);
    return query;
  }

  /**
   * Query without all global scopes
   * @returns {QueryBuilder}
   */
  static withoutGlobalScopes() {
    const query = this.query();
    query._excludeAllScopes = true;
    return query;
  }

  // ==================== Soft Deletes ====================

  /**
   * Query including soft deleted models
   * @returns {QueryBuilder}
   */
  static withTrashed() {
    const query = this.query();
    query._withTrashed = true;
    return query;
  }

  /**
   * Query only soft deleted models
   * @returns {QueryBuilder}
   */
  static onlyTrashed() {
    const query = this.query();
    query._onlyTrashed = true;
    return query;
  }

  /**
   * Check if model is soft deleted
   * @returns {boolean}
   */
  trashed() {
    return this.constructor.softDeletes && this.attributes[this.constructor.DELETED_AT] != null;
  }

  /**
   * Restore a soft deleted model
   * @returns {Promise<this>}
   */
  async restore() {
    if (!this.constructor.softDeletes) {
      throw new Error('This model does not use soft deletes');
    }

    // Fire restoring event
    const shouldContinue = await this.constructor.fireEvent('restoring', this);
    if (!shouldContinue) return this;

    this.setAttribute(this.constructor.DELETED_AT, null);

    await this.constructor.connection.update(
      this.constructor.table,
      { [this.constructor.DELETED_AT]: null },
      { wheres: [{ type: 'basic', column: this.constructor.primaryKey, operator: '=', value: this.getAttribute(this.constructor.primaryKey) }] }
    );

    // Fire restored event
    await this.constructor.fireEvent('restored', this);

    return this;
  }

  /**
   * Force delete a soft deleted model (permanent delete)
   * @returns {Promise<boolean>}
   */
  async forceDelete() {
    // Fire deleting event
    const shouldContinue = await this.constructor.fireEvent('deleting', this);
    if (!shouldContinue) return false;

    await this.constructor.connection.delete(
      this.constructor.table,
      { wheres: [{ type: 'basic', column: this.constructor.primaryKey, operator: '=', value: this.getAttribute(this.constructor.primaryKey) }] }
    );

    this.exists = false;

    // Fire deleted event
    await this.constructor.fireEvent('deleted', this);

    return true;
  }

  // ==================== Validation ====================

  /**
   * Validate the model attributes against `static rules` (sync rules only).
   * @returns {{ valid: boolean, errors: Object, failures: Object }}
   */
  validate() {
    const result = Validator.validate(this.attributes, this.constructor.rules, this.constructor.validationMessages);
    return this._applyInvariants(result);
  }

  /**
   * Add `static invariants` failures to a validation result (key: invariant name).
   * Invariants run only once the field rules pass, so messages stay focused.
   * @private
   */
  _applyInvariants(result) {
    if (!result.valid || !this.constructor.invariants) return result;
    for (const f of checkInvariants(this.constructor, this.attributes)) {
      result.valid = false;
      const msg = (this.constructor.validationMessages || {})[`${f.name}.invariant`] || f.message;
      (result.errors[f.name] = result.errors[f.name] || []).push(msg);
      (result.failures[f.name] = result.failures[f.name] || []).push({ rule: 'invariant', message: msg });
    }
    return result;
  }

  /**
   * Validate including async rules: `unique[:column]` and `exists:table[,column]`.
   * @returns {Promise<{ valid: boolean, errors: Object, failures: Object }>}
   */
  async validateAsync() {
    const Model = this.constructor;
    const result = await Validator.validateAsync(this.attributes, Model.rules, {
      messages: Model.validationMessages,
      resolveAsync: async (field, rule, value) => {
        const [first, second] = String(rule.param ?? '').split(',').map((x) => x.trim());
        if (rule.name === 'unique') {
          const column = assertSqlIdentifier(first || field);
          const wheres = [{ type: 'basic', column, operator: '=', value }];
          const pk = Model.primaryKey;
          if (this.exists && this.getAttribute(pk) !== undefined) {
            wheres.push({ type: 'basic', column: pk, operator: '!=', value: this.getAttribute(pk), boolean: 'and' });
          }
          const n = await Model.connection.count(Model.table, { wheres });
          return Number(n) > 0 ? `${field} has already been taken` : null;
        }
        // exists:table,column
        const table = assertSqlIdentifier(first);
        const column = assertSqlIdentifier(second || field);
        const n = await Model.connection.count(table, { wheres: [{ type: 'basic', column, operator: '=', value }] });
        return Number(n) > 0 ? null : `${field} does not exist`;
      }
    });
    return this._applyInvariants(result);
  }

  // ==================== Schema ====================

  /**
   * Build an unsaved instance from untrusted input and validate it (sync rules).
   * Only fillable attributes are kept. Throws ValidationError.
   * @param {Object} input
   * @returns {Model}
   */
  static parse(input) {
    const instance = new this();
    instance.fill(input || {});
    instance.validateOrFail();
    return instance;
  }

  /**
   * Like parse() but also runs async rules (unique, exists).
   * @param {Object} input
   * @returns {Promise<Model>}
   */
  static async parseAsync(input) {
    const instance = new this();
    instance.fill(input || {});
    await instance.validateOrFailAsync();
    return instance;
  }

  /**
   * Result-style parse: never throws for invalid data.
   * @param {Object} input
   * @returns {{ ok: true, value: Model } | { ok: false, error: ValidationError }}
   */
  static safeParse(input) {
    try {
      return { ok: true, value: this.parse(input) };
    } catch (error) {
      if (error instanceof ValidationError) return { ok: false, error };
      throw error;
    }
  }

  /** True once the instance is stored in the database (typestate guard in TypeScript). */
  isPersisted() {
    return this.exists === true;
  }

  /** Add the columns of `static schema` to a migration Blueprint. */
  static defineColumns(table) {
    return ModelSchema.defineColumns(this, table);
  }

  /** Zod schema of the insertable payload: `Account.toZod(z)` (zod is passed in). */
  static toZod(z) {
    ModelSchema.applySchema(this);
    return ModelSchema.toZod(this, z);
  }

  /** JSON Schema of the insertable payload, from `static schema`. */
  static toJSONSchema() {
    return ModelSchema.toJSONSchema(this);
  }

  /** TypeScript declarations from `static schema`. */
  static toTypeScript() {
    return ModelSchema.toTypeScript(this);
  }

  /**
   * Validate (sync rules) and throw a ValidationError if invalid
   * @throws {ValidationError}
   */
  validateOrFail() {
    const { valid, errors, failures } = this.validate();
    if (!valid) throw new ValidationError(errors, failures);
  }

  /**
   * Validate (sync + async rules) and throw a ValidationError if invalid
   * @throws {ValidationError}
   */
  async validateOrFailAsync() {
    const { valid, errors, failures } = await this.validateAsync();
    if (!valid) throw new ValidationError(errors, failures);
  }

  // ==================== Query Builder ====================

  /**
   * Alias the table for this query (e.g. `User.as('u').where('u.age', '>', 20).get()`)
   * @param {string} alias
   * @returns {QueryBuilder}
   */
  static as(alias) {
    return this.query().as(alias);
  }

  /**
   * Begin querying the model
   * @returns {QueryBuilder}
   */
  static query() {
    ModelSchema.applySchema(this);
    // Ensure a connection exists even when using static APIs without instantiation
    this.ensureConnection();
    const qb = new QueryBuilder(this);

    // Return a Proxy that recognizes local scopes (static scopeXxx methods on the model)
    return new Proxy(qb, {
      get(target, prop, receiver) {
        if (prop in target || typeof prop === 'symbol') {
          return Reflect.get(target, prop, receiver);
        }
        // Check for a local scope: model.scopeActive => User.query().active()
        const scopeName = 'scope' + prop.charAt(0).toUpperCase() + prop.slice(1);
        if (typeof target.model[scopeName] === 'function') {
          return (...args) => {
            target.model[scopeName](target, ...args);
            return receiver; // keep the proxy chain
          };
        }
        return Reflect.get(target, prop, receiver);
      }
    });
  }

  /**
   * Begin querying the model with an explicit select clause.
   * @param {...string} columns
   * @returns {QueryBuilder}
   */
  static select(...columns) {
    return this.query().select(...columns);
  }

  /**
   * Get all records
   * @returns {Promise<Array<Model>>}
   */
  static all() {
    return this.query().get();
  }

  /**
   * Find a model by its primary key
   * @param {any} id
   * @returns {Promise<Model|null>}
   */
  static find(id) {
    return this.query().where(this.primaryKey, id).first();
  }

  /**
   * Find a model by its primary key or throw an error
   * @param {any} id
   * @returns {Promise<Model>}
   */
  static findOrFail(id) {
    return this.query().where(this.primaryKey, id).firstOrFail();
  }

  /**
   * Find a model by its primary key, or run a fallback callback if not found.
   * @param {any} id
   * @param {Function} callback
   * @returns {Promise<Model|any>}
   */
  static async findOr(id, callback) {
    const found = await this.find(id);
    if (found !== null && found !== undefined) return found;
    return typeof callback === 'function' ? await callback() : null;
  }

  /**
   * Add a where clause
   * @param {string} column
   * @param {string|any} operator
   * @param {any} value
   * @returns {QueryBuilder}
   */
  static where(column, operator, value) {
    if (arguments.length === 2) {
      value = operator;
      operator = '=';
    }
    return this.query().where(column, operator, value);
  }

  /**
   * Create a new model and save it
   * @param {Object} attributes
   * @returns {Promise<Model>}
   */
  static create(attributes) {
    const instance = new this(attributes);
    return instance.save();
  }

  /**
   * Insert data without creating model instances
   * @param {Object|Array<Object>} data
   * @returns {Promise<any>}
   */
  static async insert(data) {
    const query = this.query();
    return query.insert(data);
  }

  /**
   * Update records
   * @param {Object} attributes
   * @returns {Promise<any>}
   */
  static async update(attributes) {
    return this.query().update(attributes);
  }

  /**
   * Update by primary key and fetch the updated model (optionally with relations)
   * @param {any} id
   * @param {Object} attributes
   * @param {string[]} [relations]
   * @returns {Promise<Model|null>}
   */
  static async updateAndFetchById(id, attributes, relations = []) {
    await this.query().where(this.primaryKey, id).update(attributes);
    const qb = this.query().where(this.primaryKey, id);
    if (relations && relations.length) qb.with(...relations);
    return qb.first();
  }

  /**
   * Update by primary key only (convenience)
   * @param {any} id
   * @param {Object} attributes
   * @returns {Promise<any>}
   */
  static async updateById(id, attributes) {
    return this.query().where(this.primaryKey, id).update(attributes);
  }

  /**
   * Delete records
   * @returns {Promise<any>}
   */
  static async delete() {
    throw new Error('Cannot call static delete() without conditions. Use query().delete() instead.');
  }

  /**
   * Get the first record
   * @returns {Promise<Model|null>}
   */
  static first() {
    return this.query().first();
  }

  /**
   * Add an order by clause
   * @param {string} column
   * @param {string} direction
   * @returns {QueryBuilder}
   */
  static orderBy(column, direction = 'asc') {
    return this.query().orderBy(column, direction);
  }

  /**
   * Limit the number of results
   * @param {number} value
   * @returns {QueryBuilder}
   */
  static limit(value) {
    return this.query().limit(value);
  }

  /**
   * Offset the results
   * @param {number} value
   * @returns {QueryBuilder}
   */
  static offset(value) {
    return this.query().offset(value);
  }

  /**
   * Paginate the results
   * @param {number} page
   * @param {number} perPage
   * @returns {Promise<Object>}
   */
  static paginate(page = 1, perPage = 15) {
    return this.query().paginate(page, perPage);
  }

  /**
   * Add a where in clause
   * @param {string} column
   * @param {Array} values
   * @returns {QueryBuilder}
   */
  static whereIn(column, values) {
    return this.query().whereIn(column, values);
  }

  /**
   * Add a where null clause
   * @param {string} column
   * @returns {QueryBuilder}
   */
  static whereNull(column) {
    return this.query().whereNull(column);
  }

  /**
   * Add a where not null clause
   * @param {string} column
   * @returns {QueryBuilder}
   */
  static whereNotNull(column) {
    return this.query().whereNotNull(column);
  }

  /**
   * Count records
   * @returns {Promise<number>}
   */
  static count() {
    return this.query().count();
  }

  /**
   * Eager load relations on the query
   * @param {...string} relations
   * @returns {QueryBuilder}
   */
  static with(...relations) {
    return this.query().with(...relations);
  }

  // ==================== Convenience Query Methods ====================

  /**
   * Find the first record matching conditions or create a new one
   * @param {Object} conditions - Where conditions to search
   * @param {Object} [values={}] - Additional attributes for creation
   * @returns {Promise<Model>}
   */
  static async firstOrCreate(conditions, values = {}) {
    const query = this.query();
    for (const [key, val] of Object.entries(conditions)) {
      query.where(key, val);
    }
    const existing = await query.first();
    if (existing) return existing;
    return this.create({ ...conditions, ...values });
  }

  /**
   * Find the first record matching conditions or return a new (unsaved) instance
   * @param {Object} conditions - Where conditions to search
   * @param {Object} [values={}] - Additional attributes for the new instance
   * @returns {Promise<Model>}
   */
  static async firstOrNew(conditions, values = {}) {
    const query = this.query();
    for (const [key, val] of Object.entries(conditions)) {
      query.where(key, val);
    }
    const existing = await query.first();
    if (existing) return existing;
    const instance = new this({ ...conditions, ...values });
    return instance;
  }

  /**
   * Find a record matching conditions and update it, or create a new one
   * @param {Object} conditions - Where conditions to search
   * @param {Object} values - Attributes to update or set on creation
   * @returns {Promise<Model>}
   */
  static async updateOrCreate(conditions, values = {}) {
    const query = this.query();
    for (const [key, val] of Object.entries(conditions)) {
      query.where(key, val);
    }
    const existing = await query.first();
    if (existing) {
      for (const [key, val] of Object.entries(values)) {
        existing.setAttribute(key, val);
      }
      await existing.save();
      return existing;
    }
    return this.create({ ...conditions, ...values });
  }

  /**
   * Insert or update multiple records in bulk.
   * @param {Array<Object>} rows - Array of records to upsert
   * @param {string|string[]} uniqueBy - Column(s) that determine uniqueness
   * @param {string[]} [update] - Columns to update on conflict (default: all non-unique columns)
   * @returns {Promise<any>}
   */
  static async upsert(rows, uniqueBy, update) {
    if (!rows || rows.length === 0) return;
    this.ensureConnection();

    const table = assertSqlIdentifier(this.table);
    const uniqueCols = (Array.isArray(uniqueBy) ? uniqueBy : [uniqueBy])
      .map(assertSqlIdentifier);
    if (uniqueCols.length === 0) {
      throw new Error('upsert() requires at least one unique column');
    }

    // Enforce the same mass-assignment policy as create()/update().
    const safeRows = rows.map((row) => {
      const filtered = this._filterFillable(row);
      // Unique columns are required for the conflict target even when they are
      // not listed in fillable.
      for (const col of uniqueCols) {
        if (row[col] !== undefined) filtered[col] = row[col];
      }
      return filtered;
    });

    const allCols = Object.keys(safeRows[0]).map(assertSqlIdentifier);
    if (allCols.length === 0) {
      throw new Error('upsert() received no writable columns');
    }
    const updateCols = (update || allCols.filter(c => !uniqueCols.includes(c)))
      .map(assertSqlIdentifier);
    if (updateCols.length === 0) {
      throw new Error('upsert() requires at least one column to update');
    }

    const placeholders = safeRows
      .map(() => `(${allCols.map(() => '?').join(', ')})`)
      .join(', ');
    const values = safeRows.flatMap(r => allCols.map(c => r[c] !== undefined ? r[c] : null));

    const conn = this.connection;
    const driver = conn.config ? conn.config.driver : 'mysql';
    const q = (identifier) => driver === 'mysql' ? `\`${identifier}\`` : `"${identifier}"`;

    let sql;
    if (driver === 'sqlite') {
      const updateSet = updateCols.map(c => `${q(c)} = excluded.${q(c)}`).join(', ');
      sql = `INSERT INTO ${q(table)} (${allCols.map(q).join(', ')}) VALUES ${placeholders} ON CONFLICT (${uniqueCols.map(q).join(', ')}) DO UPDATE SET ${updateSet}`;
    } else if (driver === 'postgres' || driver === 'postgresql') {
      const updateSet = updateCols.map(c => `${q(c)} = EXCLUDED.${q(c)}`).join(', ');
      sql = `INSERT INTO ${q(table)} (${allCols.map(q).join(', ')}) VALUES ${placeholders} ON CONFLICT (${uniqueCols.map(q).join(', ')}) DO UPDATE SET ${updateSet}`;
    } else {
      // MySQL: INSERT ... ON DUPLICATE KEY UPDATE
      const updateSet = updateCols.map(c => `${q(c)} = VALUES(${q(c)})`).join(', ');
      sql = `INSERT INTO ${q(table)} (${allCols.map(q).join(', ')}) VALUES ${placeholders} ON DUPLICATE KEY UPDATE ${updateSet}`;
    }

    return conn.execute(sql, values);
  }

  // ==================== Observer ====================

  /**
   * Register an observer class that listens to model events.
   * The observer may define methods: creating, created, updating, updated,
   * saving, saved, deleting, deleted, restoring, restored.
   * @param {Object|Function} observer - Observer instance or class
   */
  static observe(observer) {
    const instance = typeof observer === 'function' ? new observer() : observer;
    const events = [
      'creating', 'created', 'updating', 'updated',
      'saving', 'saved', 'deleting', 'deleted',
      'restoring', 'restored'
    ];
    for (const event of events) {
      if (typeof instance[event] === 'function') {
        this.on(event, (model) => instance[event](model));
      }
    }
  }

  // ==================== Cursor / Stream ====================

  /**
   * Lazily iterate over all matching records using an async generator.
   * Yields one model instance at a time, consuming minimal memory.
   * @param {number} [chunkSize=100] - Number of records per internal query
   * @returns {AsyncGenerator<Model>}
   */
  static async *cursor(chunkSize = 100) {
    let offset = 0;
    while (true) {
      const results = await this.query().limit(chunkSize).offset(offset).get();
      if (results.length === 0) break;
      for (const model of results) {
        yield model;
      }
      if (results.length < chunkSize) break;
      offset += chunkSize;
    }
  }

  /**
   * Include hidden attributes in query results
   * @returns {QueryBuilder}
   */
  static withHidden() {
    const query = this.query();
    query._showHidden = true;
    return query;
  }

  /**
   * Control visibility of hidden attributes in query results
   * @param {boolean} show - If false (default), hidden attributes will be hidden. If true, they will be shown.
   * @returns {QueryBuilder}
   */
  static withoutHidden(show = false) {
    const query = this.query();
    query._showHidden = show;
    return query;
  }

  // ==================== Instance Methods ====================

  /**
   * Apply the model mass-assignment policy to a plain object.
   *
   * - `static guarded = ['role', 'is_admin']` always wins.
   * - `static guarded = ['*']` blocks every attribute.
   * - `static fillable = ['name']` allows only those attributes.
   * - Neither set means "allow all" (backwards-compatible default).
   *
   * @param {Object} attributes
   * @returns {Object}
   */
  static _filterFillable(attributes) {
    const data = attributes || {};
    const guarded = this.guarded || [];
    if (guarded.includes('*')) return {};
    const fillable = this.fillable || [];
    if (this.strictFillable && fillable.length === 0) return {};
    return Object.fromEntries(
      Object.entries(data).filter(([key]) =>
        !guarded.includes(key) && (fillable.length === 0 || fillable.includes(key))
      )
    );
  }

  /**
   * Fill the model with attributes
   * @param {Object} attributes
   * @returns {this}
   */
  fill(attributes) {
    const safe = this.constructor._filterFillable(attributes);
    for (const [key, value] of Object.entries(safe)) {
      this.setAttribute(key, value);
    }
    return this;
  }

  /**
   * Set an attribute (runs mutator if defined)
   * @param {string} key
   * @param {any} value
   * @returns {this}
   */
  setAttribute(key, value) {
    // Check for mutator: set{Key}Attribute
    const mutator = `set${key.charAt(0).toUpperCase()}${key.slice(1).replace(/_([a-z])/g, (_, c) => c.toUpperCase())}Attribute`;
    if (typeof this[mutator] === 'function') {
      this[mutator](value);
      return this;
    }
    this.attributes[key] = this.castAttribute(key, value);
    return this;
  }

  /**
   * Get an attribute (runs accessor if defined)
   * @param {string} key
   * @returns {any}
   */
  getAttribute(key) {
    if (this.relations[key]) {
      return this.relations[key];
    }
    // Check for accessor: get{Key}Attribute
    const accessor = `get${key.charAt(0).toUpperCase()}${key.slice(1).replace(/_([a-z])/g, (_, c) => c.toUpperCase())}Attribute`;
    if (typeof this[accessor] === 'function') {
      return this[accessor](this.attributes[key]);
    }
    return this.castAttribute(key, this.attributes[key]);
  }

  /**
   * Cast an attribute to the proper type
   * @param {string} key
   * @param {any} value
   * @returns {any}
   */
  castAttribute(key, value) {
    const cast = this.constructor.casts[key];
    if (!cast || value === null || value === undefined) return value;

    switch (cast) {
    case 'int':
    case 'integer':
      return parseInt(value, 10);
    case 'float':
    case 'double':
      return parseFloat(value);
    case 'string':
      return String(value);
    case 'bool':
    case 'boolean':
      if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (['false', '0', 'no', 'off', ''].includes(normalized)) return false;
        if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
      }
      if (typeof value === 'number') return value !== 0;
      return Boolean(value);
    case 'array':
    case 'json':
      return typeof value === 'string' ? JSON.parse(value) : value;
    case 'date':
      return value instanceof Date ? value : new Date(value);
    default:
      return value;
    }
  }

  /**
   * Save the model
   * @returns {Promise<this>}
   */
  async save() {
    // Fire saving event
    const shouldContinue = await this.constructor.fireEvent('saving', this);
    if (!shouldContinue) return this;

    const rules = this.constructor.rules;
    if (this.constructor.validateOnSave && rules && Object.keys(rules).length > 0) {
      await this.validateOrFailAsync();
    }

    let result;
    if (this.exists) {
      result = await this.performUpdate();
    } else {
      result = await this.performInsert();
    }

    // Fire saved event
    await this.constructor.fireEvent('saved', this);

    return result;
  }

  /**
   * Perform an insert operation
   * @returns {Promise<this>}
   */
  async performInsert() {
    // Fire creating event
    const shouldContinue = await this.constructor.fireEvent('creating', this);
    if (!shouldContinue) return this;

    if (this.constructor.timestamps) {
      const now = new Date();
      this.setAttribute('created_at', now);
      this.setAttribute('updated_at', now);
    }

    const data = this.attributes;
    const result = await this.constructor.connection.insert(this.constructor.table, data);

    this.setAttribute(this.constructor.primaryKey, result.insertId);
    this.exists = true;
    this._changes = { ...this.attributes };
    this.original = { ...this.attributes };

    await this.touchParents();

    // Fire created event
    await this.constructor.fireEvent('created', this);

    return this;
  }

  /**
   * Perform an update operation
   * @returns {Promise<this>}
   */
  async performUpdate() {
    // Fire updating event
    const shouldContinue = await this.constructor.fireEvent('updating', this);
    if (!shouldContinue) return this;

    if (this.constructor.timestamps) {
      this.setAttribute('updated_at', new Date());
    }

    const dirty = this.getDirty();
    if (Object.keys(dirty).length === 0) {
      return this;
    }

    await this.constructor.connection.update(
      this.constructor.table,
      dirty,
      { wheres: [{ type: 'basic', column: this.constructor.primaryKey, operator: '=', value: this.getAttribute(this.constructor.primaryKey) }] }
    );

    this._changes = { ...dirty };
    this.original = { ...this.attributes };

    await this.touchParents();

    // Fire updated event
    await this.constructor.fireEvent('updated', this);

    return this;
  }

  /**
   * Touch parent models for belongsTo relations with touches enabled
   * @returns {Promise<void>}
   */
  async touchParents() {
    for (const relation of this.touches) {
      if (relation.touchesParent) {
        const foreignKeyValue = this.getAttribute(relation.foreignKey);
        if (foreignKeyValue) {
          await this.constructor.connection.update(
            relation.related.table,
            { updated_at: new Date() },
            { wheres: [{ type: 'basic', column: relation.ownerKey, operator: '=', value: foreignKeyValue }] }
          );
        }
      }
    }
  }

  /**
   * Delete the model (soft delete if enabled)
   * @returns {Promise<boolean>}
   */
  async destroy() {
    if (!this.exists) {
      return false;
    }

    // Fire deleting event
    const shouldContinue = await this.constructor.fireEvent('deleting', this);
    if (!shouldContinue) return false;

    // Soft delete if enabled
    if (this.constructor.softDeletes) {
      this.setAttribute(this.constructor.DELETED_AT, new Date());
      await this.constructor.connection.update(
        this.constructor.table,
        { [this.constructor.DELETED_AT]: new Date() },
        { wheres: [{ type: 'basic', column: this.constructor.primaryKey, operator: '=', value: this.getAttribute(this.constructor.primaryKey) }] }
      );
    } else {
      await this.constructor.connection.delete(
        this.constructor.table,
        { wheres: [{ type: 'basic', column: this.constructor.primaryKey, operator: '=', value: this.getAttribute(this.constructor.primaryKey) }] }
      );
      this.exists = false;
    }

    // Fire deleted event
    await this.constructor.fireEvent('deleted', this);

    return true;
  }

  /**
   * Get the attributes that have been changed
   * @returns {Object}
   */
  getDirty() {
    const dirty = {};
    for (const [key, value] of Object.entries(this.attributes)) {
      if (!isDeepStrictEqual(value, this.original[key])) {
        dirty[key] = value;
      }
    }
    return dirty;
  }

  /**
   * Check if the model has been modified
   * @returns {boolean}
   */
  isDirty() {
    return Object.keys(this.getDirty()).length > 0;
  }

  /**
   * Convert the model to JSON
   * @returns {Object}
   */
  toJSON() {
    let json = { ...this.attributes };

    // Instance-level visible: keep only these keys
    if (this._instanceVisible && this._instanceVisible.length > 0) {
      const visible = new Set(this._instanceVisible);
      for (const key of Object.keys(json)) {
        if (!visible.has(key)) delete json[key];
      }
    } else if (!this._showHidden) {
      // Hide specified attributes unless _showHidden is true
      // If _instanceHidden was explicitly set (via makeVisible/makeHidden), use it as-is
      const hidden = this._instanceHidden !== null
        ? new Set(this._instanceHidden)
        : new Set(this.constructor.hidden);
      hidden.forEach(key => {
        delete json[key];
      });
    }

    // Appends: include computed attributes via accessors
    const appends = this.constructor.appends || [];
    for (const attr of appends) {
      json[attr] = this.getAttribute(attr);
    }

    // Add relations
    Object.assign(json, this.relations);

    return json;
  }

  /**
   * Load one or multiple relations on this model instance.
   * Supports dot-notation for nested relations (e.g., 'posts.comments').
   * @param {...string|Array<string>} relations
   * @returns {Promise<this>}
   */
  async load(...relations) {
    const list = relations.length === 1 && Array.isArray(relations[0])
      ? relations[0]
      : relations;

    for (const rel of list) {
      if (typeof rel !== 'string' || !rel) continue;
      await this._loadRelationPath(rel);
    }
    return this;
  }

  /**
   * Internal: load a relation path with optional nesting (a.b.c)
   * @param {string} path
   * @private
   */
  async _loadRelationPath(path) {
    const segments = path.split('.');
    const head = segments[0];
    const tail = segments.slice(1).join('.');

    // Prevent prototype pollution and calling built-in methods
    const builtIns = ['constructor', 'load', 'save', 'delete', 'update', 'query', 'with', 'withCount', 'hasOne', 'hasMany', 'belongsTo', 'belongsToMany', 'morphTo', 'morphOne', 'morphMany', 'hasOneThrough', 'hasManyThrough'];
    if (builtIns.includes(head) || head.startsWith('__')) return;

    const relationFn = this[head];
    if (typeof relationFn !== 'function') return;

    const relation = relationFn.call(this);
    if (!relation || typeof relation.get !== 'function') return;

    const value = await relation.get();
    this.relations[head] = value;

    if (tail) {
      if (Array.isArray(value)) {
        await Promise.all(
          value.map(v => (v && typeof v.load === 'function') ? v.load(tail) : null)
        );
      } else if (value && typeof value.load === 'function') {
        await value.load(tail);
      }
    }
  }

  // ==================== Model Instance Utilities ====================

  /**
   * Reload a fresh model instance from the database
   * @param {...string} relations - Relations to eager load
   * @returns {Promise<Model|null>}
   */
  async fresh(...relations) {
    if (!this.exists) return null;
    const pk = this.getAttribute(this.constructor.primaryKey);
    if (pk == null) return null;

    let query = this.constructor.query().where(this.constructor.primaryKey, pk);
    if (relations.length > 0) {
      query = query.with(...relations);
    }
    return query.first();
  }

  /**
   * Reload the model attributes from the database (mutates this instance)
   * @returns {Promise<this>}
   */
  async refresh() {
    if (!this.exists) return this;
    const pk = this.getAttribute(this.constructor.primaryKey);
    if (pk == null) return this;

    const freshModel = await this.constructor.query()
      .where(this.constructor.primaryKey, pk)
      .first();

    if (freshModel) {
      this.attributes = { ...freshModel.attributes };
      this.original = { ...freshModel.attributes };
      this.relations = {};
    }
    return this;
  }

  /**
   * Clone the model into a new, non-existing instance (without primary key)
   * @param {...string} except - Additional attributes to exclude
   * @returns {Model}
   */
  replicate(...except) {
    const excluded = new Set([this.constructor.primaryKey, ...except]);
    const attrs = {};
    for (const [key, value] of Object.entries(this.attributes)) {
      if (!excluded.has(key)) {
        attrs[key] = value;
      }
    }
    const instance = new this.constructor();
    instance.attributes = attrs;
    return instance;
  }

  /**
   * Determine if two models have the same ID and belong to the same table
   * @param {Model|null} model
   * @returns {boolean}
   */
  is(model) {
    if (!model) return false;
    return this.constructor.table === model.constructor.table &&
      this.constructor.primaryKey === model.constructor.primaryKey &&
      this.getAttribute(this.constructor.primaryKey) === model.getAttribute(model.constructor.primaryKey) &&
      this.getAttribute(this.constructor.primaryKey) != null;
  }

  /**
   * Determine if two models are not the same
   * @param {Model|null} model
   * @returns {boolean}
   */
  isNot(model) {
    return !this.is(model);
  }

  /**
   * Get a subset of the model's attributes as a plain object
   * @param {...string|Array<string>} keys
   * @returns {Object}
   */
  only(...keys) {
    const flatKeys = keys.flat();
    const result = {};
    for (const key of flatKeys) {
      result[key] = this.getAttribute(key);
    }
    return result;
  }

  /**
   * Get all attributes except the specified keys as a plain object
   * @param {...string|Array<string>} keys
   * @returns {Object}
   */
  except(...keys) {
    const excluded = new Set(keys.flat());
    const result = {};
    for (const [key, value] of Object.entries(this.attributes)) {
      if (!excluded.has(key)) {
        result[key] = value;
      }
    }
    return result;
  }

  /**
   * Make given attributes visible on this instance (overrides static hidden)
   * @param {...string|Array<string>} attrs
   * @returns {this}
   */
  makeVisible(...attrs) {
    const flat = attrs.flat();
    // Initialize from static hidden if not yet overridden
    if (!this._instanceHidden) {
      this._instanceHidden = [...this.constructor.hidden];
    }
    this._instanceHidden = this._instanceHidden.filter(k => !flat.includes(k));
    return this;
  }

  /**
   * Make given attributes hidden on this instance
   * @param {...string|Array<string>} attrs
   * @returns {this}
   */
  makeHidden(...attrs) {
    const flat = attrs.flat();
    if (!this._instanceHidden) {
      this._instanceHidden = [...this.constructor.hidden];
    }
    for (const k of flat) {
      if (!this._instanceHidden.includes(k)) {
        this._instanceHidden.push(k);
      }
    }
    return this;
  }

  /**
   * Determine if the model or a given attribute was changed after the last save
   * @param {string} [attr]
   * @returns {boolean}
   */
  wasChanged(attr) {
    if (attr) {
      return attr in this._changes;
    }
    return Object.keys(this._changes).length > 0;
  }

  /**
   * Get the attributes that were changed on the last save
   * @returns {Object}
   */
  getChanges() {
    return { ...this._changes };
  }

  // ==================== Relationships ====================

  /**
   * Define a one-to-one relationship
   * @param {typeof Model} related
   * @param {string} foreignKey
   * @param {string} localKey
   * @returns {HasOneRelation}
   */
  hasOne(related, foreignKey, localKey) {
    const HasOneRelation = require('./Relations/HasOneRelation');
    localKey = localKey || this.constructor.primaryKey;
    const pluralize = require('pluralize');
    foreignKey = foreignKey || `${pluralize.singular(this.constructor.table)}_id`;

    return new HasOneRelation(this, related, foreignKey, localKey);
  }

  /**
   * Define a one-to-many relationship
   * @param {typeof Model} related
   * @param {string} foreignKey
   * @param {string} localKey
   * @returns {HasManyRelation}
   */
  hasMany(related, foreignKey, localKey) {
    const HasManyRelation = require('./Relations/HasManyRelation');
    localKey = localKey || this.constructor.primaryKey;
    const pluralize = require('pluralize');
    foreignKey = foreignKey || `${pluralize.singular(this.constructor.table)}_id`;

    return new HasManyRelation(this, related, foreignKey, localKey);
  }

  /**
   * Define an inverse one-to-one or many relationship
   * @param {typeof Model} related
   * @param {string} foreignKey
   * @param {string} ownerKey
   * @returns {BelongsToRelation}
   */
  belongsTo(related, foreignKey, ownerKey) {
    const BelongsToRelation = require('./Relations/BelongsToRelation');
    ownerKey = ownerKey || related.primaryKey;
    const pluralize = require('pluralize');
    foreignKey = foreignKey || `${pluralize.singular(related.table)}_id`;

    return new BelongsToRelation(this, related, foreignKey, ownerKey);
  }

  /**
   * Define a many-to-many relationship
   * @param {typeof Model} related
   * @param {string} pivot
   * @param {string} foreignPivotKey
   * @param {string} relatedPivotKey
   * @param {string} parentKey
   * @param {string} relatedKey
   * @returns {BelongsToManyRelation}
   */
  belongsToMany(related, pivot, foreignPivotKey, relatedPivotKey, parentKey, relatedKey) {
    const BelongsToManyRelation = require('./Relations/BelongsToManyRelation');
    return new BelongsToManyRelation(
      this, related, pivot, foreignPivotKey, relatedPivotKey, parentKey, relatedKey
    );
  }

  /**
   * Define a has-many-through relationship
   * @param {typeof Model} relatedFinal
   * @param {typeof Model} through
   * @param {string} [foreignKeyOnThrough]
   * @param {string} [throughKeyOnFinal]
   * @param {string} [localKey]
   * @param {string} [throughLocalKey]
   * @returns {HasManyThroughRelation}
   */
  hasManyThrough(relatedFinal, through, foreignKeyOnThrough, throughKeyOnFinal, localKey, throughLocalKey) {
    const HasManyThroughRelation = require('./Relations/HasManyThroughRelation');
    return new HasManyThroughRelation(
      this, relatedFinal, through, foreignKeyOnThrough, throughKeyOnFinal, localKey, throughLocalKey
    );
  }

  /**
   * Define a has-one-through relationship
   * @param {typeof Model} relatedFinal
   * @param {typeof Model} through
   * @param {string} [foreignKeyOnThrough]
   * @param {string} [throughKeyOnFinal]
   * @param {string} [localKey]
   * @param {string} [throughLocalKey]
   * @returns {HasOneThroughRelation}
   */
  hasOneThrough(relatedFinal, through, foreignKeyOnThrough, throughKeyOnFinal, localKey, throughLocalKey) {
    const HasOneThroughRelation = require('./Relations/HasOneThroughRelation');
    return new HasOneThroughRelation(
      this, relatedFinal, through, foreignKeyOnThrough, throughKeyOnFinal, localKey, throughLocalKey
    );
  }

  /**
   * Define a polymorphic inverse relationship
   * @param {string} name
   * @param {string} [typeColumn]
   * @param {string} [idColumn]
   * @returns {MorphToRelation}
   */
  morphTo(name, typeColumn, idColumn) {
    const MorphToRelation = require('./Relations/MorphToRelation');
    return new MorphToRelation(this, name, typeColumn, idColumn);
  }

  /**
   * Define a polymorphic one-to-one relationship
   * @param {typeof Model} related
   * @param {string} morphType
   * @param {string} [foreignKey]
   * @param {string} [localKey]
   * @returns {MorphOneRelation}
   */
  morphOne(related, morphType, foreignKey, localKey) {
    const MorphOneRelation = require('./Relations/MorphOneRelation');
    localKey = localKey || this.constructor.primaryKey;
    foreignKey = foreignKey || `${morphType}_id`;

    return new MorphOneRelation(this, related, morphType, foreignKey, localKey);
  }

  /**
   * Define a polymorphic one-to-many relationship
   * @param {typeof Model} related
   * @param {string} morphType
   * @param {string} [foreignKey]
   * @param {string} [localKey]
   * @returns {MorphManyRelation}
   */
  morphMany(related, morphType, foreignKey, localKey) {
    const MorphManyRelation = require('./Relations/MorphManyRelation');
    localKey = localKey || this.constructor.primaryKey;
    foreignKey = foreignKey || `${morphType}_id`;

    return new MorphManyRelation(this, related, morphType, foreignKey, localKey);
  }
}

module.exports = Model;

/**
 * Guard for table names interpolated into introspection queries
 * (PRAGMA, DESCRIBE, information_schema) where binding is not possible.
 */
function assertSafeIdentifier(name) {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe table name: ${String(name)}`);
  }
  return name;
}

module.exports = { assertSafeIdentifier };

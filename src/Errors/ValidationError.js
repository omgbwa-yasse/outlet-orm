class ValidationError extends Error {
  constructor(errors, failures = {}) {
    super('Validation failed');
    this.name = 'ValidationError';
    this.errors = errors;
    this.failures = failures;
  }
}

module.exports = ValidationError;

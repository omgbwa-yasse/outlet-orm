/**
 * Open the project's database connection for CLI commands: database/config.js
 * when present, otherwise the DB_* / DATABASE_URL environment variables.
 */
const fs = require('fs');
const path = require('path');

function loadConnection() {
  const { DatabaseConnection } = require('../src');
  let config;
  const configPath = path.join(process.cwd(), 'database', 'config.js');
  if (fs.existsSync(configPath)) {
    const loaded = require(configPath);
    config = loaded.connections ? loaded.connections[loaded.default || Object.keys(loaded.connections)[0]] : loaded;
  } else {
    try { require('dotenv').config(); } catch { /* optional */ }
  }
  return new DatabaseConnection(config);
}

module.exports = { loadConnection };

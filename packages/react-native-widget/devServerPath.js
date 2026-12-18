const DEFAULT_BASE_PATH = '/__rnw';

function devServerPath(path) {
  return (path || DEFAULT_BASE_PATH).replace(/\/+$/, '');
}

module.exports = { DEFAULT_BASE_PATH, devServerPath };

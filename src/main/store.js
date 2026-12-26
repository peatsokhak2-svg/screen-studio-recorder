const fs = require('node:fs');
const path = require('node:path');
const { normalizeSettings } = require('../shared/utils');

class SettingsStore {
  /**
   * @param {string} configDir - Directory for settings.json (e.g. app.getPath('userData'))
   * @param {string} defaultOutputDir - Default folder for saved video recordings
   */
  constructor(configDir, defaultOutputDir) {
    this.filePath = path.join(configDir, 'settings.json');
    this.defaultOutputDir = defaultOutputDir;
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const normalized = normalizeSettings(raw);
        if (!normalized.outputDir) {
          normalized.outputDir = this.defaultOutputDir;
        }
        return normalized;
      }
    } catch {
      // Fall back to defaults if file is corrupted
    }
    const defaults = normalizeSettings({});
    defaults.outputDir = this.defaultOutputDir;
    return defaults;
  }

  getAll() {
    return { ...this.data };
  }

  update(patch) {
    const merged = normalizeSettings({ ...this.data, ...(patch || {}) });
    if (!merged.outputDir) {
      merged.outputDir = this.defaultOutputDir;
    }
    this.data = merged;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
    return this.getAll();
  }
}

module.exports = { SettingsStore };

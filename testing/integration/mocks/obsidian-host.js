const YAML = require("yaml");
const base = require("../../../src/tests/mocks/obsidian.js");

class IntegrationApp extends base.App {
  constructor() {
    super();
    this.metadataCache.on = jest.fn(() => ({ unload: jest.fn() }));
    this.workspace.iterateAllLeaves = jest.fn();
    this.workspace.requestSaveLayout = jest.fn();
  }
}

class IntegrationItemView extends base.ItemView {
  getState() {
    return {};
  }

  async setState() {}
}

class IntegrationPlugin extends base.Plugin {
  constructor(app, manifest) {
    super(app, manifest);
    this._data = null;
  }

  async loadData() {
    return this._data;
  }

  async saveData(data) {
    this._data = data;
  }

  async onExternalSettingsChange() {}
}

module.exports = {
  ...base,
  apiVersion: "1.7.2",
  App: IntegrationApp,
  ItemView: IntegrationItemView,
  Plugin: IntegrationPlugin,
  parseYaml: (text) => YAML.parse(text),
  stringifyYaml: (value) => YAML.stringify(value),
};

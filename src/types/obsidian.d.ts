declare module "obsidian" {
  interface Vault {
    getConfig(key: string): unknown;
  }
}

export {};

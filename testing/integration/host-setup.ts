function removeNodeModuleLoader(): void {
  if (typeof window !== "undefined") delete (window as Window & { require?: unknown }).require;
}

removeNodeModuleLoader();
beforeEach(removeNodeModuleLoader);

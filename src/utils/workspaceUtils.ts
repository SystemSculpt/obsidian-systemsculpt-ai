import { App, normalizePath, WorkspaceLeaf, TFile } from 'obsidian';

/**
 * Find an existing leaf for a file path across all windows and tabs.
 * This function iterates through all leaves and prioritizes returning a markdown view
 * if multiple leaves match the same file path (e.g., markdown view and outline view).
 *
 * @param app The application instance.
 * @param path The normalized path of the file to find.
 * @returns The WorkspaceLeaf if found, otherwise null.
 * @internal Unit-tested directly.
 */
export function findLeafByPath(app: App, path: string): WorkspaceLeaf | null {
  const matchingLeaves: WorkspaceLeaf[] = [];

  app.workspace.iterateAllLeaves((leaf) => {
    const view = leaf.view as { file?: TFile };
    const state = leaf.getViewState();

    const pathFromView = view.file ? normalizePath(view.file.path) : null;
    const pathFromState = (state.state && typeof state.state.file === 'string') ? normalizePath(state.state.file) : null;
    const leafPath = pathFromView || pathFromState;
    
    if (leafPath && leafPath === path) {
      matchingLeaves.push(leaf);
    }
  });

  if (matchingLeaves.length === 0) {
    return null;
  }

  const markdownLeaf = matchingLeaves.find(leaf => leaf.getViewState().type === 'markdown');
  
  if (markdownLeaf) {
    return markdownLeaf;
  }
  
  return matchingLeaves[0];
}

export async function openFileInMainWorkspace(
  app: App,
  filePath: string
): Promise<{
  leaf: WorkspaceLeaf | null;
  action: 'switched_in_pane' | 'focused_other_pane' | 'created_new' | 'error';
}> {
  const normalizedPath = normalizePath(filePath);
  const file = app.vault.getAbstractFileByPath(normalizedPath);
  const currentLeaf = app.workspace.getMostRecentLeaf();

  if (!file) {
    return { leaf: null, action: 'error' };
  }

  if (!(file instanceof TFile)) {
    return { leaf: null, action: 'error' };
  }

  const existingFileLeaf = findLeafByPath(app, normalizedPath);

  if (existingFileLeaf && currentLeaf && existingFileLeaf.parent === currentLeaf.parent) {
    app.workspace.setActiveLeaf(existingFileLeaf, { focus: true });
    return { leaf: existingFileLeaf, action: 'switched_in_pane' };
  }

  if (existingFileLeaf) {
    app.workspace.setActiveLeaf(existingFileLeaf, { focus: false });
    return { leaf: existingFileLeaf, action: 'focused_other_pane' };
  }
  
  else {
    let targetLeaf: WorkspaceLeaf | null = null;

    let suitablePane: WorkspaceLeaf | null = null;
    app.workspace.iterateAllLeaves(leaf => {
      if (leaf.getRoot() === app.workspace.rootSplit && leaf !== currentLeaf) {
        if (!suitablePane) suitablePane = leaf;
      }
    });

    if (suitablePane) {
      app.workspace.setActiveLeaf(suitablePane, { focus: false });
      targetLeaf = app.workspace.getLeaf('tab');
    } else if (currentLeaf && currentLeaf.getRoot() === app.workspace.rootSplit) {
      targetLeaf = app.workspace.createLeafBySplit(currentLeaf, 'vertical', true);
    } else {
      targetLeaf = app.workspace.getLeaf(true);
    }

    if (targetLeaf) {
      await targetLeaf.openFile(file);
      return { leaf: targetLeaf, action: 'created_new' };
    }
  }

  return { leaf: null, action: 'error' };
}

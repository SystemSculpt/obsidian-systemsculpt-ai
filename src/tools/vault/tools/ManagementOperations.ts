import { App, TFile, TFolder, normalizePath } from "obsidian";
import SystemSculptPlugin from "../../../main";
import { 
  ManageWorkspaceParams, 
  ManageContextParams, 
  WorkspaceManagementResult,
  ContextManagementResult
} from "../types";
import { FILESYSTEM_LIMITS } from "../constants";
import { getFilesFromFolder, normalizeVaultPath } from "../utils";
import { openFileInMainWorkspace } from '../../../utils/workspaceUtils';
import { resolveFolderNotePath } from "../folderNotes";
import type { FirstPartyToolChatTarget } from "../../types";
import { searchVaultExclusions } from "../../../services/search/VaultExclusions";

export class ManagementOperations {
  constructor(
    private app: App,
    private plugin: SystemSculptPlugin,
    private readonly defaultChatView?: FirstPartyToolChatTarget,
  ) {}

  async manageWorkspace(params: ManageWorkspaceParams): Promise<WorkspaceManagementResult> {
    const { files } = params;
    const opened: string[] = [];
    const errors: string[] = [];
    const currentLeaf = this.app.workspace.getMostRecentLeaf();
    let shouldRestoreFocus = true;

    for (const file of files) {
      const filePath = normalizePath(normalizeVaultPath(file.path));
      const { leaf, action } = await openFileInMainWorkspace(this.app, filePath);

      if (leaf) {
        opened.push(filePath);
        if (action === 'switched_in_pane') {
          shouldRestoreFocus = false;
        }
      } else {
        errors.push(`Failed to open file: ${filePath}`);
      }
    }
    
    if (currentLeaf && shouldRestoreFocus) {
        this.app.workspace.setActiveLeaf(currentLeaf, { focus: true });
    }

    return { opened, errors };
  }

  async manageContext(
    params: ManageContextParams,
    originatingChatView: FirstPartyToolChatTarget | undefined = this.defaultChatView,
    signal?: AbortSignal,
  ): Promise<ContextManagementResult> {
    const { action, paths } = params;
    
    if (!Array.isArray(paths) || paths.length === 0) {
      throw new Error("The 'paths' parameter must be a non-empty array of file or directory paths");
    }

    if (paths.length > 10) {
      throw new Error("Maximum 10 paths allowed per request to prevent context overflow");
    }

    const MAX_FILES_PER_REQUEST = FILESYSTEM_LIMITS.MAX_FILES_PER_REQUEST;
    const results: ContextManagementResult["results"] = [];
    let totalFilesProcessed = 0;
    
    const currentChatView = originatingChatView;
    if (!currentChatView) {
      throw new Error("No originating chat view found. This tool can only be used from within a chat conversation.");
    }

    if (action === "add") {
      let filesInCurrentRequest = 0;
      const exclusions = searchVaultExclusions(this.plugin);
      const pinnedBefore = new Set(currentChatView.contextManager.getPinnedFiles());
      
      for (const path of paths) {
        if (signal?.aborted) break;
        try {
          const normalized = normalizePath(normalizeVaultPath(path));
          let abstractFile = this.app.vault.getAbstractFileByPath(normalized);
          if (!abstractFile) {
            const folderNotePath = resolveFolderNotePath(this.app, normalized);
            if (folderNotePath) {
              abstractFile = this.app.vault.getAbstractFileByPath(folderNotePath);
            }
          }

          if (!abstractFile) {
            results.push({ path, success: false, reason: "File or directory not found" });
            continue;
          }

          if (abstractFile instanceof TFolder) {
            if (exclusions.isFolderExcluded(abstractFile.path)) {
              results.push({ path, success: false, notice: "This folder is excluded by the exclusion settings, so none of its files were pinned." });
              continue;
            }
            const allFolderFiles = getFilesFromFolder(abstractFile);
            const folderFiles = allFolderFiles.filter((file) => !exclusions.isExcluded(file.path));
            if (folderFiles.length === 0) {
              results.push({ path, success: false, notice: allFolderFiles.length === 0
                ? "This folder is empty, so no files were pinned."
                : "All files in this folder are excluded by the exclusion settings, so none were pinned." });
              continue;
            }
            
            if (folderFiles.length > MAX_FILES_PER_REQUEST) {
              results.push({ 
                path, 
                success: false, 
                reason: `Directory contains ${folderFiles.length} files, which exceeds the limit of ${MAX_FILES_PER_REQUEST} files per request. Please specify individual files instead.` 
              });
              continue;
            }

            if (filesInCurrentRequest + folderFiles.length > MAX_FILES_PER_REQUEST) {
              const remainingSlots = MAX_FILES_PER_REQUEST - filesInCurrentRequest;
              results.push({ 
                path, 
                success: false, 
                reason: `Cannot add ${folderFiles.length} files from directory. Only ${remainingSlots} slots remaining in this request.` 
              });
              continue;
            }

            const { DocumentContextManager } = await import("../../../services/DocumentContextManager");
            if (signal?.aborted) break;
            const documentContextManager = DocumentContextManager.getInstance(this.app, this.plugin);
            
            const addedCount = await documentContextManager.pinVaultFiles(
              folderFiles, 
              currentChatView.contextManager, 
              {
                showNotices: false,
                saveChanges: false,
                maxFiles: 100,
                signal,
              }
            );

            const excluded = allFolderFiles.length - folderFiles.length;
            const exclusionNotice = excluded === 0 ? {} : { notice: excluded === 1
              ? "1 file in this folder is excluded by the exclusion settings and was not pinned. Name a file by its path to pin it anyway."
              : `${excluded} files in this folder are excluded by the exclusion settings and were not pinned. Name a file by its path to pin it anyway.` };
            if (addedCount > 0) {
              results.push({ path, success: true, ...exclusionNotice });
              filesInCurrentRequest += addedCount;
              totalFilesProcessed += addedCount;
            } else {
              results.push({ path, success: false, reason: "No files were pinned from directory", ...exclusionNotice });
            }

          } else if (abstractFile instanceof TFile) {
            if (filesInCurrentRequest >= MAX_FILES_PER_REQUEST) {
              results.push({ 
                path, 
                success: false, 
                reason: "Reached maximum of 10 files per request" 
              });
              continue;
            }

            const { DocumentContextManager } = await import("../../../services/DocumentContextManager");
            if (signal?.aborted) break;
            const documentContextManager = DocumentContextManager.getInstance(this.app, this.plugin);
            
            const success = await documentContextManager.pinVaultFile(
              abstractFile, 
              currentChatView.contextManager, 
              {
                showNotices: false,
                saveChanges: false,
                signal,
              }
            );

            if (success) {
              results.push(exclusions.isExcluded(abstractFile.path)
                ? { path, success: true, notice: "Pinned because it was named explicitly; this file is hidden from search by the exclusion settings." }
                : { path, success: true });
              filesInCurrentRequest++;
              totalFilesProcessed++;
            } else {
              results.push({ path, success: false, reason: "Could not pin file. It may already be pinned." });
            }
          }

        } catch (error) {
          results.push({ 
            path, 
            success: false, 
            reason: (error instanceof Error ? error.message : typeof error === "string" ? error : "") || "Unknown error occurred"
          });
        }
      }

      const pinnedNow = currentChatView.contextManager.getPinnedFiles();
      if (totalFilesProcessed > 0 || [...pinnedNow].some((link) => !pinnedBefore.has(link))) {
        await currentChatView.contextManager.triggerContextChange();
      }

    } else if (action === "remove") {
      for (const path of paths) {
        if (signal?.aborted) break;
        try {
          const normalized = normalizePath(normalizeVaultPath(path));
          const wikiLink = `[[${normalized}]]`;
          const hasFile = currentChatView.contextManager.hasPinnedFile(wikiLink)
            || currentChatView.contextManager.hasPinnedFile(normalized);

          if (hasFile) {
            const removed = await currentChatView.contextManager.unpinFile(normalized);
            if (removed) {
              results.push({ path, success: true });
              totalFilesProcessed++;
            } else {
              results.push({ 
                path, 
                success: false, 
                reason: "Could not unpin file"
              });
            }
          } else {
            results.push({ 
              path, 
              success: false, 
              reason: "File is not pinned"
            });
          }
        } catch (error) {
          results.push({ 
            path, 
            success: false, 
            reason: (error instanceof Error ? error.message : typeof error === "string" ? error : "") || "Unknown error occurred"
          });
        }
      }
    } else {
      throw new Error("Invalid action. Must be 'add' or 'remove'");
    }

    const successCount = results.filter(r => r.success).length;
    const failureCount = results.filter(r => !r.success).length;
    
    const actionLabel = action === "add" ? "Pinned" : "Unpinned";
    let summary = `${actionLabel} ${totalFilesProcessed} file${totalFilesProcessed === 1 ? "" : "s"}. `;
    summary += `${successCount} path${successCount === 1 ? "" : "s"} succeeded, ${failureCount} failed.`;
    
    if (action === 'add' && totalFilesProcessed > 0) {
      const currentCount = currentChatView.contextManager.getPinnedFiles().size;
      summary += ` ${currentCount} file${currentCount === 1 ? " is" : "s are"} pinned for every message.`;
    }

    return {
      action,
      processed: totalFilesProcessed,
      results,
      summary
    };
  }

}

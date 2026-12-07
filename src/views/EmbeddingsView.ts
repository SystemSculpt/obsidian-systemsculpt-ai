import { ItemView, WorkspaceLeaf, TFile, Notice } from 'obsidian';
import type SystemSculptPlugin from '../main';
import { EMBEDDINGS_VIEW_TYPE } from "../core/plugin/viewTypes";
import { CHAT_VIEW_TYPE } from "../core/plugin/viewTypes";
import { SearchResult } from '../services/embeddings/types';
import type { AgentChatView } from './chatview/AgentChatView';
import { EmbeddingsPendingFilesModal } from '../modals/EmbeddingsPendingFilesModal';
import { UpgradePlanModal } from '../modals/UpgradePlanModal';
import { SimilarNotesPresentation } from './SimilarNotesPresentation';
import { buildChatSemanticQuery, buildNoteSemanticQuery } from '../services/embeddings/SemanticQuery';
import {
  CHAT_TRANSCRIPT_COMMITTED_EVENT,
  type ChatTranscriptCommittedEvent,
} from './chatview/ChatTranscriptEvents';
import {
  SimilaritySearchRunCoordinator,
  chatSimilaritySource,
  fileSimilaritySource,
  type SimilaritySearchRun,
} from './SimilaritySearchRunCoordinator';
import { readEmbeddingErrorMessage } from '../services/embeddings/EmbeddingErrorMessage';
import { ManagedEmbeddingsError } from '../services/embeddings/gateway/ManagedEmbeddingsIndexAdapter';
import type { SemanticIndexSnapshot } from '../services/embeddings/SemanticIndexLifecycle';
import { getSurfaceOwnerWindow } from '../core/ui/surface/SurfaceDomContext';
import {
  FILE_CONTEXT_STATE_CHANGED_EVENT,
  type FileContextStateChangedEvent,
} from './chatview/FileContextManager';

export class EmbeddingsView extends ItemView {
  private plugin: SystemSculptPlugin;
  private presentation: SimilarNotesPresentation | null = null;
  private currentFile: TFile | null = null;
  private currentChatView: AgentChatView | null = null;
  private currentResults: SearchResult[] = [];
  private lastFileHash = '';
  private forceRefreshNextCheck = false;
  private isDragging = false;
  private unsubscribeIndexLifecycle: (() => void) | null = null;
  private lastIndexSnapshot: Readonly<SemanticIndexSnapshot> | null = null;
  private deletedSourcePath: string | null = null;
  private lastChatQueryHash: string | null = null;
  private readonly searchRuns: SimilaritySearchRunCoordinator;
  private readonly SEARCH_DELAY = 300;
  private readonly INDEX_SETTLED_REFRESH_DELAY = 2_000;
  
  constructor(leaf: WorkspaceLeaf, plugin: SystemSculptPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.searchRuns = new SimilaritySearchRunCoordinator({
      isVisible: () => this.isViewVisible(),
      getOwnerWindow: () => getSurfaceOwnerWindow(this.contentEl),
      execute: (run) => this.executeSimilaritySearch(run),
      onError: (error) => {
        const message = `Failed to find similar notes: ${this.errorMessage(error)}`;
        if (error instanceof ManagedEmbeddingsError) {
          this.showError(message, error.code);
        } else {
          this.showError(message);
        }
      },
      onCancel: () => this.presentation?.setRefreshing(false),
    });
  }

  private getActiveChatView(): AgentChatView | null {
    const activeLeaf = this.app.workspace.getMostRecentLeaf();
    const activeView = activeLeaf?.view as AgentChatView | undefined;
    if (activeView?.getViewType?.() !== CHAT_VIEW_TYPE) {
      return null;
    }
    return activeView;
  }
  
  getViewType(): string {
    return EMBEDDINGS_VIEW_TYPE;
  }
  
  getDisplayText(): string {
    return 'Similar notes';
  }
  
  getIcon(): string {
    return 'network';
  }
  
  async onOpen(): Promise<void> {
    this.searchRuns.open();
    this.contentEl = this.containerEl.children[1] as HTMLElement;
    this.contentEl.empty();
    this.contentEl.addClass('systemsculpt-embeddings-view');
    
    this.setupUI();
    this.bindIndexLifecycle();
    this.registerEvents();
    
    this.debouncedCheckActiveFile();
  }
  
  private setupUI(): void {
    if (this.presentation) {
      this.removeChild(this.presentation);
      this.presentation.unload();
    }
    this.contentEl.empty();
    this.presentation = new SimilarNotesPresentation(this.contentEl, {
      onRefresh: () => this.refreshCurrentContext(),
      onOpenCredits: () => this.openCredits(),
      onChoosePlan: () => {
        UpgradePlanModal.openOnce(this.plugin, { feature: "Similar Notes" });
      },
      onOpenSettings: () => this.plugin.openSettingsTab("knowledge"),
      onOpenPendingFiles: () => this.openPendingFilesModal(),
      onStartProcessing: () => this.startProcessing(),
      onOpenFile: (path) => this.openFile(path),
      onAddToContext: (path) => this.addResultToCurrentChat(path),
      onDragStateChange: (dragging) => {
        this.isDragging = dragging;
        if (!dragging) {
          this.debouncedCheckActiveFile();
        }
      },
      isInContext: (path) => this.isNoteInContext(path),
    });
    this.addChild(this.presentation);
    this.showEmptyState();
  }
  
  private registerEvents(): void {
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (leaf) => {
        if (leaf?.view?.getViewType?.() === EMBEDDINGS_VIEW_TYPE) {
          this.forceRefreshNextCheck = true;
        }
        if (leaf?.view?.getViewType?.() === EMBEDDINGS_VIEW_TYPE && this.searchRuns.hasPending()) {
          this.searchRuns.reconcileVisibility();
        } else {
          this.debouncedCheckActiveFile();
        }
      })
    );
    
    this.registerEvent(
      this.app.workspace.on('file-open', (file) => {
        if (file instanceof TFile && file.path === this.deletedSourcePath) {
          this.deletedSourcePath = null;
        }
        this.forceRefreshNextCheck = true;
        this.debouncedCheckActiveFile();
      })
    );

    this.registerEvent(
      this.app.workspace.on("systemsculpt:settings-updated", (_oldSettings, _newSettings, changedKeys) => {
        if (!changedKeys.some(key => ["embeddingsEnabled", "embeddingsExclusions", "chatsDirectory", "savedChatsDirectory"].includes(key))) return;
        this.bindIndexLifecycle();
        this.forceRefreshNextCheck = true;
        this.debouncedCheckActiveFile();
      })
    );
    
    this.registerEvent(
      this.app.workspace.on('layout-change', () => {
        this.searchRuns.reconcileVisibility();
      })
    );
    

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath: string) => {
        if (this.isDragging) return;
        if (file !== this.currentFile && !this.touchesCurrentContext([oldPath, file?.path ?? ""])) return;
        this.forceRefreshNextCheck = true;
        this.debouncedCheckActiveFile();
      })
    );

    this.registerEvent(
      this.app.vault.on("delete", (file) => this.handleVaultDelete(file))
    );
    
    this.registerEvent(
      this.app.workspace.on('systemsculpt:chat-loaded', (chatId: string) => {
        if (this.currentChatView && this.currentChatView.chatId === chatId) {
          this.debouncedSearchCurrentChat();
        }
      })
    );
    
    this.registerEvent(
      this.app.workspace.on(CHAT_TRANSCRIPT_COMMITTED_EVENT, (event: ChatTranscriptCommittedEvent) => {
        if (this.currentChatView && this.currentChatView.chatId === event?.chatId) {
          this.debouncedSearchCurrentChat();
        }
      })
    );
    
    this.registerEvent(
      this.app.workspace.on(
        FILE_CONTEXT_STATE_CHANGED_EVENT,
        (event: FileContextStateChangedEvent) => {
          if (
            event?.kind === "context" &&
            event.manager === this.currentChatView?.contextManager &&
            this.currentResults.length > 0
          ) {
            this.updateContextIndicators();
          }
        },
      ),
    );
  }

  private bindIndexLifecycle(): void {
    this.unsubscribeIndexLifecycle?.();
    this.unsubscribeIndexLifecycle = null;
    this.lastIndexSnapshot = null;
    this.presentation?.clearIndexSnapshot();

    if (!this.plugin.settings.embeddingsEnabled) return;
    const manager = this.plugin.getOrCreateEmbeddingsManager();
    this.unsubscribeIndexLifecycle = manager.subscribeLifecycle((snapshot) => {
      this.presentation?.setIndexSnapshot(snapshot);

      const previous = this.lastIndexSnapshot;
      this.lastIndexSnapshot = snapshot;
      const generationChanged = Boolean(
        previous?.generation?.namespace
        && snapshot.generation?.namespace
        && previous.generation.namespace !== snapshot.generation.namespace,
      );
      const reconciliationSettled = previous?.phase === "reconciling"
        && snapshot.phase !== "reconciling";
      if (generationChanged) {
        this.forceRefreshNextCheck = true;
        this.debouncedCheckActiveFile();
      } else if (reconciliationSettled) {
        this.forceRefreshNextCheck = true;
        this.searchRuns.scheduleTask(() => this.checkActiveFile(), this.INDEX_SETTLED_REFRESH_DELAY);
      }
    });
  }
  
  private debouncedCheckActiveFile(): void {
    this.searchRuns.scheduleTask(() => this.checkActiveFile(), this.SEARCH_DELAY);
  }
  
  private debouncedSearchCurrentChat(): void {
    if (!this.currentChatView) return;
    if (this.hashContent(this.extractChatContent(this.currentChatView)) === this.lastChatQueryHash) return;
    this.searchRuns.schedule(chatSimilaritySource(this.currentChatView), this.SEARCH_DELAY * 2);
  }

  private touchesCurrentContext(paths: readonly string[]): boolean {
    return paths.some((path) => {
      if (!path) return false;
      const folder = `${path.replace(/\/$/, "")}/`;
      const matches = (candidate: string | undefined) => (
        Boolean(candidate) && (candidate === path || candidate!.startsWith(folder))
      );
      return matches(this.currentFile?.path) || this.currentResults.some((result) => matches(result.path));
    });
  }

  private handleVaultDelete(file: { path?: string }): void {
    if (this.isDragging) return;
    const deletedPath = typeof file?.path === "string" ? file.path : "";
    if (!deletedPath) return;

    if (deletedPath === this.currentFile?.path) {
      this.searchRuns.cancel();
      this.deletedSourcePath = deletedPath;
      this.lastFileHash = "";
      this.forceRefreshNextCheck = false;
      this.showEmptyState();
      return;
    }

    if (!this.touchesCurrentContext([deletedPath])) return;
    this.searchRuns.cancel();
    const folder = `${deletedPath.replace(/\/$/, "")}/`;
    const removed = (path: string) => path === deletedPath || path.startsWith(folder);
    if (this.currentResults.some((result) => removed(result.path))) {
      const filtered = this.currentResults.filter((result) => !removed(result.path));
      this.currentResults = filtered;
      if (this.currentFile) {
        void this.updateResults(filtered, this.currentFile).catch(() => undefined);
      } else if (this.currentChatView) {
        void this.updateResults(
          filtered,
          null,
          this.currentChatView.getChatTitle() || "Chat",
        ).catch(() => undefined);
      }
    }
    this.forceRefreshNextCheck = true;
    this.debouncedCheckActiveFile();
  }
  
  private startRefreshAnimation(): void {
    this.presentation?.setRefreshing(true);
  }
  
  private updateFileName(fileName: string): void {
    this.presentation?.setSourceName(fileName);
  }

  private async refreshCurrentContext(): Promise<void> {
    if (!this.plugin.settings.embeddingsEnabled) {
      this.searchRuns.cancel();
      this.showDisabledState();
      return;
    }

    if (this.currentFile) {
      await this.searchForSimilar(this.currentFile);
      return;
    }
    if (this.currentChatView) {
      await this.searchForSimilarFromChat(this.currentChatView);
      return;
    }

    this.forceRefreshNextCheck = true;
    this.checkActiveFile();
  }

  private isViewVisible(): boolean {
    const leafEl = this.containerEl?.closest?.('.workspace-leaf');
    if (!leafEl) return false;
    const isHidden = leafEl.classList.contains('is-hidden');
    const isConnected = leafEl.isConnected;
    const rect = leafEl.getBoundingClientRect?.();
    const hasSize = !!rect && rect.width > 0 && rect.height > 0;
    return isConnected && !isHidden && hasSize;
  }
  
  private checkActiveFile(): void {
    if (this.isDragging) {
      return;
    }
    
    if (!this.plugin.settings.embeddingsEnabled) {
      this.searchRuns.cancel();
      this.showDisabledState();
      return;
    }
    
    let activeChatView = this.getActiveChatView();
    let activeFile = activeChatView ? null : this.app.workspace.getActiveFile();
    if (activeFile?.path === this.deletedSourcePath) {
      activeFile = null;
    }

    const activeLeaf = this.app.workspace.getMostRecentLeaf();
    const isEmbeddingsViewActive = activeLeaf?.view?.getViewType?.() === EMBEDDINGS_VIEW_TYPE;
    if (isEmbeddingsViewActive) {
      if (!activeChatView && this.currentChatView) {
        activeChatView = this.currentChatView;
      }
      if (!activeFile && !activeChatView && this.currentFile) {
        activeFile = this.currentFile;
      }
    }
    
    const hasNewFile = !!activeFile && activeFile !== this.currentFile;
    const hasNewChat = !!activeChatView && activeChatView !== this.currentChatView;
    const isRefocusingOnChat = !!activeChatView && activeChatView === this.currentChatView && !activeFile;
    const switchingFromNonContentView = !this.currentFile && !this.currentChatView && (!!activeFile || !!activeChatView);
    const forceRefresh = this.forceRefreshNextCheck;
    this.forceRefreshNextCheck = false;
    
    if (hasNewFile) {
      if (!activeFile) return;
      this.currentFile = activeFile;
      this.currentChatView = null;
      this.updateFileName(activeFile.basename);
      this.searchRuns.schedule(fileSimilaritySource(activeFile), 50);
    } else if (hasNewChat) {
      if (!activeChatView) return;
      const chatTitle = activeChatView.getChatTitle();
      this.currentChatView = activeChatView;
      this.currentFile = null;
      this.updateFileName(chatTitle || 'Chat');
      this.searchRuns.schedule(chatSimilaritySource(activeChatView), 50);
    } else if (isRefocusingOnChat) {
      if (!activeChatView) return;
      const chatContent = this.extractChatContent(activeChatView);
      const contentHash = this.hashContent(chatContent);
      if (forceRefresh || contentHash !== this.lastFileHash) {
        this.searchRuns.schedule(chatSimilaritySource(activeChatView), 50);
      }
    } else if (switchingFromNonContentView) {
      if (activeFile) {
        this.currentFile = activeFile;
        this.currentChatView = null;
        this.updateFileName(activeFile.basename);
        this.searchRuns.schedule(fileSimilaritySource(activeFile), 50);
      } else if (activeChatView) {
        this.currentChatView = activeChatView;
        this.currentFile = null;
        this.updateFileName(activeChatView.getChatTitle() || 'Chat');
        this.searchRuns.schedule(chatSimilaritySource(activeChatView), 50);
      }
    } else if (forceRefresh) {
      if (activeFile) {
        this.currentFile = activeFile;
        this.currentChatView = null;
        this.updateFileName(activeFile.basename);
        this.searchRuns.schedule(fileSimilaritySource(activeFile), 50);
      } else if (activeChatView) {
        this.currentChatView = activeChatView;
        this.currentFile = null;
        this.updateFileName(activeChatView.getChatTitle() || 'Chat');
        this.searchRuns.schedule(chatSimilaritySource(activeChatView), 50);
      }
    }
  }

  private async searchForSimilar(file: TFile): Promise<void> {
    await this.searchRuns.run(fileSimilaritySource(file));
  }

  private async searchForSimilarFromChat(chatView: AgentChatView): Promise<void> {
    await this.searchRuns.run(chatSimilaritySource(chatView));
  }

  private async executeSimilaritySearch(run: SimilaritySearchRun): Promise<void> {
    const manager = this.plugin.getOrCreateEmbeddingsManager();
    await manager.awaitReady();
    if (!run.isCurrent()) return;

    const hasAnyEmbeddings = manager.hasAnyEmbeddings();
    const lifecycle = manager.getLifecycleSnapshot();

    if (run.source.kind === "file") {
      const file = run.source.file;
      const fingerprint = `${file.stat.mtime}-${file.stat.size}`;
      const fileIndex = manager.getFileIndexSnapshot(file.path);
      if (fileIndex.state === "empty") {
        this.showEmptyContent();
        return;
      }
      if (!hasAnyEmbeddings) {
        this.showUnavailableIndex(lifecycle);
        return;
      }
      const fileInEmbeddings = fileIndex.ready;
      if (!fileInEmbeddings || fingerprint !== this.lastFileHash) {
        this.showSmartLoading(file.basename, !fileInEmbeddings);
        this.lastFileHash = fingerprint;
      } else {
        this.showQuickLoading(file.basename);
      }

      if (!fileInEmbeddings) {
        const content = await this.app.vault.read(file);
        if (!run.isCurrent()) return;
        if (!content.trim()) {
          this.showEmptyContent();
          return;
        }
        this.showQuickLoading(file.basename);
        const results = await manager.searchSimilar(
          buildNoteSemanticQuery(content),
          15,
          run.signal,
        );
        if (run.isCurrent()) await this.updateResults(results, file);
        return;
      }

      const results = await manager.findSimilar(file.path, 15, run.signal);
      if (run.isCurrent()) await this.updateResults(results, file);
      return;
    }

    const chatView = run.source.chatView;
    const chatContent = this.extractChatContent(chatView);
    if (!chatContent.trim()) {
      this.showEmptyContent();
      return;
    }
    if (!hasAnyEmbeddings) {
      this.showUnavailableIndex(lifecycle);
      return;
    }
    const contentHash = this.hashContent(chatContent);
    const chatTitle = chatView.getChatTitle() || 'Chat';
    if (contentHash !== this.lastFileHash) {
      this.showSmartLoading(chatTitle, false);
      this.lastFileHash = contentHash;
    } else {
      this.showQuickLoading(chatTitle);
    }
    const results = await manager.searchSimilar(chatContent, 15, run.signal);
    if (!run.isCurrent()) return;
    await this.updateResults(results, null, chatTitle);
    this.lastChatQueryHash = contentHash;
  }

  private extractChatContent(chatView: AgentChatView): string {
    return buildChatSemanticQuery(chatView.getMessages() || []);
  }

  private isNoteInContext(notePath: string): boolean {
    if (!this.currentChatView || !this.currentChatView.contextManager) {
      return false;
    }
    
    const pinnedFiles = this.currentChatView.contextManager.getPinnedFiles();
    
    const wikiLink = `[[${notePath}]]`;
    const fileName = notePath.split('/').pop() || notePath;
    const fileNameWikiLink = `[[${fileName}]]`;
    
    return pinnedFiles.has(notePath) ||
           pinnedFiles.has(wikiLink) ||
           pinnedFiles.has(fileName) ||
           pinnedFiles.has(fileNameWikiLink);
  }

  private updateContextIndicators(): void {
    this.presentation?.syncContextIndicators();
  }

  private showSmartLoading(fileName: string, _needsProcessing: boolean): void {
    this.updateFileName(fileName);
    this.startRefreshAnimation();
  }

  private showQuickLoading(fileName: string): void {
    this.updateFileName(fileName);
    this.startRefreshAnimation();
  }

  private showEmptyState(): void {
    this.currentFile = null;
    this.currentChatView = null;
    this.currentResults = [];
    this.presentation?.render({ state: 'idle' });
  }

  private showEmptyContent(): void {
    this.currentResults = [];
    this.presentation?.render({ state: 'empty-content' });
  }

  private showError(message: string, code?: string): void {
    this.currentResults = [];
    this.presentation?.render({
      state: 'error',
      message: readEmbeddingErrorMessage(message, 'Similar notes are unavailable. Try again.'),
      ...(code ? { code } : {}),
    });
  }

  private showDisabledState(): void {
    this.currentFile = null;
    this.currentChatView = null;
    this.currentResults = [];
    this.presentation?.render({ state: 'disabled' });
  }

  private async updateResults(results: SearchResult[], sourceFile: TFile | null, sourceName?: string): Promise<void> {
    this.currentResults = results;
    const displayName = sourceName || sourceFile?.basename || 'Unknown';
    this.presentation?.render({
      state: 'results',
      sourceName: displayName,
      results,
      chatContext: this.currentChatView !== null,
    });
  }
  
  private async openFile(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(file);
    }
  }

  private async addResultToCurrentChat(path: string): Promise<void> {
    const chatView = this.currentChatView;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!chatView || !(file instanceof TFile)) {
      new Notice('This note is no longer available.');
      return;
    }

    try {
      await chatView.pinFile(file);
      this.updateContextIndicators();
    } catch (error) {
      new Notice(`Could not pin note for every message: ${this.errorMessage(error)}`);
    }
  }

  private showProcessingPrompt(): void {
    this.currentResults = [];
    this.presentation?.render({ state: 'index-required' });
  }

  private showUnavailableIndex(snapshot: Readonly<SemanticIndexSnapshot>): void {
    if (
      snapshot.lastError?.code === "payment_required"
      || snapshot.phase === "error"
      || snapshot.failed > 0
    ) {
      this.showError(
        snapshot.lastError?.message || "The semantic index needs attention.",
        snapshot.lastError?.code,
      );
      return;
    }
    if (snapshot.phase === "reconciling" || snapshot.pending > 0) {
      this.showProcessingStatus();
      return;
    }
    this.showProcessingPrompt();
  }
  
  private async startProcessing(): Promise<void> {
    try {
      const manager = this.plugin.getOrCreateEmbeddingsManager();
      await manager.awaitReady();
      
      await manager.resumeProcessing("prepare");

      if (manager.isCurrentlyProcessing()) {
        this.showProcessingStatus();
        return;
      }

      this.showProcessingStatus();

      const result = await manager.processVault((progress) => {
        this.updateProcessingStatus(progress);
      });

      if (result.status === 'complete') {
        if (this.currentFile) {
          await this.searchForSimilar(this.currentFile);
        } else if (this.currentChatView) {
          await this.searchForSimilarFromChat(this.currentChatView);
        } else {
          await this.refreshCurrentContext();
        }
      } else {
        this.showError(
          readEmbeddingErrorMessage(
            result.message ?? result.failure,
            'Embeddings processing stopped. Try again.',
          ),
          result.failure?.code,
        );
      }

    } catch (error) {
      this.showError(`Failed to process embeddings: ${this.errorMessage(error)}`);
    }
  }
  
  private showProcessingStatus(): void {
    this.currentResults = [];
    this.presentation?.render({ state: 'processing' });
  }
  
  private updateProcessingStatus(progress: { current: number; total: number; currentFile?: string }): void {
    this.presentation?.updateProgress(progress);
  }

  private async openCredits(): Promise<void> {
    await this.plugin.openCreditsBalanceModal();
  }

  private openPendingFilesModal(): void {
    try {
      const modal = new EmbeddingsPendingFilesModal(this.app, this.plugin);
      modal.open();
    } catch (error) {
      console.error('EmbeddingsView: failed to open pending files modal', error);
      const message = error instanceof Error ? error.message : 'Failed to open pending files.';
      new Notice(message);
    }
  }
  
  
  async onClose(): Promise<void> {
    this.searchRuns.close();
    this.unsubscribeIndexLifecycle?.();
    this.unsubscribeIndexLifecycle = null;
    this.lastIndexSnapshot = null;
    if (this.presentation) {
      this.removeChild(this.presentation);
      this.presentation.unload();
      this.presentation = null;
    }
  }

  private hashContent(content: string): string {
    let hash = 0;
    for (let i = 0; i < content.length; i++) {
      const char = content.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return hash.toString();
  }

  private errorMessage(error: unknown): string {
    return readEmbeddingErrorMessage(error, 'Similar notes are unavailable. Try again.');
  }

} 

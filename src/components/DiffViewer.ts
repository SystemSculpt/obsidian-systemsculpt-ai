
import { DiffResult, DiffLine } from '../utils/diffUtils';
import { createUiAction } from '../core/ui/surface';

let diffContentSequence = 0;

export type DiffEmptyReason = 'identical' | 'unmatched' | 'missing';

export interface DiffViewerOptions {
  container: HTMLElement;
  diffResult: DiffResult;
  fileName: string;
  maxContextLines?: number;
  showLineNumbers?: boolean;
  emptyReason?: DiffEmptyReason;
  emptyDetail?: string;
  hideHeader?: boolean;
  maxVisibleLines?: number;
}

export class DiffViewer {
  private container: HTMLElement;
  private diffResult: DiffResult;
  private fileName: string;
  private maxContextLines: number;
  private showLineNumbers: boolean;
  private emptyReason: DiffEmptyReason;
  private emptyDetail: string | null;
  private hideHeader: boolean;
  private maxVisibleLines: number | undefined;

  constructor(options: DiffViewerOptions) {
    this.container = options.container;
    this.diffResult = options.diffResult;
    this.fileName = options.fileName;
    this.maxContextLines = options.maxContextLines ?? 2;
    this.showLineNumbers = options.showLineNumbers ?? false;
    this.emptyReason = options.emptyReason ?? 'identical';
    this.emptyDetail = options.emptyDetail ?? null;
    this.hideHeader = options.hideHeader ?? false;
    this.maxVisibleLines = options.maxVisibleLines;
  }

  public render(): void {
    this.container.empty();
    this.container.classList.add('systemsculpt-diff-viewer');
    this.container.classList.toggle('is-blocked', this.emptyReason !== 'identical');

    if (!this.hideHeader) this.createHeader();

    this.createChangeHunks();
  }

  private createHeader(): void {
    const header = this.container.createDiv({
      cls: 'systemsculpt-diff-header'
    });

    const fileInfo = header.createDiv({
      cls: 'systemsculpt-diff-file-info'
    });

    fileInfo.createSpan({
      cls: 'systemsculpt-diff-filename',
      attr: { "data-testid": "chat.diff.filename" },
      text: this.fileName
    });

    const stats = fileInfo.createSpan({
      cls: 'systemsculpt-diff-stats'
    });

    const totalChanges = this.diffResult.stats.additions + this.diffResult.stats.deletions;

    if (totalChanges === 0) {
      stats.textContent = this.emptyHeadline();
      stats.addClass('systemsculpt-diff-no-changes');
      if (this.emptyReason !== 'identical') {
        stats.addClass('systemsculpt-diff-blocked');
        this.container.addClass('is-blocked');
      }
    } else {
      if (this.diffResult.stats.additions > 0) {
        stats.createSpan({
          cls: 'systemsculpt-diff-additions',
          text: `+${this.diffResult.stats.additions}`
        });
      }
      if (this.diffResult.stats.deletions > 0) {
        if (this.diffResult.stats.additions > 0) {
          stats.createSpan({ text: ' ' });
        }
        stats.createSpan({
          cls: 'systemsculpt-diff-deletions',
          text: `-${this.diffResult.stats.deletions}`
        });
      }
      
      if (this.diffResult.stats.additions > 0) {
        stats.addClass('systemsculpt-diff-has-additions');
      }
      if (this.diffResult.stats.deletions > 0) {
        stats.addClass('systemsculpt-diff-has-deletions');
      }

      stats.createSpan({
        cls: 'systemsculpt-diff-total',
        text: ` · ${totalChanges} ${totalChanges === 1 ? 'line' : 'lines'} changed`,
      });
    }
  }

  private emptyHeadline(): string {
    switch (this.emptyReason) {
      case 'missing':
        return 'File not found';
      case 'unmatched':
        return "Can't apply";
      default:
        return 'No changes';
    }
  }

  private emptyExplanation(): string {
    const detail = this.emptyDetail ? ` ${this.emptyDetail}` : '';
    switch (this.emptyReason) {
      case 'missing':
        return `This file does not exist in your vault, so the change cannot be applied.${detail}`;
      case 'unmatched':
        return `This change could not be matched in the file, so nothing would be replaced.${detail}`;
      default:
        return 'This file already matches the proposed content — approving changes nothing.';
    }
  }

  private createChangeHunks(): void {
    const content = this.container.createDiv({
      cls: 'systemsculpt-diff-content',
      attr: { tabindex: '0', 'aria-label': 'File changes' },
    });
    content.classList.toggle('is-disclosed', this.maxVisibleLines !== undefined);

    const hunks = this.diffResult.hunks
      ? this.diffResult.hunks.flatMap((hunk) => this.groupIntoHunks(hunk))
      : this.groupIntoHunks(this.diffResult.lines);

    if (hunks.length === 0) {
      const notice = content.createDiv({
        cls: 'systemsculpt-diff-no-changes-notice',
      });
      if (this.hideHeader) {
        notice.createEl('strong', { cls: 'systemsculpt-diff-no-changes-headline', text: this.emptyHeadline() });
        notice.appendText(' ');
      }
      notice.appendText(this.emptyExplanation());
      if (this.emptyReason !== 'identical') {
        notice.addClass('systemsculpt-diff-no-changes-notice-blocked');
      }
      return;
    }

    const totalLines = hunks.reduce((count, hunk) => count + hunk.length, 0);
    const visibleLines = this.maxVisibleLines ?? totalLines;
    const renderHunks = (expanded: boolean): void => {
      content.empty();
      let remaining = expanded ? totalLines : visibleLines;
      for (const [index, hunk] of hunks.entries()) {
        if (remaining <= 0) break;
        this.createHunk(content, hunk.slice(0, remaining), index);
        remaining -= hunk.length;
      }
      if (this.diffResult.isTruncated) {
        content.createDiv({
          cls: 'systemsculpt-diff-truncated',
          text: 'Preview shortened — open the file to review the full change.',
        });
      }
    };
    renderHunks(false);
    if (totalLines > visibleLines) {
      content.id = `ss-diff-content-${++diffContentSequence}`;
      const showAll = createUiAction(this.container, {
        label: `Show full diff (${totalLines} lines)`,
        testId: 'chat.diff.show-all',
        size: 'small',
      });
      showAll.addClass('systemsculpt-diff-show-all');
      showAll.setAttrs({ 'aria-expanded': 'false', 'aria-controls': content.id });
      showAll.addEventListener('click', () => {
        const expanded = showAll.getAttribute('aria-expanded') !== 'true';
        renderHunks(expanded);
        showAll.setAttribute('aria-expanded', String(expanded));
        const label = showAll.querySelector('.ss-button__label');
        if (label) label.textContent = expanded ? 'Show less' : `Show full diff (${totalLines} lines)`;
      });
    }
  }

  private groupIntoHunks(lines: DiffLine[]): DiffLine[][] {
    const hunks: DiffLine[][] = [];
    let currentHunk: DiffLine[] = [];
    let contextBuffer: DiffLine[] = [];
    
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      
      if (line.type === 'unchanged') {
        contextBuffer.push(line);
        
        if (contextBuffer.length > this.maxContextLines * 2) {
          if (currentHunk.length > 0) {
            currentHunk.push(...contextBuffer.slice(0, this.maxContextLines));
            hunks.push([...currentHunk]);
            currentHunk = [];
          }
          
          contextBuffer = contextBuffer.slice(-this.maxContextLines);
        }
      } else {
        if (currentHunk.length === 0) {
          currentHunk.push(...contextBuffer.slice(-this.maxContextLines));
        } else {
          currentHunk.push(...contextBuffer);
        }
        
        currentHunk.push(line);
        contextBuffer = [];
      }
    }
    
    if (currentHunk.length > 0) {
      currentHunk.push(...contextBuffer.slice(0, this.maxContextLines));
      hunks.push(currentHunk);
    }
    
    return hunks;
  }

  private createHunk(container: HTMLElement, hunk: DiffLine[], index: number): void {
    const hunkEl = container.createDiv({
      cls: 'systemsculpt-diff-hunk'
    });

    if (index > 0) {
      hunkEl.addClass('systemsculpt-diff-hunk-separated');
    }

    const hunkSummary = this.computeHunkSummary(hunk);
    if (hunkSummary) {
      hunkEl.createDiv({
        cls: 'systemsculpt-diff-hunk-header',
        text: `@@ ${hunkSummary} @@`,
      });
    }

    const linesContainer = hunkEl.createDiv({
      cls: 'systemsculpt-diff-lines'
    });
    const digits = hunk.reduce((widest, line) => Math.max(
      widest,
      String(line.oldLineNumber ?? '').length,
      String(line.newLineNumber ?? '').length,
    ), 1);
    linesContainer.setCssProps({ '--ss-diff-number-digits': String(digits) });

    hunk.forEach(line => {
      this.createCompactLine(linesContainer, line);
    });
  }

  private createCompactLine(container: HTMLElement, line: DiffLine): void {
    const lineEl = container.createDiv({
      cls: `systemsculpt-diff-line systemsculpt-diff-line-${line.type}`,
      attr: { "data-testid": "chat.diff.line", "data-change": line.type }
    });

    if (this.showLineNumbers) {
      lineEl.createSpan({
        cls: 'systemsculpt-diff-line-number systemsculpt-diff-line-number-old',
        text: line.oldLineNumber ? `${line.oldLineNumber}` : '',
      });

      lineEl.createSpan({
        cls: 'systemsculpt-diff-line-number systemsculpt-diff-line-number-new',
        text: line.newLineNumber ? `${line.newLineNumber}` : '',
      });
    }

    const prefix = lineEl.createSpan({
      cls: 'systemsculpt-diff-prefix'
    });

    switch (line.type) {
      case 'added':
        prefix.textContent = '+';
        break;
      case 'removed':
        prefix.textContent = '−';
        break;
      case 'unchanged':
        prefix.textContent = '';
        break;
    }

    const content = lineEl.createSpan({
      cls: 'systemsculpt-diff-line-content',
      attr: { "data-testid": "chat.diff.content" },
      text: line.content || ''
    });

    if (!line.content && line.content !== '') {
      content.textContent = '\u00a0';
    }
  }

  private computeHunkSummary(hunk: DiffLine[]): string | null {
    const firstOld = hunk.find((line) => typeof line.oldLineNumber === 'number');
    const firstNew = hunk.find((line) => typeof line.newLineNumber === 'number');
    if (!firstOld && !firstNew) {
      return null;
    }
    const oldCount = hunk.filter((line) => typeof line.oldLineNumber === 'number').length;
    const newCount = hunk.filter((line) => typeof line.newLineNumber === 'number').length;
    const oldStart = firstOld?.oldLineNumber ?? Math.max(0, (firstNew?.newLineNumber ?? 1) - 1);
    const newStart = firstNew?.newLineNumber ?? Math.max(0, (firstOld?.oldLineNumber ?? 1) - 1);
    const range = (start: number, count: number) => count === 1 ? `${start}` : `${start},${count}`;
    return `-${range(oldStart, oldCount)} +${range(newStart, newCount)}`;
  }
}

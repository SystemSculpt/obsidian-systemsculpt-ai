import SystemSculptPlugin from "../../main";
import { Notice } from "obsidian";
import { redactSettingsForBackup } from "./backupSanitizer";

export class AutomaticBackupService {
    private plugin: SystemSculptPlugin;
    private backupTimer: number | null = null;
    private readonly CHECK_INTERVAL_MS = 60 * 60 * 1000;

    constructor(plugin: SystemSculptPlugin) {
        this.plugin = plugin;
    }

    public start(): void {
        let enabled = false;
        try {
            enabled = this.plugin.isPluginUnloading?.() !== true
                && this.plugin.getSettingsManager().getSettings().automaticBackupsEnabled === true;
        } catch {
          // empty
        }
        if (!enabled) {
            this.stop();
            return;
        }
        if (this.backupTimer !== null) return;

        this.backupTimer = this.plugin.registerInterval(window.setInterval(() => {
            void this.checkAndCreateBackup();
        }, this.CHECK_INTERVAL_MS));

        void this.checkAndCreateBackup();
    }

    public stop(): void {
        if (this.backupTimer !== null) {
            window.clearInterval(this.backupTimer);
            this.backupTimer = null;
        }
    }

    private async checkAndCreateBackup(): Promise<void> {
        try {
            const settings = this.plugin.getSettingsManager().getSettings();
            
            if (!settings.automaticBackupsEnabled) {
                return;
            }

            const timer = this.backupTimer;
            const lastBackup = await this.getLastAutomaticBackupTime();

            const current = this.plugin.getSettingsManager().getSettings();
            if (timer === null || this.backupTimer !== timer || this.plugin.isPluginUnloading?.() === true
                || !current.automaticBackupsEnabled) return;
            const intervalMs = current.automaticBackupInterval * 60 * 60 * 1000;
            if (Date.now() - lastBackup >= intervalMs) {
                await this.createAutomaticBackup();
            }
        } catch {
          // empty
        }
    }

    private async getLastAutomaticBackupTime(): Promise<number> {
        const adapter = this.plugin.app.vault.adapter;
        const backupDir = ".systemsculpt/settings-backups";
        if (!await adapter.exists(backupDir)) return 0;
        const files = await adapter.list(backupDir);
        const times = await Promise.all(files.files.filter(path => this.isAutomaticBackup(path)).map(async path => {
            try {
                const stats = await adapter.stat(path);
                return stats && Number.isFinite(stats.mtime) && stats.mtime <= Date.now()
                    ? stats.mtime : 0;
            } catch {
                return null;
            }
        }));
        let lastBackup = 0;
        for (const time of times) {
            if (time === null) throw new Error("Cannot determine automatic backup age");
            lastBackup = Math.max(lastBackup, time);
        }
        return lastBackup;
    }

    private isAutomaticBackup(filePath: string): boolean {
        return filePath.includes('settings-backup-')
            && filePath.endsWith('.json')
            && !filePath.includes('latest')
            && !filePath.includes('manual')
            && !filePath.includes('emergency')
            && /settings-backup-\d{4}-\d{2}-\d{2}\.json$/.test(filePath);
    }

    public async createAutomaticBackup(): Promise<boolean> {
        try {
            const settings = this.plugin.getSettingsManager().getSettings();
            const redactedSettings = redactSettingsForBackup(settings as unknown as Record<string, unknown>);
            
            const backupData = {
                ...redactedSettings,
                _backupMeta: {
                    type: 'automatic',
                    timestamp: Date.now(),
                    createdAt: new Date().toISOString(),
                    version: '1.1',
                    redactedSecrets: true,
                }
            };

            const dateStr = new Date().toISOString().split('T')[0];
            const fileName = `settings-backup-${dateStr}.json`;
            
            await this.saveBackup(fileName, backupData);
            
            await this.cleanupOldBackups();

            return true;
        } catch {
            new Notice("Failed to create automatic settings backup", 3000);
            return false;
        }
    }

    private async saveBackup(fileName: string, backupData: object): Promise<void> {
        const backupDir = ".systemsculpt/settings-backups";
        try {
            await this.plugin.app.vault.createFolder(backupDir);
        } catch {
          // empty
        }
        await this.plugin.app.vault.adapter.write(
            `${backupDir}/${fileName}`, JSON.stringify(backupData, null, 2),
        );
    }

    private async cleanupOldBackups(): Promise<void> {
        try {
            const settings = this.plugin.getSettingsManager().getSettings();
            const retentionMs = settings.automaticBackupRetentionDays * 24 * 60 * 60 * 1000;
            const cutoffTime = Date.now() - retentionMs;

            await this.cleanupVaultRootBackups(cutoffTime);

            await this.cleanupVaultStorageBackups(cutoffTime);

        } catch {
          // empty
        }
    }

    private async cleanupVaultRootBackups(cutoffTime: number): Promise<void> {
        try {
            const backupDir = ".systemsculpt/settings-backups";
            
            const exists = await this.plugin.app.vault.adapter.exists(backupDir);
            if (!exists) {
                return;
            }

            const files = await this.plugin.app.vault.adapter.list(backupDir);
            
            const automaticBackupFiles = files.files.filter(filePath => this.isAutomaticBackup(filePath));

            for (const filePath of automaticBackupFiles) {
                try {
                    const stats = await this.plugin.app.vault.adapter.stat(filePath);
                    if (stats && stats.mtime < cutoffTime) {
                        await this.plugin.app.vault.adapter.remove(filePath);
                    }
                } catch {
                  // empty
                }
            }
        } catch {
          // empty
        }
    }

    private async cleanupVaultStorageBackups(cutoffTime: number): Promise<void> {
        try {
            if (!this.plugin.storage) {
                return;
            }

            const backupFiles = await this.plugin.storage.listFiles('settings', 'backups');
            
            const automaticBackupFiles = backupFiles.filter(f => 
                f.startsWith('settings-backup-') && 
                f.endsWith('.json') && 
                !f.includes('latest') && 
                !f.includes('manual') && 
                !f.includes('emergency')
            );

            for (const fileName of automaticBackupFiles) {
                try {
                    const dateMatch = fileName.match(/settings-backup-(\d{4}-\d{2}-\d{2})\.json/);
                    if (dateMatch) {
                        const backupDate = new Date(dateMatch[1]).getTime();
                        if (backupDate < cutoffTime) {
                            await this.plugin.storage.deleteFile('settings', `backups/${fileName}`);
                        }
                    }
                } catch {
                  // empty
                }
            }
        } catch {
          // empty
        }
    }

}

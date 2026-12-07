import type SystemSculptPlugin from "../main";
import type { SystemSculptSettings } from "../types";
import type { ManagedAdmission } from "./managed/ManagedAdmission";
import type { ManagedLicenseRejectReason } from "./managed/ManagedAdmissionResponse";

type LicenseRejectReason = ManagedLicenseRejectReason | "missing";
export type LicenseValidationResult =
  | Readonly<{ outcome: "valid"; isValid: true }>
  | Readonly<{ outcome: "rejected"; isValid: false; reason: LicenseRejectReason }>
  | Readonly<{ outcome: "unavailable"; isValid: boolean }>;

type LicenseAdmission = Pick<ManagedAdmission, "checkLicense">;

export class LicenseService {
  private validationSequence = 0;

  constructor(
    private readonly plugin: SystemSculptPlugin,
    private readonly admission: () => LicenseAdmission = () => plugin.getManagedCapabilityGraph().admission,
  ) {}

  private get licenseKey(): string {
    return this.plugin.settings.licenseKey;
  }

  public async validateLicenseDetailed(signal?: AbortSignal): Promise<LicenseValidationResult> {
    const sequence = ++this.validationSequence;
    const licenseKey = this.licenseKey?.trim();
    if (!licenseKey) {
      if (this.plugin.settings.licenseValid) {
        if (!await this.applyValidationSettings(licenseKey, sequence, { licenseValid: false })) return this.unavailableResult();
      }
      return { outcome: "rejected", isValid: false, reason: "missing" };
    }

    try {
      const admission = await this.admission().checkLicense(signal, { fresh: true });
      if (sequence !== this.validationSequence || licenseKey !== this.licenseKey?.trim()) return this.unavailableResult();
      if (admission.outcome === "allowed") {
        if (!await this.applyValidationSettings(licenseKey, sequence, {
          licenseValid: true,
          subscriptionStatus: "active",
          lastValidated: Date.now(),
        })) return this.unavailableResult();
        return { outcome: "valid", isValid: true };
      }
      if (admission.outcome === "license_rejected" && admission.reason) {
        if (!await this.applyValidationSettings(licenseKey, sequence, { licenseValid: false })) return this.unavailableResult();
        return { outcome: "rejected", isValid: false, reason: admission.reason };
      }

      const legacyProfile = admission.legacyProfile;
      if (legacyProfile) {
        if (!await this.applyValidationSettings(licenseKey, sequence, {
          licenseValid: true,
          userEmail: legacyProfile.email,
          userName: legacyProfile.userName,
          displayName: legacyProfile.displayName,
          subscriptionStatus: "active",
          lastValidated: Date.now(),
        })) return this.unavailableResult();
        return { outcome: "valid", isValid: true };
      }

      return this.unavailableResult();
    } catch {
      return this.unavailableResult();
    }
  }

  private async applyValidationSettings(
    licenseKey: string | undefined,
    sequence: number,
    patch: Partial<SystemSculptSettings>,
  ): Promise<boolean> {
    let applied = false;
    await this.plugin.getSettingsManager().updateSettings((current) => {
      if (sequence !== this.validationSequence || licenseKey !== current.licenseKey?.trim()) return {};
      applied = true;
      return patch;
    });
    return applied;
  }

  private unavailableResult(): LicenseValidationResult {
    return { outcome: "unavailable", isValid: !!this.plugin.settings.licenseValid };
  }
}

import type SystemSculptPlugin from "../main";
import type { SystemSculptSettings } from "../types";
import type { ManagedAdmission } from "./managed/ManagedAdmission";
import type { ManagedLicenseRejectReason } from "./managed/ManagedAdmissionResponse";
import { SIGNED_OUT_LICENSE_SETTINGS } from "../utils/licenseUtils";

type LicenseRejectReason = ManagedLicenseRejectReason | "missing";
export type LicenseValidationResult =
  | Readonly<{ outcome: "valid"; isValid: true }>
  | Readonly<{ outcome: "rejected"; isValid: false; reason: LicenseRejectReason; signedOut?: true }>
  | Readonly<{ outcome: "unavailable"; isValid: boolean }>;

export type LicenseValidationOptions = Readonly<{
  signal?: AbortSignal;
  enteredKey?: boolean;
  afterRefusal?: boolean;
}>;

const SIGNED_OUT: Readonly<Partial<SystemSculptSettings>> = Object.freeze({
  ...SIGNED_OUT_LICENSE_SETTINGS,
  licenseSignOutReason: "invalid",
});

const DEVICE_SIGNED_OUT: Readonly<Partial<SystemSculptSettings>> = Object.freeze({
  ...SIGNED_OUT_LICENSE_SETTINGS,
  licenseSignOutReason: "device",
});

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

  public async validateLicenseDetailed(options: LicenseValidationOptions = {}): Promise<LicenseValidationResult> {
    const sequence = ++this.validationSequence;
    const licenseKey = this.licenseKey?.trim();
    if (!licenseKey) {
      if (this.plugin.settings.licenseValid) {
        if (!await this.applyValidationSettings(licenseKey, sequence, { licenseValid: false })) return this.unavailableResult();
      }
      return { outcome: "rejected", isValid: false, reason: "missing" };
    }

    try {
      const admission = await this.admission().checkLicense(options.signal, { fresh: true });
      if (sequence !== this.validationSequence || licenseKey !== this.licenseKey?.trim()) return this.unavailableResult();
      if (admission.outcome === "allowed") {
        if (!await this.applyValidationSettings(licenseKey, sequence, {
          licenseValid: true,
          subscriptionStatus: "active",
          lastValidated: Date.now(),
        })) return this.unavailableResult();
        return { outcome: "valid", isValid: true };
      }
      const reason = admission.reason ?? (admission.deviceRejection ? "invalid" : undefined);
      if ((admission.outcome === "license_rejected" || admission.deviceRejection) && reason) {
        const signedOut = options.enteredKey
          ? null
          : admission.deviceRejection ? DEVICE_SIGNED_OUT : reason === "invalid" ? SIGNED_OUT : null;
        if (!signedOut && options.afterRefusal) return { outcome: "rejected", isValid: false, reason };
        if (!await this.applyValidationSettings(licenseKey, sequence, signedOut ?? { licenseValid: false })) {
          return this.unavailableResult();
        }
        return signedOut
          ? { outcome: "rejected", isValid: false, reason, signedOut: true }
          : { outcome: "rejected", isValid: false, reason };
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
    patch: Readonly<Partial<SystemSculptSettings>>,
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

import {
  MANAGED_CAPABILITY_CONTRACT, ManagedCapabilityCatalogContract,
  ManagedLease, ManagedOperation,
} from "./ManagedTypes";
import { HostedTransportAdapter, type HostedLicenseAdmission } from "./adapters/HostedTransportAdapter";

type Options = {
  transport: Pick<HostedTransportAdapter, "getCatalog" | "getAdmission"> & Partial<Pick<HostedTransportAdapter, "onAuthorizationRejected">>;
  licenseKey: () => string;
  now?: () => number;
  onLicenseRejected?: () => void;
};
type Cache = { catalog: ManagedCapabilityCatalogContract; licenseKey: string; fetchedAt: number };
type AdmissionCache = { admission: HostedLicenseAdmission; licenseKey: string; checkedAt: number };
const CATALOG_TTL_MS = 300_000;
const ADMISSION_TTL_MS = 60_000;

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException("Managed admission was cancelled.", "AbortError");
}

export class ManagedAdmission {
  private cache: Cache | null = null;
  private admissionCache: AdmissionCache | null = null;
  private admissionGeneration = 0;

  constructor(private readonly options: Options) {
    options.transport.onAuthorizationRejected?.(() => this.invalidate());
  }

  invalidate(): void {
    this.admissionGeneration += 1;
    this.admissionCache = null;
  }

  private async catalog(signal?: AbortSignal): Promise<ManagedCapabilityCatalogContract> {
    const now = (this.options.now ?? Date.now)();
    if (this.cache && this.cache.licenseKey === this.options.licenseKey().trim()
      && now < this.cache.fetchedAt + CATALOG_TTL_MS) return this.cache.catalog;
    this.cache = null;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const licenseKey = this.options.licenseKey().trim();
      const fetchedAt = (this.options.now ?? Date.now)();
      const catalog = await this.options.transport.getCatalog(signal);
      if (catalog.contract_version !== MANAGED_CAPABILITY_CONTRACT || catalog.cache_ttl_seconds !== 300) {
        throw new Error("Managed capability contract drift");
      }
      if (licenseKey !== this.options.licenseKey().trim()) {
        if (attempt === 0) continue;
        throw new Error("Managed capability snapshots changed repeatedly");
      }
      this.cache = { catalog, licenseKey, fetchedAt };
      return catalog;
    }
    throw new Error("Managed capability catalog unavailable");
  }

  async checkLicense(signal?: AbortSignal, options: Readonly<{ fresh?: boolean }> = {}): Promise<HostedLicenseAdmission> {
    throwIfAborted(signal);
    const licenseKey = this.options.licenseKey().trim();
    const cached = this.admissionCache;
    if (
      !options.fresh
      && cached
      && cached.licenseKey === licenseKey
      && (this.options.now ?? Date.now)() < cached.checkedAt + ADMISSION_TTL_MS
    ) {
      return cached.admission;
    }
    const generation = this.admissionGeneration;
    const admission = await this.options.transport.getAdmission(signal, { epoch: generation });
    throwIfAborted(signal);
    if (generation === this.admissionGeneration && licenseKey === this.options.licenseKey().trim()) {
      this.admissionCache = admission.outcome === "allowed"
        ? { admission, licenseKey, checkedAt: (this.options.now ?? Date.now)() }
        : null;
      if ((admission.outcome === "license_rejected" || admission.deviceRejection) && !options.fresh) this.reportLicenseRejected();
    }
    return admission;
  }

  private reportLicenseRejected(): void {
    try { this.options.onLicenseRejected?.(); } catch { /* empty */ }
  }

  async acquireLease(operation: ManagedOperation, signal?: AbortSignal): Promise<ManagedLease> {
    throwIfAborted(signal);
    let catalog: ManagedCapabilityCatalogContract;
    try { catalog = await this.catalog(signal); } catch {
      throwIfAborted(signal);
      return { outcome: "temporarily_unavailable" };
    }
    const server = await this.checkLicense(signal).catch(() => {
      throwIfAborted(signal);
      return { outcome: "temporarily_unavailable" as const, diagnostics: undefined };
    });
    throwIfAborted(signal);
    if (server.outcome !== "allowed") return { outcome: server.outcome, diagnostics: server.diagnostics };
    const descriptor = catalog.capabilities.find((entry) => entry.alias === operation.alias);
    if (!descriptor || descriptor.availability !== "available" || catalog.status !== "available") return { outcome: "capability_unavailable", descriptor, diagnostics: server.diagnostics };
    const requestContract = operation.requestContract ? descriptor.request_contracts.find((entry) => entry.capability === operation.requestContract) : undefined;
    if (operation.requestContract && !requestContract) return { outcome: "capability_unavailable", descriptor, diagnostics: server.diagnostics };
    return { outcome: "allowed", descriptor, requestContract, diagnostics: server.diagnostics };
  }
}

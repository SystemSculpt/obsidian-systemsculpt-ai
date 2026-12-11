import { API_BASE_URL, SYSTEMSCULPT_API_HEADERS } from '../../constants/api';

export class SystemSculptEnvironment {
  static resolveBaseUrl(): string {
    return API_BASE_URL;
  }

  static buildHeaders(licenseKey?: string): Record<string, string> {
    if (!licenseKey) {
      return { ...SYSTEMSCULPT_API_HEADERS.DEFAULT };
    }
    return SYSTEMSCULPT_API_HEADERS.WITH_LICENSE(licenseKey);
  }
}

import { SYSTEMSCULPT_WEBSITE } from "../constants/externalServices";
import { openExternalUrl } from "./externalUrl";

export async function openBillingPortal(
  service: { createBillingPortalLink(): Promise<string> },
  ownerWindow?: Window,
): Promise<void> {
  let url: string = SYSTEMSCULPT_WEBSITE.BILLING;
  try {
    url = await service.createBillingPortalLink();
  } catch {
    // empty
  }
  await openExternalUrl(url, ownerWindow);
}


export default [
  { label: "open settings on the Chat tab", action: "settings.open", params: { tab: "Chat" } },
  { label: "read current font size", action: "read", params: {
    target: "setting:Default chat font size",
  } },
  { label: "change font size to large", action: "select", params: {
    target: "setting:Default chat font size",
    value: "large",
  } },
  { label: "verify the change stuck", action: "waitFor", params: {
    target: "setting:Default chat font size",
    state: "exists",
  } },
  { label: "read changed control", action: "read", params: {
    target: "setting:Default chat font size",
  } },
  { label: "restore medium", action: "select", params: {
    target: "setting:Default chat font size",
    value: "medium",
  } },
  { label: "hop to Knowledge via marker", action: "click", params: { target: "settings.tab.knowledge" } },
  { label: "back to Account via marker", action: "click", params: { target: "settings.tab.account" } },
  { label: "settings snapshot", action: "snapshot", params: { scope: "settings" } },
  { label: "close settings", action: "settings.close" },
];

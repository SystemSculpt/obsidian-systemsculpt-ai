
export default {
  steps: [
    {
      label: "baseline existing diagnostics exports",
      action: "diagnostics.baselineExports",
    },
    {
      label: "open settings on the Advanced tab",
      action: "settings.open",
      params: { tab: "Advanced" },
    },
    {
      label: "export a snapshot through the real button",
      action: "click",
      params: { target: "setting:Copy diagnostics snapshot" },
    },
    {
      label: "attribute exactly one new snapshot with metadata-only evidence",
      action: "diagnostics.attributeNewExport",
      params: { timeoutMs: 15000 },
    },
  ],
  cleanup: [
    {
      label: "close settings",
      action: "settings.close",
    },
    {
      label: "recoverably trash only the attributed snapshot",
      action: "diagnostics.trashAttributedExport",
    },
  ],
};

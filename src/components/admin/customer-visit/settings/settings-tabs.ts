const SETTINGS_TABS = ["activities", "forms", "receipts", "permissions"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
export const parseSettingsTab = (value: unknown): SettingsTab | undefined => SETTINGS_TABS.find((tab) => tab === value);

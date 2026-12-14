import { invoke } from "@tauri-apps/api/core";

export type UpdateCheckResult = {
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  updateAvailable: boolean;
};

/** Reads the version compiled into the desktop app. No network call. */
export async function getAppVersion(): Promise<string> {
  return invoke<string>("app_version");
}

/** Asks GitHub for the latest release. Runs only when the user asks. */
export async function checkForUpdates(): Promise<UpdateCheckResult> {
  return invoke<UpdateCheckResult>("check_for_updates");
}

/** Opens a Grimoire release page in the default browser. */
export async function openReleasePage(url: string): Promise<void> {
  return invoke<void>("open_release_page", { url });
}

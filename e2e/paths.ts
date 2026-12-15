import path from "node:path";

/** The demo folder name created by `project_folder_name("Grimoire Demo")`. */
export const DEMO_FOLDER_NAME = "Grimoire Demo.grimoire";

/** Path to the demo project inside the test app-data folder. */
export function demoProjectDir(appDataDir: string): string {
  return path.join(appDataDir, DEMO_FOLDER_NAME);
}

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { demoProjectDir } from "./e2e/paths.ts";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const binaryName = process.platform === "win32" ? "grimoire.exe" : "grimoire";
const appBinaryPath = path.join(rootDir, "src-tauri", "target", "debug", binaryName);
// Run the local Tauri CLI with Node directly so Windows does not need a shell
// to launch an npm.cmd shim.
const tauriCliPath = path.join(rootDir, "node_modules", "@tauri-apps", "cli", "tauri.js");

let testHome: string | null = null;

export const config = {
  runner: "local",
  specs: ["./e2e/**/*.e2e.ts"],
  maxInstances: 1,
  capabilities: [
    {
      browserName: "tauri",
      "tauri:options": {
        application: appBinaryPath,
      },
    },
  ],
  services: [
    [
      "@wdio/tauri-service",
      {
        appBinaryPath,
        driverProvider: "embedded",
        startTimeout: 120000,
        logLevel: "warn",
      },
    ],
  ],
  logLevel: "warn",
  waitforTimeout: 15000,
  connectionRetryTimeout: 120000,
  connectionRetryCount: 1,
  framework: "mocha",
  mochaOpts: {
    ui: "bdd",
    timeout: 120000,
  },
  reporters: ["spec"],

  onPrepare: () => {
    // Use a temporary folder for all app data so the test cannot touch the
    // writer's real projects or app data. Tauri resolves the override from
    // the build config, so create the folder before the build.
    testHome = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-e2e-"));
    const blocker = demoProjectDir(testHome);
    // A plain file at the demo folder path makes Load Demo fail with a known
    // reason, while keeping the launch away from user data.
    fs.writeFileSync(blocker, "not a demo folder\n");

    // Build the app with the embedded WebDriver server (#157). The plugin is
    // behind the e2e Cargo feature, so a release build never includes it.
    const build = spawnSync(
      process.execPath,
      [
        tauriCliPath,
        "build",
        "--debug",
        "--no-bundle",
        "--features",
        "e2e",
        "--config",
        "src-tauri/tauri.e2e.conf.json",
        "--config",
        JSON.stringify({ app: { appDirectoriesOverride: testHome } }),
      ],
      { cwd: rootDir, stdio: "inherit" },
    );
    if (build.error || build.status !== 0) {
      fs.rmSync(testHome, { recursive: true, force: true });
      testHome = null;
      if (build.error) throw build.error;
      throw new Error(`The e2e app build failed with exit code ${build.status}.`);
    }

    // Keep direct home lookups away from the writer's real folders too, and
    // tell the spec where the test app-data folder is.
    process.env.GRIMOIRE_E2E_HOME = testHome;
    process.env.HOME = testHome;
    process.env.USERPROFILE = testHome;
    process.env.APPDATA = path.join(testHome, "AppData", "Roaming");
    process.env.LOCALAPPDATA = path.join(testHome, "AppData", "Local");
    process.env.XDG_DATA_HOME = path.join(testHome, ".local", "share");
  },

  onComplete: () => {
    if (!testHome) return;
    fs.rmSync(testHome, { recursive: true, force: true });
    testHome = null;
  },
};

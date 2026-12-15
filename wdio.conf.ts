import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { demoProjectDir } from "./e2e/paths.ts";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const binaryName = process.platform === "win32" ? "grimoire.exe" : "grimoire";
const e2eTargetDir = path.join(rootDir, "src-tauri", "target", "e2e");
const defaultDebugBinary = path.join(rootDir, "src-tauri", "target", "debug", binaryName);
// Run the local Tauri CLI with Node directly so Windows does not need a shell
// to launch an npm.cmd shim.
const tauriCliPath = path.join(rootDir, "node_modules", "@tauri-apps", "cli", "tauri.js");

let testHome: string | null = null;

type TauriCapability = {
  "tauri:options"?: {
    application?: string;
  };
};

function removeTestHome(): void {
  if (!testHome) return;
  try {
    fs.rmSync(testHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    testHome = null;
  } catch (error) {
    console.warn(`[e2e] Could not remove the test folder ${testHome}: ${String(error)}`);
  }
}

export const config = {
  runner: "local",
  specs: ["./e2e/**/*.e2e.ts"],
  maxInstances: 1,
  capabilities: [
    {
      browserName: "tauri",
      "tauri:options": {
        application: defaultDebugBinary,
      },
    },
  ],
  services: [
    [
      "@wdio/tauri-service",
      {
        appBinaryPath: defaultDebugBinary,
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

  onPrepare: (wdioConfig: { services?: unknown }, capabilities: TauriCapability[]) => {
    // Use a temporary folder for all app data so the test cannot touch the
    // writer's real projects or app data. Tauri resolves the override from
    // the build config, so create the folder before the build.
    testHome = fs.mkdtempSync(path.join(os.tmpdir(), "grimoire-e2e-"));
    // WDIO runs user onComplete hooks before service onComplete stops the app,
    // so clean up on process exit, after the service has stopped it.
    process.once("exit", removeTestHome);
    const blocker = demoProjectDir(testHome);
    // A plain file at the demo folder path makes Load Demo fail with a known
    // reason, while keeping the launch away from user data.
    fs.writeFileSync(blocker, "not a demo folder\n");

    // Build the app with the embedded WebDriver server (#157). The plugin is
    // behind the e2e Cargo feature, so a release build never includes it. Keep
    // the e2e build out of the normal debug target folder.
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
      {
        cwd: rootDir,
        stdio: "inherit",
        env: { ...process.env, CARGO_TARGET_DIR: e2eTargetDir },
      },
    );
    if (build.error || build.status !== 0) {
      removeTestHome();
      if (build.error) throw build.error;
      throw new Error(`The e2e app build failed with exit code ${build.status}.`);
    }

    // Launch a private copy of the built binary and remove the shared build
    // output. A concurrent run then cannot replace the binary this run starts,
    // and no test-enabled executable stays in the target folder.
    const privateBinary = path.join(testHome, "bin", binaryName);
    const builtBinary = path.join(e2eTargetDir, "debug", binaryName);
    fs.mkdirSync(path.dirname(privateBinary), { recursive: true });
    fs.copyFileSync(builtBinary, privateBinary);
    fs.chmodSync(privateBinary, fs.statSync(builtBinary).mode);
    fs.rmSync(builtBinary, { force: true });

    const firstCapability = capabilities[0];
    if (firstCapability?.["tauri:options"]) {
      firstCapability["tauri:options"].application = privateBinary;
    }
    const serviceEntry = Array.isArray(wdioConfig.services) ? wdioConfig.services[0] : undefined;
    if (Array.isArray(serviceEntry) && serviceEntry[1] && typeof serviceEntry[1] === "object") {
      (serviceEntry[1] as { appBinaryPath?: string }).appBinaryPath = privateBinary;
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
};

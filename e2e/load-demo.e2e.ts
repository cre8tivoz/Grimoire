import fs from "node:fs";
import { demoProjectDir } from "./paths.ts";

type Diagnostics = {
  pickerAlert: string | null;
  toasts: string[];
  consoleErrors: string[];
};

type PageState = {
  __grimoireE2e?: {
    toasts: string[];
    consoleErrors: string[];
  };
};

function testHome(): string {
  const home = process.env.GRIMOIRE_E2E_HOME;
  if (!home) {
    throw new Error("GRIMOIRE_E2E_HOME is not set. Run the test with `npm run test:e2e`.");
  }
  return home;
}

async function installDiagnostics(): Promise<void> {
  await browser.execute(() => {
    const win = window as unknown as PageState;
    if (win.__grimoireE2e) return;
    const state = { toasts: [] as string[], consoleErrors: [] as string[] };
    win.__grimoireE2e = state;

    const recordToast = () => {
      const toast = document.querySelector(".toast");
      const text = toast?.textContent?.replace(/\s+/g, " ").trim();
      if (text && !state.toasts.includes(text)) state.toasts.push(text);
    };
    recordToast();
    new MutationObserver(recordToast).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    const originalError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      state.consoleErrors.push(
        args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "),
      );
      originalError(...args);
    };
  });
}

async function readDiagnostics(): Promise<Diagnostics> {
  return browser.execute(() => {
    const win = window as unknown as PageState;
    const alerts = Array.from(document.querySelectorAll(".project-picker-error[role='alert']"));
    const alert = alerts.find((item) => (item.textContent ?? "").includes("Load Demo failed.")) ?? alerts[0];
    return {
      pickerAlert: alert?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      toasts: win.__grimoireE2e?.toasts ?? [],
      consoleErrors: win.__grimoireE2e?.consoleErrors ?? [],
    };
  }) as Promise<Diagnostics>;
}

async function waitFor<T>(
  check: () => Promise<T | false | null | undefined>,
  timeoutMsg: string,
  timeout = 20000,
): Promise<T> {
  let value: T | false | null | undefined;
  try {
    await browser.waitUntil(
      async () => {
        value = await check();
        return Boolean(value);
      },
      { timeout, interval: 250, timeoutMsg },
    );
  } catch (error) {
    const diagnostics = await readDiagnostics().catch((diagnosticsError) => ({
      diagnosticsError: String(diagnosticsError),
    }));
    throw new Error(
      `${timeoutMsg}\nObserved: ${JSON.stringify(diagnostics, null, 2)}\nCause: ${String(error)}`,
    );
  }
  return value as T;
}

describe("Load Demo in the built app (#157)", () => {
  before(async () => {
    // The service checks the active window before each find or click. Without
    // the optional @wdio/tauri-plugin it waits 5 seconds for every check, so
    // mark the window as explicitly chosen once; the service then skips the
    // check for the rest of the session.
    const tauri = (browser as unknown as {
      tauri: { switchWindow: (label: string) => Promise<void> };
    }).tauri;
    await tauri.switchWindow("main").catch((error) => {
      console.warn(`[e2e] Could not mark the main window as active: ${String(error)}`);
    });

    await waitFor(
      async () => (await $('[aria-label="Open or create project"]')).isExisting(),
      "The project picker did not appear.",
    );
    await installDiagnostics();
  });

  it("shows the command error on the picker and in a toast when Load Demo fails", async () => {
    const loadDemo = $('//button[normalize-space()="Load Demo"]');
    await waitFor(async () => (await loadDemo.isExisting()), "The Load Demo button is missing.");
    await loadDemo.click();

    const pickerText = await waitFor(
      async () => {
        for (const alert of await $$(".project-picker-error[role='alert']")) {
          const text = (await alert.getText()).replace(/\s+/g, " ").trim();
          if (text.includes("Load Demo failed.")) return text;
        }
        return false;
      },
      "Load Demo did not show a reason on the picker.",
    );

    const diagnostics = await waitFor(
      async () => {
        const current = await readDiagnostics();
        const toast = current.toasts.find((item) => item.startsWith("Load Demo failed:"));
        return toast ? current : false;
      },
      "Load Demo did not show the failure in a toast.",
    );

    // Record the command error and what the user sees, even when the test
    // passes, so a failed click path in a built app is easy to diagnose.
    console.log(`[e2e] Load Demo picker message: ${pickerText}`);
    console.log(`[e2e] Load Demo toast: ${diagnostics.toasts.join(" | ")}`);
    console.log(`[e2e] Load Demo command errors: ${diagnostics.consoleErrors.join(" | ")}`);

    expect(pickerText).toContain("Grimoire Demo.grimoire");
    expect(pickerText).toContain("is not the Grimoire Demo project");
    const toast = diagnostics.toasts.find((item) => item.startsWith("Load Demo failed:")) ?? "";
    expect(toast).toContain("is not the Grimoire Demo project");
    expect(
      diagnostics.consoleErrors.some(
        (line) =>
          line.includes("demo project open failed") &&
          line.includes("is not the Grimoire Demo project"),
      ),
    ).toBe(true);

    // The picker stays up so the writer can retry.
    expect(await $('[aria-label="Open or create project"]').isExisting()).toBe(true);
    expect(await $('button[aria-label="Create root wing"]').isExisting()).toBe(false);
  });

  it("opens the demo workspace when Retry succeeds", async () => {
    fs.rmSync(demoProjectDir(testHome()), { force: true });

    const retry = $('//button[normalize-space()="Try again"]');
    await waitFor(async () => (await retry.isExisting()), "The Try again button is missing.");
    await retry.click();

    await waitFor(async () => {
      const workspace = await $('button[aria-label="Create root wing"]');
      return (await workspace.isExisting()) && (await workspace.isDisplayed());
    }, "Load Demo did not open the workspace after Try again.");

    expect(await $('[aria-label="Open or create project"]').isExisting()).toBe(false);
    // The demo project tree loaded from the seeded database.
    expect(await $('button[aria-label="Expand The Grimoire"]').isExisting()).toBe(true);
  });
});

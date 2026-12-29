/**
 * WebKitGTK, the engine the Linux app runs on, driven by its own WebDriver
 * inside a sway session that has no screen: nothing shows up on the desktop,
 * and the keys and clicks are real input events.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

const MINI_BROWSER = [
  process.env.WEBKIT_MINIBROWSER,
  "/usr/lib/webkit2gtk-4.1/MiniBrowser",
  "/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser",
  "/usr/lib/aarch64-linux-gnu/webkit2gtk-4.1/MiniBrowser",
  "/usr/libexec/webkit2gtk-4.1/MiniBrowser",
].find((file) => file && fs.existsSync(file));

const inPath = (name) => (process.env.PATH ?? "").split(":").some((dir) => fs.existsSync(path.join(dir, name)));

/** What this machine is missing, or null when it can run. */
export function missing() {
  if (process.platform !== "linux") return "these tests need Linux (WebKitGTK and sway)";
  const lacking = ["sway", "WebKitWebDriver"].filter((name) => !inPath(name));
  if (!MINI_BROWSER) lacking.push("WebKitGTK 4.1's MiniBrowser (or its path in WEBKIT_MINIBROWSER)");
  return lacking.length ? `not installed: ${lacking.join(", ")}` : null;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const KEYS = {
  Enter: "\uE007", Backspace: "\uE003", Tab: "\uE004", Escape: "\uE00C", Delete: "\uE017",
  ArrowLeft: "\uE012", ArrowUp: "\uE013", ArrowRight: "\uE014", ArrowDown: "\uE015",
  Home: "\uE011", End: "\uE010", Ctrl: "\uE009", Alt: "\uE00A", Shift: "\uE008",
};

export async function launch() {
  // Short, and private to this run: it holds the Wayland socket.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-wk-"));
  const log = fs.openSync(path.join(dir, "log"), "a");
  const env = {
    ...process.env,
    XDG_RUNTIME_DIR: dir,
    WLR_BACKENDS: "headless",
    WLR_LIBINPUT_NO_DEVICES: "1",
    WLR_RENDERER: "pixman",
    GDK_BACKEND: "wayland",
    LIBGL_ALWAYS_SOFTWARE: "1",
    WEBKIT_DISABLE_DMABUF_RENDERER: "1",
  };
  // Nothing may find its way to the desktop's own session.
  for (const name of ["WAYLAND_DISPLAY", "DISPLAY", "SWAYSOCK", "HYPRLAND_INSTANCE_SIGNATURE"]) delete env[name];
  const children = [];
  const run = (command, args, extra) =>
    children.push(spawn(command, args, { env: { ...env, ...extra }, stdio: ["ignore", log, log] }));

  let session = "";
  const port = await freePort();
  async function request(method, route, body) {
    const response = await fetch(`http://127.0.0.1:${port}/session${session}${route}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const { value } = await response.json();
    if (value?.error) throw new Error(`${value.error}: ${value.message}`);
    return value;
  }

  async function close() {
    if (session) await request("DELETE", "").catch(() => {});
    for (const child of children.reverse()) child.kill();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  try {
    const config = path.join(dir, "sway.conf");
    fs.writeFileSync(config, "output HEADLESS-1 resolution 1200x900\ndefault_border none\nxwayland disable\n");
    run("sway", ["-c", config]);
    let display;
    for (let i = 0; i < 100 && !display; i++) {
      await sleep(50);
      display = fs.readdirSync(dir).find((name) => /^wayland-\d+$/.test(name));
    }
    if (!display) throw new Error("sway didn't start");
    run("WebKitWebDriver", [`--port=${port}`], { WAYLAND_DISPLAY: display });

    const options = { binary: MINI_BROWSER, args: ["--automation"] };
    const capabilities = { alwaysMatch: { "webkitgtk:browserOptions": options } };
    for (let i = 0; ; i++) {
      try {
        const started = await request("POST", "", { capabilities });
        session = `/${started.sessionId}`;
        return { ...commands(request), version: started.capabilities.browserVersion, close };
      } catch (error) {
        // Refused until the driver is listening.
        if (i === 40 || error.cause?.code !== "ECONNREFUSED") throw error;
        await sleep(100);
      }
    }
  } catch (error) {
    error.message += `\n${fs.readFileSync(path.join(dir, "log"), "utf8").slice(-1500)}`;
    await close();
    throw error;
  }
}

function commands(request) {
  const act = (...actions) => request("POST", "/actions", { actions });
  const keys = (actions) => ({ type: "key", id: "keyboard", actions });
  const down = (value) => ({ type: "keyDown", value });
  const up = (value) => ({ type: "keyUp", value });

  /** Runs an expression in the page and returns its value. */
  async function evaluate(expression) {
    const script = `const done = arguments[arguments.length - 1];
      Promise.resolve().then(() => eval(arguments[0])).then((value) => done({ value }), (e) => done({ error: String(e) }));`;
    const { value, error } = await request("POST", "/execute/async", { script, args: [expression] });
    if (error) throw new Error(`${error} in ${expression}`);
    return value;
  }

  /** "a", "Enter", "Ctrl+Shift+ArrowDown" */
  async function press(combo) {
    const parts = combo === "+" ? ["+"] : combo.split("+");
    const values = parts.map((part) => KEYS[part] ?? part);
    await act(keys([...values.map(down), ...values.reverse().map(up)]));
  }

  return {
    evaluate,
    press,
    async type(text) {
      for (const char of text) await press(char === "\n" ? "Enter" : char);
    },
    async click({ x, y }, modifier) {
      if (modifier) await act(keys([down(KEYS[modifier])]));
      await act({
        type: "pointer",
        id: "mouse",
        parameters: { pointerType: "mouse" },
        actions: [
          { type: "pointerMove", duration: 0, x: Math.round(x), y: Math.round(y) },
          { type: "pointerDown", button: 0 },
          { type: "pointerUp", button: 0 },
        ],
      });
      if (modifier) await act(keys([up(KEYS[modifier])]));
    },
    goto: (url) => request("POST", "/url", { url }),
    screenshot: async () => Buffer.from(await request("GET", "/screenshot"), "base64"),
  };
}

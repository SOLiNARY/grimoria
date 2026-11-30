import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const MIME: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".ico": "image/x-icon",
  ".js": "text/javascript",
  ".json": "application/json",
  ".mjs": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

type StaticServer = { url: string; close: () => Promise<void> };

type BrowserProcess = { child: ChildProcess; directory: string; ws: string };

type CdpMessage = {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message: string };
};

type CdpResult = Record<string, any>;

class Cdp {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: CdpResult) => void; reject: (error: Error) => void }>();
  private readonly socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as CdpMessage;
      if (message.id === undefined) return;
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result ?? {});
    });
  }

  static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    await new Promise<void>((accept, reject) => {
      socket.addEventListener("open", () => accept(), { once: true });
      socket.addEventListener("error", () => reject(new Error("CDP socket failed")), { once: true });
    });
    return new Cdp(socket);
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<CdpResult> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<CdpResult>((resolveSend, rejectSend) => {
      this.pending.set(id, { resolve: resolveSend, reject: rejectSend });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  close(): void {
    this.socket.close();
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds));
}

async function serve(root: string): Promise<StaticServer> {
  const absoluteRoot = resolve(root);
  const server: Server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const file = resolve(absoluteRoot, relative);
    if (!file.startsWith(absoluteRoot)) {
      response.writeHead(403).end("forbidden");
      return;
    }
    try {
      const body = readFileSync(file);
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": MIME[extname(file)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end("not found");
    }
  });
  await new Promise<void>((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => accept());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((accept) => {
        server.close(() => accept());
      }),
  };
}

async function launchBrowser(browserPath: string): Promise<BrowserProcess> {
  const directory = mkdtempSync(join(tmpdir(), "grimoria-bench-"));
  const child = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${directory}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const ws = await new Promise<string>((accept, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("browser start timed out")), 15000);
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        accept(match[1]!);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`browser exited with ${String(code)}`));
    });
  });
  return { child, directory, ws };
}

async function closeBrowser(browser: BrowserProcess): Promise<void> {
  if (browser.child.exitCode === null) {
    browser.child.kill();
    await sleep(2000);
  }
  try {
    rmSync(browser.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Chrome may still hold a profile lock on Windows; the temp directory is disposable.
  }
}

export async function measureStartup(options: {
  dist: string;
  browserPath: string;
  pages: number;
  timeoutMs: number;
}): Promise<Record<string, number> | { error: string }> {
  const server = await serve(options.dist);
  let browser: BrowserProcess | null = null;
  let client: Cdp | null = null;
  const ready: number[] = [];
  const paints: number[] = [];
  try {
    browser = await launchBrowser(options.browserPath);
    client = await Cdp.connect(browser.ws);
    for (let index = 0; index < options.pages + 1; index += 1) {
      const target = await client.send("Target.createTarget", { url: "about:blank" });
      const targetId = String(target.targetId);
      const attached = await client.send("Target.attachToTarget", { targetId, flatten: true });
      const sessionId = String(attached.sessionId);
      await client.send("Page.enable", {}, sessionId);
      await client.send("Runtime.enable", {}, sessionId);
      const start = performance.now();
      await client.send("Page.navigate", { url: server.url }, sessionId);
      let isReady = false;
      while (performance.now() - start < options.timeoutMs) {
        const evaluated = await client.send(
          "Runtime.evaluate",
          {
            expression: "(() => (document.querySelector('#screen')?.textContent ?? '').length > 20)()",
            returnByValue: true,
          },
          sessionId,
        );
        if (evaluated.result?.value === true) {
          isReady = true;
          break;
        }
        await sleep(10);
      }
      if (!isReady) throw new Error(`page ${index} did not become ready`);
      const elapsed = performance.now() - start;
      const paint = await client.send(
        "Runtime.evaluate",
        {
          expression:
            "(() => performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd ?? 0)()",
          returnByValue: true,
        },
        sessionId,
      );
      if (index > 0) {
        ready.push(elapsed);
        paints.push(Number(paint.result?.value ?? 0));
      }
      await client.send("Target.closeTarget", { targetId });
    }
    const sortedReady = [...ready].sort((left, right) => left - right);
    const sortedPaints = [...paints].sort((left, right) => left - right);
    return {
      scope: "js-only",
      wasmLoaded: false,
      samples: ready.length,
      readyMedian: sortedReady[Math.floor(sortedReady.length / 2)]!,
      readyP95: sortedReady[Math.floor(sortedReady.length * 0.95)]!,
      firstPaintMedian: sortedPaints[Math.floor(sortedPaints.length / 2)]!,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    try {
      await client?.send("Browser.close");
    } catch {
      // The browser may already be gone after a failed launch.
    }
    client?.close();
    if (browser) await closeBrowser(browser);
    await server.close();
  }
}

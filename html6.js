(() => {
  "use strict";

  const HTML6_VERSION = "0.3.0-alpha";
  const PYODIDE_VERSION = "0.27.7";
  const PYODIDE_BASE_URL =
    `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

  const state = {
    pyodide: null,
    pyodidePromise: null,
    bootPromise: null,
    status: "loading",
    debugPanel: null,
    debugOutput: null
  };

  const api = {
    version: HTML6_VERSION,
    pyodideVersion: PYODIDE_VERSION,
    get status() { return state.status; },
    get readyState() { return state.status === "ready"; },
    ready: null,
    log,
    debug,
    showDebug,
    hideDebug,
    getPythonVersion
  };

  function stringify(value) {
    if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
    if (typeof value === "string") return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }

  function write(level, ...values) {
    const message = values.map(stringify).join(" ");
    const stamp = new Date().toLocaleTimeString();
    const method = level === "error" ? "error" : level === "debug" ? "debug" : "info";
    console[method](`[HTML6] ${message}`);

    if (state.debugOutput) {
      const row = document.createElement("div");
      row.className = `html6-debug-line html6-debug-${level}`;
      row.textContent = `[${stamp}] ${message}`;
      state.debugOutput.appendChild(row);
      while (state.debugOutput.children.length > 300) {
        state.debugOutput.firstElementChild.remove();
      }
      state.debugOutput.scrollTop = state.debugOutput.scrollHeight;
    }
  }

  function log(...values) { write("info", ...values); }
  function debug(...values) { write("debug", ...values); }

  function setStatus(status, message) {
    state.status = status;
    const node = document.getElementById("engine-status");
    if (node) {
      node.textContent = message || `HTML6 ${status}`;
      node.dataset.html6Status = status;
    }
    debug("Status:", status, message || "");
  }

  function setOutput(message) {
    const node = document.getElementById("output");
    if (node) node.textContent = message;
  }

  function createDebugConsole() {
    if (state.debugPanel) return;

    const panel = document.createElement("section");
    panel.id = "html6-debug-panel";
    panel.setAttribute("aria-label", "HTML6 developer console");
    panel.innerHTML = `
      <header class="html6-debug-header">
        <strong>HTML6 Developer Console</strong>
        <button type="button" id="html6-debug-clear">Clear</button>
      </header>
      <div id="html6-debug-output" aria-live="polite"></div>`;

    const toggle = document.createElement("button");
    toggle.id = "html6-debug-toggle";
    toggle.type = "button";
    toggle.textContent = "HTML6 Debug";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", "html6-debug-panel");
    toggle.addEventListener("click", () => {
      const open = panel.dataset.open !== "true";
      panel.dataset.open = String(open);
      toggle.setAttribute("aria-expanded", String(open));
    });

    document.body.append(toggle, panel);
    document.getElementById("html6-debug-clear").addEventListener("click", () => {
      state.debugOutput.replaceChildren();
    });

    state.debugPanel = panel;
    state.debugOutput = document.getElementById("html6-debug-output");
    log(`HTML6 ${HTML6_VERSION} · Pyodide ${PYODIDE_VERSION}`);
  }

  function showDebug() {
    if (!state.debugPanel) createDebugConsole();
    state.debugPanel.dataset.open = "true";
    document.getElementById("html6-debug-toggle").setAttribute("aria-expanded", "true");
  }

  function hideDebug() {
    if (!state.debugPanel) return;
    state.debugPanel.dataset.open = "false";
    document.getElementById("html6-debug-toggle").setAttribute("aria-expanded", "false");
  }

  function loadPyodideLoader() {
    if (typeof window.loadPyodide === "function") return Promise.resolve();

    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `${PYODIDE_BASE_URL}pyodide.js`;
      script.async = true;
      script.onload = () => typeof window.loadPyodide === "function"
        ? resolve()
        : reject(new Error("Pyodide loader did not expose loadPyodide()."));
      script.onerror = () => reject(new Error("Unable to download the Pyodide loader."));
      document.head.appendChild(script);
    });
  }

  function getPyodide() {
    if (state.pyodide) return Promise.resolve(state.pyodide);
    if (state.pyodidePromise) return state.pyodidePromise;

    state.pyodidePromise = (async () => {
      await loadPyodideLoader();
      state.pyodide = await window.loadPyodide({ indexURL: PYODIDE_BASE_URL });
      log("Pyodide initialized.");
      return state.pyodide;
    })().catch(error => {
      state.pyodidePromise = null;
      throw error;
    });

    return state.pyodidePromise;
  }

  function discoverPscFiles() {
    const nodes = [...document.querySelectorAll('script[type="text/psc"][src]')];
    if (!nodes.length) {
      throw new Error('No .psc entry files found. Add <script type="text/psc" src="./script.psc"></script>.');
    }

    return nodes.map(node => {
      const src = node.getAttribute("src");
      const url = new URL(src, document.baseURI);
      if (!url.pathname.toLowerCase().endsWith(".psc")) {
        throw new Error(`HTML6 expected a .psc file but received: ${src}`);
      }
      if (url.protocol !== "https:" && url.origin !== location.origin) {
        throw new Error(`Cross-origin .psc files must use HTTPS: ${url.href}`);
      }
      return { node, url };
    });
  }

  async function executePscFiles(pyodide) {
    const files = discoverPscFiles();

    for (const { node, url } of files) {
      if (node.dataset.html6Executed === "true") continue;

      setStatus("loading", `Loading ${url.pathname.split("/").pop()}…`);
      log("Fetching Python script:", url.href);

      const response = await fetch(url.href, {
        credentials: url.origin === location.origin ? "same-origin" : "omit"
      });

      if (!response.ok) {
        throw new Error(`Failed to load ${url.pathname}: HTTP ${response.status}`);
      }

      const source = await response.text();
      if (!source.trim()) throw new Error(`${url.pathname} is empty.`);

      try {
        await pyodide.runPythonAsync(source);
      } catch (error) {
        throw new Error(`Python error in ${url.pathname}: ${error.message}`, { cause: error });
      }

      // Mark only after successful execution; a failed file can be retried.
      node.dataset.html6Executed = "true";
      log("Executed:", url.pathname);
    }
  }

  async function boot() {
    if (state.bootPromise) return state.bootPromise;

    state.bootPromise = (async () => {
      const button = document.getElementById("transform-button");
      if (button) button.disabled = true;

      setStatus("loading", "Initializing HTML6 Python runtime…");
      setOutput("Loading HTML6 Python Engine...");
      createDebugConsole();

      try {
        const pyodide = await getPyodide();
        await executePscFiles(pyodide);

        const pythonVersion = pyodide.runPython("import sys; sys.version.split()[0]");
        setStatus("ready", `HTML6 ${HTML6_VERSION} ready · Python ${pythonVersion}`);
        log("All .psc scripts executed successfully.");
        return api;
      } catch (error) {
        state.bootPromise = null;
        setStatus("error", `HTML6 failed: ${error.message}`);
        setOutput(`HTML6 could not start: ${error.message}`);
        write("error", error);
        showDebug();
        throw error;
      }
    })();

    // A failed boot can be retried by calling HTML6.start() after fixing the cause.
    state.bootPromise.catch(() => {});
    return state.bootPromise;
  }

  function getPythonVersion() {
    if (!state.pyodide) throw new Error("Python is not ready. Await HTML6.ready first.");
    return state.pyodide.runPython("import sys; sys.version.split()[0]");
  }

  api.start = () => {
    api.ready = boot();
    return api.ready;
  };

  window.HTML6 = api;

  function startAutomatically() {
    api.start().catch(() => {});
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startAutomatically, { once: true });
  } else {
    startAutomatically();
  }
})();

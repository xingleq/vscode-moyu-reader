"use strict";

(() => {
  if (typeof window.acquireVsCodeApi !== "function") return;
  const vscode = window.acquireVsCodeApi();
  const listeners = new Set();
  const fileRequests = new Map();
  let nextFileReq = 1;

  function decodeBase64Bytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  window.addEventListener("message", event => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "host-message" && typeof msg.text === "string") {
      for (const listener of listeners) {
        try { listener(msg.text); } catch { /* ignore individual listener failure */ }
      }
      return;
    }
    if (msg.type === "open-file-result") {
      const task = fileRequests.get(msg.reqId);
      if (!task) return;
      fileRequests.delete(msg.reqId);
      if (msg.error) {
        task.reject(new Error(msg.error));
      } else if (!msg.file) {
        task.resolve(null);
      } else {
        task.resolve({ name: msg.file.name, data: decodeBase64Bytes(msg.file.base64) });
      }
    }
  });

  window.openidea = {
    host: "vscode",
    postMessage(text) {
      vscode.postMessage({ type: "rpc", text: String(text) });
    },
    onMessage(handler) {
      if (typeof handler === "function") listeners.add(handler);
      return () => listeners.delete(handler);
    },
    openFile(options = {}) {
      const reqId = nextFileReq++;
      return new Promise((resolve, reject) => {
        fileRequests.set(reqId, { resolve, reject });
        vscode.postMessage({ type: "open-file", reqId, options });
      });
    },
  };
})();

// What the browser does for the application's files (crates/bf-fs): keeping
// them, and exchanging them with the device.

const DATABASE = "files";

// Opened for each use: iPadOS drops the connection of a page left in the
// background.
function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DATABASE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction(mode, run) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(DATABASE, mode, { durability: "strict" });
      const result = run(t.objectStore(DATABASE));
      t.oncomplete = () => resolve(result);
      t.onabort = t.onerror = () => reject(t.error ?? new Error("storage refused"));
    });
  } finally {
    db.close();
  }
}

// Every file kept: [path, bytes or null for a folder, date modified].
export async function load() {
  const [keys, values] = await transaction("readonly", (files) =>
    [files.getAllKeys(), files.getAll()]);
  return keys.result.map((path, i) =>
    [path, values.result[i].bytes, values.result[i].modified]);
}

// Keeps the changes, the whole of them or none: as `load` gives them, or
// [path] alone for what is gone.
export async function store(changes) {
  await transaction("readwrite", (files) => {
    for (const [path, bytes, modified] of changes) {
      if (bytes === undefined) files.delete(path);
      else files.put({ bytes, modified }, path);
    }
  });
  // Not to be erased when the device lacks room.
  navigator.storage?.persist?.().catch(() => {});
}

// `act` needs the user's tap: where the browser no longer counts the one
// that led here, a button asks for another. Null if it is dismissed.
export async function onTap(label, act) {
  try {
    return await act();
  } catch (e) {
    if (e.name !== "NotAllowedError" && e.name !== "SecurityError") throw e;
  }
  return new Promise((resolve, reject) => {
    const veil = document.createElement("div");
    veil.className = "ask";
    const button = document.createElement("button");
    button.textContent = label;
    veil.append(button);
    veil.onclick = (event) => {
      veil.remove();
      if (event.target === button) act().then(resolve, reject);
      else resolve(null);
    };
    document.body.append(veil);
  });
}

// A file the user picks: [name, bytes], or null.
export function pick() {
  return onTap("Choose a file…", () => new Promise((resolve, reject) => {
    // Any type: iPadOS would grey out an extension it does not know.
    const input = document.createElement("input");
    input.type = "file";
    input.hidden = true;
    const end = (result) => { input.remove(); resolve(result); };
    input.oncancel = () => end(null);
    input.onchange = () => {
      const file = input.files[0];
      if (!file) return end(null);
      input.remove();
      file.arrayBuffer().then(
        (bytes) => resolve([file.name, new Uint8Array(bytes)]), reject);
    };
    document.body.append(input);
    try {
      input.showPicker();
    } catch (e) {
      input.remove();
      reject(e);
    }
  }));
}

// Gives a file to the device; false if the user does not want it.
export async function give(name, bytes) {
  try {
    return await onTap(`Export ${name}`, () => write(name, bytes)) ?? false;
  } catch (e) {
    if (e.name === "AbortError") return false;
    throw e;
  }
}

async function write(name, bytes) {
  if (globalThis.showSaveFilePicker) {
    const handle = await showSaveFilePicker({ suggestedName: name });
    const out = await handle.createWritable();
    await out.write(bytes);
    await out.close();
    return true;
  }
  const file = new File([bytes], name, { type: "application/octet-stream" });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] });
    return true;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  return true;
}

// The user's Google Drive, as crates/bf-fs (cloud.rs) uses it. The access
// asked for (drive.file) is to the files Blade makes itself; the token stays
// in memory.
import { onTap } from "./platform.js";

const CLIENT = "39389694349-aeo60b29v413jqtu7e3hcq4smuggg9st.apps.googleusercontent.com";
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const API = "https://www.googleapis.com";
const FOLDER = "Blade";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
// The account last used: whom to sign in again without asking.
const KNOWN = "google-account";
// Asked again a little before Google refuses the token.
const MARGIN_MS = 60_000;
// Past this, an exchange is given up.
const TIMEOUT_MS = 600_000;

let token = null;
let expires = 0;
let account = null;
let library = null;

export function driveKnown() {
  return localStorage.getItem(KNOWN) !== null;
}

export function driveReady() {
  return token !== null && Date.now() < expires;
}

export function deviceName() {
  const { userAgent, maxTouchPoints } = navigator;
  const iPad = /iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  return iPad ? "iPad" : "browser";
}

// Google's library, loaded for those who sign in only.
function load() {
  library ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.onload = () => resolve(google.accounts.oauth2);
    script.onerror = () => {
      script.remove();
      library = null;
      reject(new Error("out of reach (offline?)"));
    };
    document.head.append(script);
  });
  return library;
}

// Ready for the tap that will open the popup.
if (driveKnown()) load().catch(() => {});

// The account; null if the user does not sign in.
export async function driveConnect() {
  if (driveReady()) return account;
  const oauth2 = await load();
  const answer = await onTap("Sign in to Google Drive", () => ask(oauth2));
  if (!answer) return null;
  if (!oauth2.hasGrantedAllScopes(answer, SCOPE)) {
    throw new Error("the access to Blade's files was not given");
  }
  token = answer.access_token;
  expires = Date.now() + answer.expires_in * 1000 - MARGIN_MS;
  try {
    const { user } = await json("/drive/v3/about?fields=user(permissionId,emailAddress)");
    account = user.permissionId;
    localStorage.setItem(KNOWN, user.emailAddress ?? "");
  } catch (e) {
    token = null;
    throw e;
  }
  return account;
}

// Google's popup: its answer, or null if it is closed.
function ask(oauth2) {
  return new Promise((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: CLIENT,
      scope: SCOPE,
      prompt: "",
      login_hint: localStorage.getItem(KNOWN) ?? "",
      callback: (answer) => {
        if (answer.error === "access_denied") resolve(null);
        else if (answer.error) reject(new Error(answer.error_description ?? answer.error));
        else resolve(answer);
      },
      error_callback: (e) => {
        if (e.type === "popup_closed") resolve(null);
        else if (e.type === "popup_failed_to_open") {
          reject(new DOMException("a tap is needed", "NotAllowedError"));
        } else reject(new Error(e.message ?? e.type));
      },
    });
    client.requestAccessToken();
  });
}

async function call(url, options = {}) {
  let answer;
  try {
    answer = await fetch(url.startsWith("/") ? API + url : url, {
      ...options,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new Error("out of reach, will go with the next save (offline?)");
  }
  if (answer.ok) return answer;
  if (answer.status === 401) token = null;
  const said = await answer.json().catch(() => null);
  const error = new Error(answer.status === 401
    ? "signed out; File → Sync with Google Drive signs in again"
    : said?.error?.message ?? `error ${answer.status}`);
  error.status = answer.status;
  throw error;
}

const json = async (url, options) => (await call(url, options)).json();

// Every file matching the query, oldest first.
async function find(q, fields) {
  const files = [];
  let page = "";
  do {
    const query = new URLSearchParams({
      q: `${q} and trashed=false`, fields: `nextPageToken,files(${fields})`,
      orderBy: "createdTime", pageSize: "1000", ...(page && { pageToken: page }),
    });
    const answer = await json("/drive/v3/files?" + query);
    files.push(...answer.files);
    page = answer.nextPageToken;
  } while (page);
  return files;
}

async function folder() {
  const [known] = await find(`name='${FOLDER}' and mimeType='${FOLDER_TYPE}'`, "id");
  if (known) return known.id;
  const made = await json("/drive/v3/files?fields=id", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: FOLDER, mimeType: FOLDER_TYPE }),
  });
  return made.id;
}

// Google computes it some time after an upload: until then, from its bytes.
async function hash(file) {
  if (file.sha256Checksum) return file.sha256Checksum;
  const digest = await crypto.subtle.digest("SHA-256", await driveGet(file.id));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// [id, name, SHA-256] of each file of the folder.
export async function driveList() {
  const files = await find(`'${await folder()}' in parents and mimeType!='${FOLDER_TYPE}'`,
    "id,name,sha256Checksum");
  return Promise.all(files.map(async (f) => [f.id, f.name, await hash(f)]));
}

export async function driveGet(id) {
  const answer = await call(`/drive/v3/files/${id}?alt=media`);
  return new Uint8Array(await answer.arrayBuffer());
}

export async function driveHash(id) {
  try {
    const file = await json(`/drive/v3/files/${id}?fields=id,sha256Checksum,trashed`);
    return file.trashed ? "" : await hash(file);
  } catch (e) {
    if (e.status === 404) return "";
    throw e;
  }
}

// Writes the file `id`, a new one if it is empty: whole or not at all (a
// resumable upload only counts once its last byte is there). Its id.
export async function drivePut(id, name, bytes) {
  const type = "application/octet-stream";
  const meta = id ? {} : { name, mimeType: type, parents: [await folder()] };
  const asked = await call(
    `/upload/drive/v3/files${id ? "/" + id : ""}?uploadType=resumable&fields=id`,
    {
      method: id ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json", "X-Upload-Content-Type": type },
      body: JSON.stringify(meta),
    },
  );
  const file = await json(asked.headers.get("Location"), { method: "PUT", body: bytes });
  return file.id;
}

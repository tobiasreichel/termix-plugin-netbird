import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const HINTS = {
  DEVELOPER_MODE_OFF:
    "Turn on Plugin developer mode in Settings, General, then save again.",
  SIGNED_ONLY:
    "The server sets TERMIX_REQUIRE_SIGNED_PLUGINS, so it never installs unsigned files.",
  BUNDLED_ID: "That id ships with Termix. Use a different id while developing.",
  ALREADY_INSTALLED:
    "Uninstall the copy installed from the registry first, then save again.",
};

const server = (process.env.TERMIX_SERVER_URL ?? "").replace(/\/+$/, "");
const key = process.env.TERMIX_API_KEY ?? "";
const files = process.argv.slice(2).filter((file) => file.endsWith(".tmxplug"));

if (!server || !key) {
  console.error("TERMIX_SERVER_URL and TERMIX_API_KEY are required.");
  process.exit(1);
}
if (files.length !== 1) {
  console.error("Pass the one .tmxplug to install.");
  process.exit(1);
}

const body = readFileSync(files[0]);
if (body.length < 4 || body[0] !== 0x1f || body[1] !== 0x8b) {
  console.error("That file is not a plugin package.");
  process.exit(1);
}

const auth = { Authorization: `Bearer ${key}` };
const { id, version } = packageIdentity(files[0]);

try {
  const preview = await post(`${server}/plugins/upload`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/octet-stream" },
    body,
  });
  const result = await post(
    `${server}/plugins/upload/${preview.token}/install`,
    {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ capabilities: preview.capabilities ?? [] }),
    },
  );
  console.log(
    `installed ${result.id}@${result.version} on ${server} (${result.state})`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : "Install failed.");
  process.exit(1);
}

// The server's proxy can time out while the install finishes. A 504 still
// counts when that version is active afterwards.
async function post(url, init) {
  try {
    return await request(url, init);
  } catch (error) {
    if (error instanceof HttpError && error.status === 504) {
      if (await isActive(id, version)) {
        console.log(`installed ${id}@${version} on ${server} (active)`);
        process.exit(0);
      }
    }
    throw error;
  }
}

function packageIdentity(file) {
  const text = execFileSync("tar", ["-xOzf", file, "manifest.json"], {
    encoding: "utf8",
  });
  const manifest = JSON.parse(text);
  if (!manifest.id || !manifest.version) {
    throw new Error("The package has no id or version.");
  }
  return { id: manifest.id, version: manifest.version };
}

async function isActive(pluginId, pluginVersion) {
  const list = await request(`${server}/plugins`, { headers: auth });
  return (
    Array.isArray(list) &&
    list.some(
      (plugin) =>
        plugin.id === pluginId &&
        plugin.version === pluginVersion &&
        plugin.state === "active" &&
        !plugin.lastError,
    )
  );
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(url, init) {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { error: text.slice(0, 200) };
  }
  if (!response.ok) {
    const code = payload?.code;
    const hint = code && HINTS[code] ? ` ${HINTS[code]}` : "";
    throw new HttpError(
      response.status,
      `${response.status} ${payload?.error ?? response.statusText}.${hint}`,
    );
  }
  return payload;
}

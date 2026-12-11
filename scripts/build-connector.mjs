import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const goVersion = "1.26.10";

mkdirSync(path.join(root, "dist"), { recursive: true });

const go = ensureGo();
const built = spawnSync(
  go,
  [
    "build",
    "-trimpath",
    "-mod=readonly",
    "-ldflags",
    "-s -w",
    "-o",
    path.join(root, "dist", "termix-netbird"),
    ".",
  ],
  {
    cwd: path.join(root, "connector"),
    stdio: "inherit",
    env: { ...process.env, CGO_ENABLED: "0" },
  },
);
if (built.status !== 0) process.exit(built.status ?? 1);

chmodSync(path.join(root, "dist", "termix-netbird"), 0o755);
copyFileSync(
  path.join(root, "connector", "NETBIRD-LICENSE"),
  path.join(root, "dist", "netbird-LICENSE.txt"),
);

function ensureGo() {
  const candidates = [
    process.env.GO,
    "/tmp/gotoolchain/go/bin/go",
    "go",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (goIsNewEnough(bin)) return bin;
  }
  const arch = process.arch === "arm64" ? "arm64" : "amd64";
  const dest = "/tmp/gotoolchain";
  const bin = path.join(dest, "go", "bin", "go");
  if (!existsSync(bin)) {
    const archive = "/tmp/go.tgz";
    const url = `https://go.dev/dl/go${goVersion}.linux-${arch}.tar.gz`;
    const downloaded = spawnSync("curl", ["-fsSL", "-o", archive, url], {
      stdio: "inherit",
    });
    if (downloaded.status !== 0) {
      throw new Error(`Could not download Go ${goVersion}`);
    }
    mkdirSync(dest, { recursive: true });
    const unpacked = spawnSync("tar", ["-C", dest, "-xzf", archive], {
      stdio: "inherit",
    });
    if (unpacked.status !== 0) throw new Error("Could not unpack Go");
  }
  return bin;
}

function goIsNewEnough(bin) {
  const result = spawnSync(bin, ["env", "GOVERSION"], { encoding: "utf8" });
  if (result.status !== 0) return false;
  const match = /go1\.(\d+)/.exec(result.stdout);
  return match !== null && Number(match[1]) >= 26;
}

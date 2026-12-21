// 回归夹具的形象目录（形象格式对齐 Codex Pets，设计稿 7.9）。给页面服务加两条
// 只在回归里存在的地址，桩的 list_pets / read_pet_sheet 取它们来应答：
//
//   GET /__regress_pets/index.json       list_pets 的负载：仓库 pets/ 下的包在前
//                                        （builtin: true），测试形象在后
//   GET /__regress_pets/<id>/sheet       那只形象的图片字节
//
// 仓库没有 @types/node，Node 相关代码只放在这个 .mjs 里（同 shell-runner.mjs）。
// 类型见 pets-server.d.mts。这里不校验：哪些包会被拒、为什么，是 Rust 那边
// 的钉（src-tauri/src/pets.rs）管的事，所以 rejected 恒为空。

import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // <repo>/src/regress
const REPO = join(HERE, "..", "..");
const PREFIX = "/__regress_pets/";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 读图片头判断种类，与 Rust 的 image_dims 同判：`image/png` 或 `image/webp` */
function mimeOf(file) {
  const head = Buffer.alloc(12);
  const fd = openSync(file, "r");
  try {
    readSync(fd, head, 0, 12, 0);
  } finally {
    closeSync(fd);
  }
  if (head.subarray(0, 8).equals(PNG_MAGIC)) return "image/png";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") {
    return "image/webp";
  }
  throw new Error(`${file} is neither a PNG nor a WebP`);
}

/** 列出两个目录下的包。清单缺 id 或 displayName 时用目录名，与 Rust 同序 */
function listPacks() {
  const out = [];
  for (const [root, builtin] of [
    [join(REPO, "pets"), true],
    [join(HERE, "fixtures", "pets"), false],
  ]) {
    for (const name of readdirSync(root).sort()) {
      const dir = join(root, name);
      if (!statSync(dir).isDirectory()) continue;
      const manifest = JSON.parse(readFileSync(join(dir, "pet.json"), "utf8"));
      const sheet = join(dir, manifest.spritesheetPath ?? "spritesheet.webp");
      out.push({
        id: manifest.id ?? name,
        displayName: manifest.displayName ?? manifest.id ?? name,
        builtin,
        sheetType: mimeOf(sheet),
        spriteVersionNumber: manifest.spriteVersionNumber ?? 1,
        animations: manifest.animations ?? null,
        sheet,
      });
    }
  }
  return out;
}

function send(res, type, body) {
  res.statusCode = 200;
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

/** Vite 插件：夹具启动页面服务时挂上（fixture.ts 的 startVite） */
export function petsServerPlugin() {
  const packs = listPacks();
  const payload = JSON.stringify({
    pets: packs.map(({ sheet, ...info }) => info),
    rejected: [],
  });
  return {
    name: "regress-pets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const { pathname } = new URL(req.url, "http://127.0.0.1");
        if (!pathname.startsWith(PREFIX)) return next();
        if (req.method !== "GET") {
          res.statusCode = 405;
          res.end();
          return;
        }
        if (pathname === `${PREFIX}index.json`) {
          send(res, "application/json", payload);
          return;
        }
        const match = /^([^/]+)\/sheet$/.exec(pathname.slice(PREFIX.length));
        const pack = match && packs.find((p) => p.id === decodeURIComponent(match[1]));
        if (!pack) {
          res.statusCode = 404;
          res.end();
          return;
        }
        send(res, pack.sheetType, readFileSync(pack.sheet));
      });
    },
  };
}

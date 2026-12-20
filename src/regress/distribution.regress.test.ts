import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { RegressBlockedError } from "./fixture";
import {
  flipByte,
  isDarwin,
  mktmp,
  pathJoin,
  readFile,
  removeDir,
  repoRoot,
  run,
  runScript,
  shellPath,
  startProcess,
  writeFile,
  type ShellResult,
} from "./shell-runner.mjs";

// 分发脚本的回归钉（spec.md §2 分发约束）。脚本判定的是产物与发版流程，
// 夹不到的失败模式见 plan 的 Review Focus。

interface BundleOpts {
  /** macho：链接器签名的 Mach-O；macho-unsigned：编完再把签名剥掉；script：shell 脚本 */
  executable: "macho" | "macho-unsigned" | "script";
  /** Contents/MacOS 下的文件名，默认 cc-pets */
  exeName?: string;
  /** executable 为 script 时的脚本正文，默认一启动就退出 */
  scriptBody?: string;
  /** false 时不打 dmg，返回空串（冒烟的钉只需要 .app；打一次 dmg 要四五秒） */
  dmg?: boolean;
  /** 镜像打出来之后、夹具收尾之前跑一段：用来造出「子系统还挂着镜像」的状态 */
  afterCreate?: (dmg: string) => Promise<void>;
  /** 打完之后等系统放掉镜像的秒数，默认 20（钉把它调短） */
  settleSeconds?: number;
}

// 自造假包：签名状态与真实产物同级（链接器签名的 Mach-O），版本 9.9.9。
// 返回 dmg 路径；.app 留在 <dir>/stage/cc-pets.app。
async function makeBundle(dir: string, opts: BundleOpts): Promise<string> {
  const exeName = opts.exeName ?? "cc-pets";
  const app = pathJoin(dir, "stage", "cc-pets.app");
  await run("/bin/mkdir", ["-p", pathJoin(app, "Contents", "MacOS")]);
  writeFile(
    pathJoin(app, "Contents", "Info.plist"),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<plist version="1.0"><dict>',
      "<key>CFBundleIdentifier</key><string>com.sora.cc-pets</string>",
      "<key>CFBundleShortVersionString</key><string>9.9.9</string>",
      "<key>LSMinimumSystemVersion</key><string>13.0</string>",
      `<key>CFBundleExecutable</key><string>${exeName}</string>`,
      "</dict></plist>",
      "",
    ].join("\n"),
  );
  const exe = pathJoin(app, "Contents", "MacOS", exeName);
  if (opts.executable === "macho" || opts.executable === "macho-unsigned") {
    writeFile(pathJoin(dir, "main.c"), "int main(void){return 0;}\n");
    await run("/usr/bin/cc", ["-o", exe, pathJoin(dir, "main.c")]);
    if (opts.executable === "macho-unsigned") {
      await run("/usr/bin/codesign", ["--remove-signature", exe]);
    }
  } else {
    writeFile(exe, opts.scriptBody ?? "#!/bin/sh\nexit 1\n");
    await run("/bin/chmod", ["+x", exe]);
  }
  if (opts.dmg === false) return "";
  const dmg = pathJoin(dir, "cc-pets_9.9.9_aarch64.dmg");
  // 经仓库里的 hdiutil 小库来打，打完等子系统把它放掉：runner 上实测，hdiutil create 退出 0
  // 之后镜像偶尔还挂在系统里，不先放掉，下一步的校验会一直撞上 Resource temporarily unavailable
  const created = await run(
    "bash",
    [
      "-c",
      'source scripts/lib/hdiutil.sh; stale_image="$2"; hdiutil_retry hdiutil create -volname cc-pets -srcfolder "$1" -ov -format UDZO -quiet "$2"',
      "fixture",
      pathJoin(dir, "stage"),
      dmg,
    ],
    { cwd: repoRoot(), timeoutMs: 120_000 },
  );
  if (created.code === 0) {
    if (opts.afterCreate) await opts.afterCreate(dmg);
    const settled = await run(
      "bash",
      ["-c", 'source scripts/lib/hdiutil.sh; settle_image "$1" "$2"', "fixture", dmg, String(opts.settleSeconds ?? 20)],
      { cwd: repoRoot(), timeoutMs: 60_000 },
    );
    if (settled.code !== 0) created.code = settled.code;
  }
  // 夹具本身是前提：镜像没打出来、或者打出来却没被放掉，都不是产品失败，判阻塞
  if (created.code !== 0) {
    const info = await run("/usr/bin/hdiutil", ["info"]);
    throw new RegressBlockedError(
      `假包镜像没打出来，或者打出来后磁盘映像子系统没放掉它（退出 ${created.code}）：${created.stderr.trim()}\n--- 此刻 hdiutil info ---\n${info.stdout.trim()}`,
    );
  }
  return dmg;
}

const lastLine = (s: string): string => s.trimEnd().split("\n").pop() ?? "";

// verify-bundle 的钉共用：退出码符合预期，且输出里有 D<id> ok（通过）或末行是
// FAILED D<id>（失败）。对不上时把脚本输出、hdiutil 此刻的原话和挂载情况一起带进
// 断言信息——CI 的 runner 上见过原因不明的偶发「镜像校验不通过」，本机复现不出来，
// 得让失败自己说话。
async function expectExit(r: ShellResult, code: number, id: string, dmg: string): Promise<void> {
  const line = lastLine(r.stdout);
  const asExpected = code === 0 ? r.stdout.includes(`${id} ok`) : line.startsWith(`FAILED ${id}`);
  if (r.code === code && asExpected) return;
  const again = await run("/usr/bin/hdiutil", ["verify", dmg]);
  const info = await run("/usr/bin/hdiutil", ["info"]);
  throw new Error(
    [
      `期望退出 ${code} 且${code === 0 ? `输出含 ${id} ok` : `末行是 FAILED ${id}`}；实际退出 ${r.code}，末行：${line || "<空>"}`,
      "--- 脚本输出 ---",
      r.stdout.trim(),
      r.stderr.trim(),
      `--- 此刻 hdiutil verify 的结果（退出 ${again.code}）---`,
      again.stdout.trim(),
      again.stderr.trim(),
      "--- 此刻 hdiutil info ---",
      info.stdout.trim(),
    ].join("\n"),
  );
}

// CI 的 runner 上实测（2026-12-19，三次运行中两次）：hdiutil 偶发报
// 「Resource temporarily unavailable」（verify、attach）与「Resource busy」（刚挂上就
// 卸载）。那是磁盘映像服务的瞬时争用，不是镜像坏了。只对这两类报错退避重试，
// 别的报错必须立刻判失败；卸载失败不能悄悄留下一个挂着的镜像。
// 假 hdiutil：指定子命令的前 times 次调用失败并打印 message，之后交给真的
async function stubHdiutil(
  name: string,
  cmd: string,
  times: number,
  message: string,
): Promise<{ dir: string; log: string; env: Record<string, string> }> {
  const dir = pathJoin(tmp, `stub-hdiutil-${name}`);
  const log = pathJoin(dir, "calls.log");
  await run("/bin/mkdir", ["-p", dir]);
  writeFile(
    pathJoin(dir, "hdiutil"),
    [
      "#!/bin/sh",
      'cmd="$1"; shift',
      'echo "$cmd" >> "$STUB_LOG"',
      'seen=$(grep -c "^$FAIL_CMD$" "$STUB_LOG")',
      'if [ "$cmd" = "$FAIL_CMD" ] && [ "$seen" -le "$FAIL_TIMES" ]; then',
      '  echo "$FAIL_MSG" >&2',
      "  exit 1",
      "fi",
      'exec /usr/bin/hdiutil "$cmd" "$@"',
      "",
    ].join("\n"),
  );
  await run("/bin/chmod", ["+x", pathJoin(dir, "hdiutil")]);
  return {
    dir,
    log,
    env: {
      STUB_LOG: log,
      FAIL_CMD: cmd,
      FAIL_TIMES: String(times),
      FAIL_MSG: message,
      // 退避单位调短：钉不等真的秒级退避
      HDIUTIL_RETRY_BASE: "0.05",
    },
  };
}
const calls = async (log: string, cmd: string): Promise<number> =>
  readFile(log).split("\n").filter((l) => l === cmd).length;

// 冒烟用的假应用：写下 app started 那一行，然后一直睡着
const startedSleeper = [
  "#!/bin/sh",
  'mkdir -p "$HOME/Library/Logs/cc-pets"',
  "echo \"[$(date '+%Y-%m-%d %H:%M:%S').000] app started\" > \"$HOME/Library/Logs/cc-pets/debug.log\"",
  "exec /bin/sleep 30",
  "",
].join("\n");

let tmp = "";
let goodDmg = "";

beforeAll(async () => {
  if (!isDarwin()) throw new RegressBlockedError("分发脚本的钉需要 macOS（hdiutil、codesign）");
  // 没装命令行工具的机器上，cc 会弹系统安装框。先确认，弹框不是我们要的。
  if ((await run("/usr/bin/xcode-select", ["-p"])).code !== 0) {
    throw new RegressBlockedError("自造假包需要 Xcode 命令行工具");
  }
  tmp = mktmp("cc-pets-dist-");
  goodDmg = await makeBundle(pathJoin(tmp, "good"), { executable: "macho" });
}, 120_000);

afterAll(() => {
  if (tmp) removeDir(tmp);
});

// 一枚镜像现在挂没挂在系统上（只看 image-path 那一行）
const attachedTo = async (dmg: string): Promise<boolean> =>
  (await run("/usr/bin/hdiutil", ["info"])).stdout
    .split("\n")
    .some((l) => l.startsWith("image-path") && l.includes(dmg));

// 每枚钉跑完，临时目录下的镜像都不该还挂在系统上：留着会让后面的 hdiutil 调用连锁失败
// （runner 上实测）。发现残留先替它卸掉，再判这枚钉失败
afterEach(async () => {
  if (!tmp) return;
  const mine = (await run("/usr/bin/hdiutil", ["info"])).stdout
    .split("\n")
    .filter((l) => l.startsWith("image-path") && l.includes(tmp))
    .map((l) => l.slice(l.indexOf(": ") + 2));
  if (mine.length === 0) return;
  for (const image of mine) {
    await run("bash", ["-c", 'source scripts/lib/hdiutil.sh; detach_image "$1"', "fixture", image], { cwd: repoRoot() });
  }
  throw new Error(`这枚钉跑完还挂着 ${mine.length} 个测试用镜像，没卸干净（已替它卸掉）：\n${mine.join("\n")}`);
}, 30_000);

describe("check-node-version.sh", () => {
  it.each(["20.19.0", "22.12.0", "24.0.0", "26.1.0", "v24.15.0"])("accepts %s", async (v) => {
    expect((await runScript("check-node-version.sh", [v])).code).toBe(0);
  });

  it.each(["18.20.0", "20.18.0", "21.14.0", "22.11.0"])("rejects %s and names the requirement", async (v) => {
    const r = await runScript("check-node-version.sh", [v]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("20.19.0");
  });

  it.each(["abc", "22", "22.12", "22.12.0.1"])("treats %s as malformed", async (v) => {
    expect((await runScript("check-node-version.sh", [v])).code).toBe(2);
  });

  it("no argument is a usage error", async () => {
    expect((await runScript("check-node-version.sh", [])).code).toBe(2);
  });
});

describe("verify-bundle.sh", () => {
  it("passes a bundle on par with the real artifact: D1 D2 D3", async () => {
    const r = await runScript("verify-bundle.sh", [goodDmg, "9.9.9"]);
    await expectExit(r, 0, "D3", goodDmg);
    expect(r.stdout).toContain("D1 ok");
    expect(r.stdout).toContain("D2 ok");
  }, 60_000);

  it("D1: a missing image fails", async () => {
    const dmg = pathJoin(tmp, "nope.dmg");
    const r = await runScript("verify-bundle.sh", [dmg, "9.9.9"]);
    await expectExit(r, 1, "D1", dmg);
  }, 60_000);

  it("D1: one flipped byte inside the image fails", async () => {
    const dir = pathJoin(tmp, "corrupt");
    await run("/bin/mkdir", ["-p", dir]);
    const bad = pathJoin(dir, "cc-pets_9.9.9_aarch64.dmg");
    await run("/bin/cp", [goodDmg, bad]);
    flipByte(bad, 4096);
    const r = await runScript("verify-bundle.sh", [bad, "9.9.9"]);
    await expectExit(r, 1, "D1", bad);
  }, 60_000);

  it("D2: an executable without any signature fails", async () => {
    const dmg = await makeBundle(pathJoin(tmp, "script"), { executable: "script" });
    const r = await runScript("verify-bundle.sh", [dmg, "9.9.9"]);
    await expectExit(r, 1, "D2", dmg);
  }, 60_000);

  // 上一枚在「不是 Mach-O」那里就倒了，走不到签名检查。这一枚是真正的
  // Mach-O、只是签名被剥掉——只有签名检查能拦住它。
  it("D2: a Mach-O whose signature was stripped fails", async () => {
    const dmg = await makeBundle(pathJoin(tmp, "unsigned"), { executable: "macho-unsigned" });
    const r = await runScript("verify-bundle.sh", [dmg, "9.9.9"]);
    await expectExit(r, 1, "D2", dmg);
  }, 60_000);

  it("D3: a version mismatch fails and names both versions", async () => {
    const r = await runScript("verify-bundle.sh", [goodDmg, "1.0.0"]);
    await expectExit(r, 1, "D3", goodDmg);
    expect(r.stdout).toContain("1.0.0");
    expect(r.stdout).toContain("9.9.9");
  }, 60_000);

  it("D4: the checksum file must match the image", async () => {
    const sums = pathJoin(tmp, "SHA256SUMS");
    const sha = (await run("/usr/bin/shasum", ["-a", "256", goodDmg])).stdout.split(/\s+/)[0];
    writeFile(sums, `${sha}  cc-pets_9.9.9_aarch64.dmg\n`);
    const ok = await runScript("verify-bundle.sh", [goodDmg, "9.9.9", "--sums", sums]);
    await expectExit(ok, 0, "D4", goodDmg);
    writeFile(sums, `${"0".repeat(64)}  cc-pets_9.9.9_aarch64.dmg\n`);
    const bad = await runScript("verify-bundle.sh", [goodDmg, "9.9.9", "--sums", sums]);
    await expectExit(bad, 1, "D4", goodDmg);
  }, 60_000);
});

describe("smoke-launch.sh", () => {
  it("D5: a process that logs app started and stays alive passes, then is cleaned up", async () => {
    const dir = pathJoin(tmp, "smoke-ok");
    await makeBundle(dir, {
      executable: "script",
      exeName: "smoke-ok",
      dmg: false,
      scriptBody: startedSleeper,
    });
    const r = await runScript("smoke-launch.sh", [pathJoin(dir, "stage", "cc-pets.app")], {
      env: { HOME: dir, SMOKE_ALIVE_SECONDS: "2" },
    });
    expect(r.code).toBe(0);
    expect(lastLine(r.stdout)).toMatch(/^D5 ok/);
    const pid = /(?:^|\n)pid (\d+)\n/.exec(r.stdout)?.[1];
    if (pid === undefined) throw new Error("输出里没有 pid 行");
    expect((await run("/bin/kill", ["-0", pid])).code).not.toBe(0);
  }, 60_000);

  it("D5: a process that dies right away fails", async () => {
    const dir = pathJoin(tmp, "smoke-dies");
    await makeBundle(dir, { executable: "script", exeName: "smoke-dies", dmg: false });
    const r = await runScript("smoke-launch.sh", [pathJoin(dir, "stage", "cc-pets.app")], {
      env: { HOME: dir },
    });
    expect(r.code).toBe(1);
    expect(lastLine(r.stdout)).toMatch(/^FAILED D5/);
  }, 60_000);

  it("a missing bundle is BLOCKED", async () => {
    const r = await runScript("smoke-launch.sh", [pathJoin(tmp, "nope.app")], {
      env: { HOME: tmp },
    });
    expect(r.code).toBe(2);
    expect(lastLine(r.stdout)).toMatch(/^BLOCKED/);
  });

  it("an instance that is already running is BLOCKED", async () => {
    const dir = pathJoin(tmp, "smoke-running");
    await run("/bin/mkdir", ["-p", dir]);
    // 进程名取自可执行文件名，最多 16 个字符，所以名字取得短。
    // 系统自带的 sleep 复制出来会被当场杀掉（平台二进制的签名校验），得自己编一个。
    const decoy = pathJoin(dir, "smoke-running");
    writeFile(pathJoin(dir, "sleep.c"), "#include <unistd.h>\nint main(void){sleep(30);return 0;}\n");
    await run("/usr/bin/cc", ["-o", decoy, pathJoin(dir, "sleep.c")]);
    const proc = startProcess(decoy, []);
    await run("/bin/sleep", ["0.5"]);
    try {
      await makeBundle(dir, { executable: "script", exeName: "smoke-running", dmg: false });
      const r = await runScript("smoke-launch.sh", [pathJoin(dir, "stage", "cc-pets.app")], {
        env: { HOME: dir },
      });
      expect(r.code).toBe(2);
      expect(lastLine(r.stdout)).toMatch(/^BLOCKED/);
    } finally {
      await proc.stop();
    }
  }, 60_000);

  it("D5: a dmg is mounted, the app inside is smoked, and the image is unmounted", async () => {
    const dir = pathJoin(tmp, "smoke-dmg-ok");
    const dmg = await makeBundle(dir, { executable: "script", exeName: "smoke-dmg-ok", scriptBody: startedSleeper });
    const r = await runScript("smoke-launch.sh", [dmg], { env: { HOME: dir, SMOKE_ALIVE_SECONDS: "2" } });
    expect(r.code).toBe(0);
    expect(lastLine(r.stdout)).toMatch(/^D5 ok/);
    const info = await run("/usr/bin/hdiutil", ["info"]);
    expect(info.stdout, "脚本退出后镜像仍然挂着").not.toContain(dmg);
  }, 60_000);

  it("D5: when the app inside a dmg dies, the image is still unmounted; a busy detach is retried", async () => {
    const dir = pathJoin(tmp, "smoke-dmg-dies");
    const dmg = await makeBundle(dir, { executable: "script", exeName: "smoke-dmg-dies" });
    const stub = await stubHdiutil("smoke-detach-busy", "detach", 2, "hdiutil: detach failed - Resource busy");
    const r = await runScript("smoke-launch.sh", [dmg], {
      env: { PATH: `${stub.dir}:${shellPath()}`, HOME: dir, ...stub.env },
    });
    expect(r.code).toBe(1);
    expect(lastLine(r.stdout)).toMatch(/^FAILED D5/);
    expect(await calls(stub.log, "detach")).toBe(3);
    const info = await run("/usr/bin/hdiutil", ["info"]);
    expect(info.stdout, "脚本退出后镜像仍然挂着").not.toContain(dmg);
  }, 60_000);
});

describe("check-versions.sh", () => {
  const OK: Record<string, string> = {
    "package.json": '{\n  "name": "cc-pets",\n  "version": "2.2.0"\n}\n',
    "src-tauri/tauri.conf.json": '{\n  "productName": "cc-pets",\n  "version": "2.2.0"\n}\n',
    "src-tauri/Cargo.toml":
      '[package]\nname = "cc-pets"\nversion = "2.2.0"\n\n[dependencies]\ntauri = { version = "2", features = [] }\n',
    "src-tauri/Cargo.lock":
      '[[package]]\nname = "cc-pets"\nversion = "2.2.0"\n\n[[package]]\nname = "serde"\nversion = "1.0.219"\n',
  };

  const parent = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));

  async function fixture(name: string, files: Record<string, string>): Promise<string> {
    const dir = pathJoin(tmp, `ver-${name}`);
    for (const [rel, contents] of Object.entries(files)) {
      await run("/bin/mkdir", ["-p", parent(pathJoin(dir, rel))]);
      writeFile(pathJoin(dir, rel), contents);
    }
    return dir;
  }

  const withVersion = (file: string, version: string): Record<string, string> => ({
    ...OK,
    [file]: OK[file].replace("2.2.0", version),
  });

  it("D7: four matching versions pass", async () => {
    const r = await runScript("check-versions.sh", [await fixture("ok", OK)]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("version 2.2.0");
  });

  it("D7: a matching tag passes, a disagreeing tag fails", async () => {
    const dir = await fixture("tag", OK);
    expect((await runScript("check-versions.sh", [dir, "v2.2.0"])).code).toBe(0);
    const r = await runScript("check-versions.sh", [dir, "v2.1.0"]);
    expect(r.code).toBe(1);
    expect(lastLine(r.stdout)).toMatch(/^FAILED D7/);
  });

  it.each([
    ["package.json"],
    ["src-tauri/tauri.conf.json"],
    ["src-tauri/Cargo.toml"],
    ["src-tauri/Cargo.lock"],
  ])("D7: %s lagging behind fails and is named", async (file) => {
    const dir = await fixture("lag", withVersion(file, "2.1.0"));
    const r = await runScript("check-versions.sh", [dir]);
    expect(r.code).toBe(1);
    expect(lastLine(r.stdout)).toMatch(/^FAILED D7/);
    expect(r.stdout).toContain(file);
  });

  it("the real repository is consistent", async () => {
    const r = await runScript("check-versions.sh", []);
    expect(r.code).toBe(0);
  });
});

describe("update-cask.sh", () => {
  const SHA = "ab12".repeat(16);
  const out = (): string => pathJoin(tmp, "cask", "cc-pets.rb");

  it("writes the cask for the given version and checksum", async () => {
    const r = await runScript("update-cask.sh", ["2.2.0", SHA, out()]);
    expect(r.code).toBe(0);
    const text = readFile(out());
    expect(text).toContain('version "2.2.0"');
    expect(text).toContain(`sha256 "${SHA}"`);
    expect(text).toContain(
      'url "https://github.com/SoraYjy/cc-pets/releases/download/v#{version}/cc-pets_#{version}_aarch64.dmg"',
    );
    expect(text).toContain("depends_on arch: :arm64");
    expect(text).toContain('app "cc-pets.app"');
  });

  it("replaying the same inputs leaves the file unchanged", async () => {
    await runScript("update-cask.sh", ["2.2.0", SHA, out()]);
    const before = readFile(out());
    await runScript("update-cask.sh", ["2.2.0", SHA, out()]);
    expect(readFile(out())).toBe(before);
  });

  it("follows its inputs instead of being hard-coded", async () => {
    const r = await runScript("update-cask.sh", ["2.3.0", "0".repeat(64), out()]);
    expect(r.code).toBe(0);
    expect(readFile(out())).toContain('version "2.3.0"');
  });

  it.each([
    ["2.2", SHA],
    ["2.2.0", "abc"],
    ["../evil", SHA],
  ])("rejects malformed input %s %s", async (version, sha) => {
    expect((await runScript("update-cask.sh", [version, sha, out()])).code).toBe(2);
  });
});

describe("install.sh --check", () => {
  const BARE = "/usr/bin:/bin:/usr/sbin:/sbin";
  const output = (r: { stdout: string; stderr: string }): string => `${r.stdout}\n${r.stderr}`;

  // 在 PATH 最前面放一个假 curl：地址里带 failOn 的一律失败，其余立即成功。
  // 不碰真网络，钉在哪种网络环境下结果都一样。
  async function stubCurl(name: string, failOn: string): Promise<string> {
    const dir = pathJoin(tmp, `stub-${name}`);
    await run("/bin/mkdir", ["-p", dir]);
    writeFile(
      pathJoin(dir, "curl"),
      `#!/bin/sh\ncase "$*" in\n  *${failOn}*) exit 28;;\nesac\nexit 0\n`,
    );
    await run("/bin/chmod", ["+x", pathJoin(dir, "curl")]);
    return dir;
  }

  // 每枚钉都断言脚本走到了最后的汇总行：只看中途的输出行，脚本在后面崩掉也发现不了
  // （实跑时就漏过一次——取 rustc 版本那一行括号写错，走到 Rust 检查才崩）。
  // 缺 Node 时脚本不会停，后面的网络探测照跑：用假的 curl，钉在哪种网络下都一样快
  // （真 curl 在 runner 上慢过 5 秒，这枚钉超时红过一次）
  it("reports a missing Node and fails", async () => {
    const net = await stubCurl("bare", "http");
    const r = await runScript("install.sh", ["--check"], { env: { PATH: `${net}:${BARE}` } });
    expect(r.code).toBe(1);
    expect(output(r)).toContain("Node");
    expect(lastLine(output(r))).toMatch(/^检查未通过/);
  }, 60_000);

  it("switches rustup to rsproxy when the official distribution is unreachable", async () => {
    const stub = await stubCurl("official-down", "static.rust-lang.org");
    const r = await runScript("install.sh", ["--check"], {
      env: { PATH: `${stub}:${shellPath()}` },
    });
    expect(output(r)).toContain("RUSTUP_DIST_SERVER=https://rsproxy.cn");
    expect(lastLine(output(r))).toMatch(/^检查(通过|未通过)/);
  }, 60_000);

  it("offers to rename the repo cargo config when rsproxy is unreachable", async () => {
    const stub = await stubCurl("rsproxy-down", "rsproxy.cn");
    const r = await runScript("install.sh", ["--check"], {
      env: { PATH: `${stub}:${shellPath()}` },
    });
    expect(output(r)).toContain("src-tauri/.cargo/config.toml");
    expect(lastLine(output(r))).toMatch(/^检查(通过|未通过)/);
  }, 60_000);

  it("says so when neither route is reachable", async () => {
    const stub = await stubCurl("all-down", "http");
    const r = await runScript("install.sh", ["--check"], {
      env: { PATH: `${stub}:${shellPath()}` },
    });
    expect(r.code).toBe(1);
    expect(output(r)).toContain("不通");
    expect(lastLine(output(r))).toMatch(/^检查未通过/);
  }, 60_000);

  it("a cargo without rustc is reported as missing Rust instead of a silent exit", async () => {
    // `brew install cargo` 装的就是这种组合：有 cargo、没有 rustc
    const dir = pathJoin(tmp, "cargo-only");
    await run("/bin/mkdir", ["-p", dir]);
    writeFile(pathJoin(dir, "cargo"), "#!/bin/sh\necho 'cargo 1.100.0'\n");
    await run("/bin/chmod", ["+x", pathJoin(dir, "cargo")]);
    const net = await stubCurl("net-ok", "nothing-matches-this");
    const r = await runScript("install.sh", ["--check"], {
      env: { PATH: `${dir}:${net}:${shellPath()}` },
    });
    expect(r.code).toBe(1);
    expect(output(r)).toContain("Rust");
    expect(lastLine(output(r))).toMatch(/^检查未通过/);
  }, 60_000);
});

describe("verify-bundle.sh when hdiutil is briefly busy", () => {
  it("D1: retries when hdiutil says the resource is temporarily unavailable", async () => {
    const stub = await stubHdiutil(
      "verify-busy",
      "verify",
      2,
      "hdiutil: verify failed - Resource temporarily unavailable",
    );
    const r = await runScript("verify-bundle.sh", [goodDmg, "9.9.9"], {
      env: { PATH: `${stub.dir}:${shellPath()}`, ...stub.env },
    });
    await expectExit(r, 0, "D3", goodDmg);
    expect(await calls(stub.log, "verify")).toBe(3);
    // 重试要在标准错误上留痕：绿着的运行也要看得出重试发生过
    expect(r.stderr).toMatch(/Resource temporarily unavailable/);
  }, 60_000);

  it("D1: never retries any other failure", async () => {
    const stub = await stubHdiutil("verify-invalid", "verify", 1, "hdiutil: verify: checksum is INVALID");
    const r = await runScript("verify-bundle.sh", [goodDmg, "9.9.9"], {
      env: { PATH: `${stub.dir}:${shellPath()}`, ...stub.env },
    });
    await expectExit(r, 1, "D1", goodDmg);
    expect(await calls(stub.log, "verify")).toBe(1);
  }, 60_000);

  it("waits for a busy volume to detach instead of leaving it mounted", async () => {
    const stub = await stubHdiutil("detach-busy", "detach", 2, "hdiutil: detach failed - Resource busy");
    // 版本不符：走到 D3 才失败，此时镜像已经挂上，收尾必须把它卸干净
    const r = await runScript("verify-bundle.sh", [goodDmg, "1.0.0"], {
      env: { PATH: `${stub.dir}:${shellPath()}`, ...stub.env },
    });
    await expectExit(r, 1, "D3", goodDmg);
    expect(await calls(stub.log, "detach")).toBe(3);
    const info = await run("/usr/bin/hdiutil", ["info"]);
    expect(info.stdout, "脚本退出后镜像仍然挂着").not.toContain(goodDmg);
  }, 60_000);

  it("D1: releases an image the service still holds before trying again", async () => {
    const stub = await stubHdiutil(
      "verify-held",
      "verify",
      1,
      "hdiutil: verify failed - Resource temporarily unavailable",
    );
    // runner 上实测的状态：镜像挂着，却没有装载任何卷
    expect((await run("/usr/bin/hdiutil", ["attach", "-nomount", "-quiet", goodDmg])).code).toBe(0);
    expect(await attachedTo(goodDmg)).toBe(true);
    const r = await runScript("verify-bundle.sh", [goodDmg, "9.9.9"], {
      env: { PATH: `${stub.dir}:${shellPath()}`, ...stub.env },
    });
    await expectExit(r, 0, "D3", goodDmg);
    const order = (await run("/bin/cat", [stub.log])).stdout.trim().split("\n");
    // 第一次校验失败之后、第二次之前，得先把残留卸掉
    const second = order.indexOf("verify", order.indexOf("verify") + 1);
    expect(order.slice(0, second)).toContain("detach");
    expect(await attachedTo(goodDmg)).toBe(false);
  }, 60_000);

  it("gives up after a bounded number of attempts", async () => {
    const stub = await stubHdiutil(
      "verify-stuck",
      "verify",
      99,
      "hdiutil: verify failed - Resource temporarily unavailable",
    );
    const r = await runScript("verify-bundle.sh", [goodDmg, "9.9.9"], {
      env: { PATH: `${stub.dir}:${shellPath()}`, ...stub.env },
    });
    await expectExit(r, 1, "D1", goodDmg);
    expect(await calls(stub.log, "verify")).toBe(6);
  }, 60_000);
});

describe("install-app.sh", () => {
  // 假应用：Contents/MacOS/cc-pets 一个文件，内容用来认版本
  async function fakeApp(name: string, binary: string): Promise<string> {
    const app = pathJoin(tmp, `app-${name}`, "cc-pets.app");
    await run("/bin/mkdir", ["-p", pathJoin(app, "Contents", "MacOS")]);
    writeFile(pathJoin(app, "Contents", "MacOS", "cc-pets"), binary);
    return app;
  }
  // 断言失败时把脚本的输出带进断言信息
  const show = (r: ShellResult): string => `\n--- 标准输出 ---\n${r.stdout}\n--- 标准错误 ---\n${r.stderr}`;
  const macos = (app: string): string => pathJoin(app, "Contents", "MacOS");
  const exists = async (path: string): Promise<boolean> =>
    (await run("/bin/test", ["-e", path])).code === 0;
  const installedBinary = (target: string): string =>
    readFile(pathJoin(target, "cc-pets.app", "Contents", "MacOS", "cc-pets"));

  it("replaces an older copy instead of merging into it", async () => {
    const target = pathJoin(tmp, "target-replace");
    // 「应用程序」里已经有一份旧版本，带着一个新版本里没有的文件
    const old = pathJoin(target, "cc-pets.app");
    await run("/bin/mkdir", ["-p", macos(old)]);
    writeFile(pathJoin(macos(old), "cc-pets"), "old binary\n");
    writeFile(pathJoin(old, "stale.txt"), "left over from an older version\n");
    const r = await runScript("install-app.sh", [await fakeApp("new", "new binary\n"), target]);
    expect(r.code, show(r)).toBe(0);
    expect(lastLine(r.stdout)).toBe(`installed ${old}`);
    expect(installedBinary(target)).toBe("new binary\n");
    expect(await exists(pathJoin(old, "stale.txt")), "旧版本留下的文件还在").toBe(false);
  }, 60_000);

  it("a copy that cannot complete leaves the installed copy untouched", async () => {
    const target = pathJoin(tmp, "target-kept");
    // 装着的那份有两个文件；新包里一个读得了、一个读不了。直接往里合并拷的话，
    // 读得了的那个先被盖掉，再在读不了的那个上失败——留下半个新包
    const files = ["a-first", "z-unreadable"];
    const old = pathJoin(target, "cc-pets.app");
    await run("/bin/mkdir", ["-p", macos(old)]);
    for (const f of files) writeFile(pathJoin(macos(old), f), `old ${f}\n`);
    const src = pathJoin(tmp, "app-unreadable", "cc-pets.app");
    await run("/bin/mkdir", ["-p", macos(src)]);
    for (const f of files) writeFile(pathJoin(macos(src), f), `new ${f}\n`);
    await run("/bin/chmod", ["000", pathJoin(macos(src), "z-unreadable")]);
    const r = await runScript("install-app.sh", [src, target]);
    expect(r.code, show(r)).toBe(1);
    for (const f of files) {
      expect(readFile(pathJoin(macos(old), f)), "装着的那份被动过").toBe(`old ${f}\n`);
    }
    expect(await exists(pathJoin(target, ".cc-pets.app.new"))).toBe(false);
    expect(await exists(pathJoin(target, ".cc-pets.app.old"))).toBe(false);
  }, 60_000);

  it("a missing bundle is BLOCKED", async () => {
    const r = await runScript("install-app.sh", [pathJoin(tmp, "nope.app"), pathJoin(tmp, "target-none")]);
    expect(r.code, show(r)).toBe(2);
    expect(lastLine(r.stdout)).toMatch(/^BLOCKED/);
  });
});

describe("publish-release.sh", () => {
  // 假 gh：每次调用的参数记进日志；「Release 存不存在」「是不是草稿」用两个标记文件表示，
  // 钉据此断言外面看得到什么。FAIL_STEP 指定在哪一步失败。
  async function stubGh(name: string): Promise<{ dir: string; log: string; state: string }> {
    const dir = pathJoin(tmp, `stub-gh-${name}`);
    const log = pathJoin(dir, "calls.log");
    const state = pathJoin(dir, "state");
    await run("/bin/mkdir", ["-p", dir, state]);
    writeFile(
      pathJoin(dir, "gh"),
      [
        "#!/bin/sh",
        'echo "$*" >> "$STUB_LOG"',
        '[ "$1" = release ] || { echo "stub gh: 不认识的子命令 $1" >&2; exit 2; }',
        'act="$2"; shift 2',
        'case "$act" in',
        "  view)",
        '    [ -f "$STUB_STATE/exists" ] || { echo "release not found" >&2; exit 1; }',
        "    ;;",
        "  create)",
        '    prev=""',
        '    for a in "$@"; do',
        '      [ "$prev" = "--notes-file" ] && cp "$a" "$STUB_STATE/notes"',
        '      [ "$a" = "--draft" ] && touch "$STUB_STATE/draft"',
        '      prev="$a"',
        "    done",
        '    [ -f "$STUB_STATE/notes" ] || exit 1',
        '    if [ "$FAIL_STEP" = create ]; then echo "create failed" >&2; exit 1; fi',
        '    touch "$STUB_STATE/exists"',
        "    ;;",
        "  upload)",
        // 第一个参数是 tag，不是文件
        '    shift',
        '    for a in "$@"; do',
        '      case "$a" in --*) ;; *) [ -f "$a" ] || { echo "no such asset: $a" >&2; exit 1; } ;; esac',
        "    done",
        '    if [ "$FAIL_STEP" = upload ]; then echo "upload failed" >&2; exit 1; fi',
        "    ;;",
        "  edit)",
        '    if [ "$FAIL_STEP" = edit ]; then echo "edit failed" >&2; exit 1; fi',
        '    rm -f "$STUB_STATE/draft"',
        "    ;;",
        "  delete)",
        '    if [ "$FAIL_STEP" = delete ]; then echo "delete failed" >&2; exit 1; fi',
        '    rm -f "$STUB_STATE/draft" "$STUB_STATE/exists"',
        "    ;;",
        '  *) echo "stub gh: 不认识的 gh release $act" >&2; exit 2 ;;',
        "esac",
        "exit 0",
        "",
      ].join("\n"),
    );
    await run("/bin/chmod", ["+x", pathJoin(dir, "gh")]);
    return { dir, log, state };
  }
  // 断言失败时把脚本的输出带进断言信息
  const show = (r: ShellResult): string => `\n--- 标准输出 ---\n${r.stdout}\n--- 标准错误 ---\n${r.stderr}`;
  const ghCalls = async (log: string): Promise<string[]> => {
    const r = await run("/bin/cat", [log]);
    return r.code === 0 ? r.stdout.split("\n").filter((l) => l !== "") : [];
  };
  const exists = async (path: string): Promise<boolean> =>
    (await run("/bin/test", ["-e", path])).code === 0;

  // 一个带远端的小仓库，发布脚本在里面提交配方。测试身份用 -c 逐条给，
  // 全局配置整体屏蔽，钉在哪台机器上跑都一样。
  const tester = ["-c", "user.name=tester", "-c", "user.email=tester@example.com"];
  async function makeRepo(
    name: string,
    tag: string,
    annotated = true,
    tagged = true,
  ): Promise<{ dir: string; remote: string }> {
    const dir = pathJoin(tmp, `repo-${name}`);
    const remote = pathJoin(tmp, `remote-${name}.git`);
    await run("/usr/bin/git", ["init", "--bare", "--quiet", remote]);
    await run("/usr/bin/git", ["init", "--quiet", dir]);
    await run("/bin/mkdir", ["-p", pathJoin(dir, "scripts")]);
    await run("/bin/cp", [pathJoin(repoRoot(), "scripts", "update-cask.sh"), pathJoin(dir, "scripts")]);
    const git = (args: string[]): Promise<ShellResult> => run("/usr/bin/git", ["-C", dir, ...args]);
    await git(["checkout", "-q", "-b", "main"]);
    await git(["add", "."]);
    await git([...tester, "commit", "-q", "-m", "feat: one"]);
    await git(["remote", "add", "origin", remote]);
    await git(["push", "-q", "-u", "origin", "main"]);
    if (tagged) {
      await git(annotated ? [...tester, "tag", "-a", tag, "-m", "Release 说明：第一条"] : ["tag", tag]);
      await git(["push", "-q", "origin", tag]);
    }
    return { dir, remote };
  }
  const remoteGit = (remote: string, args: string[]): Promise<ShellResult> =>
    run("/usr/bin/git", ["--git-dir", remote, ...args]);

  // 假产物：不是真镜像，发布这一步只认文件名、存在性与校验和
  async function makeArtifacts(name: string, version = "2.2.0", sums?: string): Promise<string> {
    const dir = pathJoin(tmp, `artifacts-${name}`);
    await run("/bin/mkdir", ["-p", dir]);
    const dmg = pathJoin(dir, `cc-pets_${version}_aarch64.dmg`);
    writeFile(dmg, "not a real image; the publish step only ships it\n");
    const sha = (await run("/usr/bin/shasum", ["-a", "256", dmg])).stdout.split(/\s+/)[0];
    writeFile(pathJoin(dir, "SHA256SUMS"), `${sums ?? sha}  cc-pets_${version}_aarch64.dmg\n`);
    return dir;
  }
  const shaOf = async (dmg: string): Promise<string> =>
    (await run("/usr/bin/shasum", ["-a", "256", dmg])).stdout.split(/\s+/)[0];

  async function publish(
    repo: string,
    artifacts: string,
    tag: string,
    stub: { dir: string; log: string; state: string },
    failStep = "",
    rehearse = false,
  ): Promise<ShellResult> {
    return runScript("publish-release.sh", [...(rehearse ? ["--rehearse"] : []), tag, artifacts], {
      cwd: repo,
      env: {
        PATH: `${stub.dir}:${shellPath()}`,
        GH_TOKEN: "stub-token",
        STUB_LOG: stub.log,
        STUB_STATE: stub.state,
        FAIL_STEP: failStep,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
  }
  const BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com";

  it("D8: a missing image stops before gh is called", async () => {
    const { dir: repo } = await makeRepo("missing", "v2.2.0");
    const dir = await makeArtifacts("missing");
    await run("/bin/rm", [pathJoin(dir, "cc-pets_2.2.0_aarch64.dmg")]);
    const stub = await stubGh("missing");
    const r = await publish(repo, dir, "v2.2.0", stub);
    expect(r.code, show(r)).toBe(1);
    expect(lastLine(r.stdout)).toMatch(/^FAILED D8/);
    expect(await ghCalls(stub.log), "Release 不该被建出来").toEqual([]);
  }, 60_000);

  it("D8: a tag that names another version than the artifact is refused", async () => {
    const { dir: repo } = await makeRepo("tag-mismatch", "v2.3.0");
    const stub = await stubGh("tag-mismatch");
    const r = await publish(repo, await makeArtifacts("tag-mismatch"), "v2.3.0", stub);
    expect(r.code, show(r)).toBe(1);
    expect(lastLine(r.stdout)).toMatch(/^FAILED D8/);
    expect(await ghCalls(stub.log)).toEqual([]);
  }, 60_000);

  it("D4: a checksum file that disagrees with the image is refused", async () => {
    const { dir: repo } = await makeRepo("sums-wrong", "v2.2.0");
    const dir = await makeArtifacts("sums-wrong", "2.2.0", "0".repeat(64));
    const stub = await stubGh("sums-wrong");
    const r = await publish(repo, dir, "v2.2.0", stub);
    expect(r.code, show(r)).toBe(1);
    expect(lastLine(r.stdout)).toMatch(/^FAILED D4/);
    expect(await ghCalls(stub.log)).toEqual([]);
  }, 60_000);

  it("D8: publishes only after both assets are uploaded, then commits the cask as the CI bot", async () => {
    const { dir: repo, remote } = await makeRepo("ok", "v2.2.0");
    const dir = await makeArtifacts("ok");
    const stub = await stubGh("ok");
    const r = await publish(repo, dir, "v2.2.0", stub);
    expect(r.code, show(r)).toBe(0);
    expect(lastLine(r.stdout)).toMatch(/^D8 ok/);

    const calls = await ghCalls(stub.log);
    const dmg = pathJoin(dir, "cc-pets_2.2.0_aarch64.dmg");
    expect(calls[0]).toBe("release view v2.2.0");
    expect(calls[1]).toMatch(/^release create v2\.2\.0 /);
    expect(calls[1]).toContain("--draft");
    expect(calls[2]).toBe(`release upload v2.2.0 ${dmg} ${pathJoin(dir, "SHA256SUMS")} --clobber`);
    expect(calls[3]).toBe("release edit v2.2.0 --draft=false");
    expect(calls).toHaveLength(4);
    expect(await exists(pathJoin(stub.state, "draft")), "发布完不该还是草稿").toBe(false);
    expect(readFile(pathJoin(stub.state, "notes"))).toBe("Release 说明：第一条\n");

    const head = await remoteGit(remote, ["log", "-1", "--format=%an|%ae|%s", "main"]);
    expect(head.stdout.trim()).toBe(`github-actions[bot]|${BOT_EMAIL}|brew: cc-pets 2.2.0`);
    const cask = await remoteGit(remote, ["show", "main:Casks/cc-pets.rb"]);
    expect(cask.stdout).toContain(`sha256 "${await shaOf(dmg)}"`);
    expect(cask.stdout).toContain('version "2.2.0"');
  }, 60_000);

  it("release notes come from an annotated tag", async () => {
    const { dir: repo } = await makeRepo("notes-annotated", "v2.2.0");
    const stub = await stubGh("notes-annotated");
    const r = await publish(repo, await makeArtifacts("notes-annotated"), "v2.2.0", stub);
    expect(r.code, show(r)).toBe(0);
    expect(readFile(pathJoin(stub.state, "notes"))).toBe("Release 说明：第一条\n");
  }, 60_000);

  it("release notes fall back to the commit list for a lightweight tag", async () => {
    const { dir: repo } = await makeRepo("notes-lightweight", "v2.2.0", false);
    const stub = await stubGh("notes-lightweight");
    const r = await publish(repo, await makeArtifacts("notes-lightweight"), "v2.2.0", stub);
    expect(r.code, show(r)).toBe(0);
    expect(readFile(pathJoin(stub.state, "notes")).trimEnd().split("\n").pop()).toMatch(/ feat: one$/);
  }, 60_000);

  it("D8: a failed upload leaves the release unpublished", async () => {
    const { dir: repo } = await makeRepo("upload-fails", "v2.2.0");
    const stub = await stubGh("upload-fails");
    const r = await publish(repo, await makeArtifacts("upload-fails"), "v2.2.0", stub, "upload");
    expect(r.code, show(r)).toBe(1);
    expect(lastLine(r.stdout)).toMatch(/^FAILED D8/);
    const calls = await ghCalls(stub.log);
    expect(calls.some((c) => c.startsWith("release edit"))).toBe(false);
    expect(await exists(pathJoin(stub.state, "draft")), "失败的发布外面不该看得到").toBe(true);
  }, 60_000);

  it("D8: a rerun after a failed upload reuses the release instead of creating another", async () => {
    const { dir: repo } = await makeRepo("rerun", "v2.2.0");
    const dir = await makeArtifacts("rerun");
    const stub = await stubGh("rerun");
    const first = await publish(repo, dir, "v2.2.0", stub, "upload");
    expect(first.code, show(first)).toBe(1);
    const r = await publish(repo, dir, "v2.2.0", stub);
    expect(r.code, show(r)).toBe(0);
    const count = async (prefix: string): Promise<number> =>
      (await ghCalls(stub.log)).filter((c) => c.startsWith(`release ${prefix}`)).length;
    expect(await count("create")).toBe(1);
    expect(await count("upload")).toBe(2);
    expect(await count("edit")).toBe(1);
  }, 60_000);

  it("D8: a rerun after a complete publish pushes nothing new", async () => {
    const { dir: repo, remote } = await makeRepo("idempotent", "v2.2.0");
    const dir = await makeArtifacts("idempotent");
    const stub = await stubGh("idempotent");
    const first = await publish(repo, dir, "v2.2.0", stub);
    expect(first.code, show(first)).toBe(0);
    const before = (await remoteGit(remote, ["rev-parse", "main"])).stdout;
    const r = await publish(repo, dir, "v2.2.0", stub);
    expect(r.code, show(r)).toBe(0);
    expect((await remoteGit(remote, ["rev-parse", "main"])).stdout).toBe(before);
    expect((await ghCalls(stub.log)).filter((c) => c.startsWith("release create"))).toHaveLength(1);
  }, 60_000);

  // 演练：在 runner 上把发布作业走一遍（建草稿、传资产），不留任何痕迹。
  // tag 写 next：按产物里的版本号定，所以版本号改好之后、tag 推上去之前也演练得了——那正是要用它的时候
  it("D8: a rehearsal uploads to a draft, removes it, and commits nothing", async () => {
    const { dir: repo, remote } = await makeRepo("rehearse", "v2.2.0");
    const dir = await makeArtifacts("rehearse");
    const stub = await stubGh("rehearse");
    const before = (await remoteGit(remote, ["rev-parse", "main"])).stdout;
    const r = await publish(repo, dir, "next", stub, "", true);
    expect(r.code, show(r)).toBe(0);
    expect(lastLine(r.stdout)).toMatch(/^D8 ok/);
    const calls = await ghCalls(stub.log);
    expect(calls[0]).toBe("release view v2.2.0");
    expect(calls[1]).toMatch(/^release create v2\.2\.0 /);
    expect(calls[1]).toContain("--draft");
    expect(calls[2]).toMatch(/^release upload v2\.2\.0 /);
    expect(calls[3]).toBe("release delete v2.2.0 --yes");
    expect(calls).toHaveLength(4);
    expect(await exists(pathJoin(stub.state, "exists")), "演练完不该留着草稿").toBe(false);
    expect((await remoteGit(remote, ["rev-parse", "main"])).stdout).toBe(before);
    expect(await exists(pathJoin(repo, "Casks")), "演练不该生成配方").toBe(false);
  }, 60_000);

  it("D8: a rehearsal works before the tag exists, which is when it is needed", async () => {
    const { dir: repo } = await makeRepo("rehearse-untagged", "v2.2.0", true, false);
    const stub = await stubGh("rehearse-untagged");
    const r = await publish(repo, await makeArtifacts("rehearse-untagged"), "next", stub, "", true);
    expect(r.code, show(r)).toBe(0);
    const create = (await ghCalls(stub.log)).find((c) => c.startsWith("release create"));
    // tag 还不存在，草稿不能要求它存在；tag 要等真发布时才打
    expect(create).toBeDefined();
    expect(create).not.toContain("--verify-tag");
    // 说明退回提交列表：上一个 tag 之后到当前检出为止
    expect(readFile(pathJoin(stub.state, "notes")).trimEnd().split("\n").pop()).toMatch(/ feat: one$/);
    expect(await exists(pathJoin(stub.state, "exists"))).toBe(false);
  }, 60_000);

  it("next is only a rehearsal tag", async () => {
    const { dir: repo } = await makeRepo("next-without-rehearse", "v2.2.0");
    const stub = await stubGh("next-without-rehearse");
    const r = await publish(repo, await makeArtifacts("next-without-rehearse"), "next", stub);
    expect(r.code, show(r)).toBe(2);
    expect(await ghCalls(stub.log)).toEqual([]);
  }, 60_000);

  it("publishing needs the tag to exist locally: it is what names the Release", async () => {
    const { dir: repo } = await makeRepo("no-tag", "v2.2.0", true, false);
    const stub = await stubGh("no-tag");
    const r = await publish(repo, await makeArtifacts("no-tag"), "v2.2.0", stub);
    expect(r.code, show(r)).toBe(2);
    expect(lastLine(r.stdout)).toMatch(/^BLOCKED/);
    expect(await ghCalls(stub.log)).toEqual([]);
  }, 60_000);

  it("D8: a rehearsal never touches an existing release", async () => {
    // 这个 tag 已经有 Release（比如上一个版本已发布）：演练时的覆盖上传会动到已公开的资产
    const { dir: repo } = await makeRepo("rehearse-taken", "v2.2.0");
    const stub = await stubGh("rehearse-taken");
    writeFile(pathJoin(stub.state, "exists"), "");
    const r = await publish(repo, await makeArtifacts("rehearse-taken"), "v2.2.0", stub, "", true);
    expect(r.code, show(r)).toBe(1);
    expect(lastLine(r.stdout)).toMatch(/^FAILED D8/);
    expect(await ghCalls(stub.log)).toEqual(["release view v2.2.0"]);
  }, 60_000);

  it("D8: a rehearsal that fails part-way still removes its draft", async () => {
    const { dir: repo } = await makeRepo("rehearse-fails", "v2.2.0");
    const stub = await stubGh("rehearse-fails");
    const r = await publish(repo, await makeArtifacts("rehearse-fails"), "v2.2.0", stub, "upload", true);
    expect(r.code, show(r)).toBe(1);
    expect(await ghCalls(stub.log)).toContain("release delete v2.2.0 --yes");
    expect(await exists(pathJoin(stub.state, "exists"))).toBe(false);
  }, 60_000);
});

describe("workflows", () => {
  const workflow = (name: string): string =>
    readFile(pathJoin(repoRoot(), ".github", "workflows", name));

  // GitHub 默认给 run 步骤的外壳是 bash -e，不带 pipefail：
  // `check-versions.sh | sed` 里前者失败会被后者盖住，D7 的 tag 前提就形同虚设
  it.each(["ci.yml", "release.yml"])("%s runs its steps with pipefail on", (name) => {
    expect(workflow(name)).toMatch(/^defaults:\n  run:\n    shell: bash$/m);
  });

  it("the release job keeps the artifact outside the workspace that checkout empties", () => {
    // actions/checkout 进到一个没有 .git 的目录时，会先删光里面的东西
    const text = workflow("release.yml");
    const step = /- uses: actions\/download-artifact@[^\n]*\n\s+with:\n((?:[ \t]+[^\n]*\n)+)/.exec(text);
    if (step === null) throw new Error("release.yml 里找不到 download-artifact 步骤");
    const path = /^[ \t]+path: (.+)$/m.exec(step[1])?.[1] ?? "";
    expect(path, "产物目录要在工作区之外（$RUNNER_TEMP）").toMatch(/runner\.temp|RUNNER_TEMP/);
  });

  it("the release job leaves every action to the pinned publish script", () => {
    const job = workflow("release.yml").split(/\n  release:\n/)[1] ?? "";
    expect(job, "发布逻辑写在钉得到脚本里，不内联在工作流里").not.toMatch(/run: \|/);
    expect(job).toMatch(/run: scripts\/publish-release\.sh /);
  });

  it("the release job can be rehearsed by hand without publishing anything", () => {
    const text = workflow("release.yml");
    expect(text).toMatch(/workflow_dispatch:\n\s+inputs:\n\s+rehearse_release:/);
    const job = text.split(/\n  release:\n/)[1] ?? "";
    expect(job).toMatch(/if: github\.ref_type == 'tag' \|\| inputs\.rehearse_release/);
    expect(job).toContain("--rehearse next");
    // 演练不公开 Release，下载地址那一步不能跟着跑
    expect(job).toMatch(/if: github\.ref_type == 'tag'\n\s+run: curl /);
  });
});

describe("hdiutil.sh settling images", () => {
  // 跑小库里的一个函数
  const lib = (script: string, ...args: string[]): Promise<ShellResult> =>
    run("bash", ["-c", `source scripts/lib/hdiutil.sh; ${script}`, "cc-pets", ...args], {
      cwd: repoRoot(),
      timeoutMs: 60_000,
    });

  it("releases an image the disk image service still holds after create", async () => {
    // runner 上实测（2026-12-20）：hdiutil create 退出 0，镜像却还挂在系统里、没有装载任何卷，
    // 之后的校验连试 6 次都是 Resource temporarily unavailable。用 attach -nomount 造出同样的状态
    expect((await run("/usr/bin/hdiutil", ["attach", "-nomount", "-quiet", goodDmg])).code).toBe(0);
    expect(await attachedTo(goodDmg)).toBe(true);
    const r = await lib('stale_image="$1"; settle_image "$1" 10', goodDmg);
    expect(r.code, `退出码不对\n${r.stdout}\n${r.stderr}`).toBe(0);
    expect(await attachedTo(goodDmg)).toBe(false);
  }, 60_000);

  it("never detaches an image that has a volume mounted: that mount is somebody's", async () => {
    const mnt = pathJoin(tmp, "somebody-mounted");
    await run("/bin/mkdir", ["-p", mnt]);
    expect(
      (await run("/usr/bin/hdiutil", ["attach", "-quiet", "-readonly", "-mountpoint", mnt, goodDmg])).code,
    ).toBe(0);
    try {
      const r = await lib('stale_image="$1"; settle_image "$1" 1', goodDmg);
      expect(r.code, `不该当成残留\n${r.stdout}\n${r.stderr}`).toBe(1);
      expect(await attachedTo(goodDmg)).toBe(true);
    } finally {
      await run("/usr/bin/hdiutil", ["detach", "-quiet", mnt]);
    }
  }, 60_000);

  it("the fixture itself releases a fresh image the service still holds", async () => {
    let hooked = false;
    const dmg = await makeBundle(pathJoin(tmp, "held"), {
      executable: "script",
      afterCreate: async (d) => {
        hooked = true;
        expect((await run("/usr/bin/hdiutil", ["attach", "-nomount", "-quiet", d])).code).toBe(0);
      },
    });
    expect(hooked, "钩子没被调用，这枚钉什么都没验").toBe(true);
    expect(await attachedTo(dmg)).toBe(false);
  }, 60_000);

  it("the fixture is BLOCKED when the service will not let go of the image", async () => {
    // 等不到就得判阻塞：带着一个没收掉的镜像去跑后面的钉，红的是产品脚本，冤
    const mnt = pathJoin(tmp, "held-mounted");
    await run("/bin/mkdir", ["-p", mnt]);
    await expect(
      makeBundle(pathJoin(tmp, "held-blocked"), {
        executable: "script",
        settleSeconds: 1,
        afterCreate: async (d) => {
          expect(
            (await run("/usr/bin/hdiutil", ["attach", "-quiet", "-readonly", "-mountpoint", mnt, d])).code,
          ).toBe(0);
        },
      }),
    ).rejects.toThrow(/没放掉它/);
    await run("/usr/bin/hdiutil", ["detach", "-quiet", mnt]);
    expect(await attachedTo(pathJoin(tmp, "held-blocked", "cc-pets_9.9.9_aarch64.dmg"))).toBe(false);
  }, 60_000);
});

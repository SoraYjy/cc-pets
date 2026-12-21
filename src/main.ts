import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import {
  currentMonitor,
  cursorPosition,
  getCurrentWindow,
  LogicalPosition,
  PhysicalPosition,
  type Monitor,
} from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { clampPetZoom } from "./theme";
import { clampDrag, dragWinBottomLimit, grabOffset, roundPhysical, splitVerticalTarget, type MonitorBounds, type Physical } from "./drag";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import {
  formatDuration,
  projectOf,
  truncateForNotification,
} from "./format";
import { pushCapped, type ChatEntry } from "./history";
import {
  cellClip,
  cellOffset,
  cellPointAt,
  cellTopWhitespace,
  decideCursorIgnore,
  durationMs,
  fitForContent,
  frameAt,
  insetOf,
  sheetSize,
  shouldWriteFrame,
  type AnimationDef,
} from "./sprite";
import { codexAnims, codexRows } from "./codex-pets";
import {
  contentHeightOf,
  normalizeAnims,
  rowHasPixels,
  withFallbacks,
  type PetInfo,
  type PetsPayload,
} from "./pet-manifest";
import {
  CARD_INITIAL_HEIGHT,
  CARD_WIDTH,
  decideTaskCard,
  DONE_HOLD_MS,
  taskCardWindowOptions,
  type ActiveCompletion,
} from "./taskcard-state";
import { computePlacement } from "./placement";
import {
  baseAnimOf,
  decidePetAnim,
  MICRO_MAX_MS,
  MICRO_MIN_MS,
  shouldPlayEvent,
} from "./pet-anim";
// 窗口/精灵布局常量与公式（回归机制第 1 步 Task 1 搬出）：不变量扫描与
// 产品代码共用同一份，main.ts 不得再写同形表达式。
import {
  CELL_H,
  CELL_W,
  ELEM_X,
  ELEM_Y,
  headTopOf,
  spriteMarginX,
} from "./pet-layout";

const SHEET_W = CELL_W * 8; // 1536px — every sheet is 8 columns wide
/** 选中的形象不可用时改挂的这一只：随应用打包，始终在列表里 */
const DEFAULT_PET_ID = "default";

// Runtime pet zoom (acceptance-fix-12): the pet window is oversized to
// 288×312 (=1.5× headroom, transparent so no visual cost); the sprite layer
// stays 192×208 and grows via transform: scale() anchored bottom-center —
// feet stay planted on the same floor line, horizontal center never drifts.
// The pixel hit-test mask maps window coords back through the same transform
// (see alphaAt). 窗口常量与 ELEM_X/ELEM_Y 见 pet-layout.ts。
let petZoom = 1.0;

const DRAG_THRESHOLD_PX = 4; // movement beyond this starts a window drag
const CLICK_MAX_MS = 400; // presses longer than this never count as a click

const CHAT_LABEL = "chat";
const CHAT_WIDTH = 340;
const CHAT_HEIGHT = 420;
const CHAT_GAP_PX = 8; // clearance between pet and bubble

// v1.2 Task 4: sessions panel — right-click on the pet toggles it. The window
// lifecycle copies the chat mode (hide/show, never destroyed; created visible;
// closed from inside via ×/Esc or light-dismiss — acceptance-fix-14).
const SESSIONS_LABEL = "sessions";
const SESSIONS_WIDTH = 320;
const SESSIONS_HEIGHT = 380;

// ===== 任务浮窗（2026-11 task-card round）=====
//
// 独立透明置顶窗（label "taskcard"），锚定/生命周期照抄气泡窗模式。职责
// 切分：pet 窗持状态机（taskcard-state.ts 纯函数 + 本区状态）做裁决，经
// `task-card-update` 下发决策；卡片窗纯执行（渲染/自量高/setSize/show-
// hide 动画），× 只回执 `task-card-dismissed` 不自行隐藏——状态单向。
// 窗 lazy 创建：首个可见决策前不存在（启动不凭空建空窗）。
const TASK_CARD_LABEL = "taskcard";
/** 任务卡圆钮与助手的贴头距离：负值 = 圆钮底缘压进发丝低 alpha 区
 * 22px——那一带像素近不可见（cellHeadGapPx 实测 45×zoom 才到可见头），
 * 置顶宠物窗只会给圆钮下缘一点淡影，观感「圆钮贴在猫头上」。
 * 若换了形象后发丝变得实，此值需回正。 */
const TASK_CARD_GAP_PX = -22;

// wire shape 与 taskcard.ts 各自声明副本（沿 chat-event 先例）。
// 堆叠语义（Sora 指定）：entries[0] 渲染在最上（最新），每张单独可关。
interface TaskCardEntryPayload {
  sid: string;
  mode: "running" | "done";
  project: string | null;
  activity: string | null;
}

interface TaskCardUpdatePayload {
  visible: boolean;
  entries: TaskCardEntryPayload[];
  collapsed: boolean;
  /** 牌堆展示高度上限（逻辑 px；null = 无上限，如显示器探测失败）。
   * 放不下的旧卡不渲染，圆钮活跃数仍报全量。 */
  maxDeckHeight: number | null;
}

/** pet → card：圆钮在窗内的横向偏移（逻辑 px，0 = 窗正中）。助手贴近左右
 * 屏缘时卡片窗被显示器钳住（卡片完整可见），圆钮按被钳量反向偏移——恒居
 * 中于头顶。随每次窗位重锚下发（tick / 拖拽跟随 / 高度重锚），与窗位同一
 * 节奏；不并入 task-card-update——拖拽帧只重放窗、不重发整份决策。 */
interface TaskCardAnchorPayload {
  shiftX: number;
}

interface TaskCardDismissedPayload {
  sid: string | null;
}

interface TaskCardHeightPayload {
  height: number;
}

let taskCardWin: WebviewWindow | null = null;
let taskCardCreateInFlight = false; // 轻量防线：创建竞态（沿 sessions，无 spawn 耦合）
const taskCardDismissedSids = new Set<string>(); // × 闩集合（sid 键，各自回合结束清）
let taskCardCompletion: ActiveCompletion | null = null; // 「✓ 完成」保持态
let taskCardHeight = CARD_INITIAL_HEIGHT; // 卡片页回报的当前内容高度（锚定用）
let taskCardShowing = false; // pet 侧可见性镜像（dragTick 跟随用）
let taskCardCollapsed = false; // 收起态（Sora 指定的 Codex 交互，应用生命周期内保持）

// Light-dismiss (acceptance round 5): both close paths — the bubble's own
// blur-close and the pet's toggle-close — stamp chatClosedAt; a pet click
// inside the grace window right after a close is ignored, so the losing
// side of the blur/toggle race cannot instantly reopen the bubble.
const CHAT_REOPEN_GRACE_MS = 350;
let chatClosedAt = 0;

// v1.2 Task 3（通知点击聚焦，启发式）：桌面端插件拿不到通知的原生点击事件——
// 点通知的实际效果是 macOS 激活本应用，pet 窗随之获得焦点。于是「发通知后
// 短时间内 pet 窗 focus=true」就是「用户点了通知」的替身：60s 窗口内 pet 窗
// 聚焦且气泡自该通知起从未显示过 → reveal（复用既有 show 链路）。固有语义：
// 60s 内 Cmd-Tab 切走再切回同样触发（README 已知限制）；未来插件支持原生
// 点击事件时可整体替换。
const NOTIFICATION_FOCUS_WINDOW_MS = 60_000;
let lastNotificationAt = 0;
// 「已显示」闩（边界②）：气泡任一显示路径盖闩、发通知成功时复位——用户已
// 为这条通知开过（又关掉）气泡后，后续激活不得再自动弹。
let bubbleShownSinceNotification = true;

// ===== Debug line =====

// Diagnostic facility: every breadcrumb/failure lands in the persisted
// debug.log (append_debug). The v1.1-era on-screen red line under the pet is
// gone (no #debug-line element) — it read as part of the pet UI and detached
// from the sprite when the window-top slide shipped — so setDebugLine is a
// guarded no-op kept for call-site stability.
let debugClearTimer: ReturnType<typeof setTimeout> | undefined;

function setDebugLine(msg: string, clearAfterMs?: number): void {
  if (debugClearTimer !== undefined) {
    clearTimeout(debugClearTimer);
    debugClearTimer = undefined;
  }
  const el = document.getElementById("debug-line");
  if (el) el.textContent = msg;
  if (clearAfterMs !== undefined) {
    debugClearTimer = setTimeout(() => {
      debugClearTimer = undefined;
      const el = document.getElementById("debug-line");
      if (el) el.textContent = "";
    }, clearAfterMs);
  }
}

// Failure path: console.error + debug line + persisted log (append_debug is
// fire-and-forget; logging failures are silently ignored).
function showDebug(msg: string): void {
  console.error(msg);
  setDebugLine(msg);
  void invoke("append_debug", { line: msg }).catch(() => {});
}

// Breadcrumb (fix round 2): informational step marker on the same debug line,
// no console.error — later crumbs overwrite earlier ones, and success tails
// pass a clearAfter so the line empties itself once everything worked.
// Also mirrored into the persisted log.
function debug(msg: string, clearAfterMs?: number): void {
  setDebugLine(msg, clearAfterMs);
  void invoke("append_debug", { line: msg }).catch(() => {});
}

// Best-effort readable text for arbitrary error values (invoke rejections are
// usually plain strings, JS failures are Error objects).
function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string") return msg;
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

// ===== Sprite player =====

// Exactly one rAF chain runs at a time: each play() bumps rafToken so the
// previous chain stops on its next frame. One-shot animations (wave/done)
// fall back to the current base animation (idle/working) when finished.
let petEl: HTMLDivElement | null = null;
/** 当前形象的动画表（空行兜底之后的那一份） */
let anims: AnimationDef[] = [];
/** 形象在 192×208 的层里的显示比例（sprite.ts 的 fit）：1 是原尺寸 */
let petFit = 1;
/** 当前这张图的行数：Codex 的三代网格是 9、11、17 行 */
let sheetRows = 0;
let rafToken = 0;
// The pending rAF handle of the live chain (v1.2 Task 2): kept so the loop can
// be canceled outright when the page hides (visibilitychange pause).
let rafId: number | null = null;
// True while the loop is canceled by a hidden page — the resume path only
// restarts a loop it actually paused (never injects a spurious play pre-init).
let loopPausedByHidden = false;
// session working（session-status 事件）：base 动画经 baseOf() 派生，
// 不再直接持有动画名（形象动作 v2：裁决在 pet-anim.ts，Task 4 接管编排）。
let busy = false;
// The animation the live chain is playing — the restart point when the page
// becomes visible again (elapsed re-bases at 0 there).
let currentAnimName = "idle";
// base 动画名（裁决在 pet-anim）：busy → working 循环；空闲 → idle（自有形象是
// 单帧，播放器按「静止=无链」特例处理；导入的 Codex 形象是循环）。
const baseOf = (): string => baseAnimOf(busy);
// The sprite cell currently on screen (alpha hit testing reads this).
let curFrame = { row: 0, col: 0 };
// v1.2 Task 2 自检计数器：真实 style 写入次数（60s 汇报一次到 debug.log）。
let spriteWriteCount = 0;

function playAnimation(name: string): void {
  const anim = anims.find((a: AnimationDef) => a.name === name);
  if (!anim || !petEl) {
    console.error(`animation "${name}" is not in this pet's table`);
    return;
  }
  currentAnimName = name;
  // 静止态特例（形象动作 v2）：单帧 loop = 画一帧就走，**不起 rAF 链**——
  // 静止零开销（原 idle 循环 ≈180 次样式写入/分钟）。bump token 杀旧链
  // （旧链 pending 回调下一拍撞 token 检查自灭），无链可排 → visibilitychange
  // 恢复对无链态是 no-op（loopPausedByHidden 不置位）。
  if (anim.loop && anim.frames === 1) {
    const frame = { row: anim.row, col: anim.startCol ?? 0 };
    petEl.style.backgroundPosition = cellOffset(anim.row, frame.col, petFit);
    curFrame = frame;
    spriteWriteCount++;
    rafToken++;
    return;
  }
  const token = ++rafToken;
  const totalMs = durationMs(anim); // 循环 Infinity；单次 = 各帧时长之和
  let start: number | null = null;
  // 每条链一份判定基准，换动画/换形象（都经 playAnimation）自然重置——陈旧
  // 判定不可能跨链泄漏，首帧必写一次。见 shouldWriteFrame（sprite.ts）。
  let lastWritten: { row: number; col: number } | null = null;
  const tick = (now: number): void => {
    if (!petEl || token !== rafToken) return; // superseded by a newer play
    if (start === null) start = now;
    const elapsed = now - start;
    if (elapsed >= totalMs) {
      playAnimation(baseOf()); // one-shot finished → base state
      return;
    }
    const col = frameAt(anim, elapsed);
    const frame = { row: anim.row, col };
    // CPU 优化（v1.2 Task 2）：仅帧号变化才落笔。此前每个 rAF tick（60Hz
    // ≈3600 次/分、120Hz ProMotion ≈7200 次/分）都做一次 CSSOM 字符串解析
    // + 样式失效，而 idle 只有 4 帧（fps 3）——绝大多数写入是恒等重写。
    if (shouldWriteFrame(lastWritten, frame)) {
      petEl.style.backgroundPosition = cellOffset(anim.row, col, petFit);
      lastWritten = frame;
      curFrame = frame;
      spriteWriteCount++;
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

// ===== 形象动作 v2 编排：petAnimTick（唯一会 playAnimation 的决策入口）=====

// 模块态：微动时钟。nextMicroAt 初值 MAX_SAFE_INTEGER——形象挂载前不微动。
let nextMicroAt = Number.MAX_SAFE_INTEGER;
let microPollTimer: number | null = null;
/** 形象表里带 micro 的条目名，空闲时随机抽一个播；导入的 Codex 形象没有 */
let microNames: string[] = [];

const randMicroDelay = (): number =>
  MICRO_MIN_MS + Math.random() * (MICRO_MAX_MS - MICRO_MIN_MS);

const isOneShot = (name: string): boolean =>
  anims.find((a: AnimationDef) => a.name === name)?.loop === false;

// 事件动画入口（done / wave / failed）：表里没有这个动作（例如它所在的行是空的，
// 被兜底删掉了）、或另一个事件动画正在播，就什么都不做；否则播它，并重排微动
// 时钟（事件之后助手要安静一会儿）。
function playEvent(name: string): void {
  if (!anims.some((a: AnimationDef) => a.name === name)) return;
  if (!shouldPlayEvent(currentAnimName, isOneShot(currentAnimName))) return;
  nextMicroAt = Date.now() + randMicroDelay();
  playAnimation(name);
}

// 每 tick 把模块态翻译成 decidePetAnim 入参（随机数在此掷，函数保持确定
// 性）。同步、幂等：无事发生时 decision.play = null，重复调用零副作用。
function petAnimTick(): void {
  const now = Date.now();
  const d = decidePetAnim(
    {
      busy,
      currentAnim: currentAnimName,
      currentIsOneShot: isOneShot(currentAnimName),
      microChoice:
        microNames.length === 0
          ? null
          : microNames[Math.floor(Math.random() * microNames.length)],
      microDue: now >= nextMicroAt,
      hidden: document.hidden,
      nextDelayMs: randMicroDelay(),
    },
    now,
  );
  if (d.play !== null) {
    playAnimation(d.play);
  }
  // 仅 wave/micro 携带重排时刻（>0）；base 归位的 play 携带 0，不得采
  // ——否则 busy 翻转会把时钟砸归零，下一拍冒一次多余微动（Ruling）。
  if (d.nextMicroAt > 0) {
    nextMicroAt = d.nextMicroAt;
  }
}

// 微动调度：1s 心跳喂 tick（到期与否由 decidePetAnim 判，顺带自愈 base
// 漂移）。幂等启动，换形象/蒙版重载不叠加。
function startMicroPoll(): void {
  if (microPollTimer !== null) return;
  microPollTimer = window.setInterval(petAnimTick, 1000);
}

// ===== Sprite loop pause (v1.2 Task 2, document.hidden) =====

// Hidden → cancel the pending frame: WebKit already stops firing rAF for
// hidden pages, but canceling makes the stop explicit and drops the queued
// callback. Only the sprite loop is touched — event listeners and polling are
// Rust-side (watcher/chat) and never ran in this window's JS anyway.
// Visible → replay the animation the chain was running (currentAnimName):
// playAnimation re-bases start at null, so elapsed counts from 0 and the
// sprite resumes from its first frame instead of jumping across the whole
// hidden gap.
function onVisibilityChange(): void {
  if (document.hidden) {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
      loopPausedByHidden = true;
      debug("sprite loop paused (hidden)", 5000);
    }
  } else if (loopPausedByHidden) {
    loopPausedByHidden = false;
    debug("sprite loop resumed (visible) — elapsed re-based", 5000);
    playAnimation(currentAnimName);
    petAnimTick(); // 补拍隐藏期到期的微动（decidePetAnim 的 hidden 抑制已解除）
  }
}

function setupSpriteLifecycle(): void {
  document.addEventListener("visibilitychange", onVisibilityChange);
}

// ===== Sprite write telemetry (v1.2 Task 2, debug.log only) =====

// Low-frequency self-check for the frame-change optimization: every 60s the
// actual style-write count lands in debug.log (NOT on the debug line) and the
// counter resets. Expected shape: before = one write per rAF tick (≈3600/min
// at 60Hz, ≈7200/min on 120Hz ProMotion); after = frame changes only
// (fps × 60 — idle 静止无链 ≈0（形象动作 v2），working ≈360/min，微动偶发，hidden ≈0).
const SPRITE_WRITE_REPORT_INTERVAL_MS = 60_000;

function setupSpriteWriteTelemetry(): void {
  window.setInterval(() => {
    void invoke("append_debug", {
      line: `sprite style writes (60s): ${spriteWriteCount}`,
    }).catch(() => {});
    spriteWriteCount = 0;
  }, SPRITE_WRITE_REPORT_INTERVAL_MS);
}

// ===== Pixel-accurate hit testing (acceptance round 2) =====

// Clicks on transparent pixels should fall through to the desktop — only the
// cat's body is interactive. The spritesheet's alpha channel is the mask: the
// full sheet is decoded once, and each mousemove probes the alpha of the
// sprite cell currently on screen at the cursor position.
const ALPHA_THRESHOLD = 16; // 0–255; below → transparent → ignore mouse

let sheetAlpha: Uint8ClampedArray | null = null; // RGBA of the whole sheet
let ignoringMouse = false;
let dragging = false; // hoisted so the hit-test probe can pin non-ignore
let pointerPressed = false; // mousedown→mouseup 之间：轮询/命中探针禁止翻穿透
// 精灵在窗内的上滑偏移（逻辑 px，≤0）：窗口顶被 AppKit 钳在屏幕顶
// （setFrameTopLeftPoint → constrainFrameRect，写负 y 被无声拍回）后，剩余
// 向上位移由精灵 element top 上移承担——猫头贴线的载体。松手保持（猫停在
// 高处），下拉自动归零（splitVerticalTarget 的连续性），缩放重排不改它。
let elemYShift = 0;

function applySpriteShift(): void {
  if (petEl) petEl.style.top = `${ELEM_Y + elemYShift}px`;
}

// 解码一整张图的透明度（RGBA）。只返回数据、不碰模块状态：挂载流程把它与
// 行数、动画表、比例一起算完，最后一步才换齐——半路被更新的挂载盖过去的那
// 一次，不会留下与屏幕上那只形象对不上的蒙版。解码不出来是 null（已写日志）。
async function loadAlphaMask(blob: Blob, rows: number): Promise<Uint8ClampedArray | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = SHEET_W;
    canvas.height = rows * CELL_H;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2d context unavailable");
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return ctx.getImageData(0, 0, SHEET_W, rows * CELL_H).data;
  } catch (err) {
    showDebug(`alpha mask load failed: ${errorText(err)}`);
    return null;
  }
}

// Logical cursor position → alpha of the on-screen sprite pixel. The sprite
// layer (192×208) sits offset (ELEM_X, ELEM_Y + elemYShift) inside the
// oversized window and is scaled by petZoom around its bottom-center; a
// window point maps back through the inverse transform:
//   sprite = origin + (window − layer offset − origin) / zoom
// with origin = (CELL_W/2, CELL_H) in layer coords. At zoom 1.0 this reduces
// to the legacy (x − ELEM_X, y − ELEM_Y) element mapping — pixel-identical.
// elemYShift ≠ 0（顶部贴线的窗内上滑，见 dragTick）时命中映射随之平移。
function alphaAt(wx: number, wy: number): number {
  if (!sheetAlpha) return 255; // no mask → treat everything as opaque
  const lx = CELL_W / 2 + (wx - ELEM_X - CELL_W / 2) / petZoom;
  const ly = CELL_H + (wy - (ELEM_Y + elemYShift) - CELL_H) / petZoom;
  // 层上的点 → 格子里的位置。形象缩过（petFit < 1）时格子只占层的底部中间，
  // 这一步同时把缩放换算掉；层上的透明边带落在格子外，算穿透。
  const cell = cellPointAt(lx, ly, petFit);
  if (!cell) return 0;
  const px = Math.min(SHEET_W - 1, Math.floor((curFrame.col + cell.x / CELL_W) * CELL_W));
  const py = Math.min(sheetRows * CELL_H - 1, Math.floor((curFrame.row + cell.y / CELL_H) * CELL_H));
  return sheetAlpha[(py * SHEET_W + px) * 4 + 3];
}

// ⚙ 大小滑杆 / 启动设置（acceptance-fix-12）：transform: scale() 以
// bottom-center 为原点——脚贴同一地面线、水平中心不漂（合成器路径，无重排）。
// 命中映射（alphaAt）读同一 petZoom，缩放后点击穿透仍贴合猫体。
function applyPetZoom(z: number): void {
  petZoom = clampPetZoom(z);
  if (petEl) {
    petEl.style.transform = `scale(${petZoom})`;
  }
}

// One global-cursor probe → window-logical coords → the alpha of the live
// frame at that point (click-through). 255 when the mask isn't loaded yet
// (poll then keeps the window clickable, same as the pre-mask default).
async function probeAlpha(): Promise<number> {
  const win = getCurrentWindow();
  const [cursor, origin, sf] = await Promise.all([
    cursorPosition(),
    win.outerPosition(),
    win.scaleFactor(),
  ]);
  const wx = (cursor.x - origin.x) / sf;
  const wy = (cursor.y - origin.y) / sf;
  return alphaAt(wx, wy);
}

// 全局光标轮询（恒定运行，蒙版就绪后启动，双向翻转）：macOS 只给 key 窗口
// 投递 mouse-moved，pet 窗失焦后 applyHitTesting 收不到事件，ignore 状态会
// 冻结在「可点击」——整个窗口矩形（含透明区）都吃点击/拖拽/右键（即「可点
// 击区域大于形象」）。轮询补上失焦态：透明 → 置穿透（新增）；不透明 → 翻回
// 可点（既有行为，ignored 时 webview 收不到任何事件、唯有全局轮询能救）。
let cursorPollTimer: number | null = null;

function startCursorPoll(): void {
  if (cursorPollTimer !== null) return;
  cursorPollTimer = window.setInterval(() => {
    void (async () => {
      // gesturing（原 busy 局部名）：模块级 busy 已是 session working 语义
      // （baseOf/petAnimTick），改名避免同文件双「busy」歧义。
      const gesturing = pointerPressed || dragging;
      const live = await probeAlpha();
      const ignore = decideCursorIgnore(live, gesturing, ALPHA_THRESHOLD);
      setIgnoreMouse(ignore);
    })().catch((err: unknown) => {
      // Fail open: any probe failure returns the window to clickable.
      console.error("cursor poll failed:", err);
      setIgnoreMouse(false);
    });
  }, 100);
}

function setIgnoreMouse(
  ignore: boolean,
): void {
  if (ignoringMouse === ignore) return; // only flip on state change
  ignoringMouse = ignore;
  getCurrentWindow()
    .setIgnoreCursorEvents(ignore)
    .catch((err: unknown) => {
      // Fail open: permission/IPC failure must not leave the pet unclickable.
      console.error("setIgnoreCursorEvents failed:", err);
      ignoringMouse = false;
    });
}

// forward:true keeps mouse-MOVE events arriving while ignored, so the probe
// can flip back to non-ignore as soon as the cursor is over the cat again.
// While dragging, pin non-ignore (a drag must never lose its window).
function applyHitTesting(e: MouseEvent): void {
  if (!sheetAlpha) return;
  // 手势进行中钉住可点：拖拽绝不能丢窗口；按下中翻穿透会吃掉 mouseup。
  if (pointerPressed || dragging) {
    setIgnoreMouse(false);
    return;
  }
  setIgnoreMouse(
    decideCursorIgnore(alphaAt(e.clientX, e.clientY), false, ALPHA_THRESHOLD),
  );
}

// ===== Backend events =====

// watcher.rs emits session-status { working } / turn-complete { sessionId, cwd, summary }.
interface SessionStatusPayload {
  working: boolean;
}

interface TurnCompletePayload {
  sessionId: string;
  cwd: string;
  summary: string;
  // Session context (acceptance round 4, additive fields): the registry
  // entry's name and the turn_duration row's durationMs (null when absent).
  name: string;
  durationMs: number | null;
  // 这一回合以接口报错结束：null 或 "api-error"（watcher.rs，2026-12）。
  // 这条路上其余副作用照旧（任务卡、通知、聊天记录行），只把动画换成失败。
  failed: string | null;
}

// 用户中断的回合（watcher.rs 的 turn-failed，2026-12）：中断的回合没有结束行，
// 所以单独一个事件。
interface TurnFailedPayload {
  sessionId: string;
  cwd: string;
  name: string;
  reason: string; // 目前只有 "interrupted"
}

// v1.2 Task 4: watcher 每 tick 对 alive 列表整体 emit 的会话快照（多会话
// 视图面板的数据源；pet 自有 chat 进程沿用 self_pids 过滤、不在其中）。
interface SessionRow {
  sessionId: string;
  cwd: string;
  name: string;
  status: string;
  updatedAtMs: number;
  // v1.3 Task 1：最近工具活动，恒在场、无值 null（watcher.rs 同款契约，
  // sessions.ts 按 string|null 消费——本窗只转发快照，类型保持一致）。
  activity: string | null;
}

interface SessionsSnapshotPayload {
  sessions: SessionRow[];
}

// 最新一份快照（v1.2 Task 4）：面板本身在 sessions 窗，pet 窗只存一份数据，
// 用于新开面板时的补发——窗口 created 派发时新页面 listen 往往尚未注册，
// 首批补发被安全丢弃，front-loaded 重发兜住（与 chat-history 同机制）。
let latestSessions: SessionsSnapshotPayload | null = null;

// Session-context formatting (acceptance round 4) — projectOf /
// formatDuration / truncateForNotification live in format.ts (test-infra L1
// extraction), pure helpers shared with chat.ts.

function setupListeners(): void {
  void listen<SessionStatusPayload>("session-status", (e) => {
    busy = e.payload.working;
    petAnimTick(); // 裁决归 pet-anim：base 归位 / one-shot 让位回落机制
  });

  // ⚙ 大小滑杆（acceptance-fix-12）：chat 窗 input 即时 emit，pet 实时缩放
  // 并同步命中映射（alphaAt 读同一 petZoom）。
  void listen<{ zoom: number }>("pet-zoom-changed", (e) => {
    applyPetZoom(clampPetZoom(e.payload.zoom));
    void taskCardTick(); // headTop 随缩放变 → 卡片锚点重算
  });

  void listen<TurnCompletePayload>("turn-complete", (e) => {
    // Acceptance round 1: notification evidence chain — the listener entry
    // and each notification branch leave one persisted breadcrumb, so a
    // silent no-notification has a timeline (debug.log) to diff against.
    debug(
      `turn-complete received: sid=${e.payload.sessionId} summary=${e.payload.summary}`,
    );
    playEvent(e.payload.failed ? "failed" : "done");
    // 任务浮窗：完成翻转——卡片翻「✓ 完成 + 项目名」保持 DONE_HOLD_MS
    // 后由判定自然失效（busy 已空 → 淡出）。系统通知链路保持不变。
    taskCardCompletion = {
      sid: e.payload.sessionId,
      project: projectOf(e.payload.cwd),
      expiresAt: Date.now() + DONE_HOLD_MS,
    };
    // 本回合已被 ×：完成致意一并静音（终审 I2，规格反目标「× 后安静到
    // 下回合」），闩在此清——下回合恢复浮现。闩不在 tick 里按「离开
    // busy」清：首尾相接的回合快照中 sid 从不离开 busy，会把下回合也
    // 静音（终审 Minor 2 即此坑）。
    taskCardDismissedSids.delete(e.payload.sessionId);
    void taskCardTick();
    const project = projectOf(e.payload.cwd);
    const dur = formatDuration(e.payload.durationMs);
    const ctx = dur ? `${project}（${dur}）` : project;
    // DESIGN §5.3: the bubble window also shows the result summary. Global
    // broadcast — the chat window (if open) picks it up as a system line.
    // project/durationMs are additive context fields (acceptance round 4).
    void emit("turn-summary", {
      sessionId: e.payload.sessionId,
      summary: e.payload.summary,
      project,
      durationMs: e.payload.durationMs,
    }).catch((err: unknown) => console.error("turn-summary emit failed:", err));
    // v1.1: mirror the finished turn into the history log (same ✓ wording the
    // chat window's summary line uses, so reopen keeps the session context).
    recordEntry(
      "system",
      `✓ 任务完成 · ${ctx}：${e.payload.summary ? e.payload.summary : "（无文本摘要）"}`,
    );
    // macOS gates notifications behind a one-time system authorization:
    // query first, then request when missing. The first turn-complete after
    // install therefore pops the system dialog — expected (acceptance fix:
    // this used to be query-only and silently skipped on denied permission).
    void (async () => {
      let granted = await isPermissionGranted();
      debug(`notification permission: ${granted ? "granted" : "not granted"}`);
      if (!granted) {
        granted = (await requestPermission()) === "granted";
        debug(
          `notification permission request: ${granted ? "granted" : "denied"}`,
        );
      }
      if (granted) {
        sendNotification({
          title: `任务完成 · ${ctx}`,
          body: e.payload.summary
            ? truncateForNotification(e.payload.summary)
            : "查看 Claude Code 终端",
        });
        // v1.2 Task 3: 发送成功 → 盖时刻戳（启发式聚焦的时间锚）并复位
        // 「已显示」闩；此刻气泡若正开着，摘要已随 turn-summary 上屏——
        // 视为已显示过，后续激活不再自动弹。
        lastNotificationAt = Date.now();
        bubbleShownSinceNotification = false;
        debug(`notification sent at ${lastNotificationAt}`);
        try {
          const open = await WebviewWindow.getByLabel(CHAT_LABEL);
          if (open && (await open.isVisible().catch(() => false))) {
            bubbleShownSinceNotification = true;
          }
        } catch {
          // 气泡窗从未创建过 → 无需补闩
        }
      } else {
        debug("notification skipped: permission not granted");
      }
    })().catch((err: unknown) => showDebug(`notification failed: ${errorText(err)}`));
  });

  // 回合被用户中断：只播失败动作，并把该会话从「× 过的卡本回合静音」的集合里
  // 拿掉——回合结束了，下回合照常浮现（静音本来在回合结束时清，中断的回合此前
  // 没有这个时机）。不发通知、不写聊天记录行、不广播摘要：中断的回合现在也
  // 没有这些。
  void listen<TurnFailedPayload>("turn-failed", (e) => {
    debug(`turn-failed received: sid=${e.payload.sessionId} reason=${e.payload.reason}`);
    playEvent("failed");
    taskCardDismissedSids.delete(e.payload.sessionId);
  });

  // 设置窗口换了形象 → 重新向形象目录要这一只（新放进 ~/.cc-pets/pets/ 的包
  // 无需重启即可见）+ 换背景图 + 重启精灵动画 + 重载 alpha 命中蒙版。
  void listen<{ petId: string }>("pet-changed", (e) => {
    debug(`pet-changed: ${e.payload.petId}`, 5000);
    mountPet(e.payload.petId).catch((err: unknown) =>
      showDebug(`pet switch failed: ${errorText(err)}`),
    );
  });

  // v1.2 Task 4: 每 tick 的会话快照只落「最新一份」（见 latestSessions），
  // 渲染是 sessions 窗自己的事；本窗监听仅为新开面板补发数据。
  void listen<SessionsSnapshotPayload>("sessions-snapshot", (e) => {
    latestSessions = e.payload;
    void taskCardTick(); // 任务浮窗决策 tick（busy 转变 / 活动更新）
  });

  // 任务浮窗回执两则：× 关闭 → 盖 sid 闩并重新裁决（本回合静音，回合结束
  // 由判定清闩）；高度回报 → 记账 + 可见时重锚定（高度变 → 锚点变）。
  void listen<TaskCardDismissedPayload>("task-card-dismissed", (e) => {
    if (e.payload.sid === null) return;
    if (taskCardCompletion !== null && taskCardCompletion.sid === e.payload.sid) {
      // done 卡上的 ×：清保持态立即收场，不盖回合闩——回合已结束，闩只
      // 会错杀下回合（终审 I2 附带缺陷：done 卡 × 最长 4 秒无响应）
      taskCardCompletion = null;
    } else {
      taskCardDismissedSids.add(e.payload.sid); // running 卡上的 ×：本回合静音
    }
    void taskCardTick();
  });
  void listen<TaskCardHeightPayload>("task-card-height", (e) => {
    taskCardHeight = e.payload.height;
    if (taskCardShowing && taskCardWin) {
      void anchorTaskCard();
    }
  });
  // 圆钮回执（v2.0 收起/展开，Codex 同款）：翻转裁决，tick 下发新态
  void listen("task-card-toggle", () => {
    taskCardCollapsed = !taskCardCollapsed;
    void taskCardTick();
  });

  // v1.2 Task 3: pet 窗聚焦 = 应用被激活（点通知 / Cmd-Tab 切回 / Dock 点击
  // 都走这里）——启发式把「60s 内有未消费的通知」当成弹气泡的许可。
  void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
    // v1.3 Task 2 失焦保险丝：自绘拖拽依赖 mousemove 事件流（AppKit 只投递
    // 给 key 窗口）——拖拽中意外失焦（Spotlight/别的应用抢焦点）时事件流会
    // 断，手势状态不能卡死在 dragging，立即收尾。
    if (!focused) {
      if (dragging) endSelfDrawnDrag();
      // 失焦后 mouseup 永远不会到达——按下态一并清掉，手势钉不能卡死。
      pointerPressed = false;
      return;
    }
    if (Date.now() - lastNotificationAt >= NOTIFICATION_FOCUS_WINDOW_MS) return;
    if (bubbleShownSinceNotification) return;
    revealChatForNotification().catch((err: unknown) =>
      showDebug(`notification-focus failed: ${errorText(err)}`),
    );
  });
}

// ===== Chat history log (v1.1, A 档) =====

// The pet window owns the in-memory conversation log so it survives bubble
// window close/reopen; quitting the app clears it. Recording points: the chat
// window reports its own sends via "chat-user-message"; the backend
// "chat-event" stream and watcher turn summaries are mirrored here.
const CHAT_LOG_CAP = 200;

interface ChatUserMessagePayload {
  text: string;
}

// Same wire shape chat.rs emits (chat.ts declares its own copy).
interface ChatEventPayload {
  kind: "init" | "text" | "done";
  text: string;
}

const chatLog: ChatEntry[] = [];
let pendingAssistant = ""; // streamed "text" fragments of the current turn

function recordEntry(role: ChatEntry["role"], text: string): void {
  pushCapped(
    chatLog,
    { role, text, ts: new Date().toLocaleTimeString() },
    CHAT_LOG_CAP,
  );
}

function setupChatLog(): void {
  // ① the chat window reports each send (it renders its own local echo).
  void listen<ChatUserMessagePayload>("chat-user-message", (e) => {
    recordEntry("user", e.payload.text);
  });

  // ② mirror the chat-event stream: accumulate "text" fragments, finalize on
  // "done" — accumulated stream wins; when it is empty fall back to done.text
  // (a pure tool turn streams nothing but carries the result). "init" is a
  // system entry.
  // ③ clear-screen（acceptance-fix-10）：chat 窗已自行清空 DOM，这里同步
  // 清空持久日志使两边一致。claude 进程/会话上下文不动（「重开会话」走
  // chat_restart 命令，不经此事件）。在途回合的流式片段（pendingAssistant）
  // 保留，随该回合 done 正常落一条 assistant；resetStream（fix-11）由重开
  // 路径置真——旧进程被杀后 done 永不到达，残留片段必须复位，否则会黏进
  // 新会话首个回合的账目。
  void listen<{ resetStream?: boolean }>("chat-clear-history", (e) => {
    chatLog.length = 0;
    if (e.payload?.resetStream) {
      pendingAssistant = "";
    }
  });

  void listen<ChatEventPayload>("chat-event", (e) => {
    if (e.payload.kind === "init") {
      // "会话已连接" is connection state, not conversation content — and the
      // backend emits one init per QUERY (process start + every chat_send),
      // so recording it here made the persistent log accumulate duplicate
      // connection lines that re-rendered on every reopen (acceptance round
      // 1). The live connected line is the chat window's own concern
      // (showConnected updates in place).
      return;
    }
    if (e.payload.kind === "text") {
      pendingAssistant += e.payload.text;
      return;
    }
    if (pendingAssistant !== "") {
      recordEntry("assistant", pendingAssistant);
    } else if (e.payload.text !== "") {
      recordEntry("assistant", e.payload.text);
    }
    pendingAssistant = "";
  });
}

// ③ Push the log into a freshly created chat window. Timing: the api dispatch
// of `tauri://created` fires when the create command RESOLVES — the webview
// exists but its page has not booted yet, so the chat window's
// listen("chat-history") is not registered and a single emit would be dropped
// into an empty page context. The chat side renders clear-then-redraw
// (idempotent), so repeated catch-up re-emits are harmless duplicates. The
// schedule is front-loaded (acceptance round 2): five pushes at
// 100/250/500/1000/2000ms so the history appears within ~250ms of opening;
// deliveries that land before the page listens are safely dropped.
function emitChatHistory(): void {
  const push = (): void => {
    emit("chat-history", { entries: [...chatLog] }).catch((err: unknown) =>
      console.error("chat-history emit failed:", err),
    );
  };
  push();
  for (const delayMs of [100, 250, 500, 1000, 2000]) {
    setTimeout(push, delayMs);
  }
}

// ===== Chat bubble window =====

// `new WebviewWindow` reports its outcome via `tauri://created` /
// `tauri://error`. In the installed @tauri-apps/api these two names are
// "local" events: the constructor dispatches them ONLY to handlers registered
// on the instance, and if none is registered the outcome is dropped silently —
// the swallowed-failure defect from acceptance. So the instance listeners are
// registered immediately after construction (their registration is
// synchronous, before the async IPC can settle). Attribution uses a
// creation-in-flight flag because `tauri://created` carries no payload and
// `tauri://error` carries the raw error — there is no `payload.label` to
// filter on. The global listeners below are belt-and-braces for any broadcast
// variant of these events; the flag dedupes against the instance listeners.
let chatCreateInFlight = false;

// Serialize open attempts (acceptance round 6 bug): a rapid double pet click
// issued two concurrent create attempts before either getByLabel could see
// the other's window — two webviews booted under the one "chat" label (log:
// two "chat window loaded" lines + two spawned pids), after which close()
// could not address the visible one: light-dismiss looked like "content
// cleared but won't close" and × was dead. Chained attempts re-run the full
// openChatWindow body (label check + in-flight skip) after the previous
// constructor settles, so only one webview can ever come into existence.
let chatOpenChain: Promise<void> = Promise.resolve();

function openChatWindowSerialized(): Promise<void> {
  const run = chatOpenChain.then(openChatWindow, openChatWindow);
  chatOpenChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function onChatWindowCreated(): void {
  if (!chatCreateInFlight) return;
  chatCreateInFlight = false;
  setDebugLine("chat window created", 5000);
  markBubbleShown(); // v1.2 Task 3: 气泡已上屏
  emitChatHistory(); // v1.1: only the creation path pushes (setFocus path skips)
  // Pet stays above the bubble (acceptance round 2): two alwaysOnTop windows
  // stack by creation order, so re-assert the pet's level whenever the chat
  // window (re)appears.
  reassertPetOnTop();
}

// See onChatWindowCreated — re-applying alwaysOnTop re-stacks the pet above
// the chat window. (Effect is for the user to verify; recorded in the report.)
function reassertPetOnTop(): void {
  getCurrentWindow()
    .setAlwaysOnTop(true)
    .catch((err: unknown) => showDebug(`setAlwaysOnTop failed: ${errorText(err)}`));
}

function onChatWindowError(payload: unknown): void {
  if (!chatCreateInFlight) return;
  chatCreateInFlight = false;
  showDebug(`chat window error: ${errorText(payload)}`);
}

function setupChatWindowListeners(): void {
  void listen("tauri://created", () => onChatWindowCreated());
  void listen("tauri://error", (e) => onChatWindowError(e.payload));
}

// Geometry probe shared by the chat bubble and the sessions panel (v1.2
// Task 4: extracted verbatim from openChatWindow so both windows place
// themselves the same way): top-left corner for a w×h window centered above
// the pet with an 8px gap — no headroom above → to the pet's right; right
// overflows → to the pet's left; final clamp into the monitor. All geometry
// is computed in LOGICAL pixels: outerPosition/outerSize/monitor metrics come
// back in physical pixels while the constructor options are logical — round 1
// mixed the two and the bubble landed half off-screen. Each probe reports its
// own failure — a silent `catch(() => null)` would leave the caller hanging
// with no visible trace; on failure the coordinate stays undefined and the
// OS picks the placement.
async function positionNearPet(
  width: number,
  height: number,
  pinBottom = false,
  gap: number = CHAT_GAP_PX,
): Promise<{ x?: number; y?: number; availH?: number; toggleShiftX?: number }> {
  const petWin = getCurrentWindow();
  const [mon, petPos, petSize, probeSf] = await Promise.all([
    currentMonitor().catch((err: unknown) => {
      showDebug(`currentMonitor failed: ${errorText(err)}`);
      return null;
    }),
    petWin.outerPosition().catch((err: unknown) => {
      showDebug(`outerPosition failed: ${errorText(err)}`);
      return null;
    }),
    petWin.outerSize().catch((err: unknown) => {
      showDebug(`outerSize failed: ${errorText(err)}`);
      return null;
    }),
    // Acceptance-fix-9: probed in parallel instead of a serial follow-up await.
    petWin.scaleFactor().catch((err: unknown) => {
      showDebug(`scaleFactor failed: ${errorText(err)}`);
      return 1;
    }),
  ]);
  if (!petPos || !petSize) return {};
  const sf = mon?.scaleFactor ?? probeSf ?? 1;
  const petL = {
    x: petPos.x / sf,
    y: petPos.y / sf,
    w: petSize.width / sf,
    h: petSize.height / sf,
  };
  // Sprite-aware vertical anchor (final-review 必修 1): the pet window is
  // oversized (288×312) and the sprite layer scales bottom-center, so the
  // visible head top is NOT the window top:
  //   head = petTop + ELEM_Y + elemYShift + CELL_H × (1 − petZoom)
  // (zoom 1.0 → head at +104, 0.5 → +208, 1.5 → +0 = the window top;
  // elemYShift = 顶部贴线的窗内上滑，见 dragTick / splitVerticalTarget).
  // 注意口径：这是**绘制内容上缘**（格顶 = 任何可见像素之上），不含
  // cellHeadGapPx——那 45px×zoom 是发丝低 alpha 区，锚点若含它，悬浮物
  // （圆钮）会被置顶宠物窗的发丝像素盖住（Sora 反馈轮实证）。头线到可
  // 见头之间的发丝带，视觉上由浮窗与猫「叠靠」自然填充。
  // Bubbles/panels sit 8px above that head line; at zoom 1.5 this
  // reproduces the legacy window-top anchoring exactly. 公式本体在
  // pet-layout.ts（headTopOf），扫描与产品共用。
  const headTop = headTopOf(petL.y, clampPetZoom(petZoom), elemYShift);
  // 放置算法本体在 placement.ts（纯函数 + 金测：正上→右→左回退、显示器
  // 钳制、workArea 下界、pinBottom 底边钉头线），此处只做探针取数与逻辑
  // 坐标换算。
  return computePlacement({
    mon: mon
      ? {
          x: mon.position.x / sf,
          y: mon.position.y / sf,
          w: mon.size.width / sf,
          h: mon.size.height / sf,
          workAreaTop: mon.workArea.position.y / sf,
        }
      : null,
    pet: { x: petL.x, y: petL.y, w: petL.w },
    headTop,
    width,
    height,
    gap,
    pinBottom,
  });
}

// Re-anchor an existing bubble/panel window to the cat's current position
// before showing it. positionNearPet runs only at creation time otherwise —
// with the hide/show lifecycle the window outlives the cat's location, and a
// dragged cat would keep popping the panel at its creation-time spot (the
// "fixed position" acceptance report). Geometry (above head → right → left
// side flip, on-screen clamps) is all inside positionNearPet.
async function placeWindowNearPet(
  win: WebviewWindow,
  width: number,
  height: number,
  label: string,
  pinBottom = false,
  gap: number = CHAT_GAP_PX,
): Promise<{ availH?: number; toggleShiftX?: number }> {
  const p = await positionNearPet(width, height, pinBottom, gap);
  const { x, y } = p;
  if (x === undefined || y === undefined) {
    debug(`${label} reposition skipped (probe failed)`, 5000);
    return { availH: p.availH, toggleShiftX: p.toggleShiftX };
  }
  await win
    .setPosition(new LogicalPosition(x, y))
    .catch((err: unknown) => showDebug(`${label} reposition failed: ${errorText(err)}`));
  return { availH: p.availH, toggleShiftX: p.toggleShiftX };
}

// 任务浮窗锚定（三条路径共用：决策 tick / 拖拽跟随 / 高度回报重锚）：
// 重放窗位 + 下发圆钮偏移。两者必须同拍——助手贴近屏缘时窗被显示器钳住
// 不再动，圆钮却在窗内继续偏移追头顶；只重放窗不发包，圆钮会掉回窗正中
// （离头）。返回纵向可用空间（tick 据此裁牌堆）。
async function anchorTaskCard(): Promise<number | undefined> {
  if (!taskCardWin) return undefined;
  const { availH, toggleShiftX } = await placeWindowNearPet(
    taskCardWin,
    CARD_WIDTH,
    taskCardHeight,
    TASK_CARD_LABEL,
    true,
    TASK_CARD_GAP_PX,
  );
  void emit("task-card-anchor", { shiftX: toggleShiftX ?? 0 } satisfies TaskCardAnchorPayload).catch(
    (err: unknown) => showDebug(`task-card-anchor emit failed: ${errorText(err)}`),
  );
  return availH;
}

// ===== 任务浮窗编排 =====

// 气泡可见性探测（卡片让位依据）：任何异常按不可见——fail-quiet，宁可不
// 藏也不把卡片错误压下去。
async function chatBubbleVisible(): Promise<boolean> {
  try {
    const chat = await WebviewWindow.getByLabel(CHAT_LABEL);
    if (!chat) return false;
    return await chat.isVisible();
  } catch {
    return false;
  }
}

// 决策 tick：调用点 = sessions-snapshot（2s）/ turn-complete / ×回执 /
// 点猫（气泡开关后即时让位或回归）/ 缩放变化（headTop 变）。判定本体在
// taskcard-state.ts（纯函数，回归钉在那层），这里只做编排：取数 → 裁决
// → 惰性建窗 → 下发 → 锚定。
async function taskCardTick(): Promise<void> {
  const decision = decideTaskCard({
    // SessionRow 结构兼容 TaskCardSession（终审 C2：busy 过滤在纯函数内，
    // 注册表 status 原样值是 "busy"——"working" 是 session-status 事件的
    // 字段名，不是行值）
    rows: latestSessions?.sessions ?? [],
    dismissedSids: [...taskCardDismissedSids],
    bubbleVisible: await chatBubbleVisible(),
    completion: taskCardCompletion,
    now: Date.now(),
  });
  taskCardShowing = decision.visible;

  // 惰性：不可见且窗未建 → 整个跳过（启动不凭空建空窗；窗已建则仍要
  // 下发 visible false 让卡片退场）。
  if (!decision.visible && taskCardWin === null) return;

  const card = await ensureTaskCardWindow();
  if (card === null) return; // 创建竞态/失败：下个 tick 重试

  // 先放置拿纵向可用空间（pinBottom：圆钮恒钉头线，牌堆向上溢出由卡片页
  // 按 maxDeckHeight 裁内容——Sora 反馈轮：圆钮不许被压到猫头上），再单次
  // 下发决策 + 裁剪上限（不可见路径无需放置，null = 无上限）。放置经
  // anchorTaskCard：窗位与圆钮偏移同拍下发。
  let availH: number | undefined;
  if (decision.visible) {
    availH = await anchorTaskCard();
    reassertPetOnTop(); // pet 压住 chat/panel（同气泡）
    // 卡片窗反压回 pet 之上（Sora 反馈轮根因修复）：任务卡窗 100% 落在
    // pet 矩形内，pet 置顶其上 → macOS 遮挡态 → WebKit 暂停合成，屏幕
    // 冻结在旧帧（DOM 在收起、画面不收）。pinBottom 后牌堆只存在于绘制
    // 上缘之上的净空，与猫像素零重叠——卡片窗必须永远在 pet 之上。
    await card.setAlwaysOnTop(true).catch((err: unknown) =>
      showDebug(`taskcard reassert failed: ${errorText(err)}`),
    );
  }
  void emit("task-card-update", {
    visible: decision.visible,
    entries: decision.entries,
    collapsed: taskCardCollapsed,
    maxDeckHeight: availH === undefined ? null : Math.max(availH - 40, 60),
  } satisfies TaskCardUpdatePayload).catch((err: unknown) =>
    showDebug(`task-card-update emit failed: ${errorText(err)}`),
  );
}

// 卡片窗 lazy 创建：getByLabel 命中直接用；未建且无 in-flight 才创建——
// visible:false 起（首帧等 pet 的 update 揭幕，避免白卡闪现），created
// 回调 fresh push 当前决策（新页面 listen 往往尚未注册，首批事件会丢，
// 沿 emitChatHistory 先例）。
async function ensureTaskCardWindow(): Promise<WebviewWindow | null> {
  try {
    const existing = await WebviewWindow.getByLabel(TASK_CARD_LABEL);
    if (existing) {
      // 终审 C3：槽必须随每条返回路径落账——不赋值则 taskCardWin 恒为
      // null，隐藏下发 / 拖拽跟随 / 高度重锚全是死代码
      taskCardWin = existing;
      return existing;
    }
  } catch (err) {
    showDebug(`taskcard getByLabel failed: ${errorText(err)}`);
  }
  if (taskCardCreateInFlight) return null; // 上一发未落：本轮跳过，下个 tick 再试
  taskCardCreateInFlight = true;
  const { x, y } = await positionNearPet(CARD_WIDTH, CARD_INITIAL_HEIGHT, true, TASK_CARD_GAP_PX);
  const card = new WebviewWindow(TASK_CARD_LABEL, taskCardWindowOptions(x, y));
  taskCardWin = card;
  void card.once("tauri://destroyed", () => {
    taskCardWin = null;
  });
  void card.once("tauri://created", () => {
    taskCardCreateInFlight = false;
    debug("task card window created", 5000);
    reassertPetOnTop();
    void card.setAlwaysOnTop(true).catch(() => {}); // 卡片窗压回 pet 之上（遮挡态根因，见 tick）
    void taskCardTick(); // fresh push
  });
  void card.once("tauri://error", (e) => {
    taskCardCreateInFlight = false;
    showDebug(`taskcard window error: ${errorText(e.payload)}`);
  });
  return card;
}

async function openChatWindow(): Promise<void> {
  debug("opening chat window…");

  let existing: WebviewWindow | null = null;
  try {
    existing = await WebviewWindow.getByLabel(CHAT_LABEL);
  } catch (err) {
    // Keep going: the create attempt below will surface its own outcome.
    showDebug(`getByLabel failed: ${errorText(err)}`);
  }
  if (existing) {
    // Serialized-chain re-entry (click raced a create): the bubble exists —
    // re-anchor to the cat's current position, then reveal + focus instead of
    // creating a duplicate label.
    debug("chat exists → show/focus", 5000);
    markBubbleShown(); // v1.2 Task 3: 气泡已上屏
    await placeWindowNearPet(existing, CHAT_WIDTH, CHAT_HEIGHT, "chat");
    await existing
      .unminimize()
      .catch((err: unknown) => showDebug(`chat unminimize failed: ${errorText(err)}`));
    await existing
      .show()
      .catch((err: unknown) => showDebug(`chat show failed: ${errorText(err)}`));
    await existing
      .setFocus()
      .catch((err: unknown) => showDebug(`chat setFocus failed: ${errorText(err)}`));
    reassertPetOnTop(); // pet must stay above the focused bubble
    return;
  }
  // Second line of defense against the double-create race (see
  // openChatWindowSerialized): an earlier create whose outcome event hasn't
  // landed yet must not be doubled up.
  if (chatCreateInFlight) {
    debug("create already in flight → skip", 5000);
    return;
  }
  debug("creating chat window…");

  // Preferred spot: centered above the pet with an 8px gap (shared probe —
  // see positionNearPet; v1.2 Task 4 extracted it for the sessions panel).
  const { x, y } = await positionNearPet(CHAT_WIDTH, CHAT_HEIGHT);

  // Outcome listeners are in place around the constructor (see above): the
  // instance handlers catch the api's local dispatch, the global handlers any
  // broadcast variant. Either way the outcome surfaces on the debug line.
  chatCreateInFlight = true;
  const chat = new WebviewWindow(CHAT_LABEL, {
    url: "chat.html",
    x,
    y,
    width: CHAT_WIDTH,
    height: CHAT_HEIGHT,
    decorations: false,
    transparent: true,
    // 刻意保留原生 shadow（不设 shadow: false）：实心圆角窗且 theme-c 浅米色无边框，关投影在白底上丢边界
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    // round 4: survive macOS Space switches — pet window gets the same via
    // tauri.conf.json (WindowConfig.visibleOnAllWorkspaces)
    visibleOnAllWorkspaces: true,
    // macOS: deliver the first click to the webview when the app is inactive
    // instead of swallowing it for app activation — one click opens the bubble
    // (WindowConfig.acceptFirstMouse → WryWebView.acceptsFirstMouse:).
    acceptFirstMouse: true,
  });
  void chat.once("tauri://created", () => onChatWindowCreated());
  void chat.once("tauri://error", (e) => onChatWindowError(e.payload));
  // Hide lifecycle (acceptance-fix-9): stamp the last time the chat went away
  // from THIS side too — every chat blur lands here, so the pet's toggle can
  // tell "hidden by this very click's blur" (within grace → stay hidden) from
  // "hidden earlier" (→ show). The destroyed stamp stays as the fallback for
  // system-initiated teardown.
  void chat.onFocusChanged(({ payload: focused }) => {
    if (!focused) chatClosedAt = Date.now();
  });
  void chat.once("tauri://destroyed", () => {
    chatClosedAt = Date.now();
  });
  // If neither event ever lands, the trail stops here — that absence is the
  // diagnostic signal (e.g. the IPC never settled).
  debug("constructor returned, waiting created/error…");
}

// ===== Click/drag =====

// Toggle semantics (acceptance round 5): with light-dismiss, focusing the
// bubble on pet click would fight the blur-close (click → blur → close →
// reopen). An open bubble is now closed by the click; a closed one opens.
async function onClickPet(): Promise<void> {
  debug("pet clicked");
  // 挥手（Sora 的决定，2026-12）：这次点击让对话窗出现或重新显示，就先挥一下；
  // 让它隐藏的点击、因刚收起而跳过的点击不挥。
  let existing: WebviewWindow | null = null;
  try {
    existing = await WebviewWindow.getByLabel(CHAT_LABEL);
  } catch (err) {
    // Keep going: fall through to the open path below.
    showDebug(`getByLabel failed: ${errorText(err)}`);
  }
  if (existing) {
    // Hide/show lifecycle (acceptance-fix-9): the webview is never destroyed,
    // so toggle = hidden ? show : hide — no page reload either way.
    const visible = await existing.isVisible().catch(() => true);
    if (visible) {
      debug("chat visible → hide (toggle)", 5000);
      chatClosedAt = Date.now();
      await existing
        .hide()
        .catch((err: unknown) => showDebug(`chat hide failed: ${errorText(err)}`));
      void taskCardTick(); // 气泡收起 → 卡片若仍 busy 即时回归
      return;
    }
    if (Date.now() - chatClosedAt < CHAT_REOPEN_GRACE_MS) {
      // The blur self-hide beat this click to it — the toggle already
      // happened via the blur path; do not instantly re-show.
      debug("chat just hid (blur race) → stay hidden", 5000);
      return;
    }
    debug("chat hidden → show", 5000);
    playEvent("wave"); // 对话窗重新出现：先挥一下，不等窗口
    markBubbleShown(); // v1.2 Task 3: 气泡已上屏
    await placeWindowNearPet(existing, CHAT_WIDTH, CHAT_HEIGHT, "chat");
    await existing
      .unminimize()
      .catch((err: unknown) => showDebug(`chat unminimize failed: ${errorText(err)}`));
    await existing
      .show()
      .catch((err: unknown) => showDebug(`chat show failed: ${errorText(err)}`));
    await existing
      .setFocus()
      .catch((err: unknown) => showDebug(`chat setFocus failed: ${errorText(err)}`));
    reassertPetOnTop();
    void taskCardTick(); // 气泡升起 → 卡片即时让位
    return;
  }
  if (Date.now() - chatClosedAt < CHAT_REOPEN_GRACE_MS) {
    // The blur self-hide beat this click to it — do not instantly re-show.
    debug("chat just hid → skip reopen (grace)", 5000);
    return;
  }
  playEvent("wave"); // 对话窗即将出现：先挥一下，不等窗口
  openChatWindowSerialized().catch((err: unknown) =>
    showDebug(`openChatWindow failed: ${errorText(err)}`),
  );
  void taskCardTick(); // 气泡创建中 → 卡片先让位（创建完成后 fresh push 亦会裁决）
  // spawn_chat resolves with the child pid (chat.rs: Ok(pid.to_string())).
  invoke<string>("spawn_chat")
    .then((pid) => debug(`spawn_chat ok: ${pid}`, 5000))
    .catch((err: unknown) => showDebug(`spawn_chat failed: ${errorText(err)}`));
}

// v1.2 Task 3：通知聚焦的 reveal——只作用于「已存在且隐藏」的气泡窗，show
// 链路（unminimize → show → setFocus → reassertPetOnTop）与点猫的 show 路径
// 完全一致。窗不存在时不动（不替用户凭空创建会话窗 / spawn 进程），留 debug
// 轨迹；可见性探测失败按可见处理（fail-quiet，宁可不弹不乱弹）。
async function revealChatForNotification(): Promise<void> {
  let existing: WebviewWindow | null = null;
  try {
    existing = await WebviewWindow.getByLabel(CHAT_LABEL);
  } catch (err) {
    showDebug(`notification-focus getByLabel failed: ${errorText(err)}`);
    return;
  }
  if (!existing) {
    debug("notification-focus: no chat window → skip");
    return;
  }
  const visible = await existing.isVisible().catch(() => true);
  if (visible) return; // 边界①：气泡已显示 → no-op
  debug("notification-focus reveal", 5000);
  markBubbleShown();
  await placeWindowNearPet(existing, CHAT_WIDTH, CHAT_HEIGHT, "chat");
  await existing
    .unminimize()
    .catch((err: unknown) => showDebug(`chat unminimize failed: ${errorText(err)}`));
  await existing
    .show()
    .catch((err: unknown) => showDebug(`chat show failed: ${errorText(err)}`));
  await existing
    .setFocus()
    .catch((err: unknown) => showDebug(`chat setFocus failed: ${errorText(err)}`));
  reassertPetOnTop();
}

// v1.2 Task 3：气泡任一显示路径（创建 / 点猫 show / 通知 reveal）都要盖闩，
// 通知后 60s 内的再次激活才不会重复弹。
function markBubbleShown(): void {
  bubbleShownSinceNotification = true;
}

// ===== Sessions panel window (v1.2 Task 4) =====

// Right-click on the pet toggles the sessions panel. Lifecycle copies the
// chat mode (acceptance-fix-9): the webview is created visible and never
// destroyed — toggle = hidden ? show : hide, no page reload either way. The
// panel closes itself via ×/Esc or light-dismiss (acceptance-fix-14: armed
// blur → hidePanel), and the 350ms toggle grace below absorbs the race where
// that blur self-hide lands before this side's visibility probe.

// 轻量兜底（chat 窗 round-6 连点双开 bug 的同款最小防线）：两次快速右键不
// 得在同一个 "sessions" label 下启动两个 webview。不照搬 chat 的整条串行
// 链——面板无 spawn/进程耦合，in-flight 旗标足够盖住创建竞态。
let sessionsCreateInFlight = false;
// 面板失焦时刻镜像（必修 2）：sessions 的 light-dismiss（fix-14）会自己
// hide——「面板可见且持焦时右键猫」的竞态里，失焦 hidePanel 的 IPC 可能先
// 于 toggle 的 isVisible 探测落盘（探测得 false → 走 show → 右键收起变成
// 重新弹出）。pet 侧镜像盖 sessionsClosedAt，hidden 分支加同款 350ms 宽限
//（共用 chat 的 CHAT_REOPEN_GRACE_MS 常量），输方不得立即 re-show。
let sessionsClosedAt = 0;

// Fresh-panel data line: the pet window re-pushes its stored snapshot to a
// newly created panel. created 派发时新页面的 listen 尚未注册——front-loaded
// 补发（同 emitChatHistory 的 100/250/500/1000/2000ms 节拍）桥接这个空窗，
// 早到的投递被安全丢弃；面板 clear-then-redraw，重复投递无害。没有快照
// （应用刚起、首 tick 未到）则跳过——轮询器 ≤2s 后自然接管。
function emitSessionsSnapshotCatchUp(): void {
  if (!latestSessions) return;
  const push = (): void => {
    void emit("sessions-snapshot", latestSessions).catch((err: unknown) =>
      console.error("sessions-snapshot re-emit failed:", err),
    );
  };
  push();
  for (const delayMs of [100, 250, 500, 1000, 2000]) {
    setTimeout(push, delayMs);
  }
}

async function toggleSessionsWindow(): Promise<void> {
  let existing: WebviewWindow | null = null;
  try {
    existing = await WebviewWindow.getByLabel(SESSIONS_LABEL);
  } catch (err) {
    // Keep going: fall through to the open path below.
    showDebug(`sessions getByLabel failed: ${errorText(err)}`);
  }
  if (existing) {
    // Hide/show lifecycle: visibility probe failure counts as hidden — the
    // toggle then shows (worst case a redundant show, never a stuck panel).
    const visible = await existing.isVisible().catch(() => false);
    if (visible) {
      debug("sessions visible → hide (toggle)", 5000);
      sessionsClosedAt = Date.now();
      await existing
        .hide()
        .catch((err: unknown) => showDebug(`sessions hide failed: ${errorText(err)}`));
      return;
    }
    if (Date.now() - sessionsClosedAt < CHAT_REOPEN_GRACE_MS) {
      // The blur self-hide beat this right-click to it — the toggle already
      // happened via the light-dismiss path; do not instantly re-show.
      debug("sessions just hid (blur race) → stay hidden", 5000);
      return;
    }
    debug("sessions hidden → show", 5000);
    await placeWindowNearPet(existing, SESSIONS_WIDTH, SESSIONS_HEIGHT, "sessions");
    await existing
      .unminimize()
      .catch((err: unknown) => showDebug(`sessions unminimize failed: ${errorText(err)}`));
    await existing
      .show()
      .catch((err: unknown) => showDebug(`sessions show failed: ${errorText(err)}`));
    await existing
      .setFocus()
      .catch((err: unknown) => showDebug(`sessions setFocus failed: ${errorText(err)}`));
    reassertPetOnTop();
    return;
  }
  if (sessionsCreateInFlight) {
    debug("sessions create already in flight → skip", 5000);
    return;
  }
  debug("creating sessions window…");
  sessionsCreateInFlight = true;
  const { x, y } = await positionNearPet(SESSIONS_WIDTH, SESSIONS_HEIGHT);
  // Same constructor options as the chat bubble (alwaysOnTop / skipTaskbar /
  // visibleOnAllWorkspaces / acceptFirstMouse); created visible by default.
  const sessions = new WebviewWindow(SESSIONS_LABEL, {
    url: "sessions.html",
    x,
    y,
    width: SESSIONS_WIDTH,
    height: SESSIONS_HEIGHT,
    decorations: false,
    transparent: true,
    // 同 chat 窗：刻意保留原生 shadow（实心圆角框，无窗内位移/动态 resize 残影问题）
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    visibleOnAllWorkspaces: true,
    acceptFirstMouse: true,
  });
  // Instance outcome handlers (see the chat block: these two are "local"
  // events dispatched only to handlers registered on the instance; without
  // them a failed create is swallowed silently).
  void sessions.once("tauri://created", () => {
    sessionsCreateInFlight = false;
    setDebugLine("sessions window created", 5000);
    emitSessionsSnapshotCatchUp();
    // Two alwaysOnTop windows stack by creation order — re-assert the pet's
    // level so the cat stays above the panel (same as the chat window).
    reassertPetOnTop();
  });
  void sessions.once("tauri://error", (e) => {
    sessionsCreateInFlight = false;
    showDebug(`sessions window error: ${errorText(e.payload)}`);
  });
  // Blur mirror (必修 2): every panel blur stamps sessionsClosedAt so the
  // toggle's grace can tell "hidden by this very right-click's blur" from
  // "hidden earlier". Same mechanism as the chat window's chatClosedAt.
  void sessions.onFocusChanged(({ payload: focused }) => {
    if (!focused) sessionsClosedAt = Date.now();
  });
}

// v1.2 Task 4: 右键呼出/收起面板。与左键互不干扰的结构性保证：左键的
// click/drag 状态机在 setupPointerInteractions 里对 mousedown/mouseup 都有
// `e.button === 0` 门——右键按下根本不会进入该状态机；contextmenu 是独立
// 事件（macOS WebKit 仅 button 2 触发），两条通路无共享可变状态。唯一例外
// 是左键拖拽进行中——此时右键保持惰性（不 preventDefault 之外的任何动作），
// 两个手势互不劫持。
function setupSessionsToggle(): void {
  document.addEventListener("contextmenu", (e: MouseEvent) => {
    e.preventDefault(); // 桌宠不弹系统右键菜单
    if (dragging) return; // 左键拖拽进行中：右键不做事
    // 必修 3：右键呼面板同样是「用户在与宠交互」——通知后 60s 的聚焦启发
    // 式不该再自动弹气泡（否则呼面板会连带弹出聊天）。先盖闩再 toggle：
    // contextmenu 是同步 DOM 事件，几乎必然先于异步的 focus IPC 落地。
    bubbleShownSinceNotification = true;
    toggleSessionsWindow().catch((err: unknown) =>
      showDebug(`toggleSessionsWindow failed: ${errorText(err)}`),
    );
  });
}

// 全局错误钩子（round 5）：未捕获异常/拒绝以前只进控制台、静默丢失——
// 现在也上 debug line 并落日志，× 关闭失灵这类问题才留得下时间线证据。
function setupGlobalErrorHooks(): void {
  window.addEventListener("error", (e) => {
    showDebug(`window error: ${e.message}`);
  });
  window.addEventListener("unhandledrejection", (e) => {
    showDebug(`unhandled rejection: ${errorText(e.reason)}`);
  });
}

// ===== Self-drawn drag (v1.3 Task 2) =====

// startDragging（原生窗口拖拽）已移除，改为自绘：mousemove 越阈值后每帧
// cursorPosition() → pos = cursor + grabOffset → clampDrag → setPosition。
// 好处：钳制逻辑归我们管（猫可以贴住菜单栏下缘、永远留屏内 ≥48px），
// 而原生 startDragging 把几何全交给 OS、管不到。

// 事件连续性依据：AppKit 把 mouse-moved/dragged 投递给 key 窗口、即使光标
// 越出窗口边界——拖拽中 pet 窗必为 key，事件流不会断。保险丝：onFocusChanged
// 在拖拽中失焦 → 立即结束拖拽（见 setupListeners），防止事件流意外中断时
// 手势状态卡死（rAF 永远跟光标走）。
const DRAG_VISIBLE_MARGIN_PX = 48; // clampDrag 的 margin：精灵口径下不参与产品路径（只喂横向 x），留给旧口径
const DRAG_EDGE_GAP_PX = 12; // 精灵与屏缘的小间隙：左右与底部同口径（Codex 同款，逻辑 px）
const MONITOR_BOUNDS_REFRESH_MS = 500; // 拖拽中显示器可见区的刷新周期（跨屏）
const MENUBAR_FALLBACK_LOGICAL_PX = 24; // workArea 缺失时的菜单栏常高兜底

let dragGrabOffset: Physical | null = null; // mousedown 时一次性（物理 px）
// 窗口外框物理尺寸：tauri.conf 的 288×312 是逻辑 px，Retina 屏上物理外框
// 是它的 scaleFactor 倍——钳制输入必须同单位，开拖时用 outerSize() 实测。
let dragWinSize: { width: number; height: number } | null = null;
let dragBounds: MonitorBounds | null = null; // mousedown 取一次，拖拽中定期刷新
// 猫头基准钳制线用：精灵视觉头顶在窗口内的物理偏移 =
// (ELEM_Y + CELL_H × (1 − zoom) + 格顶留白 × zoom) × sf——格顶项与气泡
// 定位 headTop 同源，「格顶留白」来自 alpha 蒙版实测（形象挂载时算一次），
// 换形象/缩放都会被正确折算。可见区刷新时随 mon.scaleFactor 一起更新。
let dragHeadOffsetPx = 0;
let dragSf = 2; // 可见区刷新时的屏 scaleFactor（split 换算用）
let dragCursor0Y = 0; // 抓取瞬间光标 y（物理 px，垂直增量基准）
let dragWin0Y = 0; // 抓取瞬间窗口 y（物理 px）
// 层顶 → 形象可见头顶的距离（层内像素）：贴底偏移 + 格顶留白 × petFit，
// 挂载时随蒙版一起量。蒙版量不出来 → 0（退回层顶口径）
let cellHeadGapPx = 0;
let lastBoundsRefreshAt = 0;
let dragRafId: number | null = null;
// 帧去重（v1.2 Task 2 精灵帧去重同思路）：按住不动时目标位置不变，
// 不再每帧空转一次 setPosition IPC（60Hz ≈ 3600 次/分的恒等写）。
let dragLastApplied: Physical | null = null;
// 抓取竞态令牌：取回 cursorPosition/outerPosition 前用户可能已松手甚至再次
// 按下——陈旧请求的结果不得写进新一轮拖拽的状态。
let dragToken = 0;

// currentMonitor() → 拖拽钳制用的可见区矩形（物理 px）。主路 workArea =
// NSScreen.visibleFrame（菜单栏下缘为顶；tauri-runtime-wry 的 MonitorExt
// 在 macOS 上正是这么算的）。workArea 缺失/退化时按简报裁决回退：完整
// bounds − 菜单栏常高（~24 逻辑 px × scaleFactor）。currentMonitor() 返回
// null（无法探测）→ 巨大矩形等价于不钳：宁可不钳，也不把猫锁进错误区域。
function monitorVisibleBounds(mon: Monitor | null): MonitorBounds {
  if (mon) {
    const wa = mon.workArea as
      | { position?: Physical; size?: { width: number; height: number } }
      | undefined;
    if (wa?.position && wa.size && wa.size.width > 0 && wa.size.height > 0) {
      return {
        x: wa.position.x,
        y: wa.position.y,
        width: wa.size.width,
        height: wa.size.height,
      };
    }
    const top = Math.round(MENUBAR_FALLBACK_LOGICAL_PX * mon.scaleFactor);
    return {
      x: mon.position.x,
      y: mon.position.y + top,
      width: mon.size.width,
      height: Math.max(1, mon.size.height - top),
    };
  }
  return { x: -10_000_000, y: -10_000_000, width: 20_000_000, height: 20_000_000 };
}

// 每帧一次：rAF 合并 mousemove。self-pacing——本帧 setPosition 落盘后才排
// 下一帧，IPC 不堆叠；快速拖动丢帧可接受（简报档位），窗口不丢。
function dragTick(): void {
  if (!dragging) {
    dragRafId = null;
    return;
  }
  void (async () => {
    // 可见区每 ~500ms 刷新：跨屏拖动时猫跟着新屏的 workArea/菜单栏走
    if (Date.now() - lastBoundsRefreshAt >= MONITOR_BOUNDS_REFRESH_MS) {
      lastBoundsRefreshAt = Date.now();
      const mon = await currentMonitor().catch(() => null);
      if (dragging) {
        dragBounds = monitorVisibleBounds(mon);
        // 猫头偏移随当前屏 sf 走；mon 探测失败时 Retina 2x 兜底（该分支
        // 本就退化成巨框不钳，偏移误差无实际影响）。
        const z = clampPetZoom(petZoom);
        dragSf = mon?.scaleFactor ?? 2;
        dragHeadOffsetPx = (ELEM_Y + CELL_H * (1 - z) + cellHeadGapPx * z) * dragSf;
      }
    }
    if (dragGrabOffset && dragWinSize && dragBounds) {
      const cursor = await cursorPosition();
      if (!dragging) return;
      // 刚性拖拽不变量：origin_new = cursor_new − (cursor₀ − origin₀)，
      // 抓取点相对屏幕不动——公式是「减」，加号会让首帧瞬移 2×grabOffset。
      // **只取横向结果（target.x）**：纵向位置来自下面的 splitVerticalTarget
      // （增量式 + 顶部精灵上滑 + 底部下限），clampDrag 自己的 y 不参与落窗。
      // 顶界不在此钳：AppKit 对负 y 会无声拍回屏幕顶（setFrameTopLeftPoint →
      // constrainFrameRect），「窗口顶越顶」根本不可达——传 −Inf 即可。
      const target = clampDrag(
        { x: cursor.x - dragGrabOffset.x, y: cursor.y - dragGrabOffset.y },
        dragWinSize.width,
        dragWinSize.height,
        dragBounds,
        DRAG_VISIBLE_MARGIN_PX,
        Number.NEGATIVE_INFINITY,
        // 横向按精灵钳（圆钮轮 #3，Codex 同款）：精灵完整留屏内、离屏缘
        // 12 逻辑 px 就停——窗体透明边可悬挂屏外。
        // 精灵侧位随缩放走：scale 围绕 bottom-center，水平居中不变
        // （公式在 pet-layout.ts 的 spriteMarginX）。
        spriteMarginX(clampPetZoom(petZoom)) * dragSf,
        DRAG_EDGE_GAP_PX * dragSf,
      );
      // 垂直拆分（增量式）：头以抓取瞬间位置为基准跟随光标增量；窗口顶到
      // 屏幕顶后，剩余向上位移转精灵窗内上滑（shift 加深），猫头贴线即停。
      // 重抓瞬间 dy=0 → 原值返回，位置连续（旧绝对式会把 shift 归零重算，
      // 猫瞬移回老钳制位——「跳回限制位置」实修）。
      // 底部下限（必填）：AppKit 不拦屏幕下方——没有它助手能被整只拖出屏外
      // 且抓不回来。与横向同口径：窗口底（= 精灵脚）离工作区下缘 12px 即停。
      const split = splitVerticalTarget(
        cursor.y,
        dragCursor0Y,
        dragWin0Y,
        dragSf,
        dragHeadOffsetPx / dragSf,
        dragWin0Y / dragSf + dragHeadOffsetPx / dragSf + elemYShift,
        dragBounds.y / dragSf,
        dragWinBottomLimit(dragBounds, dragWinSize.height, DRAG_EDGE_GAP_PX * dragSf) / dragSf,
      );
      const shiftChanged = split.shift !== elemYShift;
      if (
        shiftChanged ||
        !dragLastApplied ||
        dragLastApplied.x !== target.x ||
        dragLastApplied.y !== split.winY
      ) {
        // IPC 边界取整：物理坐标传 i32，浮点直传会被参数校验整帧拒绝。
        const rounded = roundPhysical({ x: target.x, y: split.winY });
        await getCurrentWindow().setPosition(new PhysicalPosition(rounded.x, rounded.y));
        dragLastApplied = rounded; // 落账在成功之后：reject 不记，瞬态失败不丢帧
        // 任务浮窗跟随：猫动卡片动。经 anchorTaskCard（窗位 + 圆钮偏移同
        // 拍）而非裸 placeWindowNearPet——助手贴近屏缘时窗被钳住不动、圆钮
        // 却在窗内继续偏移追头顶，偏移必须随每帧下发。不走完整 tick：
        // 拖拽帧重发整份决策会让卡片页每帧整渲染，拖拽只该付「重放窗 +
        // 一个数」的代价。仅在位置实变帧执行（帧去重之上），失败不打断
        // 拖拽帧。
        if (taskCardShowing && taskCardWin) {
          await anchorTaskCard().catch((err: unknown) =>
            debug(`taskcard drag-follow failed: ${errorText(err)}`),
          );
        }
        if (shiftChanged) {
          elemYShift = split.shift;
          applySpriteShift(); // 精灵窗内上滑/复位（命中映射 alphaAt 读同一偏移）
        }
      }
    }
  })()
    .catch((err: unknown) => {
      // 故障路径保留日志（应恒为 0 体量）；成功路径零噪音。
      debug(`drag frame FAILED: ${errorText(err)}`);
    })
    .finally(() => {
      if (dragging) {
        dragRafId = requestAnimationFrame(dragTick);
      } else {
        dragRafId = null;
      }
    });
}

function ensureDragLoop(): void {
  if (dragRafId === null) {
    dragRafId = requestAnimationFrame(dragTick);
  }
}

// 越阈值（dist > 4）时进入自绘拖拽。同步置 dragging = true：命中探针的
// 手势钉（applyHitTesting 在 pointerPressed||dragging 时不穿透）当场生效，
// 且同一按下周期不会重复进入。抓取偏移异步补齐，取回前的帧直接跳过落窗。
function beginSelfDrawnDrag(): void {
  if (dragging) return;
  dragging = true;
  const token = ++dragToken;
  const win = getCurrentWindow();
  // 竞态取舍（报告已注明）：cursorPosition 与 outerPosition 异步取回前
  // 光标可能已移动——以「取回时刻」的差值为准，从取回那一刻起抓取点跟随
  // 光标（窗位 = 光标 − 抓取偏移），不试图回放按下瞬间的几何。
  void (async () => {
    const [cursor, origin, size] = await Promise.all([
      cursorPosition(),
      win.outerPosition(),
      win.outerSize(),
    ]);
    if (!dragging || token !== dragToken) return;
    dragGrabOffset = grabOffset(cursor, origin);
    // 垂直增量基准（splitVerticalTarget）：抓取瞬间的光标/窗口 y（物理 px）
    dragCursor0Y = cursor.y;
    dragWin0Y = origin.y;
    dragWinSize = { width: size.width, height: size.height };
  })().catch((err: unknown) => {
    // 抓取失败 → 拖拽作废回安全态：宁可拖不动，不可手势卡死
    debug(`drag grab FAILED: ${errorText(err)}`);
    if (token === dragToken) endSelfDrawnDrag();
  });
  dragBounds = null;
  dragWinSize = null;
  dragLastApplied = null; // 与 end 对称：新拖拽的帧去重从零开始
  lastBoundsRefreshAt = 0;
  ensureDragLoop();
}

function endSelfDrawnDrag(): void {
  dragging = false;
  dragGrabOffset = null;
  dragWinSize = null;
  dragBounds = null;
  dragLastApplied = null;
  if (dragRafId !== null) {
    cancelAnimationFrame(dragRafId);
    dragRafId = null;
  }
}

// Attach pointer-based drag/click detection to the whole document.
// mousedown records origin; mousemove past the threshold enters the
// self-drawn drag (fired exactly once per press); mouseup that never dragged
// and stays within thresholds counts as a click on the pet.
function setupPointerInteractions(): void {
  let x0 = 0;
  let y0 = 0;
  let t0 = 0;

  document.addEventListener("mousedown", (e: MouseEvent) => {
    if (e.button !== 0) return;
    pointerPressed = true;
    dragging = false;
    x0 = e.clientX;
    y0 = e.clientY;
    t0 = performance.now();
  });

  document.addEventListener("mousemove", (e: MouseEvent) => {
    applyHitTesting(e); // alpha probe runs on every move (see hit-testing block)
    if (!pointerPressed || dragging) return;
    const dist = Math.hypot(e.clientX - x0, e.clientY - y0);
    if (dist > DRAG_THRESHOLD_PX) {
      beginSelfDrawnDrag(); // v1.3 Task 2: 自绘拖拽取代 startDragging
    }
  });

  document.addEventListener("mouseup", (e: MouseEvent) => {
    if (!pointerPressed) return;
    pointerPressed = false;
    if (!dragging && e.button === 0) {
      const dist = Math.hypot(e.clientX - x0, e.clientY - y0);
      const dt = performance.now() - t0;
      if (dist <= DRAG_THRESHOLD_PX && dt < CLICK_MAX_MS) {
        onClickPet().catch((err: unknown) =>
          showDebug(`onClickPet failed: ${errorText(err)}`),
        );
      }
    }
    endSelfDrawnDrag(); // 停 rAF + 清拖拽态（click 判定零改动）
  });
}

// 读设置，然后按选中的形象挂载。
async function init(): Promise<void> {
  // petSkin 是设置里落盘的字段名（没改），里面存的是形象 id；读取失败不挡
  // 挂载——不指定形象就是 default。
  const settings = await invoke<{ petSkin?: string; pet_zoom?: number }>("get_settings").catch(
    (err: unknown) => {
      console.error("get_settings failed, using the default pet:", err);
      return null;
    },
  );
  // Pet zoom comes from the same settings blob; set the state BEFORE mount
  // so the freshly created element is born at the persisted scale.
  applyPetZoom(settings?.pet_zoom ?? 1.0);
  await mountPet(settings?.petSkin);
}

// 每次挂载的序号：后发的那次说了算，先发的那次走到一半就放弃（换形象连着
// 来两次时，慢的那次不能把屏幕改成旧选择）。
let mountToken = 0;

// 当前挂着的图的 Blob 地址；换形象时释放上一张。
let sheetUrl: string | null = null;

function ensurePetElement(): HTMLDivElement {
  if (petEl) return petEl;
  const el = document.createElement("div");
  el.id = "pet";
  el.style.width = `${CELL_W}px`;
  el.style.height = `${CELL_H}px`;
  // Acceptance-fix-12: the window is oversized (288×312); the sprite layer
  // is anchored bottom-center so transform: scale(petZoom) grows it upward
  // from the same floor line without drifting horizontally.
  el.style.left = `${ELEM_X}px`;
  el.style.top = `${ELEM_Y}px`;
  el.style.transformOrigin = "center bottom";
  el.style.transform = `scale(${petZoom})`;
  el.style.backgroundRepeat = "no-repeat";
  document.body.appendChild(el);
  petEl = el;
  return el;
}

// 一次挂载的三种结局：画上了；已经被更新的一次挂载盖过去（什么都不做）；挂不上，带原因
type MountOutcome = "shown" | "superseded" | { reason: string };

// 向形象目录要一只形象的图并画上：图片字节 → 解码 → 量比例、判空行 → 最后一步
// 才把状态与样式一次换齐（半新半旧的一帧不会上屏）。
async function showPet(pet: PetInfo, token: number): Promise<MountOutcome> {
  let bytes: ArrayBuffer;
  try {
    bytes = await invoke<ArrayBuffer>("read_pet_sheet", { id: pet.id });
  } catch (err) {
    return token !== mountToken
      ? "superseded"
      : { reason: `its sheet cannot be read: ${errorText(err)}` };
  }
  if (token !== mountToken) return "superseded";

  const rows = codexRows(pet.spriteVersionNumber);
  // 动画表：自有形象写在清单里；导入的 Codex 形象没有，按版本生成
  const table = pet.animations ? normalizeAnims(pet.animations) : codexAnims(pet.spriteVersionNumber);
  const alpha = await loadAlphaMask(new Blob([bytes], { type: pet.sheetType }), rows);
  if (token !== mountToken) return "superseded";
  if (!alpha) return { reason: "its sheet cannot be decoded" };

  // 空行兜底（设计稿 7.3）：所选的行在图上是空的，动作退到相近的行或干脆不播
  const usable = withFallbacks(table, rowHasPixels(alpha, SHEET_W, rows, ALPHA_THRESHOLD));
  const idle = usable.find((a) => a.name === "idle");
  if (!idle) return { reason: "the idle row of its sheet is empty" };

  // 缩放（设计稿 7.2）：idle 的内容高过默认形象的 1.1 倍就等比缩到默认高度，
  // 格子贴底居中。像素猫自己量出来是 144，所以内置形象不缩。
  const fit = fitForContent(
    contentHeightOf(alpha, SHEET_W, idle.row, idle.startCol ?? 0, idle.frames, ALPHA_THRESHOLD),
  );

  // —— 以下不再有 await：状态与样式一次换齐 ——
  const url = URL.createObjectURL(new Blob([bytes], { type: pet.sheetType }));
  const el = ensurePetElement();
  anims = usable;
  microNames = usable.filter((a) => a.micro).map((a) => a.name);
  sheetAlpha = alpha;
  sheetRows = rows;
  petFit = fit;
  // 头顶留白随缩放折算：贴底偏移 + 格顶留白 × fit。拖拽贴顶读同一个数。
  cellHeadGapPx = insetOf(fit).y + cellTopWhitespace(alpha, SHEET_W, CELL_H, ALPHA_THRESHOLD) * fit;
  el.style.backgroundSize = sheetSize(rows, fit);
  // 缩小过的图用平滑插值；原尺寸的像素图照旧保持硬边
  el.style.imageRendering = fit < 1 ? "auto" : "pixelated";
  // 层只画缩小后的那一格：透明边带里不露出图上相邻的格子
  el.style.clipPath = cellClip(fit);
  el.style.backgroundImage = `url(${url})`;
  if (sheetUrl !== null) URL.revokeObjectURL(sheetUrl);
  sheetUrl = url;

  nextMicroAt = Date.now() + randMicroDelay(); // 载入/换形象后重排微动时钟
  startMicroPoll(); // 微动心跳上线（幂等）
  startCursorPoll(); // 蒙版就绪，命中轮询上线（幂等）
  playAnimation(baseOf()); // 重启精灵动画（换形象即时生效）
  return "shown";
}

// 挂载的候选顺序：选中的那只 → default → 列表里的其余形象。default 也要有候补：
// 用户目录里同名的包会替换内置的 default，它在 Rust 那边过了校验、到这里却可能
// 读不出图、解不出来、idle 行是空的，那时内置那一只已经取不到了。
function mountCandidates(pets: PetInfo[], wanted: string): string[] {
  return [wanted, DEFAULT_PET_ID, ...pets.map((p) => p.id)].filter(
    (id, i, all) => all.indexOf(id) === i,
  );
}

// 向形象目录（Rust）要一只形象并挂上：启动与每次换形象都从这里过。一只挂不上
// 就换候选里的下一只，每只的原因都写进调试日志；全都挂不上时屏幕上留着原来
// 那只（启动时就是空的）。
async function mountPet(petId?: string): Promise<void> {
  const token = ++mountToken;
  const { pets } = await invoke<PetsPayload>("list_pets");
  if (token !== mountToken) return;
  // 没有选中（设置读不出来）就是 default
  const candidates = mountCandidates(pets, petId || DEFAULT_PET_ID);
  for (const [i, id] of candidates.entries()) {
    const pet = pets.find((p) => p.id === id);
    const outcome: MountOutcome = pet
      ? await showPet(pet, token)
      : { reason: "it is not in the pet directory" };
    if (typeof outcome === "string") return; // shown 或 superseded
    const next = candidates
      .slice(i + 1)
      .find((later) => pets.some((p) => p.id === later));
    showDebug(
      next === undefined
        ? `pet "${id}" cannot be shown (${outcome.reason})`
        : `pet "${id}" cannot be shown (${outcome.reason}); using "${next}"`,
    );
  }
  showDebug("no pet can be shown; the window is left as it was");
}

setupGlobalErrorHooks();
setupListeners();
setupChatLog();
setupChatWindowListeners();
setupPointerInteractions();
setupSessionsToggle(); // v1.2 Task 4: 右键猫 → toggle 会话面板
setupSpriteLifecycle(); // v1.2 Task 2: hidden → pause rAF, visible → resume at elapsed 0
setupSpriteWriteTelemetry(); // v1.2 Task 2: 60s write-count self-check → debug.log
init().catch((err) => showDebug(`failed to load pet: ${errorText(err)}`));

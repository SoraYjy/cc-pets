import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  formatSummaryLine,
  splitSummaryLine,
} from "./format";
import { decideDoneFallback, type ChatEntry } from "./history";
import { renderMarkdown } from "./markdown";
import {
  clampOpacity,
  normalizeStyle,
  type ThemeStyle,
} from "./theme";

// Backend chat.rs emits { kind: "init" | "text" | "done", text }.
interface ChatEventPayload {
  kind: "init" | "text" | "done";
  text: string;
}

// The pet window rebroadcasts watcher turn-complete summaries as
// "turn-summary" { sessionId, summary } so finished (external) Claude
// sessions show up here too (DESIGN §5.3). project/durationMs are additive
// context fields (acceptance round 4); older senders may omit them.
interface TurnSummaryPayload {
  sessionId: string;
  summary: string;
  project?: string;
  durationMs?: number | null;
}

const messagesEl = document.getElementById("messages") as HTMLElement;
const inputEl = document.getElementById("input") as HTMLTextAreaElement;
const sendBtn = document.getElementById("send") as HTMLButtonElement;
const closeBtn = document.getElementById("close") as HTMLButtonElement;
const titlebarEl = document.getElementById("titlebar") as HTMLElement;
const settingsToggle = document.getElementById("settings-toggle") as HTMLButtonElement;
const settingsPanel = document.getElementById("settings-panel") as HTMLElement;
const clearBtn = document.getElementById("clear-screen") as HTMLButtonElement;
const restartBtn = document.getElementById("restart-session") as HTMLButtonElement;

let sending = false;
let streamingBubble: HTMLElement | null = null;
let streamingText: Text | null = null; // the growing text node inside it
let toastTimer: number | null = null;

function scrollBottom(): void {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// Persistent "connected" line removed (v1.1 acceptance round 3): session
// state has no UI in the bubble; init events are simply ignored (see the
// chat-event listener).

// Light-dismiss (acceptance round 5, fix round 2): clicking anywhere outside
// the bubble (desktop, other apps, the cat) blurs this window — losing focus
// counts as a close request and goes through the same path as ×/Esc (claude
// process keeps running). The guard is armed from the ACTUAL focus state at
// load: the creation-time focused=true event fires before this page's
// listeners exist, so waiting for a focus change that never came left the
// guard permanently disarmed and light-dismiss dead. Either path arms it.
let hasBeenFocused = false;
void getCurrentWindow()
  .isFocused()
  .then((focused) => {
    if (focused) hasBeenFocused = true;
  })
  .catch(() => {}); // probe failure → rely on the event path only
void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
  if (focused) {
    hasBeenFocused = true;
    return;
  }
  // Both branches leave one breadcrumb so a "not closing" report is readable
  // straight from debug.log.
  logLine(
    `[chat] blur fired, hasBeenFocused=${hasBeenFocused}${hasBeenFocused ? " → hide" : " → ignored"}`,
  );
  if (hasBeenFocused) {
    hideChat();
  }
});

// ===== Summary block rendering (acceptance round 5, md since round 6) =====
//
// Task-complete notices render as a block: a title line (✓ 任务完成 · …)
// plus a scroll-capped content area. The body is real markdown rendered by
// renderMarkdown (marked + DOMPurify — innerHTML is fed sanitized output
// only), so full tables/code blocks/lists survive the trip.

// formatSummaryLine / splitSummaryLine / formatDuration live in format.ts
// (test-infra L1 extraction) — pure helpers shared with main.ts.

// Swap a bubble's plain text node for rendered markdown — assistant messages
// only, and only at completion/history time (streaming stays plain text so
// partial markdown can't flicker). innerHTML here is exclusively fed
// renderMarkdown output (DOMPurify-sanitized; the XSS line holds).
function renderBubbleMarkdown(bubble: HTMLElement, textNode: Text): void {
  const body = document.createElement("div");
  body.className = "md-body";
  body.innerHTML = renderMarkdown(textNode.data);
  bubble.insertBefore(body, bubble.querySelector(".bubble-ts"));
  textNode.remove();
}

// Block factory shared by the live turn-summary listener and the history
// re-render, so reopen produces the exact same segmented layout.
function buildSummaryBlock(head: string, summary: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "sysline summary summary-block";
  const headEl = document.createElement("div");
  headEl.className = "summary-head";
  headEl.textContent = head;
  el.appendChild(headEl);
  const body = document.createElement("div");
  body.className = "summary-body";
  // Acceptance round 6: the body renders real markdown (DOMPurify-sanitized)
  // inside the scroll-capped wrapper.
  const md = document.createElement("div");
  md.className = "md-body";
  md.innerHTML = renderMarkdown(summary);
  body.appendChild(md);
  el.appendChild(body);
  return el;
}

// Shared bubble factory (extracted so the history re-render and the done
// fallback reuse the exact same user/assistant markup). The message text is
// a leading text node followed by a right-aligned timestamp span — created
// via createTextNode/textContent only, so the XSS surface is unchanged.
// `ts` defaults to now; the history re-render passes the recorded entry.ts.
function makeBubble(
  kind: "user" | "assistant",
  text: string,
  ts?: string,
): { el: HTMLElement; textNode: Text } {
  const el = document.createElement("div");
  el.className = `bubble ${kind}`;
  const textNode = document.createTextNode(text);
  el.appendChild(textNode);
  const stamp = document.createElement("span");
  stamp.className = "bubble-ts";
  stamp.textContent = ts ?? new Date().toLocaleTimeString();
  el.appendChild(stamp);
  return { el, textNode };
}

function userBubble(text: string): void {
  messagesEl.appendChild(makeBubble("user", text).el);
  scrollBottom();
}

// Current turn's assistant bubble; created on first streamed text of the
// turn. Returns the growing TEXT NODE so appends never touch the timestamp
// span (textContent += would wipe it — it replaces all children).
function streamingBubbleFor(): Text {
  if (!streamingText) {
    const made = makeBubble("assistant", "");
    streamingBubble = made.el;
    streamingText = made.textNode;
    messagesEl.appendChild(made.el);
  }
  return streamingText;
}

function addDivider(): void {
  const el = document.createElement("div");
  el.className = "divider";
  messagesEl.appendChild(el);
  scrollBottom();
}

// Typing indicator (v1.1 review fix): avatar + three bouncing dots, shown
// between a sent message and the turn's first streamed text / done. DOM lives
// only in this window — the pet window's chatLog never sees it. Visibility is
// CSS-gated to body.theme-a, so switching themes mid-wait hides it correctly.
let typingIndicator: HTMLElement | null = null;

function showTyping(): void {
  if (typingIndicator) return;
  const wrap = document.createElement("div");
  wrap.className = "typing";
  const avatar = document.createElement("div");
  avatar.className = "avatar";
  const dots = document.createElement("div");
  dots.className = "dots";
  for (let i = 0; i < 3; i++) {
    dots.appendChild(document.createElement("i"));
  }
  wrap.append(avatar, dots);
  messagesEl.appendChild(wrap);
  typingIndicator = wrap;
  scrollBottom();
}

function hideTyping(): void {
  typingIndicator?.remove();
  typingIndicator = null;
}

function toast(text: string): void {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.textContent = text;
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    document.getElementById("toast")?.remove();
    toastTimer = null;
  }, 4000);
}

async function send(): Promise<void> {
  const text = inputEl.value.trim();
  if (!text || sending) return;
  sending = true;
  inputEl.disabled = true;
  sendBtn.disabled = true;
  userBubble(text); // local echo before the round-trip
  showTyping(); // theme-a only (CSS-gated); cleared on first text/done
  // v1.1: report the send to the pet window's history log. Fire-and-forget —
  // a bookkeeping failure must not block the actual send (logged as evidence).
  void emit("chat-user-message", { text }).catch((err: unknown) => {
    console.error("chat-user-message emit failed:", err);
    logLine(`[chat] chat-user-message emit failed: ${String(err)}`);
  });
  inputEl.value = "";
  try {
    await invoke("chat_send", { text });
  } catch (err) {
    toast(`发送失败：${String(err)}`);
  } finally {
    sending = false;
    inputEl.disabled = false;
    sendBtn.disabled = false;
    inputEl.focus();
    scrollBottom();
  }
}

// Enter sends; Shift+Enter inserts a newline.
inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    void send();
  }
});
sendBtn.addEventListener("click", () => void send());

void listen<ChatEventPayload>("chat-event", (e) => {
  if (e.payload.kind === "init") {
    // Acceptance round 3: no connection line — session state has no bubble UI.
    return;
  }
  if (e.payload.kind === "text") {
    hideTyping(); // first streamed text of the turn replaces the dots
    streamingBubbleFor().appendData(e.payload.text); // text node: no HTML injection
    scrollBottom();
    return;
  }
  // done → close the turn. The result normally already streamed into an open
  // bubble; with no open bubble and a non-empty done text (pure tool turn:
  // nothing streamed), materialize the text as an assistant bubble instead
  // (v1.1 兜底). The divider is inserted on EVERY done now, opened or not.
  hideTyping(); // done also closes the waiting dots (e.g. pure tool turn)
  const fallback = decideDoneFallback(e.payload.text, streamingBubble !== null);
  if (fallback === "bubble") {
    const made = makeBubble("assistant", e.payload.text);
    renderBubbleMarkdown(made.el, made.textNode);
    messagesEl.appendChild(made.el);
    scrollBottom();
  }
  // The assistant message's time is its completion time: refresh the stamp
  // as the turn closes (fallback bubbles are stamped at creation).
  if (streamingBubble !== null) {
    // Acceptance round 6: the turn is complete — swap the plain streaming
    // text for rendered markdown. The plain→typeset reflow at this instant
    // is expected; incremental md mid-stream would flicker on partial input.
    if (streamingText !== null) {
      renderBubbleMarkdown(streamingBubble, streamingText);
    }
    const stamp = streamingBubble.querySelector(".bubble-ts");
    if (stamp) stamp.textContent = new Date().toLocaleTimeString();
  }
  streamingBubble = null;
  streamingText = null;
  addDivider();
});

// ===== 链接系统浏览器打开（v1.2）=====
//
// Tauri 默认拦截跨源导航（点气泡里的链接无反应），所以这里事件委托拦下
// 消息区的 <a> 点击，转经后端 open_external 用系统默认浏览器打开（后端
// 只放行 http/https）。无 href 的 <a>（DOMPurify 剥过的裸锚点）不拦；
// 气泡内其它点击行为不受影响。toast/logLine 为函数声明、提升可用。
messagesEl.addEventListener("click", (e: MouseEvent) => {
  const a = (e.target as HTMLElement).closest("a");
  if (!a) return;
  const href = a.getAttribute("href");
  if (!href) return;
  e.preventDefault();
  invoke("open_external", { url: href }).catch((err: unknown) => {
    console.error("open_external failed:", err);
    logLine(`[chat] open_external failed: ${String(err)}`);
    toast(`链接打开失败：${String(err)}`);
  });
});

// ===== History (v1.1) =====

// The pet window owns the log and pushes it when this window is created (plus
// bounded catch-ups — see main.ts emitChatHistory). Rendering is
// clear-then-redraw, so duplicate deliveries are harmless.
interface ChatHistoryPayload {
  entries: ChatEntry[];
}

function renderHistory(entries: ChatEntry[]): void {
  // Clear-then-redraw, strictly idempotent: the same input renders the same
  // DOM regardless of how many catch-up deliveries carry it (acceptance
  // round 1). Never skip the clear — if a turn is mid-stream, capture its
  // partial text, re-render the log, then rebuild the streaming placeholder
  // so the in-flight turn survives (the next "text" fragment appends to it;
  // done finalizes as usual).
  const streamedText = streamingText !== null ? streamingText.data : null;
  messagesEl.textContent = ""; // clears all children
  streamingBubble = null; // its element was just removed from the DOM
  streamingText = null;
  typingIndicator = null; // its element was just removed from the DOM
  for (const entry of entries) {
    if (entry.role === "system") {
      // ✓ 任务完成 entries render as the same block as live summaries
      // (acceptance round 5): stored text is "head：body" — split by the
      // shared divider and run the body through the shared formatter, so a
      // reopen keeps the segmented layout. Other system lines stay plain
      // centered text.
      if (entry.text.startsWith("✓ 任务完成")) {
        const { head, body } = splitSummaryLine(entry.text);
        messagesEl.appendChild(
          buildSummaryBlock(`${head} @ ${entry.ts}`, body),
        );
      } else {
        const el = document.createElement("div");
        el.className = "sysline";
        el.textContent = `${entry.text} @ ${entry.ts}`;
        messagesEl.appendChild(el);
      }
    } else {
      const made = makeBubble(entry.role, entry.text, entry.ts);
      if (entry.role === "assistant") {
        renderBubbleMarkdown(made.el, made.textNode); // reopen renders md too
      }
      messagesEl.appendChild(made.el);
    }
  }
  if (streamedText !== null) {
    const made = makeBubble("assistant", streamedText);
    messagesEl.appendChild(made.el);
    streamingBubble = made.el;
    streamingText = made.textNode;
  }
  scrollBottom();
}

void listen<ChatHistoryPayload>("chat-history", (e) => {
  renderHistory(e.payload.entries);
});

// Turn summaries go to the top of the message area, newest first — they are
// status notices, not part of the conversation flow.
void listen<TurnSummaryPayload>("turn-summary", (e) => {
  const summary = e.payload.summary ? e.payload.summary : "（无文本摘要）";
  const time = new Date().toLocaleTimeString([], { hour12: false });
  // head = title segment only; the summary lives in the (scroll-capped) body.
  const { head, body } = splitSummaryLine(
    formatSummaryLine(e.payload.project, e.payload.durationMs, summary),
  );
  const el = buildSummaryBlock(`[${time}] ${head}`, body);
  messagesEl.insertBefore(el, messagesEl.firstChild);
  messagesEl.scrollTop = 0;
});

// Keepalive (acceptance round 1 design ruling): closing the bubble window no
// longer stops the claude process — it survives across close/reopen, and the
// next open reuses it via spawn_chat's already-running path, so the
// conversation continues. chat_stop now runs only on app exit
// (src-tauri/src/lib.rs ExitRequested hook); nothing to do on close here.

inputEl.focus();

// 全局错误钩子（round 5）：chat 窗没有 debug line，异常只进控制台等于丢——
// 同步落日志留时间线证据。
function logLine(text: string): void {
  void invoke("append_debug", { line: text }).catch(() => {});
}

window.addEventListener("error", (e) => {
  console.error("chat window error:", e.message);
  logLine(`[chat] window error: ${e.message}`);
});
window.addEventListener("unhandledrejection", (e) => {
  console.error("chat unhandled rejection:", e.reason);
  logLine(`[chat] unhandled rejection: ${String(e.reason)}`);
});

// Spawn 失败回执（review-feedback round）：首次 spawn 由点猫发起，与气泡窗
// 创建并发——失败时本窗多半还没建好，事件收不到，只能启动时主动查后端存
// 档（chat.rs LAST_SPAWN_ERROR）。有则挂一条系统行，别让用户对着空气泡翻
// 日志才知道 launcher 没探到。之后窗内的失败（重开）走 chat_restart 的
// invoke 拒绝，已另有 toast + sysline。
invoke<string | null>("chat_last_error")
  .then((err) => {
    if (err) {
      logLine(`[chat] last spawn error: ${err}`);
      appendSysline(`聊天启动失败：${err}`);
    }
  })
  .catch((err: unknown) => {
    console.error("chat_last_error failed:", err);
    logLine(`[chat] chat_last_error failed: ${String(err)}`);
  });

// ===== 外观（v1.3.x：设置迁入原生设置窗口，本窗只消费事件）=====
//
// 四项设置（风格/透明度/皮肤/大小）的 UI 与 save_settings/事件发射已迁入
// 设置窗口（src/settings.ts）；本窗只负责「应用」：
// - 启动时 get_settings 兜底（皮肤/大小归 pet 窗管，本窗只取 style/opacity）
// - 监听 chat-appearance-changed（设置窗发）实时应用
interface SettingsPayload {
  style: string;
  opacity: number;
}

let currentStyle: ThemeStyle = "c";
let currentOpacity = 0.92;

// apply = swap the body theme class + write the CSS alpha variable. The
// window background and every theme rule read the class / --win-alpha live,
// so this one function is the whole "make it so" (normalize also guards
// hand-edited settings.json values).
function applyAppearance(style: string | undefined, opacity: number): void {
  currentStyle = normalizeStyle(style);
  currentOpacity = clampOpacity(opacity);
  document.body.className = `theme-${currentStyle}`;
  document.documentElement.style.setProperty("--win-alpha", String(currentOpacity));
}

// ⚙ 面板瘦身（v1.3.x Task 2）：只剩清屏/重开两按钮（chat.html 同步）。
settingsToggle.addEventListener("click", () => {
  settingsPanel.hidden = !settingsPanel.hidden;
});

// 设置窗改动风格/透明度 → 实时应用（input 事件流：拖动全程平滑）。
void listen<{ style: string; opacity: number }>("chat-appearance-changed", (e) => {
  applyAppearance(e.payload.style, e.payload.opacity);
});

// ===== 清屏 / 重开会话（acceptance-fix-10）=====

// DOM/引用复位范围与 renderHistory 的清空一致（含流式占位与打字点）；
// chatLog 由 pet 窗经 chat-clear-history 事件清空；claude 进程完全不动，
// 之后的回复照常接续。
function clearScreenLocal(): void {
  messagesEl.textContent = "";
  streamingBubble = null;
  streamingText = null;
  typingIndicator = null;
  scrollBottom();
}

function appendSysline(text: string): void {
  const el = document.createElement("div");
  el.className = "sysline";
  el.textContent = text;
  messagesEl.appendChild(el);
  scrollBottom();
}

function clearChatHistory(resetStream = false): void {
  clearScreenLocal();
  // resetStream（acceptance-fix-11）：重开路径置真——旧进程被 chat_restart
  // 杀掉后其回合 done 永不到达，pet 侧残留流式片段若不复位会孤儿化并黏进
  // 新会话首个回合的账目；清屏路径不传（在途片段随 done 落账的既有语义）。
  void emit(
    "chat-clear-history",
    resetStream ? { resetStream: true } : undefined,
  ).catch((err: unknown) => {
    console.error("chat-clear-history emit failed:", err);
    logLine(`[chat] chat-clear-history emit failed: ${String(err)}`);
  });
}

clearBtn.addEventListener("click", () => {
  clearChatHistory();
  appendSysline("已清屏（会话保留）");
});

// 重开会话：内联二次确认（首点武装、3s 不点回弹，不弹系统对话框）。
// 执行 = 清屏（DOM + chatLog）+ chat_restart（杀旧进程 spawn 新进程）；
// 新进程的 init 到达不渲染（轮 3 语义保持）。
const RESTART_LABEL = "重开会话";
const RESTART_CONFIRM = "确认重开？（将丢失当前对话记忆）";
let restartArmTimer: number | null = null;

function disarmRestart(): void {
  if (restartArmTimer !== null) {
    window.clearTimeout(restartArmTimer);
    restartArmTimer = null;
  }
  restartBtn.textContent = RESTART_LABEL;
  restartBtn.classList.remove("armed");
}

restartBtn.addEventListener("click", () => {
  if (restartArmTimer === null) {
    restartBtn.textContent = RESTART_CONFIRM;
    restartBtn.classList.add("armed");
    restartArmTimer = window.setTimeout(disarmRestart, 3000);
    return;
  }
  disarmRestart();
  clearChatHistory(true);
  invoke("chat_restart")
    .then(() => {
      logLine("[chat] chat_restart ok");
      appendSysline("已重开会话");
    })
    .catch((err: unknown) => {
      console.error("chat_restart failed:", err);
      logLine(`[chat] chat_restart failed: ${String(err)}`);
      toast(`重开会话失败：${String(err)}`);
      appendSysline("重开会话失败（会话保留）");
    });
});

// Startup load; read failure → defaults + one debug line (读不出来不挡聊天).
// 皮肤/大小不在此读——归 pet 窗（skin-changed / pet-zoom-changed 事件链路）。
void invoke<SettingsPayload>("get_settings")
  .then((s) => {
    applyAppearance(s.style, s.opacity);
  })
  .catch((err: unknown) => {
    console.error("get_settings failed, falling back to defaults:", err);
    applyAppearance("c", 0.92);
    logLine(`[chat] get_settings failed, defaults applied: ${String(err)}`);
  });

// 关闭入口（acceptance-fix-9）：无边框窗没有系统 ×，按钮 / Esc（及轮 5 的
// 失焦即关）都走 hide()——窗口隐藏而非销毁，DOM/历史/滚动位置全保留，
// 点猫 show() 瞬时恢复（不再有整页加载）。claude 进程保活，收殓由应用
// 退出钩子负责（src-tauri/src/lib.rs ExitRequested → chat_stop）。
// round 5：hide 失败（含 ACL 拒绝）不再静默，具名落日志。
function hideChat(): void {
  try {
    getCurrentWindow()
      .hide()
      .catch((err: unknown) => {
        console.error("chat hide() failed:", err);
        logLine(`[chat] hide() failed: ${String(err)}`);
      });
  } catch (err) {
    console.error("chat hide() threw:", err);
    logLine(`[chat] hide() threw: ${String(err)}`);
  }
}

closeBtn.addEventListener("click", hideChat);

// 拖拽（acceptance round 1）：chat 窗无边框，头部空白区是唯一移动入口。
// 左键按下即原生拖拽（照 main.ts 宠物窗的 startDragging 模式）；⚙/× 上
// 的按下不计（按钮自己消费点击）。
titlebarEl.addEventListener("mousedown", (e: MouseEvent) => {
  if (e.button !== 0) return;
  if ((e.target as HTMLElement).closest("button")) return;
  getCurrentWindow()
    .startDragging()
    .catch((err: unknown) => {
      console.error("startDragging failed:", err);
      logLine(`[chat] startDragging failed: ${String(err)}`);
    });
});
document.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "Escape") hideChat();
});

// Round-3 probe, acceptance round 2: the load marker no longer renders into
// the visible message area (it was the "empty window, history pops in later"
// artifact) — diagnostics live in debug.log now. A fresh `loaded` line still
// timestamps page (re)creation for the log timeline.
logLine(`[chat] chat window loaded @ ${new Date().toLocaleTimeString()}`);

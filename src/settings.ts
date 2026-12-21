// cc-pets 设置窗口（v1.3.x Task 2：四项设置完整 UI + 事件接线）。
//
// 窗口由 Rust 侧创建与管理（src-tauri/src/app_menu.rs）：菜单「设置… ⌘,」
// open（已存在 → show+focus，不存在 → create），原生关闭按钮被
// CloseRequested 拦下转 hide——本页 webview 生命周期内只 load 一次，
// hide/show 不重载页面。
//
// 数据流（单向广播）：本窗改动 → save_settings（持久化全四项）+ 对应事件：
// - 形象        → pet-changed {petId}          （pet 窗换形象，即时生效）
// - 大小        → pet-zoom-changed {zoom}      （pet 窗实时缩放+命中映射）
// - 风格/透明度 → chat-appearance-changed {style, opacity}（chat 窗应用，
//   v1.3.x 新增事件——四项设置 UI 已自气泡 ⚙ 面板迁入本窗）
// 反向：本窗不监听任何回传；每次显示（重获焦点）时重新 get_settings、重新
// list_pets 刷新控件，防止 hide/show 不重载页面导致的滞后显示——放进形象目录
// 的新包因此不用重启应用。
//
// 形象列表（2026-12 形象格式对齐 Codex Pets）来自 Rust 的形象目录
// （src-tauri/src/pets.rs）：内置在前、其余按显示名；没过校验的包连同原因列在
// 芯片下面。

import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { orderPets, rejectedLine } from "./pet-list";
import type { PetInfo, PetsPayload, RejectedPack } from "./pet-manifest";
import {
  clampOpacity,
  clampPetZoom,
  normalizePetSkin,
  normalizeStyle,
  type ThemeStyle,
} from "./theme";

/**
 * get_settings 返回形状 = src-tauri/src/settings.rs `Settings` 的 serde
 * 产物：petSkin 驼峰、pet_zoom 保持蛇形——历史字段名契约（save_settings
 * 入参用驼峰 petZoom，勿顺手统一）。变体两字段仅在已设置时出现（Rust 侧
 * skip_serializing_if），未设置读作 undefined。
 */
export interface Settings {
  style: string;
  opacity: number;
  petSkin: string;
  pet_zoom: number;
  claudeDataDir?: string;
  claudeChatLauncher?: string;
}

const styleChips = Array.from(
  document.querySelectorAll<HTMLButtonElement>(".style-chips .chip"),
);
const petChipsEl = document.getElementById("pet-chips") as HTMLElement;
const petsRejectedEl = document.getElementById("pets-rejected") as HTMLElement;
const openPetsDirButton = document.getElementById("open-pets-dir") as HTMLButtonElement;
const alphaRange = document.getElementById("alpha") as HTMLInputElement;
const alphaValue = document.getElementById("alpha-value") as HTMLElement;
const petZoomRange = document.getElementById("pet-zoom") as HTMLInputElement;
const petZoomValue = document.getElementById("pet-zoom-value") as HTMLElement;
// v2.0 封装版接入（P1-5）：数据目录 / 聊天启动命令。空串 = 原生形态。
const claudeDataDirInput = document.getElementById("claude-data-dir") as HTMLInputElement;
const claudeChatLauncherInput = document.getElementById("claude-chat-launcher") as HTMLInputElement;

// debug.log 时间线（与 chat/sessions 窗同款 logLine）。
function logLine(text: string): void {
  void invoke("append_debug", { line: text }).catch(() => {});
}

let currentStyle: ThemeStyle = "c";
let currentOpacity = 0.92;
/** 选中的形象 id（设置里落盘的字段名还是 petSkin） */
let currentPet = "default";
let currentPetZoom = 1.0;
let currentClaudeDataDir = "";
let currentClaudeChatLauncher = "";

// 形象列表的缓存：applySettingsToControls 校验选中的 id 可用性用。list_pets 与
// get_settings 到达顺序不定——两边的回调都做一次校验，谁后到谁兜底，不会出现
// 「芯片无高亮」。
let petsCache: PetInfo[] | null = null;

// 选中 id 的可用性兜底：列表未知（list_pets 未到）或为空时不判；不在列表里 →
// 回 default（Rust 侧刻意不校验可用性，见 settings.rs）。
function resolveAvailablePet(id: string): string {
  if (petsCache && petsCache.length > 0 && !petsCache.some((p) => p.id === id)) {
    return "default";
  }
  return id;
}

function syncStyleChips(): void {
  for (const chip of styleChips) {
    chip.classList.toggle("active", chip.dataset.style === currentStyle);
  }
}

function syncPetChips(): void {
  for (const chip of petChipsEl.querySelectorAll<HTMLButtonElement>(".chip")) {
    chip.classList.toggle("active", chip.dataset.pet === currentPet);
  }
}

// 把设置应用到控件（normalize/clamp 兜手改的 settings.json）。
// 幂等，启动载入与 show 后重读共用。
function applySettingsToControls(s: Settings): void {
  currentStyle = normalizeStyle(s.style);
  currentOpacity = clampOpacity(s.opacity);
  currentPetZoom = clampPetZoom(s.pet_zoom);
  currentPet = resolveAvailablePet(normalizePetSkin(s.petSkin));
  alphaRange.value = String(currentOpacity);
  alphaValue.textContent = String(currentOpacity);
  petZoomRange.value = String(currentPetZoom);
  petZoomValue.textContent = currentPetZoom.toFixed(2);
  // 变体两字段：手改 settings.json 的值经 show 后重读回填输入框——UI 后续
  // 保存会带上它们，不会把手配抹掉
  currentClaudeDataDir = s.claudeDataDir ?? "";
  currentClaudeChatLauncher = s.claudeChatLauncher ?? "";
  claudeDataDirInput.value = currentClaudeDataDir;
  claudeChatLauncherInput.value = currentClaudeChatLauncher;
  syncStyleChips();
  syncPetChips();
}

// 读失败时的兜底展示（= settings.rs 默认值），窗口不空着打开。
function applyDefaultsToControls(): void {
  applySettingsToControls({
    style: "c",
    opacity: 0.92,
    petSkin: "default",
    pet_zoom: 1.0,
  });
}

// 持久化当前设置；保存失败保留已应用的界面并落一行日志。变体两字段空串
// 发 null（Rust 侧归 None 清除），非空 trim 后发送。
function saveSettings(): void {
  invoke("save_settings", {
    style: currentStyle,
    opacity: currentOpacity,
    petSkin: currentPet,
    petZoom: currentPetZoom,
    claudeDataDir: currentClaudeDataDir.trim() ? currentClaudeDataDir.trim() : null,
    claudeChatLauncher: currentClaudeChatLauncher.trim()
      ? currentClaudeChatLauncher.trim()
      : null,
  }).catch((err: unknown) => {
    console.error("save_settings failed:", err);
    logLine(`[settings] save_settings failed: ${String(err)}`);
  });
}

// 风格/透明度统一走 chat-appearance-changed（chat 窗监听应用）。
function emitChatAppearance(): void {
  void emit("chat-appearance-changed", {
    style: currentStyle,
    opacity: currentOpacity,
  }).catch((err: unknown) => {
    console.error("chat-appearance-changed emit failed:", err);
    logLine(`[settings] chat-appearance-changed emit failed: ${String(err)}`);
  });
}

// ===== 风格芯片：点选即保存 + 广播 =====

for (const chip of styleChips) {
  chip.addEventListener("click", () => {
    currentStyle = normalizeStyle(chip.dataset.style);
    syncStyleChips();
    saveSettings();
    emitChatAppearance();
  });
}

// ===== 透明度滑杆：input 实时广播（chat 窗拖动全程平滑预览，与旧 ⚙ 滑杆
// 同手感），change 才 save（持久化）=====
alphaRange.addEventListener("input", () => {
  currentOpacity = clampOpacity(Number(alphaRange.value));
  alphaValue.textContent = String(currentOpacity);
  emitChatAppearance();
});
alphaRange.addEventListener("change", saveSettings);

// ===== 大小滑杆：input 实时广播 pet-zoom-changed（pet 窗实时 transform
// 缩放并同步命中映射），change 才 save（pet_zoom 持久化）=====
petZoomRange.addEventListener("input", () => {
  currentPetZoom = clampPetZoom(Number(petZoomRange.value));
  petZoomValue.textContent = currentPetZoom.toFixed(2);
  void emit("pet-zoom-changed", { zoom: currentPetZoom }).catch(
    (err: unknown) => {
      console.error("pet-zoom-changed emit failed:", err);
      logLine(`[settings] pet-zoom-changed emit failed: ${String(err)}`);
    },
  );
});
petZoomRange.addEventListener("change", saveSettings);

// ===== 封装版输入框（v2.0）：change（失焦/回车）才 save，不逐键写盘。
// 生效时机在 html 提示语注明：数据目录重启生效（watcher 起轮时取一次），
// launcher 下次打开聊天生效（spawn 时读）。 =====

claudeDataDirInput.addEventListener("change", () => {
  currentClaudeDataDir = claudeDataDirInput.value;
  saveSettings();
});

claudeChatLauncherInput.addEventListener("change", () => {
  currentClaudeChatLauncher = claudeChatLauncherInput.value;
  saveSettings();
});

// ===== 形象芯片 =====

// 点选形象：本地态更新 + save（持久化 petSkin）+ 全局广播 pet-changed——pet 窗
// 监听后向形象目录重新取这一只，换形象即时生效、无需重启。
function selectPet(id: string): void {
  if (id === currentPet) return;
  currentPet = id;
  syncPetChips();
  saveSettings();
  void emit("pet-changed", { petId: id }).catch((err: unknown) => {
    console.error("pet-changed emit failed:", err);
    logLine(`[settings] pet-changed emit failed: ${String(err)}`);
  });
}

// 芯片从形象目录渲染：内置在前、其余按显示名（顺序在 pet-list.ts）；文字用
// displayName，空则退回 id。
function renderPetChips(pets: PetInfo[]): void {
  petChipsEl.textContent = "";
  for (const pet of orderPets(pets)) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.dataset.pet = pet.id;
    chip.textContent = pet.displayName || pet.id;
    chip.addEventListener("click", () => selectPet(pet.id));
    petChipsEl.appendChild(chip);
  }
  syncPetChips();
}

// 没过校验的包列成一行；没有被拒的包这一行不显示。
function renderRejected(rejected: RejectedPack[]): void {
  const line = rejectedLine(rejected);
  petsRejectedEl.textContent = line;
  petsRejectedEl.hidden = line === "";
}

// 读形象目录：渲染芯片与被拒的包。选中的 id 不在列表里（那只被删了或没过
// 校验）就回 default——这一步兜「get_settings 先到、当时列表还没到」的顺序。
async function loadPets(): Promise<void> {
  try {
    const { pets, rejected } = await invoke<PetsPayload>("list_pets");
    petsCache = pets;
    if (pets.length > 0 && !pets.some((p) => p.id === currentPet)) {
      currentPet = "default";
    }
    renderPetChips(pets);
    renderRejected(rejected);
  } catch (err) {
    // list_pets 失败：退一枚「默认」芯片，面板其余部分照常可用。
    console.error("list_pets failed:", err);
    logLine(`[settings] list_pets failed: ${String(err)}`);
    petsCache = null;
    renderPetChips([FALLBACK_PET]);
    renderRejected([]);
  }
}

/** list_pets 读不出来时唯一的那枚芯片：内置形象永远在（编译在二进制里） */
const FALLBACK_PET: PetInfo = {
  id: "default",
  displayName: "默认",
  builtin: true,
  sheetType: "image/png",
  spriteVersionNumber: 1,
  animations: null,
};

// 「打开形象目录」：在访达里打开 ~/.cc-pets/pets/。失败只写日志——这一行提示
// 里已经写着路径。
openPetsDirButton.addEventListener("click", () => {
  invoke("open_pets_dir").catch((err: unknown) => {
    console.error("open_pets_dir failed:", err);
    logLine(`[settings] open_pets_dir failed: ${String(err)}`);
  });
});

// ===== 载入与 show 后重读 =====

// hide/show 不重载页面：每次显示（= 重获焦点，chat/sessions/main 窗同款
// onFocusChanged 感知）重新 get_settings 刷新控件，防上一轮改动滞后。
// 创建时机的 focused=true 事件先于本监听注册（chat.ts 同款踩坑），所以启动
// 仍走显式载入；监听只负责后续轮次。
async function reloadSettings(): Promise<void> {
  // 形象列表与设置各读各的、各管各的失败；两边到了之后选中值都对得上
  // （applySettingsToControls 与 loadPets 各校验一次）。
  await Promise.all([reloadStoredSettings(), loadPets()]);
}

async function reloadStoredSettings(): Promise<void> {
  try {
    applySettingsToControls(await invoke<Settings>("get_settings"));
  } catch (err) {
    // 重读失败保留当前控件（瞬时失败不该重置用户视图），只留一行日志。
    console.error("get_settings failed:", err);
    logLine(`[settings] get_settings failed: ${String(err)}`);
  }
}

void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
  if (focused) void reloadSettings();
});

// 载入即回填：先落默认值（读不出来窗口也不空板），get_settings 到达后覆盖。
applyDefaultsToControls();
void reloadSettings();

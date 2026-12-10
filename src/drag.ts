// 自绘拖拽几何（v1.3 Task 2，test-infra 提取的纯函数层）：光标 → 窗口位置
// 的换算与钳制，全部物理像素，不触 DOM / Tauri IPC —— 可被 vitest 直测。
// main.ts 的状态机（见 setupPointerInteractions）负责取数与落窗。

export interface Physical {
  x: number;
  y: number;
}

// 显示器「可见区」矩形（物理像素）：macOS 上等价于 NSScreen.visibleFrame——
// 顶部为菜单栏下缘。来自 currentMonitor().workArea；workArea 缺失时由
// main.ts 以「完整 bounds − 菜单栏常高」兜底合成同构矩形。
export interface MonitorBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

// mousedown 时一次性：光标 − 窗口原点（均物理坐标）。刚性拖拽不变量
// origin_new = cursor_new − (cursor₀ − origin₀)：每帧用「光标 − grabOffset」
// 反推窗口左上角，抓取点相对屏幕始终不动（随光标平移的是整窗）。
export function grabOffset(cursor: Physical, origin: Physical): Physical {
  return { x: cursor.x - origin.x, y: cursor.y - origin.y };
}

// 物理坐标过 IPC 前取整（「完全拖不动」实修）：macOS 光标物理坐标是分数
// （缩放分辨率下非整数 scaleFactor 所致），而 set_position 的 PhysicalPosition
// 参数是 i32——浮点直传每帧都被 IPC 参数校验拒绝。取整放 IPC 边界（调用侧），
// 纯函数层保持全精度数学可测。
export function roundPhysical(p: Physical): Physical {
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

// 精灵口径下窗口顶的纵向下限（物理 px）：窗口底 = 精灵脚，离可见区下缘
// edgeGap 即停——与横向同口径。可见区比「窗高 + 间隙」还矮时停在可见区顶。
// clampDrag 与 splitVerticalTarget 共用这一条；拖拽帧的纵向位置取自后者。
export function dragWinBottomLimit(
  bounds: MonitorBounds,
  winH: number,
  edgeGap: number,
): number {
  return Math.max(bounds.y, bounds.y + bounds.height - edgeGap - winH);
}

// 垂直目标拆分（「贴不到顶」终修 + 「重抓跳变」实修）：NSWindow
// .setFrameTopLeftPoint（tao set_position 的落点）会过 constrainFrameRect:
// toScreen:——窗口顶边被无声钳在屏幕顶，负 y 不可达。因此窗口 y ≥ 0，剩余
// 向上位移由精灵窗内上滑（shift ≤ 0）承担。
// 增量式（重抓零跳变）：头以「抓取瞬间的头位置」为基准跟随光标增量，
//   head = max(head₀ + dy, line)，dy = 光标纵向位移（逻辑 px）
//   winY = max(win₀ + dy, 0)，shift = head − winY − K
// 重抓瞬间 dy=0 → winY/win₀、shift/head₀−win₀−K 原值返回，位置连续；
// 下行时窗口先承接全部位移（shift 冻结在初值），贴顶后 shift 才加深。
// 底部（winBot，必填）：AppKit 不拦屏幕下方——没有它，助手能被整只拖出
// 屏外且鼠标抓不回来。窗口顶不超过 winBot；窗口停住后头顶继续下滑直到
// 归位（shift → 0，脚回到窗口底 = 下缘上方 edgeGap），精灵不会被顶出视口。
//   winY = min(max(win₀ + dy, 0), winBot)，head = min(max(…), winBot + K)
export function splitVerticalTarget(
  cursorY: number, // 当前光标 y（物理 px）
  cursor0Y: number, // 抓取瞬间光标 y（物理 px）
  win0Y: number, // 抓取瞬间窗口 y（物理 px，≥0）
  sf: number,
  kLogical: number, // shift=0 时的猫头窗口内偏移（逻辑 px）
  head0Logical: number, // 抓取瞬间猫头全局位置（逻辑 px）
  headLineLogical: number, // 猫头钳制线（逻辑 px，菜单栏下缘）
  winBotLogical: number, // 窗口顶的纵向下限（逻辑 px），见 dragWinBottomLimit
): { winY: number; shift: number } {
  const dy = (cursorY - cursor0Y) / sf;
  const head = Math.min(
    Math.max(head0Logical + dy, headLineLogical),
    winBotLogical + kLogical,
  );
  const winYLogical = Math.min(Math.max(win0Y / sf + dy, 0), winBotLogical);
  const shift = head - winYLogical - kLogical;
  return { winY: winYLogical * sf, shift };
}

// 拖拽钳制（纯函数）：
// - 提供精灵参数（spriteMarginX / edgeGapX，产品路径）时，横向**按精灵**钳：
//   精灵完整留在可见区内且离左右屏缘各留 edgeGapX；底部同口径——精灵贴在
//   窗口底，窗口底离可见区下缘 edgeGapX 即停（旧口径「窗口至少留 margin」
//   会让精灵整只滑出屏外：贴底时可见像素为 0，Task 6 修）。
// - 不提供精灵参数（旧调用）：窗口矩形与可见区交集在水平/底部 ≥ margin
//   （默认 48px，窗口永不整没）。
// - 顶部默认与左右同语义；但调用侧传 yMin（猫头基准钳制线）时顶界改用
//   它——猫锚在窗底，「窗口留 margin」会让猫身几乎整只滑进菜单栏（实测仅
//   剩 ~9px 脚尖可见，用户感知为「卡住/猫没了」）；yMin = 可见区顶 − 猫头
//   窗口内偏移，猫头贴线即停；
// - 完全在屏内（交集两轴已达窗尺寸）→ 原样返回；
// - margin 对「窗口或显示器本身比 margin 还小」的退化场景自动收缩
//   （effMargin = min(margin, 窗宽, 窗高, 可见区宽, 可见区高)），保证钳制
//   区间不倒挂——不会出现负宽/负高的交集。
export function clampDrag(
  pos: Physical,
  winW: number,
  winH: number,
  bounds: MonitorBounds,
  margin = 48,
  yMin?: number,
  spriteMarginX?: number, // 精灵左右侧位（物理 px）：提供时横向与底部改按精灵钳
  edgeGapX = 12, // 精灵与屏缘的小间隙（物理 px，Codex 同款「离一点小空间就停」）
): Physical {
  const effMargin = Math.min(margin, winW, winH, bounds.width, bounds.height);
  let xLo: number;
  let xHi: number;
  let yBot: number;
  if (spriteMarginX !== undefined) {
    // 横向按精灵钳（圆钮轮 #3）：精灵完整留在屏内且离屏缘留 gap——窗体
    // 透明边可悬挂屏外（旧「窗留 margin」口径能把精灵几乎整只移出屏）。
    // 退化（屏比精灵 + 间隙还窄）→ 两界收敛中点，区间不倒挂。
    xLo = bounds.x + edgeGapX - spriteMarginX;
    xHi = bounds.x + bounds.width - edgeGapX - (winW - spriteMarginX);
    if (xLo > xHi) {
      const mid = (xLo + xHi) / 2;
      xLo = mid;
      xHi = mid;
    }
    // 底部同口径：精灵底 = 窗口底。注意拖拽帧的纵向位置取自
    // splitVerticalTarget（同一个 dragWinBottomLimit），这里的 y 只是
    // clampDrag 自身语义的完整——调用方只用了它的 x。
    yBot = dragWinBottomLimit(bounds, winH, edgeGapX);
  } else {
    xLo = bounds.x + effMargin - winW; // 窗右缘最多探出左界，留 effMargin 在屏内
    xHi = bounds.x + bounds.width - effMargin; // 窗左缘探出右界前至少留 effMargin
    yBot = bounds.y + bounds.height - effMargin; // 底：至少留 effMargin 可见
  }
  const yTop = yMin !== undefined ? yMin : bounds.y + effMargin - winH;
  return {
    x: Math.min(Math.max(pos.x, xLo), xHi),
    y: Math.min(Math.max(pos.y, yTop), yBot),
  };
}

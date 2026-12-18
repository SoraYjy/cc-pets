// swift-runner.mjs 的类型声明（手写：仓库没有 @types/node，Node 代码只在
// 那个 .mjs 里，这里给出测试代码唯一需要依赖的接口）。

export interface LoadOptions {
  /** 初始视口尺寸（逻辑 px）。页面调用 set_size 后由执行器改写 */
  width?: number;
  height?: number;
  /** 窗口标签，注入为 window.__REGRESS_LABEL__（桩的 metadata.currentWindow.label） */
  label?: string;
  /** 文档起始处注入的 JS 源码（通常是 TAURI_STUB） */
  stub?: string;
}

export interface LoadInfo {
  width: number;
  height: number;
  /** 窗口 backing scale factor：截图的像素宽 = 逻辑宽 × scaleFactor */
  scaleFactor: number;
}

export interface RunnerEvent {
  ev: string;
  [key: string]: unknown;
}

export interface SnapshotInfo {
  path: string;
  px: [number, number];
}

export interface PageRunner {
  /** 加载页面。返回只表示导航完成——**不等于页面就绪**，就绪用 waitReady */
  load(url: string, opts?: LoadOptions): Promise<LoadInfo>;
  /** 在页面里执行一段函数体（必须自己 return）；结果经 JSON 往返 */
  eval<T = unknown>(body: string): Promise<T>;
  /** 把当前页面写成 PNG。写入成功才 resolve */
  snapshot(path: string): Promise<SnapshotInfo>;
  /** 仅供测试：模拟执行器被系统杀死（SIGKILL） */
  kill(): void;
  /** 仅供测试：模拟管道先断、退出事件后到（stdin 上冒出 EPIPE） */
  breakPipe(): void;
  /** 订阅执行器事件；返回取消函数 */
  onEvent(listener: (event: RunnerEvent) => void): () => void;
  close(): Promise<void>;
}

export function startPageRunner(): Promise<PageRunner>;

/** 仓库根目录的绝对路径 */
export function regressRoot(): string;

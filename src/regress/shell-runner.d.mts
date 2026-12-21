// shell-runner.mjs 的类型声明（手写：仓库没有 @types/node，Node 代码只在
// 那个 .mjs 里，这里给出测试代码唯一需要依赖的接口）。

export interface ShellResult {
  /** 退出码；被信号杀死时是 128 + 信号号 */
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** 在当前环境之上覆盖的环境变量 */
  env?: Record<string, string>;
  /** 缺省为仓库根目录 */
  cwd?: string;
  /** 默认 60000。超时以 BLOCKED 开头的 Error 拒绝，并终止子进程 */
  timeoutMs?: number;
}

export interface BgProcess {
  pid: number;
  /** 先发 SIGTERM，3 秒后仍未退出再发 SIGKILL；进程退出后才 resolve */
  stop(): Promise<void>;
}

/** 跑一条命令。不因退出码非零而 reject；起不来命令或超时才 reject */
export function run(bin: string, args: string[], opts?: RunOptions): Promise<ShellResult>;

/** 跑仓库脚本：bash <repo>/scripts/<name> <args>，工作目录是仓库根 */
export function runScript(name: string, args: string[], opts?: RunOptions): Promise<ShellResult>;

export function startProcess(bin: string, args: string[]): BgProcess;

/** 在系统临时目录下建一个目录，返回路径 */
export function mktmp(prefix: string): string;

/** 递归删除；目标不存在也不报错 */
export function removeDir(path: string): void;

export function readFile(path: string): string;

export function writeFile(path: string, contents: string): void;

/** 读文件的字节 */
export function readBytes(path: string): Uint8Array;

/** 递归列出目录下扩展名在名单里的文件，返回绝对路径，顺序不保证 */
export function listFiles(path: string, extensions: string[]): string[];

/** 把 offset 处的字节与 0xff 异或 */
export function flipByte(path: string, offset: number): void;

export function pathJoin(...parts: string[]): string;

/** 仓库根目录（run 与 runScript 的默认工作目录） */
export function repoRoot(): string;

export function isDarwin(): boolean;

/** 当前进程的 PATH */
export function shellPath(): string;

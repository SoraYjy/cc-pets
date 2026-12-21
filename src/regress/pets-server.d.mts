// pets-server.mjs 的类型声明（手写：仓库没有 @types/node，Node 代码只在那
// 个 .mjs 里，这里给出测试代码唯一需要依赖的接口）。

import type { Plugin } from "vite";

/** 页面服务的中间件：/__regress_pets/index.json 与 /__regress_pets/<id>/sheet */
export function petsServerPlugin(): Plugin;

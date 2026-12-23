'use strict';

/**
 * @wenflow/contracts 主入口：只导出运行时零依赖的错误码/守卫函数。
 * 类型与 DTO 见 index.d.ts；Zod schema 走子路径 `@wenflow/contracts/schemas`（仅后端）。
 */
module.exports = require('./common.js');

// 受保护路由里读取当前登录用户（strictNullChecks 迁移）
import { Request } from 'express';

// req.user 字段的类型在 ./auth.middleware.ts 里通过 declare global 挂到 Express.Request 上。
//
// 这里单独成模块、不从 auth.middleware.ts 再导出，是因为路由测试普遍用 jest.mock 工厂整体替换
// auth.middleware（只给出 authMiddleware / adminAuthMiddleware）——从被替换的模块里导入，
// requireUser 在那些测试里会是 undefined。
/**
 * 受 authenticateToken 保护的路由里读当前用户：中间件已校验并写入 req.user，这里只做类型收窄。
 * 没挂中间件就调用属于接线错误——明确抛错，不让它变成读 undefined 属性的 TypeError。
 */
export function requireUser(req: Request): NonNullable<Request['user']> {
  if (!req.user) {
    throw new Error('[auth] 受保护的路由在未认证的请求上读取 req.user（检查该路由是否挂了 authenticateToken）');
  }
  return req.user;
}

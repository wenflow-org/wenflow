// Admin HTTP 客户端共享入口
// 实例在 session.ts 创建（401/403 守卫依赖会话状态），这里只做转发，
// 让各业务域模块统一从本模块取 adminAxios，避免业务域反向依赖会话模块造成循环 import。
export { adminAxios } from './session';

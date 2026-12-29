/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_APP_TITLE?: string;
  /** 认证页共用页脚是否显示「演示环境，账号与学习数据会定期清理」提示；默认关闭，仅 true 开启。 */
  readonly VITE_DEMO_NOTICE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

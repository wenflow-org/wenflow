import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'path';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, 'VITE_');
  const devHost = env.VITE_DEV_HOST || '127.0.0.1';
  const devApiTarget = env.VITE_DEV_API_TARGET || 'http://127.0.0.1:3001';

  return {
  // element-plus 已整体移除（markup 与样式面先清零，本批删依赖、解析器与分包），仅保留 vue 插件
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src')
    }
  },
  /* D5（2026-10-22 拍板 A）：highlight.js 的语言包是动态可达的深层依赖，长驻 dev server
     遇到依赖图变化时会留下失效 browserHash，页面表现为整页「资源加载失败」（实际是 3 个
     highlight__js_lib_* 请求 504）。显式预热进 optimizeDeps，避免每次删 .vite 重启。 */
  optimizeDeps: {
    include: [
      'highlight.js/lib/core',
      'highlight.js/lib/languages/javascript',
      'highlight.js/lib/languages/typescript',
      'highlight.js/lib/languages/python',
      'highlight.js/lib/languages/java',
      'highlight.js/lib/languages/c',
      'highlight.js/lib/languages/cpp',
      'highlight.js/lib/languages/csharp',
      'highlight.js/lib/languages/go',
      'highlight.js/lib/languages/rust',
      'highlight.js/lib/languages/sql',
      'highlight.js/lib/languages/bash',
      'highlight.js/lib/languages/shell',
      'highlight.js/lib/languages/powershell',
      'highlight.js/lib/languages/json',
      'highlight.js/lib/languages/yaml',
      'highlight.js/lib/languages/xml',
      'highlight.js/lib/languages/css'
    ]
  },
  build: {
    rollupOptions: {
      output: {
        // 函数形式分包:对象形式会把 Vite 的 __vitePreload 助手卷进具名分块,
        // 导致入口被 modulepreload mermaid/vendor-content(首屏强载 ~1MB 无关 JS)。
        // mermaid 动态 import 自然独立成块并按图类型再拆，不进首屏。
        // 2026-12-16 性能：把 base markdown（markdown-it + dompurify，纯气泡渲染用）与
        // 重型内容渲染（katex/texmath/highlight 语言包）拆开——Goal 等只用 sanitize 的页面
        // 不再下载整套 KaTeX/highlight（原 vendor-content 525KB）。
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](vue|vue-router|pinia|@vue)[\\/]/.test(id)) return 'vendor-vue';
          if (/[\\/]node_modules[\\/](markdown-it|dompurify)[\\/]/.test(id)) return 'vendor-markdown';
          // KaTeX（数学公式）与 highlight.js（代码高亮）继续拆开：只用代码高亮的课堂气泡
          // 页面不再下载整套 KaTeX；管理端 MarkdownRenderer 才同时加载两者。
          if (/[\/]node_modules[\/](markdown-it-texmath|katex)[\/]/.test(id)) return 'vendor-katex';
          if (/[\/]node_modules[\/]highlight\.js[\/]/.test(id)) return 'vendor-highlight';
          return undefined;
        }
      }
    }
  },
  server: {
    // 默认只监听本机回环；LAN 真机调试由 `npm run dev -- -Lan` / VITE_DEV_HOST=0.0.0.0 显式开放。
    host: devHost,
    port: 5173,
    strictPort: true,
    // 测试/校验进程会在工作区生成 .tmpdir；Windows 下文件句柄被占用会让 Vite watch 触发 EBUSY 崩溃。
    watch: { ignored: ['**/*.tmpdir/**', '**/node_modules/**', '**/.git/**'] },
    proxy: {
      '/api': {
        target: devApiTarget,
        changeOrigin: false,
        /* 2026-11-29：把真实来源写进 X-Forwarded-For，后端配 TRUST_PROXY=127.0.0.1 后
           「管理后台访问范围（入站）」才能看到局域网来源，否则所有请求都被当成本机代理。 */
        xfwd: true,
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            // 仅对 JSON API 响应强制 UTF-8（避免破坏 CSV 等二进制导出）
            const contentType = proxyRes.headers['content-type'] || '';
            if (contentType.includes('application/json') || !contentType) {
              proxyRes.headers['content-type'] = 'application/json; charset=utf-8';
            }
          });
        }
      }
    }
  }
  };
});

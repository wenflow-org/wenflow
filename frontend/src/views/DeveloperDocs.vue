<template>
  <div class="docs v2-page">
    <!-- 顶栏 -->
    <header class="docs-nav">
      <div class="docs-nav__inner">
        <router-link to="/" class="docs-brand">
          <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="问流" class="docs-brand__logo" />
          <span class="docs-brand__name">问流</span>
          <span class="docs-brand__tag">开发者</span>
        </router-link>
        <nav class="docs-nav__links" aria-label="文档章节">
          <a href="#quickstart" :class="{ on: active === 'quickstart' }" :aria-current="active === 'quickstart' ? 'location' : undefined">快速开始</a>
          <a href="#architecture" :class="{ on: active === 'architecture' }" :aria-current="active === 'architecture' ? 'location' : undefined">架构</a>
          <a href="#skill-dev" :class="{ on: active === 'skill-dev' }" :aria-current="active === 'skill-dev' ? 'location' : undefined">Skill 开发</a>
          <a href="#console" :class="{ on: active === 'console' }" :aria-current="active === 'console' ? 'location' : undefined">控制台</a>
          <a href="#api" :class="{ on: active === 'api' }" :aria-current="active === 'api' ? 'location' : undefined">API</a>
        </nav>
        <router-link to="/" class="docs-nav__back">返回首页</router-link>
      </div>
    </header>

    <!-- 标题区 -->
    <section class="docs-hero">
      <h1>开发者文档</h1>
      <p>本地运行、架构与 Skill 体系、Prompt 工程、控制台与 API。</p>
      <div class="docs-hero__chips">
        <span class="hero-chip">Node.js ≥ 18</span>
        <span class="hero-chip">后端 3001 · 前端 5173</span>
        <span class="hero-chip">Prompt 以源文件为准</span>
      </div>
    </section>

    <div class="docs-body">
      <!-- 侧边栏 -->
      <aside class="docs-side">
        <div class="docs-side__group">
          <span class="docs-side__title">入门</span>
          <a href="#quickstart" :class="{ on: active === 'quickstart' }" :aria-current="active === 'quickstart' ? 'location' : undefined">快速开始</a>
          <a href="#architecture" :class="{ on: active === 'architecture' }" :aria-current="active === 'architecture' ? 'location' : undefined">架构总览</a>
          <a href="#env" :class="{ on: active === 'env' }" :aria-current="active === 'env' ? 'location' : undefined">环境变量</a>
        </div>
        <div class="docs-side__group">
          <span class="docs-side__title">核心</span>
          <a href="#skills" :class="{ on: active === 'skills' }" :aria-current="active === 'skills' ? 'location' : undefined">Skill 体系</a>
          <a href="#prompts" :class="{ on: active === 'prompts' }" :aria-current="active === 'prompts' ? 'location' : undefined">Prompt 工程</a>
          <a href="#skill-dev" :class="{ on: active === 'skill-dev' }" :aria-current="active === 'skill-dev' ? 'location' : undefined">开发一个 Skill</a>
        </div>
        <div class="docs-side__group">
          <span class="docs-side__title">工具</span>
          <a href="#console" :class="{ on: active === 'console' }" :aria-current="active === 'console' ? 'location' : undefined">控制台</a>
          <a href="#api" :class="{ on: active === 'api' }" :aria-current="active === 'api' ? 'location' : undefined">API 参考</a>
          <a href="#testing" :class="{ on: active === 'testing' }" :aria-current="active === 'testing' ? 'location' : undefined">测试与质量</a>
        </div>
      </aside>

      <!-- 内容 -->
      <main class="docs-main">
        <!-- ================= 快速开始 ================= -->
        <section id="quickstart" class="docs-sec">
          <h2>快速开始</h2>
          <p class="docs-lead">Windows + PowerShell 是一等开发环境，Node ≥ 18。全部命令在项目根目录执行。</p>

          <div class="code">
            <div class="code__head"><span>终端</span><button type="button" @click="copy($event)">复制</button></div>
            <pre><code>git clone https://github.com/wenflow-org/wenflow.git
cd wenflow

# 安装依赖（根目录脚本会处理后端的 prisma generate）
npm install

# 交互式生成 backend/.env（JWT 密钥 / 数据库 / AI 服务）
npm run env:setup

# 启动后端 3001 + 前端 5173
npm run dev</code></pre>
          </div>

          <div class="callout">
            <strong>启动即崩？</strong> 后端启动时校验 <code>JWT_SECRET</code>，缺失或弱于 32 字符会直接退出——先跑 <code>npm run env:setup</code>。
          </div>

          <div class="mini-grid">
            <div class="mini">
              <span class="mini__k mono">5173</span>
              <strong>前端 Vite</strong>
              <p>开发服务器，<code>/api</code> 代理到后端，免 CORS 配置。</p>
            </div>
            <div class="mini">
              <span class="mini__k mono">3001</span>
              <strong>后端 Express</strong>
              <p>ts-node-dev 热重启，<code>/readyz</code> 提供健康检查。</p>
            </div>
            <div class="mini">
              <span class="mini__k mono">SQLite</span>
              <strong>数据库</strong>
              <p>首次运行由 Prisma 自动建库，<code>npm run prisma:studio</code> 可视浏览。</p>
            </div>
          </div>
        </section>

        <!-- ================= 架构总览 ================= -->
        <section id="architecture" class="docs-sec">
          <h2>架构总览</h2>
          <p class="docs-lead">一次 LLM 调用的真实链路：</p>

          <div class="flow">
            <div class="flow__node">routes</div>
            <span class="flow__arrow">→</span>
            <div class="flow__node">services / orchestrators</div>
            <span class="flow__arrow">→</span>
            <div class="flow__node flow__node--hot">skills.executeSkill</div>
            <span class="flow__arrow">→</span>
            <div class="flow__node">LLM（DeepSeek 兼容）</div>
          </div>

          <div class="mini-grid">
            <div class="mini">
              <span class="mini__k">前端</span>
              <strong>Vue 3 + TS + Vite 5</strong>
              <p>TypeScript + Pinia。学习者前台（v2）与 Admin 控制台（admin-redesign）两套界面。</p>
            </div>
            <div class="mini">
              <span class="mini__k">后端</span>
              <strong>Express + Prisma</strong>
              <p>TypeScript。业务库 + 系统库双 SQLite。strict 模式关闭，注意可空性。</p>
            </div>
            <div class="mini">
              <span class="mini__k">网关</span>
              <strong>EduClaw Gateway</strong>
              <p><code>executeSkill(definition, input)</code> 统一入口：日志、统计、上下文包装、可靠性预算。</p>
            </div>
            <div class="mini">
              <span class="mini__k">AI</span>
              <strong>OpenAI SDK</strong>
              <p>指向 DeepSeek 兼容 API。模型与密钥走后台「系统设置」，不入库源码。</p>
            </div>
          </div>

          <div class="callout callout--warn">
            <strong>「Agent」是旧称，当前能力单元叫 Skill。</strong> 现在的 LLM 能力单元是 <strong>Skill</strong>，全部位于 <code>backend/src/skills/</code>；<code>agents/</code> 仅余事件驱动的 <code>profile-learner-model-agent</code>、仿真编排与 plugins 等遗留目录。后台部分历史筛选器与归属标签仍沿用 Agent 作为分组名，后续会统一为 Skill；看到 Agent 时请按 Skill 理解。
          </div>
        </section>

        <!-- ================= 环境变量 ================= -->
        <section id="env" class="docs-sec">
          <h2>环境变量</h2>
          <p class="docs-lead">后端 <code>backend/.env</code> 最小集（<code>npm run env:setup</code> 交互生成）：</p>

          <div class="table">
            <div class="table__row table__row--head">
              <span>变量</span><span>说明</span>
            </div>
            <div class="table__row"><code class="mono">JWT_SECRET</code><span>≥ 32 字符，启动校验，缺失即崩</span></div>
            <div class="table__row"><code class="mono">DATABASE_URL</code><span>开发默认 <code>file:./dev.db</code></span></div>
            <div class="table__row"><code class="mono">AI_API_URL / AI_API_KEY / AI_MODEL</code><span>DeepSeek 兼容服务，也可在控制台「系统设置」页在线改</span></div>
            <div class="table__row"><code class="mono">INIT_ADMIN_PASSWORD</code><span>首次启动播种管理员（≥12 位强密码）</span></div>
          </div>
        </section>

        <!-- ================= Skill 体系 ================= -->
        <section id="skills" class="docs-sec">
          <h2>Skill 体系</h2>
          <p class="docs-lead">Skill 是平台唯一的 LLM 能力单元：一个 TS handler + 一份 Prompt 资产。</p>

          <div class="code">
            <div class="code__head"><span>backend/src/skills/ 结构（简化）</span><button type="button" @click="copy($event)">复制</button></div>
            <pre><code>backend/src/skills/
├── index.ts                 # skillHandlers 注册表（全部 handler 在此登记）
├── goal-conversation/       # 目标对话（conversational）
├── path-planning/           # 路径规划（generator）
├── teaching-turn/           # 教学回合（conversational）
├── teaching-wrapup/          # 课后产出（distiller）
└── …                        # 共 30+ 个 Skill 目录（含检索、网页、图片等插件）

prompts/                     # 仓库根，与 backend/ 同级
├── core/&lt;skillId&gt;.yaml      # Prompt 唯一真源（v4 核心定义）
├── manifests/&lt;skillId&gt;.yaml # promptContract / runtimeContract 声明
└── skills.yaml              # Skill 户口簿（kind / stage / parentAgent / coreFile）</code></pre>
          </div>

          <div class="mini-grid">
            <div class="mini">
              <span class="mini__k mono">executeSkill</span>
              <strong>统一执行入口</strong>
              <p>所有调用必须经 <code>skills.executeSkill(definition, input)</code>：自动获得日志、统计、上下文包装与可靠性预算，禁止绕开直连 LLM。</p>
            </div>
            <div class="mini">
              <span class="mini__k mono">skillHandlers</span>
              <strong>注册表</strong>
              <p><code>skills/index.ts</code> 的 <code>skillHandlers</code> map 把 skillId 映射到 handler，未注册即不存在。</p>
            </div>
          </div>
        </section>

        <!-- ================= Prompt 工程 ================= -->
        <section id="prompts" class="docs-sec">
          <h2>Prompt 工程</h2>
          <p class="docs-lead">Prompt 是一等工程资产，不是配置：源文件进 Git，DB 存生效版本。</p>

          <div class="flow">
            <div class="flow__node">prompts/core/{skillId}.yaml<br /><span class="flow__sub">Git 审核 · 唯一真源</span></div>
            <span class="flow__arrow">→</span>
            <div class="flow__node">同步<br /><span class="flow__sub">seed / 部署</span></div>
            <span class="flow__arrow">→</span>
            <div class="flow__node flow__node--hot">DB 生效 Prompt<br /><span class="flow__sub">生效版本</span></div>
            <span class="flow__arrow">→</span>
            <div class="flow__node">运行时生效</div>
          </div>

          <div class="mini-grid">
            <div class="mini">
              <span class="mini__k">五块结构</span>
              <strong>编译产物</strong>
              <p>v4 协议：<code>prompts/core/&lt;skillId&gt;.yaml</code> 是业务 SSOT，经 core-compiler 编译为五块 Prompt。frontmatter 携带 <code>coreHash</code> 防不一致。</p>
            </div>
            <div class="mini">
              <span class="mini__k">archetype</span>
              <strong>六种原型</strong>
              <p>conversational / generator / extractor / distiller / copywriter / code-only，决定块结构与运行时契约。</p>
            </div>
            <div class="mini">
              <span class="mini__k mono">prompts:lint</span>
              <strong>静态检查</strong>
              <p>v2/v4 双轨校验，<code>prompts:core:check</code> 检测 core 与产物不一致，发布前必过。</p>
            </div>
            <div class="mini">
              <span class="mini__k">只读线上</span>
              <strong>线上不可编辑</strong>
              <p>生效内容只能改文件、走同步。后台版本管理仅支持查看、对比、发布与删除草稿。</p>
            </div>
          </div>
        </section>

        <!-- ================= 开发一个 Skill ================= -->
        <section id="skill-dev" class="docs-sec">
          <h2>开发一个 Skill</h2>
          <p class="docs-lead">六步，从空目录到控制台可见可试跑：</p>

          <ol class="steps">
            <li>
              <span class="steps__no">1</span>
              <div>
                <strong>写 Prompt 源文件</strong>
                <p>新建 <code>prompts/core/my-skill.yaml</code>（md 产物层已删除，core.yaml 是唯一真源），在 <code>prompts/skills.yaml</code> 登记后同步。跑 <code>npm run prompts:lint</code> 校验。</p>
              </div>
            </li>
            <li>
              <span class="steps__no">2</span>
              <div>
                <strong>写 handler</strong>
                <p>在 <code>backend/src/skills/</code> 建模块，导出符合 <code>SkillHandler</code> 签名的函数，LLM 调用走 <code>executeSkill</code>。</p>
              </div>
            </li>
            <li>
              <span class="steps__no">3</span>
              <div>
                <strong>注册</strong>
                <p>在 <code>skills/index.ts</code> 的 <code>skillHandlers</code> map 中登记 <code>'my-skill': handler</code>。</p>
              </div>
            </li>
            <li>
              <span class="steps__no">4</span>
              <div>
                <strong>同步 Prompt 到 DB</strong>
                <p>通过部署同步（启动时自动执行 seed-core / 手动 sync）让源文件成为生效版本。</p>
              </div>
            </li>
            <li>
              <span class="steps__no">5</span>
              <div>
                <strong>接入业务链</strong>
                <p>在 routes / services / orchestrators 中调用，保持 <code>routes → services → executeSkill → LLM</code> 链路。</p>
              </div>
            </li>
            <li>
              <span class="steps__no">6</span>
              <div>
                <strong>控制台验证</strong>
                <p><a href="/admin/orchestrator" target="_blank" rel="noopener noreferrer">/admin/orchestrator</a>：字段流转图看编排与调用用量 → Skill 抽屉试跑 → <code>/admin/skills?view=skill&amp;id=my-skill</code> Skill 详情页看生效 Prompt 与版本；平台总览在 <a href="/admin/overview" target="_blank" rel="noopener noreferrer">/admin/overview</a>。</p>
              </div>
            </li>
          </ol>
        </section>

        <!-- ================= 控制台 ================= -->
        <section id="console" class="docs-sec">
          <h2>控制台</h2>
          <p class="docs-lead"><a href="/admin/overview" target="_blank" rel="noopener noreferrer">/admin/overview</a> 是运维与调试主入口（管理员登录）：</p>

          <div class="mini-grid">
            <div class="mini"><strong>平台总览</strong><p>健康简报、24h 调用脉搏、待办。</p></div>
            <div class="mini"><strong>字段流转图</strong><p>五阶段流水线图：字段流转、调用用量边宽、hover 联动、时间范围切换，Skill 卡 ↗ 直达 Skill 详情页。</p></div>
            <div class="mini"><strong>Skill 目录 / 抽屉</strong><p>统计排序、运行配置（路由/重试/超时）、试跑、协议规则、生效 Prompt。</p></div>
            <div class="mini"><strong>Skill 详情页</strong><p><code>/admin/skills?view=skill&amp;id=&lt;id&gt;</code>：只读概览（状态/版本/字段路由）+ 可编辑设计区块（协议发布、试跑、版本回滚、运行时、工程、字段路由）。</p></div>
            <div class="mini"><strong>Prompt Dry Run</strong><p>候选编译三视图（产物/候选/diff）+ 字段契约编辑。</p></div>
            <div class="mini"><strong>执行日志</strong><p>执行日志（重试时间线/导出/Prompt 调用/事件中心）+ Trace 瀑布。</p></div>
            <div class="mini"><strong>虚拟学习者</strong><p>辅助模拟/仿真、一键快速代学、传播报告。</p></div>
            <div class="mini"><strong>系统设置</strong><p>模型接入、网络策略、可靠性预算、数据导出与访问注册。</p></div>
          </div>
        </section>

        <!-- ================= API 参考 ================= -->
        <section id="api" class="docs-sec">
          <h2>API 参考</h2>
          <p class="docs-lead">以 <code>backend/src/routes/</code> 为最终口径，以下为高频端点。Admin 端点需要管理员会话。</p>

          <h3>用户态</h3>
          <div class="api">
            <div class="api__row"><span class="api__m api__m--post">POST</span><code class="mono">/api/auth/register · /api/auth/login</code><span>注册与登录（HttpOnly Cookie）</span></div>
            <div class="api__row"><span class="api__m api__m--get">GET</span><code class="mono">/api/users/me</code><span>当前用户</span></div>
            <div class="api__row"><span class="api__m api__m--post">POST</span><code class="mono">/api/goal-conversation/start · /:id/reply</code><span>目标对话（路径生成入口）</span></div>
            <div class="api__row"><span class="api__m api__m--get">GET</span><code class="mono">/api/learning/paths · /paths/:id</code><span>学习路径</span></div>
            <div class="api__row"><span class="api__m api__m--post">POST</span><code class="mono">/api/learning/tasks/:taskId/complete</code><span>完成任务</span></div>
            <div class="api__row"><span class="api__m api__m--post">POST</span><code class="mono">/api/feedback/submit</code><span>教学反馈提交</span></div>
          </div>

          <h3>管理态（/api/admin）</h3>
          <div class="api">
            <div class="api__row"><span class="api__m api__m--get">GET</span><code class="mono">/agents/logs · /agents/topology</code><span>执行日志与调用用量统计</span></div>
            <div class="api__row"><span class="api__m api__m--get">GET</span><code class="mono">/skills · /skills/:name/effective-prompt</code><span>Skill 注册表与生效 Prompt</span></div>
            <div class="api__row"><span class="api__m api__m--post">POST</span><code class="mono">/skills/:name/test</code><span>Skill 在线试跑</span></div>
            <div class="api__row"><span class="api__m api__m--get">GET</span><code class="mono">/agent-prompts · /agent-prompts/compare</code><span>Prompt 版本与对比</span></div>
          </div>

          <div class="callout">
            <strong>提示：</strong> 健康检查 <code>GET /readyz</code> 无需认证，可用于部署探活。
          </div>
        </section>

        <!-- ================= 测试与质量 ================= -->
        <section id="testing" class="docs-sec">
          <h2>测试与质量</h2>
          <div class="code">
            <div class="code__head"><span>常用命令</span><button type="button" @click="copy($event)">复制</button></div>
            <pre><code># 后端（backend/）
npm test                 # Jest（__tests__/**/*.test.ts，超时 10s）
npm run lint             # ESLint
npm run prompts:lint     # Prompt 双轨校验（v2 文件 / v4 core）

# 前端（frontend/）
npm run build            # 类型 + 产物
npm run lint             # ESLint --fix

# E2E：Playwright（两包均有 @playwright/test）</code></pre>
          </div>
          <div class="callout callout--warn">
            <strong>提交前本地跑测试。</strong> 仓库没有 CI，质量门禁在你手里。
          </div>
        </section>

        <footer class="docs-foot">
          <span>© 2026 问流 WenFlow · 开发者文档</span>
          <a href="https://github.com/wenflow-org/wenflow" target="_blank" rel="noreferrer">项目源码</a>
        </footer>
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useIsDark } from '@/composables/useIsDark';

const isDark = useIsDark();
import { toast } from '../utils/toast'
import { resolveVisualScale } from '@/utils/zoom'

/* 深链 #api 直达时，目录当前项应与地址一致（此前固定落在「快速开始」，
   滚动事件在首屏不一定触发） */
const initialHash = typeof window !== 'undefined' ? window.location.hash.slice(1) : ''
const active = ref(initialHash || 'quickstart')

async function copy(e: MouseEvent) {
  const btn = e.currentTarget as HTMLButtonElement | null
  const block = btn?.closest('.code')
  const text = block?.querySelector('pre')?.textContent || ''
  if (!text) {
    toast.error('没有可复制的内容')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    if (btn) {
      const prev = btn.dataset.label || btn.textContent || '复制'
      btn.dataset.label = prev
      btn.textContent = '已复制'
      window.setTimeout(() => {
        btn.textContent = btn.dataset.label || '复制'
      }, 1800)
    }
    toast.success('已复制')
  } catch {
    toast.error('复制失败，请手动选择')
  }
}

let scrollRaf = 0

function onScroll() {
  if (scrollRaf) return
  scrollRaf = window.requestAnimationFrame(() => {
    scrollRaf = 0
    const secs = document.querySelectorAll('.docs-sec')
    /* scrollY 是视觉 px，offsetTop 是布局 px；.v2-page 在 ≥1600 视口有 zoom，
       直接比较会让章节高亮越往下越提前。 */
    const zoom = resolveVisualScale(document.querySelector('.v2-page') as HTMLElement | null) || 1
    const y = window.scrollY / zoom + 120
    let current = 'quickstart'
    secs.forEach((s) => {
      if (y >= (s as HTMLElement).offsetTop) current = s.id
    })
    active.value = current
  })
}

onMounted(() => {
  window.addEventListener('scroll', onScroll, { passive: true })
  onScroll()
})
onUnmounted(() => {
  window.removeEventListener('scroll', onScroll)
  if (scrollRaf) {
    window.cancelAnimationFrame(scrollRaf)
    scrollRaf = 0
  }
})
</script>

<style scoped>
.docs { min-height: calc(100vh / var(--vp-zoom, 1)); }

/* ---------- 顶栏 ---------- */
.docs-nav {
  position: sticky;
  top: 0;
  z-index: 100;
  /* 「友好而平」：材质平面化。顶栏原先是 rgba(255,255,255,.88) 半透明 + backdrop-filter: blur(12px)
     的磨砂玻璃（半透明还导致暗色模式下顶栏发白）；改为 --mk-surface 实底 + 1px 下边框发丝线，
     不再靠模糊把它和正文分开。 */
  background: var(--mk-surface);
  border-bottom: 1px solid var(--line);
}
.docs-nav__inner {
  max-width: 1180px;
  margin: 0 auto;
  padding: 0 24px;
  height: 58px;
  display: flex;
  align-items: center;
  gap: 28px;
}
.docs-brand { display: flex; align-items: center; gap: 8px; text-decoration: none; color: var(--ink); }
.docs-brand__logo { height: 28px; }
.docs-brand__name { font-size: calc(16px * var(--mk-fs-scale)); font-weight: 700; }
.docs-brand__tag {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--mk-surface-2);
  color: var(--faint);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  letter-spacing: 0.04em;
}
.docs-nav__links { display: flex; gap: 22px; flex: 1; }
.docs-nav__links a {
  color: var(--muted);
  text-decoration: none;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 600;
  /* 触控地板 36：与页脚/导航链接同一硬线；桌面只多 4px 高，不改变视觉节奏 */
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 6px;
  border-radius: 6px;
  transition: color 0.15s ease, background 0.15s ease;
}
.docs-nav__links a:hover { color: var(--blue); background: var(--mk-surface-2); }
.docs-nav__links a:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.docs-nav__links a.on { color: var(--blue-deep); background: color-mix(in srgb, var(--blue) 8%, var(--surface)); }
.docs-nav__back {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid var(--line);
  border-radius: 8px; /* 圆角阶梯：控件 */
  color: var(--muted);
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 700;
  text-decoration: none;
  transition: color 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
}
.docs-nav__back:hover { color: var(--blue); border-color: color-mix(in srgb, var(--blue) 40%, transparent); }
.docs-nav__back:active { transform: scale(0.98); }
.docs-nav__back:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
/* ≤860：章节导航不再整排隐藏（手机上原先没有任何目录入口），改为顶栏第二行横向滚动；
   侧栏仍收起，避免长目录吃掉正文高度。 */
@media (max-width: 860px) {
  .docs-nav__inner {
    height: auto;
    min-height: 58px;
    flex-wrap: wrap;
    gap: 4px 12px;
    padding: 6px 16px;
  }
  .docs-nav__back { margin-left: auto; }
  .docs-nav__links {
    order: 10;
    flex: 1 0 100%;
    gap: 4px;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    padding-bottom: 2px;
  }
  .docs-nav__links::-webkit-scrollbar { display: none; }
  .docs-nav__links a { flex: none; padding: 0 10px; }
}

/* ---------- 标题区 ---------- */
.docs-hero {
  max-width: 1180px;
  margin: 0 auto;
  padding: 52px 24px 30px;
}
.docs-hero h1 {
  margin: 10px 0 12px;
  font-size: calc(34px * var(--mk-fs-scale));
  font-weight: 700;
  letter-spacing: -0.01em;
}
.docs-hero p { margin: 0; font-size: calc(15px * var(--mk-fs-scale)); color: var(--muted); }
.docs-hero__chips { display: flex; gap: 8px; margin-top: 18px; flex-wrap: wrap; }
.hero-chip {
  padding: 5px 12px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--muted);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 600;
}

/* ---------- 布局 ---------- */
.docs-body {
  max-width: 1180px;
  margin: 0 auto;
  padding: 10px 24px 60px;
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  gap: 48px;
}
@media (max-width: 860px) {
  .docs-body { grid-template-columns: 1fr; gap: 20px; }
}

/* 侧边栏 */
.docs-side {
  position: sticky;
  top: 82px;
  align-self: start;
  display: grid;
  gap: 20px;
}
@media (max-width: 860px) {
  .docs-side { display: none; }
  /* 顶栏在窄屏变两行（品牌/返回 + 章节条），锚点落位要避开整条吸顶栏 */
  .docs-sec { scroll-margin-top: 112px; }
}
.docs-side__group { display: grid; gap: 2px; }
.docs-side__title {
  padding: 0 10px 6px;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  letter-spacing: 0.07em;
  color: var(--faint);
  text-transform: uppercase;
}
.docs-side__group a {
  padding: 6px 10px;
  border-radius: 8px;
  color: var(--muted);
  text-decoration: none;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 600;
  border-left: 2px solid transparent;
  transition: color 0.15s ease, background 0.15s ease, border-color 0.15s ease;
}
.docs-side__group a:hover { background: var(--mk-surface-2); color: var(--ink); }
.docs-side__group a:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.docs-side__group a.on {
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 8%, var(--surface));
  border-left-color: var(--blue);
}

/* ---------- 内容 ---------- */
.docs-main { min-width: 0; max-width: 780px; }
.docs-sec { margin-bottom: 56px; scroll-margin-top: 80px; }
.docs-sec h2 {
  margin: 0 0 14px;
  font-size: calc(22px * var(--mk-fs-scale));
  font-weight: 700;
  padding-bottom: 10px;
  border-bottom: 2px solid var(--line);
}
.docs-sec h3 {
  margin: 26px 0 12px;
  font-size: calc(15px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}
/* 正文与说明性段落基准 ≥14px（2026-12-03 多分辨率走查 P2-1：长文阅读此前 12–13.5px，
   手机上也是 12px）；标签类短字（表头 / 徽标 / 代码头）仍取 12px 下限。 */
.docs-lead { margin: 0 0 16px; font-size: calc(14px * var(--mk-fs-scale)); line-height: 1.8; color: var(--muted); }
.docs-main p { font-size: calc(14px * var(--mk-fs-scale)); line-height: 1.8; color: var(--muted); }
.docs-main code:not(.mono) {
  background: var(--mk-surface-2);
  padding: 1px 6px;
  border-radius: 4px; /* 圆角阶梯：内芯 */
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--blue-deep);
  font-family: var(--mk-mono);
}
.mono { font-family: var(--mk-mono); }
.docs-main a { color: var(--blue); text-decoration: none; padding: 4px 0; }
.docs-main a:hover { text-decoration: underline; }

/* 迷你卡网格 */
.mini-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
  margin: 16px 0;
}
.mini {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 16px; /* 圆角阶梯：卡片 */
  padding: 14px 16px;
  display: grid;
  gap: 5px;
  align-content: start;
}
.mini__k {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  letter-spacing: 0.04em;
}
.mini strong { font-size: calc(14px * var(--mk-fs-scale)); }
.mini p { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.7; }

/* 调用条 */
.callout {
  margin: 16px 0;
  padding: 12px 16px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--blue) 18%, transparent);
  color: var(--muted);
  font-size: calc(14px * var(--mk-fs-scale));
  line-height: 1.7;
}
.callout--warn {
  background: color-mix(in srgb, var(--amber) 8%, var(--surface));
  border-color: color-mix(in srgb, var(--amber) 30%, transparent);
  color: var(--amber-ink);
}

/* 链路图 */
.flow {
  display: flex;
  align-items: stretch;
  gap: 8px;
  margin: 18px 0;
  flex-wrap: wrap;
}
.flow__node {
  padding: 12px 16px;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--line);
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
  text-align: center;
  display: grid;
  align-content: center;
  gap: 3px;
}
.flow__node--hot { border-color: color-mix(in srgb, var(--blue) 45%, transparent); background: color-mix(in srgb, var(--blue) 8%, var(--surface)); color: var(--blue-deep); }
.flow__sub { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint); }
.flow__arrow { align-self: center; color: var(--faint); font-weight: 700; }

/* 代码块（恒深复刻件：与 V2LearningPage 代码面板同一口径，双主题同一套深底，
   不随主题换色——整块深底/描边/文字为登记保留的原型等价色，非设计令牌）。 */
.code {
  margin: 16px 0;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid #1c2a40;
  background: #101826;
}
.code__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 14px;
  border-bottom: 1px solid #1c2a40;
}
.code__head span { font-size: calc(12px * var(--mk-fs-scale)); color: #7d93b8; font-weight: 600; }
.code__head button {
  border: 1px solid #2a3c58;
  background: transparent;
  color: #9db8dc;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* 24 → 36：仓库可点元素硬线；原 24px 在触屏上几乎点不中 */
  min-height: 36px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: calc(12px * var(--mk-fs-scale));
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, transform 0.15s ease;
}
.code__head button:hover { border-color: #3f5a82; color: #cfe1f7; }
.code__head button:active { transform: scale(0.98); }
.code__head button:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.code pre {
  margin: 0;
  padding: 14px 16px;
  overflow-x: auto;
  font: calc(13px * var(--mk-fs-scale))/1.7 var(--mk-mono);
  color: #b8cbe4;
  white-space: pre;
}

/* 表格 */
.table {
  margin: 14px 0;
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
  background: var(--surface);
}
.table__row {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) 2fr;
  gap: 14px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line);
  font-size: calc(13.5px * var(--mk-fs-scale));
  align-items: baseline;
}
.table__row:last-child { border-bottom: none; }
.table__row--head {
  background: var(--canvas);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--faint);
  letter-spacing: 0.05em;
}
.table__row span:last-child { color: var(--muted); line-height: 1.6; }

/* 步骤 */
.steps { list-style: none; padding: 0; margin: 18px 0; display: grid; gap: 10px; }
.steps li {
  display: flex;
  gap: 12px;
  padding: 12px 14px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 12px;
}
.steps__no {
  width: 24px;
  height: 24px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--blue) 8%, var(--surface));
  color: var(--blue-deep);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  display: grid;
  place-content: center;
  flex-shrink: 0;
  font-family: var(--mk-mono);
}
.steps strong { font-size: calc(14.5px * var(--mk-fs-scale)); display: block; margin-bottom: 3px; }
.steps p { margin: 0; font-size: calc(14px * var(--mk-fs-scale)); }

/* API 列表 */
.api { display: grid; gap: 6px; margin: 12px 0; }
.api__row {
  display: grid;
  grid-template-columns: 46px minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 12px;
  align-items: center;
  padding: 9px 14px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 8px; /* 圆角阶梯：控件 */
  font-size: calc(13px * var(--mk-fs-scale));
}
.api__row code { font-size: calc(13px * var(--mk-fs-scale)); color: var(--ink); }
.api__row span:last-child { color: var(--muted); }
.api__m {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  padding: 2px 0;
  text-align: center;
  border-radius: 4px; /* 圆角阶梯：内芯 */
  letter-spacing: 0.04em;
}
.api__m--get { background: color-mix(in srgb, var(--green) 8%, var(--surface)); color: var(--green); }
.api__m--post { background: color-mix(in srgb, var(--blue) 8%, var(--surface)); color: var(--blue-deep); }
.api__m--patch { background: color-mix(in srgb, var(--amber) 8%, var(--surface)); color: var(--amber); }

/* 页脚 */
.docs-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-top: 20px;
  border-top: 1px solid var(--line);
  color: var(--faint);
  font-size: calc(12px * var(--mk-fs-scale));
}
.docs-foot a { color: var(--muted); text-decoration: none; padding: 5px 0; transition: color 0.15s ease; }
.docs-foot a:hover { color: var(--blue); }
.docs-foot a:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; border-radius: 4px; }

@media (max-width: 640px) {
  .table__row {
    grid-template-columns: 1fr;
    gap: 4px;
    padding: 10px 12px;
  }
  .table__row--head {
    display: none;
  }
  .api__row {
    grid-template-columns: 46px minmax(0, 1fr);
    gap: 6px 10px;
  }
  .api__row span:last-child {
    grid-column: 1 / -1;
  }
}

/* ===== 暗色模式 =====
   基础规则已全部令牌化（--surface/--line/--canvas/--ink/--muted/--faint 与 color-mix(--blue/--green/--amber) 派生），
   随 [data-theme=dark] 自动翻转，原逐条暗色字面量覆写整块退役。
   代码面板（.code）为「恒深」复刻件，双主题同一套深底，见上。 */
</style>

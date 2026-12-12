#!/usr/bin/env node
/**
 * 开放专题包 —— 资料三源 + 入口口令的端到端验收。
 *
 * 为什么单独一支脚本：`topic-pack-acceptance.mjs` 只跑「导入 fixture → 验课」，
 * 而运营真正会点的是三条资料入口（上传 / 本地目录 / MCP）和口令入口。
 * 那三条此前只有单测（甚至只有 mock），没有一条被真实跑通过——这正是
 * 「功能写着、没人验过」最容易出事的地方。本脚本按运营的操作顺序打同一批 HTTP 端点。
 *
 * 覆盖：
 *   1) 后台上传：multipart 真文件 → 解析闸门 → 落盘 → 面板元信息 → 公开入口
 *   2) 本地目录：白名单根 → 三态 diff（新增/零写入/更新/摘除）→ 越界拦截
 *   3) MCP 同步：真连 MCP server → 工具发现 → 调工具 → 按标题切分 → 12 份上限
 *   4) 入口口令：设口令 → 缺码/错码 403 → 对码 200 → 关入口/归档 404
 *
 * 用法：
 *   node --env-file=backend/.env backend/scripts/topic-pack-source-e2e.mjs
 *   node --env-file=backend/.env backend/scripts/topic-pack-source-e2e.mjs --only=upload,local
 *   node --env-file=backend/.env backend/scripts/topic-pack-source-e2e.mjs --only=mcp --mcp-url=https://mcp.deepwiki.com/mcp
 *
 * 环境变量：
 *   E2E_ADMIN_NAME / E2E_ADMIN_PASSWORD（或 INIT_ADMIN_NAME / INIT_ADMIN_PASSWORD）
 *   TOPIC_E2E_BASE_URL（默认 http://127.0.0.1:3001）
 *   TOPIC_PACK_ALLOWED_ROOTS —— 跑 local 源必须与服务端同一值，且服务端已按该值重启
 *   TOPIC_E2E_MCP_URL —— 跑 mcp 源时使用的 MCP server 地址（公网可达）
 *   TOPIC_E2E_MCP_TOOL —— 该 server 上一个返回 Markdown 文本的工具名
 *   TOPIC_E2E_MCP_PARAMS —— 工具入参 JSON（默认 {}）
 *
 * 注意：MCP 一节的本地地址会被平台 SSRF 策略拒绝（public-only，2026-12-06 本机通道下线），
 * 因此默认用公网 server；本机 fake-IP 代理解析需要把域名加进 SAFE_HTTP_TRUSTED_HOSTS。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = (process.env.TOPIC_E2E_BASE_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
const ORIGIN = 'http://localhost:5173';

const args = new Map();
for (const raw of process.argv.slice(2)) {
  const trimmed = raw.replace(/^--/, '');
  // 只用第一个 `=` 分割：`--mcp-params={"repoName":"a=b"}` 里的等号属于值。
  const eq = trimmed.indexOf('=');
  if (eq < 0) args.set(trimmed, '');
  else args.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
}
const ONLY = (args.get('only') || 'upload,local,mcp,code').split(',').map((s) => s.trim()).filter(Boolean);

let failures = 0;
let checks = 0;
function ok(cond, msg) {
  checks += 1;
  if (cond) {
    console.log(`  ✓ ${msg}`);
    return true;
  }
  failures += 1;
  console.error(`  ✗ ${msg}`);
  return false;
}

// ---------------------------------------------------------------- HTTP helpers
let adminCookie = '';

async function api(method, url, body, timeoutMs = 120_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        ...(adminCookie ? { Cookie: adminCookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function unwrap(res) {
  const payload = res.json || {};
  const data = payload.data !== undefined ? payload.data : payload;
  return data && typeof data === 'object' && data.data !== undefined ? data.data : data;
}

async function adminLogin() {
  const name = process.env.E2E_ADMIN_NAME || process.env.INIT_ADMIN_NAME;
  const password = process.env.E2E_ADMIN_PASSWORD || process.env.INIT_ADMIN_PASSWORD;
  if (!name || !password) throw new Error('缺少 E2E_ADMIN_NAME / E2E_ADMIN_PASSWORD（或 INIT_*）');
  const res = await fetch(`${BASE}/api/admin-auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ name, password, remember: true }),
  });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  if (!res.ok || !cookie) throw new Error(`管理员登录失败 http=${res.status}`);
  adminCookie = cookie;
}

/**
 * 造一个真实用户并登录（凭据在 HttpOnly Cookie 里）。
 * 公开入口挂的是用户态鉴权：管理员 cookie 不算，必须用真实用户身份验。
 */
async function createRealUser(tag) {
  const email = `${tag}-${Date.now().toString(36)}@e2e.local`;
  const password = 'E2ePass12345';
  const created = await api('POST', '/api/admin/users', { email, password, name: tag, role: 'user' });
  if (![200, 201].includes(created.status)) {
    throw new Error(`建用户失败 http=${created.status} ${JSON.stringify(created.json).slice(0, 200)}`);
  }
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ name: tag, email, password }),
  });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  if (res.status !== 200 || !cookie) throw new Error(`用户登录失败 http=${res.status}`);
  const json = await res.json().catch(() => null);
  return { cookie, email, userId: json?.data?.user?.id };
}

async function userApi(userCookie, method, url) {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { Accept: 'application/json', Origin: ORIGIN, Cookie: userCookie },
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

async function createPack(tag, extra = {}) {
  const slug = `${tag}-${Date.now().toString(36)}`;
  const res = await api('POST', '/api/admin/topic-packs', { slug, title: `${tag} 验证包`, status: 'draft', ...extra });
  const pack = unwrap(res);
  if (![200, 201].includes(res.status) || !pack?.id) {
    throw new Error(`建包失败 http=${res.status} ${JSON.stringify(res.json).slice(0, 200)}`);
  }
  return { packId: pack.id, slug };
}

async function openEntry(packId) {
  await api('PUT', `/api/admin/topic-packs/${packId}`, { status: 'active', entryEnabled: true });
}

const LONG_DOC_A = `# 客户问题处理 SOP

## 第一类：账号无法登录

先确认是不是密码过期，再查是否被风控锁定。若两者都不是，走人工核身流程，
不要直接重置密码——重置会掩盖账号被盗的真实原因。

## 第二类：数据看不到

先确认权限范围（是否只授权了部分门店），再确认数据同步时间（看板有 15 分钟延迟）。
两步都排除后才升级到技术支持。
`;

const LONG_DOC_B = `# 产品核心能力概览

## 工单流转

客户问题进入工单池后按优先级排队，P1 十五分钟内响应，P2 四小时内响应。
升级路径：一线客服 → 客户成功 → 技术支持 → 研发。

## 客户回访

健康客户每季度一次主动回访，风险客户每月一次。回访记录必须落到工单，否则不算完成。
`;

// ---------------------------------------------------------------- 1) 后台上传
async function runUpload() {
  console.log('\n[1/4] 后台上传（multipart 真文件）');
  const { packId, slug } = await createPack('e2e-upload', {
    audience: '新入职运营', scopeInclude: ['客户问题处理'], scopeExclude: ['销售话术'],
  });

  const fd = new FormData();
  fd.append('files', new Blob([LONG_DOC_A], { type: 'text/markdown' }), 'SOP-客户问题处理.md');
  fd.append('files', new Blob([LONG_DOC_B], { type: 'text/markdown' }), '产品文档-核心能力.md');
  const upRes = await fetch(`${BASE}/api/admin/topic-packs/${packId}/materials/upload`, {
    method: 'POST', headers: { Origin: ORIGIN, Cookie: adminCookie }, body: fd,
  });
  const upData = unwrap({ json: await upRes.json() });
  ok(upRes.status === 200, `上传 HTTP 200（${upRes.status}）`);
  ok(upData?.added?.length === 2, `新增 2 份（${upData?.added?.length}）`);
  ok(upData?.failed?.length === 0, `失败 0 份（${upData?.failed?.length}）`);

  const list = unwrap(await api('GET', `/api/admin/topic-packs/${packId}/materials`));
  ok(list?.items?.length === 2, `面板列出 2 份（${list?.items?.length}）`);
  for (const item of list?.items || []) {
    ok(item.charCount >= 100, `${item.displayName} 字符数 ${item.charCount}`);
    ok(item.headingCount >= 2, `${item.displayName} 章节数 ${item.headingCount}`);
    ok(item.sourceKind === 'upload', `${item.displayName} 来源 ${item.sourceKind}`);
  }

  // 落盘：专题归属目录下必须有实体文件（不是只在索引表里）
  const uploadRoot = path.resolve(process.env.MATERIAL_UPLOAD_DIR || 'backend/data/uploads/materials');
  const ownerDir = path.join(uploadRoot, `topic-${packId}`);
  ok(fs.existsSync(ownerDir), `专题归属目录存在`);
  ok(fs.existsSync(ownerDir) && fs.readdirSync(ownerDir).filter((f) => f.endsWith('.md')).length === 2,
    '目录下 2 个 md 实体文件');

  // 公开入口（真实用户身份）
  await openEntry(packId);
  const user = await createRealUser('topic_upload');
  const pub = unwrap(await userApi(user.cookie, 'GET', `/api/topic-packs/${slug}`));
  ok(!!pub?.title, `公开入口可读：${pub?.title}`);
  ok(pub?.materialCount === 2, `materialCount=2（${pub?.materialCount}）`);
  ok(!('accessCodeHash' in (pub || {})) && !('createdBy' in (pub || {})), '安全子集：不泄漏口令哈希/创建人');
  const chips = unwrap(await userApi(user.cookie, 'GET', `/api/topic-packs/${slug}/materials`));
  ok(chips?.materials?.length === 2, `资料 chips=2（${chips?.materials?.length}）`);
  ok((chips?.materials || []).every((m) => m.charCount >= 100), '每份 chip 都带真实字符数');
}

// ---------------------------------------------------------------- 2) 本地目录
async function runLocalDir() {
  console.log('\n[2/4] 本地目录挂载（三态 diff + 沙箱）');
  const rootsRaw = process.env.TOPIC_PACK_ALLOWED_ROOTS;
  if (!rootsRaw) {
    console.log('  · 跳过：未设置 TOPIC_PACK_ALLOWED_ROOTS（服务端也需同一值并重启）');
    return;
  }
  const rootAbs = path.resolve(rootsRaw.split(path.delimiter)[0]);
  const sub = `e2e-local-${Date.now().toString(36)}`;
  const dir = path.join(rootAbs, sub);
  fs.mkdirSync(dir, { recursive: true });
  const docA = path.join(dir, '岗位手册.md');
  const docB = path.join(dir, 'SOP-处理流程.md');
  fs.writeFileSync(docA, LONG_DOC_A, 'utf-8');
  fs.writeFileSync(docB, LONG_DOC_B, 'utf-8');

  const { packId } = await createPack('e2e-local');

  const r1 = unwrap(await api('POST', `/api/admin/topic-packs/${packId}/materials/sync-local`, { path: sub }));
  ok(r1?.added?.length === 2, `首次新增 2 份（${r1?.added?.length}）`);

  // 未变化 → 零写入（幂等）
  const r2 = unwrap(await api('POST', `/api/admin/topic-packs/${packId}/materials/sync-local`, { path: sub }));
  ok(r2?.added?.length === 0 && r2?.updated?.length === 0 && r2?.removed?.length === 0,
    `重扫零写入（+${r2?.added?.length}/~${r2?.updated?.length}/-${r2?.removed?.length}）`);

  // 改内容 → 更新 1 份
  fs.writeFileSync(docA, `${LONG_DOC_A}\n## 新增：季度回访\n\n健康客户每季度回访一次，风险客户每月一次。\n`, 'utf-8');
  const r3 = unwrap(await api('POST', `/api/admin/topic-packs/${packId}/materials/sync-local`, { path: sub }));
  ok(r3?.updated?.length === 1, `改内容更新 1 份（${r3?.updated?.length}）`);

  // 删源文件 → 摘除 1 份
  fs.unlinkSync(docB);
  const r4 = unwrap(await api('POST', `/api/admin/topic-packs/${packId}/materials/sync-local`, { path: sub }));
  ok(r4?.removed?.length === 1, `删文件摘除 1 份（${r4?.removed?.length}）`);
  const after = unwrap(await api('GET', `/api/admin/topic-packs/${packId}/materials`));
  ok(after?.items?.length === 1, `面板剩 1 份（${after?.items?.length}）`);
  ok(after?.items?.[0]?.sourceKind === 'local_dir', `来源标记 ${after?.items?.[0]?.sourceKind}`);

  // 越界：白名单外绝对路径 + 相对上跳，都必须拒
  const outside = path.resolve(rootAbs, '..', `e2e-outside-${Date.now().toString(36)}`);
  fs.mkdirSync(outside, { recursive: true });
  const esc1 = await api('POST', `/api/admin/topic-packs/${packId}/materials/sync-local`, { path: outside });
  ok([400, 403].includes(esc1.status), `白名单外绝对路径被拒（${esc1.status}）`);
  const rel = path.relative(rootAbs, outside).split(path.sep).join('/');
  const esc2 = await api('POST', `/api/admin/topic-packs/${packId}/materials/sync-local`, { path: rel });
  ok([400, 403].includes(esc2.status), `相对上跳被拒（${esc2.status}）`);
  fs.rmSync(outside, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- 3) MCP 同步
async function runMcp() {
  console.log('\n[3/4] MCP 知识库同步（真连 MCP server）');
  const mcpUrl = args.get('mcp-url') || process.env.TOPIC_E2E_MCP_URL;
  const mcpTool = args.get('mcp-tool') || process.env.TOPIC_E2E_MCP_TOOL;
  if (!mcpUrl || !mcpTool) {
    console.log('  · 跳过：需 TOPIC_E2E_MCP_URL + TOPIC_E2E_MCP_TOOL（公网可达的 MCP server 与工具名）');
    return;
  }
  const serverId = 'e2e-mcp-src';
  const cfg = unwrap(await api('GET', '/api/admin/mcp'));
  if (!(cfg?.tools || []).some((t) => t.id === serverId)) {
    const reg = await api('POST', '/api/admin/mcp/tools', {
      id: serverId, name: 'E2E MCP server', transport: 'mcp', endpoint: mcpUrl, enabled: true,
      description: '专题包三源验收用',
    });
    ok([200, 201].includes(reg.status), `注册 MCP server（${reg.status}）${JSON.stringify(reg.json).slice(0, 160)}`);
  } else {
    ok(true, 'MCP server 已注册');
  }

  const discover = await api('GET', `/api/admin/mcp/tools/${serverId}/mcp-tools`);
  ok(discover.status === 200, `tools/list（${discover.status}）`);
  const payload = unwrap(discover);
  const tools = Array.isArray(payload) ? payload : (payload?.tools || payload?.items || []);
  ok(tools.some((t) => t.name === mcpTool), `发现 ${mcpTool}（${tools.map((t) => t.name).join(',')}）`);

  const { packId } = await createPack('e2e-mcp');
  // 命令行优先（--mcp-params），其次环境变量。此前只认环境变量，传了 --mcp-params
  // 会被静默丢弃 → 实际以空参数调工具 → 服务器 isError，看起来像功能坏了。
  const rawParams = args.get('mcp-params') || process.env.TOPIC_E2E_MCP_PARAMS;
  let mcpParams = {};
  if (rawParams) {
    try {
      mcpParams = JSON.parse(rawParams);
    } catch {
      console.log(`  · --mcp-params 不是合法 JSON，已按空对象处理：${rawParams}`);
    }
  }
  const sync = await api('POST', `/api/admin/topic-packs/${packId}/materials/sync-mcp`, {
    toolId: `${serverId}:${mcpTool}`,
    params: mcpParams,
    titlePrefix: 'MCP 快照',
  }, 180_000);
  ok(sync.status === 200, `MCP 同步（${sync.status}）${JSON.stringify(sync.json).slice(0, 200)}`);
  const r = unwrap(sync);
  ok((r?.added?.length || 0) >= 1, `切出 ${r?.added?.length} 份（${(r?.added || []).slice(0, 3).join(' | ')}）`);

  const list = unwrap(await api('GET', `/api/admin/topic-packs/${packId}/materials`));
  ok((list?.items?.length || 0) >= 1, `面板 ${list?.items?.length} 份`);
  for (const item of list?.items || []) {
    ok(item.sourceKind === 'mcp', `${item.displayName} 来源 ${item.sourceKind}`);
    ok(item.sourceRef === `${serverId}:${mcpTool}`, `${item.displayName} sourceRef ${item.sourceRef}`);
  }
}

// ---------------------------------------------------------------- 4) 入口口令
async function runAccessCode() {
  console.log('\n[4/4] 入口口令与开放状态');
  const { packId, slug } = await createPack('e2e-code');
  const fd = new FormData();
  fd.append('files', new Blob([LONG_DOC_A], { type: 'text/markdown' }), '客户分级标准.md');
  await fetch(`${BASE}/api/admin/topic-packs/${packId}/materials/upload`, {
    method: 'POST', headers: { Origin: ORIGIN, Cookie: adminCookie }, body: fd,
  });

  const code = 'Topic2026';
  const setCode = await api('PUT', `/api/admin/topic-packs/${packId}/access-code`, { code });
  ok(setCode.status === 200, `设口令（${setCode.status}）`);
  await openEntry(packId);

  const user = await createRealUser('topic_code');
  ok((await userApi(user.cookie, 'GET', `/api/topic-packs/${slug}`)).status === 403, '缺码 403');
  ok((await userApi(user.cookie, 'GET', `/api/topic-packs/${slug}?code=wrong`)).status === 403, '错码 403');
  const good = await userApi(user.cookie, 'GET', `/api/topic-packs/${slug}?code=${encodeURIComponent(code)}`);
  ok(good.status === 200, `对码 200（${good.status}）`);
  ok((await userApi(user.cookie, 'GET', `/api/topic-packs/${slug}/materials`)).status === 403, 'chips 缺码 403');
  ok((await userApi(user.cookie, 'GET', `/api/topic-packs/${slug}/materials?code=${encodeURIComponent(code)}`)).status === 200,
    'chips 对码 200');

  const detail = unwrap(await api('GET', `/api/admin/topic-packs/${packId}`));
  ok(detail?.hasAccessCode === true, `后台只给 hasAccessCode=${detail?.hasAccessCode}`);
  ok(!('accessCodeHash' in (detail || {})), '后台不返回口令哈希');
  ok(!JSON.stringify(detail).includes(code), '后台不返回口令明文');

  await api('PUT', `/api/admin/topic-packs/${packId}`, { entryEnabled: false });
  ok((await userApi(user.cookie, 'GET', `/api/topic-packs/${slug}?code=${encodeURIComponent(code)}`)).status === 404,
    '关入口 404');
  await api('PUT', `/api/admin/topic-packs/${packId}`, { status: 'archived', entryEnabled: true });
  ok((await userApi(user.cookie, 'GET', `/api/topic-packs/${slug}?code=${encodeURIComponent(code)}`)).status === 404,
    '归档 404');
}

// ---------------------------------------------------------------- main
async function main() {
  console.log(`[topic-source-e2e] ${BASE} · 覆盖 ${ONLY.join(',')}`);
  await adminLogin();
  console.log('  管理员登录成功');
  try {
    if (ONLY.includes('upload')) await runUpload();
    if (ONLY.includes('local')) await runLocalDir();
    if (ONLY.includes('mcp')) await runMcp();
    if (ONLY.includes('code')) await runAccessCode();
  } catch (error) {
    failures += 1;
    console.error(`\n执行中断：${error instanceof Error ? error.message : String(error)}`);
  }
  console.log(`\n=== ${checks - failures}/${checks} 通过${failures ? `，${failures} 项失败` : ''} ===`);
  if (failures) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});

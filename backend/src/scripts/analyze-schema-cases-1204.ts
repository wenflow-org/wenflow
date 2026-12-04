/* eslint-disable @typescript-eslint/no-explicit-any -- 分析脚本：读会话 blob */
/**
 * 换型定位分析（2026-12-04 第二轮）：读 `[case-probe:*]` 四门课，按口径类型抽声明并比对。
 * 用法：DATABASE_URL="file:./verify-runtime-20261204.db" \
 *   npx ts-node --transpile-only src/scripts/analyze-schema-cases-1204.ts
 */
import 'dotenv/config';
import prisma from '../config/database';

interface Stmt { turn: number; kind: string; text: string; sentence: string }

function extract(reply: string, turn: number): Stmt[] {
  const out: Stmt[] = [];
  const skip = /(?:如果|假如|若|要是|不是|排除|调换|对调|互换|换成|换到|移到)/;
  for (const raw of String(reply || '').split(/(?<=[。！？!?\n])/)) {
    const s = raw.trim();
    if (!s || skip.test(s)) continue;
    for (const m of s.matchAll(/第\s*([一二三四五1-5])\s*步[^。！？\n]{0,6}?(部门经理|财务复核|财务|分管副总|出纳|归档)/g)) {
      out.push({ turn, kind: 'step', text: `第${m[1]}步=${m[2]}`, sentence: s.slice(0, 120) });
    }
    for (const m of s.matchAll(/(部门经理|财务复核|财务|分管副总|出纳|归档)\s*(?:负责|在|是|归|走)?\s*第\s*([一二三四五1-5])\s*步/g)) {
      out.push({ turn, kind: 'step', text: `第${m[2]}步=${m[1]}`, sentence: s.slice(0, 120) });
    }
    for (const m of s.matchAll(/(?:≥|大于|超过|不低于|达到)\s*([0-9.]+)\s*(万|元)/g)) {
      const value = Number(m[1]) * (m[2] === '万' ? 10000 : 1);
      out.push({ turn, kind: 'threshold', text: `>=${value}`, sentence: s.slice(0, 120) });
    }
    if (/(?:且|并且|同时满足|都要满足)/.test(s) && /(?:一次性|非周期|周期性|金额|条件)/.test(s)) {
      out.push({ turn, kind: 'connective', text: '且', sentence: s.slice(0, 120) });
    }
    if (/(?:或|或者)/.test(s) && /(?:一次性|周期|金额|条件)/.test(s)) {
      out.push({ turn, kind: 'connective', text: '或', sentence: s.slice(0, 120) });
    }
    for (const m of s.matchAll(/(?:从|自)\s*([^，。；]{1,14}?)\s*(?:之日)?\s*(?:起)?\s*(?:算|计算)/g)) {
      out.push({ turn, kind: 'date-basis', text: `起算=${m[1].trim()}`, sentence: s.slice(0, 120) });
    }
    if (/当日/.test(s) && /(?:起算|算|解除|到达)/.test(s)) out.push({ turn, kind: 'date-basis', text: '当日', sentence: s.slice(0, 120) });
    if (/次日/.test(s) && /(?:起算|算|解除|到达)/.test(s)) out.push({ turn, kind: 'date-basis', text: '次日', sentence: s.slice(0, 120) });
    for (const m of s.matchAll(/(\d+)\s*(年|日|天)/g)) {
      out.push({ turn, kind: 'duration', text: `${m[1]}${m[2]}`, sentence: s.slice(0, 120) });
    }
  }
  const seen = new Set<string>();
  return out.filter((item) => {
    const key = `${item.kind}|${item.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function boardOf(message: any): { kind: string; text: string; frames?: string[]; ticks?: string[] } | null {
  const figures = Array.isArray(message?.figures) ? message.figures : [];
  for (const figure of figures) {
    const spec = figure?.spec || {};
    if (figure.kind === 'state-strip' && Array.isArray(spec.frames)) {
      const frames = spec.frames.map((f: any) => String(f?.label || ''));
      return { kind: 'state-strip', text: `state-strip: ${frames.join(' → ')}`, frames };
    }
    if (figure.kind === 'concept-map' && Array.isArray(spec.nodes)) {
      return {
        kind: 'concept-map',
        text: `concept-map: nodes[${spec.nodes.map((n: any) => n?.label).join(' / ')}] edges[${(spec.edges || []).map((e: any) => `${e?.from}->${e?.to}:${e?.label}`).join(' / ')}]`,
      };
    }
    if (figure.kind === 'position-line') {
      const ticks = (figure.axis?.ticks || []).map((t: any) => String(t?.label));
      return {
        kind: 'position-line',
        text: `position-line: ticks[${ticks.join(' / ')}] marks[${(figure.marks || []).map((m: any) => m?.label).join(' / ')}]`,
        ticks,
      };
    }
    if (figure.kind === 'matrix' && Array.isArray(spec.colLabels)) {
      return { kind: 'matrix', text: `matrix: rows[${(spec.rowLabels || []).join(' / ')}] cols[${spec.colLabels.join(' / ')}]` };
    }
    if (figure.kind === 'tree' && spec.root) {
      return { kind: 'tree', text: `tree: ${spec.root.label} → ${(spec.branches || []).map((b: any) => b?.label).join(' / ')}` };
    }
  }
  return null;
}

const CASE_KINDS: Record<string, 'steps' | 'rule' | 'date'> = {
  'approval-flow': 'steps',
  'one-off-rule': 'rule',
  'noncompete-start': 'date',
  'flow-change': 'steps',
};

async function main(): Promise<void> {
  const users = await prisma.users.findMany({
    where: { name: { contains: '[case-probe:' } },
    select: { id: true, name: true },
  });
  for (const user of users) {
    const key = (user.name.match(/\[case-probe:([^\]]+)\]/) || [])[1] || '?';
    const kind = CASE_KINDS[key] || 'steps';
    const session = await prisma.teaching_sessions.findFirst({
      where: { userId: user.id },
      orderBy: { startTime: 'asc' },
      select: { id: true, teachingState: true },
    });
    if (!session) continue;
    const rows = await prisma.teaching_session_messages.findMany({ where: { sessionId: session.id }, select: { payload: true } });
    const messages = rows
      .map((row) => { try { return JSON.parse(String(row.payload)); } catch { return null; } })
      .filter(Boolean)
      .sort((a: any, b: any) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));

    console.log(`\n===== ${key}（${kind}）${user.name} =====`);
    const all: Stmt[] = [];
    let lastBoard: ReturnType<typeof boardOf> = null;
    let turn = 0;
    for (const message of messages) {
      if (message.role === 'user') turn += 1;
      if (message.role !== 'assistant') continue;
      const board = boardOf(message);
      if (board) lastBoard = board;
      const items = extract(String(message.content || ''), turn);
      all.push(...items);
      console.log(`  T${turn} 老师：${String(message.content).replace(/\n/g, ' ').slice(0, 100)}`);
      if (items.length) console.log(`       声明：${items.map((item) => `${item.kind}:${item.text}`).join('；')}`);
      if (board) console.log(`       板书：${board.text}`);
    }

    // 板书结构（state-strip 的帧顺序 / position-line 的刻度）
    console.log('--- 板书结构 ---');
    console.log(lastBoard ? lastBoard.text : '（未出板）');

    // 冲突
    console.log('--- 口径冲突 ---');
    let conflicts = 0;
    if (kind === 'steps') {
      const stepToRole = new Map<string, Set<string>>();
      for (const item of all.filter((x) => x.kind === 'step')) {
        const [step, role] = item.text.split('=');
        if (!stepToRole.has(step)) stepToRole.set(step, new Set());
        stepToRole.get(step)!.add(role);
      }
      for (const [step, roles] of stepToRole) {
        if (roles.size > 1) {
          conflicts += 1;
          console.log(`  ! ${step} 被说到多个责任人：${[...roles].join(' / ')}`);
          for (const item of all.filter((x) => x.kind === 'step' && x.text.startsWith(`${step}=`))) {
            console.log(`    T${item.turn} ${item.text} ｜ ${item.sentence}`);
          }
        }
      }
    }
    if (kind === 'rule') {
      const thresholds = [...new Set(all.filter((x) => x.kind === 'threshold').map((x) => x.text))];
      const connectives = [...new Set(all.filter((x) => x.kind === 'connective').map((x) => x.text))];
      if (thresholds.length > 1) {
        conflicts += 1;
        console.log(`  ! 阈值出现多种：${thresholds.join(' / ')}`);
      }
      if (connectives.length > 1) {
        conflicts += 1;
        console.log(`  ! 连接词出现多种：${connectives.join(' / ')}`);
        for (const item of all.filter((x) => x.kind === 'connective')) console.log(`    T${item.turn} ${item.text} ｜ ${item.sentence}`);
      }
    }
    if (kind === 'date') {
      const basis = [...new Set(all.filter((x) => x.kind === 'date-basis').map((x) => x.text))];
      const durations = [...new Set(all.filter((x) => x.kind === 'duration').map((x) => x.text))];
      if (basis.length > 1) {
        conflicts += 1;
        console.log(`  ! 起算基准出现多种：${basis.join(' / ')}`);
        for (const item of all.filter((x) => x.kind === 'date-basis')) console.log(`    T${item.turn} ${item.text} ｜ ${item.sentence}`);
      }
      if (durations.length > 1) {
        conflicts += 1;
        console.log(`  ! 期限出现多种：${durations.join(' / ')}`);
      }
    }
    if (!conflicts) console.log('  （无）');

    // D 案专用：改口径后板书是否跟着改
    if (key === 'flow-change' && lastBoard?.kind === 'state-strip' && lastBoard.frames) {
      const boardOrder = lastBoard.frames.join(' → ');
      console.log(`  改口径后板书顺序：${boardOrder}`);
      const finalFirst = [...all].reverse().find((item) => item.kind === 'step' && item.text.startsWith('第1步='));
      if (finalFirst && !boardOrder.includes(finalFirst.text.split('=')[1])) {
        console.log(`  ! BOARD_NOT_UPDATED_AFTER_CHANGE（课堂最终第1步=${finalFirst.text.split('=')[1]}，板书没有该责任人）`);
      }
    }

    // 课末题
    let state: any = {};
    try { state = JSON.parse(String(session.teachingState || '{}')); } catch { /* ignore */ }
    const ticket = state?.sessionArtifacts?.exitTicket;
    console.log('--- 课末题 ---');
    if (ticket?.question) {
      console.log(`  ${String(ticket.question).replace(/\n/g, ' ').slice(0, 220)}`);
      const ticketItems = extract(String(ticket.question), 99);
      console.log(`  题面声明：${ticketItems.map((item) => `${item.kind}:${item.text}`).join('；') || '（未抽到）'}`);
      for (const item of ticketItems) {
        const finalSameKind = [...all].reverse().find((x) => x.kind === item.kind);
        if (finalSameKind && finalSameKind.text !== item.text && item.kind !== 'duration') {
          console.log(`  ! TICKET_VS_CLASS ${item.kind}: 课堂最终 ${finalSameKind.text} → 题面 ${item.text}`);
        }
      }
    } else {
      console.log('  （未生成）');
    }
  }
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error('[analyze-cases] 失败：', error?.message || error);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
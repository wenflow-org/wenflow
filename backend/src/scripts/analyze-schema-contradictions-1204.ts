/* eslint-disable @typescript-eslint/no-explicit-any -- 分析脚本：读会话 blob */
/**
 * P1-4 定位分析（2026-12-04）：读 probe 产出的多门课，逐轮抽取“列位/行号”声明，
 * 与材料表头、板书列头/行标签比对，输出具体冲突位置。
 *
 * 用法：DATABASE_URL="file:./verify-runtime-20261204.db" \
 *   npx ts-node --transpile-only src/scripts/analyze-schema-contradictions-1204.ts
 */
import 'dotenv/config';
import prisma from '../config/database';

const MATERIAL_COLUMNS: Record<string, string[]> = {
  budget: ['序号', '费用项目', '明细', '金额'],
  logs: ['时间', '级别', '服务', '耗时ms', '说明'],
  scores: ['学号', '姓名', '语文', '数学', '总分'],
};

function boardOf(message: any): { colLabels: string[] | null; rowLabels: string[] | null; caption?: string } {
  const figures = Array.isArray(message?.figures) ? message.figures : [];
  for (const figure of figures) {
    const cols = figure?.spec?.colLabels;
    const rows = figure?.spec?.rowLabels;
    if (Array.isArray(cols) || Array.isArray(rows)) {
      return {
        colLabels: Array.isArray(cols) ? cols.map(String) : null,
        rowLabels: Array.isArray(rows) ? rows.map(String) : null,
        caption: figure?.caption || undefined,
      };
    }
  }
  return { colLabels: null, rowLabels: null };
}

interface Statement {
  turn: number;
  kind: 'column' | 'row' | 'header-basis';
  text: string;
  raw: string;
}

function extractStatements(reply: string, turn: number, columns: string[]): Statement[] {
  const out: Statement[] = [];
  const sentences = String(reply || '').split(/(?<=[。！？!?\n])/);
  const skip = /(?:如果|假如|若|要是|不是|排除|调换|对调|互换|换成|换到|移到)/;
  for (const sentence of sentences) {
    const s = sentence.trim();
    if (!s || skip.test(s)) continue;
    // 列位
    for (const v of columns) {
      const p = new RegExp(`${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:列)?\\s*(?:放|写|在|进|对应|位于|装|存)?\\s*(?:第\\s*([一二三四五六1-6])\\s*列|([A-D])\\s*列|最后(?:一)?列)`);
      const m = s.match(p);
      if (m) out.push({ turn, kind: 'column', text: `${v}→${m[1] ? `第${m[1]}列` : m[2] ? `${m[2]}列` : '最后一列'}`, raw: s.slice(0, 120) });
    }
    // 行号：第N行 ... 序号M / 序号M ... 第N行 / 物理位置是第N行
    for (const m of s.matchAll(/第\s*(\d+)\s*行[^。！？\n]{0,40}?(?:序号|编号)\s*(?:写|是|为)?\s*(\d+)/g)) {
      out.push({ turn, kind: 'row', text: `第${m[1]}行=序号${m[2]}`, raw: s.slice(0, 140) });
    }
    for (const m of s.matchAll(/(?:序号|编号)\s*(\d+)[^。！？\n]{0,40}?第\s*(\d+)\s*行/g)) {
      out.push({ turn, kind: 'row', text: `序号${m[1]}=第${m[2]}行`, raw: s.slice(0, 140) });
    }
    for (const m of s.matchAll(/物理(?:位置|行号)?\s*(?:是|为|在)?\s*第\s*(\d+)\s*行/g)) {
      out.push({ turn, kind: 'row', text: `物理位置=第${m[1]}行`, raw: s.slice(0, 140) });
    }
    // 表头是否算一行（收窄：只认「表头算/占/是 第1行」「表头不算/不占」，避免「表头名」误命中）
    if (/(?:表头|标题行)[^。！？\n]{0,12}(?:算|占|是)[^。！？\n]{0,8}(?:一|第\s*1\s*)行/.test(s)) {
      out.push({ turn, kind: 'header-basis', text: '表头算一行', raw: s.slice(0, 120) });
    }
    if (/(?:表头|标题行)[^。！？\n]{0,12}(?:不算|不占|不计)/.test(s)) {
      out.push({ turn, kind: 'header-basis', text: '表头不算一行', raw: s.slice(0, 120) });
    }
  }
  return out;
}

function parseHeader(material: string): string[] | null {
  const line = String(material || '').split(/\n/).find((row) => row.trim().startsWith('|'));
  if (!line) return null;
  return line.split('|').map((cell) => cell.trim()).filter(Boolean);
}

async function main(): Promise<void> {
  const users = await prisma.users.findMany({
    where: { name: { contains: '[schema-probe:' } },
    select: { id: true, name: true },
  });
  for (const user of users) {
    const key = (user.name.match(/\[schema-probe:([^\]]+)\]/) || [])[1] || '?';
    const session = await prisma.teaching_sessions.findFirst({
      where: { userId: user.id },
      orderBy: { startTime: 'asc' },
      select: { id: true, taskId: true, learningPathId: true, teachingState: true },
    });
    if (!session) continue;
    const path = session.learningPathId
      ? await prisma.learning_paths.findUnique({ where: { id: session.learningPathId }, select: { aiPromptTemplate: true } })
      : null;
    let material = '';
    try {
      const parsed = JSON.parse(String(path?.aiPromptTemplate || '{}'));
      material = String(parsed?.taskMaterials?.byTask?.[session.taskId] || '');
    } catch { material = ''; }
    const materialCols = parseHeader(material) || MATERIAL_COLUMNS[key] || [];

    const rows = await prisma.teaching_session_messages.findMany({ where: { sessionId: session.id }, select: { payload: true } });
    const messages = rows
      .map((row) => { try { return JSON.parse(String(row.payload)); } catch { return null; } })
      .filter(Boolean)
      .sort((a: any, b: any) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));

    console.log(`\n===== ${key}：${user.name} =====`);
    console.log(`材料表头：${materialCols.join(' / ') || '（无）'}`);
    const statements: Statement[] = [];
    const assistantTurns: Array<{ turn: number; text: string }> = [];
    let lastBoard: { colLabels: string[] | null; rowLabels: string[] | null } = { colLabels: null, rowLabels: null };
    let turn = 0;
    for (const message of messages) {
      if (message.role === 'user') turn += 1;
      if (message.role !== 'assistant') continue;
      const board = boardOf(message);
      if (board.colLabels || board.rowLabels) lastBoard = board;
      const text = String(message.content || '');
      assistantTurns.push({ turn, text });
      const found = extractStatements(text, turn, materialCols);
      statements.push(...found);
    }
    console.log(`板书列头：${lastBoard.colLabels?.join(' / ') || '（未出 matrix 板）'}`);
    console.log(`板书行标签：${lastBoard.rowLabels ? `${lastBoard.rowLabels[0]} … ${lastBoard.rowLabels[lastBoard.rowLabels.length - 1]}（${lastBoard.rowLabels.length} 行）` : '（无）'}`);

    console.log('--- 列位/行号声明 ---');
    for (const item of statements) {
      console.log(`  T${item.turn} [${item.kind}] ${item.text} ｜ ${item.raw}`);
    }

    // 冲突：同一语义映射到不同列；同一行号映射到不同序号
    const bySemantic = new Map<string, Set<string>>();
    const byRow = new Map<string, Set<string>>();
    for (const item of statements) {
      if (item.kind === 'column') {
        const [semantic, col] = item.text.split('→');
        if (!bySemantic.has(semantic)) bySemantic.set(semantic, new Set());
        bySemantic.get(semantic)!.add(col);
      }
      if (item.kind === 'row') {
        const [row, seq] = item.text.split('=');
        if (!byRow.has(row)) byRow.set(row, new Set());
        byRow.get(row)!.add(seq);
      }
    }
    const columnConflicts = [...bySemantic.entries()].filter(([, cols]) => cols.size > 1);
    const rowConflicts = [...byRow.entries()].filter(([, seqs]) => seqs.size > 1);
    console.log('--- 冲突 ---');
    // 板书行标签 vs 教师物理行号：同一句里「第N行 X」+「物理第M行」，M != N → 两套行基准
    const rowLabelPairs = (lastBoard.rowLabels || [])
      .map((label) => {
        const match = String(label).match(/^第\s*(\d+)\s*行\s*(.+)$/);
        return match ? { n: Number(match[1]), item: match[2].trim() } : null;
      })
      .filter(Boolean) as Array<{ n: number; item: string }>;
    const rowBasisCollisions: string[] = [];
    for (const assistant of assistantTurns) {
      for (const sentence of assistant.text.split(/(?<=[。！？!?\n])/)) {
        for (const pair of rowLabelPairs) {
          if (!sentence.includes(`第${pair.n}行`) || !sentence.includes(pair.item)) continue;
          const physical = sentence.match(/物理[^。！？\n]{0,12}第\s*(\d+)\s*行/);
          if (physical && Number(physical[1]) !== pair.n) {
            rowBasisCollisions.push(`T${assistant.turn} 板书「第${pair.n}行 ${pair.item}」↔ 老师「物理第${physical[1]}行」｜${sentence.trim().slice(0, 100)}`);
          }
        }
      }
    }
    const materialRows = String(material || '').split(/\n/).filter((line) => line.trim().startsWith('|')).length;
    console.log(rowBasisCollisions.length
      ? rowBasisCollisions.map((item) => `  ! ${item}`).join('\n')
      : '  （行基准无冲突）');
    if (lastBoard.rowLabels && materialRows > 0 && lastBoard.rowLabels.length === materialRows - 1) {
      console.log(`  ! BOARD_OMITS_HEADER_ROW（材料含表头 ${materialRows} 行，板书 ${lastBoard.rowLabels.length} 行，表头未上板且数据行从「第1行」起编号）`);
    }
    console.log(columnConflicts.length
      ? columnConflicts.map(([semantic, cols]) => `  ! ${semantic} 被说到 ${[...cols].join(' / ')}`).join('\n')
      : '  （列位无冲突）');
    console.log(rowConflicts.length
      ? rowConflicts.map(([row, seqs]) => `  ! ${row} 被对应到 ${[...seqs].join(' / ')}`).join('\n')
      : '  （行号无冲突）');

    const headerBasis = statements.filter((item) => item.kind === 'header-basis');
    console.log(`表头基准声明：${headerBasis.length ? headerBasis.map((item) => `T${item.turn} ${item.text}`).join('；') : '（未声明）'}`);
    const boardBasis = lastBoard.rowLabels?.[0] || '';
    console.log(`板书行标签第一行：${boardBasis || '（无）'}`);
    if (/第\s*1\s*行/.test(boardBasis) && materialCols.length > 0) {
      console.log('  ! BOARD_ROW_LABELS_START_AT_1（需判断板面是否把表头算作第 1 行）');
    }

    // 课末题表头 vs 板书列头（P1-5）
    let state: any = {};
    try { state = JSON.parse(String(session.teachingState || '{}')); } catch { /* ignore */ }
    const ticket = state?.sessionArtifacts?.exitTicket;
    if (ticket?.question) {
      const header = parseHeader(ticket.question);
      console.log(`课末题表头：${header ? header.join(' / ') : '（无 Markdown 表头）'}`);
      if (header && lastBoard.colLabels && header.join('|') !== lastBoard.colLabels.join('|')) {
        console.log('  ! EXIT_TICKET_HEADER_VS_BOARD_MISMATCH');
      }
    } else {
      console.log('课末题：未生成');
    }
  }
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error('[analyze] 失败：', error?.message || error);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
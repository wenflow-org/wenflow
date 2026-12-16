/**
 * 结构与重叠图型：留白槽位、闭环（cycle）、辐射树（tree）、双圆交集（venn）。
 */
import type { RenderedFigure } from './shared'
import { T, est, tint, shadowId, shadowDef, wrap, rect, text, titleBlock, arrow, wrapLines, balancedWrap } from './shared'

/* ---------------- 十、留白槽位（课内用：答案位置画成待填） ---------------- */

/**
 * 槽位判据：`?` / `？` / 空白 + mask:true 都算「这里留给学生」。
 * 2026-10-20 用户点名的失败模式：图上标着「不写结论（课内用）」，格子里却把答案全填好了——
 * 图把思考步骤替学生做完了。槽位由渲染器统一画成虚线待填，模型只负责标出「哪格该空」。
 */
function isSlot(value: unknown, mask?: boolean): boolean {
  if (mask === true) return true;
  if (value === undefined || value === null) return false;
  const s = String(value).trim();
  return s === '?' || s === '？' || s === '…' || s === '待定';
}

function slotRect(x: number, y: number, w: number, h: number): string[] {
  return [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="${T.surface}" stroke="${T.lineStrong}" stroke-width="1.1" stroke-dasharray="4 4"/>`,
    text(x + w / 2, y + h / 2 + 4, '待你回答', 't-tiny', 'middle', `fill="${T.faint}"`),
  ];
}

/* ---------------- 十一、闭环（阶段回流：读成「回到起点」） ---------------- */

/**
 * cycle：节点摆在一个环上，箭头首尾相接。
 * 与 ladder 的区别：ladder 说「先到哪、再到哪」（终点明确），cycle 说「走完要回到起点」（闭环）。
 * 用于 PBL 四部件、行动研究、迭代流程这类「每一轮都回到同一个问题」的结构。
 */
type CycleNode = { label?: unknown; sub?: unknown; tone?: string; mask?: boolean };

export type CycleSpec = { title?: string; center?: string; nodes?: CycleNode[]; note?: string };

export function renderCycle({ title, center, nodes = [], note }: CycleSpec): RenderedFigure {
  const n = Math.max(3, nodes.length);
  const pillW = Math.max(132, ...nodes.map((x) => est(x.label, T.fontKey) + 34), ...nodes.map((x) => est(x.sub, T.fontMicro) + 28));
  const pillH = 56;
  const R = Math.max(128, Math.ceil((pillW + 30) / (2 * Math.sin(Math.PI / n))));
  const pad = 24;
  const titleH = title ? T.fontTitle + 20 : 0;
  const W = Math.ceil(pillW + R * 2 + pad * 2);
  const cx = W / 2;
  const cy = titleH + pad + R + pillH / 2 + 6;
  const noteLines = note ? wrapLines(note, W - pad * 2, T.fontSmall) : [];
  const h = Math.ceil(cy + R + pillH / 2 + pad + (noteLines.length ? noteLines.length * 18 + 14 : 0));

  const pts = nodes.map((node, i: number) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / nodes.length;
    return { node, x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) };
  });

  /** 从 pill 中心朝目标方向射出时的椭圆边界点（把箭头停在卡片边上，而不是压住文字） */
  const edge = (from: { x: number; y: number }, to: { x: number; y: number }, rx: number, ry: number) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const k = 1 / Math.hypot(ux / rx, uy / ry);
    return { x: from.x + ux * k, y: from.y + uy * k };
  };

  const parts: string[] = [...titleBlock(title, pad)];
  const sid = shadowId();
  parts.push(shadowDef(sid));

  // 先画箭头（压在卡片下面）
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const s = edge(a, b, pillW / 2 + 5, pillH / 2 + 5);
    const e = edge(b, a, pillW / 2 + 9, pillH / 2 + 9);
    const mx = (s.x + e.x) / 2;
    const my = (s.y + e.y) / 2;
    // 控制点沿「外法线」推出去一点：箭头向外拱，环的形状才看得出来
    const ox = mx - cx;
    const oy = my - cy;
    const ol = Math.hypot(ox, oy) || 1;
    parts.push(
      arrow(s.x, s.y, e.x, e.y, {
        color: T.accent,
        sw: 1.5,
        curve: { cx: mx + (ox / ol) * 26, cy: my + (oy / ol) * 26 },
      }),
    );
  }

  for (const p of pts) {
    const tone = p.node.tone === 'warn' ? T.warn : p.node.tone === 'ok' ? T.ok : T.accent;
    const x = p.x - pillW / 2;
    const y = p.y - pillH / 2;
    parts.push(rect(x, y, pillW, pillH, { r: 11, fill: T.surface, stroke: tone, sw: T.strokeStrong, filter: sid }));
    if (isSlot(p.node.label, p.node.mask)) {
      parts.push(...slotRect(x + 14, y + 12, pillW - 28, pillH - 24));
      continue;
    }
    parts.push(text(p.x, p.y + 2, p.node.label, 't-key', 'middle', `fill="${tone}"`));
    if (p.node.sub) {
      // 副行也遵守留白：模型常把 "?" 放在 sub 上（主标签已经写了部件名）
      const subSlot = isSlot(p.node.sub, false);
      parts.push(text(p.x, p.y + 19, subSlot ? '待你回答' : p.node.sub, 't-tiny', 'middle', subSlot ? `fill="${T.faint}"` : ''));
    }
  }

  if (center) {
    // 中心文字只能占用左右两张卡之间的空隙：按那个宽度折行，否则会压到卡片上
    const centerW = Math.max(70, 2 * (R - pillW / 2) - 26);
    const lines = wrapLines(center, centerW, T.fontSmall);
    lines.forEach((ln: string, i: number) =>
      parts.push(text(cx, cy + 4 + (i - (lines.length - 1) / 2) * 17, ln, 't-small', 'middle')),
    );
  }

  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(pad, h - 8 - (noteLines.length - 1 - i) * 18, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}

/* ---------------- 十二、辐射树（一个上位概念长出一层下位） ---------------- */

/**
 * tree：根节点在中心，分支向外辐射，分支下挂要点。
 * 与 bins 的区别：bins 是「把东西放进已有的箱子」（容器隐喻），tree 是「一个总概念长出哪些子概念」（派生隐喻）。
 * 用于五大领域、词根词缀、分类体系这类「先有根、再有枝」的内容。
 */
type TreeNode = { label?: unknown; sub?: unknown; tone?: string; mask?: boolean; items?: string[] };

export type TreeSpec = { title?: string; root?: TreeNode; branches?: TreeNode[]; note?: string };

export function renderTree({ title, root, branches = [], note }: TreeSpec): RenderedFigure {
  const itemsMax = 2;
  const branchW = Math.max(
    148,
    ...branches.map((b) => est(b.label, T.fontKey) + 32),
    ...branches.map((b) => Math.max(0, ...(b.items || []).slice(0, itemsMax).map((it: string) => est(it, T.fontMicro))) + 24),
  );
  const branchH = 44;
  const rootW = Math.max(140, est(root?.label, T.fontKey) + 34);
  const rootH = 54;
  const n = Math.max(2, branches.length);
  // 半径必须同时让开根源框与分支框的一半再加间隙：旧公式只按分支宽算，
  // 两个分支时会和根源框相撞（rootW=140/branchW=186 时压 13px，2026-10-23 外审实拍）。
  const R = Math.max(150, Math.ceil(rootW / 2 + branchW / 2 + 26));
  const pad = 26;
  const titleH = title ? T.fontTitle + 20 : 0;
  const itemLineH = 15;
  const branchBlockH = branchH + itemsMax * itemLineH + 6;

  const W = Math.ceil(branchW + R * 2 + pad * 2);
  const cx = W / 2;
  const cy = titleH + pad + R + branchBlockH / 2;
  const noteLines = note ? wrapLines(note, W - pad * 2, T.fontSmall) : [];
  const h = Math.ceil(cy + R + branchBlockH / 2 + pad + (noteLines.length ? noteLines.length * 18 + 14 : 0) + 8);

  const parts: string[] = [...titleBlock(title, pad)];
  const sid = shadowId();
  parts.push(shadowDef(sid));

  const pts = branches.map((b, i: number) => {
    // 单数/两个分支时从左右张开，其余均匀铺满一圈
    const a = n === 2 ? (i === 0 ? Math.PI : 0) : -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return { b, x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) };
  });

  for (const p of pts) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const kRoot = 1 / Math.hypot(ux / (rootW / 2 + 4), uy / (rootH / 2 + 4));
    const kBranch = 1 / Math.hypot(ux / (branchW / 2 + 6), uy / (branchH / 2 + 6));
    parts.push(
      arrow(cx + ux * kRoot, cy + uy * kRoot, p.x - ux * kBranch, p.y - uy * kBranch, {
        color: T.lineStrong,
        sw: 1.3,
      }),
    );
  }

  // 根
  parts.push(rect(cx - rootW / 2, cy - rootH / 2, rootW, rootH, { r: 12, fill: T.accentSoft, stroke: T.accent, sw: T.strokeStrong, filter: sid }));
  parts.push(text(cx, cy + 2, root?.label || '', 't-key', 'middle', `fill="${T.accentInk}"`));
  if (root?.sub) parts.push(text(cx, cy + 19, root.sub, 't-tiny', 'middle'));

  for (const p of pts) {
    const x = p.x - branchW / 2;
    const y = p.y - branchBlockH / 2;
    const tone = p.b.tone === 'warn' ? T.warn : p.b.tone === 'ok' ? T.ok : T.accent;
    parts.push(rect(x, y, branchW, branchH, { r: 10, fill: T.surface, stroke: tone, sw: 1.35 }));
    if (isSlot(p.b.label, p.b.mask)) {
      parts.push(...slotRect(x + 8, y + 8, branchW - 16, branchH - 16));
    } else {
      parts.push(text(p.x, y + 20, p.b.label, 't-key', 'middle', `fill="${tone}"`));
      if (p.b.sub) parts.push(text(p.x, y + 36, isSlot(p.b.sub, false) ? '待你回答' : p.b.sub, 't-tiny', 'middle'));
    }
    (p.b.items || []).slice(0, itemsMax).forEach((it: string, i: number) => {
      const iy = y + branchH + 12 + i * itemLineH;
      if (isSlot(it, false)) {
        parts.push(`<rect x="${x + 10}" y="${iy - 11}" width="${branchW - 20}" height="15" rx="4" fill="${T.surface}" stroke="${T.lineStrong}" stroke-width="1" stroke-dasharray="3 3"/>`);
        parts.push(text(x + branchW / 2, iy, '待你回答', 't-tiny', 'middle', `fill="${T.faint}"`));
      } else {
        parts.push(`<circle cx="${x + 12}" cy="${iy - 4}" r="2" fill="${tone}" opacity=".7"/>`);
        parts.push(text(x + 19, iy, it, 't-tiny', 'start'));
      }
    });
  }

  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(pad, h - 8 - (noteLines.length - 1 - i) * 18, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}

/* ---------------- 十三、双圆交集（易混/重叠的两个概念） ---------------- */

/**
 * venn：两个相交的圆，三个区域各写一组例子。
 * 与 compare 的区别：compare 是「左右两栏对照」（互斥），venn 是「哪部分重叠、哪部分各自独有」。
 * 用于易混概念（社会 vs 健康、艺术 vs 语言）、同一动作词落在两个领域这类「边界」问题。
 */
type VennGroup = { head?: string; items?: string[] };

export type VennSpec = { title?: string; left?: VennGroup; right?: VennGroup; overlap?: VennGroup; note?: string };

export function renderVenn({ title, left, right, overlap, note }: VennSpec): RenderedFigure {
  const r = 130;
  // 圆心距 0.52r：透镜区约 0.96r 宽、两侧独有区约 1.04r，三块宽度接近，长标签也不打架
  const d = Math.round(r * 0.52);
  const pad = 26;
  const titleH = title ? T.fontTitle + 20 : 0;
  const W = Math.ceil(2 * (d + r) + pad * 2);
  const cx = W / 2;
  const cy = titleH + pad + r + 12;
  const noteLines = note ? wrapLines(note, W - pad * 2, T.fontSmall) : [];
  const h = Math.ceil(cy + r + pad + 16 + (noteLines.length ? noteLines.length * 18 + 16 : 0));

  const lx = cx - d;
  const rx = cx + d;
  const parts: string[] = [...titleBlock(title, pad)];

  parts.push(`<circle cx="${lx}" cy="${cy}" r="${r}" fill="${tint(T.accent, 0.07)}" stroke="${T.accent}" stroke-width="1.4"/>`);
  parts.push(`<circle cx="${rx}" cy="${cy}" r="${r}" fill="${tint(T.ok, 0.07)}" stroke="${T.ok}" stroke-width="1.4"/>`);

  /**
   * 两侧文字块：只占「独有区」（宽约 1.24r），并且**整体垂直居中**。
   * 2026-10-20 实跑教训：把块从 cy-r*0.46 往下排 4 条，长条目一折行就压进透镜区，
   * 跟交集文字叠在一起——所以先算高度再居中，条目上限 3 条、每条至多 2 行。
   */
  const sideMaxW = Math.round(r * 0.8);
  const blockLines = (items: string[]) =>
    items.slice(0, 3).map((it) => balancedWrap(it, sideMaxW, T.fontMicro).slice(0, 2));
  const block = (x: number, head: string | undefined, items: string[], tone: string) => {
    const out: string[] = [];
    const groups = blockLines(items);
    const lineH = 14;
    const gap = 8;
    // 标题钉在圆的上半部（cy-0.52r）往下排，与透镜标题错开基线：
    // 三块若都垂直居中，会读成「一行三列」，维恩图就退化成并排标签了。
    let y = cy - r * 0.52;
    if (head) {
      out.push(text(x, y, head, 't-key', 'middle', `fill="${tone}"`));
      y += 20;
    }
    for (const lines of groups) {
      lines.forEach((ln, j) => out.push(text(x, y + j * lineH, ln, 't-tiny', 'middle')));
      y += lines.length * lineH + gap;
    }
    return out;
  };

  // 块心压到「独有区」中央（0.45r 外偏）：三块标题才不会挤在同一条线上
  parts.push(...block(lx - r * 0.45, left?.head, left?.items || [], T.accentInk));
  parts.push(...block(rx + r * 0.45, right?.head, right?.items || [], T.ok));

  // 交集：透镜区已有 0.96r 宽，标题按它折行（原来写死一行，7 个汉字就会压到两侧标题上）
  if (overlap) {
    const lensW = Math.max(70, Math.round(2 * (r - d) * 0.86));
    const headLines = wrapLines(overlap.head || '两者都算', lensW, T.fontKey).slice(0, 2);
    headLines.forEach((ln, i) => parts.push(text(cx, cy - r * 0.12 + i * 18, ln, 't-key', 'middle', `fill="${T.ink}"`)));
    (overlap.items || []).slice(0, 2).forEach((it: string, i: number) => {
      const lines = wrapLines(it, lensW, T.fontMicro).slice(0, 2);
      lines.forEach((ln, j) => parts.push(text(cx, cy + 22 + i * 28 + j * 13, ln, 't-tiny', 'middle')));
    });
  }

  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(pad, h - 8 - (noteLines.length - 1 - i) * 18, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}

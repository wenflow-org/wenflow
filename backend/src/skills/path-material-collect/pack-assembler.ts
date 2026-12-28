import type {
  MaterialCoverage,
  MaterialExtractionDraft,
  MaterialKeyPoint,
  MaterialNeed,
  MaterialPack,
  MaterialPackResult,
  MaterialProvenance,
  MaterialSection,
  SourceTier,
} from './types';
import { normalizeText } from './source-ranking';
import { expectedTopicsOf, normalizeForMatch, quoteInText, topicMatchesHaystack } from './guards';

export function notFound(coverage: MaterialCoverage, notes: string[]): MaterialPackResult {
  return { status: 'not_found', pack: null, provenance: [], coverage, notes };
}

/**
 * 组装 pack：丢弃无引文 / 引文不在正文中的要点（硬规则②），生成 provenance 与 coverage。
 * 返回 null 表示无任何可核验要点 → 上层显式 not_found。
 */
export function assemblePack(input: {
  need: MaterialNeed;
  sourceUrl: string;
  sourceTier: SourceTier | null;
  draft: MaterialExtractionDraft;
  text: string;
  options: { expectedTopics?: string[]; verifyQuotes?: boolean; now?: () => Date };
  notes: string[];
  coverageOverride?: MaterialCoverage | null;
}): { pack: MaterialPack; provenance: MaterialProvenance[]; coverage: MaterialCoverage } | null {
  const { need, sourceUrl, sourceTier, draft, text, options, notes, coverageOverride } = input;
  const verifyQuotes = options.verifyQuotes !== false;
  const expectedTopics = expectedTopicsOf(need, options);

  // 章节：先过滤无标题项、再连续编号并去重，避免跳号与重名。
  const sections: MaterialSection[] = [];
  const usedSectionIds = new Set<string>();
  for (const section of draft.sections ?? []) {
    const title = normalizeText(section?.title);
    if (!title) continue;
    let id = normalizeText(section?.id);
    if (!id || usedSectionIds.has(id)) {
      let ordinal = sections.length + 1;
      while (usedSectionIds.has(`s-${ordinal}`)) ordinal += 1;
      id = `s-${ordinal}`;
    }
    usedSectionIds.add(id);
    sections.push({ id, title, summary: normalizeText(section?.summary) });
  }

  const keyPoints: MaterialKeyPoint[] = [];
  const provenance: MaterialProvenance[] = [];
  let dropped = 0;
  let quoteNotVerified = 0;

  for (const point of draft.keyPoints ?? []) {
    const pointText = normalizeText(point?.text);
    const quote = normalizeText(point?.quote) || normalizeText(point?.cite);
    const pointUrl = normalizeText(point?.sourceUrl) || sourceUrl;
    if (!pointText || !quote || !pointUrl) {
      dropped += 1;
      continue;
    }
    if (verifyQuotes && !quoteInText(quote, text)) {
      quoteNotVerified += 1;
      continue;
    }
    const pointId = `p-${keyPoints.length + 1}`;
    keyPoints.push({ text: pointText, cite: quote, sourceUrl: pointUrl });
    provenance.push({ pointId, sourceUrl: pointUrl, quote });
  }

  if (dropped > 0) notes.push(`因缺引文（cite/sourceUrl）丢弃要点 ${dropped} 条`);
  if (quoteNotVerified > 0) notes.push(`因引文无法在正文中原样找到而丢弃要点 ${quoteNotVerified} 条`);
  if (keyPoints.length === 0) return null;

  const tldr = normalizeText(draft.tldr) || sections.slice(0, 3).map((section) => section.summary || section.title).filter(Boolean).join('；');

  const coverageText = [
    ...sections.map((section) => `${section.title} ${section.summary}`),
    ...keyPoints.map((point) => `${point.text} ${point.cite}`),
    tldr,
  ].filter(Boolean).join('\n');
  const coverageHaystack = normalizeForMatch(coverageText);
  const covered = coverageOverride?.covered
    ?? expectedTopics.filter((topic) => topicMatchesHaystack(topic, coverageHaystack));
  const missing = coverageOverride?.missing
    ?? expectedTopics.filter((topic) => !topicMatchesHaystack(topic, coverageHaystack));

  const pack: MaterialPack = {
    title: normalizeText(draft.title) || need.title,
    publisher: normalizeText(draft.publisher) || normalizeText(need.publisher) || null,
    // sourceTier 以编排器的确定性分级为准（抽取侧看不准）
    sourceTier,
    sourceUrl,
    origin: 'web',
    version: normalizeText(draft.version) || normalizeText(need.version) || null,
    fetchedAt: (options.now?.() ?? new Date()).toISOString(),
    license: normalizeText(draft.license) || null,
    tldr,
    sections,
    keyPoints,
  };

  return { pack, provenance, coverage: { covered, missing } };
}

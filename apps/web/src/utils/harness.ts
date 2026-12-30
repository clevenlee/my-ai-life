import type { TimelineNode } from '@my-ai-life/shared';

/**
 * Automatically detect platform / harness tags from a timeline node.
 * - If orchestrated via Orca (`orcaChildren.length > 0` or `mode === 'orca_coordinator'`), auto-selects `Orca`.
 * - Maps primary agent (`codex`, `antigravity`, `claude`, `workbuddy`, `deepseek-harness`, `doubaowork`).
 */
export function detectHarnessTags(node: Pick<TimelineNode, 'agent' | 'mode' | 'orcaChildren'>): string[] {
  const tags: string[] = [];
  const isOrca = (node.orcaChildren && node.orcaChildren.length > 0) || node.mode === 'orca_coordinator';
  if (isOrca) {
    tags.push('Orca');
  }

  const ag = String(node.agent || '').toLowerCase();
  if (ag === 'codex') tags.push('Codex');
  else if (ag === 'antigravity' || ag === 'antigravity-cli') tags.push('Antigravity');
  else if (ag === 'claude' || ag === 'claude-code') tags.push('Claude Code');
  else if (ag === 'cursor') tags.push('Cursor');
  else if (ag === 'trae') tags.push('Trae');
  else if (ag === 'workbuddy') tags.push('WorkBuddy');
  else if (ag.includes('deepseek')) tags.push('DeepSeek Harness');
  else if (ag.includes('doubao')) tags.push('豆包工作');

  return [...new Set(tags)];
}

/**
 * Merge multiple selected timeline prompt nodes (sorted chronologically) into ONE structured Markdown prompt group.
 */
export function mergeTimelineNodesToGroup(nodes: TimelineNode[]): {
  title: string;
  summary: string;
  originalPrompt: string;
  tags: string[];
  repo: string;
  isoWeek: string;
  anchorId: string;
  time: string;
} {
  if (!nodes || nodes.length === 0) {
    return {
      title: '',
      summary: '',
      originalPrompt: '',
      tags: [],
      repo: 'general',
      isoWeek: '',
      anchorId: '',
      time: '',
    };
  }
  const sorted = [...nodes].sort((a, b) => a.time.localeCompare(b.time));
  const first = sorted[0];
  const harnessTags = [...new Set(sorted.flatMap((n) => detectHarnessTags(n)))];
  const repos = [...new Set(sorted.map((n) => n.repo).filter(Boolean))];
  const repo = repos.length === 1 ? repos[0] : 'general';

  const sections = sorted.map((n, idx) => {
    const stamp = n.time.slice(5, 16);
    const label = detectHarnessTags(n).join(' / ') || n.agent;
    return `### 步骤 ${idx + 1} · [${stamp}] ${n.title}（${label}）\n\n${n.prompt.trim()}`;
  });

  const title =
    sorted.length === 1
      ? first.title
      : `【提示词组 · ${sorted.length}步】${first.title}`;
  const summary =
    sorted.length === 1
      ? first.outlineText || first.title
      : `由 ${sorted.length} 条连续实战提示词合并而成：${sorted
          .map((n, i) => `${i + 1}) ${n.title.slice(0, 22)}`)
          .join(' → ')}`;

  return {
    title,
    summary,
    originalPrompt: sections.join('\n\n---\n\n'),
    tags: harnessTags,
    repo,
    isoWeek: first?.isoWeek || '',
    anchorId: first?.id || '',
    time: first?.time.slice(0, 16) || '',
  };
}

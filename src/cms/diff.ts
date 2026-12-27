import { formatPatch, structuredPatch } from 'diff';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface DiffStats {
  additions: number;
  deletions: number;
}

function renderDiffLine(
  type: 'add' | 'del' | 'ctx' | 'meta',
  oldLine: string,
  newLine: string,
  text: string
): string {
  const sign = type === 'add' ? '+' : type === 'del' ? '-' : '';
  return (
    `<div class="cms-diff-line cms-diff-line--${type}">` +
    `<span class="cms-diff-num">${escapeHtml(oldLine)}</span>` +
    `<span class="cms-diff-num">${escapeHtml(newLine)}</span>` +
    `<span class="cms-diff-sign">${sign}</span>` +
    `<span class="cms-diff-text">${escapeHtml(text)}</span>` +
    `</div>`
  );
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/**
 * Renders a unified patch (GitHub `patch` field or output of formatPatch)
 * into escaped HTML with old/new line numbers.
 */
export function renderUnifiedPatch(patch: string): {
  html: string;
  stats: DiffStats;
} {
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  const stats: DiffStats = { additions: 0, deletions: 0 };
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;

  for (const line of lines) {
    const hunk = line.match(HUNK_RE);
    if (hunk) {
      inHunk = true;
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      out.push(
        `<div class="cms-diff-line cms-diff-line--hunk">${escapeHtml(line)}</div>`
      );
      continue;
    }
    if (
      !inHunk &&
      (line.startsWith('===') ||
        line.startsWith('Index:') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ '))
    ) {
      continue;
    }
    if (line.startsWith('\\ No newline')) continue;
    const prefix = line.charAt(0);
    const text = line.slice(1);
    if (prefix === '+') {
      stats.additions += 1;
      out.push(renderDiffLine('add', '', String(newNo), text));
      newNo += 1;
    } else if (prefix === '-') {
      stats.deletions += 1;
      out.push(renderDiffLine('del', String(oldNo), '', text));
      oldNo += 1;
    } else if (prefix === ' ') {
      out.push(renderDiffLine('ctx', String(oldNo), String(newNo), text));
      oldNo += 1;
      newNo += 1;
    }
  }

  return { html: out.join(''), stats };
}

/** Computes a unified diff between two text documents (context: 3 lines). */
export function diffText(
  oldText: string,
  newText: string,
  oldLabel = 'before',
  newLabel = 'after'
): { html: string; stats: DiffStats; empty: boolean } {
  const normalizedOld = oldText.replace(/\r\n/g, '\n');
  const normalizedNew = newText.replace(/\r\n/g, '\n');
  if (normalizedOld === normalizedNew) {
    return { html: '', stats: { additions: 0, deletions: 0 }, empty: true };
  }
  const patch = structuredPatch(
    oldLabel,
    newLabel,
    normalizedOld,
    normalizedNew,
    '',
    '',
    { context: 3 }
  );
  const rendered = renderUnifiedPatch(formatPatch(patch));
  return { ...rendered, empty: !rendered.html };
}

export function emptyDiffHtml(message = 'No changes to show.'): string {
  return `<div class="cms-diff-empty">${escapeHtml(message)}</div>`;
}

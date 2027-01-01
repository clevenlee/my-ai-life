export function fmtChars(n: number): string {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(3)}M 字符`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(3)}K 字符`;
  return `${v} 字符`;
}

export function fmtTokM(m: number): string {
  const v = Number(m) || 0;
  if (v >= 1000) return `${(v / 1000).toFixed(3)}B`;
  if (v >= 1) return `${v.toFixed(3)}M`;
  return `${(v * 1000).toFixed(1)}K`;
}

export function fmtSize(bytes: number): string {
  const v = Math.max(0, Number(bytes) || 0);
  if (v < 1024) return `${Math.round(v)} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(2)} MB`;
}

export function errMsg(err: unknown, fallback = '未知错误'): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return fallback;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

export function fmtInt(n: unknown): string {
  const v = Number(n);
  return (Number.isFinite(v) ? v : 0).toLocaleString();
}

export function fmtHoursFromMin(min: unknown): string {
  const v = Number(min);
  return ((Number.isFinite(v) ? v : 0) / 60).toFixed(1);
}

export function safePct(part: unknown, total: unknown, digits = 1): string {
  const t = Number(total);
  const p = Number(part);
  if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(p) || p <= 0) {
    return (0).toFixed(digits);
  }
  return Math.max(0, Math.min(100, (p / t) * 100)).toFixed(digits);
}

export function safeComplementPct(total: unknown, ...usedPcts: unknown[]): string {
  const t = Number(total);
  if (!Number.isFinite(t) || t <= 0) {
    return '0.0';
  }
  const used = usedPcts.reduce<number>((sum, item) => {
    const v = Number(item);
    return sum + (Number.isFinite(v) ? v : 0);
  }, 0);
  return Math.max(0, 100 - used).toFixed(1);
}

export function todayCnDate(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function recentCnDateRange(days = 14): { start: string; end: string } {
  const endMs = Date.now() + 8 * 3600 * 1000;
  const startMs = endMs - Math.max(0, days - 1) * 86400 * 1000;
  return {
    start: new Date(startMs).toISOString().slice(0, 10),
    end: new Date(endMs).toISOString().slice(0, 10),
  };
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback
  }
  const container = document.querySelector('dialog[open]') || document.body;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  container.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  container.removeChild(ta);
  return ok;
}

export function attachDialogLightDismissFallback(dialog: HTMLDialogElement): () => void {
  if ('closedBy' in HTMLDialogElement.prototype) {
    return () => {};
  }
  const outside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  const onDown = (e: PointerEvent) => {
    pressedOutside = outside(e);
  };
  const onUp = (e: PointerEvent) => {
    if (pressedOutside && outside(e)) dialog.close();
  };
  dialog.addEventListener('pointerdown', onDown);
  dialog.addEventListener('pointerup', onUp);
  return () => {
    dialog.removeEventListener('pointerdown', onDown);
    dialog.removeEventListener('pointerup', onUp);
  };
}

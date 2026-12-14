import type { TabBadgeMeta } from '../shared/types';

const BADGE_ICON_ATTR = 'data-tgci-badge-icon';
const ORIGINAL_REL_ATTR = 'data-tgci-orig-rel';
const PREFIX_REGEX = /^\[#\d+\]\s*/;

export interface ParsedServerTimingBadge {
  index: number;
  colorHex: string;
  showTitlePrefix: boolean;
  showFaviconBadge: boolean;
}

/**
 * Reads the tgci_b Server-Timing marker emitted by DNR for single-tab isolated tabs:
 *   tgci_b;dur=<index>;desc="<hex>_<titleFlag><faviconFlag>"
 */
export function detectServerTimingBadge(): ParsedServerTimingBadge | null {
  try {
    const navEntries = performance.getEntriesByType(
      'navigation'
    ) as PerformanceNavigationTiming[];
    const timings = navEntries?.[0]?.serverTiming;
    if (!timings) return null;

    for (const entry of timings) {
      if (entry.name === 'tgci_b' && entry.description) {
        const [hexRaw, flagsRaw = '11'] = entry.description.split('_');
        const index = Math.max(1, Math.round(entry.duration || 1));
        const cleanHex = /^[a-fA-F0-9]{6}$/.test(hexRaw) ? `#${hexRaw}` : '#1a73e8';
        return {
          index,
          colorHex: cleanHex,
          showTitlePrefix: flagsRaw[0] !== '0',
          showFaviconBadge: flagsRaw[1] !== '0',
        };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function drawBadgeOnCanvas(
  baseImg: HTMLImageElement | null,
  index: number,
  colorHex: string
): string | null {
  try {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // 1. Draw base site favicon (or clean fallback rounded card)
    let drewBase = false;
    if (baseImg && baseImg.naturalWidth > 0 && baseImg.naturalHeight > 0) {
      try {
        ctx.drawImage(baseImg, 0, 0, size, size);
        // Probe taint before adding badge
        canvas.toDataURL('image/png');
        drewBase = true;
      } catch {
        // Cross-origin tainted canvas: reset canvas and use clean fallback base
        ctx.clearRect(0, 0, size, size);
      }
    }

    if (!drewBase) {
      // Crisp rounded square background with subtle border matching badge color
      const r = 14;
      ctx.beginPath();
      ctx.moveTo(r, 4);
      ctx.lineTo(size - r, 4);
      ctx.quadraticCurveTo(size - 4, 4, size - 4, r);
      ctx.lineTo(size - 4, size - r);
      ctx.quadraticCurveTo(size - 4, size - 4, size - r, size - 4);
      ctx.lineTo(r, size - 4);
      ctx.quadraticCurveTo(4, size - 4, 4, size - r);
      ctx.lineTo(4, r);
      ctx.quadraticCurveTo(4, 4, r, 4);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = colorHex;
      ctx.stroke();

      // Subtle top-left tab motif
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(12, 14, 24, 6);
      ctx.fillRect(12, 26, 18, 5);
    }

    // 2. Draw high-contrast circular colored badge at bottom-right
    const label = index > 99 ? '99+' : String(index);
    const radius = label.length >= 2 ? 24 : 21;
    const cx = size - radius - 1;
    const cy = size - radius - 1;

    // White halo ring for crisp legibility on both light & dark Chrome tab strips
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // Colored fill
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 3.5, 0, Math.PI * 2);
    ctx.fillStyle = colorHex;
    ctx.fill();

    // Crisp bold white index number
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${label.length >= 3 ? 16 : label.length === 2 ? 21 : 25}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + 1);

    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function loadImageWithTimeout(src: string, timeoutMs = 1200): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    const done = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = src;
  });
}

/**
 * Manages single-tab visual markers (Favicon colored badge + `[#N] ` title prefix)
 * cleanly in the ISOLATED world without polluting page JavaScript globals.
 */
export class TabVisualDecorator {
  private current: ParsedServerTimingBadge | null = null;
  private observer: MutationObserver | null = null;
  private applyingDom = false;
  private faviconRenderSeq = 0;
  private lastSourceFaviconHref: string | null = null;

  apply(badge: TabBadgeMeta | ParsedServerTimingBadge | null): void {
    // Only decorate top-level document (never iframes)
    if (window.top !== window) return;

    if (!badge || (!badge.showTitlePrefix && !badge.showFaviconBadge)) {
      this.clear();
      return;
    }

    const next: ParsedServerTimingBadge = {
      index: badge.index,
      colorHex: badge.colorHex,
      showTitlePrefix: badge.showTitlePrefix,
      showFaviconBadge: badge.showFaviconBadge,
    };

    const unchanged =
      this.current &&
      this.current.index === next.index &&
      this.current.colorHex === next.colorHex &&
      this.current.showTitlePrefix === next.showTitlePrefix &&
      this.current.showFaviconBadge === next.showFaviconBadge;

    this.current = next;

    if (!unchanged) {
      if (next.showTitlePrefix) {
        this.applyTitlePrefix();
      } else {
        this.stripTitlePrefix();
      }

      if (next.showFaviconBadge) {
        void this.applyFaviconBadge();
      } else {
        this.restoreOriginalFavicons();
      }
    }

    this.ensureObserver();
  }

  clear(): void {
    this.current = null;
    this.faviconRenderSeq++;
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    this.stripTitlePrefix();
    this.restoreOriginalFavicons();
  }

  private getExpectedPrefix(): string {
    return this.current ? `[#${this.current.index}] ` : '';
  }

  private applyTitlePrefix(): void {
    if (!this.current || !this.current.showTitlePrefix) return;
    const prefix = this.getExpectedPrefix();
    const rawTitle = document.title;
    if (!rawTitle) return;
    if (rawTitle.startsWith(prefix)) return;

    const clean = rawTitle.replace(PREFIX_REGEX, '');
    this.applyingDom = true;
    try {
      document.title = `${prefix}${clean}`;
    } finally {
      this.applyingDom = false;
    }
  }

  private stripTitlePrefix(): void {
    const rawTitle = document.title;
    if (!rawTitle || !PREFIX_REGEX.test(rawTitle)) return;
    this.applyingDom = true;
    try {
      document.title = rawTitle.replace(PREFIX_REGEX, '');
    } finally {
      this.applyingDom = false;
    }
  }

  private findSiteFaviconHref(): string | null {
    const links = Array.from(
      document.querySelectorAll<HTMLLinkElement>('link[rel]')
    );
    for (const link of links) {
      if (link.hasAttribute(BADGE_ICON_ATTR)) continue;
      const rel = (
        link.getAttribute(ORIGINAL_REL_ATTR) ||
        link.getAttribute('rel') ||
        ''
      ).toLowerCase();
      if (rel.includes('icon') && link.href) {
        return link.href;
      }
    }
    if (window.location.origin && window.location.origin !== 'null') {
      return `${window.location.origin}/favicon.ico`;
    }
    return null;
  }

  private async applyFaviconBadge(): Promise<void> {
    const badge = this.current;
    if (!badge || !badge.showFaviconBadge) return;
    if (!document.head) {
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          if (this.current?.showFaviconBadge) {
            void this.applyFaviconBadge();
          }
        },
        { once: true }
      );
      return;
    }

    const seq = ++this.faviconRenderSeq;
    const srcHref = this.findSiteFaviconHref();
    this.lastSourceFaviconHref = srcHref;

    // Immediately draw fast fallback badge so the tab strip shows colored marker right away
    const immediateDataUrl = drawBadgeOnCanvas(null, badge.index, badge.colorHex);
    if (immediateDataUrl && seq === this.faviconRenderSeq && this.current?.showFaviconBadge) {
      this.mountManagedFavicon(immediateDataUrl);
    }

    // Then attempt to load site's real favicon and re-composite on top
    if (srcHref) {
      const img = await loadImageWithTimeout(srcHref);
      if (seq !== this.faviconRenderSeq || !this.current?.showFaviconBadge) {
        return;
      }
      if (img) {
        const composited = drawBadgeOnCanvas(img, badge.index, badge.colorHex);
        if (composited) {
          this.mountManagedFavicon(composited);
        }
      }
    }
  }

  private mountManagedFavicon(dataUrl: string): void {
    const head = document.head || document.documentElement;
    if (!head) return;

    this.applyingDom = true;
    try {
      // Temporarily park competing native icon links (preserving their rel so we can restore 100%)
      const existingLinks = Array.from(
        document.querySelectorAll<HTMLLinkElement>('link[rel]')
      );
      for (const link of existingLinks) {
        if (link.hasAttribute(BADGE_ICON_ATTR)) continue;
        const rel = (link.getAttribute('rel') || '').toLowerCase();
        if (rel.includes('icon')) {
          link.setAttribute(ORIGINAL_REL_ATTR, link.getAttribute('rel') || 'icon');
          link.setAttribute('rel', 'tgci-parked-icon');
        }
      }

      let managed = document.querySelector<HTMLLinkElement>(
        `link[${BADGE_ICON_ATTR}="1"]`
      );
      if (!managed) {
        managed = document.createElement('link');
        managed.setAttribute(BADGE_ICON_ATTR, '1');
        managed.rel = 'icon';
        managed.type = 'image/png';
        head.appendChild(managed);
      }
      managed.href = dataUrl;
    } finally {
      this.applyingDom = false;
    }
  }

  private restoreOriginalFavicons(): void {
    this.applyingDom = true;
    try {
      const managed = document.querySelectorAll(`link[${BADGE_ICON_ATTR}="1"]`);
      for (const el of managed) {
        el.remove();
      }
      const parked = document.querySelectorAll<HTMLLinkElement>(
        `link[${ORIGINAL_REL_ATTR}]`
      );
      for (const link of parked) {
        const origRel = link.getAttribute(ORIGINAL_REL_ATTR);
        if (origRel) {
          link.setAttribute('rel', origRel);
        }
        link.removeAttribute(ORIGINAL_REL_ATTR);
      }
    } finally {
      this.applyingDom = false;
    }
  }

  private ensureObserver(): void {
    if (this.observer) return;

    const attach = () => {
      if (this.observer || !this.current) return;
      const target = document.head || document.documentElement;
      if (!target) return;

      this.observer = new MutationObserver(() => {
        if (this.applyingDom || !this.current) return;
        if (this.current.showTitlePrefix) {
          this.applyTitlePrefix();
        }
        if (this.current.showFaviconBadge) {
          const currentHref = this.findSiteFaviconHref();
          const managedMissing = !document.querySelector(
            `link[${BADGE_ICON_ATTR}="1"]`
          );
          if (managedMissing || currentHref !== this.lastSourceFaviconHref) {
            void this.applyFaviconBadge();
          }
        }
      });

      this.observer.observe(target, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['href', 'rel'],
      });
    };

    if (document.head) {
      attach();
    } else {
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          if (this.current) {
            if (this.current.showTitlePrefix) this.applyTitlePrefix();
            if (this.current.showFaviconBadge) void this.applyFaviconBadge();
            attach();
          }
        },
        { once: true }
      );
    }
  }
}

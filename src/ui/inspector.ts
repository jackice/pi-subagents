import { bold, displayWidth, dropLastGrapheme, highlightQuery, muted, pad, statusColor, truncate, wrapLines, type HighlightMode, type UiTheme } from './format.ts';

export { formatAttemptDetail, formatRuntimeInspection, type AttemptDetailContext } from './detail.ts';

export interface InspectorTui {
  requestRender(force?: boolean): void;
  terminal?: { rows: number };
}

export interface InspectorUi {
  custom(factory: (tui: InspectorTui, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => {
    render(width: number): readonly string[];
    invalidate(): void;
    handleInput?(data: string): void;
    dispose?(): void;
  }, options?: { overlay?: boolean; overlayOptions?: { maxHeight?: string; width?: string } }): Promise<unknown>;
}

export interface InspectorOptions {
  highlight?: HighlightMode;
  isCurrent?: () => boolean;
  /** 仅在明确需要实时刷新时开启；静态页面不轮询。 */
  live?: boolean;
  /** 已授权的精确 attempt 观察入口；返回取消函数。 */
  subscribe?: (listener: () => void) => () => void;
  /** 当前 attempt 是否仍在执行；false 时 elapsed 计时器立即停止。 */
  isActive?: () => boolean;
}

export async function showInspector(
  ui: InspectorUi,
  title: string,
  lines: readonly string[] | (() => readonly string[]) | ((width: number) => readonly string[]),
  options: InspectorOptions = {},
): Promise<void> {
  await ui.custom((tui, theme, _keybindings, done) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    let closed = false;
    let scroll = 0;
    let query = '';
    let layout: { source: readonly string[]; width: number; query: string; wrapped: string[] } | undefined;
    let searching = false;
    const stopTimer = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const close = (value: unknown) => {
      if (closed) return;
      closed = true;
      stopTimer();
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      refreshTimer = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
      done(value);
    };
    const scheduleRefresh = () => {
      if (closed || refreshTimer !== undefined) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        if (!closed) tui.requestRender();
      }, 100);
      refreshTimer.unref?.();
    };
    unsubscribe = options.subscribe?.(scheduleRefresh);
    const ensureElapsedTimer = () => {
      const active = options.live === true && options.isActive?.() !== false;
      if (active && timer === undefined) {
        timer = setInterval(() => {
          if (!closed) tui.requestRender();
        }, 1000);
        timer.unref?.();
      } else if (!active) stopTimer();
    };
    return {
      render: (width) => {
        if (options.isCurrent?.() === false) return [truncate('Run unavailable: session branch changed.', width)];
        ensureElapsedTimer();
        const budget = Math.max(0, Math.floor((tui.terminal?.rows ?? 30) * 0.9));
        if (budget === 0) return [];
        // 统一面板：标题在顶边，正文可滚动，操作提示在底边内，与外层 overlay 一致。
        const inner = Math.max(0, width - 2);
        const bodyRows = Math.max(0, budget - 3);
        const all = typeof lines === 'function' ? (lines as (value: number) => readonly string[])(Math.max(1, inner)) : lines;
        const source = query.length === 0 ? all : all.filter((line) => line.toLowerCase().includes(query.toLowerCase()));
        const label = truncate(`${title}${query.length === 0 ? '' : `  [filter: ${query}]`}  (${source.length} lines)`, Math.max(1, inner - 1));
        const footer = searching ? `Search: ${query}_  Enter apply · Esc clear` : `↑↓ scroll · PgUp/PgDn · / search · Esc close${options.live === true ? ' · live' : ''}`;
        const rule = (text: string): string => `─ ${truncate(text, Math.max(1, inner - 1))} `;
        const topText = rule(label);
        const top = truncate(`┌${topText}${'─'.repeat(Math.max(0, inner - displayWidth(topText)))}┐`, width);
        const bottom = `└${'─'.repeat(inner)}┘`;
        if (bodyRows === 0) return [top, bottom].slice(0, budget);
        const layoutWidth = Math.max(1, inner);
        if (layout === undefined || layout.source !== source || layout.width !== layoutWidth || layout.query !== query) {
          layout = { source, width: layoutWidth, query, wrapped: wrapLines(source, layoutWidth) as string[] };
        }
        const wrapped = layout.wrapped;
        const maxScroll = Math.max(0, wrapped.length - bodyRows);
        if (scroll > maxScroll) scroll = maxScroll;
        const visible = wrapped.slice(scroll, scroll + bodyRows);
        const body = visible.length === 0
          ? ['(no matching lines)']
          : visible.map((line) => {
            const match = line.match(/^state:\s*(\S+)/);
            const styled = match === null || match[1] === undefined
              ? line
              : line.replace(match[1], statusColor(theme ?? {}, match[1], match[1]));
            return highlightQuery(styled, query, theme as UiTheme | undefined, options.highlight ?? 'inverse');
          });
        const footerLine = `│${pad(muted(theme ?? {}, footer), inner)}│`;
        return [
          top,
          ...body.map((line) => `│${pad(line, inner)}│`),
          footerLine,
          bottom,
        ].slice(0, budget);
      },
      invalidate: () => {},
      handleInput: (data) => {
        if (searching) {
          if (data === '\x1b') { searching = false; query = ''; scroll = 0; return; }
          if (data === '\r' || data === '\n') { searching = false; return; }
          if (data === '\x7f') { query = dropLastGrapheme(query); scroll = 0; return; }
          if (!data.startsWith('\x1b') && data >= ' ') { query += data; scroll = 0; }
          return;
        }
        if (data.startsWith('\x1b\x1b')) { close('closed'); return; }
        if (data === '\x1b' || data === 'escape' || data === '\x03') {
          if (query.length > 0) { query = ''; scroll = 0; return; }
          close('closed');
          return;
        }
        if (data === '/') { searching = true; query = ''; scroll = 0; return; }
        if (data === '\x1b[A') { scroll = Math.max(0, scroll - 1); return; }
        if (data === '\x1b[B') { scroll += 1; return; }
        if (data === '\x1b[5~') { scroll = Math.max(0, scroll - 10); return; }
        if (data === '\x1b[6~') { scroll += 10; return; }
        if (data === '\x1b[H' || data === '\x1b[1~') { scroll = 0; return; }
        if (data === '\x1b[F' || data === '\x1b[4~') { scroll = Number.MAX_SAFE_INTEGER; }
      },
      dispose: () => {
        stopTimer();
        if (refreshTimer !== undefined) clearTimeout(refreshTimer);
        refreshTimer = undefined;
        unsubscribe?.();
        closed = true;
      },
    };
  }, { overlay: true, overlayOptions: { maxHeight: '90%', width: '100%' } });
}

export default function hostViewportProbe(pi) {
  pi.on('session_start', (_event, ctx) => {
    if (!ctx.hasUI) return;
    ctx.ui.setWidget('h0-viewport', (tui, theme) => {
      let revision = 1;
      queueMicrotask(() => { revision++; tui.requestRender(); });
      return {
        render: () => [theme.fg('accent', `H0_WIDGET_${revision}`)],
        invalidate() {},
      };
    }, { placement: 'aboveEditor' });
  });

  pi.registerCommand('h0-overlay', {
    description: 'H0 宿主视口夹具',
    handler: async (_args, ctx) => {
      await ctx.ui.custom((tui, theme, _keybindings, done) => ({
        render: (width) => Array.from({ length: tui.terminal.rows }, (_, row) =>
          theme.fg('accent', `H0_ROW_${String(row).padStart(2, '0')} W=${width} R=${tui.terminal.rows}`)),
        handleInput: () => done(undefined),
        invalidate() {},
      }), { overlay: true, overlayOptions: { width: '50%', maxHeight: '90%', anchor: 'top-center' } });
      ctx.ui.setWidget('h0-viewport', undefined);
    },
  });
}

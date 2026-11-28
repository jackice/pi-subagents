import { writeFileSync } from 'node:fs';

const canary = process.env.P0_PTY_CANARY;

export default function p0PtyProbe(pi) {
  pi.on('session_start', (_event, ctx) => {
    ctx.ui.setStatus('p0-pty', 'P0_PTY_STATUS');
    ctx.ui.setWidget('p0-pty', ['P0_PTY_HUD_LINE_1', 'P0_PTY_HUD_LINE_2']);
    setTimeout(() => {
      ctx.ui.setWidget('p0-pty', ['P0_PTY_HUD_UPDATED']);
    }, 600);
  });

  pi.registerShortcut('f2', {
    description: 'P0 PTY probe overlay',
    handler: async (ctx) => {
      writeFileSync(`${canary}.shortcut`, 'shortcut', 'utf8');
      await ctx.ui.custom(
        (_tui, _theme, _keybindings, done) => ({
          render: () => ['P0_PTY_OVERLAY_OPEN'],
          invalidate: () => {},
          handleInput: (data) => {
            if (data === '\x1b' || data === 'escape') {
              writeFileSync(`${canary}.overlay-esc`, 'esc', 'utf8');
              done('closed');
            }
          },
        }),
        { overlay: true },
      );
    },
  });

  pi.on('session_shutdown', () => {
    writeFileSync(`${canary}.shutdown`, 'shutdown', 'utf8');
  });
}

export interface HudWidgetTui {
  requestRender?(force?: boolean): void;
}

export interface HudWidgetComponent {
  render(width: number): readonly string[];
  invalidate?(): void;
  dispose?(): void;
}

export interface HudWidgetUi {
  setWidget(
    key: string,
    content: undefined | ((tui: HudWidgetTui, theme: unknown) => HudWidgetComponent),
    options?: { placement?: 'aboveEditor' | 'belowEditor' },
  ): void;
}

/**
 * HUD 注册生命周期：每个有效 session epoch 只注册一次。
 * 宿主会忽略活跃执行期间才首次挂载的 widget，因此在 epoch 开始就挂载空视图；
 * 数据变化只通过已保存的公开 tui handle 请求重绘，不重复 setWidget。
 * 仅在有活动任务时保留一个 1s elapsed 计时器；切 session/shutdown 移除一次。
 */
export function createHudWidgetController(ui: HudWidgetUi, key = 'subagents') {
  let owner: string | undefined;
  let registered = false;
  let handle: { tui: HudWidgetTui; component: HudWidgetComponent } | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const stopTimer = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  const refresh = () => {
    handle?.component.invalidate?.();
    handle?.tui.requestRender?.();
  };
  // 事件合并到 ≤10Hz；终态由 elapsed 计时器或下一次刷新兜底。
  const scheduleRefresh = () => {
    if (refreshTimer !== undefined) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      refresh();
    }, 100);
    refreshTimer.unref?.();
  };
  return {
    update(sessionKey: string, active: boolean, factory: (tui: HudWidgetTui, theme: unknown) => HudWidgetComponent): void {
      if (sessionKey !== owner) {
        if (registered) ui.setWidget(key, undefined);
        registered = false;
        handle = undefined;
        stopTimer();
        if (refreshTimer !== undefined) clearTimeout(refreshTimer);
        refreshTimer = undefined;
        owner = sessionKey;
      }
      if (!registered) {
        ui.setWidget(key, (tui, theme) => {
          const component = factory(tui, theme);
          handle = { tui, component };
          return component;
        }, { placement: 'aboveEditor' });
        registered = true;
      } else {
        scheduleRefresh();
      }
      if (active && timer === undefined) {
        timer = setInterval(refresh, 1000);
        timer.unref?.();
      } else if (!active) {
        stopTimer();
      }
    },
    dispose(): void {
      if (registered) ui.setWidget(key, undefined);
      registered = false;
      handle = undefined;
      stopTimer();
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      refreshTimer = undefined;
      owner = undefined;
    },
  };
}

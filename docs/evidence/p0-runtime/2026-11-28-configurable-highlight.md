# 可配置搜索高亮

- 日期：2026-11-28
- 范围：`subagents.ui.highlight`
- 状态：可用

## 配置

```json
{
  "subagents": {
    "ui": { "highlight": "bold" }
  }
}
```

也支持 canonical `<agentDir>/subagents/settings.json`：

```json
{ "ui": { "highlight": "underline" } }
```

| 值 | 效果 |
|---|---|
| `inverse`（默认） | Theme inverse / SGR 7 |
| `bold` | Theme bold / SGR 1 |
| `underline` | Theme underline / SGR 4 |

非法值忽略，回退到上一层或默认 inverse。

## 验证

| 检查 | 结果 |
|---|---|
| 配置读取单测 | 1/1 pass，global/canonical/invalid 回退 |
| bold 高亮单测 | PASS |
| 全量测试 | **120/120 pass** |
| 生产包 | 44.3 KB；`subagent tool: active` |

证据：

- `configurable-highlight-tests-2026-11-28.txt`
- `../p0-pack/2026-11-28-configurable-highlight-install-pty.json`

## 限制

- 只支持三种内建样式；不支持自定义 ANSI/颜色值。
- 只影响 Inspector 搜索高亮；status/tool-card 颜色仍用 Theme 默认。
- 配置在每次打开 Inspector 时读取。

# H4 质量审查

日期：2026-12-09。审查者：独立只读 reviewer（`H4QualityReview`）。范围：门禁脚本、U21 测试、HUD 生命周期、Inspector 视口缓存、依赖升级。

## 结论

初次审查 **FAIL**，阻断项均集中在门禁可绕过性与测试可信度；生命周期/泄漏、Inspector 缓存键、依赖升级未被判为阻断。修复如下：

| 问题 | 影响 | 处理 |
|---|---|---|
| 阶段 pending 使 installEligible/releasePass 不可达 | 门禁结构性失败 | 跨阶段项跳过；两阶段各自独立评估 |
| 清单重复测试名导致 errors 非空 | 永久失败 | 唯一性限定在同一 requirement；改用各自测试 |
| 证据无哈希即可通过 | 空/伪造文件可冒充证据 | 强制 `sha256`；缺失哈希即失败 |
| 候选只校验自报哈希 | 旧包/脏树包可放行 | 解包候选并与本地 build bundle 比对；脏树拒绝 |
| postinstall 不参与退出码 | 安装后失败仍成功 | `stage` 决定使用 `releasePass` |
| 空 requirement 可通过 | 清单自证绕过 | 每个 requirement 必须有自动或人工检查 |
| U21 只用合成清单 | 真实清单回归不可见 | 新增真实 `acceptance.json` 结构测试、阶段隔离测试 |

## 复核保留意见

- 真实 GUI 视觉与生产安装仍 PENDING，未以自动化结果冒充。
- `release-report.json` 由门禁生成；其 `installEligible=false` 是当前状态的正确反映，不是脚本失败。

QUALITY：门禁与生命周期修复后 PASS（自动化范围）；H4 完整签收仍取决于剩余人工项。

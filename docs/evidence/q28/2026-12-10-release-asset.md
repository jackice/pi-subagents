# GitHub Release 资产与 npm 包一致性

日期:2026-12-10
Release:https://github.com/jackice/pi-subagents/releases/tag/v0.3.8
资产:`jackice-pi-subagents-0.3.8.tgz`(132,978 bytes)

## 校验

从 GitHub Release 下载资产,并用 `npm pack @jackice/pi-subagents@0.3.8` 单独获取 npm tarball:

```text
GitHub asset sha256: 0d061fc5e14704632adddf8fb6ec46ac387fac806dadc76410c95d6dfbabb0cd
npm tarball   sha256: 0d061fc5e14704632adddf8fb6ec46ac387fac806dadc76410c95d6dfbabb0cd

GitHub asset sha1:   2860ecbf14751f4e8418e5e5f30a49f3bc47a4ed
npm tarball   sha1:   2860ecbf14751f4e8418e5e5f30a49f3bc47a4ed
```

`cmp` 结果为 `BYTE_IDENTICAL`;解包 `package/package.json`:

```text
@jackice/pi-subagents 0.3.8
```

GitHub API 记录的资产 digest 同样是 `sha256:0d061fc5e14704632adddf8fb6ec46ac387fac806dadc76410c95d6dfbabb0cd`。

结论:GitHub Release 安装包与 npm registry 的 0.3.8 包字节一致。

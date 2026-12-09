# 贡献指南

需要 Node.js 22 或更高版本：

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run check
```

- 宿主接口只在 `src/dsh.mjs` 里调用；不兼容时直接报错。
- 改动 `src/` 后重新构建并提交 `dist/`，GitHub 安装直接使用预构建文件。
- 自动测试不要连接真实的 Orca bot、DSH 会话或账号。改动回调或审批逻辑时，说明你在真实宿主上实际验证了什么。
- 截图和日志发布前去掉令牌、私人路径和会话内容。

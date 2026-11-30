# CodeChat v26.12 GitHub 上传指南

本文说明如何把正式版目录上传到你自己的 GitHub 仓库。以下命令只准备上传步骤，不会由发布包自动执行。先把命令中的 `YOUR_GITHUB_USERNAME` 和 `REPOSITORY_NAME` 替换为真实值。

## 一、上传前检查

1. 确认前端与后端文件名均为 v26.12。
2. 在仓库根目录检查 `git status`，确认没有 `codechat/`、`AI-Agent/`、`agent-data/`、`bridge_config.json`、日志、令牌或 API Key。
3. 使用 `SHA256SUMS.txt` 核对发布文件；不要把浏览器 localStorage、桥接运行数据或模型文件加入仓库。
4. 如果 GitHub 仓库已经存在且有提交，先备份并处理分支历史，不要直接强制推送。

## 二、初始化并提交

在 `CodeChat-v26.12` 正式版目录中执行：

```bash
git init -b main
git add .
git status
git commit -m "Release CodeChat v26.12"
```

如果目录已经是 Git 仓库，不要重复执行 `git init`，只需检查当前分支后暂存并提交。

## 三、关联远程仓库并推送

先在 GitHub 网页手动创建一个空仓库，然后执行：

```bash
git remote add origin https://github.com/YOUR_GITHUB_USERNAME/REPOSITORY_NAME.git
git push -u origin main
```

若 `origin` 已存在，先检查实际地址：

```bash
git remote -v
```

需要更正时使用：

```bash
git remote set-url origin https://github.com/YOUR_GITHUB_USERNAME/REPOSITORY_NAME.git
```

身份验证请使用 GitHub 支持的安全方式，不要把个人访问令牌写入源码、README、命令截图或 Git 配置仓库。

## 四、创建版本标签

```bash
git tag -a v26.12 -m "CodeChat v26.12"
git push origin v26.12
```

## 五、创建 GitHub Release

1. 打开仓库的 **Releases** 页面并选择 **Draft a new release**。
2. 选择标签 `v26.12`，标题填写 `CodeChat v26.12`。
3. 将 `docs/RELEASE-v26.12.md` 的内容作为发布说明，可按 GitHub 页面需要精简。
4. 如需提供单一下载入口，可将正式版 ZIP 作为 Release Asset 上传；ZIP 不必提交进源码仓库。
5. 检查文件名与校验值后，再由你手动点击发布。

## 六、发布后的最小核验

- 仓库首页能打开 README，快速开始文件名正确。
- `LICENSE` 被 GitHub 识别为 MIT。
- 标签与 Release 均为 `v26.12`。
- Release Asset 可下载，SHA-256 与随附校验值一致。
- 仓库中不存在真实 API Key、桥接 token、ork_token、插件 RPC token、配置、日志或私人会话数据。

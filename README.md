# 模型指纹 · Model Fingerprint

一个使用 Orca 原生侧栏的模型检测插件。通过数字探针，在后台检测 Codex 线路或 CC Switch 里某个供应商**实际回答的模型**，是否与请求的模型相符。检测不经过 Codex 会话，不新建聊天，也不产生会话标签。

**Windows · Orca ≥ 1.4.308 · MIT**　[安装](#安装) · [权限](#权限和边界) · [开发](#本地验证) · [English](#english)

| 检测 | 记录 |
| --- | --- |
| 选择检测对象和模型，查看环境检查、进度、结论与候选排名 | 历史概览、线路对比和记录列表，点选查看详情、设基线、导出 JSON |

面板沿用 Orca 自带侧栏的排版：小号标题、分段切换、平铺分区与列表，跟随 Orca 的主题与字体，无需浏览器或额外构建步骤。

## 工作原理

1. **发送数字探针**：并发发送 3 条请求，让模型续写随机数字序列。不同模型的数字偏好像指纹一样稳定。
2. **比对参考库**：用 [lmfpd-sdk](https://github.com/Ikaleio/dubias) 0.4.0 把 3 个样本与参考库中收录的模型逐一比对，得出相似度排名。参考库缓存在 `%LOCALAPPDATA%\lmfpd\data.bin`，没有缓存时首次检测会下载。
3. **给出结论**：排名第一的是请求的模型即为「一致」，否则为「不符」，并显示目标模型的排名。样本不足、回答被改写或截断时显示「无法判断」；全部请求失败（如 401、429）时显示「线路故障」，网络错误不算作不符。

排名只在参考库收录的模型里比较，**不能作为身份证明**。参考库没有收录的新模型可能被判为「不符」。

## 检测对象

「检测参数」卡最上方的「检测对象」决定请求发往哪里：

- **CC Switch 当前线路（经代理）**：请求发到 CC Switch 本地代理（从 `cc-switch.db` 读取地址，默认 `127.0.0.1:15721`），由代理转给当前供应商。开启故障切换时会提示样本可能来自不同上游；检测结束后插件读取 CC Switch 请求日志，若样本来自多个上游则标为「结果不可靠」。
- **某个供应商（直连）**：直接使用该供应商在 CC Switch 中配置的地址和密钥，不经过代理和故障切换。模型列表换成该供应商自己的模型目录。官方登录等没有 API 地址或密钥的供应商不可选。
- 未使用 CC Switch 时，插件会读取 Codex `config.toml` 中生效的 `model_provider` 作为当前线路。

## 检测与记录

- 后台运行，关闭面板后检测仍会继续，完成时发桌面通知。状态栏显示「指纹一致」「指纹不符」或进度「指纹 2/3」。
- 中途取消或样本不足时可以「补齐」，已完成的样本会保留；也可以「换探针复测」排除偶然性。
- 基线按「模型 + 推理强度 + 线路」分别保存。每条记录可导出 JSON 到「下载」文件夹，或查看原始回答。最多保留 60 条记录。

## 安装

在运行 Orca 的 Windows 电脑上执行。从 Orca 启动的 PowerShell 会提供 `ORCA_CLI_COMMAND`，普通终端可使用已安装的 `orca` 命令。

```powershell
& $env:ORCA_CLI_COMMAND plugin install IDhammaI/orca-model-fingerprint@v0.4.0 --environment local --json
```

首次安装会返回 `approval_required`，此时尚未安装。阅读[权限和边界](#权限和边界)，核对发布者、版本、来源和授权清单，信任后再执行 Orca 返回的带审批指纹的命令。安装后在右侧栏打开「模型指纹」。

**本地安装：** 进入包含 `orca-plugin.json` 的目录执行以下命令。文件夹安装的发布者为 `local`，与 GitHub 安装的记录不共享。

```powershell
& $env:ORCA_CLI_COMMAND plugin install (Get-Location).Path --environment local --json
```

## 权限和边界

这是 `trusted-worker` 插件。独立 Node.js 进程有当前用户对电脑的访问权限，权限列表不是操作系统沙箱。声明 `storage:own` 保存记录、`notifications:show` 显示通知，没有会话、终端或设置的宿主权限。

- **只读本地配置**：读取 `~/.cc-switch/live-state.json`、`~/.cc-switch/cc-switch.db`（以只读方式打开）和 Codex `config.toml`，不修改任何文件。
- **密钥只在内存中使用**：供应商密钥和代理令牌只用于向**该供应商自己配置的地址**发送探针，不写入插件存储、日志或导出文件，也不发给其他服务。面板只收到供应商名称、主机和模型列表。
- **网络请求**：每次检测最多发送 3 次请求，会产生对应的模型费用；连通性检查会请求一次 `/models`。参考库缺失时从 lmfpd 的默认地址下载。
- **本地存储**：插件存储中保存检测记录、基线、偏好和模型的原始回答（随机数字序列）。「导出」只写入「下载」文件夹。

## 本地验证

在插件根目录运行 `orca plugin types . --json`、`orca plugin validate . --json`、`orca plugin check . --json`。组件场景见 `src/panel.check.ts`（首次、就绪、离线、故障切换、直连、直连不可用、检测中、一致、不符、线路故障、记录页、记录为空），使用模拟数据，不发送真实请求。生成本机类型后可运行 `tsc -p .` 检查类型。本版使用 Orca 1.4.308 和 TypeScript 5.6.3 验证。

## English

Model Fingerprint is a Windows sidebar plugin for Orca. It sends three random-number probes in the background, either through the CC Switch local proxy or directly to one provider configured in CC Switch, and compares the answers with the [lmfpd](https://github.com/Ikaleio/dubias) reference bank to tell whether the model that actually answered matches the one requested. No Codex session is opened. Results distinguish match, mismatch, insufficient samples, route errors and cancellation; rankings only cover models in the reference bank and are not proof of identity.

This is a **trusted Node.js worker** running with your user account's access. It reads CC Switch and Codex configuration read-only. Provider keys are used in memory only, sent solely to that provider's own endpoint, and never stored or exported. Each check costs up to three model requests.

## License

[MIT](LICENSE) · Copyright © 2026 IDhammaI

Bundles [lmfpd-sdk](https://github.com/Ikaleio/dubias) 0.4.0 (MIT), see `src/vendor/LICENSE-lmfpd`.

# dsh-bazi-report

DeepSeek Harness 插件：输入生辰与出生地，排盘后生成一份白话命盘报告并导出 PDF，报告可凭编号逐年追问。

## 功能

- **单人报告**：公历生辰 + 性别 + 出生地 → 排盘 → 事实层 → 报告正文 → 内容质检 → PDF。
- **双人合盘**：两个人的盘与交叉关系（相合、相冲、刑害、角色、节奏同步）；同性自动用「甲 / 乙」指代，异性用「他 / 她」。
- **自动撰写**：插件调用 Harness 自己的默认模型写正文；两段生成并行，写完自动质检，不过则带失败项重写一次。
- **追问**：报告交付后凭编号问某一年、某一方面，不需要重报出生信息。
- **页面**：安装后打开 `/bazi`（挂在 DSH 自己的 Web 服务下，不占独立端口）。

## 安装

```bash
npm install -g @deepseek-ai/dsh   # 若尚未安装
dsh plugin --profile <profile> add dsh-bazi-report
```

或在插件市场搜索 `dsh-bazi-report` 一键安装。

## 使用

对话里直接说：「给 1995-08-17 14:30 出生的男性（杭州）出个八字报告」。
插件完成排盘后由会话内或内置模型撰写正文，随后质检与排版。

## 设计约束

- **算写分离**：四柱、强弱、格局、喜忌、大运流年、双盘关系全部由引擎计算，叙述层只做翻译，不改数字与档位。
- **无模板兜底**：正文只能由模型或会话写入；缺正文时收尾直接报 `DRAFT_MISSING`。
- **可回溯**：合盘正文的每条交叉结论挂 `<!-- claim: key -->`，质检器逐条比对 `pair.json`。
- **三份质检**：内容（术语/禁词/结构/一致性）、PDF 结构（xref、字体资源、字形宽度）、文字可还原。
- **零外部依赖**：PDF 渲染（TrueType 子集 + Identity-H 嵌入）与排盘引擎均随包分发，不依赖本机 Python。

## 数据位置

报告默认写到 `~/bazi-reports/<编号>/`，可用环境变量 `BAZI_REPORT_DIR` 覆盖。
索引使用插件私有的文件型 KV（`<目录>/.data/store.json`），写入带原子 rename 与损坏备份。

## 第三方声明

本包 `vendor/node_modules/dsh-metaphysics/` 内含 [dsh-metaphysics](https://github.com/xuanfu-web/dsh-metaphysics) 0.86.4 的排盘引擎副本，
作者 xuanfu-web，MIT License，仅用于四柱、十神、神煞、大运流年等确定性计算。原项目版权归其作者所有。

字体取自使用者本机（Windows 微软雅黑 / macOS 苹方 / Linux Noto Sans CJK），不随包分发。

## License

MIT

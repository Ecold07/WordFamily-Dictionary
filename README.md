# WordFamily 英汉词族深度词典（macOS Dictionary 构建流水线）

面向 **macOS 原生“词典”（Dictionary.app）** 的离线英汉词族与构词深度词典构建工具。将多源开放词典、构词分析、生物医学本体与词源数据按词头和词性合并，保留来源归属，支持离线查询、词族跳转、构词拆分、双语例句以及深浅色 / Force Click 快捷查词弹窗高对比度排版。

> **重要合规说明（请先阅读）**
>
> 本仓库**仅分发构建脚本、样式模板、测试工具与少量自编语素表**，**不包含**任何第三方原始词库、SQLite 数据库、编译后的 `.dictionary` 词典包或 Apple 专有开发工具（DDK）。
>
> 所对接的上游数据源包含**非商业许可**（`MorphoLEX` 为 CC BY-NC-SA 4.0）以及未确认统一再分发权的混合词库（`ECDICT`），因此**仅供个人、非商业的本地学习与自建使用**。**请勿**将本地编译生成的 `.dictionary` 包或 `WordFamily.sqlite` 数据库公开上传、分发或用于商业用途。详见 [LICENSE](LICENSE) 与 [DATA_LICENSES.md](DATA_LICENSES.md)。
>
> 上游 `Open Dictionary 2.0` 释放包中的部分释义、例句、用法和记忆提示包含机器生成内容，可能存在误差。

---

## 特性概览

- **完全离线运行**：基于 macOS 原生 Dictionary Services 索引与正文格式，零联网、零后台进程。
- **词族与构词优先**：拆分前缀 / 词根 / 词干 / 后缀，串联基础词、派生路径、直接派生与同族词，支持词条内一键跳转。
- **多源清洗合并**：合并英汉释义、来源标注的英/美/通用 IPA、双语例句、词源、屈折原形回指以及生命科学/生物医学术语（NAER、NCIt、GO、SO）。
- **严格去噪与质量校核**：清洗 HTML / 维基标记残留、剔除无依据纯英文俚语词条、过滤高频词与词缀的错误原形关联、对称异拼归入独立“异拼”栏、表级去重并修复首屏重复与排序。
- **深浅色与快捷查词弹窗适配**：为 Dictionary.app 以及 Force Click / `Control–Command–D` 快捷查词弹窗（`html.apple_client-panel`）提供高对比度浅色与暗色 CSS 主题。

## 最新构建统计

（基于 2026-12-30 全量本地构建与 `reports/statistics.json` 审计）

| 指标 | 数量 | 占独立词头 |
|---|---:|---:|
| 独立词头（保留大小写） | 4,101,220 | 100.00% |
| 含中文释义 | 3,410,920 | 83.17% |
| 含来源标注 IPA（英美双音标 31,438） | 100,737 | 2.46% |
| 详细中文学习解释 | 83,949 | 2.05% |
| 双语例句 | 80,551 | 1.96% |
| 详细解释 + 双语例句兼有 | 78,312 | 1.91% |
| 构词拆分 | 278,989 | 6.80% |
| 直接派生关系（233,050 对边） | 273,859 | 6.68% |
| 原形回指（876,160 对词形） | 658,554 | 16.06% |
| 词源 | 482,362 | 11.76% |
| 跨词条引用目标 | 1,341,236 | 32.70% |

原生验证（详见 [reports/查词实测.md](reports/查词实测.md) 与 [reports/验收报告.md](reports/验收报告.md)）：指定词 43/43 精确命中且首屏中文，抽样 382/382 原生精确匹配，0 残余标记、0 重复段落、0 链接编号不符，`predict` 词族 10 词交叉链接 0 缺失。

---

## 环境要求

- **macOS**（使用原生 `Foundation`、`CoreServices` 简繁转换与 Dictionary Services）
- **Xcode Command Line Tools**（`python3` ≥ 3.9、`clang`、`xsltproc`、`plutil`）
- **Apple Dictionary Development Kit (DDK)**（请自行从 Apple 官方渠道获取）
  - 通过环境变量指定 `bin` 目录：`export WORD_FAMILY_DDK="/path/to/Dictionary Development Kit/bin"`
  - 或将 DDK 放到项目本地已忽略目录：`tools/devkit/Dictionary Development Kit/bin`
- 磁盘空间建议预留 **12 GB+**（原始下载约 900 MB、SQLite 数据库约 1.4 GB、成品包约 1.6 GB，另加编译期临时文件）

---

## 从零构建与安装

### 1. 下载上游数据源

```bash
python3 scripts/fetch.py
```

默认读取 [sources/datasets.txt](sources/datasets.txt)，支持断点续传并仅补缺文件。滚动更新的外部文件若发生版本/字段变化，请自行复核校验值（参考 [reports/sha256.txt](reports/sha256.txt)）。

### 2. （可选）快速试编验证

在投入全量编译前，可先用约 90 个核心词验证环境与排版（通常耗时不到 1 分钟）：

```bash
mkdir -p build data/database dist reports
clang -framework Foundation src/simplify.m -o build/simplify
clang -framework Foundation -framework CoreServices tests/lookup.m -o build/lookup
python3 src/render.py sample
python3 scripts/compile.py sample
python3 tests/check.py pilot
```

### 3. 全量构建

```bash
bash scripts/build.sh
```

脚本会依次执行：编译辅助工具 → 导入各词库至 `data/database/WordFamily.sqlite` → 清洗与建索引 → 渲染 HTML → 调用 Apple DDK 编译词典包 → 移动成品至 `dist/WordFamily.dictionary` → 运行原生查词验证与全量统计审计。

- 重跑会按 SQLite `stages` 表跳过已完成导入阶段；如需对既有库重跑清洗，可执行 `python3 src/prepare.py reclean`。
- `add_body_record` 阶段因需压缩写入 410 万条正文记录，通常耗时约 **40–120 分钟**（视硬盘与 CPU 性能而定）。
- 如需升级词库快照，请先备份旧数据库并移除对应 `-wal` / `-shm`，切勿混用不同快照。

### 4. 安装 / 更新 / 卸载

```bash
python3 scripts/manage.py install    # 安装到 ~/Library/Dictionaries/WordFamily.dictionary（若已存在则停止）
python3 scripts/manage.py update     # 备份旧版至 dist/ 并更新安装
python3 scripts/manage.py uninstall  # 仅移走标识匹配的本词典至 dist/，可随时恢复
```

安装或更新后请**完全退出（`Cmd+Q`）并重新打开“词典” App**，并在设置中勾选 **WordFamily 英汉词族深度词典**。

### 5. 验证已安装版本

```bash
python3 tests/check.py installed
```

会在 `reports/` 下生成 `installed.json` 与 `查词实测.md`。注意 `tests/lookup.m` 使用了系统非公开查询符号，macOS 大版本升级后可能需要调整（日常查词不依赖此工具）。

---

## 使用示例

- 在“词典” App 中搜索 `unpredictability`，可点击 `predictable` 返回基础词，再跳转到 `prediction` 或 `predict`。
- 在支持系统查词的文本区域选中 `gene expression` 后单指重按（Force Click），或按 `Control–Command–D` 呼出快捷查词弹窗。弹窗顺序取决于本机词典排序、应用选区与触控板设置。

---

## 目录结构

```text
src/
  ingest.py        # 基础导入、HTML/维基清理与简繁转换封装
  enrich.py        # Open Dictionary 2.0、中英文 Wiktionary 富化导入
  prepare.py       # 编校语素、多表去重、伪原形清洗与索引构建（含 reclean）
  render.py        # 词条 HTML 渲染、首屏去重排序、词族与构词组装
  simplify.m       # 基于 macOS Foundation 的简繁转换工具
scripts/
  fetch.py         # 多线程断点续传下载器（默认 sources/datasets.txt）
  parts.py         # 大文件分块并发下载辅助脚本
  build.sh         # 一键全量构建与核查脚本
  compile.py       # Apple DDK 打包与索引编译器
  audit.py         # SQLite 完整性与索引统计审计
  manage.py        # 本机安全安装 / 更新 / 卸载工具
templates/
  style.css        # 浅色 / 暗色 / Force Click 弹窗样式表
tests/
  lookup.m         # Dictionary Services 原生查询工具
  check.py         # 隔离与已装版本自动验收脚本
  words.txt        # 43 个核心回归词表
data/processed/
  parts.tsv        # 122 条基础词根与词缀中文提示表（CC BY-SA 4.0）
sources/
  datasets.txt     # 构建必需上游数据下载清单
  Sources.txt      # 完整来源、版本与许可说明（同步写入词典包）
reports/
  statistics.json  # 最新全量审计统计
  sha256.txt       # 上游原始快照 SHA-256 校验值
  查词实测.md      # 62 项代表词与短语原生查词实测表
  验收报告.md      # 完整验收与修复记录
```

---

## 已知限制

- 英、美、通用 IPA 仅采用标有来源的音标；未标地区的 ECDICT 旧式注音不计入 IPA。
- 派生边仅取来源明示关系或人工核对路径；词根共现单列仅供参考，不作为派生证明。
- 多义词的词族关系按拼写而非精确义项连接，可能存在串义。
- 7 条超长法规/标准名称因 Apple 索引器键长限制被跳过，不影响常规查词。
- 仅改配色排版时，可直接更新 `DefaultStyle.css`，无需重编 `Body.data`。

---

## 许可协议

- 仓库内构建代码、脚本、样式与测试工具采用 **MIT License**。
- `data/processed/parts.tsv` 及 `src/prepare.py` 中的少量编校短释与提示采用 **CC BY-SA 4.0**。
- 各上游数据源许可、版本与免责声明详见 [LICENSE](LICENSE) 与 [DATA_LICENSES.md](DATA_LICENSES.md)。

# 上游数据与许可说明（DATA_LICENSES）

本仓库**仅开源构建脚本、渲染模板、测试工具与少量自编语素表**，不包含任何第三方词典原始数据、SQLite 数据库、编译后的 `.dictionary` 词典包或 Apple 专有开发工具。

> **重要合规边界**
> - 本流水线整合的上游词库包含**非商业许可**（`MorphoLEX` 为 CC BY-NC-SA 4.0）与**未确认统一再分发权的混合词库**（`ECDICT`），**仅供个人、非商业的本地学习与构建使用**。
> - **请勿**将本地编译生成的 `.dictionary` 包或 `WordFamily.sqlite` 数据库公开分发、上传或用于商业用途。
> - `Open Dictionary 2.0` 上游释放包中的部分释义、例句、用法和记忆提示包含机器生成内容，可能存在误差。
> - Apple Dictionary Development Kit（DDK）属于 Apple 专有工具，请使用者自行从 Apple 官方渠道获取并通过环境变量 `WORD_FAMILY_DDK` 或本地 `tools/devkit/Dictionary Development Kit/bin` 指定路径。

---

## 本项目使用的上游数据源

| 标识 | 名称 | 版本 / 快照 | 许可协议 | 官方地址 |
|---|---|---|---|---|
| `EC` | ECDICT (`skywind3000`) | 1.0.28 SQLite | 仓库 MIT；未确认其混合原始资料的统一再分发权 | https://github.com/skywind3000/ECDICT/releases/tag/1.0.28 |
| `OD` | Open Dictionary (`ahpxex` / Wiktionary contributors) | 2.0 `distribution_entry_v5` | CC BY-SA 4.0（代码 MIT）；含机器生成内容 | https://github.com/ahpxex/open-dictionary/releases/tag/v2.0 |
| `EN` | English Wiktionary via Kaikki / Wiktextract | 2026-10-01 en→en | CC BY-SA 4.0 | https://kaikki.org/dictionary/English/ |
| `ZH` | 中文维基词典 via Kaikki（英語 / 英语子集） | 2026-12-01 | CC BY-SA 4.0 | https://kaikki.org/zhwiktionary/ |
| `MN` | MorphyNet (`Batsuren, Bella & Giunchiglia`, 2021) | v1 · `378144f6` | CC BY-SA 3.0 | https://github.com/kbatsuren/MorphyNet |
| `ML` | MorphoLEX-en (`Sánchez-Gutiérrez, Mailhot, Deacon et al.`) | `80bcff1b` | **CC BY-NC-SA 4.0（非商业）** | https://github.com/hugomailhot/MorphoLex-en |
| `WN` | Open English Wordnet (based on Princeton WordNet) | 2026 LMF | CC BY 4.0 | https://en-word.net/static/english-wordnet-2026.xml.gz |
| `NA` | 國家教育研究院 生命科學學術名詞 | 2026-08-12 CSV | 政府資料開放授權條款 1.0 | https://data.gov.tw/dataset/15213 |
| `NC` | NCI Thesaurus™ (NCI Enterprise Vocabulary Services) | 26.11e | CC BY 4.0 | https://evs.nci.nih.gov/ftp1/NCI_Thesaurus/ |
| `GO` | Gene Ontology (`go-basic.obo`) | 2026-07-26 | CC BY 4.0 | https://current.geneontology.org/ontology/go-basic.obo |
| `SO` | Sequence Ontology (`so.obo`) | 2026-08-07 | CC BY-SA 4.0 | https://github.com/The-Sequence-Ontology/SO-Ontologies |
| `MP` | MedlinePlus, National Library of Medicine（仅作术语编校参考，未整包并入） | Understanding Medical Words Appendix A | 公有领域教程 | https://medlineplus.gov/appendixa.html |
| `WF` | WordFamily 编校语素与短释 | 1.0 | CC BY-SA 4.0（参考上述词库与 Wiktionary 页面） | https://en.wiktionary.org/wiki/predict |

### 备注
- `WT` 表示英语维基词典（`EN`）内提供的中文翻译字段。
- Wiktionary 各词条贡献者历史可按词头分别访问 `https://en.wiktionary.org/wiki/<词头>` 或 `https://zh.wiktionary.org/wiki/<词头>`。
- 常用许可协议全文：
  - CC BY-SA 4.0: https://creativecommons.org/licenses/by-sa/4.0/
  - CC BY-SA 3.0: https://creativecommons.org/licenses/by-sa/3.0/
  - CC BY-NC-SA 4.0: https://creativecommons.org/licenses/by-nc-sa/4.0/
  - CC BY 4.0: https://creativecommons.org/licenses/by/4.0/
  - 政府資料開放授權條款 1.0: https://data.gov.tw/license
- 上游作者未参与或认可本项目。

---

## 本版未并入的候选源

- **GCIDE 0.54**：GNU GPL 系列许可与专用标记；现有英语资料已覆盖一般与历史义，暂未混入。https://ftp.gnu.org/gnu/gcide/gcide-0.54.tar.xz
- **Bio-Med Translator v2.0**：未确认独立术语表使用许可。https://github.com/weiransoft/bio-med-translator
- **ChEBI**：滚动更新、未锁定发行号；为控制化学实体和编号噪声暂未收录。https://www.ebi.ac.uk/chebi/downloads

# 历史诊断脚本

这里只保存早期验收时的一次性脚本，不是启动、构建或日常回归入口。保留脚本是为了追溯当时的检查方法，不表示它们在当前环境可运行。

| 脚本 | 原用途 | 当前缺失的输入 |
| --- | --- | --- |
| `test-cover-footer-real.mjs` | 论文封面与页脚验收 | `data/validation/object-flow-real/` 下的历史回放稿 |
| `test-tab-fix-live.mjs` | 论文前导制表符定位 | `data/validation/skills-thesis/` 下的历史处理稿；另需隔离测试服务及模型 |
| `audit-pdf-pages.py` | PDF 页抽查 | `output/pdf/` 下的历史 PDF |
| `inspect-visual-xml.py` | DOCX 与 PDF 对照 | `data/validation/tab-fix/` 下的旧稿及 `output/pdf/` 下的历史 PDF |

另归档了 `check-home.mjs`、`check-visual-theme.mjs` 和 `test-skills-thesis-live.mjs`，用于追溯旧首页和旧隔离服务的检查。

当前可用入口见[脚本说明](../../../scripts/README.md)。不要把历史输入补进正式工作区，也不要批量运行这些脚本。

脚本保留原始内容与旧相对导入；需要追溯执行时，应先在隔离环境复原原路径和对应输入，不直接运行归档位置的脚本。

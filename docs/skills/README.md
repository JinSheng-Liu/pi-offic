# 文档排版 Skill

产品使用一份 [docx-formatting](docx-formatting/SKILL.md) 指导 Agent。配套模板在 [templates](docx-formatting/templates)，论文、合同、公文、报告和技术文档按需读取一份。内置模板描述区域与保护项，具体格式值来自用户要求和所选样板。[案例](docx-formatting/references/cases.md)供维护者查阅。

文档程序执行排版、验证写入结果和管理修订版本。

模型侧工具为 `inspect_document`、`apply_formatting` 和 `verify_formatting`。每次调用传入 `request`，在其中用 `operation` 选择当前任务开放的操作，用 `input` 传对应的结构化参数。读取文档时可在 `input.profile` 指定所需的文档类型模板。

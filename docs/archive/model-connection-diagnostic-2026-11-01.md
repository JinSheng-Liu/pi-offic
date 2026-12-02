# 模型连接诊断（2026-11-01）

## 结论

当前配置可用。使用当前源码在独立临时后端运行真实文档读取、格式分析及最终回复成功，历史 Connection error 未复现，根因尚未确认。本次不能作为原故障修复或产品全部稳定的证明。

## 测试方法

从 .env 读取模型配置，不记录密钥、认证头或请求正文。将用户提供的党政机关公文_无格式版.docx 导入临时数据目录；要求模型依次调用 inspect_document、analyze_formatting 并回复，不修改文档。测试后删除临时目录，不重启用户的 5173 服务。

执行命令：

```powershell
node --env-file=.env --import ./vendor/pi/packages/coding-agent/src/experimental/source-resolver.ts scripts/diagnose-model-connection.mjs ./redacted-sample.docx
```

## 实际结果

命令退出码 0，passed 为 true。产品收到两次工具调用的开始/结束事件、文本事件和 done，无 error 事件。

| 请求 | 请求体字节 | HTTP 状态 | 耗时 |
| --- | ---: | ---: | ---: |
| 第一轮 | 7112 | 200 | 6016 ms |
| 第二轮（包含工具结果） | 23477 | 200 | 7507 ms |
| 第三轮（最终回复） | 28540 | 200 | 6669 ms |
| 最后请求相同载荷直接重放 | 同第三轮 | 200 | 6477 ms |

直接重放收到 [DONE]。SDK 消费流后取消底层读取，被标为 cancelledByConsumer；产品同时正常发出 done，不应将此单独判定为网络失败。诊断脚本已经修正对取消后关闭流产生 TypeError 的误报。

机器可读记录：data/validation/connection-diagnostic.json。

## 限制及剩余事项

- 新建临时会话，不包含历史失败会话的全部上下文。
- 本轮只验证读取与格式分析，不覆盖写入、导出或浏览器编辑器交互。
- 独立进程使用当前源码，不证明用户已启动的 5173 进程加载了最新代码。
- 历史错误只保留 Connection error，缺少当时的底层连接原因；现有证据不足以区分网络、上游代理或客户端传输故障。
- 尚未修复或确认历史连接中断的根因。需要失败发生时的脱敏连接阶段信息才能进一步定位，不能以本轮成功替代这一证据。

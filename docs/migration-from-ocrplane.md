# 从 OcrPlane 迁移

本次没有修改 asharca/OcrPlane，没有复制其运行时文件，没有读取或迁移生产 SQLite、账户数据、密钥和上传目录。

目前只建立新架构与迁移目标。OCR 迁移应作为独立阶段执行，而不是把旧 tasks 表改名后直接复用。

迁移映射：

- 原始文件 → assets（保留哈希和所属账户）。
- OCR 任务 → tasks.operation=document.parse。
- result_md/content_list/pages → 专门的文档产物协议与文件。
- provider/model/识别设置 → 任务冻结配置。
- 旧任务 ID → 显式 legacy mapping，以便幂等重复导入。
- 原用户与 API Key → 单独设计映射与认证迁移，不直接复用未经验证的散列或凭据封装。

保留 OcrPlane 的正常服务。先在备份副本上运行迁移，核对任务数量、文件完整性、页面坐标、下载授权与缓存隔离，再考虑切换流量。

未知归属或缺失文件不能静默赋给第一个管理员；应记录为需要人工处理的迁移错误。

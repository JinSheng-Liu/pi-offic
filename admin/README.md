# 文序管理后台

独立的 Vue 管理前端。账户 API 与数据库仍由项目根目录的 server/accounts 服务负责。

## 构建和部署

在 admin 目录运行：

    npm run build

产物位于 admin/dist/。项目根目录的 npm run build:admin 等价。账户服务从这个目录提供 /admin/、/admin/login、/admin/users 和 /admin/users/:id。部署时先按 [服务器配置说明](../README.md#部署到账户服务器)准备 MySQL 与 HTTPS，再通过账户服务的 HTTPS 地址访问；前端产物可以独立构建，然后复制到服务器项目的 admin/dist/ 目录。数据库密码和模型密钥填在服务器环境中，无需任何前端配置文件。

## 代码组织

- src/router.ts：后台路由、登录检查和深链接跳转。
- src/layouts/：后台导航、会话和页面布局。
- src/pages/：管理员登录、运营概览、用户列表、用户详情及积分流水。
- src/api/：后台 API 调用和数据类型。
- src/composables/：登录状态，以及请求的加载、错误和过期处理。
- src/styles/：后台独立样式。

# 铸己 Web 管理后台

用 React、TypeScript 和 Vite 管理健身 App 的用户、训练、AI 排程、挑战与系统运行。管理员通过配套 FastAPI 服务认证。

## 本机启动

1. 从项目根目录运行 npm ci，使用符合 package.json 要求的 Node.js。
2. 把 .env.example 复制为 .env.local。将 ADMIN_BACKEND_URL 指向自己的 API。默认连接本机 Docker 后端 http://127.0.0.1:18080。
3. 执行 npm run dev，访问 http://127.0.0.1:5173。Vite 将 /api 代理给后端。
4. 先在后端使用 python -m app.manage create-admin 创建自己的管理员账户，再用于登录。邮箱和密码由操作者自行设置。
5. 执行 npm run build 检查类型并构建 dist。生产环境由自己的 HTTPS 反向代理提供静态页面，并将 /api 转发到后端。

若要在 HTTPS 预览下验证管理员行为，可配置 ADMIN_TLS_DIR，使其指向本机 TLS 目录。该目录使用本项目 Vite 配置要求的证书文件名，证书和私钥保留在本机。

## 验收入口

依次检查概览的时间范围、用户分页、训练分析下钻、AI 效果、挑战成员详情和运维筛选。涉及账号的操作在独立开发数据库验证。前端使用构建时配置和同源代理，模型密钥由后端单独管理。

## 授权

本仓库的项目自有代码按 [MIT 许可证](LICENSE) 授权。「铸己」名称、Logo 和主题素材的使用条件见[品牌与素材授权说明](BRANDING.md)。

# 铸己 FastAPI 后端

提供账号认证、计划同步、Agent 草案、约束排程、滚动调整、分享、挑战和运营统计。使用 FastAPI、MySQL、SQLAlchemy、Alembic 和 OR-Tools。

## Docker 本地开发

1. 将 .env.example 复制为 .env.compose。
2. 在复制出的本机文件里设置 AUTH_JWT_SECRET、DB_PASSWORD 和 MYSQL_ROOT_PASSWORD。签名密钥使用独立的随机值，例如用 python -c "import secrets; print(secrets.token_urlsafe(48))" 生成。邮件和模型配置按需填写。
3. 执行 docker compose --env-file .env.compose up -d --build。
4. 打开 http://127.0.0.1:18080/health 和 /ready 检查服务和数据库。开发环境的交互接口文档位于 /docs。
5. 执行 docker compose --env-file .env.compose exec api python -m app.manage create-admin 你的管理员邮箱，按终端提示设置密码。管理后台登录使用这个独立管理员入口。

## 直接运行

使用虚拟环境安装 requirements.txt。在 .env 里配置自己的开发 MySQL 连接。对开发数据库执行 alembic upgrade head，再通过 python -m uvicorn app.main:app --host 127.0.0.1 --port 18080 启动。测试使用独立数据库，详见测试文件的环境要求。

## 示例与运行记录

app/seed_*.py 用于本机展示，使用合成账号，默认由操作者显式执行。公开文档里的数据库、SMTP、模型 API 和管理员账号均由部署者自行配置。运维脚本及指标说明见 [ops/README.md](ops/README.md)。

## 授权

本仓库的项目自有代码按 [MIT 许可证](LICENSE) 授权。「铸己」名称、Logo 和主题素材的使用条件见[品牌与素材授权说明](BRANDING.md)。

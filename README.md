<p align="center">
  <img src="fitness-plan-admin/src/assets/fitplan-icon.png" alt="铸己 App 图标" width="88" height="88">
</p>

<h1 align="center">铸己 Zhuji</h1>

<p align="center">制定你的训练计划，记录真实表现，再按反馈调整。</p>

<p align="center">
  <a href="https://fitplan.yuanbaobenyuan.cn/product/">产品官网</a>
  · <a href="https://fitplan.yuanbaobenyuan.cn/product/details.html">功能图解与使用教程</a>
  · <a href="https://github.com/lxy665/zhuji/releases">Android 下载</a>
  · <a href="https://fitplan.yuanbaobenyuan.cn/">Web 管理后台</a>
</p>

铸己把训练目标、日历排程、逐动作记录和训练反馈放在同一条流程里。想先体验可以用游客模式安排和记录训练。需要换设备同步、分享目标或参加训练挑战时，可以注册邮箱账号。上方的 Web 管理后台供管理员登录使用。

## 账号和版本更新

在「设置 → 账号」管理个人资料、云同步和本机快捷登录。最多保存五个账号，切换时由服务端验证会话，退出当前账号会清除对应的快捷登录。

管理员可在「版本发布」上传正式签名的 APK、填写版本号与更新说明。上传时可以切换后台菜单，请保留当前标签页。下载期间可查看进度、文件大小和校验状态。App 在前台检查新版本，用户也可以在「设置 → 关于」手动检查。安装前会核对文件摘要、应用包名和签名，最后由 Android 系统确认。

自行部署时，请为 API 容器配置可写的持久目录 `FITPLAN_APK_DIR`（默认 `~/.fitplan-apks`），并将其纳入备份。下载地址使用 App 配置的 HTTPS API。发布版本号应与安装包一致，复用已有文件仅适合临时验证提醒，测试后请撤回。当前推送的版本可以撤回，官网将切回上一正式版，已安装的客户端不会降级。已撤回版本高于当前推送版本时，可沿用原包重新发布，或填写相同版本号并上传替换包。发布和撤回记录存放在同一持久目录。已经安装同版本的用户不会收到同号更新，修复已分发的应用请提高版本号和 Android versionCode。

## Android App 能做什么

| 你想做的事 | 在铸己怎么做 |
| --- | --- |
| **从一个目标开始** | 在「今日」点「帮我安排训练」，用对话提供可训练日期、单次时长、器材和偏好，预览后加入日历。 |
| **把实际训练记下来** | 按动作记录组数、次数、负重或时长，使用训练和组间计时。计划与实际完成记录分别保存。 |
| **时间或状态变了** | 反馈漏训、疲劳、可用时间等变化，先查看调整范围和前后差异，再确认更新未来场次。 |
| **回顾训练趋势** | 查看完成情况、热量消耗估算和周报。 |
| **把计划发给朋友** | 分享选中日期的训练，或者和朋友参加周期挑战，比较训练场数和训练容量。 |

**第一次使用**：从「Android 下载」进入 Releases，在 Assets 里下载安装包。打开 App 后选择游客或邮箱登录，再从「今日」创建第一份训练安排。

## 项目结构

| 目录 | 用途 | 技术 |
| --- | --- | --- |
| [fitness-plan-app](fitness-plan-app/README.md) | Android 训练 App，包含计划、日历、实际记录、统计、目标和分享 | Expo、React Native、TypeScript |
| [fitness-plan-admin](fitness-plan-admin/README.md) | 管理后台，包含用户、训练分析、AI 效果、挑战和系统运维 | React、TypeScript、Vite |
| [fitness-plan-backend](fitness-plan-backend/README.md) | 认证、云同步、Agent 草案、约束排程与运营统计 | FastAPI、MySQL、Alembic、OR-Tools |
| [product](product/README.md) | 产品介绍、教程与正式版下载 | HTML、CSS、JavaScript |

四个模块放在同一个仓库里，各自安装依赖和构建。App 的本地训练流程支持游客使用。邮箱登录、云同步及后台管理需要连接后端。模型调用和发信功能需要部署者配置自己的服务。

## 本地启动

下面命令以 Windows PowerShell 为例，从仓库根目录开始。使用 Docker Desktop 运行后端，使用符合各前端 package.json 要求的 Node.js 版本。

### 1. 启动后端

```powershell
Set-Location fitness-plan-backend
Copy-Item .env.example .env.compose
```

在自己的 `.env.compose` 中设置 `AUTH_JWT_SECRET`、`DB_PASSWORD` 和 `MYSQL_ROOT_PASSWORD`，然后启动：

```powershell
docker compose --env-file .env.compose up -d --build
curl.exe -fsS http://127.0.0.1:18080/ready
```

如需登录管理后台，用自己的邮箱创建管理员。命令末尾的邮箱是占位示例，请替换：

```powershell
docker compose --env-file .env.compose exec api python -m app.manage create-admin admin@example.com
```

### 2. 启动管理后台

另开一个终端，从仓库根目录运行：

```powershell
Set-Location fitness-plan-admin
Copy-Item .env.example .env.local
npm ci
npm run dev
```

默认页面为 [http://127.0.0.1:5173](http://127.0.0.1:5173)，本机 API 代理默认指向 `http://127.0.0.1:18080`。登录时使用上一步创建的管理员。构建发布文件可运行 `npm run build`。

### 3. 启动 App

另开一个终端，从仓库根目录运行：

```powershell
Set-Location fitness-plan-app
npm ci
npx expo start --web
```

Web 预览可先用游客检查日历、手动计划、训练记录和统计。Android 原生开发参照 [App 构建说明](fitness-plan-app/README.md#android-构建与验证)。连接本机 Docker 后端时，Android 模拟器使用 `http://10.0.2.2:18080`。连接真实手机时，把 App 的 `EXPO_PUBLIC_API_BASE_URL` 设为手机可达的 API 地址。配置在本机环境文件中完成，客户端公开变量只放服务地址。

## 配置与数据

- 各模块的 `.env.example` 是配置模板。数据库密码、管理员密码、邮件授权码、模型密钥和签名材料由部署者管理。
- 后端示例数据脚本用于独立开发环境。App 与管理员账户各使用对应入口。
- 安装包、运行数据库、生产证书和备份保存在部署或发行环境。

## 许可证

本项目自有代码以 [MIT 许可证](LICENSE) 授权。App 的 Expo 模板版权说明见 [App 许可证](fitness-plan-app/LICENSE)。铸己名称、Logo、启动图与主题图适用单独的[品牌与素材授权说明](BRANDING.md)。

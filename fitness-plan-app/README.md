# 铸己 Android App

本地优先的健身训练计划应用，包含日历、实际训练记录、统计、AI 助教、目标排程、分享和挑战。游客可在本机使用基础训练功能。邮箱登录和云同步需要配套的 FitPlan 后端。

## 本地运行

1. 安装 Node.js 与 Android SDK。根据 Expo SDK 和 Gradle 配置安装对应的 JDK、Android 平台工具和 NDK。
2. 在仓库根目录运行 npm ci。执行 npx expo start --web 可浏览页面，原生能力需要 Android 开发构建。
3. 启动配套后端。把 .env.example 复制为 .env.local，按测试环境配置 EXPO_PUBLIC_API_BASE_URL。Android 模拟器通过 http://10.0.2.2:18080 访问本机 Docker 后端。实际手机使用自己的可达 HTTPS API。使用局域网 HTTP 开发时要传入 Gradle 属性 fitplanLanHost，并启用相应的开发服务访问范围。
4. 启动后可用游客模式验收日历、手动计划、训练记录和统计。目标对话按 App 内提示配置自己的模型服务。官方发布不包含在本仓库配置中。

EXPO_PUBLIC_ 开头的变量会进入客户端包，只填服务地址。网页预览默认访问同源 /api。要在 Web 调试邮箱功能，需要本地代理或自行配置允许跨域的后端地址。

## Android 构建与验证

在 android 目录运行 Windows 的 gradlew.bat :app:assembleDebug。工程不附带本机调试密钥库。如 Gradle 需要 android/app/debug.keystore，可使用自己的标准 Android 调试密钥库，或用 JDK 的 keytool 生成。

```powershell
keytool -genkeypair -keystore android/app/debug.keystore -storepass android -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US"
npx tsc --noEmit
node --test tests/*.test.mjs
```

上述命令从仓库根目录执行，生成的调试密钥库仅在自己的设备使用。正式发行由维护者用自有证书签名。

## 目录

- src/app 为 App 页面和导航。
- src/components 为日期、输入、弹窗和玻璃界面组件。
- src/lib 为状态、存储、训练统计和同步。
- android 为 Android 工程，tests 为本地回归测试。

## 授权

本仓库的项目自有代码按 [MIT 许可证](LICENSE) 授权。Expo 模板的原版权声明保留在 LICENSE 中。「铸己」名称、Logo 和主题素材的使用条件见[品牌与素材授权说明](BRANDING.md)。

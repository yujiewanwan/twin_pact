# Twin Pact 4.4.1 · 聊天创建和调整双人约定

[Mac 隔离预览与 AI 配置](docs/MAC-4.4.1.md) · [设计依据](docs/DESIGN.md) · [离线验收脚本](verify-441.sh)

## 启动

后端只运行 Java 21。用 JDK 21 与 Maven 构建一次，随后可以单独运行 JAR。已有新版依赖缓存时，在仓库根目录运行以下命令。首次构建如缺少缓存，允许访问 Maven Central 时将 `mvn -o package` 改为 `mvn package`。新目录用于隔离试用数据。

```sh
mvn -o package && trial=$(mktemp -d) && java -jar target/twin-pact-4.4.1.jar \
  --server.address=127.0.0.1 --server.port=8441 --pact.database="$trial/trial.sqlite" \
  --pact.model.provider=local --pact.model.port=0
```

浏览器打开 http://127.0.0.1:8441/ 。本示例关闭 AI，只能体验无需模型的功能。创建约定需另按 Mac 指南配置。网页由 Spring Boot 提供，浏览器执行 JavaScript。启动 JAR 无需 Node、Python 或另一个网页服务。

## 目录

| 路径 | 用途 |
| --- | --- |
| [src/main/java/pact](src/main/java/pact) | Spring Boot 入口 TwinPact、业务、SQLite、Spring AI |
| [src/main/resources](src/main/resources) | 应用配置和数据库结构。static 下的 HTML、CSS、JS 与插图打包到 JAR |
| [src/test/java/pact](src/test/java/pact) | Maven 运行的 Java 测试 |
| [tests](tests) | js 放浏览器计算逻辑测试，python 放假服务、接口、浏览器和迁移验证 |
| [docs](docs) | Mac 配置、产品设计、依赖说明与版本清单 |

运行环境为 Java 21、Spring Boot 4.2.1、Spring AI 2.1.1、OpenAI SDK 5.12.1 和 SQLite JDBC 3.55.0.0。详见[依赖说明](docs/dependencies.md)与[版本清单](docs/dependency-versions.csv)。

## 创建与改期

- 配对后打开「＋ 新约定」或「商量调整」。用文字或语音转写描述目标，输入修改，按需追问。没有本地规则生成、表单创建或日期时间选择按钮。服务缺失或响应异常时会阻止生成，保留原输入，允许主动重试。
- 新建与改期采用 chat-v2。Spring AI 生成结构化变更和澄清意图，程序检查字段、时间、时区、原话依据和身份，用固定文案显示问题与七日预览。ScheduleEdit 和 WeekdayEdit 用作校验，不能独立创建约定。输入与模型建议矛盾时会要求重试或澄清。中文校验覆盖有限，动作尽量用简短原文。复杂合句可分轮表达。
- 默认一份每周重复的安排。时长可明确说“不设时长”。聊天中可约定奖励和未完成处理，默认鼓励、补做和协商。已有约定的奖励条款在改期时保留，不自动给模型。提醒、周报和习惯统计仍可独立工作。没有自动写入外部日历。
- 文字和录音授权彼此独立。浏览器只允许明确的设备端中文识别，或在用户逐段同意后上传给配置的转写服务。语音录入与打卡音视频附件完全分开。实际条件、费用、数据边界和移动设备 HTTPS 要求见 Mac 说明。
- 只在设备会话通过校验后接受该设备的完整预览编号。旧 suggest 接口停用，手工 propose 仅保留针对已生效约定的结束提议。确认接口不接受替换字段。服务器内存中最多保存 512 个预览快照，30 分钟后失效，过期项在后续写入时清理，重启后失效。快照包含草稿、约定条款及去重编号，不存原始对话或录音。浏览器关闭对话时清空聊天，不能撤回已发请求。预览确认只生成待同意提议。伙伴单独批准后才生效。手动打卡、共享和确认继续分开。
- 启用官方模式只需现有配置，端点固定为 api.openai.com 的 /v1/chat/completions 和 /v1/audio/transcriptions。密钥只由 Java 进程读取。录音使用 gpt-4o-mini-transcribe。应用不把密钥给浏览器。仅自动化测试在明确启用 local-transcription 的情况下使用服务器本机假服务。

## 离线构建与测试

在已具备 JDK 21、Maven 依赖缓存、Node、Python 3.12、Playwright、Pillow 和 /usr/bin/chromium 的环境中执行。音视频验收还需已有 FFmpeg 和 ffprobe。Java 版图片运行不依赖 Pillow。精简 JDK 如缺少 ct.sym，可设置 MVN 指向已有的 Maven 包装脚本，附加 -Dmaven.compiler.release= -Dmaven.compiler.source=21 -Dmaven.compiler.target=21。

```sh
sh verify-441.sh
```

脚本使用临时数据库、虚构账号和本机假模型，检查 JAR 资源、聊天创建与更正、双人审批、提醒、媒体权限和重启。测试截图写入 target/screenshots/。Python 只在测试时使用。

- weekday_e2e.py 和 edit_e2e.py 检查模型提案、服务端校验与页面预览是否一致，包括星期编码、执行人、时间歧义与重试。
- migration_check.py 直接构造旧 SQLite 格式的虚构记录，验证 Java 对会话、打卡和奖励的兼容性。
- 如需验证 Boot 3 到 Boot 4 的升级，参见[跨版本测试](docs/dependencies.md#复验)。

## Java 实现

- [TwinPact.java](src/main/java/pact/TwinPact.java) 提供 Spring MVC 入口、同源校验、请求大小和响应头策略。静态资源白名单见 pom.xml。
- [Store.java](src/main/java/pact/Store.java) 使用 SQLite JDBC、写事务、请求去重、一次性连接码、90 天 HttpOnly 会话和设备撤销。服务端用摘要匹配会话。未提供密码找回、恢复最后一个设备、存储配额或全户删除。
- [Rules.java](src/main/java/pact/Rules.java) 校验约定、双方确认、调整、打卡、补做、鼓励、陪伴和奖励。应用按空间时区计算。原有奖励与打卡保留。每个任务每天最多一份邀请。
- [Media.java](src/main/java/pact/Media.java) 用 Java ImageIO 重绘 JPEG、PNG，并清除原始元数据。原图最多 3 MiB、1600 万像素、单边 8192，输出最长边 1440。HEIC 不直接支持。Java 版不需要 Pillow。可选音视频沿用本机 FFmpeg 和 ffprobe，缺少 fd、libx264、AAC 等能力会关闭上传。WAV、M4A、MP4 最长 30 秒、8 MiB，限支持的编码。转码期间使用本机临时文件，正常完成或失败后清理，异常断电可能有残留。所有附件须主动确认，仅配对双方登录设备可读，上传者可删。删除不影响打卡和奖励，不会撤回外部副本。
- [Reminders.java](src/main/java/pact/Reminders.java) 生成七天 ICS 快照，不包含昵称或任务标题。系统导入、后台推送和手表未验收。没有自动识别或自动打卡。

# Twin Pact 4.4.1 依赖升级

本次从整理版 85c23855 开始，保持项目版本、启动参数、静态资源和 SQLite 表结构。新旧 JAR 的文件名相同，使用独立目录和新的预览数据库。

## 核对范围

[清单](dependency-versions.csv)按构建环境日期 2026-12-27 记录一次 Maven Central 核对，包含 dependency:tree 中的 97 项依赖（64 compile、5 runtime、28 test）、Boot 父 POM 和 6 个使用的构建或审计插件，另列重打包工具。每行附该坐标的 XML 地址，metadata_utc 为上游元数据更新时间。仅在同一坐标内比较，排除预览、里程碑、候选版、快照和旧 JDK 变体。android-json 使用该坐标的正式发布后缀 vaadin1。固定版本，后续新发布不会自动进入项目。

JAR 内有 64 个库。6 个 Spring Boot 聚合 starter 没有独立打包，Boot 插件增加了 jarmode-tools。清单不枚举构建插件自身的内部依赖、未启用的 BOM 条目或操作系统工具。

## 兼容性

- Boot 3.5.10 升至 4.2.1，使用 Web MVC starter 和 Spring Framework 7.1.1。保持 Java 21。应用代码迁至 Jackson 3.3.1，保留重复字段与尾部内容拒绝测试。OpenAI SDK 私有编解码路径依赖 Jackson 2.23.1，两个命名空间并存。不要全局删除 Jackson 2。
- [Spring AI OpenAI 2.1.1 POM](https://repo.maven.apache.org/maven2/org/springframework/ai/spring-ai-openai/2.1.1/spring-ai-openai-2.1.1.pom) 指定 SDK 4.101.0。直接覆盖为 5.12.1 后，假服务响应触发 ChatCompletion.choices() 的 NoSuchMethodError。SDK 5 把该返回类型从 List 改成 Optional。4.119.0 对照组通过，但未作为交付版本。
- 使用 [Spring AI Model 2.1.1](https://repo.maven.apache.org/maven2/org/springframework/ai/spring-ai-model/2.1.1/) 的 ChatModel、Prompt、ChatResponse 和 [OpenAI SDK 5.12.1](https://repo.maven.apache.org/maven2/com/openai/openai-java-core/5.12.1/) 请求与响应类型。自有 OpenAiChatAdapter 只处理当前需要的同步文本对话，不实现流式输出或工具调用。保留应用原先的受限 HTTP 传输，官方请求使用 max_completion_tokens，回环假服务仍使用 max_tokens。拒答、截断、未知结束原因不进入草稿。语音仍经原独立授权和传输路径。
- SQLite JDBC 3.49.1.0 升至 3.55.0.0。仅用临时库做回归。升级对 Boot 默认管理的部分依赖做了显式覆盖，测试证明的是当前项目的覆盖场景，不代表上游认证所有组合。
- [Pillow](https://pypi.org/project/Pillow/) 和 [Playwright](https://pypi.org/project/playwright/) 仅用于测试。tests/python/requirements.txt 记录本次核对的稳定版。未安装新工具，当前机器实跑 Pillow 13.0.0 和 Playwright 1.62.0，未实测 Playwright 1.66.1。Java、Maven、Node、Python、媒体工具和浏览器沿用已有环境。

## 复验

使用已有依赖缓存和项目 README 所列测试工具，在仓库根目录执行以下命令。首次构建如未缓存新版 Maven 依赖，需要按项目授权从 Maven Central 获取。旧 Mac 启动器固定了原 JAR 校验值，不应混用旧启动器和新 JAR。

```sh
unset OPENAI_API_KEY
mvn -o dependency:tree -DoutputFile=target/dependency-tree.txt
sh verify-441.sh
```

使用可信的旧版整理包做额外跨版本回归时，运行 `python3 tests/python/boot_upgrade.py /path/to/old/twin-pact-4.4.1.jar`。脚本在临时目录创建虚构数据，先用旧版操作，再用新版本核验和重启。仅传入可信的旧 JAR，切勿传入数据库。

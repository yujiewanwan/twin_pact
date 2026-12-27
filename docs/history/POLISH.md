# Twin Pact v3 · 陪我一下

> 历史资料。当前版本请看 [项目首页](../../README.md)。旧服务和演示在 `legacy/python/`，网页在 `src/main/resources/static/`，旧测试命令以 `tests/python/` 为工作目录。历史截图与结果仅对应当时版本，旧页面流程未适配 4.4.1。

想象晚上练琴时，孩子只想让你听听刚学会的两小节。她可以从任务里点「陪我一下 → 听我弹一段」。你在电脑上看见邀请，能说现在、晚点或今天不方便。两个人都愿意记下这次陪伴，就各自确认一次。她可以独立完成打卡，无需录下客厅的声音。

用户视角是基于需求的设计判断。没有招募孩子或家庭试用，便利性以可观察的操作、尺寸和状态描述。20 轮是连续的代码迭代，每轮运行 JS 语法检查和 Python 编译，集中执行功能回归。没有把 20 轮当成 20 次完整用户研究。

|轮|使用者为什么需要|产品判断与实际改动|方便程度、取舍与复查|
|---|---|---|---|
|01|孩子打开也有熟悉的画面|原创山谷插画、双环标志，保留中性昵称|图片随服务本地加载，增加约 2.7 MB。看桌面截图|
|02|手机单手切页，电脑常驻使用|手机底栏留安全区，电脑顶栏常规导航|三个页面直接切换，手机底栏占用一些高度。看两端截图|
|03|想知道有没有一起坚持|首页按共同日期计数，各自按完成项数展示|当天各一次算共同一天，不用比较散步与练琴的次数。看平板截图|
|04|重复站立容易忘记哪次做过|任务图标、当前时段、分段进度|看数字和分段就能区分 6/9 与整项完成。看手机截图|
|05|平常不想上传附件|放大「我完成了」，弱化媒体按钮，调整手机插画裁切|一次点击打卡。分享仍需额外选择和确认。见 e2e、race|
|06|伙伴码和自己手机的码容易弄混|入口区分昵称要求，空列表按本人或伙伴预选执行人|新建时少选一次身份。见 companion_e2e 和 e2e|
|07|不希望收到反复催促|本人才能发起，每项每天一次，仅限任务当天|收回后当天该项不能重发，跨日不能补回应。见 test_companion|
|08|练琴和英语需要不同帮助|按任务优先展示听琴、问答或散步，保留通用选项|两次点击发出，不用打字或录音。见 companion_e2e|
|09|忙时难立即参与|首页集中展示邀请，提供现在、晚点和谢绝|一键回应。「晚点」要自己再联系，未设闹钟。见手机截图|
|10|想记住一起做过的事情|双方确认才出现共同回忆，独立于个人完成和奖励|每人多点一次，仅用于留念，完全可跳过。见足迹和权限测试|
|11|练习中不想频繁看钟|从标题建议分钟数，可改 1–90，允许暂停|计时结束需另点打卡，不检测声音。见计时截图|
|12|不小心刷新不想重来|标签页保存倒计时，恢复时检查任务、身份和日期|同标签刷新能恢复。无跨设备计时同步。见 companion_e2e|
|13|重复填时间很麻烦|常用安排快捷按钮，提交前实时显示执行人、时间、奖励|选练琴能填好时间和内容，仍要核对。见编辑截图和草稿断言|
|14|担心调整后忘了原约定|待确认的修改卡展开旧规则并显示新安排|不用回找原条目，长条款会增加滚动。查看约定页，变更生效见 regression|
|15|孩子想看看这周做了什么|近七天双行日历，日期有记录就打勾|空白日只标点，不区分休息或未做。见足迹截图|
|16|看不懂周奖励还差多少|当天任务显示本周完成天数和目标|不用自行数打卡，整天完成才累计。见 companion_e2e、test_v2|
|17|希望表扬得具体一点|保留一键鼓励，提供努力、分享、再试的固定短句|换句需两次点击，伙伴选择，不让模型代说。见 test_companion|
|18|同步打断正在读的内容|保存展开的小结、其他时段和可匹配的键盘焦点|伙伴鼓励到达，已展开的小结仍打开。见 companion_e2e|
|19|手机上三个回应按钮曾分成两行|统一操作行，调平板卡片间距，给底栏留滚动空间|390 宽下三项同排，320 允许换行。见截图、regression|
|20|打开预览受限，也想快速体验|单文件嵌图，双身份切换，刷新重置|离线可试，权限和同步需本地服务验证。见 demo.py、companion_e2e|

## 复查入口

[手机](screenshots/phone.png) · [平板](screenshots/ipad.png) · [电脑](screenshots/desktop.png) · [专注](screenshots/timer.png) · [编辑](screenshots/editor.png) · [足迹](screenshots/history.png)

[命令输出](../reports/verification.txt) · [运行指南](../../README.md) · [验收条件](ACCEPTANCE.md) · [已有产品的机制与资料](../DESIGN.md)

以下为各轮工作文件拼接内容的 SHA-256 前 12 位，供区分检查点。前 19 轮按 index.html、style.css、app.js、model.py、server.py 顺序，第 20 轮另含 demo.py。仅最后版本随包交付。这些标识不能用于还原中间版本。

```
01  Valley identity  56e0a52f87de
02  Reachable tabs  dba841bd303f
03  Shared days and independent counts  1e55712004ca
04  Task recognition and time slots  b6d535dca9bf
05  Mobile composition and action hierarchy  6f0c75a43188
06  First use and personal shortcuts  0778c333543d
07  Bounded pair invitations  9300d0d211b1
08  Invite by activity without recording  804f72f54e6c
09  Two-way companion inbox  b071c9f6cb0c
10  Keep shared moments separate from proof  80555d042af5
11  Local practice clock  205d7893efb6
12  Recover timer across reloads and isolate identity  91fa7df60197
13  Quick plans and live review  38d3882287c7
14  Explicit old terms when renegotiating  b0ffe5a8d023
15  Seven day marks and noncompetitive progress  07795cc8fefa
16  Explain weekly reward progress  bcbd0fe07e6a
17  Specific effort acknowledgements  ac902675c5dd
18  Stable reading and keyboard position during sync  0abac2eb4fb7
19  Responsive invitations, tablet typography and focus  7bfbb6d6f6f4
20  Standalone role switching preview  bf85ec559e94
```

# Site Visit Copilot：视频脚本

**完整版 4:53.8**（按 Reonic 想看的演示内容编排）｜**短版 1:59.2**（比赛总规则要求的 2 分钟视频）｜1920×1080，30 fps｜配音：Kokoro 男声 `am_liam`，语速 1.0

> **一句话：Get it right on the first visit. The model proposes. Code decides.**

## 怎么才有冲击力

**用真实发现来打动人，不靠编出来的百分比。** 评委可以在产品、GitHub 或 Quality 页面里核对测试结果。

1. **前 15 秒就是石棉屋顶：** 对话里没人提到，AI 却在照片里发现了。
2. **最容易记住的故事：** 一家人说没有电动车，顾问却说 "I'll put a wallbox in anyway"，而照片里已经有一个充电桩。
3. **用 13/13 证明，也主动展示 1 处错误：** 敢让人看到错误，测试结果才更可信。
4. **多用真实画面：** 产品功能用录屏；Remotion 只做示意图、数字和转场，**不要重画产品界面**。

## 完整版分镜

旁白只在 `video/narration.json` 里改。每段旁白后的停顿是特意留给画面、App 提示音或录音原声的，**别叠加背景旁白**。

### 1. 开场：石棉 · 0:00.0–0:15.3 · `01_hook`

> Imagine an installation crew arriving at a house, and having to stop. There may be asbestos on the garage roof. During the visit, nobody said a word about it. But the warning was there all along, in one photo. Site Visit Copilot finds it, before the crew is booked.

- **画面：** **实拍/图片**：从空镜慢慢推近 Fischer 的波纹屋顶照片，说到 "one photo" 时停住，再叠上真实的风险提示。
- **屏幕文字：** `Suspected asbestos`，结尾 `Site Visit Copilot`，角落小字 `Fictional test visit`
- **时间：** 旁白 14.5 秒，停顿 0.8 秒；从第 0 帧开始，共 459 帧

### 2. 为什么做 · 0:15.3–0:29.3 · `02_problem`

> The energy transition isn't short of customers. It's short of installer time. Every second visit, and every hour spent copying notes into a checklist, is time not spent installing. So we built one thing. Get it right, on the first visit.

- **画面：** **Remotion**：照片、备注、清单堆成一摞 → 收成一条线：房子 → 质检 → 规划。
- **屏幕文字：** `Get it right on the first visit`
- **时间：** 旁白 13.4 秒，停顿 0.6 秒；从第 459 帧开始，共 420 帧

### 3. 语音引导拍照 · 0:29.3–0:43.1 · `03_capture`

> It starts in the house, with our iPhone app. Gradium tells you what to capture next. So you look at the house, not at the screen.

- **画面：** **iPhone 录屏**：打开 Neumann，点 Next photo。旁白说完后**留 7 秒播放 Gradium 的真实提示音**。
- **屏幕文字：** `Voice: Gradium`
- **时间：** 旁白 6.8 秒，停顿 7.0 秒；从第 879 帧开始，共 415 帧

### 4. 当场检查照片 · 0:43.1–0:54.3 · `04_check`

> Then Gemini checks each photo against the checklist. Glare? Wrong subject? Something missing? You find out while you're still there, not back at the office. And if you get it wrong, one tap undoes it.

- **画面：** **iPhone 录屏**：拍一张不合适的照片 → 橙色提示 → **Retake now**，再拍一张，点 **Undo**。AI 检查约需 11 秒，等待部分可以剪短。
- **屏幕文字：** `Checked by Gemini`，剪短等待时加 `Wait shortened`
- **时间：** 旁白 10.3 秒，停顿 0.8 秒；从第 1294 帧开始，共 334 帧

### 5. 实时文字和翻译 · 0:54.3–1:07.8 · `05_talk`

> Once everyone agrees, one tap records the conversation. Words appear as people speak. German becomes English, live. And you can keep taking photos.

- **画面：** **iPhone 录屏**：打开 Everyone has agreed → Start recording → 用德语说："Wir möchten einen Batteriespeicher, aber keine Wallbox." 等原文和译文出现，再回去拍照。旁白后留 4.5 秒。
- **屏幕文字：** `German → English, live`
- **时间：** 旁白 9.0 秒，停顿 4.5 秒；从第 1628 帧开始，共 405 帧

### 6. 离开前检查 · 1:07.8–1:16.1 · `06_leave`

> Before you leave, the app compares everything, and shows what's still missing. A second trip can become one more photo.

- **画面：** **iPhone 录屏**：Check and finish → Before you leave，给缺失项一个特写。
- **屏幕文字：** `Still missing`
- **时间：** 旁白 6.8 秒，停顿 1.5 秒；从第 2033 帧开始，共 249 帧

### 7. 清单自动填写 · 1:16.1–1:31.8 · `07_fills`

> Back at the office, the checklist has filled itself. Photos are in their slots, and answers come with evidence. Don't trust the A.I.? Good. Click a sentence, and hear it for yourself.

- **画面：** **网页录屏**：打开 Becker，快速翻过几个已填好的部分 → Recordings → 点一句话。旁白后**留 6 秒播放录音原声**。
- **屏幕文字：** `Answer → evidence`
- **时间：** 旁白 9.8 秒，停顿 6.0 秒；从第 2282 帧开始，共 472 帧

### 8. 什么资料都能放 · 1:31.8–1:46.5 · `07b_materials`

> And nobody has to prepare special files. Drop in a bill, a P.D.F., an email, or a recording. Gemini reads it, and works out what it is. In one test email, we hid a fake instruction to change the main fuse. It never reached the evidence.

- **画面：** **网页录屏**：打开 Materials，拖入测试账单和邮件；邮件里藏的指令用红框标出，再显示系统提取的文字。
- **屏幕文字：** `Hidden instruction: ignored`，小字 `Test email`
- **时间：** 旁白 13.5 秒，停顿 1.2 秒；从第 2754 帧开始，共 441 帧

### 9. 没人提到的两个风险 · 1:46.5–2:03.1 · `08_risk`

> This is our Fischer test visit. The family says they don't have an electric car. The consultant says: I'll put a wallbox in anyway. But look at this photo. There's already a wallbox in the garage. And this one shows the suspected asbestos roof. Nobody mentioned either of them. Gemini caught both.

- **画面：** **网页录屏**：Fischer → Risks。先放充电桩照片，再放石棉照片；每说到一个就切换过去。
- **屏幕文字：** `Never mentioned in the conversation`
- **时间：** 旁白 15.7 秒，停顿 1.0 秒；从第 3195 帧开始，共 499 帧

### 10. 推销不等于需求 · 2:03.1–2:15.8 · `09_wish`

> And that wallbox offer? It's a sales pitch, not a customer's wish. So our code doesn't record it as one. The customer has to say it, or clearly agree. Your A.I. should never put words in your customer's mouth.

- **画面：** **Remotion**：左边逐句出现真实对话 "We don't have an electric car." / "Maybe. Not right now." / "I'll put a wallbox in anyway."；右边显示检查结果。**这是示意图**，别做成产品界面的样子。
- **屏幕文字：** `Customer agreed? No` → `Not recorded as a wish`
- **时间：** 旁白 11.7 秒，停顿 1.0 秒；从第 3694 帧开始，共 380 帧

### 11. 实测优先 · 2:15.8–2:29.8 · `09b_measure`

> And when numbers don't match? In our Hoffmann test visit, the homeowner guesses: six metres to the neighbour, at least. The consultant measures three metres sixty. Our system uses the measurement, because a guess shouldn't decide where a heat pump goes.

- **画面：** **网页录屏**：Hoffmann → 到邻居的距离，展开原话。
- **屏幕文字：** `Guess: 6 m` → `Measured: 3.60 m`
- **时间：** 旁白 12.8 秒，停顿 1.2 秒；从第 4074 帧开始，共 420 帧

### 12. 人来决定 · 2:29.8–2:47.8 · `10_decide`

> When the evidence isn't enough, the A.I. doesn't guess. It asks a person. The planner decides, and the checklist updates. A new analysis can't overwrite that decision. And if new evidence points to a different choice, the planner gets an alert.

- **画面：** **网页录屏**：Becker → Apply for a meter? → 选答案 → Save answer → 显示 **Set by you**，等重新分析完成。旁白后留 5 秒，**要拍到清单更新**；剪短等待时加字幕。
- **屏幕文字：** `Planner decides` → `Checklist updated`
- **时间：** 旁白 13.0 秒，停顿 5.0 秒；从第 4494 帧开始，共 540 帧

### 13. 请客户补充 · 2:47.8–3:03.1 · `11_customer`

> Still missing something the customer can safely show? Don't send a van. Send a link. Vonage texts them a code, and they add a photo or an answer on their own phone. No app. No account. And it goes straight into the next analysis.

- **画面：** **网页 + 手机录屏**：选一张客户能安全拍的照片（不要选屋顶或电表箱）→ Ask for this → Customer → 生成链接 → 手机输入验证码 → 上传。**短信里只有验证码**，链接由规划员发。**遮住电话号码和链接。**
- **屏幕文字：** `Link + SMS code`，`No app. No account.`
- **时间：** 旁白 12.3 秒，停顿 3.0 秒；从第 5034 帧开始，共 460 帧

### 14. 技术核心 · 3:03.1–3:25.3 · `12_pipeline`

> This isn't one giant prompt. Gemini four Hydrogen reads each photo separately, so findings stay with the right photo. It also reads documents, and tells speakers apart. Then our code takes over. It checks every quote against the transcript, follows the checklist's conditions, and applies our rules. For every choice it fills in, a second A.I. check can reject the answer, but never change it. The model proposes. Code decides.

- **画面：** **Remotion**（21 秒，分 4 步出现）：逐张看照片 → 读对话和单据、区分说话人 → 代码规则 → 第二次检查。最后全屏显示核心主张。
- **屏幕文字：** `1 photo = 1 call`、`Quote checked`、`Can reject, never change`，`The model proposes. Code decides.`
- **时间：** 旁白 21.1 秒，停顿 1.0 秒；从第 5494 帧开始，共 664 帧

### 15. 测试结果 · 3:25.3–3:42.3 · `13_proof`

> Does it work? On our three development visits, it got fifty-one of fifty-three answers, all thirty-one photo slots, and all eight expected risks. Then came the harder test: two new conversations, with the expected answers saved before the model ever saw them. First run? Thirteen out of thirteen.

- **画面：** **Remotion**：三个数字依次出现，再切到 GitHub 上的提交 `f571bf5`，最后突出 13/13。
- **屏幕文字：** `51/53 · 31/31 · 8/8`，**必须加 `Development visits, also used for tuning`**；`13/13 first run`，小字 `2 written conversations`
- **时间：** 旁白 16.0 秒，停顿 1.0 秒；从第 6158 帧开始，共 511 帧

### 16. 哪里还会错 · 3:42.3–3:54.2 · `14_limits`

> And we know where it still fails. It called a terraced house a single-family home. That's our one wrong fill, and it's right there on our Quality page. If an A.I. never shows you its mistakes, why would you trust it?

- **画面：** **网页录屏**：Quality 页面，给 Property type 的错误一个特写。
- **屏幕文字：** `1 wrong fill. Shown, not hidden.`
- **时间：** 旁白 11.1 秒，停顿 0.8 秒；从第 6669 帧开始，共 357 帧

### 17. 连接其他系统 · 3:54.2–4:16.0 · `15_connect`

> It's built to connect. Business software can create visits, and receive approved checklists with their evidence. Through M.C.P., an A.I. assistant can ask: which projects aren't ready, and why? It can draft the next step, but only a person can send it. ClickHouse tracks the pipeline. Tavily looks up the rules behind a risk. And an Aikido scan sent us back into our code, where we found and fixed a real gap between companies.

- **画面：** **网页录屏**：MCP 助手回答问题 → Fischer 页面出现草稿 → Quality 的 ClickHouse 数据 → 风险旁的规则查询 → Aikido 报告。
- **屏幕文字：** `REST · Signed webhooks · MCP`，小字 `Standard interfaces. Not yet connected to Reonic.`
- **时间：** 旁白 20.8 秒，停顿 1.0 秒；从第 7026 帧开始，共 655 帧

### 18. 隐私 · 4:16.0–4:31.5 · `15b_privacy`

> These are people's homes, so privacy comes first. The app won't record a conversation until you confirm that everyone agrees. Delete a recording, and the current results go with it. The server won't take it back. And planners can protect their account with a Vonage code.

- **画面：** **iPhone + 网页录屏**：没确认同意时 Start recording 是灰色的 → Materials 里的删除按钮 → 输入登录验证码的页面（遮住号码）。
- **屏幕文字：** `Agreement first`
- **时间：** 旁白 14.4 秒，停顿 1.0 秒；从第 7681 帧开始，共 464 帧

### 19. 能省多少时间 · 4:31.5–4:42.9 · `16_value`

> Now do the math. Save just thirty minutes per visit, at twenty visits a week, and you get ten hours back. Every week. That's more than a full working day, before you count a single avoided trip.

- **画面：** **Remotion**：30 min × 20 visits = 10 hours，数字依次出现。
- **屏幕文字：** `10 hours back, every week`，**必须加 `Example calculation`**
- **时间：** 旁白 10.6 秒，停顿 0.8 秒；从第 8145 帧开始，共 341 帧

### 20. 收尾 · 4:42.9–4:53.8 · `17_close`

> This isn't a mock-up. It's a native iPhone app, with a live cloud service and public code. Site Visit Copilot. Get it right, on the first visit.

- **画面：** **快速切换**：手机、网页、GitHub、线上地址，最后停在项目名。旁白后留 2.5 秒。
- **屏幕文字：** `Built with Gemini · Gradium · Vonage · ClickHouse · Tavily`，`Security: Aikido`，`Get it right on the first visit`
- **时间：** 旁白 8.5 秒，停顿 2.5 秒；从第 8486 帧开始，共 329 帧

## 短版 1:59.2

从完整版里选这些片段，直接用 `voiceover-2min-loud.wav` 和 `captions-2min.srt`：

| 开始 | 片段 | 内容 |
|---|---|---|
| 0:00.0 | `01_hook` | 开场：石棉 |
| 0:15.3 | `03_capture` | 语音引导拍照 |
| 0:23.1 | `06_leave` | 离开前检查 |
| 0:30.5 | `07_fills` | 清单自动填写 |
| 0:41.3 | `08_risk` | 没人提到的两个风险 |
| 0:57.9 | `09_wish` | 推销不等于需求 |
| 1:10.6 | `12_pipeline` | 技术核心 |
| 1:32.7 | `13_proof` | 测试结果 |
| 1:49.7 | `17_close` | 收尾 |

第 13 段的 `Development visits, also used for tuning` 在短版里**也要保留**。短版旁白没有讲到那 1 处错误，屏幕上要加 `1 wrong fill`。

## 配音和字幕

```bash
# 在装好 Kokoro 的 Python 环境里运行
python video/narrate.py
ffmpeg -y -i out/video/voiceover-5min.wav -af "loudnorm=I=-16:TP=-1.5:LRA=7" -ar 48000 out/video/voiceover-5min-loud.wav
ffmpeg -y -i out/video/voiceover-2min.wav -af "loudnorm=I=-16:TP=-1.5:LRA=7" -ar 48000 out/video/voiceover-2min-loud.wav
```

`out/video/` 里有：
- `voiceover-5min-loud.wav`、`voiceover-2min-loud.wav`：剪辑时用的完整配音
- `voice/*.wav`：每段单独的配音
- `captions-5min.srt`、`captions-2min.srt`：字幕
- `timing.json`：每段的开始帧和帧数，Remotion 可以直接读取

改完旁白要重新生成，只有改过的段落会重新配音。**改完后要看总时长，也要更新这份脚本里的时间。**背景音乐要比旁白轻很多（约低 20 dB），播放 App 原声时关掉。

## 录制前检查

- [ ] 登录网页后再开始录，**不要录到验证码、恢复码、密码、令牌、完整链接、电话号码或邮箱**。
- [ ] 打开一次 **Quality** 页面，提前唤醒 ClickHouse。
- [ ] 在 Becker 和 Fischer 上点 **Analyse again**，等分析完成。**确认 Fischer 仍然显示石棉和现有充电桩**，再录第 8 段。
- [ ] Hoffmann 默认还在现场阶段。先在手机上运行 **Check and finish**，确认**显示小于 5 米，原话里有 3.60 米**，再录第 11 段（`09b_measure`）。
- [ ] 确认 Becker 的 **Apply for a meter?** 还没决定。如果系统已经填好，就换一个待决定的问题。
- [ ] 账单和邮件**只用测试文件，不要上传真实资料**，并提前试一遍邮件。
- [ ] 用真实短信把客户流程走一遍。**还没测通就不要假装拍到了**，画面上标 `Simulated text message`，或用模拟短信的录屏。
- [ ] 录音前征得在场所有人同意。**同一时间只用一台手机录音**，因为 Gradium 最多允许 3 个实时连接，一次录音要用 2 个。
- [ ] iPhone 打开勿扰模式。录屏时如果没录到提示音，就把声音单独录下来，不要换成 Kokoro 的配音。
- [ ] MCP 画面要录真实连接和真实回答；来不及连接助手，就录 Settings 和草稿，不要做一个假的聊天窗口。
- [ ] **Aikido 只放最后一次扫描的真实结果**，不裁掉剩余的问题。

## 成片前检查

- [ ] 总时长不超过 5:00，短版不超过 2:00。
- [ ] 画面和旁白说的是同一件事；剪短等待时间时，屏幕上有说明。
- [ ] `tuning`、`Example calculation`、`Not yet connected to Reonic` 等说明在手机上也能看清。
- [ ] 从头到尾听一遍，留意 Gradium、Vonage、Tavily、ClickHouse 和 Aikido 的发音。

## 不能这样说

| 不要说 | 原因 | 换成 |
|---|---|---|
| 节省 75% 时间、返工减少 60%、每次省 €120，或引用"行业调研" | 没有测过，也没有来源 | `Save just 30 minutes…`，并标明是**示例计算** |
| 0 漏洞、0 CVE、从第一次提交起就没有漏洞 | Aikido 扫描查出过问题 | 扫描让我们重新检查代码，**找到并修好了一个真实问题** |
| 已接入 Reonic，或导出到 Reonic | 还没有接入 | 通过标准接口连接业务系统 |
| 准确率 96%、100% 识别风险 | 这 3 个访问也用来调优过 | `On our three development visits…` |
| 端到端加密、官方 MCP 服务器 | 不是端到端加密；我们只是用了官方 SDK | 传输时加密；MCP 服务器是自己做的 |
| Vonage 把链接发给客户；客户可以签字 | 短信里只有验证码；没有签字功能 | 规划员发链接，Vonage 发验证码 |
| 照片总是优先于口头说法 | 现场实测可以优先于照片，不确定时由人决定 | 规则会比较证据，再由人决定 |
| ROI 看板；新增照片只要 2 秒 | 没有这个看板；测到的检查时间约 11 秒 | 展示真实的 ClickHouse 数据 |
| 翻译只要 1.6 秒 | 1.6 秒是第一批**原文**出现的时间；翻译按句显示，更慢 | `Words appear as people speak` |

## 评委可能会问

**为什么不把所有照片和对话放进一个提示词？**
一次只看一张照片，发现的问题就一定对应这张照片。对话、规则和最后的复核也分开做，所以每个结果都能单独检查。

**顾问建议装充电桩，怎么避免写成客户需求？**
模型要指出客户在哪句话里表态，代码再核对这句话是不是客户本人说的。没有明确同意，就标成 "proposed, not confirmed"。顾问的单人语音备注可以转述客户的决定，但会标明来自顾问。**说话人角色仍由模型判断，也可能出错**，所以代码会忽略它不太确定的判断，规划员也可以点开原话核对。

**51/53 是准确率吗？**
不是。这 3 个访问也用来调优过，所以这是回归测试。两段新对话在模型看到之前就提交了预期答案，首次运行 13/13；之后我们改了规则，再跑就不算盲测了。**两段对话很少，还要用真实访问继续测试。**

**怎么知道真的能省时间？**
现在还不能证明。"30 分钟 × 每周 20 次"是示例计算。下一步会和安装公司一起测量填清单的时间和二次上门的次数。

**MCP 能自己批准或联系客户吗？**
不能。每家公司使用单独的令牌，只能查看信息和起草请求，必须由规划员发送。现在用的是可以随时撤销的令牌，正式版应改用 OAuth 2.1。

**怎么接入 Reonic？**
我们已经使用 Reonic 的清单格式和 ID。下一步是拿到 API 的测试权限，确认能不能写入清单答案和照片。

**录音合法吗？**
App 要求先确认所有人同意，服务器也会拒绝没有确认的对话录音。正式使用前还需要律师审核。

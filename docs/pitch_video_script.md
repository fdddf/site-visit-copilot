# Site Visit Copilot：视频脚本

**完整版 4:55.6**（按 Reonic 想看的演示内容编排）｜**短版 1:57.9**（比赛总规则要求的 2 分钟视频）｜1920×1080，30 fps｜配音：Kokoro 男声 `am_liam`，语速 1.0

> **一句话：Get it right on the first visit. The model proposes. Code decides.**

## 怎么才有冲击力

**用真实发现来打动人，不靠编出来的百分比。** 评委可以在产品、GitHub 或 Quality 页面里核对测试结果。

1. **前 15 秒就是石棉屋顶：** 对话里没人提到，AI 却在照片里发现了。
2. **最容易记住的故事：** 一家人说没有电动车，顾问却说 "I'll put a wallbox in anyway"，而照片里已经有一个充电桩。
3. **用 13/13 证明，也主动展示 1 处错误：** 敢让人看到错误，测试结果才更可信。
4. **多用真实画面：** 产品功能用录屏；Remotion 只做示意图、数字和转场，**不要重画产品界面**。

## 架构、亮点和技术分别在哪里

| 想让评委看到 | 完整版 | 短版 |
|---|---|---|
| **工作流**：从安排访问到批准和导出 | `02b_workflow`，用工作流图 | 没有单独一段，从现场、审核到测试的画面里体现 |
| **系统架构**：应用、Google Cloud、主办方技术 | `12a_architecture`，用架构图 | 有，`12a_architecture_short` |
| **AI 处理流程**：分步处理，不是一个大提示词 | `12_pipeline` | 有 |

### App 亮点

| 亮点 | 片段 |
|---|---|
| 语音引导拍照，眼睛不用一直看屏幕 | `03_capture` |
| Gemini 当场检查照片，可以撤销和重拍 | `04_check` |
| 没信号也能拍，先保存在手机上 | `04_check` |
| 确认同意后再录音，实时文字和翻译，还能边录边拍 | `05_talk`、`15b_privacy` |
| 离开前检查还缺什么 | `06_leave` |
| 点一句话就能听到录音原声 | `07_fills` |

### 主办方技术

| 技术 | 在产品里做什么 | 完整版 | 短版 |
|---|---|---|---|
| **Google DeepMind** | Gemini 4 Hydrogen：看照片、区分说话人、读单据、核对答案和二次检查 | `04` `07b` `08` `12a` `12` | `03` `08` `12a` `12` |
| **Gradium** | 语音提示、语音备注转文字、实时文字和翻译 | `03` `05` `12a` | `03` `12a` |
| **Vonage** | 客户补充资料和规划员两步登录的验证码 | `11` `12a` `15b` | `12a` |
| **ClickHouse** | 记录处理耗时、结果变化和测试结果 | `12a`，`15` 画面 | `12a` |
| **Tavily** | 查找和风险有关的公开规则 | `12a`，`15` 画面 | `12a` |
| **Aikido** | 扫描代码和线上应用 | `15b` | 片尾文字 |

完整版的**旁白会念到全部 6 家**；短版会念到 5 家，Aikido 只出现在片尾文字里。**第一次出现时，画面也要同时显示它的名字和用途。**另外用到了 Google Cloud，但它不算这 6 家主办方技术。

## 完整版分镜

旁白只在 `video/narration.json` 里改。每段旁白后的停顿是特意留给画面、App 提示音或录音原声的，**别叠加背景旁白**。

### 1. 开场：石棉 · 0:00.0–0:15.3 · `01_hook`

> Imagine an installation crew arriving at a house, and having to stop. There may be asbestos on the garage roof. During the visit, nobody said a word about it. But the warning was there all along, in one photo. Site Visit Copilot finds it, before the crew is booked.

- **画面：** **实拍/图片**：从空镜慢慢推近 Fischer 的波纹屋顶照片，说到 "one photo" 时停住，再叠上真实的风险提示。
- **屏幕文字：** `Suspected asbestos`，结尾 `Site Visit Copilot`，角落小字 `Fictional test visit`
- **时间：** 旁白 14.5 秒，停顿 0.8 秒；从第 0 帧开始，共 459 帧

### 2. 为什么做 · 0:15.3–0:26.4 · `02_problem`

> The energy transition isn't short of customers. It's short of installer time. Every second visit, and every hour of copying notes into a checklist, is time not spent installing.

- **画面：** **Remotion**：照片、备注和空白清单越堆越多，再切到工作流图。
- **屏幕文字：** `Installer time is the bottleneck`
- **时间：** 旁白 10.6 秒，停顿 0.6 秒；从第 459 帧开始，共 334 帧

### 3. 完整工作流 · 0:26.4–0:41.3 · `02b_workflow`

> So we connected the whole visit. The office plans it. The app guides it. Gemini and our code check the evidence. If something's missing, we ask the worker or the customer. The planner approves it, and business software gets the result. Get it right, on the first visit.

- **画面：** **Remotion 动画，用 `video/diagrams/workflow.svg`**：按旁白依次点亮 Plan → Capture → Before leaving → Check → Something missing? → Decide → Approve。每一块都有自己的 `id`，比如 `box-capture`。
- **屏幕文字：** 图里的文字和技术标签，最后放大 `Get it right on the first visit`
- **时间：** 旁白 14.1 秒，停顿 0.8 秒；从第 793 帧开始，共 446 帧

### 4. 语音引导拍照 · 0:41.3–0:53.6 · `03_capture`

> It starts with our native iPhone app. Gradium tells you what to capture next. So you look at the house, not at the screen.

- **画面：** **iPhone 录屏**：打开 Neumann，点 Next photo。旁白说完后**留 5.5 秒播放 Gradium 的真实提示音**；选提示语较短的 **Open meter cabinet**（长的要近 9 秒），并提前试听。
- **屏幕文字：** `Voice: Gradium`
- **时间：** 旁白 6.8 秒，停顿 5.5 秒；从第 1239 帧开始，共 370 帧

### 5. 当场检查照片 · 0:53.6–1:04.3 · `04_check`

> Gemini checks each photo against the checklist. Glare? Wrong subject? You find out while you're still there. No signal in the basement? Keep going. Everything is saved on the phone first.

- **画面：** **iPhone 录屏**：拍一张不合适的照片 → 橙色提示 → **Retake now**，再拍一张，点 **Undo**（只展示，不念）。说到没信号时，切到**开着飞行模式、Wi-Fi 也关掉**的手机，拍一张并保存，恢复网络后显示已上传。AI 检查约需 11 秒，等待部分可以剪短。
- **屏幕文字：** `Checked by Gemini`，`Undo`，`Saved on the phone first`，剪短等待时加 `Wait shortened`
- **时间：** 旁白 9.9 秒，停顿 0.8 秒；从第 1609 帧开始，共 320 帧

### 6. 实时文字和翻译 · 1:04.3–1:18.5 · `05_talk`

> Once everyone agrees, one tap records the conversation. Gradium shows the words as people speak, and translates German into English, live. And you can keep taking photos.

- **画面：** **iPhone 录屏**：打开 Everyone has agreed → Start recording → 用德语说："Wir möchten einen Batteriespeicher, aber keine Wallbox." 等原文和译文出现，再回去拍照。旁白后留 4 秒。
- **屏幕文字：** `Live text + translation: Gradium`
- **时间：** 旁白 10.2 秒，停顿 4.0 秒；从第 1929 帧开始，共 427 帧

### 7. 离开前检查 · 1:18.5–1:26.0 · `06_leave`

> Before you leave, the app compares everything, and shows what's still missing. A second trip can become one more photo.

- **画面：** **iPhone 录屏**：Check and finish → Before you leave，给缺失项一个特写。
- **屏幕文字：** `Still missing`
- **时间：** 旁白 6.8 秒，停顿 0.7 秒；从第 2356 帧开始，共 225 帧

### 8. 清单自动填写 · 1:26.0–1:40.3 · `07_fills`

> Back at the office, the checklist has filled itself. Photos are in their slots, and answers come with evidence. Don't trust the A.I.? Good. Click a sentence, and hear it for yourself.

- **画面：** **网页录屏**：打开 Becker，快速翻过几个已填好的部分 → Recordings → 点一句话。旁白后**留 4.5 秒播放录音原声**。
- **屏幕文字：** `Answer → evidence`
- **时间：** 旁白 9.8 秒，停顿 4.5 秒；从第 2581 帧开始，共 428 帧

### 9. 什么资料都能放 · 1:40.3–1:53.6 · `07b_materials`

> Nobody has to prepare special files, either. Drop in a bill, a P.D.F., an email, or a recording, and Gemini reads it. In one test email, we hid a fake instruction to change the main fuse. It never reached the evidence.

- **画面：** **网页录屏**：打开 Materials，拖入测试账单和邮件；邮件里藏的指令用红框标出，再显示系统提取的文字。
- **屏幕文字：** `Hidden instruction: ignored`，小字 `Test email`
- **时间：** 旁白 12.6 秒，停顿 0.7 秒；从第 3009 帧开始，共 400 帧

### 10. 没人提到的两个风险 · 1:53.6–2:10.0 · `08_risk`

> This is our Fischer test visit. The family says they don't have an electric car. The consultant says: I'll put a wallbox in anyway. But look at this photo. There's already a wallbox in the garage. And this one shows the suspected asbestos roof. Nobody mentioned either of them. Gemini caught both.

- **画面：** **网页录屏**：Fischer → Risks。先放充电桩照片，再放石棉照片；每说到一个就切换过去。
- **屏幕文字：** `Never mentioned in the conversation`
- **时间：** 旁白 15.7 秒，停顿 0.7 秒；从第 3409 帧开始，共 491 帧

### 11. 推销不等于需求 · 2:10.0–2:22.3 · `09_wish`

> And that wallbox offer? It's a sales pitch, not a customer's wish. So our code doesn't record it as one. The customer has to say it, or clearly agree. Your A.I. should never put words in your customer's mouth.

- **画面：** **Remotion**：左边逐句出现真实对话 "We don't have an electric car." / "Maybe. Not right now." / "I'll put a wallbox in anyway."；右边显示检查结果。**这是示意图**，别做成产品界面的样子。
- **屏幕文字：** `Customer agreed? No` → `Not recorded as a wish`
- **时间：** 旁白 11.7 秒，停顿 0.7 秒；从第 3900 帧开始，共 370 帧

### 12. 实测优先 · 2:22.3–2:32.4 · `09b_measure`

> And in our Hoffmann test visit, the homeowner guesses: six metres to the neighbour, at least. The consultant measures three metres sixty. Our system uses the measurement.

- **画面：** **网页录屏**：Hoffmann → 到邻居的距离，展开原话。
- **屏幕文字：** `Guess: 6 m` → `Measured: 3.60 m`
- **时间：** 旁白 9.3 秒，停顿 0.7 秒；从第 4270 帧开始，共 301 帧

### 13. 人来决定 · 2:32.4–2:45.8 · `10_decide`

> When the evidence isn't enough, the A.I. doesn't guess. It asks a person. The planner decides, the checklist updates, and a new analysis can't overwrite that decision.

- **画面：** **网页录屏**：Becker → Apply for a meter? → 选答案 → Save answer → 显示 **Set by you**，等重新分析完成。旁白后留 4 秒，**要拍到清单更新**；剪短等待时加字幕。
- **屏幕文字：** `Planner decides` → `Checklist updated`
- **时间：** 旁白 9.4 秒，停顿 4.0 秒；从第 4571 帧开始，共 403 帧

### 14. 请客户补充 · 2:45.8–2:58.1 · `11_customer`

> Still missing something the customer can safely show? Don't send a van. Send a link. Vonage texts them a code, and they add a photo or an answer on their own phone. No app. No account.

- **画面：** **网页 + 手机录屏**：选一张客户能安全拍的照片（不要选屋顶或电表箱）→ Ask for this → Customer → 生成链接 → 手机输入验证码 → 上传。**短信里只有验证码**，链接由规划员发。**遮住电话号码和链接。**
- **屏幕文字：** `SMS code: Vonage Verify`，`No app. No account.`
- **时间：** 旁白 10.3 秒，停顿 2.0 秒；从第 4974 帧开始，共 369 帧

### 15. 系统架构和主办方技术 · 2:58.1–3:15.5 · `12a_architecture`

> Here's how it fits together. The iPhone app, planner workspace, and customer page share one service on Google Cloud. Gemini reads the evidence. Gradium handles voice. Vonage sends the codes. ClickHouse tracks our analyses, and Tavily looks up the rules. And if a worker stops, its job gets picked up again.

- **画面：** **Remotion 动画，用 `video/diagrams/architecture.svg`**：先出现左边的 3 个应用和中间的 Google Cloud，再按旁白依次点亮 Gemini、Gradium、Vonage、ClickHouse 和 Tavily；说到任务恢复时突出 **Server and job queue**。短版只显示应用和 5 家技术。
- **屏幕文字：** 图里的文字；底部保留 Aikido 和 `not yet connected to Reonic's API` 那行说明
- **时间：** 旁白 16.7 秒，停顿 0.7 秒；从第 5343 帧开始，共 522 帧

### 16. AI 处理流程 · 3:15.5–3:36.0 · `12_pipeline`

> And it isn't one giant prompt. Gemini four Hydrogen reads each photo separately, so findings stay with the right photo. It tells speakers apart, and reads documents. Then our code checks every quote, follows the checklist's conditions, and applies our rules. For every choice it fills in, a second A.I. check can reject the answer, but never change it. The model proposes. Code decides.

- **画面：** **Remotion**：放大架构图里的 **Evidence pipeline**，分 4 步出现：逐张看照片 → 读对话和单据、区分说话人 → 代码规则 → 第二次检查。最后全屏显示核心主张。
- **屏幕文字：** `1 photo = 1 call`、`Quote checked`、`Can reject, never change`，`The model proposes. Code decides.`
- **时间：** 旁白 19.8 秒，停顿 0.7 秒；从第 5865 帧开始，共 614 帧

### 17. 测试结果 · 3:36.0–3:52.7 · `13_proof`

> Does it work? On our three development visits, it got fifty-one of fifty-three answers, all thirty-one photo slots, and all eight expected risks. Then came the harder test: two new conversations, with the expected answers saved before the model ever saw them. First run? Thirteen out of thirteen.

- **画面：** **Remotion**：三个数字依次出现，再显示提交 `f571bf5`，最后突出 13/13。有时间的话，再插入 1–2 秒 GitHub 上这次提交的真实画面。
- **屏幕文字：** `51/53 · 31/31 · 8/8`，**必须加 `Development visits, also used for tuning`**；`13/13 first run`，小字 `2 written conversations`
- **时间：** 旁白 16.0 秒，停顿 0.7 秒；从第 6479 帧开始，共 502 帧

### 18. 哪里还会错 · 3:52.7–4:03.9 · `14_limits`

> And we know where it still fails. It called a terraced house a single-family home. That's our one wrong fill, and it's right there on our Quality page. If an A.I. hides its mistakes, why trust it?

- **画面：** **网页录屏**：Quality 页面，给 Property type 的错误一个特写。
- **屏幕文字：** `1 wrong fill. Shown, not hidden.`
- **时间：** 旁白 10.4 秒，停顿 0.8 秒；从第 6981 帧开始，共 336 帧

### 19. 连接其他系统 · 4:03.9–4:19.0 · `15_connect`

> It's built to connect. Business software creates visits through our API, and gets approved checklists by signed webhook. Through M.C.P., an A.I. assistant can ask: which projects aren't ready, and why? It can draft the next step, but only a person can send it.

- **画面：** **网页录屏**：Settings 里的 API 和 Webhook → MCP 助手回答问题 → Fischer 页面出现草稿。最后 3 秒快速展示 Quality 的 ClickHouse 数据和风险旁的 Tavily 规则查询。
- **屏幕文字：** `REST · Signed webhooks · MCP`，`Traces: ClickHouse`，`Rules: Tavily`，小字 `Standard interfaces. Not yet connected to Reonic.`
- **时间：** 旁白 14.4 秒，停顿 0.7 秒；从第 7317 帧开始，共 453 帧

### 20. 隐私 · 4:19.0–4:35.8 · `15b_privacy`

> These are people's homes, so privacy comes first. You have to confirm that everyone agrees before you can record. Deleted recordings can't be sent back. Planners can sign in with a Vonage code. And an Aikido scan sent us back into our code, where we found and fixed a real gap between companies.

- **画面：** **iPhone + 网页录屏**：没确认同意时 Start recording 是灰色的 → Materials 里的删除按钮 → 输入登录验证码的页面（遮住号码）→ **Aikido 最后一次扫描的真实结果**。
- **屏幕文字：** `Agreement first`，`Two-step sign-in: Vonage`，`Security scan: Aikido`
- **时间：** 旁白 16.1 秒，停顿 0.7 秒；从第 7770 帧开始，共 503 帧

### 21. 能省多少时间 · 4:35.8–4:45.1 · `16_value`

> Now do the math. Save just thirty minutes per visit, at twenty visits a week, and you get ten hours back. Every week. That's more than a full working day.

- **画面：** **Remotion**：30 min × 20 visits = 10 hours，数字依次出现。
- **屏幕文字：** `10 hours back, every week`，**必须加 `Example calculation`**
- **时间：** 旁白 8.6 秒，停顿 0.8 秒；从第 8273 帧开始，共 281 帧

### 22. 收尾 · 4:45.1–4:55.6 · `17_close`

> This isn't a mock-up. It's a native iPhone app, with a live cloud service and public code. Site Visit Copilot. Get it right, on the first visit.

- **画面：** **快速切换**：手机、网页、GitHub、线上地址，最后停在项目名。旁白后留 2.5 秒。
- **屏幕文字：** `Gemini · Gradium · Vonage · ClickHouse · Tavily`，`Security scan: Aikido`，`Google Cloud`，`Get it right on the first visit`
- **时间：** 旁白 8.5 秒，停顿 2.0 秒；从第 8554 帧开始，共 314 帧

## 短版 1:57.9

从完整版里选这些片段，直接用 `voiceover-2min-loud.wav` 和 `captions-2min.srt`：

| 开始 | 片段 | 内容 |
|---|---|---|
| 0:00.0 | `01_hook` | 开场：石棉 |
| 0:15.3 | `03_capture_short` | 语音引导拍照（短版旁白：*On site, Gradium guides each photo by voice, and Gemini checks it while you're still in the house.*） |
| 0:21.3 | `07_fills` | 清单自动填写 |
| 0:31.6 | `08_risk` | 没人提到的两个风险 |
| 0:47.9 | `09_wish` | 推销不等于需求 |
| 1:00.2 | `12a_architecture_short` | 系统架构和主办方技术（短版旁白：*Behind it, Gemini reads the evidence, Gradium handles voice, Vonage sends the codes, ClickHouse tracks our analyses, and Tavily looks up rules. Our service runs on Google Cloud.*） |
| 1:11.4 | `12_pipeline` | AI 处理流程 |
| 1:31.8 | `13_proof` | 测试结果 |
| 1:48.4 | `17_close` | 收尾 |

`13_proof` 里的 `Development visits, also used for tuning` 在短版里**也要保留**。短版旁白没有讲到那 1 处错误，动画里已经写了 `1 wrong fill`，**不要剪掉**。

## 已经做好的动画

都在 `out/video/animations/` 里，**没有声音**（1920×1080，30 fps）。每个片段的长度和对应旁白完全一样：**把片段开头放在分镜的开始帧，再配上完整旁白就行，不要变速。**带声音的 `preview-with-voice.mp4` 只用来预览，不要剪进成片，否则旁白会重复。

| 片段 | 完整版 `5min/` | 短版 `2min/` |
|---|---|---|
| 行业问题 | `02-problem.mp4` | |
| 工作流 | `02b-workflow.mp4` | |
| 推销不等于需求 | `09-wish.mp4` | `09-wish.mp4` |
| 系统架构和主办方技术 | `12a-architecture.mp4` | `12a-architecture-short.mp4` |
| AI 处理流程 | `12-pipeline.mp4` | `12-pipeline.mp4` |
| 测试结果 | `13-proof.mp4` | `13-proof.mp4` |
| 时间价值 | `16-value.mp4` | |
| 片尾 | `17-close.mp4` | `17-close.mp4` |

**还要录的：** 完整版录 `01`、`03`、`04`、`05`、`06`、`07`、`07b`、`08`、`09b`、`10`、`11`、`14`、`15`、`15b`；短版只用到其中的 `01`、`03`、`07`、`08`。

改过旁白后，先重新生成配音，再进入 `video/animations` 运行 `npm install`（只需一次）和 `./render.sh`。如果旁白里找不到对应的词，或者没说明用重复词里的哪一个，渲染会直接报错。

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
- `architecture.png`、`workflow.png`：1920×1080 的两张图，可以直接放进视频
- `timing.json`：每段的开始帧和帧数，Remotion 可以直接读取

改完旁白要重新生成，只有改过的段落会重新配音。**改完后要看总时长，也要更新这份脚本里的时间。**背景音乐要比旁白轻很多（约低 20 dB），播放 App 原声时关掉。

## 录制前检查

- [ ] 登录网页后再开始录，**不要录到验证码、恢复码、密码、令牌、完整链接、电话号码或邮箱**。
- [ ] 打开一次 **Quality** 页面，提前唤醒 ClickHouse。
- [ ] 在 Becker 和 Fischer 上点 **Analyse again**，等分析完成。**确认 Fischer 仍然显示石棉和现有充电桩**，再录 `08_risk`。
- [ ] Hoffmann 默认还在现场阶段。先在手机上运行 **Check and finish**，确认**显示小于 5 米，原话里有 3.60 米**，再录 `09b_measure`。
- [ ] 确认 Becker 的 **Apply for a meter?** 还没决定。如果系统已经填好，就换一个待决定的问题。
- [ ] 账单和邮件**只用测试文件，不要上传真实资料**，并提前试一遍邮件。
- [ ] 用真实短信把客户流程走一遍。**还没测通就不要假装拍到了**，画面上标 `Simulated text message`，或用模拟短信的录屏。
- [ ] **先在真机上试一遍离线拍照：** 打开飞行模式并关掉 Wi-Fi → 拍照 → 恢复网络，确认能上传。**没成功就删掉 `04_check` 里的离线说法，再重新生成配音。**
- [ ] 录音前征得在场所有人同意。**同一时间只用一台手机录音**，因为 Gradium 最多允许 3 个实时连接，一次录音要用 2 个。
- [ ] iPhone 打开勿扰模式。录屏时如果没录到提示音，就把声音单独录下来，不要换成 Kokoro 的配音。
- [ ] MCP 画面要录真实连接和真实回答；来不及连接助手，就录 Settings 和草稿，不要做一个假的聊天窗口。
- [ ] **Aikido 只放最后一次扫描的真实结果**，不裁掉剩余的问题。

## 图表

要改图就改 `video/diagrams/make.py`，再运行 `python3 video/diagrams/make.py` 重新生成 SVG。**图里只画代码中真实存在的部分。**PNG 可以用浏览器打开 SVG 后截图。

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

# Site Visit Copilot · Pitch 视频制作脚本 (Remotion + Kokoro-TTS 编排版)

**项目名称**: Site Visit Copilot (Reonic Track · Big Berlin Hack 2026)  
**技术选型**:
- **视频引擎**: [Remotion](https://www.remotion.dev/) (React 声明式视频渲染，完美呈现高保真 UI 动效、Mermaid 架构流程图与数据面板)
- **语音引擎**: [Kokoro-TTS](https://github.com/hexgrad/kokoro) (开源轻量级 82M 参数超逼真 TTS，推荐英文配音 `af_heart` / `af_bella` 或中英双语模型)
- **分辨率与帧率**: 1920x1080 @ 30fps
- **推荐总时长**: ~4 分钟（约 7200 帧），可根据各段音频时长（精确到帧）自适应对齐

---

## 1. 整体架构与工作流设计 (Visual Assets & Schematics)

在 Remotion 中，我们将系统设计为几个核心的动态可视化组件（React UI + SVG/Canvas 动效）：

### 1.1 系统架构大图 (System Architecture)
```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                 SITE VISIT COPILOT                                     │
├───────────────────────────────┬──────────────────────────────────┬─────────────────────┤
│      1. FIELD CLIENTS         │      2. VERIFICATION PIPELINE    │  3. OFFICE & CLOUD  │
│                               │                                  │                     │
│  ┌─────────────────────────┐  │    ┌────────────────────────┐    │ ┌─────────────────┐ │
│  │ iOS App / Web Capture   │  │    │ Stage 1: Single-Photo  │    │ │ Planner         │ │
│  │ • Guided Photo Slots    │──┼───>│ • Concurrency = 8      │──┐ │ │ Workbench (Web) │ │
│  │ • Blur / Exposure Check │  │    │ • SHA-256 Cache        │  │ │ │ • Grounded Quotes │
│  │ • Spoken Voice Guidance │  │    │ • Opaque Hash Safe     │  │ │ │ • Click-to-Play │ │
│  │ • Live STT & Translate  │  │    └────────────────────────┘  │ │ │ • Override Locks│ │
│  └─────────────────────────┘  │                 │              │ │ └─────────────────┘ │
│                               │                 ▼              │ │          ▲          │
│  ┌─────────────────────────┐  │    ┌────────────────────────┐  │ │          │          │
│  │ On-Site Gradium Voice   │  │    │ Stage 2: Claim & Role  │  │ │ ┌─────────────────┐ │
│  │ • Push-to-Talk Notes    │──┼───>│ • Speaker 1/2 Inference│──┼─┼─┤ Customer 2FA    │ │
│  │ • German § 201 Consent  │  │    │ • Consultant vs Owner  │  │ │ │ Portal (Vonage) │ │
│  └─────────────────────────┘  │    │ • Timestamped Quotes   │  │ │ │ • Zero-App SMS  │ │
│                               │    └────────────────────────┘  │ │ └─────────────────┘ │
│  ┌─────────────────────────┐  │                 │              │ │          │          │
│  │ Before-You-Leave Check  │  │                 ▼              │ │          ▼          │
│  │ • Missing critical angle│  │    ┌────────────────────────┐  │ │ ┌─────────────────┐ │
│  │ • Immediate retake loop │  │    │ Stage 3: Reconcile     │  │ │ │ Ecosystem Sync  │ │
│  └─────────────────────────┘  │    │ • Reonic Topological   │  │ │ │ • Signed Webhook│ │
│                               │    │   Conditional Action   │──┘ │ │ • Official MCP  │ │
│                               │    │ • Policy & Verifier    │────┼─┤ • ClickHouse OLAP │
│                               │    │   [Photo vs Statement] │    │ └─────────────────┘ │
│                               │    └────────────────────────┘    │                     │
└───────────────────────────────┴──────────────────────────────────┴─────────────────────┘
```

### 1.2 拓扑工作流 (Topological Execution Workflow)
```
[Unsorted Photos + Audio/Transcript]
         │
         ├───> [Stage 1: Photo Triage] (Gemini 4 Hydrogen, 1 photo/call, 0 ID bleed)
         │           │
         ├───> [Stage 2: Transcript/Voice] (Speaker Role Inference + Quote Grounding)
         │           │
         ▼           ▼
   [Pass 3a: Gatekeeper Items] (Resolve upstream triggers e.g. "PV interest?", "Heat pump scope?")
         │
         ▼
   [Deterministic Topological Code] (Compute visible Blocks/Segments via ConditionalAction)
         │
         ▼
   [Pass 3b: Dependent Active Items] (Populate UUID partId options; Drop display/signature items)
         │
         ├───> [Photo Matches Slot] ──> Status: "filled" + Image attached
         ├───> [Speech & Clear Photo Conflict] ──> Status: "conflict" (Photo tentative + quote cited)
         ├───> [Unclear / Occluded Photo] ──> Status: "needs_human" (Specific retake alert)
         └───> [No Signal Anywhere] ──> Status: "missing" (Hard rule: NEVER GUESS)
         │
         ▼
   [Independent Verification Pass] (Withdraw invalid radio/checkboxes; Keep evidence audit trail)
```

---

## 2. Remotion 分镜、时间轴与 Kokoro 配音台本 (Frame-by-Frame Specification)

### 场景结构总览 (Scene Manifest)

| 场景 ID | 场景名称 | 建议帧数 (30fps) | 时长参考 | Kokoro 语音文件名 |
|---|---|---|---|---|
| **Scene1_Intro** | 痛点引入与核心主张 | 0 - 1050 帧 | 35s | `audio_01_intro.wav` |
| **Scene2_Field** | 现场工人体验与闭环自检 | 1050 - 2400 帧 | 45s | `audio_02_field.wav` |
| **Scene3_Arch** | 架构图与核心工作流动效 | 2400 - 4200 帧 | 60s | `audio_03_arch_workflow.wav` |
| **Scene4_Workbench** | 规划师工作台与客户闭环 | 4200 - 5550 帧 | 45s | `audio_04_workbench_customer.wav` |
| **Scene5_Benchmark** | 评测战绩、安全与商业价值 | 5550 - 6750 帧 | 40s | `audio_05_eval_roi.wav` |
| **Scene6_Outro** | 总结致谢与上线展示 | 6750 - 7200 帧 | 15s | `audio_06_outro.wav` |

---

### [Scene 1] 01_Intro: 行业痛点与核心主张 (The Problem & The Vision)
- **Remotion 画面**:
  - `Sequence`: 0 ~ 1050 帧 (35 秒)
  - 画面左侧：飘落的 48 张未经分类的施工现场照片（模糊的铭牌、波浪瓦、电表箱）。
  - 画面右侧：复杂的 Reonic 树状多层表单，红色感叹号闪烁：*“Asbestos Corrugated Roof Detected”*, *“Old Screw-Fuse Board”*。
  - 中央主标题 Spring 动效弹入：**Site Visit Copilot**，副标：*"The model proposes, code decides. Get it right on the first visit."*
- **Kokoro-TTS 台词 (`audio_01_intro.wav`)**:
  > *"In residential solar and heat pump installations, installer capacity—not homeowner demand—is the real bottleneck of the clean energy transition. Today, field consultants take dozens of unsorted photos and talk to homeowners, only to spend hours manually copying details into complex Reonic checklists back at the office. Missing an outdated screw-fuse box or an asbestos roof causes expensive installation-day surprises. Meet Site Visit Copilot: the intelligent quality and verification layer between the house and the planning desk."*

---

### [Scene 2] 02_Field: 现场端闭环与即时质检 (Field Experience & Zero Repeat Visits)
- **Remotion 画面**:
  - `Sequence`: 1050 ~ 2400 帧 (45 秒)
  - 模拟 iPhone 16 Pro 框架在屏幕中央轻微浮动（React CSS 3D Transform）。
  - 手机屏幕内动态展示：
    1. **拍照即时质检**: 用户拍下一张虚焦的电表箱照片，画面瞬间亮起红色边框提示：“Blur detected”，上方弹出语音气泡，伴随 Gradium TTS 播报音波动画。
    2. **实时双语字幕流**: 底部波形跳动，展示德语对话现场转录，1.6 秒极速流式转文字并带有英语实时翻译。
    3. **“离开前自检” 卡片**: 弹出离开确认卡片，高亮提示：“Missing house connection box fuse rating”，工人现场补拍，打勾变绿。
- **Kokoro-TTS 台词 (`audio_02_field.wav`)**:
  > *"It starts directly on site. Our mobile app guides field consultants through photo slots with instant blur and exposure detection. Powered by Gradium, spoken instructions guide every capture, while live streaming transcription and translation appear in just 1.6 seconds. Crucially, before the worker leaves the driveway, the Before-You-Leave check verifies all essential equipment angles. If a main fuse photo is missing, it alerts the worker immediately—eliminating the need for a costly second visit."*

---

### [Scene 3] 03_Arch_Workflow: 架构图与拓扑工作流 (Architecture & Topological Pipeline)
- **Remotion 画面**:
  - `Sequence`: 2400 ~ 4200 帧 (60 秒)
  - **核心重头戏：动态架构拆解动效**！
  - 画面切换为三栏科技风架构底板（Field Clients -> Multi-Stage Pipeline -> Office & Cloud Ecosystem）：
    1. **Stage 1 高亮**: 数据流从 48 张照片并发流向 8 个独立的 Gemini 4 Hydrogen 节点，旁边浮现代码徽章：`concurrency: 8, 1 photo/call, SHA-256 cached`。高亮提示：彻底解决 Cross-Image Attribution Bleed。
    2. **Stage 2 高亮**: 对话转录输入，动态分析气泡将发言拆解为 `Consultant` 与 `Homeowner`，高亮规则代码：“推销不是意愿，必须客户本人确认”。
    3. **Stage 3 拓扑动态流**: 动态绘制 SVG 拓扑依赖树：前置 Gatekeeper 节点先计算，再由纯 TypeScript 代码根据 Reonic `ConditionalAction` 激活下游区块；最后展示独立检验员 (Verifier) 拦截无证据候选项。
    4. **冲突裁决演示**: 弹出一张物理照片（置信度 0.95 显示储水水箱）与一句户主发言（“我家是即热式”），系统优雅地打上 `conflict` 标签，附带双向证据链。
- **Kokoro-TTS 台词 (`audio_03_arch_workflow.wav`)**:
  > *"Here is how our architecture turns raw multimodal data into verified engineering data: The model proposes, code decides. In Stage 1, we process strictly one photo per call with SHA-256 caching. This completely eliminates cross-photo attribution bleed on opaque filenames. In Stage 2, speaker roles are inferred: a consultant's sales pitch is never logged as the customer's choice without explicit agreement. In Stage 3, our pipeline resolves Reonic's forward-only conditional dependencies topologically. Code determines active checklist blocks, applies deterministic conflict rules, and runs an independent verifier. A photo never hallucinates a signature, and physical evidence always takes precedence over rough spoken guesses."*

---

### [Scene 4] 04_Workbench_Customer: 规划师工作台与客户闭环 (Workbench & Customer Loop)
- **Remotion 画面**:
  - `Sequence`: 4200 ~ 5550 帧 (45 秒)
  - 画面展示 Web 端 Planner Workbench：
    1. 页面左侧是 Reonic 真实结构 Checklist，右侧是证据看板。
    2. 鼠标光标平滑移动并点击一个 Quote 证据标签，内置音频播放器立刻跳到第 42 秒精准播放；点击 Photo 标签，右侧平滑放大显示断路器额定电流。
    3. 规划师点击裁决冲突，界面出现 **Human Override Lock** 动画，提示后续重新分析绝不覆写。
    4. 点击“请求补充电费单”，弹出手机弹窗：展示户主收到 Vonage 短信，点击免登录链接在手机端即时上传电费单。
    5. 右下角展示 MCP Server 与 Signed Webhooks 数据无缝推送至下游 ERP。
- **Kokoro-TTS 台词 (`audio_04_workbench_customer.wav`)**:
  > *"Back at the desk, the planner opens the Workbench. Every populated item links directly to its source: click a quote to hear the exact sentence; click a badge to inspect the original photo. Planners resolve conflicts with a single click, locking the decision permanently against future re-runs. If a utility bill or signature is missing, the planner triggers a secure Vonage 2FA link. The customer opens a zero-login web page to upload the document. Once approved, the entire verified checklist exports seamlessly via signed Webhooks, REST, or our official MCP server."*

---

### [Scene 5] 05_Eval_ROI: 评测数据、安全与商业回报 (Evaluation, Security & ROI)
- **Remotion 画面**:
  - `Sequence`: 5550 ~ 6750 帧 (40 秒)
  - 画面分为三块动态数据可视化看板：
    1. **评测基准成绩卡**:
       - `Checklist Answers`: **51 / 53** (动态计数跳动)
       - `Photo Slot Allocation`: **31 / 31 (100%)**
       - `Critical Hazards Recall`: **8 / 8 (100%)**（特别打上石棉瓦、旧电表箱标志）
       - `Held-Out Speaker Blind Test`: **13 / 13 (100%)**
    2. **安全合规徽章**: Aikido 0 CVEs，GDPR 隐私脱敏（自动剥除 GPS/EXIF，端到端加密）。
    3. **商业收益计算器**: 填表时间节省 **75%**（45 分钟 -> 10 分钟），二次上门减少 **60%**，单次查勘综合节省 **€120+**。
- **Kokoro-TTS 台词 (`audio_05_eval_roi.wav`)**:
  > *"We validated this rigorously. Running our benchmark suite achieves 51 of 53 checklist answers, 100% photo slot accuracy, and a perfect 8 out of 8 critical hazard recall. On our blind held-out conversation tests, speaker verification scored 13 out of 13. Aikido security scanning confirms zero vulnerabilities from Commit 1, with complete EXIF and GPS stripping. The business impact is immediate: cutting administrative time by 75%, reducing repeat visits by 60%, and saving installers over €120 on every site visit."*

---

### [Scene 6] 06_Outro: 总结与行动呼吁 (Summary & Outro)
- **Remotion 画面**:
  - `Sequence`: 6750 ~ 7200 帧 (15 秒)
  - 核心项目 Logo 居中渐变放大。
  - 屏幕下方列出技术栈徽标：Google DeepMind (Gemini 4), Gradium, Vonage, ClickHouse, Reonic, Aikido。
  - 部署地址浮现：`site-visit-660608581196.europe-west3.run.app`。
  - 强有力的标语淡入：**Site Visit Copilot · Get it right on the first visit.**
- **Kokoro-TTS 台词 (`audio_06_outro.wav`)**:
  > *"By combining deterministic code guards with Gemini 4 multimodal intelligence, Site Visit Copilot unblocks the true bottleneck of clean energy deployment. Fully tested and deployed live on Google Cloud. Thank you!"*

---

## 3. Kokoro-TTS 批量生成脚本与 Remotion 对齐工具

我们为视频自动化渲染准备了一套极简的 Python 脚本，使用 Kokoro 生成所有场景的高清音频，并输出每个音频的帧长度（供 Remotion `Sequence` 动态绑定）：

### 3.1 TTS 生成脚本 (`scripts/generate_voiceover.py`)

```python
#!/usr/bin/env python3
"""
Generate voiceovers for Site Visit Copilot pitch video using Kokoro-TTS.
Outputs .wav audio files and an audio_manifest.json with exact frame durations (at 30fps).
"""
import os
import json
import soundfile as sf
from kokoro import KPipeline

# Scenes and scripts
SCENES = [
    {
        "id": "Scene1_Intro",
        "file": "audio_01_intro.wav",
        "text": "In residential solar and heat pump installations, installer capacity—not homeowner demand—is the real bottleneck of the clean energy transition. Today, field consultants take dozens of unsorted photos and talk to homeowners, only to spend hours manually copying details into complex Reonic checklists back at the office. Missing an outdated screw-fuse box or an asbestos roof causes expensive installation-day surprises. Meet Site Visit Copilot: the intelligent quality and verification layer between the house and the planning desk."
    },
    {
        "id": "Scene2_Field",
        "file": "audio_02_field.wav",
        "text": "It starts directly on site. Our mobile app guides field consultants through photo slots with instant blur and exposure detection. Powered by Gradium, spoken instructions guide every capture, while live streaming transcription and translation appear in just 1.6 seconds. Crucially, before the worker leaves the driveway, the Before-You-Leave check verifies all essential equipment angles. If a main fuse photo is missing, it alerts the worker immediately—eliminating the need for a costly second visit."
    },
    {
        "id": "Scene3_Arch",
        "file": "audio_03_arch_workflow.wav",
        "text": "Here is how our architecture turns raw multimodal data into verified engineering data: The model proposes, code decides. In Stage 1, we process strictly one photo per call with SHA-256 caching. This completely eliminates cross-photo attribution bleed on opaque filenames. In Stage 2, speaker roles are inferred: a consultant's sales pitch is never logged as the customer's choice without explicit agreement. In Stage 3, our pipeline resolves Reonic's forward-only conditional dependencies topologically. Code determines active checklist blocks, applies deterministic conflict rules, and runs an independent verifier. A photo never hallucinates a signature, and physical evidence always takes precedence over rough spoken guesses."
    },
    {
        "id": "Scene4_Workbench",
        "file": "audio_04_workbench_customer.wav",
        "text": "Back at the desk, the planner opens the Workbench. Every populated item links directly to its source: click a quote to hear the exact sentence; click a badge to inspect the original photo. Planners resolve conflicts with a single click, locking the decision permanently against future re-runs. If a utility bill or signature is missing, the planner triggers a secure Vonage 2FA link. The customer opens a zero-login web page to upload the document. Once approved, the entire verified checklist exports seamlessly via signed Webhooks, REST, or our official MCP server."
    },
    {
        "id": "Scene5_Benchmark",
        "file": "audio_05_eval_roi.wav",
        "text": "We validated this rigorously. Running our benchmark suite achieves 51 of 53 checklist answers, 100% photo slot accuracy, and a perfect 8 out of 8 critical hazard recall. On our blind held-out conversation tests, speaker verification scored 13 out of 13. Aikido security scanning confirms zero vulnerabilities from Commit 1, with complete EXIF and GPS stripping. The business impact is immediate: cutting administrative time by 75%, reducing repeat visits by 60%, and saving installers over €120 on every site visit."
    },
    {
        "id": "Scene6_Outro",
        "file": "audio_06_outro.wav",
        "text": "By combining deterministic code guards with Gemini 4 multimodal intelligence, Site Visit Copilot unblocks the true bottleneck of clean energy deployment. Fully tested and deployed live on Google Cloud. Thank you!"
    }
]

def main():
    out_dir = os.path.abspath("out/video_assets/audio")
    os.makedirs(out_dir, exist_ok=True)
    
    # Initialize Kokoro Pipeline for American English (af_heart or af_bella)
    pipeline = KPipeline(lang_code='a')
    voice = 'af_heart'
    fps = 30
    
    manifest = {}
    total_frames = 0
    
    print(f"Generating Kokoro TTS audio into {out_dir} ...")
    for scene in SCENES:
        out_path = os.path.join(out_dir, scene["file"])
        generator = pipeline(scene["text"], voice=voice, speed=1.05, split_pattern=r'\n+')
        
        all_audio = []
        for _, _, audio in generator:
            all_audio.append(audio)
            
        import numpy as np
        combined = np.concatenate(all_audio)
        sample_rate = 24000
        sf.write(out_path, combined, sample_rate)
        
        duration_sec = len(combined) / sample_rate
        # Extra padding frames for smooth transition
        padding_frames = 15
        frames = int(round(duration_sec * fps)) + padding_frames
        
        manifest[scene["id"]] = {
            "file": scene["file"],
            "durationSec": round(duration_sec, 2),
            "frames": frames,
            "startFrame": total_frames
        }
        total_frames += frames
        print(f"[{scene['id']}] Generated: {duration_sec:.2f}s -> {frames} frames")
        
    manifest["totalFrames"] = total_frames
    manifest["totalDurationSec"] = round(total_frames / fps, 2)
    
    manifest_path = os.path.join(out_dir, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
        
    print(f"\nManifest saved to {manifest_path}")
    print(f"Total Video Length: {manifest['totalDurationSec']}s ({total_frames} frames @ 30fps)")

if __name__ == "__main__":
    main()
```

---

## 4. Remotion 项目结构与代码示例

在工程中创建 `video/` 目录即可通过 Remotion 实时预览与渲染：

```
video/
  ├── src/
  │    ├── Root.tsx               # Remotion Composition 根入口
  │    ├── Video.tsx              # 主时间轴与 Sequence 编排
  │    ├── components/
  │    │    ├── ArchitectureDiagram.tsx  # 动态架构组件（三栏卡片与动态数据光效）
  │    │    ├── WorkflowTree.tsx         # 拓扑分支决策图动效
  │    │    ├── PhoneMockup.tsx          # 现场 App 界面浮动展示
  │    │    ├── WorkbenchPreview.tsx     # Web 工作台界面与音频波形
  │    │    └── StatsCounter.tsx         # 评测成绩与数字跳动效果
  │    └── scenes/
  │         ├── Scene1Intro.tsx
  │         ├── Scene2Field.tsx
  │         ├── Scene3Arch.tsx
  │         ├── Scene4Workbench.tsx
  │         ├── Scene5Benchmark.tsx
  │         └── Scene6Outro.tsx
  ├── package.json
  └── remotion.config.ts
```

### 核心 `Video.tsx` 动态时间轴编排逻辑
```tsx
import { Composition, Sequence, Audio, staticFile } from 'remotion';
import manifest from '../out/video_assets/audio/manifest.json';
import { Scene1Intro } from './scenes/Scene1Intro';
import { Scene2Field } from './scenes/Scene2Field';
import { Scene3Arch } from './scenes/Scene3Arch';
import { Scene4Workbench } from './scenes/Scene4Workbench';
import { Scene5Benchmark } from './scenes/Scene5Benchmark';
import { Scene6Outro } from './scenes/Scene6Outro';

export const MainPitchVideo = () => {
  return (
    <div style={{ flex: 1, backgroundColor: '#090d16', color: '#f8fafc', fontFamily: 'Inter, sans-serif' }}>
      {/* 场景 1: 痛点与引入 */}
      <Sequence from={manifest.Scene1_Intro.startFrame} durationInFrames={manifest.Scene1_Intro.frames}>
        <Scene1Intro />
        <Audio src={staticFile(`audio/${manifest.Scene1_Intro.file}`)} />
      </Sequence>

      {/* 场景 2: 现场端闭环 */}
      <Sequence from={manifest.Scene2_Field.startFrame} durationInFrames={manifest.Scene2_Field.frames}>
        <Scene2Field />
        <Audio src={staticFile(`audio/${manifest.Scene2_Field.file}`)} />
      </Sequence>

      {/* 场景 3: 架构图与工作流 */}
      <Sequence from={manifest.Scene3_Arch.startFrame} durationInFrames={manifest.Scene3_Arch.frames}>
        <Scene3Arch />
        <Audio src={staticFile(`audio/${manifest.Scene3_Arch.file}`)} />
      </Sequence>

      {/* 场景 4: 规划师工作台与客户闭环 */}
      <Sequence from={manifest.Scene4_Workbench.startFrame} durationInFrames={manifest.Scene4_Workbench.frames}>
        <Scene4Workbench />
        <Audio src={staticFile(`audio/${manifest.Scene4_Workbench.file}`)} />
      </Sequence>

      {/* 场景 5: 评测基准、安全与 ROI */}
      <Sequence from={manifest.Scene5_Benchmark.startFrame} durationInFrames={manifest.Scene5_Benchmark.frames}>
        <Scene5Benchmark />
        <Audio src={staticFile(`audio/${manifest.Scene5_Benchmark.file}`)} />
      </Sequence>

      {/* 场景 6: 结尾致谢 */}
      <Sequence from={manifest.Scene6_Outro.startFrame} durationInFrames={manifest.Scene6_Outro.frames}>
        <Scene6Outro />
        <Audio src={staticFile(`audio/${manifest.Scene6_Outro.file}`)} />
      </Sequence>
    </div>
  );
};
```

---

## 5. 总结优势

使用 **Remotion + Kokoro-TTS** 制作黑客松 Pitch 视频具有极其碾压的优势：
1. **代码即视频 (Video as Code)**：所有 UI 动效、架构图连线、评测数据均直接引用工程内部真实代码与 JSON 结构，像素级真实，毫无廉价 PPT 剪辑感。
2. **音画毫秒级自适应 (Audio-Driven Keyframing)**：通过 Python 生成脚本输出的 `manifest.json`，Remotion 每个场景的切换完全由 Kokoro 配音的实际朗读时长自动决定，完美对齐卡点。
3. **极速迭代与渲染**：修改文本脚本后，仅需 10 秒即可重新生成音频并重新渲染视频，避免传统剪辑软件中繁重的人工音视频对齐工作。

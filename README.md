# ScoreDesk 2.2 · 钢琴练习室

Windows 离线应用。双击根目录的 **ScoreDesk.exe**。首次启动载入《Canon in D》。拖入 .musicxml、.xml 或 .mxl 即可导入，支持多首曲目和最近练习列表。

## 界面预览

**练习工作台** — 乐谱跟随、实时反馈、虚拟琴键与练习控制集中在同一屏：

![练习工作台](examples/Studio.png)

**左右手分键** — 节奏模式下用颜色和汉字标出双手目标键：

![左右手分键](examples/Hands.png)

**小节高亮同步** — 绿框跟随目标音符切换小节，右侧实时显示正确率：

![小节高亮同步](examples/Transition.png)

**预备拍** — 节拍练习开始时中央显示预备拍倒计时：

![预备拍](examples/Count.png)

**练习报告** — 整体与分项正确率、错误小节和练习历史：

![练习报告](examples/Report.png)

## 练习工作台

1. 选择节奏、音符或综合模式，再选左手、右手或双手。
2. 插入 MIDI 键盘后，从右上角状态进入并选择设备。弹键后检查屏幕琴键、力度和音名。
3. 默认 72 BPM、跟随乐谱拍号、预备一小节、容差 ±150 ms。MIDI 延迟补偿默认 0 ms。4/4 拍听完四个预备拍，下一拍开始。建议先调节音量。
4. 蓝色是当前练习目标，绿色表示正确，红色表示错误和漏弹，橙色表示音高正确但时间超差。绿框随目标音符同步切换小节。
5. 完成练习或点击停止后，工作台保持在当前页面，成绩和按键录音自动保存在本机。点击顶部「练习报告」查看分析与历史。

| 模式 | 练习目标 |
| --- | --- |
| 节奏 | 默认左手 C3、右手 C5。用指定琴键分别敲击各手的起音点，目标音高不参与判定。可关闭左右手分键，改用任意琴键 |
| 音符 | 随自己速度演奏，弹对后前进。同拍和弦要按住，直到目标音全部齐全。可选左右手分别推进 |
| 综合 | 同时判断正确音高和起音时间。节奏偏差、错音、漏弹与多弹都记录，但练习时钟继续运行 |

左右手默认键可自定义，分别是 MIDI 音高 48（C3）与 72（C5）。虚拟钢琴上用颜色和汉字标明。时间容差可选 ±50 至 ±250 ms。只有音符起音参与评分。

## 钢琴音色与低延迟

底部「钢琴音色」默认开启，下面的「发声引擎」默认是 **自动 · Pianoteq**：

| 引擎 | 说明 | 实测延迟（本机） |
| --- | --- | --- |
| Pianoteq 9（推荐） | ScoreDesk 启动原生 VST3 宿主 `app/PianoEngine.exe`，直接调用已安装的 `Pianoteq 9.vst3`，按系统默认播放设备自动选择最低延迟输出：ASIO → WASAPI 独占 → WASAPI 共享。界面显示实际采样率、缓冲区与估算延迟 | UR22C · ASIO 512 采样 @44.1 kHz ≈ 19 ms；Realtek 扬声器 · WASAPI 独占 192 帧 @48 kHz ≈ 5 ms |
| Windows GM | 旧版 Microsoft GS Wavetable Synth（Program 0）。由 Windows 内部混音并以较大缓冲输出，延迟通常 50–150 ms 以上，仅作兼容回退 | 明显延迟 |
| 备用 WebAudio | 系统合成器与 Pianoteq 都不可用时的蜂鸣音色 | — |

Pianoteq 模式下，屏幕琴键、电脑键盘、MIDI 输入与演奏回放都会送入 Pianoteq。物理 MIDI 键盘还会被引擎直接打开（与练习评分并行），因此弹键到出声不再经过界面 IPC；若直连端口失败则自动改走应用转发。未安装 Pianoteq 或加载失败时，会自动回退 Windows GM 并在界面说明原因。在雅马哈 Steinberg 控制面板中调小 ASIO 缓冲（如 128/256），延迟还能进一步降低（本机驱动当前只提供 512）。连接带内置音源的电钢琴而不想听双重声音时可关闭「钢琴音色」静音。

旧版延迟来源：所有琴键音原先都通过 `MidiBridge` 发给 Microsoft GS Wavetable Synth。该合成器由 Windows 音频引擎按较大缓冲渲染，是 50 ms 以上延迟的主要来源；Electron → 管道 → winmm 链路本身只有毫秒级。

## 报告、片段与循环

报告包含整体、音符、节奏正确率，偏差，漏弹、重试、多弹以及错误小节。点击错误小节可指定练习范围并循环。节奏和综合模式可选自动调速，每轮报告分别保存。演奏回放使用钢琴音色。

默认开启自动跟随。关闭跟随可手动滚动。连续视图和整页视图可相互切换，点击缩放百分比可还原。

## 测试和架构

用 tests/run.cmd 运行 Windows 桌面完整测试。结果写入 [最近测试报告](tests/last-run.txt)，截图写入 tmp。检查包括三种练习、和弦、复音、节拍器、MIDI 消息、Pianoteq 低延迟引擎（若本机可用会记录 ASIO/WASAPI 模式与缓冲）、报告、回放和长乐谱翻页滚动。

app/score.js 读取 MusicXML，app/practice.js 将谱面转换成音符和节奏时间轴，app/devices.js 调度节拍器、计时和音色（含 PianoEngine 客户端），app/view.js 排版并跟随目标。app/MidiBridge.cs 通过 Windows MIDI 接口接收键盘输入并负责评分时间戳；app/PianoEngine.exe 是独立的 C++ VST3 音频宿主，源码在 native/PianoEngine，网页只通过行协议向它发送音符。

重新编译引擎：运行 `native\PianoEngine\build.cmd`（使用本机 Visual Studio 2022 Build Tools 与 Windows SDK，VST3 SDK 头文件/宿主辅助代码在 native/vst3sdk，ASIO 接口头在 native/PianoEngine/third_party/asiosdk），把生成的 `native/PianoEngine/PianoEngine.exe` 复制到 `app/PianoEngine.exe`。可用 `PianoEngine.exe --devtest --verbose` 离线渲染自检，或用 `--device Realtek`、`--wasapi` 指定输出。

保留目录中的 Electron 运行时、node_modules、app、examples 和启动程序。新版不需要 Python、识别模型或联网。旧版识谱工具保存在 _archive/ScoreDesk-1.1。

# Method Adapter · Apple Liquid Glass & HIG (macOS 26 / iOS 26)

- **状态**：active（L2 视觉与材质方法对照，无 npm 依赖，可删）
- **定位**：为 `agentic-ui` 补充 Apple macOS 26 / iOS 26 **Liquid Glass** 玻璃拟态、景深层级、SF 排版与物理弹簧动效规范；不替代 `references/` 的结构与克制原则（行为先于皮肤、内容优先、无障碍底线）。
- **融合来源**：
  - `VoltAgent/awesome-design-md`（`design-md/apple/DESIGN.md`）：SF Pro 光学字号/字距、深色高纯度表面与 Apple System Blue 唯一主强调色。
  - `bowen31337/apple-design`（`references/liquid-glass.md`）：4 层 Liquid Glass 材质堆栈、SVG 折射滤镜与 `prefers-reduced-transparency` 降级。
  - `sohumsuthar/liquid-glass`（`PHYSICS.md`）：macOS 26 Control Center 实测亮度传输曲线（`L_glass = 0.58 * L_backdrop + 34`，饱和度补偿 `172%–185%`）与超椭圆（Squircle）折射边缘。
  - `lucasromerodb/liquid-glass-effect-macos`：双层内高光镜面边（specular rim）与弹簧贝塞尔曲线。

## 1. 4 层 Liquid Glass 材质堆栈（Web CSS 实现）

玻璃质感必须建立在**有真实明暗层次的环境光壁纸（Aurora Mesh）**之上；纯黑纯灰死背景上加模糊不会产生通透感。

1. **校准半透明底色（Calibrated Tint）**：
   - Ultra-thin（顶栏/悬浮胶囊）：`rgba(28, 30, 38, 0.44)`，`blur(18px) saturate(175%)`
   - Regular（主面板/容器）：`rgba(26, 29, 38, 0.54)`，`blur(28px) saturate(185%)`
   - Elevated（嵌套卡/高亮项）：`rgba(42, 46, 58, 0.52)`，`blur(20px) saturate(180%)`
   - Modal / Dialog（顶层浮层）：`rgba(24, 27, 36, 0.84)`，`blur(36px) saturate(190%)`（保证文字高对比不透字）
2. **方向性镜面高光与发丝边（Directional Specular Rim）**：
   - 顶边受光高光：`inset 0 1px 0.5px rgba(255, 255, 255, 0.22)`
   - 四周发丝轮廓：`inset 0 0 0 0.5px rgba(255, 255, 255, 0.11)`
   - 环境投影：`0 18px 44px rgba(0, 0, 0, 0.42)`
   - **禁止**在玻璃卡上叠加 3px 霓虹粗左边框或高饱和外发光，保持纯净光学边缘。
3. **可选 SVG 边缘折射（Chromium 渐进增强）**：
   - 仅用于顶部悬浮导航胶囊或 Hero 主胶囊，通过 `<feTurbulence>` + `<feGaussianBlur>` + `<feDisplacementMap>` 实现轻微液态折射；Safari/Firefox 自动降级为纯净 `backdrop-filter: blur() saturate()`。
4. **同心圆角（Concentric Radii）**：
   - 外栏容器 `22px` → 内部卡片 `14px` → 控件/按钮/分段控制器 `999px`（Apple Pill）。

## 2. Apple System 色板与 Vibrancy 文字层级

- **唯一主强调色**：Apple System Blue `#0A84FF`（悬停 `#409CFF`）。
- **克制语义色（仅用于真实状态，不做装饰色块）**：
  - 健康/通过：`#30D158`（Apple Green）
  - 告警/注意：`#FF9F0A`（Apple Orange）
  - 阻断/高危：`#FF453A`（Apple Red）
  - 辅助/AI：`#5E5CE6`（Apple Indigo）
- **Vibrancy 文字不透明度**（在深色玻璃上自动融合底光且保持 ≥4.5:1 对比）：
  - Primary：`rgba(255, 255, 255, 0.94)`
  - Secondary：`rgba(235, 235, 245, 0.62)`
  - Tertiary：`rgba(235, 235, 245, 0.36)`
  - Hairline Separator：`rgba(255, 255, 255, 0.09)`

## 3. 排版、选中与物理动效

- **字体栈**：`-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", sans-serif`；数字与日志统一 `ui-monospace, "SF Mono", Menlo, monospace` + `font-variant-numeric: tabular-nums`。
- **光学字距**：大标题 `-0.022em`，小标签 `+0.01em`；留足呼吸感（外栏 `14px` 间距，卡片 `14px–16px` 内边距）。
- **选中克制**：导航、按钮、徽章、标题铬设 `user-select: none`；日志、路径、ID、诊断正文保持 `user-select: text`。
- **弹簧与降级**：
  - 交互弹性：`cubic-bezier(0.22, 1.12, 0.36, 1)`，点击轻压 `scale(0.985)`。
  - 必须响应 `@media (prefers-reduced-motion: reduce)`（停止壁纸漂移与光带动画）与 `@media (prefers-reduced-transparency: reduce)`（提升卡片底色不透明度至 `0.92`）。

## 4. 光影视觉动线（Volumetric Optical Beam · 暗场秩序法则）

参考 Relatia / Kites Motion 暗场光束美学，与 Liquid Glass 结合时遵循：

- **单一光束引导视线**：深曜石黑底（`#050507`）上只用**一束由左向右自然晕开的暖香槟光（`rgba(255, 240, 212)`）→ 经中心焦腰微折射为冷冰蓝光尾（`rgba(156, 202, 255)`）**，同时完成「留住视觉焦点」与「照亮右侧暗部信息流」，避免多色霓虹光斑混杂。
- **镜面受光一致**：玻璃面板的顶部发丝高光略带暖白（`rgba(255, 246, 230, 0.20)`），主 CTA 与当前焦点胶囊采用高质感象牙白底配深墨字（`#F8F4EC` / `#09090B`），把彩色严格让位给真实语义状态（健康绿/告警橙/高危红）。

## 5. 升级与迁走

- 本文件属 `library/methods/` 可插拔适配器；若项目改用其他视觉体系，删除本文件与 `library/INDEX.md` 对应行即可，`references/` 不受影响。

# 0002：核心仿真引擎与浏览器表现层解耦

我们采用 `HTML5 Canvas 2D` 负责球台与球体渲染、`React` 负责外层交互界面，并强制将核心物理引擎与规则引擎放在零浏览器依赖的纯 `TypeScript` 模块中。

## Considered Options

- **PixiJS / Three.js 渲染框架**：功能强大，但 2D 俯视斯诺克全场仅 22 颗球与 1 张静态球桌，引入 WebGL 渲染栈会增加包体和调试复杂度，而原生 Canvas 2D 配合离屏静态球桌缓存已可稳定跑满高刷帧率。
- **将物理/规则状态直接耦合在 React 或 Canvas 帧循环中**：会导致规则与物理难以做纯 headless 单元测试，也不利于后续移植微信小游戏或接入联机/AI 推演。
- **纯 TS 核心内核 + Canvas 2D 渲染 + React UI（已采纳）**：表现层仅消费每帧状态快照与事件，核心层可在 Node/Vitest 下高速离线运行。

## Consequences

- 核心模块（`src/core/`）严禁引用 `window`、`document`、`CanvasRenderingContext2D` 或 React API。
- 物理推演与界面刷新完全分离，天然支持确定性回放与快速自动化测试。

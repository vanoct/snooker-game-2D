# AGENTS.md

## Agent skills

### Issue tracker

本仓库通过 GitHub Issues（`vanoct/snooker-game-2D`，使用 `gh` CLI）跟踪需求、工单和规格。详见 `docs/agents/issue-tracker.md`。

### Triage labels

使用默认的 5 个标准分诊标签（`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`）。详见 `docs/agents/triage-labels.md`。

### Domain docs

采用单一限界上下文布局（根目录 `GLOSSARY.md` 与 `docs/adr/`）。详见 `docs/agents/domain.md`。

### 中文输出

使用简体中文交流时，表达应自然、直接。普通叙述使用完整中文；专用概念首次出现时可附英文，后文沿用一致的中文称呼。产品名、命令、代码标识符和配置值保持原样。提问、任务和状态汇报应清楚说明实际行动与结果，不逐字直译英文，不堆砌术语。涉及状态、条件和操作时，保持含义准确。

### 开发流程与模型分工

- **开发方案**：由 `Gemini Neon (High)` 生成实现方案、边界和拆分步骤；当前主会话处于其他模型时，派发 `Model: "Gemini Neon (High)"` 的只读子智能体完成方案设计。
- **代码编写与修复**：所有业务代码、配置与测试文件的编写、修改及审查问题修复，均派发带写权限的子智能体并指定 `Model: "Gemini Helium (High)"` 完成。
- **双轴代码审查**：每轮实现完成后，启动两个独立上下文的并行只读子智能体，均指定 `Model: "Gemini Helium (High)"`，按 `.agents/skills/code-review/SKILL.md` 分别执行 **Standards** 与 **Spec** 审查并分开汇报结果。

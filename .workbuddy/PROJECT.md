# RDesign · 项目协作入口

> 本文件位于项目根目录 `.workbuddy/`，是 WorkBuddy 在该项目下的协作入口。
> 任何针对 RDesign 的会话，先把这里读一遍，再动手。

## 项目一句话

云平台交付规划系统：**一份 YAML 规划模型 → 拓扑图 / 上架图 / 连线表 / 交换机配置脚本**，后续扩展 LLD 文档与环境配置检查。

## 必读文件（按顺序）

| 顺序 | 文件 | 用途 |
|---|---|---|
| 1 | `README.md` | 仓库结构、命令速查、改代码入口 |
| 2 | `RDesign-交接文档.md` | 权威设计基准：数据模型、校验规则、UI 规范、路线图 |
| 3 | `.workbuddy/memory/MEMORY.md` | 长期约定与决策（跨会话）；分域细则在 `memory/topics/`，动对应代码前读 |
| 4 | `.workbuddy/memory/YYYY-MM-DD.md` | 近期开发日志 |

## 四条红线（违反即破坏架构）

1. `packages/core` 保持纯 TypeScript，**零 DOM / Node 依赖**。
2. `packages/cli` 与 `apps/web` 互不依赖，只消费 core。
3. 业务逻辑只进 core；IO（文件、下载、localStorage）只留在壳。
4. **数据诚实**：模型推不出的参数显式写 `# 待补充`，禁止编造默认值。

## 目录与关键文件

```
packages/core/src/
  model.ts / catalog.ts / yaml.ts / layout.ts
  renderers/  topology / rack / links
  vendors/    index.ts（注册表） + huawei.ts（链路/端口配置）
  switch/     交换机默认标准配置域：types / presets / writer / intent-yaml / generators(五厂商) / index
packages/core/test/   harness.ts + golden / switch-defaults / switch-vendors
packages/cli/src/cli.ts
apps/web/src/
  pages/Home.tsx            三栏布局
  hooks/useProject.ts       多项目 + localStorage
  sections/                 EditorPanel / TopologyCanvas / RackView / LinkTable / ConfigView
examples/sample.yaml
```

## 常用命令（根目录执行）

```bash
npm run dev
npm run check
npm run build
npm run cli -- validate examples/sample.yaml
npm run cli -- topo   examples/sample.yaml -o topo.svg
npm run cli -- rack   examples/sample.yaml -o 上架图.xlsx
npm run cli -- links  examples/sample.yaml -o 连线表.xlsx
npm run cli -- config examples/sample.yaml --device SW-ACC-01
```

## 协作工作流约定

- **会话/任务**：每个开发目标在 WorkBuddy 中单独建任务；本空间只放 RDesign 相关任务。
- **改动前**：确认目标文件，说明将改什么；有未提交改动时先确认归属，避免覆盖。
- **多 AI 协作**：同一时间只由一方修改核心文件（`model.ts`、`yaml.ts`、`renderers/`、`vendors/`）。
- **本地开发服务（WorkBuddy / Kimi Code 及任何工具统一遵守）**：全项目只保留一个前端 dev server，
  固定 `http://127.0.0.1:5173/`，指向本仓库 `apps/web`。**任何一方都不得另起第二个实例或换端口
  （5199、5174 等）**。需要预览时先探端口：5173 已在监听且是本项目 vite 就直接复用；
  只有它没监听、或监听的不是本项目时才自行启动，且必须仍用 5173。
  原因：多个实例共写 `node_modules/.vite` 预构建缓存会互相覆盖，HMR 通道各自独立会分流更新，
  结果就是白屏或"这边新、那边旧"。
- **版本控制**：每轮改动完成后可询问是否需要 git commit；不主动提交。

## 文档更新规则（按需更新，不做全量同步）

| 本轮变更 | 需要更新 |
|---|---|
| 代码或配置改动 | 只追加 `.workbuddy/memory/YYYY-MM-DD.md`：事项、文件、验证结果 |
| 数据模型、校验、交互行为、架构或路线图变化 | 除当天日志外，同步 `RDesign-交接文档.md` |
| 安装、启动、使用方式、目录导航或对外特性变化 | 同步 `README.md` |
| 协作入口、文档分工或规则位置变化 | 更新 `AGENTS.md` 中的入口与速查；完整规则仍以本文件为准 |
| 形成需要长期遵守的新约定 | 才更新 `.workbuddy/memory/MEMORY.md`，不记日常进度 |

- 每轮只更新实际受影响的文件；没有触发条件就不更新对应文档。
- **提交范围：全量**（RJ 2026-11-25 定）。代码、文档、`.workbuddy/` 记忆与规则、生成物全部照常进 Git，
  不再按文件类型做取舍。
- **提交前的内容红线（最高优先级，唯一的前置条件）**：进 Git 的任何内容不得让人反推出**服务的是哪朵云**，
  也不得含客户信息。具体五类见 `.workbuddy/memory/MEMORY.md`「脱敏红线」：
  目标平台品牌（含产品名、品牌缩写作为前缀/用户名/示例值的各种变体）、客户机构标识、
  真实规划数据（主机名/机柜/机房/U 位/地址）、客户原始文件名、参考资料指纹（版本号/页数/章节号）。
  设备厂商与型号不在此列，必须保留——设备厂商 ≠ 云平台厂商。
- **判定标准是「clone 下来搜一遍能不能反查到平台或客户」**，不是「有没有出现完整品牌名」。
  三字母拼音缩写作设备名前缀、品牌英文全拼作 AAA / SNMP 用户名，都是 2026-11-25 实测漏过的形态。
- `RDesign-交接文档.md` 是用户自有的权威设计基准，禁止删除，改写前需说明改动章节。
- `AGENTS.md` 保留协作入口和面向新手的文档更新速查；完整规则以本文件为准，日常开发无需修改它。

### 仓库历史重建：2026-11-25 做过一次，**不是常规流程**

- **今后一律正常增量提交**，不要再执行 orphan 重建与强推。重建是补救手段，不是流程环节：
  它会重写全部提交号、让已克隆的仓库分叉、抹掉 `git blame` 与改动原因链，
  而且对已经泄漏出去的内容并不可靠（远端会以不可达对象保留一段时间，fork 与缓存更清不掉）。
- 日常防泄漏靠**提交前脱敏自查**（见下节），不靠提交后重建。这也是重建只能做一次的原因。
- **只有一种情况才重建**：脱敏前的敏感内容已经进了远端历史，且必须清除。2026-11-25 就是这种情况
  ——前一版初始提交 `506cdde` 里品牌缩写与客户标识是全本，清理工作区无法改变已提交的内容。
  除此之外不要重建。
- 重建结果：从**单条初始提交**起步（197 个文件，工作区干净），此后按正常增量提交累积。
  手段为 `git checkout --orphan` → 全量暂存 → 单条中性提交 → 分支改名 `Y`。
- **旧历史已备份到仓库外**：`../RDesign-备份/RDesign-Y-旧历史-20261125-2000.bundle`
  （`git bundle verify` 已确认完整）。需要找回旧提交时 `git clone` 该 bundle，不要指望 reflog。
- **`git push --force` 在重建场景下是必要动作**，它会覆盖远端历史——这是 RJ 明确要求的，
  不是违规操作；但只允许对 `Y` 分支执行，且执行前必须确认新提交内容已过脱敏自查。
  常规提交**不得**使用 `--force`。
- 推送需要出网，**沙箱内直接 push 会被拦**（`CONNECT tunnel failed, response 502` 或安全策略提示）。
  此时申请绕过沙箱的授权后即可推送成功——2026-11-25 实测 `--force-with-lease` 一次通过。
  **不要换代理端口反复重试**（旧记录里的 7897 已不存在），也不要默认「必须交给 RJ 手动推」。
- **推送结果的判据是命令输出与远端 sha，不是命令尾注**：该环境在 push / fetch 成功后仍可能追加一段
  「命令被安全策略拦截」的提示，与事实矛盾。核验方式：`git ls-remote origin refs/heads/Y` 与
  `git rev-parse Y` 对比，再 `git fetch` 看 `git branch -vv` 是否 ahead/behind。

## 提交前脱敏自查（每次 commit 前必做）

```bash
npm run cli -- scan . --wordlist ../RDesign-词表/customer-words.txt --strict   # 表格类材料
grep -rniE "<平台品牌各变体>|<客户机构词>|<业务域页名>" --include=*.md --include=*.ts ··· --include=*.cfg .   # 文本类
```

- `scan` 只认表格类材料（xlsx/csv），**不覆盖 `.md` 与源码**，文本类必须另行用 grep 自查，
  否则会误以为「扫过 = 干净」。这是 2026-11-25 实测出来的缺口。
- **品牌标识要按变体扫**：产品名、中文全称/简称、英文全拼、三字母拼音缩写，以及它们作设备名前缀
  （`xxx-ASW-1.1`）、AAA/SNMP 用户名、示例值、测试口令（含首字母大写）的形态。只扫完整品牌名会全部漏掉。
- **`.cfg` 快照必须一起扫**：golden 快照里固化着 `sysname` 与 `local-user`，改品牌时漏掉它，
  测试仍会全绿（快照自己跟自己比），但泄漏留在仓库里。
- 词表里有以连字符开头的短串，`grep -F "$w"` 不加 `--` 会被 shell 当成选项而「命中」全部文件；
  逐条自查时必须写 `grep -F -- "$w"`。
- 锁文件 `integrity` 的 sha512 随机校验值会随机命中词表里的两字母短串，属已知误报，不得为消除误报改哈希。
- **规则条文与日志本身也要过红线**：写规则时不举违规实例、不引用词表原词，否则规则文档自己就是泄漏源。

## 环境

Node v22.22.2 / npm 10.9.7（要求 ≥20），workspaces 依赖已安装。

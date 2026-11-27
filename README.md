# RDesign — 云平台交付规划系统

一份规划模型（YAML）派生全部交付物：网络拓扑图、机柜上架图、设备连线表、交换机配置脚本；后续扩展 LLD 文档、环境配置检查。

**权威设计基准**：[《RDesign-交接文档.md》](./RDesign-交接文档.md)（数据模型、校验规则、UI 规范、路线图、AI 协作机制）。

## 当前特性

- **单一事实源**：所有交付物由同一个 `Project` 模型派生
- **多项目管理**：创建、切换、删除、保存、下载多个独立项目，项目在左侧列成一棵树
- **三栏可拖拽布局**：左侧项目树 / 中间规划效果 / 右侧表单与 YAML
- **拓扑交互**：节点拖拽、Shift+拖拽创建连线、多连线扇形展开
- **设备目录**：服务器 / 交换机 / 安全设备 / 其他分类；每类带**角色**（CSW/PSW/ASW、master/compute/ebs、边界防火墙/堡垒机…），型号按厂商做成可搜索下拉
- **命名校验**：服务器主机名强制全小写（error 阻断），交换机名与角色不一致时告警
- **本地持久化**：项目数据自动保存到浏览器 localStorage
- **AI 协作**：接入 WorkBuddy 协作体系，支持多 AI 工具交接开发

## 仓库结构

```
RDesign/
├── packages/core              核心库（纯 TypeScript，零 DOM/Node 内置模块依赖）
│   ├─ src/model.ts              规划模型 + 示例项目 + 类型着色
│   ├─ src/catalog.ts            设备分类、角色、厂商、型号目录
│   ├─ src/hostname.ts           主机名规则（服务器强制全小写 + 归一化）
│   ├─ src/yaml.ts               YAML 解析/序列化 + 校验器（error 阻断 / warn 放行）
│   ├─ src/plane.ts              网络平面枚举（模型与交换机配置域共用）
│   ├─ src/ip.ts                 IPv4 / CIDR 判定（校验 / LLD / 规划共用一套）
│   ├─ src/rack-slot.ts          机柜 U 位占用（冲突枚举 / 找空位 / 无机柜设备点名，三处共用）
│   ├─ src/layout.ts             拓扑分层自动布局
│   ├─ src/renderers/            渲染器：topology(SVG) / rack(SVG+xlsx) / links(csv/md/xlsx) / lld(十张表) / lld-docx(Word)
│   ├─ src/vendors/              链路级配置模板注册表（当前：华为 VRP）
│   ├─ src/switch/               设备级默认标准配置（五厂商）+ VLAN 归属规则 + 前置只读工具
│   └─ src/env/                  v2 环境配置检查：采集契约 / 15 条规则 / Markdown 报告
├── packages/cli               命令行薄壳（Node + tsx，core 的消费者）
├── apps/web                   React 网页壳（core 的消费者，三栏布局 + 多项目）
│   ├─ src/pages/Home.tsx        主页面：顶栏 + 左菜单 + 中视图 + 右表单
│   ├─ src/hooks/useProject.ts   多项目状态 + localStorage 持久化
│   ├─ src/lib/projectTree.ts   左侧项目树展开态（纯函数，配 test/projectTree.test.ts）
│   ├─ src/sections/             EditorPanel / TopologyCanvas / RackView / LinkTable / ConfigView
│   ├─ src/components/model-picker.tsx  型号可搜索下拉（含手填）
│   └─ src/components/ui/        shadcn 风格基础组件
├── scripts/                   文档生成（test-cases.ts）与客户机采集（collect/collect-env.sh，只读）
├── docs/                      软件设计文档、需求跟踪表、测试用例清单、规划数据与口令处理规则
├── examples/sample.yaml       示例规划文件
├── examples/env-facts.sample.json  示例采集结果（合成数据，用于演示 envcheck）
├── .workbuddy/                WorkBuddy 协作体系（项目定位、长期记忆、每日日志）
├── AGENTS.md                  AI 工具项目级指令（指向 .workbuddy）
└── RDesign-交接文档.md         交接文档（权威设计基准，Y 分支已纳入跟踪）
```

分层红线：**core 不依赖任何壳，壳之间不互相依赖；业务逻辑只许进 core，IO 只许留在壳**。

## 开发环境

要求：Node.js ≥ 20（x86 / arm64 Linux 均可，依赖全部为纯 JS）。

```bash
npm install            # 根目录一次安装（npm workspaces）

# 网页端开发（全项目只保留这一个实例）
npm run dev            # http://127.0.0.1:5173

# CLI（等价于 rdesign 命令；相对路径按执行命令时的目录解析）
npm run cli -- validate examples/sample.yaml
npm run cli -- topo     examples/sample.yaml -o topo.svg
npm run cli -- rack     examples/sample.yaml -o 上架图.xlsx
npm run cli -- links    examples/sample.yaml -o 连线表.xlsx
npm run cli -- ports    examples/sample.yaml -o 端口表.xlsx
# 交付用规划文档（LLD）：10 张表（含辅材汇总）+ 条目数自检，同时写出 manifest 清单
npm run cli -- lld      examples/sample.yaml --intents ./intents -o LLD.xlsx
# Word 版（甲方评审用）：八张数据表 + 说明，宽表自动 A3 横向，上架图仍看 xlsx
npm run cli -- lld      examples/sample.yaml --intents ./intents -o LLD.docx
npm run cli -- config   examples/sample.yaml --device SW-ACC-01

# 由项目台账 + 网段派生交换机意图（不再手写每台意图）
# VLAN 集合按「结构 × 角色 × 平面 × 用途」定，端口与 M-LAG 配对按链路事实定
# 地址类字段（loopback / M-LAG 对的本机 VLAN-IF 实地址 / OSPF 互联地址）一律报缺
npm run cli -- derive   examples/sample.yaml -o ./intents
# 给了互联地址与 VLAN 才启用 OSPF（意图校验要求 enabled 必须带地址）
npm run cli -- derive   examples/sample.yaml -o ./intents \
  --interlink-vlan 4063 --interlink-ip dc-ASW-1.1=169.254.255.252 --interlink-ip dc-ASW-1.2=169.254.255.253
npm run cli -- switch-batch ./intents -o ./configs   # 派生的意图直接批量生成配置

# 交换机配置（管理平面 / AAA / SSH / SNMPv3 / VLAN / 二层防护 / M-LAG / 端口平面 / 路由平面）
# 意图里用 structure + role + plane + aswKind 描述设备位置，VLAN 集合按 Y云 最佳实践归属推导
# ports / routing 给出才生成端口与路由：OSPF 跑在 M-LAG 横连上传 loopback，iBGP 经 loopback，上行 eBGP 走直连口
npm run cli -- switch-init -o switch-intent.yaml     # 生成单台意图模板
npm run cli -- switch      switch-intent.yaml -o 默认配置.txt
npm run cli -- switch-batch ./intents -o ./configs   # 逐份意图批量生成，汇总待补充清单

# 地址池 + 设备组批量规划：输入 IPv4 地址池、厂商/角色/型号和数量，自动展开每台配置
# 每两台自动配对并分配管理、Loopback、M-LAG 心跳和 OSPF 互联地址
npm run cli -- switch-plan-init -o switch-plan.yaml
npm run cli -- switch-plan switch-plan.yaml -o ./configs

# 只读核对：把真实上线配置拉进来跟最佳实践归属规则比
# 输出「应终结 / 实际 / 缺失 / 多出 / 目录外（项目自定义）」五列，配置里的其它行不读
npm run cli -- switch-ref-audit ./参考配置 --structure triple-separated --plane biz-outer --from-name

# 只读敏感值自查：列出哪些材料含口令/密文，只给行列号与字段名，不回显原值
# 默认不阻断（产物口令本就是明文）；要挂提交前检查时加 --strict，有命中即退出码 1
npm run cli -- scan ./参考规划/客户甲-IP规划-v5.xlsx -o 敏感值自查报告.md
# 可选客户词表放在仓库外，每行一词，空行与 # 注释忽略；命中只报位置，不回显原词
npm run cli -- scan . --wordlist ../RDesign-词表/customer-words.txt --strict

# 工作簿结构探测：每张表每列猜成什么字段、依据、置信度（low 的必须人工确认）
# 只读、不产出导入结果；敏感列只报列名，样例值不显示
npm run cli -- inspect ./参考规划/客户甲-IP规划-v5.xlsx -o 结构探测.md

# 规划表导入：列口径必须由人指定（按 Excel 原列号），导入器只做取值、拆分与校验
# 不带 --project 只解析不落盘；带了才合并，并另存 <项目名>-imported.yaml（原文件不动）
npm run cli -- import-template networks                    # 打印网段列映射模板
npm run cli -- import ./参考规划/IP规划.xlsx --kind networks --sheet 网段 \
  --columns plane=1,vlan=2,cidr=3,terminatedBy=4 --project examples/sample.yaml -o 导入后.yaml
npm run cli -- import ./设备台账.xlsx --kind devices --sheet 设备 \
  --columns name=1,type=2,model=3,rack=4,u=5,height=6 --project examples/sample.yaml

# 规划角色 → 配置角色的映射现状（LLD 里的 VASW / StorSASW 等，对应到 role+plane+aswKind）
# 不猜：没有映射的角色就列在“还不能生成”里，说明卡在哪一项
npm run cli -- switch-role-map --structure triple-separated
npm run cli -- switch-role-map --template -o role-map.yaml   # 生成空白映射表模板
npm run cli -- switch-role-map --map role-map.yaml           # 用填好的表重新判定

# v2 环境配置检查：采集脚本跑在目标机上（只读、不改任何配置、不装包）
# 判定与报告全在本地做；缺数据的项会被标成「未采集」，不会算作通过
bash scripts/collect/collect-env.sh > facts.json
npm run cli -- envcheck facts.json -o 环境检查.md
# 给 --project 才能核对「主机名与台账一致」「物理盘数与规划一致」
npm run cli -- envcheck facts.json --project examples/sample.yaml -o 环境检查.md

# 检查与构建
npm test               # core 28 个文件 + web 2 个文件（项数以输出为准）
                       # 含五厂商全文快照、型号面板、规划表导入、批量规划、最佳实践、端口与路由、
                       # 配置平面装配、文档一致性等
npm run test:update -w @rdesign/core   # 重写五厂商配置全文快照（必须逐行读 diff 再更新）
npm run test:cases     # 重新生成 docs/测试用例.md（改了 test(...) 之后跑；忘了跑 npm test 会报错）
npm run check          # core 构建 + Web TypeScript 检查
npm run build          # 输出 apps/web/dist/
```

## 使用说明

1. 启动后默认打开示例项目。
2. 顶栏是当前项目名 + **导入 YAML** / **保存配置** / **下载配置** / **重置示例**；项目的创建、切换、删除都在左侧。
3. 左侧是项目树：每个项目一行，点箭头展开它自己的四个视图（拓扑 / 上架图 / 连线表 / 配置脚本），
   点项目名切到该项目并看概览，点视图看中间区域。多项目时这一列就是全部项目清单。
   **各项目的展开状态互相独立**：展开一个不会把其他项目收起来，可以同时开着两个项目的视图对照看。
   列表底部「+ 创建项目」新建，项目行右端悬停出删除图标（二次确认会报清删掉多少设备/链路/机柜/网段）。
   - **项目**：当前项目概览——Region / AZ / 机柜 / 设备 / 链路 / 网段数量
   - **拓扑**：拖拽节点、Shift+拖拽连线、滚轮缩放
   - **上架图**：机柜与设备管理，设备按分类组织；选中厂商会写入设备厂商字段，决定配置模板；
     每台设备可选**角色**（决定 VLAN 归属与配置规则），型号为可搜索下拉（列表里没有的直接输入即可采用）。
     机柜总 U 数限 **1-60U**（`core/src/limits.ts`）：上架图逐 U 渲染，超限会把页面卡死；
     表单拒绝超限输入，老数据里的越界 U 数按 60U 显示并点名，不静默改写数据。
     VLAN 一律 **1-4094**（`limits.ts` 的 `MIN_VLAN_ID / MAX_VLAN_ID`）：录入侧超范围不写回，
     `validateProject` 对链路 / 网段 / 设备声明的 `vlans` 报 error，配置生成侧（链路配置与五厂商
     默认配置）对脏数据过滤非法值，绝不出「vlan -1」这种非法命令。
   - **连线表**：以交换机为主体，一台交换机一块，对端可以是服务器、存储、防火墙或另一台交换机；
     不再单独出「服务器接线表」——服务器接哪台交换机、哪个口，只有从交换机侧才看得出来。
     行内只列施工需要的四项：连线关系、线缆类型、长度(m)、两端标签；**不含 VLAN / 平面列**——
     VLAN 归属见 LLD 的「按角色设备明细」。线缆类型是可采购的规格全称（由介质经 `cables.ts` 映射），
     长度写规格长度（实测值向上取到有货档，差额进备注）；末尾接「辅材汇总」，按类型×长度统计根数。
     页面与三种导出同一口径：Excel 一台交换机一张工作表、末表为辅材汇总；CSV 多一列「交换机」
     标明每行归属（注释行被 Excel 丢掉后仍认得出是哪台交换机）。LLD 仍按甲方模板保留
     「服务器接线表 / 交换机接线表」两张表。交换机之间的链路两端各列一次、没有链路的交换机被点名。
     右侧编辑表单同样以交换机为一级菜单：所有交换机都列出、各自可折叠各自可添加，与中间表逐块对齐
   - **配置脚本**：两个通道——
     - **设备配置**：选中项目里的一台交换机，生成**整份**配置（11 个平面）。数据按台账与连线派生
       （`deriveIntents`，与 `rdesign derive` 同一条路径），端口段直接按实际链路出聚合口与 trunk/access；
       缺参数写 `{字段名}` 占位，末尾分「必备 / 骨架可选」两节。派生的意图可临时改写（「编辑意图」），
       改动只在内存、关掉即回到项目派生值；派不出来的设备（角色或厂商不匹配）在列表里单列并写明原因
     - **批量规划生成**：按设备组填厂商、角色、型号、数量和 IPv4 地址池，自动展开每台配置；
       支持五厂商 VLAN 网关、VRRP/DHCP、M-LAG、OSPF/BGP、结果分台查看与下载
4. 右侧「表单 / YAML」双通道编辑，实时同步。表单可直接录：
   - 「项目」页签：Region、AZ、**网段**（平面 / VLAN / CIDR / 网关 / 用途 / 终结设备）
   - 「上架图」页签：机柜（含**机房与房间号**）、设备卡折叠区（**SN / CPU / 内存 / 磁盘 / BMC / 多平面地址**）
5. **服务器主机名必须全小写**：表单里输入大写会即时转小写；YAML 里写大写会判 error 并给出改后写法（规则见 `core/src/hostname.ts`）。
6. 口令**不做脱敏**：导入的口令原样进意图、明文写进生成的配置（施工要能直接粘贴执行）。
   唯一红线是原始规划文件不进仓库——规则见 `docs/规划数据与口令处理-v2.md`。
7. 左右分隔条可拖拽调整面板宽度。

## 交换机批量规划规则

- BGP AS、业务 VLAN、OSPF 互联 VLAN（4094）、M-LAG 域号（1）按最佳实践预填且可修改；显式填写的项目值优先，不会被默认值覆盖。
- IP 地址、端口和口令不编造。管理、Loopback、心跳、OSPF 地址池由用户提供，系统按设备数量自动分配并检查容量与重复地址。
- 每组每两台自动组成 M-LAG 对，域号逐对递增；奇数最后一台保持独立，不分配无用的配对地址。
- 提供 VLAN 的实际 IP 或 VRRP 地址时才生成 VLAN 网关；只有 CIDR 时仅用于 BGP 宣告。
- 在 `physicalPorts` 中列出本机实际端口后，未被 peer-link、心跳、聚合成员或三层互联占用的端口，**默认逐口显式生成 `shutdown`**。
  也可用 `unusedPorts` 额外指定关闭端口；把已占用端口列入其中会直接阻断。只有显式设置 `shutdownUnused: false` 才关闭此行为。
- NQA/BFD、IPv6 路由和复杂逐台上下联仍未自动展开；复杂链路可通过设备组 `nodes` 或单台意图补充。

## 自己改代码的入口速查

| 想改什么 | 改哪里 |
|---|---|
| 模型加字段（如 Eth-Trunk） | `packages/core/src/model.ts`（可选字段直接加，不用动别处） |
| 设备厂商、角色与型号目录 | `packages/core/src/catalog.ts` |
| 主机名规则（服务器小写） | `packages/core/src/hostname.ts` |
| 敏感值自查（只读，密文/口令/敏感列） | `packages/core/src/switch/sanitize.ts` |
| 参考配置核对（VLAN 归属差异） | `packages/core/src/switch/reference-config.ts` |
| 地址池 + 设备组批量规划 | `packages/core/src/switch/batch.ts` |
| 未使用端口计算 | `packages/core/src/switch/plan.ts` |
| 五厂商默认配置与 VLAN 网关 | `packages/core/src/switch/generators/` + `packages/core/src/switch/gateway.ts` |
| Web 批量规划表单 | `apps/web/src/sections/SwitchBatchPanel.tsx` |
| 校验规则（含网段与 IP） | `packages/core/src/yaml.ts` 的 `validateProject` |
| 设备台账 / 机柜机房 / 网段模型 | `packages/core/src/model.ts` 的 `Device` / `Rack` / `NetworkSegment` |
| 拓扑布局规则 | `packages/core/src/layout.ts` 的 `LAYER_ORDER` |
| 华为配置生成规则 | `packages/core/src/vendors/huawei.ts`（文件头注释有推断规则） |
| 新增厂商（如 H3C） | 新建 `packages/core/src/vendors/h3c.ts` + 在 `vendors/index.ts` 注册一行 |
| 新增交付物（如 IP 规划表） | 新建 `packages/core/src/renderers/xxx.ts` + CLI 加子命令 + Web 加视图 |
| v2 环境检查的规则与阈值 | `packages/core/src/env/rules.ts`（每条规则带判据与依据） |
| v2 采集契约（字段名与类型） | `packages/core/src/env/types.ts`，改字段要同步改采集脚本与示例 |
| 页面布局与多项目 | `apps/web/src/pages/Home.tsx` + `apps/web/src/hooks/useProject.ts` |
| 右侧表单结构 | `apps/web/src/sections/EditorPanel.tsx` |
| 拓扑交互 | `apps/web/src/sections/TopologyCanvas.tsx` |
| 页面样式/主题 | `apps/web/src/index.css` + `apps/web/tailwind.config.js` |

## 数据诚实约定

生成物中模型推不出的参数，一律显式输出 `# 待补充` 注释，**不允许编造默认值**。

## AI 协作与交接

本项目已接入 **WorkBuddy** 协作体系，供多个 AI 工具共享事实源、协调开发。

- 协作入口：`.workbuddy/PROJECT.md`
- 长期约定：`.workbuddy/memory/MEMORY.md`
- 每日日志：`.workbuddy/memory/YYYY-MM-DD.md`
- AI 工具指令：`AGENTS.md`

**协作规则**：
1. 会话开始先读 `.workbuddy/` 下的约定与日志。
2. 改动后在当天日志追加记录（时间、事项、改动文件、验证结果）。
3. 涉及交接文档描述的行为变更，需同步更新 `RDesign-交接文档.md`。
4. 不主动 `git commit`，完成一轮后询问用户是否需要提交。
5. 与另一个 AI 工具交替工作时，同一时间只由一方改动核心文件。

## 路线图

### v1 网络域（当前）

- [x] core 四渲染器 + Web 四视图 + CLI
- [x] 多项目管理与本地持久化
- [x] 三栏可拖拽布局
- [x] 拓扑拖拽连线与多连线展开
- [x] 设备分类与厂商型号目录

### v1 后续

- [ ] 服务端草稿持久化（MySQL）
- [ ] 多用户认证与权限
- [ ] Docker Compose 双架构部署
- [ ] 项目删除入口
- [ ] 连线时直接编辑端口

### v2 环境配置检查域

- [ ] bash 采集脚本（只检查不修复）

### v3 LLD 文档域

- [x] docx 生成（`-o LLD.docx`；不含上架图，宽表自动 A3）
- [ ] 模板自定义

# RDesign 交接文档与设计规划

> 版本：v1.1（基于当前代码与提交历史整理）
> 生成日期：2026-03-29；最近核对：2026-11-24
> 项目地址：https://github.com/WinRJ/RDesign-Y  
> 当前分支：`Y`

---

## 1. 项目概述

**RDesign** 是一套面向云平台交付场景的规划系统。核心思想是：**以一份 YAML 规划模型作为单一事实源，派生全部交付物**，包括网络拓扑图、机柜上架图、设备连线表、交换机配置脚本，后续可扩展 LLD 文档与环境配置检查。

系统采用 **monorepo** 结构，分为核心库、命令行工具和 Web 应用三层，保证业务逻辑与 IO 分离。

---

## 2. 设计目标与核心原则

### 2.1 设计目标

1. **单一事实源**：所有交付物均由同一个 `Project` 模型派生，避免多份数据不一致。
2. **可扩展**：新增交付物、厂商模板、设备类型时，尽量只动 core，不改壳。
3. **数据诚实**：模型无法推导的参数（如管理网掩码、Eth-Trunk、路由策略）显式标注 `# 待补充`，不编造默认值。
4. **离线可用**：Web 端当前完全在浏览器运行，配置保存在 localStorage，无需服务端。
5. **多项目制**：支持创建、切换、保存多个独立项目。

### 2.2 分层红线

- **core 不依赖任何壳**：`packages/core` 是纯 TypeScript，零 DOM / Node 依赖。
- **壳之间不互相依赖**：`packages/cli` 与 `apps/web` 只依赖 core。
- **业务逻辑只进 core**：校验、布局、渲染、配置生成均在 core。
- **IO 只留在壳**：文件读写、浏览器下载、localStorage 等均在 cli / web。

---

## 3. 技术栈与依赖

| 层级 | 技术 |
|------|------|
| 语言 | TypeScript 5.9（ESM） |
| 包管理 | npm workspaces |
| 核心库 | 纯 TS，零运行时框架依赖 |
| CLI | Node.js + tsx |
| Web | React 19 + Vite 7 + React Router 7 |
| 样式 | Tailwind CSS 3.4 + shadcn 风格组件（Radix UI） |
| 可拖拽布局 | react-resizable-panels 4.x |
| Excel 生成 | exceljs 4.4 |
| Word 生成 | docx 9.16（只从 `@rdesign/core/lld-docx` 子路径引，不进 Web 包） |
| YAML | js-yaml 4.1 |
| 图标 | lucide-react |

---

## 4. 系统架构与仓库结构

```
RDesign/
├── packages/
│   ├── core/                      # 核心库：模型、校验、布局、渲染、厂商模板
│   │   └── src/
│   │       ├── model.ts               # Project / Device / Rack / Link / NetworkSegment 类型与示例
│   │       ├── catalog.ts             # 设备分类、厂商、型号目录
│   │       ├── yaml.ts                # YAML 解析 / 序列化 / 校验
│   │       ├── plane.ts               # 网络平面枚举（模型与配置域共用）
│   │       ├── ip.ts                  # IPv4 / CIDR 判定（校验 / LLD / 规划共用）
│   │       ├── cables.ts              # 线缆目录：介质→采购品名、规格长度取档、速率/距离上限
│   │       ├── rack-slot.ts           # 机柜 U 位占用：冲突枚举、找空位、无机柜设备点名（校验/表单/视图共用）
│   │       ├── structure.ts           # 网络结构 / ASW 用途枚举（VLAN 集合的判据）
│   │       ├── layout.ts              # 拓扑分层自动布局
│   │       ├── renderers/
│   │       │   ├── topology.ts        # 拓扑图 SVG（支持多连线扇形展开）
│   │       │   ├── rack.ts            # 上架图 SVG + Excel
│   │       │   ├── links.ts           # 连线表 CSV / Markdown / Excel
│   │       │   ├── lld.ts             # 十张表 LLD + 接线表唯一数据源 + 说明页文字块
│   │       │   └── lld-docx.ts        # 同一份数据的 Word 版（列宽重算、宽表换 A3，子路径导出不进 Web 包）
│   │       ├── vendors/               # 链路/端口配置（当前仅华为 VRP）
│   │       └── switch/                # 五厂商设备级配置 + 端口/路由 + 前置只读工具
│   └── cli/                       # 命令行薄壳
│       └── src/cli.ts
├── apps/
│   └── web/                       # React 网页应用
│       └── src/
│           ├── pages/Home.tsx         # 三栏布局主页面
│           ├── hooks/useProject.ts    # 多项目状态 + localStorage 持久化
│           ├── lib/export.ts          # 浏览器下载工具
│           ├── lib/projectTree.ts     # 左侧项目树展开态（纯函数，有测试）
│           ├── sections/
│           │   ├── EditorPanel.tsx    # 右侧表单 / YAML 面板
│           │   ├── TopologyCanvas.tsx # 可拖拽拓扑画布
│           │   ├── RackView.tsx       # 上架图视图
│           │   ├── LinkTable.tsx      # 连线表视图
│           │   └── ConfigView.tsx     # 链路配置 + 设备级默认配置
│           └── components/ui/         # shadcn 风格基础组件
├── docs/                          # 软件设计、需求跟踪、口令处理规则
├── examples/sample.yaml           # 示例规划文件
├── .workbuddy/                    # AI 协作规则与开发日志
├── package.json                   # 根 workspace 配置
└── README.md
```

---

## 5. 数据模型设计

### 5.1 核心实体

定义于 `packages/core/src/model.ts`：

- **Project**：项目根对象
  - `version`：schema 版本，当前为 1
  - `name`：项目名称
  - `regions`：Region 列表（专属云地域）
  - `azs`：AZ 列表（可用区，归属于某个 Region）
  - `datacenters`：机房目录（名称 + 所属 AZ），可缺省。缺省时界面按机柜上已有的机房名分组，
    不丢数据；一旦有目录，机柜上的机房名必须落在目录里（warn）。分组 / 改名 / 删除见 `site.ts`
  - `racks`：机柜列表（归属于某个 AZ；机房与房间号在机房目录上，不逐台设备填）
  - `devices`：设备列表
  - `links`：链路列表（含由 `Device.uplinks` 派生并写回的上联链路，id 以 `lk-up-` 开头）
  - `networks`：网段规划列表；模型与 YAML 校验已交付，LLD 与配置生成器尚未消费
  - `structure`：网络结构（`triple-fused` 三网融合 / `triple-separated` 三网分离 / `dual-separated` 两网分离）。
    项目级，决定 VLAN 集合；填错值判 error，未填只 warn（派生意图时缺判据）
  - `domains`：预留的各域私有数据段

- **Region**：地域
  - `id`、`name`

- **AZ**：可用区
  - `id`、`name`
  - `region`：所属 Region id

- **Datacenter**：机房（`Region → AZ → 机房 → 机柜 → 设备` 里的一层）
  - `name`：机房名，**同时是引用键**——机柜上存的是名字（`Rack.datacenter`），同一 AZ 内必须唯一
  - `az`：所属 AZ id
  - `room`：房间号 / 模块（如 `A-201`），**机房级**（2026-11-25 RJ 定）。一个机房一个房间号，
    该机房全部机柜共用；取值唯一入口是 `site.ts` 的 `roomOf()`（机房级优先，
    机柜未归属机房时才回落到柜级遗留字段 `Rack.room`）
  - 目录形式的意义：允许先建空机房再补机柜；同一机房只写一次，不会被写成「A 楼 / A栋 / A楼机房」三种
  - 分组视图、改名（同步该机房下所有机柜）、删除（机柜转「未分配机房」）、写房间号都在
    `packages/core/src/site.ts`，Web 表单与上架图视图共用同一套规则

- **Rack**：机柜
  - `id`、`name`、`units`（总 U 数，**1-60 的整数**，上限见 `packages/core/src/limits.ts` 的 `MAX_RACK_UNITS`；
    上架图逐 U 渲染，无上限时输一个大数会把页面卡死，见 §6.2）
  - `az`：所属 AZ id
  - `datacenter`：机房名。机房挂机柜、不挂设备——同机柜设备必然同房间，逐台填会产生几十份需要同步的副本；
    若该 AZ 已有目录则必须是目录里的名字
  - `room`：**遗留逐柜房间号**，新数据不再写它（房间号在 `Datacenter.room`）。
    只为老 YAML 兜底：机柜没有归属机房时 `roomOf()` 仍会读到它；机房里填了值就以机房为准

- **Device**：设备
  - `id`、`name`、`type`、`model`
  - `role`：设备角色（功能组件，如交换机 `PSW`、服务器 `compute`），取值见设备目录各类目的 `roles`；与 `type` 正交
  - `rack`：所属机柜 id
  - `u`：起始 U 位（从底部数）
  - `height`：占用 U 数
  - `vendor`：厂商，存配置模板 id（小写，如 `huawei` / `h3c` / `maipu` / `zte`），缺省按 `huawei` 处理；表单选择厂商时会写入该 id
  - `mgmtIp`：管理 IP
  - `sn`：序列号
  - `hardware`：CPU / 内存 / 磁盘等台账信息
  - `bmc`：带外管理地址与凭据
  - `ips`：多网络平面 IP；`ips.mgmt` 与 `mgmtIp` 同时出现时必须一致
  - `plane`：交换机服务的网络平面（`mgmt` / `biz-inner` / `storage` / `biz-outer` / `oob`）。
    接入层（ASW/OSW/OASW）填，汇聚与核心跨平面承载通常留空；服务器不填（用 `ips`）
  - `aswKind`：接入交换机下挂用途（`compute` / `stor-mgmt` / `stor-service`），只在 `role: ASW` 时有意义
  - `vlans`：交换机需创建的 VLAN 列表
  - `uplinks`：**上联归属**——这台设备属于哪几台交换机（多对多，一台服务器可同时进多台 ASW 与带外交换机）。
    每条 `{ switch: 交换机 id, port?, switchPort? }`；`port` 缺省按交换机类型推导
    （带外 → `IPMI`，接入 ASW/ISW → `T1/T2/T3…`），`switchPort` 不推导（端口排布是人工按面板定的）。
    写入时由 `core/src/uplink.ts` 的 `addUplink / updateUplink / removeUplink` 同步落成
    `project.links` 里 id 为 `lk-up-<设备>-<交换机>` 的链路；交换机之间填它会告警（互联走链路）
  - `pos`：拓扑图手动拖拽坐标

- **NetworkSegment**：网段规划
  - `plane` / `vlan` / `cidr` / `gateway` / `usage`
  - `terminatedBy`：终结设备名，显式指定，不按角色猜测；网关必须位于网段内

- **Link**：链路
  - `id`
  - `a` / `b`：两端 `Endpoint`（device + port）
  - `media`：介质写法（`MPO-OM3` / `MMF-OM3` / `SMF-OS2` / `CAT6` / `CAT5E` / `DAC` / `AOC` …）。
    经 `cableOfMedia` 映射成采购品名，进而决定接线表的「线缆类型」与辅材统计口径；
    认不出的写法报「不在线缆目录内」，不猜最像的那个。
  - `lengthM`：**实测**线缆长度（米）。只填现场实测值，未勘测就留空（接线表写 `<待补充>` 并进缺口清单）。
    校验拦 0 / 负数 / 超过 10000 米（后者通常是毫米当米填）；不按机柜 U 位估算，绕桥架后直线距离对不上。
    接线表的「长度(m)」列不直接用它，而是取它向上取到的**规格长度**（见 §6.3）。
  - `vlan`：access VLAN，喂配置生成（端口 pvid 与交换机 VLAN 集合），不进交付接线表——见 §6.3
  - `desc`：备注

### 5.2 资源层级结构

专属云场景下，资源按以下层级组织：

```
Project（项目）
└── Region（地域）
    └── AZ（可用区）
        └── 机房（Datacenter，目录形式，可先建空机房）
            └── Rack（机柜）
                └── Device（设备）
```

- 一个项目可包含多个 Region。
- 一个 Region 可包含多个 AZ。
- 一个 AZ 可包含多个机房（同一栋楼里划分多个 AZ 是常见的，不同 AZ 允许同名机房）。
- 一个机房可包含多个机柜；机柜也可暂时「未分配机房」（表单与上架图都会单独列出这一组，不会被藏起来）。
- 设备始终归属于机柜，链路与 Region/AZ 无直接关联，保持与主线一致。
- **机房是 2026-11-25 补上的一层**：此前机房只是机柜上的一个自由字符串，同一机房会被写成
  三种写法、空机房不存在、改名要逐柜改。现在目录里定义一次，机柜挂到组下，改名同步该组全部机柜。

### 5.3 设备类型、角色与型号

设备类型（`DeviceType`）：
`switch` / `server` / `firewall` / `router` / `storage` / `other`

设备目录（`packages/core/src/catalog.ts`）把设备分为四大类，并给出角色与厂商型号：

| 分类 | 对应类型 | 收录厂商 |
|------|----------|----------|
| 服务器 | server | 华为、新华三、浪潮、中科可控、华鲲振宇、戴尔、惠普、联想 |
| 交换机 | switch | 华为、新华三、思科、锐捷、迈普、中兴 |
| 安全设备 | firewall | 华为、奇安信、迪普、深信服、启明星辰、山石网科 |
| 其他 | other | 华为、新华三、锐捷、戴尔、F5 |

**设备角色（`Device.role`）** 与 `type` 正交：type 是硬件类别（交换机/服务器），role 是它在网络结构里承担的职责（汇聚/接入、控制节点/计算节点）。

| 分类 | 角色清单（id） | 来源 |
|------|----------------|------|
| 交换机 | `CSW` `PSW` `ISW` `ASW` `OGSW` `OSW` `OASW` `SSW`（`switchConfigured: true`）<br>`MASW` `VASW` `StorSASW` `StorCASW` `BMASW` `PlatformSecASW` `TenantSecASW` `AI-SW` `BR`（`false`） | 前 8 个取自 Y云 最佳实践的设备缩写，`switch/` 域已按其实现 VLAN 归属；后 9 个取自 LLD-C 的「功能组件命名(角色)」表 |
| 服务器 | `master` `network` `nfv` `xgw` `compute` `aicompute` `bm` `bmgateway` `ebs` `efs` `oss` | LLD-C + LLD-A（`xgw`）+ Y云 部署规划 |
| 安全设备 | `egress-fw` `dx-fw` `mgmt-fw` `ops-fw` `waf` `ips` `bastion` `sslvpn` `log-audit` `vuln-scan` `hsm` `ca` `api-audit` `data-sec` | LLD-C 的功能组件表（对应 LLD 里的 YWBJ-FW / SJJH-FW / GL-FW / ZHYWGL-FW / Tenant-BH / LAS / CA …） |
| 其他 | `lb` `storage-block` `storage-file` `storage-object` `oob-kvm` | 通用约定；出口路由器按 LLD-C 的归类放在交换机（`BR`） |

- `switchConfigured: false` 表示该角色在 `switch/` 域还没有 VLAN 归属与默认配置规则，生成配置前需按项目补充（界面会提示）。
- 角色不是封闭枚举：填了清单外的角色只告警、不阻断——各项目的叫法确有差异（LLD-A 用 `xgw`，LLD-C 用 `network`）。

**型号**：厂商下拉 + 型号可搜索下拉；列表里没有的型号直接输入即可采用（`Device.model` 是自由字符串，不会被强制改成清单里的值）。
型号数据只有两类来源，`catalog.ts` 内逐段注明：

- 真实 LLD：LLD-C、LLD-A、LLD-B；
- 厂商官方规格：华为 CloudEngine 硬件清单、H3C 产品目录与 S9850 资料、迈普 S5830 数据表、中兴 5960X 规格页。

选择型号时会一并带出高度（U），但**高度只在有出处时填写**：机框类未确认高度就留空，宁可让用户手填，也不给一个会算错上架位的默认值。

型号与厂商的**半封闭**口径（同一件事在三处保持一致）：

| 入口 | 约束 | 越界后果 |
|---|---|---|
| Web 表单 | 厂商硬下拉；型号需从清单选或显式申报 | 卡片显示「未收录」警示 |
| Excel 导入模板 | 类型/厂商/型号/角色四列警告式下拉，型号按厂商 `INDIRECT` 级联，枚举页 `_枚举` 由 catalog 生成并隐藏 | 可保留，导入时 warn 点名 |
| YAML / 历史项目 | 不做类型层收窄 | `validateProject` warn，LLD 备注标注 |

判定逻辑只有一份：`catalog.ts` 的 `isVendorListed` / `isModelListed` / `unlistedDevices` / `unlistedNoteOf`。

每个厂商条目带 `vendorId`（配置模板 id），与 `vendors/`（链路/端口配置）和 `switch/`（默认标准配置）两个注册表对应；表单选中厂商即把 `vendorId` 写入 `device.vendor`。
`vendorId` 未定义的厂商（戴尔、惠普、联想、中科可控、华鲲振宇、迪普等）只用于规划展示，没有配置模板。

### 5.4 校验规则

定义于 `packages/core/src/yaml.ts`：

- **error（阻断）**：缺少必填字段、引用不存在的机柜 / 设备、**设备未指定机柜**、U 位越界、**同机柜 U 位重叠**、schema 版本过高、**服务器主机名不合规**（含大写、中文、下划线、超长，见 5.5）。
- **warn（放行）**：角色不在该类目预置清单内、交换机名里的角色与 `device.role` 不一致。

U 位重叠 2026-11-25 起由 warn 改判 error（RJ 裁定）：理线架、盲板本身也占 U，真正同 U 的两台设备装不下，上架图会画成两块叠在一起。判定用 `core/src/rack-slot.ts` 的 `rackConflicts`（**枚举全部配对**，不是排序后只比相邻两台——后者漏掉被夹在中间的重叠，也说不出重叠的是哪几 U）。

### 5.5 命名规则

**服务器主机名必须全小写**（RJ 规定，2026-11-23）。实现于 `packages/core/src/hostname.ts`：

- 结构：`<角色><序号>-<机柜>-<U位>-<机房>-<站点>`，如 LLD-A 的 `master1-a01-01u-101-xx`；
- 字符集：小写字母、数字、连字符、点；单段 ≤ 63、整体 ≤ 253；
- `normalizeServerHostname`：整体规整（空格/下划线转连字符、压重复连字符、去首尾连字符、转小写）；
- `asHostnameInput`：表单输入过程用，只转小写、保留尾部连字符（否则 `master-` 打不进去）；
- 网页端输入大写会即时转小写、失焦再规整一次；YAML 里写大写直接判 error，提示里给出改后的写法。

**交换机名**沿用 `switch/naming.ts` 的 `<角色>[-<用途>]-<组>.<序号>`（`dc-ASW-1.1`、`ASW-StorMgmt-1.1`），大小写有含义，不受全小写约束；名字里能解析出角色时，与 `device.role` 不一致会告警。

---

## 6. 功能模块详述

### 6.1 拓扑图

- 分层自动布局：路由器 / 防火墙在最上层，交换机居中，服务器 / 存储在下层。
- 支持节点拖拽调整位置，坐标写入 `device.pos`。
- 支持 **Shift + 拖拽** 从一台设备到另一台设备创建链路。
- 支持滚轮缩放、画布平移、点击节点高亮关联链路。
- **多连线扇形展开**：同一对设备之间的多条链路自动偏移，避免重叠。
- 可导出 SVG。

### 6.2 上架图

- 按机柜展示 U 位网格，大 U 号在上。
- 设备块按类型着色，设备名称与型号**居中显示**。
- 支持导出 SVG（单机柜）与 Excel（全部机柜）；**有 U 位冲突时 Excel 导出禁用**（`mergeCells` 争用同一批单元格会抛错）。
- 设备管理已迁移到该模块，与机柜统一维护。
- **U 位冲突与「没有机柜」都在页面上点名**（2026-11-25）：
  - 同柜重叠的设备块描红框、名称前加 `⚠`，顶部横幅逐条列出「机柜 · U 段：A 与 B」；
  - `rack` 为空或指向已删机柜的设备单独列在「N 台设备没有机柜」区（名字 + 类型 + 怎么修），
    它们不在任何机柜图里——不点名就等于静默消失；
  - 表单侧同时拦截：新增设备自动找最低可用 U；手改 U 位被占则拒绝落库并说明被谁占；
    换机柜按「留在原 U → 退到最低空位」给结论；删机柜把柜内设备改为未分配（不留死 id），
    机柜 U 数不能缩到现有设备顶部以下。判定统一走 `core/src/rack-slot.ts`。
- **设备块可直接拖动落位**（2026-11-25）：按住设备块拖到本柜别的 U 位、拖到别的机柜，
  「N 台设备没有机柜」区里的设备名也能直接拖进柜。落位判定走 `resolveDrop`（与表单改 U 位、
  YAML 校验同一套占用判定）：**落点被占就拒绝并说出是谁占的**，不静默挪到别的格子——
  拖动是精确操作，自动偏移会让人以为自己拖错了；拖到柜顶/柜底之外则夹回柜内。
  拖动中指针旁跟一个浮标（设备名 → 目标机柜 U 段），落点画虚线框（蓝=可放，红=被占并写占用设备名），
  Esc 取消，松手在机柜外视为取消。三个易错点记在这里：
  - **结果提示条在拖动中只隐藏内容、不卸载**。它一消失就是整屏上跳约 30px，
    指针底下正在高亮的机柜跟着挪——实测拖到第二个机柜时差 2U（`invisible` 而非条件渲染）。
  - **抓取偏移按块内 U 计算**（抓 2U 设备的下半部分就保持下半部分），不做「永远对齐块顶」。
  - 设备名里写着旧机柜/U 位（`<角色><序号>-<机柜>-<U位>-…`）时，落位后提示「需按规范改名」，
    但**不自动改名**——机柜/机房/站点段怎么缩写是项目口径，猜错就改坏了（判定 `hostnameEncodesSlot`）。
- 机柜卡改成**一行一个机柜**（2026-11-25）：房间号原先单独占一行且 `flex-1` 撑满，
  一屏五六台机柜就多出五六行空白；现在房间号紧挨机柜名，与 AZ / U 数同一行（`flex-wrap` 兜窄屏），
  未分配机房时才多出一个「指定机房」下拉。
- **机柜 U 数封顶 60U**（2026-11-26，RJ 反馈「输了一个很大的数字网页直接卡死」）：
  - 根因是上架图按 U 位逐格渲染——网页 SVG 每 U 一组线 + 两个编号，Excel 每 U 一行，
    `placeDevice` 还要从 U1 扫到柜顶。`Rack.units` 没有上限，一个大数就生成几十万个 DOM 节点 / 行。
  - **上限只有一份**：`packages/core/src/limits.ts` 的 `MAX_RACK_UNITS = 60`（真实机柜物理上限）、
    `isValidRackUnits()` 供校验、`clampRackUnits()` 供渲染与扫描兜底。校验在 `validateProject`
    里报 error（含「逐 U 渲染会卡死」的原因）；表单 U 数输入改为严格 1-60 整数，
    超范围拒绝落库并提示——HTML 的 `min/max` 只管 spinner，手输仍会触发 onChange，不能只靠属性。
  - **兜底不改数据**：老 localStorage / 手写 YAML 里若还留着大 U 数，Web 上架图、SVG 导出、
    Excel 上架图、`resolveDrop` / `placeDevice` 一律按 `clampRackUnits` 后的有效 U 数画，
    越界设备（u / height 超出柜顶）跳过并在图上写「未绘制」；页面顶部横幅点名「N 个机柜 U 数越界 /
    N 台设备越界」，卡头保留数据里的原始 U 数并标「按 60U 显示」，越界未修正时禁用 Excel 导出。
    悄悄把 999999 改成 60 存起来会把「填错了」抹掉，下次导出还是错的。
  - 同时把同类数值输入一并收口：`Link.lengthM`（0~10000 米）、`Link.vlan` 与 `NetworkSegment.vlan`
    （1-4094）、批量规划 `count`（1-256）的上限都从 `limits.ts` 取，录入侧对超范围**不写回**
    （输入框回弹）；`switch/batch.ts` 的 256 也改为引用同一个常量。
  - 其他按数值展开的循环已核过：`reference-config.ts` 的 VLAN 区间展开有 4094 上限、
    `switch/panel.ts` 的端口组数量来自型号目录（不是人填）、`AddressPool` 按需取址不一次展开、
    `cables.ts` 用 `find` 不循环。另有「量大」类隐患一并改掉：`layout.ts` 三处
    `Math.max(...arr)` 与上架图 Excel、表单缩容检查的展开参数改成 `reduce`，设备/机柜清单很大时
    不会再栈溢出。参见 §12.21。

### 6.3 连线表

- **页面与三种导出以交换机为主体**（`buildSwitchWiring`，2026-11-26）：一台交换机一块，对端可能是
  服务器、存储、防火墙或另一台交换机。**不再单独出「服务器接线表」**——服务器在连线关系里永远是
  被动的对端，它接哪台交换机、接在交换机哪个口，只有从交换机侧才能确定；同一根线在两处各写一次，
  改一处忘一处就变成两份互相矛盾的施工依据。放进对端列之后服务器并没有丢（见 §6.3.2）。
- 块标题写「交换机名 · 角色 · 机柜-U位 · N 条」，行内 12 列：本端端口、对端设备、对端角色、
  对端机柜、对端U位、对端端口、线缆类型、长度(m)、备注、标签本端、标签对端（加序号）。
  每行重复同一个交换机名，和机柜列表里每行重复同一个房间号是同一个毛病。
- 行内取值与 LLD 的两张接线表**同源**（`wiringEntries` / `resolveLinkCable`）：端口、介质、长度、标签
  都只算一次，页面、CSV/Markdown/Excel、交付 LLD 不会互相错位。**LLD 仍按甲方模板分
  「服务器接线表 / 交换机接线表」两张表**（见 §6.9），列名钉死不动；这里换的只是分组与筛选口径：
  LLD 里至少一端是服务器/存储的进服务器接线表（服务器固定放左列），其余进交换机接线表，
  两表合计等于非悬空链路数，`assertLldConsistent` 卡住。
- **只列施工需要的四项**：连线关系（两端设备 / 机柜 / U 位 / 端口）、线缆类型、长度、两端标签。
  这张表的两条用途决定了列怎么设：施工队照它布线，也照它统计要买多少网线 / 光纤（`cables.ts`）。
  - **不设 VLAN 列**：甲方原表的 VLAN 写在平面表头里（管理网 bond vlan 89,91、业务内网 bond vlan 92、
    业务外网 bond vlan 99,100、存储 bond、带外 BMC），一条双上联 bond 同时承载两三个 VLAN，链路级单值写不下。
  - **也不设「所属平面」列**：交换机互连是 trunk，跨平面透传，标成任一平面都错。VLAN 归属去
    「按角色设备明细」的 `VLAN / VLAN数` 与配置意图里查。
  - **线缆类型写采购品名**（`MPO-MPO预制主干OM3多模万兆12芯/8芯光缆，B极性`），不写「光纤 / DAC」
    这类简称——简称没法下单。`Link.media`（`MPO-OM3` / `MMF-OM3` / `SMF-OS2` / `CAT6` / `CAT5E` / `DAC` / `AOC`）
    经 `cableOfMedia` 映射到目录；认不出的介质写 `<待补充>` 并进缺口清单，**不猜最像的那个**。
  - **长度(m) 是规格长度，不是实测值**：预制成端只有 3/4/5/…/65m 这些档，写 10.3m 去下单供应商不接。
    `Link.lengthM` 存实测，接线表列写向上取到的规格长度，差额进备注（`实测 1m，按 3m 规格领料`）。
    实测未填就 `<待补充>`；超过最大预制档写「需定制」。U 位算出来的直线距离一律不采用。
  - **辅材汇总**（`buildCableBom`）：按「线缆类型 × 规格长度」统计根数，就是甲方每张接线表底部的「小计项」。
    未归类介质、需定制、长度未勘测的行各自单列并写明原因，不并入同类数量——并进去等于把缺口藏进采购单。
    根数合计必须等于有效链路数，`assertLldConsistent` 会拦（按交换机分块前端各列一次，
    不参与辅材计数——买线按链路买，不按"从几台交换机上看过"买）。
- 未填数据显示 `<待补充>`；语义上不适用的格子（如 OSPF 行的 BGP AS）标 `—`，两者不混用。
- 端点设备不存在的悬空链路不进表，视图与导出都会点名条数，不静默丢行。
  **一条线都没有的交换机**同样会被点名：按交换机分块后它整台不出现，
  不说明会被当成「我加的交换机没了」。
- **交换机之间的链路在两端各列一次**（本端端口不同，两端都要施工），所以块内行数合计会大于链路数；
  页面统计写明条数、Markdown 说明页写明原因，避免被当成重复统计。
- 行序按「对端机柜 → 对端U位 → 对端设备 → 本端端口」：布线是按柜走的，到柜前从下往上接；
  一台交换机自己的端口序列在柜前没有意义。块序同样按机柜 → U 位，同柜交换机连着看。
- 导出：Excel **一台交换机一张工作表**，末表「辅材汇总」（工作表名超过 31 字会截断并去重）；
  Markdown 每交换机一节；**CSV 额外多一列「交换机」**——平铺文件被 Excel 打开时注释行会丢，
  只剩一串本端端口就认不出是哪台交换机。三种导出与页面同一口径（`buildSwitchWiring`），
  辅材汇总必须跟着一起导出：分成两个文件传，现场必然出现「表是上周的、料单是这周的」。
- 新增链路端口默认为空：可在表单补，也可在**拓扑画布上点中该链路就地改**（见 §9.2）。
  端口候选来自型号面板（`resolvePanel`），写进面板外的端口名会红字提示该型号真实面板，但不阻断——
  防火墙、服务器的端口名没有面板表，硬拦会把合法端口挡在外面。

#### 6.3.1 上联归属：设备属于哪几台交换机（2026-11-25）

规划时先定「哪台服务器进哪个接入组」，端口是这一步的产物。逐条手敲端口既慢又容易写歪
（带外口行业口径就是 `IPMI`，业务/存储口是 `T1/T2/T3/T4`），因此设备上多一层归属：

| 项 | 规则 |
|---|---|
| 数据结构 | `Device.uplinks: Array<{ switch, port?, switchPort? }>`，多对多（一台服务器可同时进多台 ASW 与带外交换机） |
| 设备侧端口 | 缺省按交换机类型推导：带外（平面 `oob` 或角色 `OSW/OASW/OGSW`）→ `IPMI`；接入 ASW 族 / `ISW` → `T1/T2/T3…`（按归属顺序，带外不占 T 序号）；汇聚/核心推不出，留空 |
| 交换机侧端口 | **不推导**。端口排布按面板与规划人工定，猜一个就会和真实配置错位 |
| 落地方式 | 归属写入时由 `addUplink / updateUplink / removeUplink` 同步成 `project.links` 里 id 为 `lk-up-<设备>-<交换机>` 的链路；端口、介质、长度随后都按普通链路编辑 |
| 去重 | 同一对设备已有**手工**链路时不新建（人工那根带真实介质与长度）；归属里显式填了另一个端口时校验报「两处说法不一致」 |
| 人工值优先 | 已存在的 `lk-up-` 链路，只有归属里**显式**给了端口才覆盖；用户在连线表改过的端口不会被推导冲掉 |
| 取消归属 | 对应的 `lk-up-` 链路一并删除——它是归属的产物，留下就是一根说不清来源的线 |
| 只读兜底 | `effectiveLinks(project)` 仍会把「写了归属但没落链路」的项目（如手写 YAML）补出来；接线表、拓扑、LLD、配置生成统一读它 |
| 交换机 | 交换机填归属会告警：交换机互联有 M-LAG / 堆叠 / 交叉上联，一条「属于」表达不了，统一走链路 |

为什么写回 `links` 而不是只做只读派生：链路的介质与长度是**现场实测值**，只能人填；只读派生的线
在连线表里改不了、也填不了介质，等于派生完还要再手工建一遍。写回之后它就是普通链路，
交付物口径不用再分两套。

推导规则只有一份实现（`core/src/uplink.ts`）；表单、YAML 校验、接线表、拓扑、配置生成五处共用，
各写一套的后果是「表单里是 T1、接线表里是 T2、配置里是 T3」。

#### 6.3.2 以交换机为单位分块展示（2026-11-26）

| 项 | 规则 |
|---|---|
| 数据来源 | `buildSwitchWiring(project)`（core 唯一实现）；页面、CSV、Markdown、Excel 四处共用 |
| 分块 | 项目里每台**有链路**的交换机一块，块名即交换机名；块内序号从 1 重编 |
| 进块条件 | 链路至少一端是交换机；从两端各看一次，只有「本端是交换机」那侧进块 |
| 对端 | 服务器 / 存储 / 防火墙 / 另一台交换机都进「对端设备」列，不再按设备类型拆第二张表 |
| 交换机 ↔ 交换机 | 两块各一行（各自的本端端口不同）；`switchToSwitch` 计数解释「行数 > 链路数」 |
| 无链路交换机 | 进 `switchesWithoutLink`，页面顶部点名，不生成空块 |
| 悬空链路 | 端点设备不存在的计入 `dangling`，任何块都不收 |
| 与 LLD 的边界 | LLD 按甲方模板仍出「服务器接线表 / 交换机接线表」两张，列名与快照不动；本视图只改分组与筛选，不改行内取值 |

**右侧表单与之同源（2026-11-26）**：连线表页签的右侧表单不再按链路平铺，改为**每台交换机一个一级菜单**（`buildSwitchWiringRows`，与 `buildSwitchWiring` 共用行序与方向判定）。RJ 2026-11-26 再定：不做「下拉选一台」的单选，**所有交换机都作为可折叠一级菜单列出**，每台一块、各自可折叠、各自可添加——与中间表每台交换机一节的展示完全对齐。一级菜单名即交换机名，角色 / 机柜 / U 位 / 连线条数放展开后的首行 meta。本端端口、对端设备、对端端口三列与中间表逐格同源；行序同样走布线序（对端机柜 → U 位 → 对端 → 本端端口）。派生的上联（`lk-up-`）只读，编辑入口指向设备卡「上联交换机」，避免在这里改了被下次派生覆盖。

为什么按交换机分：现场施工是站在配线架/交换机侧按端口插线的，一台交换机一张单子可以直接打印带到机柜前；
服务器自己并不决定连到哪个口，把它单列一张表只是把同一根线抄了第二遍。

### 6.4 配置脚本

页面提供三个独立通道：

- **链路配置**：按交换机分 Tab 展示；当前仅内置 **华为 VRP** 模板。
  - 对端为交换机 / 路由器 / 防火墙 → trunk，放行本机声明 VLAN。
  - 对端为服务器 / 存储 / 其他 → access，VLAN 取链路字段。
  - 同一端口多条链路聚合到同一 interface 块，端口按自然序排序。
  - 未建模参数（管理网掩码、Eth-Trunk、路由、安全策略）输出 `# 待补充`。
  - 支持复制、下载单台、下载全部。
- **设备级默认配置**：填写单台设备意图 YAML，生成管理、AAA、SSH、SNMP、VLAN、二层防护、M-LAG、端口与路由配置；
  已支持华为、H3C、迈普、锐捷、中兴，Web 与 CLI 使用同一条 core 代码路径。
  段落按**平面装配**输出：不涉及的段落整段不落地（不再用「本段跳过」占位），头部「覆盖 / 不含」按实际
  输出生成；意图里可用 `roles` 让一台设备复用多个角色、用 `planes` 显式挑段（§6.12）。
- **批量规划生成**（`apps/web/src/sections/SwitchBatchPanel.tsx`）：按设备组输入厂商、角色、型号、数量和 IPv4 地址池，
  自动展开每台意图并生成五厂商配置。支持编辑 AS、M-LAG 域号、OSPF VLAN、多个业务 VLAN、物理端口与聚合口；
  每两台自动配对，奇数最后一台独立。结果按设备分台查看和下载，校验失败时不生成正式产物。

**三个通道的配置文本都按平面分段查看**（2026-11-27）：先列出该台实际覆盖的各段（按 `CONFIG_PLANES` 目录顺序），
一次只看一段，可单独复制。「配置平面」组是网络/转发相关的段；`AAA 与 SSH`、`系统服务`、`SNMPv3`、
文件头与文末待补充清单归「其他配置」——它们改的是怎么登录设备、设备对外报什么，与转发面无关。
分段由 core 的 `splitConfigSections` 切分，**只切不改字**：显示内容逐字等于下载/粘贴到设备的内容
（`config-sections.test.ts` 断言「各段拼回 == 原文」）。链路配置通道用左侧竖列，设备级默认配置与批量通道
是「表单 + 结果」双列、结果列只有两百多像素，改用顶部下拉，否则竖列会把文本挤成一条缝。

### 6.5 CLI

命令入口：`packages/cli/src/cli.ts`。输入文件、输出文件和意图目录的相对路径均以**用户执行命令时的目录**为基准；
通过 npm workspace 调用时不会被错误解析到 `packages/cli`，绝对路径不受影响。

```bash
npm run cli -- validate examples/sample.yaml
npm run cli -- topo     examples/sample.yaml -o topo.svg
npm run cli -- rack     examples/sample.yaml -o 上架图.xlsx
npm run cli -- links    examples/sample.yaml -o 连线表.xlsx
npm run cli -- ports    examples/sample.yaml -o 端口表.xlsx
npm run cli -- config   examples/sample.yaml --device SW-ACC-01
npm run cli -- export-yaml examples/sample.yaml -o 规范化.yaml
npm run cli -- import-template networks            # 打印网段列映射模板（按实际表改列号）
npm run cli -- import 规划表.xlsx --kind networks --sheet 网段 \
  --columns plane=1,vlan=2,cidr=3,terminatedBy=4 --project examples/sample.yaml -o 导入后.yaml
npm run cli -- derive  examples/sample.yaml -o ./intents      # 项目 → 逐台交换机意图
```

### 6.6 交换机配置域：结构、平面与 VLAN 归属

数据来源：Y云 5.3 三网融合/三网分离/两网分离基础网络最佳实践与两份真实 IP 规划（客户甲、客户乙）。代码入口
`packages/core/src/switch/best-practice.ts`（结构与归属）、`naming.ts`（命名），两者都是数据表 + 纯函数，不含地址取值。

**角色**（逐条取自最佳实践设备缩写表）：PSW 汇聚（Spine，部署 M-LAG）、ASW 接入（Leaf，成对 M-LAG）、
ISW 业务外网出口、CSW 专线接入、OGSW 运维管理核心、OSW 带外汇聚（OSW-N 接网络设备管理口 / OSW-S 汇聚 OASW）、
OASW 服务器 IPMI 接入、FW 边界防火墙。

**结构决定平面数量**：

| 结构 | 平面 | 设备套数 |
|------|------|----------|
| 三网融合 `triple-fused` | `mgmt`（管理 + 业务内网 + 存储共用）、`biz-outer`、`oob` | PSW/ASW 一套 |
| 两网分离 `dual-separated` | `mgmt`（含存储）、`biz-inner`、`biz-outer`、`oob` | PSW/ASW 两套 |
| 三网分离 `triple-separated` | `mgmt`、`biz-inner`、`storage`、`biz-outer`、`oob` | PSW/ASW 三套 |

**VLAN 归属**按（网络结构, 角色, 平面, ASW 用途）推导，不再存在“万能 VLAN 清单”：

| 设备 | 三网融合 | 三网分离 |
|------|----------|----------|
| 计算节点 ASW | 89 / 91 / 92 / 951 | 89 / 91（管理网）或 92（业务内网） |
| 块存储业务 ASW（`stor-mgmt`） | 891 / 892 / 893 / 894 / 902 / 904 / 906 | 同上（落在 `storage` 平面） |
| 块存储内部 ASW（`stor-service`） | 901 / 903 / 910 | 同上 |
| ISW | 99 / 100 / 905 / 909（默认不含 92） | 同左 |
| OGSW | 8 / 10 / 103 | 同左 |
| PSW | 无（只做二层透传） | 无 |

VLAN 908（备份节点内部服务）在最佳实践中未指明终结角色，目录中 `terminates` 留空，任何角色都不默认生成。

**VLAN 92 只在 ASW 与 ISW 复用时进 ISW**：最佳实践原文写“仅业务内网 ASW 和业务外网出口 ISW 配置 vlan92”，
但两份真实规划与两套上线配置（联试环境甲、联试环境乙）里 ISW 都没有 92——因为实际部署中 ISW 是独立设备。
因此规则改为：ISW 默认不终结 92；只有意图里 `collapsed: true`（ASW 与 ISW 复用同一台设备）时才带上。
复用判定走 `VlanTermination.collapsedOnly`，不靠人记。

**VLAN 909 是对象存储网关（CSG）的业务外网 IP**，平面为 `biz-outer`，由业务外网出口 ISW 终结，
不属存储平面——此前按 CSG 业务网归到 storage 是错的。

**命名规范**：`<角色>[-<用途>]-<组>.<序号>`；成对设备用 `<角色>-<序号>`；OSW 用 `-N` / `-S`。
例：`dc-PSW-1`、`dc-ASW-1.1`、`dc-ASW-StorMgmt-1.1`、`dc-OGSW-1`、`OSW-S`。
解析器接受历史写法（`PSW1`、`ASW1-1`）并逐条提示规范写法；`ASW-Storage` 语义不明确时直接报错，
不猜成“业务”或“内部”——这两种用途的 VLAN 集合不同。

**最佳实践参数可编辑预填，显式值优先**（2026-11-24 按 RJ 确认调整）：
OSPF 互联 VLAN 默认 4094，M-LAG 域号默认 1；BGP AS 按角色与平面预填 ASW 65100、PSW 管理/业务内网/存储
65200/65210/65220、ISW 65300，其他角色不猜。真实项目取值可显式覆盖，不预填客户绑定的具体编号；
默认层不得覆盖已填写值。IP 地址、端口、口令、NTP 等仍无默认值，缺失时输出 `<待补充>`。

**意图文件字段**：`plane`（`mgmt` / `biz-inner` / `storage` / `biz-outer` / `oob`）、
`aswKind`（`compute` / `stor-mgmt` / `stor-service`）与 `collapsed`（仅 ISW 有意义：是否与 ASW 复用）。
`vlans` 省略时，CLI 按归属规则推导并把推导结果打印到 stderr；解析器本身只校验、不改值。

### 6.7 端口、网关与路由平面

代码入口 `packages/core/src/switch/plan.ts` 与 `gateway.ts`：只算“该生成什么”，命令语法留在五家生成器里。
意图没给端口/路由规划就不生成这两节；AS、OSPF VLAN、M-LAG 域号由统一最佳实践默认层预填。

**端口平面**（`ports`）：

| 字段 | 含义 | 缺省行为 |
|------|------|----------|
| `physicalPorts` | 本机实际物理端口全集（只装部分板卡时用） | 不给时按型号面板展开（`switch/panel.ts`）；型号未收录才只认显式清单 |
| `unusedPorts` | 额外要求关闭的端口 | 与已占用端口冲突时阻断生成 |
| `shutdownUnused` | 是否关闭未使用端口 | 默认 `true`，只有显式 `false` 才关闭 |
| `bundles[].trunkId` | 聚合口编号 | 必填 |
| `bundles[].memberPorts` | 物理成员口 | 缺失输出 `<待补充>` 并进清单（端口名逐机型不同，不猜） |
| `bundles[].mlagId` | 有值即按 M-LAG 双归生成 | 无值按单机聚合 |
| `bundles[].allowVlans` | trunk 允许 VLAN | 缺省取本设备 VLAN 清单 |
| `bundles[].pvid` | trunk pvid | **不给就不写**，即设备默认 VLAN 1，不替规划做决定 |
| `l3Links[]` | 三层互联口（`interface` / `ip` / `prefix` / `peerHostname`） | 逐条必填 |

未使用端口 = `physicalPorts` 减去 peer-link、独立心跳口、聚合成员口、三层互联口，再合并 `unusedPorts`。
五家生成器逐口输出接口块和显式 `shutdown`，不是只在报告中提示。占用判定集中在 core，避免把已使用端口误关。

**型号面板**（`switch/panel.ts`，2026-11-24 新增）：接入交换机的物理端口由型号决定，不该再由人列全量。
面板表按厂商 + 型号收录端口分组（如 `CE6866-48S8CQ-P` = 48×25G + 8×100G），按厂商命名规则生成端口名
（华为 `25GE1/0/1`、H3C `Twenty-FiveGigE1/0/1`），未使用口由“面板 − 已占用”算出。
生成配置的未使用端口段会写一行依据（`# 面板来源：型号 …（48×25G + 8×100G，共 56 口）`），现场能核对为什么是这么多条。
两条纪律：只收录有出处的型号；只覆盖华为与 H3C 两家命名（迈普/锐捷/中兴缺整块证据，遇到即报“面板未收录”）。
型号面板已知时还会校验端口名是否存在——`100GE1/0/47` 写在只有 8 个 100G 口的型号上会被直接拦下。

五家语法差异：华为 `Eth-Trunk`（`trunkport`）、H3C `Bridge-Aggregation`（`port link-aggregation group`）、
迈普 `link-aggregation`（成员口 `link-aggregation N active`）、锐捷 `AggregatePort`（`port-group N mode active`，
双归按各聚合口自己的 `mlagId` 写 `vap <组号>`）、中兴 `smartgroup`（二层属性要进 `switchvlan-configuration` 子模式，
跨机架聚合另需 `mc-lag roid <组号> node-id <0|1>`，节点号缺失进清单）。

**VLAN 网关与 DHCP**：只有 `gatewayEnabled: true` 或实际提供本机 IP / VRRP 地址才生成网关；只有 CIDR 时仅用于
BGP 宣告，不自动编造接口地址。华为/H3C 使用 VRRP + DHCP Relay，迈普使用 `vrrp ... static`，锐捷使用
`vrrp mode dual-active`；中兴使用共享地址、`secondary extra-mc-lag` 与 anycast MAC，不套普通 VRRP。

**路由平面**（`routing`）按参考配置的真实模型实现，不是二选一：

1. 一对做 M-LAG 的交换机在 peer-link 的互联 VLAN 上跑 OSPF（`169.254.255.x/31`，`ospf network-type p2p`），
   `silent-interface all` 后只放开该 VLAN，只宣告 loopback 与互联地址；
2. 再以 loopback 为源建 iBGP（同 AS，`connect-interface LoopBack0`），横向同步业务路由；
3. 上行（ASW→PSW、ISW→PSW/OGSW）用直连口地址建 eBGP，逐邻居 `connect-interface <直连口>`，
   直连口由“邻居地址与本机某个三层互联口同网段”自动匹配。

因此**接入交换机 OSPF 与 BGP 都需要**：只配 OSPF 只能把 loopback 传过去，只配 BGP 则 iBGP 邻居起不来。
验证依据：`联试环境甲全量配置/ISW-MGMT-1`、`ASW-1.1`，以及五家 sw_cloud 模板的路由段。

项目级参数：`routing.ospf.interlinkVlan`、`routing.ospf.interlinkIp` / `interlinkPrefix`、`routing.bgp.as`。
OSPF/BGP 显式 `enabled: true` 时才生成；OSPF 互联 IP 不能编造，启用却未提供时仍判解析错误。

### 6.8 规划数据的前置工具：敏感值自查、参考配置核对、批量生成

这三件都是“把真实材料拉进来之前 / 之后”的确定性工具，不替代任何规划判断。

**敏感值自查（只读）** —— `rdesign scan <文件或目录...> [--strict] [--wordlist 仓库外词表.txt]`

- 只回答“有没有敏感值、在第几行”，**不改原文件、不产出副本、不做替换**——v2 起口令不做脱敏
  （见 `docs/规划数据与口令处理-v2.md`），用于确认真实口令与客户标识没有进入仓库。
- 三层识别：内容命中（`$1c$`、`%^%#`、Cisco 5/9、认证口令字段、token、AK/SK、私钥、SNMP 团体名、
  带凭据连接串、中文“密码：值”）、**敏感列识别**（表头含“密码/口令/密钥/token”的列整列标记）与可选客户词表。
- 敏感列是必需的：真实表里列名叫“操作系统用户名/密码”，单元格只有 `root/xxxx` 这种裸值，
  纯内容匹配永远抓不到。`sanitize-xlsx.ts` 把工作表摊成行后交给同一套规则，避免两处漂移。
- 客户词表放在仓库外，每行一词，空行与 `#` 注释忽略；命中类型为 `customer-word`，只报位置不回显原词。
  未提供 `--wordlist` 时行为不变；锁文件的 `integrity` 随机校验值不参与客户词表匹配。
- 命中值不回显：报告只有行号、列号、字段名与固定掩码，连长度都不给，因此**报告本身可以入库**。
- 默认只出报告（退出码 0）；加 `--strict` 才有命中即退出码 1，用于挂提交前钩子。
- 实测（2026-11-23）：`客户甲 IP 规划表 v5` 的“存储地址规划”表命中 3 个敏感列
  （操作系统用户名/密码、portal用户名/密码、带外账号/密码）与 32 处正文口令，与人工结论一致。

**参考配置核对** —— `rdesign switch-ref-audit <配置目录|文件> --structure … [--role …] [--from-name]`

- 解析真实 VRP 配置的结构性行（`sysname`、`vlan batch` / `vlan N` 块、`interface Vlanif` + `ip address`、
  `ospf` / `bgp`），口令、团体名、密钥行**不读、不入内存**。
- 与 §6.6 的归属规则逐台比对，输出五列：应终结 / 实际 / 缺失 / 多出 / 目录外（如 4001 管理 VLAN、4063 互联）。
- `--from-name` 按 `sysname` 里的角色标记逐份推断角色（容忍 `ISW-MGMT-1-M01-42U` 这类带机房 U 位的写法）。
- VLAN 1 不计入“未声明”：它是设备默认 VLAN，不需要也不应出现在 `vlan batch` 里。
- 实测（联试环境甲 39 份配置）：`ISW-Service1/2` 与规则完全一致；`ISW-MGMT-1/2` 实配只有 4001/4063，
  说明管理平面 ISW 不终结业务 VLAN —— 这是规则需要补“平面维度”的实证，不是配置错误。
- **零交集单独归类**：应终结集合与实际集合完全不交叠时判 `noOverlap`，单列一节「需人工判定」，
  **不计入不一致数**。理由：一台设备一个该有的 VLAN 都没配，跟“漏配两三个”不是一回事；
  按缺失报会让人去补一堆本不该存在于该平面的 VLAN。判定只看交集是否为空，不看设备名、不推断平面。
- 实测（2026-11-23，同 39 份）修正后：0 份存在差异，4 份需人工判定 ——
  `ISW-MGMT-1/2`（只有 4001/4063）与 `ISW-ServiceAGG1/2`（只有 4063）。
  后者是新发现：**汇聚型 ISW 也不终结业务 VLAN**，与接入型 ISW 同名不同归属，规则缺口比原先设想更大。

**批量生成有两种输入粒度**：

1. `rdesign switch-batch <意图目录> [-o 输出目录]`：逐份读取已经写好的单台意图 → 结构推导 → 生成
   `<hostname>-默认配置.txt`；汇总每台的待补充项与解析错误，有失败即退出码 1。
2. `rdesign switch-plan <规划.yaml> [-o 输出目录]`：读取 `switch-plan-init` 生成的地址池 + 设备组规划，
   按数量自动展开逐台意图。每组每两台配对，分配管理、Loopback、M-LAG 心跳、OSPF /31、iBGP、
   systemNumber/nodeId 与 VRRP 120/110；多对域号递增，奇数最后一台独立并关闭其 M-LAG/OSPF。
   支持逐台 `nodes` 覆盖复杂上下联。全部校验通过后才创建输出目录和正式配置，报告为 `批量生成报告.md`。

两者最终都调用同一个五厂商生成器；`switch-plan` 不替代 `switch-batch`，前者负责“规划展开”，后者负责“既有意图批处理”。

**角色映射（插槽，不含推断）** —— `rdesign switch-role-map [--structure …] [--map 表.yaml] [--template]`

- 解决的问题：LLD 里的交换机角色（`VASW` / `StorSASW` / `BMASW` / `AI-SW`…）与生成配置需要的
  `role + plane + aswKind` 不是一一对应，而 VLAN 集合由这三者共同决定（§6.6）。按角色名猜平面
  会直接配错 —— 三网分离下管理网 ASW 只有 89/91，把存储 VLAN 配上去就是规划错误。
- 因此本模块**只给插槽，不做推断**，分三种结果：
  · 内置 1:1（`CSW/PSW/ISW/OGSW/OSW/OASW/SSW`）：缩写即配置角色、且不含平面歧义，直接认；
  · `ASW`：必须显式给 `aswKind`，不给报 `needs-asw-kind`，**不按 compute 兜底**；
  · 规划层角色：报 `not-a-config-role`，说明“需要一条映射表”。
- 表用 YAML 加载（`--map`）：字段 `deviceRole / role / plane / aswKind / collapsed / structure / source`；
  校验类型、枚举、槽位存在性、同角色同结构重复；同一角色两条同时生效时报 `ambiguous` 并列出候选，
  **不按顺序取第一条**。
- 还有一道防呆：结构里根本没有该角色槽位时报 `unmapped`，否则会生成一份 VLAN 为空的配置 —— 看着成功，
  实际什么都没规划。
- `--template` 输出映射表模板，示例行全部注释掉，避免被当成已确认的映射照抄。

**工作簿结构探测（只读）** —— `rdesign inspect <xlsx> [-o 报告.md]`

- 解决的问题：导入要落到 `Project`/`Device` 模型，得先定字段口径（哪列是主机名、机柜、U 位怎么表示、
  合并单元格算谁的）。口径未定时写一个“看起来能导”的导入器，只会把猜测塞进模型。
  所以先做探测：说清每张表每列**猜成什么、依据是什么、置信度高低**，人看一眼就能否定。
- 判定是两路对照：**表头关键词**（按特异性排序，带“地址/IP/网关/掩码/网段”的先判地址类，
  否则 `MGT(vlan8)地址` 会被猜成 VLAN）+ **取值格式**（整列都是 IPv4/CIDR/点分掩码/小写主机名/1-4094 整数）。
  两者吻合 → `high`；同族（都是整数、都是文本）→ 按表头判 `high`；真冲突 → 降 `low` 并写明冲突，
  取值格式很硬时以取值为准。
- 同族归并是必需的：不加这一层，`序号` 列会因为“取值全是 1-4094 的整数”被提示“看着像 VLAN”，
  满屏无意义告警，真正需要人看的冲突反而被淹掉。
- 结构异常逐条报出：大标题行（第 1 行只有 1 格）、数据区比表头宽（分块表/多级表头）、
  合并单元格按方向拆开（横向多为标题/分组表头，纵向多为分组、导入需向下填充）、
  一个单元格塞多个地址（`cidr=… / vrrp=… / ip=…`，导入需拆）。
- 敏感列只报列名与非空数，**样例值一律不显示**；报告里不会出现任何口令原文。
- 实测（`客户甲 IP 规划表 v5`，4 张表）：`云内详细地址规划` 151 行 / 161 处纵向合并；
  `存储地址规划` 命中 3 个敏感列（操作系统用户名/密码、portal用户名/密码、带外账号/密码），
  与 A 档人工结论完全一致；表头 17 列而数据 21 列，提示可能是分块表格。

### 6.9 交付用 LLD（规划文档）

`rdesign lld <project.yaml> [--intents 意图目录] [-o LLD.xlsx|LLD.docx] [--docx]` —— `renderers/lld.ts` + `renderers/lld-docx.ts`。

定位是**第五个渲染器**，与拓扑图、上架图、连线表同级：吃 `Project` + `SwitchIntent[]`，吐 `Uint8Array`。
同时写出 `<同名>-manifest.json`（自检清单），供归档与 CI 比对。

**两种格式，一套数据**：

| 格式 | 怎么出 | 给谁 | 内容 |
|------|--------|------|------|
| xlsx | 默认（`-o` 不写或写 `.xlsx`） | 施工、筛选、核对 | 十张表（含设备上架规划） |
| docx | `-o LLD.docx` 或加 `--docx` 额外出一份 | 甲方评审、盖章、签批 | 说明 + 八张数据表（**不含上架图**） |

docx 的表内容取 `buildLldTables`、说明页文字取 `buildNotesBlocks`，与 xlsx 同源；
列宽按 Word 的绝对宽度另算，列名与列顺序仍逐字等于 `LLD_COLUMNS`（测试会核）。
按「表需要多宽」而不是「数几列」决定换纸：估算表头与内容的视觉长度之和，超过 A4 横向可用宽度才换
**A3 横向**。服务器信息表 25 列、按角色明细 20 列、两张接线表（要写完整采购品名）都因此换 A3；
5 列的辅材汇总虽然也有品名列，但只占 90 个单位宽，A4 放得下，不白换纸。A4 横向下每列只有约 10mm，
`10.10.0.11` 会在中间折行，照着折行表抄地址就会抄错。上架图不进 Word：U 位矩阵在 Word 里对不齐一柜一列，
说明页第八节写明「上架图见同名 xlsx」，这是唯一一处两种格式内容不同的地方。

`docx` 依赖只从子路径 `@rdesign/core/lld-docx` 引，不进 core 根入口，Web 包不会因此变大。

十张表：`说明` / `设备上架规划` / `设备命名规范` / `服务器接线表` / `交换机接线表` /
`辅材汇总` / `服务器信息表` / `网络设备信息表` / `互联地址表` / `按角色设备明细`。

上架规划直接复用 `fillRackSheet`（`renderers/rack.ts` 里抽出来的），与独立导出的上架图同一版式——
两处各写一遍，改一处忘另一处，甲方会拿到两个不同的上架图。

两张接线表同理复用：`buildWiringTables(project)` 是唯一出处，web 连线表视图与 CSV/Markdown/Excel 导出
都走它，LLD 里的这两张表也是它（见 §6.3）。接线只依赖设备、机柜、链路，不需要配置意图。

`辅材汇总` 单独一个入口（`buildCableBom`），但和接线表共用 `wiringEntries` 这一层线缆解析——
两边各算一遍介质→线缆，迟早出现「接线表写 LC-LC、汇总按 MPO 计根数」，而这种错要到备料时才暴露。

**三条硬规矩**

1. **列名对齐真实 LLD**。基准是 LLD-C 那份（结构最完整）。
   改列名必须在「说明」页第三节登记原因，否则甲方按列取数会错位。测试把列名钉死为快照，
   改一个列名就要改测试——强制一次显式审阅。
2. **缺值分三类，不能混报**：
   - `model`：模型里根本没有这个字段（**当前清单为空**——第 2 步已把 SN、CPU/内存/磁盘、IPMI、机房/房间号、多平面 IP 全部接上）；
   - `intent`：该交换机没有配置意图，或该类型设备尚无配置模型（防火墙的 console 密码）；
   - `project`：模型有字段、本项目没填。
   三种成因的处置完全不同（补字段 / 补意图 / 补数据）。报告只写「存在待补充」等于没报。
   `LLD_MODEL_GAPS` 是产品缺口清单：新增 LLD 列但模型确实没有对应字段时登记进去，
   缺值就会被归到 `model` 而不是 `project`，避免让人去补一张根本不存在的表。
   每格必须是 `<待补充>` 的断言仍保留；示例项目另断言 `model` 类缺口为 0，
   防止有人把新列写死 `TODO` 再塞进缺口清单蒙混过去。
3. **条目数自检**：设备清单条数必须等于 `Project.devices`，两张接线表合计必须等于非悬空链路数，
   辅材汇总的线缆根数还必须等于同一个数。不一致直接抛错、不产出文件。LLD 写「48 台」而配置目录只有 46 份，这种错没人逐个核对，
   只能靠生成时算清楚并互相印证。

**`—` 与 `<待补充>` 的分界**：该行该列语义上不适用 → `—`（OSPF 行的 BGP AS、trunk 链路的单一 VLAN、
不终结 VLAN 的 PSW）；语义适用但没数据 → `<待补充>`。混用的代价是误报把真缺口淹掉——
汇接链路每一条都标"缺 VLAN"，就没人看真正的 VLAN 缺口了。

**与原 LLD 模板的九处列口径差异**（均已在说明页登记）

| 表 | 原表 | 本表 | 原因 |
| --- | --- | --- | --- |
| 网络设备信息表 | 两列同名「设备角色」 | 拆为 `设备角色` / `角色说明` | 同名两列按列取数会取错 |
| 网络设备信息表 | `管理员密码-原始` / `-修改后` | 合并为 `管理员密码` | 原始/修改后是运维过程记录，不是规划数据 |
| 网络设备信息表 | 无类型列 | 新增 `设备类型` | 本表混装交换机/防火墙/其他 |
| 服务器信息表 | `厂商`/`设备厂商`、`型号`/`设备型号` | 去掉重复后两列 | 原表两两重复 |
| 服务器接线表 | 矩阵形态（列数随网卡数变） | 一行一链路 | 列固定、可筛选、可按标签排序 |
| 服务器接线表 / 交换机接线表 | 无 `VLAN` 列，VLAN 写在平面表头（`管理网 bond（vlan 89,91）`） | 只列连线关系 / 线缆类型 / 长度 / 两端标签；不设 VLAN 列，也不设平面列 | 一条 bond 承载两三个 VLAN，链路级单值写不下；trunk 跨平面透传，标任一平面都错 |
| 服务器接线表 / 交换机接线表 | 每种线一列数量（`MPO 光缆` / `LC-LC 跳线` / `六类跳线` 各一列），靠 SUMIF 汇总 | 合并为一列「线缆类型」写采购品名，另出「辅材汇总」按类型×长度统计 | 一行只有一种线，多列必然是空格子；数量由程序算而不是公式，改一行引用不会静默算错 |
| 服务器接线表 / 交换机接线表 | 无长度列（现场按机柜距离备线） | 新增 `长度(m)`，写规格长度（向上取档），实测差额进备注 | 领料按规格、验收按实测，两个数都要留；只录实测，未勘测留 `<待补充>`，不按 U 位估算 |
| 辅材汇总 | 每张接线表底部的「小计项」，靠 SUMIF 按长度匹配 | 单独一张表，按类型×长度统计根数 | 一张表就是一份备料单；未归类、需定制、未勘测的行各自单列，不混进数量 |
| 设备上架规划 | 92 列横向排布 | 每机柜两列、U 位自上而下 | 与系统上架图统一 |

**跨表推导**（不是查表，是算出来的）

- 施工标签 `<机柜>-<U位>U-<设备名>-<端口>`，取自 LLD-C 标签列实证（`F01-01U-dc-ISW-1-10GE 1/0/1`）。
- 互联地址表的对端：优先信 `peerHostname`，再按网段配对。配对前必须把 `routing.ospf.interlinkIp`
  一起收进候选集——它不在 `ports.l3Links` 里，只收 l3Links 会让两台只写了 OSPF 互联地址的设备永远配不上对端，
  表里全变 `<待补充>`，看着像数据缺失，实际是收集漏了。
- eBGP 邻居的直连口由「邻居地址与本机哪条 l3Link 同网段」推出；推不出就是真缺（配置侧同样会报
  `connect-interface` 缺失），不猜接口名。

**本文件不包含**：机房平面图（模型无机房坐标系，硬画就是编造）、云平台集群部署规划
（属 Y云 云平台域，并入会让网络规划与云平台部署互相污染）、版本信息与目录页
（Excel 里无法稳定自动生成，需交付方按模板补）。这三条写在「说明」页第八节，不是遗漏。

**实测**（2026-11-24，`examples/sample.yaml`，不提供配置意图）：成功生成 10 张工作表；
设备 9 台（网络设备 5 / 服务器 4）、链路 10 条（服务器接线 5 / 交换机接线 5）。
待补充为：模型缺字段 **0 格** / 意图未提供 **15 格** / 本项目未填 **31 格**；
4 台交换机未提供配置意图。这里的意图缺口来自输入为空，不是 LLD 生成失败。

### 6.10 从项目派生交换机意图（`rdesign derive`）

代码入口 `packages/core/src/switch/derive.ts`。输入是一份项目（台账 + 网段 + 链路），
输出是每台交换机一份意图文件 + `derive-report.md`，可被 `switch-batch` 直接消费。

**为什么需要它**：真实项目 48 台设备、20 个网段，逐台手写意图既慢又必然漏。但派生不能按角色名猜平面
——VLAN 集合由「结构 × 角色 × 平面 × 用途」四元组决定，三网分离下管理网 ASW 只有 89/91，
猜成融合会把存储 VLAN 一起配上去。所以 derive 只做两件事：**搬运已录入的事实**、**推导唯一解**。

| 意图字段 | 来源 | 推不出时 |
|----------|------|----------|
| `structure` | `Project.structure` | **判 error，整批不产出**（不设默认） |
| `role` | `Device.role`，须是配置角色 | 跳过该设备，提示等 `role-map` 填表 |
| `plane` / `aswKind` | `Device.plane` / `aswKind`，缺失时按 `STRUCTURE_SLOTS` 唯一槽位推导 | 多解则跳过，**不取第一个槽位** |
| `vlans` | `vlansFor(structure, role, plane, aswKind)` | — |
| VLAN `cidr` / 网关 | `networks` 里 `terminatedBy` 指向本机的同名 VLAN 段 | 保持空，由 `collectMissing` 点名 |
| `mgmt.ip` | `mgmtIp` 或 `ips.mgmt` | 报缺 |
| `mgmt.prefix` / `gateway` | 管理地址落在哪个已录网段，就用那段的 CIDR 前缀与网关 | 报缺（**不看平面名，看地址包含关系**） |
| `mlag` | 名字 `<前缀>.<序号>` 同前缀两两配对；peer-link 口取两台之间的直连链路 | 名字无点分后缀即不配对；找不到直连链路则报缺 peer-link 口 |
| `ports.bundles` | `links` 的端点：对端是服务器/存储 → access（pvid 取链路 VLAN）；对端是交换机 → trunk | 服务器链路未标 VLAN 则报缺 pvid |
| `routing.bgp.as` | `defaultBgpAs(role, plane)`，可用 `--interlink-*` 覆盖 | 角色无基线时报缺 |
| `routing.ospf` | 仅当给出 `--interlink-vlan` 与 `--interlink-ip 设备=地址` 时启用 | 报缺，**不启用** |

**一律不推的三项地址**（报缺，不编）：`loopback.ip`、M-LAG 对里各台的 VLAN-IF 实地址
（`networks` 只给网关虚地址）、OSPF 互联地址。理由：这三项在真实规划里是人工排好的固定值，
按池顺序自动分配在 48 台项目上必然与甲方原表错位，而错位的 loopback 会直接改掉 BGP router-id
与 iBGP 邻居。

**端口与型号面板核对**：台账里端口常是简写，型号面板登记完整写法。derive 会把不在面板上的端口
以 warn 列出（附型号与面板构成），让它停在派生阶段，而不是拖到生成配置时整批失败。

**实测**（2026-11-24，`examples/sample.yaml`，三网融合，4 台交换机）：派生 4 份意图，
配对 0 对（示例设备名 `SW-ACC-01` 无点分后缀，按规则不配对），待补 4 项（每台缺 loopback）。
用派生结果生成 `SW-ACC-01` 配置成功：`Eth-Trunk 1/2` trunk 放行 89/91/92/951、
`Eth-Trunk 3/4` access pvid 10/20，未使用端口按面板（48×10G + 6×100G）逐口 shutdown。

### 6.11 v2 环境配置检查域（`rdesign envcheck`）

代码入口 `packages/core/src/env/`；采集脚本 `scripts/collect/collect-env.sh`。

**分工是这一域的第一条红线**：采集脚本只读事实、不做判定、不写任何文件——它跑在客户生产机上，
「只检查不修复」是交付承诺；判定全部在 core 的规则表里，这样能单测、能在未来让 Web 复用。

| 文件 | 职责 |
|------|------|
| `env/types.ts` | 采集契约（`EnvFacts`）与检查结果类型；`ENV_FACTS_SCHEMA = 1` |
| `env/parse.ts` | 解析 + 类型净化；坏字段删掉、其余保留，逐条报到路径 |
| `env/rules.ts` | 15 条规则、阈值、执行与汇总 |
| `env/render.ts` | Markdown 报告 |
| `env/planned.ts` | 按主机名从台账取设备、从 `hardware` 描述数盘数 |
| `scripts/collect/collect-env.sh` | bash 采集，输出 schema 1 的 JSON 到 stdout |

**契约的核心约定：字段缺失 = 没采集到，绝不等于通过**。每个字段都可选，规则用 `requires`
声明依赖路径；缺路径时该条落成 `not-collected`，报告单列一节，且不进入「通过」计数。
旧做法（缺字段就跳过）会让「客户机上少装一个命令」变成一次假合规。

**15 条规则**（判定型 11 + 记录型 4）：

| 分类 | 规则 | 级别 | 判据 |
|------|------|------|------|
| 主机 | 主机名全小写 | error | 复用 `hostname.ts` 的项目纪律（服务器名大写会让 LLD/上架表/配置对不上） |
| 主机 | 主机名与台账一致 | warn | 需 `--project`；derive 也按主机名精确匹配 |
| 主机 | OS 与内核版本 | info | 只记录，供验收留证 |
| CPU | 型号与拓扑 | info | 记录型号 / 插槽 × 核 × 线程 |
| 内存 | 内存总量 | info | 记录 `MemTotal`（比标称小，量级核对用） |
| 内存 | 透明大页未强制开启 | warn | `always` 会在回收时引入延迟抖动，建议 madvise/never |
| 存储 | 根分区可用（阻断线） | error | < 5%（`options.rootFreeErrorPct` 可覆盖） |
| 存储 | 根分区可用（提醒线） | warn | < 15%（`options.rootFreeWarnPct` 可覆盖） |
| 存储 | 物理盘数与台账一致 | warn | 需 `--project`；从 `hardware` 的「N×容量」累加 |
| 网络 | 物理网卡数量 | error | ≥ 2（管理与业务分口；`options.minPhysicalNics` 可覆盖） |
| 网络 | 至少一块物理口 up | warn | 全 down 时机器不可达 |
| 网络 | 多网卡已聚合 | warn | 物理口 ≥ 4 且无 bond/team 时提示（经验基线，非硬规范） |
| 时间 | 时钟已同步 | error | 选主、证书、分布式一致性都依赖 |
| 时间 | 时间同步服务在运行 | warn | 区分「没装」（服务为 none）与「装了没起」 |
| 安全 | 安全基线现状 | info | SELinux / firewalld / ufw 只记录不判定——客户基线要求相反 |

**结论判定顺序**：`blocked`（有 error 级不满足）> `incomplete`（有 error/warn 级未采集）>
`warning`（有提醒）> `ok`。`incomplete` 排在 `warning` 之前是刻意的：报告缺数据时不能宣称
「只有提醒」，那会让人以为查过了只是有点小问题。

**采集侧的两处加固**（都是本地实测踩出来的）：

- 字节换算统一走 `to_gib`，显式校验纯数字。`$((size / 1073741824))` 在 `set -u` 下若 `size`
  恰好是别列的字符串（df 列数与假设不符时串位），bash 会把 `ntfs` 当变量名求值并**直接退出**，
  整份采集中断。
- `df` 只接受列数严格匹配的行（`NF==7` 带 `-T`、`NF==6` 不带）；契约侧再校验挂载点以 `/` 开头。
  双重过滤后，串位数据落成「结构不符，已跳过该条」，而不是把 `44% /` 当成挂载点传给根分区规则。

**空数组展开统一写 `${arr[@]+"${arr[@]}"}`**：`set -u` 下 bash 4.2/4.3（CentOS 7 自带）
把空数组当未定义变量直接退出。客户机上就是采集中断，而开发机的 bash 5 看不出来。

**命令与退出码**：

```bash
bash scripts/collect/collect-env.sh > facts.json
npm run cli -- envcheck facts.json -o 环境检查.md
npm run cli -- envcheck facts.json --project examples/sample.yaml -o 环境检查.md
```

有阻断项、或存在 error/warn 级未采集时退出码 1（「数据不完整」也卡住：缺一项没采集与该项不合格一样不能放行）。

**实测**（2026-11-25）：

- `examples/env-facts.sample.json`（合成的鲲鹏双路 64 核 / 511 GiB / 6 盘 / 4×25G 双 bond）→ 通过 9 / 记录 4 / 不适用 2，退出码 0。
- 注入「主机名大写 + 大页 always + 根分区 3% + 时钟未同步」→ 阻断 3 / 提醒 2，处置清单三条带建议与依据，退出码 1。
- 采集脚本在本机 Git Bash 实跑：输出合法 JSON；`df` 列数与 Linux 不同导致的两条串位数据被契约层丢弃，未影响结论，反而验证了加固有效。

**未做**：Windows / 网络设备（交换机、防火墙）的采集与检查；Excel 版报告；检查项模板自定义；
规则与客户基线的绑定（当前基线是通用 Linux 交付实践，阈值可覆盖但未按客户分档）。

---

### 6.12 配置平面的装配与角色复用

代码入口：`packages/core/src/switch/config-planes.ts`（目录与组合）、`writer.ts`（按清单裁剪输出）。
`types.ts` 只放**词汇**（`ConfigPlaneId`、`CONFIG_PLANE_IDS`、`CONFIG_PLANE_LABEL`、`routingEnabled`），
不放装配规则。分开的理由很实际：Web、CLI、测试都要引词汇，不该为了取一个平面名把整套规则也拖进去；
反过来规则只有一处，改裁剪策略不必翻五个生成器。

**为什么要有这一层**：段落以前是生成器里写死的顺序，五厂商各写一遍只换标题，每台设备都输出全部段落，
用「本段跳过」的注释给不适用的段占位；角色只影响 VLAN 集合，不影响段落有无。角色一复用
（一台设备既做 ASW 又兼存储网关），就没有地方表达「两套平面叠在一起」，只能改生成器。

#### 6.12.1 一次生成的装配链路

| 步 | 动作 | 漏了会怎样 |
|---|---|---|
| 1 | `parseSwitchIntent` 校验 `roles` / `planes` | 平面名写错不会报错，而是**静默少出一段**——所以这里一律判 error |
| 2 | `composePlanes(intent)` → `PlaneComposition { included, skipped, notes }` | 清单自相矛盾（只要 `ports` 没有 `vlan`）→ 由依赖闭包补回 |
| 3 | `new CfgWriter(composition)` | 不传 composition 时全段照常输出（测试与临时拼接场景，保持旧行为） |
| 4 | `writeHeader` 用 `defer` 挂「覆盖 / 不含」两行 | 头部按计划写，出现「覆盖里有、正文没有」（§6.12.6） |
| 5 | 各段 `w.section('<标题>')` 由**标题反查平面**，未列入则 `suppressed = true` | 标题改字没登记 → 该段退化成「永远输出」，裁剪对它静默失效（由测试拦住） |
| 6 | 收尾先 `w.endPlanes()` 再 `writeFooter` | 文件尾待补充清单可能被整段吞掉（§6.12.7） |
| 7 | `toString()` 时才求值 defer 行 | 「覆盖」永远是空或旧值 |

两个容易忽略的实现细节：

- **裁剪不动缩进**。`suppressed` 期间 `add / blank / comment / open / enter / leave` 照常推进
  `depth` 与 `stack`，只是不落地（`emit()` 一处判断）。否则一段被裁之后，后面所有段落的缩进全错，
  而错缩进在 VRP/Comware 里就是配到上一级视图里去。
- **认不出的段标题按「始终输出」处理**，不抛错。理由：测试与临时拼接时 `CfgWriter` 不带
  composition，硬抛会把这些用法一起打死；真正的兜底放在测试里（§6.12.9）。

#### 6.12.2 十一个平面（目录顺序即输出顺序）

| 平面 `id` | 段标题 | 依赖 | 何时输出 |
|---|---|---|---|
| `mgmt` | 管理平面 | — | 恒输出 |
| `aaa` | AAA 与 SSH | — | 恒输出 |
| `service` | 系统服务 | — | 恒输出 |
| `snmp` | SNMPv3 | — | 恒输出，**但 h3c / zte 不输出**（参考模板无该段，只出空壳不如不出） |
| `vlan` | VLAN 平面 | — | 恒输出 |
| `l2guard` | 二层防护 | — | 恒输出 |
| `mlag` | M-LAG（中兴段名 `MC-LAG`） | `l2guard` | `mlagEnabled`：显式 enabled，或有心跳/peer-link 参数 |
| `ports` | 端口平面 | `vlan` | 恒输出（无端口内容时整段不落地） |
| `routing` | 路由平面 | — | 意图里 `ospf.enabled` 或 `bgp.enabled` |
| `gateway` | VLAN-IF 业务网关（中兴 `VLAN-IF Anycast 业务网关`） | `vlan` | `planGateways` 有结果：存在承担网关的 VLAN |
| `unused` | 未使用端口（默认 shutdown） | — | 恒输出（型号面板未知时整段不落地） |

改目录顺序会让五份 golden 快照全变，属于「改了就一定要逐份读 diff」的改动。
厂商差异只有两处，都靠 `vendorTitle` / `vendorLabel` 表达，翻译层代码里不出现 `if (vendor === 'zte')`。

#### 6.12.3 组合优先级与推断依据

**优先级：意图 `planes` 显式指定 > 按已录数据推断。** 推断只认数据，不按角色名猜能力——
`routing` 段有无看 `ospf/bgp` 是否 enabled，不看它是 ASW 还是 OASW。猜错的代价是**少配一段却不报错**，
这比多配一段难发现得多。

| 平面 | 推断用的判据 | 判据的实现 | 裁掉时写进「不含」的原因 |
|---|---|---|---|
| `mgmt` `aaa` `service` `vlan` `l2guard` `ports` `unused` | 与角色无关，一律输出 | `BASE_PLANES` 常量 | —（`ports` / `unused` 可能因无内容不落地，见 6.12.6） |
| `snmp` | 厂商不在 `SNMP_TEMPLATE_MISSING` | `types.ts` | 该厂商参考模板未提供 SNMPv3 段，不输出空壳段落 |
| `mlag` | `mlagEnabled(intent)` | `presets.ts` | 未成对、也未显式启用 M-LAG |
| `routing` | `routingEnabled(intent)` | `types.ts`（见下） | 未规划 OSPF / BGP |
| `gateway` | `planGateways(intent).length > 0` | `gateway.ts` | 本机没有需要终结网关的 VLAN |
| 任意 | 意图 `planes` 未列出 | `config-planes.ts` | 意图 planes 显式排除 |

两个判据特意**复用既有唯一实现**，没有新写条件：`mlagEnabled` 原本就决定 M-LAG 段内容渲染与否，
`planGateways` 原本就决定网关段内容。装配层另写一套「要不要 M-LAG」的条件，迟早与生成器对不上
——表现为「段落输出了、里面全是空」。

`routingEnabled` 放在 `types.ts` 而不是 `config-planes.ts`，是因为两处要用同一个判据：
装配层判路由段输出、缺项清单判 `loopback.ip` 是否必填。各写一遍就会出现「路由段没输出、清单却要地址」。

#### 6.12.4 依赖闭包

| 被补回的段 | 因为它依赖 | 不补会怎样 |
|---|---|---|
| `vlan` | `ports` / `gateway` | trunk 允许列表与 VLAN-IF 引用的 VLAN 不存在，配置自相矛盾 |
| `l2guard` | `mlag` | V-STP 桥 MAC 在二层防护段，缺了 M-LAG 起不来 |

补回是在 `while (changed)` 里反复遍历到稳定，不是一次遍历——依赖可能有链（`A→B→C`），
一次遍历的结果取决于目录顺序，顺序一改结论就变。补回时会从 `skipped` 里摘掉该项，并向
`notes` 追加一句写入文件头，例如只写 `planes: [ports]` 时头部出现：

```
# 装配说明：端口平面依赖VLAN 平面，已自动补回VLAN 平面
```

这句话必须写出来。用户只选了一段却看到两段，如果不解释，下次他会以为 `planes` 不可靠。

#### 6.12.5 角色复用（`roles`）

`role` 仍是**主角色**：决定文件名、头部角色标注、M-LAG 配对判据（靠名字 `<前缀>.<序号>` 成对）。
`roles` 列**额外**角色，VLAN 集合取并集。实测（示例意图，三网融合 ASW 主角色）：

| 意图 | VLAN 集合 |
|---|---|
| `role: ASW` | 89 / 91 / 92 / 951 |
| `role: ASW` + `roles: [ISW]` | 89 / 91 / 92 / 99 / 100 / 905 / 909 / 951（92 去重） |

**一个必须避开的陷阱**：额外角色要用**自己的默认平面**去查归属规则（`defaultPlaneOfRole`），
不能沿用主角色的 `plane`。VLAN 归属规则的键里含平面，ISW 的规则挂在 `biz-outer` 上；
一台 ASW（`mgmt`）复用 ISW 时若仍拿 `mgmt` 去查 ISW 规则，命中为空——**并集看起来生效了，
实际一个 VLAN 都没并进来**，而且不报错。

**并集只有一处实现** `best-practice.vlansForRoles`，三个调用点共用：

| 调用点 | 用途 | 各写一遍的后果 |
|---|---|---|
| `presets.defaultVlansFor` | 生成器取 VLAN 集合 | 生成器按并集出 VLAN、缺项清单按单角色判断，两边都自洽但结论矛盾 |
| `collectMissing` | 判断这台设备要不要交 VLAN 清单 | 同上 |
| `unexpectedVlans` / `vlanScopeHint` | 校验「多出来的 VLAN」并给提示 | 复用场景下把合法 VLAN 报成多余 |

`defaultPlaneOfRole` 也上提到了 `best-practice.ts`（原先私有在 `intent-yaml.ts`），
因为它现在被三处用：意图校验的结构—角色—平面组合判定、角色复用的平面定位、以及原先的默认平面。

意图字段与校验（`intent-yaml.ts`）：

| 字段 | 类型 | 校验规则 | 违规级别 |
|---|---|---|---|
| `roles` | `SwitchRole[]` | 必须是数组；每个角色在 `SWITCH_ROLES` 内；不得与 `role` 重复；`roles` 内不得重复 | error |
| `planes` | `ConfigPlaneId[]` | 必须是数组；每项在 `CONFIG_PLANE_IDS` 内 | error |

`roles` 与 `role` 重复为什么也算错：重复写等于没写，但会让「这台机器到底复用了几个角色」看不出来，
容易掩盖真正漏掉的那一个。`planes` 写错名为什么算错而不是忽略：忽略的表现是该段整段消失，
而配置少一段不会报错——**只有生成时不静默，才能指望人工发现**。

（`composePlanes` 内部对未知平面还有一层「忽略并记 notes」的兜底，那是给直接调 core 的代码用的；
走 YAML 的路径在解析阶段就被 error 挡住了。）

#### 6.12.6 文件头：「覆盖」必须说真话

「覆盖」与「不含」两行是**延后求值**的（`CfgWriter.defer` 把函数塞进缓冲，`toString()` 时才调），
按**全文实际出现的段落**生成，不是按计划清单。原因是「计划输出」与「实际输出」是两件事：

- 设备没有型号面板/端口清单 → 端口段整段不落地；
- 型号面板未知 → 未使用端口段整段不落地；
- 这些情况装配层是「已列入」的，生成器却没有内容可写。

头部照计划书写，就会出现「覆盖里写了这段、正文里找不到」，比不写更误导——读者会以为配置被截断了。
实测输出（华为示例意图）：

```
# 覆盖：管理平面 / AAA 与 SSH / 系统服务 / SNMPv3 / VLAN 平面 / 二层防护 / M-LAG / 端口平面 / 路由平面
# 不含：VLAN-IF 网关（本机没有需要终结网关的 VLAN）；未使用端口（本设备无该段内容）；NQA/BFD、IPv6 路由
```

「不含」里区分**两种缺席**，这是判断「要不要补」的关键：

| 类型 | 文案 | 读者的动作 |
|---|---|---|
| 装配裁掉的 | `（未规划 OSPF / BGP）` 这类具体原因 | 要这段就补数据或显式写 `planes` |
| 计划了但本机无内容 | `（本设备无该段内容）` | 检查型号面板/端口清单是不是缺了，**不是**装配问题 |

`outOfScope`（如 `NQA/BFD、IPv6 路由`）也拼在同一行尾部，保持「一屏看完本文件不含什么」。

#### 6.12.7 三个必须避开的坑

**坑 1：裁剪状态粘性 + 空段辅助函数提前 return → 文件尾被吞。**
抑制状态是「持续到下一个 `section`」的；而各段辅助函数在没有内容时会**提前 return、连 `section`
都不调用**。若最后被抑制的段落之后恰好全是这种空段，状态就没人解封，文件尾的 return/save 与
**待补充清单会被整段吞掉**——那是最危险的一种「看起来完整」：配置看着齐全，缺项清单消失了。
修法：生成器收尾前必须 `w.endPlanes()`。测试第 14 条专门守这个（断言待补充清单必须在）。

**坑 2：头部说计划、正文说实际。** 见 6.12.6，改为延后求值。

**坑 3：头部用完整段名。** 最初「不含」里写「未使用端口（默认 shutdown）」，
括号套括号，读起来像故障。改用 `CONFIG_PLANE_LABEL` 的短名，只有厂商有专门叫法时才用厂商名
（中兴的 `MC-LAG`）——因为那段配置在设备上就叫这个名字，写 `M-LAG` 反而对不上。

#### 6.12.8 缺项清单的连带修正

段落被裁掉之后，缺项清单不能再要该段的参数，否则「正文说不需要、清单说缺」自相矛盾：

| 修正 | 原因 |
|---|---|
| h3c / zte 不再要求 `snmp.authPassword` / `privPassword` / `contact` | 这两家没有可落地的 SNMPv3 段，要求一个不会出现在配置里的口令只会让清单变噪音 |
| 未规划路由时不再要求 `loopback.ip` | loopback 只作路由 ID 用；路由平面被裁掉的设备（如纯二层带外接入）不该被点名要地址 |

`collectMissing` 里判断「要不要交 VLAN 清单」也改为看**并集**（`defaultVlansFor`），
而不是单角色——这和 6.12.5 是同一条纪律的另一面。

#### 6.12.9 测试兜底（`packages/core/test/config-planes.test.ts`，20 项）

| 组 | 条数 | 守什么 |
|---|---|---|
| 目录一致性 | 4 | 目录顺序与 `CONFIG_PLANE_IDS` 一致；每个平面能按厂商取到段标题且标题可反查；同厂商内段标题不重复（重复会让裁剪作用到错误的段）；**读五个生成器源码抽 `w.section('...')` 标题逐条比对目录** |
| 裁剪与头部 | 6 | 未成对/未规划/无网关 VLAN 的三段不输出；启用路由或 M-LAG 后纳入（且 M-LAG 会保住 `l2guard`）；显式排除与数据推断排除在「不含」里可区分；被裁段整段不出现；「覆盖」与实际段落严格一致 |
| 一致性与回归 | 3 | h3c/zte 不出 SNMP 空壳且原因写进「不含」；**裁剪不影响文件尾**（待补充清单必须在）；路由平面被裁时不要求 `loopback` |
| `roles` / `planes` | 7 | 并集正确（ASW+ISW 两侧 VLAN 都在）；额外角色按各自默认平面查规则（ASW 复用 ISW 能拿到 909）；只选 `ports` 时 `vlan` 被补回并写明；显式清单里写错名被忽略并提示；`planes` 写错名报 error；`roles` 与 `role` 重复报 error；合法 `roles`/`planes` 能读回并生效 |

第 4 条是全套里唯一的**制度性兜底**：直接读生成器源码文本抽 `w.section('...')` 的标题。
新增段落忘了登记平面目录时，该段会退化成「永远无条件输出」——裁剪对它静默失效，而且没有任何报错。
靠人记住「加段落要登记」不可靠，靠测试比对源码才可靠。

#### 6.12.10 未做

- **装配只管「段的有无」，不管「段内内容」**。同一平面在五家的相对位置由生成器调用顺序决定，
  与目录顺序不完全一致（华为的 `unused` 排在 `routing` 之前）。目录顺序只用于**头部清单**与
  `included` 的排序；要让正文顺序也统一，得改五个生成器的调用顺序并重刷全部快照。
- **项目模型 `Device` 没有角色复用字段**，`roles` 目前只能写在意图文件里；Web 表单未暴露
  `roles` / `planes`（表单走的是 `Device → derive → 意图` 这条链，加字段要先改模型）。
- **地址侧仍未打通**：`Device` 没有 loopback、M-LAG 成员机 VLAN-IF 实地址、OSPF 互联地址的承载字段，
  `derive` 只能从 `Project.networks` 取到网关那一路。这三项在真实规划里是人工排好的固定值，
  按池顺序自动分配必然与甲方原表错位（错位的 loopback 会改 BGP router-id 与 iBGP 邻居）。
  所以「IP 规划 + 角色 + 连线 → 完整配置」这条链，目前还差地址这一段。

---

## 7. UI / UX 设计规范

### 7.1 整体风格

当前采用 **浅色科技蓝企业风**，参考Y云官网视觉语言：

- **主背景**：浅蓝灰 `#F0F5FF`
- **主色 / 强调色**：科技蓝 `#1677FF`
- **文字**：深灰 `#111827`，次要文字 `#64748B`
- **边框**：淡蓝 `#D6E4FF`
- **面板**：白色卡片 + 细边框 + 微蓝阴影
- **顶栏**：深蓝渐变 `#1677FF → #0958D9`，文字反白
- **拓扑画布**：浅蓝底 + 细网格背景
- **圆角**：`0.5rem`（8px）
- **字体**：中文 PingFang SC / Microsoft YaHei / Noto Sans SC；英文 Inter；代码 JetBrains Mono

### 7.2 布局结构

```
┌────────────────────────────────────────────────────────────┐
│ 顶栏：Logo + 项目名 + 模板 / LLD / YAML / 保存 / 重置      │
├──────────┬──────────────────────────┬──────────────────────┤
│ + 创建项目│      中间规划效果         │      右侧表单/YAML     │
│ 示例项目  │                          │                      │
│ ├ 拓扑    │                          │                      │
│ ├ 上架图  │                          │                      │
│ ├ 连线表  │                          │                      │
│ └ 配置脚本│                          │                      │
│ 项目B     │                          │                      │
└──────────┴──────────────────────────┴──────────────────────┘
```

- **左侧是项目列表**：每个项目是一个一级项，点箭头展开/收起，展开后缩进露出该项目自己的四个交付视图
  （拓扑、上架图、连线表、配置脚本）加一条竖线表示从属。多项目时这一列就是全部项目的清单，
  顶栏不再另设项目下拉框——同一件事两处入口，两边的选中态迟早对不上。
- **视图属于项目而不是全局**：四份视图全部由该项目的数据派生，换项目就换数据。平级排列会让人以为
  「拓扑」「连线表」是全局对象，切了项目才发现内容跟着变。
- **点项目名 = 切到该项目并看概览；点箭头 = 只展开/收起**。两件事分开，避免「想切项目却把菜单收起来」。
  展开着别的项目时点子项，会先切到那个项目再打开视图。
- **展开态是各项目独立的集合，不是「一次只开一个」**：展开 B 不会把 A 收起来。多项目时常见动作是
  对照两个项目的视图，展开即收起会逼人反复点。切项目（点名字或点别的项目的子项）只往集合里加，
  不动已有的展开项；新建项目会自动展开并加入集合；删项目会把它从集合里移出。
  这一组状态转移抽在 `apps/web/src/lib/projectTree.ts`（纯函数、无 React），
  回归用例在 `apps/web/test/projectTree.test.ts`——「删当前项目后集合里还留着旧 id」这类缺陷
  不会自己显形（列表已经不渲染它了），只能靠逐 id 断言钉住。
- **创建项目在左侧列表顶部**（虚线按钮，且不在列表滚动区里——项目再多也固定停在最上面），**删除项目在每个项目行右端**（鼠标悬停才出现，
  常态不占宽度——左侧栏只有 150~190px，常驻占位会把项目名截成「示例：XX 数据…」）。
- **中间区域**：根据菜单显示对应视图或项目概览。
- **右侧区域**：对应当前菜单的表单与 YAML 双通道编辑。
- **左右面板宽度可拖拽调整**，使用 `react-resizable-panels` 实现。左侧栏的最小宽度按像素给
  （150px）而不是百分比：按百分比在窄窗口下会把「配置脚本」压成「配…」，层级就看不出来了。

---

## 8. 多项目与持久化设计

### 8.1 存储方式

当前完全基于浏览器 **localStorage**：

- `rdesign.projects.v1`：所有项目的 `Record<string, Project>`
- `rdesign.current.v1`：当前项目 id

### 8.2 项目操作

定义于 `apps/web/src/hooks/useProject.ts`：

- **创建项目**：左侧列表顶部的「+ 创建项目」，输入名称，生成空项目（带默认 Region0 / AZ0，racks / devices / links / networks 均为空），创建后自动切到它并展开。
- **切换项目**：点左侧项目名（切过去并显示概览）；点某个项目的箭头展开后点子项，则切到该项目并直接打开那个视图。
- **删除项目**：左侧项目行右端的删除图标（悬停出现），二次确认后删除；删的不一定是当前项目。
- **保存配置**：手动触发 localStorage 写入；同时每次变更自动持久化。
- **下载 YAML**：把当前项目导出为 YAML 文件。按钮不叫「下载配置」——那会与「保存配置」混，后者只写浏览器本地、不产生文件。
- **上传 YAML**：上传 YAML 覆盖当前项目（校验不通过只提示、不覆盖旧数据）。
- **上传模板**：顶栏「下载模板」下载 xlsx 模板、「上传模板」按模板导入后即时生成上架图与连线表（只合并设备与连线，机房与机柜要自己建）。模板四张数据 sheet：服务器信息、网络设备信息（含安全设备）、交换机连线、带外交换机连线，另有填写说明页。表头按文字识别、可换列序；示例写在表头批注里，不占数据行。设备复用 `importDevices` 校验，连线独立校验 VLAN 1-4094 与长度为正数，有 error 就不覆盖当前项目。**A 方案**：通用模板固定两张连线 sheet，按本端设备在界面与导出 LLD 时分块形成"每组交换机一份"，模板不预知组名。
- **导出 LLD**：顶栏「LLD」导出 xlsx（含上架图、服务器/交换机接线表、设备信息、辅材、互联地址、按角色明细等），传 `deriveIntents` 意图补齐配置相关表；派生失败仍出台账版，缺值走 `<待补充>`。
- **重置示例**：将当前项目恢复为内置示例。

---

## 9. 交互设计要点

### 9.1 表单录入范围

| 页签 | 可录入内容 |
|------|-----------|
| 项目 | **项目信息**（项目名，一级）、**Region**（二级，可折叠；名称 / +AZ / 删除）、**AZ**（三级，挂在所属 Region 下；名称 / +机房 / 删除 / 归属 Region）、**机房**（四级，挂在 AZ 下；机房名 / 柜数 / 删除）、**网络信息**（与 AZ 同级；网络结构 融合·分离 + 网段：平面 / VLAN / CIDR / 网关 / 用途 / 终结设备 / 备注） |
| 上架图 | **AZ**（一级节点，标题就是 AZ 编号，可折叠；+机房 / 删除）、**机房**（AZ 下的一层：机房名 / **房间号** / 柜数 / +机柜 / 删除，改名同步该机房下所有机柜）、**机柜**（机房下一行：**机柜名 / U 数（1-60，超限拒绝并提示）**；未分配机房的柜多一个「指定机房」、未知 AZ 的柜多一个「AZ」下拉）、设备（类型 / 厂商 / 型号 / 名称 / 角色 / 机柜 / U 位 / 高度 / 管理 IP）、交换机另加**平面**与**下挂用途**（接入层才显示）、非交换机设备另加**上联交换机**（多对多归属：交换机 / 设备侧端口 / 交换机口）、设备卡折叠区（**SN / CPU / 内存 / 系统盘 / 数据盘 / BMC 地址与用户 / BMC 与 BIOS 口令 / 业务内网·存储·业务外网·带外地址**） |
| 连线表 | 两端设备、端口、介质、**长度(m)**（领料与验收用，只填实测值）、VLAN（access VLAN，喂配置生成，不进交付表）、说明 |
| 拓扑 | 选中链路后右下角浮层：两端端口 / 介质 / 长度(m) / 说明 / 删除链路（端口候选取自型号面板） |
| 配置脚本 | 只读，三个通道的产物在这里查看与下载 |

约束：管理 IP 只有一个输入框（`device.mgmtIp`，同步 `ips.mgmt`）；网段的终结设备只能从本项目设备名里选，导入数据里对不上的名字会点名告警而不被清空。台账折叠区默认收起——设备多时全展开会把右侧面板拉成一条长卷。

**数值输入一律在录入侧硬拦**（2026-11-26）：机柜 U 数 1-60、设备 U 位与高度 1-60、VLAN 1-4094、
链路长度 ≤10000 米、批量数量 1-256，全部从 `core/src/limits.ts` 取常量。做法是超范围**不写回**
（受控输入框回弹到原值）并给出原因；`type="number"` 的 `min/max` 只约束 spinner 与表单校验，
手输仍会进 onChange，不能当防线。校验侧 `validateProject` 同步报 error，YAML / 导入路径也拦得住。

**机房与房间号都不在机柜卡里填**（2026-11-25 调整）：机房是机柜之上的一层，在目录里定义一次；
房间号同理，挂机房（`Datacenter.room`），该机房全部机柜共用。以前每个机柜各填一个机房名，
同一机房会被写成「A 楼」「A栋」「A楼机房」三种，LLD 的机房列就分不清是几个机房；改名还要挨个柜改，
漏一个就凭空多出一个机房。房间号逐柜填时同理——一个机房十几台柜，十几行都印着同一个 `A-201`，
核表时分不出「这是同一个房间」还是「十几台柜各有一个房间」。现在改机房名、改房间号都是一次同步整组，
机柜换 AZ 时若原机房不属于新 AZ，会清空机房名并说明（不留「跨 AZ 的机房名」这种脏数据）。

老 YAML 里的逐柜 `Rack.room` 不丢：`site.ts` 的 `roomOf()` 在机房没填房间号时仍会读它；
机房里填了值就以机房为准，校验对「两处不一致」与「有 N 个柜还带逐柜房间号」各报一条 warn。

**上架图表单也是 AZ → 机房 → 机柜**（2026-11-25 再调，RJ 反馈「AZ 编号要单独拉上去、机柜作为 AZ 的下拉菜单、
机房编号要在机柜编号前面」）：改造前是「机房卡」里塞着机房名、AZ 小字、机柜行三样东西，AZ 只是机房卡右上角
一行灰字，看不出机房挂在哪个 AZ 下；机柜行的顺序还是 `机柜名 / 房间号 / AZ / U 数`，AZ 又被重复了一遍。
现在三层显式折叠：AZ 节点（标题即 AZ 编号，带 `AZ` 小签）→ 机房节点（带 `机房` 小签，房间号 / +机柜 / 删除）
→ 机柜行（`机柜名 / U 数`）。房间号从机柜行提到机房节点（2026-11-25 再调，RJ 反馈「每个机柜都显示同一个
机房编号，观感不好」）：它本来就是机房级事实，逐行印是重复，也让人误以为每台柜各有一个编号。

三层的样式与设备卡同一族（白底卡片 + 左侧色条），只是去掉阴影、色条更淡、层层缩进（`.form-card--nested`
/ `.form-card--leaf`）。改造前 AZ 与机房是**没有底色的裸行**（只缩进 + 左虚线），同一栏里一半有卡一半没卡，
看起来像上面那半没画完（RJ 2026-11-25 反馈）。

三条必须守住的边界（与「空机房也要出现」同一类，都是界面上少一块而不报错）：

| 情形 | 处理 |
|---|---|
| AZ 一个机房都没有 | AZ 节点照常出现，显示「还没有机房」；分组视图 `datacenterGroups` 不产出空组，所以表单改走 `rackTree`——直接用分组视图渲染会让刚建的 AZ 一刷新就消失 |
| 机柜的 AZ 已被删 | 收进末尾「（未知 AZ）」节点，每台柜带「AZ」下拉，选一个就回到对应分组；不给「+机房 / +机柜」（挂在哪个 AZ 还没定） |
| 机柜没填机房 | 该 AZ 下的「未分配机房」行，柜上直接给「指定机房」下拉，不用挪到别的组改完再回来 |

删 AZ 只删 AZ 与它名下的机房目录，**机柜与设备都不动**（柜里有设备台账），由 `core/src/site.ts` 的
`removeAz` 统一处理，项目页签与上架图页签共用；文案由 `azRemovalNotice` 统一，避免一处说「机房没了」、另一处说「机柜没了」。

**表单的层级与折叠**（2026-11-25 调整）：右侧「项目」页签按 Region → AZ → 机房 逐层缩进折叠，
网络信息（结构 + 网段）与 AZ 同级。四个决定值得记下来，都是「看起来只是排版」但会影响正确性的：

| 决定 | 理由 |
|---|---|
| 只有项目名占一条独立标题横条，Region 以下用缩进 + 折叠 | 右侧栏固定 300px 宽，每条横条要吃掉约 30px，三层横条叠下来字段就没地方放 |
| 网络信息只渲染一份，挂在第一个 Region 下，其余 Region 留一行指引 | 结构（`project.structure`）与网段（`project.networks`）是项目级数据。每个 Region 各放一份会出现两个输入框写同一个字段，迟早填出两个值 |
| 「归属 Region」下拉只在「Region 多于一个」或「AZ 未归属」时出现 | 树已经表达了从属，一个 Region 时再显示一遍是重复信息；一个 Region 都没有时下拉没有可选项，显示出来只会让人以为坏了 |
| 删 Region 不删 AZ，改收进「未归属 Region」分组 | 与「设备没有机柜」同一类：整块从界面上消失、页面却不报错，用户只会以为数据丢了。AZ 携带的机房（`datacenters.az`）与机柜（`rack.az`）都跟着 AZ id 走，重新指定归属即恢复 |
| 网段卡片改成四行：CIDR / 平面+VLAN / 网关+终结设备 / 用途+备注 | 三级缩进后可用宽度只剩约 230px，原来「平面 + VLAN + CIDR + 删除」挤一行，CIDR 只剩 40px，`10.10.0.0/24` 显示成 `10.10`——最不能看错的一列反而看不全 |

#### 9.1.1 表单容器的视觉分层（2026-11-25）

**问题**：分区、Region、AZ、机房卡、网段卡、设备卡、链路卡原先都用同一个 `1px #D6E4FF` 实线框，
而右栏本身也是白底——卡片与容器之间没有色差，唯一的边界就是那条同色线，输入框用的还是同一个颜色。
结果是一屏里几十个同色同粗细的框叠在一起：分不出哪层包哪层，也分不出一个卡片从哪开始到哪结束。

**规则**（实现集中在 `apps/web/src/index.css` 的 `.form-section / .form-card / .form-sub`，
JSX 里只写类名，不在组件里各拼一套）：

| 层级 | 用在哪 | 视觉 |
|---|---|---|
| 一级 `.form-section` | 功能分区（项目信息 / 机房·机柜 / 设备 / 链路 / 网段） | **不画框**。标题左侧 3px 主色竖条 + 等宽大写标题，分区之间一条浅分隔线加 14px 内边距 |
| 二级 `.form-card` | 同级资源（一个 Region、一个机房、一台设备、一条链路、一个网段） | 白底 + 极淡边 + **左 2px 类型色条** + 圆角 + 微阴影 |
| 三级 `.form-sub` | 卡内子区块（AZ 节点、机房节点、机柜行、VLAN 子块） | **不画框**，只缩进 + 左虚线。节点类型靠 9px 短签区分（`AZ` 主色底 / `机房` 灰底）：三层的名称输入框长得一模一样，只有缩进时能看出「有从属」，说不出谁是谁 |

**类型色只有五种，且只出现在 2px 的左色条上**：结构（Region / 机房 / 机柜）蓝、
设备靛、链路紫、网段青、配置与产物石板灰。它是分类记号，不是装饰；同屏已经会出现四种，
再加就变成彩虹，反而比全同色更乱。

**为什么用左色条而不是分层底色**：右栏固定 300px，输入框是白底；给容器上深一点的底色，
输入框就变成「浮在灰块上的白块」，多一层视觉噪音。左色条贴在卡缘，不占字段宽度，
也不改变输入框的对比关系。

**输入框边框改成中性浅灰**（`border-slate-200`）：卡片框也是淡蓝，两者同色时卡片内的字段与
卡片边界糊成一片。降一档之后，输入框退到「字段」这一层，卡片就成了主结构。

**右栏与内容区底色改成 `#F2F7FE`**（`.bg-form-panel`）：白卡片靠「白块 vs 浅底」浮起来，
不再单靠那条边框。拓扑画布自带网格底，会盖住这一层，互不影响。

**三处折叠，各解决一个长度问题**：

| 位置 | 触发 | 收起后留什么 |
|---|---|---|
| 分区（`Section`） | 点标题 | 只剩标题条。设备 40 台时整区占三四屏，收起后可以去看别的分区 |
| 设备卡 | 点卡头箭头 | 一行：名称 + 机柜 U 位 + 删除。名称**从卡体挪到卡头**——收起后仍能看清是哪台、仍能改名与删除，否则收起等于把设备藏了 |

（链路原先是逐条折叠的 `LinksForm`，2026-11-26 改为以交换机为主体：下拉选交换机、平铺该交换机当前连线，
不再折叠——见 §6.3.2。改成这个形态后交换机互连在两端各一行，逐条折叠会让同一根线在两处各出现一次却看不出关联；
按交换机分组正好对上中间那张接线表，编辑与查看同一个方向。）

**一个必须避开的坑**：分区收起时点「添加」，新卡在折叠区里生成，等于凭空消失。
`Section` 的 `onAdd` 先 `setOpen(true)` 再执行添加——折叠状态下加东西，第一反应一定是
「没加上」。


### 9.2 交互一览

| 场景 | 交互 |
|------|------|
| 切换功能模块 | 点开左侧某个项目的箭头，再点它的子菜单（拓扑 / 上架图 / 连线表 / 配置脚本）；点项目名回到该项目概览 |
| 编辑配置 | 右侧表单 / YAML 双通道 |
| 调整面板宽度 | 拖拽左右分隔条 |
| 拓扑节点移动 | 鼠标拖拽节点 |
| 上架图设备落位 | 按住设备块拖到目标 U 位 / 别的机柜；「没有机柜」区里的设备名可直接拖进柜；Esc 取消，松手在机柜外也取消。落点被占时不移动，并说明被谁占（§6.2） |
| 设置设备上联 | 设备卡（非交换机）→「上联交换机」→「+ 交换机」选交换机；设备侧端口留空即按类型自动（带外 `IPMI` / 接入 `T1/T2…`），交换机口手填。一条归属立刻落成一根链路（§6.3.1） |
| 编辑连线 | 连线表页签 → 右侧表单：**每台交换机一个一级菜单**（可折叠，菜单名即交换机名），该交换机当前连线按布线序展开，可改本端端口 / 对端设备 / 对端端口 / 介质 / 长度 / VLAN / 说明，卡尾可删；归属派生的上联只读，入口指向设备卡「上联交换机」（§6.3.2） |
| 查看接线表 | **以交换机为单位分块**：每台交换机一个标题块（名 / 角色 / 机柜-U位 / 条数）+ 一张对端表，页面顶端点名悬空链路、没接线的交换机与「交换机之间 N 条两端各列一次」；不再有「服务器接线表」（§6.3.2） |
| 拓扑创建连线 | Shift + 拖拽节点到目标节点 |
| 拓扑缩放 | 鼠标滚轮 |
| 查看关联链路 | 点击节点高亮相关边 |
| 编辑连线端口 | 点击连线 → 右下角浮层改两端端口（候选 = 型号面板全量端口）/ 介质 / 说明，或直接删链路 |
| 多连线区分 | 自动扇形展开 |
| 设备型号选择 | 厂商下拉 + 常见型号快捷按钮 + 手动输入 |
| 厂商写入模型 | 选中厂商即写入 `device.vendor`，配置脚本按该厂商模板生成 |
| 删除项目 | 左侧项目行右端的删除图标（悬停出现）→ 二次确认（报清设备/链路/机柜/网段条数，提示 localStorage 不可恢复、先下载 YAML） |
| 创建项目 | 左侧列表顶部「+ 创建项目」→ 输入名称 → 创建后自动切到新项目 |
| 切换项目 | 点左侧项目名；多项目在左侧列成一棵项目树，不靠顶栏下拉 |

---

## 10. 开发环境与常用命令

### 10.1 环境要求

- Node.js ≥ 20
- npm（随 Node 自带）

### 10.2 初始化与启动

```bash
npm install        # 根目录一次安装所有 workspace 依赖
npm run dev        # 唯一 Web 开发实例，固定 http://127.0.0.1:5173
```

启动前先探测并复用本项目的 5173 服务，不得另起 5174、5199 等实例。

### 10.3 检查与构建

```bash
npm run check      # core 构建 + Web TypeScript 检查
npm run build      # 构建 Web 生产产物，输出 apps/web/dist/
npm test           # core 28 个文件 + web 2 个文件（项数以输出为准）
npm run test:update -w @rdesign/core   # 重写五厂商配置全文快照
```

**全文快照（`test/golden-switch/*.cfg`）怎么用**：片段断言（`has(text, 'xxx')`）删掉一整段、
调换两条命令顺序、少一个 `quit` 都是绿的，所以每家厂商再钉一份全文快照。快照有两条纪律：

1. **改生成器后必须逐行读 diff 再 `--update`** —— 快照固定的是“当前实现的输出”，不是“配置正确”的证明；
   无脑刷新等于把缺陷固化。
2. **快照里的口令一律写 `xxxxxx`** —— 快照要进 git，测试装置里只能用假值。
   这不是产物脱敏：产物配置里的口令是明文的（见 §6.8）。

除逐字比对外，快照测试还守三条不变量：参数给齐时**命令行里不得出现 `<待补充>`**（出现即说明意图模型缺字段
或生成器算错）；最小意图下**文件头“待补充 N 项”必须等于 `collectMissing` 的条数**（虚报）；
**清单里点名的每个字段都要在正文找得到**（漏报）。最后一条曾直接抓出“命令里写了占位符、清单里没点名”的缺陷。

### 10.4 CLI 使用

见 §6.5。交换机配置域常用子命令：

```bash
rdesign switch-init [-o intent.yaml]            # 生成单台交换机意图模板
rdesign switch      <intent.yaml> [-o x]        # 按意图生成默认标准配置
rdesign switch-batch <意图目录> [-o 输出目录]     # 批量处理既有意图
rdesign switch-plan-init [-o plan.yaml]         # 生成地址池 + 设备组规划模板
rdesign switch-plan <plan.yaml> [-o 输出目录]    # 按数量展开并生成配置
rdesign lld <project.yaml> [--intents 意图目录] [-o LLD.xlsx]   # 交付用规划文档（§6.9）
rdesign envcheck <采集.json> [--project 项目.yaml] [-o 报告.md]     # v2 环境基线检查（§6.11）
rdesign ports <project.yaml> [-o 端口表.xlsx]   # 端口使用与余量（每台交换机的已用/未用口）
```

**端口表为什么不并进 LLD**：LLD 的接线表按甲方模板定死为「服务器接线 / 交换机接线」两张，
端口余量是上线前自检用的，交付时机也不同，塞进去会改交付结构。判定口径：
已用 = 真实链路占用的口 + 意图里的逻辑占用（M-LAG / 聚合 / 三层互联）；
未用 = 面板 − 已用；面板查不到（型号未收录）时**不编端口名**，只给一行「未核对」。
**页面不放入口**（RJ 2026-11-27 判该表偏鸡肋，顶栏也已经挤满）：只在 CLI 导出。渲染器仍是 `renderers/port-usage.ts`，Web 不再引用它，改模型时只需管 CLI 这一条链。

---

## 11. 变更历史

| 提交 | 说明 |
|------|------|
| `2e55118` | Initial commit：RDesign v1 网络域 |
| `2580bd5` | 参考Y云官网改为浅色企业风 |
| `79ae203` | 增加科技蓝视觉元素（深蓝顶栏、浅蓝背景、网格画布） |
| `ef27fd0` | 重构左侧编辑面板为一级菜单，补充设备厂商型号目录 |
| `d7e202e` | 重构为三栏布局，支持多项目管理 |
| `a4c796a` | 左右面板支持拖拽调整宽度 |
| `0472528` | 上架图设备名称居中，拓扑图支持 Shift 拖拽连线 |
| `ec5d06d` | 拓扑多连线扇形展开，设备表单按分类组织 |
| `3c44ac5` | 交换机配置：Y云 最佳实践与命名规范数据化（VLAN 归属、命名解析、结构维度） |
| `dd5746d` | 厂商能力分级 `capability.ts`；交换机目录补齐迈普/中兴 |
| `3ca3ba9` | Web 修复：上架图选厂商真正写入 `device.vendor`，配置页按能力层级说明 |
| `e98617e` | 文档同步（交接文档 §6.6 / README / 当日日志） |
| `271625c` | 端口平面与路由平面（五厂商）；VLAN 92 改「仅 ASW 与 ISW 复用」、909 归业务外网 |
| `6a5c9d8` | 设备角色、服务器主机名强制小写、型号目录扩到 119 条 |
| `9074137` | Web：设备角色下拉、型号可搜索下拉、服务器名即时小写 |
| `710aada` | 文档：脱敏规则 v1、交接文档 §5.3~5.5 与 §6.7、未决策事项清单 |
| 工作区（A 档） | 脱敏扫描 + 参考配置核对 + 批量生成；Web 设备级默认配置通道；fuzz / 生成矩阵 / 文档一致性三组测试 |
| `7bf8971` | 五厂商配置全文快照；补 `ssh.enablePassword` / `snmp.contact` 字段；OSPF/BGP 网段去重 |
| 工作区（B 档） | 规划角色 → 配置角色映射插槽 `role-map.ts` + `switch-role-map` 命令；工作簿结构探测 `rdesign inspect` |
| `8a896db` | 示例文件修正：服务器名改小写、补齐设备角色 |
| `85b64b9` | 不终结 VLAN 的角色（PSW/OSW）不再被报缺 VLAN 清单 |
| `cfc347b` | LLD 渲染器：九张表、列名快照、缺值三分类、条目数自检（§6.9） |
| `e754114` | 连线表改用 LLD 接线表口径：`buildWiringTables` 为唯一出处，web 视图与 CSV/Markdown/Excel 导出随之一致（§6.3） |
| `2d3d65b` | 关键模块注释补全；连线扇形偏移消除重复实现（Web 与导出共用 `computeEdgeOffsets`） |
| `9dcc4d3` | 软件设计文档 + 需求跟踪表（68 条）；文档一致性校验扩到三份文档（§16） |
| `3a726a1` | 第 2 步：`Project.networks` 网段规划 + `Device` 台账字段 / `Rack` 机房信息；`plane.ts` / `ip.ts` 中立模块；LLD 模型缺口清零（§4、§6.9） |
| 工作区（2026-11-24 交叉检查） | 修复 npm workspace 下 CLI 相对路径；README 命令纳入实跑测试；需求表与交接资料纠偏，REQ-062 调整为部分交付 |
| 工作区（2026-11-24 批量规划） | 地址池 + 设备组按数量展开；最佳实践可编辑默认值；五厂商 VLAN 网关/DHCP 与未使用端口显式 shutdown；Web 第三配置通道 |
| 工作区（2026-11-24 面板与导入） | 型号面板 `switch/panel.ts`（端口名按厂商生成、未使用口按型号展开、面板外端口拦截）；规划表导入 `import-xlsx.ts` + `rdesign import` / `import-template`（列映射显式指定、合并格向下填充、多地址拆分、合并后二次校验） |
| `3ba6bf6` | 网络结构 / 交换机平面 / ASW 用途进模型（`structure.ts`、`Device.plane`、`Device.aswKind`），Web 表单与 YAML 校验同步（§6.6） |
| `f57704a` | 接线表口径同步：设计文档九处差异、换纸判据改 `needsWidePaper`、CLI 帮助表数纠正 |
| `9ffb7e6` | 左侧菜单改两层（「项目」父级 + 四个视图子级），左侧栏最小宽度按像素给 |
| `00442f6` | 左侧改为项目树：项目增删从顶栏移到左侧，删除按钮悬停浮出 |
| `e4e27d2` | 项目展开态改集合：展开一个不再收起其他；切项目只追加，删项目移出集合 |
| 工作区（2026-11-25 web 测试） | 展开态抽成 `apps/web/src/lib/projectTree.ts` 纯函数 + `apps/web/test/projectTree.test.ts` 9 项；`npm test` 串上 web，文档一致性同时校验 web 接线（§10） |
| 工作区（2026-11-25 用例清单） | `docs/测试用例.md` 由 `npm run test:cases` 从测试源码生成，`docs-consistency` 校验与源码一致；需求表补 REQ-077~080（左侧菜单两层 / 项目树 / 展开态集合 / web 测试与用例清单），89 条 |
| 工作区（2026-11-25 U 位冲突） | 新增 `core/src/rack-slot.ts`（冲突枚举 / 找空位 / 无机柜设备点名）；U 位重叠由 warn 改判 **error** 且改为枚举全部配对；上架图表单录入侧拦截（新增设备自动找空位、改 U 位冲突不落库、换柜与换高型号自动避让并说明、删机柜转未分配）；视图标红框 + 冲突横幅 + 未分配区，有冲突时禁用 Excel 导出；新建项目带默认 Region/AZ；需求表补 REQ-081~082 |
| `8c44ee9` | 项目台账直接派生交换机意图（`switch/derive.ts` + `rdesign derive`），派生同时抓出示例项目三处数据缺陷（§6.10） |
| 工作区（2026-11-24 画布与项目操作） | 画布点中连线就地改端口（候选取自型号面板、面板外端口红字提示不阻断、可删链路）；顶栏删除项目（二次确认 + 报清删除条数）；`resolvePanel` 的厂商参数放宽为字符串，未知厂商报「命名未建立」而不是类型层崩掉 |
| 工作区（2026-11-24 LLD Word 版） | `renderers/lld-docx.ts`（子路径 `@rdesign/core/lld-docx`）：说明 + 八张数据表，按估算宽度自动 A3 横向（`needsWidePaper`，不再按列数判），表头跨页重复，缺值底色；说明页文字抽成 `buildNotesBlocks` 供 xlsx/docx 共用；`rdesign lld -o X.docx` 或 `--docx` |
| `400a2be` / `db9cc52` | 接线表口径三次收敛后定稿：**撤掉 VLAN 列**（VLAN 写在平面表头，一条 bond 承载两三个）→ 中途试过「所属平面」列也撤掉（trunk 跨平面透传，标任一平面都错）→ 只留施工四件事：连线关系 / 线缆类型 / 长度 / 两端标签。新增线缆目录 `cables.ts`（介质→可采购全称、规格长度向上取档、速率与距离上限）、`Link.lengthM` 实测长度与「规格长度」两段口径、辅材汇总 `buildCableBom` 独立成表并与接线表根数对账；Web 链路编辑补长度与介质候选，CSV/MD/Excel 导出同步改为两张接线表 + 辅材汇总（§5.4、§5.5、§6.3、§6.9） |
| 工作区（2026-11-25 v2 环境检查） | 新增 v2 域：bash 采集脚本 `scripts/collect/collect-env.sh`（只读、命令缺失降级、不依赖 jq/python）+ `core/src/env/`（契约解析 / 15 条规则 / Markdown 报告 / 台账取数）+ `rdesign envcheck`；契约约定「字段缺失 = 未采集，不等于通过」，结论顺序 blocked > incomplete > warning > ok；采集侧 `to_gib` 防 `set -u` 算术退出、`df` 严格列数 + 契约侧挂载点形状校验双重防串位、空数组用 `${arr[@]+...}` 兼容 bash 4.2；测试 39 项（§6.11） |
| 工作区（2026-11-25 配置平面装配） | 段落从「生成器写死顺序、全量输出、不适用就注释占位」改为**按平面装配**：新增 `switch/config-planes.ts`（11 个平面的目录 + `composePlanes` 组合 + 依赖闭包）与 `CfgWriter.composition / defer / endPlanes`；意图新增 `roles`（角色复用取 VLAN 并集，唯一实现 `best-practice.vlansForRoles`，额外角色用 `defaultPlaneOfRole` 定位自己的平面）与 `planes`（显式指定，写错名判 error）；文件头「覆盖 / 不含」改延后求值并按实际输出生成，「不含」区分「装配裁掉」与「本机无内容」两类缺席；h3c/zte 不再输出 SNMPv3 空壳段、也不再要求 SNMP 口令，未规划路由时不再要求 `loopback.ip`；测试新增 `config-planes.test.ts` 20 项（含读五个生成器源码比对段标题的制度性兜底）+ `switch-defaults.test.ts` 2 项（§6.12） |
| 工作区（2026-11-25 机房层级） | Web 按 **Region → AZ → 机房 → 机柜 → 设备** 重组上架图表单：机房升为独立一层（`Project.datacenters` 目录 + `core/src/site.ts` 的分组 / 改名 / 删除纯函数），机柜卡不再逐个填机房名，改为挂在机房组下、只留房间号；机房改名一次同步该组全部机柜，机柜换 AZ 时原机房不属于新 AZ 则清空并说明；上架图视图按「AZ → 机房」分组，空机房 / 未分配机房 / 未知 AZ 三组兜底（任一被丢掉都是「界面上少一块」且无报错）；YAML 校验新增机房目录重名与引用不存在的 AZ（error）、机柜机房不在目录与机柜未填机房（warn）；新增 `site.test.ts` 12 项（§5.1、§5.2、§9.1） |
| 工作区（2026-11-25 表单视觉分层） | 表单容器收敛成三级视觉语言（`.form-section` 不画框 + 标题竖条 / `.form-card` 白底 + 左 2px 类型色条 / `.form-sub` 只缩进加虚线），右栏与内容区底色改 `#F2F7FE` 让白卡浮出，字段输入框改中性浅灰；分区、设备卡、链路卡三处可折叠（设备名称移到卡头，收起仍可改名与删除）；新增 `apps/web/test/form-card.test.ts` 5 项做制度性兜底（修饰类定义与使用一致、层级类互斥、拦手拼边框卡片，§9.1.1） |
| 工作区（2026-11-25 上架图拖动） | 上架图设备块支持直接拖动落位：柜内换 U、跨柜换位、从「没有机柜」区拖进柜；落位判定新增 `core/src/rack-slot.ts` 的 `resolveDrop`（被占拒绝并点名、越界夹回柜内，与表单/YAML 同一套判定），新增 `hostnameEncodesSlot` 提示「名字里还写着旧机柜/U 位」但不自动改名；拖动浮标 + 蓝/红虚线落点框 + Esc 取消；机柜表单房间号并入机柜名同一行（不再单独占行）；`rack-slot.test.ts` +6、`hostname.test.ts` +4（§6.2、§9.1、§9.2） |
| 工作区（2026-11-25 上架图 AZ 层） | 上架图表单改成显式三层：**AZ 节点（标题即 AZ 编号，+机房 / 删除）→ 机房节点（+机柜 / 删除）→ 机柜行**，AZ 不再只是机房卡右上角的小字，机柜行的 AZ 下拉取消（只剩「未分配机房」的「指定机房」与「未知 AZ」的「AZ」两个修复入口）；机柜行字段改为 **房间号 / 机柜名 / U 数**；新增 `core/src/site.ts` 的 `rackTree`（AZ → 机房 → 机柜，空 AZ 也成节点）与 `removeAz`（删 AZ 不删机柜与设备，两个页签共用）；`datacenterGroups` 的未知 AZ 组改为按机柜自带机房名分组（不再一律并进「未分配机房」）；机房与 AZ 节点加 9px 层级短签；`site.test.ts` +5（§5.1、§9.1） |
| 工作区（2026-11-25 房间号与上联归属） | ① **房间号提到机房级**：`Datacenter.room` 新增，机柜行只剩「机柜名 / U 数」，上架图分组标题显示房间号而机柜卡不再重复；取值唯一入口 `site.ts` 的 `roomOf()`（机房级优先、未归属机房回落到遗留 `Rack.room`），写入口 `setDatacenterRoom()`；LLD 两张设备表的房间号列改走它；校验对「两处不一致」「N 个柜带逐柜房间号」各报 warn。② **AZ / 机房节点改白卡**：`.form-card--nested` / `--leaf`，与设备卡同族（白底 + 左色条），去阴影、色条更淡、层层缩进，替代原先「裸行 + 左虚线」的割裂观感。③ **新增上联归属**：`Device.uplinks` 多对多（服务器属于哪几台交换机），设备侧端口按类型推导（带外 `IPMI`、接入 `T1/T2/T3…`，带外不占序号），`addUplink / updateUplink / removeUplink` 同步落成 `lk-up-` 链路并把端口写进连线表；`effectiveLinks()` 作为五处（接线表 / 拓扑 / LLD / 配置生成 / 清单自检）统一读取口径；校验覆盖指向不存在设备、非交换机、重复归属、与手工链路端口不一致。新增 `uplink.test.ts` 20 项（含房间号取值 3 项）（§5.1、§6.3.1、§9.1、§9.2、§12.17、§12.18） |
| 工作区（2026-11-26 接线表以交换机为主体） | **连线表页面与三种导出改为一台交换机一块**，删掉「服务器接线表」：服务器作为「对端设备」出现在交换机块里，防火墙、另一台交换机同样进块；新增 `core/src/renderers/lld.ts` 的 `buildSwitchWiring()`（唯一实现）与 `SWITCH_CENTRIC_COLUMNS` 12 列，块标题带交换机名 / 角色 / 机柜-U位 / 条数；行序按对端机柜 → U 位 → 设备 → 本端端口。Excel 一台交换机一张工作表（表名截断 31 字并去重）、CSV 多一列「交换机」、Markdown 每交换机一节；交换机之间的链路两端各列一次并写明条数，没接线的交换机与悬空链路都在页面点名。LLD 仍按甲方模板保留两张接线表、列名快照不动。新增 `switch-wiring.test.ts` 11 项，改 `golden.test.ts` 两条导出断言（§6.3、§6.3.2、§9.2、§12.19、§12.20） |
| 工作区（2026-11-26 机柜 U 数封顶 60U） | 上架图逐 U 渲染，`Rack.units` 无上限时输一个大数会生成几十万个节点把页面卡死。新增 `core/src/limits.ts` 收口全部规划数值上限（`MAX_RACK_UNITS=60`、VLAN 1-4094、长度 10000m、批量 256）与 `isValidRackUnits / clampRackUnits / rackUnitsOf`；`validateProject` 报「总 U 数非法」与「超过物理上限」两类 error，表单 U 数改严格 1-60 整数并硬拒超范围输入；Web 上架图 / SVG / Excel / `placeDevice` / `resolveDrop` 统一按夹取后的有效 U 数画，越界设备点名「未绘制」且禁用 Excel 导出，卡头保留原始 U 数；链路长度 / VLAN / 批量数量录入侧同步硬约束，`switch/batch.ts` 的 256 改为引用同一常量；`layout.ts` 与上架图 Excel 的 `Math.max(...arr)` 改 `reduce` 防清单过大时栈溢出。新增 `limits.test.ts` 24 项（常量 / 夹取 / 校验 / 脏数据渲染兜底 / 同类防护回归），core 31 文件 525 条（§5.1、§6.2、§9.1、§12.21） |
| 工作区（2026-11-26 连线表右侧表单按交换机分组） | 连线表页签的右侧编辑面板从「按链路平铺」改为「每台交换机一个一级菜单」：新增 `core/src/renderers/lld.ts` 的 `buildSwitchWiringRows(project, switchId)`，与 `buildSwitchWiring` 共用行序与方向判定，本端端口 / 对端设备 / 对端端口三列逐格同源；派生上联只读（带 `derived` 标记，入口指向设备卡「上联交换机」，避免改了被下次派生覆盖），手工链路行内可改本端端口 / 对端 / 介质 / 长度 / VLAN / 说明并删。RJ 2026-11-26 再定：不做「下拉选一台」的单选，**所有交换机都作为可折叠一级菜单列出**（菜单名即交换机名，角色/机柜/U位/条数放展开后首行 meta），每台各自可折叠、各自可添加，与中间表每台一节的展示完全对齐。选这条而不做「中间表行内编辑」：中间表是交付视图，要打印、要 `overflow-x-auto`、要对齐 LLD 列，把 input 塞进单元格会破坏列宽与排版。`switch-wiring.test.ts` +6 项（表单与表逐格同源、方向判定、两端各一次、派生标记、非交换机无行、悬空链路），core 31 文件 531 条（§6.3.2、§9.1、§9.2、§12.22） |
| 工作区（2026-11-26 VLAN 限制 1-4094 与一级菜单字号） | ① **VLAN 一律 1-4094 且生成侧过滤**：`validateProject` 补对设备声明 `vlans` 的逐项校验（此前只校验链路与网段，设备 vlans 漏了——这是 RJ 实测「负数进配置」的缺口）；配置生成三层兜底：链路配置 `vendors/huawei.ts` 的 `vlanSet` 与 access VLAN、设备级默认配置 `switch/generators` 五家（huawei / h3c / maipu / ruijie / zte）的 vlan 列表、`switch/plan.ts` 的 `allowVlans` 与 `pvid`，全部 `isValidVlanId` 过滤，绝不出「vlan -1」；批量规划 `SwitchBatchPanel` 的 VLAN ID 输入框补范围校验（输 -1 拦下并说原因）。② **一级菜单字号**：连线表右侧交换机一级菜单标题从 11px 加大到 14px（`text-sm`），`Section` 加可选 `titleClassName`（缺省仍 11px，不影响其他分区）。`limits.test.ts` +1、`golden.test.ts` +1、`planes.test.ts` +1，core 31 文件 534 条（§6.2、§6.3.2、§12.23） |
| 工作区（2026-11-26 边界与越界系统排查） | 继 VLAN 1-4094 后系统排查所有用户可填数值字段，扫出三处三层防线缺失并补齐。① **OSPF 互联 VLAN**（`routing.ospf.interlinkVlan`）此前三层全缺：批量面板输入框不校验、intent 校验只判类型不判范围、五厂商生成器原样输出，填 99999 会一路拼出「interface Vlanif99999」非法命令——`SwitchBatchPanel` 补录入校验、`intent-yaml.ts` 补范围 error、`batch.ts` 的 `validatePlanShape` 补 error、`switch/generators` 五家改用 `isValidVlanId` 判定（越界走未提供分支）。② **VLAN-IF 网关 MTU**（`vlans[].mtu`）三层全缺：`limits.ts` 新增 `MIN_MTU=1500` / `MAX_MTU=65535` / `isValidMtu`、`intent-yaml.ts` 补 error、`switch/gateway.ts` 的 `planGateways` 兜底过滤非法 mtu（一处覆盖五厂商）、`SwitchBatchPanel` 补录入校验。③ **拓扑拖拽坐标**（`Device.pos`）三层全缺：`validateProject` 报非有限数 error、`layout.ts` 渲染兜底把非法 pos 退回自动布局。`planes.test.ts` +2、`limits.test.ts` +1，core 31 文件 537 条（§6.2、§12.24） |
| 工作区（2026-11-27 型号半封闭枚举） | 厂商/型号从「输入即用」改为**半封闭枚举**：`catalog.ts` 定为唯一真源，新增 `isVendorListed` / `isModelListed` / `unlistedDevices` / `unlistedNoteOf`（大小写与空白归一），`DeviceVendorOption` 加 `aliases`（联想开天→联想 / 华三→新华三 / UNIS→紫光恒越）。目录补齐信创三家——中科曙光 X740-H30 / X785-G30、紫光恒越 5 款服务器 + 1 款交换机、融智通 3 款交换机 + 1 款路由器，并修「联想开天 KR744h G3-s」规格永远查不到的缺陷（别名归一不上）。Excel 模板隐藏页 `_枚举` 由 catalog 生成，类型/厂商/角色/型号四列警告式下拉，型号用 `INDIRECT` 按同行厂商级联；导入对目录外型号 warn 点名；LLD 服务器表 / 网络设备表末列写「型号未收录」；Web 未收录时卡片琥珀色警示 + 一个「申报未收录型号」项。目录外厂商/型号只 warn 不 error——采购新型号是常态，硬拒会让整张导入表作废。`catalog.test.ts` +7、`import-workbook.test.ts` +8、`lld.test.ts` +2（§12.9、设计 §6.10、`docs/枚举与默认值清单.md` §0） |
| 工作区（2026-11-27 端口使用与余量表） | 新增 `core/src/renderers/port-usage.ts`（`buildPortUsage` / `renderPortUsageXlsx`）：按交换机列出每个物理端口的状态——已用（对端设备 / 端口 / VLAN / 介质）、未用（面板剩余，按意图反映是否 shutdown）、未核对（型号面板未收录，只给一行，不编端口名）。已用 = 真实链路（`effectiveLinks`）+ 意图逻辑占用（M-LAG peer-link / 心跳 / 聚合 / 三层互联），只算真实链路会得出「接了 M-LAG 却说口是空的」。CLI `rdesign ports <yaml> [-o 端口表.xlsx]`；Web 入口当日即撤（RJ 2026-11-27 判该表偏鸡肋，见 §12.25），只留 CLI。独立成表而不并进 LLD：LLD 接线表按甲方模板定死两张，端口余量是上线前自检、交付时机也不同。`port-usage.test.ts` 6 项（§6.5、§12.25） |
| 工作区（2026-11-27 新建项目默认层级） | 新建项目预置 `Region0` → `AZ0`（id `region-0` / `az-0`）：原先叫「默认 Region」/「默认 AZ」，中文占位名进不了 LLD 的 `<Region>-AZ<序号>` 命名规范，导出前必须逐个改。默认层级收口到 `core/src/site.ts` 的 `defaultSite()` 与 `DEFAULT_REGION_ID` / `DEFAULT_AZ_ID`，Web 的新建与旧数据迁移共用一份，避免两处 id 漂移；迁移时「已有 Region 但缺 AZ」只把 AZ 挂到第一个 Region，不额外造 `Region0`。只补层级，不补机房与机柜（房间号与 U 数是项目事实）。`site.test.ts` +4（含「默认值自己要通过校验」「两次调用不共享引用」） |
| 工作区（2026-11-27 创建项目入口上移） | 左侧「创建项目」按钮从项目列表底部移到列表**滚动区之外**的上方：项目多时不用滚到底部找入口，滚动长列表时按钮也固定停在原位。放滚动区里会被一起滚走，等于换个位置继续隐蔽。样式仍用原虚线按钮，不改视觉语言。`apps/web/src/pages/Home.tsx`，无新增单测（CDP 实测按钮 rect 与点击）（§7.2、§9.2） |

---

## 12. 当前限制与注意事项

1. **数据存储在本地**：localStorage 容量有限，且清除浏览器数据会丢失项目。后续需接入服务端持久化。
2. **无多用户与权限**：当前为单用户离线工具，无认证与协作能力。
3. **配置模板覆盖不均**：链路/端口配置（`vendors/`）仍仅华为 VRP；交换机默认标准配置（`switch/`）已支持华为/H3C/迈普/锐捷/中兴五家，
   CLI 与 Web 的单台意图、批量规划通道走同一条 core 代码路径。
4. **链路端口仍需人工指定（候选已给出）**：拓扑拖拽创建的链路端口为空，这是诚实的缺口——画布上填不出
   `10GE1/0/49` 这种真实端口名，系统不替人猜。现在点中连线即可就地补，候选是该设备型号面板的全部端口，
   写错时红字提示但不阻断；未填时连线表显示 `<待补充>`。
   配置生成所需的“未使用物理端口全集”已不需要手列：`switch/panel.ts` 按型号展开（§6.8）。
5. **VLAN 编辑入口已简化**：设备表单中移除了 VLAN 输入行，如需配置 VLAN 可通过 YAML 或批量规划通道编辑。
6. **交换机配置只到"设备级配置"**：已覆盖管理平面/AAA/SSH/SNMP/VLAN/二层防护/M-LAG/端口/路由（OSPF + iBGP + eBGP）、
   VLAN 网关（VRRP 或中兴 anycast）与 DHCP relay；**仍未生成 NQA/BFD、IPv6 路由**。
   VLAN 集合按最佳实践归属推导，VLAN ID 与地址仍需按本项目 IP 规划核对；逐台上下联已可由 `rdesign derive`
   从台账+网段派生（§6.10），但 loopback、M-LAG 对本机实地址、OSPF 互联地址仍要人按规划补。
7. **敏感值自查与参考核对只读、不做判定**：扫描只报“有/没有”与位置，不做替换（v2 起口令不脱敏）；
   参考核对只报差异，不判断“该改配置还是该改规则”——后者需要人按项目规划裁量。
8. **规划角色到配置角色的映射只有插槽、没有表**：`switch-role-map` 已提供映射机制（YAML 表 + 冲突/缺项判定），
   但**表是空的**——`VASW` / `StorSASW` / `MASW` 等对应哪套 `role + plane + aswKind` 需按项目确认。
   表填之前这些角色一律报 `not-a-config-role`，生成配置仍需在意图文件里单独描述设备位置。
   之所以不预填，是因为按角色名猜平面会直接配错 VLAN 集合（三网分离下管理网 ASW 只有 89/91）。
9. **型号库需随项目维护，但目录是取值边界**（2026-11-27 定）：`catalog.ts` 是厂商与型号的**唯一真源**，
   本文档只描述它。目录外的型号不再「直接输入即可」，改为**显式申报**：表单里输入不匹配时会出现
   一条带警示的「申报未收录型号」，选中后值照常写入，但卡片显示琥珀色警示、导入 warn 点名、
   LLD 备注列写「型号未收录」。理由见 `docs/枚举与默认值清单.md` §0——
   采购新型号是常态所以不硬拒，但「参考库里有」不等于「这个项目用了」，不标出来就会变成交付事实。
10. **规划表导入只在 CLI，原始文件不进仓库**：`rdesign import` 已能把网段表与设备台账读进模型（列映射显式指定，见 §6.5），
    Web 端仍只有 YAML 导入，没有 xlsx 导入界面与导入预览。
    `客户甲 IP 规划表 v5` 内含明文口令与 token，未进仓库；
    按 `docs/规划数据与口令处理-v2.md`，口令**不做脱敏**（原样进意图、明文进配置），
    唯一红线是原始规划文件与真实配置原文不进 git（历史不可删）。
11. **LLD 只在 CLI，Web 视图未接**：`rdesign lld` 已能产出十张表的交付文档（§6.9，xlsx 与 docx 两种格式），
    但 Web 没有对应的 LLD 视图。docx 版不含设备上架规划图（U 位矩阵在 Word 里对不齐一柜一列），
    上架图仍看同名 xlsx——这一条写在 Word 说明页里，不是悄悄少给一张表。Word 版深化已按
    RJ 2026-11-25 的裁定暂缓（优先级最低，§13 v3）。
    第 2 步给 `Device` 补的 SN / CPU / 内存 / 磁盘 / BMC / 多平面 IP、机房目录的房间号、`Project.networks` 网段，
    现在都能在右侧表单里录（§9.1），不再只能改 YAML。LLD 的模型类缺口已清零。
    `networks` 仍只完成模型、YAML 校验与表单录入，**尚未被 LLD 或交换机配置生成器消费**，REQ-062 因此为部分交付。
    意图来源已改善：`rdesign derive` 能从台账 + 网段派生逐台意图（§6.10），
    但**地址类字段（loopback、M-LAG 对的本机实地址、OSPF 互联地址）仍需人工补**——
    这三项在真实规划里是人工排好的固定值，自动分配必然与原表错位。
12. **设计文档已补齐，需求状态需人工维护**：`docs/软件设计文档.md` 记录架构取舍与「为什么这么设计」；
    但需求状态不随代码自动更新——改完功能要顺手在 `docs/需求跟踪表.xlsx` 里改状态，否则表会失真。
    文档一致性测试会检查路径和命令真实存在，并实际执行 README 的示例校验命令；`packages/core/dist/`
    已由 `.gitignore` 的 `dist/` 规则覆盖，不再属于待处理项。
13. **v2 环境检查只覆盖 Linux 主机基线**：15 条规则面向通用 Linux 交付实践（主机名、CPU/内存记录、
    大页、根分区、网卡数量/连通/聚合、时间同步、安全基线记录），**不含** Windows、交换机与防火墙的采集，
    也没有 Excel 版报告与检查项模板自定义。阈值可覆盖但未按客户分档——不同客户的基线要求相反
    （SELinux 有的要求 enforcing、有的要求关闭），所以安全项只记录不判定，结论仍需人工按客户基线核对。
14. **平面装配只管「段的有无」，不管「段内内容」**：`planes` 能裁掉整段，但段里写什么仍由生成器与意图决定；
    同一平面在五家的相对位置由生成器调用顺序决定，与目录顺序不完全一致（华为的「未使用端口」排在
    「路由平面」之前）。`roles` 也一样——它只改 VLAN 集合与头部标注，不改端口/路由的规划判据。
    另外 `roles` / `planes` 目前**只能写在意图文件里**：`Device` 模型没有对应字段，Web 表单也没有入口
    （§6.12.10）。所以「一台设备复用两个角色」在批量规划通道里仍要按两台分别写意图再人工合并，
    或者在意图里手写 `roles`。
15. **配置生成的地址侧仍是人工的**：`loopback`、M-LAG 对里各台的 VLAN-IF 实地址、OSPF 互联地址
    三项没有模型承载字段，`derive` 只能从 `Project.networks` 取到网关那一路（§6.10、§6.12.10）。
    这三项按池顺序自动分配会与甲方原表错位（错位的 loopback 会改 BGP router-id 与 iBGP 邻居），
    因此宁可报缺。**代价是「IP 规划 + 角色 + 连线 → 完整配置」这条链目前跑不通全自动**。
16. **改机柜/U 位不改主机名**：上架图拖动与表单改 U 位都只改 `rack` / `u`，服务器名里那段
    `<机柜>-<U位>` 不会跟着变（拖动后界面只提示「需按规范改名」，判定 `hostnameEncodesSlot`）。
    不自动改名是刻意的：机柜/机房/站点段怎么缩写、序号怎么排是项目口径，字符串替换会把名字改坏。
    LLD 主机名列与设备实际位置因此可能出现不一致，交付前需自己核一遍——这条是当前唯一的静默风险点。
17. **房间号已改为机房级（2026-11-25 交付），代价是「一个机房只能有一个房间号」**：
    取值走 `site.ts` 的 `roomOf()`——机房 `Datacenter.room` 优先，机柜没有归属机房时才回落到
    遗留的 `Rack.room`。若某个项目确实存在「同一机房、不同机柜在不同房间」的口径，
    现在表达不了，只能把它们拆成两个机房（名字不同、AZ 相同）。真要支持「机房下分房间」，
    得再加一层 `Room` 并让机柜挂房间——那会动模型、表单、导入与 LLD 四处，目前没做。
    老 YAML 的逐柜 `Rack.room` 不会丢，但只要机房填了房间号就不再生效，校验会点名提示。
18. **上联归属只推导「设备侧端口」，交换机侧与介质仍是人工的**（§6.3.1）：交换机口要按面板与规划排，
    介质与长度要按现场测，三者都猜不得。所以归属落成链路后，接线表里这些格子仍是空的（`<待补充>` /
    未归类介质）。**代价：归属只解决「连了哪几根线、服务器这头叫什么口」，不解决「交换机那头接哪个口」**。
    另外交换机之间不能用归属表达（M-LAG / 堆叠 / 交叉上联），填了会告警，仍须走链路页签。
19. **页面/导出的接线表与 LLD 的接线表口径不同，是有意的**（2026-11-26，§6.3.2）：
    前者以交换机为单位分块（一台交换机一张表，服务器在对端列），后者仍按甲方模板分
    「服务器接线表 / 交换机接线表」两张、列名钉成快照不动。行内取值同源，但分组与筛选不同——
    拿页面上的行去和 LLD 逐行对号会多出「交换机之间链路各列一次」的那些行。
    若某个项目要求 LLD 也按交换机分表，需要另外改 `buildLldTables` 与列名快照，属交付格式变更。
20. **按交换机分块后，两端都不是交换机的链路不在页面出现**：这类链路（如两台服务器直连）
    辅材汇总仍会算它，但接线表里没有对应行；页面在「块为空」时提示「现有链路两端都不是交换机」。
    目前没有为它单独设展示位，因为交付里不存在这种接法；真出现时要在 YAML 里核对接线关系。
21. **机柜最多 60U，且脏数据只夹显示、不改数据**（2026-11-26，§6.2）：真实机柜物理上限 60U，
    模型不再接受更大的 U 数。老 localStorage / 手写 YAML 里若还留着 `units: 999999`，
    上架图按 60U 显示、越界设备不画并在页面与图上点名「未绘制」，但**数据本身不改写**——
    校验会报 error、Excel 导出禁用，必须回「表单」把 U 数改回来。代价：修正之前看不到越界设备的
    真实位置；自动把它们塞进 60U 里会编出一份看起来正常、实际错位的规划，比不画更坏。
    设备 U 位 / 高度同样受 60U 约束；机柜数量（不是 U 数）没有上限，由导入清单规模决定。
22. **连线表右侧表单与中间表同向，但不做行内编辑**（2026-11-26，§6.3.2）：右侧按交换机分组，
    每台交换机一个可折叠一级菜单（RJ 2026-11-26 定：不要「下拉选一台」，所有交换机都列出来），
    按布线序列出该交换机连线，本端 / 对端端口与中间表逐格同源；派生上联只读并指向设备卡。
    没有做「中间表行内直接编辑」——那是交付视图，要打印、要 `overflow-x-auto` 横向滚动、要对齐 LLD 列，
    把输入框塞进单元格会破坏列宽与排版。代价是同一条线在中间表里要切到它所在的交换机块才看得到全貌，
    编辑侧也在对应交换机的一级菜单里（两处共用同一分组，逐块即可对齐）。
23. **VLAN 一律 1-4094，生成侧也要过滤**（2026-11-26，§6.2 / §6.3.2）：`core/src/limits.ts` 的
    `MIN_VLAN_ID / MAX_VLAN_ID` 是唯一上限。录入侧（链路 / 网段 / 批量规划 VLAN ID）超范围不写回，
    `validateProject` 对链路、网段、**设备声明的 vlans** 报 error；配置生成（链路配置 `vendors/huawei.ts`、
    设备级默认配置 `switch/generators/*.ts`、`switch/plan.ts` 的 allowVlans / pvid）对脏数据过滤非法值，
    绝不出「vlan -1」这种非法命令。代价：脏数据里的非法 VLAN 会被静默过滤掉（不生成对应命令），
    需要靠 `validateProject` 点名回去修，而不是让命令刷进设备报错。

24. **边界与越界补两层：OSPF 互联 VLAN、网关 MTU、拓扑拖拽坐标**（2026-11-26，§6.2）：
    继 VLAN 1-4094 之后系统排查所有用户可填数值字段，扫出三处三层防线缺失并补齐——
    ① `routing.ospf.interlinkVlan`（OSPF 互联 VLAN）此前三层全缺：批量面板输入框不校验、intent 校验只判
    类型不判范围、五厂商生成器原样输出，填 99999 会一路拼出「interface Vlanif99999」非法命令（与 VLAN 限制同类）；
    ② `vlans[].mtu`（VLAN-IF 网关 MTU）三层全缺：`limits.ts` 此前无 MTU 常量、填 0/负数/999999 会原样进「mtu N」
    命令；新增 `MIN_MTU=1500` / `MAX_MTU=65535`（下限取以太网标准、上限取 IP 头 16 位物理上限，中间巨帧
    9000/9216/12288 都合法）；③ `Device.pos`（拓扑拖拽坐标）三层全缺：手写 YAML 塞 NaN/Infinity 会让拓扑画布
    出现 translate(NaN,NaN) 整张异常图，渲染兜底把非法 pos 退回自动布局、`validateProject` 报 error 点名。
    其余低优先缺口（`trunkId` / `mlagId` / `domainId` / `bgp.as` / `vtyRange` 等设备内部编号无范围）本轮未动：
    只产出非法命令不会拖死页面，按需后续评估。

25. **端口余量表依赖型号面板，面板未收录就只报「未核对」**（2026-11-27，§6.5）：未用口 = 型号面板端口全集 − 已用口，面板查不到（`resolvePanel` 失败：迈普 / 锐捷 / 中兴整家，以及华为、H3C 的插卡机框）时**不猜端口名**，只给一行「面板未收录，未核对」。已用口有两个来源：真实链路（`effectiveLinks`）与意图逻辑占用（M-LAG peer-link / 心跳 / 聚合 / 三层互联）；后者不算的话，上了 M-LAG 的交换机会显示一整套空口。代价：意图是规划态，设备上实际配置没落地时这张表会偏乐观，交付前仍需按现场核一遍。按端口速率推算光模块与板卡的 BOM 仍搁置（REQ-103）。**Web 入口已于 2026-11-27 撤掉**（RJ 判该表偏鸡肋），只留 CLI（§6.5）。

26. **Excel 模板的型号级联下拉只在 XML 层验证过**（2026-11-27，§12.9）：型号列用 `INDIRECT("R_M_S"&MATCH($I2,R_VENDOR_S,0))` 按同行厂商级联（行号必须相对，写成绝对行号会让整列都去读第 2 行厂商）。已验证的是文件结构：每列一条 `dataValidation` 且无重叠区、`_枚举` 页 `state=hidden`、30 条命名区域齐全。**没有在真实 Excel / WPS 里打开点过下拉**——开发机既没装 Excel 也没装 WPS（2026-11-27 实测无 `excel.exe` / `wps.exe` 关联），只能在 XML 层核对。若某版本不认指向隐藏页命名区域的 `INDIRECT`，表现是下拉为空但仍可手输（验证样式为警告，不阻断录入），模板不会因此作废。首次实际下发模板时确认一次；真不可用的退路是把型号列改成单列长列表（丢掉按厂商过滤，但至少不是空的）。

---

## 13. 后续路线图

### v1 网络域（当前）

- [x] core 四渲染器
- [x] Web 四视图
- [x] CLI
- [x] 多项目管理
- [x] 可拖拽三栏布局
- [x] 拓扑拖拽连线与多连线展开

### v1 后续

- [x] `Project.networks` 网段模型与 YAML 校验（plane / VLAN / CIDR / 网关 / 终结设备）
- [ ] 将 `Project.networks` 接入 LLD 与交换机配置生成器（REQ-062 剩余部分）
- [x] `Device` 台账字段与 `Rack` 机房信息（LLD 模型缺口清零）
- [x] IP / CIDR 与网络平面判定统一为中立模块（`plane.ts` / `ip.ts`）
- [x] `deriveIntents(project)`：从主数据派生配置意图，替代手写意图 + 精确主机名匹配（`rdesign derive`，§6.10）
- [x] Web 表单录入台账字段与网段（设备卡折叠区、机柜机房/房间、项目级网段；§9.1）
- [ ] 服务端草稿持久化（MySQL）
- [ ] 多用户认证与权限
- [ ] Docker Compose 双架构部署
- [x] 项目删除入口（左侧项目行右端的删除图标 + 二次确认；报清设备/链路/机柜/网段条数）
- [x] 连线时直接编辑端口（画布点中链路 → 浮层改两端端口，候选 = 型号面板）
- [ ] 设备内部编号边界限制（REQ-096，未开始）：`trunkId` / `mlagId` / `domainId` / `nodeId` /
      `systemNumber` / `systemPriority` / `peerLinkTrunkId` / `bundleTrunkId` / `bundleMlagId` / `bgp.as` /
      `ssh.vtyRange` 等目前在 `limits.ts` 无范围常量、三层都缺。只产出非法命令、不会拖死页面（不像 U 数 / VLAN
      逐格渲染），优先级低于 REQ-094 / REQ-095 已修字段，按需补三层防线（思路同一：为每个编号定物理范围常量并从
      `limits.ts` 取）。
- ⏸ **BOM 到板卡级暂缓 —— RJ 2026-11-27 定调「可以先搁置，这个后续再细化」（REQ-103）**
  范围：按端口速率算光模块（每条链路两端各一个，DAC / 铜缆不算）、按槽位算板卡与子卡，合成可下单的 BOM。
  搁置原因：`model-specs.ts` 只有端口分组（速率 × 数量），没有槽位与板卡规格，算不准必然多报或漏报一批模块，比不做更坏。前置数据（REQ-100 端口使用与余量表）已就绪，细化时直接消费，不另建模型。

### v2 环境配置检查域

- [x] bash 采集脚本（`scripts/collect/collect-env.sh`，只读、缺命令降级、不依赖 jq/python；§6.11）
- [x] 只检查不修复的合规报告（`core/src/env/` + `rdesign envcheck`，15 条规则、Markdown 报告、阻断时退出码 1）
- [ ] Windows / 网络设备采集
- [ ] 检查项与客户基线分档绑定

### v3 LLD 文档域

- [x] docx 生成（`renderers/lld-docx.ts`；说明 + 八张数据表，宽表自动 A3 横向，不含上架图）
- [ ] 模板自定义（REQ-030）
- ⏸ **Word 版深化暂缓 —— RJ 2026-11-25 裁定：优先级最低**
  暂缓范围：甲方模板可替换、表头版式自定义、上架图入 Word。
  理由：Excel 版已满足日常交付（甲方按列取数，上架图是 U 位对齐矩阵，Word 里无法一柜一列），
  现有 docx 保持可用即可，不再投入。重启前提是出现「必须交 Word、且版式要按甲方模板」的具体项目，
  而不是「有空就补」。

---

## 14. 交接检查清单

接手人可按以下清单快速熟悉项目：

- [ ] 克隆仓库并执行 `npm install`
- [ ] 运行 `npm run dev`，打开 `http://127.0.0.1:5173`；已有本项目实例时直接复用
- [ ] 阅读 `.workbuddy/PROJECT.md` 了解协作入口与四条红线
- [ ] 阅读 `.workbuddy/memory/MEMORY.md` 了解跨会话约定
- [ ] 阅读 `.workbuddy/memory/` 下最近日期的开发日志
- [ ] 创建一个新项目，添加机柜、设备、链路
- [ ] 在拓扑视图中拖拽节点、使用 Shift 创建连线
- [ ] 导出 YAML / SVG / Excel 验证交付物
- [ ] 阅读 `packages/core/src/model.ts` 理解数据模型
- [ ] 阅读 `packages/core/src/yaml.ts` 理解校验规则
- [ ] 阅读 `packages/core/src/vendors/huawei.ts` 理解配置生成规则
- [ ] 阅读 `apps/web/src/pages/Home.tsx` 理解页面布局与项目管理
- [ ] 阅读 `apps/web/src/hooks/useProject.ts` 理解多项目持久化

---

## 15. AI 协作与交接机制

本项目已接入 **WorkBuddy** 协作体系，用于在多个 AI 工具（如 Kimi Code、WorkBuddy）之间共享事实源、协调开发交接。

### 15.1 协作文件结构

```
.workbuddy/
├── PROJECT.md              # 协作入口：项目定位、必读文件顺序、四条红线、工作流约定
└── memory/
    ├── MEMORY.md           # 长期记忆：跨会话约定与决策
    └── YYYY-MM-DD.md       # 每日开发日志：时间、事项、改动文件、验证结果
```

### 15.2 AI 工具协作规则

1. **会话开始必读**：
   - `.workbuddy/PROJECT.md`
   - `.workbuddy/memory/MEMORY.md`
   - `.workbuddy/memory/` 下最近日期的日志
   - `git status` 确认工作区状态

2. **改动之后必做**：
   - 在 `.workbuddy/memory/YYYY-MM-DD.md` 末尾追加日志（时间、事项、改动文件、验证结果）
   - 涉及本交接文档描述的行为变更，需同步更新本文档

3. **版本控制约定**：
   - 不主动 `git commit`，完成一轮改动后询问用户是否需要提交
   - `RDesign-交接文档.md` 为用户自有文档，已在 `Y` 分支纳入跟踪，不并入 `main`；只在设计或行为变化时更新，禁止删除

4. **核心文件互斥**：
   - 与另一个 AI 工具交替工作时，同一时间只由一方改动核心文件（`model.ts`、`yaml.ts`、`renderers/`、`vendors/`）

### 15.3 必读文件顺序

| 顺序 | 文件 | 用途 |
|------|------|------|
| 1 | `README.md` | 仓库结构、命令速查、改代码入口 |
| 2 | `RDesign-交接文档.md` | 权威设计基准：数据模型、校验规则、UI 规范、路线图 |
| 3 | `.workbuddy/PROJECT.md` | 协作入口与四条红线 |
| 4 | `.workbuddy/memory/MEMORY.md` | 跨会话约定与决策 |
| 5 | `.workbuddy/memory/YYYY-MM-DD.md` | 近期开发日志 |

---

## 16. 关键文件速查

| 需求 | 入口文件 |
|------|----------|
| 修改数据模型（设备台账 / 机柜机房 / 网段） | `packages/core/src/model.ts` |
| 修改设备厂商型号目录 | `packages/core/src/catalog.ts` |
| 修改校验规则（含网段与 IP） | `packages/core/src/yaml.ts` |
| 网络平面枚举（模型与配置域共用） | `packages/core/src/plane.ts` |
| IPv4 / CIDR 判定（校验、LLD、交换机规划共用） | `packages/core/src/ip.ts` |
| 修改拓扑布局规则 | `packages/core/src/layout.ts` |
| 修改拓扑图渲染 | `packages/core/src/renderers/topology.ts` |
| 修改上架图渲染 | `packages/core/src/renderers/rack.ts` |
| 修改连线表列与取值（web / 导出 / LLD 三处唯一出处） | `packages/core/src/renderers/lld.ts` 的 `buildWiringTables` |
| 修改连线表导出格式（CSV / Markdown / Excel，只换格式不改列） | `packages/core/src/renderers/links.ts` |
| 交付用 LLD 渲染（十张表、列名快照、条目数自检） | `packages/core/src/renderers/lld.ts` |
| 线缆目录与辅材统计（介质→采购品名、规格长度取档、速率/距离校验） | `packages/core/src/cables.ts` |
| 交付用 LLD 的 Word 版（同源数据，A3 宽表，不含上架图） | `packages/core/src/renderers/lld-docx.ts` |
| xlsx 共享版式（上架图与 LLD 共用） | `packages/core/src/renderers/xlsx-style.ts` |
| 新增厂商配置模板（链路/端口） | `packages/core/src/vendors/` |
| 交换机默认标准配置（五厂商） | `packages/core/src/switch/` |
| 设备角色与型号目录 | `packages/core/src/catalog.ts` |
| 主机名规则（服务器强制全小写） | `packages/core/src/hostname.ts` |
| 型号下拉组件 | `apps/web/src/components/model-picker.tsx` |
| 网络平面与 VLAN 归属（结构 × 角色） | `packages/core/src/switch/best-practice.ts` |
| 敏感值自查（内容 + 敏感列） | `packages/core/src/switch/sanitize.ts` |
| 参考配置 VLAN 归属核对 | `packages/core/src/switch/reference-config.ts` |
| 规划角色 → 配置角色的映射（表在 YAML 里） | `packages/core/src/switch/role-map.ts` |
| 工作簿结构探测（导入前置，只读） | `packages/core/src/switch/inspect-xlsx.ts` |
| 五厂商配置全文快照（改生成器后必读 diff） | `packages/core/test/golden-switch/*.cfg` |
| 交换机命名规范与解析 | `packages/core/src/switch/naming.ts` |
| 端口平面与路由平面（该生成什么） | `packages/core/src/switch/plan.ts` |
| 配置平面目录与装配规则（输出哪几段） | `packages/core/src/switch/config-planes.ts` |
| v2 环境检查规则与阈值 | `packages/core/src/env/rules.ts` |
| v2 采集契约（字段名 / 类型） | `packages/core/src/env/types.ts` |
| v2 采集脚本（跑在客户机上，只读） | `scripts/collect/collect-env.sh` |
| 交换机配置意图的 YAML 校验与模板 | `packages/core/src/switch/intent-yaml.ts` |
| 规划数据与口令处理规则（导入前必读，v2 不脱敏） | `docs/规划数据与口令处理-v2.md` |
| 修改页面整体布局 | `apps/web/src/pages/Home.tsx` |
| 软件设计文档（架构取舍、为什么这么设计） | `docs/软件设计文档.md` |
| 需求跟踪表（历史需求、后续需求、问题纠偏） | `docs/需求跟踪表.xlsx` |
| 测试用例清单（生成物，别手改） | `docs/测试用例.md`（改测试后跑 `npm run test:cases`） |
| 修改多项目逻辑 | `apps/web/src/hooks/useProject.ts` |
| 修改右侧表单 | `apps/web/src/sections/EditorPanel.tsx` |
| 修改拓扑交互 | `apps/web/src/sections/TopologyCanvas.tsx` |
| 修改全局样式 | `apps/web/src/index.css` |

三份文档的分工：本交接文档写「当前状态与怎么操作」，`docs/软件设计文档.md` 写「为什么这么设计」，
需求跟踪表写「要做什么、做到哪一步」。状态以需求跟踪表为准，设计与实现不一致时以设计文档的取舍说明为准。

第四份是生成物：`docs/测试用例.md` 由 `npm run test:cases` 从测试源码抽出每条 `test(...)` 生成，
**不要手改**——`docs-consistency.test.ts` 会比对文件与源码，改了测试没重跑命令，`npm test` 直接失败并
指出首个差异行。它列的是「源码里写了哪些断言」，不是运行时展开后的项数——差额来自写在
`for` 循环里的模板用例（如五厂商各一条），两个口径与最新条数都写在那份文档开头，以它为准。

---

*本文档基于当前代码与提交历史整理，后续重大变更时应同步更新。*

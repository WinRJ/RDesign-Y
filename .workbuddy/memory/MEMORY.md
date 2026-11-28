# RDesign 项目长期记忆

> `.workbuddy/memory/`，随项目走。只记跨会话必须遵守的约定与决策；日常进展写当天日志。
> 2026-11-25 压缩并拆分：MEMORY.md 只留跨域约定，域内细则移到 `topics/`（曾两次整篇超注入上限被截断）。

## 分域细则索引（动对应代码前必须读）

| 文件 | 覆盖范围 | 什么时候读 |
|---|---|---|
| `topics/site-rack.md` | 机房层级、房间号、上架图表单、U 位占用、机柜 U 数上限与渲染兜底、拖动落位、上联归属、表单视觉分层 | 动 `site.ts` / `rack-slot.ts` / `limits.ts` / `uplink.ts` / `EditorPanel.tsx` / `RackView.tsx` |
| `topics/switch-domain.md` | 配置平面装配、VLAN 集合、路由模型、派生、最佳实践默认值、口令与快照 | 动 `core/src/switch/`、`best-practice`、`vendors/` |
| `topics/lld-wiring.md` | LLD 双格式、缺值分类、连线表、线缆与辅材、scan / inspect / 参考核对 | 动 `renderers/lld*`、`links.ts`、`cables.ts`、`sanitize*` |

## 项目身份与仓库

- RDesign — 云平台交付规划系统；根 `C:\Users\62523\RDesign-Y`；分支 `Y`（跟踪 `origin/Y`），远端 `github.com/WinRJ/RDesign-Y`（private）。2026-11-22 接入 WorkBuddy。RJ 是云平台 / IDC 交付运维工程师。
- **提交范围全量**：代码、文档、`.workbuddy/` 记忆与规则、生成物全进 Git。曾把文档排除出 Git，当日已撤销，别再改回去。唯一前置是脱敏红线。
- **不重建 git 历史**：一律增量提交，常规提交不用 `--force`。重建只用于敏感内容已进远端的一次性补救（2026-11-25 做过，旧历史备份在 `../RDesign-备份/`）。
- **推送**：沙箱内 push 被拦就申请绕过沙箱。**命令尾注不可信**，判据是 `git ls-remote origin refs/heads/Y` 与 `git rev-parse Y` 的 sha 一致。若返回 `CONNECT tunnel failed, response 502`（环境注入的 `https_proxy` 端口失效），本机可用代理是 `127.0.0.1:7897`，用 `git -c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897 push origin Y` 单命令指定，不改全局配置（2026-11-26 实测救回一次）。
- 批量操作遇「模型可能在重复操作」类提示时直接继续。

## 架构红线（不可破）

1. `packages/core` 纯 TypeScript，零 DOM / Node 依赖。
2. `packages/cli` 与 `apps/web` 互不依赖，均只消费 core。
3. 业务逻辑只进 core，IO 只留在壳。推论：像素换算属视图层，「能不能放」的判据属 core。
4. 数据诚实：推不出的参数显式占位、禁止编造默认值。**两套形态按消费方分**：配置脚本 `{字段名}`（`{mgmtIp}`，可检索可批量替换）、LLD 表格 `<待补充>`（甲方模板认的写法）。2026-11-27 起配置脚本默认全平面骨架。

## 脱敏红线（commit 前必查）

五类必须清干净，任何文件都不例外（注释、夹具、日志、文档、xlsx 单元格、页面文案、提交信息）：

1. **目标平台品牌（最高优先级）**：不得让人 clone 后反查出是哪朵云。禁止产品名、厂商中文全称与简称、品牌英文全拼、三字母拼音缩写，及其作为设备名前缀 / AAA / SNMPv3 用户名 / 示例值 / 测试口令的**任何变体**（大小写、连字符、驼峰都算）。统一写「Y云」；设备名前缀 `dc-`；示例用户名 `netadmin`。
2. **客户机构标识**：真实客户名，及「某 + 行业 + 层级 + 云」这类看似模糊实则定位的写法（写出行业或行政层级即违规，「某」不构成保护）。统一写 `LLD-A/B/C`。**规则条文本身也不得举违规实例**。
3. **真实规划数据**：主机名里的真实机柜号 / 机房号 / U 位 / 站点码，真实 IP、端口、VLAN 与 AS 取值。规范只写结构 `<角色><序号>-<机柜>-<U位>-<机房>-<站点>`，示例用合成值（`master1-a01-01u-101-xx`）。
4. **客户原始文件名**：含客户名 / 项目名 / 日期的资料名不进正文，改写成「客户甲 IP 规划表 v5」。
5. **参考资料指纹**：版本号、工作表页数、章节编号、客户业务域页名、原表名结构都不写，否则能把代号反查回具体文件。依据只写「按多份真实交付 LLD 归纳」。

允许保留 `LLD-A/B/C`、`客户甲/乙`、`联试环境甲/乙`。**设备厂商与型号不是脱敏对象**：华为 / H3C / 锐捷 / 中兴 / 迈普及其型号、端口规格、五厂商命令都是规划必需数据，必须保留。

自查与已知坑：

- `npm run cli -- scan . --wordlist ../RDesign-词表/customer-words.txt --strict` 只认表格类（xlsx/csv），**不覆盖 `.md` 与源码**；文本类必须另用 grep。「扫过 = 干净」是实测缺口。
- 逐条 grep 必须写 `grep -F -- "$w"`：词表有以连字符开头的短串，不加 `--` 会被当选项，报「命中全部文件」假阳性。
- 锁文件 `integrity` 的 sha512 会随机命中两字母短串，属已知误报，不得改哈希消误报。
- 真实词表在仓库外 `../RDesign-词表/customer-words.txt`，不得提交；报告只报位置、不回显原词。

## 环境

Node v22.22.2 / npm 10.9.7（≥20）；workspaces 依赖已安装。

- **全项目只起一个 dev server，固定 `http://127.0.0.1:5173/`**（RJ 2026-11-24 定，所有工具遵守），指向 `apps/web`，不得另起实例或换端口。权威规则在 `.workbuddy/PROJECT.md`。预览前先探端口：已监听且是本项目 vite 就用；未监听才自启，仍用 5173。曾起 5199 后 5173 缓存被写坏（白屏 "does not provide an export named 'default'"），根因是两个实例共写 `node_modules/.vite`。
- **改过 vite 配置或依赖后，先用非沙箱权限删 `node_modules/.vite/deps` 再启动**：vite 重预构建要删 60+ 临时文件，安全删除守卫按「单轮 >50 文件」拦截，进程退出，页面表现是打不开（诊断词 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`）。
- **改 `docs/需求跟踪表.xlsx` 用 ExcelJS 直写**：MCP 写单元格只进预览缓冲不落盘（回 success 但 `git status` 干净）。脚本要放仓库内跑，否则 `exceljs` 解析不到。改完读回逐列核对，并告知 RJ 重开文件。
- **需求表固定 10 列**：1 编号 / 2 域 / 3 描述 / 4 来源 / 5 时间 / **6 状态** / 7 交付物 / 8 验证 / 9 提交 / 10 备注；「统计与说明」页标签在 1 列、值在 2 列。曾按 11 列写，整行右移覆盖交付物。

## 设备与命名约定

- **服务器主机名必须全小写**：`core/src/hostname.ts`；YAML 写大写判 error 并给出改后写法，表单输入即转小写、失焦再规整。结构 `<角色><序号>-<机柜>-<U位>-<机房>-<站点>`。
- **交换机名不受小写约束**：`<角色>[-<用途>]-<组>.<序号>`（`dc-ASW-1.1`），大小写有含义；名字里的角色与 `device.role` 不一致时告警。
- **`Device.role` 与 `type` 正交**，目录 `core/src/catalog.ts`：交换机 Y云 缩写 CSW/PSW/ISW/ASW/OGSW/OSW/OASW/SSW（`switchConfigured: true`）+ 规划层角色 MASW/VASW/StorSASW/StorCASW/BMASW/PlatformSecASW/TenantSecASW/AI-SW/BR（`false`）；服务器 master/network/nfv/xgw/compute/aicompute/bm/bmgateway/ebs/efs/oss；安全设备按 LLD 功能组件分域。**角色不是封闭枚举**：清单外只告警不阻断（LLD-A 用 `xgw`、LLD-C 用 `network`，项目间叫法有差异）。
- **型号只收真实来源**：三份真实 LLD + 厂商官方规格。高度无出处就留空，宁缺不猜。
- **厂商/型号的取值边界只有一处：`catalog.ts`**（2026-11-27 定，RJ）。`docs/枚举与默认值清单.md` 只是它的说明，不得反过来定义取值。型号取**半封闭**：目录外可「显式申报」，但 Web 警示 / Excel 警告下拉 / 导入 warn / LLD 备注四处留痕；判定入口只有 `isVendorListed` / `isModelListed` / `unlistedDevices` / `unlistedNoteOf`。别名走 `DeviceVendorOption.aliases`（联想开天→联想、华三→新华三、UNIS→紫光恒越），不合并登记主体（中科可控≠中科曙光）。

## 规划数据模型

- `Project.networks`（`NetworkSegment`）是网段规划唯一数据源：plane / vlan / cidr / gateway / usage / terminatedBy。**`terminatedBy` 显式写设备名，不按角色猜**——VLAN 908 在两份真实规划里说法不一致，猜就会把网关配到错设备。
- `Device` 补 `sn` / `hardware` / `bmc` / `ips` / `uplinks`；`Rack` 补 `datacenter` / `room`（`room` 仅迁移兜底）；`Datacenter` 有 `room`。
- 平面枚举在 `plane.ts`，IPv4/CIDR 判定在 `ip.ts`（`parseIpCidr`，避免与 switch/plan 的 `parseCidr` 撞名）。校验、LLD、交换机规划共用，**禁止再写第二套 `ipToInt`**。
- `LLD_MODEL_GAPS` 现为空；`networks.test.ts` 断言示例项目 model 类缺口为 0，防止把新列写死 `TODO` 再塞进缺口清单蒙混。
- **规划数值上限唯一来源 `core/src/limits.ts`**（2026-11-26）：机柜 U 数 1-`MAX_RACK_UNITS`(60)、VLAN 1-4094、链路长度 ≤10000m、批量数量 1-256、网关 MTU `MIN_MTU`(1500)-`MAX_MTU`(65535)。上架图逐 U 渲染，U 数无上限会把页面卡死；`placeDevice` 还会从 U1 扫到柜顶。三层防线：录入侧硬拒（HTML `min/max` 只管 spinner，手输仍进 onChange）、`validateProject` 报 error、渲染器/`rack-slot.ts` 用 `clampRackUnits` 兜底。**clamp 只夹显示与扫描，绝不写回 `Project`**——越界数据由页面点名、卡头保留原值、禁用 Excel 导出，静默改成 60 等于抹掉「填错了」。细则见 `topics/site-rack.md`。
- 已修边界（REQ-094 / REQ-095）：链路 / 网段 / 设备声明 `Device.vlans` / OSPF 互联 VLAN 一律 1-4094、网关 MTU 1500-65535、链路长度 1-10000m、批量 1-256、拓扑坐标 `Device.pos` 须有限数。生成侧一律过滤非法值、越界走「未提供」分支，绝不出非法命令。
- **已修边界（REQ-096，2026-11-27）**：设备内部编号补齐三层防线，`limits.ts` 新增 11 组常量——trunkId / mlagId / domainId / nodeId / systemNumber / mlagPriority / systemPriority / peerLinkTrunkId（1-65535）、bgp.as（1-4294967295 含 4 字节 ASN）、ospf.processId（1-65535）、vrrpVrid（1-255）/ vrrpPriority（1-254，RFC 3768/5798）、macAgingSeconds（1-65535）、ssh.vtyRange（0-15）。录入侧 `parseSwitchIntent` / `validatePlanShape` 报 error，生成侧 `planBundles` / `planOspf` / `planBgp` / `planGateways` / `withBestPracticeDefaults` 归一非法值。**两个易踩点**：① 范围取协议物理上限而非文档建议值（原备注举例 trunkId 1-4094，实取 1-65535），宁宽勿紧；② `null` / `undefined` 视为「未提供」不算越界——意图模板 `domainId:` 留空解析成 null，不放宽会误报（踩过一次）。畸形输入先 `Array.isArray` 守卫再 `.entries()`，防 fuzz 用例抛异常。
- 仍未做：`deriveIntents(project)`（意图仍手写 + 精确主机名匹配）；`networks` 未被 LLD 与配置生成器消费。

## v2 环境配置检查域

- **采集在 bash、判定在 core**：采集脚本只读、不写文件、不改配置、不装包；判定全在 `core/src/env/rules.ts`。规则不写进 shell（不可单测），采集不搬进 core（零 Node 依赖）。
- **字段缺失 = 未采集，绝不等于通过**：规则用 `requires` 声明依赖，缺路径落 `not-collected` 并单列一节、不计入通过。结论顺序 **blocked > incomplete > warning > ok**。新增规则必须在 `test/env.test.ts` 补正反例，`requires` 路径要在示例采集文件里存在。
- **采集脚本三条防崩**（不要「简化」掉）：字节换算走 `to_gib` 校验纯数字；`df` 只收列数严格匹配的行 + 契约侧校验挂载点以 `/` 开头；空数组写 `${arr[@]+"${arr[@]}"}`（bash 4.2 会当未定义变量退出）。
- 改契约字段名要同时改 `env/types.ts`、`collect-env.sh`、`examples/env-facts.sample.json`。

## 文档体系

| 文档 | 回答什么 | 更新时机 |
|------|----------|----------|
| `RDesign-交接文档.md` | 现在是什么状态、怎么操作 | 功能或行为变化 |
| `docs/软件设计文档.md` | 为什么这么设计、为什么不选另一种 | 架构取舍变化 |
| `docs/需求跟踪表.xlsx` | 要做什么、做到哪一步 | 每完成 / 否决一项需求 |

- 唯一协作规则源是 `.workbuddy/PROJECT.md`；权威设计基准是交接文档（照常纳入 `Y`，禁止删除）。文档按变更类型更新，不在每轮全量同步。
- 需求表**不删行**：不做的改「暂缓」并在备注写理由。设计与实现不一致时以设计文档的取舍说明为准。
- `docs-consistency.test.ts` 校验三份文档引用的路径真实存在、`PROJECT_LEVEL_PARAMS` 字段名真实、README 命令存在于 CLI，并逐字比对 `docs/测试用例.md` 与测试源码——**新增测试必须串进 `npm test` 并重跑 `npm run test:cases`**。
- **注释风格**：模块头写「为什么这样、代价是什么」，关键分支写「不这么写会出什么错」；不逐行解释代码在做什么。

## 当前版本状态

- **配置脚本默认「全平面骨架 + 占位符」**（2026-11-27，RJ 定，REQ-105）：11 平面一律落地，缺值写 `{字段名}`，尾部清单分必备/骨架可选；`planes` 显式才裁剪。推翻了此前「不涉及整段不落地」。细则见 `topics/switch-domain.md`。
- v1 网络域完成（core 五渲染器：拓扑 / 上架 / 连线 / LLD / 端口使用，Web 四视图 + CLI + 多项目 + 拖拽布局）；五厂商交换机配置覆盖管理平面/AAA/SSH/SNMPv3/VLAN/二层防护/M-LAG/端口/路由与 VLAN 网关；LLD 的 Excel 与 Word 两版落地；v2 环境检查 15 条规则；上架图支持拖动落位、机房层级、上联归属派生、机柜 U 数封顶 60U（`limits.ts`）；**连线表页面与三种导出改为以交换机为主体分块**（细则见 `topics/lld-wiring.md`）；**配置脚本为全平面骨架 + `{字段名}` 占位、段顺序与 `CONFIG_PLANES` 一致**；**厂商/型号改为半封闭枚举**（`catalog.ts` 唯一真源，目录外「显式申报」+ 四处留痕）；新建项目预置 `Region0` / `AZ0`（`defaultSite()`）；端口使用与余量表只在 CLI（`rdesign ports`），Web 入口 2026-11-27 撤；**配置脚本页只有两个通道：设备配置 + 批量生成**（2026-11-27 合并，REQ-108；链路配置与设备级默认配置两个 tab 已删）。
设备配置的数据不手填：`deriveIntents(project)` → 补基线 → 整机生成器，端口段按真实连线出聚合口/trunk；派不出的设备单列原因；
派生意图可临时改（只存内存）。**配置脚本页是「整份配置 + 平面目录跳转」**（`buildConfigOutline`：目录常显 `CONFIG_PLANES` 全集，未生成的置灰，点平面名滚到该段；不切段显示）。
- **Web 顶栏按钮命名口径**（RJ 连提两次，设计 §9.1）：文案写动作（下载 / 上传 / 保存），文件格式留 `accept` 与 title；成对按钮固定**下载在前、上传在后且相邻**，中间不插别的动作；写浏览器本地不产生文件的「保存配置」不混进文件那对。
- 测试：**对外口径是 `docs/测试用例.md`（`npm run test:cases` 产出，`docs-consistency` 校验）：core 36 个文件 / 622 条，web 3 个文件 / 18 条**（622 含 REQ-096 在 limits.test.ts 加的 4 组）。运行时 `  ok` 行会多几十条，因为静态扫描数不到循环里动态调用的 `test()`；「结果：N 通过」求和更少，有的文件打印两次汇总。三套数字别混用，要报数就报文档口径。需求表 125 条（已交付 96 / 已修复 14 / 部分交付 4 / 未开始 7 / 暂缓 3），REQ 编号见 `docs/需求跟踪表.xlsx`。
- **待办（RJ 2026-11-27 指定）**：
  - REQ-106（**第一阶段已交付 2026-11-27，第二阶段待 RJ 拍板**）：按五厂商官方模板逐段核对骨架，产出 `docs/骨架对照表.md`。
    素材在 `C://Users//62523//Desktop//AAAAA//参考规划` 下五个厂商模板 zip（**仓库外，不进 git**），按网络结构 × 角色 × 平面拆成
    两百余个配置示例。只提取命令结构与占位符，地址/口令/设备名/平台组件名/模板仓库名一律不搬，解压到仓库外临时目录用完即删。
    **核心结论**：模板 6 段 vs 骨架 11 段——骨架是细化不是缺段；模板有骨架缺的是巨帧 / 风暴抑制 / 上联口 MTU 与 IPv6 /
    NQA / 前缀列表+路由策略+静态路由 / OSPFv3 / BGP IPv6 族 / 密码策略；LLDP 已覆盖。**第二阶段改五生成器，等 RJ 按
    对照表第五节待决策清单拍板**（低中成本：巨帧/密码策略/风暴抑制/OSPF bandwidth-reference 建议补；高成本：IPv6 全套与
    NQA+前缀策略+BGP import-route 联动建议暂缓）。
  - REQ-107：拓扑节点改用 RJ 指定图标。等 RJ 给图标：最小集 6 个（交换机/服务器/防火墙/路由器/存储/其他），
    按角色细化则再要「角色→图标文件」表。格式优先 SVG；图标内嵌进导出 SVG，core 只吃 data URI 不读文件。
  - REQ-109（**已交付 2026-11-28**）：规划阶段表达设备间连线语义。RJ 拍板三项：① `Link.role` 5 取值
    （server-access / trunk-uplink / l3-interconnect / fw-transit / peer-link，保留 fw-transit 单列）；
    ③ 旁挂=串接统一按三层口处理、HA 本轮不做；⑤ 只做拓扑浮层 role 下拉不做批量。实现：`model.ts` 加 role +
    两端三层地址（可选字段不升 version，旧数据无 role 派生按对端类型二分兜底）、`derive.ts` role 分流产出
    `ports.l3Links` + `routing.bgp.peers`（缺地址进 gaps 不猜、两端不同网段 warn）、`yaml.ts` role/地址校验、
    `TopologyCanvas.tsx` 浮层 role 下拉 + 三层地址展开。后续可扩：交换机间聚合/堆叠、BGP 邻居 AS 自动推导、HA。
  - REQ-110（**已交付 2026-11-27**）：顶栏按钮按作用域分三组（模板 / 当前项目导出 / 当前项目覆盖与本地）+ 组间竖分隔线，
    文案写对象与后果（上传模板→导入模板、LLD→导出 LLD、下载 YAML→导出 YAML、上传 YAML→导入 YAML、重置示例→用示例覆盖）；
    两个覆盖型操作加二次确认（导入 YAML 确认在选文件之前、用示例覆盖确认后可取消），报清丢多少数据 + 留档先导出 YAML。
    **代价**：顶栏 7→9 个按钮，窄屏 900px 仍会溢出，根治要靠把低频动作收进下拉菜单（待 RJ 定收哪几个）。
  - REQ-111（**RJ 2026-11-28 09:00–09:30 连续提，三块合并，待拍板开工**）：连线自动化补全，详见
    `.workbuddy/memory/2026-11-28-req111.md`（完整版，含根因、三块各三方向、改动文件清单）。摘要：
    - **块 A 服务器多口接入**：RJ 实测一台服务器实际可能 4/6 个口接到同一组接入交换机，现在只能表达 2 个。根因是一条 `Uplink` = 一台交换机 + 一个端口，
      页面「+ 交换机」加一条归属 → 一个 T 序号。待拍板：方向 A（`Uplink` 加 `ports: string[]`，端口名排序规则要定）/ 方向 B（允许同一台交换机出现多次）/ 方向 C（文档化不做）。
    - **块 B 交换机间自动连线**：ASW↔PSW / ISW↔PSW / 跨 plane 互联——**完全没有自动派生**，只能手工拉浮层。已有依据：`STRUCTURE_SLOTS` 定义了每个结构下的
      角色 + plane 组合，可据此派生 plane 内 ASW→PSW trunk-uplink。待拍板：最小版（同 plane ASW→PSW）/ 扩展版（跨 plane，ISW 上联哪个 PSW 要定）/ 不做。
    - **块 C 交换机→安全设备自动连线**：ASW/PSW → FW/IPS 等**完全没有自动派生**，连提示都没有。安全设备部署位置没有结构定义，缺少派生锚点。
      待拍板：C1（同机柜/同 plane 提示用户选，建 fw-transit 链路）/ C2（结构层定义 `SECURITY_MOUNT`）/ C3（文档化不做）。
    改动范围：`derive.ts`（块 B/C 派生）、`best-practice.ts`（plane 层级 + 安全设备锚点）、`uplink.ts`（块 A 多口）、`model.ts`（块 A Uplink 字段）、
    `EditorPanel.tsx`（块 A 多口 UI）、`TopologyCanvas.tsx`（块 B/C 派生链路展示）、`lld.ts`（块 B/C 接线表）。
- 仍未实现：NQA/BFD、IPv6 路由、复杂上下联自动展开；骨架不覆盖端口安全/ACL/DHCP snooping 等专用特性（另见 REQ-106 对照表第五节待决策清单）；`deriveIntents`；Web 暴露 `roles` / `planes`；上架图 Excel 导出仍一机柜一列未按机房分区；导入的机柜机房不自动登记进目录；平面输出顺序按厂商调用顺序；上联归属不推导交换机侧端口；**LLD 接线表仍按甲方模板分两张，页面/导出按交换机分块，两者分组口径不同**（交接 §12.19）；**BOM 到板卡级（REQ-103，暂缓）**；**Excel 模板的型号级联下拉（`INDIRECT`）只在 XML 层验证过，未在真实 Excel / WPS 打开点过**（交接 §12.26）。
- Word 版 LLD 深化按 RJ 2026-11-25 裁定**暂缓**（重启前提是出现「必须交 Word 且版式按甲方模板」的具体项目）。
- 后续路线：服务端持久化（MySQL）、多用户认证、Docker Compose；LLD 模板自定义未做。

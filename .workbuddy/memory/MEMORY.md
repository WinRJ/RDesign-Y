# RDesign 项目长期记忆

> 位置：`.workbuddy/memory/`，随项目走。只记跨会话必须遵守的约定与决策；日常进展写当天日志。
> 2026-11-25 压缩过一版（原 31KB 超注入上限被截断）：按主题合并，规则一条没删，取舍理由搬去设计文档。

## 项目身份与仓库

- RDesign — 云平台交付规划系统；根目录 `C:\Users\62523\RDesign-Y`；分支 `Y`（跟踪 `origin/Y`），远端 `github.com/WinRJ/RDesign-Y`（private）。2026-11-22 接入 WorkBuddy。RJ 是云平台 / IDC 交付运维工程师。
- **提交范围是全量**（RJ 2026-11-25 定）：代码、文档、`.workbuddy/` 记忆与规则、生成物全进 Git，不按类型取舍。曾把文档排除出 Git，当日已撤销，别再改回去。唯一前置是内容红线（见脱敏）。
- **不要重建 git 历史**：一律正常增量提交，常规提交不用 `--force`。重建只在敏感内容已进远端时做一次性补救（2026-11-25 做过，旧历史备份在 `../RDesign-备份/`）。
- **推送**：沙箱内 push 会被拦（`CONNECT tunnel failed, response 502` 或安全策略），申请绕过沙箱授权即可；不要 `git -c http.proxy=` 硬指端口。**命令尾注不可信**，判据是 `git ls-remote origin refs/heads/Y` 与 `git rev-parse Y` 的 sha 是否一致。
- 批量操作遇「模型可能在重复操作」类提示时直接继续。

## 架构红线（不可破）

1. `packages/core` 纯 TypeScript，零 DOM / Node 依赖。
2. `packages/cli` 与 `apps/web` 互不依赖，均只消费 core。
3. 业务逻辑只进 core，IO 只留在壳。推论：像素/坐标换算属视图层，「能不能放」的判据属 core。
4. 数据诚实：推不出的参数写 `# 待补充`，禁止编造默认值。

## 脱敏红线（commit 前必查）

五类必须清干净，任何文件都不例外（代码注释、测试夹具、日志、文档、xlsx 单元格、页面文案、提交信息）：

1. **目标平台品牌（最高优先级）**：不得让人 clone 后反查出是哪朵云。禁止产品名、厂商中文全称与简称、品牌英文全拼、三字母拼音缩写，及其作为设备名前缀 / AAA / SNMPv3 用户名 / 示例值 / 测试口令的**任何变体**（大小写、连字符、驼峰都算）。统一写「Y云」；设备名前缀 `dc-`；示例用户名 `netadmin`。
2. **客户机构标识**：真实客户名，以及「某 + 行业 + 层级 + 云」这类看似模糊实则定位的写法（写出行业或行政层级即违规，「某」不构成保护）。统一写 `LLD-A/B/C`。**规则条文本身也不得举违规实例**。
3. **真实规划数据**：主机名里的真实机柜号 / 机房号 / U 位 / 站点码，真实 IP 网段、端口号、VLAN 与 AS 取值。规范只写结构 `<角色><序号>-<机柜>-<U位>-<机房>-<站点>`，示例用合成值（`master1-a01-01u-101-xx`、`ASW1_1-A01-40U-roomA-001-siteA`）。
4. **客户原始文件名**：含客户名 / 项目名 / 日期的原始资料名不许进正文，一律改写成「客户甲 IP 规划表 v5」这类通用表述。
5. **参考资料指纹**：版本号、工作表页数、章节编号、客户业务域页名、原表名结构都不写——它们能把代号反查回具体文件。依据只写「按多份真实交付 LLD 归纳」。

允许保留 `LLD-A/B/C`、`客户甲/乙`、`联试环境甲/乙` 这些纯代号。**设备厂商与型号不属于脱敏对象**：华为 / H3C / 锐捷 / 中兴 / 迈普及其型号、端口规格、五厂商命令都是规划必需数据，必须保留；脱敏只针对云平台厂商、客户标识与客户绑定数据。

自查方式与已知坑：

- `npm run cli -- scan . --wordlist ../RDesign-词表/customer-words.txt --strict` 只认表格类材料（xlsx/csv），**不覆盖 `.md` 与源码**；文本类必须另用 grep。误以为「扫过 = 干净」是实测踩到的缺口。
- 逐条 grep 必须写 `grep -F -- "$w"`：词表里有以连字符开头的短串，不加 `--` 会被 shell 当选项，报出「命中全部文件」的假阳性。
- 锁文件 `integrity` 的 sha512 随机值会随机命中词表里的两字母短串，属已知误报，不得为消除误报改哈希。
- 真实词表固定在仓库外 `../RDesign-词表/customer-words.txt`，本身不得提交；报告只报位置、不回显原词。

## 环境

Node v22.22.2 / npm 10.9.7（≥20）；workspaces 依赖已安装。

- **全项目只起一个 dev server，固定 `http://127.0.0.1:5173/`**（RJ 2026-11-24 定，所有工具统一遵守），指向 `apps/web`；不得另起实例或换端口。权威规则在 `.workbuddy/PROJECT.md`。预览前先探端口：已监听且是本项目 vite 就直接用；未监听才自行启动，且仍用 5173。实证：起过 5199 后 5173 的模块缓存被写坏（编译产物变空、浏览器报 "does not provide an export named 'default'" 白屏），两个实例共写 `node_modules/.vite` 是根因。
- **dev server 会因「运行期新发现依赖」整进程退出**（2026-11-25 实证）：vite 重预构建要删 `.vite/deps_temp_*`（60+ 文件），环境的安全删除守卫按「单轮 >50 文件」拦截，vite 抛错退出，页面表现是「打不开」而不是报错。`apps/web/vite.config.ts` 固定 `optimizeDeps.entries: ['index.html','src/**/*.{ts,tsx}']` + `exclude: ['docx']`；改过 vite 配置或依赖后**先用非沙箱权限删 `.vite/deps` 再启动**。诊断入口：后台输出里的 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`。
- **改 `docs/需求跟踪表.xlsx` 用 ExcelJS 直写文件**：MCP 写单元格只进预览面板缓冲、不落盘（工具回 success 但 `git status` 干净）。改完读回逐列核对，并告知 RJ 重新打开文件。
- **需求表列位固定 10 列**：1 编号 / 2 域 / 3 描述 / 4 来源 / 5 时间 / **6 状态** / 7 交付物 / 8 验证 / 9 提交 / 10 备注；「统计与说明」页标签在第 1 列、值在第 2 列。曾按 11 列写，整行右移把交付物与备注覆盖掉。

## 机柜 U 位与上架图（改动前必读）

- **同机柜 U 位重叠是 error**，设备未指定机柜也是 error。旧理由「理线架占位」不成立：理线架/盲板本身也占 U。
- **占用判定唯一实现在 `core/src/rack-slot.ts`**（`rackConflicts` / `findOccupant` / `placeDevice` / `resolveDrop` / `unplacedDevices`），校验、视图、表单、拖动落位共用，不许写第二套。
- **必须枚举全部配对**，不能「按 u 排序只比相邻两台」——漏掉被夹在中间的重叠（A 占 U1~U3 / B 占 U2 / C 占 U3 时 A-C 查不出），也说不出重叠的是哪几 U。相邻不算重叠。
- **`placeDevice` 与 `resolveDrop` 语义不同**：前者「给设备找个地方」，期望位置被占会退到最低可用 U 并说明；后者「用户指哪儿放哪儿」，被占就**拒绝并点名占用设备**，越界夹回柜内。拖动静默偏移会让人以为自己拖错了。
- **没有机柜的设备必须被点名**（上架图顶部「N 台设备没有机柜」区）。上架图按 rack id 取设备，取不到就整台不画、页面无异常，用户只会以为「我加的服务器没了」。删机柜时把设备 `rack` 置空，不留死 id。
- **录入侧就挡住，不等导出**：表单无保存按钮、即时写回，写回前先判「放得下吗」。新增设备自动找最低可用 U；手改 U 位被占则拒绝并说明被谁占。U 位/高度输入用草稿 + 失焦提交，onBlur 里读 `currentTarget.value` 而非 state 草稿——同一帧内输入即失焦时闭包里还是旧值，会静默不提交。
- 有冲突时禁用 Excel 导出：`fillRackSheet` 的 `mergeCells` 争用同一批单元格会直接抛错。
- **拖动落位（2026-11-25）**：柜内换 U、跨柜换位、从「没有机柜」区拖进柜；`Esc` 与松手在机柜外都取消；抓取偏移按块内 U 记。视图侧三个坑：①**结果提示条拖动中只隐藏不卸载**（`invisible`），一卸载整屏上跳 30px，指针下高亮的机柜跟着挪，实测落错 2U；②`RackSvg` 用 `memo` + 稳定 `conflictIds`/回调，只有目标柜拿到新 `target`，否则每次 `pointermove` 都重画「柜数 × 42 行」；③坐标一律过 `getScreenCTM().inverse()`，卡片比 SVG 宽时 viewBox 会等比放大。
- **改机柜/U 位不自动改主机名**：`hostnameEncodesSlot` 只判定「名字里还写着旧机柜/U 位」并在落位提示里点名。缩写口径是项目口径，字符串替换会把名字改坏。风险：LLD 主机名列可能与实际位置不一致（交接文档 §12.16）。
- 机柜表单**一行一台柜**：房间号紧挨机柜名（曾单独占一行且 `flex-1` 撑满），与 AZ / U 数同一行，`flex-wrap` 兜窄屏。

## 设备与命名约定（改动前必读）

- **服务器主机名必须全小写**：实现于 `core/src/hostname.ts`；YAML 写大写判 error 并给出改后写法，表单输入即转小写、失焦再规整。结构 `<角色><序号>-<机柜>-<U位>-<机房>-<站点>`。
- **交换机名不受小写约束**：`<角色>[-<用途>]-<组>.<序号>`（`dc-ASW-1.1`），大小写有含义；名字里的角色与 `device.role` 不一致时告警。
- **`Device.role` 与 `type` 正交**，目录在 `core/src/catalog.ts`：交换机 Y云 缩写 CSW/PSW/ISW/ASW/OGSW/OSW/OASW/SSW（`switchConfigured: true`）+ 规划层角色 MASW/VASW/StorSASW/StorCASW/BMASW/PlatformSecASW/TenantSecASW/AI-SW/BR（`false`）；服务器 master/network/nfv/xgw/compute/aicompute/bm/bmgateway/ebs/efs/oss；安全设备按 LLD 功能组件分域。**角色不是封闭枚举**：清单外只告警不阻断（LLD-A 用 `xgw`、LLD-C 用 `network`）。
- **型号只收真实来源**：三份真实 LLD + 厂商官方规格（华为 CloudEngine 硬件清单、H3C 产品目录、迈普 S5830 数据表、中兴 5960X 规格页）。高度无出处就留空，宁缺不猜；型号是自由字符串，下拉支持手填。
- **规划角色 → 配置角色的映射机制已交付，但映射表为空**：`switch/role-map.ts` 支持 YAML 映射与冲突/缺项判定；表填好前生成配置仍需在意图里写 `role + plane + aswKind`，**禁止按角色名猜平面**。

## 交换机配置域（后续改动必读）

- **配置平面是装配单位**：段落由 `switch/config-planes.ts` 的目录 + `composePlanes` 决定输出与否。改段落必须同步登记目录，`config-planes.test.ts` 会读生成器源码比对，漏登记则该段永远无条件输出、裁剪静默失效。三条连带：①生成器收尾前必须 `w.endPlanes()`（裁剪状态持续到下一个 section，而空段辅助函数提前 return 不调 section，**文件尾的待补充清单会被整段吞掉**，已踩过一次）；②文件头「覆盖 / 不含」是延后求值（`CfgWriter.defer`）；③组合推断只认已录数据，不按角色名猜能力。
- **角色复用 `roles` 取 VLAN 并集，唯一实现 `best-practice.vlansForRoles`**：额外角色要用**自己的默认平面**查归属（ISW 的规则挂 `biz-outer`，沿用主角色的 `mgmt` 会命中为空，并集看似生效实际一个没并入）。
- **结构维度不能省**：VLAN 集合由（结构 triple-fused/dual-separated/triple-separated、角色、平面 mgmt/biz-inner/storage/biz-outer/oob、ASW 用途 compute/stor-mgmt/stor-service）共同决定，禁止「万能 VLAN 清单」。三网分离的管理网 ASW 只有 89/91。**VLAN 92 只在 ASW 与 ISW 复用（`collapsed: true`）时才进 ISW**，默认 ISW 只有 99/100/905/909。**909 = 对象存储网关业务外网 IP**，平面 `biz-outer` 由 ISW 终结。
- **路由模型固定**：M-LAG 横连的互联 VLAN 跑 OSPF（p2p，只宣告 loopback 与互联地址）→ loopback 建 iBGP → 上行直连口建 eBGP；接入交换机两者都要。
- **派生（`switch/derive.ts` + `rdesign derive`）只搬事实、只推唯一解，地址一律报缺**：`loopback.ip`、M-LAG 对里各台的 VLAN-IF 实地址、OSPF 互联地址**不得自动分配**——真实规划里是人工排好的固定值，按池顺序分配在 48 台项目上必然与甲方原表错位，错位的 loopback 会改掉 BGP router-id 与 iBGP 邻居。报缺会进 `collectMissing` 被点名，编的值只会静默配错。
- **成对只认名字 `<前缀>.<序号>`**（不看机柜相邻、不看型号相同）：配错对会把两台独立接入交换机配成 M-LAG。`plane`/`aswKind` 多解时跳过该设备，**不取第一个槽位**。拿不到互联地址时 `ospf.enabled: false`（enabled 必须带 `interlinkIp`，否则读回即 error）。
- **最佳实践参数提供可编辑默认值**：BGP AS、业务 VLAN、OSPF 互联 VLAN、M-LAG 域号按 baseline/profile + version 预填，用户改后不得被自动推导覆盖；须标明来自最佳实践，并继续做重复/冲突/邻居校验；真实项目取值不作全局默认。IP 与口令仍需规划提供。
- **产物口令明文，不加密不脱敏**（RJ 2026-11-23 定）：导入的口令原样进意图、明文写进命令（华为 `authentication-mode sha cipher <口令>`）。**不要再做替身注释或掩码**——配置要能直接粘到设备上。缺口令时省略 `cipher` 参数 + 清单点名。快照里的 `xxxxxx` 是测试数据规约。
- **改生成器必须同步全文快照并逐行读 diff**：`packages/core/test/golden-switch/*.cfg`，改完跑 `npm run test:update -w @rdesign/core`。快照固定的是「当前实现的输出」，不是「配置正确」的证明。
- **示例项目数据必须自洽**：`structure: triple-fused` 只能配 `plane: mgmt` 的 ASW；端口名必须落在型号面板内（CE6881-48S6CQ 是 48×10G + 6×100G，没有 `GE1/0/49`）。
- **命名有规范但不强改**：`ASW-Storage` 语义不明直接报错，不猜用途。

## 规划数据模型与机房层级

- `Project.networks`（`NetworkSegment`）是网段规划唯一数据源：plane / vlan / cidr / gateway / usage / terminatedBy。**`terminatedBy` 显式写设备名，不按角色猜**——VLAN 908 在两份真实规划里说法不一致。
- `Device` 补 `sn` / `hardware` / `bmc` / `ips`；`Rack` 补 `datacenter` / `room`。
- **机房是独立一层（2026-11-25）**：`Region → AZ → 机房 → 机柜 → 设备`。`Project.datacenters` 是目录，机柜上存机房**名**（`Rack.datacenter`，同 AZ 内唯一）不存 id；分组/改名/删除只在 `core/src/site.ts`，表单与上架图共用。**机柜卡里不许再出现「机房」输入框**——逐柜填会把同一机房写成三种写法、改名漏改就多出一个机房。房间号仍逐柜。`mgmtIp` 与 `ips.mgmt` 冲突 → error。
- **上架图表单也是 AZ → 机房 → 机柜三层（2026-11-25 二次调整）**：AZ 编号独立成节点（+机房/删除），机房节点出「+机柜/删除」，机柜行 `房间号 / 机柜名 / U 数`（**房间号在机柜名前**）。分组只走 `rackTree`（内部调 `datacenterGroups`，**空 AZ 也成节点**，否则新建 AZ 一刷新就消失）；删 AZ 只走 `removeAz`（摘 AZ 与机房目录，机柜与设备保留、落进「未知 AZ」组），两页签共用。**机柜行不许再有 AZ 下拉**（只剩「未分配机房」的指定机房与「未知 AZ」的 AZ 两个修复口）——机柜归哪个 AZ 由机房决定，再给一个入口就是同一事实两个写入口。
- 平面枚举在 `plane.ts`，IPv4/CIDR 判定在 `ip.ts`（`parseIpCidr`，避免与 switch/plan 的 `parseCidr` 撞名）。校验、LLD、交换机规划共用，**禁止再写第二套 `ipToInt`**。
- `LLD_MODEL_GAPS` 现为空对象；`networks.test.ts` 断言示例项目 model 类缺口为 0，防止把新列写死 `TODO` 再塞进缺口清单。
- 仍未做：`deriveIntents(project)`；`networks` 未被 LLD 与配置生成器消费。

## LLD 与连线表

- **两版一套数据**：xlsx 与 docx 的表内容都取 `buildLldTables`、说明页都取 `buildNotesBlocks`（`renderers/lld.ts`），改口径只改一处。**docx 只从子路径 `@rdesign/core/lld-docx` 引**，不进 core 根入口，否则 Vite 会把 docx 拖进浏览器包。
- **列数 > 18 自动 A3 横向**：A4 横向下每列约 10mm，`10.10.0.11` 会中间折行，照折行表抄地址就抄错。docx 的 pgSz 自己会交换宽高（传 `width:短边 height:长边` + `orientation: landscape`）。**docx 不含上架图**，说明页写明「见同名 xlsx」。
- **列名以 LLD-C 为基准钉成快照**，改列名要同时改测试——甲方按列取数，改一个就错位。
- **缺值分三类报**：`model` / `intent` / `project`。**`—` 与 `<待补充>` 不可混用**：语义不适用标 `—`（OSPF 行的 BGP AS、trunk 链路的 VLAN、PSW 的 VLAN 列），适用但无数据标 `<待补充>`，混用会让误报淹掉真缺口。
- **条目数自检**：设备清单 == `Project.devices`、两接线表合计 == 非悬空链路数，不符直接抛错不产出。
- **OSPF 互联地址在 `routing.ospf.interlinkIp`，不在 `ports.l3Links`**：对端候选集必须两处都收。**`collectMissing` 只在该角色终结 VLAN 时才要求 `vlans`**（PSW/OSW 的 `vlansFor` 为空）。
- **连线表唯一出处是 `buildWiringTables(project)`**：web 视图、CSV/Markdown/Xlsx、LLD 两张接线表全走它，渲染器只换格式、不得重新决定列。
- **两张接线表只列施工四件事**（RJ 2026-11-24 定稿）：连线关系 / **线缆类型** / **长度(m)** / 两端标签。**禁止加回 VLAN 列**（写在平面表头，一条 bond 承载两三个），**也不设「所属平面」列**（trunk 跨平面透传）。
- **线缆类型写采购品名**（`cables.ts`）：写「光纤 / DAC」没法下单。**认不出的写法一律报缺，不猜最像的那个**（`CAT6A`/`超六类` 故意不归到六类）。
- **长度是规格长度不是实测**：`Link.lengthM` 存实测，表里写 `skuLengthOf` 向上取到的有货档，差额进备注；超 65m 写「需定制」，未勘测写 `<待补充>` 并进缺口清单，**不做「按机柜位置估算」**。
- **辅材汇总（`buildCableBom`）单独一张表**，按「线缆类型 × 规格长度」统计根数；未归类/需定制/未勘测的行单列、**不并入同类数量**；`assertLldConsistent` 校验汇总根数 == 有效链路数。
- **速率决定线缆容量**（`speedOfPort`）：双工 LC 带不了 100G，10m 无源 DAC 超 7m，CAT6 在 10GBASE-T 只有 55m，进 warn；两端速率不一致定 warn（4×25G 拆分合法）。悬空链路不进表但**必须点名条数**。

## 规划数据前置工具

- **`rdesign scan` 只读、默认不阻断**：只报「有没有、在第几行」，不产副本、不改文件、不做替换；`--strict` 才 exit 1。
- **敏感列识别不能省**：真实表列名是「操作系统用户名/密码」、单元格只有裸值，纯内容匹配抓不到。`sanitize.ts` 内容规则 + `detectSensitiveColumns` 表头识别，`sanitize-xlsx.ts` 摊成行复用同一套规则。
- **参考核对不读敏感行**：`reference-config.ts` 只解析 `sysname` / `vlan batch` / `Vlanif` / `ospf` / `bgp`。**VLAN 1 不算「未声明」**；**`--from-name` 用宽松切词取角色**，不用 `parseHostname` 全量校验（`ISW-MGMT-1-M01-42U` 严格解析一律失败）。
- **`noOverlap` 语义**：应终结集合与实际集合完全不交叠 → 单列「需人工判定」，**不计入不一致数**。**汇聚型 ISW 也不终结业务 VLAN**，未建模，别按接入型 ISW 的期望要求它。
- **工作簿探测先于导入**：`rdesign inspect` 只说每列猜成什么。表头关键词按特异性排序（地址/IP/网关/掩码/网段优先于 VLAN），否则 `MGT(vlan8)地址` 会猜成 VLAN。
- **原始资料含真实口令与 token，原始文件不得放进仓库**（git 历史不可删）；规则见 `docs/规划数据与口令处理-v2.md`。

## v2 环境配置检查域

- **采集在 bash、判定在 core**：采集脚本只读、不写文件、不改配置、不装包；判定全在 `core/src/env/rules.ts`。规则不写进 shell（不可单测），采集不搬进 core（零 Node 依赖）。
- **字段缺失 = 未采集，绝不等于通过**：规则用 `requires` 声明依赖，缺路径落 `not-collected` 并单列一节、不计入通过。结论顺序 **blocked > incomplete > warning > ok**。新增规则必须在 `test/env.test.ts` 补正反例，且 `requires` 路径要在示例采集文件里存在。
- **采集脚本三条防崩**（不要「简化」掉）：字节换算走 `to_gib` 校验纯数字（`$((x / n))` 里 x 为字符串时 `set -u` 会退出）；`df` 只收列数严格匹配的行 + 契约侧校验挂载点以 `/` 开头；空数组写 `${arr[@]+"${arr[@]}"}`（bash 4.2 会当未定义变量退出）。
- 改契约字段名要同时改 `env/types.ts`、`collect-env.sh`、`examples/env-facts.sample.json`。

## 文档体系

| 文档 | 回答什么 | 更新时机 |
|------|----------|----------|
| `RDesign-交接文档.md` | 现在是什么状态、怎么操作 | 功能或行为变化 |
| `docs/软件设计文档.md` | 为什么这么设计、为什么不选另一种 | 架构取舍变化 |
| `docs/需求跟踪表.xlsx` | 要做什么、做到哪一步 | 每完成 / 否决一项需求 |

- 唯一协作规则源是 `.workbuddy/PROJECT.md`；权威设计基准是交接文档（照常纳入 `Y` 分支，禁止删除）。文档按变更类型更新，不在每轮全量同步。
- 需求表**不删行**：不做的改「暂缓」并在备注写理由。状态以需求表为准；设计与实现不一致时以设计文档的取舍说明为准。
- `docs-consistency.test.ts` 校验三份文档引用的路径真实存在、`PROJECT_LEVEL_PARAMS` 字段名真实、README 命令存在于 CLI，并逐字比对 `docs/测试用例.md` 与测试源码——**新增测试必须串进 `npm test` 并重跑 `npm run test:cases`**。
- **注释风格**：模块头写「为什么这样、代价是什么」，关键分支写「不这么写会出什么错」；不逐行解释代码在做什么。

## 当前版本状态

- v1 网络域完成（core 四渲染器 + Web 四视图 + CLI + 多项目 + 拖拽布局）；五厂商交换机配置覆盖管理平面/AAA/SSH/SNMPv3/VLAN/二层防护/M-LAG/端口/路由与 VLAN 网关；LLD 的 Excel 与 Word 两版落地；v2 环境检查 15 条规则；上架图支持拖动落位。
- 测试：core 28 个文件 / 464 条，web 2 个文件 / 14 条。需求表 95 条（以文件为准）。
- 仍未实现：NQA/BFD、IPv6 路由、复杂上下联自动展开；`deriveIntents`；Web 暴露 `roles` / `planes`；上架图 Excel 导出仍一机柜一列未按机房分区；导入的机柜机房不自动登记进目录；平面输出顺序按厂商调用顺序。
- Word 版 LLD 深化按 RJ 2026-11-25 裁定**暂缓**（重启前提是出现「必须交 Word 且版式按甲方模板」的具体项目）。
- 后续路线：服务端持久化（MySQL）、多用户认证、Docker Compose；LLD 模板自定义未做。

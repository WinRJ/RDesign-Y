# RDesign 项目长期记忆

> 位置：项目根目录下 `.workbuddy/memory/`，随项目走，不随会话消失。
> 只记跨会话需要遵守的约定与决策；临时进展写当天日志。

## 项目身份

- 名称：RDesign — 云平台交付规划系统
- 根目录：`C:\Users\62523\RDesign-Y`
- Git：工作分支 `Y`（跟踪 `origin/Y`）；新仓库 https://github.com/WinRJ/RDesign-Y 从单个干净初始提交开始，不带入旧 main、旧提交或旧提交说明。
- 接入 WorkBuddy：2026-11-22

## 架构红线（不可破）

1. `packages/core` 纯 TypeScript，零 DOM / Node 依赖。
2. `packages/cli` 与 `apps/web` 互不依赖，均只消费 core。
3. 业务逻辑只进 core；IO 只留在壳。
4. 数据诚实：推不出的参数写 `# 待补充`，禁止编造默认值。

## 约定

- 唯一协作规则源是 `.workbuddy/PROJECT.md`；文档按变更类型更新，不在每轮全量同步。
- 权威设计基准是 `RDesign-交接文档.md`（用户自有）；照常纳入 `Y` 分支 Git 跟踪；仅设计或行为变化时更新，禁止删除。
- 日常代码或配置改动只追加当天日志；长期记忆不记日常进度。
- **提交范围是全量**（RJ 2026-11-25 定）：代码、文档、`.workbuddy/` 记忆与规则、生成物全部进 Git，不按文件类型取舍。把文档排除出 Git 的做法（`.gitignore` + `git rm --cached`）当日已撤销，不要再改回去。**唯一前置条件是内容红线**：进 Git 的任何内容不得含客户信息与云平台厂商品牌。
- 用户自称 RJ，云平台/IDC 交付运维工程师。
- **不要重建 git 历史**（RJ 2026-11-25 追问后明确）：今后一律正常增量提交，常规提交不用 `--force`。历史重建是**一次性补救**，仅在敏感内容已经进了远端历史时做（2026-11-25 做过那次，仓库从此从单条初始提交起步；旧历史备份在 `../RDesign-备份/`）。理由：重建会重写全部提交号、让已克隆的仓库分叉、抹掉 `git blame` 与改动原因链，且对已外泄内容不可靠（远端会保留不可达对象一段时间，fork 与缓存清不掉）。防泄漏靠提交前自查，不靠提交后重建。
- 批量操作遇"模型可能在重复操作"类提示时直接继续，不中途询问。
- 推送 GitHub：沙箱内 push 会被拦（`CONNECT tunnel failed, response 502` 或安全策略提示），申请绕过沙箱授权后即可成功（2026-11-25 实测）。**不要用 `git -c http.proxy=` 硬指端口**：旧记录里的 7897 早已不存在，硬指定只会 `Could not connect`。**命令尾注不可信**——push/fetch 成功后仍可能追加一段「被安全策略拦截」，判据是 `git ls-remote origin refs/heads/Y` 与 `git rev-parse Y` 的 sha 是否一致。

## 脱敏红线（2026-11-25 RJ 定，commit 前必查）

五类必须清干净，任何文件（含代码注释、测试夹具、日志、文档、xlsx 单元格、页面文案、提交信息）都不例外：

1. **目标平台品牌（最高优先级）**：本系统服务的那朵云不得被识别出来。禁止其产品名、厂商中文全称与简称、品牌英文全拼、三字母拼音缩写，以及这些形式作为设备名前缀、AAA / SNMPv3 用户名、示例值、测试口令出现的任何变体（大小写、连字符、驼峰拼接均算）。统一写「Y云」；设备名前缀统一 `dc-`；示例用户名统一 `netadmin`。判定标准是「clone 下来搜一遍能不能反查到平台」，不是「有没有出现完整品牌名」。
2. **客户机构标识**：真实客户名，以及「某 + 行业 + 层级 + 云」这种看似模糊实则定位的写法——凡是把客户所属行业或行政层级写出来的都违规，「某」字不构成保护。统一写 `LLD-A/B/C`。**规则条文本身也不得举违规实例**，只描述判定条件。
3. **真实规划数据**：主机名中承载真实机柜号、机房号、U 位、站点码的具体取值，以及真实 IP 网段、端口号、VLAN 与 AS 取值。规范说明只写结构 `<角色><序号>-<机柜>-<U位>-<机房>-<站点>`，示例一律用合成值（`master1-a01-01u-101-xx`、`ASW1_1-A01-40U-roomA-001-siteA`）。
4. **客户原始文件名**：凡含客户名、项目名或日期的原始资料文件名都不许出现在正文，一律改写成「客户甲 IP 规划表 v5」「联试环境甲全量配置」这类通用表述。
5. **参考资料指纹**：参考资料是给 RJ 学习用的，不构成仓库内容。版本号、工作表页数、章节编号、客户业务域页名、原表名结构都不写——它们能把 `LLD-A/B/C` 代号反查回具体文件。依据只写「按多份真实交付 LLD 归纳」，不写是哪一份、第几节、多少页。

允许保留：`LLD-A/B/C`、`客户甲/乙`、`联试环境甲/乙` 这些纯代号；**设备厂商与型号**（见下条，设备厂商 ≠ 云平台厂商）。

自查方式与已知坑：

- `npm run cli -- scan . --wordlist ../RDesign-词表/customer-words.txt --strict` 只认表格类材料（xlsx/csv），**不覆盖 `.md` 与源码**，文本类必须另用 grep 自查；误以为「扫过 = 干净」是 2026-11-25 实测踩到的缺口。
- 词表逐条 grep 必须写 `grep -F -- "$w"`：词表里有以连字符开头的短串，不加 `--` 会被 shell 当选项解析，导致「命中全部文件」的假阳性。
- 锁文件 `integrity` 的 sha512 随机校验值会随机命中词表里的两字母短串，属已知误报，不得为消除误报改哈希。
- 真实词表固定在仓库外 `../RDesign-词表/customer-words.txt`，本身不得提交；报告只报位置、不回显原词。
- **平台品牌代号**：当前新仓库仅以 `Y` 分支起步，统一写“Y云”；不带入旧 main 或旧历史，设备厂商与型号仍按下条原则保留。
- **设备厂商与型号不属于脱敏对象**：华为、H3C、锐捷、中兴、迈普等设备及安全厂商，与其真实型号、端口规格、五厂商配置命令均是规划必需数据，必须保留。脱敏只针对参考资料中的云平台厂商、客户标识及客户绑定数据，不得误删设备目录或通用最佳实践。

## 环境

Node v22.22.2 / npm 10.9.7（≥20）；workspaces 依赖已安装。

- **全项目只起一个 dev server，固定 `http://127.0.0.1:5173/`（RJ 2026-11-24 明确要求，WorkBuddy / Kimi Code / 任何工具统一遵守）**。
  指向本仓库 `apps/web`。**任何一方都不得另起第二个实例、也不得换端口（5199、5174 等）**；
  权威规则在 `.workbuddy/PROJECT.md`「协作工作流约定」。
  需要预览时先探端口（`Get-NetTCPConnection -LocalPort 5173 -State Listen` 或 `curl -s -o /dev/null -w "%{http_code}"`）：
  已在监听且是本项目 vite 就直接用；只有 5173 未监听、或监听的不是本项目时才自行启动，且必须仍用 5173。
  后果实证：2026-11-24 起过 5199 后，5173 的 `ConfigView.tsx` 模块缓存被写坏（编译产物变空，
  浏览器报 "does not provide an export named 'default'" 白屏），`touch` 触发重编译才恢复。
  根因是两个实例共写 `node_modules/.vite` 预构建缓存互相覆盖，且 HMR 通道各自独立会分流更新。
- **dev server 会因「运行期新发现依赖」整进程退出**（2026-11-25 实证）：vite 重新预构建要删
  `apps/web/node_modules/.vite/deps_temp_*`（60+ 文件），环境的安全删除守卫按「单轮 >50 个文件」拦截，
  vite 抛错退出——页面表现是「打不开」而不是报错。因此 `vite.config.ts` 固定
  `optimizeDeps.entries: ['index.html', 'src/**/*.{ts,tsx}']`（首次扫全）与 `exclude: ['docx']`
  （core 的 lld-docx 被请求时不触发优化）。改过 vite 配置或依赖后，**先用非沙箱权限删掉
  `.vite/deps` 再启动**，否则启动阶段的清理同样会被拦。诊断入口：后台任务输出里的
  `SAFE_DELETE_BULK_CONFIRM_REQUIRED`。
- **改 `docs/需求跟踪表.xlsx` 时 MCP 写单元格只进预览面板缓冲、不落盘**（2026-11-24 实测：
  工具回 success 但 `git status` 干净）。改完必须 `git status` 或重开工作簿读回核对；
  要可靠落盘就用 ExcelJS 直接写文件，并告知 RJ 重新打开文件才能看到最新值。
- **需求表列位固定 10 列**：1 编号 / 2 域 / 3 描述 / 4 来源 / 5 时间 / **6 状态** / 7 交付物 /
  8 验证 / 9 提交 / 10 备注；「统计与说明」页是标签在第 1 列、值在第 2 列。
  2026-11-24 曾按 11 列写，整行右移一格把交付物与备注覆盖掉，事后按正确列重写才修回。
  改完用 `getRow(r).values` 逐列打印核对，别只看 `writeFile` 没报错。

## 机柜 U 位口径（2026-11-25 RJ 裁定，改动前必读）

- **同机柜 U 位重叠是 error，不再是 warn**。旧理由「理线架占位」不成立：理线架/盲板本身也占 U，
  同 U 的两台设备物理上装不下，上架图会画成两块叠一起。设备未指定机柜也是 error。
- **占用判定唯一实现在 `packages/core/src/rack-slot.ts`**（`rackConflicts` / `findOccupant` /
  `placeDevice` / `unplacedDevices`），校验、Web 上架图视图、上架图表单共用，不许再写第二套。
- **必须枚举全部配对**，不能「按 u 排序只比相邻两台」——后者漏掉被夹在中间的重叠
  （A 占 U1~U3 / B 占 U2 / C 占 U3 时 A-C 查不出），也说不出重叠的是哪几 U。相邻不算重叠。
- **没有机柜的设备必须被点名**（上架图顶部「N 台设备没有机柜」区）。上架图按 rack id 取设备，
  取不到就整台不画，页面没有任何异常——用户只会以为「我加的服务器没了」。删机柜时把设备的
  `rack` 置空，不要留死 id。
- **录入侧就挡住，不等导出**：表单无保存按钮、即时写回，所以写回前先判「放得下吗」。
  新增设备自动找最低可用 U（旧默认 U1，第二台起必然重叠）；手改 U 位被占则拒绝落库并说明被谁占。
  U 位/高度输入用草稿 + 失焦提交（逐键写回会在多位数上打架）；onBlur 里读 `currentTarget.value`，
  别读 state 草稿——同一帧内输入即失焦时闭包里还是旧值，会静默不提交。
- 有冲突时禁用 Excel 导出：`fillRackSheet` 的 `mergeCells` 争用同一批单元格会直接抛错。

## 当前版本状态

v1 网络域已完成（core 四渲染器 + Web 四视图 + CLI + 多项目 + 拖拽布局）。
交换机配置域：`core/src/switch/` 五厂商默认标准配置生成器已覆盖管理平面/AAA/SSH/SNMPv3/VLAN/二层防护/M-LAG/端口/路由及 VLAN 网关（VRRP 或中兴 anycast、DHCP relay）；CLI 与 Web 均已接入单台意图和地址池 + 设备组批量规划。未使用物理端口默认逐口显式 `shutdown`。仍未实现 NQA/BFD、IPv6 路由和复杂上下联的自动展开。

## 设备与命名约定（RJ 明确要求，改动前必读）

- **服务器主机名必须全小写**：实现于 `core/src/hostname.ts`；YAML 里写大写判 error 并给出改后写法，表单输入即转小写、失焦再规整。结构 `<角色><序号>-<机柜>-<U位>-<机房>-<站点>`（LLD-A 实证 `master1-a01-01u-101-xx`）。
- **交换机名不受小写约束**：沿用 `<角色>[-<用途>]-<组>.<序号>`（`dc-ASW-1.1`），大小写有含义；名字里的角色与 `device.role` 不一致时告警。
- **设备角色 `Device.role` 与 `type` 正交**，目录在 `core/src/catalog.ts`：
  - 交换机：Y云 缩写 CSW/PSW/ISW/ASW/OGSW/OSW/OASW/SSW（`switchConfigured: true`）+ LLD-C 规划层角色 MASW/VASW/StorSASW/StorCASW/BMASW/PlatformSecASW/TenantSecASW/AI-SW/BR（`false`，无配置规则）；
  - 服务器：master/network/nfv/xgw/compute/aicompute/bm/bmgateway/ebs/efs/oss；安全设备按 LLD 功能组件分域（egress-fw/dx-fw/mgmt-fw/ops-fw/waf/bastion/log-audit/vuln-scan/hsm…）。
  - 角色不是封闭枚举：清单外只告警，不阻断（LLD-A 用 `xgw`、LLD-C 用 `network`，项目间叫法有差异）。
- **型号只收真实来源**：三份真实 LLD（LLD-C / LLD-A / LLD-B）+ 厂商官方规格（华为 CloudEngine 硬件清单、H3C 产品目录、迈普 S5830 数据表、中兴 5960X 规格页）。高度无出处就留空，宁缺不猜；型号是自由字符串，下拉支持手填。
- **规划角色 → 配置角色的映射机制已交付，但映射表为空**：`switch-role-map` 支持 YAML 映射、冲突与缺项判定；表填好前，生成交换机配置仍需在意图文件里写 `role + plane + aswKind`，不按角色名猜平面。

## 交换机配置域的硬约束（后续改动必读）

- **配置平面是装配单位（2026-11-25 起）**：段落由 `switch/config-planes.ts` 的目录 + `composePlanes` 决定输出与否，
  写出层按清单裁剪，不再无条件全量输出。改段落必须同步登记目录，`config-planes.test.ts` 会读生成器源码比对，
  漏登记则该段永远无条件输出、裁剪对它静默失效。三条连带规则：
  1. 生成器收尾前必须 `w.endPlanes()`——裁剪状态持续到下一个 section，而空段辅助函数会提前 return
     不调 section，最后一个被裁的段之后若全是空段就没人解封，**文件尾的待补充清单会被整段吞掉**（已踩过一次）。
  2. 文件头「覆盖 / 不含」是延后求值（`CfgWriter.defer`），按实际出现的段落生成；照计划写会出现
     「覆盖里有、正文没有」。
  3. 组合推断只认已录数据，不按角色名猜能力（routing 看 ospf/bgp 是否 enabled）。
- **角色复用 `roles` 取 VLAN 并集，唯一实现 `best-practice.vlansForRoles`**：额外角色要用**自己的默认平面**
  查归属规则（ISW 的规则挂 `biz-outer`，沿用主角色的 `mgmt` 会命中为空——并集看似生效实际一个没并入）。
- **派生（`switch/derive.ts` + `rdesign derive`）只搬事实、只推唯一解，地址一律报缺**：
  `loopback.ip`、M-LAG 对里各台的 VLAN-IF 实地址、OSPF 互联地址**不得自动分配**——
  这三项在真实规划里是人工排好的固定值，按池顺序分配在 48 台项目上必然与甲方原表错位，
  而错位的 loopback 会改掉 BGP router-id 与 iBGP 邻居。报缺会进 `collectMissing` 被点名，编的值只会静默配错。
- **成对只认名字 `<前缀>.<序号>`**（不看机柜相邻、不看型号相同）：配错对会把两台独立接入交换机
  配成 M-LAG，故障域反而变大。`plane`/`aswKind` 多解时跳过该设备，**不取第一个槽位**。
- **拿不到互联地址时 `ospf.enabled: false`**：`parseSwitchIntent` 规定 enabled 必须带 `interlinkIp`，
  否则文件读回即 error。宁可少一段路由，也不产出过不了自身校验的文件。
- **示例项目的数据必须自洽**：`structure: triple-fused` 只能配 `plane: mgmt` 的 ASW；
  端口名必须落在型号面板内（CE6881-48S6CQ 是 48×10G + 6×100G → `10GE1/0/1..48` / `100GE1/0/1..6`，
  没有 `GE1/0/49`）。2026-11-24 派生上线时这三处错误全被它抓出来，`rdesign switch` 曾整批拒绝生成。

- **结构维度不能省**：VLAN 集合由（结构 triple-fused/dual-separated/triple-separated, 角色, 平面 mgmt/biz-inner/storage/biz-outer/oob, ASW 用途 compute/stor-mgmt/stor-service）共同决定，禁止再引入“万能 VLAN 清单”。三网分离的管理网 ASW 只有 89/91，存储 VLAN 配上去就是错。
- **最佳实践参数提供可编辑默认值**（RJ 最新确认）：BGP AS、业务 VLAN、OSPF 互联 VLAN、M-LAG 域号等可按当前 baseline/profile + version 预填；创建规划时把取值写入项目/意图，用户修改后不得被自动推导覆盖。默认值须标明来自最佳实践，并继续做重复、冲突和邻居关系统校验；客户甲的 4063 等真实项目取值只用于对应项目导入或示例，不作为全局默认。IP 地址、口令等仍需由规划提供，禁止编造。
- **VLAN 92 只在 ASW 与 ISW 复用（`collapsed: true`）时才进 ISW**；默认 ISW 只有 99/100/905/909。两套上线配置实证。
- **VLAN 909 = 对象存储网关业务外网 IP**，平面 `biz-outer`，由 ISW 终结，不属存储平面。
- **路由模型固定**：M-LAG 横连的互联 VLAN 跑 OSPF（p2p，只宣告 loopback 与互联地址）→ loopback 建 iBGP → 上行直连口建 eBGP；接入交换机两者都要。
- **命名有规范但不强改**：`<角色>[-<用途>]-<组>.<序号>`；历史写法可解析并提示，`ASW-Storage` 语义不明直接报错，不猜用途。
- 原始资料含真实口令与 token（客户甲存储地址规划里），**原始文件不得放进仓库**（git 历史不可删）；规则见 `docs/规划数据与口令处理-v2.md`。
- **改生成器必须同步全文快照并逐行读 diff**：`packages/core/test/golden-switch/*.cfg`，改完跑 `npm run test:update -w @rdesign/core`。快照固定的是“当前实现的输出”，不是“配置正确”的证明，无脑刷新等于固化缺陷。
- **产物口令明文，不加密不脱敏**（2026-11-23 RJ 定调）：导入的口令原样进意图，生成配置时明文写进命令（华为 `authentication-mode sha cipher <口令>`，`cipher` 是 VRP 参数名）。**不要再做“已提供/未提供”替身注释或掩码**——配置要能直接粘到设备上。缺口令时省略 `cipher` 参数（命令仍合法）+ 清单点名，不生成 `cipher <待补充>`。快照里的 `xxxxxx` 是因为测试装置进 git，属测试数据规约，不是产物脱敏。
- **角色映射表在 `core/src/switch/role-map.ts`，表是空的**：`VASW/StorSASW/BMASW/AI-SW…` 等角色一律报 `not-a-config-role`，等 RJ 给对应表后填 `role-map.yaml` 即生效。禁止按角色名猜平面。

## 规划数据前置工具（2026-11-23 A 档新增，改动前必读）

- **敏感值自查只读、默认不阻断**：`rdesign scan` 只报「有没有、在第几行」，不产副本、不改原文件、不做替换；默认退出码 0，`--strict` 才在命中时 exit 1（`--allow` 保留兼容）。
- **敏感列识别不能省**：真实表列名是「操作系统用户名/密码」，单元格只有 `root/xxxx` 裸值，纯内容匹配抓不到。`sanitize.ts` 内容规则 + `detectSensitiveColumns` 表头列识别，`sanitize-xlsx.ts` 把工作表摊成行复用同一套规则（两处各写一套必然漂移）。
- **报告可入库**：只给行号/列号/字段名/固定掩码，不含原值。
- **参考核对不读敏感行**：`reference-config.ts` 只解析 `sysname` / `vlan batch` / `Vlanif` / `ospf` / `bgp`，口令与团体名根本不进内存。
- **VLAN 1 不算「未声明」**：默认 VLAN 不需要也不应出现在 `vlan batch`，否则每台设备都会假阳性。
- **`--from-name` 用宽松切词取角色**，不用 `parseHostname` 全量校验：`ISW-MGMT-1-M01-42U` 这类带机房 U 位的名字用严格解析一律失败，等于放弃核对。
- **新测试必须串进 `npm test`**：`test/docs-consistency.test.ts` 会拦（同时校验文档里引用的仓库路径、`PROJECT_LEVEL_PARAMS` 字段名、README 命令是否存在于 CLI）。

## B 档工具（2026-11-23 夜间新增）

- **参考核对的 `noOverlap` 语义**：应终结集合与实际集合完全不交叠 → 单列「需人工判定」，**不计入不一致数**。判据只看交集是否为空，不看设备名、不推断平面。实证：39 份真实配置修正后 0 差异、4 份需人工判定（`ISW-MGMT-1/2` 只有 4001/4063，`ISW-ServiceAGG1/2` 只有 4063）。
- **汇聚型 ISW 也不终结业务 VLAN**（`ISW-ServiceAGG` 实证）——规则缺口比“只有管理平面 ISW”更大，未建模，别按接入型 ISW 的期望集合去要求它。
- **工作簿探测先于导入**：`rdesign inspect` 只说每列猜成什么、依据、置信度，不产出导入结果。表头关键词必须按特异性排序（地址/IP/网关/掩码/网段优先于 VLAN），否则 `MGT(vlan8)地址` 会猜成 VLAN；同族归并（整数族/文本族）避免满屏无意义告警。


## LLD 渲染器（2026-11-23，架构第 1 步）

- `renderers/lld.ts` + `rdesign lld`：九张表，列名以 LLD-C为基准，钉成快照。
  改列名要同时改测试——甲方按列取数，改一个就错位。
- **缺值必须分三类报**：`model`（模型无此字段）/ `intent`（无配置意图或该类型无配置模型）/ `project`（没填）。
  `LLD_MODEL_GAPS` 里的列，测试断言每格必为 `<待补充>`，防为了表格好看手填。
- **`—` 与 `<待补充>` 不可混用**：语义不适用标 `—`（OSPF 行的 BGP AS、trunk 链路的 VLAN、PSW 的 VLAN 列），
  适用但无数据标 `<待补充>`。混用会让误报把真缺口淹掉。
- **条目数自检**：设备清单 == `Project.devices`、两接线表合计 == 非悬空链路数；不符直接抛错不产出文件。
- **OSPF 互联地址在 `routing.ospf.interlinkIp`，不在 `ports.l3Links`**：对端配对候选集必须两处都收，
  只收 l3Links 会让写了 interlinkIp 的设备永远配不上对端，表里全变 `<待补充>`。
- **`collectMissing` 只在该角色终结 VLAN 时才要求 `vlans`**：PSW/OSW 的 `vlansFor` 为空（汇聚只做二层透传），
  无条件要求即误报，会让人去补本不该存在的 VLAN。
- 意图靠 `hostname` 精确匹配设备名（交换机名大小写有含义，不做容错）；`deriveIntents` 仍未实现。

## 规划数据模型（2026-11-24 第 2 步，改动前必读）

- `Project.networks`（`NetworkSegment`）是网段规划唯一数据源：plane / vlan / cidr / gateway / usage / terminatedBy。
  **`terminatedBy` 显式写设备名，不按角色猜**——VLAN 908 在两份真实规划里说法不一致，猜就会把网关配到错设备。
- `Device` 补 `sn` / `hardware` / `bmc` / `ips`；`Rack` 补 `datacenter` / `room`。
  **机房是独立一层（2026-11-25）**：`Region → AZ → 机房 → 机柜 → 设备`。`Project.datacenters` 是目录，
  机柜上存机房**名**（`Rack.datacenter`，引用键，同 AZ 内唯一）不存 id；分组 / 改名 / 删除只在
  `core/src/site.ts`（`datacenterGroups` / `renameDatacenter` / `removeDatacenter`），Web 表单与上架图共用。
  机柜卡里不许再出现「机房」输入框——逐柜填会把同一机房写成三种写法、改名漏改就多出一个机房。
  房间号仍逐柜。`mgmtIp` 与 `ips.mgmt` 同时出现且不同 → error。
- 平面枚举在 `plane.ts`，IPv4/CIDR 判定在 `ip.ts`（通用函数叫 `parseIpCidr`，避免与 switch/plan 的业务 `parseCidr` 撞名）。
  校验、LLD、交换机规划三处共用，**禁止再写第二套 `ipToInt`**。
- `LLD_MODEL_GAPS` 现为空对象；`networks.test.ts` 断言示例项目 model 类缺口为 0，
  防止把新列写死 `TODO` 再塞进缺口清单蒙混过去。
- 仍未做：`deriveIntents(project)`（意图仍手写 + 精确主机名匹配）、Web 表单录入台账与网段（当前只能改 YAML）。

后续路线：服务端持久化（MySQL）、多用户认证、Docker Compose；v2 环境检查；LLD 的 Excel 与 Word 两版都已落地
（docx 不含上架图，宽表自动 A3），模板自定义未做。

## LLD 双格式（2026-11-24 交付，改动前必读）

- **两版一套数据**：表内容都取 `buildLldTables`，说明页文字都取 `buildNotesBlocks`
  （`renderers/lld.ts` 里从原 notesSheet 抽出来的块：title/section/kv/table/spacer）。
  改口径只改 `buildNotesBlocks`，别在 `lld-docx.ts` 里另写一段文案。
- **docx 只从子路径 `@rdesign/core/lld-docx` 引**，不进 core 根入口：否则 Vite 会把 docx 拖进浏览器包。
- **列数 > 18 自动 A3 横向**（服务器信息表 25 列、按角色明细 20 列）；A4 横向下每列约 10mm，
  `10.10.0.11` 会中间折行，照折行表抄地址就会抄错。
- **docx 的 pgSz 自己会交换宽高**：传 `width:短边 height:长边` + `orientation: landscape`；
  按"横向宽=长边"传会被换回去（A4 节曾写成 11760×16632 标 landscape）。
- **docx 不含上架图**，说明页写明「上架图见同名 xlsx」——这是唯一一处两版内容不同的地方。
- 测试 `lld-docx.test.ts` 手解 zip + `zlib.inflateRawSync` 核行数/表头重复/缺口底色/纸张；
  加不加解压库的取舍写在测试头注释里。

## 连线表口径（2026-11-23 RJ 要求对齐 LLD）

- **唯一出处是 `buildWiringTables(project)`**（`renderers/lld.ts`）：web 视图、`renderLinksCsv/Markdown/Xlsx`、
  LLD 的「服务器接线表/交换机接线表」全都走它。渲染器只换格式，**不得重新决定列**。
- **`renderLinksXlsx` 现在是三张工作表**（服务器接线 / 交换机接线 / 辅材汇总），版式复用 `writeLldTable`。
  改动这里必须同时跑 golden（CSV 表头逐字等于 LLD 列、两段合计 == 非悬空链路数、汇总根数 == 同一数）。
- **悬空链路不进表，但必须点名条数**：视图横幅 + CSV/MD 末尾注记。否则「共 N 条」而表里 N-x 行，
  会被当成渲染丢数据。
- 服务器/存储固定放左列。
- **两张接线表只列施工需要的四项**（RJ 2026-11-24 定稿）：连线关系（两端设备/机柜/U 位/端口）、
  **线缆类型**、**长度(m)**、两端标签。**禁止再把 VLAN 列加回来**，也**不设「所属平面」列**：
  - VLAN 在甲方表里写在平面表头（管理网 bond vlan 89,91 / 业务内网 vlan 92 / 业务外网 vlan 99,100 /
    存储 bond / 带外 BMC），一条 bond 承载两三个 VLAN，链路级单值写不下；
  - 平面一度被用来替代 VLAN，同日收回：trunk 跨平面透传，标任一平面都错，而标 `—` 又与「未填」混淆。
  - VLAN 归属仍在「按角色设备明细」的 VLAN / VLAN数 与配置意图；链路 `Link.vlan` 只喂配置生成
    （`derive.ts` 推 pvid、`vendors/huawei.ts` 推 VLAN 集合），不进交付表。
- **线缆类型写采购品名**（`cables.ts`）：接线表要拿去布线和报料，写「光纤 / DAC」这类简称没法下单。
  `Link.media`（`MPO-OM3` / `MMF-OM3` / `SMF-OS2` / `CAT6` / `CAT5E` / `DAC` / `AOC`）经 `cableOfMedia`
  映射到目录里的规格全称；**认不出的写法一律报缺，不猜最像的那个**——`CAT6A`/`超六类` 故意不归到六类
  （10GBASE-T 可用距离不同，归错就按六类备料）。归错比报缺更糟：报缺有人补，归错是买回一堆用不上的线。
- **长度是规格长度，不是实测值**：`Link.lengthM` 存实测（U 位算的直线距离一律不采用），表里「长度(m)」写
  `skuLengthOf` 向上取到的有货档（3/4/5/…/65m），差额进备注（`实测 1m，按 3m 规格领料`）；
  超 65m 写「需定制」，未勘测写 `<待补充>` 并进缺口清单，**不做「按机柜位置估算」**。
  向上取而非四舍五入：不够长就是废线，多一米还能盘在柜里。校验拦 `<=0` 与 `>10000`。
  示例项目 lk-4 故意留空，验证缺值走报缺而不是补数。
- **辅材汇总（`buildCableBom`）单独一张表**，按「线缆类型 × 规格长度」统计根数，就是甲方每张接线表
  底部的「小计项」。不照抄 SUMIF：长度列既当条件又当连接键，公式引用改一行就静默算错。
  未归类 / 需定制 / 长度未勘测的行各自单列，**不并入同类数量**——并进去等于把缺口藏进采购单。
  `assertLldConsistent` 增一条：汇总根数 == 有效链路数。三张表共用 `wiringEntries` 一层线缆解析，
  两边各算一遍必然出现「表里写 LC-LC、汇总按 MPO 计根数」。
- **速率决定线缆容量**（`speedOfPort` 从端口名推）：双工 LC 带不了 100G（芯数不够，不是距离），
  10m 无源 DAC 超 7m，CAT6 在 10GBASE-T 上只有 55m。三类都进 `validateProject` 的 warn。
  两端速率不一致（10G↔100G）定 warn 不定 error：4×25G 拆分时一端 100G 对四条 25G 合法。
- 接线表不需要配置意图（只依赖设备/机柜/链路）；`lld.test.ts` 断言「传意图不改变接线表行」。

## 文档体系（2026-11-24 定）

三份文档分工，别互相替代：

| 文档 | 回答什么 | 更新时机 |
|------|----------|----------|
| `RDesign-交接文档.md` | 现在是什么状态、怎么操作 | 功能或行为变化 |
| `docs/软件设计文档.md` | 为什么这么设计、为什么不选另一种 | 架构取舍变化 |
| `docs/需求跟踪表.xlsx` | 要做什么、做到哪一步 | 每完成/否决一项需求 |

- 需求表**不删行**：不做的改状态「暂缓」并在备注写理由，保留否决依据，避免半年后重开同一个讨论。
- 状态以需求表为准；设计与实现不一致时，以设计文档里的取舍说明为准，再回头改实现或改文档。
- `docs-consistency.test.ts` 现在校验 README / 交接文档 / 设计文档三份的路径真实存在。
- **注释风格**：模块头写「为什么这样、代价是什么」，关键分支写「不这么写会出什么错」（如「无向分组，否则 A→B 与 B→A 两条线仍重叠」）。不逐行解释代码在做什么——那是代码本身。

## v2 环境配置检查域（2026-11-25 新增，改动前必读）

- **分工红线：采集在 bash、判定在 core**。采集脚本跑在客户机上，只读、不写文件、不改配置、不装包；
  判定全部在 `core/src/env/rules.ts`。不要把规则写进 shell（不可单测、每加一条就要上客户机改脚本），
  也不要把采集搬进 core（违反零 Node 依赖）。
- **字段缺失 = 未采集，绝不等于通过**。规则用 `requires` 声明依赖，缺路径落 `not-collected`，
  报告单列一节且不计入通过。结论顺序 **blocked > incomplete > warning > ok**，`incomplete` 高于 `warning`。
  新增规则必须同步在 `test/env.test.ts` 补正反例，并保证 `requires` 路径在示例采集文件里存在。
- **采集脚本三条防崩**（都是实测踩出来的，不要"简化"掉）：字节换算走 `to_gib` 校验纯数字
  （`$((x / n))` 里 x 为字符串时 `set -u` 会让脚本直接退出）；`df` 只收列数严格匹配的行，
  契约侧再校验挂载点以 `/` 开头（防串位把 `44% /` 当挂载点）；空数组统一写 `${arr[@]+"${arr[@]}"}`
  （CentOS 7 的 bash 4.2 会把它当未定义变量退出）。
- 改采集契约字段名要同时改 `env/types.ts`、`collect-env.sh`、`examples/env-facts.sample.json` 三处。




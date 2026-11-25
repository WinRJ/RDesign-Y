# LLD、连线表与规划数据前置工具细则

> 从 MEMORY.md 拆出（2026-11-25）。动 `renderers/lld*.ts`、`renderers/links.ts`、`cables.ts`、`sanitize*`、`inspect`、`reference-config` 之前读。

## LLD 双格式

- **两版一套数据**：xlsx 与 docx 的表内容都取 `buildLldTables`、说明页都取 `buildNotesBlocks`（`renderers/lld.ts`），改口径只改 `buildNotesBlocks` 一处，别在 `lld-docx.ts` 里另写文案。
- **docx 只从子路径 `@rdesign/core/lld-docx` 引**，不进 core 根入口，否则 Vite 会把 docx 拖进浏览器包。
- **列数 > 18 自动 A3 横向**：A4 横向下每列约 10mm，`10.10.0.11` 会中间折行，照折行表抄地址就抄错。docx 的 pgSz 自己会交换宽高（传 `width:短边 height:长边` + `orientation: landscape`）。**docx 不含上架图**，说明页写明「见同名 xlsx」。
- **列名以 LLD-C（39 sheet）为基准钉成快照**，改列名要同时改测试——甲方按列取数，改一个就错位。
- **缺值必须分三类报**：`model`（模型无此字段）/ `intent`（无配置意图）/ `project`（没填）。`LLD_MODEL_GAPS` 里的列，测试断言每格必为 `<待补充>`，防为了表格好看手填。
- **`—` 与 `<待补充>` 不可混用**：语义不适用标 `—`（OSPF 行的 BGP AS、trunk 链路的 VLAN、PSW 的 VLAN 列），适用但无数据标 `<待补充>`。混用会让误报把真缺口淹掉。
- **条目数自检**：设备清单 == `Project.devices`、两接线表合计 == 非悬空链路数（`effectiveLinks`），不符直接抛错不产出。
- **OSPF 互联地址在 `routing.ospf.interlinkIp`，不在 `ports.l3Links`**：对端配对候选集必须两处都收，只收 l3Links 会让写了 interlinkIp 的设备永远配不上对端。
- **`collectMissing` 只在该角色终结 VLAN 时才要求 `vlans`**：PSW/OSW 的 `vlansFor` 为空（汇聚只做二层透传），无条件要求即误报。
- 意图靠 `hostname` 精确匹配设备名（交换机名大小写有含义，不做容错）。
- 机房/房间号取自 `roomOf(project, rack)`，**不要再读 `rack.room`**（仅迁移兜底）。

## 连线表

- **唯一出处是 `buildWiringTables(project)`**：web 视图、CSV/Markdown/Xlsx、LLD 两张接线表全走它，渲染器只换格式、不得重新决定列。
- **只列施工四件事**（RJ 2026-11-24 定稿）：连线关系 / **线缆类型** / **长度(m)** / 两端标签。**禁止加回 VLAN 列**（写在平面表头，一条 bond 承载两三个），**也不设「所属平面」列**（trunk 跨平面透传）。
- **线缆类型写采购品名**（`cables.ts`）：写「光纤 / DAC」没法下单。**认不出的写法一律报缺，不猜最像的那个**（`CAT6A`/`超六类` 故意不归到六类）。
- **长度是规格长度不是实测**：`Link.lengthM` 存实测，表里写 `skuLengthOf` 向上取到的有货档，差额进备注；超 65m 写「需定制」，未勘测写 `<待补充>` 并进缺口清单，**不做「按机柜位置估算」**。
- **辅材汇总（`buildCableBom`）单独一张表**，按「线缆类型 × 规格长度」统计根数；未归类/需定制/未勘测的行单列、**不并入同类数量**；`assertLldConsistent` 校验汇总根数 == 有效链路数。
- **速率决定线缆容量**（`speedOfPort`）：双工 LC 带不了 100G，10m 无源 DAC 超 7m，CAT6 在 10GBASE-T 只有 55m，进 warn；两端速率不一致定 warn（4×25G 拆分合法）。悬空链路不进表但**必须点名条数**。
- 悬空链路/dangling 计数一律用 `effectiveLinks(project).length`，不是 `project.links.length`。

## 页面/导出的接线表以交换机为主体（2026-11-26，动连线表前必读）

- **页面与 CSV/Markdown/xlsx 一律走 `buildSwitchWiring(project)`**（`renderers/lld.ts` 唯一实现），一台交换机一块；
  **不再出「服务器接线表」**：服务器进「对端设备」列。因为服务器在连线关系里永远是被动的对端，
  它接哪台交换机、哪个口只有从交换机侧才确定；两处各写一次同一根线会变成两份互相矛盾的施工依据。
- 块标题写交换机名 / 角色 / 机柜-U位 / 条数；行内 12 列（`SWITCH_CENTRIC_COLUMNS`），
  本端（交换机名/机柜/U位）放标题，别每行重复。
- 进块条件：**链路至少一端是交换机**，从两端各看一次、只让「本端是交换机」那侧进块。
  交换机↔交换机两块各一行（本端端口不同，两端都要施工）；`switchToSwitch` 解释「行数 > 链路数」，
  **辅材汇总仍按唯一链路计**，不按块内行数计。
- 行序「对端机柜 → 对端U位 → 对端设备 → 本端端口」（布线按柜走），块序按机柜 → U 位 → 名，序号每块从 1 重编。
- **三类缺口必须点名**：悬空链路（`dangling`）、没有任何链路的交换机（`switchesWithoutLink`，
  按块分组后它整台不显示）、两端都不是交换机的链路（不在任何块里，辅材汇总仍算，空态提示）。
- **LLD 侧不动**：`buildWiringTables` / `buildLldTables` 仍按甲方模板出「服务器接线表 / 交换机接线表」两张，
  列名钉成快照。页面与 LLD 分组口径不同是有意的，行内取值同源（`wiringEntries` / `resolveLinkCable`）。
- 导出细节：CSV **多一列「交换机」**（Excel 打开时注释行会丢，否则认不出归属）；
  Markdown 每交换机一节；xlsx 一台交换机一张工作表，`sheetNameOf` 截断 31 字、过滤 `: \ / ? * [ ]`、
  大小写不敏感去重；没有交换机时补一张空接线表，避免文件只剩辅材汇总看着像导出失败。
- `writeLldTable` 收的是 `TableLike`（名字/列/行）而非 `LldTable`，因为分块表没有固定 sheet key；
  别为它放宽 `LldTable.key`，否则 manifest 的 `Record<LldDataSheetKey, number>` 自检索引会散。
- 测试：`switch-wiring.test.ts` 11 项。注意「标签本端」对应 LLD 服务器表的「标签-交换机侧」，
  「标签对端」对应「标签-服务器侧」，方向相反，别比错列。

## 规划数据前置工具

- **`rdesign scan` 只读、默认不阻断**：只报「有没有、在第几行」，不产副本、不改文件、不做替换；`--strict` 才 exit 1。
- **敏感列识别不能省**：真实表列名是「操作系统用户名/密码」，单元格只有 `root/xxxx` 裸值，纯内容匹配抓不到。`sanitize.ts` 内容规则 + `detectSensitiveColumns` 表头列识别，`sanitize-xlsx.ts` 把工作表摊成行复用同一套规则（两处各写一套必然漂移）。
- **参考核对不读敏感行**：`reference-config.ts` 只解析 `sysname` / `vlan batch` / `Vlanif` / `ospf` / `bgp`，口令与团体名根本不进内存。
- **VLAN 1 不算「未声明」**：默认 VLAN 不需要出现在 `vlan batch`，否则每台设备都假阳性。
- **`--from-name` 用宽松切词取角色**，不用 `parseHostname` 全量校验：`ISW-MGMT-1-M01-42U` 这类带机房 U 位的名字严格解析一律失败，等于放弃核对。
- **`noOverlap` 语义**：应终结集合与实际集合完全不交叠 → 单列「需人工判定」，**不计入不一致数**。判据只看交集是否为空，不看设备名、不推断平面。**汇聚型 ISW 也不终结业务 VLAN**（`ISW-ServiceAGG` 实证）——规则缺口比「只有管理平面 ISW」更大，未建模，别按接入型 ISW 的期望集合去要求它。
- **工作簿探测先于导入**：`rdesign inspect` 只说每列猜成什么、依据、置信度，不产导入结果。表头关键词按特异性排序（地址/IP/网关/掩码/网段优先于 VLAN），否则 `MGT(vlan8)地址` 会猜成 VLAN；同族归并（整数族/文本族）避免满屏无意义告警。
- **原始资料含真实口令与 token，原始文件不得放进仓库**（git 历史不可删）；规则见 `docs/规划数据与口令处理-v2.md`。

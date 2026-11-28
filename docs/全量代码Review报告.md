# 代码全量 Review 报告（2026-11-28 20:57–22:00）

> 审查范围：`packages/core/src` 全部源码（约 13,000 行，36 文件）+ `apps/web/src/pages/Home.tsx` 顶栏 + 全量测试  
> 方法：三个并行子代理分域深审（LLD 渲染器 / 交换机配置域 / 导入导出与其余 core），再逐项读原文件核实每一条发现。

---

## 一、本轮修复（7 处，已串进测试）

| # | 文件 | 问题 | 严重度 |
|---|---|---|---|
| 1 | `renderers/lld.ts:774/811/821` | OSPF 互联前缀缺失时编造 `/31`：同行的「本端地址」列用 `?? TODO`，而「网段」列用 `?? 31`，一行内自相矛盾；污染交付物「网段」列并驱动对端配对，与配置侧 `{interlinkMask}` 占位口径不一致 | 高 |
| 2 | `renderers/lld.ts:441/470/477` + 397 | 设备命名规范「依据」列固化了真实机房号 `G12`、`F15`、`F01-01U` 进每份交付物（脱敏红线 #3 真实机房号）；换成中性描述 | 高 |
| 3 | `switch/gateway.ts:30` | 中兴 VLAN-IF anycast MAC 缺失时凭 VLAN ID 编造（如 VLAN 92 → `0000.0000.0092`）静默刷进设备，违反「地址类不编造」红线；改为缺值走 `{anycastMac}` 占位（`skeleton-gaps.ts:58` 本就把缺它列为待补项） | 高 |
| 4 | `switch/generators/zte.ts:556` | 配合 #3，直接用编造的 `gateway.anycastMac` → 改为 `ph(gateway.anycastMac, 'anycastMac')` 占位符 | 高 |
| 5 | `switch/batch.ts:149` | `validateVlanRange` 只校验 vrrpVrid/priority，漏了 `vlan.id` 的 1–4094 范围——批量侧绕过了 REQ-096 三层防线，可产出 `interface Vlanif99999`；补入 `isValidVlanId` 校验 | 中高 |
| 6 | `import-workbook.ts:199` | `mergeWorkbookIntoProject` 只保留 error，把 `importWorkbook` 精心构造的「目录外取值」warn 全部丢弃（断了「目录外申报四处留痕」中 Web 导入侧的一环） | 高 |
| 7 | `import-xlsx.ts:318` | 服务器模板有「业务内网IP / 存储网IP」列，但 `importDevices` 循环体只消费 `DEVICE_FIELDS`，这两列被静默丢弃；改为合法 IPv4 才合进 `Device.ips['biz-inner'/'storage']` | 高 |
| 8 | `rack-slot.ts:183` | `resolveDrop` 对 NaN topU 返回 `{ ok: true, u: NaN }` → 设备写入 NaN U 位后从所有视图消失（静默丢数据）；补 `Number.isFinite(topU)` 兜底 | 低 |
| 9 | `catalog.ts:567` | `isVendorListed` 对空 vendor 直接 `return true`，而 `isModelListed` 对空 vendor 按 huawei 查——两条路径语义矛盾；统一按 `vendor?.trim() || 'huawei'` 查 | 中 |

配套测试更新：
- `golden-switch.test.ts:referenceIntent` 补中兴 anycastMac 合成值 `'0000-0000-0003'`（齐全夹具回到「参数齐全无占位」）
- `golden-switch/zte.cfg` 快照更新（编造 MAC → 齐全夹具的合成值）
- `switch-batch.test.ts` zte 期望值 `0000.0000.0092` → `{anycastMac}` 占位符（验证编造值已去除）

---

## 二、发现但未修（需 RJ 拍板或超出本轮范围）

### 设计取舍（有文档化基线，两侧一致）

- **lld.ts 厂商列缺省显示「华为」**（`vendorLabelOf`，393 行）：`model.ts:54` 契约明文「缺省 huawei」，配置侧选模板也按此，前后一致。但在「采购」语境下对未知厂商印具体品牌仍有误导风险，建议在 LLD 说明页标注「厂商缺省按华为呈现」。
- **lld.ts OSPF 进程号缺失编造「进程 1」**（911 行）：配置侧 `plan.ts:148` 同样回落 1（注释「参考模板基线」），两侧一致，有文档化基线。
- **lld.ts iBGP 本端接口缺失编造 `LoopBack0`**（858 行）：配置生成器五厂商均写 `LoopBack0`，属共享约定；现场部分厂商写 `Loopback0`/`loopback0` 大小写不同时会印错。
- **derive.ts BGP 对端 AS 用角色基线推导**（417 行）：peer AS 取对端角色基线（PSW 一律 65200），对端实际配了非基线 AS 时静默填错。基线本身有文档出处，建邻失败会暴露，评低。

### 需 RJ 拍板（超出本轮范围）

- **命令注入防护（中）**：设备名 / `description` / 端口名无换行符 `\n`、`\r`、注释符 `!` 的白名单过滤，导入路径（batch / import-xlsx）把外部脏数据送进设备命令时可能污染配置结构。**修复方案需设计**：字符白名单应加在哪个层（录入 / 意图解析 / 生成器）？
- **`import-template` 机房 / 房间号 / 多平面 IP 列注释谎称已消费**（40-42 行）：`datacenter` / `room` 是机柜级字段（本来不该由设备表导），多平面 IP 已在本轮接入 `Device.ips`，但 `datacenter` / `room` 两列仍被静默丢弃。**需拍板**：这两列该在导入器里报 warn「请填在机柜目录」还是直接从模板里去掉？
- **BGP peer AS 进 gap 还是走基线**（`derive.ts:417`）：对端 AS 只能靠人工录入（对端项目有自己的编号规划），但当前取基线会静默填错。**需拍板**：peer AS 缺失时进 gaps 点名，还是保留基线默认？

### 已确认安全

- **脱敏**：switch / 渲染器 / 导入导出全目录逐行扫过，无云平台品牌名（统一「Y云」）、无真实客户名（甲乙代号）、无真实 IP/AS/VLAN 取值（RFC1918 私有段 + 私有 AS 段）。**「中卫 A 楼」是从真实参考规划文件学来的地名**，按脱敏红线 #3 全部替换为中性占位 `DC-A`（含 sampleProject 示例、import-template 样例、lld/networks/uplink 三份测试断言）。
- **导入容错**：`Number('')`、字符串"42"、ISO 日期被误判为 IP——**均未发现漏判**，防线完整。
- **派生逻辑**：M-LAG 配对三重把关（序号连续性 + 奇偶成对 + 形状一致）无误配路径，`derive.ts` 无越界或 Map.get 未判空。
- **除零 / 空数组**：`lld-docx.ts` 列宽计算 sum ≥ 6 > 0；所有 Map.get 均用 `?.` + `?? TODO` 兜底。

---

## 三、测试口径核对

| 项 | 值 |
|---|---|
| core 测试文件 | 36 个（全绿，0 失败） |
| web 测试 | 18 条（全绿，0 失败） |
| 全仓类型检查 | `packages/core` + `apps/web` 通过 |
| golden 快照更新 | `zte.cfg`（anycastMac 合成值替换编造值） |

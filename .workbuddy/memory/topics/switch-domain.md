# 交换机配置域细则

> 从 MEMORY.md 拆出（2026-11-25）。动 `core/src/switch/`、`best-practice`、`vendors/` 之前读。

## 骨架形态：全平面 + `{字段名}` 占位（2026-11-27，RJ 定）

- **默认 11 个平面全部输出**，`mlag.enabled: false` / `ports.shutdownUnused: false` 除外；只有意图显式给 `planes` 才裁剪。
  推翻了 2026-11-25 的「不涉及整段不落地」：整段消失时分不清「本机不需要」与「生成器没做」。
- **缺值一律写 `{字段名}`**（`placeholder.ts` 是名字唯一真源，`ph(v, key)` 第二参受字面量类型约束）。
  形态小驼峰、可批量替换；`switch-skeleton.test.ts` 断言「命令里的每个占位符都能在尾部清单找到同名项」。
- **清单两节**：`待补充（必备）` 与 `骨架可选`（保留那段才填）。前者参与文件头计数，后者不参与。
- **口令也占位**（`cipher {snmpAuthPassword}`），不再「省略 cipher 参数 + 注释」。理由：骨架不是直刷产物。
- **段顺序必须与 `CONFIG_PLANES` 一致**（调用顺序：ports → routing → gateway → unused），有测试盯着。
- 改生成器仍要逐份读 golden diff；新增占位符要同时在 `placeholder.ts` 登记，否则清单搜不到。

## 配置平面是装配单位

段落由 `switch/config-planes.ts` 的目录 + `composePlanes` 决定输出与否（默认全平面，`planes` 显式才裁剪）。
改段落必须同步登记目录，`config-planes.test.ts` 会读生成器源码比对，漏登记则该段永远无法被 `planes` 裁掉。

三条连带约束：

1. 生成器收尾前必须 `w.endPlanes()`——裁剪状态持续到下一个 section，而空段辅助函数提前 return 不调 section，**文件尾的待补充清单会被整段吞掉**（已踩过一次）。
2. 文件头「覆盖 / 不含」是延后求值（`CfgWriter.defer`）。
3. 组合推断只认已录数据，不按角色名猜能力。

## VLAN 集合

- **结构维度不能省**：由（结构 triple-fused / dual-separated / triple-separated、角色、平面 mgmt/biz-inner/storage/biz-outer/oob、ASW 用途 compute/stor-mgmt/stor-service）共同决定，禁止「万能 VLAN 清单」。三网分离的管理网 ASW 只有 89/91。
- **VLAN 92 只在 ASW 与 ISW 复用（`collapsed: true`）时才进 ISW**；默认 ISW 只有 99/100/905/909。
- **909 = 对象存储网关业务外网 IP**，平面 `biz-outer`，由 ISW 终结，不属存储平面。
- **角色复用 `roles` 取 VLAN 并集，唯一实现 `best-practice.vlansForRoles`**：额外角色要用**自己的默认平面**查归属（ISW 的规则挂 `biz-outer`，沿用主角色的 `mgmt` 会命中为空，并集看似生效实际一个没并入）。

## 路由模型（固定）

M-LAG 横连的互联 VLAN 跑 OSPF（p2p，只宣告 loopback 与互联地址）→ loopback 建 iBGP → 上行直连口建 eBGP；接入交换机两者都要。

## 派生（`switch/derive.ts` + `rdesign derive`）

- **只搬事实、只推唯一解，地址一律报缺**：`loopback.ip`、M-LAG 对里各台的 VLAN-IF 实地址、OSPF 互联地址**不得自动分配**——真实规划里是人工排好的固定值，按池顺序分配在 48 台项目上必然与甲方原表错位，而错位的 loopback 会改掉 BGP router-id 与 iBGP 邻居。报缺会进 `collectMissing` 被点名，编的值只会静默配错。
- **成对只认名字 `<前缀>.<序号>`**（不看机柜相邻、不看型号相同）：配错对会把两台独立接入交换机配成 M-LAG，故障域反而变大。`plane`/`aswKind` 多解时跳过该设备，**不取第一个槽位**。
- **拿不到互联地址时 `ospf.enabled: false`**：`parseSwitchIntent` 规定 enabled 必须带 `interlinkIp`，否则文件读回即 error。宁可少一段路由，也不产出过不了自身校验的文件。

## 型号端口数默认值（2026-11-26）

- `panel.ts` 是华为 / H3C 端口与命名的唯一事实源；`defaultPortsOf()` 先查它，再退到 `model-specs.ts` 的公开规格端口总数（融智通、紫光恒越）。查不到返回 `undefined`，不按型号尾码推端口名。
- 拓扑页在面板未收录但公开规格有端口数时只提示「共 N 口，端口命名未收录」，不生成候选端口；未使用口 `shutdown` 仍以面板为准，缺面板就报缺，不能拿总数拼端口名。

## 最佳实践参数

提供可编辑默认值：BGP AS、业务 VLAN、OSPF 互联 VLAN、M-LAG 域号按 baseline/profile + version 预填，写入项目/意图后用户改的不得被自动推导覆盖；须标明来自最佳实践，并继续做重复、冲突和邻居关系统校验。真实项目取值只用于对应项目导入或示例，**不作全局默认**。IP 与口令仍需规划提供。

## 口令与快照

- **产物口令明文，不加密不脱敏**（RJ 2026-11-23 定）：导入的口令原样进意图、明文写进命令（华为 `authentication-mode sha cipher <口令>`）。**不要再做掩码**。缺口令时写 `cipher {snmpAuthPassword}`（2026-11-27 改）——骨架形态不是直刷产物，占位符比替身注释更能说明缺什么；旧写法「省略 cipher 参数保持命令合法」已废弃。快照里的 `xxxxxx` 是测试数据规约，不是产物脱敏。
- **改生成器必须同步全文快照并逐行读 diff**：`packages/core/test/golden-switch/*.cfg`，改完跑 `npm run test:update -w @rdesign/core`。快照固定的是「当前实现的输出」，不是「配置正确」的证明，无脑刷新等于固化缺陷。
- **示例项目数据必须自洽**：`structure: triple-fused` 只能配 `plane: mgmt` 的 ASW；端口名必须落在型号面板内（CE6881-48S6CQ 是 48×10G + 6×100G → `10GE1/0/1..48` / `100GE1/0/1..6`，没有 `GE1/0/49`）。
- **命名有规范但不强改**：`<角色>[-<用途>]-<组>.<序号>`；历史写法可解析并提示，`ASW-Storage` 语义不明直接报错，不猜用途。
- **角色映射表 `switch/role-map.ts` 是空的**：`VASW/StorSASW/BMASW/AI-SW…` 一律报 `not-a-config-role`；表填好前生成配置仍需在意图里写 `role + plane + aswKind`。

## 未实现

NQA/BFD、IPv6 路由、复杂上下联的自动展开。

# 机房层级、机柜 U 位与上联归属细则

> 从 MEMORY.md 拆出（2026-11-25）。动 `core/src/site.ts`、`rack-slot.ts`、`uplink.ts`、`EditorPanel.tsx`、`RackView.tsx` 之前读。

## 层级与机房

`Region → AZ → 机房 → 机柜 → 设备`。

- `Project.datacenters` 是目录；机柜存机房**名**（`Rack.datacenter`，同 AZ 内唯一）不存 id。分组 / 改名 / 删除只在 `core/src/site.ts`，表单与上架图共用。
- **机柜卡里不许出现「机房」输入框**——逐柜填会把同一机房写成三种写法，改名漏改就多出一个机房。
- `mgmtIp` 与 `ips.mgmt` 同时出现且不同 → error。

## 房间号是机房级（2026-11-25 二次调整）

- 一个机房多个柜时逐柜填同一行号，列表整屏重复、观感极差。故房间号移到 `Datacenter.room`。
- **唯一读路径 `roomOf(project, rack)`**（机房优先、`Rack.room` 仅作迁移兜底），**唯一写路径 `setDatacenterRoom()`**。不要在视图里直读 `rack.room`。
- 机柜行只剩 `机柜名 / U 数`；机房节点出「房间号 X · N 个机柜共用」；遗留逐柜房间号在该行点名待清理（`validateProject` 出两条 warn）。
- **别把房间号加回机柜行**，也别在机柜卡里再加第二个房间号输入口。

## 上架图表单结构

三层节点：AZ 编号独立成节点（+机房 / 删除）→ 机房节点（+机柜 / 删除）→ 机柜行。

- 分组只走 `rackTree`（内部调 `datacenterGroups`，**空 AZ 也成节点**，否则新建 AZ 一刷新就消失）。
- 删 AZ 只走 `removeAz`（摘 AZ 与机房目录，机柜与设备保留、落进「未知 AZ」组）。两页签共用。
- **机柜行不许再有 AZ 下拉**（只剩「未分配机房」的指定机房与「未知 AZ」的 AZ 两个修复口）——机柜归哪个 AZ 由机房决定，再给一个入口就是同一事实两个写入口。

## 机柜 U 位占用

- **同机柜 U 位重叠是 error**，设备未指定机柜也是 error。旧理由「理线架占位」不成立：理线架/盲板本身也占 U，同 U 的两台设备物理上装不下。
- **占用判定唯一实现在 `core/src/rack-slot.ts`**（`rackConflicts` / `findOccupant` / `placeDevice` / `resolveDrop` / `unplacedDevices`），校验、上架图、表单、拖拽落位共用，不许写第二套。
- **缺高度时的默认值走 `defaultHeightOf()`**（2026-11-26）：先取 catalog 已有 `height`（LLD / 官方规格），再退到 `model-specs.ts` 公开规格表；查不到返回 `undefined`，不算 1U 事实。Excel 导入缺高度列时按它预填并在说明里区分「公开规格预填」与「型号未收录暂填 1U」，表单选型号时用它兜底；显式值永远优先，换 U 仍走落位入口。
- **必须枚举全部配对**，不能「按 u 排序只比相邻两台」——后者漏掉被夹在中间的重叠（A 占 U1~U3 / B 占 U2 / C 占 U3 时 A-C 查不出），也说不出重叠的是哪几 U。相邻不算重叠。
- **`placeDevice` 与 `resolveDrop` 语义不同**：前者「给设备找个地方」，期望位置被占会退到最低可用 U 并说明；后者「用户指哪儿放哪儿」，被占就**拒绝并点名占用设备**，越界夹回柜内。拖动静默偏移会让人以为自己拖错了。
- **没有机柜的设备必须被点名**（上架图顶部「N 台设备没有机柜」区）。上架图按 rack id 取设备，取不到就整台不画，页面没有任何异常——用户只会以为「我加的服务器没了」。删机柜时把设备 `rack` 置空，不要留死 id。

## 录入侧

- **表单无保存按钮、即时写回**，所以写回前先判「放得下吗」：新增设备自动找最低可用 U（旧默认 U1，第二台起必然重叠）；手改 U 位被占则拒绝落库并说明被谁占。
- U 位/高度输入用草稿 + 失焦提交（逐键写回会在多位数上打架）；onBlur 里读 `currentTarget.value`，别读 state 草稿——同一帧内输入即失焦时闭包里还是旧值，会静默不提交。
- 有冲突时禁用 Excel 导出：`fillRackSheet` 的 `mergeCells` 争用同一批单元格会直接抛错。

## 拖动落位

柜内换 U、跨柜换位、从「没有机柜」区拖进柜；`Esc` 与松手在机柜外都取消；抓取偏移按块内 U 记。

三条硬要求：

1. **结果提示条拖动中只隐藏不卸载**（`invisible`）——一卸载整屏上跳 30px，指针下高亮的机柜跟着挪，实测落错 2U。
2. `RackSvg` 用 `memo` + 稳定 `conflictIds`/回调，只有目标柜拿到新 `target`，否则每次 `pointermove` 都重画「柜数 × 42 行」。
3. 坐标一律过 `getScreenCTM().inverse()`，卡片比 SVG 宽时 viewBox 会等比放大。

## 上联归属（设备属于哪几台交换机）

- **概念**：`Device.uplinks: { switch, port?, switchPort? }[]`，一台设备可属多台交换机（双上联、带外 + 业务各一路）。实现唯一在 `core/src/uplink.ts`。
- **默认端口按交换机类型推导**：带外（`plane: 'oob'` 或角色 `OSW/OASW/OGSW`）→ `IPMI`；接入（`ISW` 或角色以 `ASW` 结尾且非带外）→ `T1/T2/T3…` 按归属顺序；汇聚/核心 → **留空**。
- **带外不吃 T 序号**（`isAccessSwitch` 对带外提前返回 false）：否则「IPMI + T2」在现场会被读成「第二块网卡」。
- **写链路记录而非纯虚拟派生**：id `lk-up-<device>-<switch>`，因为线缆类型与长度是现场实测的人工值，必须在连线表里可编辑。
- **`effectiveLinks(project)` = 手写链路 + 派生链路，是所有读路径的唯一入口**（两张接线表、拓扑边、LLD 清单、配置上下文、CLI 计数）。直接遍历 `project.links` 就会漏掉派生链路。
- **三条防覆盖**：已有手写链路则不重复建；`uplink.port` 显式值覆盖、否则保留人工改过的端口；删上联删对应链路。`syncUplinkLinks` 幂等——端口没变时返回同一 project 引用，否则整棵树每帧重渲染。
- **只推导设备侧端口**，交换机侧端口仍手填（不知道接在哪个口，编一个就是错线）。拓扑里派生链路的端口框只读并标「由归属派生」，改端口要去表单的归属区。

## 表单视觉三级两族

`.form-section`（AZ / 总段）/ `.form-card`（+ `--struct/--device/--link/--net/--config`）/ `--nested`（嵌套结构层：缩进 + 半格色条 + 无阴影）/ `--leaf`（叶子节点）。

**第三四级曾用 `form-sub`（只有虚线缩进、没底色），与下方设备白卡割裂**——结构节点必须留在卡片族里，靠缩进与色条强度区分层级，不靠换样式族。五色上限。

## 机柜 U 数封顶 60U（2026-11-26）

- 上架图逐 U 渲染（Web SVG 每 U 一组 `<g>`、Excel 每 U 一行、设备块按 `height` 逐行刷边框），`placeDevice` 还要从 U1 扫到柜顶。`Rack.units` 无上限时输一个大数就生成几十万个节点，浏览器直接卡死。
- 唯一来源 `core/src/limits.ts`：`MAX_RACK_UNITS=60`、`DEFAULT_RACK_UNITS=42`、`isValidRackUnits`（校验）、`clampRackUnits` / `rackUnitsOf`（渲染与扫描兜底）。其余规划数值上限同源：VLAN 1-4094、链路长度 10000m、批量数量 1-256。
- **clamp 只夹显示与扫描，绝不写回 `Project`**：越界由 `validateProject` 报 error（机柜「总 U 数非法」、设备「超过物理上限」——机柜 U 数与设备 U 位同时写大数时「超出机柜」判不出来，必须按物理上限单独点名）；`RackView` 横幅点名、卡头保留原始 U 数并标「按 60U 显示」、越界设备不画并在图上写「未绘制」、越界未修正时禁用 Excel 导出。静默把 999999 改成 60 存起来等于抹掉「填错了」，下次导出还是错的。
- 录入侧必须硬拒：HTML `min/max` 只管 spinner 与表单校验，手输仍触发 `onChange`；超范围**不写回**（受控输入框回弹）并写明原因。成功保存要 `setNotice('')`——否则上一条「超限未保存」还挂着，看着像这次也没生效（CDP 实测过）。
- `deviceFitsRack(d, units)` 供渲染器过滤越界设备；`fillRackSheet` 的 `maxUnits`、`layout.ts` 三处边界、表单缩容检查都从 `Math.max(...arr)` 改 `reduce`，避免清单过大时展开参数栈溢出（同类「量大卡死」）。
- 同类输入排查结论：参考配置 VLAN 区间展开限 4094、型号端口组数量来自固定目录、`AddressPool` 按需取址不一次展开、线缆取档用 `find`、批量 `count` 在展开前拦 1-256，均已有防护；`Link.vlan` 此前 core 无范围校验，本轮补上。

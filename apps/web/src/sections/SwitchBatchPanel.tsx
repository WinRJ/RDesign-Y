import { useState } from 'react'
import {
  defaultBgpAs,
  generateSwitchBatch,
  NET_PLANES,
  NETWORK_STRUCTURES,
  ROLE_LABEL,
  STRUCTURE_LABEL,
  SUPPORTED_VENDORS,
  SWITCH_ROLES,
  VENDOR_LABEL,
  MAX_BATCH_COUNT,
  isValidBatchCount,
  MIN_VLAN_ID,
  MAX_VLAN_ID,
  isValidVlanId,
  MIN_MTU,
  MAX_MTU,
  isValidMtu,
  type NetPlane,
  type NetworkStructure,
  type SwitchBatchPlan,
  type SwitchBatchResult,
  type SwitchRole,
  type VendorId,
} from '@rdesign/core'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { downloadFile } from '@/lib/export'
import { Download, Play, Plus, Trash2 } from 'lucide-react'

interface VlanForm {
  id: string
  name: string
  cidr: string
  ips: string
  virtualIp: string
  dhcpServers: string
  mtu: string
}

const emptyVlan = (): VlanForm => ({ id: '', name: '', cidr: '', ips: '', virtualIp: '', dhcpServers: '', mtu: '' })
const list = (value: string): string[] => value.split(/[\s,，]+/).map((item) => item.trim()).filter(Boolean)
const numberValue = (value: string): number | undefined => value.trim() ? Number(value) : undefined

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 font-mono text-[11px]">
      <span className="text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="text-muted-foreground/80 text-[10px]">{hint}</span>}
    </label>
  )
}

const selectClass = 'border-input h-9 w-full rounded-md border bg-transparent px-2 font-mono text-xs'

export default function SwitchBatchPanel({ projectName }: { projectName: string }) {
  const [vendor, setVendor] = useState<VendorId>('huawei')
  const [role, setRole] = useState<SwitchRole>('ASW')
  const [structure, setStructure] = useState<NetworkStructure>('triple-fused')
  const [plane, setPlane] = useState<NetPlane>('mgmt')
  const [model, setModel] = useState('')
  const [count, setCount] = useState('2')
  const [hostnamePrefix, setHostnamePrefix] = useState('dc-ASW-1.')
  const [management, setManagement] = useState('')
  const [managementGateway, setManagementGateway] = useState('')
  const [loopback, setLoopback] = useState('')
  const [keepalive, setKeepalive] = useState('')
  const [ospfPool, setOspfPool] = useState('')
  const [bgpAs, setBgpAs] = useState('65100')
  const [domainId, setDomainId] = useState('1')
  const [ospfVlan, setOspfVlan] = useState('4094')
  const [bgpEnabled, setBgpEnabled] = useState(true)
  const [ospfEnabled, setOspfEnabled] = useState(true)
  const [mlagEnabled, setMlagEnabled] = useState(true)
  const [peerLinkTrunkId, setPeerLinkTrunkId] = useState('100')
  const [peerLinkPorts, setPeerLinkPorts] = useState('')
  const [keepAliveInterface, setKeepAliveInterface] = useState('')
  const [systemMac, setSystemMac] = useState('')
  const [bridgeAddress, setBridgeAddress] = useState('')
  const [physicalPorts, setPhysicalPorts] = useState('')
  const [unusedPorts, setUnusedPorts] = useState('')
  const [shutdownUnused, setShutdownUnused] = useState(true)
  const [bundlePorts, setBundlePorts] = useState('')
  const [bundleTrunkId, setBundleTrunkId] = useState('1')
  const [bundleMlagId, setBundleMlagId] = useState('1')
  const [ntpServers, setNtpServers] = useState('')
  const [vlans, setVlans] = useState<VlanForm[]>([{ ...emptyVlan(), id: '92', name: 'Cloud-Ovn' }])
  const [result, setResult] = useState<SwitchBatchResult | null>(null)
  const [selected, setSelected] = useState(0)

  const updateVlan = (index: number, key: keyof VlanForm, value: string) => {
    setVlans((current) => current.map((vlan, i) => i === index ? { ...vlan, [key]: value } : vlan))
  }

  const generate = () => {
    const countNumber = Number(count)
    // HTML 的 max 只约束 spinner：手输一个很大的数仍会传进 plan。core 的 validatePlanShape
    // 会在展开前拦住，但这里先说清楚原因，别让用户对着「count 必须是 1-256」猜是哪一格填错了。
    if (!isValidBatchCount(countNumber)) {
      setResult({
        intents: [],
        configs: [],
        issues: [{ level: 'error' as const, message: `设备数量须为 1-${MAX_BATCH_COUNT} 的整数（收到 ${count}）` }],
      })
      setSelected(0)
      return
    }
    // VLAN ID 输入框此前无范围校验：输 -1 会一路进「vlan -1」命令。这里先拦，
    // 与 count 同模式——core 的 intent 校验也会拦，但页面先说清楚原因，别让用户对着
    // 「VLAN 超出范围」猜是哪一格填错了。
    for (const vlan of vlans) {
      if (vlan.id.trim() === '') continue
      const id = Number(vlan.id)
      if (!isValidVlanId(id)) {
        setResult({
          intents: [],
          configs: [],
          issues: [{ level: 'error' as const, message: `VLAN ID「${vlan.id}」超出范围（须为 ${MIN_VLAN_ID}-${MAX_VLAN_ID} 的整数）` }],
        })
        setSelected(0)
        return
      }
    }
    // OSPF 互联 VLAN 同样拦：它语义上就是 VLAN（缺省预填 4094），但此前没走 isValidVlanId，
    // 输 99999 会一路进生成器拼出「interface Vlanif99999」非法命令。与上面 VLAN ID 同模式。
    if (ospfEnabled && ospfVlan.trim() !== '') {
      const v = Number(ospfVlan)
      if (!isValidVlanId(v)) {
        setResult({
          intents: [],
          configs: [],
          issues: [{ level: 'error' as const, message: `OSPF VLAN「${ospfVlan}」超出范围（须为 ${MIN_VLAN_ID}-${MAX_VLAN_ID} 的整数）` }],
        })
        setSelected(0)
        return
      }
    }
    // VLAN-IF 网关 MTU 同样拦：填 0 / 负数 / 999999 会原样进「mtu N」命令。合法 1500-65535。
    for (const vlan of vlans) {
      if (vlan.mtu.trim() === '') continue
      const m = Number(vlan.mtu)
      if (!isValidMtu(m)) {
        setResult({
          intents: [],
          configs: [],
          issues: [{ level: 'error' as const, message: `MTU「${vlan.mtu}」超出范围（须为 ${MIN_MTU}-${MAX_MTU} 的整数）` }],
        })
        setSelected(0)
        return
      }
    }
    const plan: SwitchBatchPlan = {
      structure,
      managementGateway: managementGateway || undefined,
      pools: { management, loopback, keepalive: keepalive || undefined, ospf: ospfPool || undefined },
      defaults: {
        mgmt: { ntpServers: list(ntpServers) },
        l2: { bridgeAddress: bridgeAddress || undefined },
      },
      groups: [{
        name: `${VENDOR_LABEL[vendor]} ${role}`,
        vendor,
        role,
        model: model || undefined,
        count: countNumber,
        hostnamePrefix,
        plane,
        aswKind: role === 'ASW' ? 'compute' : undefined,
        bgpAs: numberValue(bgpAs),
        mlag: {
          enabled: mlagEnabled,
          domainId: numberValue(domainId),
          peerLinkTrunkId: numberValue(peerLinkTrunkId),
          peerLinkPorts: list(peerLinkPorts),
          keepAliveInterface: keepAliveInterface || undefined,
          systemMac: systemMac || undefined,
        },
        routing: {
          ospf: ospfEnabled ? { enabled: true, interlinkVlan: numberValue(ospfVlan) } : false,
          bgp: bgpEnabled,
        },
        ports: {
          physicalPorts: list(physicalPorts),
          unusedPorts: list(unusedPorts),
          shutdownUnused,
          bundles: list(bundlePorts).length ? [{
            trunkId: Number(bundleTrunkId),
            mlagId: mlagEnabled ? numberValue(bundleMlagId) : undefined,
            memberPorts: list(bundlePorts),
          }] : [],
        },
        vlans: vlans.filter((vlan) => vlan.id.trim()).map((vlan) => ({
          id: Number(vlan.id),
          name: vlan.name || `VLAN-${vlan.id}`,
          cidr: vlan.cidr || undefined,
          ips: list(vlan.ips),
          vrrpVirtualIp: vlan.virtualIp || undefined,
          dhcpServers: list(vlan.dhcpServers),
          mtu: numberValue(vlan.mtu),
          gatewayEnabled: Boolean(vlan.ips.trim() || vlan.virtualIp.trim()),
        })),
      }],
    }
    const output = generateSwitchBatch(plan)
    setResult(output)
    setSelected(0)
  }

  const current = result?.configs[selected]
  const errors = result?.issues.filter((item) => item.level === 'error') ?? []
  const warnings = result?.issues.filter((item) => item.level === 'warn') ?? []
  const downloadAll = () => {
    if (!result?.configs.length) return
    downloadFile(`${projectName}-交换机批量配置.txt`, result.configs.map((item) => item.config).join('\n\n\n'))
  }

  return (
    <div className="grid h-full min-h-0 grid-cols-[390px_1fr] gap-3 p-4">
      <div className="min-h-0 space-y-3 overflow-auto pr-2">
        <div>
          <h3 className="font-mono text-sm font-semibold">批量规划生成</h3>
          <p className="text-muted-foreground mt-1 font-mono text-[11px] leading-relaxed">
            每两台自动组成一对 M-LAG；单数最后一台按独立设备处理。最佳实践默认值均可修改，显式输入优先。
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="厂商"><select className={selectClass} value={vendor} onChange={(e) => setVendor(e.target.value as VendorId)}>{SUPPORTED_VENDORS.map((id) => <option key={id} value={id}>{VENDOR_LABEL[id]}</option>)}</select></Field>
          <Field label="角色"><select className={selectClass} value={role} onChange={(e) => { const next = e.target.value as SwitchRole; setRole(next); setBgpAs(String(defaultBgpAs(next, plane) ?? '')) }}>{SWITCH_ROLES.map((id) => <option key={id} value={id}>{id} {ROLE_LABEL[id]}</option>)}</select></Field>
          <Field label="网络结构"><select className={selectClass} value={structure} onChange={(e) => setStructure(e.target.value as NetworkStructure)}>{NETWORK_STRUCTURES.map((id) => <option key={id} value={id}>{STRUCTURE_LABEL[id]}</option>)}</select></Field>
          <Field label="网络平面"><select className={selectClass} value={plane} onChange={(e) => { const next = e.target.value as NetPlane; setPlane(next); setBgpAs(String(defaultBgpAs(role, next) ?? '')) }}>{NET_PLANES.map((id) => <option key={id} value={id}>{id}</option>)}</select></Field>
          <Field label="设备型号"><Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="如 CE6866" className="font-mono text-xs" /></Field>
          <Field label="数量"><Input type="number" min={1} max={MAX_BATCH_COUNT} value={count} onChange={(e) => setCount(e.target.value)} className="font-mono text-xs" /></Field>
        </div>
        <Field label="设备名前缀" hint="依次追加 1、2、3…"><Input value={hostnamePrefix} onChange={(e) => setHostnamePrefix(e.target.value)} className="font-mono text-xs" /></Field>

        <div className="form-card form-card--config space-y-2 p-3">
          <h4 className="font-mono text-xs font-semibold">IPv4 地址规划（必填）</h4>
          <Field label="管理地址池 CIDR"><Input value={management} onChange={(e) => setManagement(e.target.value)} placeholder="192.168.10.0/24" className="font-mono text-xs" /></Field>
          <Field label="管理网关"><Input value={managementGateway} onChange={(e) => setManagementGateway(e.target.value)} placeholder="必须在管理地址池内" className="font-mono text-xs" /></Field>
          <Field label="Loopback 地址池"><Input value={loopback} onChange={(e) => setLoopback(e.target.value)} placeholder="10.255.255.0/24" className="font-mono text-xs" /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="独立心跳地址池" hint="留空则复用管理地址"><Input value={keepalive} onChange={(e) => setKeepalive(e.target.value)} className="font-mono text-xs" /></Field>
            <Field label="OSPF 互联地址池"><Input value={ospfPool} onChange={(e) => setOspfPool(e.target.value)} placeholder="169.254.255.0/24" className="font-mono text-xs" /></Field>
          </div>
          <Field label="NTP 服务器（空格或逗号分隔）"><Input value={ntpServers} onChange={(e) => setNtpServers(e.target.value)} className="font-mono text-xs" /></Field>
        </div>

        <div className="form-card form-card--config space-y-2 p-3">
          <h4 className="font-mono text-xs font-semibold">M-LAG 与路由</h4>
          <div className="flex flex-wrap gap-4 font-mono text-[11px]">
            <label><input type="checkbox" checked={mlagEnabled} onChange={(e) => setMlagEnabled(e.target.checked)} /> 启用 M-LAG</label>
            <label><input type="checkbox" checked={ospfEnabled} onChange={(e) => setOspfEnabled(e.target.checked)} /> OSPF</label>
            <label><input type="checkbox" checked={bgpEnabled} onChange={(e) => setBgpEnabled(e.target.checked)} /> BGP</label>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Field label="BGP AS"><Input value={bgpAs} onChange={(e) => setBgpAs(e.target.value)} className="font-mono text-xs" /></Field>
            <Field label="M-LAG 起始域"><Input value={domainId} onChange={(e) => setDomainId(e.target.value)} className="font-mono text-xs" /></Field>
            <Field label="OSPF VLAN"><Input value={ospfVlan} onChange={(e) => setOspfVlan(e.target.value)} className="font-mono text-xs" /></Field>
          </div>
          <Field label="peer-link 物理口"><Input value={peerLinkPorts} onChange={(e) => setPeerLinkPorts(e.target.value)} placeholder="100GE1/0/47, 100GE1/0/48" className="font-mono text-xs" /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="peer-link 聚合号"><Input value={peerLinkTrunkId} onChange={(e) => setPeerLinkTrunkId(e.target.value)} className="font-mono text-xs" /></Field>
            <Field label="独立心跳口"><Input value={keepAliveInterface} onChange={(e) => setKeepAliveInterface(e.target.value)} className="font-mono text-xs" /></Field>
            <Field label="M-LAG 系统 MAC"><Input value={systemMac} onChange={(e) => setSystemMac(e.target.value)} className="font-mono text-xs" /></Field>
            <Field label="V-STP 桥 MAC"><Input value={bridgeAddress} onChange={(e) => setBridgeAddress(e.target.value)} className="font-mono text-xs" /></Field>
          </div>
        </div>

        <div className="form-card form-card--config space-y-2 p-3">
          <div className="flex items-center justify-between"><h4 className="font-mono text-xs font-semibold">VLAN 与业务网关</h4><Button variant="ghost" size="sm" onClick={() => setVlans((items) => [...items, emptyVlan()])}><Plus className="h-3.5 w-3.5" /> 添加</Button></div>
          {vlans.map((vlan, index) => (
            <div key={index} className="form-sub space-y-2 pt-0.5">
              <div className="grid grid-cols-[70px_1fr_28px] gap-2">
                <Field label="VLAN ID"><Input value={vlan.id} onChange={(e) => updateVlan(index, 'id', e.target.value)} className="font-mono text-xs" /></Field>
                <Field label="名称"><Input value={vlan.name} onChange={(e) => updateVlan(index, 'name', e.target.value)} className="font-mono text-xs" /></Field>
                <button className="mt-4 text-slate-400 hover:text-red-600" title="删除 VLAN" onClick={() => setVlans((items) => items.filter((_, i) => i !== index))}><Trash2 className="h-4 w-4" /></button>
              </div>
              <Field label="网段 CIDR"><Input value={vlan.cidr} onChange={(e) => updateVlan(index, 'cidr', e.target.value)} className="font-mono text-xs" /></Field>
              <Field label={`各设备 VLAN-IF IP（需 ${count || 0} 个）`}><Input value={vlan.ips} onChange={(e) => updateVlan(index, 'ips', e.target.value)} placeholder="10.10.92.2, 10.10.92.3" className="font-mono text-xs" /></Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="VRRP / Anycast 地址"><Input value={vlan.virtualIp} onChange={(e) => updateVlan(index, 'virtualIp', e.target.value)} className="font-mono text-xs" /></Field>
                <Field label="MTU（可选）"><Input value={vlan.mtu} onChange={(e) => updateVlan(index, 'mtu', e.target.value)} className="font-mono text-xs" /></Field>
              </div>
              <Field label="DHCP 服务器（可选）"><Input value={vlan.dhcpServers} onChange={(e) => updateVlan(index, 'dhcpServers', e.target.value)} className="font-mono text-xs" /></Field>
            </div>
          ))}
        </div>

        <div className="form-card form-card--config space-y-2 p-3">
          <h4 className="font-mono text-xs font-semibold">物理端口与默认 shutdown</h4>
          <Field label="整机业务物理端口清单" hint="扣除 peer-link、心跳、聚合成员与三层口后，其余显式 shutdown"><Textarea value={physicalPorts} onChange={(e) => setPhysicalPorts(e.target.value)} className="min-h-20 font-mono text-xs" /></Field>
          <Field label="显式追加未使用端口"><Input value={unusedPorts} onChange={(e) => setUnusedPorts(e.target.value)} className="font-mono text-xs" /></Field>
          <label className="font-mono text-[11px]"><input type="checkbox" checked={shutdownUnused} onChange={(e) => setShutdownUnused(e.target.checked)} /> 未使用端口生成 shutdown（默认开启）</label>
          <div className="grid grid-cols-2 gap-2">
            <Field label="业务聚合号"><Input value={bundleTrunkId} onChange={(e) => setBundleTrunkId(e.target.value)} className="font-mono text-xs" /></Field>
            <Field label="M-LAG / vap 组号"><Input value={bundleMlagId} onChange={(e) => setBundleMlagId(e.target.value)} className="font-mono text-xs" /></Field>
          </div>
          <Field label="业务聚合成员口"><Input value={bundlePorts} onChange={(e) => setBundlePorts(e.target.value)} className="font-mono text-xs" /></Field>
        </div>
        <Button className="w-full gap-2" onClick={generate}><Play className="h-4 w-4" /> 校验并生成配置</Button>
      </div>

      <div className="flex min-h-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground font-mono text-xs">当前项目：{projectName}</span>
          <div className="ml-auto flex gap-2">
            <Button variant="outline" size="sm" disabled={!result?.configs.length} onClick={() => current && downloadFile(`${current.hostname}-默认配置.txt`, current.config)}><Download className="h-3.5 w-3.5" /> 下载本台</Button>
            <Button variant="outline" size="sm" disabled={!result?.configs.length} onClick={downloadAll}><Download className="h-3.5 w-3.5" /> 下载全部</Button>
          </div>
        </div>
        {result && (
          <div className="form-card form-card--config max-h-40 space-y-1 overflow-auto p-2 font-mono text-[11px]">
            <p>生成 {result.configs.length} 台；错误 {errors.length} 项；警告 {warnings.length} 项。</p>
            {errors.map((item, index) => <p key={`e${index}`} className="text-red-600">错误：{item.message}</p>)}
            {warnings.map((item, index) => <p key={`w${index}`} className="text-amber-600">警告：{item.message}</p>)}
          </div>
        )}
        {result && result.configs.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {result.configs.map((item, index) => <Button key={item.hostname} variant={index === selected ? 'default' : 'outline'} size="sm" onClick={() => setSelected(index)}>{item.hostname}</Button>)}
          </div>
        )}
        <pre className="form-card form-card--config min-h-0 flex-1 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-slate-700">
          {current?.config ?? '# 填写左侧规划后点击“校验并生成配置”\n# 有错误时不会生成正式配置；待补充项会在文件末尾集中列出。'}
        </pre>
        {current && <p className="text-muted-foreground font-mono text-[11px]">{current.hostname} · 待补充 {current.missing.length} 项；未使用端口已按要求显式 shutdown。</p>}
      </div>
    </div>
  )
}

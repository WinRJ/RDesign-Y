#!/usr/bin/env bash
# rdesign 环境采集脚本（v2 环境配置检查域）
#
# 用法：
#   bash collect-env.sh                      # 打印 JSON 到 stdout
#   bash collect-env.sh > facts.json         # 由调用方重定向，脚本自身不写任何文件
#   bash collect-env.sh --version
#
# 设计约束（改动前必读）：
#  1. **只读**。本脚本不写文件、不改 sysctl、不动服务、不装包。它跑在客户生产机上，
#     「只检查不修复」是交付承诺。任何一条命令若需要 root 才能读，就读不到、留空。
#  2. **命令缺失降级为 null**，不报错、不中断。缺 `lscpu` 的机器照样要能出报告，
#     让对应的检查项落成「未采集」——这比脚本直接失败、或补一个假值都要诚实。
#  3. **不依赖 jq / python**。客户机上未必有；全部用 bash 内建与 coreutils 拼 JSON。
#  4. 单项命令失败用 `2>/dev/null` 吞掉，不用 `set -e`：一个命令失败不该毁掉整份采集。
#  5. 空数组展开统一写 `${arr[@]+"${arr[@]}"}`：`set -u` 下 bash 4.2/4.3
#     （CentOS 7 自带）会把空数组当未定义变量直接退出，客户机上就是采集中断。
#
# 输出格式由 `packages/core/src/env/types.ts` 定义（schema 1）。
# 改字段名必须同时改那里的类型与 `env.test.ts` 的样例，否则报告会把整段判成未采集。

set -u

TOOL="rdesign-collect-env"
VERSION="1.0.0"

if [ "${1:-}" = "--version" ]; then
  printf '%s %s\n' "$TOOL" "$VERSION"
  exit 0
fi

have() { command -v "$1" >/dev/null 2>&1; }

# ---- JSON 片段构造 ----

# jstr：空值输出 null，否则输出转义后的 JSON 字符串。
jstr() {
  local v="${1:-}"
  if [ -z "$v" ]; then
    printf 'null'
    return
  fi
  v=${v//\\/\\\\}
  v=${v//\"/\\\"}
  v=${v//$'\n'/ }
  v=${v//$'\r'/}
  v=${v//$'\t'/ }
  printf '"%s"' "$v"
}

# jnum：非数字输出 null，避免 "N/A" 变成 JSON 语法错误。
jnum() {
  local v="${1:-}"
  [ -z "$v" ] && {
    printf 'null'
    return
  }
  case "$v" in
    *[!0-9.]*) printf 'null' ;;
    *) printf '%s' "$v" ;;
  esac
}

jbool() {
  case "${1:-}" in
    true | false) printf '%s' "$1" ;;
    *) printf 'null' ;;
  esac
}

# join_array：拼接已转义好的元素；无元素时输出 null（不是 []）。
join_array() {
  if [ "$#" -eq 0 ]; then
    printf 'null'
    return
  fi
  local out="" sep=""
  local e
  for e in "$@"; do
    out="${out}${sep}${e}"
    sep=","
  done
  printf '[%s]' "$out"
}

# join_object：拼接 "key": value 片段；无片段输出 null。
join_object() {
  if [ "$#" -eq 0 ]; then
    printf 'null'
    return
  fi
  local out="" sep=""
  local e
  for e in "$@"; do
    out="${out}${sep}${e}"
    sep=","
  done
  printf '{%s}' "$out"
}

# getkv：从 lsblk -P 的一行里取 KEY="value" 的值。
getkv() {
  printf '%s' "$1" | sed -n "s/.*[[:space:]]$2=\"\([^\"]*\)\".*/\1/p"
}

# to_gib：字节 → GiB。
#
# 必须显式校验纯数字：`$((size / 1073741824))` 在 set -u 下若 size 恰好是
# 别列的字符串（df 列数不符时会串位），bash 会把 "ntfs" 当变量名求值并直接退出，
# 整份采集中断。客户机上的 df 未必与开发机同版，这一层保护不能省。
to_gib() {
  case "${1:-}" in
    '' | *[!0-9]*) printf '' ;;
    *) printf '%s' "$(( $1 / 1073741824 ))" ;;
  esac
}

# ---- 采集段 ----

collect_host() {
  local h=""
  h=$(hostname -f 2>/dev/null) || h=$(hostname 2>/dev/null)
  printf '%s' "$h"
}

collect_os() {
  local parts=() name="" ver="" kernel="" arch=""
  if [ -r /etc/os-release ]; then
    name=$(awk -F= '/^NAME=/{gsub(/"/,"",$2); print $2; exit}' /etc/os-release 2>/dev/null)
    ver=$(awk -F= '/^VERSION_ID=/{gsub(/"/,"",$2); print $2; exit}' /etc/os-release 2>/dev/null)
  fi
  kernel=$(uname -r 2>/dev/null)
  arch=$(uname -m 2>/dev/null)
  [ -n "$name" ] && parts+=("\"distro\": $(jstr "$name")")
  [ -n "$ver" ] && parts+=("\"release\": $(jstr "$ver")")
  [ -n "$kernel" ] && parts+=("\"kernel\": $(jstr "$kernel")")
  [ -n "$arch" ] && parts+=("\"arch\": $(jstr "$arch")")
  join_object ${parts[@]+"${parts[@]}"}
}

collect_cpu() {
  local parts=() model="" sockets="" cores="" threads="" logical=""
  if have lscpu; then
    model=$(lscpu 2>/dev/null | awk -F': +' '/^Model name/{print $2; exit}')
    sockets=$(lscpu 2>/dev/null | awk -F': +' '/^Socket\(s\)/{print $2; exit}')
    cores=$(lscpu 2>/dev/null | awk -F': +' '/^Core\(s\) per socket/{print $2; exit}')
    threads=$(lscpu 2>/dev/null | awk -F': +' '/^Thread\(s\) per core/{print $2; exit}')
  fi
  logical=$(nproc 2>/dev/null) || logical=$(getconf _NPROCESSORS_ONLN 2>/dev/null)
  [ -n "$model" ] && parts+=("\"model\": $(jstr "$model")")
  [ -n "$sockets" ] && parts+=("\"sockets\": $(jnum "$sockets")")
  [ -n "$cores" ] && parts+=("\"coresPerSocket\": $(jnum "$cores")")
  [ -n "$threads" ] && parts+=("\"threadsPerCore\": $(jnum "$threads")")
  [ -n "$logical" ] && parts+=("\"logical\": $(jnum "$logical")")
  join_object ${parts[@]+"${parts[@]}"}
}

# /proc/meminfo 的值是 kB；契约里用 MiB，在这里换算一次并说明。
collect_memory() {
  local parts=() total="" avail=""
  if [ -r /proc/meminfo ]; then
    total=$(awk '/^MemTotal:/{print int($2/1024)}' /proc/meminfo 2>/dev/null)
    avail=$(awk '/^MemAvailable:/{print int($2/1024)}' /proc/meminfo 2>/dev/null)
  fi
  [ -n "$total" ] && parts+=("\"totalMiB\": $(jnum "$total")")
  [ -n "$avail" ] && parts+=("\"availableMiB\": $(jnum "$avail")")
  join_object ${parts[@]+"${parts[@]}"}
}

collect_hugepages() {
  local parts=() total="" free="" size="" thp=""
  local thp_file=/sys/kernel/mm/transparent_hugepage/enabled
  if [ -r /proc/meminfo ]; then
    total=$(awk '/^HugePages_Total:/{print $2}' /proc/meminfo 2>/dev/null)
    free=$(awk '/^HugePages_Free:/{print $2}' /proc/meminfo 2>/dev/null)
    size=$(awk '/^Hugepagesize:/{print $2}' /proc/meminfo 2>/dev/null)
  fi
  # 保留内核原样输出（形如 "always [madvise] never"），归一化在 core 的 normalizeThp 里做
  [ -r "$thp_file" ] && thp=$(cat "$thp_file" 2>/dev/null)
  [ -n "$total" ] && parts+=("\"total\": $(jnum "$total")")
  [ -n "$free" ] && parts+=("\"free\": $(jnum "$free")")
  [ -n "$size" ] && parts+=("\"sizeKiB\": $(jnum "$size")")
  [ -n "$thp" ] && parts+=("\"thp\": $(jstr "$thp")")
  join_object ${parts[@]+"${parts[@]}"}
}

# 物理块设备。用 `lsblk -P`（KEY="value"）而不是空格分列：
# 型号含空格、TRAN 列为空时会串位（把型号首词当成传输层）。
collect_disks() {
  local items=() parts=() item="" line name size rota tran model size_gib
  have lsblk || {
    printf 'null'
    return
  }
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    name=$(getkv "$line" NAME)
    [ -z "$name" ] && continue
    case "$name" in
      loop* | ram* | sr* | fd*) continue ;;
    esac
    size=$(getkv "$line" SIZE)
    rota=$(getkv "$line" ROTA)
    tran=$(getkv "$line" TRAN)
    model=$(getkv "$line" MODEL)

    parts=()
    parts+=("\"name\": $(jstr "$name")")
    size_gib=$(to_gib "$size")
    [ -n "$size_gib" ] && parts+=("\"sizeGiB\": $(jnum "$size_gib")")
    [ -n "$model" ] && parts+=("\"model\": $(jstr "$model")")
    case "$rota" in
      1) parts+=("\"rotational\": true") ;;
      0) parts+=("\"rotational\": false") ;;
    esac
    [ -n "$tran" ] && parts+=("\"transport\": $(jstr "$tran")")
    item=$(join_object ${parts[@]+"${parts[@]}"})
    items+=("$item")
  done < <(lsblk -b -d -n -P -o NAME,SIZE,ROTA,TRAN,MODEL 2>/dev/null)
  join_array ${items[@]+"${items[@]}"}
}

# 关键挂载点。df -P 保证一行一条；-T 拿 fstype，不支持时降级为无 fstype。
collect_mounts() {
  local items=() parts=() item="" dev fstype size used avail pct mnt size_gib avail_gib
  local df_t=0
  df -P -T -B1 / >/dev/null 2>&1 && df_t=1
  if [ "$df_t" -eq 1 ]; then
    while read -r dev fstype size used avail pct mnt; do
      [ -z "$mnt" ] && continue
      parts=()
      parts+=("\"mountpoint\": $(jstr "$mnt")")
      parts+=("\"device\": $(jstr "$dev")")
      parts+=("\"fstype\": $(jstr "$fstype")")
      size_gib=$(to_gib "$size")
      [ -n "$size_gib" ] && parts+=("\"sizeGiB\": $(jnum "$size_gib")")
      avail_gib=$(to_gib "$avail")
      [ -n "$avail_gib" ] && parts+=("\"availGiB\": $(jnum "$avail_gib")")
      item=$(join_object ${parts[@]+"${parts[@]}"})
      items+=("$item")
    done < <(df -P -T -B1 -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null | awk 'NR>1 && NF==7')
  else
    while read -r dev size used avail pct mnt; do
      [ -z "$mnt" ] && continue
      parts=()
      parts+=("\"mountpoint\": $(jstr "$mnt")")
      parts+=("\"device\": $(jstr "$dev")")
      size_gib=$(to_gib "$size")
      [ -n "$size_gib" ] && parts+=("\"sizeGiB\": $(jnum "$size_gib")")
      avail_gib=$(to_gib "$avail")
      [ -n "$avail_gib" ] && parts+=("\"availGiB\": $(jnum "$avail_gib")")
      item=$(join_object ${parts[@]+"${parts[@]}"})
      items+=("$item")
    done < <(df -P -B1 -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null | awk 'NR>1 && NF==6')
  fi
  join_array ${items[@]+"${items[@]}"}
}

# 网卡。物理口与虚拟口都收：物理口判定在 core 的 isPhysicalNic 里，
# 采集侧不下结论（两处各判一次必然漂移）。
collect_nics() {
  local items=() parts=() item="" line name mac master operstate speed
  have ip || {
    printf 'null'
    return
  }
  while IFS= read -r line; do
    name=$(printf '%s' "$line" | sed -E 's/^[0-9]+: ([^:@]+).*/\1/')
    [ -z "$name" ] && continue
    mac=$(printf '%s' "$line" | awk '{for(i=1;i<=NF;i++) if($i=="link/ether"){print $(i+1); exit}}')
    master=$(printf '%s' "$line" | awk '{for(i=1;i<=NF;i++) if($i=="master"){print $(i+1); exit}}')
    operstate=$(cat "/sys/class/net/$name/operstate" 2>/dev/null)
    speed=$(cat "/sys/class/net/$name/speed" 2>/dev/null)

    parts=()
    parts+=("\"name\": $(jstr "$name")")
    [ -n "$mac" ] && parts+=("\"mac\": $(jstr "$mac")")
    # speed 为 -1 或空表示读不到（虚拟口、未插线）
    case "$speed" in
      '' | *[!0-9]*) ;;
      *) [ "$speed" -gt 0 ] && parts+=("\"speedMbps\": $(jnum "$speed")") ;;
    esac
    [ -n "$operstate" ] && parts+=("\"operstate\": $(jstr "$operstate")")
    [ -n "$master" ] && parts+=("\"master\": $(jstr "$master")")
    if [ -e "/sys/devices/virtual/net/$name" ]; then
      parts+=("\"virtual\": true")
    else
      parts+=("\"virtual\": false")
    fi
    item=$(join_object ${parts[@]+"${parts[@]}"})
    items+=("$item")
  done < <(ip -o link show 2>/dev/null)
  join_array ${items[@]+"${items[@]}"}
}

collect_time() {
  local parts=() servers=() service="none" running="false" synced="" s state
  if have systemctl; then
    for s in chronyd ntpd systemd-timesyncd; do
      state=$(systemctl is-active "$s" 2>/dev/null)
      if [ "$state" = "active" ]; then
        service="$s"
        running="true"
        break
      fi
      # 装了但没起：记下服务名，running 保持 false——报告要能区分"没装"与"没起"
      if [ "$service" = "none" ] && systemctl list-unit-files "$s.service" 2>/dev/null | grep -q "^$s.service"; then
        service="$s"
      fi
    done
  fi
  if have timedatectl; then
    case "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" in
      yes) synced="true" ;;
      no) synced="false" ;;
    esac
  fi
  if [ -r /etc/chrony.conf ]; then
    while IFS= read -r s; do
      [ -n "$s" ] && servers+=("$(jstr "$s")")
    done < <(awk '/^[[:space:]]*server[[:space:]]/{print $2}' /etc/chrony.conf 2>/dev/null | head -4)
  elif [ -r /etc/ntp.conf ]; then
    while IFS= read -r s; do
      [ -n "$s" ] && servers+=("$(jstr "$s")")
    done < <(awk '/^[[:space:]]*server[[:space:]]/{print $2}' /etc/ntp.conf 2>/dev/null | head -4)
  fi

  parts+=("\"service\": $(jstr "$service")")
  parts+=("\"running\": $(jbool "$running")")
  [ -n "$synced" ] && parts+=("\"synchronized\": $(jbool "$synced")")
  [ "${#servers[@]}" -gt 0 ] && parts+=("\"servers\": $(join_array ${servers[@]+"${servers[@]}"})")
  join_object ${parts[@]+"${parts[@]}"}
}

collect_security() {
  local parts=() selinux="" fw="" ufw=""
  if have getenforce; then
    selinux=$(getenforce 2>/dev/null | tr '[:upper:]' '[:lower:]')
  elif [ ! -d /sys/fs/selinux ]; then
    selinux="not-installed"
  fi
  if have systemctl; then
    case "$(systemctl is-active firewalld 2>/dev/null)" in
      active) fw="true" ;;
      inactive | failed) fw="false" ;;
    esac
    case "$(systemctl is-active ufw 2>/dev/null)" in
      active) ufw="true" ;;
      inactive | failed) ufw="false" ;;
    esac
  fi
  [ -n "$selinux" ] && parts+=("\"selinux\": $(jstr "$selinux")")
  [ -n "$fw" ] && parts+=("\"firewalld\": $(jbool "$fw")")
  [ -n "$ufw" ] && parts+=("\"ufw\": $(jbool "$ufw")")
  join_object ${parts[@]+"${parts[@]}"}
}

# 白名单内核参数。不做 sysctl -a：全量输出含无关键，且可能带主机信息。
collect_kernel_params() {
  local parts=() p v
  have sysctl || {
    printf 'null'
    return
  }
  for p in net.ipv4.ip_forward kernel.pid_max fs.file-max vm.swappiness net.core.somaxconn; do
    v=$(sysctl -n "$p" 2>/dev/null)
    [ -n "$v" ] && parts+=("\"$p\": $(jstr "$v")")
  done
  join_object ${parts[@]+"${parts[@]}"}
}

# ---- 输出 ----
HOST=$(collect_host)
COLLECTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null)

printf '{\n'
printf '  "schema": 1,\n'
printf '  "collectedAt": %s,\n' "$(jstr "$COLLECTED_AT")"
printf '  "collector": %s,\n' "$(join_object "\"host\": $(jstr "$HOST")" "\"tool\": $(jstr "$TOOL")" "\"version\": $(jstr "$VERSION")")"
printf '  "os": %s,\n' "$(collect_os)"
printf '  "cpu": %s,\n' "$(collect_cpu)"
printf '  "memory": %s,\n' "$(collect_memory)"
printf '  "hugepages": %s,\n' "$(collect_hugepages)"
printf '  "disks": %s,\n' "$(collect_disks)"
printf '  "mounts": %s,\n' "$(collect_mounts)"
printf '  "nics": %s,\n' "$(collect_nics)"
printf '  "timeSync": %s,\n' "$(collect_time)"
printf '  "security": %s,\n' "$(collect_security)"
printf '  "kernelParams": %s\n' "$(collect_kernel_params)"
printf '}\n'

"""Candidate Cloudflare IP sources.

Sources mirror the OpenWrt version:
  * built-in IPv4 / IPv6 CIDR list (expanded: one random IP per /24, or every
    address in a /24 when ``custom_allip`` is on)
  * online CM source (``IP:PORT#CC`` or ``[IPv6]:PORT#CC``), filtered per
    list by port + country
  * custom file (same formats, CIDRs supported)
  * retest mode: reuse the current result.csv rows per node
"""

import ipaddress
import os
import random
import re
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List

from . import asn, paths, result, tasklog

ONLINE_V4 = re.compile(r"^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)#([A-Za-z0-9]+)$")
# IPv6 用方括号：`[2606:4700::1]:443#US`；端口可省略（默认 443）。
ONLINE_V6 = re.compile(r"^\[([0-9A-Fa-f:.]+)\](?::(\d+))?#([A-Za-z0-9]+)$")
ONLINE_V4_PORT_HEAD = re.compile(r"^(\d{1,3}(?:\.\d{1,3}){3}):\d+$")
ONLINE_V6_HEAD = re.compile(r"^\[([0-9A-Fa-f:.]+)\](?::\d+)?$")
MIN_ONLINE_LINES = 50
USER_AGENT = "cfpick/1.0"


class IpListError(RuntimeError):
    pass


@dataclass
class CandidateSet:
    source: str
    shared: List[str] = field(default_factory=list)
    per_node: Dict[str, List[str]] = field(default_factory=dict)
    lists: Dict[str, List[str]] = field(default_factory=dict)
    limit: int = 30

    def for_node(self, node_name, ip_list=""):
        if self.per_node:
            candidates = self.per_node.get(node_name, [])
        else:
            candidates = self.shared
        return candidates[:self.limit]


def _random_in(network):
    count = network.num_addresses
    if count <= 2:
        return network.network_address
    return network.network_address + random.randrange(1, count)


def _expand_network(network, all_ip, limit):
    """Yield candidate addresses from a CIDR, at most ``limit`` of them."""
    produced = 0
    if network.version == 4:
        if all_ip:
            # Every usable address, walking /24 blocks first so the sample
            # stays broad across the prefix (the count is capped by limit).
            blocks = (network.subnets(new_prefix=24)
                      if network.prefixlen < 24 else [network])
            for block in blocks:
                for address in block.hosts():
                    yield str(address)
                    produced += 1
                    if produced >= limit:
                        return
        elif network.prefixlen <= 24:
            for block in network.subnets(new_prefix=24):
                yield str(_random_in(block))
                produced += 1
                if produced >= limit:
                    return
        else:
            yield str(_random_in(network))
        return

    # IPv6: one address per /64 keeps the sample spread across the prefix.
    if network.prefixlen <= 64:
        for block in network.subnets(new_prefix=64):
            yield str(_random_in(block))
            produced += 1
            if produced >= limit:
                return
    else:
        yield str(_random_in(network))


def parse_online_line(line):
    """Parse one online entry into ``(ip, port, region)`` or None.

    Accepts IPv4 ``1.2.3.4:443#JP`` and bracketed IPv6
    ``[2606:4700::1]:443#JP`` / ``[2606:4700::1]#JP`` (port defaults to 443).
    The address is normalised, so equivalent IPv6 spellings dedupe.
    """
    raw = str(line).strip().lstrip("﻿")
    match = ONLINE_V4.match(raw)
    if match:
        address, port, region = match.group(1), int(match.group(2)), match.group(3)
    else:
        match = ONLINE_V6.match(raw)
        if not match:
            return None
        address = match.group(1)
        port = int(match.group(2) or 443)
        region = match.group(3)
    try:
        address = str(ipaddress.ip_address(address))
    except ValueError:
        return None
    if not 1 <= port <= 65535:
        return None
    return address, port, region


def format_online_line(address, port, region):
    """Canonical online line: IPv6 is bracketed, IPv4 stays as-is."""
    host = "[%s]" % address if ":" in str(address) else str(address)
    return "%s:%d#%s" % (host, int(port), region)


def _tokens_from_line(line):
    line = line.strip().lstrip("﻿")
    if not line or line.startswith("#"):
        return None
    parsed = parse_online_line(line)
    if parsed:
        return parsed[0]
    # Tolerate "IP:PORT" / "[IPv6]:PORT" / "IP#CC" lines in custom files.
    head = line.split("#", 1)[0]
    match = ONLINE_V4_PORT_HEAD.match(head)
    if match:
        return match.group(1)
    match = ONLINE_V6_HEAD.match(head)
    if match:
        return match.group(1)
    try:
        # 裸 v4 / 裸 v6（可能带 #CC）；CIDR 会落到下面的 return line。
        ipaddress.ip_address(head)
        return head
    except ValueError:
        return line


def load_file(path, all_ip=False, limit=30, logger=None):
    path = Path(path)
    if not path.exists():
        raise IpListError("IP 列表文件不存在: %s" % path)

    out = []
    seen = set()
    invalid = 0
    expanded = 0
    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        for raw in handle:
            token = _tokens_from_line(raw)
            if not token:
                continue
            try:
                if "/" in token:
                    network = ipaddress.ip_network(token, strict=False)
                    for address in _expand_network(network, all_ip, limit):
                        if address not in seen:
                            seen.add(address)
                            out.append(address)
                        expanded += 1
                        if len(out) >= limit:
                            break
                    if len(out) >= limit:
                        break
                    continue
                address = str(ipaddress.ip_address(token))
            except ValueError:
                invalid += 1
                continue
            if address not in seen:
                seen.add(address)
                out.append(address)
            if len(out) >= limit:
                break

    if logger:
        logger.log("候选 IP 列表就绪: %s -> %d 个候选%s%s" % (
            path, len(out),
            "（展开自 CIDR）" if expanded else "",
            "，忽略 %d 行无效内容" % invalid if invalid else ""))
    if not out:
        raise IpListError("IP 列表为空: %s" % path)
    return out


def _fetch_text(url, timeout, logger):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read().decode("utf-8", "replace")


def split_urls(value):
    """`ip_online_url` 允许空格/换行/逗号分隔多个地址。"""
    return [item for item in re.split(r"[\s,]+", value or "") if item]


def _parse_online_text(text):
    entries, seen = [], set()
    for line in text.splitlines():
        parsed = parse_online_line(line)
        if parsed and parsed not in seen:
            seen.add(parsed)
            entries.append(parsed)
    return entries


def fetch_online(value, logger, timeout=30, retries=3):
    """Download every configured online source. Returns [(ip, port, region)].

    ``value`` may hold several space separated URLs (our merged library plus
    the CM source as a fallback, for example).  A source that fails or yields
    no valid line is skipped; the run only fails when every source is empty
    and there is no cache to fall back to.
    """
    urls = split_urls(value)
    if not urls:
        raise IpListError("在线源地址为空")

    entries, seen = [], set()
    for url in urls:
        text = ""
        last_error = ""
        for attempt in range(1, retries + 1):
            try:
                logger.log("下载在线 IP 列表: %s" % url)
                text = _fetch_text(url, timeout, logger)
                if text.strip():
                    break
                last_error = "响应为空"
            except (urllib.error.URLError, OSError) as exc:
                last_error = str(exc)
            if attempt < retries:
                logger.warn("下载失败(第 %d 次): %s,重试..." % (attempt, last_error))

        parsed = _parse_online_text(text) if text.strip() else []
        if not parsed:
            logger.warn("在线源无有效条目，跳过: %s（%s）" % (url, last_error or "空响应"))
            continue
        added = 0
        for item in parsed:
            if item not in seen:
                seen.add(item)
                entries.append(item)
                added += 1
        logger.log("在线源就绪: %d 条（新增 %d） <- %s" % (len(parsed), added, url))

    if entries:
        entries_443 = {ip for ip, port, _ in entries if port == 443}
        if len(entries_443) < MIN_ONLINE_LINES:
            logger.warn("在线 IP 行数偏少 (%d < %d)，继续使用" % (len(entries_443), MIN_ONLINE_LINES))

    if not entries:
        if paths.ONLINE_CACHE.exists():
            logger.warn("回退到上次缓存的在线 IP 列表: %s" % paths.ONLINE_CACHE)
            cached = []
            for line in paths.ONLINE_CACHE.read_text(encoding="utf-8", errors="replace").splitlines():
                parsed = parse_online_line(line)
                if parsed:
                    cached.append(parsed)
            entries = cached
        if not entries:
            raise IpListError("在线 CM IP 列表下载失败且无可用缓存")

    paths.STATE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = Path(str(paths.ONLINE_CACHE) + ".tmp")
    tmp.write_text("\n".join(format_online_line(*item) for item in entries) + "\n",
                   encoding="utf-8")
    os.replace(tmp, paths.ONLINE_CACHE)

    logger.log("在线 CM 原始列表就绪: %d 条 IP:PORT#CC（IPv6 用方括号）" % len(entries))
    return entries


def build_online_lists(entries, ip_lists, logger):
    lists = {}
    all_443 = sorted({ip for ip, port, _ in entries if port == 443})
    for index, settings in enumerate(ip_lists, start=1):
        name = "list%d" % index
        if not settings.get("enabled"):
            continue
        port = int(settings.get("port", 443))
        regions = settings.get("regions") or []
        # V6 是地址族条件（不是真实国家码）：勾 V6 时额外放行所有 IPv6 候选，
        # 这样合并库里 V6 行标 V6 或真实国家码都能选中。
        wanted = {str(item).strip().upper() for item in regions}
        want_v6 = "V6" in wanted
        wanted.discard("V6")
        ips = sorted({
            ip for ip, entry_port, region in entries
            if entry_port == port and (
                (not wanted and not want_v6)
                or region.upper() in wanted
                or (want_v6 and ":" in str(ip))
            )
        })
        lists[name] = ips
        if logger:
            logger.log("CM IP 列表 %s 就绪: %d 个 IP（端口 %s，regions: %s）" % (
                name, len(ips), port, " ".join(regions) if regions else "全部"))
    lists["_fallback"] = all_443
    return lists


def default_list(ip_lists):
    for index, settings in enumerate(ip_lists, start=1):
        if settings.get("enabled"):
            return "list%d" % index
    return ""


def node_latency_max(cfg, node):
    """Effective latency cap (ms) for a node, 0 meaning unlimited.

    A CM list can carry its own cap because regions differ: JP/HK can be kept
    under ~120ms while US/EU candidates are usually slower.  A positive
    per-list value overrides the global ``latency_max``; 0 inherits it.
    """
    lists = cfg.get("ip_lists") or []
    chosen = str(node.get("ip_list") or "").strip()
    if not chosen:
        for index, item in enumerate(lists):
            if item.get("enabled"):
                chosen = "list%d" % (index + 1)
                break
    if chosen.startswith("list"):
        try:
            index = int(chosen[4:]) - 1
        except ValueError:
            index = -1
        if 0 <= index < len(lists):
            try:
                limit = int(lists[index].get("latency_max") or 0)
            except (TypeError, ValueError):
                limit = 0
            if limit > 0:
                return limit
    try:
        return int(cfg.get("latency_max") or 0)
    except (TypeError, ValueError):
        return 0


def node_family_filter(cfg, node):
    """Return ``(allow_v4, allow_v6)`` implied by the node's IP list config."""
    lists = cfg.get("ip_lists") or []
    chosen = str(node.get("ip_list") or "").strip()
    if not chosen:
        for index, item in enumerate(lists):
            if item.get("enabled"):
                chosen = "list%d" % (index + 1)
                break
    if chosen.startswith("list"):
        try:
            index = int(chosen[4:]) - 1
        except ValueError:
            index = -1
        if 0 <= index < len(lists):
            regions = lists[index].get("regions") or []
            wanted = {str(item).strip().upper() for item in regions if str(item).strip()}
            want_v6 = "V6" in wanted
            wanted.discard("V6")
            if not wanted and not want_v6:
                return True, True
            return bool(wanted), want_v6
    return True, True


def node_ip_allowed(cfg, node, ip):
    """按节点所属列表的地址族判断该 IP 是否允许（避免 IPv4 节点用 IPv6）。"""
    allow_v4, allow_v6 = node_family_filter(cfg, node)
    return allow_v6 if ":" in str(ip) else allow_v4


def _retest_asn_key(ip):
    """机房归组键：ASN；IPv6/未解析到 ASN 时按 IP 单独分组。"""
    try:
        info = asn.lookup(ip)
    except Exception:
        info = None
    aid = (info or {}).get("asn", "") or ""
    return aid if aid else "ip:" + ip


def retest_candidates(cfg, nodes, logger):
    rows, _ = result.read_result()
    try:
        limit = int(cfg.get("download_count", 5) or 5)
    except (TypeError, ValueError):
        limit = 5
    limit = max(1, min(limit, 10))
    per_node = {}
    for node in nodes:
        ips = []
        server = node["parsed"].server
        try:
            ipaddress.ip_address(server)
            ips.append(server)
        except ValueError:
            pass
        node_rows = [
            row for row in rows
            if (row.node == node["name"] or (
                getattr(row, "node_id", "") and node.get("id")
                and getattr(row, "node_id", "") == node.get("id")))
            and node_ip_allowed(cfg, node, row.ip)
        ]
        # 复测也按机房控制：从上次结果（速度降序/延迟升序）选出前 limit 个机房
        # （复用 download_count 设置），把这些机房的全部结果行加入复测候选。
        keys = []
        for row in node_rows:
            key = _retest_asn_key(row.ip)
            if key not in keys:
                if len(keys) >= limit:
                    break
                keys.append(key)
        for row in node_rows:
            if _retest_asn_key(row.ip) in keys and row.ip:
                ips.append(row.ip)
        deduped = []
        for ip in ips:
            if ip and ip not in deduped:
                deduped.append(ip)
        per_node[node["name"]] = deduped[:cfg["test_count"]]
        logger.log("复测名单 [%s]：从上次结果按机房取 top-%d，候选 %d 个" % (
            node["name"], limit, len(per_node[node["name"]])))
    total = sum(len(value) for value in per_node.values())
    logger.log("复测模式：候选来自现有 result.csv / 节点原始地址（不重新下载在线列表），共 %d 个" % total)
    return CandidateSet(source="retest", per_node=per_node, limit=cfg["test_count"])


def select(cfg, nodes, mode, logger, refresh=False):
    """Pick candidate IPs for a run.

    ``refresh`` forces the normal source even in retest mode: the third round
    after a monitor failure re-fetches the online/file list instead of only
    re-testing the current (possibly dead) rows.
    """
    if mode != "retest" or refresh:
        return _normal_candidates(cfg, nodes, logger)

    candidates = retest_candidates(cfg, nodes, logger)
    # 复测只有 0/1 个候选时，这个 worker 实际上没法“择优”，一旦那一个 IP
    # 失效就会一直失败。对这些 worker 退回普通测速：按配置的 IP 来源重新
    # 拉取列表（在线 CM 源会重新下载），其余 worker 仍走复测。
    sparse = [node for node in nodes
              if len(candidates.per_node.get(node["name"], [])) <= 1]
    if not sparse:
        return candidates

    logger.warn("复测候选不足 2 个的 worker: %s；改为普通测速并重新拉取列表 IP" % (
        "、".join(node["name"] for node in sparse)))
    tasklog.event(
        "candidate_refresh",
        "复测候选不足 2 个（%s），清空后改为普通测速重新拉取列表" % (
            "、".join(node["name"] for node in sparse)))
    normal = _normal_candidates(cfg, sparse, logger)
    for node in sparse:
        name = node["name"]
        before = len(candidates.per_node.get(name, []))
        # 普通测速可能是共享列表（内置/自定义文件），用 for_node 统一取。
        candidates.per_node[name] = list(normal.for_node(name))
        logger.warn("worker [%s] 复测只有 %d 个候选，已改用普通测速候选（%d 个）" % (
            name, before, len(candidates.per_node[name])))

    if not any(candidates.per_node.values()):
        raise IpListError("复测候选不足且普通测速也没有取到候选 IP")
    return candidates


def _normal_candidates(cfg, nodes, logger):
    if cfg["ip_source"] == "online":
        entries = fetch_online(cfg["ip_online_url"], logger)
        lists = build_online_lists(entries, cfg["ip_lists"], logger)
        fallback = default_list(cfg["ip_lists"])
        per_node = {}
        for node in nodes:
            chosen = node.get("ip_list") or fallback
            if chosen and chosen in lists:
                ips = lists[chosen]
            else:
                ips = lists.get("_fallback", [])
            per_node[node["name"]] = ips
            logger.log("worker [%s] 使用 CM 列表 %s（%d 个候选，最多测 %d 个）" % (
                node["name"], chosen or "全部 :443", len(ips), cfg["test_count"]))
        return CandidateSet(source="online", per_node=per_node,
                            lists={k: v for k, v in lists.items() if not k.startswith("_")},
                            limit=cfg["test_count"])

    if cfg["ip_source"] == "builtin_ipv4":
        path = paths.BUILTIN_DIR / "ip.txt"
    elif cfg["ip_source"] == "builtin_ipv6":
        path = paths.BUILTIN_DIR / "ipv6.txt"
    else:
        path = Path(cfg["custom_ip_file"] or "")
        if not str(path) or not cfg["custom_ip_file"]:
            raise IpListError("自定义 IP 列表文件未填写")
    shared = load_file(path, all_ip=cfg["custom_allip"], limit=cfg["test_count"], logger=logger)
    return CandidateSet(source=cfg["ip_source"], shared=shared, limit=cfg["test_count"])

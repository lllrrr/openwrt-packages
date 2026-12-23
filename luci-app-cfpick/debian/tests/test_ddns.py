import json
import ssl
import unittest
import urllib.error
import urllib.parse
from unittest import mock

from cfpick import config, ddns
from cfpick.result import Row


def make_cfg(**overrides):
    data = {
        "nodes": [
            {"name": "jp", "link": "vless://u@host:443#jp",
             "ddns_domain": "jp.example.com"},
            {"name": "us", "link": "vless://u@host:443#us",
             "ddns_domain": ""},
        ],
        "ddns": {
            "enabled": True,
            "ip_count": 1,
            "ttl": 300,
            "cloudflare": {
                "api_token": "token",
                "zone_id": "",
                "zone_name": "example.com",
                "proxied": False,
            },
        },
    }
    data.update(overrides)
    return config.normalize(data)


def make_rows(entries):
    return [Row(ip=ip, latency=latency, speed=speed, node=node)
            for node, ip, latency, speed in entries]


class FakeTransport:
    """Minimal in-memory Cloudflare API for tests."""

    def __init__(self, zones=None, records=None):
        self.zones = {"example.com": "zone1"} if zones is None else dict(zones)
        self.records = {} if records is None else records
        self.calls = []
        self._next_id = 1

    def __call__(self, url, method, headers, body, timeout):
        parts = urllib.parse.urlsplit(url)
        path = parts.path[len("/client/v4"):]
        query = urllib.parse.parse_qs(parts.query)
        self.calls.append((method, path, body))
        if path == "/zones":
            name = (query.get("name") or [""])[0]
            zone_id = self.zones.get(name)
            result = [{"id": zone_id, "name": name}] if zone_id else []
            return 200, {"success": True, "result": result,
                         "result_info": {"total_pages": 1}}
        if path.endswith("/dns_records") and method == "GET":
            zone_id = path.split("/")[2]
            name = (query.get("name") or [""])[0]
            records = [record for (zid, rname), items in self.records.items()
                       if zid == zone_id and rname == name for record in items]
            return 200, {"success": True, "result": records,
                         "result_info": {"total_pages": 1}}
        if path.endswith("/dns_records") and method == "POST":
            zone_id = path.split("/")[2]
            record = dict(body or {})
            record["id"] = "rec%d" % self._next_id
            self._next_id += 1
            key = (zone_id, record["name"])
            self.records.setdefault(key, []).append(record)
            return 200, {"success": True, "result": record}
        if "/dns_records/" in path and method == "PUT":
            zone_id, record_id = path.split("/")[2], path.split("/")[4]
            for key, items in self.records.items():
                if key[0] != zone_id:
                    continue
                for index, record in enumerate(items):
                    if record.get("id") == record_id:
                        updated = dict(record)
                        updated.update(body or {})
                        items[index] = updated
                        return 200, {"success": True, "result": updated}
            return 404, {"success": False, "errors": [{"code": 81044,
                                                       "message": "Record not found"}]}
        return 404, {"success": False, "errors": [{"code": 7000,
                                                   "message": "unknown path"}]}


class DdnsTests(unittest.TestCase):
    def test_defaults_are_opt_in(self):
        cfg = config.normalize({})
        self.assertFalse(cfg["ddns"]["enabled"])
        self.assertEqual(cfg["ddns"]["provider"], "cloudflare")
        self.assertEqual(cfg["ddns"]["ip_count"], 1)
        self.assertEqual(cfg["ddns"]["ttl"], 300)
        self.assertEqual(cfg["nodes"], [])

    def test_ttl_clamp_and_domain_normalization(self):
        cfg = config.normalize({
            "nodes": [{"name": "n", "link": "vless://u@h:443#n",
                       "ddns_domain": "  JP.Example.COM. "}],
            "ddns": {"ttl": 30, "ip_count": 99},
        })
        self.assertEqual(cfg["nodes"][0]["ddns_domain"], "jp.example.com")
        self.assertEqual(cfg["ddns"]["ttl"], 60)
        self.assertEqual(cfg["ddns"]["ip_count"], 10)
        self.assertEqual(config.normalize({"ddns": {"ttl": 1}})["ddns"]["ttl"], 1)

    def test_preview_only_lists_nodes_with_domain(self):
        cfg = make_cfg()
        rows = make_rows([("jp", "1.1.1.1", 10, 5.0),
                          ("us", "2.2.2.2", 20, 4.0)])
        preview = ddns.preview(cfg, cfg["nodes"], rows)
        self.assertTrue(preview["enabled"])
        self.assertEqual(preview["error"], "")
        self.assertEqual(len(preview["nodes"]), 1)
        self.assertEqual(preview["nodes"][0]["domain"], "jp.example.com")
        self.assertEqual(preview["nodes"][0]["ips"], ["1.1.1.1"])

    def test_bare_subdomain_uses_configured_zone(self):
        cfg = make_cfg()
        cfg["nodes"][0]["ddns_domain"] = "jp"
        preview = ddns.preview(cfg, cfg["nodes"],
                               make_rows([("jp", "1.1.1.1", 10, 5.0)]))
        self.assertEqual(preview["nodes"][0]["domain"], "jp.example.com")
        self.assertEqual(preview["nodes"][0]["error"], "")

    def test_preview_skips_disabled_nodes(self):
        cfg = make_cfg()
        cfg["nodes"][0]["enabled"] = False
        preview = ddns.preview(cfg, cfg["nodes"],
                               make_rows([("jp", "1.1.1.1", 10, 5.0)]))
        self.assertEqual(preview["nodes"], [])

    def test_preview_without_token_reports_error(self):
        cfg = make_cfg(ddns={"enabled": True, "cloudflare": {}})
        preview = ddns.preview(cfg, cfg["nodes"], [])
        self.assertIn("Token", preview["error"])

    def test_apply_creates_missing_record(self):
        cfg = make_cfg()
        transport = FakeTransport()
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "5.6.7.8", 12, 8.0)]),
                            client=client)
        self.assertTrue(report["ok"], report)
        self.assertEqual(report["created"], 1)
        record = transport.records[("zone1", "jp.example.com")][0]
        self.assertEqual(record["type"], "A")
        self.assertEqual(record["content"], "5.6.7.8")
        self.assertFalse(record["proxied"])

    def test_apply_updates_existing_record_idempotently(self):
        cfg = make_cfg()
        transport = FakeTransport(records={
            ("zone1", "jp.example.com"): [{
                "id": "rec-old", "type": "A", "name": "jp.example.com",
                "content": "1.1.1.1", "ttl": 300, "proxied": False,
            }],
        })
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "9.9.9.9", 12, 8.0)]),
                            client=client)
        self.assertEqual(report["updated"], 1)
        self.assertEqual(report["created"], 0)
        self.assertEqual(transport.records[("zone1", "jp.example.com")][0]["id"],
                         "rec-old")
        self.assertEqual(transport.records[("zone1", "jp.example.com")][0]["content"],
                         "9.9.9.9")

        # Same IP again: no PUT/POST at all.
        before = len(transport.calls)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "9.9.9.9", 12, 8.0)]),
                            client=client)
        self.assertEqual(report["unchanged"], 1)
        self.assertEqual(report["updated"], 0)
        mutations = [call for call in transport.calls[before:]
                     if call[0] in ("PUT", "POST")]
        self.assertEqual(mutations, [])

    def test_apply_ipv6_uses_aaaa(self):
        cfg = make_cfg()
        transport = FakeTransport()
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "2606:4700::1", 12, 8.0)]),
                            client=client)
        self.assertEqual(report["created"], 1)
        self.assertEqual(transport.records[("zone1", "jp.example.com")][0]["type"],
                         "AAAA")

    def test_apply_keeps_multiple_ips_in_order_and_count(self):
        cfg = make_cfg(ddns={
            "enabled": True, "ip_count": 2,
            "cloudflare": {"api_token": "token", "zone_name": "example.com"},
        })
        transport = FakeTransport()
        client = ddns.CloudflareClient("token", transport=transport)
        rows = make_rows([
            ("jp", "1.1.1.1", 10, 9.0),
            ("jp", "2.2.2.2", 11, 8.0),
            ("jp", "3.3.3.3", 12, 7.0),
        ])
        ddns.apply(cfg, cfg["nodes"], rows, client=client)
        contents = [record["content"] for record
                    in transport.records[("zone1", "jp.example.com")]]
        self.assertEqual(contents, ["1.1.1.1", "2.2.2.2"])

    def test_zone_is_derived_from_domain(self):
        cfg = make_cfg(ddns={
            "enabled": True,
            "cloudflare": {"api_token": "token"},
        })
        transport = FakeTransport(zones={"example.com": "zone1"})
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "1.1.1.1", 10, 2.0)]),
                            client=client)
        self.assertTrue(report["ok"], report)
        zone_queries = [call for call in transport.calls
                        if call[0] == "GET" and call[1] == "/zones"]
        # The exact hostname is tried first, then its parent domain.
        self.assertLessEqual(len(zone_queries), 2)
        self.assertGreaterEqual(len(zone_queries), 1)
        self.assertEqual(
            transport.records[("zone1", "jp.example.com")][0]["content"], "1.1.1.1")

    def test_missing_zone_is_reported(self):
        cfg = make_cfg(ddns={
            "enabled": True,
            "cloudflare": {"api_token": "token"},
        })
        transport = FakeTransport(zones={})
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "1.1.1.1", 10, 2.0)]),
                            client=client)
        self.assertFalse(report["ok"])
        self.assertIn("Zone", report["nodes"][0]["error"])

    def test_missing_token_does_not_call_api(self):
        cfg = make_cfg(ddns={"enabled": True, "cloudflare": {}})
        transport = FakeTransport()
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "1.1.1.1", 10, 2.0)]),
                            client=client)
        self.assertFalse(report["ok"])
        self.assertIn("Token", report["error"])
        self.assertEqual(transport.calls, [])

    def test_failure_on_one_node_does_not_stop_others(self):
        cfg = make_cfg(ddns={
            "enabled": True,
            "cloudflare": {"api_token": "token"},
        })
        cfg["nodes"][1]["ddns_domain"] = "broken.example.net"
        transport = FakeTransport(zones={"example.com": "zone1"})
        client = ddns.CloudflareClient("token", transport=transport)
        rows = make_rows([("jp", "1.1.1.1", 10, 2.0),
                          ("us", "2.2.2.2", 11, 1.0)])
        report = ddns.apply(cfg, cfg["nodes"], rows, client=client)
        self.assertFalse(report["ok"])
        self.assertEqual(report["failed"], 1)
        self.assertEqual(len(report["nodes"]), 2)
        # 汇总逐节点列出结果，而不是只给一个失败计数
        self.assertIn("jp.example.com", report["error"])
        self.assertIn("broken.example.net", report["error"])
        self.assertIn("jp.example.com", "；".join(report["summary"]))
        self.assertEqual(transport.records[("zone1", "jp.example.com")][0]["content"],
                         "1.1.1.1")

    def test_node_id_matches_after_remark_rename(self):
        cfg = make_cfg()
        node = {"name": "new-name", "node_id": "MrHOrfnH",
                "ddns_domain": "jp.example.com", "enabled": True}
        row = Row(ip="1.1.1.1", latency=10, speed=2.0,
                  node="old-name", node_id="MrHOrfnH")
        report = ddns.preview(cfg, [node], [row])
        self.assertEqual(report["nodes"][0]["ips"], ["1.1.1.1"])

    def test_legacy_row_matches_by_name_without_id(self):
        cfg = make_cfg()
        node = {"name": "jp", "ddns_domain": "jp.example.com", "enabled": True}
        row = Row(ip="1.1.1.1", latency=10, speed=2.0, node="jp")
        report = ddns.preview(cfg, [node], [row])
        self.assertEqual(report["nodes"][0]["ips"], ["1.1.1.1"])

    def test_disabled_is_noop(self):
        cfg = make_cfg(ddns={"enabled": False, "cloudflare": {"api_token": "token"}})
        transport = FakeTransport()
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "1.1.1.1", 10, 2.0)]),
                            client=client)
        self.assertFalse(report["enabled"])
        self.assertEqual(report["nodes"], [])
        self.assertEqual(transport.calls, [])

    def test_proxied_record_is_disabled_for_opt_ip_writes(self):
        cfg = make_cfg()
        transport = FakeTransport(records={
            ("zone1", "jp.example.com"): [{
                "id": "rec1", "type": "A", "name": "jp.example.com",
                "content": "1.1.1.1", "ttl": 300, "proxied": True,
            }],
        })
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "1.1.1.1", 10, 2.0)]),
                            client=client)
        self.assertEqual(report["updated"], 1)
        self.assertFalse(transport.records[("zone1", "jp.example.com")][0]["proxied"])

    def test_api_error_message_is_surfaced(self):
        cfg = make_cfg()

        class ErrorTransport:
            def __init__(self):
                self.calls = []

            def __call__(self, url, method, headers, body, timeout):
                self.calls.append((method, url, body))
                if "/zones?" in url:
                    return 200, {"success": True,
                                 "result": [{"id": "zone1", "name": "example.com"}],
                                 "result_info": {"total_pages": 1}}
                return 403, {"success": False, "errors": [
                    {"code": 9109, "message": "Invalid access token"}]}

        transport = ErrorTransport()
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "1.1.1.1", 10, 2.0)]),
                            client=client)
        self.assertFalse(report["ok"])
        self.assertIn("Invalid access token", report["nodes"][0]["error"])

    def test_domain_outside_configured_zone_is_rejected(self):
        cfg = make_cfg()  # ddns.cloudflare.zone_name == example.com
        cfg["nodes"][0]["ddns_domain"] = "jp.other.net"
        transport = FakeTransport()
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "1.1.1.1", 10, 2.0)]),
                            client=client)
        self.assertFalse(report["ok"])
        self.assertIn("Zone", report["nodes"][0]["error"])
        self.assertEqual(transport.calls, [])

    def test_bad_domain_is_reported_without_network(self):
        cfg = make_cfg()
        cfg["nodes"][0]["ddns_domain"] = "not a domain"
        transport = FakeTransport()
        client = ddns.CloudflareClient("token", transport=transport)
        report = ddns.apply(cfg, cfg["nodes"],
                            make_rows([("jp", "1.1.1.1", 10, 2.0)]),
                            client=client)
        self.assertFalse(report["ok"])
        self.assertIn("格式", report["nodes"][0]["error"])
        self.assertEqual(transport.calls, [])


class _FakeResponse:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self):
        return b'{"success": true, "result": []}'


class _FlakyOpener:
    """Fails the first ``failures`` calls, then answers like Cloudflare."""

    def __init__(self, failures, error=None):
        self.failures = failures
        self.error = error or urllib.error.URLError(ssl.SSLError("handshake timed out"))
        self.calls = 0

    def open(self, request, timeout=None):
        self.calls += 1
        if self.calls <= self.failures:
            raise self.error
        return _FakeResponse()


class TransportRetryTests(unittest.TestCase):
    """瞬时 TLS/连接失败应自动重试，且 POST 不会重复建记录。"""

    def run_transport(self, method, opener):
        with mock.patch.object(ddns.urllib.request, "build_opener",
                               return_value=opener), \
             mock.patch.object(ddns.time, "sleep"):
            return ddns._http_transport("https://example.test/api", method,
                                        {}, None, 1)

    def test_handshake_failure_is_retried(self):
        opener = _FlakyOpener(2)
        status, payload = self.run_transport("GET", opener)
        self.assertEqual(status, 200)
        self.assertEqual(opener.calls, 3)

    def test_post_handshake_failure_is_retried(self):
        # 握手阶段失败说明请求没到 Cloudflare，重试 POST 不会建出重复记录。
        opener = _FlakyOpener(1)
        status, _ = self.run_transport("POST", opener)
        self.assertEqual(status, 200)
        self.assertEqual(opener.calls, 2)

    def test_post_read_timeout_is_not_retried(self):
        opener = _FlakyOpener(3, urllib.error.URLError(TimeoutError("timed out")))
        with self.assertRaises(ddns.DdnsError):
            self.run_transport("POST", opener)
        self.assertEqual(opener.calls, 1)

    def test_put_timeout_is_retried(self):
        opener = _FlakyOpener(2, urllib.error.URLError(TimeoutError("timed out")))
        status, _ = self.run_transport("PUT", opener)
        self.assertEqual(status, 200)
        self.assertEqual(opener.calls, 3)

    def test_http_error_is_not_retried(self):
        error = urllib.error.HTTPError(
            "https://example.test/api", 400, "Bad Request", {}, None)
        opener = _FlakyOpener(1, error)
        status, _ = self.run_transport("GET", opener)
        self.assertEqual(status, 400)
        self.assertEqual(opener.calls, 1)

    def test_retry_safe_rules(self):
        handshake = urllib.error.URLError(ssl.SSLError("handshake"))
        timeout = urllib.error.URLError(TimeoutError("timed out"))
        self.assertTrue(ddns._retry_safe(handshake, "POST"))
        self.assertTrue(ddns._retry_safe(timeout, "GET"))
        self.assertTrue(ddns._retry_safe(timeout, "PUT"))
        self.assertFalse(ddns._retry_safe(timeout, "POST"))


class UciApplyNodeFilterTests(unittest.TestCase):
    def test_uci_apply_node_filter_limits_ddns_to_one_worker(self):
        from types import SimpleNamespace
        from cfpick import __main__ as cli
        from cfpick import passwall

        args = SimpleNamespace(result="/tmp/r.csv", node="id-a")
        with mock.patch.object(passwall, "ddns_config", return_value={"enabled": True}), \
             mock.patch.object(passwall, "node_ip_ddns", return_value=[
                 {"node": "id-a", "name": "a", "domain": "a.example.com"},
                 {"node": "id-b", "name": "b", "domain": "b.example.com"}]), \
             mock.patch.object(cli.result, "read_result",
                               return_value=([Row(ip="1.1.1.1")], "2026-12-23 01:00:00")), \
             mock.patch.object(cli.ddns, "apply", return_value={"ok": True}) as apply, \
             mock.patch.object(cli, "_print_json"):
            rc = cli.cmd_ddns_uci_apply(args)
        self.assertEqual(rc, 0)
        nodes = apply.call_args.args[1]
        self.assertEqual([n["node_id"] for n in nodes], ["id-a"])


if __name__ == "__main__":
    unittest.main()

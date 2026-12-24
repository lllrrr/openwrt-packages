import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from cfpick import iplists


class FileListTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "ip.txt"

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, text):
        self.path.write_text(text, encoding="utf-8")

    def test_cidr_and_plain_and_ports(self):
        self.write("1.2.3.0/30\n5.6.7.8\n# comment\n9.9.9.9:8443#JP\n")
        values = iplists.load_file(self.path, all_ip=False, limit=10)
        self.assertIn("5.6.7.8", values)
        self.assertIn("9.9.9.9", values)
        self.assertEqual(len(values), 3)
        self.assertTrue(any(value.startswith("1.2.3.") for value in values))

    def test_all_ips_in_small_network(self):
        self.write("10.0.0.0/30\n")
        values = iplists.load_file(self.path, all_ip=True, limit=10)
        self.assertEqual(values, ["10.0.0.1", "10.0.0.2"])

    def test_limit(self):
        self.write("10.0.0.0/16\n")
        values = iplists.load_file(self.path, all_ip=True, limit=7)
        self.assertEqual(len(values), 7)

    def test_invalid_lines_ignored(self):
        self.write("not-an-ip\n5.6.7.8\n")
        values = iplists.load_file(self.path)
        self.assertEqual(values, ["5.6.7.8"])

    def test_bracketed_ipv6_lines(self):
        self.write("[2606:4700::1]:443#JP\n[2a06:98c1:3108::1]#SG\n"
                   "2606:4700::2\n")
        values = iplists.load_file(self.path, limit=10)
        self.assertIn("2606:4700::1", values)
        self.assertIn("2a06:98c1:3108::1", values)
        self.assertIn("2606:4700::2", values)

    def test_missing_file(self):
        with self.assertRaises(iplists.IpListError):
            iplists.load_file(Path(self.tmp.name) / "nope.txt")


class OnlineParseTests(unittest.TestCase):
    def test_ipv4(self):
        self.assertEqual(iplists.parse_online_line("1.2.3.4:443#JP"),
                         ("1.2.3.4", 443, "JP"))

    def test_ipv6_with_port(self):
        self.assertEqual(iplists.parse_online_line("[2606:4700::1]:8443#US"),
                         ("2606:4700::1", 8443, "US"))

    def test_ipv6_without_port_defaults_443(self):
        self.assertEqual(iplists.parse_online_line("[2a06:98c1:3108::1]#SG"),
                         ("2a06:98c1:3108::1", 443, "SG"))

    def test_ipv6_is_normalised(self):
        self.assertEqual(iplists.parse_online_line(
            "[2606:4700:0:0:0:0:0:1]:443#US")[0], "2606:4700::1")

    def test_invalid_lines(self):
        for line in ("", "# comment", "1.2.3.4#JP", "[not-v6]:443#JP",
                     "1.2.3.4:99999#JP", "2606:4700::1:443#US"):
            self.assertIsNone(iplists.parse_online_line(line), line)

    def test_parse_text_mixed_dedupes(self):
        entries = iplists._parse_online_text(
            "1.1.1.1:443#JP\n1.1.1.1:443#JP\n"
            "[2606:4700::1]:443#US\n[2606:4700:0:0:0:0:0:1]:443#US\n")
        self.assertEqual(entries, [("1.1.1.1", 443, "JP"),
                                   ("2606:4700::1", 443, "US")])

    def test_format_roundtrip(self):
        for entry in (("1.1.1.1", 443, "JP"),
                      ("2606:4700::1", 8443, "US")):
            self.assertEqual(
                iplists.parse_online_line(iplists.format_online_line(*entry)),
                entry)


class LatencyCapTests(unittest.TestCase):
    def test_list_cap_overrides_global(self):
        cfg = {
            "latency_max": 300,
            "ip_lists": [
                {"enabled": True, "latency_max": 120},
                {"enabled": False, "latency_max": 0},
            ],
        }
        self.assertEqual(iplists.node_latency_max(cfg, {"ip_list": "list1"}), 120)
        self.assertEqual(iplists.node_latency_max(cfg, {"ip_list": "list2"}), 300)

    def test_default_enabled_list(self):
        cfg = {"latency_max": 0, "ip_lists": [
            {"enabled": False, "latency_max": 99},
            {"enabled": True, "latency_max": 150},
        ]}
        self.assertEqual(iplists.node_latency_max(cfg, {}), 150)

    def test_zero_falls_back_to_global(self):
        cfg = {"latency_max": 250,
               "ip_lists": [{"enabled": True, "latency_max": 0}]}
        self.assertEqual(iplists.node_latency_max(cfg, {"ip_list": "list1"}), 250)


class OnlineTests(unittest.TestCase):
    def test_build_lists_filters_port_and_region(self):
        entries = [
            ("1.1.1.1", 443, "JP"),
            ("1.1.1.2", 443, "SG"),
            ("1.1.1.3", 443, "US"),
            ("1.1.1.4", 8443, "JP"),
        ]
        settings = [
            {"enabled": True, "name": "asia", "regions": ["JP", "SG"], "port": 443},
            {"enabled": True, "name": "alt", "regions": [], "port": 8443},
            {"enabled": False, "name": "", "regions": [], "port": 443},
        ]
        lists = iplists.build_online_lists(entries, settings, None)
        self.assertEqual(lists["list1"], ["1.1.1.1", "1.1.1.2"])
        self.assertEqual(lists["list2"], ["1.1.1.4"])
        self.assertNotIn("list3", lists)
        self.assertEqual(lists["_fallback"], ["1.1.1.1", "1.1.1.2", "1.1.1.3"])

    def test_default_list(self):
        settings = [
            {"enabled": False},
            {"enabled": True},
        ]
        self.assertEqual(iplists.default_list(settings), "list2")

    def test_v6_region_selects_ipv6(self):
        entries = [
            ("1.1.1.1", 443, "JP"),
            ("2606:4700::1", 443, "US"),
            ("2606:4700::2", 443, "V6"),
            ("2a06:98c1::1", 8443, "V6"),
        ]
        settings = [{"enabled": True, "regions": ["V6"], "port": 443}]
        lists = iplists.build_online_lists(entries, settings, None)
        self.assertEqual(lists["list1"], ["2606:4700::1", "2606:4700::2"])

    def test_v6_and_country_are_or(self):
        entries = [
            ("1.1.1.1", 443, "JP"),
            ("1.1.1.2", 443, "SG"),
            ("2606:4700::1", 443, "US"),
        ]
        settings = [{"enabled": True, "regions": ["JP", "V6"], "port": 443}]
        lists = iplists.build_online_lists(entries, settings, None)
        self.assertEqual(lists["list1"], ["1.1.1.1", "2606:4700::1"])


class _Log:
    def __init__(self):
        self.lines = []

    def log(self, message, level="INFO"):
        self.lines.append(str(message))

    def warn(self, message):
        self.log(message, level="WARN")

    def error(self, message):
        self.log(message, level="ERROR")


class MultiSourceTests(unittest.TestCase):
    """在线源支持多个地址，逐个下载后合并；单个源失败只跳过它。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.log = _Log()

    def tearDown(self):
        self.tmp.cleanup()

    def test_split_urls(self):
        self.assertEqual(iplists.split_urls("https://a https://b\nhttps://c,https://d"),
                         ["https://a", "https://b", "https://c", "https://d"])
        self.assertEqual(iplists.split_urls(""), [])

    def fetch(self, value, pages):
        def fake(url, timeout, logger):
            if url not in pages:
                raise OSError("boom")
            return pages[url]

        with mock.patch("cfpick.iplists._fetch_text", side_effect=fake), \
                mock.patch.object(iplists.paths, "ONLINE_CACHE",
                                  self.dir / "online_raw.txt"), \
                mock.patch.object(iplists.paths, "STATE_DIR", self.dir):
            return iplists.fetch_online(value, self.log)

    def test_merges_sources_and_dedupes(self):
        entries = self.fetch(
            "https://a\nhttps://b",
            {"https://a": "1.1.1.1:443#JP\n2.2.2.2:443#US\n",
             "https://b": "2.2.2.2:443#US\n3.3.3.3:8443#SG\n"})
        self.assertEqual(entries, [("1.1.1.1", 443, "JP"),
                                   ("2.2.2.2", 443, "US"),
                                   ("3.3.3.3", 8443, "SG")])

    def test_failed_source_is_skipped(self):
        entries = self.fetch(
            "https://bad https://a",
            {"https://a": "5.6.7.8:443#JP\n"})
        self.assertEqual(entries, [("5.6.7.8", 443, "JP")])
        self.assertTrue(any("跳过" in line for line in self.log.lines))

    def test_uses_cache_when_all_sources_fail(self):
        (self.dir / "online_raw.txt").write_text("9.9.9.9:443#SG\n",
                                                 encoding="utf-8")
        entries = self.fetch("https://bad", {})
        self.assertEqual(entries, [("9.9.9.9", 443, "SG")])

    def test_ipv6_cache_roundtrip(self):
        entries = self.fetch("https://a",
                             {"https://a": "[2606:4700::1]:443#US\n"})
        self.assertEqual(entries, [("2606:4700::1", 443, "US")])
        cached = (self.dir / "online_raw.txt").read_text(encoding="utf-8").strip()
        self.assertEqual(cached, "[2606:4700::1]:443#US")

    def test_uses_ipv6_cache_when_all_sources_fail(self):
        (self.dir / "online_raw.txt").write_text("[2606:4700::1]:8443#US\n",
                                                 encoding="utf-8")
        entries = self.fetch("https://bad", {})
        self.assertEqual(entries, [("2606:4700::1", 8443, "US")])


class RetestFallbackTests(unittest.TestCase):
    """复测只有 0/1 个候选的 worker 应退回普通测速重新取列表。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "ip.txt"
        self.path.write_text("5.6.7.8\n9.9.9.9\n", encoding="utf-8")
        self.cfg = {
            "ip_source": "custom",
            "custom_ip_file": str(self.path),
            "custom_allip": False,
            "test_count": 30,
            "ip_lists": [],
            "ip_online_url": "",
        }
        self.log = _Log()

    def tearDown(self):
        self.tmp.cleanup()

    @staticmethod
    def node(name, server):
        return {"name": name, "ip_list": "", "ddns_domain": "",
                "parsed": types.SimpleNamespace(server=server)}

    def select(self, nodes, rows):
        with mock.patch("cfpick.iplists.result.read_result",
                        return_value=(rows, None)):
            return iplists.select(self.cfg, nodes, "retest", self.log)

    def test_two_candidates_stay_retest(self):
        nodes = [self.node("A", "2.2.2.2")]
        rows = [types.SimpleNamespace(node="A", ip="1.1.1.1")]
        chosen = self.select(nodes, rows)
        self.assertEqual(chosen.source, "retest")
        self.assertEqual(chosen.per_node["A"], ["2.2.2.2", "1.1.1.1"])
        self.assertFalse(any("普通测速" in line for line in self.log.lines))

    def test_single_candidate_falls_back_to_list(self):
        nodes = [self.node("A", "1.1.1.1")]
        rows = [types.SimpleNamespace(node="A", ip="1.1.1.1")]
        chosen = self.select(nodes, rows)
        self.assertEqual(chosen.per_node["A"], ["5.6.7.8", "9.9.9.9"])
        self.assertTrue(any("改为普通测速" in line for line in self.log.lines))

    def test_no_candidate_falls_back_to_list(self):
        nodes = [self.node("A", "example.com")]
        chosen = self.select(nodes, [])
        self.assertEqual(chosen.per_node["A"], ["5.6.7.8", "9.9.9.9"])

    def test_sparse_worker_does_not_affect_others(self):
        nodes = [self.node("A", "1.1.1.1"), self.node("B", "3.3.3.3")]
        rows = [
            types.SimpleNamespace(node="A", ip="1.1.1.1"),
            types.SimpleNamespace(node="B", ip="3.3.3.3"),
            types.SimpleNamespace(node="B", ip="4.4.4.4"),
        ]
        chosen = self.select(nodes, rows)
        self.assertEqual(chosen.per_node["A"], ["5.6.7.8", "9.9.9.9"])
        self.assertEqual(chosen.per_node["B"], ["3.3.3.3", "4.4.4.4"])

    def test_retest_limits_to_top_download_count_datacenters(self):
        self.cfg["download_count"] = 2
        nodes = [self.node("A", "9.0.0.1")]
        rows = [
            types.SimpleNamespace(node="A", ip="1.1.1.1"),
            types.SimpleNamespace(node="A", ip="1.1.1.2"),
            types.SimpleNamespace(node="A", ip="2.2.2.2"),
            types.SimpleNamespace(node="A", ip="3.3.3.3"),
        ]
        asn_map = {"1.1.1.1": "AS1", "1.1.1.2": "AS1",
                   "2.2.2.2": "AS2", "3.3.3.3": "AS3"}
        with mock.patch("cfpick.iplists.asn.lookup",
                        side_effect=lambda ip: {"asn": asn_map[ip]}):
            chosen = self.select(nodes, rows)
        self.assertEqual(chosen.per_node["A"],
                         ["9.0.0.1", "1.1.1.1", "1.1.1.2", "2.2.2.2"])
        self.assertTrue(any("按机房取 top-2" in line for line in self.log.lines))

    def test_retest_filters_address_family_of_node_list(self):
        self.cfg["ip_lists"] = [
            {"enabled": True, "regions": ["JP", "SG"], "port": 443,
             "latency_max": 0}]
        self.cfg["download_count"] = 5
        node = self.node("A", "9.0.0.1")
        node["ip_list"] = "list1"
        rows = [
            types.SimpleNamespace(node="A", ip="1.1.1.1"),
            types.SimpleNamespace(
                node="A", ip="2606:4700:9a63:522b:398d:f3f0:633e:261e"),
        ]
        chosen = self.select([node], rows)
        self.assertEqual(chosen.per_node["A"], ["9.0.0.1", "1.1.1.1"])

    def test_retest_v6_only_list_drops_ipv4_rows(self):
        self.cfg["ip_lists"] = [
            {"enabled": True, "regions": ["V6"], "port": 443,
             "latency_max": 0}]
        self.cfg["download_count"] = 5
        node = self.node("A", "2606:4700::1")
        node["ip_list"] = "list1"
        rows = [
            types.SimpleNamespace(node="A", ip="2606:4700::2"),
            types.SimpleNamespace(node="A", ip="8.8.8.8"),
        ]
        chosen = self.select([node], rows)
        self.assertEqual(chosen.per_node["A"], ["2606:4700::1", "2606:4700::2"])

    def test_refresh_uses_normal_list_in_retest_mode(self):
        nodes = [self.node("A", "2.2.2.2")]
        rows = [types.SimpleNamespace(node="A", ip="1.1.1.1")]
        with mock.patch("cfpick.iplists.result.read_result") as reader:
            chosen = iplists.select(self.cfg, nodes, "retest", self.log,
                                    refresh=True)
            reader.assert_not_called()
        self.assertEqual(chosen.shared, ["5.6.7.8", "9.9.9.9"])

    def test_start_mode_unchanged(self):
        nodes = [self.node("A", "1.1.1.1")]
        with mock.patch("cfpick.iplists.result.read_result") as reader:
            chosen = iplists.select(self.cfg, nodes, "start", self.log)
            reader.assert_not_called()
        self.assertEqual(chosen.shared, ["5.6.7.8", "9.9.9.9"])


if __name__ == "__main__":
    unittest.main()

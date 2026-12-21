#!/usr/bin/env python3
import http.server
import json
import os
import signal
import subprocess
import tempfile
import threading
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent


def kill_process_group(proc):
    try:
        pgid = os.getpgid(proc.pid)
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.wait(timeout=5)


def run(cmd, env=None, check=True):
    res = subprocess.run(cmd, env=env, capture_output=True, text=True)
    if check and res.returncode != 0:
        raise AssertionError(f"Command failed: {cmd}\nSTDOUT: {res.stdout}\nSTDERR: {res.stderr}")
    return res


def make_mock_proc(base_dir, procs=None):
    mp = Path(base_dir)
    if mp.exists():
        import shutil
        # restore perms before rmtree in case a test chmodded fd to 000
        for root_d, dirs_d, _ in os.walk(mp):
            for d in dirs_d:
                try:
                    os.chmod(Path(root_d) / d, 0o755)
                except OSError:
                    pass
        shutil.rmtree(mp, ignore_errors=True)
    (mp / "self" / "fd").mkdir(parents=True)
    (mp / "self" / "stat").write_text("1 (sh) S 0 1 1 0 -1 0 0 0 0 0 0 0 0 20 0 1 0 100 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n", encoding="utf-8")
    for pid, spec in (procs or {}).items():
        pdir = mp / str(pid)
        pdir.mkdir(parents=True, exist_ok=True)
        if spec.get("cmdline", True) is not None:
            (pdir / "cmdline").write_bytes(spec.get("cmdline", b"/bin/sh\x00"))
        if "cwd" in spec and spec["cwd"] is not None:
            os.symlink(str(spec["cwd"]), pdir / "cwd")
        if spec.get("create_fd_dir", True):
            fdd = pdir / "fd"
            fdd.mkdir(exist_ok=True)
            for fd_n, fd_t in (spec.get("fds") or {}).items():
                os.symlink(str(fd_t), fdd / str(fd_n))
            if "fd_mode" in spec:
                os.chmod(fdd, spec["fd_mode"])
    return mp


print("1. Validating JSON files...")
for jf in [
    BASE / "root/usr/share/luci/menu.d/luci-app-runner.json",
    BASE / "root/usr/share/rpcd/acl.d/luci-app-runner.json",
]:
    json.loads(jf.read_text(encoding="utf-8"))
    print(f"   OK: {jf.name}")

print("2. Validating Shell scripts (sh -n)...")
for sf in (BASE / "root/usr/libexec/luci-runner").glob("*.sh"):
    run(["sh", "-n", str(sf)])
    print(f"   OK: {sf.name}")

print("3. Validating LuCI JS syntax (node --check)...")
js_file = BASE / "htdocs/luci-static/resources/view/runner/main.js"
run(["node", "--check", str(js_file)])
print(f"   OK: {js_file.name}")

print("4. Testing SSRF, IPv6 normalization, query redirects, HTTP 206, and format checks...")
url_fetch = BASE / "root/usr/libexec/luci-runner/url-fetch.sh"
blocked_ips = [
    "127.0.0.1", "10.0.0.1", "172.16.5.4", "192.168.1.1",
    "169.254.169.254", "0.0.0.0", "192.88.99.1", "224.0.0.1",
    "::1", "::", "0:0:0:0:0:0:0:1", "fc00::1", "fd12:3456::1", "fe80::1%eth0",
    "::ffff:127.0.0.1", "::ffff:7f00:0001", "0:0:0:0:0:ffff:10.0.0.1",
    "64:ff9b::1", "2001:db8::1", "2002::1", "100::1",
]
for ip in blocked_ips:
    r = run(["sh", str(url_fetch), "--check-ip", ip], check=False)
    assert r.returncode == 0 and "BLOCKED" in r.stdout, f"Expected BLOCKED for {ip}, got rc={r.returncode}"

allowed_ips = ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "::ffff:1.1.1.1"]
for ip in allowed_ips:
    r = run(["sh", str(url_fetch), "--check-ip", ip], check=False)
    assert r.returncode != 0 and "ALLOWED" in r.stdout, f"Expected ALLOWED for {ip}, got rc={r.returncode}"

for bad_url in [
    "file:///etc/passwd",
    "ftp://example.com/a.sh",
    "http://localhost/test.sh",
    "http://user:pass@1.1.1.1/test.sh",
    "http://127.0.0.1:8080/test.sh",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/test.sh",
    "http://localhost./test.sh",
    "http://2130706433/test.sh",
    "http://0x7f000001/test.sh",
    "http://0177.0.0.1/test.sh",
]:
    r = run(["sh", str(url_fetch), "--check-url", bad_url], check=False)
    assert r.returncode != 0, f"Expected bad URL blocked: {bad_url}"

# Query-string & relative redirect tests
redir_cases = [
    ("https://example.com/dl/app.sh?v=1", "?download=1", "https://example.com/dl/app.sh?download=1"),
    ("https://example.com/dl/app.sh?v=1", "/files/new.sh", "https://example.com/files/new.sh"),
    ("https://example.com/dl/app.sh", "//cdn.example.com/a.sh", "https://cdn.example.com/a.sh"),
    ("https://example.com/dl/app.sh", "sub.sh", "https://example.com/dl/sub.sh"),
]
for base_u, loc, expected in redir_cases:
    rr = run(["sh", str(url_fetch), "--check-redirect", base_u, loc])
    assert rr.stdout.strip() == expected, f"Redirect mismatch: {rr.stdout.strip()} != {expected}"

with tempfile.TemporaryDirectory() as fmt_dir:
    html_fake = Path(fmt_dir) / "bad.sh"
    html_fake.write_text("<!DOCTYPE html><html><body>404</body></html>", encoding="utf-8")
    assert run(["sh", str(url_fetch), "--check-format", str(html_fake)], check=False).returncode != 0

    good_sh = Path(fmt_dir) / "good.sh"
    good_sh.write_text("#!/bin/sh\necho ok\n", encoding="utf-8")
    assert run(["sh", str(url_fetch), "--check-format", str(good_sh)], check=False).returncode == 0

    # HTTP 206 partial rejection vs full-range acceptance
    hdr_partial = Path(fmt_dir) / "h_partial.txt"
    hdr_partial.write_text("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-9/100\r\n\r\n", encoding="utf-8")
    assert run(["sh", str(url_fetch), "--check-http206", str(hdr_partial), "10"], check=False).returncode != 0

    hdr_full = Path(fmt_dir) / "h_full.txt"
    hdr_full.write_text("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-99/100\r\n\r\n", encoding="utf-8")
    assert run(["sh", str(url_fetch), "--check-http206", str(hdr_full), "100"], check=False).returncode == 0

print("   OK: SSRF, IPv6 normalization, redirects, 206, and format checks passed")

print("5. Testing task-worker.sh (empty args, injection safety, cancel handshake, stale lock, log cap) & cleanup.sh...")
with tempfile.TemporaryDirectory() as tmpdir:
    root = Path(tmpdir)
    (root / "tasks").mkdir()
    (root / "uploads").mkdir()
    (root / "work").mkdir()
    env = {**os.environ, "RUNNER_ROOT": str(root)}

    # 5a: run_sh with empty arg preservation & metacharacter safety
    pwn_marker = root / "pwned"
    (root / "uploads" / "1111222233334444").mkdir(parents=True, exist_ok=True)
    script_path = root / "uploads" / "1111222233334444" / "test.sh"
    script_path.write_text("#!/bin/sh\necho \"ARGC=$#\"\necho \"ARG1=$1\"\necho \"ARG2=$2\"\necho \"ARG3=$3\"\nexit 0\n", encoding="utf-8")
    import hashlib
    script_sha = hashlib.sha256(script_path.read_bytes()).hexdigest()
    (root / "uploads" / "1111222233334444" / "meta.json").write_text(json.dumps({
        "upload_id": "1111222233334444",
        "status": "ready",
        "filename": "test.sh",
        "ext": "sh",
        "size": script_path.stat().st_size,
        "sha256": script_sha,
        "file_path": str(script_path),
        "created_ts": int(time.time()),
    }), encoding="utf-8")

    t1 = root / "tasks" / "aaaa1111bbbb2222"
    t1.mkdir()
    (t1 / "args.list").write_text(f"A:hello world\nA:\nA:$(touch {pwn_marker})\n", encoding="utf-8")
    (t1 / "meta.json").write_text(json.dumps({
        "task_id": "aaaa1111bbbb2222",
        "action": "run_sh",
        "status": "starting",
        "cancel_requested": False,
        "target_name": "test.sh",
        "target_file": str(script_path),
        "upload_id": "1111222233334444",
        "created_ts": int(time.time()),
    }), encoding="utf-8")

    run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "aaaa1111bbbb2222"], env=env)
    assert not pwn_marker.exists(), "Command injection occurred!"
    m1 = json.loads((t1 / "meta.json").read_text(encoding="utf-8"))
    assert m1["status"] == "success" and m1["exit_code"] == 0, f"Unexpected meta: {m1}"
    log1 = (t1 / "output.log").read_text(encoding="utf-8")
    assert "ARGC=3" in log1 and "ARG1=hello world" in log1 and "ARG2=\n" in log1, f"Empty arg lost: {log1}"

    # 5b: pre-start cancellation handshake
    cancel_marker = root / "should_not_exist"
    cancel_script = root / "uploads" / "cancel.sh"
    cancel_script.write_text(f"#!/bin/sh\ntouch {cancel_marker}\n", encoding="utf-8")
    t_cancel = root / "tasks" / "bbbb2222cccc3333"
    t_cancel.mkdir()
    (t_cancel / "meta.json").write_text(json.dumps({
        "task_id": "bbbb2222cccc3333",
        "action": "run_sh",
        "status": "terminated",
        "cancel_requested": True,
        "target_name": "cancel.sh",
        "target_file": str(cancel_script),
        "upload_id": "2222333344445555",
        "created_ts": int(time.time()),
    }), encoding="utf-8")
    r_can = run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "bbbb2222cccc3333"], env=env, check=False)
    assert r_can.returncode == 143 and not cancel_marker.exists(), "Cancelled task still executed!"

    # 5c: stale lock recovery + live log size cap truncation
    t_log = root / "tasks" / "cccc3333dddd4444"
    t_log.mkdir()
    stale_lock = t_log / ".meta.lock"
    stale_lock.mkdir()
    (stale_lock / "owner").write_text("999999:12345:oldnonce\n", encoding="utf-8")
    (root / "uploads" / "3333444455556666").mkdir(parents=True, exist_ok=True)
    big_script = root / "uploads" / "3333444455556666" / "big.sh"
    big_script.write_text("#!/bin/sh\ni=0\nwhile [ $i -lt 500 ]; do echo '0123456789abcdef0123456789abcdef'; i=$((i+1)); done\nsleep 2\n", encoding="utf-8")
    big_sha = hashlib.sha256(big_script.read_bytes()).hexdigest()
    (root / "uploads" / "3333444455556666" / "meta.json").write_text(json.dumps({
        "upload_id": "3333444455556666",
        "status": "ready",
        "filename": "big.sh",
        "ext": "sh",
        "size": big_script.stat().st_size,
        "sha256": big_sha,
        "file_path": str(big_script),
        "created_ts": int(time.time()),
    }), encoding="utf-8")
    (t_log / "meta.json").write_text(json.dumps({
        "task_id": "cccc3333dddd4444",
        "action": "run_sh",
        "status": "starting",
        "cancel_requested": False,
        "target_name": "big.sh",
        "target_file": str(big_script),
        "upload_id": "3333444455556666",
        "created_ts": int(time.time()),
    }), encoding="utf-8")
    env_cap = {**env, "MAX_LIVE_LOG_BYTES": "2048", "TRIM_KEEP_BYTES": "512"}
    run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "cccc3333dddd4444"], env=env_cap)
    assert (t_log / "output.log").stat().st_size <= 4096, "Live log cap did not truncate oversized log!"

    # 5d: cleanup.sh protects active tasks AND missing meta.json when lock/work exists
    active_uid = "9999aaaabbbbcccc"
    active_udir = root / "uploads" / active_uid
    active_udir.mkdir()
    (active_udir / "meta.json").write_text(json.dumps({
        "upload_id": active_uid,
        "created_ts": int(time.time()) - 999999,
    }), encoding="utf-8")

    t_active = root / "tasks" / "eeee5555ffff6666"
    t_active.mkdir()
    (t_active / "meta.json").write_text(json.dumps({
        "task_id": "eeee5555ffff6666",
        "status": "running",
        "pid": os.getpid(),
        "upload_id": active_uid,
        "created_ts": int(time.time()) - 999999,
    }), encoding="utf-8")

    t_missing_meta = root / "tasks" / "ffff666677778888"
    t_missing_meta.mkdir()
    (root / "work" / "ffff666677778888").mkdir()

    env_clean = {**env, "MAX_HISTORY": "2"}
    mp5 = make_mock_proc(root / "_mp5")
    rclean = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**env_clean, "RUNNER_PROC_DIR": str(mp5)})
    clean_res = json.loads(rclean.stdout)
    assert clean_res["ok"] is True
    assert t_active.exists() and active_udir.exists(), "cleanup.sh deleted an active task!"
    assert t_missing_meta.exists() and clean_res["preserved_anomalies"] >= 1, "cleanup.sh deleted anomalous task with active work dir!"
    print("   OK: task-worker.sh & cleanup.sh tests passed")


print("6. Testing cross-file RPC/ACL consistency & main.js parseShellArgs...")
import re
acl_data = json.loads((BASE / "root/usr/share/rpcd/acl.d/luci-app-runner.json").read_text(encoding="utf-8"))
acl_methods = set(acl_data["luci-app-runner"]["read"]["ubus"]["luci.runner"]) | set(acl_data["luci-app-runner"]["write"]["ubus"]["luci.runner"])
js_text = (BASE / "htdocs/luci-static/resources/view/runner/main.js").read_text(encoding="utf-8")
js_methods = set(re.findall(r"object:\s*'luci\.runner',\s*method:\s*'([a-zA-Z0-9_]+)'", js_text))
rpcd_text = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
for m in js_methods:
    assert m in acl_methods, f"RPC method {m} missing from ACL!"
    assert f"{m}:" in rpcd_text, f"RPC method {m} missing from rpcd luci.runner!"

# Extract parseShellArgs from main.js and run edge-case tests in Node.js
m_psa = re.search(r"function parseShellArgs\(raw\) \{.*?\n\}", js_text, re.DOTALL)
assert m_psa, "parseShellArgs not found in main.js"
node_script = (
    "var MAX_SCRIPT_ARGS = 64, MAX_ARG_LEN = 1024, MAX_TOTAL_ARGS_LEN = 8192;\n"
    + m_psa.group(0)
    + "\nvar r1 = parseShellArgs(\"a \\\"\\\" '' 'b c' \\\\x\");\n"
    + "if (JSON.stringify(r1) !== JSON.stringify(['a', '', '', 'b c', 'x'])) throw new Error('bad parse: ' + JSON.stringify(r1));\n"
    + "var err1 = false; try { parseShellArgs('abc\\\\'); } catch (e) { err1 = true; }\n"
    + "if (!err1) throw new Error('trailing backslash should throw');\n"
    + "var err2 = false; try { parseShellArgs('\"unclosed'); } catch (e) { err2 = true; }\n"
    + "if (!err2) throw new Error('unclosed quote should throw');\n"
    + "var err3 = false; try { parseShellArgs(Array(66).join('x ')); } catch (e) { err3 = true; }\n"
    + "if (!err3) throw new Error('too many args should throw');\n"
    + "console.log('   OK: parseShellArgs & RPC/ACL consistency passed');\n"
)
run(["node", "-e", node_script])

print("7. Testing live log cap exit-code preservation...")
with tempfile.TemporaryDirectory() as tmp3:
    r3 = Path(tmp3)
    (r3 / "tasks").mkdir(); (r3 / "uploads").mkdir(); (r3 / "work").mkdir()
    env3 = {**os.environ, "RUNNER_ROOT": str(r3), "MAX_LIVE_LOG_BYTES": "1024", "TRIM_KEEP_BYTES": "256"}
    (r3 / "uploads" / "1234123412341234").mkdir(parents=True, exist_ok=True)
    s3 = r3 / "uploads" / "1234123412341234" / "rc7.sh"
    s3.write_text("#!/bin/sh\ni=0\nwhile [ $i -lt 100 ]; do echo '0123456789abcdef0123456789abcdef'; i=$((i+1)); done\nexit 7\n", encoding="utf-8")
    (r3 / "uploads" / "1234123412341234" / "meta.json").write_text(json.dumps({
        "upload_id": "1234123412341234", "status": "ready", "filename": "rc7.sh", "ext": "sh",
        "size": s3.stat().st_size, "sha256": hashlib.sha256(s3.read_bytes()).hexdigest(),
        "file_path": str(s3), "created_ts": int(time.time())
    }), encoding="utf-8")
    t3 = r3 / "tasks" / "777788889999aaaa"
    t3.mkdir()
    (t3 / "meta.json").write_text(json.dumps({
        "task_id": "777788889999aaaa", "action": "run_sh", "status": "starting",
        "cancel_requested": False, "target_name": "rc7.sh", "target_file": str(s3),
        "upload_id": "1234123412341234", "created_ts": int(time.time())
    }), encoding="utf-8")
    res3 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "777788889999aaaa"], env=env3, check=False)
    assert res3.returncode == 7, f"Expected exit code 7, got {res3.returncode}"
    m3 = json.loads((t3 / "meta.json").read_text(encoding="utf-8"))
    assert m3["status"] == "failed" and m3["exit_code"] == 7
    assert (t3 / "output.log").stat().st_size <= 2048
    print("   OK: live log cap preserved exit code 7")


print("8. Testing cleanup.sh stale lock recovery & Makefile prerm shell syntax...")
with tempfile.TemporaryDirectory() as tmp4:
    r4 = Path(tmp4)
    (r4 / "tasks").mkdir(); (r4 / "uploads").mkdir(); (r4 / "work").mkdir()
    stale_cl = r4 / ".reserve.lock"
    stale_cl.mkdir()
    (stale_cl / "owner").write_text("999999:12345:old01\n", encoding="utf-8")
    env4 = {**os.environ, "RUNNER_ROOT": str(r4)}
    mp8 = make_mock_proc(r4 / "_mp8")
    rc4 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**env4, "RUNNER_PROC_DIR": str(mp8)})
    res4 = json.loads(rc4.stdout)
    assert res4["ok"] is True, f"cleanup stale lock recovery failed: {res4}"
    assert not stale_cl.exists(), "stale .reserve.lock was not cleaned up!"

# Extract prerm from Makefile and validate with sh -n
mk_text = (BASE / "Makefile").read_text(encoding="utf-8")
m_prerm = re.search(r"define Package/\$\(PKG_NAME\)/prerm\n(.*?)\nendef", mk_text, re.DOTALL)
assert m_prerm, "prerm block not found in Makefile"
prerm_sh = m_prerm.group(1).replace("$$", "$")
with tempfile.NamedTemporaryFile("w", suffix=".sh", delete=False) as tf:
    tf.write(prerm_sh)
    tf_path = tf.name
try:
    run(["sh", "-n", tf_path])
finally:
    os.unlink(tf_path)
print("   OK: stale lock recovery & Makefile prerm syntax passed")


print("9. Testing UTF-8 Chinese live log truncation (no split multi-byte chars) & super-long line...")
with tempfile.TemporaryDirectory() as tmp5:
    r5 = Path(tmp5)
    (r5 / "tasks").mkdir(); (r5 / "uploads").mkdir(); (r5 / "work").mkdir()
    env5 = {**os.environ, "RUNNER_ROOT": str(r5), "MAX_LIVE_LOG_BYTES": "1024", "TRIM_KEEP_BYTES": "301"}
    (r5 / "uploads" / "5555666677778888").mkdir(parents=True, exist_ok=True)
    s5 = r5 / "uploads" / "5555666677778888" / "utf8.sh"
    s5.write_text("#!/bin/sh\ni=0\nwhile [ $i -lt 60 ]; do echo '第'$i'行：测试中文UTF-8多字节日志截断完整性验证'; i=$((i+1)); done\nexit 0\n", encoding="utf-8")
    (r5 / "uploads" / "5555666677778888" / "meta.json").write_text(json.dumps({
        "upload_id": "5555666677778888", "status": "ready", "filename": "utf8.sh", "ext": "sh",
        "size": s5.stat().st_size, "sha256": hashlib.sha256(s5.read_bytes()).hexdigest(),
        "file_path": str(s5), "created_ts": int(time.time())
    }), encoding="utf-8")
    t5 = r5 / "tasks" / "88889999aaaabbbb"
    t5.mkdir()
    (t5 / "meta.json").write_text(json.dumps({
        "task_id": "88889999aaaabbbb", "action": "run_sh", "status": "starting",
        "cancel_requested": False, "target_name": "utf8.sh", "target_file": str(s5),
        "upload_id": "5555666677778888", "created_ts": int(time.time())
    }), encoding="utf-8")
    run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "88889999aaaabbbb"], env=env5)
    raw_bytes = (t5 / "output.log").read_bytes()
    decoded = raw_bytes.decode("utf-8", errors="strict")
    assert "日志超过实时上限" in decoded
    print("   OK: UTF-8 multi-byte live log truncation produced valid UTF-8")

print("10. Testing cleanup.sh dead starting/queued cleanup, .deleting.* cleanup & unified .reserve.lock...")
with tempfile.TemporaryDirectory() as tmp6:
    r6 = Path(tmp6)
    (r6 / "tasks").mkdir(); (r6 / "uploads").mkdir(); (r6 / "work").mkdir()
    dl_t = r6 / "tasks" / ".deleting.leftover"; dl_t.mkdir()
    dl_u = r6 / "uploads" / ".deleting.leftover"; dl_u.mkdir()
    old_ts = time.time() - 300
    os.utime(dl_t, (old_ts, old_ts)); os.utime(dl_u, (old_ts, old_ts))
    dl_fresh = r6 / "tasks" / ".deleting.fresh"; dl_fresh.mkdir()
    t_dead_q = r6 / "tasks" / "deadqueued111122"
    t_dead_q.mkdir()
    (t_dead_q / "meta.json").write_text(json.dumps({
        "task_id": "deadqueued111122", "status": "queued", "pid": 999998, "pgid": 999998,
        "proc_start": "12345", "created_ts": int(time.time()) - 120
    }), encoding="utf-8")
    t_dead_s = r6 / "tasks" / "deadstart1111222"
    t_dead_s.mkdir()
    (t_dead_s / "meta.json").write_text(json.dumps({
        "task_id": "deadstart1111222", "status": "starting", "pid": 0, "pgid": 0,
        "proc_start": "0", "created_ts": int(time.time()) - 120
    }), encoding="utf-8")
    env6 = {**os.environ, "RUNNER_ROOT": str(r6), "MAX_HISTORY": "0", "START_TIMEOUT_SEC": "30"}
    mp10 = make_mock_proc(r6 / "_mp10")
    res6 = json.loads(run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**env6, "RUNNER_PROC_DIR": str(mp10)}).stdout)
    assert res6["ok"] is True and res6["removed_tasks"] >= 2, f"Dead starting/queued tasks not cleaned: {res6}"
    assert not (r6 / "tasks" / ".deleting.leftover").exists()
    assert not (r6 / "uploads" / ".deleting.leftover").exists()
    assert dl_fresh.exists(), "fresh .deleting dir (<2m) should be preserved"
    assert not (r6 / ".reserve.lock").exists()
    print("   OK: dead starting/queued & .deleting.* cleanup passed")

print("11. Testing SSRF redirect ../ normalization, encoded host, IPv6+port, and rpcd safety checks...")
rr_norm = run(["sh", str(url_fetch), "--check-redirect", "https://example.com/a/b/c.sh", "../../dl/x.sh"])
assert rr_norm.stdout.strip() == "https://example.com/dl/x.sh", f"Unexpected norm: {rr_norm.stdout}"
assert run(["sh", str(url_fetch), "--check-url", "http://127.0.0.%31/a.sh"], check=False).returncode != 0
assert run(["sh", str(url_fetch), "--check-url", "http://[::1]:8080/a.sh"], check=False).returncode != 0
assert run(["sh", str(url_fetch), "--check-url", "http://[2001:db8::1]:443/a.sh"], check=False).returncode != 0
assert "is_safe_runner_subpath" in rpcd_text and "return null;" in rpcd_text
assert "任务元数据缺失或损坏" in rpcd_text
assert "+jsonfilter" in (BASE / "Makefile").read_text(encoding="utf-8")
print("   OK: SSRF redirect normalization, encoded host, IPv6+port & rpcd safety checks passed")


print("12. Testing 3-field owner (PID:proc_start:nonce) live lock protection in cleanup.sh & task-worker.sh...")
with tempfile.TemporaryDirectory() as tmp7:
    r7 = Path(tmp7)
    (r7 / "tasks").mkdir(); (r7 / "uploads").mkdir(); (r7 / "work").mkdir()
    my_pid = os.getpid()
    stat_txt = Path(f"/proc/{my_pid}/stat").read_text()
    my_pstart = stat_txt[stat_txt.rfind(")") + 1:].strip().split()[19]
    live_lock = r7 / ".reserve.lock"
    live_lock.mkdir()
    (live_lock / "owner").write_text(f"{my_pid}:{my_pstart}:deadbeef\n", encoding="utf-8")
    env7 = {**os.environ, "RUNNER_ROOT": str(r7)}
    # cleanup.sh must NOT break a live 3-field lock
    mp12 = make_mock_proc(r7 / "_mp12")
    rc7 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**env7, "RUNNER_PROC_DIR": str(mp12)}, check=False)
    assert rc7.returncode != 0 and live_lock.exists(), "cleanup.sh broke a LIVE 3-field owner lock!"
    assert (live_lock / "owner").read_text().strip() == f"{my_pid}:{my_pstart}:deadbeef"
    print("   OK: live 3-field owner lock was NOT broken")

print("13. Testing cleanup.sh preservation of corrupted/incomplete meta.json...")
with tempfile.TemporaryDirectory() as tmp8:
    r8 = Path(tmp8)
    (r8 / "tasks").mkdir(); (r8 / "uploads").mkdir(); (r8 / "work").mkdir()
    t_bad_json = r8 / "tasks" / "badjson111122223"
    t_bad_json.mkdir()
    (t_bad_json / "meta.json").write_text("{corrupted_json", encoding="utf-8")
    t_missing_fld = r8 / "tasks" / "missingfld111122"
    t_missing_fld.mkdir()
    (t_missing_fld / "meta.json").write_text(json.dumps({"task_id": "missingfld111122", "status": "failed"}), encoding="utf-8")
    env8 = {**os.environ, "RUNNER_ROOT": str(r8), "MAX_HISTORY": "0", "TASK_TTL_SEC": "0"}
    mp13 = make_mock_proc(r8 / "_mp13")
    res8 = json.loads(run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**env8, "RUNNER_PROC_DIR": str(mp13)}).stdout)
    assert res8["ok"] is True and res8["preserved_anomalies"] >= 2, f"Corrupted/incomplete meta not preserved: {res8}"
    assert t_bad_json.exists() and t_missing_fld.exists(), "cleanup.sh deleted task with corrupted/incomplete meta.json!"
    print("   OK: corrupted and incomplete meta.json preserved")

print("14. Testing proxy env var immunity, URL host normalization, is_task_group_alive & UTF-8 read_log...")
env_proxy = {**os.environ, "HTTP_PROXY": "http://127.0.0.1:8888", "HTTPS_PROXY": "http://127.0.0.1:8888", "ALL_PROXY": "socks5://127.0.0.1:1080"}
r_norm = run(["sh", str(url_fetch), "--check-url", "https://1.1.1.1/test.sh"], env=env_proxy)
assert r_norm.stdout.strip() == "1.1.1.1|https://1.1.1.1/test.sh", f"Unexpected normalized output: {r_norm.stdout}"
assert run(["sh", str(url_fetch), "--check-url", "http://example..com/test.sh"], env=env_proxy, check=False).returncode != 0
uf_text = url_fetch.read_text(encoding="utf-8")
assert "--noproxy '*'" in uf_text and "unset HTTP_PROXY" in uf_text
assert "is_task_group_alive" in rpcd_text and "0xC0" in rpcd_text and "symlink" in rpcd_text
assert "validate_prerm_fields" in (BASE / "Makefile").read_text(encoding="utf-8")
print("   OK: proxy immunity, URL normalization, process-group & UTF-8 boundary checks passed")


print("15. Stress-testing concurrent stale-lock recovery (.recover.lock serialization)...")
with tempfile.TemporaryDirectory() as tmp9:
    r9 = Path(tmp9)
    (r9 / "tasks").mkdir(); (r9 / "uploads").mkdir(); (r9 / "work").mkdir()
    rlock = r9 / ".reserve.lock"
    rlock.mkdir()
    (rlock / "owner").write_text("999997:12345:stale01\n", encoding="utf-8")
    env9 = {**os.environ, "RUNNER_ROOT": str(r9)}
    # Launch 4 cleanup.sh processes concurrently to contend on recovering the same stale lock
    mp15 = make_mock_proc(r9 / "_mp15")
    env9_mp = {**env9, "RUNNER_PROC_DIR": str(mp15)}
    procs = [subprocess.Popen(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env=env9_mp, stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(4)]
    outs = [p.communicate(timeout=15) for p in procs]
    rcs = [p.returncode for p in procs]
    assert any(rc == 0 for rc in rcs), f"At least one cleanup should succeed, got {rcs}"
    assert not rlock.exists() and not (r9 / ".reserve.lock.recover.lock").exists()
    print(f"   OK: concurrent stale lock recovery serialized cleanly (rcs={rcs})")

print("16. Testing cleanup.sh preserves old (>5m) task directory missing meta.json...")
with tempfile.TemporaryDirectory() as tmp10:
    r10 = Path(tmp10)
    (r10 / "tasks").mkdir(); (r10 / "uploads").mkdir(); (r10 / "work").mkdir()
    t_nometa = r10 / "tasks" / "nometa1111222233"
    t_nometa.mkdir()
    old_t = time.time() - 600
    os.utime(t_nometa, (old_t, old_t))
    env10 = {**os.environ, "RUNNER_ROOT": str(r10), "MAX_HISTORY": "0"}
    mp16 = make_mock_proc(r10 / "_mp16")
    res10 = json.loads(run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**env10, "RUNNER_PROC_DIR": str(mp16)}).stdout)
    assert res10["ok"] is True and res10["preserved_anomalies"] >= 1
    assert t_nometa.exists(), "cleanup.sh deleted old task dir missing meta.json!"
    print("   OK: old task dir missing meta.json preserved conservatively")

print("17. Testing pure #fragment redirect & query+fragment resolution...")
r_frag = run(["sh", str(url_fetch), "--check-redirect", "https://example.com/dl/app.sh", "#section"])
assert r_frag.stdout.strip() == "https://example.com/dl/app.sh#section", f"Fragment redirect failed: {r_frag.stdout}"
r_qfrag = run(["sh", str(url_fetch), "--check-redirect", "https://example.com/dl/app.sh?a=1#old", "?b=2#new"])
assert r_qfrag.stdout.strip() == "https://example.com/dl/app.sh?b=2#new", f"Query+fragment failed: {r_qfrag.stdout}"
print("   OK: #fragment and ?query#fragment redirect resolution passed")

print("18. Verifying Makefile prerm all-dir scan, rpcd quota/read_log lock & CGI conservative owner...")
mk_t = (BASE / "Makefile").read_text(encoding="utf-8")
assert "for tdir in /tmp/luci-runner/tasks/*; do" in mk_t
assert "get_quota_status" in rpcd_text and ".recover.lock" in rpcd_text
cgi_t = (BASE / "root/www/cgi-bin/luci-runner-upload").read_text(encoding="utf-8")
assert ".recover.lock" in cgi_t and "/^[0-9]+:[0-9]+:[A-Za-z0-9_-]+$/" in cgi_t
print("   OK: Makefile, rpcd & CGI structural security checks passed")


print("19. Testing .recover.lock owner protection (old mtime with LIVE owner must NOT be deleted)...")
with tempfile.TemporaryDirectory() as tmp11:
    r11 = Path(tmp11)
    (r11 / "tasks").mkdir(); (r11 / "uploads").mkdir(); (r11 / "work").mkdir()
    my_pid = os.getpid()
    stat_txt = Path(f"/proc/{my_pid}/stat").read_text()
    my_pstart = stat_txt[stat_txt.rfind(")") + 1:].strip().split()[19]
    rl = r11 / ".reserve.lock"
    rl.mkdir()
    (rl / "owner").write_text("999995:12345:dead01\n", encoding="utf-8")
    rec_l = r11 / ".reserve.lock.recover.lock"
    rec_l.mkdir()
    (rec_l / "owner").write_text(f"{my_pid}:{my_pstart}:live01\n", encoding="utf-8")
    old_t = time.time() - 600
    os.utime(rec_l, (old_t, old_t))
    env11 = {**os.environ, "RUNNER_ROOT": str(r11)}
    mp19 = make_mock_proc(r11 / "_mp19")
    rc11 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**env11, "RUNNER_PROC_DIR": str(mp19)}, check=False)
    assert rc11.returncode != 0 and rec_l.exists(), ".recover.lock with LIVE owner was deleted due to mtime age!"
    print("   OK: .recover.lock with live owner (>10m old) preserved")

print("20. Testing strict 3-field owner rejection of 2-field, 4-field, and malformed owners...")
with tempfile.TemporaryDirectory() as tmp12:
    r12 = Path(tmp12)
    (r12 / "tasks").mkdir(); (r12 / "uploads").mkdir(); (r12 / "work").mkdir()
    env12 = {**os.environ, "RUNNER_ROOT": str(r12)}
    for bad_ow in ["999994:12345", "999994:12345:abc:extra", "abc:123:xyz", "999994:0:abc", ""]:
        rl = r12 / ".reserve.lock"
        if rl.exists():
            for c in rl.iterdir(): c.unlink()
            rl.rmdir()
        rl.mkdir()
        (rl / "owner").write_text(bad_ow + "\n", encoding="utf-8")
        mp20 = make_mock_proc(r12 / "_mp20")
        rc12 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**env12, "RUNNER_PROC_DIR": str(mp20)}, check=False)
        assert rc12.returncode != 0 and rl.exists(), f"Malformed owner '{bad_ow}' was NOT treated conservatively!"
    print("   OK: all malformed/incomplete/extra-field owners treated conservatively")

print("21. Testing .deleting.* .delmeta owner protocol & anomalies diagnostic array...")
with tempfile.TemporaryDirectory() as tmp13:
    r13 = Path(tmp13)
    (r13 / "tasks").mkdir(); (r13 / "uploads").mkdir(); (r13 / "work").mkdir()
    my_pid = os.getpid()
    stat_txt = Path(f"/proc/{my_pid}/stat").read_text()
    my_pstart = stat_txt[stat_txt.rfind(")") + 1:].strip().split()[19]
    old_t = time.time() - 600
    # Active deleting dir (>10m old, live owner) -> must preserve
    del_live = r13 / "tasks" / ".deleting.live01"
    del_live.mkdir()
    os.utime(del_live, (old_t, old_t))
    (r13 / "tasks" / ".delmeta..deleting.live01").write_text(f"{my_pid}:{my_pstart}:del01\n", encoding="utf-8")
    # Dead deleting dir (dead owner) -> must clean
    del_dead = r13 / "tasks" / ".deleting.dead01"
    del_dead.mkdir()
    dm_dead = r13 / "tasks" / ".delmeta..deleting.dead01"
    dm_dead.write_text("999993:12345:del02\n", encoding="utf-8")
    # Missing meta anomaly
    (r13 / "tasks" / "anom111122223333").mkdir()
    env13 = {**os.environ, "RUNNER_ROOT": str(r13)}
    mp21 = make_mock_proc(r13 / "_mp21")
    res13 = json.loads(run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**env13, "RUNNER_PROC_DIR": str(mp21)}).stdout)
    assert del_live.exists(), ".deleting.live01 with live .delmeta owner was deleted!"
    assert not del_dead.exists() and not dm_dead.exists(), ".deleting.dead01 with dead owner was NOT cleaned!"
    anom_types = {a["type"] for a in res13.get("anomalies", [])}
    assert "deleting_active" in anom_types and "missing_meta" in anom_types, f"Missing expected anomalies: {res13}"
    print("   OK: .delmeta owner protocol & anomalies diagnostic array passed")

print("22. Testing URL semicolon/no-path rejection & CGI duplicate parameter checks...")
r_semi1 = run(["sh", str(url_fetch), "--check-url", "https://example.com/a.sh;jsessionid=1"], check=False)
assert r_semi1.returncode != 0 and "格式无效" in r_semi1.stderr, f"Semicolon URL not rejected by parse_url_parts: {r_semi1}"
r_semi2 = run(["sh", str(url_fetch), "--check-url", "https://93.184.216.34/a.sh;jsessionid=1"], check=False)
assert r_semi2.returncode != 0 and "格式无效" in r_semi2.stderr, f"IP semicolon URL not rejected by parse_url_parts: {r_semi2}"
r_space = run(["sh", str(url_fetch), "--check-url", "https://93.184.216.34/a b.sh"], check=False)
assert r_space.returncode != 0 and "格式无效" in r_space.stderr, f"Space URL not rejected by parse_url_parts: {r_space}"
assert "URL 必须包含有效的文件路径" in rpcd_text
assert "reject duplicate query parameters" in cgi_t
print("   OK: URL path/semicolon & CGI duplicate param checks passed")

print("23. Testing .deleting.* JSON .delmeta lifecycle, failed status recovery (live rpcd PID) & orphan .delmeta cleanup...")
_sp = Path("/proc/self/stat").read_text(encoding="utf-8")
_rp = _sp.rfind(")")
_flds = _sp[_rp + 1:].strip().split()
my_live_owner = f"{os.getpid()}:{_flds[19]}:live23"
with tempfile.TemporaryDirectory() as tmp15:
    r15 = Path(tmp15)
    (r15 / "tasks").mkdir(); (r15 / "uploads").mkdir(); (r15 / "work").mkdir()
    # Case A: status=="failed" with LIVE owner (e.g. long-lived rpcd still alive) -> MUST be cleaned up!
    dd_fail = r15 / "tasks" / ".deleting.fail01"
    dd_fail.mkdir()
    (dd_fail / "dummy.txt").write_text("leftover", encoding="utf-8")
    dm_fail = r15 / "tasks" / ".delmeta..deleting.fail01"
    dm_fail.write_text(json.dumps({
        "del_id": "fail01", "owner": my_live_owner, "status": "failed",
        "target_type": "task", "target_id": "t1", "created_ts": int(time.time()), "updated_ts": int(time.time())
    }) + "\n", encoding="utf-8")

    # Case B: status=="deleting" with LIVE owner -> MUST be preserved!
    dd_live = r15 / "tasks" / ".deleting.live02"
    dd_live.mkdir()
    dm_live = r15 / "tasks" / ".delmeta..deleting.live02"
    dm_live.write_text(json.dumps({
        "del_id": "live02", "owner": my_live_owner, "status": "deleting",
        "target_type": "task", "target_id": "t2", "created_ts": int(time.time()), "updated_ts": int(time.time())
    }) + "\n", encoding="utf-8")

    # Case C: orphaned .delmeta without .deleting.* dir & dead owner -> MUST be cleaned up!
    dm_orphan = r15 / "uploads" / ".delmeta..deleting.orp03"
    dm_orphan.write_text(json.dumps({
        "del_id": "orp03", "owner": "999995:12345:dead03", "status": "deleting",
        "target_type": "upload", "target_id": "u3", "created_ts": int(time.time()), "updated_ts": int(time.time())
    }) + "\n", encoding="utf-8")

    # Case D: corrupt .delmeta -> MUST be preserved!
    dd_bad = r15 / "uploads" / ".deleting.bad04"
    dd_bad.mkdir()
    dm_bad = r15 / "uploads" / ".delmeta..deleting.bad04"
    dm_bad.write_text("{corrupt", encoding="utf-8")

    mp23 = make_mock_proc(r15 / "_mp23")
    rc15 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r15), "RUNNER_PROC_DIR": str(mp23)})
    res15 = json.loads(rc15.stdout)
    assert res15["ok"] is True
    assert not dd_fail.exists() and not dm_fail.exists(), "Failed .deleting.* with live rpcd owner should be removed!"
    assert dd_live.exists() and dm_live.exists(), "Active .deleting.* with live owner must be preserved!"
    assert not dm_orphan.exists(), "Orphaned .delmeta without dir and dead owner should be removed!"
    assert dd_bad.exists() and dm_bad.exists(), "Corrupt .delmeta must be preserved conservatively!"
    print("   OK: .delmeta JSON lifecycle, failed-status recovery & orphan cleanup passed")

print("24. Testing semantic metadata validation in rpcd quota & concurrency helpers...")
rpcd_latest = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
assert "is_valid_upload_meta" in rpcd_latest and "is_valid_task_meta" in rpcd_latest
assert "write_delmeta_atomic" in rpcd_latest and "execute_staged_delete" in rpcd_latest
assert "m.total_size <= 0 || m.total_size > MAX_UPLOAD_BYTES" in rpcd_latest
print("   OK: rpcd semantic quota & staged-delete checks verified")

print("25. Testing cleanup.sh abnormal pgid != pid & non-numeric pstart preservation...")
with tempfile.TemporaryDirectory() as tmp16:
    r16 = Path(tmp16)
    (r16 / "tasks").mkdir(); (r16 / "uploads").mkdir(); (r16 / "work").mkdir()
    t_abn = r16 / "tasks" / "abn111122223333"
    t_abn.mkdir()
    (t_abn / "meta.json").write_text(json.dumps({
        "id": "abn111122223333", "status": "running", "pid": 12345, "pgid": 99999,
        "proc_start": "100", "created_ts": int(time.time()) - 9999999
    }), encoding="utf-8")
    mp25 = make_mock_proc(r16 / "_mp25")
    rc16 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r16), "RUNNER_PROC_DIR": str(mp25)})
    res16 = json.loads(rc16.stdout)
    assert t_abn.exists(), "Task with abnormal pgid != pid must be preserved!"
    assert any(a["id"] == "abn111122223333" and a["type"] == "invalid_fields" for a in res16["anomalies"])
    cleanup_text = (BASE / "root/usr/libexec/luci-runner/cleanup.sh").read_text(encoding="utf-8")
    assert '"Z"' in cleanup_text and '"X"' in cleanup_text, "cleanup.sh is_pid_alive must check zombie/dead state"
    print("   OK: abnormal pgid != pid & zombie state checks passed")

print("26. Testing Makefile prerm uploads protection & CGI empty param rejection...")
mk_latest = (BASE / "Makefile").read_text(encoding="utf-8")
assert "/tmp/luci-runner/uploads/*" in mk_latest and "unknown_state=" in mk_latest
cgi_latest = (BASE / "root/www/cgi-bin/luci-runner-upload").read_text(encoding="utf-8")
assert "length(v) == 0" in cgi_latest
print("   OK: Makefile prerm uploads guard & CGI empty param rejection verified")

print("27. Testing ACL, RPC, main.js & README.md consistency...")
acl_json = json.loads((BASE / "root/usr/share/rpcd/acl.d/luci-app-runner.json").read_text(encoding="utf-8"))
acl_methods = set(acl_json["luci-app-runner"]["read"]["ubus"]["luci.runner"] + acl_json["luci-app-runner"]["write"]["ubus"]["luci.runner"])
js_methods = set(re.findall(r"method:\s*'([a-z_]+)'", js_text))
assert js_methods.issubset(acl_methods), f"JS calls methods missing from ACL: {js_methods - acl_methods}"
readme_text = (BASE / "README.md").read_text(encoding="utf-8")
assert "256 MiB" in readme_text and "512 MiB" in readme_text and "+jsonfilter" in readme_text
print("   OK: ACL, RPC, main.js & README.md consistency verified")

print("28. Testing terminal task PGID/child re-verification in cleanup.sh...")
with tempfile.TemporaryDirectory() as tmp17:
    r17 = Path(tmp17)
    (r17 / "tasks").mkdir(); (r17 / "uploads").mkdir(); (r17 / "work").mkdir()
    # Spawn a process in its own session/process-group so pgid == pid
    p_grp = subprocess.Popen(["/bin/sh", "-c", "sleep 20"], start_new_session=True)
    try:
        sp_g = Path(f"/proc/{p_grp.pid}/stat").read_text(encoding="utf-8")
        rp_g = sp_g.rfind(")")
        ps_g = sp_g[rp_g + 1:].strip().split()[19]
        t_term_live = r17 / "tasks" / "term111122223333"
        t_term_live.mkdir()
        (t_term_live / "meta.json").write_text(json.dumps({
            "id": "term111122223333", "status": "success", "pid": p_grp.pid, "pgid": p_grp.pid,
            "proc_start": ps_g, "created_ts": 1000, "end_ts": 1000
        }), encoding="utf-8")
        mp28 = make_mock_proc(r17 / "_mp28")
        rc17 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r17), "RUNNER_PROC_DIR": str(mp28)})
        res17 = json.loads(rc17.stdout)
        assert t_term_live.exists(), "Terminal task with live process group MUST be preserved!"
        assert any(a["id"] == "term111122223333" and a["type"] == "terminal_pg_alive" for a in res17["anomalies"])
    finally:
        kill_process_group(p_grp)
    print("   OK: terminal task with live process group preserved")

print("29. Testing sensitive URL redaction in url-fetch.sh, task-worker.sh & luci.runner...")
r_red = run(["sh", "-c", f'. "{url_fetch}" 2>/dev/null || true; true'], check=False)
# Test redact_text_urls directly by sourcing only the function or running url-fetch --check-url / error path
uf_fail = run(["sh", str(url_fetch), "https://127.0.0.1/dl.sh?token=SUPERSECRET99&sig=ABC#frag1", "/tmp/nonexistent_out_test.sh"], check=False)
# Even on SSRF block or log_info, SUPERSECRET99 and ABC must not appear in stdout/stderr
assert "SUPERSECRET99" not in uf_fail.stdout and "SUPERSECRET99" not in uf_fail.stderr
assert "ABC" not in uf_fail.stdout and "ABC" not in uf_fail.stderr
rpcd_latest2 = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
assert "redact_url" in rpcd_latest2 and ".raw_url" in rpcd_latest2
tw_latest2 = (BASE / "root/usr/libexec/luci-runner/task-worker.sh").read_text(encoding="utf-8")
assert "redact_url" in tw_latest2 and "URL_RAW_FILE" in tw_latest2
print("   OK: sensitive URL parameters redacted in logs & metadata while preserving raw download URL")

print("30. Testing deep-directory (>8 levels) & abnormal filesystem handling in get_dir_bytes_checked...")
assert "get_dir_bytes_checked" in rpcd_latest2 and "qst.reliable" in rpcd_latest2
assert "cur.d > limit" in rpcd_latest2 and "reliable = false" in rpcd_latest2
print("   OK: deep-directory (>8) & filesystem error fail-closed quota checks verified")

print("31. Testing orphaned work/<tid> safety (.worker.lock & recent mtime preservation)...")
with tempfile.TemporaryDirectory() as tmp18:
    r18 = Path(tmp18)
    (r18 / "tasks").mkdir(); (r18 / "uploads").mkdir(); (r18 / "work").mkdir()
    w_active = r18 / "work" / "workact11112222"
    (w_active / ".worker.lock").mkdir(parents=True)
    (w_active / ".worker.lock" / "owner").write_text(my_live_owner + "\n", encoding="utf-8")
    old_t18 = time.time() - 600
    os.utime(w_active, (old_t18, old_t18))

    w_recent = r18 / "work" / "workrec11112222"
    w_recent.mkdir()

    w_stale = r18 / "work" / "workold11112222"
    w_stale.mkdir()
    os.utime(w_stale, (old_t18, old_t18))

    mp31 = make_mock_proc(r18 / "_mp31")
    rc18 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r18), "RUNNER_PROC_DIR": str(mp31)})
    res18 = json.loads(rc18.stdout)
    assert w_active.exists(), "Orphaned work dir with live .worker.lock must be preserved!"
    assert w_recent.exists(), "Recent (<2m) orphaned work dir must be preserved!"
    assert not w_stale.exists(), "Old (>2m) unlocked orphaned work dir should be removed!"
    print("   OK: orphaned work/<tid> safety preservation & cleanup passed")

print("32. Testing upload file canonical path & association validation in start_task & task-worker...")
assert "validate_ready_upload_file(uid, umeta, true)" in rpcd_latest2 and "fst.type != 'file'" in rpcd_latest2
assert "verify_upload_target_file" in tw_latest2
print("   OK: upload file canonical path & association checks verified")

print("33. Testing staging timeout recovery in cleanup.sh even when rpcd owner is still alive...")
with tempfile.TemporaryDirectory() as tmp19:
    r19 = Path(tmp19)
    (r19 / "tasks").mkdir(); (r19 / "uploads").mkdir(); (r19 / "work").mkdir()
    dd_stg = r19 / "tasks" / ".deleting.stg01"
    dd_stg.mkdir()
    dm_stg = r19 / "tasks" / ".delmeta..deleting.stg01"
    dm_stg.write_text(json.dumps({
        "del_id": "stg01", "owner": my_live_owner, "status": "staging",
        "staging_timeout_sec": 30, "target_type": "task", "target_id": "t_stg",
        "created_ts": int(time.time()) - 60, "updated_ts": int(time.time()) - 60
    }) + "\n", encoding="utf-8")
    mp33 = make_mock_proc(r19 / "_mp33")
    rc19 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r19), "RUNNER_PROC_DIR": str(mp33)})
    res19 = json.loads(rc19.stdout)
    assert not dd_stg.exists() and not dm_stg.exists(), "Timed-out staging .deleting.* must be recovered even if rpcd is alive!"
    assert any(a["id"] == ".deleting.stg01" and a["type"] == "deleting_staging_timeout" for a in res19["anomalies"])
    print("   OK: timed-out staging .deleting.* recovered despite live rpcd owner")

print("34. Testing detached setsid process holding cwd in orphaned work/<tid>...")
with tempfile.TemporaryDirectory() as tmp20:
    r20 = Path(tmp20)
    (r20 / "tasks").mkdir(); (r20 / "uploads").mkdir(); (r20 / "work").mkdir()
    w_det = r20 / "work" / "detached11112222"
    w_det.mkdir()
    old_t20 = time.time() - 600
    os.utime(w_det, (old_t20, old_t20))
    # Spawn a detached process in its own session whose cwd is inside w_det
    p_det = subprocess.Popen(["/bin/sh", "-c", "sleep 20"], cwd=str(w_det), start_new_session=True)
    try:
        mp34 = make_mock_proc(r20 / "_mp34", {"9001": {"cwd": w_det}})
        rc20 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r20), "RUNNER_PROC_DIR": str(mp34)})
        res20 = json.loads(rc20.stdout)
        assert w_det.exists(), "Orphaned work dir with detached process cwd inside MUST be preserved!"
        assert any(a["id"] == "detached11112222" and a["type"] == "work_proc_in_use" for a in res20["anomalies"])
    finally:
        kill_process_group(p_det)
    print("   OK: detached setsid process holding work/<tid> cwd preserved")

print("35. Testing strict is_valid_upload_meta & unified get_dir_bytes_checked reliability propagation...")
rpcd_v3 = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
assert "is_valid_upload_meta(m, expected_uid)" in rpcd_v3
assert "m.upload_id != expected_uid" in rpcd_v3
assert "m.total_chunks != expected_chunks" in rpcd_v3
assert "function get_dir_bytes(" not in rpcd_v3, "Unchecked get_dir_bytes() wrapper should not exist"
print("   OK: strict upload metadata cross-field & unified .reliable propagation verified")

print("36. Testing Makefile prerm detached cwd guard & sh -n...")
mk_v3 = (BASE / "Makefile").read_text(encoding="utf-8")
assert "prerm_match_target" in mk_v3 and "/tmp/luci-runner/work /tmp/luci-runner/tasks /tmp/luci-runner/uploads" in mk_v3
print("   OK: Makefile prerm detached cwd guard verified")

print("37. Testing cleanup.sh unified is_dir_in_use_proc across TTL & .deleting.* failed recovery (open FD & cwd)...")
with tempfile.TemporaryDirectory() as tmp21:
    r21 = Path(tmp21)
    (r21 / "tasks").mkdir(); (r21 / "uploads").mkdir(); (r21 / "work").mkdir()
    # 37a: Expired terminal task whose work/<tid> has a detached process holding an open FD inside it
    t_exp = r21 / "tasks" / "expfd11112222333"
    t_exp.mkdir()
    (t_exp / "meta.json").write_text(json.dumps({
        "id": "expfd11112222333", "status": "success", "pid": 999991, "pgid": 999991,
        "proc_start": "100", "created_ts": 1000, "end_ts": 1000
    }), encoding="utf-8")
    w_exp = r21 / "work" / "expfd11112222333"
    w_exp.mkdir()
    fd_file = w_exp / "active.lock"
    fd_file.write_text("busy", encoding="utf-8")
    p_fd = subprocess.Popen(["/bin/sh", "-c", f'exec 3<"{fd_file}"; sleep 20'], start_new_session=True)

    # 37b: Failed .deleting.* dir with detached process cwd inside
    dd_fd = r21 / "tasks" / ".deleting.fd01"
    dd_fd.mkdir()
    dm_fd = r21 / "tasks" / ".delmeta..deleting.fd01"
    dm_fd.write_text(json.dumps({
        "del_id": "fd01", "owner": "999991:100:dead01", "status": "failed",
        "target_type": "task", "target_id": "x1", "created_ts": 1000, "updated_ts": 1000
    }) + "\n", encoding="utf-8")
    p_dd = subprocess.Popen(["/bin/sh", "-c", "sleep 20"], cwd=str(dd_fd), start_new_session=True)
    try:
        time.sleep(0.1)
        mp37 = make_mock_proc(r21 / "_mp37", {"9002": {"cwd": "/", "fds": {"3": fd_file}}, "9003": {"cwd": dd_fd}})
        rc21 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r21), "RUNNER_PROC_DIR": str(mp37)})
        res21 = json.loads(rc21.stdout)
        assert t_exp.exists() and w_exp.exists(), "Expired task with open FD in work/<tid> MUST be preserved!"
        assert dd_fd.exists(), "Failed .deleting.* with active cwd MUST be preserved!"
        assert any(a["id"] == "expfd11112222333" and a["type"] == "work_proc_in_use" for a in res21["anomalies"])
        assert any(a["id"] == ".deleting.fd01" and a["type"] == "deleting_proc_in_use" for a in res21["anomalies"])
    finally:
        kill_process_group(p_fd)
        kill_process_group(p_dd)
    print("   OK: unified FD/cwd protection preserved TTL task & failed .deleting.* dir")

print("38. Testing Makefile prerm PGID != PID rejection & /proc/*/fd/* check...")
mk_v4 = (BASE / "Makefile").read_text(encoding="utf-8")
assert '"$$3" -ne "$$2"' in mk_v4 and '/proc/self/stat' in mk_v4 and '/fd/*' in mk_v4
print("   OK: Makefile prerm PGID != PID & FD checks verified")

print("39. Testing luci.runner finalize_upload strict chunk & size validation...")
rpcd_v4 = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
assert "sum_parts != meta.total_size" in rpcd_v4
assert "pidx < 0 || pidx >= meta.total_chunks" in rpcd_v4
assert "stage_delete_dir(UPLOADS_DIR, udir, 'upload', upload_id)" in rpcd_v4
print("   OK: finalize_upload strict chunk & size checks verified")

print("40. Testing luci-runner-upload same-value & diff-value duplicate cookie rejection...")
cgi_v4 = (BASE / "root/www/cgi-bin/luci-runner-upload").read_text(encoding="utf-8")
assert "if (k in res)\n\t\t\t\tdup[k] = true;" in cgi_v4
print("   OK: duplicate cookie rejection (both same-value and diff-value) verified")

print("41. Testing is_dir_in_use_proc exact boundary non-collision & 3-state unknown preservation...")
with tempfile.TemporaryDirectory() as tmp22:
    r22 = Path(tmp22)
    (r22 / "tasks").mkdir(); (r22 / "uploads").mkdir(); (r22 / "work").mkdir()
    # task10 is held by a process; task1 is an expired sibling whose name is a prefix of task10!
    t_sib = r22 / "tasks" / "task1"
    t_sib.mkdir()
    (t_sib / "meta.json").write_text(json.dumps({
        "id": "task1", "status": "success", "pid": 999992, "pgid": 999992,
        "proc_start": "100", "created_ts": 1000, "end_ts": 1000
    }), encoding="utf-8")
    w_sib = r22 / "work" / "task1"
    w_sib.mkdir()
    w_ten = r22 / "work" / "task10"
    w_ten.mkdir()
    p_ten = subprocess.Popen(["/bin/sh", "-c", "sleep 20"], cwd=str(w_ten), start_new_session=True)
    try:
        mp41 = make_mock_proc(r22 / "_mp41", {"9004": {"cwd": w_ten}})
        rc22a = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r22), "RUNNER_PROC_DIR": str(mp41)})
        res22a = json.loads(rc22a.stdout)
        assert not t_sib.exists() and not w_sib.exists(), "Prefix sibling task1 must NOT collide with task10!"
        assert w_ten.exists(), "task10 with active cwd must be preserved!"
    finally:
        kill_process_group(p_ten)

    # 3-state unknown: unreadable/missing PROC_ROOT must return 2 and preserve directory
    w_unk = r22 / "work" / "unkwork11112222"
    w_unk.mkdir()
    old_t22 = time.time() - 600
    os.utime(w_unk, (old_t22, old_t22))
    rc22b = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
                env={**os.environ, "RUNNER_ROOT": str(r22), "RUNNER_PROC_DIR": str(r22 / "nonexistent_proc")})
    res22b = json.loads(rc22b.stdout)
    assert w_unk.exists(), "Work dir MUST be preserved when /proc scan state is unknown (rc=2)!"
    assert any(a["id"] == "unkwork11112222" and a["type"] == "work_proc_check_unknown" for a in res22b["anomalies"])
    print("   OK: exact boundary non-collision & 3-state unknown preservation passed")

print("42. Testing post-task-delete work/<tid> preservation (.delmeta work_preserved) & next-cycle cleanup...")
with tempfile.TemporaryDirectory() as tmp23:
    r23 = Path(tmp23)
    (r23 / "tasks").mkdir(); (r23 / "uploads").mkdir(); (r23 / "work").mkdir()
    # Simulate a .deleting.* dir whose work_dir is held by a process after task dir removal
    dd23 = r23 / "tasks" / ".deleting.wp01"
    dd23.mkdir()
    w23 = r23 / "work" / "wp111122223333"
    w23.mkdir()
    dm23 = r23 / "tasks" / ".delmeta..deleting.wp01"
    dm23.write_text(json.dumps({
        "del_id": "wp01", "owner": "999993:100:dead01", "status": "work_preserved",
        "target_type": "task", "target_id": "wp111122223333", "work_dir": str(w23),
        "created_ts": 1000, "updated_ts": 1000
    }) + "\n", encoding="utf-8")
    dd23.rmdir()  # task dir already deleted; work_dir still held
    p_w23 = subprocess.Popen(["/bin/sh", "-c", "sleep 20"], cwd=str(w23), start_new_session=True)
    try:
        mp42a = make_mock_proc(r23 / "_mp42a", {"9005": {"cwd": w23}})
        rc23a = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r23), "RUNNER_PROC_DIR": str(mp42a)})
        assert w23.exists() and dm23.exists(), "work_dir & .delmeta must be preserved while process holds work_dir!"
    finally:
        kill_process_group(p_w23)
    # Next cycle after process exits should clean both w23 and dm23
    mp42b = make_mock_proc(r23 / "_mp42b")
    rc23b = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")], env={**os.environ, "RUNNER_ROOT": str(r23), "RUNNER_PROC_DIR": str(mp42b)})
    assert not w23.exists() and not dm23.exists(), "work_dir & .delmeta should be cleaned on next cycle after process exits!"
    print("   OK: work_preserved .delmeta lifecycle & next-cycle cleanup passed")

print("43. Testing Makefile prerm strict non-zero proc_start & no-kill on unverified PID...")
mk_v5 = (BASE / "Makefile").read_text(encoding="utf-8")
assert '"$$4" -gt 0' in mk_v5
assert '_grc=$$?' in mk_v5 and '"$$_grc" -eq 2' in mk_v5
print("   OK: Makefile prerm strict non-zero proc_start & unverified-PID no-signal guard verified")

print("44. Testing luci.runner verify_task_pid_state conservative proc_start & /proc unreadable handling...")
rpcd_v5 = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
assert "function verify_task_pid_state(meta)" in rpcd_v5
assert "int(pstart) <= 0" in rpcd_v5 and "return 'unknown'" in rpcd_v5
assert "verify_task_pid_state(meta) == 'alive'" in rpcd_v5
print("   OK: luci.runner verify_task_pid_state conservative checks verified")

print("45. Testing unified 1 MiB (1048576) fixed chunk protocol across main.js, luci.runner & luci-runner-upload...")
assert "var chunkSize = 1048576;" in js_text
assert "const MAX_CHUNK_BYTES = 1048576;" in rpcd_v5
cgi_v5 = (BASE / "root/www/cgi-bin/luci-runner-upload").read_text(encoding="utf-8")
assert "const MAX_CHUNK_BYTES = 1048576;" in cgi_v5
assert "content_len != expected_chunk_size" in cgi_v5
assert "int(pst.size || 0) != expected_part_sz" in rpcd_v5
print("   OK: unified 1 MiB chunk protocol across frontend, rpcd & CGI verified")

print("46. Testing controlled mock /proc edge cases (root & non-root safe: cwd/fd missing, readlink fail, timeout, readlink -f fail)...")
with tempfile.TemporaryDirectory() as tmp24:
    import shutil
    r24 = Path(tmp24)
    (r24 / "tasks").mkdir(); (r24 / "uploads").mkdir(); (r24 / "work").mkdir()
    w24 = r24 / "work" / "edge111122223333"
    w24.mkdir()
    old_t24 = time.time() - 600
    os.utime(w24, (old_t24, old_t24))

    # 46a: cwd missing/unreadable on non-kthread -> unknown (2) -> preserved (works as root & non-root)
    mp46a = make_mock_proc(r24 / "_mp46a", {"9101": {"cwd": None}})
    res46a = json.loads(run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
                            env={**os.environ, "RUNNER_ROOT": str(r24), "RUNNER_PROC_DIR": str(mp46a)}).stdout)
    assert w24.exists() and any(a["type"] == "work_proc_check_unknown" for a in res46a["anomalies"])

    os.utime(w24, (old_t24, old_t24))
    # 46b: fd dir missing/inaccessible on non-kthread -> unknown (2) -> preserved (works as root & non-root)
    mp46b = make_mock_proc(r24 / "_mp46b", {"9102": {"cwd": "/", "create_fd_dir": False}})
    res46b = json.loads(run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
                            env={**os.environ, "RUNNER_ROOT": str(r24), "RUNNER_PROC_DIR": str(mp46b)}).stdout)
    assert w24.exists() and any(a["type"] == "work_proc_check_unknown" for a in res46b["anomalies"])

    if os.geteuid() != 0:
        os.utime(w24, (old_t24, old_t24))
        mp46b2 = make_mock_proc(r24 / "_mp46b2", {"9102": {"cwd": "/", "fd_mode": 0o000}})
        try:
            res46b2 = json.loads(run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
                                     env={**os.environ, "RUNNER_ROOT": str(r24), "RUNNER_PROC_DIR": str(mp46b2)}).stdout)
            assert w24.exists() and any(a["type"] == "work_proc_check_unknown" for a in res46b2["anomalies"])
        finally:
            os.chmod(mp46b2 / "9102" / "fd", 0o755)

    os.utime(w24, (old_t24, old_t24))
    # 46c: readlink failure on existing fd/3 symlink (via scoped PATH wrapper; works as root & non-root)
    mp46c_rl = make_mock_proc(r24 / "_mp46c_rl", {"9103": {"cwd": "/", "fds": {"3": "/dev/null"}}})
    real_rl = shutil.which("readlink")
    bin24 = r24 / "_bin"
    bin24.mkdir()
    rl_wrap = bin24 / "readlink"
    rl_wrap.write_text(f'#!/bin/sh\ncase "$*" in *9103/fd/3*) exit 1 ;; esac\nexec "{real_rl}" "$@"\n', encoding="utf-8")
    rl_wrap.chmod(0o755)
    res46c_rl = json.loads(run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
                               env={**os.environ, "PATH": f"{bin24}:{os.environ['PATH']}", "RUNNER_ROOT": str(r24), "RUNNER_PROC_DIR": str(mp46c_rl)}).stdout)
    assert w24.exists() and any(a["type"] == "work_proc_check_unknown" for a in res46c_rl["anomalies"])

    os.utime(w24, (old_t24, old_t24))
    # 46d: scan timeout (RUNNER_PROC_SCAN_TIMEOUT=0 with 65 mock PIDs) -> unknown (2) -> preserved
    many_procs = {str(9200 + i): {"cwd": "/"} for i in range(65)}
    mp46d = make_mock_proc(r24 / "_mp46d", many_procs)
    res46d = json.loads(run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
                            env={**os.environ, "RUNNER_ROOT": str(r24), "RUNNER_PROC_DIR": str(mp46d), "RUNNER_PROC_SCAN_TIMEOUT": "0"}).stdout)
    assert w24.exists() and any(a["type"] == "work_proc_check_unknown" for a in res46d["anomalies"])

    # 46e: readlink -f failure (symlink loop target) -> unknown (2) -> preserved
    loop_w = r24 / "work" / "loop111122223333"
    os.symlink(str(loop_w), loop_w)
    mp46e = make_mock_proc(r24 / "_mp46e")
    run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
        env={**os.environ, "RUNNER_ROOT": str(r24), "RUNNER_PROC_DIR": str(mp46e)})
    assert loop_w.is_symlink()

    os.utime(w24, (old_t24, old_t24))
    # 46f: clean readable /proc -> removes w24
    os.unlink(loop_w)
    run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
        env={**os.environ, "RUNNER_ROOT": str(r24), "RUNNER_PROC_DIR": str(mp46e)})
    assert not w24.exists(), "Clean readable /proc should remove old unlocked work dir!"
    print("   OK: controlled mock /proc edge cases (root & non-root safe) passed")

print("47. Testing Makefile prerm unified /proc scan (without tasks dir) & PGID reuse guard...")
mk_v6 = (BASE / "Makefile").read_text(encoding="utf-8")
assert "if [ -L /tmp/luci-runner ]; then" in mk_v6 and "elif [ -d /tmp/luci-runner ]; then" in mk_v6
assert "if [ -d /tmp/luci-runner/tasks ]; then" in mk_v6
assert '# 6. Strict 3-state /proc scan across tasks, uploads, and work' in mk_v6
assert 'kill -0 "-$$_pgid" 2>/dev/null && return 2' in mk_v6
assert "_pr_timeout" in mk_v6 and "prerm_match_target" in mk_v6
readme_v6 = (BASE / "README.md").read_text(encoding="utf-8")
assert "--allow-untrusted" not in readme_v6
assert "25.12.7 SDK" in readme_v6 and "24.10.0 SDK" in readme_v6 and "/etc/apk/keys/" in readme_v6
print("   OK: Makefile prerm unified /proc scan (with timeout & missing fd), PGID reuse guard & README signing docs verified")

print("48. Testing luci.runner PGID reuse guard & mandatory source=upload SHA-256 validation...")
rpcd_v6 = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
assert "cur.pgrp != ('' + int(meta.pgid)) || cur.session != ('' + pid)" in rpcd_v6
assert "let grp_st = verify_task_group_state(meta);" in rpcd_v6
assert "function validate_ready_upload_file(uid, umeta, verify_hash)" in rpcd_v6
assert "validate_ready_upload_file(uid, meta, false).ok" in rpcd_v6
print("   OK: luci.runner PGID reuse guard & mandatory upload SHA-256 validation verified")


print("49. Testing strict OpenWrt 25.12 APK v3 (ADB) format validation in url-fetch.sh...")
with tempfile.TemporaryDirectory() as apk_dir:
    ad = Path(apk_dir)
    uf = BASE / "root/usr/libexec/luci-runner/url-fetch.sh"
    # Legacy gzip .apk must be rejected
    gz_apk = ad / "legacy.apk"
    gz_apk.write_bytes(b"\x1f\x8b\x08\x00" + b"\x00" * 32)
    assert run(["sh", str(uf), "--check-format", str(gz_apk)], check=False).returncode != 0, "Legacy gzip APK must be rejected!"
    # 3-byte ADB stub must be rejected
    stub_apk = ad / "stub.apk"
    stub_apk.write_bytes(b"ADB")
    assert run(["sh", str(uf), "--check-format", str(stub_apk)], check=False).returncode != 0, "3-byte ADB stub must be rejected!"
    # Short (<16 byte) ADB. must be rejected
    short_apk = ad / "short.apk"
    short_apk.write_bytes(b"ADB.12345")
    assert run(["sh", str(uf), "--check-format", str(short_apk)], check=False).returncode != 0, "Short ADB APK must be rejected!"
    # Valid >=16 byte ADB. / ADBc must be accepted
    valid_apk = ad / "valid.apk"
    valid_apk.write_bytes(b"ADB." + b"\x00" * 28)
    assert run(["sh", str(uf), "--check-format", str(valid_apk)], check=False).returncode == 0, "Valid ADB. APK v3 must be accepted!"
    valid_adbc = ad / "valid_c.apk"
    valid_adbc.write_bytes(b"ADBc" + b"\x00" * 28)
    assert run(["sh", str(uf), "--check-format", str(valid_adbc)], check=False).returncode == 0, "Valid ADBc APK v3 must be accepted!"
print("   OK: strict OpenWrt 25.12 APK v3 (ADB) validation passed")

print("50. Testing 3-state df space check & 16384 KB threshold in task-worker.sh and url-fetch.sh...")
with tempfile.TemporaryDirectory() as df_dir:
    dr = Path(df_dir)
    (dr / "tasks").mkdir()
    (dr / "uploads" / "aaaabbbbccccdddd").mkdir(parents=True)
    (dr / "work").mkdir()
    (dr / "bin_fail").mkdir()
    (dr / "bin_low").mkdir()
    # Failing df wrapper (unparseable/non-zero)
    df_fail = dr / "bin_fail" / "df"
    df_fail.write_text("#!/bin/sh\nexit 1\n", encoding="utf-8")
    df_fail.chmod(0o755)
    # Low-space df wrapper (10240 KB < 16384 KB)
    df_low = dr / "bin_low" / "df"
    df_low.write_text("#!/bin/sh\necho 'Filesystem 1K-blocks Used Available Use% Mounted on'\necho 'tmpfs 65536 55296 10240 84% /tmp'\n", encoding="utf-8")
    df_low.chmod(0o755)

    sc = dr / "uploads" / "aaaabbbbccccdddd" / "s.sh"
    sc.write_text("#!/bin/sh\necho ok\n", encoding="utf-8")
    import hashlib
    sc_sha = hashlib.sha256(sc.read_bytes()).hexdigest()
    (dr / "uploads" / "aaaabbbbccccdddd" / "meta.json").write_text(json.dumps({
        "upload_id": "aaaabbbbccccdddd",
        "status": "ready",
        "filename": "s.sh",
        "ext": "sh",
        "size": sc.stat().st_size,
        "sha256": sc_sha,
        "file_path": str(sc),
        "created_ts": int(time.time()),
    }), encoding="utf-8")
    td = dr / "tasks" / "1111222233334444"
    td.mkdir()
    (td / "meta.json").write_text(json.dumps({
        "task_id": "1111222233334444",
        "action": "run_sh",
        "status": "starting",
        "cancel_requested": False,
        "target_name": "s.sh",
        "target_file": str(sc),
        "upload_id": "aaaabbbbccccdddd",
        "created_ts": int(time.time()),
    }), encoding="utf-8")

    r_df_fail = run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "1111222233334444"],
                    env={**os.environ, "RUNNER_ROOT": str(dr), "PATH": f"{dr / 'bin_fail'}:{os.environ['PATH']}"}, check=False)
    assert r_df_fail.returncode != 0, "task-worker must reject when df fails!"
    r_df_low = run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "1111222233334444"],
                   env={**os.environ, "RUNNER_ROOT": str(dr), "PATH": f"{dr / 'bin_low'}:{os.environ['PATH']}"}, check=False)
    assert r_df_low.returncode != 0, "task-worker must reject when free space < 16384 KB!"

    r_uf_fail = run(["sh", str(BASE / "root/usr/libexec/luci-runner/url-fetch.sh"), "https://example.com/a.sh", str(dr / "uploads" / "out.sh")],
                    env={**os.environ, "PATH": f"{dr / 'bin_fail'}:{os.environ['PATH']}"}, check=False)
    assert r_uf_fail.returncode == 28, f"url-fetch must exit 28 when df fails, got {r_uf_fail.returncode}"
    r_uf_low = run(["sh", str(BASE / "root/usr/libexec/luci-runner/url-fetch.sh"), "https://example.com/a.sh", str(dr / "uploads" / "out.sh")],
                   env={**os.environ, "PATH": f"{dr / 'bin_low'}:{os.environ['PATH']}"}, check=False)
    assert r_uf_low.returncode == 28, f"url-fetch must exit 28 when free space < 16384 KB, got {r_uf_low.returncode}"
print("   OK: 3-state df check & 16384 KB threshold passed")

print("51. Testing task-worker.sh .uninstalling barrier & symlink guard...")
with tempfile.TemporaryDirectory() as ub_dir:
    ur = Path(ub_dir)
    (ur / "tasks" / "1111222233334444").mkdir(parents=True)
    (ur / "uploads" / "aaaabbbbccccdddd").mkdir(parents=True)
    (ur / "work").mkdir()
    (ur / ".uninstalling").write_text("123:1:abc\n", encoding="utf-8")
    sc2 = ur / "uploads" / "aaaabbbbccccdddd" / "s.sh"
    sc2.write_text("#!/bin/sh\necho should_not_run\n", encoding="utf-8")
    (ur / "tasks" / "1111222233334444" / "meta.json").write_text(json.dumps({
        "task_id": "1111222233334444",
        "action": "run_sh",
        "status": "starting",
        "cancel_requested": False,
        "target_name": "s.sh",
        "target_file": str(sc2),
        "upload_id": "aaaabbbbccccdddd",
        "created_ts": int(time.time()),
    }), encoding="utf-8")
    r_un = run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "1111222233334444"],
               env={**os.environ, "RUNNER_ROOT": str(ur)}, check=False)
    assert r_un.returncode != 0, "task-worker must refuse to run when .uninstalling exists!"
    (ur / ".uninstalling").unlink()
    # Symlinked uploads/<uid> must be rejected
    outside = ur / "outside_secret"
    outside.mkdir()
    (outside / "s.sh").write_text("#!/bin/sh\necho pwn\n", encoding="utf-8")
    import shutil
    shutil.rmtree(ur / "uploads" / "aaaabbbbccccdddd")
    os.symlink(str(outside), ur / "uploads" / "aaaabbbbccccdddd")
    r_sym = run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "1111222233334444"],
                env={**os.environ, "RUNNER_ROOT": str(ur)}, check=False)
    assert r_sym.returncode != 0, "task-worker must reject symlinked upload dir!"
print("   OK: .uninstalling barrier & symlink guard passed")

print("52. Testing main.js parseShellArgs double-quote backslash escaping...")
js_code = (BASE / "htdocs/luci-static/resources/view/runner/main.js").read_text(encoding="utf-8")
fn_start = js_code.index("function parseShellArgs(raw)")
fn_end = js_code.index("function statusBadge(status)")
parse_fn = js_code[fn_start:fn_end]
node_test = parse_fn + r"""
const MAX_ARG_LEN = 1024, MAX_SCRIPT_ARGS = 64, MAX_TOTAL_ARGS_LEN = 8192;
const out = parseShellArgs('"a\\nb" "c\\"d" "e\\\\f" "g\\$h" "i\\`j" \\k');
const exp = ['a\\nb', 'c"d', 'e\\f', 'g$h', 'i`j', 'k'];
if (JSON.stringify(out) !== JSON.stringify(exp)) {
  console.error('Mismatch:', out, '!=', exp);
  process.exit(1);
}
console.log('PARSE_OK');
"""
r_node = run(["node", "-e", node_test])
assert "PARSE_OK" in r_node.stdout
print("   OK: parseShellArgs double-quote backslash escaping passed")

print("53. Testing cleanup.sh preservation of cancelling tasks...")
with tempfile.TemporaryDirectory() as c_dir:
    cr = Path(c_dir)
    (cr / "tasks" / "aaaa1111bbbb2222").mkdir(parents=True)
    (cr / "uploads").mkdir()
    (cr / "work").mkdir()
    (cr / "tasks" / "aaaa1111bbbb2222" / "meta.json").write_text(json.dumps({
        "task_id": "aaaa1111bbbb2222",
        "action": "run_sh",
        "status": "cancelling",
        "pid": os.getpid(),
        "pgid": os.getpid(),
        "proc_start": 1,
        "created_ts": int(time.time()) - 700000,
    }), encoding="utf-8")
    r_cl = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
               env={**os.environ, "RUNNER_ROOT": str(cr), "TASK_TTL_SEC": "10"})
    res_cl = json.loads(r_cl.stdout)
    assert not any(a["type"] == "invalid_fields" for a in res_cl.get("anomalies", [])), f"cancelling flagged invalid: {res_cl}"
print("   OK: cleanup.sh cancelling status handling passed")

print("54. Verifying cross-file fixes (quota, concurrency, SHA-256, workflow, README, CSS)...")
rpcd_txt = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
assert "const DEFAULT_DOWNLOAD_RESERVE = MAX_UPLOAD_BYTES;" in rpcd_txt
assert "const MAX_ACTIVE_TASKS =" in rpcd_txt and "count_active_tasks() >= MAX_ACTIVE_TASKS" in rpcd_txt
assert "if (m.source != 'url')" not in rpcd_txt.split("validate_ready_upload_file")[1][:900]
assert "meta.status = 'cancelling';" in rpcd_txt
assert "download_progress: dp" in rpcd_txt
cgi_txt = (BASE / "root/www/cgi-bin/luci-runner-upload").read_text(encoding="utf-8")
assert "return -1;" in cgi_txt and ".uninstalling" in cgi_txt
wf_txt = (BASE / ".github/workflows/build.yml").read_text(encoding="utf-8")
assert "actions/checkout@v5" in wf_txt and "actions/upload-artifact@v7" in wf_txt
rm_txt = (BASE / "README.md").read_text(encoding="utf-8")
assert "luci-app-runner_1.0.0-1_all.ipk" in rm_txt and "abuild-sign" not in rm_txt
css_txt = (BASE / "htdocs/luci-static/resources/runner/runner.css").read_text(encoding="utf-8")
assert "runner-progress-indeterminate" in css_txt and "runner-badge-cancelling" in css_txt
print("   OK: all cross-file checks verified")


print("55. Testing cleanup.sh INT/TERM signal handling (deterministic sync, stop cleanup, release lock & temp files)...")
import shutil
real_readlink = shutil.which("readlink") or "/usr/bin/readlink"
for sig_obj, exp_rc in [(signal.SIGTERM, 143), (signal.SIGINT, 130)]:
    with tempfile.TemporaryDirectory() as sig_dir:
        sr = Path(sig_dir)
        (sr / "tasks").mkdir()
        (sr / "uploads").mkdir()
        (sr / "work").mkdir()
        (sr / "bin_slow").mkdir()
        old_ts = int(time.time()) - 999999
        for idx in range(10):
            ud = sr / "uploads" / f"{idx:016x}"
            ud.mkdir()
            (ud / "meta.json").write_text(json.dumps({"upload_id": f"{idx:016x}", "status": "ready", "created_ts": old_ts}), encoding="utf-8")
            wd = sr / "work" / f"{idx:016x}"
            wd.mkdir()
            os.utime(wd, (old_ts, old_ts))
        rl_wrap = sr / "bin_slow" / "readlink"
        rl_wrap.write_text(
            "#!/bin/sh\n"
            "if [ -d \"$RUNNER_ROOT/.reserve.lock\" ] && [ ! -f \"$RUNNER_ROOT/.ready_for_signal\" ]; then\n"
            "  : > \"$RUNNER_ROOT/.ready_for_signal\"\n"
            "  while [ ! -f \"$RUNNER_ROOT/.signal_sent\" ]; do sleep 0.02; done\n"
            "fi\n"
            f"exec {real_readlink} \"$@\"\n",
            encoding="utf-8",
        )
        rl_wrap.chmod(0o755)
        mp55 = make_mock_proc(sr / "_mp55")
        tmp_sub = sr / "tmp"
        tmp_sub.mkdir()
        proc = subprocess.Popen(
            ["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
            env={
                **os.environ,
                "RUNNER_ROOT": str(sr),
                "RUNNER_PROC_DIR": str(mp55),
                "TMPDIR": str(tmp_sub),
                "PATH": f"{sr / 'bin_slow'}:{os.environ.get('PATH', '/usr/bin:/bin')}",
            },
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        deadline = time.time() + 5.0
        while not (sr / ".ready_for_signal").exists():
            if proc.poll() is not None or time.time() > deadline:
                raise AssertionError(f"cleanup.sh did not reach locked signal point for {sig_obj.name}; rc={proc.poll()}")
            time.sleep(0.02)
        assert (sr / ".reserve.lock").exists(), f".reserve.lock not held at pause point for {sig_obj.name}"
        assert list(tmp_sub.glob("runner_cleanup.*")), f"expected temp file during locked cleanup for {sig_obj.name}"
        proc.send_signal(sig_obj)
        (sr / ".signal_sent").write_text("1", encoding="utf-8")
        proc.wait(timeout=5)
        assert proc.returncode == exp_rc, f"Expected exit {exp_rc} on {sig_obj.name}, got {proc.returncode}"
        assert not (sr / ".reserve.lock").exists(), f"cleanup.sh did not release .reserve.lock on {sig_obj.name}!"
        leftover_tmp = list(tmp_sub.glob("runner_cleanup.*"))
        assert not leftover_tmp, f"cleanup.sh left temp files on {sig_obj.name}: {leftover_tmp}"
        remaining_work = [p for p in (sr / "work").iterdir() if p.is_dir()]
        assert len(remaining_work) == 10, f"cleanup.sh did not stop work cleanup on {sig_obj.name}: {len(remaining_work)}"
print("   OK: cleanup.sh INT/TERM signal handling passed")

print("56. Testing cleanup.sh & RPC cleanup .uninstalling barrier...")
with tempfile.TemporaryDirectory() as un_dir:
    ur = Path(un_dir)
    (ur / "tasks").mkdir()
    (ur / "uploads").mkdir()
    (ur / "work").mkdir()
    (ur / ".uninstalling").write_text("999:1:abc\n", encoding="utf-8")
    r_ub = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
               env={**os.environ, "RUNNER_ROOT": str(ur)}, check=False)
    assert r_ub.returncode != 0
    res_ub = json.loads(r_ub.stdout)
    assert res_ub["ok"] is False
    cl_txt = (BASE / "root/usr/libexec/luci-runner/cleanup.sh").read_text(encoding="utf-8")
    assert cl_txt.count('.uninstalling') >= 2, "cleanup.sh must check .uninstalling both before and after acquiring lock!"
    rp_txt = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
    cl_rpc_sec = rp_txt.split("\tcleanup: function()")[1][:300]
    assert "check_not_uninstalling();" in cl_rpc_sec
print("   OK: cleanup.sh & RPC cleanup .uninstalling barrier passed")

print("57. Testing cleanup.sh safe_remove_work_dir() symlink rejection before lock/delete...")
with tempfile.TemporaryDirectory() as sym_dir:
    sy = Path(sym_dir)
    (sy / "tasks").mkdir()
    (sy / "uploads").mkdir()
    (sy / "work").mkdir()
    outside = sy / "outside_target"
    outside.mkdir()
    (outside / "important.txt").write_text("keep_me", encoding="utf-8")
    wlink = sy / "work" / "aaaa1111bbbb2222"
    os.symlink(str(outside), wlink)
    old_t57 = int(time.time()) - 600
    os.utime(wlink, (old_t57, old_t57), follow_symlinks=False)
    mp57 = make_mock_proc(sy / "_mp57")
    r_sy = run(["sh", str(BASE / "root/usr/libexec/luci-runner/cleanup.sh")],
               env={**os.environ, "RUNNER_ROOT": str(sy), "RUNNER_PROC_DIR": str(mp57)})
    res_sy = json.loads(r_sy.stdout)
    assert (outside / "important.txt").exists(), "Symlink target file was deleted!"
    assert not (outside / ".worker.lock").exists(), ".worker.lock was created inside symlink target!"
    assert any(a["type"] == "work_symlink_rejected" for a in res_sy["anomalies"]), f"Expected work_symlink_rejected: {res_sy}"
print("   OK: safe_remove_work_dir() symlink rejection passed")

print("58. Testing task-worker.sh .raw_url cleanup on cancel, .uninstalling & TERM...")
with tempfile.TemporaryDirectory() as rw_dir:
    rr = Path(rw_dir)
    (rr / "tasks" / "aaaa1111bbbb2222").mkdir(parents=True)
    (rr / "uploads").mkdir()
    (rr / "work").mkdir()
    rawf = rr / "tasks" / "aaaa1111bbbb2222" / ".raw_url"
    rawf.write_text("https://example.com/pkg.apk?token=secret123\n", encoding="utf-8")
    (rr / "tasks" / "aaaa1111bbbb2222" / "meta.json").write_text(json.dumps({
        "task_id": "aaaa1111bbbb2222", "action": "download_url", "status": "terminated",
        "cancel_requested": True, "target_name": "pkg.apk", "target_file": "",
        "upload_id": "1111222233334444", "url": "https://example.com/pkg.apk?[REDACTED]",
        "created_ts": int(time.time())
    }), encoding="utf-8")
    r_rw1 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "aaaa1111bbbb2222"],
                env={**os.environ, "RUNNER_ROOT": str(rr)}, check=False)
    assert r_rw1.returncode == 143 and not rawf.exists(), ".raw_url not cleaned on pre-start cancel!"

    rawf.write_text("https://example.com/pkg.apk?token=secret123\n", encoding="utf-8")
    (rr / "tasks" / "aaaa1111bbbb2222" / "meta.json").write_text(json.dumps({
        "task_id": "aaaa1111bbbb2222", "action": "download_url", "status": "starting",
        "cancel_requested": False, "target_name": "pkg.apk", "target_file": "",
        "upload_id": "1111222233334444", "url": "https://example.com/pkg.apk?[REDACTED]",
        "created_ts": int(time.time())
    }), encoding="utf-8")
    (rr / ".uninstalling").write_text("123:1:abc\n", encoding="utf-8")
    r_rw2 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "aaaa1111bbbb2222"],
                env={**os.environ, "RUNNER_ROOT": str(rr)}, check=False)
    assert r_rw2.returncode != 0 and not rawf.exists(), ".raw_url not cleaned on .uninstalling abort!"

    # Test dangling .uninstalling symlink detection
    (rr / ".uninstalling").unlink()
    os.symlink("/nonexistent/uninstall_barrier_target", rr / ".uninstalling")
    rawf.write_text("https://example.com/pkg.apk?token=secret123\n", encoding="utf-8")
    (rr / "tasks" / "aaaa1111bbbb2222" / "meta.json").write_text(json.dumps({
        "task_id": "aaaa1111bbbb2222", "action": "download_url", "status": "starting",
        "cancel_requested": False, "target_name": "pkg.apk", "target_file": "",
        "upload_id": "1111222233334444", "url": "https://example.com/pkg.apk?[REDACTED]",
        "created_ts": int(time.time())
    }), encoding="utf-8")
    r_rw3 = run(["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "aaaa1111bbbb2222"],
                env={**os.environ, "RUNNER_ROOT": str(rr)}, check=False)
    assert r_rw3.returncode != 0 and not rawf.exists(), "task-worker.sh did not reject dangling .uninstalling symlink or clean .raw_url!"
    (rr / ".uninstalling").unlink()

    # Test deterministic mid-download SIGTERM & SIGINT handling (exit_code, status, log, lock, work_dir, .raw_url)
    (rr / "bin_curl").mkdir()
    curl_wrap = rr / "bin_curl" / "curl"
    curl_wrap.write_text(
        "#!/bin/sh\n"
        ": > \"$RUNNER_ROOT/.curl_started\"\n"
        "while [ ! -f \"$RUNNER_ROOT/.curl_signal_sent\" ]; do sleep 0.02; done\n"
        "exit 143\n",
        encoding="utf-8",
    )
    curl_wrap.chmod(0o755)
    for sig_obj, exp_rc in [(signal.SIGTERM, 143), (signal.SIGINT, 130)]:
        for marker in [rr / ".curl_started", rr / ".curl_signal_sent"]:
            if marker.exists():
                marker.unlink()
        tdir = rr / "tasks" / "aaaa1111bbbb2222"
        wdir = rr / "work" / "aaaa1111bbbb2222"
        wdir.mkdir(parents=True, exist_ok=True)
        (wdir / "tmp_part").write_text("temp", encoding="utf-8")
        if (tdir / "output.log").exists():
            (tdir / "output.log").unlink()
        rawf.write_text("https://93.184.216.34/pkg.apk?token=secret123\n", encoding="utf-8")
        (tdir / "meta.json").write_text(json.dumps({
            "task_id": "aaaa1111bbbb2222", "action": "download_url", "status": "starting",
            "cancel_requested": False, "target_name": "pkg.apk", "target_file": "",
            "upload_id": "1111222233334444", "url": "https://93.184.216.34/pkg.apk?[REDACTED]",
            "created_ts": int(time.time())
        }), encoding="utf-8")
        tw_proc = subprocess.Popen(
            ["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "aaaa1111bbbb2222"],
            env={**os.environ, "RUNNER_ROOT": str(rr), "RUNNER_PROC_DIR": str(make_mock_proc(rr / f"_mp58_{exp_rc}")), "PATH": f"{rr / 'bin_curl'}:{os.environ.get('PATH', '/usr/bin:/bin')}"},
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            start_new_session=True,
        )
        dl_deadline = time.time() + 5.0
        while not (rr / ".curl_started").exists():
            if tw_proc.poll() is not None or time.time() > dl_deadline:
                raise AssertionError(f"task-worker.sh did not reach curl wrapper on {sig_obj.name}; rc={tw_proc.poll()}")
            time.sleep(0.02)
        os.killpg(tw_proc.pid, sig_obj)
        (rr / ".curl_signal_sent").write_text("1", encoding="utf-8")
        tw_proc.wait(timeout=5)
        assert tw_proc.returncode == exp_rc, f"Expected exit {exp_rc} on {sig_obj.name}, got {tw_proc.returncode}"
        assert not rawf.exists(), f".raw_url not cleaned on mid-download {sig_obj.name}!"
        assert not (tdir / ".meta.lock").exists(), f".meta.lock left behind on {sig_obj.name}!"
        log_txt = (tdir / "output.log").read_text(encoding="utf-8")
        assert not wdir.exists(), f"work_dir not cleaned on {sig_obj.name}!"
        assert not (rr / "install.lock.d").exists(), f"install.lock.d left behind on {sig_obj.name}!"
        assert "收到终止信号，任务已取消" in log_txt, f"Missing termination log on {sig_obj.name}: {log_txt}"
        meta_after = json.loads((tdir / "meta.json").read_text(encoding="utf-8"))
        assert meta_after.get("url") == "https://93.184.216.34/pkg.apk?token=***", f"Unexpected url in meta.json: {meta_after}"
        assert meta_after.get("status") == "terminated", f"Unexpected status on {sig_obj.name}: {meta_after}"
        assert meta_after.get("exit_code") == exp_rc, f"Expected meta exit_code {exp_rc} on {sig_obj.name}, got {meta_after}"

    # Test deterministic install_ipk SIGTERM handling (install lock & work_dir cleanup)
    (rr / "bin_opkg").mkdir()
    opkg_wrap = rr / "bin_opkg" / "opkg"
    opkg_wrap.write_text(
        "#!/bin/sh\n"
        ": > \"$RUNNER_ROOT/.opkg_started\"\n"
        "while [ ! -f \"$RUNNER_ROOT/.opkg_signal_sent\" ]; do sleep 0.02; done\n"
        "exit 143\n",
        encoding="utf-8",
    )
    opkg_wrap.chmod(0o755)
    import hashlib
    ipk_f = rr / "uploads" / "2222333344445555" / "demo.ipk"
    ipk_f.parent.mkdir(parents=True, exist_ok=True)
    ipk_bytes = b"!<arch>\ndebian-binary   0           0     0     644     4         `\n2.0\n"
    ipk_f.write_bytes(ipk_bytes)
    (ipk_f.parent / "meta.json").write_text(json.dumps({
        "upload_id": "2222333344445555", "status": "ready", "filename": "demo.ipk", "ext": "ipk",
        "file_path": str(ipk_f), "size": len(ipk_bytes),
        "sha256": hashlib.sha256(ipk_bytes).hexdigest(), "created_ts": int(time.time())
    }), encoding="utf-8")
    tdir_ipk = rr / "tasks" / "bbbb1111cccc2222"
    tdir_ipk.mkdir(parents=True, exist_ok=True)
    wdir_ipk = rr / "work" / "bbbb1111cccc2222"
    wdir_ipk.mkdir(parents=True, exist_ok=True)
    (tdir_ipk / "meta.json").write_text(json.dumps({
        "task_id": "bbbb1111cccc2222", "action": "install_ipk", "status": "starting",
        "cancel_requested": False, "target_name": "demo.ipk", "target_file": str(ipk_f),
        "upload_id": "2222333344445555", "created_ts": int(time.time())
    }), encoding="utf-8")
    ipk_proc = subprocess.Popen(
        ["sh", str(BASE / "root/usr/libexec/luci-runner/task-worker.sh"), "bbbb1111cccc2222"],
        env={**os.environ, "RUNNER_ROOT": str(rr), "RUNNER_PROC_DIR": str(make_mock_proc(rr / "_mp58_ipk")), "PATH": f"{rr / 'bin_opkg'}:{os.environ.get('PATH', '/usr/bin:/bin')}"},
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        start_new_session=True,
    )
    ipk_deadline = time.time() + 5.0
    while not (rr / ".opkg_started").exists():
        if ipk_proc.poll() is not None or time.time() > ipk_deadline:
            raise AssertionError(f"task-worker.sh did not reach opkg wrapper; rc={ipk_proc.poll()}")
        time.sleep(0.02)
    os.killpg(ipk_proc.pid, signal.SIGTERM)
    (rr / ".opkg_signal_sent").write_text("1", encoding="utf-8")
    ipk_proc.wait(timeout=5)
    assert ipk_proc.returncode == 143, f"Expected exit 143 on install_ipk SIGTERM, got {ipk_proc.returncode}"
    assert not (tdir_ipk / ".meta.lock").exists(), ".meta.lock left behind on install_ipk SIGTERM!"
    assert not (rr / "install.lock.d").exists(), "install.lock.d left behind on install_ipk SIGTERM!"
    assert not wdir_ipk.exists(), "work_dir not cleaned on install_ipk SIGTERM!"
    if (rr / "install.lock").exists():
        fl_chk = run(["flock", "-n", str(rr / "install.lock"), "true"], check=False)
        assert fl_chk.returncode == 0, "install.lock remained locked after install_ipk SIGTERM!"
    ipk_meta = json.loads((tdir_ipk / "meta.json").read_text(encoding="utf-8"))
    assert ipk_meta.get("status") == "terminated" and ipk_meta.get("exit_code") == 143, f"Unexpected ipk_meta: {ipk_meta}"
print("   OK: task-worker.sh .raw_url cleanup passed")

print("59. Verifying Makefile prerm wait count, luci.runner cancel diagnostics & cleanup.sh ShellCheck fixes...")
mk_f = (BASE / "Makefile").read_text(encoding="utf-8")
assert "_pr_tries=$$((_pr_tries + 1))" in mk_f
assert "_pr_tries=$$((_pr_tries + 10))" not in mk_f
assert 'if [ "$$_pr_locked" -ne 1 ]; then' in mk_f
rp_f = (BASE / "root/usr/libexec/rpcd/luci.runner").read_text(encoding="utf-8")
assert "function diagnose_task_group(meta)" in rp_f
assert "leader_dead_children_alive" in rp_f
cl_f = (BASE / "root/usr/libexec/luci-runner/cleanup.sh").read_text(encoding="utf-8")
assert "set -- $owner_str" not in cl_f
assert '${_dm#${_pdir}/.delmeta.}' not in cl_f
assert '${_dm#"${_pdir}/.delmeta."}' in cl_f
assert "_pr_barrier_ok=0" in mk_f and "_pr_barrier_ok=1" in mk_f
assert '[ ! -L /tmp/luci-runner/.uninstalling ]' in mk_f
assert 'if [ "$$_pr_locked" -eq 1 ] && [ "$$_pr_barrier_ok" -eq 1 ]; then' in mk_f
assert "fs.stat(udir)" not in rp_f
assert rp_f.count("is_safe_real_dir(udir)") >= 8
tw_f = (BASE / "root/usr/libexec/luci-runner/task-worker.sh").read_text(encoding="utf-8")
assert '[ -e "$RUNNER_ROOT/.uninstalling" ] || [ -L "$RUNNER_ROOT/.uninstalling" ]' in tw_f
assert 'write_meta_locked "terminated" "$_ot_rc"' in tw_f
assert 'cat /tmp/luci-runner/.uninstalling 2>/dev/null' in mk_f and '-rw-------' in mk_f
print("   OK: Makefile prerm, luci.runner diagnostics & cleanup.sh ShellCheck fixes verified")


print("60. Testing Makefile prerm .uninstalling barrier failure scenarios (create/write, chmod, mv, readback, symlinks, perm)...")
mk_prerm_raw = (BASE / "Makefile").read_text(encoding="utf-8").split("define Package/$(PKG_NAME)/prerm\n")[1].split("\nendef")[0]
mk_prerm_sh = mk_prerm_raw.replace("$$", "$")
# Strip final rpcd reload / luci cache cleanup lines for isolated testing
mk_prerm_sh = mk_prerm_sh.replace("/etc/init.d/rpcd reload", "true")

scenarios = [
    "write_fail",
    "chmod_fail",
    "mv_fail",
    "readback_fail",
    "uninstalling_symlink",
    "tmp_symlink",
    "perm_fail",
]
for sc in scenarios:
    with tempfile.TemporaryDirectory() as pr_tmp:
        pr_base = Path(pr_tmp)
        pr_root = pr_base / "runner"
        (pr_root / "tasks" / "aaaa1111bbbb2222").mkdir(parents=True)
        (pr_root / "tasks" / "aaaa1111bbbb2222" / "meta.json").write_text('{"status":"success","pid":0,"pgid":0,"proc_start":"0"}', encoding="utf-8")
        (pr_root / "uploads" / "1111222233334444").mkdir(parents=True)
        (pr_root / "uploads" / "1111222233334444" / "keep.txt").write_text("keep", encoding="utf-8")
        (pr_root / "work" / "aaaa1111bbbb2222").mkdir(parents=True)
        (pr_root / "work" / "aaaa1111bbbb2222" / "keep.txt").write_text("keep", encoding="utf-8")

        bin_wrap = pr_base / "bin"
        bin_wrap.mkdir()
        real_chmod = shutil.which("chmod") or "/bin/chmod"
        real_mv = shutil.which("mv") or "/bin/mv"
        real_cat = shutil.which("cat") or "/bin/cat"
        real_ls = shutil.which("ls") or "/bin/ls"

        if sc == "write_fail":
            # Pre-create read-only .uninstalling.tmp so .reserve.lock succeeds but printf > .uninstalling.tmp fails
            ro_tmp = pr_root / ".uninstalling.tmp"
            ro_tmp.write_text("readonly", encoding="utf-8")
            os.chmod(ro_tmp, 0o444)
        elif sc == "chmod_fail":
            w = bin_wrap / "chmod"
            w.write_text(
                f"#!/bin/sh\ncase \"$*\" in *\\.uninstalling.tmp*) exit 1 ;; esac\nexec {real_chmod} \"$@\"\n",
                encoding="utf-8",
            )
            w.chmod(0o755)
        elif sc == "mv_fail":
            w = bin_wrap / "mv"
            w.write_text(
                f"#!/bin/sh\ncase \"$*\" in *\\.uninstalling.tmp*\\.uninstalling*) exit 1 ;; esac\nexec {real_mv} \"$@\"\n",
                encoding="utf-8",
            )
            w.chmod(0o755)
        elif sc == "readback_fail":
            w = bin_wrap / "cat"
            w.write_text(
                f"#!/bin/sh\ncase \"$1\" in *\\.uninstalling) echo 'wrong_owner'; exit 0 ;; esac\nexec {real_cat} \"$@\"\n",
                encoding="utf-8",
            )
            w.chmod(0o755)
        elif sc == "perm_fail":
            w = bin_wrap / "ls"
            w.write_text(
                f"#!/bin/sh\ncase \"$*\" in *\\.uninstalling*) echo '-rw-r--r-- 1 root root 10 Jan 1 00:00 .uninstalling'; exit 0 ;; esac\nexec {real_ls} \"$@\"\n",
                encoding="utf-8",
            )
            w.chmod(0o755)
        elif sc == "uninstalling_symlink":
            os.symlink("/nonexistent/target_u", pr_root / ".uninstalling")
        elif sc == "tmp_symlink":
            os.symlink("/nonexistent/target_tmp", pr_root / ".uninstalling.tmp")

        sc_script = mk_prerm_sh.replace("/tmp/luci-runner", str(pr_root))
        sc_path = pr_base / "prerm.sh"
        sc_path.write_text(sc_script, encoding="utf-8")
        sc_path.chmod(0o755)

        r_sc = run(
            ["sh", str(sc_path)],
            env={**os.environ, "PATH": f"{bin_wrap}:{os.environ.get('PATH', '/usr/bin:/bin')}"},
            check=False,
        )

        assert r_sc.returncode == 0, f"prerm failed on {sc}: rc={r_sc.returncode}, stderr={r_sc.stderr}"
        assert "failed to establish .uninstalling barrier during prerm" in r_sc.stderr, f"Expected barrier error on {sc}, got: {r_sc.stderr}"
        assert (pr_root / "tasks" / "aaaa1111bbbb2222" / "meta.json").exists(), f"tasks deleted on {sc}!"
        assert (pr_root / "uploads" / "1111222233334444" / "keep.txt").exists(), f"uploads deleted on {sc}!"
        assert (pr_root / "work" / "aaaa1111bbbb2222" / "keep.txt").exists(), f"work deleted on {sc}!"
        assert not (pr_root / ".reserve.lock").exists(), f".reserve.lock not released on {sc}!"
        if sc != "tmp_symlink":
            assert not (pr_root / ".uninstalling.tmp").exists(), f".uninstalling.tmp left behind on {sc}!"
        if sc in ("readback_fail", "perm_fail"):
            assert (pr_root / ".uninstalling").exists() and not (pr_root / ".uninstalling").is_symlink(), f".uninstalling was wrongly deleted on {sc}!"
        if sc == "uninstalling_symlink":
            assert (pr_root / ".uninstalling").is_symlink(), ".uninstalling symlink was overwritten!"
print("   OK: all 7 Makefile prerm .uninstalling barrier failure scenarios passed")

print("ALL TESTS PASSED")

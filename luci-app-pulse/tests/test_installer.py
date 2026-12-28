import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
MAIN = 'luci-app-pulse-1.2.3-r2.apk'
LANGUAGES = ['luci-i18n-pulse-ko-0.123.apk', 'luci-i18n-pulse-zh-cn-0.123.apk']


class InstallerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.tmp = self.root / 'tmp'
        self.tmp.mkdir()
        self.cache = self.tmp / 'luci-indexcache'
        self.log = self.root / 'calls'
        self.asset_id = 1000

        # PATH 仅包含模拟命令和必要工具, 不调用宿主机的下载器和包管理器.
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        mock = self.bin / 'command.py'
        shutil.copyfile(ROOT / 'tests/fixtures/installer-command.py', mock)
        mock.chmod(0o755)
        for name in ('id', 'uclient-fetch', 'jsonfilter', 'apk', 'mock-service'):
            (self.bin / name).symlink_to(mock)
        for name in ('grep', 'wc', 'sha256sum', 'mktemp', 'rm'):
            (self.bin / name).symlink_to(shutil.which(name))
        (self.bin / 'python3').symlink_to(sys.executable)
        source = (ROOT / 'install.sh').read_text()
        self.script = source.replace('/tmp/', './tmp/').replace('/etc/init.d/', 'mock-service ')

    def asset(self, name):
        self.asset_id += 1
        content = name.encode()
        (self.root / name).write_bytes(content)
        return {'name': name, 'id': self.asset_id,
                'digest': 'sha256:' + hashlib.sha256(content).hexdigest()}

    def install(self, assets, *, success=False, **options):
        self.cache.touch()
        self.log.write_text('')
        (self.root / 'release.json').write_text(json.dumps({'assets': assets}))
        env = dict(PATH=str(self.bin), FIXTURES=str(self.root), CALLS=str(self.log), **options)
        result = subprocess.run(['/bin/sh', '-c', self.script], cwd=self.root, env=env,
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        self.assertEqual(list(self.tmp.iterdir()), [] if success else [self.cache])
        calls = [json.loads(line) for line in self.log.read_text().splitlines()]
        self.downloads = [call[-1].rsplit('/', 1)[-1] for call in calls if call[0] == 'uclient-fetch']
        actions = [call for call in calls if call[0] in ('apk', 'mock-service')]
        if not success:
            self.assertEqual([a[0] for a in actions], ['apk'] if options.get('APK_FAIL') else [])
        return actions

    def test_packages(self):
        """通过 GitHub 资产 API 只下载主包和可用的翻译包, 成功后更新服务."""
        for names in ([MAIN], [MAIN, *LANGUAGES]):
            packages = [self.asset(n) for n in names]
            actions = self.install([self.asset('other.apk'), *packages, self.asset('SHA256SUMS')], success=True)
            self.assertEqual(self.downloads, ['latest'] + [str(pkg['id']) for pkg in packages])
            self.assertEqual(actions[0][0], 'apk')
            self.assertEqual([Path(n).name for n in actions[0][3:]], names)
            self.assertEqual(actions[1:], [['mock-service', 'pulse-traffic', 'enable'],
                                           ['mock-service', 'pulse-traffic', 'restart'],
                                           ['mock-service', 'rpcd', 'reload']])

    def test_invalid_assets(self):
        """主包缺失或重复, 资产 ID 或摘要无效时拒绝安装."""
        main = self.asset(MAIN)
        for assets in ([self.asset(LANGUAGES[0])], [main, self.asset('luci-app-pulse-9.9.9.apk')],
                       [dict(main, id=None)], [dict(main, id=0)], [dict(main, id='12/34')]):
            with self.subTest(assets=assets):
                self.install(assets)
                self.assertEqual(self.downloads, ['latest'])
        for digest in (None, 'sha256:123', 'sha256:' + '0' * 64):
            with self.subTest(digest=digest):
                self.install([main, dict(self.asset(LANGUAGES[0]), digest=digest)])

    def test_failures(self):
        """权限不足, 下载中断或安装失败时不动服务和缓存."""
        assets = [self.asset(MAIN), self.asset(LANGUAGES[0])]
        self.install(assets, MOCK_UID='1000')
        self.assertEqual(self.log.read_text().splitlines(), [json.dumps(['id', '-u'])])
        self.install(assets, FAIL_DOWNLOAD=LANGUAGES[0])
        self.install(assets, APK_FAIL='1')

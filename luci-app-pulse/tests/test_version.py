import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from textwrap import dedent
import unittest

ROOT = Path(__file__).resolve().parents[1]
VIEW = Path('htdocs/luci-static/resources/view/pulse/index.js')
MAKEFILE = (ROOT / 'Makefile').read_text()
RELEASE = re.search(r'^PULSE_RELEASE:=(.+)$', MAKEFILE, re.M)[1].strip()
REVISION = re.search(r'^PKG_RELEASE:=(.+)$', MAKEFILE, re.M)[1].strip()


class VersionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.view = self.root / VIEW
        self.view.parent.mkdir(parents=True)
        for file in ('Makefile', 'generate-version.sh', VIEW):
            shutil.copyfile(ROOT / file, self.root / file)

    def command(self, *args, success=True, **env):
        result = subprocess.run(args, cwd=self.root, env={'PATH': os.environ['PATH'], **env},
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result.stdout

    def test_makefile(self):
        """构建版本与页面版本一致, 支持显式覆盖."""
        # 只补齐 SDK 的两个 include, 实际执行插件的构建钩子.
        (self.root / 'rules.mk').write_text('PKG_BUILD_DIR:=$(CURDIR)\n')
        (self.root / 'feeds/luci').mkdir(parents=True)
        (self.root / 'feeds/luci/luci.mk').write_text(
            'all:\n\t@echo $(PKG_VERSION)-r$(PKG_RELEASE)\n\t$(Build/Prepare/luci-app-pulse)\n')
        for env in ({}, {'PULSE_VERSION': '1.2.3_git4'}):
            version = env.get('PULSE_VERSION', RELEASE)
            output = self.command('make', '-s', 'TOPDIR=.', **env)
            self.assertEqual(output.strip(), f'{version}-r{REVISION}')
            self.assertIn(f"VERSION='{version}'", self.view.read_text())

    def test_invalid_version_or_marker(self):
        """版本不合法或标记不唯一时不改写文件."""
        original = self.view.read_text()
        for version, content in [('bad', original), (RELEASE, ''), (RELEASE, original * 2)]:
            self.view.write_text(content)
            self.command('sh', 'generate-version.sh', '--write', version, success=False)
            self.assertEqual(self.view.read_text(), content)

    def test_release_tags(self):
        """正式版和修订版标签必须匹配 Makefile."""
        workflow = (ROOT / '.github/workflows/build-apk.yml').read_text()
        block = workflow.split('      - name: 检查版本\n        run: |\n')[1].split('\n      - name:', 1)[0]
        env_file = self.root / 'github-env'
        for tag, valid in [(f'v{RELEASE}', True), (f'v{RELEASE}-{REVISION}', True),
                           (f'v{RELEASE}-{int(REVISION) + 1}', False), ('v999.999.999', False)]:
            with self.subTest(tag=tag):
                env_file.write_text('')
                self.command('bash', '-c', dedent(block), success=valid, GITHUB_REF='refs/tags/' + tag,
                             GITHUB_REF_NAME=tag, GITHUB_ENV=str(env_file))
                self.assertEqual(env_file.read_text(), f'PULSE_VERSION={RELEASE}\n' if valid else '')

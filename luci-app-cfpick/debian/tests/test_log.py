import tempfile
import unittest
from pathlib import Path

from cfpick import log


class LoggerLevelTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.logger = log.Logger(
            self.dir / "run.log", echo=False,
            warn_path=self.dir / "warn.log",
            error_path=self.dir / "error.log")
        self.warn = self.dir / "warn.log"
        self.error = self.dir / "error.log"

    def tearDown(self):
        self.tmp.cleanup()

    def test_info_warn_error_tags_and_separate_files(self):
        self.logger.log("normal download task")
        self.logger.warn("latency probe failed")
        self.logger.error("network offline")
        run = (self.dir / "run.log").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(run), 3)
        self.assertIn("[INFO] normal download task", run[0])
        self.assertIn("[WARN] latency probe failed", run[1])
        self.assertIn("[ERROR] network offline", run[2])
        self.assertEqual(len(self.warn.read_text(encoding="utf-8").splitlines()), 1)
        self.assertIn("latency probe failed",
                      self.warn.read_text(encoding="utf-8"))
        self.assertNotIn("network offline", self.warn.read_text(encoding="utf-8"))
        self.assertEqual(len(self.error.read_text(encoding="utf-8").splitlines()), 1)
        self.assertIn("network offline", self.error.read_text(encoding="utf-8"))
        self.assertNotIn("latency probe failed",
                         self.error.read_text(encoding="utf-8"))

    def test_level_files_rotate_by_size(self):
        original = log.LEVEL_LOG_MAX
        log.LEVEL_LOG_MAX = 120
        try:
            for index in range(10):
                self.logger.warn("warning line %d" % index)
        finally:
            log.LEVEL_LOG_MAX = original
        self.assertTrue(self.warn.exists())
        self.assertTrue((self.dir / "warn.log.1").exists())
        self.assertLessEqual(self.warn.stat().st_size, 120)


if __name__ == "__main__":
    unittest.main()

import errno
import os
import pty
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class ManagementScriptsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for name in ("create_a_new_mammatus.sh", "spin_up-mammatus.sh"):
            shutil.copy(ROOT / name, self.root / name)
        (self.root / "docker-compose.yml").touch()
        docker = self.root / "docker"
        docker.write_text("""#!/bin/sh
printf '%s\\n' "$*" >> "$DOCKER_LOG"
case "$*" in
  *" config")
    printf 'name: testproject\\nvolumes:\\n  mammatus_data:\\n    name: testproject_mammatus_data\\n'
    if [ "${MISSING_DB:-}" != 1 ]; then
      printf '  mammatus_db:\\n    name: testproject_mammatus_db\\n'
    fi
    ;;
  "volume ls -q")
    printf '%s\\n' testproject_mammatus_db testproject_mammatus_data unrelated_volume
    ;;
esac
""")
        docker.chmod(0o755)
        self.log = self.root / "docker.log"
        self.env = {**os.environ, "PATH": f"{self.root}{os.pathsep}{os.environ['PATH']}", "DOCKER_LOG": str(self.log)}

    def run_reset(self, answers, extra_env=None):
        master, slave = pty.openpty()
        process = subprocess.Popen(
            [str(self.root / "create_a_new_mammatus.sh")],
            stdin=slave, stdout=slave, stderr=slave,
            env={**self.env, **(extra_env or {})},
        )
        os.close(slave)
        os.write(master, answers.encode())
        output = bytearray()
        try:
            while True:
                try:
                    chunk = os.read(master, 4096)
                except OSError as error:
                    if error.errno == errno.EIO:
                        break
                    raise
                if not chunk:
                    break
                output.extend(chunk)
            code = process.wait(timeout=10)
        finally:
            os.close(master)
        calls = self.log.read_text().splitlines() if self.log.exists() else []
        return code, output.decode(), calls

    def test_cancel_does_not_stop_or_delete(self):
        code, _, calls = self.run_reset("y\ny\nno\n")
        self.assertNotEqual(code, 0)
        self.assertFalse(any(" stop " in call or " rm " in call for call in calls))

    def test_delete_database_only(self):
        code, _, calls = self.run_reset("y\nn\nDELETE\n")
        self.assertEqual(code, 0)
        self.assertIn("volume rm testproject_mammatus_db", calls)
        self.assertNotIn("volume rm testproject_mammatus_data", calls)
        self.assertTrue(any(" up -d --build" in call for call in calls))

    def test_delete_files_only(self):
        code, _, calls = self.run_reset("n\ny\nDELETE\n")
        self.assertEqual(code, 0)
        self.assertIn("volume rm testproject_mammatus_data", calls)
        self.assertNotIn("volume rm testproject_mammatus_db", calls)

    def test_delete_both_and_keep_unrelated_volumes(self):
        code, _, calls = self.run_reset("y\ny\nDELETE\n")
        self.assertEqual(code, 0)
        self.assertIn("volume rm testproject_mammatus_db", calls)
        self.assertIn("volume rm testproject_mammatus_data", calls)
        self.assertNotIn("volume rm unrelated_volume", calls)

    def test_neither_starts_existing_installation(self):
        code, _, calls = self.run_reset("n\nn\n")
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 1)
        self.assertIn(" up -d --build", calls[0])

    def test_unresolved_volume_does_not_stop_or_delete(self):
        code, _, calls = self.run_reset("y\nn\n", {"MISSING_DB": "1"})
        self.assertNotEqual(code, 0)
        self.assertFalse(any(" stop " in call or " rm " in call for call in calls))

    def test_noninteractive_reset_is_refused(self):
        result = subprocess.run(
            [str(self.root / "create_a_new_mammatus.sh")],
            input="y\ny\nDELETE\n", text=True, capture_output=True, env=self.env,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.log.exists())


if __name__ == "__main__":
    unittest.main()

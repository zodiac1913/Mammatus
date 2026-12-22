import os
import re
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path


HELPER = Path(__file__).resolve().parents[1] / "docker" / "init-jwt-secret.sh"
COMMAND = 'source "$1"; initialize_jwt_secret "$2" || exit 1; printf "%s" "$JWT_SECRET"'


class JwtSecretTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        self.env = os.environ.copy()
        self.env.pop("JWT_SECRET", None)

    def run_helper(self, env=None, directory=None):
        return subprocess.run(
            ["bash", "-c", COMMAND, "_", str(HELPER), str(directory or self.directory)],
            text=True,
            capture_output=True,
            env=env or self.env,
        )

    def test_secret_is_generated_once_and_persisted_privately(self):
        first = self.run_helper()
        second = self.run_helper()
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertRegex(first.stdout, re.compile(r"^[0-9a-f]{64}$"))
        self.assertEqual(first.stdout, second.stdout)
        secret_file = self.directory / ".mammatus-jwt-secret"
        self.assertEqual(stat.S_IMODE(secret_file.stat().st_mode), 0o600)

    def test_explicit_secret_is_used_without_creating_a_file(self):
        result = self.run_helper({**self.env, "JWT_SECRET": "explicit-test-secret"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "explicit-test-secret")
        self.assertFalse((self.directory / ".mammatus-jwt-secret").exists())

    def test_separate_installations_generate_different_secrets(self):
        other = self.directory / "other"
        other.mkdir()
        first = self.run_helper()
        second = self.run_helper(directory=other)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertNotEqual(first.stdout, second.stdout)

    def test_empty_persisted_secret_fails(self):
        (self.directory / ".mammatus-jwt-secret").touch()
        result = self.run_helper()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("empty", result.stderr)

    def test_concurrent_initialization_uses_one_secret(self):
        processes = [
            subprocess.Popen(
                ["bash", "-c", COMMAND, "_", str(HELPER), str(self.directory)],
                text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=self.env,
            )
            for _ in range(8)
        ]
        results = [process.communicate(timeout=10) for process in processes]
        for process, (_, stderr) in zip(processes, results):
            self.assertEqual(process.returncode, 0, stderr)
        self.assertEqual(len({stdout for stdout, _ in results}), 1)


if __name__ == "__main__":
    unittest.main()

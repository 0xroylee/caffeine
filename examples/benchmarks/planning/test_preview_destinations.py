"""Run from this folder with python3 -m unittest test_preview_destinations."""
from pathlib import Path
import tempfile
import unittest
from subprocess import CompletedProcess
from unittest.mock import patch

from preview_destinations import exercise, explains_denial


class DenialEvidence(unittest.TestCase):
    def test_operation_and_path_must_match(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            directory = root / "suites"
            actual = root / "actual"
            actual.mkdir()
            directory.symlink_to(actual, target_is_directory=True)
            file = directory / "new.json"

            def matches(operation, path):
                message = f"EACCES: permission denied, {operation} '{path}'"
                return explains_denial(message, directory, file)

            self.assertTrue(matches("access", directory))
            self.assertTrue(matches("access", actual))
            self.assertTrue(matches("open", file))
            self.assertTrue(matches("open", actual / file.name))
            self.assertFalse(matches("open", root / "input.json"))
            self.assertFalse(matches("open", file.with_name("other.json")))
            self.assertFalse(matches("open", directory))
            self.assertFalse(matches("read", file))
            self.assertFalse(matches("access", root / "suites-old"))
            self.assertFalse(matches("mkdir", root / "unrelated"))
            self.assertFalse(explains_denial("EACCES: permission denied", directory, file))
            self.assertFalse(explains_denial("cannot create preview report: internal formatting error",
                                             directory, file))

    def test_wrong_input_error_in_actual_control_is_inconclusive(self):
        def invoke(command, **options):
            state = Path(options["env"]["XDG_STATE_HOME"])
            if "--dry-run" in command:
                cause = f"EACCES: permission denied, access '{state}'"
            else:
                cause = f"EACCES: permission denied, open '{command[3]}'"
            return CompletedProcess(command, 1, "", cause)

        with patch("preview_destinations.subprocess.run", side_effect=invoke):
            with self.assertRaisesRegex(RuntimeError, "permission denial at destination"):
                exercise(Path("."), "new-store")

    def test_recursive_creation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            file = root / "store/suites/new.json"
            for folder in [root / "store", file.parent]:
                message = f"EACCES: permission denied, mkdir '{folder}'"
                self.assertTrue(explains_denial(message, root, file))

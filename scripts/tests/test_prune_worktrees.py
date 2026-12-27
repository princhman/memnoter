"""Exercise cleanup on real Git worktrees, including a live process."""
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'prune-worktrees.py'


class PruneWorktrees(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / 'repo'
        self.root.mkdir()
        self.git('init', '-q', '-b', 'main')
        self.git('commit', '-qm', 'base', '--allow-empty')
        self.git('update-ref', 'refs/remotes/origin/main', 'HEAD')

    def git(self, *args, cwd=None):
        return subprocess.run(['git', '-c', 'commit.gpgsign=false', '-c', 'user.name=Cleanup Test',
                               '-c', 'user.email=cleanup@example.test', *args], cwd=cwd or self.root,
                              capture_output=True, text=True, check=True)

    def worktree(self, name):
        path = self.root.parent / name
        self.git('worktree', 'add', '-qb', name, str(path))
        self.age(path)
        return path

    def age(self, path):
        directory = Path(self.git('rev-parse', '--absolute-git-dir', cwd=path).stdout.strip())
        for file in (directory / 'HEAD', directory / 'logs/HEAD'):
            if file.exists():
                os.utime(file, (time.time() - 7200,) * 2)

    def prune(self, *args, cwd=None):
        return subprocess.run(['python3', str(SCRIPT), *args], cwd=cwd or self.root,
                              capture_output=True, text=True)

    def test_only_old_clean_merged_worktree_is_removed(self):
        clean = self.worktree('clean')
        dirty = self.worktree('dirty')
        (dirty / 'untracked').write_text('keep this')
        unmerged = self.worktree('unmerged')
        self.git('commit', '-qm', 'unpublished', '--allow-empty', cwd=unmerged)
        self.age(unmerged)
        locked = self.worktree('locked')
        self.git('worktree', 'lock', str(locked))
        recent = self.worktree('recent')
        self.git('commit', '-qm', 'recent', '--allow-empty', cwd=recent)
        self.git('update-ref', 'refs/remotes/origin/main', 'HEAD', cwd=recent)
        result = self.prune('--apply')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(clean.exists(), result.stdout)
        for path in (self.root, dirty, unmerged, locked, recent):
            self.assertTrue(path.exists(), result.stdout)
        self.assertEqual((dirty / 'untracked').read_text(), 'keep this')

    def test_active_nested_process_is_preserved(self):
        busy = self.worktree('busy')
        nested = busy / 'nested'
        nested.mkdir()
        # An empty directory does not by itself make the worktree dirty.
        process = subprocess.Popen(['python3', '-c', 'import time; time.sleep(60)'], cwd=nested)
        try:
            result = self.prune('--apply')
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(busy.exists(), result.stdout)
            self.assertIn('a process is running inside it', result.stdout)
        finally:
            process.terminate()
            process.wait()

    def test_dry_run_and_removed_force_all_option_never_delete(self):
        path = self.worktree('safe')
        self.assertEqual(self.prune().returncode, 0)
        self.assertTrue(path.exists())
        self.assertNotEqual(self.prune('--all').returncode, 0)
        self.assertTrue(path.exists())

    def test_primary_checkout_is_preserved_when_called_from_linked_worktree(self):
        linked = self.worktree('linked')
        self.age(self.root)
        result = self.prune('--apply', cwd=linked)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.root.exists(), result.stdout)
        self.assertIn('primary checkout', result.stdout)


if __name__ == '__main__':
    unittest.main()

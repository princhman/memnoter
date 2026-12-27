"""Exercise the actual command wrapper with concurrent independent processes."""
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'with-build-slot.py'


class BuildSlots(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.env = dict(os.environ, MEMNOTER_BUILD_SLOTS_DIR=self.temp.name)
        self.env.pop('MEMNOTER_BUILD_SLOT_ACTIVE', None)

    def run_commands(self, resource=None):
        trace = Path(self.temp.name) / 'events.db'
        with sqlite3.connect(trace) as db:
            db.execute('CREATE TABLE events (change INTEGER)')
        program = '''import sqlite3,sys,time
def record(change):
    with sqlite3.connect(sys.argv[1], timeout=10) as db:
        db.execute('INSERT INTO events VALUES (?)', (change,))
record(1)
time.sleep(.25)
record(-1)
'''
        processes = []
        try:
            for _ in range(8):
                args = ['--resource', resource] if resource else []
                processes.append(subprocess.Popen([sys.executable, str(SCRIPT), *args, '--',
                                                   sys.executable, '-c', program, str(trace)], env=self.env))
            for process in processes:
                self.assertEqual(process.wait(timeout=10), 0)
        finally:
            for process in processes:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)
        active, peak = 0, 0
        with sqlite3.connect(trace) as db:
            events = db.execute('SELECT change FROM events ORDER BY rowid').fetchall()
        self.assertEqual(len(events), 16, 'Every queued command must finish')
        for (change,) in events:
            active += change
            peak = max(peak, active)
        self.assertEqual(active, 0)
        return peak

    def test_three_shared_build_slots_bound_real_work(self):
        self.assertLessEqual(self.run_commands(), 3)

    def test_one_operator_per_named_device_resource(self):
        self.assertEqual(self.run_commands('simulator:owned-phone'), 1)

    def test_nested_workflows_do_not_deadlock_or_lose_exit_status(self):
        command = [sys.executable, '-c', 'raise SystemExit(7)']
        for _ in range(5):
            command = [sys.executable, str(SCRIPT), '--', *command]
        process = subprocess.Popen(command, env=self.env)
        try:
            self.assertEqual(process.wait(timeout=8), 7)
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=5)


if __name__ == '__main__':
    unittest.main()

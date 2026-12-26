#!/usr/bin/env python3
"""Run with command-harness binaries built from HEAD and the v0.2.1 tag.

In each checkout: CARGO_BUILD_JOBS=4 cargo build -p memnoter-core --example command-harness
Usage: python3 scripts/tests/card-state-compat.py CURRENT_HARNESS V0_2_1_HARNESS [ORIGINAL_VAULT_OPTIONS_HARNESS]
"""

import contextlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import uuid


class Peer:
    def __init__(self, binary, stack, *args, enable=True, env=None):
        self.child = stack.enter_context(
            subprocess.Popen([binary, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             text=True, env=env)
        )
        stack.callback(self.child.stdin.close)
        if enable:
            self.call("sync_enable", account="{}")

    def call(self, command, **args):
        self.child.stdin.write(json.dumps(dict(command=command, args=args)) + "\n")
        self.child.stdin.flush()
        line = self.child.stdout.readline()
        assert line, f"{command}: harness exited"
        response = json.loads(line)
        assert "error" not in response, (command, response)
        return response["value"]

    def generation(self):
        return self.call("sync_status")["generation"]

    def drain(self):
        generation = self.generation()
        entries = self.call("sync_outbox", generation=generation, limitBytes=12_000_000)
        if entries:
            self.call("sync_ack", generation=generation, maxId=entries[-1]["id"])
        return entries

    def receive(self, entries):
        cursor = self.call("sync_status")["cursor"]
        payload = []
        for entry in entries:
            # Empty entries represent a server drop. The vault tombstone
            # travels separately and is what deletes a note at the receiver.
            if entry["bytes"]:
                cursor += 1
                payload.append(dict(doc=entry["doc"], bytes=entry["bytes"], seq=cursor))
        self.call("sync_apply", generation=self.generation(), cursor=cursor, entries=payload)

    def snapshot(self, doc):
        return dict(doc=doc, bytes=self.call("sync_snapshot", generation=self.generation(), doc=doc))

    def index(self, module, card):
        self.call("sync_cards", moduleId=module, cards=[dict(id=card, kind="basic", front=[], back=[])])

    def schedule(self, card):
        return self.call("card_history", cardId=card)["schedule"]


def upgrade_and_restore(current, legacy, writer_binary=None):
    with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:
        env = {**os.environ, "TMPDIR": tmp}
        writer = Peer(writer_binary or current, stack, env=env)
        with contextlib.ExitStack() as released_stack:
            released = Peer(legacy, released_stack, "--keep", env=env)
            released_dir = Path(tmp) / f"memnoter-harness-{released.child.pid}"
            module = writer.call("create_module", name="Deck")
            writer.index(module, "card")
            at = int(time.time() * 1000)
            writer.call("set_card_state", cardIds=["card"], edits=[
                dict(field="flag", value=5),
                dict(field="resetAt", value=at),
                dict(field="dueOverride", value=dict(due=at + 100, setAt=at)),
            ])
            writer.call("set_study_options", patch=dict(newPerDay=1))
            released.receive(writer.drain())
            released.index(module, "card")
            cursor = released.call("sync_status")["cursor"]
            backup = released.call("backup_now")["id"]

        def check(peer):
            assert peer.call("sync_status")["cursor"] == cursor
            schedule = peer.schedule("card")
            assert schedule["metadata"]["flag"] == 5
            assert schedule["dueAt"] == at + 100
            assert schedule["scheduleRevision"].keys() == {"reset", "dueOverride"}
            assert peer.call("study_options")["global"]["newPerDay"] == 1

        upgraded = Peer(current, stack, "--data-dir", str(released_dir), enable=False, env=env)
        check(upgraded)
        restored = Peer(current, stack, env=env)
        restored_dir = Path(tmp) / f"memnoter-harness-{restored.child.pid}"
        shutil.copytree(released_dir / "backups" / backup, restored_dir / "backups" / backup)
        restored.call("restore_backup", id=backup)
        check(restored)


def legacy_move_and_delete(current, legacy):
    with contextlib.ExitStack() as stack:
        writer, released, receiver = (
            Peer(current, stack), Peer(legacy, stack), Peer(current, stack)
        )
        source = writer.call("create_module", name="Source")
        target = writer.call("create_module", name="Target")
        initial = writer.drain()
        for peer in (released, receiver):
            peer.receive(initial)
        for peer in (writer, released, receiver):
            peer.index(source, "before")
        writer.call("set_card_state", cardIds=["before"], edits=[dict(field="flag", value=4)])
        metadata = writer.drain()
        released.receive(metadata)
        assert [card["id"] for card in released.call("due_cards", now=1 << 50)] == ["before"]
        assert {item["id"] for item in released.call("modules")} == {source, target}
        assert len(metadata) == 1
        shard = metadata[0]["doc"]
        opaque_snapshot = released.snapshot(shard)
        assert opaque_snapshot["bytes"]
        receiver.receive([opaque_snapshot])
        released.call(
            "transfer_card", op=str(uuid.uuid4()), **{"from": "before"},
            to="after", toModule=target
        )
        released.index(target, "after")
        move = released.drain()
        writer.call("set_card_state", cardIds=["before"], edits=[dict(field="flag", value=7)])
        late = writer.drain()
        released.call("delete_module", moduleId=source)
        deleted = released.drain()
        assert f"r-{source}" in {item["doc"] for item in deleted if not item["bytes"]}
        assert shard not in {item["doc"] for item in deleted}
        fresh = Peer(current, stack)
        fresh.receive([released.snapshot("vault"), opaque_snapshot, *move])
        fresh.index(target, "after")
        assert fresh.schedule("after")["metadata"]["flag"] == 4
        receiver.receive(move + deleted)
        receiver.index(target, "after")
        assert receiver.schedule("after")["metadata"]["flag"] == 4
        for peer in (fresh, receiver):
            peer.receive(late)
            assert peer.schedule("after")["metadata"]["flag"] == 7


def stale_seed(current, legacy):
    # Every repeat creates independent Yjs clients, including the stale seed.
    for _ in range(32):
        with contextlib.ExitStack() as stack:
            writer, returning, relay, fresh = (
                Peer(current, stack), Peer(current, stack),
                Peer(legacy, stack), Peer(current, stack),
            )
            module = writer.call("create_module", name="Deck")
            writer.index(module, "card")
            writer.call("set_card_state", cardIds=["card"], edits=[dict(field="flag", value=2)])
            writer.call("set_study_options", patch=dict(newPerDay=30))
            initial = writer.drain()
            for peer in (returning, relay):
                peer.receive(initial)
            returning.index(module, "card")
            returning.call("sync_disable")
            writer.call("set_card_state", cardIds=["card"], edits=[dict(field="flag", value=6)])
            writer.call("set_study_options", patch=dict(newPerDay=5))
            newer = writer.drain()
            shard = next(entry["doc"] for entry in newer if entry["doc"].startswith("r-card-state-"))
            docs = ("vault", shard, "r-study-options")
            relay.receive(newer)
            compacted = [relay.snapshot(doc) for doc in docs]

            returning.call("sync_enable", account="{}")
            stale = returning.drain()
            writer.receive(stale)
            returning.receive(compacted)
            relay.receive(stale)
            fresh.receive([relay.snapshot(doc) for doc in docs])
            fresh.index(module, "card")
            for peer in (writer, returning, fresh):
                assert peer.schedule("card")["metadata"]["flag"] == 6
                assert peer.call("study_options")["global"]["newPerDay"] == 5


SCHEDULE_FIELDS = (
    "dueAt", "stability", "stabilityFast", "difficulty", "scheduledDays",
    "learningStep", "state", "scheduleStatus", "lastReviewAt", "reps", "lapses",
)


def grade(peer, before, at, acknowledge=False):
    old = {field: before[field] for field in SCHEDULE_FIELDS}
    args = dict(
        cardId=before["id"], expectedReps=before.get("storedReps", before["reps"]),
        card=old | dict(dueAt=at + 60_000, state=2, scheduleStatus="review",
                        reps=old["reps"] + 1, lastReviewAt=at),
        log=old | dict(rating=3, reviewTime=at, fsrsModel="fsrs-7"),
    )
    if acknowledge:
        args.update(expectedSchedule=old, expectedRevision=before["scheduleRevision"])
    peer.call("review_card", **args)


def legacy_grade(current, legacy):
    for trial in range(24):
        with contextlib.ExitStack() as stack:
            writer, released, fresh = (
                Peer(current, stack), Peer(legacy, stack), Peer(current, stack)
            )
            module = writer.call("create_module", name="Deck")
            released.receive(writer.drain())
            for peer in (writer, released):
                peer.index(module, "card")
            at = int(time.time() * 1000)
            before = released.call("due_cards", now=at + 60_000)[0]
            grade(released, before, at)
            writer.receive(released.drain())
            writer.call("set_card_state", cardIds=["card"], edits=[
                dict(field="resetAt", value=at + 5),
                dict(field="dueOverride", value=dict(due=at + 100, setAt=at + 5)),
            ])
            overlay = writer.drain()
            if trial % 2 == 0:
                released.receive(overlay)
            grade(released, released.call("due_cards", now=at + 60_000)[0], at + 10)
            writer.receive(released.drain())
            if trial % 2:
                released.receive(overlay)
            fresh.receive([released.snapshot(doc) for doc in
                           ("vault", f"r-{module}", overlay[0]["doc"])])
            fresh.index(module, "card")
            for peer in (writer, fresh):
                history = peer.call("card_history", cardId="card")
                assert len(history["logs"]) == 2
                schedule = history["schedule"]
                assert (schedule["state"], schedule["reps"], schedule["dueAt"]) == (0, 0, at + 100)
            grade(writer, writer.schedule("card"), at + 20, acknowledge=True)
            fresh.receive(writer.drain())
            for peer in (writer, fresh):
                schedule = peer.schedule("card")
                assert "scheduleRevision" not in schedule
                assert (schedule["state"], schedule["dueAt"]) == (2, at + 60_020)


if __name__ == "__main__":
    current, legacy = sys.argv[1:3]
    upgrade_and_restore(current, legacy)
    print("v0.2.1 upgrade and same-account backup restore projected cached study state")
    if len(sys.argv) == 4:
        upgrade_and_restore(current, legacy, sys.argv[3])
        print("v0.2.1 upgrade and restore projected the original vault options format")
    for _ in range(24):
        legacy_move_and_delete(current, legacy)
    print("24 v0.2.1 move, deletion, opaque compaction and late metadata passed")
    stale_seed(current, legacy)
    print("32 stale sign-in trials passed for metadata and study options")
    legacy_grade(current, legacy)
    print("24 v0.2.1 grade trials passed for reset and due override acknowledgement")

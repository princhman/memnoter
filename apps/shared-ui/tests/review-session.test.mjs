import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';

globalThis.window = { setTimeout, clearTimeout, addEventListener() {} };
globalThis.localStorage = { getItem: () => null };
const { ReviewSession } = await import('../src/lib/review-session.ts');
const { queryClient } = await import('../src/lib/query-client.ts');

afterEach(() => { queryClient.clear(); clearMocks(); });

function card(id, kind = 'basic') {
  return {
    id, moduleId: 'a', kind, front: [], back: [], dueAt: Date.now() - 60_000,
    stability: 0, stabilityFast: 0, difficulty: 0, scheduledDays: 0,
    learningStep: 0, state: 0, scheduleStatus: 'new', lastReviewAt: null,
    reps: 0, lapses: 0, fsrsModel: null,
  };
}

function review(read) {
  const writes = [];
  mockIPC((_command, { command, args }) => {
    if (command === 'due_cards') return read(args, writes);
    if (command === 'review_card') writes.push(args);
    return [];
  });
  return { session: new ReviewSession(), writes };
}

test('a failed scope switch hides the old answer and cannot grade it', async () => {
  let failed = true;
  const { session, writes } = review(({ moduleId }) => {
    if (moduleId === 'b' && failed) throw new Error('failed to load B');
    return [{ ...card(moduleId), moduleId }];
  });
  await session.load('a');
  session.reveal();
  assert.equal(session.getSnapshot().revealed, true);
  const loading = session.load('b');
  assert.equal(session.getSnapshot().card, undefined);
  await loading;
  const state = session.getSnapshot();
  assert.match(state.error, /failed to load B/);
  assert.equal(state.queue, null);
  assert.equal(state.revealed, false);
  await session.rate(3);
  assert.deepEqual(writes, []);
  failed = false;
  await session.load('b');
  assert.equal(session.getSnapshot().card.id, 'b');
  assert.equal(session.getSnapshot().error, null);
});

test('a parked review requires a fresh reveal when the same card changes', async () => {
  let current = { ...card('edited'), front: [{type: 'text', text: 'Original'}], back: [{type: 'text', text: 'Answer'}] };
  const { session, writes } = review(() => [structuredClone(current)]);
  await session.load('a');
  session.reveal();
  assert.equal(session.getSnapshot().revealed, true);
  await session.load('a');
  assert.equal(session.getSnapshot().revealed, true, 'the unchanged card stays revealed');

  current = { ...current, back: [{type: 'text', text: 'Changed answer'}] };
  await session.load('a');
  assert.equal(session.getSnapshot().card.back[0].text, 'Changed answer');
  assert.equal(session.getSnapshot().revealed, false);
  assert.equal(session.getSnapshot().revealedSteps, 0);
  await session.rate(3);
  assert.deepEqual(writes, []);
  session.reveal();
  await session.rate(3);
  assert.equal(writes.length, 1);
});

test('unloaded images cannot be graded and skipping is local to review', async () => {
  const { session, writes } = review(() => [card('image', 'occlusion'), card('text')]);
  await session.load('a');
  const image = session.getSnapshot().card;
  session.reveal();
  await session.rate(3);
  assert.equal(session.getSnapshot().revealed, false);
  session.skipImage();
  assert.equal(session.getSnapshot().card.id, 'text');
  assert.equal(session.getSnapshot().skipped, 1);
  session.retrySkipped();
  assert.equal(session.getSnapshot().card, image);
  session.setImageReady(image, true);
  session.reveal();
  assert.equal(session.getSnapshot().revealed, true);
  session.setImageReady(image, false);
  await session.rate(3);
  assert.deepEqual(writes, []);
});

test('a failed sibling read reloads the delayed reverse without grading twice', async () => {
  const availableAt = new Date().setHours(24, 0, 0, 0);
  const { session, writes } = review(({ now }, grades) => {
    if (now === Number.MAX_SAFE_INTEGER) throw new Error('lookup failed');
    if (grades.length) return [{ ...card('id:reverse'), availableAt }];
    return [card('id'), card('id:reverse')];
  });
  await session.load('a');
  session.reveal();
  await session.rate(4);
  const state = session.getSnapshot();
  assert.equal(state.nextDueAt, availableAt);
  assert.equal(state.card, undefined);
  assert.equal(state.canUndo, true);
  assert.equal(state.reviewed, 1);
  assert.equal(writes.length, 1);
});

test('cram reviews each selected card once and undo and redo stay in the session', async () => {
  const writes = [];
  mockIPC((_command, { command }) => {
    if (command === 'due_cards') return [{ ...card('first'), state: 2 }, card('second')];
    if (command === 'review_card' || command === 'undo_review') writes.push(command);
    return [];
  });
  const session = new ReviewSession();
  await session.loadSource({ selection: { random: true }, reschedule: false });
  assert.equal(session.getSnapshot().card.id, 'first');
  assert.equal(session.getSnapshot().selectionRemaining, 2);
  assert.equal(session.getSnapshot().counts, null);
  session.reveal();
  await session.rate(3);
  assert.equal(session.getSnapshot().card.id, 'second');
  assert.equal(session.getSnapshot().selectionRemaining, 1);
  await session.loadSource({ selection: { random: true }, reschedule: false });
  assert.equal(session.getSnapshot().card.id, 'second');
  assert.equal(session.getSnapshot().selectionRemaining, 1);
  await session.undo();
  assert.equal(session.getSnapshot().card.id, 'first');
  await session.redo();
  assert.equal(session.getSnapshot().card.id, 'second');
  session.reveal();
  await session.rate(1);
  assert.equal(session.getSnapshot().card, undefined);
  assert.equal(session.getSnapshot().reviewed, 2);
  assert.equal(session.getSnapshot().selectionRemaining, 0);
  assert.equal(session.getSnapshot().skipped, 0);
  assert.deepEqual(writes, []);
});

test('practice undo restores the edited face and skips a suspended card', async () => {
  const first = card('first');
  const second = card('second');
  let current = first;
  let suspended = false;
  const writes = [];
  mockIPC((_command, { command }) => {
    if (command === 'due_cards') return suspended ? [second] : [current, second];
    if (command === 'card_schedules') return [current, second];
    if (command === 'review_card' || command === 'undo_review') writes.push(command);
    return [];
  });
  const session = new ReviewSession();
  const source = { selection: { cardIds: [first.id, second.id] } };
  await session.loadSource(source);
  session.reveal();
  await session.rate(3);
  current = { ...first, front: [{ type: 'text', text: 'Edited on another device' }] };
  await session.undo();
  assert.deepEqual(session.getSnapshot().card.front, current.front);
  assert.equal(session.getSnapshot().revealed, false);

  await session.redo();
  suspended = true;
  await session.loadSource(source);
  await session.undo();
  assert.equal(session.getSnapshot().card.id, second.id);
  assert.equal(session.getSnapshot().reviewed, 0);
  assert.equal(session.getSnapshot().selectionRemaining, 1);
  assert.equal(session.getSnapshot().canRedo, false);
  assert.deepEqual(writes, []);
});

test('a selection reschedules only when explicitly opted in', async () => {
  const { session, writes } = review(() => [card('selected')]);
  await session.loadSource({ selection: { random: true } });
  session.reveal();
  assert.equal(session.getSnapshot().preview, null);
  await session.rate(3);
  assert.equal(writes.length, 0);

  await session.loadSource({ selection: { random: true }, reschedule: true });
  assert.equal(session.getSnapshot().card.id, 'selected');
  session.reveal();
  assert.ok(session.getSnapshot().preview);
  await session.rate(3);
  assert.equal(writes.length, 1);
});

test('review counts stop at the configured study-day boundary', async () => {
  const end = Date.now() + 60_000;
  mockIPC((_command, { command }) => {
    if (command === 'study_day') return { start: end - 86_400_000, end };
    if (command === 'due_cards') return [card('due'), { ...card('next-day'), dueAt: end, queueDueAt: end }];
    return [];
  });
  const session = new ReviewSession();
  await session.load('a');
  assert.equal(session.getSnapshot().counts.new, 1);
  assert.equal(session.getSnapshot().counts.laterToday.new, 0);
});

test('retaining the displayed card after a cutoff uses the core allocation', async () => {
  const reads = [];
  const current = card('current');
  const { session } = review(args => {
    reads.push(args);
    if (args.createdAtCutoff && args.retainedId !== current.id) return [card('old')];
    return [current];
  });
  await session.load('a');
  session.reveal();
  await session.load('a', Date.now() - 1000);
  assert.equal(session.getSnapshot().card.id, current.id);
  assert.equal(session.getSnapshot().revealed, true);
  assert.equal(session.getSnapshot().counts.new, 1);
  assert.equal(reads.length, 2);
});


test('refreshing retention changes a revealed preview without rewriting its schedule', async () => {
  let desiredRetention = .75;
  const shared = { ...card('same'), state: 2, stability: 45, stabilityFast: 12, difficulty: 5, scheduleStatus: 'review', reps: 5, lastReviewAt: Date.now() - 86_400_000 };
  const { session, writes } = review(() => [{ ...shared, study: { desiredRetention } }]);
  await session.load('a');
  session.reveal();
  const { preview } = session.getSnapshot();
  desiredRetention = .97;
  await session.load('a');
  const updated = session.getSnapshot();
  assert.equal(updated.revealed, true);
  assert.ok(updated.preview[3] < preview[3]);
  assert.equal(updated.card.dueAt, shared.dueAt);
  assert.deepEqual(writes, []);
});

test('undo takes back a bury, suspend, flag and grade in order, each card coming back', async () => {
  const cards = new Map(['first', 'second', 'third', 'fourth'].map(id => [id, { ...card(id), metadata: { flag: 0, suspended: false } }]));
  const tokens = [];
  mockIPC((_command, { command, args }) => {
    if (command === 'due_cards') return [...cards.values()]
      .filter(({ metadata, reps }) => !metadata.suspended && !metadata.buriedUntil && !reps)
      .map(value => ({ ...value, metadata: { ...value.metadata } }));
    if (command === 'set_card_state') {
      const before = args.cardIds.map(id => [id, cards.get(id).metadata]);
      for (const id of args.cardIds) for (const { field, value } of args.edits) {
        cards.set(id, { ...cards.get(id), metadata: { ...cards.get(id).metadata, [field]: value } });
      }
      return tokens.push(before) - 1;
    }
    if (command === 'undo_card_state') {
      for (const [id, metadata] of tokens[args.token.at]) cards.set(id, { ...cards.get(id), metadata });
      return [];
    }
    if (command === 'review_card') cards.set(args.cardId, { ...cards.get(args.cardId), reps: 1 });
    if (command === 'undo_review') cards.set(args.cardId, { ...cards.get(args.cardId), reps: 0 });
    return [];
  });
  // A token is opaque to the session; it only has to be non-empty.
  const ipc = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    const result = await ipc(command, args);
    return args?.command === 'set_card_state' ? { at: result, length: 1 } : result;
  };
  const session = new ReviewSession();
  await session.load('a');
  const shown = () => {
    const { card: current, revealed } = session.getSnapshot();
    return [current?.id, current?.metadata.flag, revealed];
  };

  session.reveal();
  await session.rate(3);
  session.reveal();
  await session.editCurrentCard([{ field: 'flag', value: 2 }]);
  assert.deepEqual(shown(), ['second', 2, true], 'a flag leaves the revealed card in place');
  await session.editCurrentCard([{ field: 'suspended', value: true }]);
  assert.deepEqual(shown(), ['third', 0, false]);
  await session.editCurrentCard([{ field: 'buriedUntil', value: Date.now() + 60_000 }]);
  assert.deepEqual(shown(), ['fourth', 0, false]);

  await session.undo();
  assert.deepEqual(shown(), ['third', 0, false]);
  await session.undo();
  assert.deepEqual(shown(), ['second', 2, false]);
  session.reveal();
  await session.undo();
  assert.deepEqual(shown(), ['second', 0, true], 'taking back a flag keeps the answer shown');
  await session.undo();
  assert.deepEqual(shown(), ['first', 0, false]);
  assert.equal(session.getSnapshot().canUndo, false);
});

test('undo retires a superseded flag and reaches the earlier grade', async () => {
  const first = card('first');
  const second = card('second');
  let graded = false;
  let flag = 0;
  mockIPC((_command, { command }) => {
    if (command === 'due_cards') return [
      ...(graded ? [] : [first]),
      { ...second, metadata: { flag } },
    ];
    if (command === 'card_schedules') return [first, second];
    if (command === 'review_card') graded = true;
    if (command === 'undo_review') graded = false;
    if (command === 'set_card_state') { flag = 1; return [{}]; }
    if (command === 'undo_card_state') return null;
    return [];
  });
  const session = new ReviewSession();
  await session.load('a');
  session.reveal();
  await session.rate(3);
  await session.editCurrentCard([{ field: 'flag', value: 1 }]);
  flag = 7;
  await session.load('a');

  await session.undo();
  assert.match(session.getSnapshot().error, /kept the newer change/i);
  assert.equal(session.getSnapshot().card.metadata.flag, 7);
  assert.equal(session.getSnapshot().canRedo, false);
  assert.equal(session.getSnapshot().canUndo, true);

  await session.undo();
  assert.equal(session.getSnapshot().card.id, 'first');
  assert.equal(session.getSnapshot().reviewed, 0);
  assert.equal(session.getSnapshot().canUndo, false);
});

test('section counts include all cards and the session refills card faces in batches', async () => {
  const dueAt = Date.now() - 60_000;
  const faces = new Map(Array.from({ length: 70 }, (_, i) => {
    const id = `card-${i}`;
    return [id, { ...card(id), dueAt, section: ['Scope'] }];
  }));
  const reads = [];
  mockIPC((_command, { command, args }) => {
    if (command === 'review_section_queue') return [...faces.keys()].map(id => [id, dueAt, dueAt, 0, 0]);
    if (command === 'review_card_faces') {
      reads.push(args.cardIds);
      return args.cardIds.map(id => faces.get(id));
    }
    return [];
  });
  const session = new ReviewSession();
  await session.loadSource({ moduleId: 'a', section: ['Scope'] });
  assert.equal(session.getSnapshot().counts.new, 70);
  assert.equal(reads[0].length, 32);
  for (let i = 0; i < 33; i++) {
    const id = `card-${i}`;
    if (session.getSnapshot().card?.id !== id) {
      await new Promise((resolve, reject) => {
        const deadline = setTimeout(() => { stop(); reject(new Error(`Missing ${id}`)); }, 2000);
        let stop = () => {};
        stop = session.subscribe(() => {
          if (session.getSnapshot().card?.id !== id) return;
          clearTimeout(deadline);
          queueMicrotask(() => stop());
          resolve();
        });
      });
    }
    session.reveal();
    await session.rate(4);
  }
  assert.equal(session.getSnapshot().counts.new, 37);
  assert.deepEqual(reads.map(batch => batch.length), [32, 32]);
  assert.equal(session.getSnapshot().card.id, 'card-33');
});

test('a parked review expires at the study day boundary and after its last card is removed', async t => {
  const { parkReview, parkedReview, validateParkedReview } = await import('../src/lib/review-resume.ts');
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  let cards = [card('only')];
  mockIPC((_command, { command }) => {
    if (command === 'due_cards') return structuredClone(cards);
    if (command === 'study_day') return { start: now - 3600_000, end: now + 5000 };
    return [];
  });
  const scope = { module: 'a', today: true };
  const session = new ReviewSession();
  await session.load('a');
  session.reveal();
  parkReview(session, scope);
  await validateParkedReview(scope);
  assert.equal(parkedReview(scope).getSnapshot().revealed, true);
  t.mock.timers.setTime(now + 5001);
  assert.equal(parkedReview(scope), undefined);
  t.mock.timers.setTime(now);
  parkReview(session, scope);
  cards = [];
  await validateParkedReview(scope);
  assert.equal(parkedReview(scope), undefined);
});

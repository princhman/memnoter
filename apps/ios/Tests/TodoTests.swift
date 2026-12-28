import XCTest
import UIKit
@testable import Memnoter

final class TodoTests: XCTestCase {
    func testTrailingDateMatchesDesktopCases() {
        let dates = TodoDate(timeZone: TimeZone(secondsFromGMT: 0)!, locale: Locale(identifier: "en_GB"))
        let now = dates.date("2026-12-21")!.addingTimeInterval(14.5 * 3600)
        let cases = [
            ("today", "2026-12-21"), ("TOD", "2026-12-21"), ("tonight", "2026-12-21"),
            ("tomorrow", "2026-12-22"), ("tmrw", "2026-12-22"), ("tmr", "2026-12-22"),
            ("Monday", "2026-12-28"), ("Sun", "2026-12-27"), ("next mon", "2026-12-28"),
            ("next week", "2026-12-28"), ("in 3 days", "2026-12-24"), ("in 3d", "2026-12-24"),
            ("in 2w", "2027-01-04"), ("by 3d", "2026-12-24"), ("BY 2w", "2027-01-04"),
            ("sat", "2026-12-26"), ("by SAT", "2026-12-26"), ("on SAT", "2026-12-26"),
            ("due SAT", "2026-12-26"), ("next SAT", "2027-01-02"), ("26 dec", "2026-12-26"), ("Dec 26", "2026-12-26"),
            ("26/12", "2026-12-26"), ("on 2027-01-05", "2027-01-05"), ("4 dec", "2027-12-04"),
            ("due 29 Feb", "2028-02-29"), ("by   next mon", "2026-12-28")
        ]
        for (phrase, dueOn) in cases {
            XCTAssertEqual(dates.parse("  Read proofs \(phrase)  ", now: now),
                           TodoDate.Match(range: NSRange(location: 14, length: phrase.utf16.count),
                                          dueOn: dueOn, title: "Read proofs"), phrase)
        }
        for input in [
            "today", "by today", "Proofs may", "Proofs mar", "Read tomorrow about logic", "Review 31 Apr", "Read 2027-02-29",
            "Print the model in 3D", "Ask about it by 2W", "Prepare for the SAT", "Read 3d", "Revise 2w", "Read on 3d", "Read due 2w",
            "Read in 99999999999999999999 weeks"
        ] {
            XCTAssertNil(dates.parse(input, now: now), input)
        }
        let us = TodoDate(timeZone: dates.calendar.timeZone, locale: Locale(identifier: "en_US"))
        XCTAssertEqual(us.parse("Read proofs 12/26", now: now)?.dueOn, "2026-12-26")
        XCTAssertEqual(dates.parse("📚 Read proofs today", now: now)?.range.location, 15)
    }

    func testLocalCalendarAcrossDaylightSaving() {
        let dates = TodoDate(timeZone: TimeZone(identifier: "America/New_York")!, locale: Locale(identifier: "en_US"))
        let now = dates.date("2026-03-07")!.addingTimeInterval(23.5 * 3600)
        XCTAssertEqual(dates.parse("Read tomorrow", now: now)?.dueOn, "2026-03-08")
    }

    func testGroupingScopeSettlingMissingModuleAndDoneLimit() {
        func row(_ id: String, due: String? = nil, created: Int64 = 0, module: String? = "a",
                 completed: Int64? = nil, deleted: Bool = false) -> TodoItem {
            TodoItem(id: id, title: id, moduleId: module, source: nil, dueOn: due, createdAt: created,
                     completedAt: completed, deleted: deleted)
        }
        let today = "2026-12-21"
        let items = [
            row("today second", due: today, created: 2), row("upcoming", due: "2026-12-22"),
            row("today first", due: today, created: 1, completed: 200), row("overdue", due: "2026-12-19"),
            row("new undated", created: 8), row("old undated", created: 6),
            row("missing module", module: "missing"), row("no module", module: nil), row("deleted", deleted: true)
        ] + (0..<104).map { row("done \($0)", due: today, completed: Int64($0)) }

        let groups = TodoGroup.sections(items, moduleId: "a", today: today, settling: ["today first"])
        XCTAssertEqual(groups.map(\.0), [.overdue, .today, .upcoming, .none, .done])
        XCTAssertEqual(groups.dropLast().map { $0.1.map(\.id) },
                       [["overdue"], ["today first", "today second"], ["upcoming"], ["new undated", "old undated"]])
        XCTAssertEqual(groups.last?.1.count, 100)
        XCTAssertEqual(groups.last?.1.first?.id, "done 103")
        XCTAssertEqual(groups.last?.1.last?.id, "done 4")
        let all = TodoGroup.sections(items, moduleId: nil, today: today)
        XCTAssertEqual(all.last?.1.first?.id, "today first")
        XCTAssertTrue(all.first { $0.0 == .none }!.1.contains { $0.id == "missing module" })
        XCTAssertTrue(all.first { $0.0 == .none }!.1.contains { $0.id == "no module" })
    }

    func testDeadlineThatHasComeGroupsAnOpenTodoUnderToday() {
        let today = "2026-12-21"
        func row(_ id: String, due: String? = nil, deadline: String? = nil, created: Int64 = 0,
                 completed: Int64? = nil) -> TodoItem {
            TodoItem(id: id, title: id, moduleId: nil, source: nil, dueOn: due, deadlineOn: deadline,
                     createdAt: created, completedAt: completed)
        }
        let items = [
            row("missed", deadline: "2026-12-20", created: 1),
            row("due, planned later", due: "2026-12-24", deadline: today, created: 2),
            row("overdue", due: "2026-12-20", deadline: "2026-12-20"),
            row("later, planned", due: "2026-12-22", deadline: "2026-12-23"),
            row("later", deadline: "2026-12-23"),
            row("done", deadline: "2026-12-20", completed: 1)
        ]
        let on = TodoGroup.sections(items, moduleId: nil, today: today, deadlines: true)
        XCTAssertEqual(on.map(\.0), [.overdue, .today, .upcoming, .none, .done])
        XCTAssertEqual(on.map { $0.1.map(\.id) },
                       [["overdue"], ["missed", "due, planned later"], ["later, planned"], ["later"], ["done"]])
        let off = TodoGroup.sections(items, moduleId: nil, today: today)
        XCTAssertEqual(off.map(\.0), [.overdue, .upcoming, .none, .done])
        XCTAssertEqual(off.map { $0.1.map(\.id) },
                       [["overdue"], ["later, planned", "due, planned later"], ["missed", "later"], ["done"]])
    }

    @MainActor func testDeadlineIsSavedClearedAndLeavesThePlannedDate() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let client = try await CoreClient.open(directory)
        let store = TodoStore()
        store.today = try XCTUnwrap(TodoDate().date("2026-12-22"))
        let composer = store.composer(in: nil)
        var draft = TodoDraft(text: "Hand in essay")
        draft.choose("2026-12-26", for: .date)
        draft.choose("2026-12-22", for: .deadline)
        composer.setDraft(draft)
        await composer.add(draft.text, store: store, client: client)?.value
        let saved = try XCTUnwrap(store.items.first)
        XCTAssertEqual([saved.dueOn, saved.deadlineOn], ["2026-12-26", "2026-12-22"])
        XCTAssertEqual(store.dueCount(deadlines: true), 1)
        XCTAssertEqual(store.dueCount(deadlines: false), 0)

        let cleared = await store.update(saved.id, [.deadlineOn(nil)], client: client).value
        XCTAssertTrue(cleared)
        XCTAssertNil(store.items.first?.deadlineOn)
        XCTAssertEqual(store.items.first?.dueOn, "2026-12-26")

        draft.text = ""
        XCTAssertNil(draft.deadline)
    }

    @MainActor func testUntouchedEditAndClearedDraftDoNotWriteStaleValues() {
        let now = TodoDate().date("2026-12-22")!
        let item = TodoItem(id: "original", title: "Read proofs today", moduleId: "logic", source: nil,
                            dueOn: nil, createdAt: 1)
        let editing = TodoTitleEdit(item, group: .none)
        XCTAssertTrue(editing.changes(now: now).isEmpty, "An untouched title must leave a synced rename alone")
        editing.title = "Read the examples tomorrow"
        XCTAssertEqual(editing.changes(now: now).count, 2)

        var draft = TodoDraft(text: "Read", moduleId: "logic", chosenDate: "2026-12-25", overridesDate: true)
        draft.text = ""
        XCTAssertNil(draft.moduleId)
        XCTAssertNil(draft.chosenDate)
        XCTAssertFalse(draft.overridesDate)
        draft.text = "Revise tomorrow"
        XCTAssertEqual(draft.dueOn(now), "2026-12-23")
    }

    @MainActor func testTitleDraftSurvivesConcurrentDateAndTitleEdits() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let client = try await CoreClient.open(directory)
        let store = TodoStore()
        store.today = try XCTUnwrap(TodoDate().date("2026-12-22"))
        let original = TodoItem(id: "one", title: "Read", moduleId: nil, source: nil, dueOn: nil, createdAt: 1)
        let created: Bool = try await client.call("save_todo", TodoWrite(todo: original))
        XCTAssertTrue(created)
        await store.refresh(client)
        let edit = TodoTitleEdit(original, group: .none)
        store.titleEdit = edit
        edit.title = "Read the examples tomorrow"
        let concurrentDate = await store.update(original.id, [.dueOn("2026-12-26")], client: client).value
        XCTAssertTrue(concurrentDate)
        await store.saveTitleEdit(edit, client: client)
        XCTAssertTrue(store.titleEdit === edit)
        XCTAssertEqual(edit.title, "Read the examples tomorrow")
        XCTAssertFalse(edit.saving)
        XCTAssertEqual(store.items.first?.dueOn, "2026-12-26")
        XCTAssertTrue(store.error?.contains("changed elsewhere") == true)

        let renamed = await store.update(original.id, [.title("Read the introduction")], client: client).value
        XCTAssertTrue(renamed)
        store.error = nil
        await store.saveTitleEdit(edit, client: client, explicitly: true)
        XCTAssertTrue(store.titleEdit === edit)
        XCTAssertEqual(store.items.first?.title, "Read the introduction")
        XCTAssertTrue(store.error?.contains("changed elsewhere") == true)

        store.error = nil
        await store.saveTitleEdit(edit, client: client, explicitly: true)
        XCTAssertNil(store.titleEdit)
        XCTAssertEqual(store.items.first?.title, "Read the examples")
        XCTAssertEqual(store.items.first?.dueOn, "2026-12-23")

        let titleOnly = TodoTitleEdit(try XCTUnwrap(store.items.first), group: .upcoming)
        store.titleEdit = titleOnly
        titleOnly.title = "Finish the examples"
        let dueMoved = await store.update(original.id, [.dueOn("2026-12-27")], client: client).value
        XCTAssertTrue(dueMoved)
        await store.saveTitleEdit(titleOnly, client: client)
        XCTAssertNil(store.titleEdit)
        XCTAssertEqual(store.items.first?.title, "Finish the examples")
        XCTAssertEqual(store.items.first?.dueOn, "2026-12-27")
    }

    @MainActor func testDateOnlyConflictKeepsSyncedTitleAndRequiresExplicitRetry() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let client = try await CoreClient.open(directory)
        let store = TodoStore()
        store.today = try XCTUnwrap(TodoDate().date("2026-12-22"))
        let original = TodoItem(id: "one", title: "Read", moduleId: nil, source: nil, dueOn: nil, createdAt: 1)
        let created: Bool = try await client.call("save_todo", TodoWrite(todo: original))
        XCTAssertTrue(created)
        let edit = TodoTitleEdit(original, group: .none)
        store.titleEdit = edit
        edit.title = "Read tomorrow"
        let renamed = await store.update(original.id, [.title("Read the introduction")], client: client).value
        XCTAssertTrue(renamed)

        await store.saveTitleEdit(edit, client: client, explicitly: true)
        XCTAssertTrue(store.titleEdit === edit)
        XCTAssertTrue(edit.needsExplicitRetry)
        XCTAssertTrue(store.error?.contains("changed elsewhere") == true)
        store.error = nil
        await store.saveTitleEdit(edit, client: client)
        XCTAssertTrue(store.titleEdit === edit)
        XCTAssertEqual(edit.title, "Read tomorrow")
        XCTAssertNil(store.items.first?.dueOn)
        XCTAssertEqual(store.items.first?.title, "Read the introduction")

        await store.saveTitleEdit(edit, client: client, explicitly: true)
        XCTAssertNil(store.titleEdit)
        XCTAssertEqual(store.items.first?.title, "Read the introduction")
        XCTAssertEqual(store.items.first?.dueOn, "2026-12-23")
    }

    @MainActor func testDeletedTodoRejectsPendingTitlePatchAndClosesEditor() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let client = try await CoreClient.open(directory)
        let store = TodoStore()
        var item = TodoItem(id: "one", title: "Read", moduleId: nil, source: nil, dueOn: nil, createdAt: 1)
        let created: Bool = try await client.call("save_todo", TodoWrite(todo: item))
        XCTAssertTrue(created)
        await store.refresh(client)
        let edit = TodoTitleEdit(item, group: .none)
        store.titleEdit = edit
        edit.title = "Read the examples"

        // Change the core record before the store sees a sync refresh.
        item.deleted = true
        let deleted: Bool = try await client.call("save_todo", TodoWrite(todo: item))
        XCTAssertTrue(deleted)
        let groups = TodoGroup.sections([item], moduleId: nil, today: "2026-12-22", editing: edit.placement)
        XCTAssertTrue(groups.isEmpty)
        await store.saveTitleEdit(edit, client: client)
        XCTAssertNil(store.titleEdit)
        XCTAssertTrue(store.items.first?.deleted == true)
        XCTAssertEqual(store.items.first?.title, "Read")

        store.titleEdit = edit
        await store.refresh(client)
        XCTAssertNil(store.titleEdit)

        store.titleEdit = edit
        let emptyClient = try await CoreClient.open(directory.appendingPathComponent("empty"))
        await store.refresh(emptyClient)
        XCTAssertNil(store.titleEdit)
    }

    @MainActor func testComposerKeepsDraftsAndWritesInTheirOwnScopes() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let client = try await CoreClient.open(directory)
        let store = TodoStore()
        let all = store.composer(in: nil)
        let logic = store.composer(in: "logic")
        let geometry = store.composer(in: "geometry")
        all.setDraft(TodoDraft(text: "Read papers", moduleId: "analysis"))
        logic.setDraft(TodoDraft(text: "Read proofs", chosenDate: "2026-12-26", overridesDate: true))
        XCTAssertFalse(geometry.draft.hasText)
        XCTAssertEqual(store.composer(in: nil).draft.moduleId, "analysis")
        XCTAssertEqual(store.composer(in: "logic").draft.chosenDate, "2026-12-26")

        let pending = try XCTUnwrap(logic.add(logic.draft.text, store: store, client: client))
        XCTAssertTrue(logic.submitting)
        logic.setDraft(TodoDraft(text: "Read proofs", moduleId: "geometry", chosenDate: "2026-12-28", overridesDate: true))
        XCTAssertEqual(logic.draft.chosenDate, "2026-12-26")
        XCTAssertNil(logic.draft.moduleId)
        XCTAssertNil(logic.add("Read proofs", store: store, client: client))
        XCTAssertFalse(geometry.submitting)
        await pending.value
        XCTAssertFalse(logic.submitting)
        XCTAssertEqual(logic.draft, TodoDraft())
        XCTAssertEqual(store.items.first?.moduleId, "logic")
        XCTAssertEqual(store.items.first?.dueOn, "2026-12-26")
        XCTAssertEqual(all.draft.text, "Read papers")
        await all.add(all.draft.text, store: store, client: client)?.value
        XCTAssertEqual(store.items.first(where: { $0.title == "Read papers" })?.moduleId, "analysis")
    }

    @MainActor func testDeletedModuleDraftsMoveToAllWhenItBecomesFree() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let client = try await CoreClient.open(directory)
        let store = TodoStore()
        let all = store.composer(in: nil)
        let dated = TodoDraft(text: "Read proofs", chosenDate: "2026-12-26", overridesDate: true)
        store.updateComposerModules(["logic", "geometry", "analysis", "algebra"])
        store.composer(in: "logic").setDraft(dated)
        store.updateComposerModules(["geometry", "analysis", "algebra"])
        XCTAssertEqual(all.draft, dated)

        store.composer(in: "geometry").setDraft(TodoDraft(text: "Draw a triangle"))
        all.setDraft(TodoDraft(text: "Review papers", moduleId: "analysis"))
        store.updateComposerModules(["algebra"])
        XCTAssertEqual(all.draft, TodoDraft(text: "Review papers"))
        all.setDraft(TodoDraft())
        XCTAssertEqual(all.draft, TodoDraft(text: "Draw a triangle"))

        store.composer(in: "algebra").setDraft(TodoDraft(text: "Solve equations"))
        store.updateComposerModules([])
        await all.add(all.draft.text, store: store, client: client)?.value
        XCTAssertEqual(all.draft, TodoDraft(text: "Solve equations"))
        XCTAssertEqual(store.items.first?.title, "Draw a triangle")
        XCTAssertNil(store.items.first?.moduleId)
    }

    func testTodoSourceRequestRejectsCompetitionAndStaleCompletion() throws {
        var request = TodoSourceRequest()
        let heading = try XCTUnwrap(request.begin(.heading))
        XCTAssertTrue(request.isOpeningHeading)
        XCTAssertNil(request.begin(.question))
        XCTAssertNil(request.begin(.pdf))
        request.cancel()
        XCTAssertFalse(request.isCurrent(heading))

        let question = try XCTUnwrap(request.begin(.question))
        request.finish(heading)
        XCTAssertTrue(request.isCurrent(question))
        XCTAssertFalse(request.isOpeningHeading)
        request.finish(question)
        XCTAssertNotNil(request.begin(.pdf))
    }

    @MainActor func testComposerWaitsForNativeMarkedText() {
        let field = UITextField()
        let submission = TodoInputSubmission()
        submission.field = field
        field.text = "Read "
        field.selectedTextRange = field.textRange(from: field.endOfDocument, to: field.endOfDocument)
        field.setMarkedText("とうきょう", selectedRange: NSRange(location: 4, length: 0))
        XCTAssertNotNil(field.markedTextRange)
        submission.submit { _ in XCTFail("Marked text must stay in the keyboard") }
        field.unmarkText()
        var submitted: String?
        submission.submit { submitted = $0 }
        XCTAssertEqual(submitted, "Read とうきょう")
    }

    func testBatchSettlesAfterLastCheckAndAfterPendingWrites() {
        var batch = TodoCompletionBatch()
        let now = ContinuousClock.now
        batch.record("one", checked: true, now: now)
        batch.finished("one", applied: true)
        batch.record("two", checked: true, now: now + .seconds(1))
        batch.settle(now: now + .seconds(2))
        XCTAssertEqual(batch.ids, ["one", "two"])
        batch.settle(now: now + .seconds(3))
        XCTAssertEqual(batch.ids, ["one", "two"])
        batch.finished("two", applied: true)
        batch.settle(now: now + .seconds(3))
        XCTAssertTrue(batch.ids.isEmpty)

        batch.record("one", checked: true, now: now)
        batch.record("one", checked: false, now: now + .seconds(1))
        batch.finished("one", applied: true)
        batch.settle(now: now + .milliseconds(1500))
        XCTAssertTrue(batch.ids.isEmpty)
    }

    func testEditedTodoKeepsPlacementWhileChangesArriveInA2000ItemList() {
        let today = "2026-12-22"
        let items = (0..<2000).map { index in
            TodoItem(id: String(index), title: "Study task \(index)", moduleId: "logic", source: nil,
                     dueOn: today, createdAt: Int64(index))
        }
        let pinned = items[17]
        var changed = items
        changed[17].completedAt = 12
        changed[17].moduleId = "geometry"
        changed[17].title = "Synced title"
        let editing = TodoPlacement(item: pinned, group: .today)
        let during = TodoGroup.sections(changed, moduleId: "logic", today: today, editing: editing)
        XCTAssertEqual(during.first?.1.count, 2000)
        XCTAssertEqual(during.first?.1[17].title, "Synced title")
        let after = TodoGroup.sections(changed, moduleId: nil, today: today)
        XCTAssertEqual(after.first?.1.count, 1999)
        XCTAssertEqual(after.last?.0, .done)
        XCTAssertEqual(after.last?.1.first?.id, pinned.id)
    }

    func testFieldPatchUsesExplicitNullWithoutResendingOtherFields() throws {
        let patch = TodoWrite(patch: .init(id: "a", change: .init(values: [.title("Read"), .dueOn(nil)]), expected: nil))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(patch)) as? [String: Any])
        let payload = try XCTUnwrap(object["patch"] as? [String: Any])
        let change = try XCTUnwrap(payload["change"] as? [String: Any])
        XCTAssertEqual(Set(change.keys), ["title", "due_on"])
        XCTAssertTrue(change["due_on"] is NSNull)
        XCTAssertNil(object["todo"])
    }
}

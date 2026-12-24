//! The same command payloads used by Tauri invoke, without a Tauri runtime.
use crate::cards::{CardContent, ReviewLog, ReviewedCard};
use crate::sync::RemoteEntry;
use crate::{Core, CoreError, ImportImage};

// Large Yjs snapshots are expensive to serialize as individual JSON numbers.
// Readers that opt in get the same snapshot and ordered updates as base64.
#[derive(serde::Serialize)]
#[serde(untagged)]
enum ContentResponse {
    Original(crate::GetContentResponse),
    Encoded {
        state: String,
        updates: Vec<EncodedUpdate>,
        files: Vec<crate::FileType>,
    },
}

#[derive(serde::Serialize)]
struct EncodedUpdate {
    id: i64,
    bytes: String,
}

fn content_response(content: crate::GetContentResponse, encode: bool) -> ContentResponse {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if !encode {
        return ContentResponse::Original(content);
    }
    ContentResponse::Encoded {
        state: STANDARD.encode(content.state),
        updates: content
            .updates
            .into_iter()
            .map(|update| EncodedUpdate {
                id: update.id,
                bytes: STANDARD.encode(update.bytes),
            })
            .collect(),
        files: content.files,
    }
}

macro_rules! commands {
    ($core:ident; $( $name:ident ( $( $arg:ident : $ty:ty ),* ) => $call:expr; )*) => {
        pub const DATA_COMMANDS: &[&str] = &[$(stringify!($name)),*];
        /// Accept frontend invoke arguments (camelCase), return serialized command output.
        /// Storage errors are forwarded verbatim. Unit results serialize as `null`.
        pub fn dispatch($core: &Core, command: &str, args_json: &str) -> std::result::Result<String, CoreError> {
            match command {
                $(stringify!($name) => {
                    #[derive(serde::Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Args { $( $arg: $ty ),* }
                    let Args { $( $arg ),* } = serde_json::from_str::<Args>(args_json).map_err(|e| CoreError::Storage(e.to_string()))?;
                    let result = $call?;
                    serde_json::to_string(&result).map_err(|e| CoreError::Storage(e.to_string()))
                },)*
                _ => Err(CoreError::Storage(format!("Unknown command: {command}"))),
            }
        }
    }
}
commands! { core;
    question_bank_enabled() => crate::worksheets::bank::enabled(core);
    question_bank_get(module_id: String) => crate::worksheets::bank::get(core,module_id);
    question_bank_index(module_id: String) => crate::worksheets::bank::index(core,module_id);
    question_bank_edit(module_id: String, edit: crate::worksheets::bank::Edit) => crate::worksheets::bank::edit(core,module_id,edit);
    worksheet_attempt_finish(module_id: String, attempt_id: String) => crate::worksheets::attempts::finish(core,module_id,attempt_id);
    worksheet_marks(module_id: String) => crate::worksheets::marks::get(core,module_id);
    worksheet_mark(module_id: String, attempt_id: String, revision_id: String, leaf_part_id: String, out_of: u32, marks: Option<u32>) => crate::worksheets::marks::set(core,module_id,attempt_id,revision_id,leaf_part_id,out_of,marks);
    worksheet_attempt_delete(module_id: String, attempt_id: String) => crate::worksheets::attempts::delete(core,module_id,attempt_id);
    worksheet_attempt_create(module_id: String, title: String, question_ids: Vec<String>) => crate::worksheets::attempts::create(core,module_id,title,question_ids);
    worksheet_canvas_save(module_id: String, attempt_id: String, revision_id: String, leaf_part_id: String, canvas_id: String, source_id: String, preview_id: String, expected_source_id: Option<String>, width: f64, height: f64, as_copy: bool) => crate::worksheets::attempts::save_canvas(core,module_id,attempt_id,revision_id,leaf_part_id,canvas_id,source_id,preview_id,expected_source_id,width,height,as_copy);
    worksheet_answer_document_load(module_id: String, attempt_id: String, revision_id: String, leaf_part_id: String) => crate::worksheets::attempts::load_answer_document(core,module_id,attempt_id,revision_id,leaf_part_id);
    worksheet_answer_documents_load(module_id: String, attempt_id: String, revision_id: String, leaf_part_ids: Vec<String>) => crate::worksheets::attempts::load_answer_documents(core,module_id,attempt_id,revision_id,leaf_part_ids);
    worksheet_answer_document_save(module_id: String, attempt_id: String, revision_id: String, leaf_part_id: String, document: Vec<u8>, expected: String) => crate::worksheets::attempts::save_answer_document(core,module_id,attempt_id,revision_id,leaf_part_id,document,expected);
    worksheet_answer_save(module_id: String, attempt_id: String, revision_id: String, leaf_part_id: String, text: String) => crate::worksheets::attempts::save_answer(core,module_id,attempt_id,revision_id,leaf_part_id,text);
    load_annotations(document_id: String) => crate::pdf_annotations::load_annotations(&core.db, document_id);
    save_annotation_update(document_id: String, bytes: Vec<u8>, generation: String) => crate::pdf_annotations::save_annotation_update(&core.db, document_id, bytes, generation);
    set_module_numbering(module_id: String, enabled: bool) => crate::set_module_numbering(&core.db, module_id, enabled);
    import_module(name: String, bytes: Vec<u8>, images: Vec<ImportImage>) => crate::import_module(core.data_dir(), &core.db, name, bytes, images);
    create_module(name: String) => crate::create_module(&core.db, name);
    file_folder_items() => crate::file_folders::file_folder_items(&core.db);
    todos() => crate::todos::todos(&core.db);
    save_todo(todo: Option<crate::todos::Todo>, patch: Option<crate::todos::TodoPatch>) => crate::todos::save_todo(&core.db, todo, patch);
    save_file_folder_item(item: crate::file_folders::FileFolderItem) => crate::file_folders::save_file_folder_item(&core.db, item);
    place_folder(id: String, target: crate::file_folders::FolderPlacementTarget) => crate::file_folders::place_folder(&core.db, id, target);
    delete_file_folder_contents(folder_id: String, expected: crate::file_folders::FolderContents) => crate::file_folders::delete_file_folder_contents(core.data_dir(), &core.db, folder_id, expected);
    references(module_id: String) => crate::references::references(&core.db, module_id);
    create_references(module_id: String, group_id: Option<String>, entries: Vec<crate::references::NewReference>) => crate::references::create_references(&core.db, module_id, group_id, entries);
    update_reference(id: String, csl: serde_json::Value, citation_key: Option<String>) => crate::references::update_reference(&core.db, id, csl, citation_key);
    move_reference(id: String, group_id: Option<String>) => crate::references::move_reference(&core.db, id, group_id);
    delete_reference(id: String) => crate::references::delete_reference(core.data_dir(), &core.db, id);
    create_reference_group(module_id: String, name: String) => crate::references::create_reference_group(&core.db, module_id, name);
    rename_reference_group(id: String, name: String) => crate::references::rename_reference_group(&core.db, id, name);
    delete_reference_group(id: String) => crate::references::delete_reference_group(&core.db, id);
    delete_reference_quote(id: String) => crate::references::delete_quote(&core.db, id);
    highlight_saved_page(document_id: String, text: String) => crate::saved_pages::highlight_saved_page(core.data_dir(), &core.db, document_id, text);
    reference_from_saved_page(document_id: String, text: String) => crate::saved_pages::reference_saved_page(core.data_dir(), &core.db, document_id, text);
    sidebar_items() => crate::sidebar::sidebar_items(&core.db);
    save_sidebar_items(items: Vec<crate::sidebar::SidebarItem>) => crate::sidebar::save_sidebar_items(&core.db, items);
    modules() => crate::modules(&core.db);
    rename_module(module_id: String, name: String) => crate::rename_module(&core.db, module_id, name);
    delete_module(module_id: String) => crate::delete_module(core.data_dir(), &core.db, module_id);
    get_content(module_id: String, base64: Option<bool>) => crate::get_content(&core.db, module_id).map(|content| content_response(content, base64.unwrap_or(false)));
    add_update(module_id: String, bytes: Vec<u8>) => crate::add_update(&core.db, module_id, bytes);
    save_compaction(module_id: String, new_state: Vec<u8>, update_id: i64) => crate::save_compaction(&core.db, module_id, new_state, update_id);
    add_document(module_id: Option<String>, path: String, name: Option<String>) => crate::documents::add_document_with_name(core.data_dir(), &core.db, module_id, path, name);
    add_document_bytes(module_id: Option<String>, name: String, bytes: Vec<u8>) => crate::add_document_bytes(core.data_dir(), &core.db, module_id, name, bytes);
    save_document_content(id: String, bytes_base64: String, expected_content_id: String) => crate::save_document_content(core.data_dir(), &core.db, id, bytes_base64, expected_content_id);
    resolve_document_conflict(id: String, bytes_base64: String, expected_content_id: String) => crate::resolve_document_conflict(core.data_dir(), &core.db, id, bytes_base64, expected_content_id);
    read_document_content(id: String) => crate::read_document_content(core.data_dir(), &core.db, id);
    document_content_file(id: String) => crate::documents::document_content_file(core.data_dir(), &core.db, id);
    save_document_file(id: String, path: String, expected_content_id: String, resolve_conflict: bool) => crate::documents::save_document_file(core.data_dir(), &core.db, id, path, expected_content_id, resolve_conflict);
    publish_document(id: String, expected_content_id: Option<String>) => crate::publish_document(core.data_dir(), &core.db, id, expected_content_id);
    publish_dirty_documents() => crate::publish_dirty_documents(&core.db);
    move_document(id: String, target_id: String, after: bool) => crate::documents::move_document(&core.db, id, target_id, after);
    document_ownership_moves_enabled() => crate::documents::document_ownership_moves_enabled(&core.db);
    place_documents(ids: Vec<String>, target: crate::documents::PlacementTarget) => crate::documents::place_documents(&core.db, ids, target);
    list_documents(module_id: Option<String>) => crate::list_documents(core.data_dir(), &core.db, module_id);
    rename_document(id: String, name: String) => crate::rename_document(&core.db, id, name);
    set_document_page_count(id: String, page_count: i64) => crate::set_document_page_count(&core.db, id, page_count);
    delete_document(id: String) => crate::delete_document(core.data_dir(), &core.db, id);
    document_path(id: String) => crate::document_path(core.data_dir(), &core.db, id);
    save_file(module_id: String, bytes: Vec<u8>, mime_type: String) => crate::save_file(core.data_dir(), &core.db, module_id, bytes, mime_type);
    read_file(module_id: String, file_id: String) => crate::read_file(core.data_dir(), &core.db, module_id, file_id);
    resolve_card_image(file_id: String) => crate::resolve_card_image(core.data_dir(), &core.db, file_id);
    cleanup_files(module_id: String, file_ids: Vec<String>, expected_state: Vec<u8>, expected_update_id: i64) => crate::cleanup_files(core.data_dir(), &core.db, module_id, file_ids, expected_state, expected_update_id);
    index_note(module_id: String, body: String, math: String, version: i64, backfill: bool, note_snapshot: Option<Vec<u8>>) => crate::index_note(&core.db, module_id, body, math, version, backfill, note_snapshot);
    unindexed_modules(version: i64) => crate::unindexed_modules(&core.db, version);
    search_notes(query: String, limit: i64) => crate::search_notes(&core.db, query, limit);
    sync_cards(module_id: String, cards: Vec<CardContent>, update_id: Option<i64>, note_snapshot: Option<Vec<u8>>) => crate::cards::sync_cards_at_snapshot(&core.db, module_id, cards, update_id, note_snapshot);
    transfer_card(op: String, from: String, to: String, to_module: String) => crate::card_moves::transfer_card(&core.db, op, from, to, to_module);
    due_cards(module_id: Option<String>, now: i64, created_at_cutoff: Option<i64>, study_now: Option<i64>, selection: Option<crate::study::Selection>, retained_id: Option<String>, section: Option<Vec<String>>) =>
        if let Some(study_now) = study_now { crate::cards::review_queue(&core.db, module_id, study_now, created_at_cutoff.is_some(), selection, retained_id.as_deref(), section.as_deref()) }
        else { crate::cards::legacy_due_cards(&core.db, module_id, now, created_at_cutoff) };
    review_section_queue(module_id: String, section: Vec<String>, study_now: i64, created_at_cutoff: Option<i64>, selection: Option<crate::study::Selection>, retained_id: Option<String>) => crate::cards::review_section_queue(&core.db, &module_id, &section, study_now, created_at_cutoff.is_some(), selection, retained_id.as_deref());
    review_card_faces(card_ids: Vec<String>, now: i64) => crate::cards::review_card_faces(&core.db, &card_ids, now);
    browse_cards(query: crate::card_browser::BrowseQuery, now: Option<i64>) => crate::card_browser::browse(&core.db, query, now);
    card_history(card_id: String) => crate::cards::history(&core.db, card_id);
    list_tags(module_id: Option<String>) => crate::card_browser::list_tags(&core.db, module_id);
    set_card_state(card_ids: Vec<String>, edits: Vec<crate::card_state::Edit>) => crate::card_state::edit(&core.db, card_ids, edits);
    undo_card_state(token: crate::card_state::UndoToken, allow_partial: Option<bool>) => crate::card_state::revert(&core.db, token, allow_partial.unwrap_or(false));
    card_due_times(value: crate::study::DueDate, now: i64) => crate::study::due_times(&core.db, value, now);
    set_card_browser_state(card_ids: Vec<String>, edits: Vec<crate::card_state::Edit>, discard: Vec<String>) => crate::card_state::edit_browser(&core.db, card_ids, edits, discard);
    undo_card_browser_state(id: String) => crate::card_state::revert_browser(&core.db, id);
    copy_card_tags(copies: std::collections::BTreeMap<String, String>) => crate::card_state::copy_tags(&core.db, copies);
    study_options() => crate::study::get(&core.db);
    set_study_options(module_id: Option<String>, patch: std::collections::BTreeMap<String, serde_json::Value>, inherit: Option<Vec<String>>) => crate::study::set(&core.db, module_id, patch, inherit.unwrap_or_default());
    apply_anki_study_defaults() => crate::study::apply_anki_defaults(&core.db);
    undo_anki_study_defaults(previous: crate::study::AnkiDefaultsUndo) => crate::study::undo_anki_defaults(&core.db, previous);
    study_day(now: i64) => crate::study::current_day(&core.db, now);
    study_selection_count(module_id: Option<String>, now: i64, selection: crate::study::Selection) => crate::cards::study_selection_count(&core.db, module_id, now, selection);
    preview_extra_new_cards(module_id: Option<String>, count: u32, now: i64, created_at_cutoff: Option<i64>) =>
        crate::cards::extra_new_cards(&core.db, module_id, now, created_at_cutoff.is_some(), count, false).map(|ids| ids.len());
    extend_new_cards(module_id: Option<String>, count: u32, now: i64, for_session: Option<bool>, created_at_cutoff: Option<i64>) =>
        if for_session == Some(true) {
            crate::cards::extra_new_cards(&core.db, module_id, now, created_at_cutoff.is_some(), count, true).map(serde_json::Value::from)
        } else {
            crate::study::extend_new(&core.db, module_id, count, now).map(|()| serde_json::Value::Null)
        };
    card_schedules(module_id: String) => crate::cards::card_schedules(&core.db, module_id);
    review_modules(now: i64) => crate::cards::review_modules(&core.db, now);
    review_sections(module_id: String, now: i64, created_at_cutoff: Option<i64>) => crate::cards::review_sections(&core.db, &module_id, now, created_at_cutoff.is_some());
    home_activity() => crate::activity::history(&core.db);
    statistics(module_id: Option<String>, now: i64, day_start_hour: Option<u32>) => crate::statistics::statistics(&core.db, module_id, now, day_start_hour.unwrap_or(0));
    due_counts(now: i64, day_end: i64, created_at_cutoff: Option<i64>) => crate::cards::study_counts(&core.db, now, day_end, created_at_cutoff);
    import_card_module(name: String, bytes: Vec<u8>, cards: crate::import::CardImport) => crate::import::import_card_module(core, name, bytes, cards);
    imported_card_sources(keys: Vec<String>) => crate::import::import_sources(&core.db, keys);
    has_reviewed_cards() => crate::import::has_reviewed_cards(&core.db);
    import_card_history(histories: Vec<crate::cards::CardHistory>) => crate::cards::import_card_history(&core.db, histories);
    review_card(card_id: String, expected_reps: i64, card: ReviewedCard, log: ReviewLog, expected_schedule: Option<ReviewedCard>, expected_revision: Option<crate::card_state::ScheduleRevision>, replay_effects: Option<crate::card_state::UndoToken>) => {
        let guard = expected_schedule.map(|schedule| crate::cards::GradeGuard {
            schedule, revision: expected_revision.unwrap_or_default(), replay_effects,
        });
        let guarded = guard.is_some();
        crate::cards::grade(&core.db, card_id, expected_reps, card, log, guard).map(|receipt| guarded.then_some(receipt))
    };
    undo_review(card_id: String, expected_reps: i64, previous: ReviewedCard, previous_fsrs_model: Option<String>, review_time: i64, effects: Option<crate::card_state::UndoToken>) => {
        let guarded = effects.is_some();
        crate::cards::undo_grade(&core.db, card_id, expected_reps, previous, previous_fsrs_model, review_time, effects)
            .map(|replay| guarded.then_some(replay))
    };
    unindexed_card_modules() => crate::cards::unindexed_card_modules(&core.db);
    list_backups() => crate::backups::list_backups(core.data_dir());
    backup_now() => crate::backups::backup_now(core.data_dir(), &core.db);
    restore_backup(id: String) => crate::backups::restore_backup(core.data_dir(), &core.db, id);

    sync_status() => crate::sync::sync_status(&core.db);
    sync_enable(account: String) => crate::sync::sync_enable(&core.db, account);
    sync_enable_fenced(account: String, fence: String) => crate::sync::sync_enable_fenced(&core.db, account, fence);
    sync_ownership_preflight(generation: String) => crate::sync::sync_ownership_preflight(&core.db, generation);
    sync_prepare_ownership(fence: String, generation: String) => crate::sync::sync_prepare_ownership(&core.db, fence, generation);
    sync_ownership_ready(fence: String, head: i64, generation: String) => crate::sync::sync_ownership_ready(&core.db, fence, head, generation);
    sync_disable() => crate::sync::sync_disable(&core.db);
    sync_outbox(limit_bytes: i64, generation: String) => crate::sync::sync_outbox(&core.db, limit_bytes, generation);
    sync_ack(max_id: i64, generation: String) => crate::sync::sync_ack(&core.db, max_id, generation);
    sync_set_cursor(cursor: i64, generation: String) => crate::sync::sync_set_cursor(&core.db, cursor, generation);
    sync_apply(entries: Vec<RemoteEntry>, cursor: i64, generation: String) => crate::sync::sync_apply(core.data_dir(), &core.db, entries, cursor, generation);
    sync_snapshot(doc: String, generation: String) => crate::sync::sync_snapshot(&core.db, doc, generation);
    sync_missing_files(generation: String) => crate::sync::sync_missing_files(&core.db, generation);
    sync_pending_deletes(generation: String) => crate::sync::sync_pending_deletes(&core.db, generation);
    sync_file_gone(file_id: String, generation: String) => crate::sync::sync_file_gone(&core.db, file_id, generation);
    sync_delete_done(file_id: String, generation: String) => crate::sync::sync_delete_done(&core.db, file_id, generation);
    sync_pending_uploads(generation: String) => crate::sync::sync_pending_uploads(&core.db, generation);
    sync_upload_done(file_id: String, generation: String) => crate::sync::sync_upload_done(&core.db, file_id, generation);
    sync_store_file(file_id: String, module_id: String, file_type: String, bytes: Vec<u8>, generation: String) => crate::sync::sync_store_file(core.data_dir(), &core.db, file_id, module_id, file_type, bytes, generation);
    sync_reconcile(generation: String) => crate::sync::sync_reconcile(core.data_dir(), &core.db, generation);
}

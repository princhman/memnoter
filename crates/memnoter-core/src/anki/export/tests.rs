use super::*;
use crate::anki::{read_package, AnkiArchive, AnkiContent, CardKind};
use crate::card_state::{self, Edit, TagEdit};
use serde_json::json;

fn fixture() -> (tempfile::TempDir, Core, String) {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::open(dir.path()).unwrap();
    let image = uuid::Uuid::new_v4().to_string();
    {
        let conn = core.db.lock().unwrap();
        conn.execute_batch(
            "insert into modules(id,name) values ('m','Biology'),('other','Other');
             insert into sidebar_items values
             ('folder','{\"id\":\"folder\",\"name\":\"Science\",\"folder_id\":null,\"sort_order\":0,\"collapsed\":false,\"deleted\":false}'),
             ('m','{\"id\":\"m\",\"name\":null,\"folder_id\":\"folder\",\"sort_order\":1,\"collapsed\":false,\"deleted\":false}');"
        ).unwrap();
        conn.execute("insert into files values (?1,'m','','image/png')", [&image])
            .unwrap();
        std::fs::write(
            crate::files::assets::path(dir.path(), &image).unwrap(),
            b"test image",
        )
        .unwrap();
    }
    let text = |text: &str| json!({ "type":"text", "text":text });
    let cloze = |kind, answer| json!({ "type":kind, "children":[text(answer)] });
    let blank = json!({ "type":"blank" });
    let question = json!([{"type":"text","text":"Cells, \"why\"?","marks":["bold","italic"]},{"type":"break"}, {"type":"math","tex":"x^{2}","display":true}]);
    let answer = json!([{"type":"text","text":"能源","marks":["code"]},{"type":"image","fileId":image,"alt":"Diagram"}]);
    let occlusion = json!({"fileId":image,"targetMaskId":"a","targetMaskIds":["a","b"],"masks":[
        {"id":"a","shape":"ellipse","cx":0.5,"cy":0.5,"rx":0.2,"ry":0.1},
        {"id":"b","shape":"rectangle","x":0.2,"y":0.3,"width":0.1,"height":0.2}
    ]});
    let mut cards = vec![
        ("basic", "basic", question.clone(), answer.clone()),
        ("pair", "basic", question.clone(), answer.clone()),
        ("pair:reverse", "basic", answer, question),
        (
            "cloze:c1",
            "cloze",
            json!([
                blank,
                text(" with "),
                blank,
                text(" and "),
                cloze("hidden", "ATP")
            ]),
            json!([
                cloze("cloze", "A"),
                text(" with "),
                cloze("cloze", "B"),
                text(" and "),
                text("ATP")
            ]),
        ),
        (
            "cloze:c2",
            "cloze",
            json!([
                cloze("hidden", "A"),
                text(" with "),
                cloze("hidden", "B"),
                text(" and "),
                blank
            ]),
            json!([
                text("A"),
                text(" with "),
                text("B"),
                text(" and "),
                cloze("cloze", "ATP")
            ]),
        ),
        ("image:o:a", "occlusion", occlusion.clone(), occlusion),
    ];
    let cards: Vec<crate::cards::CardContent> = cards
        .drain(..)
        .map(|(id, kind, front, back)| {
            serde_json::from_value(
                json!({"id":id,"kind":kind,"front":front,"back":back,"section":["Cells"]}),
            )
            .unwrap()
        })
        .collect();
    crate::cards::sync_cards(&core.db, "m".into(), cards, None).unwrap();
    let reviewed = 1_790_000_000_123_i64;
    let due = reviewed + 5 * 86_400_000;
    {
        let conn = core.db.lock().unwrap();
        conn.execute(
            "update cards set state=2,schedule_status='review',due_at=?1,
            last_review_at=?2,scheduled_days=5,reps=4,lapses=1 where id='basic'",
            [due, reviewed],
        )
        .unwrap();
        conn.execute("insert into review_log(card_id,rating,review_time,duration_ms,fsrs_model,state,
            schedule_status,due_at,last_review_at,stability,stability_fast,difficulty,scheduled_days,learning_step)
            values ('basic',3,?1,2134,'fsrs-7',0,'new',?1,null,1,1,5,0,0)", [reviewed]).unwrap();
    }
    card_state::edit(
        &core.db,
        vec!["basic".into()],
        vec![
            Edit::Suspended(true),
            Edit::Flag(Some(4)),
            Edit::Tags(TagEdit::add("biology::cell cycle")),
            Edit::AnkiSource(AnkiSource {
                guid: "legacy-id".into(),
                duplicate: false,
                ord: 0,
                model: Some(crate::anki::AnkiModelIdentity {
                    id: 123,
                    kind: crate::anki::ExportModel::Basic,
                    fields: vec![Some(i64::MAX.to_string()), None],
                    templates: vec![Some(i64::MIN.to_string())],
                }),
            }),
        ],
    )
    .unwrap();
    (dir, core, image)
}

fn write(
    core: &Core,
    path: &Path,
    format: Format,
    scope: Scope,
    include_scheduling: bool,
) -> Report {
    export(
        core,
        path,
        Options {
            scope,
            format,
            include_scheduling,
        },
        &AtomicBool::new(false),
        |_| {},
    )
    .unwrap()
    .unwrap()
}

#[test]
fn package_reimports_formatted_cards_grouped_blanks_occlusion_and_history() {
    let (dir, core, image) = fixture();
    let path = dir.path().join("cards.apkg");
    let report = write(
        &core,
        &path,
        Format::Anki,
        Scope::Module { id: "m".into() },
        true,
    );
    assert_eq!(report.cards, 6);
    assert_eq!(report.missing_media, 0);
    assert_eq!(report.changed_tags, 1);
    let archive = AnkiArchive::open(&path).unwrap();
    let package = read_package(&archive).unwrap();
    assert_eq!(package.items.len(), 4);
    assert_eq!(
        package
            .decks
            .iter()
            .find(|deck| deck.card_count == 6)
            .unwrap()
            .name,
        "Science::Biology::Cells"
    );
    assert_eq!(package.media, [format!("memnoter-{image}.png")]);
    assert_eq!(
        archive.read_media(&package.media[0]).unwrap(),
        b"test image"
    );
    let basic = &package
        .items
        .iter()
        .find(|item| item.cards[0].guid == "legacy-id")
        .unwrap();
    let AnkiContent::Basic { front, back, .. } = &basic.content else {
        panic!("basic")
    };
    assert!(
        front
            .contains("<em><strong>Cells, &quot;why&quot;?</strong></em><br>\\[x^&#123;2&#125;\\]"),
        "{front}"
    );
    assert!(back.contains("<code>能源</code><img"));
    let card = &basic.cards[0];
    assert_eq!(card.kind, CardKind::Review);
    let model = card.original_model.as_ref().unwrap();
    assert_eq!(model.id, 123);
    assert_eq!(model.fields, [Some(i64::MAX.to_string()), None]);
    assert_eq!(model.templates, [Some(i64::MIN.to_string())]);
    assert_eq!(card.tags, ["biology::cell_cycle"]);
    assert!(card.suspended);
    assert_eq!(card.flag, 4);
    assert_eq!(card.interval_days, 5.0);
    assert_eq!(card.reps, 4);
    assert_eq!(card.lapses, 1);
    assert!((card.due.unwrap() - 1_790_432_000_123_i64).abs() < 86_400_000);
    assert_eq!(card.reviews[0].time, 1_790_000_000_123);
    assert_eq!(
        (card.reviews[0].rating, card.reviews[0].duration_ms),
        (3, 2134)
    );
    assert!(package.items.iter().any(|item| matches!(
        item.content,
        AnkiContent::Basic { reversed: true, .. }
    ) && item.cards.len() == 2));
    assert!(package.items.iter().any(|item| matches!(&item.content,
        AnkiContent::Cloze { text, .. } if text.contains("{{c1::A}} with {{c1::B}} and {{c2::ATP}}"))));
    assert!(package.items.iter().any(|item| matches!(&item.content,
        AnkiContent::Occlusion { masks, .. } if masks.len() == 2 && masks[1].group.as_deref() == Some(&masks[0].id))));
}

#[test]
fn chosen_siblings_keep_the_same_identity_and_ord_with_scheduling_off() {
    let (dir, core, _) = fixture();
    let all = dir.path().join("all.apkg");
    let selected = dir.path().join("selected.apkg");
    write(&core, &all, Format::Anki, Scope::All, true);
    let report = write(
        &core,
        &selected,
        Format::Anki,
        Scope::Selection {
            ids: vec![
                "cloze:c2".into(),
                "pair:reverse".into(),
                "basic".into(),
                "deleted".into(),
            ],
        },
        false,
    );
    assert_eq!(report.cards, 3);
    let read = |path: &Path| read_package(&AnkiArchive::open(path).unwrap()).unwrap();
    let original = read(&all);
    let selection = read(&selected);
    assert_eq!(
        selection
            .decks
            .iter()
            .map(|deck| deck.card_count)
            .sum::<usize>(),
        3
    );
    for item in &selection.items {
        let card = &item.cards[0];
        assert_eq!(item.cards.len(), 1);
        assert!(original
            .items
            .iter()
            .flat_map(|item| &item.cards)
            .any(|other| other.guid == card.guid && other.ord == card.ord));
        assert_eq!(card.kind, CardKind::New);
        assert_eq!(card.reps, 0);
        assert!(card.reviews.is_empty());
    }
}

#[test]
fn intentional_second_import_cannot_claim_the_original_export_guid() {
    let (dir, core, _) = fixture();
    let copied = crate::import::import_card_module(
        &core,
        "Practice copy".into(),
        vec![0, 0],
        serde_json::from_value(json!({
            "cards": [{"id":"aaa-copy","kind":"basic","front":[{"type":"text","text":"Copy"}],"back":[]}],
            "metadata": [{"cardId":"aaa-copy","suspended":false,"flag":0,"tags":[],
                "ankiSource":{"guid":"legacy-id","ord":0}}],
            "sourceKeys": [r#"["anki","legacy-id",0]"#],
            "skipExisting": false
        })).unwrap(),
    ).unwrap();
    let path = dir.path().join("copies.apkg");
    write(&core, &path, Format::Anki, Scope::All, false);
    let package = read_package(&AnkiArchive::open(&path).unwrap()).unwrap();
    let original = package
        .items
        .iter()
        .find(|item| item.cards[0].guid == "legacy-id")
        .unwrap();
    assert!(
        matches!(&original.content, AnkiContent::Basic { front, .. } if front.contains("Cells"))
    );
    write(
        &core,
        &path,
        Format::Anki,
        Scope::Module { id: copied },
        false,
    );
    let package = read_package(&AnkiArchive::open(&path).unwrap()).unwrap();
    assert_ne!(package.items[0].cards[0].guid, "legacy-id");

    crate::card_moves::transfer_card(
        &core.db,
        uuid::Uuid::new_v4().to_string(),
        "basic".into(),
        "moved".into(),
        "other".into(),
    )
    .unwrap();
    let moved = serde_json::from_value(json!({
        "id":"moved","kind":"basic","front":[{"type":"text","text":"Moved"}],"back":[]
    }))
    .unwrap();
    crate::cards::sync_cards(&core.db, "m".into(), vec![], None).unwrap();
    crate::cards::sync_cards(&core.db, "other".into(), vec![moved], None).unwrap();
    write(&core, &path, Format::Anki, Scope::All, false);
    let package = read_package(&AnkiArchive::open(&path).unwrap()).unwrap();
    let original = package
        .items
        .iter()
        .find(|item| item.cards[0].guid == "legacy-id")
        .unwrap();
    assert!(matches!(&original.content, AnkiContent::Basic { front, .. } if front == "Moved"));
}

#[test]
fn scheduled_export_discloses_due_dates_that_new_cards_cannot_keep() {
    let (dir, core, _) = fixture();
    let set_at = Utc::now().timestamp_millis();
    card_state::edit(
        &core.db,
        vec!["pair".into(), "basic".into()],
        vec![Edit::DueOverride(Some(crate::card_state::DueOverride {
            due: set_at + 7 * 86_400_000,
            set_at,
        }))],
    )
    .unwrap();
    let path = dir.path().join("scheduled.apkg");
    for (format, scheduling, expected) in [
        (Format::Anki, true, 1),
        (Format::Anki, false, 0),
        (Format::Csv, true, 0),
    ] {
        let report = write(&core, &path, format, Scope::All, scheduling);
        assert_eq!(
            serde_json::to_value(report).unwrap()["newCardsWithDroppedDueDates"],
            expected
        );
    }
}

#[test]
fn csv_escapes_formula_starters_without_changing_plain_signed_numbers() {
    let (dir, core, _) = fixture();
    let cases = [
        ("=1+1", "'=1+1"),
        ("+SUM(A1)", "'+SUM(A1)"),
        ("-5", "-5"),
        ("-5+1", "'-5+1"),
        ("@SUM(A1)", "'@SUM(A1)"),
        ("  =1+1", "'  =1+1"),
        ("\t=3", "'\t=3"),
        ("\r=4", "\"'\r=4\""),
        ("'=5", "'=5"),
    ];
    let cards = cases
        .iter()
        .enumerate()
        .map(|(i, (front, _))| {
            serde_json::from_value(json!({"id":format!("csv-{i}"),"kind":"basic",
            "front":[{"type":"text","text":front}], "back":[{"type":"text","text":"Answer"}]}))
            .unwrap()
        })
        .collect();
    crate::cards::sync_cards(&core.db, "other".into(), cards, None).unwrap();
    let path = dir.path().join("formulas.csv");
    write(
        &core,
        &path,
        Format::Csv,
        Scope::Module { id: "other".into() },
        false,
    );
    let csv = std::fs::read_to_string(path).unwrap();
    for (_, expected) in cases {
        assert!(
            csv.contains(&format!("\r\n{expected},Answer,")),
            "{expected:?}: {csv:?}"
        );
    }
}

#[test]
fn csv_quotes_text_and_cancellation_preserves_an_existing_file() {
    let (dir, core, _) = fixture();
    let path = dir.path().join("cards.csv");
    let report = write(
        &core,
        &path,
        Format::Csv,
        Scope::Selection {
            ids: vec!["basic".into()],
        },
        false,
    );
    assert_eq!(report.cards, 1);
    let csv = std::fs::read_to_string(&path).unwrap();
    assert!(csv.starts_with("question,answer,module,section,tags,state,due,interval,memnoter escaped fields v1\r\n\"Cells, \"\"why\"\"?\nx^{2}\",能源[Image: Diagram],Biology,Cells,biology::cell cycle,suspended,"));
    assert!(csv.ends_with(",5,0\r\n"));
    let cancel = AtomicBool::new(false);
    let result = export(
        &core,
        &path,
        Options {
            scope: Scope::All,
            format: Format::Anki,
            include_scheduling: true,
        },
        &cancel,
        |progress| {
            if progress.phase == "media" {
                cancel.store(true, Ordering::Relaxed);
            }
        },
    )
    .unwrap();
    assert!(result.is_none());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), csv);
}

// Sibling clozes with their own context cannot share one Anki note's text.
#[test]
fn siblings_with_different_context_export_as_their_own_basic_cards() {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::open(dir.path()).unwrap();
    core.db
        .lock()
        .unwrap()
        .execute("insert into modules(id,name) values ('m','Biology')", [])
        .unwrap();
    let text = |text: &str| json!({ "type":"text", "text":text });
    let block = |children: serde_json::Value| json!({ "type":"block", "children":children });
    let card = |id: &str, target: usize, context: &str| {
        let answers = ["Paris", "France"];
        let face = |reveal: bool| {
            let cloze = |index: usize| match (index == target, reveal) {
                (true, false) => json!({ "type":"blank" }),
                (true, true) => json!({ "type":"cloze", "children":[text(answers[index])] }),
                (false, false) => json!({ "type":"hidden", "children":[text(answers[index])] }),
                (false, true) => text(answers[index]),
            };
            json!([
                block(json!([cloze(0), text(" is in "), cloze(1)])),
                block(json!([text(context)])),
            ])
        };
        serde_json::from_value::<crate::cards::CardContent>(
            json!({"id":id,"kind":"cloze","front":face(false),"back":face(true),"section":[]}),
        )
        .unwrap()
    };
    let cards = vec![
        card("cloze:c1", 0, "City fact"),
        card("cloze:c2", 1, "Country fact"),
    ];
    crate::cards::sync_cards(&core.db, "m".into(), cards, None).unwrap();
    let output = dir.path().join("out.apkg");
    let report = write(
        &core,
        &output,
        Format::Anki,
        Scope::Module { id: "m".into() },
        false,
    );
    assert_eq!(report.simplified_cards, 2);
    let archive = AnkiArchive::open(&output).unwrap();
    let fronts: Vec<String> = read_package(&archive)
        .unwrap()
        .items
        .iter()
        .map(|item| match &item.content {
            AnkiContent::Basic { front, .. } => front.clone(),
            AnkiContent::Cloze { text, .. } => text.clone(),
            _ => panic!("unexpected note"),
        })
        .collect();
    assert_eq!(fronts.len(), 2);
    assert!(fronts
        .iter()
        .any(|note| note.contains("City fact") && !note.contains("Country fact")));
    assert!(fronts
        .iter()
        .any(|note| note.contains("Country fact") && !note.contains("City fact")));
}

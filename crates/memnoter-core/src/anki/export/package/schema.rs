use super::{AnkiModelIdentity, Model};
use serde_json::{json, Value};

pub(super) const TABLES: &str = "
    pragma journal_mode=delete;
    pragma synchronous=off;
    begin;
    create table col (
      id integer primary key, crt integer not null, mod integer not null,
      scm integer not null, ver integer not null, dty integer not null,
      usn integer not null, ls integer not null, conf text not null, models text not null,
      decks text not null, dconf text not null, tags text not null
    );
    create table notes (
      id integer primary key, guid text not null, mid integer not null, mod integer not null,
      usn integer not null, tags text not null, flds text not null, sfld integer not null,
      csum integer not null, flags integer not null, data text not null
    );
    create table cards (
      id integer primary key, nid integer not null, did integer not null, ord integer not null,
      mod integer not null, usn integer not null, type integer not null, queue integer not null,
      due integer not null, ivl integer not null, factor integer not null, reps integer not null,
      lapses integer not null, left integer not null, odue integer not null, odid integer not null,
      flags integer not null, data text not null
    );
    create table revlog (
      id integer primary key, cid integer not null, usn integer not null, ease integer not null,
      ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null,
      type integer not null
    );
    create table graves (usn integer not null, oid integer not null, type integer not null);
    create index ix_notes_usn on notes(usn);
    create index ix_notes_csum on notes(csum);
    create index ix_cards_usn on cards(usn);
    create index ix_cards_nid on cards(nid);
    create index ix_cards_sched on cards(did,queue,due);
    create index ix_revlog_usn on revlog(usn);
    create index ix_revlog_cid on revlog(cid);";

pub(super) const PRESET: &str = r#"{
    "1":{"id":1,"name":"Default","mod":0,"usn":0,"maxTaken":60,"autoplay":true,"timer":0,"replayq":true,
      "new":{"bury":false,"delays":[1,10],"initialFactor":2500,"ints":[1,4,0],"order":1,"perDay":20},
      "rev":{"bury":false,"ease4":1.3,"ivlFct":1,"maxIvl":36500,"perDay":200,"hardFactor":1.2},
      "lapse":{"delays":[10],"leechAction":1,"leechFails":8,"minInt":1,"mult":0},"dyn":false}}"#;

pub(super) fn deck(id: i64, name: &str) -> Value {
    json!({
        "id":id, "name":name, "mod":0, "usn":0, "dyn":0, "conf":1,
        "desc":"", "lrnToday":[0,0], "revToday":[0,0], "newToday":[0,0], "timeToday":[0,0],
        "collapsed":true, "browserCollapsed":true, "extendNew":0, "extendRev":0
    })
}

pub(super) fn model_id(model: Model) -> i64 {
    1_760_000_000_000 + model as i64
}

const CARD_CSS: &str =
    ".card{font-family:Arial,sans-serif;font-size:20px;text-align:center} img{max-width:100%}";
const IO_CSS: &str = "#image-occlusion-canvas{--inactive-shape-color:#ffeba2;--active-shape-color:#ff8e8e;    --inactive-shape-border:1px #212121;--active-shape-border:1px #212121;    --highlight-shape-color:transparent;--highlight-shape-border:1px #ff8e8e}";
const IO_IMAGE: &str = r#"{{Header}}
<div hidden>{{cloze:Occlusion}}</div>
<div id="image-occlusion-container">{{Image}}<canvas id="image-occlusion-canvas"></canvas></div>
<p id="io-message" hidden>Image Occlusion requires Anki 23.10 or later.</p>
<script>
if (typeof anki !== "undefined" && anki.imageOcclusion) {
    anki.imageOcclusion.setup();
} else {
    document.getElementById("io-message").hidden = false;
}
</script>"#;

pub(super) fn model(id: i64, model: Model) -> Value {
    let mut templates = Vec::new();
    let mut add = |name, question, answer: String, id| {
        templates.push(
            json!({"name":name,"ord":templates.len(),"qfmt":question,"afmt":answer,
            "bqfmt":"","bafmt":"","did":null,"bfont":"","bsize":0,"id":id}),
        );
    };
    let (name, fields, req, css) = match model {
        Model::Basic => {
            add(
                "Card 1",
                "{{Front}}",
                "{{FrontSide}}<hr id=answer>{{Back}}".into(),
                4120741365528961843_i64,
            );
            (
                "Basic",
                vec![
                    ("Front", 8411196164735399510_i64),
                    ("Back", 6642245706545582255),
                ],
                json!([[0, "any", [0]]]),
                CARD_CSS.into(),
            )
        }
        Model::Reversed => {
            add(
                "Card 1",
                "{{Front}}",
                "{{FrontSide}}<hr id=answer>{{Back}}".into(),
                3897501701402238343_i64,
            );
            add(
                "Card 2",
                "{{Back}}",
                "{{FrontSide}}<hr id=answer>{{Front}}".into(),
                -7421298431591891612_i64,
            );
            (
                "Basic (and reversed card)",
                vec![
                    ("Front", -469311745736926804),
                    ("Back", -785715276708884006),
                ],
                json!([[0, "any", [0]], [1, "any", [1]]]),
                CARD_CSS.into(),
            )
        }
        Model::Cloze => {
            add(
                "Cloze",
                "{{cloze:Text}}",
                "{{cloze:Text}}<br>{{Back Extra}}".into(),
                29952125012892552_i64,
            );
            ("Cloze", vec![("Text", 606703153224038124), ("Back Extra", 6059700208487943767)],
                json!([[0,"any",[0]]]), format!("{CARD_CSS} .cloze{{font-weight:bold;color:#1672bc}} .nightMode .cloze{{color:#8ec7fa}}"))
        }
        Model::Occlusion => {
            add("Image Occlusion", IO_IMAGE,
                format!("{IO_IMAGE}<p><button id=\"toggle\">Toggle masks</button></p>{{{{Back Extra}}}}"), 5638852947073153537);
            (
                "Image Occlusion",
                vec![
                    ("Occlusion", 2942263846974905797),
                    ("Image", 1942359617066654981),
                    ("Header", 1752210107958047219),
                    ("Back Extra", -70061492088407520),
                    ("Comments", -9138094596728277632),
                ],
                json!([[0, "any", [0, 1, 2]]]),
                format!("{CARD_CSS} {IO_CSS}"),
            )
        }
    };
    let fields: Vec<_> = fields
        .into_iter()
        .enumerate()
        .map(|(ord, (name, id))| {
            let tag = match model {
                Model::Cloze | Model::Occlusion => Some(ord),
                _ => None,
            };
            json!({"name":name,"ord":ord,"font":"Arial","size":20,"sticky":false,"rtl":false,
            "id":id,"tag":tag,"preventDeletion":matches!(model, Model::Cloze) && ord==0
                || matches!(model, Model::Occlusion) && ord<4})
        })
        .collect();
    json!({
        "id":id, "name":name, "type":i64::from(matches!(model, Model::Cloze | Model::Occlusion)),
        "mod":0, "usn":0, "sortf":0, "did":null, "tmpls":templates, "flds":fields,
        "css":css, "latexPre":"", "latexPost":"", "latexsvg":false, "req":req, "originalStockKind":model as i64
    })
}

pub(super) fn restore_ids(definition: &mut Value, source: AnkiModelIdentity) {
    for (key, ids) in [("flds", source.fields), ("tmpls", source.templates)] {
        if let Some(entries) = definition[key].as_array_mut() {
            for (entry, id) in entries.iter_mut().zip(ids) {
                entry["id"] = json!(id.and_then(|id| id.parse::<i64>().ok()));
            }
        }
    }
}

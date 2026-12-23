//! Two devices edit one checklist. Each step merges by its own identity.
use super::*;

const PACK: &str = "00000000-0000-4000-8000-00000000000a";
const BOOK: &str = "00000000-0000-4000-8000-00000000000b";
const LEAVE: &str = "00000000-0000-4000-8000-00000000000c";
const NEW: &str = "00000000-0000-4000-8000-00000000000d";

fn row(id: &str, title: &str, done: bool, order: i64, revision: i64) -> Value {
    json!({"id":id,"title":title,"done":done,"order":order,"revision":revision})
}

fn trip(revision: i64, steps: Value) -> Value {
    let mut trip = item("Trip", "", revision);
    trip["checklist"] = steps;
    trip
}

fn original() -> Value {
    trip(
        40,
        json!([
            row(PACK, "Pack", false, 1024, 40),
            row(BOOK, "Book", false, 2048, 40),
            row(LEAVE, "Leave", false, 3072, 40)
        ]),
    )
}

fn without(id: &str, revision: i64) -> Value {
    let mut trip = original();
    trip["revision"] = json!(revision);
    trip["checklist"]
        .as_array_mut()
        .unwrap()
        .retain(|s| s["id"] != id);
    trip
}

fn pull(s: &mut Value, seq: i64, item: Value) {
    let after = s["after"].as_i64();
    call(s, "pull", feed(after, seq, json!([item]))).unwrap();
}

fn revision(s: &Value, id: &str) -> Value {
    s["working"]["items"][0]["checklist"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .unwrap()["revision"]
        .clone()
}

/// Edit one existing step the way the browser does, from the working view.
fn change(s: &mut Value, name: &str, id: &str, extra: Value) -> Value {
    let mut args = json!({"id":id,"expected_revision":revision(s, id)});
    args.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    edit(s, name, args)
}

fn shown(s: &mut Value) -> Vec<(String, bool)> {
    get(s, "snapshot")["items"][0]["checklist"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["title"].as_str().unwrap().to_owned(),
                s["done"].as_bool().unwrap(),
            )
        })
        .collect()
}

fn titles(s: &mut Value) -> String {
    shown(s)
        .into_iter()
        .map(|(title, done)| if done { format!("{title}*") } else { title })
        .collect::<Vec<_>>()
        .join(" ")
}

fn sent(s: &mut Value) -> Vec<(String, Value)> {
    attempt(s)["body"]["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["name"].as_str().unwrap().to_owned(),
                s["arguments"].clone(),
            )
        })
        .collect()
}

fn conflicts(s: &mut Value) -> usize {
    get(s, "status")["conflicts"].as_array().unwrap().len()
}

fn resolve(s: &mut Value, choice: &str) {
    let status = get(s, "status");
    call(
        s,
        "resolve",
        json!({"id":status["conflicts"][0]["id"],"review_seq":status["generation"],
            "choice":choice,"list_id":LIST}),
    )
    .unwrap();
}

#[test]
fn different_steps_and_different_fields_of_one_step_merge() {
    let mut s = paired(json!([original()]));
    change(&mut s, "complete_step", PACK, json!({}));
    change(&mut s, "rename_step", BOOK, json!({"title":"Book train"}));
    let mut desktop = trip(
        42,
        json!([
            row(PACK, "Pack bags", false, 1024, 41),
            row(BOOK, "Book", true, 2048, 42),
            row(LEAVE, "Leave", false, 3072, 40)
        ]),
    );
    desktop["notes"] = json!("From desktop");
    desktop["done"] = json!(true);
    pull(&mut s, 42, desktop);
    assert_eq!(conflicts(&mut s), 0);
    assert_eq!(titles(&mut s), "Pack bags* Book train* Leave");
    let snapshot = get(&mut s, "snapshot");
    assert_eq!(snapshot["items"][0]["notes"], "From desktop");
    assert_eq!(snapshot["items"][0]["done"], true);
    assert_eq!(
        sent(&mut s),
        [(
            "complete_step".into(),
            json!({"id":PACK,"expected_revision":41})
        )]
    );
}

#[test]
fn the_same_change_on_both_devices_needs_no_second_write() {
    let mut s = paired(json!([original()]));
    change(&mut s, "complete_step", PACK, json!({}));
    change(&mut s, "delete_step", BOOK, json!({}));
    let mut desktop = without(BOOK, 41);
    desktop["checklist"][0] = row(PACK, "Pack", true, 1024, 41);
    pull(&mut s, 41, desktop);
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(titles(&mut s), "Pack* Leave");
}

#[test]
fn both_versions_of_one_steps_text_are_reviewed() {
    for (choice, expected) in [("phone", "Pack light"), ("server", "Pack all")] {
        let mut s = paired(json!([original()]));
        change(&mut s, "rename_step", PACK, json!({"title":"Pack light"}));
        change(&mut s, "complete_step", BOOK, json!({}));
        let mut desktop = original();
        desktop["revision"] = json!(41);
        desktop["checklist"][0] = row(PACK, "Pack all", false, 1024, 41);
        pull(&mut s, 41, desktop);
        let status = get(&mut s, "status");
        assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
        assert_eq!(status["blocked"], 0, "another step can sync meanwhile");
        assert_eq!(
            status["conflicts"][0]["fields"],
            json!([format!("{TASK}/step/{PACK}/title")])
        );
        assert_eq!(titles(&mut s), "Pack all Book* Leave");
        resolve(&mut s, choice);
        assert_eq!(titles(&mut s), format!("{expected} Book* Leave"));
        assert_eq!(conflicts(&mut s), 0);
    }
}

#[test]
fn new_steps_from_both_devices_are_kept_beside_a_surviving_neighbor() {
    let mut s = paired(json!([original()]));
    let save = batch(json!([
        step(
            "create_step",
            json!({"task_id":TASK,"id":NEW,"title":"Tickets","after":BOOK})
        ),
        step(
            "create_step",
            json!({"task_id":TASK,"id":OTHER,"title":"Print","after":NEW})
        )
    ]));
    call(&mut s, "edit", save).unwrap();
    change(&mut s, "reorder_step", LEAVE, json!({"before":BOOK}));
    assert_eq!(titles(&mut s), "Pack Leave Book Tickets Print");

    let mut desktop = without(BOOK, 42);
    desktop["checklist"].as_array_mut().unwrap().push(row(
        "00000000-0000-4000-8000-00000000000e",
        "Water plants",
        false,
        4096,
        42,
    ));
    pull(&mut s, 42, desktop);
    assert_eq!(conflicts(&mut s), 0);
    assert_eq!(titles(&mut s), "Pack Leave Tickets Print Water plants");
    let steps = sent(&mut s);
    assert_eq!(steps[0].1["after"], PACK);
    assert_eq!(steps[1].1["after"], NEW);
}

#[test]
fn a_move_that_respaces_its_siblings_still_reaches_the_server() {
    let mut s = paired(json!([trip(
        40,
        json!([
            row(PACK, "Pack", false, 2048, 40),
            row(BOOK, "Book", false, 4096, 40),
            row(LEAVE, "Leave", false, 4097, 40)
        ])
    )]));
    change(&mut s, "reorder_step", PACK, json!({"after":BOOK}));
    assert_eq!(titles(&mut s), "Book Pack Leave");
    let mut desktop = s["base"]["items"][0].clone();
    desktop["revision"] = json!(41);
    desktop["notes"] = json!("From desktop");
    pull(&mut s, 41, desktop);
    assert_eq!(titles(&mut s), "Book Pack Leave");
    assert_eq!(
        sent(&mut s),
        [(
            "reorder_step".into(),
            json!({"id":PACK,"expected_revision":40,"after":BOOK})
        )]
    );
}

#[test]
fn a_batch_skips_a_step_another_device_already_removed() {
    let mut s = paired(json!([original()]));
    let save = batch(json!([
        step("delete_step", json!({"id":PACK,"expected_revision":40})),
        step("complete_step", json!({"id":BOOK,"expected_revision":40}))
    ]));
    call(&mut s, "edit", save).unwrap();
    pull(&mut s, 41, without(PACK, 41));
    assert_eq!(
        sent(&mut s),
        [(
            "complete_step".into(),
            json!({"id":BOOK,"expected_revision":40})
        )]
    );
    assert_eq!(titles(&mut s), "Book* Leave");
}

#[test]
fn keeping_the_phone_version_restores_a_step_removed_elsewhere() {
    for (choice, expected) in [
        ("phone", "Pack Book flights Leave"),
        ("server", "Pack Leave"),
    ] {
        let mut s = paired(json!([original()]));
        let save = batch(json!([
            step(
                "rename_step",
                json!({"id":BOOK,"expected_revision":40,"title":"Book flights"})
            ),
            step("complete_step", json!({"id":BOOK,"expected_revision":40}))
        ]));
        call(&mut s, "edit", save).unwrap();
        // A later edit to the same step waits behind the first.
        change(&mut s, "reopen_step", BOOK, json!({}));
        pull(&mut s, 41, without(BOOK, 41));
        assert_eq!(conflicts(&mut s), 1);
        assert_eq!(get(&mut s, "status")["blocked"], 1);
        assert_eq!(titles(&mut s), "Pack Leave");
        resolve(&mut s, choice);
        assert_eq!(titles(&mut s), expected);
        if choice == "phone" {
            let steps = sent(&mut s);
            let id = steps[0].1["id"].clone();
            assert_ne!(id, BOOK, "the server retires the removed identity");
            assert_eq!(
                steps,
                [
                    (
                        "create_step".into(),
                        json!({"id":id,"task_id":TASK,"title":"Book flights","after":PACK})
                    ),
                    (
                        "complete_step".into(),
                        json!({"id":id,"expected_revision":0})
                    )
                ]
            );
            assert_eq!(
                s["queue"][1]["body"]["steps"][0]["arguments"]["id"], id,
                "the later edit follows the restored step"
            );
        } else {
            // The waiting edit then needs its own decision.
            assert_eq!(conflicts(&mut s), 1);
            resolve(&mut s, "server");
            assert_eq!(get(&mut s, "status")["pending"], 0);
        }
    }
}

#[test]
fn removing_a_step_changed_elsewhere_asks_before_it_deletes_the_edit() {
    for detached in [false, true] {
        for (choice, expected) in [
            ("phone", "Pack Leave"),
            ("server", "Pack Book flights* Leave"),
        ] {
            let mut s = paired(json!([original()]));
            change(&mut s, "delete_step", BOOK, json!({}));
            let mut desktop = original();
            desktop["revision"] = json!(41);
            desktop["checklist"][1] = row(BOOK, "Book flights", true, 2048, 41);
            pull(&mut s, 41, desktop);
            assert_eq!(titles(&mut s), "Pack Book flights* Leave");
            if detached {
                call(&mut s, "detach", json!({})).unwrap();
            }
            assert_eq!(conflicts(&mut s), 1);
            resolve(&mut s, choice);
            assert_eq!(titles(&mut s), expected);
            assert_eq!(conflicts(&mut s), 0);
            if choice == "phone" && !detached {
                assert_eq!(
                    sent(&mut s),
                    [(
                        "delete_step".into(),
                        json!({"id":BOOK,"expected_revision":41})
                    )]
                );
            } else {
                assert_eq!(get(&mut s, "status")["pending"], 0);
            }
        }
    }
}

#[test]
fn separate_edits_to_a_removed_step_restore_it_once() {
    // Each save changes something else about the step, so neither depends on
    // the other until the step is gone.
    let edits = |s: &mut Value| {
        change(s, "rename_step", BOOK, json!({"title":"Book flights"}));
        change(s, "complete_step", BOOK, json!({}));
        change(s, "reorder_step", BOOK, json!({"after":LEAVE}));
    };
    for (choices, expected) in [
        (&["phone"][..], "Pack Leave Book flights*"),
        (&["server", "phone"], "Pack Leave Book flights*"),
        (&["server", "server", "phone"], "Pack Leave Book flights*"),
        (&["server", "server", "server"], "Pack Leave"),
    ] {
        let mut s = paired(json!([original()]));
        edits(&mut s);
        pull(&mut s, 41, without(BOOK, 41));
        assert_eq!(titles(&mut s), "Pack Leave");
        for (n, choice) in choices.iter().enumerate() {
            assert_eq!(conflicts(&mut s), 1, "one decision at a time");
            assert_eq!(get(&mut s, "status")["blocked"], 2 - n);
            resolve(&mut s, choice);
        }
        assert_eq!(conflicts(&mut s), 0, "{choices:?}");
        assert_eq!(get(&mut s, "status")["blocked"], 0);
        assert_eq!(titles(&mut s), expected, "{choices:?}");
    }

    // A detached copy has no blocked edits. It offers each as a decision.
    for order in [[0, 0, 0], [2, 1, 0], [1, 0, 0], [1, 1, 0]] {
        let mut s = paired(json!([original()]));
        edits(&mut s);
        pull(&mut s, 41, without(BOOK, 41));
        call(&mut s, "detach", json!({})).unwrap();
        for index in order {
            let status = get(&mut s, "status");
            call(
                &mut s,
                "resolve",
                json!({"id":status["conflicts"][index]["id"],"choice":"phone",
                    "review_seq":status["generation"]}),
            )
            .unwrap();
        }
        assert_eq!(conflicts(&mut s), 0);
        assert_eq!(titles(&mut s), "Pack Leave Book flights*", "{order:?}");
    }
}

#[test]
fn removing_a_step_replaces_an_earlier_question_about_its_position() {
    let mut s = paired(json!([original()]));
    change(&mut s, "rename_step", BOOK, json!({"title":"Book flights"}));
    change(&mut s, "reorder_step", BOOK, json!({"before":PACK}));
    let mut desktop = original();
    desktop["revision"] = json!(41);
    desktop["checklist"][1] = row(BOOK, "Book", false, 4096, 41);
    pull(&mut s, 41, desktop);
    let position = get(&mut s, "status")["conflicts"][0].clone();
    assert_eq!(
        position["fields"],
        json!([format!("{TASK}/step/{BOOK}/order")])
    );
    pull(&mut s, 42, without(BOOK, 42));
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
    assert_ne!(status["conflicts"][0]["id"], position["id"]);
    assert_eq!(status["blocked"], 1);
    resolve(&mut s, "phone");
    assert_eq!(titles(&mut s), "Book flights Pack Leave");
    assert_eq!(conflicts(&mut s), 0);
}

#[test]
fn saved_moves_keep_their_result_around_a_step_removed_elsewhere() {
    let ids = [PACK, BOOK, LEAVE, NEW];
    let steps: Vec<_> = (1..)
        .zip(ids.iter().zip(["A", "B", "C", "D"]))
        .map(|(n, (id, title))| row(id, title, false, n * 1024, 40))
        .collect();
    let start = paired(json!([trip(40, json!(steps))]));
    let desktop = trip(41, json!([steps[0], steps[2], steps[3]]));
    let mut moves = Vec::new();
    for id in ids {
        for other in ids.iter().filter(|other| **other != id) {
            for edge in ["before", "after"] {
                let mut args = json!({"id":id,"expected_revision":40});
                args[edge] = json!(other);
                moves.push(step("reorder_step", args));
            }
        }
    }
    let rename = step(
        "rename_step",
        json!({"id":BOOK,"expected_revision":40,"title":"b"}),
    );
    let run = |commands: Value| {
        let mut s = start.clone();
        call(&mut s, "edit", batch(commands)).unwrap();
        let saved = titles(&mut s);
        pull(&mut s, 41, desktop.clone());
        let review = conflicts(&mut s) > 0;
        if review {
            resolve(&mut s, "phone");
        }
        assert_eq!(conflicts(&mut s), 0);
        (saved, review, titles(&mut s))
    };
    // Rename B, then move D before it, in one save.
    let reported = run(json!([
        rename,
        step(
            "reorder_step",
            json!({"id":NEW,"expected_revision":40,"before":BOOK})
        )
    ]));
    assert_eq!(reported, ("A D b C".into(), true, "A D b C".into()));

    let (mut kept, mut passed) = (0, 0);
    for first in &moves {
        for second in &moves {
            // Moving one step twice only keeps its second place.
            let targets = [first, second].map(|m| m["arguments"]["id"].clone());
            if targets[0] == targets[1] {
                continue;
            }
            let (saved, review, shown) = run(json!([first, second]));
            if review {
                assert!(targets.contains(&json!(BOOK)), "{first} {second}");
                assert_eq!(shown, saved, "{first} {second}");
                kept += 1;
                continue;
            }
            assert_eq!(shown, saved.replace("B ", "").replace(" B", ""));
            passed += 1;
            let (saved, review, shown) = run(json!([rename, first, second]));
            assert!(review);
            assert_eq!(shown, saved, "{first} {second}");
        }
    }
    assert!(kept > 100 && passed > 100, "{kept} {passed}");
}

/// The server's copy of the checklist, for saves that arrive one at a time.
struct Server(Data, i64);

impl Server {
    fn new(item: &Value) -> Self {
        let mut data = json!(Data::default());
        data["items"] = json!([item]);
        data["lists"] = json!([{"id":LIST,"name":"Inbox","revision":1,"order":0}]);
        data["settings"] = json!({"zone":"UTC"});
        Self(serde_json::from_value(data).unwrap(), 41)
    }

    /// Deliver every save that is not waiting for a decision.
    fn receive(&mut self, s: &mut Value) {
        while get(s, "attempt").is_string() {
            let msg = attempt(s);
            let now = DateTime::from_timestamp_millis(NOW).unwrap();
            let body = msg["body"].clone();
            let device = DEVICE.parse().unwrap();
            self.1 += 1;
            self.0 = rules::apply(&self.0, device, self.1, now, "batch", body).unwrap();
            ack(s, &msg, self.1, true);
            let item = json!(self.0.items[0]);
            pull(s, self.1, item);
        }
    }

    fn titles(&self) -> String {
        let steps = self.0.items[0].checklist.iter();
        steps
            .map(|s| s.title.as_str())
            .collect::<Vec<_>>()
            .join(" ")
    }
}

type Placement = (&'static str, Value);

fn place(id: &'static str, edge: &str, other: &str) -> Placement {
    let mut args = json!({});
    args[edge] = json!(other);
    (id, args)
}

/// A phone that renamed B in A B C D, and the same task without B.
fn renamed() -> (Value, Value) {
    let steps: Vec<_> = (1..)
        .zip([PACK, BOOK, LEAVE, NEW].iter().zip(["A", "B", "C", "D"]))
        .map(|(n, (id, title))| row(id, title, false, n * 1024, 40))
        .collect();
    let desktop = trip(41, json!([steps[0], steps[2], steps[3]]));
    let mut phone = paired(json!([trip(40, json!(steps))]));
    change(&mut phone, "rename_step", BOOK, json!({"title":"b"}));
    (phone, desktop)
}

fn arrange(s: &mut Value, (id, args): &Placement) {
    if *id == OTHER {
        let mut args = args.clone();
        args["task_id"] = json!(TASK);
        args["id"] = json!(OTHER);
        args["title"] = json!("N");
        edit(s, "create_step", args);
    } else {
        change(s, "reorder_step", id, args.clone());
    }
}

/// Save each placement separately. Deliver whatever can go before anyone
/// decides, then make every decision. Returns the order the phone showed, how
/// many saves waited and the final order.
fn deliver(start: &(Value, Value), edits: &[&Placement], choice: &str) -> (String, i64, String) {
    let (mut s, desktop) = start.clone();
    for e in edits {
        arrange(&mut s, e);
    }
    let saved = titles(&mut s);
    let mut server = Server::new(&desktop);
    pull(&mut s, 41, desktop);
    assert_eq!(conflicts(&mut s), 1);
    server.receive(&mut s);
    let waited = get(&mut s, "status")["blocked"].as_i64().unwrap();
    while conflicts(&mut s) > 0 {
        resolve(&mut s, choice);
        server.receive(&mut s);
    }
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(titles(&mut s), server.titles());
    (saved, waited, server.titles())
}

#[test]
fn a_move_past_a_removed_step_waits_for_its_decision() {
    let start = renamed();
    // The browser names the step above, never the removed one below.
    for edit in [place(NEW, "after", PACK), place(NEW, "before", BOOK)] {
        assert_eq!(
            deliver(&start, &[&edit], "phone"),
            ("A D b C".into(), 1, "A D b C".into())
        );
        assert_eq!(deliver(&start, &[&edit], "server").2, "A D C");
    }
    // Additions and moves that leave its place alone sync meanwhile.
    for (edit, expected) in [
        ((OTHER, json!({})), "A b C D N"),
        (place(OTHER, "after", BOOK), "A b N C D"),
        (place(NEW, "after", BOOK), "A b D C"),
    ] {
        assert_eq!(
            deliver(&start, &[&edit], "phone"),
            (expected.into(), 0, expected.into())
        );
    }
    for id in [PACK, BOOK, LEAVE, NEW, OTHER] {
        for other in [PACK, BOOK, LEAVE, NEW]
            .iter()
            .filter(|other| **other != id)
        {
            for edge in ["before", "after"] {
                let edit = place(id, edge, other);
                let (saved, _, result) = deliver(&start, &[&edit], "phone");
                assert_eq!(result, saved, "{edit:?}");
            }
        }
    }
}

/// Follow each first move with every distinct second one.
fn two_moves(first: &[&'static str]) {
    let start = renamed();
    let ids = [PACK, BOOK, LEAVE, NEW];
    let placements = |id: &'static str| {
        let top = place(
            id,
            "before",
            ids.iter().find(|other| **other != id).unwrap(),
        );
        let below = ids.iter().filter(move |other| **other != id);
        below
            .map(move |other| place(id, "after", other))
            .chain([top])
            .collect::<Vec<_>>()
    };
    let mut waited = 0;
    for a in first.iter().flat_map(|id| placements(id)) {
        let others = ids.iter().chain([&OTHER]).filter(|id| **id != a.0);
        for b in others.flat_map(|id| placements(id)) {
            let (saved, held, result) = deliver(&start, &[&a, &b], "phone");
            assert_eq!(result, saved, "{a:?} {b:?}");
            waited += held;
            // A move of the removed step can still bring it back.
            if held > 0 && a.0 != BOOK && b.0 != BOOK {
                let (_, _, result) = deliver(&start, &[&a, &b], "server");
                let expected = saved.replace("b ", "").replace(" b", "");
                assert_eq!(result, expected, "{a:?} {b:?}");
            }
        }
    }
    assert!(waited > 0);
}

#[test]
fn two_saved_moves_keep_their_result_when_the_first_moves_a_neighbor() {
    two_moves(&[PACK, LEAVE]);
}

#[test]
fn two_saved_moves_keep_their_result_when_the_first_moves_another_step() {
    two_moves(&[BOOK, NEW]);
}

#[test]
fn removing_a_step_whose_move_waits_ends_that_move() {
    let (mut s, desktop) = renamed();
    arrange(&mut s, &place(NEW, "after", PACK));
    change(&mut s, "delete_step", NEW, json!({}));
    let mut server = Server::new(&desktop);
    pull(&mut s, 41, desktop);
    server.receive(&mut s);
    assert_eq!(get(&mut s, "status")["blocked"], 2);
    resolve(&mut s, "phone");
    server.receive(&mut s);
    assert_eq!(conflicts(&mut s), 0);
    assert_eq!(server.titles(), "A b C");
}

#[test]
fn a_detached_copy_decides_about_the_removed_step_before_moves_around_it() {
    let (mut s, desktop) = renamed();
    arrange(&mut s, &place(NEW, "after", PACK));
    pull(&mut s, 41, desktop);
    call(&mut s, "detach", json!({})).unwrap();
    let decide = |s: &mut Value, index: usize, choice: &str| {
        let status = get(s, "status");
        let id = &status["conflicts"][index]["id"];
        let arg = json!({"id":id,"choice":choice,"review_seq":status["generation"]});
        call(s, "resolve", arg)
    };
    assert_eq!(decide(&mut s, 1, "phone").unwrap_err().code, "conflict");
    for (choice, expected) in [("phone", "A D b C"), ("server", "A D C")] {
        let mut s = s.clone();
        decide(&mut s, 0, choice).unwrap();
        decide(&mut s, 0, "phone").unwrap();
        assert_eq!(titles(&mut s), expected);
    }
}

#[test]
fn a_change_delivered_before_the_step_was_removed_still_places_it() {
    for (edit, expected) in [
        (place(NEW, "after", PACK), "A D b C"),
        (place(OTHER, "after", PACK), "A N b C D"),
        (place(PACK, "after", BOOK), "b A C D"),
    ] {
        let (mut s, desktop) = renamed();
        arrange(&mut s, &edit);
        assert_eq!(titles(&mut s), expected);
        // The other device first changes the same text, then removes the step.
        let mut both = desktop.clone();
        let steps = both["checklist"].as_array_mut().unwrap();
        steps.insert(1, row(BOOK, "Other", false, 2048, 41));
        let mut server = Server::new(&both);
        pull(&mut s, 41, both);
        server.receive(&mut s);
        assert_eq!(server.titles(), expected.replace('b', "Other"));
        let item = &mut server.0.items[0];
        item.checklist.retain(|s| s.title != "Other");
        server.1 += 1;
        item.revision = server.1;
        let item = json!(item);
        pull(&mut s, server.1, item);
        resolve(&mut s, "phone");
        server.receive(&mut s);
        assert_eq!(conflicts(&mut s), 0);
        assert_eq!(server.titles(), expected);
    }
}

#[test]
fn steps_of_one_save_removed_in_separate_pulls_all_return_to_their_places() {
    let titled = [(PACK, "A"), (BOOK, "B"), (LEAVE, "C"), (NEW, "D")];
    let without = |removed: &[&str]| {
        let kept: Vec<_> = (1..)
            .zip(titled)
            .filter(|(_, (id, _))| !removed.contains(id))
            .map(|(n, (id, title))| row(id, title, false, n * 1024, 40))
            .collect();
        trip(40 + removed.len() as i64, json!(kept))
    };
    // Every two or three steps, one pull each, in every order.
    let ids = titled.map(|(id, _)| id);
    let mut orders: Vec<Vec<&str>> = ids.iter().map(|id| vec![*id]).collect();
    for size in 2..=3 {
        orders = orders
            .iter()
            .flat_map(|o| {
                ids.iter()
                    .filter(|id| !o.contains(id))
                    .map(move |id| [&o[..], &[*id]].concat())
            })
            .collect();
        for removed in &orders {
            let mut s = paired(json!([without(&[])]));
            let renames: Vec<_> = titled
                .iter()
                .filter(|(id, _)| removed.contains(id))
                .map(|(id, title)| {
                    let args = json!({"id":id,"expected_revision":40,"title":title.to_lowercase()});
                    step("rename_step", args)
                })
                .collect();
            call(&mut s, "edit", batch(json!(renames))).unwrap();
            let saved = titles(&mut s);
            for n in 1..=size {
                pull(&mut s, 40 + n as i64, without(&removed[..n]));
                assert_eq!(conflicts(&mut s), 1);
            }
            resolve(&mut s, "phone");
            assert_eq!(titles(&mut s), saved, "{removed:?}");
            let mut server = Server::new(&without(removed));
            server.1 = 40 + size as i64;
            server.receive(&mut s);
            assert_eq!(server.titles(), saved, "{removed:?}");
        }
    }
}

#[test]
fn deleting_a_task_waits_for_review_after_a_step_changed() {
    let mut s = paired(json!([original()]));
    edit(
        &mut s,
        "delete_task",
        json!({"id":TASK,"expected_revision":40}),
    );
    let mut desktop = original();
    desktop["revision"] = json!(41);
    desktop["checklist"][2]["order"] = json!(512);
    desktop["checklist"][0] = row(PACK, "Pack", true, 1024, 41);
    pull(&mut s, 41, desktop);
    assert_eq!(conflicts(&mut s), 1);
    resolve(&mut s, "phone");
    assert_eq!(get(&mut s, "snapshot")["items"], json!([]));
    assert_eq!(sent(&mut s)[0].0, "delete_task");
}

#[test]
fn step_edits_follow_a_task_created_on_the_phone() {
    let mut s = paired(json!([]));
    edit(
        &mut s,
        "create_task",
        json!({"id":TASK,"title":"Trip","list_id":LIST,"checklist":[{"title":"Pack"},{"id":BOOK,"title":"Book"}]}),
    );
    let pack = s["working"]["items"][0]["checklist"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    change(&mut s, "complete_step", &pack, json!({}));
    let created = attempt(&mut s);
    assert_eq!(
        created["body"]["steps"][0]["arguments"]["checklist"][0]["id"], pack,
        "a generated identity stays the same on every retry"
    );
    ack(&mut s, &created, 41, true);
    let mut accepted = s["queue"][0]["proposed"]["items"][0].clone();
    accepted["revision"] = json!(41);
    for step in accepted["checklist"].as_array_mut().unwrap() {
        step["revision"] = json!(41);
    }
    pull(&mut s, 41, accepted);
    assert_eq!(titles(&mut s), "Pack* Book");
    assert_eq!(
        sent(&mut s),
        [(
            "complete_step".into(),
            json!({"id":pack,"expected_revision":41})
        )]
    );
}

#[test]
fn undo_reverses_only_an_unsent_step_edit_and_checks_a_sent_one() {
    let mut s = paired(json!([original()]));
    let id = change(&mut s, "delete_step", BOOK, json!({}));
    let mut desktop = original();
    desktop["revision"] = json!(41);
    desktop["checklist"][0] = row(PACK, "Pack", true, 1024, 41);
    pull(&mut s, 41, desktop.clone());
    assert_eq!(titles(&mut s), "Pack* Leave");
    undo(&mut s, id).unwrap();
    assert_eq!(titles(&mut s), "Pack* Book Leave");
    assert_eq!(get(&mut s, "status")["pending"], 0);

    let id = change(&mut s, "rename_step", LEAVE, json!({"title":"Go"}));
    let msg = attempt(&mut s);
    ack(&mut s, &msg, 42, true);
    desktop["revision"] = json!(42);
    desktop["checklist"][2] = row(LEAVE, "Go", false, 3072, 42);
    pull(&mut s, 42, desktop.clone());
    desktop["revision"] = json!(43);
    desktop["checklist"][1] = row(BOOK, "Book", true, 2048, 43);
    pull(&mut s, 43, desktop);
    assert_eq!(undo(&mut s, id).unwrap_err().code, "conflict");
    assert_eq!(titles(&mut s), "Pack* Book* Go");
}

#[test]
fn a_copy_and_an_import_give_every_step_a_new_identity() {
    let mut s = paired(json!([original()]));
    change(&mut s, "rename_step", PACK, json!({"title":"Pack light"}));
    let mut desktop = original();
    desktop["revision"] = json!(41);
    desktop["checklist"][0] = row(PACK, "Pack all", false, 1024, 41);
    pull(&mut s, 41, desktop);
    resolve(&mut s, "copy");
    let msg = attempt(&mut s);
    assert_eq!(msg["action"], "import");
    let copied = msg["body"]["items"][0]["checklist"].as_array().unwrap();
    assert_eq!(copied.len(), 3);
    assert_eq!(copied[0]["title"], "Pack light");
    for step in copied {
        assert!(![PACK, BOOK, LEAVE].iter().any(|id| step["id"] == *id));
    }

    // An untouched plan is recognized whatever its local revisions are. A
    // changed one is offered as a separate copy with identities of its own.
    let mut s = paired(json!([original()]));
    call(&mut s, "detach", json!({})).unwrap();
    let mut remote = feed(None, 50, json!([original()]));
    let step = &mut remote["items"][0]["checklist"][1];
    step["revision"] = json!(49);
    let preview = call(&mut s, "preview", json!({"remote":remote})).unwrap();
    assert_eq!(preview["unchanged"], 1);
    change(&mut s, "complete_step", LEAVE, json!({}));
    let preview = call(&mut s, "preview", json!({"remote":remote})).unwrap();
    assert_eq!(preview["differing"][0]["id"], TASK);
    call(
        &mut s,
        "import",
        json!({"remote":remote,"stamp":preview["stamp"],"choices":{},"ignore":[],"restore":[]}),
    )
    .unwrap();
    let snapshot = get(&mut s, "snapshot");
    let items = snapshot["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    let ids: BTreeSet<_> = items
        .iter()
        .flat_map(|i| i["checklist"].as_array().unwrap())
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), 6);
}

#[test]
fn an_unrelated_step_does_not_reopen_a_deadline_decision() {
    let mut base = original();
    base["due"] = json!("2027-01-02");
    let mut s = paired(json!([base]));
    let confirm = json!({"task_id":TASK,"revision":40,"due":"2027-01-02","day":"2027-01-14"});
    edit(
        &mut s,
        "add_to_day_list",
        json!({"task_id":TASK,"id":PLAN,"day":"2027-01-14","confirm_past_due":confirm}),
    );
    base["revision"] = json!(41);
    base["checklist"][0] = row(PACK, "Pack", true, 1024, 41);
    pull(&mut s, 41, base);
    assert_eq!(conflicts(&mut s), 0);
    assert_eq!(sent(&mut s)[0].1["confirm_past_due"]["revision"], 41);
}

/// States written by the 0.2.6 app, before checklists: protocol 2, format 6,
/// saved version 1. One has a layout edit in flight and an unsent text edit
/// that Undo still names. The other was disconnected with a layout conflict.
fn saved_by_0_2_6(name: &str) -> Value {
    let states: Value = serde_json::from_str(include_str!("state-0.2.6.json")).unwrap();
    let state = states[name].clone();
    assert_eq!(state["version"], 1);
    assert!(!state.to_string().contains("checklist"));
    state
}

fn layout(pinned: Value) -> Value {
    json!({"order":["list","deadline","notes","tags","schedule","timing","url","addToTop","checklist"],
        "pinned":pinned,"schedulePins":[]})
}

fn upgraded_server(seq: i64, phone: Value) -> Value {
    let mut full = feed(None, seq, json!([item("Trip", "", 40)]));
    full["format"] = json!(11);
    for key in ["shared", "desktop"] {
        full["settings"][key] = layout(json!(["notes"]));
    }
    full["settings"]["phone"] = phone;
    full
}

#[test]
fn an_attempt_saved_by_the_previous_app_keeps_its_bytes_and_then_uses_the_new_layout() {
    let old = saved_by_0_2_6("in_flight");
    let bytes = old["flight"]["bytes"].clone();
    let sent: Value = serde_json::from_str(bytes.as_str().unwrap()).unwrap();
    assert_eq!((&sent["protocol"], &sent["format"]), (&json!(2), &json!(6)));
    let typed = old["undo"]["action"]["id"].clone();

    // The server never took the attempt. It settles it as an old format.
    let mut s = old.clone();
    assert_eq!(get(&mut s, "attempt"), bytes);
    let snapshot = get(&mut s, "snapshot");
    assert_eq!(
        snapshot["settings"]["shared"],
        layout(json!(["notes"])),
        "the plan is readable before any sync"
    );
    assert_eq!(snapshot["settings"]["phone"], layout(json!([])));
    assert_eq!(snapshot["items"][0]["notes"], "Phone");
    assert_eq!(snapshot["items"][0]["checklist"], json!([]));
    call(
        &mut s,
        "receipt",
        json!({"operation_id":sent["operation_id"],"error":Error::new("wrong_format","Update")}),
    )
    .unwrap();
    assert_eq!(s["version"], VERSION);
    call(
        &mut s,
        "pull",
        upgraded_server(41, layout(json!(["notes"]))),
    )
    .unwrap();
    assert_eq!(conflicts(&mut s), 0);
    let retry = attempt(&mut s);
    assert_eq!(
        (&retry["protocol"], &retry["format"]),
        (&json!(SYNC_PROTOCOL), &json!(11))
    );
    assert_ne!(retry["operation_id"], sent["operation_id"]);
    assert_eq!(retry["body"]["previous"], layout(json!(["notes"])));
    assert_eq!(retry["body"]["value"], layout(json!([])));
    ack(&mut s, &retry, 42, false);
    call(&mut s, "pull", upgraded_server(42, layout(json!([])))).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 1);
    undo(&mut s, typed.clone()).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "");

    // The server took the attempt before it was updated and the reply was
    // lost. Its receipt still settles the edit. A write by the new app only
    // follows that receipt, and the attempt stays byte for byte the same.
    let mut s = old.clone();
    update(&mut s, "Trip", "Phone again");
    assert_eq!(s["version"], VERSION);
    assert_eq!(s["flight"]["bytes"], bytes);
    assert_eq!(get(&mut s, "attempt"), bytes);
    ack(&mut s, &sent, 41, false);
    call(&mut s, "pull", upgraded_server(41, layout(json!([])))).unwrap();
    assert_eq!(conflicts(&mut s), 0);
    assert_eq!(get(&mut s, "status")["pending"], 2);
    assert_eq!(
        get(&mut s, "snapshot")["settings"]["phone"],
        layout(json!([]))
    );
    assert_eq!(attempt(&mut s)["body"]["steps"][0]["name"], "update_task");

    // Undo saved by the previous app still works before any new sync.
    let mut s = old;
    undo(&mut s, typed).unwrap();
    assert_eq!(s["flight"]["bytes"], bytes);
    assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "");

    s["version"] = json!(VERSION + 1);
    assert_eq!(
        call(&mut s, "status", json!({})).unwrap_err().code,
        "wrong_format"
    );
}

#[test]
fn a_disconnected_plan_saved_by_the_previous_app_keeps_its_recovery_and_review() {
    let mut s = saved_by_0_2_6("detached");
    let status = get(&mut s, "status");
    let review = &status["conflicts"][0];
    assert_eq!(
        review["original"]["settings"]["phone"],
        layout(json!(["notes"]))
    );
    assert_eq!(review["phone"]["settings"]["phone"], layout(json!([])));
    assert_eq!(
        review["server"]["settings"]["phone"],
        layout(json!(["list"]))
    );
    resolve(&mut s, "phone");
    assert_eq!(s["version"], VERSION);
    assert_eq!(s["recovery"]["settings"]["phone"], layout(json!(["list"])));
    assert_eq!(
        get(&mut s, "snapshot")["settings"]["phone"],
        layout(json!([]))
    );
    let remote = upgraded_server(50, layout(json!(["list"])));
    let preview = call(&mut s, "preview", json!({"remote":remote})).unwrap();
    assert_eq!(preview["unchanged"], 1);
    assert_eq!(preview["differing"], json!([]));
    call(
        &mut s,
        "import",
        json!({"remote":remote,"stamp":preview["stamp"],"choices":{},"ignore":[],"restore":[]}),
    )
    .unwrap();
    // The phone brings its own controls and nothing else.
    let msg = attempt(&mut s);
    assert_eq!(msg["action"], "import");
    assert_eq!(msg["body"]["items"], json!([]));
    assert_eq!(
        msg["body"]["settings"],
        json!({"desktop":layout(json!(["notes"])),"phone":layout(json!([]))})
    );
}

#[test]
fn moving_a_step_blocks_a_pending_deletion_but_respaces_do_not() {
    for moved in [true, false] {
        let mut s = paired(json!([original()]));
        change(&mut s, "delete_step", BOOK, json!({}));
        let mut current = original();
        current["revision"] = json!(41);
        current["checklist"][1]["revision"] = json!(41);
        current["checklist"][1]["order"] = json!(if moved { 0 } else { 1536 });
        if moved {
            current["checklist"].as_array_mut().unwrap().swap(0, 1);
        }
        pull(&mut s, 41, current);
        assert_eq!(conflicts(&mut s), usize::from(moved));
        if moved {
            assert_eq!(titles(&mut s), "Book Pack Leave");
            resolve(&mut s, "phone");
        }
        assert_eq!(titles(&mut s), "Pack Leave");
    }
}

#[test]
fn moving_an_added_step_follows_its_replayed_order() {
    let mut s = paired(json!([original()]));
    edit(
        &mut s,
        "create_step",
        json!({"id":NEW,"task_id":TASK,"title":"Phone"}),
    );
    change(&mut s, "reorder_step", NEW, json!({"before":PACK}));
    let mut current = original();
    current["revision"] = json!(41);
    current["checklist"]
        .as_array_mut()
        .unwrap()
        .push(row(OTHER, "Desktop", false, 4096, 41));
    pull(&mut s, 41, current);
    assert_eq!(conflicts(&mut s), 0);
    assert_eq!(titles(&mut s), "Phone Pack Book Leave Desktop");
}

#[test]
fn a_matching_step_order_number_does_not_replace_the_chosen_neighbor() {
    let mut s = paired(json!([original()]));
    change(&mut s, "reorder_step", LEAVE, json!({"after":PACK}));
    let current = trip(
        41,
        json!([
            row(NEW, "New", false, 1024, 41),
            row(LEAVE, "Leave", false, 1536, 41),
            row(BOOK, "Book", false, 2048, 40),
            row(PACK, "Pack", false, 4096, 41)
        ]),
    );
    pull(&mut s, 41, current);
    assert_eq!(conflicts(&mut s), 1);
    resolve(&mut s, "phone");
    assert_eq!(titles(&mut s), "New Book Pack Leave");
}

#[test]
fn a_move_waits_for_a_conflict_on_its_checklist_neighbor() {
    let mut s = paired(json!([original()]));
    change(&mut s, "reorder_step", BOOK, json!({"before":PACK}));
    change(&mut s, "reorder_step", LEAVE, json!({"before":BOOK}));
    let current = trip(
        41,
        json!([
            row(PACK, "Pack", false, 1024, 40),
            row(LEAVE, "Leave", false, 3072, 40),
            row(BOOK, "Book", false, 4096, 41)
        ]),
    );
    pull(&mut s, 41, current);
    assert_eq!(conflicts(&mut s), 1);
    assert_eq!(get(&mut s, "status")["blocked"], 1);
    assert!(get(&mut s, "attempt").is_null());
    resolve(&mut s, "phone");
    assert_eq!(titles(&mut s), "Leave Book Pack");
}

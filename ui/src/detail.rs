use super::*;

fn matches_target(data: &V, target: &V) -> bool {
    let issue = &data["issue"];
    !s(&target["id"]).is_empty()
        && !s(&target["connectionId"]).is_empty()
        && ["id", "connectionId", "cacheScope"]
            .iter()
            .all(|&key| issue[key] == target[key])
}

fn assessment(issue: &V) -> V {
    json!({"size":s(&issue["sizeId"]), "plannedDelivery":s(&issue["plannedDelivery"]),
        "cloudPlan":arr(&issue["cloudPlanIds"])})
}

fn sorted_ids(value: &V) -> Vec<&str> {
    let mut ids: Vec<_> = arr(value).iter().map(s).collect();
    ids.sort_unstable();
    ids
}

fn edits(st: &V) -> V {
    let base = assessment(&st["data"]["issue"]);
    let draft = &st["form"];
    let mut changed = json!({});
    for key in ["size", "plannedDelivery", "cloudPlan"] {
        let differs = if key == "cloudPlan" {
            sorted_ids(&draft[key]) != sorted_ids(&base[key])
        } else {
            draft[key] != base[key]
        };
        // A missing field is not evidence that a clear operation succeeded.
        if differs || st["unknown"][key] == true {
            changed[key] = draft[key].clone();
        }
    }
    changed
}

fn dirty(st: &V) -> bool {
    edits(st) != json!({})
}
fn pending(st: &V) -> bool {
    !st["writing"].is_null()
}
fn verified(st: &V) -> bool {
    st["data"]["issue"]["identityVerified"] == true && !s(&st["target"]["cacheScope"]).is_empty()
}
fn locked(st: &V) -> bool {
    pending(st)
        || st["loading"] == true
        || !verified(st)
        || !st["error"].is_null()
        || !st["movePending"].is_null()
}
fn can_retry(st: &V) -> bool {
    !pending(st) && st["loading"] != true && (!dirty(st) || st["unverified"] == true)
}

fn load(st: &mut V, effects: &mut Vec<V>) {
    st["confirming"] = V::Null;
    st["loading"] = json!(true);
    st["error"] = V::Null;
    effects.push(
        json!({"op":"call","name":"detail","body":st["target"],"slot":"detail.read",
        "then":["detail.loaded",st["target"]]}),
    );
}

pub fn init(target: &V, cached: &V, effects: &mut Vec<V>) -> V {
    let mut data = V::Null;
    if !s(&target["cacheScope"]).is_empty() && matches_target(cached, target) {
        data = cached.clone();
        // Only the live host response has passed the host's HTML sanitizer.
        data["issue"]["descriptionHtml"] = V::Null;
    }
    let mut st = json!({"target":target,"form":assessment(&data["issue"]),"draft":""});
    st["data"] = data;
    load(&mut st, effects);
    st
}

fn failure(event: &V) -> String {
    [&event["error"], &event["data"]["error"]]
        .into_iter()
        .map(s)
        .find(|v| !v.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| tr("unavailable"))
}

fn loaded(st: &mut V, event: &V, effects: &mut Vec<V>) {
    let changes = edits(st);
    let data = &event["data"];
    st["loading"] = json!(false);
    if !s(&event["error"]).is_empty() || !matches_target(data, &st["target"]) {
        st["error"] = json!(failure(event));
    } else {
        if !s(&st["target"]["cacheScope"]).is_empty() {
            effects.push(json!({"op":"detailCache","target":st["target"],"data":data}));
        }
        st["data"] = data.clone();
        st["form"] = assessment(&data["issue"]);
        st["unknown"] = json!({});
        if let Some(fields) = changes.as_object() {
            for (key, value) in fields {
                st["form"][key] = value.clone();
                if !verified(st) || data["issue"]["assessKnown"][key] != true {
                    st["unknown"][key] = json!(true);
                }
            }
        }
        if verified(st)
            && !s(&st["movePending"]["endId"]).is_empty()
            && data["issue"]["statusId"] == st["movePending"]["endId"]
        {
            st["movePending"] = V::Null;
            st["notice"] = txt("updated");
        }
    }
    if changes != json!({}) {
        let confirmed = st["error"].is_null() && !dirty(st);
        st["unverified"] = json!(!confirmed);
        st["fieldNotice"] = if confirmed {
            txt("fieldsSaved")
        } else {
            V::Null
        };
        st["fieldError"] = if confirmed {
            V::Null
        } else {
            txt("fieldsUnverified")
        };
    }
    if matches!(s(&st["writing"]), "transition" | "fields") {
        effects.push(json!({"op":"changed"}));
    }
    st["writing"] = V::Null;
}

// The write lock spans both the mutation and its readback. No event handler
// relies on React committing a disabled button before the next event arrives.
fn write_request(st: &mut V, name: &str, effects: &mut Vec<V>) {
    if locked(st) {
        return;
    }
    let mut body = st["target"].clone();
    match name {
        "fields" if dirty(st) => {
            body["fields"] = edits(st);
            st["fieldError"] = V::Null;
            st["fieldNotice"] = V::Null;
            st["unverified"] = json!(false);
        }
        "transition" if !dirty(st) && !st["confirming"]["id"].is_null() => {
            body["workflowId"] = st["confirming"]["id"].clone();
            st["workflow"] = st["confirming"].take();
            st["required"] = V::Null;
            st["notice"] = V::Null;
        }
        "comment" if !dirty(st) => {
            let text = s(&st["draft"]).trim();
            if text.is_empty() {
                st["commentError"] = txt("commentEmpty");
                return;
            }
            body["text"] = json!(text);
            if !st["reply"]["id"].is_null() {
                body["repliedMessageID"] = st["reply"]["id"].clone();
            }
            st["commentError"] = V::Null;
            st["notice"] = V::Null;
        }
        _ => return,
    }
    st["confirming"] = V::Null;
    st["writing"] = json!(name);
    effects.push(
        json!({"op":"call","name":name,"body":body,"slot":"detail.write",
        "then":["detail.written",st["target"],name]}),
    );
}

fn written(st: &mut V, event: &V, effects: &mut Vec<V>) {
    let result = &event["data"];
    if result["ok"] != true || !s(&event["error"]).is_empty() {
        let error = failure(event);
        match s(&st["writing"]) {
            "fields" => st["fieldError"] = json!(format!("{}: {error}", tr("fieldsFailed"))),
            "comment" => st["commentError"] = json!(format!("{}: {error}", tr("commentFailed"))),
            _ => {
                let fields = &result["requiredFields"];
                st["required"] = if arr(fields).is_empty() {
                    json!(error)
                } else {
                    json!(format!("{} {fields}", tr("needsFields")))
                };
            }
        }
        st["writing"] = V::Null;
        return;
    }
    match s(&st["writing"]) {
        "transition" => st["movePending"] = st["workflow"].take(),
        "comment" => {
            st["draft"] = json!("");
            st["reply"] = V::Null;
            st["notice"] = txt("commentSent");
        }
        _ => {}
    }
    effects.push(json!({"op":"detailCache","target":st["target"],"data":null}));
    load(st, effects);
}

fn close(st: &V, effects: &mut Vec<V>) {
    if pending(st) {
        return;
    }
    if dirty(st) || !s(&st["draft"]).trim().is_empty() {
        effects.push(json!({"op":"confirm","text":txt("discard"),"then":["detail.closeConfirmed",st["target"]]}));
    } else {
        effects.push(json!({"op":"closeDetail"}));
    }
}

pub fn update(st: &mut V, action: &[V], event: &V, effects: &mut Vec<V>) {
    if st["target"].is_null() {
        return;
    }
    let arg = action.get(1).unwrap_or(&V::Null);
    match action.first().map(s).unwrap_or_default() {
        "detail.loaded" if st["loading"] == true && arg == &st["target"] => loaded(st,event,effects),
        "detail.written" if pending(st) && st["loading"] != true && arg == &st["target"] && action.get(2) == Some(&st["writing"]) => written(st,event,effects),
        "detail.retry" if can_retry(st) => load(st,effects),
        "detail.close" => close(st,effects),
        "detail.closeConfirmed" if !pending(st) && arg == &st["target"] => effects.push(json!({"op":"closeDetail"})),
        "detail.key" if event["isComposing"] != true && event["key"] == "Escape" => {
            effects.push(json!({"op":"stop"}));
            if !st["zoom"].is_null() {unzoom(st,effects);}
            else if !st["confirming"].is_null() {st["confirming"] = V::Null;}
            else {close(st,effects);}
        }
        "detail.zoom" if event["tagName"] == "IMG" && !s(&event["src"]).is_empty() => {
            effects.push(json!({"op":"prevent"}));
            st["zoom"] = event["src"].clone();
            effects.push(json!({"op":"focus","selector":".dso-imgzoom"}));
        }
        "detail.unzoom" => unzoom(st,effects),
        "detail.copy" => effects.push(json!({"op":"copy","text":build_ref(&st["data"]["issue"]),"then":["detail.copied",st["target"]]})),
        "detail.copied" if arg == &st["target"] => st["notice"] = txt(if event["ok"] == true {"copied"} else {"copyFailed"}),
        "detail.undo" if !pending(st) && st["loading"] != true => {
            st["form"] = assessment(&st["data"]["issue"]);
            st["unknown"] = V::Null;
            st["fieldNotice"] = V::Null;
            st["fieldError"] = V::Null;
            st["unverified"] = json!(false);
        }
        _ if locked(st) => (),
        "detail.move" if !dirty(st) => {
            st["confirming"] = arr(&st["data"]["workflows"]).iter().find(|w| &w["id"] == arg).cloned().unwrap_or_default();
        }
        "detail.cancel" => st["confirming"] = V::Null,
        "detail.confirm" if &st["confirming"]["id"] == arg => write_request(st,"transition",effects),
        "detail.form" if matches!(s(arg),"size"|"plannedDelivery") => st["form"][s(arg)] = event["value"].clone(),
        "detail.clear" => st["form"]["plannedDelivery"] = json!(""),
        "detail.cloudPlan" if event["value"].is_array() => st["form"]["cloudPlan"] = event["value"].clone(),
        "detail.save" => write_request(st,"fields",effects),
        "detail.draft" => st["draft"] = event["value"].clone(),
        "detail.reply" => {
            if let Some(comment) = arr(&st["data"]["comments"]).iter().find(|c| &c["id"] == arg) {
                st["reply"] = json!({"id":arg,"author":comment["author"]});
                st["commentError"] = V::Null;
                effects.push(json!({"op":"focus","selector":".dso-composer-box"}));
            }
        }
        "detail.cancelReply" => st["reply"] = V::Null,
        "detail.enter" if event["key"] == "Enter" && event["shiftKey"] != true && event["repeat"] != true && event["isComposing"] != true && !dirty(st) => {
            effects.push(json!({"op":"prevent"}));
            write_request(st,"comment",effects);
        }
        "detail.send" => write_request(st,"comment",effects),
        _ => (),
    }
}

fn unzoom(st: &mut V, effects: &mut Vec<V>) {
    st["zoom"] = V::Null;
    effects.push(json!({"op":"focus","selector":".dso-drawer"}));
}

fn block(class: &str, children: Vec<V>) -> V {
    el("div", json!({"className":class}), children)
}
fn heading(label: V) -> V {
    el(
        "h2",
        json!({"className":"dso-label","style":{"marginTop":0}}),
        vec![label],
    )
}
fn button(class: &str, label: &str, action: V, disabled: bool) -> V {
    el(
        "button",
        json!({"type":"button","className":class,"disabled":disabled,"onClick":action}),
        vec![txt(label)],
    )
}
fn message(text: V, error: bool, retry: Option<&V>) -> V {
    let mut children = vec![text];
    if let Some(st) = retry {
        children.push(json!(" "));
        children.push(button(
            "dso-btn",
            "retryLoad",
            json!(["detail.retry"]),
            !can_retry(st),
        ));
    }
    let props = if error {
        json!({"role":"alert","className":"dso-error"})
    } else {
        json!({"role":"status","className":"dso-meta"})
    };
    el("div", props, children)
}
fn fallback<'a>(first: &'a V, second: &'a V) -> &'a str {
    if s(first).is_empty() {
        s(second)
    } else {
        s(first)
    }
}

fn header(st: &V, title: V) -> V {
    let issue = &st["data"]["issue"];
    let row = json!({"className":"dso-rowbtns","style":{"alignItems":"center"}});
    let mut top = vec![el(
        "span",
        json!({"className":"dso-key"}),
        vec![json!(s(&issue["key"]))],
    )];
    let meta = |value: V| el("span", json!({"className":"dso-meta"}), vec![value]);
    if !s(&issue["typeName"]).is_empty() {
        top.push(meta(json!(s(&issue["typeName"]))));
    }
    top.push(el("span", json!({"className":"dso-grow"}), vec![]));
    top.push(button(
        "dso-btn",
        "close",
        json!(["detail.close"]),
        pending(st),
    ));
    let mut summary = vec![pill(s(&issue["statusName"]))];
    for (field, key) in [
        ("ownerName", "owner"),
        ("releaseNames", "colRelease"),
        ("moduleNames", "module"),
    ] {
        let value = if issue[field].is_array() {
            arr(&issue[field])
                .iter()
                .map(s)
                .collect::<Vec<_>>()
                .join(" / ")
        } else {
            s(&issue[field]).to_owned()
        };
        if !value.is_empty() {
            summary.push(meta(json!(format!("{}: {value}", tr(key)))));
        }
    }
    block(
        "dso-dhead",
        vec![
            el("div", row.clone(), top),
            el(
                "h1",
                json!({"className":"dso-dtitle","style":{"margin":0}}),
                vec![title],
            ),
            el("div", row, summary),
        ],
    )
}

fn empty_section(st: &V, section: &str, label: &str) -> V {
    if arr(&st["data"]["unavailable"]).iter().any(|v| v == section) {
        message(txt("unavailable"), true, Some(st))
    } else {
        block("dso-meta", vec![txt(label)])
    }
}

fn workflows(st: &V, meta: &V, disabled: bool) -> V {
    let issue = &st["data"]["issue"];
    let terminal = |wf: &V| {
        arr(&meta["terminal"])
            .iter()
            .any(|val| s(val).eq_ignore_ascii_case(s(&wf["endName"])))
    };
    let list = arr(&st["data"]["workflows"]);
    let mut children = vec![heading(txt("workflow"))];
    if list.is_empty() {
        children.push(empty_section(st, "workflows", "noWorkflow"));
    } else {
        children.push(block("dso-actions",list.iter().map(|wf| {
            let flag = if terminal(wf) {"1"} else {"0"};
            el("button",json!({"key":wf["id"],"className":"dso-wf","data-terminal":flag,"type":"button","disabled":disabled,"onClick":["detail.move",wf["id"]]}),vec![json!(format!("→ {}",fallback(&wf["endName"],&wf["name"])))])
        }).collect()));
    }
    let wf = &st["confirming"];
    if !wf.is_null() {
        let prefix = tr(if terminal(wf) {
            "confirmTitle"
        } else {
            "confirmMove"
        });
        let key = fallback(&issue["key"], &st["target"]["id"]);
        let text = format!(
            "{prefix} {key} · {} → {}",
            s(&issue["statusName"]),
            fallback(&wf["endName"], &wf["name"])
        );
        children.push(block(
            "dso-confirm",
            vec![
                el("p", json!({}), vec![json!(text)]),
                block(
                    "dso-rowbtns",
                    vec![
                        button(
                            "dso-primary",
                            "confirmYes",
                            json!(["detail.confirm", wf["id"]]),
                            disabled,
                        ),
                        button("dso-btn", "confirmNo", json!(["detail.cancel"]), false),
                    ],
                ),
            ],
        ));
    }
    if !st["required"].is_null() {
        children.push(message(st["required"].clone(), true, None));
    }
    if !st["notice"].is_null() {
        children.push(message(st["notice"].clone(), false, None));
    }
    block("dso-block", children)
}

fn assess_view(st: &V, custom: &V, changed: bool) -> V {
    if !changed && st["data"]["issue"]["assessPresent"] != true {
        return V::Null;
    }
    let form = &st["form"];
    let disabled = locked(st);
    let mut grid = vec![];
    for (key, label) in [
        ("size", "colSize"),
        ("plannedDelivery", "colPlannedDelivery"),
        ("cloudPlan", "colCloudPlan"),
    ] {
        let field = &custom[key];
        if field.is_null() {
            continue;
        }
        let name = if s(&field["name"]).is_empty() {
            txt(label)
        } else {
            json!(s(&field["name"]))
        };
        grid.push(el(
            "span",
            json!({"className":"dso-assess-label"}),
            vec![name],
        ));
        let control = match key {
            "size" => {
                let mut options = vec![];
                if s(&form[key]).is_empty() {
                    options.push(el("option", json!({"value":""}), vec![txt("pleaseSelect")]));
                }
                options.extend(arr(&field["options"]).iter().map(|opt| {
                    el(
                        "option",
                        json!({"key":opt["id"],"value":opt["id"]}),
                        vec![json!(s(&opt["name"]))],
                    )
                }));
                el(
                    "select",
                    json!({"aria-label":txt(label),"className":"dso-select","value":form[key],"disabled":disabled,"onChange":["detail.form",key]}),
                    options,
                )
            }
            "plannedDelivery" => {
                let mut controls = vec![el(
                    "input",
                    json!({"type":"date","className":"dso-date","value":form[key],"aria-label":txt(label),"disabled":disabled,"onChange":["detail.form",key]}),
                    vec![],
                )];
                if !s(&form[key]).is_empty() {
                    controls.push(button(
                        "dso-btn",
                        "clearDate",
                        json!(["detail.clear"]),
                        disabled,
                    ));
                }
                block("dso-assess-field", controls)
            }
            _ => block(
                "dso-assess-field",
                vec![super::multi(
                    "detail-cloudPlan",
                    &tr("cloudPlanPlaceholder"),
                    json!([{"label":"","options":arr(&field["options"])}]),
                    &form[key],
                    disabled,
                    json!(["detail.cloudPlan"]),
                )],
            ),
        };
        grid.push(control);
    }
    if grid.is_empty() {
        return V::Null;
    }
    let save = if st["writing"] == "fields" {
        "savingFields"
    } else {
        "saveFields"
    };
    let mut actions = vec![button(
        "dso-primary",
        save,
        json!(["detail.save"]),
        disabled || !changed,
    )];
    if changed {
        actions.push(button(
            "dso-btn",
            "undoFields",
            json!(["detail.undo"]),
            pending(st) || st["loading"] == true,
        ));
    }
    let mut children = vec![
        heading(txt("assessTitle")),
        block("dso-assess-grid", grid),
        el(
            "div",
            json!({"className":"dso-actions","style":{"marginTop":"10px"}}),
            actions,
        ),
    ];
    if !changed && !st["fieldNotice"].is_null() {
        children.push(el(
            "div",
            json!({"role":"status","className":"dso-assess-note"}),
            vec![st["fieldNotice"].clone()],
        ));
    }
    block("dso-block", children)
}

fn description(issue: &V) -> V {
    let html = s(&issue["descriptionHtml"]);
    let plain = s(&issue["description"]);
    if html.is_empty() && plain.is_empty() {
        return V::Null;
    }
    let mut label = tr("desc");
    if issue["hasImage"] == true {
        label.push_str(" · ");
        label.push_str(&tr("imageHint"));
    }
    let content = if html.is_empty() {
        block("dso-text", linkify(plain))
    } else {
        el(
            "div",
            json!({"className":"dso-rich","onClick":["detail.zoom"],"dangerouslySetInnerHTML":{"__html":html}}),
            vec![],
        )
    };
    block("dso-block", vec![heading(json!(label)), content])
}

fn comments(st: &V, changed: bool) -> V {
    let list = arr(&st["data"]["comments"]);
    let disabled = locked(st);
    let mut title = tr("comments");
    if !arr(&st["data"]["unavailable"])
        .iter()
        .any(|v| v == "comments")
    {
        title.push_str(&format!("（{}）", list.len()));
    }
    let mut children = vec![heading(json!(title))];
    if list.is_empty() {
        children.push(empty_section(st, "comments", "noComments"));
    }
    for (index, c) in list.iter().enumerate() {
        let author = if s(&c["author"]).is_empty() {
            "—"
        } else {
            s(&c["author"])
        };
        let mut parts = vec![block(
            "dso-comment-head",
            vec![
                el("span", json!({}), vec![json!(author)]),
                el("span", json!({}), vec![json!(format_time(&c["createdAt"]))]),
                el(
                    "button",
                    json!({"type":"button","className":"dso-comment-reply","disabled":disabled || c["id"].is_null(),"aria-label":format!("{} {author}",tr("commentReply")),"onClick":["detail.reply",c["id"]]}),
                    vec![txt("commentReply")],
                ),
            ],
        )];
        if !s(&c["repliedMessageID"]).is_empty() {
            parts.push(block(
                "dso-comment-replied",
                vec![json!(format!("↩ {}", s(&c["repliedMessageID"])))],
            ));
        }
        parts.push(block("dso-text", vec![json!(s(&c["text"]))]));
        let key = if c["id"].is_null() {
            json!(index)
        } else {
            c["id"].clone()
        };
        children.push(el(
            "div",
            json!({"key":key,"className":"dso-comment"}),
            parts,
        ));
    }
    let reply = &st["reply"];
    let mut form = vec![];
    if !reply.is_null() {
        form.push(block(
            "dso-composer-actions",
            vec![
                el(
                    "span",
                    json!({"className":"dso-meta"}),
                    vec![json!(format!(
                        "{} {}",
                        tr("commentReplyTo"),
                        fallback(&reply["author"], &reply["id"])
                    ))],
                ),
                button(
                    "dso-link",
                    "commentCancelReply",
                    json!(["detail.cancelReply"]),
                    disabled,
                ),
            ],
        ));
    }
    form.push(el("textarea",json!({"key":"draft","className":"dso-composer-box","placeholder":txt("commentPlaceholder"),"aria-label":txt("commentPlaceholder"),"value":st["draft"],"disabled":disabled,"onChange":["detail.draft"],"onKeyDown":["detail.enter"]}),vec![]));
    if !st["commentError"].is_null() {
        form.push(el(
            "div",
            json!({"className":"dso-composer-error","role":"alert"}),
            vec![st["commentError"].clone()],
        ));
    }
    let send = if st["writing"] == "comment" {
        "commentSending"
    } else {
        "commentSend"
    };
    form.push(block(
        "dso-composer-actions",
        vec![button(
            "dso-primary",
            send,
            json!(["detail.send"]),
            disabled || changed || s(&st["draft"]).trim().is_empty(),
        )],
    ));
    children.push(el(
        "div",
        json!({"key":"composer","className":"dso-composer"}),
        form,
    ));
    el(
        "div",
        json!({"key":"comments","className":"dso-block"}),
        children,
    )
}

pub fn view(st: &V, meta: &V, meta_warning: V) -> V {
    let issue = &st["data"]["issue"];
    let loading = st["loading"] == true;
    let changed = dirty(st);
    let mut body = vec![meta_warning];
    if loading {
        body.push(message(txt("refreshing"), false, None));
    }
    if !st["error"].is_null() {
        body.push(message(
            json!(format!("{} {}", s(&st["error"]), tr("stale"))),
            true,
            Some(st),
        ));
    } else if !loading && !issue.is_null() && !verified(st) {
        body.push(message(txt("unverifiedIssue"), true, Some(st)));
    }
    if !st["movePending"].is_null() && !pending(st) {
        body.push(message(txt("movePending"), false, Some(st)));
    }
    if changed {
        body.push(message(txt("unsaved"), false, None));
    }
    if !st["fieldError"].is_null() {
        body.push(el(
            "div",
            json!({"role":"alert","className":"dso-assess-note","data-error":"1"}),
            vec![st["fieldError"].clone()],
        ));
    }
    if !issue.is_null() {
        body.push(workflows(st, meta, locked(st) || changed));
        let mut actions = vec![];
        let url = s(&issue["url"]);
        if url.starts_with("https://") || url.starts_with("http://") {
            actions.push(el(
                "a",
                json!({"className":"dso-btn","href":url,"target":"_blank","rel":"noreferrer"}),
                vec![txt("open")],
            ));
        }
        actions.push(button("dso-btn", "copy", json!(["detail.copy"]), false));
        body.push(block("dso-block", vec![block("dso-actions", actions)]));
        body.push(assess_view(st, &meta["customFields"], changed));
        body.push(description(issue));
        body.push(comments(st, changed));
    }
    let title = if s(&issue["title"]).is_empty() {
        txt(if loading { "loading" } else { "unavailable" })
    } else {
        json!(s(&issue["title"]))
    };
    let drawer = el(
        "aside",
        json!({"className":"dso-drawer","tabIndex":-1,"role":"dialog","aria-modal":true,"aria-label":title,"aria-busy":loading || pending(st),"onKeyDown":["detail.key"]}),
        vec![
            header(st, title),
            el(
                "div",
                json!({"className":"dso-dbody","style":{"overscrollBehavior":"contain"}}),
                body,
            ),
        ],
    );
    let mut layers = vec![
        el(
            "div",
            json!({"className":"dso-backdrop","onClick":["detail.close"]}),
            vec![],
        ),
        drawer,
    ];
    if !st["zoom"].is_null() {
        layers.push(el("button",json!({"type":"button","className":"dso-imgzoom","aria-label":txt("closeImage"),"onClick":["detail.unzoom"],"onKeyDown":["detail.key"]}),vec![el("img",json!({"src":st["zoom"],"alt":txt("imageAlt")}),vec![])]));
    }
    el("fragment", json!({}), layers)
}

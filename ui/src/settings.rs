use super::*;

fn site_for<'a>(info: &'a V, id: &str) -> &'a V {
    let sites = arr(&info["sites"]);
    sites
        .iter()
        .find(|site| site["id"] == id)
        .or_else(|| sites.first())
        .unwrap_or(&V::Null)
}

fn site_state(site: &V) -> V {
    let team = site["teamId"]
        .as_str()
        .unwrap_or_else(|| s(&site["projects"][0]["teamId"]));
    let projects: Vec<_> = arr(&site["projects"]).iter().map(|p| json!({
        "projectId":p["projectId"], "teamId":p["teamId"].as_str().unwrap_or(team), "name":s(&p["name"])
    })).collect();
    json!({
        "siteId":site["id"].as_str().unwrap_or("default"), "creating":site.is_null(),
        "form":{"name":s(&site["name"]), "baseUrl":s(&site["baseUrl"]), "webUrl":s(&site["webUrl"]),
                "proxy":s(&site["proxy"]), "teamId":s(&site["teamId"]),
                "auth":if site["auth"] == "mcp" {"mcp"} else {"apiKey"}},
        "help":{}, "errors":{}, "notice":{}, "busy":"", "key":"", "pickTeam":team,
        "picked":projects, "available":[], "picker":false, "waiting":false,
        "loading":false, "refreshing":false, "confirm":false
    })
}

pub fn init(info: &V) -> V {
    site_state(site_for(info, s(&info["activeSiteId"])))
}

fn abort_reads(effects: &mut Vec<V>) {
    for slot in ["settings.refresh", "settings.poll", "settings.projects"] {
        effects.push(json!({"op":"abort", "slot":slot}));
    }
}

fn poll(st: &V, effects: &mut Vec<V>) {
    if st["waiting"] == true {
        effects.push(
            json!({"op":"timer", "slot":"settings.poll", "delay":2000, "then":["settings.poll"]}),
        );
    }
}

fn load_projects(st: &mut V, effects: &mut Vec<V>) {
    let mut body = json!({"siteId":st["siteId"]});
    let team = s(&st["pickTeam"]).trim();
    if st["form"]["auth"] == "apiKey" && !team.is_empty() {
        body["teamId"] = json!(team);
    }
    st["loading"] = json!(true);
    st["available"] = json!([]);
    st["errors"]["load"] = V::Null;
    st["errors"]["track"] = V::Null;
    effects.push(
        json!({"op":"call","name":"site/projects","slot":"settings.projects","body":body,
                        "then":["settings.loaded",st["siteId"]]}),
    );
}

fn write_request(info: &V, st: &mut V, op: &str, effects: &mut Vec<V>) {
    let id = s(&st["siteId"]);
    let site = site_for(info, id);
    let creating = st["creating"] == true;
    if op != "save" && (creating || site["id"] != id) {
        return;
    }
    let mut body = json!({"siteId":id});
    let (name, section) = match op {
        "save" => {
            if creating {
                body["siteId"] = json!("new");
            }
            for key in ["name", "baseUrl", "webUrl", "proxy", "teamId", "auth"] {
                body[key] = json!(s(&st["form"][key]).trim());
            }
            ("config", "site")
        }
        "remove" if id != "default" && arr(&info["sites"]).len() > 1 => {
            if st["confirm"] != true {
                st["confirm"] = json!(true);
                return;
            }
            ("remove-site", "site")
        }
        "key" | "clear" if st["form"]["auth"] == "apiKey" => {
            let key = if op == "clear" {
                ""
            } else {
                s(&st["key"]).trim()
            };
            if op == "key" && key.is_empty() {
                return;
            }
            body["key"] = json!(key);
            ("key", "key")
        }
        "start" if st["form"]["auth"] == "mcp" => ("mcp/start", "mcp"),
        "logout" if st["form"]["auth"] == "mcp" => ("mcp/logout", "mcp"),
        "track"
            if site["configured"] == true
                && st["picker"] == true
                && st["loading"] != true
                && st["errors"]["load"].is_null() =>
        {
            body["projects"] = st["picked"].clone();
            ("track", "track")
        }
        _ => return,
    };
    abort_reads(effects);
    st["refreshing"] = json!(false);
    if st["loading"] == true {
        st["picker"] = json!(false);
        st["loading"] = json!(false);
    }
    st["confirm"] = json!(false);
    st["busy"] = json!(op);
    st["errors"][section] = V::Null;
    st["notice"][section] = V::Null;
    effects.push(
        json!({"op":"call","name":name,"body":body,"slot":"settings.write",
                        "then":["settings.saved",op,section]}),
    );
}

fn saved(info: &V, st: &mut V, op: &str, section: &str, event: &V, effects: &mut Vec<V>) {
    if st["busy"] != op || op.is_empty() {
        return;
    }
    st["busy"] = json!("");
    let data = &event["data"];
    if event["error"].is_string() || !data.is_object() {
        st["errors"][section] = event["error"]
            .as_str()
            .map_or_else(|| txt("fieldsFailed"), |msg| json!(msg));
        poll(st, effects);
        return;
    }
    if op == "start" {
        let url = s(&data["authorizationUrl"]);
        if url.starts_with("https://") || url.starts_with("http://") {
            effects.push(json!({"op":"open","url":url}));
        } else if !url.is_empty() {
            st["errors"]["mcp"] = txt("fieldsFailed");
            poll(st, effects);
            return;
        }
        st["waiting"] = json!(true);
        st["notice"]["mcp"] = txt("mcpAuthOpened");
        poll(st, effects);
        return;
    }
    let site = if st["creating"] == true {
        arr(&data["sites"])
            .iter()
            .find(|new| !arr(&info["sites"]).iter().any(|old| old["id"] == new["id"]))
            .unwrap_or_else(|| site_for(data, s(&data["activeSiteId"])))
    } else {
        site_for(data, s(&st["siteId"]))
    };
    if matches!(op, "save" | "remove") || site["id"] != st["siteId"] {
        *st = site_state(site);
    } else if op == "track" {
        st["picked"] = site_state(site)["picked"].take();
        st["picker"] = json!(false);
    } else {
        st["key"] = json!("");
        st["waiting"] = json!(false);
        st["picker"] = json!(false);
        st["available"] = json!([]);
        st["picked"] = site_state(site)["picked"].take();
    }
    if matches!(op, "save" | "key") {
        st["notice"][section] = txt("saved");
    }
    effects.push(json!({"op":"info","data":data,"changed":true}));
    poll(st, effects);
}

pub fn update(info: &V, st: &mut V, action: &[V], event: &V, effects: &mut Vec<V>) {
    let arg = |i: usize| action.get(i).and_then(V::as_str).unwrap_or("");
    let id = arg(1);
    let site = site_for(info, s(&st["siteId"]));
    match arg(0) {
        "settings.saved" => saved(info, st, id, arg(2), event, effects),
        _ if st["busy"] != "" => (),
        "settings.back" => {
            abort_reads(effects);
            *st = V::Null;
            effects.push(json!({"op":"back"}));
        }
        "settings.new" | "settings.select" | "settings.cancel" => {
            if arg(0) == "settings.select" && st["creating"] != true && st["siteId"] == id {
                return;
            }
            abort_reads(effects);
            if arg(0) == "settings.new" {
                let previous = st["siteId"].take();
                *st = site_state(&V::Null);
                st["siteId"] = previous;
            } else {
                *st = site_state(if id.is_empty() {
                    site
                } else {
                    site_for(info, id)
                });
            }
        }
        "settings.help" => st["help"][id] = json!(st["help"][id] != true),
        "settings.form" => {
            st["form"][id] = event["value"].clone();
            st["notice"]["site"] = V::Null;
            st["confirm"] = json!(false);
        }
        "settings.auth" if st["form"]["auth"] != id => {
            abort_reads(effects);
            let mut next = site_state(site);
            next["form"] = st["form"].take();
            next["form"]["auth"] = json!(id);
            next["creating"] = st["creating"].take();
            *st = next;
        }
        "settings.input" => st[id] = event["value"].clone(),
        "settings.save" => write_request(info, st, "save", effects),
        "settings.action" => write_request(info, st, id, effects),
        "settings.focus" | "settings.poll" => {
            if st["refreshing"] == true || (arg(0) == "settings.poll" && st["waiting"] != true) {
                return;
            }
            st["refreshing"] = json!(true);
            effects.push(json!({"op":"call","name":"status","slot":"settings.refresh","body":{},"then":["settings.refreshed"]}));
        }
        "settings.refreshed" if st["refreshing"] == true => {
            st["refreshing"] = json!(false);
            let data = &event["data"];
            if data.is_object() && event["error"].is_null() {
                let latest = site_for(data, s(&st["siteId"]));
                if st["creating"] != true
                    && (latest["id"] != site["id"]
                        || latest["teamId"] != site["teamId"]
                        || !arr(&latest["projects"])
                            .iter()
                            .map(|p| &p["projectId"])
                            .eq(arr(&site["projects"]).iter().map(|p| &p["projectId"])))
                {
                    abort_reads(effects);
                    *st = site_state(latest);
                } else if st["waiting"] == true && latest["configured"] == true {
                    effects.push(json!({"op":"abort","slot":"settings.poll"}));
                    st["waiting"] = json!(false);
                    st["notice"]["mcp"] = V::Null;
                }
                effects.push(json!({"op":"info","data":data,"changed":false}));
            }
            poll(st, effects);
        }
        "settings.picker" if site["configured"] == true => {
            st["picker"] = json!(st["picker"] != true);
            if st["picker"] == true {
                load_projects(st, effects);
            } else {
                effects.push(json!({"op":"abort","slot":"settings.projects"}));
                st["loading"] = json!(false);
            }
        }
        "settings.load" if st["picker"] == true => load_projects(st, effects),
        "settings.loaded" if st["loading"] == true && st["siteId"] == id => {
            st["loading"] = json!(false);
            st["errors"]["load"] = event["error"].clone();
            st["available"] = event["data"]["projects"].clone();
            // Refresh known selections without dropping projects from another team.
            let mut picked = st["picked"].take();
            if let Some(rows) = picked.as_array_mut() {
                for p in rows {
                    if let Some(fresh) = arr(&st["available"])
                        .iter()
                        .find(|v| v["projectId"] == p["projectId"])
                    {
                        *p = fresh.clone();
                    }
                }
            }
            st["picked"] = picked;
        }
        "settings.check" => {
            let mut picked = st["picked"].take();
            if let Some(rows) = picked.as_array_mut() {
                if event["checked"] == true {
                    if !rows.iter().any(|p| p["projectId"] == id) {
                        if let Some(p) = arr(&st["available"]).iter().find(|p| p["projectId"] == id)
                        {
                            rows.push(p.clone());
                        }
                    }
                } else {
                    rows.retain(|p| p["projectId"] != id);
                }
            }
            st["picked"] = picked;
        }
        _ => (),
    }
}

use super::div as block;
fn button(class: &str, label: V, action: V, disabled: bool) -> V {
    el(
        "button",
        json!({"type":"button","className":class,"disabled":disabled,"onClick":action}),
        vec![label],
    )
}
fn submit(key: &str, disabled: bool) -> V {
    el(
        "button",
        json!({"type":"submit","className":"dso-primary","disabled":disabled}),
        vec![txt(key)],
    )
}
fn messages(st: &V, section: &str, nodes: &mut Vec<V>) {
    for (field, class, role) in [
        ("errors", "dso-error", "alert"),
        ("notice", "dso-meta", "status"),
    ] {
        let message = &st[field][section];
        if !s(message).is_empty() {
            nodes.push(el(
                "div",
                json!({"className":class,"role":role}),
                vec![message.clone()],
            ));
        }
    }
}
fn field(st: &V, key: &str, label: &str, placeholder: &str, help: &str) -> V {
    let mut labels = vec![txt(label)];
    if !help.is_empty() {
        let open = st["help"][key] == true;
        labels.push(el("span",json!({"className":"dso-help"}),vec![
            el("button",json!({"type":"button","className":"dso-help-btn","aria-label":tr("helpLabel"),
                "aria-expanded":open,"onClick":["settings.help",key]}),vec![json!("?")]),
            el("span",json!({"className":"dso-help-pop","role":"tooltip","data-open":if open {"1"} else {"0"}}),vec![txt(help)])
        ]));
    }
    block(
        "dso-row-field",
        vec![
            el("span", json!({"className":"dso-row-label"}), labels),
            el(
                "input",
                json!({"className":"dso-input","name":key,"type":"text","aria-label":tr(label),"placeholder":placeholder,
            "value":st["form"][key],"disabled":st["busy"] != "", "onChange":["settings.form",key]}),
                vec![],
            ),
        ],
    )
}

fn config_card(info: &V, st: &V, busy: bool) -> V {
    let creating = st["creating"] == true;
    let title = if creating { "newSite" } else { "siteConfig" };
    let chips = [("apiKey","authApiKey"),("mcp","authMcp")].iter().map(|&(id,label)| {
        let active = st["form"]["auth"] == id;
        el("button",json!({"key":id,"type":"button","className":"dso-chip","data-on":if active {"1"} else {"0"},
            "aria-pressed":active,"disabled":busy,"onClick":["settings.auth",id]}),vec![txt(label)])
    }).collect();
    let mut nodes = vec![
        block("dso-card-title", vec![txt(title)]),
        block(
            "dso-rows",
            vec![
                field(st, "name", "connectionName", &tr("siteNamePlaceholder"), ""),
                field(
                    st,
                    "baseUrl",
                    "fieldBaseUrl",
                    "https://ones.example.com",
                    "helpBaseUrl",
                ),
                field(st, "webUrl", "fieldWebUrl", "https://ones.cn", "helpWebUrl"),
                field(
                    st,
                    "proxy",
                    "fieldProxy",
                    "http://127.0.0.1:18888",
                    "helpProxy",
                ),
                block(
                    "dso-row-field",
                    vec![
                        el(
                            "span",
                            json!({"className":"dso-row-label"}),
                            vec![txt("fieldAuth")],
                        ),
                        block("dso-auth-choice", chips),
                    ],
                ),
            ],
        ),
    ];
    messages(st, "site", &mut nodes);
    let mut actions = vec![submit(
        if st["busy"] == "save" {
            "configSaving"
        } else {
            "configSave"
        },
        busy,
    )];
    if creating && !arr(&info["sites"]).is_empty() {
        actions.push(button(
            "dso-btn",
            txt("cancel"),
            json!(["settings.cancel"]),
            busy,
        ));
    } else if !creating && st["siteId"] != "default" && arr(&info["sites"]).len() > 1 {
        actions.push(button(
            "dso-btn dso-danger",
            txt(if st["confirm"] == true {
                "removeConfirm"
            } else {
                "removeSite"
            }),
            json!(["settings.action", "remove"]),
            busy,
        ));
    }
    nodes.push(block("dso-keyrow", actions));
    el(
        "form",
        json!({"className":"dso-card","method":"post","aria-label":tr(title),"onSubmit":["settings.save"]}),
        nodes,
    )
}

fn auth_card(site: &V, st: &V, busy: bool) -> V {
    let mcp = st["form"]["auth"] == "mcp";
    let authed = site["configured"] == true;
    let mut nodes = vec![
        block("dso-card-title", vec![txt("stepAuth")]),
        block(
            "dso-settings-note",
            vec![txt(if mcp { "mcpHint" } else { "apiKeyHint" })],
        ),
        block(
            "dso-status-line",
            vec![
                el(
                    "span",
                    json!({"className":"dso-status-dot","data-off":if authed {"0"} else {"1"}}),
                    vec![],
                ),
                if authed {
                    json!(format!("{} · {}", tr("authorized"), s(&site["masked"])))
                } else {
                    txt("notAuthorized")
                },
            ],
        ),
    ];
    let mut actions = vec![];
    if mcp {
        let key = if st["busy"] == "start" {
            "mcpStarting"
        } else if authed {
            "mcpReauth"
        } else {
            "mcpAuth"
        };
        actions.push(button(
            "dso-primary",
            txt(key),
            json!(["settings.action", "start"]),
            busy,
        ));
        if authed {
            actions.push(button(
                "dso-btn",
                txt("mcpLogout"),
                json!(["settings.action", "logout"]),
                busy,
            ));
        }
    } else {
        nodes.push(el("label",json!({"className":"dso-row-field"}),vec![
            el("span",json!({"className":"dso-row-label"}),vec![txt("apiKeyLabel")]),
            el("input",json!({"className":"dso-input","type":"password","placeholder":tr("keyPlaceholder"),
                "value":st["key"],"disabled":busy,"onChange":["settings.input","key"]}),vec![]) ]));
        actions.push(submit(
            if st["busy"] == "key" {
                "keySaving"
            } else {
                "keySave"
            },
            busy || s(&st["key"]).trim().is_empty(),
        ));
        if authed {
            actions.push(button(
                "dso-btn",
                txt("clear"),
                json!(["settings.action", "clear"]),
                busy,
            ));
        }
    }
    messages(st, if mcp { "mcp" } else { "key" }, &mut nodes);
    nodes.push(block("dso-keyrow", actions));
    if mcp {
        block("dso-card", nodes)
    } else {
        el(
            "form",
            json!({"className":"dso-card","method":"post","aria-label":tr("stepAuth"),"onSubmit":["settings.action","key"]}),
            nodes,
        )
    }
}

fn picker(st: &V, busy: bool) -> V {
    let mut nodes = vec![];
    if st["form"]["auth"] == "apiKey" {
        nodes.push(block("dso-picker-team",vec![
            el("input",json!({"className":"dso-input","type":"text","placeholder":tr("teamIdPlaceholder"),"aria-label":tr("teamIdPlaceholder"),
                "disabled":busy,"value":st["pickTeam"],"onChange":["settings.input","pickTeam"]}),vec![]),
            button("dso-btn",txt("loadProjects"),json!(["settings.load"]),busy)]));
    }
    let loading = st["loading"] == true;
    let error = !st["errors"]["load"].is_null();
    if error {
        messages(st, "load", &mut nodes);
    } else if loading || arr(&st["available"]).is_empty() {
        nodes.push(block(
            "dso-picker-note",
            vec![txt(if loading { "loading" } else { "noSiteProjects" })],
        ));
    } else {
        let ids: std::collections::HashSet<_> = arr(&st["picked"])
            .iter()
            .map(|p| s(&p["projectId"]))
            .collect();
        nodes.push(block("dso-picker-list",arr(&st["available"]).iter().map(|p| {
            let id = s(&p["projectId"]);
            el("label",json!({"key":id,"className":"dso-ms-item"}),vec![
                el("input",json!({"type":"checkbox","checked":ids.contains(id),"disabled":busy,"onChange":["settings.check",id]}),vec![]),
                el("span",json!({"className":"dso-ms-name"}),vec![json!(s(&p["name"]))]),
                el("span",json!({"className":"dso-ms-count"}),vec![json!(id)])])
        }).collect()));
    }
    messages(st, "track", &mut nodes);
    let action = if error {
        button("dso-btn", txt("retry"), json!(["settings.load"]), busy)
    } else {
        button(
            "dso-primary",
            txt(if st["busy"] == "track" {
                "configSaving"
            } else {
                "saveTracked"
            }),
            json!(["settings.action", "track"]),
            busy || loading,
        )
    };
    nodes.push(block("dso-keyrow", vec![action]));
    block("dso-picker", nodes)
}

fn tracked_card(site: &V, st: &V, busy: bool) -> V {
    let projects = arr(&site["projects"]);
    let authed = site["configured"] == true;
    let mut title = tr("trackedProjects");
    if !projects.is_empty() {
        title.push_str(&format!("（{}）", projects.len()));
    }
    let mut nodes = vec![block("dso-card-title", vec![json!(title)])];
    if !authed {
        nodes.push(block(
            "dso-settings-note",
            vec![txt(if st["form"]["auth"] == "mcp" {
                "mcpNeedAuthFirst"
            } else {
                "apiKeyNeedFirst"
            })],
        ));
    }
    let open = st["picker"] == true && authed;
    nodes.push(block(
        "dso-keyrow",
        vec![button(
            "dso-primary",
            if open {
                txt("collapse")
            } else {
                json!(format!("+ {}", tr("pickProjects")))
            },
            json!(["settings.picker"]),
            busy || !authed,
        )],
    ));
    if projects.is_empty() {
        nodes.push(block("dso-settings-note", vec![txt("noTrackedProjects")]));
    } else {
        nodes.push(block("dso-tracked",projects.iter().map(|p| {
            let id = s(&p["projectId"]);
            let name = [s(&p["name"]),s(&p["projectKey"]),id].into_iter().find(|v| !v.is_empty()).unwrap_or("");
            el("div",json!({"className":"dso-tracked-row","key":p["ref"].as_str().unwrap_or(id)}),vec![
                el("span",json!({"className":"dso-tracked-name","title":id}),vec![json!(name)]),
                el("span",json!({"className":"dso-tracked-meta"}),vec![json!(id)])])
        }).collect()));
    }
    if open {
        nodes.push(picker(st, busy));
    }
    block(
        if authed {
            "dso-card"
        } else {
            "dso-card is-locked"
        },
        nodes,
    )
}

pub fn view(info: &V, st: &V, closable: bool) -> V {
    let busy = st["busy"] != "";
    let creating = st["creating"] == true;
    let head = block(
        "dso-settings-head",
        vec![
            button(
                "dso-btn",
                json!(format!("← {}", tr("back"))),
                json!(["settings.back"]),
                busy || !closable,
            ),
            el("h2", json!({}), vec![txt("settings")]),
            el("span", json!({"className":"dso-grow"}), vec![]),
            button(
                "dso-btn",
                json!(format!("+ {}", tr("addSite"))),
                json!(["settings.new"]),
                busy,
            ),
        ],
    );
    let mut nav = vec![block("dso-nav-title", vec![txt("siteList")])];
    for entry in arr(&info["sites"]) {
        let active = !creating && entry["id"] == st["siteId"];
        let name = [s(&entry["name"]), s(&entry["baseUrl"])]
            .into_iter()
            .find(|v| !v.is_empty())
            .map_or_else(|| txt("unnamed"), |v| json!(v));
        nav.push(el("button",json!({"type":"button","key":entry["id"],"className":if active {"dso-site-item is-on"} else {"dso-site-item"},
            "disabled":busy,"onClick":["settings.select",entry["id"]]}),vec![
            el("span",json!({"className":"dso-site-dot","data-off":if entry["configured"] == true {"0"} else {"1"}}),vec![]),
            el("span",json!({"className":"dso-site-name","title":entry["baseUrl"]}),vec![name]),
            el("span",json!({"className":"dso-site-auth"}),vec![json!(if entry["auth"] == "mcp" {"MCP"} else {"Key"})]) ]));
    }
    let mut cards = vec![config_card(info, st, busy)];
    if creating {
        nav.push(block(
            "dso-site-item is-on",
            vec![
                el(
                    "span",
                    json!({"className":"dso-site-dot","data-off":"1"}),
                    vec![],
                ),
                el(
                    "span",
                    json!({"className":"dso-site-name"}),
                    vec![txt("newSite")],
                ),
                el(
                    "span",
                    json!({"className":"dso-site-auth"}),
                    vec![txt("draft")],
                ),
            ],
        ));
    } else {
        let site = site_for(info, s(&st["siteId"]));
        cards.push(auth_card(site, st, busy));
        cards.push(tracked_card(site, st, busy));
    }
    block(
        "dso-root dso-settings",
        vec![
            head,
            block(
                "dso-settings-body",
                vec![
                    el("aside", json!({"className":"dso-settings-nav"}), nav),
                    el("section", json!({"className":"dso-settings-pane"}), cards),
                ],
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dispatch(info: &V, st: &mut V, action: V, event: V) -> Vec<V> {
        let mut effects = Vec::new();
        update(info, st, arr(&action), &event, &mut effects);
        effects
    }

    #[test]
    fn leaving_cancels_reads_and_discards_draft_key() {
        let info = json!({"sites":[{"id":"default"},{"id":"b"}]});
        let mut st = init(&info);
        dispatch(
            &info,
            &mut st,
            json!(["settings.input", "key"]),
            json!({"value":"draft"}),
        );
        dispatch(&info, &mut st, json!(["settings.select", "b"]), V::Null);
        assert_eq!(st["key"], "");
        let read = dispatch(&info, &mut st, json!(["settings.focus"]), V::Null);
        assert!(dispatch(&info, &mut st, json!(["settings.focus"]), V::Null).is_empty());
        let back = dispatch(&info, &mut st, json!(["settings.back"]), V::Null);
        assert!(back.contains(&json!({"op":"abort","slot":read[0]["slot"]})));
        assert!(dispatch(
            &info,
            &mut st,
            read[0]["then"].clone(),
            json!({"data":info})
        )
        .is_empty());
    }

    #[test]
    fn mcp_poll_stops_on_passive_authorization() {
        let mut info = json!({"sites":[{"id":"default","auth":"mcp","configured":false}]});
        let mut st = init(&info);
        let start = dispatch(&info, &mut st, json!(["settings.action", "start"]), V::Null);
        let result = dispatch(
            &info,
            &mut st,
            start.last().unwrap()["then"].clone(),
            json!({"data":{"authorizationUrl":"https://example.com/authorize"}}),
        );
        assert_eq!(result[0]["op"], "open");
        assert_eq!(result[1]["delay"], 2000);
        let read = dispatch(&info, &mut st, result[1]["then"].clone(), V::Null);
        info["sites"][0]["configured"] = json!(true);
        let result = dispatch(
            &info,
            &mut st,
            read[0]["then"].clone(),
            json!({"data":info}),
        );
        assert_eq!(st["waiting"], false);
        assert!(result
            .iter()
            .any(|e| e["op"] == "info" && e["changed"] == false));
        assert!(!result.iter().any(|e| e["op"] == "timer"));
    }
}

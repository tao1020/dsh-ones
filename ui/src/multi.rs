use super::*;

// One open popup per panel (each panel has its own Wasm instance).
thread_local! { static POP: RefCell<V> = const { RefCell::new(V::Null) }; }

pub fn hide() {
    POP.set(V::Null)
}

pub fn event(a: &[V], e: &V, fx: &mut Vec<V>) -> Option<(Vec<V>, V)> {
    POP.with_borrow_mut(|pop| {
        match s(&a[0]) {
            "pop.open" => {
                let num = |k: &str| e[k].as_f64().unwrap_or_default();
                let width = 280f64.min((num("width") - 16.).max(100.));
                let x = num("left").min(num("width") - width - 8.).max(8.);
                let below = num("height") - num("bottom") - 8.;
                let above = num("top") - 8.;
                let up = below < 260. && above > below;
                let available = if up { above } else { below };
                let mut style =
                    json!({"left":x, "width":width, "maxHeight":(available-4.).clamp(60.,350.)});
                if up {
                    style["bottom"] = json!(num("height") - num("top") + 4.)
                } else {
                    style["top"] = json!(num("bottom") + 4.)
                }
                *pop = json!({"id":a[1], "q":"", "style":style});
                fx.push(json!({"op":"remember", "id":"popup"}));
                fx.push(json!({"op":"focus", "selector":".dso-ms-pop input[type=search]"}));
            }
            "pop.search" => pop["q"] = e["value"].clone(),
            "pop.key" if e["key"] != "Escape" => (),
            "pop.close" | "pop.key" => {
                hide_popup(pop, fx);
            }
            "pop.change" => {
                let value = a
                    .get(2)
                    .map_or_else(|| json!([]), |id| filters::toggle(&pop["selected"], id));
                return Some((arr(&a[1]).to_vec(), json!({"value":value})));
            }
            _ => (),
        }
        None
    })
}

fn hide_popup(pop: &mut V, fx: &mut Vec<V>) {
    *pop = V::Null;
    fx.push(json!({"op":"stop"}));
    fx.push(json!({"op":"restore", "id":"popup"}));
}

fn options(groups: &V, selected: &[V], action: &V, query: &str) -> V {
    let q = query.trim().to_lowercase();
    let mut list = vec![];
    for group in arr(groups) {
        let mut label = s(&group["label"]);
        for opt in arr(&group["options"]) {
            let id = &opt["id"];
            let name = s(&opt["name"]);
            if !q.is_empty()
                && !name.to_lowercase().contains(&q)
                && !s(id).to_lowercase().contains(&q)
            {
                continue;
            }
            if !label.is_empty() {
                list.push(div("dso-ms-group", vec![json!(label)]));
                label = "";
            }
            let checkbox = el(
                "input",
                json!({
                    "type":"checkbox", "checked":selected.contains(id),
                    "onChange":["pop.change", action, id]
                }),
                vec![],
            );
            list.push(el(
                "label",
                json!({"className":"dso-ms-item"}),
                vec![
                    checkbox,
                    span("dso-ms-name", json!(name)),
                    span("dso-ms-count", json!(opt["count"].as_u64())),
                ],
            ));
        }
    }
    if list.is_empty() {
        list.push(div("dso-empty", vec![txt("emptyOptions")]))
    }
    div("dso-ms-list", list)
}

pub fn multi(id: &str, placeholder: &str, groups: V, selected: &V, disabled: bool, action: V) -> V {
    let sel = arr(selected);
    let labels: Vec<_> = sel
        .iter()
        .map(|v| {
            arr(&groups)
                .iter()
                .flat_map(|g| arr(&g["options"]))
                .find(|o| o["id"] == *v)
                .map(|o| s(&o["name"]))
                .unwrap_or(s(v))
        })
        .collect();
    let title = if labels.is_empty() {
        placeholder.to_string()
    } else {
        format!("{placeholder}: {}", labels.join(", "))
    };
    let caption = match labels.len() {
        0 => placeholder.to_string(),
        1 | 2 => labels.join(", "),
        n => format!("{} +{}", labels[..2].join(", "), n - 2),
    };
    let class = if sel.is_empty() {
        "dso-ms-btn"
    } else {
        "dso-ms-btn dso-ms-on"
    };
    POP.with_borrow_mut(|pop| {
        let open = pop["id"] == id && !disabled;
        let mut children = vec![el(
            "button",
            json!({
                "type":"button", "className":class, "disabled":disabled, "aria-label":title,
                "title":title, "aria-expanded":open, "onClick":["pop.open",id]
            }),
            vec![
                span("dso-ms-label", json!(caption)),
                span("dso-ms-caret", json!("▼")),
            ],
        )];
        if open {
            // Keep one selection snapshot, not a copy in every checkbox handler.
            pop["selected"] = selected.clone();
            let search = el(
                "input",
                json!({
                    "className":"dso-search", "type":"search", "placeholder":txt("findOption"),
                    "aria-label":txt("findOption"), "value":pop["q"], "onChange":["pop.search"]
                }),
                vec![],
            );
            let clear = btn("clearSel", json!(["pop.change", action]));
            children.push(el(
                "div",
                json!({"className":"dso-ms-backdrop", "onClick":["pop.close"]}),
                vec![],
            ));
            children.push(el(
                "div",
                json!({
                    "className":"dso-ms-pop", "style":pop["style"], "onKeyDown":["pop.key"]
                }),
                vec![
                    div("dso-ms-actions", vec![search, clear]),
                    options(&groups, sel, &action, s(&pop["q"])),
                ],
            ));
        }
        div("dso-ms", children)
    })
}

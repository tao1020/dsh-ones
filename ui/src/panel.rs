use super::*;

#[derive(Default)]
pub struct Panel {
    info: V,
    pub scopes: V,
    settings: V,
    detail: V,
    menu: V,
    toast: V,
    pub single: V,
    pub combined: V,
    pub explicit: bool,
    pub agg: bool,
    pub switching: bool,
    pub meta: V,
    meta_error: V,
    pub data: V,
    pub order: String,
    pub indices: Vec<table::Index>,
    pub revision: u32,
    pub loading: bool,
    invalid: bool,
    error: V,
    key: String,
    pub cached: bool,
}
fn normalize(mut v: V) -> V {
    if v.is_object() && !v["sites"].is_array() {
        let mut proj = v.clone();
        proj["ref"] = json!("default:p-default");
        proj["id"] = json!("p-default");
        proj["siteId"] = json!("default");
        proj["label"] = json!(["name", "projectKey", "projectId", "baseUrl"]
            .iter()
            .map(|&k| s(&v[k]))
            .find(|x| !x.is_empty())
            .unwrap_or_default());
        let mut site = v.clone();
        site["id"] = json!("default");
        site["auth"] = json!("apiKey");
        site["projects"] = json!([proj]);
        v["activeId"] = proj["ref"].clone();
        v["activeSiteId"] = json!("default");
        v["connections"] = json!([proj]);
        v["sites"] = json!([site]);
    }
    v
}
fn abort(slot: &str) -> V {
    json!({"op":"abort","slot":slot})
}
fn alert(text: V) -> V {
    el(
        "div",
        json!({"className":"dso-error","role":"alert"}),
        vec![text],
    )
}
impl Panel {
    pub fn active(&self) -> &str {
        self.info["activeId"]
            .as_str()
            .unwrap_or_else(|| s(&self.info["connections"][0]["ref"]))
    }
    pub fn current(&self) -> &V {
        if self.agg {
            &self.combined
        } else {
            &self.single
        }
    }
    fn ready(&self) -> bool {
        self.info["configured"] == true
            && self.info["connectionConfigured"] != false
            && ["baseUrl", "teamId", "projectId"]
                .iter()
                .all(|&k| !s(&self.info[k]).is_empty())
    }
    fn set_info(&mut self, info: V) {
        let info = normalize(info);
        if !self.info.is_null() && info["activeId"] != self.info["activeId"] {
            for k in ["types", "owners", "modules", "statuses"] {
                self.single[k] = json!([])
            }
            cache::write(cache::FILTERS, &self.single.to_string());
        }
        self.scopes = json!({});
        for c in arr(&info["connections"]) {
            self.scopes[s(&c["ref"])] = c["cacheScope"].clone()
        }
        self.info = info;
    }
    fn reset_data(&mut self) {
        self.meta = V::Null;
        self.meta_error = V::Null;
        self.data = V::Null;
        self.menu = V::Null;
        self.key.clear();
        self.error = V::Null;
        multi::hide();
        table::rebuild(self);
    }
    fn meta_request(&mut self, fx: &mut Vec<V>) {
        self.meta_error = V::Null;
        if self.agg && self.detail.is_null() {
            fx.push(abort("meta"));
            self.meta = V::Null;
            return;
        }
        let cid = self.detail["target"]["connectionId"]
            .as_str()
            .unwrap_or_else(|| self.active());
        fx.push(json!({"op":"call","slot":"meta","name":"meta","body":{"connectionId":cid,"cacheScope":self.scopes[cid]},"then":["meta"]}));
    }
    fn list_request(&mut self, fx: &mut Vec<V>) {
        self.error = V::Null;
        self.menu = V::Null;
        let Some(body) = filters::request(self) else {
            self.invalid = true;
            self.loading = false;
            fx.push(abort("list"));
            return;
        };
        self.invalid = false;
        self.loading = true;
        self.cached = false;
        self.key = cache::list_key(&body);
        let cached = cache::list(&self.key);
        if !cached.is_null() {
            self.cached = true;
            self.replace(cached)
        }
        fx.push(json!({"op":"call","name":if self.agg{"aggregate"}else{"list"},"slot":"list","delay":220,"body":body,"then":["loaded"]}));
    }
    fn replace(&mut self, v: V) {
        let different = self.data["items"] != v["items"] || self.data["groups"] != v["groups"];
        self.data = v;
        if different {
            table::rebuild(self)
        }
    }
    fn loaded(&mut self, e: &mut V) {
        self.loading = false;
        if e["error"].is_string() {
            self.error = e["error"].take();
            let invalid = matches!(e["status"].as_u64(), Some(401 | 403 | 404 | 409 | 428));
            if invalid {
                cache::save_list(&self.key, &V::Null)
            }
            if invalid || !self.cached {
                self.replace(V::Null)
            }
            return;
        }
        let mut v = e["data"].take();
        if !self.agg {
            if !v.is_object() {
                v = json!({})
            }
            v.as_object_mut().unwrap().retain(|k, _| {
                matches!(
                    k.as_str(),
                    "items" | "owners" | "modules" | "warnings" | "query"
                )
            });
            for k in ["items", "owners", "modules", "warnings"] {
                if !v[k].is_array() {
                    v[k] = json!([])
                }
            }
            cache::save_list(&self.key, &v);
        }
        self.replace(v);
    }
    fn start(&mut self, fx: &mut Vec<V>) {
        if !self.ready() {
            self.settings = settings::init(&self.info);
            return;
        }
        self.meta_request(fx);
        self.list_request(fx)
    }
    fn open(&mut self, cid: &str, id: &str, fx: &mut Vec<V>) {
        if self.scopes.get(cid).is_none() || table::item(self, cid, id).is_none() {
            return;
        }
        multi::hide();
        self.menu = V::Null;
        let t = json!({"connectionId":cid,"id":id,"cacheScope":self.scopes[cid]});
        self.detail = detail::init(&t, &cache::detail(&t), fx);
        if self.agg {
            self.meta_request(fx)
        }
        fx.push(json!({"op":"focus","selector":".dso-drawer"}));
    }
    fn menu_action(&mut self, k: &str, fx: &mut Vec<V>) {
        let m = self.menu.take();
        let i = &m["item"];
        match k {
            "view" => self.open(s(&m["cid"]), s(&i["id"]), fx),
            "open" => fx.push(json!({"op":"open","url":i["url"]})),
            "url" | "ref" | "key" | "title" => {
                let label = match k {
                    "url" => "copiedUrl",
                    "key" => "copiedKey",
                    "title" => "copiedTitle",
                    _ => "copied",
                };
                fx.push(json!({"op":"copy","text":if k=="ref"{build_ref(i)}else{s(&i[k]).to_string()},"then":["copied",label]}));
            }
            _ => (),
        }
    }
    fn update(&mut self, a: &[V], e: &mut V, fx: &mut Vec<V>) {
        let action = a.first().map(s).unwrap_or_default();
        let arg = a.get(1).map(s).unwrap_or_default();
        match action {
            "init" => {
                self.single = filters::restored();
                self.combined = filters::defaults(true);
                self.agg = cache::read(cache::MODE) == "aggregate";
                self.set_info(e["initialInfo"].take());
                self.loading = true;
                if !self.info.is_null() && !self.ready() {
                    self.settings = settings::init(&self.info)
                }
            }
            "mount" if !self.settings.is_null() => settings::update(
                &self.info,
                &mut self.settings,
                &[json!("settings.focus")],
                e,
                fx,
            ),
            "mount" => fx.push(
                json!({"op":"call","slot":"status","name":"status","body":{},"then":["status"]}),
            ),
            "status" | "switched" => {
                self.switching = false;
                self.loading = false;
                if e["error"].is_string() {
                    if action == "switched" {
                        self.start(fx)
                    }
                    self.error = e["error"].take();
                    return;
                }
                self.set_info(e["data"].take());
                self.reset_data();
                self.settings = V::Null;
                self.start(fx)
            }
            _ if action.starts_with("settings.") => {
                if !self.settings.is_null() {
                    settings::update(&self.info, &mut self.settings, a, e, fx)
                }
            }
            _ if !self.settings.is_null() || self.switching => (),
            "loaded" => self.loaded(e),
            "meta" => {
                self.meta = e["data"].take();
                self.meta_error = e["error"].take()
            }
            "retryMeta" => self.meta_request(fx),
            _ if action.starts_with("pop.") => {
                if let Some((action, mut event)) = multi::event(a, e, fx) {
                    self.update(&action, &mut event, fx)
                }
            }
            _ if action.starts_with("detail.") => detail::update(&mut self.detail, a, e, fx),
            _ if !self.detail.is_null() => (),
            "settings" => {
                if !self.info.is_null() {
                    fx.extend([abort("status"), abort("list"), abort("meta")]);
                    multi::hide();
                    self.menu = V::Null;
                    self.settings = settings::init(&self.info)
                }
            }
            "refresh" => {
                if self.info.is_null() {
                    self.update(&[json!("mount")], e, fx)
                } else {
                    self.start(fx)
                }
            }
            "mode" => {
                self.agg = !self.agg;
                cache::write(cache::MODE, if self.agg { "aggregate" } else { "single" });
                self.reset_data();
                if self.ready() {
                    self.start(fx)
                }
            }
            "switch" if arg != self.active() => {
                self.switching = true;
                self.menu = V::Null;
                multi::hide();
                fx.extend([abort("status"),abort("meta"),abort("list"),json!({"op":"call","name":"active","slot":"switch","body":{"connectionId":arg},"then":["switched"]})])
            }
            "filter" => {
                filters::update(self, a, e);
                if self.ready() {
                    self.list_request(fx)
                }
            }
            "order" => {
                self.order = s(&e["value"]).to_string();
                table::rebuild(self)
            }
            "row.key" if !matches!(s(&e["key"]), "Enter" | " ") => (),
            "row.menu" | "row" | "row.key" => {
                let id = s(&a[2]);
                let Some(i) = table::item(self, arg, id) else {
                    return;
                };
                fx.push(json!({"op":"remember","id":"row"}));
                if action != "row" {
                    fx.push(json!({"op":"prevent"}))
                }
                if action == "row.menu" {
                    let pos = |coord: &str, dim: &str, limit: f64| {
                        e[coord]
                            .as_f64()
                            .unwrap_or_default()
                            .min((e[dim].as_f64().unwrap_or_default() - limit).max(8.))
                    };
                    self.menu = json!({"item":i,"cid":arg,"style":{"left":pos("x","width",200.),"top":pos("y","height",240.)}})
                } else {
                    self.open(arg, id, fx)
                }
            }
            "menu" => self.menu_action(arg, fx),
            "copied" => {
                self.toast = txt(if e["ok"] == true { arg } else { "copyFailed" });
                fx.push(json!({"op":"timer","slot":"toast","delay":2000,"then":["clearToast"]}))
            }
            "clearToast" => self.toast = V::Null,
            "prevent" => fx.push(json!({"op":"prevent"})),
            _ => (),
        }
    }
    pub fn dispatch(&mut self, a: &[V], e: &mut V) -> V {
        let mut effects = vec![];
        self.update(a, e, &mut effects);
        let mut fx = vec![];
        for mut effect in effects {
            match s(&effect["op"]) {
                "back" => self.start(&mut fx),
                "info" => {
                    let clear = effect["changed"] == true
                        || self.info["connections"] != effect["data"]["connections"]
                        || self.info["activeId"] != effect["data"]["activeId"];
                    self.set_info(effect["data"].take());
                    if clear {
                        cache::invalidate("");
                        self.reset_data()
                    }
                }
                "closeDetail" => {
                    self.detail = V::Null;
                    multi::hide();
                    fx.push(abort("detail.read"));
                    if self.agg {
                        fx.push(abort("meta"));
                        self.meta = V::Null;
                        self.meta_error = V::Null
                    }
                    fx.push(json!({"op":"restore","id":"row"}))
                }
                "detailCache" => cache::save_detail(&effect["target"], &effect["data"]),
                "changed" => {
                    cache::invalidate(s(&self.detail["target"]["connectionId"]));
                    self.list_request(&mut fx)
                }
                _ => fx.push(effect),
            }
        }
        let mut res = json!({"settings":!self.settings.is_null(),"menu":!self.menu.is_null()});
        res["effects"] = V::Array(fx);
        res["view"] = self.view();
        res
    }
    fn view(&self) -> V {
        if !self.settings.is_null() {
            return settings::view(&self.info, &self.settings, self.ready());
        }
        let locked = self.switching || !self.detail.is_null();
        let mut counter = format!("{} {}", table::count(self), tr("items"));
        if self.loading {
            counter.push_str(" · ");
            counter.push_str(&tr("refreshing"))
        }
        let mut children = vec![div(
            "dso-head",
            vec![
                el("h2", json!({}), vec![txt("title")]),
                el(
                    "span",
                    json!({"className":"dso-count","role":"status"}),
                    vec![json!(counter)],
                ),
                span("dso-grow", V::Null),
                el(
                    "button",
                    json!({"type":"button","className":"dso-chip","disabled":locked,"data-on":if self.agg{"1"}else{"0"},"title":txt("aggHint"),"onClick":["mode"]}),
                    vec![txt(if self.agg {
                        "modeSingle"
                    } else {
                        "modeAggregate"
                    })],
                ),
                btn("refresh", json!(["refresh"])),
                el(
                    "button",
                    json!({"className":"dso-btn","disabled":locked,"type":"button","onClick":["settings"]}),
                    vec![txt("settings")],
                ),
            ],
        )];
        if !self.agg {
            let mut tabs = vec![];
            for site in arr(&self.info["sites"]) {
                for (idx, c) in arr(&site["projects"]).iter().enumerate() {
                    let on = c["ref"] == self.active();
                    let mut tab = vec![
                        el(
                            "span",
                            json!({"className":"dso-tab-dot","data-off":if c["configured"]==true{"0"}else{"1"}}),
                            vec![],
                        ),
                        json!(s(&c["label"])),
                    ];
                    if idx == 0 && arr(&self.info["sites"]).len() > 1 {
                        tab.push(span("dso-tab-site", json!(s(&site["name"]))))
                    }
                    tabs.push(el("button",json!({"key":c["ref"],"type":"button","className":"dso-tab","role":"tab","disabled":locked,"data-on":if on{"1"}else{"0"},"aria-selected":on,"title":c["baseUrl"],"onClick":["switch",c["ref"]]}),tab))
                }
            }
            children.push(el(
                "div",
                json!({"className":"dso-tabs","role":"tablist","aria-label":txt("allConnections")}),
                tabs,
            ))
        }
        children.extend(filters::view(self));
        let warning = if self.meta_error.is_string() {
            el(
                "div",
                json!({"className":"dso-error","role":"alert"}),
                vec![
                    txt("metaError"),
                    json!(": "),
                    self.meta_error.clone(),
                    btn("retryLoad", json!(["retryMeta"])),
                ],
            )
        } else {
            V::Null
        };
        children.push(if self.error.is_string() {
            alert(self.error.clone())
        } else {
            V::Null
        });
        children.push(if self.invalid {
            alert(txt("invalidRange"))
        } else {
            table::view(self)
        });
        if self.detail.is_null() {
            children.push(warning)
        } else {
            children.push(detail::view(&self.detail, &self.meta, warning))
        }
        children.push(table::menu(&self.menu));
        if !self.toast.is_null() {
            children.push(div("dso-toast", vec![self.toast.clone()]))
        }
        div("dso-root", children)
    }
}

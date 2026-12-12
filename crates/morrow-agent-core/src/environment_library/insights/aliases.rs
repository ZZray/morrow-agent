//! Explicit, scoped aliases. Never turn a coincidental co-mention into an alias.
use super::{identity, norm, Conflict, Document, Entity, Kind, Profile, View};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn collect(text: &str, out: &mut BTreeSet<String>) {
    for part in text.split([',', '，', '、', ';', '；', '|']).take(12) {
        let name = norm(part.trim_matches([' ', '@', '"', '“', '”', '`', '。']));
        if (2..=64).contains(&name.len())
            && name.chars().count() >= 2
            && name.chars().all(|c| c.is_alphanumeric() || " ._-".contains(c))
            && !matches!(name.as_str(), "无" | "没有" | "无别名" | "未设置" | "none" | "unknown" | "暂无")
        {
            out.insert(name);
        }
    }
}

pub(super) fn split_label<'a>(value: &'a str, out: &mut BTreeSet<String>) -> &'a str {
    if let Some((head, inner)) = value.strip_suffix([')', '）']).and_then(|s| s.split_once(['(', '（'])) {
        for prefix in ["别名", "又名", "简称", "原名", "曾用名", "昵称", "alias ", "aka ", "@"] {
            if let Some(tail) = inner.trim().strip_prefix(prefix) {
                collect(tail.trim_start_matches([' ', ':', '：']), out);
                return head.trim();
            }
        }
    }
    value
}

// Natural names must be positive assertions about the single typed subject.
// Reject embedded quotes, plans and arbitrary nickname-like substrings.
pub(super) fn statement(clause: &str, p: &mut Profile, title: &[Entity], local: bool) {
    let Some(subject) = p.labels.values().next().or_else(|| title.first()) else { return };
    if subject.kind == Kind::Named || p.labels.len() > 1 {
        return;
    }
    let clause = clause.trim().trim_end_matches('.');
    let folded = clause.to_ascii_lowercase();
    let mut candidate = None;
    for marker in [
        "又叫",
        "又名",
        "也叫",
        "俗称",
        "简称为",
        "简称",
        "别名是",
        "绰号是",
        "现在改叫",
        "改叫",
        "改称",
        " is also known as ",
        " is nicknamed ",
        " also goes by ",
        " is now called ",
    ] {
        if let Some(pos) = folded.find(marker) {
            let left = clause[..pos].trim().trim_end_matches('的');
            if !super::links::own_clause(left, p, title, local) {
                return;
            }
            candidate = Some((
                &clause[pos + marker.len()..],
                matches!(marker, "现在改叫" | "改叫" | "改称" | " is now called "),
            ));
            break;
        }
    }
    if candidate.is_none() && local {
        let pronouns: &[&str] =
            if subject.kind == Kind::Person { &["他", "她", "him ", "her "] } else { &["它", "it "] };
        let phrase = ["大家平时都叫", "大家都叫", "平时都叫", "我们都叫", "我们叫", "平时叫", "we call "]
            .iter()
            .find_map(|word| folded.strip_prefix(word));
        if let Some(rest) = phrase {
            candidate = pronouns.iter().find_map(|word| rest.strip_prefix(word)).map(|tail| (tail, false));
        }
    }
    let Some((tail, changed)) = candidate else { return };
    let name = tail.split(['，', ',']).next().unwrap_or_default().trim();
    if name.is_empty()
        || name.contains(['、', ';', '；', '|'])
        || name.ends_with(['吗', '呢', '吧', '了'])
        || [
            "如果", "也许", "不是", "还是", "是否", "或者", "可能", "计划", "应该", "的话", "因为", "以前", "暂定",
            "好像", "据说", " and ", " or ",
        ]
        .iter()
        .any(|word| name.contains(word))
        || name.split_whitespace().count() > 4
    {
        return;
    }
    let mut names = BTreeSet::new();
    collect(name, &mut names);
    if names.len() == 1 {
        if changed {
            p.aliases.clear();
        }
        p.aliases.extend(names);
        p.corrected |= changed;
    }
}

struct Binding {
    entity: Entity,
    source: usize,
    effective: Option<i64>,
    active: bool,
}

#[derive(Default)]
pub(super) struct Book {
    entries: BTreeMap<String, Vec<Binding>>,
    primary: BTreeMap<String, Vec<(Kind, usize)>>,
}

fn present(text: &str, name: &str) -> bool {
    text.match_indices(name).any(|(start, _)| {
        let part = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-');
        !name.is_ascii() || (!text[..start].ends_with(part) && !text[start + name.len()..].starts_with(part))
    })
}

impl Book {
    pub(super) fn current(profiles: &[Profile], docs: &[Document<'_>], now: i64, complete: bool) -> Self {
        let mut groups = BTreeMap::new();
        for (i, p) in profiles.iter().enumerate() {
            if p.facts.contains_key("别名")
                && !p.invalid
                && !p.effective.is_some_and(|t| t > now)
                && docs[i].status != "draft"
            {
                if let Some(e) = p.subject.as_ref().filter(|e| e.kind != Kind::Named && p.labels.len() <= 1) {
                    groups.entry(identity(e)).or_insert_with(Vec::new).push(i);
                }
            }
        }
        let mut book = Self::default();
        for (i, p) in profiles.iter().enumerate() {
            if p.invalid
                || p.withdrawn
                || p.effective.is_some_and(|t| t > now)
                || p.expires.is_some_and(|t| t <= now)
                || docs[i].status == "draft"
            {
                continue;
            }
            for e in p.subjects().filter(|e| e.kind != Kind::Named) {
                book.primary.entry(norm(&e.name)).or_default().push((e.kind, i));
            }
        }
        for group in groups.values() {
            let order = |&i: &usize| {
                let p = &profiles[i];
                (p.corrected && p.effective.is_none(), p.effective, p.corrected)
            };
            let best = group.iter().map(order).max().unwrap();
            let current =
                group.iter().filter(|i| order(i) == best).map(|&i| &profiles[i].aliases).collect::<BTreeSet<_>>();
            for &i in group {
                let p = &profiles[i];
                let entity = p.subject.as_ref().unwrap();
                for alias in &p.aliases {
                    if entity.name.eq_ignore_ascii_case(alias) {
                        continue;
                    }
                    book.entries.entry(alias.clone()).or_default().push(Binding {
                        entity: entity.clone(),
                        source: i,
                        effective: p.effective,
                        active: complete
                            && current.len() == 1
                            && order(&i) == best
                            && !p.withdrawn
                            && !p.expires.is_some_and(|t| t <= now),
                    });
                }
            }
        }
        book
    }

    // One hop only. Never move an old report or edge to the current owner
    // of a recycled name, even after the first binding expires.
    pub(super) fn canonical(&self, e: &Entity, record: bool, when: Option<i64>) -> Option<Entity> {
        let Some(all) = self.entries.get(&norm(&e.name)) else { return Some(e.clone()) };
        let eligible = |b: &&Binding| e.kind == Kind::Named || e.kind == b.entity.kind;
        if !all.iter().any(|b| eligible(&b)) {
            return Some(e.clone());
        }
        let first = all.iter().filter(eligible).find(|b| b.active)?;
        if all.iter().filter(eligible).any(|b| (b.active || record) && identity(&b.entity) != identity(&first.entity))
            || record && matches!((when,first.effective),(Some(t),Some(start)) if t<start)
            || self
                .entries
                .get(&norm(&first.entity.name))
                .is_some_and(|others| others.iter().any(|b| b.entity.kind == first.entity.kind))
        {
            return None;
        }
        Some(first.entity.clone())
    }

    pub(super) fn witness(&self, alias: &Entity, owner: &Entity, visible: &[bool]) -> Option<usize> {
        self.entries
            .get(&norm(&alias.name))?
            .iter()
            .find(|b| b.active && visible[b.source] && identity(&b.entity) == identity(owner))
            .map(|b| b.source)
    }

    pub(super) fn canonicalize(&self, profiles: &mut [Profile]) {
        if self.entries.is_empty() {
            return;
        }
        for p in profiles {
            let mut bad = false;
            for e in p.subject.iter_mut().chain(p.labels.values_mut()) {
                match self.canonical(e, true, p.effective) {
                    Some(real) => *e = real,
                    None => bad = true,
                }
            }
            // An ambiguous record cannot retire any other fact.
            if bad {
                p.withdrawn = true;
                p.subject = None;
                p.labels.clear();
            }
        }
    }

    pub(super) fn resolve(
        &self,
        text: &str,
        found: &mut Vec<Entity>,
        scope: &[Entity],
        view: &mut View,
        docs: &[Document<'_>],
    ) -> bool {
        if text.is_empty() {
            return true;
        }
        let lower = text.to_ascii_lowercase();
        for name in self.entries.keys() {
            if found.len() >= 32 {
                break;
            }
            if present(&lower, name) && !found.iter().any(|e| e.name.eq_ignore_ascii_case(name)) {
                found.push(Entity { kind: Kind::Named, name: name.clone() });
            }
        }
        // Keep a short name only when it occurs outside a longer name too.
        if found.len() > 1 && found.iter().any(|e| !e.name.is_ascii()) {
            let names = found.iter().map(|e| e.name.to_ascii_lowercase()).collect::<Vec<_>>();
            found.retain(|e| {
                if e.name.is_ascii() {
                    return true;
                }
                let short = e.name.to_ascii_lowercase();
                lower.match_indices(&short).any(|(start, _)| {
                    !names.iter().any(|long| {
                        long.len() > short.len()
                            && long.match_indices(&short).any(|(at, _)| {
                                start
                                    .checked_sub(at)
                                    .and_then(|i| lower.get(i..))
                                    .is_some_and(|rest| rest.starts_with(long))
                            })
                    })
                })
            });
        }
        for e in found.iter_mut() {
            let name = norm(&e.name);
            let Some(rows) = self.entries.get(&name) else { continue };
            if e.kind == Kind::Named {
                if let Some(primary) = self.primary.get(&name) {
                    if let Some((binding, other)) = rows
                        .iter()
                        .filter(|b| b.active)
                        .find_map(|b| primary.iter().find(|(kind, _)| *kind != b.entity.kind).map(|(_, i)| (b, *i)))
                    {
                        if let Some(user) = scope.iter().find(|s| {
                            s.kind != Kind::Named && (identity(s) == identity(&binding.entity) || norm(&s.name) == name)
                        }) {
                            e.kind = user.kind;
                        } else {
                            view.conflicts.push(Conflict {
                                subject: e.name.clone(),
                                field: "实体类型".into(),
                                paths: vec![docs[binding.source].path.to_owned(), docs[other].path.to_owned()],
                            });
                            return false;
                        }
                    }
                }
            }
            if e.kind == Kind::Named && !scope.is_empty() {
                let kinds = rows
                    .iter()
                    .filter(|b| b.active && scope.iter().any(|s| identity(s) == identity(&b.entity)))
                    .map(|b| b.entity.kind)
                    .collect::<BTreeSet<_>>();
                if kinds.len() == 1 {
                    e.kind = *kinds.first().unwrap();
                }
            }
            let Some(target) = self.canonical(e, false, None) else {
                let paths = rows
                    .iter()
                    .filter(|b| b.active && (e.kind == Kind::Named || e.kind == b.entity.kind))
                    .take(3)
                    .map(|b| docs[b.source].path.to_owned())
                    .collect::<Vec<_>>();
                if paths.len() >= 2 {
                    view.conflicts.push(Conflict { subject: e.name.clone(), field: "别名".into(), paths });
                }
                return false;
            };
            if identity(e) == identity(&target) {
                continue;
            }
            view.anchors.push(e.name.clone());
            // The original query stays in the receipt. Only the lexical scorer
            // receives the canonical spelling, with identifier boundaries intact.
            let folded = view.query.to_ascii_lowercase();
            for (at, _) in folded.match_indices(&name).collect::<Vec<_>>().into_iter().rev() {
                let end = at + name.len();
                let part = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_');
                if !name.is_ascii() || (!folded[..at].ends_with(part) && !folded[end..].starts_with(part)) {
                    view.query.replace_range(at..end, &target.name);
                }
            }
            *e = target;
        }
        found.sort();
        found.dedup();
        true
    }
}

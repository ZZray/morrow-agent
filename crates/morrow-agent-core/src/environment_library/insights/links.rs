//! A question may require following a current fact to another document.
//! Traverse only typed edges named by the intent, never general co-occurrence.
use super::{aliases::Book, compatible, explicit_subject, identity, norm, Document, Entity, Kind, Profile};
use std::collections::BTreeSet;

// A heading identifies the note, not every actor mentioned in its body.
pub(super) fn own_clause(left: &str, p: &Profile, title: &[Entity], local: bool) -> bool {
    let left = left.trim().trim_end_matches('的');
    if left.is_empty() {
        return local;
    }
    let Some(subject) = p.labels.values().next().or_else(|| title.first()) else { return false };
    let indirect = match left {
        "本项目" | "该项目" | "这个项目" | "此项目" => subject.kind == Kind::Project,
        "本机" | "该设备" | "这台设备" | "此设备" | "这台机器" => subject.kind == Kind::Device,
        "它" | "it" | "It" | "服务" | "本服务" | "这个服务" | "该服务" | "service" | "the service" => {
            subject.kind != Kind::Person
        }
        "他" | "她" => subject.kind == Kind::Person,
        _ => false,
    };
    if indirect {
        return local;
    }
    let prefix = match subject.kind {
        Kind::Project => &["项目", "仓库", "project "][..],
        Kind::Device => &["设备", "服务器", "主机", "device ", "host "],
        Kind::Person => &["人员", "person "],
        Kind::Named => &[],
    };
    let name = prefix.iter().find_map(|s| left.strip_prefix(s)).unwrap_or(left);
    name.trim().eq_ignore_ascii_case(&subject.name)
}

pub(super) fn assertion(clause: &str, p: &mut Profile, title: &[Entity], local: bool) {
    if [
        "不再",
        "并未",
        "没有",
        "不属于",
        "未部署",
        "假设",
        "如果",
        "计划",
        "拟",
        "可能",
        "暂未",
        "待定",
        "原来",
        "曾经",
    ]
    .iter()
    .any(|w| clause.contains(w))
    {
        return;
    }
    for (phrase, field) in [
        ("部署在", "部署主机"),
        ("运行于", "部署主机"),
        ("运行在", "部署主机"),
        ("部署于", "部署主机"),
        ("属于项目", "所属项目"),
        ("隶属于", "所属项目"),
        ("隶属项目", "所属项目"),
        (" is hosted on ", "部署主机"),
        (" runs on ", "部署主机"),
        (" is maintained by ", "负责人"),
    ] {
        if let Some((left, right)) = clause.split_once(phrase) {
            if own_clause(left, p, title, local) {
                p.add_fact(field, right.trim().trim_end_matches('.'));
            }
            return;
        }
    }
    if let Some(before) = clause.strip_suffix("负责").or_else(|| clause.strip_suffix("维护")) {
        if let Some((left, name)) = before.rsplit_once('由') {
            if own_clause(left, p, title, local) {
                p.add_fact("负责人", name.trim());
            }
        }
    }
}

pub(super) fn target(intent: &str) -> Option<&'static str> {
    let t = norm(intent);
    let intents: &[(&str, &[&str])] = &[
        ("邮箱", &["邮箱", "邮件", "电邮", "联系地址", "发信", "email", "e-mail", "mailbox"]),
        ("电话", &["电话", "手机", "致电", "拨打", "phone", "call number"]),
        ("端口", &["端口", "port number", "listen on", "port", "监听"]),
        ("地址", &["地址", "网址", "访问入口", "endpoint", "address", "url"]),
        ("分支", &["分支", "branch"]),
        ("版本", &["版本", "version"]),
        ("恢复方式", &["恢复方式", "恢复方案", "怎么恢复", "如何恢复", "recovery method"]),
        (
            "负责人",
            &[
                "负责人",
                "维护者",
                "跟谁",
                "找谁",
                "联系谁",
                "谁管",
                "谁在管",
                "谁来管",
                "谁负责",
                "谁维护",
                "owner",
                "maintain",
                "in charge",
            ],
        ),
        ("部署主机", &["部署在哪", "哪台", "跑在哪", "运行在哪", "hosted on", "runs on"]),
        ("所属项目", &["所属项目", "哪个项目", "which project"]),
    ];
    let contains = |w: &&str| {
        let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
        t.match_indices(*w)
            .any(|(i, _)| !w.is_ascii() || (!t[..i].ends_with(word) && !t[i + w.len()..].starts_with(word)))
    };
    intents.iter().find_map(|(k, words)| words.iter().any(contains).then_some(*k))
}

fn neighbor(kind: Kind, field: &str) -> Option<(&'static str, Kind)> {
    use Kind::*;
    match (kind, field) {
        (Project, "端口" | "地址" | "版本" | "恢复方式") => Some(("部署主机", Device)),
        (Project | Device, "邮箱" | "电话") => Some(("负责人", Person)),
        (Device, "负责人" | "分支") => Some(("所属项目", Project)),
        _ => None,
    }
}

fn destination(kind: Kind, text: &str) -> Option<Entity> {
    let text = text.trim();
    let labels: &[&str] = match kind {
        Kind::Person => &["人员", "联系人", "person "],
        Kind::Project => &["项目", "仓库", "project "],
        Kind::Device => &["设备", "主机", "服务器", "host ", "device "],
        Kind::Named => return None,
    };
    let value = labels.iter().find_map(|label| text.strip_prefix(label)).unwrap_or(text).trim();
    if ["未知", "不详", "待定", "无", "none", "unknown"].contains(&norm(value).as_str())
        || value.contains(['、', '或', '/', ';', '；', '?', '？', '\n'])
    {
        return None;
    }
    explicit_subject(kind, value)
}

pub(super) fn path(
    intent: &str,
    roots: &[Entity],
    requested: &[Entity],
    profiles: &[Profile],
    docs: &[Document<'_>],
    visible: &[bool],
    names: &Book,
) -> Option<Vec<(usize, usize)>> {
    let [start] = roots else { return Some(Vec::new()) };
    let Some(field) = target(intent) else { return Some(Vec::new()) };
    let mut route = Vec::new();
    // Consume each explicitly requested hop once. A second project on the
    // path must not inherit the original project's "host" instruction.
    for (key, from, to, labels) in [
        (
            "部署主机",
            Kind::Project,
            Kind::Device,
            &["部署主机", "所在设备", "所在主机", "所在服务器", "部署的主机", "所在的主机"][..],
        ),
        ("所属项目", Kind::Device, Kind::Project, &["所属项目", "所在项目", "归属项目", "所属的项目"]),
    ] {
        if key == field {
            continue;
        }
        if let Some(at) = labels.iter().filter_map(|s| intent.find(s)).min() {
            route.push((at, from, key, to));
        }
    }
    route.sort_by_key(|step| step.0);
    // A project mailbox cannot stand in for the owner's mailbox.
    let folded = intent.to_ascii_lowercase();
    let personal = matches!(field, "邮箱" | "电话")
        && ["负责人", "维护者", "联系人", "owner", "maintainer"].iter().any(|role| folded.contains(role));
    let strict = personal || !route.is_empty();
    let mut steps = route.into_iter();
    let actors = |i: usize| visible[i] && docs[i].status != "draft" && profiles[i].labels.len() <= 1;
    let mut current = start.clone();
    if current.kind == Kind::Named {
        let kinds = profiles
            .iter()
            .enumerate()
            .filter(|(i, _)| actors(*i))
            .filter_map(|(_, p)| p.subject.as_ref())
            .filter(|e| e.kind != Kind::Named && compatible(e, start))
            .map(|e| e.kind)
            .collect::<BTreeSet<_>>();
        if kinds.len() != 1 {
            return Some(Vec::new());
        }
        current.kind = *kinds.first().unwrap();
    }
    let mut sources: Vec<(usize, usize)> = Vec::new();
    let mut visited = Vec::new();
    for _ in 0..4 {
        if visited.iter().any(|old: &Entity| identity(old) == identity(&current)) {
            return None;
        }
        visited.push(current.clone());
        let matches = |p: &Profile| p.subject.as_ref().is_some_and(|e| identity(e) == identity(&current));
        let find = |key: &str| {
            profiles.iter().enumerate().find(|(i, p)| actors(*i) && matches(p) && p.facts.contains_key(key))
        };
        let edge = if let Some((_, from, key, to)) = steps.next() {
            if current.kind != from {
                return None;
            }
            Some((key, to))
        } else if let Some((i, p)) = find(field).filter(|_| !personal || current.kind == Kind::Person) {
            if sources.is_empty() {
                return Some(Vec::new());
            }
            if !requested.iter().all(|q| visited.iter().any(|actor| compatible(q, actor))) {
                return None;
            }
            sources.retain(|&(index, _)| index != i);
            sources.push((i, p.offsets[field]));
            return Some(sources);
        } else if current.kind == Kind::Device
            && matches!(field, "邮箱" | "电话" | "负责人")
            && !profiles
                .iter()
                .enumerate()
                .any(|(i, p)| docs[i].status != "draft" && matches(p) && p.facts.contains_key("负责人"))
        {
            Some(("所属项目", Kind::Project))
        } else {
            neighbor(current.kind, field)
        };
        let Some((key, kind)) = edge else { break };
        let Some((i, source)) = find(key) else { break };
        let named = destination(kind, &source.facts[key])?;
        let next = names.canonical(&named, true, source.effective)?;
        if let Some(entry) = sources.iter_mut().find(|(index, _)| *index == i) {
            entry.1 = source.offsets[key]
        } else {
            sources.push((i, source.offsets[key]));
        }
        if identity(&named) != identity(&next) {
            let j = names.witness(&named, &next, visible)?;
            if !sources.iter().any(|&(index, _)| index == j) {
                sources.push((j, profiles[j].offsets["别名"]));
            }
        }
        current = next;
    }
    // A broken explicit route cannot be replaced by the root's own contact.
    (!strict && sources.is_empty()).then(Vec::new)
}

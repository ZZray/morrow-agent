//! Conservative lexical hints for recall. A surface name is not an identity or an alias declaration.

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub(super) enum Kind {
    Device,
    Project,
    Person,
    Named,
}

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub(super) struct Entity {
    pub kind: Kind,
    pub name: String,
}

pub(super) fn compatible(a: &Entity, b: &Entity) -> bool {
    a.name.eq_ignore_ascii_case(&b.name) && (a.kind == b.kind || a.kind == Kind::Named || b.kind == Kind::Named)
}

fn han(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}')
}

fn identifier(s: &str) -> &str {
    let len = s.bytes().take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')).count();
    s[..len].trim_end_matches(['.', '-', '_'])
}

fn english_label(word: &str) -> Option<Kind> {
    Some(match word {
        "device" | "machine" | "server" | "host" | "node" => Kind::Device,
        "project" | "repository" | "repo" => Kind::Project,
        "owner" | "person" | "assignee" | "maintainer" | "contact" => Kind::Person,
        _ => return None,
    })
}

fn chinese_label(c: char, text: &str) -> Option<(Kind, &str)> {
    let (kind, label) = match c {
        '设' => (Kind::Device, "设备"),
        '主' => (Kind::Device, "主机"),
        '机' => (Kind::Device, "机器"),
        '服' => (Kind::Device, "服务器"),
        '项' => (Kind::Project, "项目"),
        '仓' => (Kind::Project, "仓库"),
        '工' => (Kind::Project, "工程"),
        '人' => (Kind::Person, "人员"),
        '负' => (Kind::Person, "负责人"),
        '联' => (Kind::Person, "联系人"),
        '维' => (Kind::Person, "维护者"),
        '姓' => (Kind::Person, "姓名"),
        _ => return None,
    };
    Some((kind, text.strip_prefix(label)?))
}

fn useful(word: &str) -> bool {
    const NOISE: &str = "the and or of to in on at for with by is was are it my we this that last new how what \
        when why where which who please check show find see note notes use can do did does has failed failure \
        error err warning status run restart update install log recorded draft observed revoked test success \
        version build timeout code saved again memory search user name id access permission file open fix \
        工作 情况 更新 升级 代码 状态 名称 信息 记录 失败 问题 未知 什么 如何 恢复 待确认 谁 \
        邮箱 邮件 联系方式 电话 手机 名字 联系邮箱 电子邮箱 通讯地址 端口 别名 位置 网络 负责 负责人 \
        email address contact port branch responsible alias mail phone running deployed which manager \
        wifi wi-fi wlan ethernet internet network 网络故障 故障 离线 联网 路由 无线 有线 硬盘 内存 磁盘";
    if !(2..=64).contains(&word.len())
        || NOISE.split_ascii_whitespace().any(|term| term == word)
        || english_label(word).is_some()
    {
        return false;
    }
    // E42, E-42, ERR_NOT_FOUND, 0x8000… are lexical evidence, not entities.
    let prefix = word.trim_start_matches(|c: char| c.is_ascii_alphabetic());
    let leading = &word[..word.len() - prefix.len()];
    !(word.starts_with("0x")
        || matches!(leading, "err" | "error" | "http" | "https")
        || leading.len() == 1 && !prefix.is_empty())
}

// Stop at grammatical boundaries instead of keeping the rest of the sentence as a name.
fn chinese_name(text: &str, kind: Kind) -> &str {
    let max = if kind == Kind::Person { 4 } else { 12 };
    let mut end = 0;
    for (i, c) in text.char_indices().take(max + 1) {
        if !han(c)
            || "的在由是为与和已将于有了叫".contains(c)
            || [
                "负责",
                "维护",
                "项目",
                "设备",
                "使用",
                "部署",
                "更新",
                "失败",
                "出现",
                "处理",
                "启动",
                "完成",
                "需要",
                "最近",
                "提交",
                "执行",
                "跟进",
                "确认",
                "测试",
                "提供",
                "提出",
                "报告",
                "创建",
                "端口",
                "邮箱",
                "别名",
                "又名",
                "简称",
                "怎么",
                "如何",
                "无法",
                "不能",
                "出了",
                "出故障",
                "上不了网",
                "又上不",
                "所属",
                "所在",
                "属于",
                "修改",
                "待确认",
            ]
            .iter()
            .any(|verb| text[i..].starts_with(verb))
        {
            break;
        }
        end = i + c.len_utf8();
    }
    let name = &text[..end];
    if (2..=max).contains(&name.chars().count()) {
        name
    } else {
        ""
    }
}

// Keep a short possessive name as a constraint even after its last declaration
// disappears. Otherwise "青松的端口" becomes a request for every port.
pub(super) fn possessive(text: &str) -> Option<Entity> {
    let text = text.trim_start();
    let text = ["请问一下", "请问", "帮我查一下", "帮我查查", "查一下"]
        .iter()
        .find_map(|prefix| text.strip_prefix(prefix))
        .unwrap_or(text)
        .trim_start();
    let (name, field) = text.split_once('的')?;
    let name = name.trim();
    if !(2..=8).contains(&name.chars().count())
        || !name.chars().all(han)
        || !useful(name)
        || [
            "这个", "那个", "这台", "那台", "当前", "之前", "过去", "上次", "现在", "默认", "最新", "原来", "服务",
            "我们", "所有", "相关", "系统", "本机",
        ]
        .contains(&name)
        || ["主机", "设备", "项目", "人员", "服务器", "服务"].iter().any(|word| name.ends_with(word))
        || ![
            "负责人",
            "端口",
            "邮箱",
            "电话",
            "服务端口",
            "联系方式",
            "地址",
            "维护者",
            "所属项目",
            "部署主机",
            "默认分支",
            "版本",
        ]
        .iter()
        .any(|key| field.trim_start().starts_with(key))
    {
        return None;
    }
    Some(Entity { kind: Kind::Named, name: name.to_owned() })
}

fn labelled_name(text: &str, kind: Kind) -> &str {
    let text = text.trim_start_matches([' ', '\t', ':', '：', '=', '`', '"', '“', '「', '《']);
    let text = ["名称为", "名为", "名：", "名:", "是", "为", "叫", "is ", "named "]
        .iter()
        .find_map(|prefix| text.strip_prefix(prefix))
        .unwrap_or(text)
        .trim_start_matches([' ', '\t', '`', '"', '“', '「', '《', '@']);
    if text.starts_with(han) {
        return chinese_name(text, kind);
    }
    let first = identifier(text);
    if kind == Kind::Person && first.starts_with(|c: char| c.is_ascii_uppercase()) {
        if let Some(after) = text[first.len()..].strip_prefix(' ') {
            let second = identifier(after);
            if second.starts_with(|c: char| c.is_ascii_uppercase()) && useful(&second.to_ascii_lowercase()) {
                return &text[..first.len() + 1 + second.len()];
            }
        }
    }
    first
}

pub(super) fn extract(text: &str) -> Vec<Entity> {
    const LIMIT: usize = 32;
    let mut result: Vec<Entity> = Vec::new();
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let start = rest;
        rest = &start[c.len_utf8()..];
        let (name, kind) = if c == '@' {
            let before = &text[..text.len() - start.len()];
            if before.ends_with(|c: char| c.is_ascii_alphanumeric() || ".-_".contains(c)) {
                continue;
            }
            (identifier(rest), Kind::Person)
        } else if c.is_ascii_alphanumeric() {
            let word = identifier(start);
            rest = &start[word.len()..];
            if word.len() > 64
                || rest.starts_with('@')
                || start.len() < text.len() && text.as_bytes()[text.len() - start.len() - 1] == b'@'
            {
                continue;
            }
            let lower = word.to_ascii_lowercase();
            if let Some(kind) = english_label(&lower) {
                (labelled_name(rest, kind), kind)
            } else {
                let suffix = rest.trim_start_matches([' ', '\t']);
                let kind = if suffix.starts_with("项目") || suffix.starts_with("仓库") {
                    Kind::Project
                } else if suffix.starts_with("主机") || suffix.starts_with("设备") {
                    Kind::Device
                } else if suffix.starts_with("负责") {
                    Kind::Person
                } else {
                    Kind::Named
                };
                if kind == Kind::Named
                    && !(word.bytes().any(|b| b.is_ascii_uppercase()) && word.bytes().any(|b| b.is_ascii_lowercase())
                        || c.is_ascii_alphabetic() && word.bytes().any(|b| b.is_ascii_digit()))
                {
                    continue;
                }
                (word, kind)
            }
        } else if let Some((kind, after)) = chinese_label(c, start) {
            rest = after;
            (labelled_name(rest, kind), kind)
        } else {
            continue;
        };
        if name.len() > 64 || !useful(&name.to_ascii_lowercase()) {
            continue;
        }
        if kind != Kind::Named && !start.starts_with(name) {
            // For a label or @handle, consume the value before scanning for further names.
            if let Some((_, after)) = rest.split_once(name) {
                rest = after;
            }
        }
        let same_name = |e: &Entity| e.name.eq_ignore_ascii_case(name);
        if result.iter().any(|e| same_name(e) && (e.kind == kind || kind == Kind::Named)) {
            continue;
        }
        result.retain(|e| !same_name(e) || e.kind != Kind::Named);
        if result.len() == LIMIT && kind != Kind::Named {
            if let Some(i) = result.iter().rposition(|e| e.kind == Kind::Named) {
                result.remove(i);
            }
        }
        if result.len() < LIMIT {
            result.push(Entity { kind, name: name.to_string() });
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::{compatible, extract, Entity, Kind::*};

    #[test]
    fn explicit_names_keep_their_spelling_and_stop_at_sentence_boundaries() {
        for (text, kind, name) in [
            ("设备：RyDev", Device, "RyDev"),
            ("项目：Reach", Project, "Reach"),
            ("人员：张三", Person, "张三"),
            ("负责人：李四", Person, "李四"),
            ("项目 Reach 的负责人", Project, "Reach"),
            ("设备 Atlas 的端口", Device, "Atlas"),
            ("RyDev的更新失败后怎么恢复", Named, "RyDev"),
            ("仓库「星河」的构建", Project, "星河"),
            ("主机云雀的维护记录", Device, "云雀"),
            ("负责人王小明已完成更新", Person, "王小明"),
            ("The owner is Alice Smith.", Person, "Alice Smith"),
            ("host: lab-07", Device, "lab-07"),
            ("Zephyr7", Named, "Zephyr7"),
            ("Ray", Named, "Ray"),
            ("DeskMarker", Named, "DeskMarker"),
        ] {
            assert_eq!(extract(text), [Entity { kind, name: name.into() }], "{text}");
        }
    }

    #[test]
    fn same_spelling_different_explicit_kinds_and_numbers_stay_separate() {
        let names = extract("Atlas，设备 Atlas，项目 atlas，设备 Atlas，@ATLAS，Atlas");
        assert_eq!(names.iter().map(|n| n.kind).collect::<Vec<_>>(), [Device, Project, Person]);
        assert!(!compatible(&names[0], &names[1]));
        assert!(!compatible(&names[1], &names[2]));
        assert!(compatible(&names[1], &extract("Atlas")[0]));
        assert!(compatible(&extract("RyDev2")[0], &extract("设备 rydev2")[0]));
        assert!(!compatible(&extract("RyDev2")[0], &extract("RyDev20")[0]));
    }

    #[test]
    fn ignores_error_codes_mail_and_ordinary_english() {
        for text in [
            "Check saved notes.",
            "Check again.",
            "How do I restart the server?",
            "E42, E-42, ERR_1337, ERR_TIMEOUT, HTTP500, 0x80070005, 2026-10-12",
            "Alice@Example.com",
        ] {
            assert!(extract(text).is_empty(), "{text}");
        }
    }

    #[test]
    fn bounded_deduplicated_hints_prioritize_labels_without_inventing_aliases() {
        let mut text = (0..48).map(|n| format!("NodeName{n} ")).collect::<String>();
        text.push_str("人员 李四（@li_si），项目 Zenith，负责人与主机名待确认。");
        let names = extract(&text);
        assert_eq!(names.len(), 32);
        assert!(names.contains(&Entity { kind: Person, name: "李四".into() }));
        assert!(names.contains(&Entity { kind: Person, name: "li_si".into() }));
        assert!(names.contains(&Entity { kind: Project, name: "Zenith".into() }));
        assert!(!compatible(&extract("@li_si")[0], &extract("人员 李四")[0]));
    }
}
